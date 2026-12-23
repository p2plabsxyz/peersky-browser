// navigationHistory.restore only works before a guest's first load, and a
// <webview> only gets a webContents once it has a src. So a tab with history
// is given a placeholder src carrying a token: the src is blanked as the guest
// attaches, and the history is restored in its place.
import { ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { createLogger } from './logger.js'

const log = createLogger('navigation-restore')
export const PLACEHOLDER = 'about:blank#peersky-restore='

const pending = new Map() // token -> { entries, index, url }
const results = new Map() // guest webContents id -> Promise<restored?>

// A tab a page opened gets its first load as the page asked for it: with its
// referrer, and a form's POST body, which a webview's src cannot carry. It
// starts on a placeholder like a restored tab, and main loads it as it
// attaches. onAttach hears which guest the tab became.
export const LOAD_PLACEHOLDER = 'about:blank#peersky-load='
const pendingLoads = new Map() // token -> { url, options, onAttach }

export function queueFirstLoad ({ url, options = {}, onAttach = null }) {
  const token = randomUUID()
  pendingLoads.set(token, { url, options, onAttach })
  // Nothing claims the token if the tab never opens.
  const expiry = setTimeout(() => pendingLoads.delete(token), 30000)
  if (expiry.unref) expiry.unref()
  return token
}

export function registerNavigationRestore () {
  ipcMain.on('queue-navigation-restore', (event, { token, entries, index, url }) => {
    pending.set(token, { entries, index, url })
    // Nothing claims the token if the tab goes before its webview attaches.
    const expiry = setTimeout(() => pending.delete(token), 30000)
    if (expiry.unref) expiry.unref()
    event.returnValue = true
  })

  // Answers the renderer's check once the guest is up. A guest that was not
  // queued gets a direct attempt, which only works if nothing has loaded yet.
  ipcMain.handle('restore-navigation-history', async (_event, { webContentsId, entries, activeIndex }) => {
    if (results.has(webContentsId)) return { success: await results.get(webContentsId) }
    const { webContents } = await import('electron')
    const wc = webContents.fromId(webContentsId)
    if (!wc || wc.isDestroyed()) return { success: false }
    return { success: await restore(wc, { entries, index: activeIndex }) }
  })
}

// Call for every window that hosts webviews.
export function watchHost (host) {
  let queued = null
  let loading = null
  host.on('will-attach-webview', (_event, _prefs, params) => {
    const src = typeof params.src === 'string' ? params.src : ''
    const loadToken = src.startsWith(LOAD_PLACEHOLDER) ? src.slice(LOAD_PLACEHOLDER.length) : null
    loading = loadToken ? pendingLoads.get(loadToken) || null : null
    if (loading) {
      pendingLoads.delete(loadToken)
      params.src = ''
      loading = { ...loading, placeholder: src }
    }
    const token = src.startsWith(PLACEHOLDER) ? src.slice(PLACEHOLDER.length) : null
    queued = token ? pending.get(token) : null
    if (!queued) return
    pending.delete(token)
    params.src = ''
    queued = { ...queued, placeholder: src }
  })
  host.on('did-attach-webview', async (_event, guest) => {
    const load = loading
    loading = null
    if (load) {
      try { load.onAttach?.(guest) } catch (error) { log.warn('A new tab could not be named:', error) }
      await untilSized(host, guest, load.placeholder)
      if (!guest.isDestroyed?.()) guest.loadURL(load.url, load.options).catch(() => {})
      return
    }
    const job = queued
    queued = null
    if (!job) return
    // Electron restores a history with a user agent that has no browser name or
    // platform behind it (navigator.userAgentData, sec-ch-ua), and some sites
    // refuse that. With none of its own, the tab uses the app's, as a new tab
    // does. Set before anything loads, or the page would load twice.
    guest.setUserAgent('')
    // Recorded before it settles: the renderer asks at dom-ready, which comes
    // before the restored entry has finished loading.
    results.set(guest.id, untilSized(host, guest, job.placeholder).then(() => restore(guest, job)))
    guest.once('destroyed', () => results.delete(guest.id))
    const ok = await results.get(guest.id)
    if (!ok && !guest.isDestroyed()) loadInstead(guest, job.url)
  })
}

// A tab on screen as its page starts gets that page laid out at its size. A
// guest hears its size a moment after it attaches, and a page that loads from
// this computer, as the tab in front does when PeerSky starts, could run
// first and lay itself out for 0 by 0: one that measures the window once drew
// itself for nothing. So a tab that is shown waits until its page has a size,
// at most SIZE_WAIT_MS. One behind another tab has no size to wait for.
const SIZE_WAIT_MS = 500
const SIZE_POLL_MS = 15

export async function untilSized (host, guest, placeholder, { waitMs = SIZE_WAIT_MS, pollMs = SIZE_POLL_MS } = {}) {
  if (typeof placeholder !== 'string' || !placeholder) return false
  const until = Date.now() + waitMs
  // A frame that never answers counts as no; the wait never runs past until.
  const within = (promise) => {
    let timer
    return Promise.race([
      Promise.resolve(promise).catch(() => false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, until - Date.now())) })
    ]).finally(() => clearTimeout(timer))
  }
  const shown = `(() => {
    for (const view of document.querySelectorAll('webview')) {
      if (view.getAttribute('src') === ${JSON.stringify(placeholder)}) return view.getClientRects().length > 0
    }
    return false
  })()`
  try {
    if (await within(host.mainFrame?.executeJavaScript(shown)) !== true) return false
    while (Date.now() < until && !guest.isDestroyed?.()) {
      if (await within(guest.mainFrame?.executeJavaScript('innerWidth > 0 && innerHeight > 0')) === true) return true
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  } catch {}
  return false
}

// Tabs come back before extensions have loaded, so a tab on an extension's
// page fails to restore, and loading that page straight away brought the whole
// app down, on every start for as long as the tab stayed open. It waits for its
// extension instead, and opens Home when the extension never comes.
const EXTENSION_WAIT_MS = 20000
const EXTENSION_POLL_MS = 250

async function loadInstead (guest, url) {
  let target = url
  const extensionId = /^chrome-extension:\/\/([a-p]{32})\//i.exec(String(url || ''))?.[1]
  if (extensionId) {
    const until = Date.now() + EXTENSION_WAIT_MS
    while (!guest.isDestroyed() && !hasExtension(guest, extensionId) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, EXTENSION_POLL_MS))
    }
    if (guest.isDestroyed()) return
    if (!hasExtension(guest, extensionId)) target = 'peersky://home'
  }
  guest.loadURL(target).catch(() => {})
}

function hasExtension (guest, extensionId) {
  try {
    const extensions = guest.session.extensions || guest.session
    return Boolean(extensions.getExtension(extensionId))
  } catch {
    return false
  }
}

async function restore (wc, { entries, index }) {
  if (!Array.isArray(entries) || !entries.length) return false
  const clamped = Math.min(Math.max(index | 0, 0), entries.length - 1)
  try {
    await wc.navigationHistory.restore({ entries: entries.map(e => ({ url: e.url, title: e.title || '' })), index: clamped })
    return true
  } catch (error) {
    log.warn(`Could not restore navigation history for webContents ${wc.id}:`, error)
    return false
  }
}
