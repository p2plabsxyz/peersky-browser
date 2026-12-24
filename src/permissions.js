import { app, dialog, BrowserWindow } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { NAVIGABLE_SCHEMES } from './utils.js'
import { aiIsOn } from './ai-on.js'
import { askInTab, closeTabDialogs, tabHost } from './tab-dialogs.js'
import { openExternalScheme } from './external-scheme.js'

export const MANAGED_PERMISSIONS = [
  { id: 'geolocation', label: 'Location' },
  { id: 'media', label: 'Camera and microphone' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'midi', label: 'MIDI devices' },
  { id: 'pointerLock', label: 'Pointer lock' },
  { id: 'fullscreen', label: 'Full screen' },
  {
    id: 'p2pPublish',
    label: 'P2P publishing',
    detail: 'This site wants to create or change files in your Hyper drives, or add content to your IPFS node.'
  },
  {
    id: 'llm',
    label: 'AI',
    detail: 'This page wants to send prompts to the AI model set up in Settings and read its replies. A cloud model may charge you for each one.'
  }
]

const PROMPT_PERMISSIONS = new Set(MANAGED_PERMISSIONS.map(p => p.id))

// Chromium asks for Web MIDI as midiSysex, and checks it as midi or midiSysex.
// Both are the one MIDI devices row, as in Chrome's site settings, where a
// request matched no row and was refused without asking.
const PERMISSION_ROWS = { midiSysex: 'midi' }

export function permissionRow (permission) {
  return PERMISSION_ROWS[permission] || permission
}
const PERMISSION_LABELS = Object.fromEntries(
  MANAGED_PERMISSIONS.map(p => [p.id, p.label])
)

// Chromium grants a sanitized clipboard write on user activation without ever
// asking, so routing it through the deny-by-default branch below silently broke
// every copy button in the browser's own pages. Reading the clipboard is not
// here on purpose: that one stays denied.
const SILENT_GRANT_PERMISSIONS = new Set(['clipboard-sanitized-write'])

/**
 * A file the person chose in a save or open dialog, read or written by one of
 * PeerSky's own pages. Electron asks here before a page may write to the file
 * it was handed, and the deny-by-default branch refused: PeerChat's media
 * viewer then fell back to a download link, which asked where to save all over
 * again, and an attachment did not save at all. Only one file, and only for
 * the browser's own pages; a website, or a whole folder, is refused as before.
 */
export function isOwnPageFileAccess (permission, details, fallbackUrl = '') {
  if (permission !== 'fileSystem' || !details || details.isDirectory === true) return false
  try {
    return new URL(details.requestingUrl || fallbackUrl || '').protocol === 'peersky:'
  } catch {
    return false
  }
}

// blob:/data:/about: have no stable host; do not share a cache key across them.
const OPAQUE_SCHEMES = new Set(['blob:', 'data:', 'about:'])

// An app someone added lives at peersky://myapps/<id>/, with the id
// src/p2p-app-registry.js gave it. Each has a key of its own,
// peersky://myapps/<id>, so an answer given to one is not read for another
// and the question names the app that asks. Answers saved under the one key
// they used to share, peersky://myapps, are no longer read (it is not a key
// any more), so each added app asks again once: a grant is never widened.
//
// This keeps answers apart for apps that play fair. It is not a wall between
// two added apps: they are all served from the one web origin
// peersky://myapps, so one of them can still read another's storage, frame
// it, or put another's address on its own page (history.pushState). A wall
// needs an origin per app.
const ADDED_APPS_ORIGIN = 'peersky://myapps'
const ADDED_APP_ID = /^[a-z0-9-]{1,64}$/

function isAddedAppsUrl (url) {
  return url.protocol === 'peersky:' && url.hostname.toLowerCase() === 'myapps'
}

/** Whether a permission key is an added app's. */
export function isAddedAppOrigin (origin) {
  return typeof origin === 'string' && origin.startsWith(`${ADDED_APPS_ORIGIN}/`) && isValidOrigin(origin)
}

/**
 * The web origin a key's site data is kept under, for clearing it. An added
 * app's key gives the origin all added apps share.
 */
export function storageOriginFor (origin) {
  return isAddedAppOrigin(origin) ? ADDED_APPS_ORIGIN : origin
}

const PERMISSIONS_FILE = path.join(app.getPath('userData'), 'permissions.json')
const MAX_CACHE_ENTRIES = 500
const MAX_FILE_BYTES = 512 * 1024
const STATES = new Set(['allow', 'block', 'ask'])

const permissionCache = new Map()
// Incognito answers, apart from the ones above, kept only until the last
// incognito window closes.
const incognitoCache = new Map()
const pendingPrompts = new Map()
let saveTimeout = null

function isManagedPermission (permission) {
  return PROMPT_PERMISSIONS.has(permission)
}

/**
 * Stable permission key for a page URL.
 * http(s) use URL.origin; other navigable schemes use scheme://host so Node's
 * opaque "null" origin does not collapse peersky/ipfs/hyper/file into one bucket.
 * An app added under peersky://myapps has its own key, peersky://myapps/<id>,
 * and peersky://myapps with no app has none. A key reads back as itself.
 */
export function permissionOriginFromUrl (raw) {
  if (!raw || typeof raw !== 'string') return null
  if (raw === 'null' || raw === 'unknown') return null
  try {
    const url = new URL(raw)
    if (!NAVIGABLE_SCHEMES.has(url.protocol)) return null
    if (OPAQUE_SCHEMES.has(url.protocol)) return null

    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (!url.host || url.origin === 'null') return null
      return url.origin.length < 256 ? url.origin : null
    }

    if (isAddedAppsUrl(url)) {
      const id = url.pathname.split('/')[1] || ''
      return ADDED_APP_ID.test(id) ? `${ADDED_APPS_ORIGIN}/${id}` : null
    }

    if (url.host) {
      const key = `${url.protocol}//${url.host}`
      return key.length < 256 ? key : null
    }

    // file:///… has an empty host; one shared key for local files.
    if (url.protocol === 'file:') return 'file://'

    return null
  } catch {
    return null
  }
}

// PeerSky's own pages and local files have no need of serial ports.
const SERIAL_REFUSED_SCHEMES = new Set(['peersky:', 'browser:', 'file:'])

/**
 * Who may ask for a serial port (src/serial-ports.js): the page in a tab, from
 * its top frame or a frame of the same origin. Electron asks with the address
 * of the frame that asked, never the tab's, so the tab's page comes from its
 * webContents. Chromium offers navigator.serial only to secure pages, and to a
 * frame from elsewhere only if the page lets it; such a frame is refused here
 * even then, since the chooser names the tab's page, not the frame.
 */
export function serialPortsAllowed (pageUrl, askingUrls) {
  const page = permissionOriginFromUrl(pageUrl)
  if (!page || SERIAL_REFUSED_SCHEMES.has(new URL(page).protocol)) return false
  const asking = askingUrls.filter((url) => typeof url === 'string' && url)
  return asking.length > 0 && asking.every((url) => permissionOriginFromUrl(url) === page)
}

function serialCheck (webContents, requestingOrigin, details) {
  let pageUrl = ''
  try {
    pageUrl = webContents?.getURL?.() || ''
  } catch {}
  return serialPortsAllowed(pageUrl, [requestingOrigin, details?.securityOrigin])
}

export function isValidOrigin (origin) {
  if (typeof origin !== 'string' || !origin || origin.length >= 256) return false
  return permissionOriginFromUrl(origin) === origin
}

// Pages the preload hands window.llm to (src/pages/unified-preload.js), apart
// from PeerSky's own. Keep the two lists in step.
const LLM_ASK_SCHEMES = new Set(['hyper:', 'ipfs:', 'ipns:', 'hs:', 'file:'])
const LLM_ASK_HOSTS = new Set(['localhost', 'agregore.mauve.moe'])

/**
 * Who may use window.llm: 'own' for PeerSky's own pages, which never ask;
 * 'ask' for the other pages that get the bridge, which ask once per site;
 * 'none' for everything else. Anyone can publish a hyper:// or ipfs:// page,
 * and with a cloud model set up, every prompt it sends can cost money. Apps
 * added under peersky://myapps came from somewhere else, so they ask too.
 */
export function llmAccessFor (raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return 'none'
  }
  if (url.protocol === 'peersky:') return isAddedAppsUrl(url) ? 'ask' : 'own'
  if (LLM_ASK_SCHEMES.has(url.protocol)) return 'ask'
  if ((url.protocol === 'http:' || url.protocol === 'https:') && LLM_ASK_HOSTS.has(url.hostname)) return 'ask'
  return 'none'
}

// The rows the site panel shows for a page. AI is left out where nothing would
// ever ask: PeerSky's own pages always have it, and other websites never do.
// With AI off in Settings no page asks, so no page shows it.
export function permissionsShownFor (pageUrl) {
  return MANAGED_PERMISSIONS.filter(p => p.id !== 'llm' || (aiIsOn() && llmAccessFor(pageUrl) === 'ask'))
}

function cacheKey (origin, permission) {
  return `${origin}|${permission}`
}

function parseCacheKey (key) {
  const i = key.indexOf('|')
  if (i <= 0 || i >= key.length - 1) return null
  return { origin: key.slice(0, i), permission: key.slice(i + 1) }
}

function normalizeEntry (value) {
  if (value === true) return { state: 'allow', permanent: true }
  if (value === false) return { state: 'block', permanent: true }
  return null
}

function isValidCacheKey (key, value) {
  const parsed = parseCacheKey(key)
  if (!parsed) return false
  if (!PROMPT_PERMISSIONS.has(parsed.permission)) return false
  if (!isValidOrigin(parsed.origin)) return false
  return normalizeEntry(value) !== null
}

function entryAllows (entry) {
  return entry?.state === 'allow'
}

function getPermissionState (origin, permission, cache) {
  if (!isManagedPermission(permission) || !isValidOrigin(origin)) return 'ask'
  const entry = cache.get(cacheKey(origin, permission))
  if (!entry) return 'ask'
  if (entry.state === 'allow' && !entry.permanent) return 'allow-session'
  return entry.state
}

export function getPermissionsForOrigin (origin, { incognito = false } = {}) {
  const cache = incognito ? incognitoCache : permissionCache
  const result = {}
  for (const { id } of MANAGED_PERMISSIONS) {
    result[id] = getPermissionState(origin, id, cache)
  }
  return result
}

// The names navigator.permissions.query() and Notification.permission read,
// by the row each is kept under. Chromium names a camera or microphone status
// video_capture or audio_capture.
const QUERIED_ROWS = {
  geolocation: 'geolocation',
  notifications: 'notifications',
  midi: 'midi',
  camera: 'media',
  microphone: 'media',
  video_capture: 'media',
  audio_capture: 'media'
}

/**
 * The answer saved for a page's site, for a permission the page reads:
 * 'ask' when there is none yet, 'allow' (always or this time) or 'block'; null
 * for a page or a name this does not cover. The check handler below can only
 * say yes or no, and Electron shows a no to the page as "denied"; the preload
 * (src/pages/unified-preload.js) shows the page this answer instead.
 */
export function savedAnswerFor (pageUrl, name, { incognito = false } = {}) {
  const row = Object.hasOwn(QUERIED_ROWS, name) ? QUERIED_ROWS[name] : null
  const origin = permissionOriginFromUrl(pageUrl)
  if (!row || !origin || !isValidOrigin(origin)) return null
  const state = getPermissionState(origin, row, incognito ? incognitoCache : permissionCache)
  return state === 'allow-session' ? 'allow' : state
}

export function setPermission (origin, permission, state, { incognito = false } = {}) {
  if (!isValidOrigin(origin)) {
    return { ok: false, error: 'invalid origin' }
  }
  if (!isManagedPermission(permission)) {
    return { ok: false, error: 'unknown permission' }
  }
  if (!STATES.has(state)) {
    return { ok: false, error: 'invalid state' }
  }

  const key = cacheKey(origin, permission)
  if (incognito) {
    if (state === 'ask') incognitoCache.delete(key)
    else incognitoCache.set(key, { state, permanent: false })
    return { ok: true }
  }
  if (state === 'ask') {
    if (permissionCache.has(key)) {
      permissionCache.delete(key)
      savePermissions()
    }
    return { ok: true }
  }

  permissionCache.set(key, { state, permanent: true })
  savePermissions()
  return { ok: true }
}

export function resetPermissionsForOrigin (origin, { incognito = false } = {}) {
  if (!isValidOrigin(origin)) return 0
  const cache = incognito ? incognitoCache : permissionCache
  let cleared = 0
  for (const key of [...cache.keys()]) {
    const parsed = parseCacheKey(key)
    if (parsed?.origin === origin) {
      cache.delete(key)
      cleared++
    }
  }
  if (cleared && !incognito) savePermissions()
  return cleared
}

export function clearIncognitoPermissions () {
  incognitoCache.clear()
}

export async function clearPersistedPermissions () {
  if (saveTimeout) {
    clearTimeout(saveTimeout)
    saveTimeout = null
  }
  permissionCache.clear()
  try {
    await fs.unlink(PERMISSIONS_FILE)
  } catch {
    /* ignore */
  }
}

function savePermissions () {
  if (saveTimeout) clearTimeout(saveTimeout)
  saveTimeout = setTimeout(async () => {
    saveTimeout = null
    const obj = {}
    for (const [key, entry] of permissionCache) {
      if (!entry.permanent) continue
      obj[key] = entry.state === 'allow'
    }
    const keys = Object.keys(obj)
    const trimmed = keys.length > MAX_CACHE_ENTRIES
      ? Object.fromEntries(keys.slice(-MAX_CACHE_ENTRIES).map(k => [k, obj[k]]))
      : obj
    const tmp = PERMISSIONS_FILE + '.tmp'
    try {
      await fs.writeFile(tmp, JSON.stringify(trimmed), 'utf8')
      await fs.rename(tmp, PERMISSIONS_FILE)
    } catch (err) {
      console.warn('[permissions] save failed:', err?.message)
    }
  }, 200)
}

function originFromWebContents (webContents) {
  try {
    return permissionOriginFromUrl(webContents.getURL() || '')
  } catch {
    return null
  }
}

/**
 * The key a permission check is for. Electron asks with an origin, which has
 * no path, so for an added app it says only peersky://myapps. The app is then
 * the one the tab is on, which is where its request was asked and answered.
 * In a tab on some other page it is the app whose frame asks, when Electron
 * names that frame's address. With neither, the check is refused.
 */
function originForCheck (webContents, requestingOrigin, details) {
  const origin = permissionOriginFromUrl(requestingOrigin)
  if (origin) return origin
  try {
    if (!isAddedAppsUrl(new URL(requestingOrigin))) return null
  } catch {
    return null
  }
  const tab = webContents ? originFromWebContents(webContents) : null
  if (isAddedAppOrigin(tab)) return tab
  const asking = permissionOriginFromUrl(details?.requestingUrl)
  return isAddedAppOrigin(asking) ? asking : null
}

async function loadPermissions () {
  try {
    const stat = await fs.stat(PERMISSIONS_FILE).catch(() => null)
    if (stat && stat.size > MAX_FILE_BYTES) throw new Error('file too large')
    const data = await fs.readFile(PERMISSIONS_FILE, 'utf8')
    const obj = JSON.parse(data)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return
    for (const [key, value] of Object.entries(obj)) {
      if (!isValidCacheKey(key, value)) continue
      permissionCache.set(key, normalizeEntry(value))
    }
  } catch {
    /* start fresh */
  }
}

/**
 * Resolve a site's permission from its stored decision, or ask the user.
 * Requests that arrive while a dialog is open share that dialog.
 */
export function requestSitePermission (webContents, origin, permission, { incognito = false } = {}) {
  if (!isManagedPermission(permission) || !isValidOrigin(origin)) return Promise.resolve(false)
  const key = cacheKey(origin, permission)
  const cached = (incognito ? incognitoCache : permissionCache).get(key)
  if (cached) return Promise.resolve(entryAllows(cached))
  const pendingKey = incognito ? `incognito ${key}` : key
  if (!pendingPrompts.has(pendingKey)) {
    const prompt = promptForPermission(webContents, origin, permission, { incognito })
      .finally(() => pendingPrompts.delete(pendingKey))
    pendingPrompts.set(pendingKey, prompt)
  }
  return pendingPrompts.get(pendingKey)
}

// AI (window.llm) is asked over the tab that asks, the way a page's own
// dialogs are, not in a window of its own: the tab's window draws it
// (pages/tab-dialogs.js), and it goes with the tab or its page.
export const SITE_PERMISSION_DIALOG = 'site-permission'
const ASKED_IN_TAB = new Set(['llm'])

// Answered over the tab: the index of the button pressed, or -1 when the
// dialog went without one (the tab closed or went to another page, or
// Escape), which refuses this once and remembers nothing.
async function askOverTab (webContents, { buttons, message, origin, detail }) {
  closePromptOnNavigation(webContents)
  const answer = await askInTab(webContents, { kind: SITE_PERMISSION_DIALOG, title: message, origin, detail: detail || '', buttons })
  const choice = answer?.choice
  return Number.isInteger(choice) && choice >= 0 && choice < buttons.length ? choice : -1
}

// Another page in the tab takes the question down: it was the last page's.
const promptNavigationWatched = new Set() // webContents ids

function closePromptOnNavigation (guest) {
  const id = guest.id
  if (promptNavigationWatched.has(id)) return
  promptNavigationWatched.add(id)
  guest.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details.isSameDocument) closeTabDialogs(id, [SITE_PERMISSION_DIALOG])
  })
  guest.once('destroyed', () => promptNavigationWatched.delete(id))
}

async function promptForPermission (webContents, origin, permission, { incognito = false } = {}) {
  const key = cacheKey(origin, permission)
  const meta = MANAGED_PERMISSIONS.find(p => p.id === permission)
  const options = {
    type: 'question',
    // Nothing in incognito is remembered past its last window.
    buttons: incognito ? ['Allow', 'Block'] : ['Allow always', 'Allow this time', 'Block'],
    defaultId: incognito ? 1 : 2,
    title: 'Permission request',
    message: `Allow "${PERMISSION_LABELS[permission] ?? permission}"?`,
    detail: meta?.detail ? `${origin}\n\n${meta.detail}` : origin
  }
  try {
    let response
    if (ASKED_IN_TAB.has(permission) && tabHost(webContents)) {
      response = await askOverTab(webContents, { buttons: options.buttons, message: options.message, origin, detail: meta?.detail })
    } else {
      const host = webContents?.hostWebContents || webContents
      const win = host ? BrowserWindow.fromWebContents(host) : null
      const parent = win && !win.isDestroyed() ? win : BrowserWindow.getAllWindows()[0]
      response = (await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))).response
    }
    if (incognito) {
      if (response === 0 || response === 1) {
        incognitoCache.set(key, { state: response === 0 ? 'allow' : 'block', permanent: false })
      }
      return response === 0
    }
    if (response === 0) {
      permissionCache.set(key, { state: 'allow', permanent: true })
      savePermissions()
      return true
    }
    if (response === 1) {
      permissionCache.set(key, { state: 'allow', permanent: false })
      return true
    }
    if (response === 2) {
      permissionCache.set(key, { state: 'block', permanent: true })
      savePermissions()
    }
    // A dismissed dialog (response -1) denies once without persisting.
    return false
  } catch {
    return false
  }
}

// A typed mailto: address, a bookmark or a history entry never reaches
// will-navigate, where a clicked link is handed over (context-menu.js), so
// Electron asks here. openExternalScheme() asks the person and opens the app
// itself: Electron is always told no, or the app would open twice. A tab has
// one question open at a time, so a page cannot pile them up.
const askingToOpenApp = new WeakSet()

async function answerOpenExternal (webContents, callback, details) {
  callback(false) // eslint-disable-line n/no-callback-literal
  if (!webContents || askingToOpenApp.has(webContents)) return
  askingToOpenApp.add(webContents)
  const win = BrowserWindow.fromWebContents(webContents.hostWebContents || webContents)
  await openExternalScheme(win, details?.externalURL)
  askingToOpenApp.delete(webContents)
}

// Incognito asks the same way, but neither reads nor writes the decisions
// above. P2P publishing is never asked there: the request gate refuses it.
export function setupIncognitoPermissionHandler (session) {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'openExternal') {
      answerOpenExternal(webContents, callback, details)
      return
    }
    if (SILENT_GRANT_PERMISSIONS.has(permission) || isOwnPageFileAccess(permission, details, webContents?.getURL?.())) {
      callback(true) // eslint-disable-line n/no-callback-literal
      return
    }
    const row = permissionRow(permission)
    const origin = originFromWebContents(webContents)
    if (!PROMPT_PERMISSIONS.has(row) || row === 'p2pPublish' || !origin) {
      callback(false) // eslint-disable-line n/no-callback-literal
      return
    }
    requestSitePermission(webContents, origin, row, { incognito: true }).then(callback)
  })
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (SILENT_GRANT_PERMISSIONS.has(permission) || isOwnPageFileAccess(permission, details, requestingOrigin)) return true
    if (permission === 'serial') return serialCheck(webContents, requestingOrigin, details)
    const row = permissionRow(permission)
    if (!PROMPT_PERMISSIONS.has(row)) return false
    const origin = originForCheck(webContents, requestingOrigin, details)
    return !!origin && entryAllows(incognitoCache.get(cacheKey(origin, row)))
  })
}

export async function setupPermissionHandler (session) {
  await loadPermissions()

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'openExternal') {
      answerOpenExternal(webContents, callback, details)
      return
    }
    if (SILENT_GRANT_PERMISSIONS.has(permission) || isOwnPageFileAccess(permission, details, webContents?.getURL?.())) {
      callback(true) // eslint-disable-line n/no-callback-literal
      return
    }
    const row = permissionRow(permission)
    if (!PROMPT_PERMISSIONS.has(row)) {
      callback(false) // eslint-disable-line n/no-callback-literal
      return
    }

    const origin = originFromWebContents(webContents)
    if (!origin) {
      callback(false) // eslint-disable-line n/no-callback-literal
      return
    }

    requestSitePermission(webContents, origin, row).then(callback)
  })

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (SILENT_GRANT_PERMISSIONS.has(permission) || isOwnPageFileAccess(permission, details, requestingOrigin)) return true
    if (permission === 'serial') return serialCheck(webContents, requestingOrigin, details)
    const row = permissionRow(permission)
    if (!PROMPT_PERMISSIONS.has(row)) return false
    const origin = originForCheck(webContents, requestingOrigin, details)
    if (!origin) return false
    return entryAllows(permissionCache.get(cacheKey(origin, row)))
  })
}
