import { app, session, protocol as globalProtocol, ipcMain, BrowserWindow, Menu, webContents, shell, safeStorage, dialog, net } from 'electron' // eslint-disable-line no-unused-vars
import { createLogger } from './logger.js'
import fs from 'fs/promises'
import path from 'path'
import { pathToFileURL } from 'url'
import crypto from 'crypto'
import { createHandler as createBrowserHandler } from './protocols/peersky-protocol.js'
import { createHandler as createBrowserThemeHandler } from './protocols/theme-handler.js'
import { createHandler as createIPFSHandler, warmupIPFS, suspendIPFS } from './protocols/ipfs-handler.js'
import { createHandler as createHyperHandler, warmupHyper, suspendHyper, getPeerChatRooms } from './protocols/hyper-handler.js'
import { createHandler as createHSHandler, MAX_DOCUMENT_SIZE } from './protocols/hs-handler.js'
import { createHandler as createWeb3Handler } from './protocols/web3-handler.js'
import { createHandler as createFileHandler } from './protocols/file-handler.js'
import { downloadFileUrl } from './download-file-url.js'
import { attachTrackpadZoom, handlePinchZoom } from './trackpad-zoom.js'
import { setupTabDialogs } from './tab-dialogs.js'
import { setupSerialPorts } from './serial-ports.js'
import { setupHttpAuth, noteSignInChallenge } from './http-auth.js'
import { setupPageDialogs } from './page-dialogs.js'
import { appMenuShortcut, reservedTabShortcut, tabBarCall } from './tab-shortcuts.js'
import { RecentlyClosed } from './recently-closed.js'
import { followHistoryRedirect } from './history-address.js'
import { stepTabHistory } from './history-nav.js'
import { watchLeaving, registerTabClosing } from './leave-site.js'
import { darkenRawTextPages } from './raw-text-pages.js'
import { noteUnplayableSound } from './media-sound-notes.js'
import { applyPasswordStore, choosePasswordStore } from './linux-keyring.js'
import { sealFilesAtRest } from './backup/sealed-file.js'
import { PRIVATE_DRIVE_KEY_FILE } from './backup/private-drive-key.js'
import { PRIVATE_HYPERDRIVE_REGISTRY_FILE } from './protocols/private-hyperdrive-registry.js'
import { DEVICE_SYNC_FILE } from './protocols/device-sync-state.js'
import { createHandler as createBittorrentHandler, setupBittorrentIpc, shutdownBittorrent, warmupBittorrent, setTorrentProxies, setTorrentProxyCredentials, setProxyLogin } from './protocols/bittorrent-handler.js'
import { watchExtensionProxy, extensionProxyCredentials } from './protocols/bt/vpn-watch.js'
import { restoreSavedProxy, logInToProxy } from './extensions/services/proxy-settings.js'
import { chromeLikeUserAgent } from './user-agent.js'
import { ipfsOptions, hyperOptions } from './protocols/config.js'
import { gateRequest, stampVetted, requireVetted, frameUrlOf } from './protocols/request-gate.js'
import { privateWindowHandlers } from './protocols/hyper-uploads.js'
import { createMenuTemplate } from './actions.js'
import WindowManager from './window-manager.js'
import settingsManager, { runPendingP2PReset } from './settings-manager.js'
import p2pAppRegistry from './p2p-app-registry.js'
import { setWindowManager } from './context-menu.js'
import { registerNavigationRestore } from './navigation-restore.js'
import { isBuiltInSearchEngine } from './search-engine.js'
import { configureWebSearch } from './llm/index.js'
import { readAddresses } from './llm/read-address.js'
import { setupAiImageIpc, shutdownAiImages } from './llm/image/ipc.js'
import { setupVoiceIpc } from './llm/voice/ipc.js'
import { shutdownVoice } from './llm/voice/index.js'
import './llm/memory.js'
import { aiChatStore } from './llm/chat-store-ipc.js'
import { setupAgentsIpc } from './llm/agents/ipc.js'
import { setupFolderIpc } from './llm/folder/ipc.js'
import { setupHomeAskIpc } from './llm/home-ask.js'
import { setupSiteIpc } from './llm/site-server.js'
import { upgradeBeforeReady, importOldChats } from './llm/ai-chat-upgrade.js'
import { setupAutoUpdater, checkForUpdatesNow } from './auto-updater.js'
import { urlFromArgv, queueLaunchUrl, startDeliveringLaunchUrls } from './launch-url.js'
import { OPEN_IN_P2PMD_FLAG, filesFromArgv, readFileForNote, keepOpenedFile, p2pmdPageForOpenedFile } from './open-in-p2pmd.js'

// Import and initialize extension system
import extensionManager from './extensions/index.js'
import { setupExtensionIpcHandlers } from './extensions/extensions-ipc.js'
import { BLOCKED_SCHEME, BLOCKED_SCHEME_PRIVILEGES, answerBlockedCall, blockedCallHandler } from './extensions/blocked-requests.js'
import { getBrowserSession, getIncognitoSession, INCOGNITO_PARTITION, usePersist } from './session.js'
import { setupIncognitoPermissionHandler, setupPermissionHandler, requestSitePermission, permissionOriginFromUrl, savedAnswerFor } from './permissions.js'
import { setupSiteInfoIpc } from './site-info-ipc.js'
import { setErrorPageKey } from './utils.js'
import { startPeerChatPresence } from './peerchat-presence.js'
import { setupAiMeshIpc, warmupAiMesh, shutdownAiMesh } from './llm/mesh.js'
import { applyStatDisplaySettings, setStatDownloads, setupStatDisplayIpc, stopStatDisplay } from './stat-display/index.js'
import { setupDevToolsDock } from './devtools-dock.js'
import { setupP2pmdPdfExportIpc } from './pages/p2p/p2pmd/pdf-export-ipc.js'
import { setupBackupIpc } from './backup/ipc.js'
import { setupDeviceSyncIpc } from './protocols/device-sync-ipc.js'
import { setupAppBadgesIpc } from './p2p-app-badges.js'
import { setupHyperdriveViewsIpc } from './protocols/hyperdrive-views-ipc.js'
import { setupPeerTunesKeepIpc } from './protocols/peertunes-keep-ipc.js'
import { assertCaller } from './backup/ipc-caller.js'
import backupManager from './backup/backup-manager.js'
import { downloadBackupFromAddress } from './backup/p2p-backup.js'

const log = createLogger('main')

// Electron 43 can put a waking extension's service worker into the spare
// renderer Chromium warms up for link prefetching, then refuse it and stop
// the whole app (SIGTRAP, "Unsuitable process reused for site"). Clicking
// around a busy site with the preinstalled MV3 extensions is enough. Electron
// 44 fixes it (electron/electron#53144); until then, prefetch gets no spare.
app.commandLine.appendSwitch('enable-features', 'PrefetchUseContentRefactor:start_spare_renderer/false')

// Chrome's user agent, with PeerSky inside the platform part (user-agent.js):
// sites read Electron's added tokens as an unknown browser.
app.userAgentFallback = chromeLikeUserAgent(app.userAgentFallback, app.getVersion())

// On a Linux desktop Electron does not know, the system keyring chosen at an
// earlier start (linux-keyring.js). Set before the app is ready, or it is not
// used.
applyPasswordStore(app.commandLine, { userDataDir: app.getPath('userData') })

const P2P_PROTOCOL = {
  standard: true,
  secure: true,
  allowServiceWorkers: true,
  supportFetchAPI: true,
  bypassCSP: false,
  corsEnabled: true,
  stream: true
}

const WEB3_PROTOCOL = {
  standard: false,
  secure: true,
  allowServiceWorkers: true,
  supportFetchAPI: true,
  bypassCSP: false,
  corsEnabled: true,
  stream: true
}

const BROWSER_PROTOCOL = {
  standard: true,
  secure: true,
  allowServiceWorkers: false,
  supportFetchAPI: true,
  bypassCSP: false,
  corsEnabled: true
}

const FILE_PROTOCOL = {
  standard: true,
  secure: false,
  allowServiceWorkers: false,
  supportFetchAPI: true,
  bypassCSP: true,
  corsEnabled: true,
  stream: true
}

// No service worker: one registered by a page in a torrent could answer for the
// torrent's own page, which gets the torrent controls.
const BT_PROTOCOL = {
  ...P2P_PROTOCOL,
  allowServiceWorkers: false
}

// Magnet URIs are just identifiers that redirect to bt:// — minimal privileges
const MAGNET_PROTOCOL = {
  standard: false,
  secure: false,
  allowServiceWorkers: false,
  supportFetchAPI: false,
  bypassCSP: false,
  corsEnabled: true
}

let windowManager = null
let recentlyClosed = null

const trustedUIWebContents = new Set()

app.on('browser-window-created', (event, win) => {
  const wcId = win.webContents.id
  trustedUIWebContents.add(wcId)
  win.webContents.once('destroyed', () => trustedUIWebContents.delete(wcId))
})

handlePinchZoom(ipcMain)

// A site's sign-in, and a page's alert(), confirm() and prompt(), come up
// over its tab (http-auth.js, page-dialogs.js), drawn by the window that
// holds the tab (tab-dialogs.js).
setupTabDialogs()
setupHttpAuth()
setupPageDialogs()

app.on('web-contents-created', (event, wc) => {
  const wcId = wc.id
  attachTrackpadZoom(wc)
  // A window's own page, the tab strip and the address bar: the app menu's
  // keys on Windows and Linux. A tab's page is handled on its own.
  if (wc.getType() === 'window') {
    wc.on('before-input-event', (event, input) => {
      if (!appMenuShortcut(input) || !windowManager?.findWindowBySenderId(wc.id)) return
      event.preventDefault()
      showAppMenu(BrowserWindow.fromWebContents(wc))
    })
  }
  if (wc.getType() === 'webview') {
    followHistoryRedirect(wc)
    darkenRawTextPages(wc)
    noteUnplayableSound(wc)
    watchLeaving(wc)
  }
  wc.on('did-navigate', (e, url) => {
    if (url.startsWith('peersky://downloads')) {
      trustedUIWebContents.add(wcId)
    } else {
      if (!BrowserWindow.fromWebContents(wc)) {
        trustedUIWebContents.delete(wcId)
      }
    }
  })
  wc.once('destroyed', () => trustedUIWebContents.delete(wcId))
})

const webviewTabShortcutNavAttached = new WeakSet()

// Chrome's tab shortcuts a page never keeps, such as Cmd+Shift+T and
// Ctrl+Tab, are taken from it before it has them (tab-shortcuts.js). Escape
// stops a page still loading, and the page has the key too.
function attachWebviewTabShortcutNav (wc) {
  if (!wc || wc.isDestroyed()) return
  if (typeof wc.getType !== 'function' || wc.getType() !== 'webview') return
  if (webviewTabShortcutNavAttached.has(wc)) return
  webviewTabShortcutNavAttached.add(wc)

  const runOnShell = (script) => {
    const win = BrowserWindow.fromWebContents(wc)
    if (!win || win.isDestroyed()) return
    const shellWc = win.webContents
    if (shellWc.isDestroyed()) return
    shellWc.executeJavaScript(script).catch(() => {})
  }

  wc.on('before-input-event', (event, input) => {
    if (appMenuShortcut(input)) {
      event.preventDefault()
      showAppMenu(BrowserWindow.fromWebContents(wc))
      return
    }
    const shortcut = reservedTabShortcut(input)
    if (!shortcut) return
    event.preventDefault()
    runOnShell(tabBarCall(shortcut.method, ...shortcut.args))
  })
}

// The app menu, rebuilt when what it shows changes: the History menu lists the
// tabs closed in the window in front, and the windows closed
// (recently-closed.js). Changes come in bursts, so one rebuild covers each.
let menuRefreshTimer = null
function refreshAppMenu () {
  clearTimeout(menuRefreshTimer)
  menuRefreshTimer = null
  if (!windowManager) return
  Menu.setApplicationMenu(Menu.buildFromTemplate(createMenuTemplate(windowManager, recentlyClosed)))
}
function refreshAppMenuSoon () {
  if (menuRefreshTimer) return
  menuRefreshTimer = setTimeout(refreshAppMenu, 50)
}

/**
 * Windows and Linux: a PeerSky window has no menu bar, so the app menu opens
 * from the PeerSky button at its top left (pages/titlebar.js), or with F10,
 * Alt+F or Alt+E, as Chrome's does there. point is where in the window, or the
 * button's place when it is not given.
 */
function showAppMenu (win, point = null) {
  if (process.platform === 'darwin' || !win || win.isDestroyed()) return
  if (!windowManager?.findWindowBySenderId(win.webContents.id)) return
  const [width, height] = win.getContentSize()
  const inside = (value, limit) => Math.round(Math.min(Math.max(Number(value) || 0, 0), Math.max(limit - 1, 0)))
  const at = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : { x: 0, y: 38 }
  Menu.buildFromTemplate(createMenuTemplate(windowManager, recentlyClosed))
    .popup({ window: win, x: inside(at.x, width), y: inside(at.y, height) })
}

// The PeerSky button asks, from a window's own page only.
ipcMain.on('show-app-menu', (event, point) => {
  if (event.sender.getType() !== 'window') return
  showAppMenu(BrowserWindow.fromWebContents(event.sender), point)
})

// A page is a process of its own, so the window's tabs never see a pointer
// that goes from a tab straight into it: the tab's card came up over the page
// a few seconds later. The window is told when the pointer is in a page, at
// most four times a second.
const webviewPointerNoticeAttached = new WeakSet()

function attachWebviewPointerNotice (wc) {
  if (!wc || wc.isDestroyed()) return
  if (typeof wc.getType !== 'function' || wc.getType() !== 'webview') return
  if (webviewPointerNoticeAttached.has(wc)) return
  webviewPointerNoticeAttached.add(wc)

  let toldAt = 0
  wc.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type !== 'mouseMove' && mouse.type !== 'mouseEnter') return
    const now = Date.now()
    if (now - toldAt < 250) return
    toldAt = now
    const host = wc.hostWebContents
    if (host && !host.isDestroyed()) host.send('page-pointer')
  })
}

globalProtocol.registerSchemesAsPrivileged([
  { scheme: 'peersky', privileges: BROWSER_PROTOCOL },
  { scheme: 'browser', privileges: BROWSER_PROTOCOL },
  { scheme: 'ipfs', privileges: P2P_PROTOCOL },
  { scheme: 'ipns', privileges: P2P_PROTOCOL },
  { scheme: 'pubsub', privileges: P2P_PROTOCOL },
  { scheme: 'hyper', privileges: P2P_PROTOCOL },
  { scheme: 'hs', privileges: P2P_PROTOCOL },
  { scheme: 'web3', privileges: WEB3_PROTOCOL },
  { scheme: 'file', privileges: FILE_PROTOCOL },
  { scheme: 'bittorrent', privileges: BT_PROTOCOL },
  { scheme: 'bt', privileges: BT_PROTOCOL },
  { scheme: 'magnet', privileges: MAGNET_PROTOCOL },
  { scheme: 'webtorrent', privileges: MAGNET_PROTOCOL },
  { scheme: BLOCKED_SCHEME, privileges: BLOCKED_SCHEME_PRIVILEGES }
])

/**
 * The shell window's webContents id behind a download, given whatever started
 * it. Downloads usually come from a webview guest, whose owning window has to
 * be resolved through its host.
 *
 * @param {Electron.WebContents} [wc]
 * @returns {number|null}
 */
function shellWebContentsIdFor (wc) {
  if (!wc || wc.isDestroyed?.()) return null
  try {
    const direct = BrowserWindow.fromWebContents(wc)
    if (direct && !direct.isDestroyed()) return direct.webContents.id
    const host = wc.hostWebContents
    if (host && !host.isDestroyed()) return host.id
  } catch (_) { }
  return null
}

// Whether a window's shell, or a page inside it, belongs to an incognito window.
function isIncognitoContents (wc) {
  return windowManager?.findWindowByWebContentsId(shellWebContentsIdFor(wc))?.incognito === true
}

// One process per profile. A second launch, which is how Windows and Linux
// hand over a link or a taskbar "new window", forwards its argv to the owner
// and exits instead of booting a rival on the same profile.
const isPrimaryInstance = app.requestSingleInstanceLock()
if (!isPrimaryInstance) {
  console.log('[launch] another Peersky instance owns this profile; forwarding and quitting')
  app.exit(0)
}

// AI Chat's chats from before it had its own store, in its page's storage:
// read at the first start of this version, wiped from those files at the
// next. Both before Chromium opens that folder, which it does for the first
// page (ai-chat-upgrade.js).
const oldAiChats = isPrimaryInstance
  ? upgradeBeforeReady(app.getPath('userData'), { log: (line) => log.info(`[startup] ${line}`) })
  : null

// One message at a time, however many files were picked.
let fileNotice = Promise.resolve()

const FILE_NOT_OPENED = {
  'not-text': 'It is not a text file. P2PMD opens text files, such as .md and .txt.',
  'too-big': `It is larger than ${MAX_DOCUMENT_SIZE / (1024 * 1024)} MB, the most a note can hold.`
}

function tellFileNotOpened ({ name, error }) {
  fileNotice = fileNotice.then(async () => {
    await app.whenReady()
    focusAnyWindow()
    const win = BrowserWindow.getFocusedWindow() || windowManager?.all[0]?.window
    const options = {
      type: 'warning',
      buttons: ['OK'],
      message: `Can't open ${name} in P2PMD`,
      detail: FILE_NOT_OPENED[error] || 'The file could not be read.'
    }
    await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  }).catch((err) => log.warn('[open-file] could not show the message:', err?.message || err))
}

// A file the OS asks Peersky to open becomes a new P2PMD note with its text
// (open-in-p2pmd.js). It is read now and its tab opens once a window can take
// one, like a launch link. Without the flag, a path in argv may be no file at
// all, so a path that is not a file is passed over without a message.
//
// A web page opens as one, as in any browser: Open With in Finder offers
// Peersky for every text file, pages included. Only "Open with P2PMD" itself
// makes a note of a page's source.
const WEB_PAGE_FILE = /\.(html?|xhtml|shtml|svg)$/i

async function openFileInP2pmd (filePath, { explicit = true, asNote = false } = {}) {
  if (!asNote && WEB_PAGE_FILE.test(filePath)) {
    queueLaunchUrl(pathToFileURL(filePath).href)
    return
  }
  try {
    const file = await readFileForNote(filePath, { maxBytes: MAX_DOCUMENT_SIZE })
    if (!file.error) {
      queueLaunchUrl(p2pmdPageForOpenedFile(keepOpenedFile(file)))
      return
    }
    if (!explicit && (file.error === 'missing' || file.error === 'not-a-file')) return
    log.warn('[open-file] not opened in P2PMD:', file.error)
    tellFileNotOpened(file)
  } catch (error) {
    log.error('[open-file] failed:', error?.message || error)
  }
}

// Whether argv named any files to open.
function openFilesFromArgv (argv, cwd) {
  const files = filesFromArgv(argv, { cwd, devRun: process.defaultApp === true })
  const explicit = argv.includes(OPEN_IN_P2PMD_FLAG)
  for (const file of files) openFileInP2pmd(file, { explicit, asNote: explicit })
  return files.length > 0
}

app.on('second-instance', (_event, argv, workingDirectory) => {
  const url = urlFromArgv(argv)
  const openingFiles = openFilesFromArgv(argv, workingDirectory)
  if (url) {
    queueLaunchUrl(url)
  } else if (openingFiles) {
    // Each note's tab focuses its window too, once the file is read.
    focusAnyWindow()
  } else if (argv.includes('--incognito') && windowManager) {
    openIncognitoWindow()
  } else if (argv.includes('--new-window') && windowManager) {
    windowManager.open({})
  } else {
    focusAnyWindow()
  }
})

// macOS only ever hands over a scheme the bundle declares, so the argv
// allowlist would add nothing here and would drop declared schemes it omits.
app.on('open-url', (event, url) => {
  event.preventDefault()
  queueLaunchUrl(url)
})

// macOS hands files over here instead of in argv: Open With in Finder, a file
// dropped on the Dock icon. Like open-url, this can come before ready.
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  openFileInP2pmd(filePath)
})

queueLaunchUrl(urlFromArgv(process.argv))
if (isPrimaryInstance) openFilesFromArgv(process.argv, process.cwd())

// Settles once the incognito session has its protocol handlers.
let incognitoReady = null

function openIncognitoWindow () {
  Promise.resolve(incognitoReady).then(() => windowManager.open({ incognito: true, isMainWindow: false }))
}

function focusAnyWindow () {
  const win = BrowserWindow.getFocusedWindow() || windowManager?.all[0]?.window
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.focus()
}

// The shell page buffers this until its tab bar exists, so the only race left
// is a renderer that has not started loading yet.
function openLaunchUrl (url) {
  const win = BrowserWindow.getFocusedWindow() || windowManager?.all[0]?.window
  if (!win || win.isDestroyed()) {
    windowManager?.open({ url })
    return
  }
  const send = () => win.webContents.send('add-tab-from-main', url)
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
  if (win.isMinimized()) win.restore()
  win.focus()
}

app.whenReady().then(async () => {
  if (!isPrimaryInstance) return
  const bootStartedAt = Date.now()
  windowManager = new WindowManager()
  recentlyClosed = new RecentlyClosed({ windowManager, onChange: refreshAppMenuSoon })
  recentlyClosed.setup()
  windowManager.onWindowClosed = (window) => recentlyClosed.windowClosed(window)
  // The History menu lists the tabs closed in the window in front.
  app.on('browser-window-focus', (_event, win) => {
    recentlyClosed.windowFocused(win)
    refreshAppMenuSoon()
  })

  // Set the WindowManager instance in context-menu.js
  setWindowManager(windowManager)

  // Registered before the awaits below: this handler used to sit at the end of
  // this block, so anything rejecting earlier left Settings invoking a channel
  // that was never registered. checkForUpdatesNow reports 'not-initialized'
  // until the updater is up, so registering it early is safe.
  ipcMain.handle('check-for-updates', () => {
    return checkForUpdatesNow()
  })

  // A Reset P2P Data asked for before the restart, while nothing holds the
  // stores open yet.
  const resetNow = await runPendingP2PReset().catch((error) => log.error('[startup] P2P reset failed:', error?.message || error))

  // Get consistent session for protocols and extensions
  const userSession = getBrowserSession()

  // Everything the first window needs before it can paint, run together rather
  // than one after another. Each of these is independent: protocol handlers,
  // the p2p app registry behind peersky:// app pages, the settings that decide
  // onboarding vs. restore, and the permission handler.
  // Settled, not all: a browser whose protocols failed to register is still a
  // browser that must be able to update itself to a build where they work.
  // The private drive key and the names of private files, locked with the
  // system's safe storage before anything reads them (sealed-file.js).
  // What AI remembers (llm.json) and the key to AI Chat's chats too.
  await sealFilesAtRest(app.getPath('userData'), [PRIVATE_DRIVE_KEY_FILE, PRIVATE_HYPERDRIVE_REGISTRY_FILE, DEVICE_SYNC_FILE, 'llm.json', 'ai-chat/key.json', 'ai-chat/agents/key.json'])
    .then((sealed) => { if (sealed.length) log.info('[startup] locked with safe storage:', sealed.join(', ')) })
    .catch((error) => log.warn('[startup] could not lock private files:', error?.message || error))
  // AI Chat's old chats, read before the app was ready, go into its store
  // before any page can ask for them; after a Reset P2P Data they are only
  // wiped.
  await importOldChats(app.getPath('userData'), resetNow === true && oldAiChats ? {} : oldAiChats, aiChatStore(), { log: (line) => log.info(`[startup] ${line}`) })
    .catch((error) => log.warn('[startup] could not move AI Chat\'s old chats:', error?.message || error))

  // Electron fell back to its built-in password on this Linux desktop: if the
  // keyring is open, it is used from the next start (linux-keyring.js). Asked
  // once the window is up, so the question never holds up the first paint.
  if (process.platform === 'linux') {
    setTimeout(() => {
      let backend = null
      try { backend = safeStorage.getSelectedStorageBackend() } catch {}
      if (choosePasswordStore({ userDataDir: app.getPath('userData'), backend })) {
        log.info('[startup] the system keyring is open: private keys are locked with it from the next start')
      }
    }, 10000).unref?.()
  }

  const startupTasks = [
    ['protocols', setupProtocols(userSession)],
    ['p2p app registry', p2pAppRegistry.init()],
    ['settings', settingsManager.loadSettings()],
    ['permission handler', setupPermissionHandler(userSession)]
  ]
  setupSerialPorts(userSession)
  const startupResults = await Promise.allSettled(startupTasks.map(([, task]) => task))
  startupResults.forEach((result, index) => {
    if (result.status === 'rejected') {
      log.error(`[startup] ${startupTasks[index][0]} failed:`, result.reason?.stack || result.reason)
    }
  })

  // Started here, right after settings load, rather than at the end of this
  // block: anything failing later used to leave the updater uninitialised, so
  // the build could never update itself out of the broken state.
  setupAutoUpdater(async () => {
    windowManager.setQuitting(true)
    windowManager.stopSaver()
    // saveFinal, not saveCompleteState: all three shutdown savers share the one
    // queue, or two of them can write the same temp files at once.
    await windowManager.saveFinal()
  })

  p2pAppRegistry.setupIpc({ checkForAppUpdate: checkForUpdatesNow })
  installExtensionWebRequestBridge(userSession)
  setupBittorrentIpc()
  // Torrents follow a VPN extension's proxy, as pages do, and get its login
  // from the extension the way the browser does. Set up before extensions
  // load, so the first proxy a VPN sets is seen.
  const extensionProxy = watchExtensionProxy(userSession, (proxies) => {
    setTorrentProxies(proxies)
    if (proxies.length) logInToVpnProxy()
  })
  setTorrentProxyCredentials((proxy, info) =>
    extensionProxyCredentials(extensionManager.electronChromeExtensions?.api?.webRequest, proxy, info))
  setProxyLogin(logInToVpnProxy)
  // AI Chat's web search goes the way pages go, through a VPN extension's
  // proxy, and logs in to it the same way.
  configureWebSearch({ session: userSession, logIn: logInToVpnProxy, track: readAddresses })
  // Picture and voice model downloads go the same way.
  setupAiImageIpc({ session: userSession, logIn: logInToVpnProxy })
  setupVoiceIpc({ session: userSession, logIn: logInToVpnProxy })

  // Resolves once extensions have loaded, for logging in to a VPN's proxy.
  let markExtensionsLoaded
  const extensionsLoaded = new Promise((resolve) => { markExtensionsLoaded = resolve })

  // The browser's own fetches (the updater's, a torrent file's) cannot answer
  // a VPN proxy's login the way pages do. Once one request has, theirs go
  // through (extensions/services/proxy-settings.js). Tried again a few times:
  // the extension may not listen for logins the moment it loads.
  let loggingIn = null
  function logInToVpnProxy () {
    loggingIn = loggingIn || (async () => {
      await extensionsLoaded
      for (const delay of [0, 1000, 1000, 2000, 2000, 4000, 8000, 15000]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
        if (!(await extensionProxy.current()).length) return false
        const loggedIn = await logInToProxy({
          request: (options) => net.request({ ...options, session: userSession }),
          credentialsFor: async (authInfo) => {
            // The extension's login goes to its own proxy only.
            const host = String(authInfo.host || '').toLowerCase().replace(/^\[|\]$/g, '')
            const proxies = await extensionProxy.current()
            if (!proxies.some((p) => p.host === host && p.port === authInfo.port)) return null
            return extensionProxyCredentials(extensionManager.electronChromeExtensions?.api?.webRequest,
              { host, port: authInfo.port }, { realm: authInfo.realm, target: { host: 'github.com', port: 443 } })
          }
        })
        if (loggedIn) {
          log.info('[vpn] the browser\'s own requests are logged in to the VPN extension\'s proxy')
          return true
        }
      }
      log.warn('[vpn] could not log in to the VPN extension\'s proxy: the browser\'s own requests may fail until a page does')
      return false
    })().finally(() => { loggingIn = null })
    return loggingIn
  }
  // The proxy a VPN extension had set before the restart is back before any
  // window opens, and torrents know it, so no tab or torrent connects without
  // it in the meantime (extensions/services/proxy-settings.js).
  await restoreSavedProxy(userSession, app.getPath('userData'))
    .then((saved) => saved && extensionProxy.check())
    .catch((error) => log.warn('[startup] could not restore the VPN extension\'s proxy:', error?.message || error))
  setupBackupIpc({ getTabs: () => windowManager.getTabs(), saveTabs: () => windowManager.saveOpened(true) })
  setupDeviceSyncIpc()
  setupHyperdriveViewsIpc()
  setupPeerTunesKeepIpc()
  // The counts on the apps in the home page's bar.
  setupAppBadgesIpc({ userDataDir: app.getPath('userData'), peerChatRooms: getPeerChatRooms })
  // The Peer Stat Display's page, and Settings listing displays for it.
  setupStatDisplayIpc()
  setupSiteInfoIpc(userSession)
  setupDevToolsDock()
  // People in a PeerChat room see a yellow dot while you are away.
  startPeerChatPresence()
  setupAiMeshIpc()
  // AI Chat's agents, for AI Chat alone (src/llm/agents/ipc.js).
  setupAgentsIpc()
  // A folder AI Chat may work in, for one chat (src/llm/folder/ipc.js).
  setupFolderIpc()
  // A question from the home page's Local AI bar, for AI Chat in that tab.
  setupHomeAskIpc()
  // Open in new window for a site AI Chat made, in a window like the chat's.
  setupSiteIpc({ openWindow: (url, owner) => windowManager?.open({ url, newWindow: true, incognito: isIncognitoContents(owner) }) })

  userSession.on('will-download', handleDownload({ incognito: false }))
  incognitoReady = setupIncognitoSession().catch((error) => log.error('[startup] incognito session failed:', error?.stack || error))

  function handleDownload ({ incognito }) {
    return (event, item, sessionWebContents) => {
      const downloadId = crypto.randomUUID()
      // The shell window that started this download. Progress goes to every
      // window so an open popup or the downloads page stays current, but only
      // this one may pop the panel open.
      const originWindowWcId = shellWebContentsIdFor(sessionWebContents)

      // An incognito download is shown in incognito windows only, and any other
      // download only outside them.
      item.incognito = incognito
      activeDownloadItems.set(downloadId, item)

      const broadcastProgress = (state, forcePaused = null) => {
        const data = {
          id: downloadId,
          filename: item.getFilename(),
          received: item.getReceivedBytes(),
          total: item.getTotalBytes(),
          state,
          isPaused: forcePaused !== null ? forcePaused : item.isPaused(),
          canResume: item.canResume(),
          percent: item.getTotalBytes()
            ? Math.round((item.getReceivedBytes() / item.getTotalBytes()) * 100)
            : 0
        }

        trustedUIWebContents.forEach((id) => {
          const wc = webContents.fromId(id)
          if (wc && !wc.isDestroyed()) {
            if (isIncognitoContents(wc) !== incognito) return
            wc.send('download-progress', { ...data, isOrigin: id === originWindowWcId })
          } else {
            trustedUIWebContents.delete(id)
          }
        })
      }

      item.manualBroadcast = broadcastProgress

      const progressInterval = setInterval(() => {
        if (item.getState() === 'progressing') {
          broadcastProgress(item.getState())
        }
      }, 100)

      item.on('done', async (event, state) => {
        clearInterval(progressInterval)

        activeDownloadItems.delete(downloadId)
        broadcastProgress(state)

        if (state === 'completed') {
          const downloadInfo = {
            id: downloadId,
            filename: item.getFilename(),
            // With no known size the total stays 0, so keep what arrived.
            size: item.getTotalBytes() || item.getReceivedBytes(),
            timestamp: Date.now(),
            savePath: item.getSavePath(),
            url: item.getURL()
          }
          if (!incognito) await saveDownloadHistory(downloadInfo)
        }
      })
    }
  }

  // An incognito window's pages run in a session that lives in memory. It
  // gets the same protocol handlers and request gate as the normal one, and
  // no extensions, so nothing done there is kept or seen by them. Downloads
  // still land in the downloads folder, but no record of them is kept. Its
  // handlers mark each request a private window's, so the Peer Stat Display
  // never names what it uploads.
  async function setupIncognitoSession () {
    const incognito = getIncognitoSession()
    registerProtocolHandlers(incognito.protocol, privateWindowHandlers(await protocolHandlers))
    installRequestGate(incognito, { incognito: true })
    setupIncognitoPermissionHandler(incognito)
    setupSerialPorts(incognito)
    incognito.on('will-download', handleDownload({ incognito: true }))
  }

  // Global webview partition alignment and security hardening
  app.on('web-contents-created', (_e, wc) => {
    attachWebviewTabShortcutNav(wc)
    attachWebviewPointerNotice(wc)
    wc.on('will-attach-webview', (_event, webPreferences, params) => {
      // Pages in an incognito window get the in-memory session. Electron reads
      // the partition from webPreferences, which it fills in before this event.
      if (windowManager?.findWindowByWebContentsId(wc.id)?.incognito) webPreferences.partition = INCOGNITO_PARTITION
      else if (usePersist()) params.partition = 'persist:peersky'

      // Basic hardening for webviews (safe defaults)
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      // A page that names no character set is read as UTF-8, as nearly every
      // page is today, not as Latin-1.
      webPreferences.defaultEncoding = 'UTF-8'
    })
  })

  // The extension system loads every installed extension into the session, one
  // at a time, which is the slowest thing at startup and nothing the first
  // paint depends on. Let it run alongside window creation. Registrations that
  // arrive before it finishes are queued by ExtensionManager.addWindow and
  // flushed once the extension host exists, so a webview that attaches during
  // this window is not lost.
  const extensionsInitializing = extensionManager.initialize({ app, session: userSession })

  // Registered now, not when initialize() resolves: the first window asks for
  // its browser actions the moment it loads, and every handler already waits on
  // initialize() itself. Registering them late made those calls reject.
  setupExtensionIpcHandlers(extensionManager)

  const extensionsReady = extensionsInitializing
    .then(() => log.info(`Extension system initialized in ${Date.now() - bootStartedAt}ms`))
    .catch((error) => log.error('Failed to initialize extension system:', error))
  extensionsReady.then(markExtensionsLoaded)

  // Check for --new-window argument (from Windows taskbar jump list)
  const hasNewWindowArg = process.argv.includes('--new-window')
  const hasIncognitoArg = process.argv.includes('--incognito')

  const onboardingCompleted = settingsManager.settings.onboardingCompleted

  if (onboardingCompleted === false) {
    log.info('Onboarding not completed, loading onboarding window')
    windowManager.open({ url: 'peersky://onboarding', isMainWindow: true })
  } else {
    // Load saved windows or open a new one
    await windowManager.openSavedWindows()
    if (windowManager.all.length === 0 || hasNewWindowArg) {
      windowManager.open({ isMainWindow: windowManager.all.length === 0 })
    }
    if (hasIncognitoArg) openIncognitoWindow()
  }
  // Onboarding included: a link that arrives then opens beside it rather than
  // waiting for the user to finish.
  startDeliveringLaunchUrls(openLaunchUrl)

  // The Peer Stat Display, when Settings has it on (src/stat-display/),
  // after the first window so that window stays the app's first.
  setStatDownloads(() => [...activeDownloadItems.values()]
    .filter((item) => !item.incognito && item.getState() === 'progressing')
    .map((item) => ({ name: item.getFilename(), received: item.getReceivedBytes(), total: item.getTotalBytes(), paused: item.isPaused() })))
  applyStatDisplaySettings()

  // Register shortcuts from menu template (NOTE: all these shortcuts works on a window only if a window is in focus)
  refreshAppMenu()

  // Add diagnostics to main window after creation
  const mainWindow = windowManager.all[0]
  if (mainWindow?.window?.webContents) {
    mainWindow.window.webContents.on('did-fail-load', (_e, code, desc, url) =>
      log.error(JSON.stringify({ evt: 'did-fail-load', code, desc, url }))
    )
    mainWindow.window.webContents.on('render-process-gone', (_e, details) =>
      log.error(JSON.stringify({ evt: 'render-process-gone', details }))
    )

    // Runtime partition assertion (development only)
    if (usePersist()) {
      const partition = mainWindow.window.webContents.session.getPartition()
      if (partition !== 'persist:peersky') {
        throw new Error(`Session mismatch: expected 'persist:peersky', got '${partition}'`)
      }
      log.info('[Session] Runtime assertion passed: using persist:peersky')
    }
  }

  windowManager.startSaver()

  log.info(`First window opened ${Date.now() - bootStartedAt}ms after app ready`)

  // The shell is on screen now. Boot the p2p stack behind it, and only once the
  // first window has actually painted so the warm-up never competes with it.
  const firstWindow = windowManager.all[0]
  let warmupStarted = false
  const startWarmup = () => {
    if (warmupStarted) return
    warmupStarted = true
    warmP2PBackends()
    extensionsReady.then(() => {
      // Windows that opened while extensions were still loading show no browser
      // actions until they are told to look again.
      extensionManager.refreshBrowserActions()
    })
  }
  const firstWebContents = firstWindow?.window?.webContents
  if (firstWebContents && !firstWebContents.isDestroyed() && firstWebContents.isLoading()) {
    firstWebContents.once('did-finish-load', startWarmup)
    // A window that never finishes loading must not strand the p2p stack.
    setTimeout(startWarmup, 5000).unref?.()
  } else {
    startWarmup()
  }

  // Setup dock/taskbar menu for "New Window" option
  if (process.platform === 'darwin') {
    // macOS dock menu
    const dockMenu = Menu.buildFromTemplate([
      {
        label: 'New Window',
        click: () => {
          windowManager.open({ isMainWindow: false })
        }
      },
      {
        label: 'New Incognito Window',
        click: () => openIncognitoWindow()
      }
    ])
    app.dock.setMenu(dockMenu)
  } else if (process.platform === 'win32') {
    // Windows taskbar jump list
    app.setUserTasks([
      {
        program: process.execPath,
        arguments: '--new-window',
        iconPath: process.execPath,
        iconIndex: 0,
        title: 'New Window',
        description: 'Open a new browser window'
      },
      {
        program: process.execPath,
        arguments: '--incognito',
        iconPath: process.execPath,
        iconIndex: 0,
        title: 'New Incognito Window',
        description: 'Open a window that keeps no history, cookies or cache'
      }
    ])
  }
}).catch((error) => {
  log.error('[startup] failed during app initialization:', error?.stack || error)
})

// Introduce a flag to prevent multiple 'before-quit' handling
let isQuitting = false
const SHUTDOWN_TIMEOUT_MS = 8000
const P2P_CLOSE_TIMEOUT_MS = 4000
// Every graceful phase shares one budget, so their worst case cannot outrun the
// watchdog and leave the p2p close to be killed halfway.
const SHUTDOWN_BUDGET_MS = 12000
const FORCE_QUIT_TIMEOUT_MS = 15000

function withTimeout (promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    )
  ])
}

app.on('before-quit', async (event) => {
  if (isQuitting) {
    // A second Cmd+Q while the first shutdown is still closing p2p must not be
    // allowed through: the default quit would kill the process mid-close, which
    // is the crash this handler exists to avoid.
    event.preventDefault()
    return
  }

  if (app.isQuittingForUpdate) {
    // Session was already saved before quitAndInstall. Hard-exit now, since
    // process.exit hangs on p2p native handles.
    log.info('[quit] Update install — exiting')
    if (process.platform === 'darwin') {
      // macOS: Squirrel handles restart externally, so SIGKILL is safe.
      process.kill(process.pid, 'SIGKILL')
    } else {
      // Windows/Linux: app.exit(0) allows app.relaunch() to fire.
      app.exit(0)
    }
    return
  }

  event.preventDefault() // Defer the quit so we can shut p2p services down cleanly.

  log.info('Before quit: Saving window states...')

  isQuitting = true // Set the quitting flag

  // Absolute watchdog: p2p services (libp2p / hyperswarm / holesail) hold native
  // handles that can keep the process alive even after app.quit(), and Electron
  // stops pumping JS timers once a graceful quit begins. Schedule the hard exit
  // now, while the loop is still healthy, so the process is guaranteed to die
  // (this is what lets the installer swap the bundle on update). It is armed
  // before anything else is touched: the quit is already deferred and a second
  // one is refused, so a throw below this line with no watchdog would leave the
  // app impossible to quit at all.
  const forceQuit = setTimeout(() => {
    log.warn('[quit] Shutdown watchdog fired — force-exiting')
    process.exit(0)
  }, FORCE_QUIT_TIMEOUT_MS)
  forceQuit.unref?.()

  // Both flags, because saveOpened and saveWindowStates each check a different
  // one before deciding a window list is empty rather than merely torn down.
  windowManager.setQuitting(true)
  windowManager.shutdownInProgress = true
  windowManager.stopSaver()

  const deadline = Date.now() + SHUTDOWN_BUDGET_MS
  // Never hand a phase a zero budget: a spent budget would make withTimeout
  // reject on the next tick, which skips the phase rather than shortening it.
  const budgeted = (cap, floor) => Math.max(floor, Math.min(cap, deadline - Date.now()))

  // The session goes first. It is the only user data here, everything after it
  // is teardown, and giving it the budget last meant a slow extension shutdown
  // could leave it nothing and silently skip it.
  try {
    // saveCompleteState, not saveOpened: saveOpened refuses to run once
    // shutdownInProgress is set, which is set above so an empty window list is
    // never mistaken for "no session". Going through it here would silently
    // skip the final save and leave whatever the interval saver last wrote.
    await withTimeout(windowManager.saveFinal(), budgeted(SHUTDOWN_TIMEOUT_MS, 3000), 'Window state save')
    log.info('Window states saved successfully.')
  } catch (error) {
    log.error('Error saving window states on quit:', error)
  }
  // Windows are held closed while a shutdown save is in flight. Releasing that
  // here is what the removed window-manager handler used to do; without it the
  // guard could never clear and a window could not close during shutdown.
  windowManager.finalSaveCompleted = true

  // Shutdown BitTorrent — save state and kill worker before process exits
  try {
    shutdownBittorrent()
    log.info('BitTorrent shutdown successfully')
  } catch (error) {
    log.error('Error shutting down BitTorrent:', error)
  }

  // The board's light goes off, and a monitor's window closes.
  try {
    await withTimeout(stopStatDisplay(), 1000, 'Peer Stat Display stop')
  } catch (error) {
    log.error('Error stopping the Peer Stat Display:', error)
  }

  // The AI mesh worker stops its llama.cpp processes on the way out. It also
  // stops by itself if this process dies first, when the IPC channel closes.
  try {
    await withTimeout(shutdownAiMesh(), budgeted(SHUTDOWN_TIMEOUT_MS, 2500), 'AI mesh shutdown')
  } catch (error) {
    log.error('Error shutting down the AI mesh:', error)
  }

  // A picture being made stops; picture downloads keep what they have and
  // carry on next time. The voice worker stops, and voice downloads go.
  try {
    await withTimeout(shutdownAiImages(), budgeted(SHUTDOWN_TIMEOUT_MS, 1000), 'AI pictures shutdown')
  } catch (error) {
    log.error('Error shutting down AI pictures:', error)
  }
  try {
    await withTimeout(shutdownVoice(), budgeted(SHUTDOWN_TIMEOUT_MS, 1500), 'voice shutdown')
  } catch (error) {
    log.error('Error shutting down voice:', error)
  }

  // Shutdown extension system
  try {
    await withTimeout(extensionManager.shutdown(), budgeted(SHUTDOWN_TIMEOUT_MS, 1000), 'Extension shutdown')
    log.info('Extension system shutdown successfully')
  } catch (error) {
    log.error('Error shutting down extension system:', error)
  }

  // The session is safely on disk from here, so the p2p stack can be closed.
  // Exiting without this severs live libp2p sockets and a corestore mid-write,
  // which is what turned an ordinary quit into a crash report.
  const p2pBudget = budgeted(P2P_CLOSE_TIMEOUT_MS, 1000)
  await Promise.allSettled([
    withTimeout(suspendHyper({ recover: false }), p2pBudget, 'Hyper close')
      .catch((error) => log.error('Error closing Hyper on quit:', error)),
    withTimeout(suspendIPFS(), p2pBudget, 'IPFS close')
      .catch((error) => log.error('Error closing IPFS on quit:', error))
  ])
  log.info('[quit] P2P services closed')

  log.info('[quit] Shutdown complete — exiting')
  process.exit(0)
})

/**
 * Register every scheme the browser serves.
 *
 * The p2p backends (Helia, hyper-sdk, the WebTorrent worker) are started
 * lazily: each takes seconds to come up, and nothing on the first screen needs
 * them. Their handlers are registered here so a p2p:// URL entered a moment
 * later still resolves — it just starts the backend on the way through — and
 * warmP2PBackends() boots them in the background once the UI is up.
 */
// Created once and shared: the incognito session gets the same handlers, and
// creating them twice would start a second IPFS node.
let protocolHandlers = null

async function setupProtocols (session) {
  protocolHandlers = createProtocolHandlers(session)
  registerProtocolHandlers(session.protocol, await protocolHandlers)
}

async function createProtocolHandlers (session) {
  const isExtensionWriteAllowed = ({ extensionId, scheme }) =>
    extensionManager.isP2PWriteAllowed(extensionId, scheme)
  const lazy = true

  // Only a packaged app can take these: a dev run would register the bare
  // Electron binary, which opens Electron's welcome window instead of Peersky
  // and steals the schemes from the installed copy.
  if (app.isPackaged) {
    for (const scheme of ['peersky', 'browser', 'ipfs', 'ipns', 'hyper', 'hs', 'web3', 'bittorrent', 'bt', 'magnet', 'webtorrent']) {
      app.setAsDefaultProtocolClient(scheme)
    }
  } else {
    log.info('[protocols] dev run: not registering as scheme handler')
  }

  const [
    browserProtocolHandler,
    browserThemeHandler,
    ipfsProtocolHandler,
    hyperProtocolHandler,
    hsProtocolHandler,
    web3ProtocolHandler,
    fileProtocolHandler,
    bittorrentProtocolHandler
  ] = await Promise.all([
    createBrowserHandler(),
    createBrowserThemeHandler(),
    createIPFSHandler(ipfsOptions, session, { isExtensionWriteAllowed, lazy }),
    createHyperHandler(hyperOptions, { isExtensionWriteAllowed, lazy }),
    createHSHandler(),
    createWeb3Handler(),
    createFileHandler(),
    createBittorrentHandler({ lazy })
  ])
  return {
    browserProtocolHandler,
    browserThemeHandler,
    ipfsProtocolHandler,
    hyperProtocolHandler,
    hsProtocolHandler,
    web3ProtocolHandler,
    fileProtocolHandler,
    bittorrentProtocolHandler
  }
}

function registerProtocolHandlers (sessionProtocol, handlers) {
  const {
    browserProtocolHandler,
    browserThemeHandler,
    ipfsProtocolHandler,
    hyperProtocolHandler,
    hsProtocolHandler,
    web3ProtocolHandler,
    fileProtocolHandler,
    bittorrentProtocolHandler
  } = handlers
  sessionProtocol.handle('peersky', browserProtocolHandler)
  sessionProtocol.handle('browser', browserThemeHandler)
  sessionProtocol.handle('ipfs', requireVetted(ipfsProtocolHandler))
  sessionProtocol.handle('ipns', requireVetted(ipfsProtocolHandler))
  sessionProtocol.handle('pubsub', requireVetted(ipfsProtocolHandler))
  sessionProtocol.handle('hyper', requireVetted(hyperProtocolHandler))
  sessionProtocol.handle('hs', requireVetted(hsProtocolHandler))
  sessionProtocol.handle('web3', web3ProtocolHandler)
  sessionProtocol.handle('file', fileProtocolHandler)
  sessionProtocol.handle('bittorrent', requireVetted(bittorrentProtocolHandler))
  sessionProtocol.handle('bt', requireVetted(bittorrentProtocolHandler))
  sessionProtocol.handle('magnet', requireVetted(bittorrentProtocolHandler))
  sessionProtocol.handle('webtorrent', requireVetted(bittorrentProtocolHandler))
}

/**
 * Bring the p2p backends up in the background, after the UI is interactive.
 *
 * A user who opens a p2p:// URL straight away does not wait for this — the
 * protocol handlers start whatever they need themselves. This only means the
 * common case (opening one a few seconds in) finds the swarm already joined.
 */
function warmP2PBackends () {
  for (const [label, warm] of [
    ['IPFS', warmupIPFS],
    ['Hyper', warmupHyper],
    ['BitTorrent', warmupBittorrent],
    ['AI mesh', warmupAiMesh]
  ]) {
    Promise.resolve()
      .then(warm)
      .catch((error) => log.warn(`${label} warm-up failed, will retry on first use:`, error?.message || error))
  }
}

// Where a request comes from, for the request gate: a browser window's own
// page, a page in a tab, or anything else, such as a popup a page opened.
function requestSourceOf (details) {
  try {
    if (windowManager?.findWindowByWebContentsId(details.webContentsId)) return 'shell'
    return details.webContents?.getType() === 'webview' ? 'tab' : 'other'
  } catch {
    return 'other'
  }
}

async function isGatedRequestAllowed (details, { incognito = false } = {}) {
  try {
    const verdict = gateRequest({
      url: details.url,
      method: details.method,
      resourceType: details.resourceType,
      initiatorOrigin: details.initiatorOrigin,
      frameUrl: frameUrlOf(details),
      source: requestSourceOf(details)
    })
    if (verdict.action === 'allow') return true
    // Incognito has no extensions, and an answer there would be remembered.
    if (incognito) return false
    if (verdict.action === 'extension') return extensionManager.isP2PWriteAllowed(verdict.extensionId, verdict.scheme)
    if (verdict.action === 'ask') {
      const origin = permissionOriginFromUrl(verdict.caller)
      return !!origin && await requestSitePermission(details.webContents, origin, 'p2pPublish')
    }
  } catch (err) {
    log.warn('[webRequest] request gate failed:', err?.message || err)
  }
  return false
}

// The request gate on its own, for a session with no extensions to forward to.
function installRequestGate (session, options) {
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, async (details, callback) => {
    const allowed = await isGatedRequestAllowed(details, options)
    callback(allowed ? {} : { cancel: true }) // eslint-disable-line n/no-callback-literal
  })
  session.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const stamped = stampVetted(details)
    callback(stamped ? { requestHeaders: stamped } : {}) // eslint-disable-line n/no-callback-literal
  })
  // What a sign-in is for, before Electron asks for it (http-auth.js).
  session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
    noteSignInChallenge(details)
    callback({}) // eslint-disable-line n/no-callback-literal
  })
}

function installExtensionWebRequestBridge (session) {
  // Loopback carries the browser's own plumbing: the p2p gateways and local
  // servers backing peersky:// pages. Chromium sets no initiator on requests
  // from those pages, so a content blocker sees origin-less traffic and can
  // cancel it, breaking the browser itself. Internal transport is not the
  // extension's to filter.
  const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

  // Where a page's blocked fetch, XHR or beacon gets its empty answer.
  session.protocol.handle(BLOCKED_SCHEME, blockedCallHandler)

  const shouldForwardToExtensions = (rawUrl) => {
    const url = typeof rawUrl === 'string' ? rawUrl : ''
    if (!url) return false
    if (url.startsWith('file://')) return false
    if (url.startsWith('chrome-extension://')) return false
    try {
      const { protocol, hostname } = new URL(url)
      if (LOOPBACK_HOSTS.has(hostname)) return false
      return protocol === 'http:' || protocol === 'https:' || protocol === 'ws:' || protocol === 'wss:' || protocol === 'ftp:'
    } catch (_) {
      return false
    }
  }

  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, async (details, callback) => {
    const url = details?.url || ''
    if (!(await isGatedRequestAllowed(details))) {
      log.warn(`[webRequest] blocked ${details.method} ${url.split(':')[0]}: request from ${details.initiatorOrigin || frameUrlOf(details) || 'unknown'}`)
      callback({ cancel: true }) // eslint-disable-line n/no-callback-literal
      return
    }
    if (!shouldForwardToExtensions(url)) {
      callback({}) // eslint-disable-line n/no-callback-literal
      return
    }

    let result = {}
    try {
      result =
        (await extensionManager.electronChromeExtensions?.notifyWebRequestOnBeforeRequest(
          details
        )) ?? {}
    } catch (e) {
      console.warn('[webRequest] onBeforeRequest extension dispatch failed:', e?.message)
    }

    // Electron expects redirectURL
    if (result.redirectUrl && !result.redirectURL) {
      result = { ...result, redirectURL: result.redirectUrl }
    }

    callback(answerBlockedCall(details, result))
  })

  session.webRequest.onBeforeSendHeaders(
    { urls: ['<all_urls>'] },
    async (details, callback) => {
      const url = details?.url || ''
      // An AI web read's mark comes off here, before anything is sent
      // (src/llm/read-address.js): the headers go back changed even when
      // nothing else changes them.
      const read = readAddresses.take(details)
      const stamped = stampVetted(details)
      if (stamped) {
        callback({ requestHeaders: stamped }) // eslint-disable-line n/no-callback-literal
        return
      }
      if (!shouldForwardToExtensions(url)) {
        callback(read ? { requestHeaders: details.requestHeaders } : {}) // eslint-disable-line n/no-callback-literal
        return
      }

      let result = {}
      try {
        result =
          (await extensionManager.electronChromeExtensions?.notifyWebRequestOnBeforeSendHeaders(
            details
          )) ?? {}
      } catch (e) {
        console.warn(
          '[webRequest] onBeforeSendHeaders extension dispatch failed:',
          e?.message
        )
      }

      callback(read && !result?.requestHeaders ? { ...result, requestHeaders: details.requestHeaders } : result)
    }
  )

  session.webRequest.onSendHeaders({ urls: ['<all_urls>'] }, async (details) => {
    const url = details?.url || ''
    if (!shouldForwardToExtensions(url)) {
      return
    }
    try {
      await extensionManager.electronChromeExtensions?.notifyWebRequestOnSendHeaders(details)
    } catch (e) {
      console.warn('[webRequest] onSendHeaders extension dispatch failed:', e?.message)
    }
  })

  session.webRequest.onHeadersReceived(
    { urls: ['<all_urls>'] },
    async (details, callback) => {
      const url = details?.url || ''
      // What a sign-in is for, loopback included (http-auth.js).
      noteSignInChallenge(details)
      if (!shouldForwardToExtensions(url)) {
        callback({}) // eslint-disable-line n/no-callback-literal
        return
      }

      let result = {}
      try {
        result =
          (await extensionManager.electronChromeExtensions?.notifyWebRequestOnHeadersReceived(
            details
          )) ?? {}
      } catch (e) {
        console.warn(
          '[webRequest] onHeadersReceived extension dispatch failed:',
          e?.message
        )
      }

      callback(result)
    }
  )

  session.webRequest.onBeforeRedirect({ urls: ['<all_urls>'] }, async (details) => {
    // Where an AI web read's redirect came from (src/llm/read-address.js).
    readAddresses.note(details)
    const url = details?.url || ''
    if (!shouldForwardToExtensions(url)) {
      return
    }
    try {
      await extensionManager.electronChromeExtensions?.notifyWebRequestOnBeforeRedirect(details)
    } catch (e) {
      console.warn('[webRequest] onBeforeRedirect extension dispatch failed:', e?.message)
    }
  })

  session.webRequest.onResponseStarted({ urls: ['<all_urls>'] }, async (details) => {
    // Where an AI web read's answer came from, said before the read gets it.
    readAddresses.note(details)
    const url = details?.url || ''
    if (!shouldForwardToExtensions(url)) {
      return
    }
    try {
      await extensionManager.electronChromeExtensions?.notifyWebRequestOnResponseStarted(
        details
      )
    } catch (e) {
      console.warn(
        '[webRequest] onResponseStarted extension dispatch failed:',
        e?.message
      )
    }
  })

  session.webRequest.onCompleted({ urls: ['<all_urls>'] }, async (details) => {
    readAddresses.done(details)
    const url = details?.url || ''
    if (!shouldForwardToExtensions(url)) {
      return
    }
    try {
      await extensionManager.electronChromeExtensions?.notifyWebRequestOnCompleted(details)
    } catch (e) {
      console.warn('[webRequest] onCompleted extension dispatch failed:', e?.message)
    }
  })

  session.webRequest.onErrorOccurred({ urls: ['<all_urls>'] }, async (details) => {
    readAddresses.done(details)
    const url = details?.url || ''
    if (!shouldForwardToExtensions(url)) {
      return
    }
    try {
      await extensionManager.electronChromeExtensions?.notifyWebRequestOnErrorOccurred(
        details
      )
    } catch (e) {
      console.warn(
        '[webRequest] onErrorOccurred extension dispatch failed:',
        e?.message
      )
    }
  })
  // The hooks above take an AI web read's mark off and say where its answer
  // came from: reads on this session may be marked from here on.
  readAddresses.arm(session)
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (windowManager.all.length === 0) {
    windowManager.open({ isMainWindow: true })
  }
})

// The key on this run's own error pages (failedAddressOf in utils.js), for
// the browser window only: never a tab's page, which could then make one.
const errorPageKey = crypto.randomBytes(24).toString('hex')
setErrorPageKey(errorPageKey)
ipcMain.on('error-page-key', (event) => {
  let shell = false
  try { shell = event.sender.getType() === 'window' && event.sender.getURL().startsWith('file:') } catch {}
  event.returnValue = shell ? errorPageKey : null
})

ipcMain.on('remove-all-tempIcon', () => {
  try {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      if (!win || win.isDestroyed()) continue
      const wc = win.webContents
      if (!wc || wc.isDestroyed()) continue
      wc.send('remove-all-tempIcon')
    }
  } catch (error) {
    log.error('Error sending remove-all-tempIcon:', error)
  }
})

ipcMain.on('refresh-browser-actions', () => {
  try {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      if (!win || win.isDestroyed()) continue
      const wc = win.webContents
      if (!wc || wc.isDestroyed()) continue
      wc.send('refresh-browser-actions')
    }
  } catch (error) {
    log.error('Error sending refresh-browser-actions:', error)
  }
})

ipcMain.on('open-tab-in-main-window', (_event, url) => {
  const mainWindow = BrowserWindow.getAllWindows()[0]
  if (!mainWindow) return
  mainWindow.webContents.send('create-new-tab', url)
})

ipcMain.on('window-control', (_event, command) => {
  const window = BrowserWindow.fromWebContents(_event.sender)
  if (!window) return

  switch (command) {
    case 'minimize':
      window.minimize()
      break
    case 'maximize':
      if (window.isMaximized()) {
        window.unmaximize()
      } else {
        window.maximize()
      }
      break
    case 'close':
      window.close()
      break
  }
})

// Opens a download in a new tab, from the downloads page. The page names the
// download by its id; the address is made here, from the saved path in the
// history (download-file-url.js), so the page opens nothing else.
ipcMain.on('open-download', async (event, id) => {
  let sender = null
  try { sender = new URL(event.senderFrame?.url || '') } catch {}
  if (sender?.protocol !== 'peersky:' || sender.hostname !== 'downloads') {
    log.warn('[IPC] open-download blocked a page other than the downloads page')
    return
  }

  let downloads = []
  try {
    downloads = JSON.parse(await fs.readFile(DOWNLOADS_FILE, 'utf-8'))
  } catch {}
  const fileUrl = downloadFileUrl(downloads, id)
  if (!fileUrl) {
    log.warn('[IPC] open-download found no download with that id')
    return
  }

  // Find the parent window
  const parentWindow = BrowserWindow.fromWebContents(event.sender) ||
    BrowserWindow.getFocusedWindow() ||
    BrowserWindow.getAllWindows()[0]

  if (parentWindow) {
    // Send IPC message to renderer to add tab (safer than executeJavaScript)
    parentWindow.webContents.send('add-tab-from-main', fileUrl)
  }
})

ipcMain.on('new-window', (_event, options = {}) => {
  if (options.isolate) {
    windowManager.open({ ...options, restoreTabs: false }) // not restoring other tabs of isolated window
  } else {
    windowManager.open(options)
  }
})

const DOWNLOADS_FILE = path.join(app.getPath('userData'), 'downloads.json')
const activeDownloadItems = new Map()

async function saveDownloadHistory (downloadInfo) {
  try {
    let downloads = []
    try {
      const data = await fs.readFile(DOWNLOADS_FILE, 'utf-8')
      downloads = JSON.parse(data)
    } catch (e) {
      // File doesn't exist or is invalid, start fresh
    }

    downloads.unshift(downloadInfo)

    if (downloads.length > 100) downloads.length = 100

    await fs.writeFile(DOWNLOADS_FILE, JSON.stringify(downloads, null, 2))
  } catch (err) {
    log.error('Failed to save download history:', err)
  }
}

ipcMain.handle('get-downloads', async () => {
  try {
    const data = await fs.readFile(DOWNLOADS_FILE, 'utf-8')
    const downloads = JSON.parse(data)

    // Check if each file still exists on the user's disk
    const enhancedDownloads = await Promise.all(
      downloads.map(async (item) => {
        try {
          await fs.access(item.savePath)
          return { ...item, fileExists: true }
        } catch {
          // File was deleted or moved
          return { ...item, fileExists: false }
        }
      })
    )

    return enhancedDownloads
  } catch (e) {
    return [] // Return empty array if no history exists yet
  }
})

ipcMain.handle('get-active-downloads', async (event) => {
  const active = []
  const incognito = isIncognitoContents(event.sender)
  for (const [id, item] of activeDownloadItems.entries()) {
    if (item.incognito !== incognito) continue
    active.push({
      id,
      filename: item.getFilename(),
      received: item.getReceivedBytes(),
      total: item.getTotalBytes(),
      state: item.getState(),
      isPaused: item.isPaused(),
      canResume: item.canResume(),
      percent: item.getTotalBytes() ? Math.round((item.getReceivedBytes() / item.getTotalBytes()) * 100) : 0
    })
  }
  return active
})

ipcMain.handle('remove-download', async (event, id) => {
  try {
    let downloads = []
    try {
      const data = await fs.readFile(DOWNLOADS_FILE, 'utf-8')
      downloads = JSON.parse(data)
    } catch (e) {}

    const targetDownload = downloads.find((d) => d.id === id)

    if (!targetDownload) {
      throw new Error('Download record not found in history.')
    }

    // The button says Remove from history, so the file stays where it was
    // saved. It used to be deleted from disk, with no question asked and
    // nothing in the Trash.
    downloads = downloads.filter((d) => d.id !== id)
    await fs.writeFile(DOWNLOADS_FILE, JSON.stringify(downloads, null, 2))

    return { success: true }
  } catch (err) {
    log.error('Error removing download:', err)
    return { success: false, error: err.message }
  }
})

ipcMain.handle('get-tab-memory-usage', async (event, webContentsId) => {
  try {
    const wc = webContents.fromId(webContentsId)
    if (!wc) {
      throw new Error(`WebContents with ID ${webContentsId} not found`)
    }

    const processId = wc.getOSProcessId()
    const metrics = app.getAppMetrics()

    const processMetrics = metrics.find(m => m.pid === processId)

    if (processMetrics && processMetrics.memory) {
      return {
        workingSetSize: processMetrics.memory.workingSetSize * 1024, // KB to Bytes
        peakWorkingSetSize: processMetrics.memory.peakWorkingSetSize * 1024,
        privateBytes: processMetrics.memory.privateBytes * 1024
      }
    }
    return null
  } catch (error) {
    log.error(`Error getting memory usage for webContents ID ${webContentsId}:`, error)
    return null
  }
})

ipcMain.on('download-pause', (event, id) => {
  const item = activeDownloadItems.get(id)
  if (item) {
    if (!item.isPaused()) item.pause()
    if (item.manualBroadcast) item.manualBroadcast(item.getState(), true)
  }
})

ipcMain.on('download-resume', (event, id) => {
  const item = activeDownloadItems.get(id)
  if (item) {
    if (item.canResume()) item.resume()
    if (item.manualBroadcast) item.manualBroadcast(item.getState(), false)
  }
})

ipcMain.on('download-cancel', (event, id) => {
  const item = activeDownloadItems.get(id)
  if (item) item.cancel()
})

// IPC handler to check if a specific webContents is currently playing audio
ipcMain.on('is-webcontents-audible', (event, webContentsId) => {
  try {
    const wc = webContents.fromId(webContentsId)
    event.returnValue = wc ? wc.isCurrentlyAudible() : false
  } catch (error) {
    console.error(`Error checking audibility for webContents ID ${webContentsId}:`, error)
    event.returnValue = false
  }
})

ipcMain.on('get-tab-navigation', (event, webContentsId) => {
  try {
    const wc = webContents.fromId(webContentsId)
    if (!wc || !wc.navigationHistory) {
      event.returnValue = null
      return
    }

    const entries = []
    const length = wc.navigationHistory.length()
    for (let i = 0; i < length; i++) {
      const entry = wc.navigationHistory.getEntryAtIndex(i)
      entries.push({ url: entry.url, title: entry.title })
    }

    event.returnValue = {
      entries,
      activeIndex: wc.navigationHistory.getActiveIndex()
    }
  } catch (error) {
    log.error(`Error getting navigation history for webContents ID ${webContentsId}:`, error)
    event.returnValue = null
  }
})

registerNavigationRestore()
registerTabClosing()

// A mouse's back or forward button over a page, which the page in a tab hands
// on when it did not use the press (pages/unified-preload.js). Only a tab's own
// page can ask, and only for that tab.
ipcMain.on('peersky-mouse-history', (event, step) => {
  const tab = event.sender
  if (!tab || tab.isDestroyed() || tab.getType() !== 'webview') return
  if (event.senderFrame?.parent) return
  stepTabHistory(tab, step)
})

// Escape stops a tab's page while it is still loading, when the page did not
// use the key itself, as to close its own dialog (pages/unified-preload.js).
// Stopping before the page had the key cut such a page's loads short. Only a
// tab's own page can ask, and only for that tab.
ipcMain.on('peersky-stop-loading', (event) => {
  const tab = event.sender
  if (!tab || tab.isDestroyed() || tab.getType() !== 'webview') return
  if (event.senderFrame?.parent) return
  if (tab.isLoadingMainFrame()) tab.stop()
})

// Where Electron tells a page's navigator.permissions.query() or
// Notification.permission "denied": the answer saved for its site, which the
// page reads instead (pages/unified-preload.js). The preload runs in a page's
// top frame only.
ipcMain.on('page-permission-answer', (event, name) => {
  let answer = null
  try {
    const frame = event.senderFrame
    if (frame && !frame.parent && typeof name === 'string') {
      answer = savedAnswerFor(frame.url, name, { incognito: event.sender.session === getIncognitoSession() })
    }
  } catch {}
  event.returnValue = answer
})

ipcMain.on('group-action', (_event, data) => {
  log.info('Group action received:', data)
  const { action, groupId } = data

  // Broadcast to all windows
  windowManager.all.forEach(peerskyWindow => {
    if (peerskyWindow.window && !peerskyWindow.window.isDestroyed()) {
      peerskyWindow.window.webContents.send('group-action', { action, groupId })
    }
  })

  return { success: true }
})

ipcMain.on('update-group-properties', (_event, groupId, properties) => {
  log.info('Updating group properties across all windows:', groupId, properties)

  // Broadcast to all windows
  windowManager.all.forEach(peerskyWindow => {
    if (peerskyWindow.window && !peerskyWindow.window.isDestroyed()) {
      peerskyWindow.window.webContents.send('group-properties-updated', groupId, properties)
    }
  })
})
ipcMain.handle('check-built-in-engine', (event, template) => {
  try {
    return isBuiltInSearchEngine(template)
  } catch (error) {
    log.error('Error in check-built-in-engine:', error)
    return false // fallback if anything goes wrong
  }
})

setupP2pmdPdfExportIpc()

// peersky://version's System Information, which showed nothing: the page has
// no access to Node, and it asked for none. Paths on this computer go only to
// that page.
const OS_NAMES = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
ipcMain.handle('version-system-info', (event) => {
  assertCaller(event, 'version')
  return {
    version: app.getVersion(),
    os: `${OS_NAMES[process.platform] || process.platform} ${process.getSystemVersion()} (${process.arch})`,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    v8: process.versions.v8,
    execPath: process.execPath,
    profilePath: app.getPath('userData')
  }
})

// Onboarding IPC handlers
ipcMain.handle('onboarding-import-data', async (event, dataStr) => {
  assertCaller(event, 'onboarding')
  try {
    const importData = JSON.parse(dataStr)
    if (!importData || typeof importData !== 'object') {
      throw new Error('Invalid onboarding JSON data')
    }

    const userDataPath = app.getPath('userData')
    const TABS_FILE = path.join(userDataPath, 'tabs.json')
    const PERSIST_FILE = path.join(userDataPath, 'lastOpened.json')

    const windowStates = []
    const allTabsData = {}

    if (importData.windows && Array.isArray(importData.windows) && importData.windows.length > 0) {
      for (const win of importData.windows) {
        const windowId = crypto.randomUUID()
        let activeTabIndex = win.activeTabIndex || 0
        if (!win.tabs || !win.tabs.length) {
          win.tabs = [{ url: 'peersky://home' }]
        }
        if (activeTabIndex < 0 || activeTabIndex >= win.tabs.length) {
          activeTabIndex = 0
        }
        const activeTab = win.tabs[activeTabIndex]

        windowStates.push({
          windowId,
          url: activeTab && activeTab.url ? activeTab.url : 'peersky://home',
          position: [100, 100],
          size: [1280, 800]
        })

        const mappedTabs = win.tabs.map((tab, idx) => {
          let protocol = 'https:'
          try {
            const parsed = new URL(tab.url || 'peersky://home')
            protocol = parsed.protocol
          } catch (_) {}

          return {
            id: `tab-${idx}`,
            url: tab.url || 'peersky://home',
            title: tab.title || 'New Tab',
            protocol,
            isPinned: tab.pinned || false,
            groupId: null,
            isSuspended: false
          }
        })

        allTabsData[windowId] = {
          tabs: mappedTabs,
          activeTabId: `tab-${activeTabIndex}`,
          tabCounter: mappedTabs.length,
          splitPairs: [],
          tabGroups: []
        }
      }
    } else {
      // Default fallback window
      const windowId = crypto.randomUUID()
      windowStates.push({
        windowId,
        url: 'peersky://home',
        position: [100, 100],
        size: [1280, 800]
      })

      allTabsData[windowId] = {
        tabs: [{
          id: 'tab-0',
          url: 'peersky://home',
          title: 'Home',
          protocol: 'peersky:',
          isPinned: false,
          groupId: null,
          isSuspended: false
        }],
        activeTabId: 'tab-0',
        tabCounter: 1,
        splitPairs: [],
        tabGroups: []
      }
    }

    // Write session files atomically
    await fs.writeFile(TABS_FILE + '.tmp', JSON.stringify(allTabsData, null, 2), 'utf-8')
    await fs.rename(TABS_FILE + '.tmp', TABS_FILE)
    await fs.writeFile(PERSIST_FILE + '.tmp', JSON.stringify(windowStates, null, 2), 'utf-8')
    await fs.rename(PERSIST_FILE + '.tmp', PERSIST_FILE)

    // Mark onboarding as completed
    settingsManager.settings.onboardingCompleted = true
    await settingsManager.saveSettings()

    // Auto-install extensions in background
    if (importData.extensions && Array.isArray(importData.extensions)) {
      for (const ext of importData.extensions) {
        if (ext.id && ext.type === 'extension') {
          try {
            log.info(`Auto-installing imported extension: ${ext.name} (${ext.id})`)
            await extensionManager.installFromWebStore(ext.id)
          } catch (err) {
            log.warn(`Failed to auto-install extension ${ext.id}:`, err.message)
          }
        }
      }
    }

    // Open restored windows
    await windowManager.openSavedWindows()

    // Close onboarding window
    const onboardingWindow = BrowserWindow.fromWebContents(event.sender)
    if (onboardingWindow) {
      onboardingWindow.close()
    }

    return { success: true }
  } catch (error) {
    log.error('Failed to import onboarding data:', error)
    return { success: false, error: error.message }
  }
})

ipcMain.handle('onboarding-skip', async (event) => {
  assertCaller(event, 'onboarding')
  try {
    settingsManager.settings.onboardingCompleted = true
    await settingsManager.saveSettings()

    // Open default home page
    windowManager.open({ url: 'peersky://home', isMainWindow: true })

    // Close onboarding window
    const onboardingWindow = BrowserWindow.fromWebContents(event.sender)
    if (onboardingWindow) {
      onboardingWindow.close()
    }

    return { success: true }
  } catch (error) {
    log.error('Failed to skip onboarding:', error)
    return { success: false, error: error.message }
  }
})

ipcMain.handle('onboarding-restore-backup', async (event, backupContent) => {
  assertCaller(event, 'onboarding')
  try {
    const parsed = JSON.parse(backupContent)
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON format')
    }

    // Merge settings
    for (const key in parsed) {
      if (settingsManager.validateSetting(key, parsed[key])) {
        settingsManager.settings[key] = parsed[key]
      }
    }

    settingsManager.settings.onboardingCompleted = true
    await settingsManager.saveSettings()

    // Open default home page
    windowManager.open({ url: 'peersky://home', isMainWindow: true })

    // Close onboarding window
    const onboardingWindow = BrowserWindow.fromWebContents(event.sender)
    if (onboardingWindow) {
      onboardingWindow.close()
    }

    return { success: true }
  } catch (error) {
    log.error('Failed to restore settings backup:', error)
    return { success: false, error: error.message }
  }
})

// Restore a full Peersky .zip backup during onboarding, then mark onboarding
// complete and relaunch so the restored P2P data loads from a clean process.
async function finishOnboardingRestore () {
  settingsManager.settings.onboardingCompleted = true
  await settingsManager.saveSettings()
  windowManager.setSkipSaveOnQuit(true)
  backupManager.relaunch()
}

ipcMain.handle('onboarding-restore-zip', async (event, payload = {}) => {
  assertCaller(event, 'onboarding')
  try {
    const zipPath = typeof payload === 'string' ? payload : payload?.zipPath
    const res = await backupManager.restoreBackup(zipPath, (data) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('backup-progress', { phase: 'restore', ...data })
      }
    }, { passphrase: payload?.passphrase })
    if (!res.success) return res
    await finishOnboardingRestore()
    return { success: true }
  } catch (error) {
    log.error('Onboarding zip restore failed:', error)
    return { success: false, error: error.message }
  }
})

// A backup asked for by link goes straight in, with the passphrase given
// beside it. A transfer, from a phone or another desktop, waits for the
// person to compare the code on both screens (onboarding-apply-restore).
ipcMain.handle('onboarding-restore-cid', async (event, payload = {}) => {
  assertCaller(event, 'onboarding')
  const onProgress = (data) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('backup-progress', { phase: 'restore', ...data })
    }
  }
  try {
    const address = typeof payload === 'string' ? payload : payload?.address
    const zipPath = await downloadBackupFromAddress(address, (status) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('backup-progress', { phase: 'fetch', message: status.message })
      }
    })
    const staged = await backupManager.stageRestore(zipPath, onProgress)
    if (staged.kind !== 'backup') return { success: true, ...staged }

    const res = await backupManager.applyStaged(staged.stageId, { passphrase: payload?.passphrase, onProgress })
    if (!res.success) return res
    await finishOnboardingRestore()
    return { success: true }
  } catch (error) {
    log.error('Onboarding CID restore failed:', error)
    return { success: false, error: error.message }
  }
})

// Onboarding happens in a tab of its own window. The window closes once the
// person is through it.
function onboardingWindowFor (event) {
  return BrowserWindow.fromWebContents(event.sender) ||
    (event.sender.hostWebContents ? BrowserWindow.fromWebContents(event.sender.hostWebContents) : null)
}

ipcMain.handle('onboarding-apply-restore', async (event, payload = {}) => {
  assertCaller(event, 'onboarding')
  try {
    let phoneTabs = []
    const res = await backupManager.applyStaged(payload?.stageId, {
      openTabs: (tabs) => {
        phoneTabs = tabs
        return tabs.length
      }
    })
    if (!res.success) return res
    if (res.requiresRestart) {
      await finishOnboardingRestore()
      return { success: true }
    }

    // Tabs and bookmarks from a phone. Nothing restarts: onboarding is done,
    // and the first window opens with the phone's tabs asleep beside Home.
    settingsManager.settings.onboardingCompleted = true
    await settingsManager.saveSettings()
    const opened = windowManager.open({ url: 'peersky://home', isMainWindow: true })
    if (phoneTabs.length > 0 && opened?.window) {
      opened.window.webContents.once('did-finish-load', () => {
        if (!opened.window.isDestroyed()) {
          opened.window.webContents.send('add-tabs-from-main', { tabs: phoneTabs, group: 'Phone' })
        }
      })
    }
    onboardingWindowFor(event)?.close()
    return { success: true, added: res.added }
  } catch (error) {
    log.error('Onboarding restore failed:', error)
    return { success: false, error: error.message }
  }
})

ipcMain.handle('onboarding-discard-restore', async (event, payload = {}) => {
  assertCaller(event, 'onboarding')
  backupManager.discardStaged(payload?.stageId)
  return { success: true }
})

// Only a plain packaged build can ask for the http/https default. A dev run
// would register the bare Electron binary, which declares no URL schemes of its
// own, so the request cannot take and the claim it leaves behind is inherited by
// every Electron app on the machine. The App Store sandbox refuses the call.
// Windows exposes no supported API for this and Linux needs a desktop entry this
// build does not name, so both are sent to the system's own default apps UI.
function defaultBrowserSupport () {
  if (!app.isPackaged || process.mas) return 'unavailable'
  return process.platform === 'darwin' ? 'direct' : 'system-settings'
}

ipcMain.handle('get-default-browser-status', () => {
  const support = defaultBrowserSupport()
  // Only the macOS getter reads the record the OS actually decides with. The
  // Windows one reads back a key the app itself wrote.
  if (support !== 'direct') return { isDefault: false, support }
  try {
    return { isDefault: app.isDefaultProtocolClient('https'), support }
  } catch (err) {
    log.error('[default-browser] status check failed:', err?.message || err)
    return { isDefault: false, support }
  }
})

ipcMain.handle('set-as-default-browser', async () => {
  const support = defaultBrowserSupport()
  if (support === 'unavailable') {
    log.info('[default-browser] not an installed build; refusing to register')
    return { isDefault: false, support }
  }
  if (support === 'system-settings') {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:defaultapps')
    return { isDefault: false, support }
  }
  try {
    app.setAsDefaultProtocolClient('http')
    app.setAsDefaultProtocolClient('https')
    // The call returns before macOS has shown its confirmation sheet, so the
    // user's answer is not known here. Report only what is true right now; the
    // row re-reads the real state when the window regains focus.
    return { isDefault: app.isDefaultProtocolClient('https'), support }
  } catch (err) {
    log.error('[default-browser] set failed:', err?.message || err)
    return { isDefault: false, support, error: err?.message || String(err) }
  }
})

ipcMain.handle('open-external-link', (_event, url) => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(url)
      return { success: true }
    } else {
      throw new Error('Only HTTP/HTTPS URLs are allowed')
    }
  } catch (err) {
    log.error('Failed to open external link:', err)
    return { success: false, error: err.message }
  }
})

// Suppress the libp2p/utils queue stack-overflow that fires when the
// kad-DHT provide operation runs. The provide still succeeds via HTTP
// delegated routing; only the DHT's internal queue overflows. Without
// this handler Electron shows a blocking crash dialog.
process.on('uncaughtException', (error) => {
  if (error instanceof RangeError && error.message === 'Maximum call stack size exceeded') {
    log.debug('[main] Suppressed libp2p DHT queue stack overflow (known issue, provide succeeds via delegated routing)')
    return
  }
  log.error('[main] Uncaught exception:', error)
})

export { windowManager }
