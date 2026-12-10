import { ipcMain, BrowserWindow } from 'electron'
import {
  MANAGED_PERMISSIONS,
  getPermissionsForOrigin,
  setPermission,
  resetPermissionsForOrigin,
  isValidOrigin,
  permissionOriginFromUrl,
  permissionsShownFor,
  storageOriginFor
} from './permissions.js'
import { connectionForPage, failedAddressOf } from './utils.js'
import extensionManager from './extensions/index.js'
import { getIncognitoSession } from './session.js'

const SITE_STORAGES = [
  'cookies',
  'localstorage',
  'indexdb',
  'cachestorage',
  'serviceworkers'
]

const PRIVACY_EXTENSIONS = [
  { key: 'ublock', label: 'uBlock Origin', match: /ublock/i },
  { key: 'consentAutodeny', label: 'Consent Autodeny', match: /consent\s*autodeny/i }
]

function isTrustedSiteInfoSender (event) {
  const wc = event?.sender
  if (!wc || wc.isDestroyed()) return false
  if (typeof wc.getType === 'function' && wc.getType() === 'window') return true
  try {
    const url = wc.getURL() || ''
    return /^peersky:\/\/site-settings([/?#]|$)/i.test(url)
  } catch {
    return false
  }
}

// In an incognito window the panel shows and changes that window's cookies and
// answers, never the normal profile's.
function storeFor (event, session) {
  const incognito = event?.sender?.session === getIncognitoSession()
  return { incognito, session: incognito ? event.sender.session : session }
}

function parsePageUrl (raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'url required' }
  }
  try {
    const url = new URL(raw.trim())
    const origin = permissionOriginFromUrl(url.href)
    // An app added under peersky://myapps has answers of its own, kept under
    // peersky://myapps/<id>, and the panel names it. Its site data is not its
    // own: the added apps share one web origin.
    const sharedData = !!origin && storageOriginFor(origin) !== origin
    return {
      ok: true,
      href: url.href,
      origin: origin || '',
      hostname: sharedData ? origin.slice(origin.indexOf('//') + 2) : url.hostname || url.host || url.pathname,
      protocol: url.protocol,
      originOk: !!origin,
      sharedData
    }
  } catch {
    return { ok: false, error: 'invalid url' }
  }
}

async function cookieCount (session, url) {
  try {
    const cookies = await session.cookies.get({ url })
    return cookies.length
  } catch {
    return 0
  }
}

function extensionName (ext) {
  return ext?.displayName || ext?.name || ''
}

async function getPrivacyStatus (event) {
  let extensions = []
  let actions = []
  try {
    extensions = await extensionManager.listExtensions()
  } catch {
    extensions = []
  }
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      actions = await extensionManager.listBrowserActions(win)
    }
  } catch {
    actions = []
  }

  const actionById = new Map(
    (Array.isArray(actions) ? actions : []).map(a => [a.id, a])
  )

  const privacy = {}
  for (const { key, label, match } of PRIVACY_EXTENSIONS) {
    const ext = (Array.isArray(extensions) ? extensions : []).find(e =>
      match.test(extensionName(e))
    )
    if (!ext) {
      privacy[key] = {
        id: null,
        name: label,
        installed: false,
        enabled: false,
        badgeText: '',
        hasAction: false
      }
      continue
    }
    const action = actionById.get(ext.id)
    privacy[key] = {
      id: ext.id,
      name: extensionName(ext) || label,
      installed: true,
      enabled: ext.enabled === true,
      badgeText: action?.badgeText ? String(action.badgeText) : '',
      hasAction: !!action?.hasAction
    }
  }
  return privacy
}

export function setupSiteInfoIpc (session) {
  ipcMain.handle('site-info-get', async (event, pageUrl) => {
    // Over an error page, the site that failed, which is not secure.
    const parsed = parsePageUrl(failedAddressOf(pageUrl) || pageUrl)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const store = storeFor(event, session)

    const permissions = parsed.originOk
      ? getPermissionsForOrigin(parsed.origin, store)
      : Object.fromEntries(MANAGED_PERMISSIONS.map(p => [p.id, 'ask']))

    const cookieUrl = parsed.origin
      ? (parsed.origin.endsWith('/') ? parsed.origin : parsed.origin + '/')
      : parsed.href

    return {
      ok: true,
      url: parsed.href,
      origin: parsed.origin,
      hostname: parsed.hostname,
      protocol: parsed.protocol,
      connection: connectionForPage(pageUrl),
      permissions,
      permissionMeta: permissionsShownFor(parsed.href),
      canEditPermissions: parsed.originOk,
      // Clear site data clears it for every added app, and the panel says so.
      sharedData: parsed.sharedData,
      cookies: {
        count: await cookieCount(store.session, cookieUrl)
      },
      privacy: await getPrivacyStatus(event)
    }
  })

  ipcMain.handle('site-info-set-permission', async (event, payload = {}) => {
    if (!isTrustedSiteInfoSender(event)) {
      return { ok: false, error: 'unauthorized' }
    }
    const { origin, permission, state } = payload
    return setPermission(origin, permission, state, storeFor(event, session))
  })

  ipcMain.handle('site-info-reset-permissions', async (event, origin) => {
    if (!isTrustedSiteInfoSender(event)) {
      return { ok: false, error: 'unauthorized' }
    }
    if (!isValidOrigin(origin)) {
      return { ok: false, error: 'invalid origin' }
    }
    return { ok: true, cleared: resetPermissionsForOrigin(origin, storeFor(event, session)) }
  })

  ipcMain.handle('site-info-clear-data', async (event, origin) => {
    if (!isTrustedSiteInfoSender(event)) {
      return { ok: false, error: 'unauthorized' }
    }
    if (!isValidOrigin(origin)) {
      return { ok: false, error: 'invalid origin' }
    }
    try {
      // Chromium keeps site data by web origin, which for an added app is the
      // one all added apps share, not its key.
      await storeFor(event, session).session.clearStorageData({ origin: storageOriginFor(origin), storages: SITE_STORAGES })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err?.message || 'clear failed' }
    }
  })
}
