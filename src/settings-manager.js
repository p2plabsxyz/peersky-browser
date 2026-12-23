// Settings Manager - Main Process
// Handles settings storage, defaults, validation, and IPC communication
// Pattern: Similar to window-manager.js

import { app, ipcMain, BrowserWindow, safeStorage, dialog, webContents, nativeTheme } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import { ensCache, ipfsCache, hyperCache, saveEnsCache, saveIpfsCache, saveHyperCache } from './protocols/config.js'
import { normalizeEnsHash } from './ens-utils.js'
import { clearPersistedPermissions } from './permissions.js'
import p2pAppRegistry from './p2p-app-registry.js'
import { measureP2PStorage, oneAtATime } from './p2p-storage.js'
import { removeFromP2pDataList } from './p2p-data-lists.js'
import { assertCaller, isOwnPeerskyPage, isPeerskyAppPage, isPeerskyPage } from './backup/ipc-caller.js'
import { bumpCacheEpoch } from './protocols/hyperdrive-views.js'
import { KEPT_FOLDERS_FILE } from './protocols/kept-folders.js'
import { getPagesPath } from './protocols/pages-path.js'
import { getBrowserSession } from './session.js'
import { isSearchTemplate } from './utils.js'
import { AI_SEARCH_STATES, searchEngineForAI } from './search-engine.js'
import { setAiOn } from './ai-on.js'
import { AI_MESH_DEFAULTS, mergeAiMesh, validateAiMesh } from './llm/mesh-settings.js'
import { STAT_DISPLAY_DEFAULTS, mergeStatDisplay, validateStatDisplay } from './stat-display/settings.js'
import { isImageChoice } from './llm/image/catalog.js'
import { isSttChoice, isVoiceChoice } from './llm/voice/catalog.js'

const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json')
const DEBUG_LOG = path.join(os.homedir(), '.peersky', 'debug.log')
const MAX_ARCHIVE_EXPORT_BYTES = 5 * 1024 * 1024 // 5MB safety cap

// Debug logging helper
function logDebug (message) {
  const entry = `[${new Date().toISOString()}] Settings: ${message}\n`
  fs.appendFile(DEBUG_LOG, entry).catch(() => {}) // Don't crash on failure
}

function normalizeArchiveJsonContent (jsonContent) {
  let content

  if (typeof jsonContent === 'string') {
    content = jsonContent
    try {
      JSON.parse(content)
    } catch {
      throw new Error('Invalid P2P data export: string is not valid JSON')
    }
  } else if (jsonContent && typeof jsonContent === 'object') {
    try {
      content = JSON.stringify(jsonContent, null, 2)
    } catch {
      throw new Error('Invalid P2P data export: object could not be serialized')
    }
  } else {
    throw new Error('Invalid P2P data export: expected a JSON string or object')
  }

  const sizeInBytes = Buffer.byteLength(content, 'utf8')
  if (sizeInBytes > MAX_ARCHIVE_EXPORT_BYTES) {
    throw new Error(
      `P2P data export too large: ${sizeInBytes} bytes (max ${MAX_ARCHIVE_EXPORT_BYTES} bytes)`
    )
  }

  return content
}

// Default settings configuration
const DEFAULT_SETTINGS = {
  searchEngine: 'duckduckgo_noai',
  // What the search engine was last set for, AI on or off (search-engine.js
  // searchEngineForAI).
  searchEngineAI: '',
  customSearchTemplate: 'https://duckduckgo.com/?q=%s',
  theme: 'dark',
  showClock: true,
  // The Local AI bar on the home page, shown while AI is on.
  showAiBar: true,
  clockFormat: '24h',
  // Tabs down the side, kept open, since v1.
  verticalTabs: true,
  keepTabsExpanded: true,
  // Set once a profile has been moved to the v1 tab layout (loadSettings).
  tabLayoutV1: true,
  wallpaper: 'ten_lakes',
  wallpaperCustomPath: null,
  pinnedP2PApps: null,
  extensionP2PEnabled: false,
  extensionAutoUpdate: true,
  autoUpdateEnabled: true,
  memorySaverEnabled: false,
  memorySaverExclusions: ['peersky://p2p/*'],
  onboardingCompleted: false,
  llm: {
    enabled: true,
    // builtin: PeerSky's own llama.cpp engine and AI mesh. custom: the server
    // in baseURL, such as Ollama or OpenRouter.
    provider: 'builtin',
    baseURL: 'http://127.0.0.1:11434/',
    apiKey: 'ollama',
    model: 'qwen2.5-coder:3b',
    // The built-in engine's model: an id or alias, empty for the default.
    builtinModel: '',
    memoryEnabled: true,
    // Share memory with my meshes: what LLM Memory keeps, for the person's
    // other devices in the AI mesh to read. Off until turned on here.
    meshMemory: false
  },
  // Set once a profile has been moved to the built-in engine (loadSettings).
  llmBuiltinV2: true,
  aiMesh: { ...AI_MESH_DEFAULTS },
  // Peer Stat Display (src/stat-display/): a monitor or a USB board showing
  // PeerSky's stats. Off, and without message text, until turned on.
  statDisplay: mergeStatDisplay(STAT_DISPLAY_DEFAULTS)
}

let isClearingBrowserCache = false

// The picture model, speech to text model and voice chosen in Settings > AI
// / LLMs, kept only when they are ones PeerSky offers. Left out, PeerSky
// picks (src/llm/image/ipc.js, src/llm/voice/ipc.js).
export function mediaChoices (llm) {
  const out = {}
  if (isImageChoice(llm?.imageModel)) out.imageModel = llm.imageModel
  if (isSttChoice(llm?.sttModel)) out.sttModel = llm.sttModel
  if (isVoiceChoice(llm?.voice)) out.voice = llm.voice
  return out
}

// What a website's prefers-color-scheme says under each theme, as Chrome's own
// light or dark mode decides it for every site: the light themes light, the
// dark ones dark. Electron followed the system whatever the theme, so with
// the Light theme on a Mac in dark mode, sites still came up dark. No theme
// follows the system, so 'system' is only for a theme this does not know.
const THEME_COLOR_SCHEMES = {
  light: 'light',
  cyan: 'light',
  green: 'light',
  yellow: 'light',
  violet: 'light',
  dark: 'dark',
  transparent: 'dark'
}

export function colorSchemeForTheme (theme) {
  return THEME_COLOR_SCHEMES[theme] || 'system'
}

function applyColorScheme (theme) {
  try {
    nativeTheme.themeSource = colorSchemeForTheme(theme)
  } catch (error) {
    logDebug(`Could not set the color scheme for ${theme}: ${error.message}`)
  }
}

// Clear Cache is for websites, but PeerSky's own pages keep their storage in
// the same session: the window its tabs under file://, the P2P apps theirs
// under peersky://p2p (P2PMD's notes with their keys among it), and extensions
// such as History their records. Clearing every origin took all of that.
export async function ownStorageOrigins (ses) {
  const origins = new Set(['file://'])
  const entries = await fs.readdir(getPagesPath(), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const host = entry.name.replace(/\.html$/i, '').toLowerCase()
    if (/^[a-z0-9][a-z0-9-]*$/.test(host)) origins.add(`peersky://${host}`)
  }
  for (const extension of (ses.extensions || ses).getAllExtensions()) {
    origins.add(`chrome-extension://${extension.id}`)
  }
  return [...origins]
}

async function clearBrowserCache () {
  if (isClearingBrowserCache) { throw new Error('Cache clearing already in progress') }

  isClearingBrowserCache = true

  try {
    logDebug('Starting safe browser cache clearing...')

    // Step 1 → Ask all renderer windows to detach webviews
    const windows = BrowserWindow.getAllWindows()
    logDebug('Requesting all renderers to detach webviews...')
    await Promise.allSettled(
      windows.map(win =>
        win.webContents.executeJavaScript('window.detachWebviews?.()', true)
      )
    )

    await new Promise(resolve => setTimeout(resolve, 100)) // small delay

    // Step 2 → Clear cache and storage (in smaller groups), websites only
    const ses = getBrowserSession()
    const excludeOrigins = await ownStorageOrigins(ses)
    const clear = dataTypes => ses.clearData({ dataTypes, excludeOrigins })

    await ses.clearCache()
    await clear(['cookies', 'localStorage'])
    await clear(['indexedDB'])
    await clear(['cache', 'serviceWorkers']) // cache takes Cache Storage too

    const downloadsFile = path.join(app.getPath('userData'), 'downloads.json')
    await fs.rm(downloadsFile, { force: true }).catch(() => {})

    await clearPersistedPermissions()

    logDebug('Cache and storage cleared safely')

    // Step 3 → Notify all renderer processes to reinitialize
    windows.forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('reload-ui-after-cache')
      }
    })

    logDebug('UI reload triggered in all renderers')
  } catch (error) {
    logDebug(`Error during cache clearing: ${error.message}`)
    throw error
  } finally {
    isClearingBrowserCache = false
  }
}

async function pathExists (p) {
  try { await fs.access(p); return true } catch { return false }
}

async function removeChildrenExcept (dir, keepNames = []) {
  if (!(await pathExists(dir))) return
  const keep = new Set(keepNames)
  const entries = await fs.readdir(dir, { withFileTypes: true })
  await Promise.all(entries.map(async (ent) => {
    if (keep.has(ent.name)) return
    const target = path.join(dir, ent.name)
    await fs.rm(target, { recursive: true, force: true }).catch((e) => {
      logDebug(`Failed to remove ${target}: ${e.message}`)
    })
  }))
}

// The space P2P data takes, for Settings, P2P data. Measured again each time
// the section opens, in the same folder Reset P2P data clears.
const measureStorage = oneAtATime(() => measureP2PStorage(app.getPath('userData')))

async function resetP2PData ({ resetIdentities = false } = {}) {
  const USER_DATA = app.getPath('userData')
  const ipfsDir = path.join(USER_DATA, 'ipfs')
  const hyperDir = path.join(USER_DATA, 'hyper')
  const ensCache = path.join(USER_DATA, 'ensCache.json')
  const btState = path.join(USER_DATA, 'bt-state.json')
  const portsFile = path.join(USER_DATA, 'peersky-ports.json')
  const chatRooms = path.join(USER_DATA, 'peersky-chat-rooms.json')
  const keptFolders = path.join(USER_DATA, KEPT_FOLDERS_FILE)

  // ENS cache, BitTorrent state, P2PMD ports, and PeerChat rooms can always be
  // removed, and so can the folders kept offline, whose data is public Hyper
  // data and goes below.
  await fs.rm(ensCache, { recursive: true, force: true }).catch(() => {})
  await fs.rm(btState, { recursive: true, force: true }).catch(() => {})
  await fs.rm(portsFile, { recursive: true, force: true }).catch(() => {})
  await fs.rm(chatRooms, { recursive: true, force: true }).catch(() => {})
  await fs.rm(keptFolders, { force: true }).catch(() => {})

  // The Hyperdrive app's views keep pictures and details of public drives in
  // their page's storage. A new number tells them to drop all of it.
  await bumpCacheEpoch(USER_DATA).catch((e) => logDebug(`Failed to clear the Hyperdrive views: ${e.message}`))

  // Wipe internal P2P User App Registry data and cleanly re-sync it
  await p2pAppRegistry.reset()

  // The AI mesh's keys and meshes go with the P2P identity; downloaded
  // models stay, they are large and hold nothing about the person.
  await fs.rm(path.join(USER_DATA, 'ai-mesh', 'state'), { recursive: true, force: true }).catch(() => {})

  // Wipe LLM memory file and invalidate in-memory cache
  const llmMemoryFile = path.join(USER_DATA, 'llm.json')
  await fs.rm(llmMemoryFile, { force: true }).catch(() => {})
  try {
    const llmMem = await import('./llm/memory.js')
    llmMem.resetCache?.()
  } catch {}
  // AI Chat's chats, drafts, pictures and the key they are locked with
  // (llm/chat-store.js), and what it had read of them.
  await fs.rm(path.join(USER_DATA, 'ai-chat'), { recursive: true, force: true }).catch(() => {})
  try {
    const chats = await import('./llm/chat-store-ipc.js')
    chats.resetAiChatStore?.()
  } catch {}
  // AI Chat's agents are in that folder too (llm/agents/store.js).
  try {
    const agents = await import('./llm/agents/home.js')
    agents.resetAgentStore?.()
  } catch {}

  if (resetIdentities) {
    await fs.rm(ipfsDir, { recursive: true, force: true }).catch(() => {})
    await fs.rm(hyperDir, { recursive: true, force: true }).catch(() => {})
    logDebug('P2P reset: full wipe including identities')
  } else {
    await removeChildrenExcept(ipfsDir, ['libp2p-key'])
    // Only an old profile still has swarm-keypair.json. The network key in
    // use now is derived from the store in hyper/db, so it goes, and the
    // dialog says other people see a new device.
    await removeChildrenExcept(hyperDir, ['swarm-keypair.json'])
    logDebug('P2P reset: data cleared, IPFS identity kept')
  }
}

// Today as the person's own calendar has it. toISOString gives the date in
// UTC, which is already tomorrow in the evening west of Greenwich.
export function localDate (date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Reset P2P Data finishes at the next start, before anything opens the
// stores. Run while PeerSky was up, it deleted files that PeerChat and the open
// Hyper store still held: PeerChat wrote its profile and rooms back with the
// next message, so they were all there again after a restart.
const P2P_RESET_PENDING = 'p2p-reset-pending.json'
const RESET_RELAUNCH_DELAY_MS = 500

async function scheduleP2PReset ({ resetIdentities = false } = {}) {
  const marker = path.join(app.getPath('userData'), P2P_RESET_PENDING)
  await fs.writeFile(marker, JSON.stringify({ resetIdentities: !!resetIdentities, at: Date.now() }))
  // After the answer reaches Settings. A normal quit keeps the open tabs.
  setTimeout(() => {
    app.relaunch()
    app.quit()
  }, RESET_RELAUNCH_DELAY_MS)
}

export async function runPendingP2PReset () {
  const marker = path.join(app.getPath('userData'), P2P_RESET_PENDING)
  let pending
  try {
    pending = JSON.parse(await fs.readFile(marker, 'utf8'))
  } catch {
    return false
  }
  try {
    await resetP2PData({ resetIdentities: pending?.resetIdentities === true })
    logDebug('P2P reset finished at start')
  } finally {
    await fs.rm(marker, { force: true }).catch(() => {})
  }
  return true
}

// The home page's clock, wallpaper and pinned apps live in a tab, which is a
// page of its own, not the window. Sent only to windows, a change made in
// Settings or on the P2P apps page reached an open home tab only after it
// was reloaded. Theme changes already went to every page this way.
function sendToAllPages (channel, value) {
  webContents.getAllWebContents().forEach((wc) => {
    if (!wc.isDestroyed()) wc.send(channel, value)
  })
}

function sendToOwnPages (channel, value) {
  webContents.getAllWebContents().forEach((wc) => {
    try {
      if (!wc.isDestroyed() && isOwnPeerskyPage(wc.getURL())) wc.send(channel, value)
    } catch {}
  })
}

class SettingsManager {
  constructor () {
    this.settings = { ...DEFAULT_SETTINGS }
    this.isLoading = false
    this.isSaving = false
    // AI on or off as everything was last set for it (alignAi), null before
    // the settings loaded, and what hears when it changes.
    this.aiOn = null
    this.aiListeners = new Set()

    this.init()
    this.registerIpcHandlers()
  }

  // Encrypt sensitive data (API keys)
  encryptApiKey (apiKey) {
    // Don't encrypt 'ollama' - it's not sensitive
    if (!apiKey || apiKey === 'ollama') {
      return apiKey
    }

    // Only encrypt if safeStorage is available
    if (safeStorage.isEncryptionAvailable()) {
      try {
        const buffer = safeStorage.encryptString(apiKey)
        return `encrypted:${buffer.toString('base64')}`
      } catch (error) {
        logDebug(`Failed to encrypt API key: ${error.message}`)
        return apiKey // Fallback to plain text
      }
    }

    return apiKey
  }

  // Called with true or false each time AI goes on or off in Settings.
  onAiChange (fn) {
    this.aiListeners.add(fn)
    return () => this.aiListeners.delete(fn)
  }

  // AI on or off, as the settings say now: off means off. The search engine
  // leaves DuckDuckGo's AI (searchEngineForAI), PeerSky's own pages hear it
  // (they hide Local AI, AI Chat's pin and the rest), and the AI parts
  // of the main process stop or start (onAiChange). Run after every load and
  // every change to llm, so a profile saved with AI off is set for it too.
  async alignAi () {
    const on = this.settings.llm?.enabled === true
    setAiOn(on)
    const patch = searchEngineForAI(this.settings, on)
    Object.assign(this.settings, patch)
    // Written only when the engine moves: with nothing moved, the state is
    // worked out the same way at the next start, so an old profile is not
    // rewritten for it. An engine the person picks is saved with its state.
    if ('searchEngine' in patch) {
      await this.saveSettings().catch((error) => logDebug(`AI search engine not saved: ${error.message}`))
      this.applySettingChange('searchEngine', this.settings.searchEngine)
      // The windows heard it; a Settings tab open now shows it too.
      sendToOwnPages('search-engine-changed', this.settings.searchEngine)
    }
    if (this.aiOn === on) return
    const first = this.aiOn === null
    this.aiOn = on
    if (first) return
    sendToOwnPages('ai-enabled-changed', on)
    for (const fn of this.aiListeners) {
      try {
        fn(on)
      } catch (error) {
        logDebug(`AI switch: ${error.message}`)
      }
    }
  }

  // Decrypt sensitive data (API keys)
  decryptApiKey (encryptedKey) {
    // Not encrypted
    if (!encryptedKey || !encryptedKey.startsWith('encrypted:')) {
      return encryptedKey
    }

    // Only decrypt if safeStorage is available
    if (safeStorage.isEncryptionAvailable()) {
      try {
        const base64 = encryptedKey.replace('encrypted:', '')
        const buffer = Buffer.from(base64, 'base64')
        return safeStorage.decryptString(buffer)
      } catch (error) {
        logDebug(`Failed to decrypt API key: ${error.message}`)
        return encryptedKey // Return as-is if decryption fails
      }
    }

    return encryptedKey
  }

  async init () {
    try {
      // Ensure debug log directory exists
      await fs.mkdir(path.dirname(DEBUG_LOG), { recursive: true })
      logDebug('Settings manager initializing')

      await this.loadSettings()
      logDebug('Settings manager initialized successfully')
    } catch (error) {
      logDebug(`Initialization failed: ${error.message}`)
    }
    // The theme loaded, or the default one.
    app.whenReady().then(() => applyColorScheme(this.settings.theme))
  }

  registerIpcHandlers () {
    // Get all settings
    ipcMain.handle('settings-get-all', async (event) => {
      assertCaller(event, 'settings')
      try {
        logDebug('Request: get all settings')
        return this.settings
      } catch (error) {
        logDebug(`Error getting all settings: ${error.message}`)
        throw error
      }
    })

    // Get single setting
    ipcMain.handle('settings-get', async (event, key) => {
      try {
        logDebug(`Request: get setting ${key}`)
        if (!(key in this.settings)) {
          throw new Error(`Setting '${key}' does not exist`)
        }
        return this.settings[key]
      } catch (error) {
        logDebug(`Error getting setting ${key}: ${error.message}`)
        throw error
      }
    })

    // Set setting
    // The P2P apps page pins apps. Everything else is changed in Settings.
    ipcMain.handle('settings-set', async (event, key, value) => {
      const from = event?.senderFrame?.url
      if (!isPeerskyPage(from, 'settings') && !(key === 'pinnedP2PApps' && isPeerskyPage(from, 'p2p'))) {
        throw new Error('Forbidden')
      }
      try {
        logDebug(`Request: set ${key} = ${value}`)

        // Validate setting
        if (!this.validateSetting(key, value)) {
          const error = `Invalid value for ${key}: ${value}`
          logDebug(error)
          throw new Error(error)
        }

        // Update setting
        const oldValue = this.settings[key]
        this.settings[key] = value
        // Picked by the person: AI going on or off leaves it as it is.
        if (key === 'searchEngine') this.settings.searchEngineAI = this.settings.llm?.enabled === true ? 'on' : 'off'

        // Save to file
        await this.saveSettings()

        // Apply setting changes immediately
        this.applySettingChange(key, value)

        logDebug(`Setting updated: ${key} changed from ${oldValue} to ${value}`)
        return { success: true, key, value, oldValue }
      } catch (error) {
        logDebug(`Error setting ${key}: ${error.message}`)
        throw error
      }
    })

    // Reset settings to defaults
    ipcMain.handle('settings-reset', async (event) => {
      assertCaller(event, 'settings')
      try {
        logDebug('Request: reset settings to defaults')

        const oldSettings = { ...this.settings }
        this.settings = { ...DEFAULT_SETTINGS }

        await this.saveSettings()
        applyColorScheme(this.settings.theme)
        await this.alignAi()
        // The Peer Stat Display goes off with the rest.
        this.applySettingChange('statDisplay', this.settings.statDisplay)

        logDebug('Settings reset to defaults successfully')
        return { success: true, settings: this.settings, oldSettings }
      } catch (error) {
        logDebug(`Error resetting settings: ${error.message}`)
        throw error
      }
    })

    // Whether AI is on, for PeerSky's own pages as they load (the preload
    // marks the page with it). Other pages get nothing.
    ipcMain.on('ai-enabled-sync', (event) => {
      event.returnValue = isOwnPeerskyPage(event?.senderFrame?.url) ? this.settings.llm?.enabled === true : null
    })

    ipcMain.on('settings-get-clock-format-sync', (event) => {
      try {
        event.returnValue = this.settings.clockFormat || '24h'
      } catch {
        event.returnValue = '24h'
      }
    })

    // Get list of default wallpapers
    ipcMain.handle('settings-get-default-wallpapers', async () => {
      try {
        const srcDir = path.dirname(new URL(import.meta.url).pathname)
        const defaultsDir = path.join(srcDir, 'pages', 'static', 'assets', 'wallpapers', 'defaults')
        const files = await fs.readdir(defaultsDir)
        const names = files
          .filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f))
          .map(f => f.replace(/\.(jpg|jpeg|png|webp)$/i, ''))
        return names
      } catch (error) {
        logDebug(`Error listing default wallpapers: ${error.message}`)
        return ['ten_lakes']
      }
    })

    // Get wallpaper URL (async)
    ipcMain.handle('settings-get-wallpaper-url', async () => {
      try {
        logDebug('Request: get wallpaper URL (async)')
        return this.getWallpaperUrl()
      } catch (error) {
        logDebug(`Error getting wallpaper URL (async): ${error.message}`)
        throw error
      }
    })

    // Get wallpaper URL (sync) - for zero-flicker wallpaper injection
    ipcMain.on('settings-get-wallpaper-url-sync', (event) => {
      try {
        logDebug('Request: get wallpaper URL (sync)')
        const wallpaperUrl = this.getWallpaperUrl()
        event.returnValue = wallpaperUrl
      } catch (error) {
        logDebug(`Error getting wallpaper URL (sync): ${error.message}`)
        event.returnValue = null
      }
    })

    // Handle clear cache
    ipcMain.handle('settings-clear-cache', async () => {
      try {
        await clearBrowserCache()
        return { success: true, message: 'Browser cache cleared' }
      } catch (error) {
        const errorMsg = `Failed to clear browser cache: ${error.message}`
        logDebug(errorMsg)
        throw new Error(errorMsg)
      }
    })

    // Settings alone asks, as for the space below: this deletes P2P data.
    ipcMain.handle('settings-reset-p2p', async (event, opts = {}) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        await scheduleP2PReset({ resetIdentities: !!opts.resetIdentities })
        return { success: true, restarting: true, message: 'PeerSky restarts to finish the reset' }
      } catch (error) {
        const errorMsg = `Failed to reset P2P data: ${error.message}`
        logDebug(errorMsg)
        throw new Error(errorMsg)
      } finally {
        // The numbers asked for next are read from what is left.
        measureStorage.forget()
      }
    })

    // Settings alone asks for these. Each frees space, so the numbers asked
    // for next are read from what is left.
    ipcMain.handle('settings-clear-p2p-cache', async (event) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        const { clearHyperCache } = await import('./protocols/hyper-handler.js')
        const { clearIpfsCache } = await import('./protocols/ipfs-handler.js')
        const hyper = await clearHyperCache()
        await clearIpfsCache()
        // The Hyperdrive app's views keep pictures of other people's drives.
        await bumpCacheEpoch(app.getPath('userData')).catch(() => {})
        return { success: true, removed: hyper.removed }
      } catch (error) {
        logDebug(`Failed to clear the P2P cache: ${error.message}`)
        return { success: false, error: error.message }
      } finally {
        measureStorage.forget()
      }
    })

    ipcMain.handle('settings-delete-private-uploads', async (event) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        const { deleteOwnPrivateUploads } = await import('./protocols/hyper-handler.js')
        const { files } = await deleteOwnPrivateUploads()
        return { success: true, files }
      } catch (error) {
        logDebug(`Failed to delete private uploads: ${error.message}`)
        return { success: false, error: error.message }
      } finally {
        measureStorage.forget()
      }
    })

    ipcMain.handle('settings-delete-upload', async (event, url) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        const { deleteUpload } = await import('./protocols/upload-delete.js')
        return { ok: true, ...await deleteUpload(url) }
      } catch (error) {
        return { ok: false, error: error.message }
      } finally {
        measureStorage.forget()
      }
    })

    ipcMain.handle('settings-kept-folders', async (event) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      const { keptFolders } = await import('./protocols/hyper-handler.js')
      return { folders: await keptFolders.list() }
    })

    ipcMain.handle('settings-remove-kept-folder', async (event, folder) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        const { keptFolders } = await import('./protocols/hyper-handler.js')
        const result = await keptFolders.remove({ driveKey: folder?.driveKey, path: folder?.path })
        // An open PeerTunes lets go of that folder's songs now, not at its next start.
        if (result.ok) {
          for (const contents of webContents.getAllWebContents()) {
            if (isPeerskyAppPage(contents.getURL(), 'p2p', 'peertunes')) contents.executeJavaScript('window.PT?.syncKeptFolders?.()').catch(() => {})
          }
        }
        return result
      } finally {
        measureStorage.forget()
      }
    })

    // Settings alone asks. The preload hands the channel to no other page.
    ipcMain.handle('settings-get-p2p-storage', async (event) => {
      if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
      try {
        return await measureStorage()
      } catch (error) {
        logDebug(`Failed to measure P2P data: ${error.message}`)
        throw error
      }
    })

    // Handle wallpaper upload
    ipcMain.handle('settings-upload-wallpaper', async (event, fileData) => {
      try {
        logDebug(`Wallpaper upload requested: ${fileData.name}`)

        // Validate file data
        if (!fileData || !fileData.name || !fileData.content) {
          throw new Error('Invalid file data provided')
        }

        const allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp']
        const fileExtension = path.extname(fileData.name).toLowerCase()
        if (!allowedExtensions.includes(fileExtension)) {
          throw new Error('Invalid file type. Please select a valid image file (jpg, png, gif, webp)')
        }

        // Create wallpapers directory in userData
        const USER_DATA = app.getPath('userData')
        const wallpapersDir = path.join(USER_DATA, 'wallpapers')
        await fs.mkdir(wallpapersDir, { recursive: true })

        // Generate unique filename to avoid conflicts
        const fileName = `wallpaper_${Date.now()}${fileExtension}`
        const destinationPath = path.join(wallpapersDir, fileName)

        // Convert base64 content to buffer and save
        const buffer = Buffer.from(fileData.content, 'base64')
        await fs.writeFile(destinationPath, buffer)

        // Update settings
        this.settings.wallpaper = 'custom'
        this.settings.wallpaperCustomPath = destinationPath

        // Save settings
        await this.saveSettings()

        // Apply wallpaper change immediately
        this.applySettingChange('wallpaper', 'custom')

        logDebug(`Wallpaper uploaded successfully: ${destinationPath}`)
        return {
          success: true,
          message: 'Wallpaper uploaded successfully',
          path: destinationPath
        }
      } catch (error) {
        const errorMsg = `Failed to upload wallpaper: ${error.message}`
        logDebug(errorMsg)
        throw new Error(errorMsg)
      }
    })

    // The lists of what was published, in Settings, P2P data. The channels
    // keep the section's old name, Archive.
    ipcMain.handle('settings-get-archive-data', async () => {
      return {
        ipfs: ipfsCache || [],
        hyper: hyperCache || [],
        ens: Array.from((ensCache || new Map()).entries()).map(([name, entry]) => {
          const rawHash = typeof entry === 'object' && entry !== null ? entry.hash : entry
          const timestamp = typeof entry === 'object' && entry !== null ? entry.timestamp : null
          return { name, hash: normalizeEnsHash(rawHash), timestamp }
        })
      }
    })

    ipcMain.handle('settings-export-archive', async (event, jsonContent) => {
      const normalizedJsonContent = normalizeArchiveJsonContent(jsonContent)
      const mainWindow = BrowserWindow.fromWebContents(event.sender)
      const saveDialogOptions = {
        title: 'Export P2P Data',
        defaultPath: path.join(app.getPath('downloads'), `peersky-p2p-data-${localDate()}-${Math.floor(Math.random() * 1000000)}.json`),
        filters: [{ name: 'JSON', extensions: ['json'] }]
      }
      const { canceled, filePath } = mainWindow
        ? await dialog.showSaveDialog(mainWindow, saveDialogOptions)
        : await dialog.showSaveDialog(saveDialogOptions)

      if (!canceled && filePath) {
        await fs.writeFile(filePath, normalizedJsonContent, 'utf-8')
        return { success: true, filePath }
      }
      return { canceled: true }
    })

    // Get app version
    ipcMain.handle('settings-get-version', async () => {
      return app.getVersion()
    })

    ipcMain.handle('settings-clear-archive', async (event, cutoff) => {
      try {
        if (!cutoff || cutoff <= 0) {
          // Clear all
          if (ipfsCache) ipfsCache.length = 0
          if (hyperCache) hyperCache.length = 0
          if (ensCache) ensCache.clear()
        } else {
          // Keep entries outside the time window (before cutoff)
          if (ipfsCache) {
            const kept = ipfsCache.filter(item => item.timestamp < cutoff)
            ipfsCache.length = 0
            kept.forEach(item => ipfsCache.push(item))
          }
          if (hyperCache) {
            const kept = hyperCache.filter(item => item.timestamp < cutoff)
            hyperCache.length = 0
            kept.forEach(item => hyperCache.push(item))
          }
          // ENS entries often lack timestamps, so only remove entries that have
          // a timestamp within the window; keep all entries without timestamps.
          if (ensCache) {
            for (const [name, value] of ensCache.entries()) {
              const ts = (typeof value === 'object' && value !== null) ? value.timestamp : null
              if (ts && ts >= cutoff) ensCache.delete(name)
            }
          }
        }

        // Save caches to disk
        saveIpfsCache()
        saveHyperCache()
        saveEnsCache()

        return { success: true }
      } catch (error) {
        logDebug(`Failed to clear the P2P data lists: ${error.message}`)
        return { success: false, error: error.message }
      }
    })

    // One row taken off a list, by its remove button. The data stays. Only
    // Settings may ask.
    ipcMain.handle('settings-remove-archive-entries', async (event, request) => {
      try {
        if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) throw new Error('Forbidden')
        const { list, removed } = removeFromP2pDataList({ hyperCache, ipfsCache, ensCache }, request)
        if (removed > 0) {
          if (list === 'hyper') saveHyperCache()
          else if (list === 'ipfs') saveIpfsCache()
          else saveEnsCache()
        }
        return { success: true, removed }
      } catch (error) {
        logDebug(`Failed to remove from the P2P data lists: ${error.message}`)
        return { success: false, error: error.message }
      }
    })
  }

  async loadSettings () {
    try {
      const data = await fs.readFile(SETTINGS_FILE, 'utf8')
      const loaded = JSON.parse(data)

      // Start with defaults
      this.settings = { ...DEFAULT_SETTINGS }

      // Existing profiles upgrading to this version should bypass onboarding
      if (loaded && Object.keys(loaded).length > 0 && !('onboardingCompleted' in loaded)) {
        this.settings.onboardingCompleted = true
      }

      // Merge loaded settings, handling nested objects properly
      for (const key in loaded) {
        if (key === 'llm' && typeof loaded[key] === 'object' && loaded[key] !== null) {
          // Simple LLM settings structure
          const llmSettings = loaded.llm

          // Ensure apiKey is 'ollama' for local setup
          if (!llmSettings.apiKey || llmSettings.apiKey === '') {
            llmSettings.apiKey = 'ollama'
          }

          // Keep the user's selected model (don't reset it)
          // Only use default if no model is set
          if (!llmSettings.model) {
            llmSettings.model = DEFAULT_SETTINGS.llm.model
          }

          // Only keep the fields we need
          this.settings.llm = {
            enabled: llmSettings.enabled || false,
            // Saved before the built-in engine existed: the server it named.
            provider: llmSettings.provider === 'builtin' || llmSettings.provider === 'custom' ? llmSettings.provider : 'custom',
            baseURL: llmSettings.baseURL || DEFAULT_SETTINGS.llm.baseURL,
            apiKey: this.decryptApiKey(llmSettings.apiKey || DEFAULT_SETTINGS.llm.apiKey),
            model: llmSettings.model || DEFAULT_SETTINGS.llm.model,
            builtinModel: typeof llmSettings.builtinModel === 'string' ? llmSettings.builtinModel.slice(0, 200) : '',
            memoryEnabled: typeof llmSettings.memoryEnabled === 'boolean' ? llmSettings.memoryEnabled : false,
            meshMemory: llmSettings.meshMemory === true,
            ...mediaChoices(llmSettings)
          }
        } else if (key === 'aiMesh') {
          this.settings.aiMesh = mergeAiMesh(loaded.aiMesh)
        } else if (key === 'statDisplay') {
          this.settings.statDisplay = mergeStatDisplay(loaded.statDisplay)
        } else {
          this.settings[key] = loaded[key]
        }
      }

      // Every profile from before v1 has horizontal tabs written down, chosen or
      // not, because the whole settings object is saved. Each moves to the v1
      // layout once; whatever it picks after that is kept.
      let migrated = false
      if (loaded && loaded.tabLayoutV1 !== true) {
        this.settings.verticalTabs = true
        this.settings.keepTabsExpanded = true
        this.settings.tabLayoutV1 = true
        migrated = true
      }

      // AI comes on with the built-in engine and memory on, once, for every
      // profile that has AI off: AI was off by default before. A server it
      // set up stays under Another server. A profile using a server now, AI
      // on, keeps it.
      if (loaded && loaded.llmBuiltinV2 !== true) {
        if (!loaded.llm || this.settings.llm.enabled !== true) {
          this.settings.llm = { ...this.settings.llm, enabled: true, provider: 'builtin', memoryEnabled: true }
        }
        delete this.settings.llmBuiltinV1
        this.settings.llmBuiltinV2 = true
        migrated = true
      }
      // One write for every move above: a dropped concurrent save (isSaving)
      // could otherwise lose one of them.
      if (migrated) await this.saveSettings()
      if (!this.settings.aiMesh) this.settings.aiMesh = mergeAiMesh(null)
      await this.alignAi()

      logDebug(`Settings loaded successfully: ${Object.keys(loaded).length} keys`)
      return this.settings
    } catch (error) {
      if (error.code === 'ENOENT') {
        logDebug('Settings file not found, creating with defaults')
      } else {
        logDebug(`loadSettings failed: ${error.message}`)
      }

      // Use defaults and create initial file
      this.settings = { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm }, aiMesh: { ...DEFAULT_SETTINGS.aiMesh } }
      await this.saveSettings()
      await this.alignAi()
      return this.settings
    }
  }

  async saveSettings () {
    if (this.isSaving) {
      logDebug('Save already in progress, skipping')
      return
    }

    this.isSaving = true
    try {
      // Ensure directory exists
      await fs.mkdir(path.dirname(SETTINGS_FILE), { recursive: true })

      // Create a copy of settings with encrypted API key
      const settingsToSave = { ...this.settings }
      if (settingsToSave.llm && settingsToSave.llm.apiKey) {
        settingsToSave.llm = {
          ...settingsToSave.llm,
          apiKey: this.encryptApiKey(settingsToSave.llm.apiKey)
        }
      }

      // Atomic write: write to temp file then rename
      const tempFile = SETTINGS_FILE + '.tmp'
      await fs.writeFile(tempFile, JSON.stringify(settingsToSave, null, 2), 'utf8')
      await fs.rename(tempFile, SETTINGS_FILE)

      logDebug('Settings saved successfully')
    } catch (error) {
      logDebug(`saveSettings failed: ${error.message}`)
      throw error
    } finally {
      this.isSaving = false
    }
  }

  validateSetting (key, value) {
    const validators = {
      searchEngine: (v) => ['duckduckgo_noai', 'duckduckgo', 'brave', 'ecosia', 'kagi', 'startpage', 'custom'].includes(v),
      searchEngineAI: (v) => AI_SEARCH_STATES.includes(v),
      customSearchTemplate: (v) => isSearchTemplate(v),
      theme: (v) =>
        [
          'transparent',
          'light',
          'dark',
          'green',
          'cyan',
          'yellow',
          'violet'
        ].includes(v),
      showClock: (v) => typeof v === 'boolean',
      showAiBar: (v) => typeof v === 'boolean',
      clockFormat: (v) => ['12h', '24h'].includes(v),
      verticalTabs: (v) => typeof v === 'boolean',
      keepTabsExpanded: (v) => typeof v === 'boolean',
      wallpaper: (v) => typeof v === 'string',
      wallpaperCustomPath: (v) => v === null || typeof v === 'string',
      pinnedP2PApps: (v) => v === null || (Array.isArray(v) && v.every(id => typeof id === 'string')),
      autoUpdateEnabled: (v) => typeof v === 'boolean',
      memorySaverEnabled: (v) => typeof v === 'boolean',
      memorySaverExclusions: (v) => Array.isArray(v) && v.every(ex => typeof ex === 'string'),
      onboardingCompleted: (v) => typeof v === 'boolean',
      llm: (v) => {
        if (typeof v !== 'object' || v === null) return false

        // Check required fields
        if (typeof v.enabled !== 'boolean') return false
        if (typeof v.baseURL !== 'string') return false
        if (typeof v.apiKey !== 'string') return false
        if (typeof v.model !== 'string') return false
        if (v.memoryEnabled !== undefined && typeof v.memoryEnabled !== 'boolean') return false
        if (v.meshMemory !== undefined && typeof v.meshMemory !== 'boolean') return false
        if (v.provider !== undefined && v.provider !== 'builtin' && v.provider !== 'custom') return false
        if (v.builtinModel !== undefined && (typeof v.builtinModel !== 'string' || v.builtinModel.length > 200)) return false
        // The picture model, speech to text model and voice: '' or one PeerSky offers.
        if (v.imageModel !== undefined && !isImageChoice(v.imageModel)) return false
        if (v.sttModel !== undefined && !isSttChoice(v.sttModel)) return false
        if (v.voice !== undefined && !isVoiceChoice(v.voice)) return false

        return true
      },
      llmBuiltinV2: (v) => typeof v === 'boolean',
      aiMesh: (v) => validateAiMesh(v),
      statDisplay: (v) => validateStatDisplay(v)
    }

    const validator = validators[key]
    if (!validator) {
      logDebug(`No validator for setting: ${key}`)
      return false
    }

    const isValid = validator(value)
    if (!isValid) {
      logDebug(`Validation failed for ${key}: ${value}`)
    }

    return isValid
  }

  applySettings () {
    // Apply all settings to all windows
    this.applySettingChange('theme', this.settings.theme)
    this.applySettingChange('searchEngine', this.settings.searchEngine)
    this.applySettingChange('showClock', this.settings.showClock)
    this.applySettingChange('showAiBar', this.settings.showAiBar)
    this.applySettingChange('clockFormat', this.settings.clockFormat)
    this.applySettingChange('verticalTabs', this.settings.verticalTabs)
    this.applySettingChange('keepTabsExpanded', this.settings.keepTabsExpanded)
    this.applySettingChange('wallpaper', this.settings.wallpaper)
    this.applySettingChange('pinnedP2PApps', this.settings.pinnedP2PApps)
  }

  applySettingChange (key, value) {
    try {
      logDebug(`Applying setting change: ${key} = ${value}`)

      // Get all open windows
      const windows = BrowserWindow.getAllWindows()

      if (key === 'theme') {
        applyColorScheme(value)
        // Guests included: internal pages swap data-theme live instead of
        // waiting for a manual refresh.
        webContents.getAllWebContents().forEach(wc => {
          if (!wc.isDestroyed()) wc.send('theme-changed', value)
        })
        logDebug(`Theme changed to ${value}, notified ${windows.length} windows`)
      } else if (key === 'searchEngine') {
        // Notify windows of search engine change
        windows.forEach(window => {
          if (window && !window.isDestroyed()) {
            window.webContents.send('search-engine-changed', value)
          }
        })
      } else if (key === 'showClock') {
        sendToAllPages('show-clock-changed', value)
      } else if (key === 'showAiBar') {
        sendToOwnPages('show-ai-bar-changed', value)
      } else if (key === 'clockFormat') {
        sendToAllPages('clock-format-changed', value)
      } else if (key === 'wallpaper') {
        sendToAllPages('wallpaper-changed', value)
      } else if (key === 'verticalTabs') {
        windows.forEach(window => {
          if (window && !window.isDestroyed()) {
            window.webContents.send('vertical-tabs-changed', value)
          }
        })
      } else if (key === 'keepTabsExpanded') {
        windows.forEach(window => {
          if (window && !window.isDestroyed()) {
            window.webContents.send('keep-tabs-expanded-changed', value)
          }
        })
      } else if (key === 'wallpaperCustomPath') {
        // When custom path changes, also notify about wallpaper change
        sendToAllPages('wallpaper-changed', this.settings.wallpaper)
      } else if (key === 'pinnedP2PApps') {
        sendToAllPages('pinned-apps-changed', value)
      } else if (key === 'memorySaverEnabled' || key === 'memorySaverExclusions') {
        windows.forEach(window => {
          if (window && !window.isDestroyed()) {
            window.webContents.send('memory-saver-changed', {
              enabled: this.settings.memorySaverEnabled,
              exclusions: this.settings.memorySaverExclusions
            })
          }
        })
      } else if (key === 'aiMesh' || key === 'llm') {
        if (key === 'llm') this.alignAi().catch((error) => logDebug(`AI switch not applied: ${error.message}`))
        // A dynamic import: src/llm/mesh.js imports this file.
        import('./llm/mesh.js')
          .then((mesh) => mesh.applyAiMeshSettings())
          .catch((error) => logDebug(`AI mesh settings not applied: ${error.message}`))
      } else if (key === 'statDisplay') {
        // Settings pages open now show it, as when the monitor's window closes.
        sendToOwnPages('stat-display-changed', value)
        // A dynamic import: stat-display/index.js imports this file.
        import('./stat-display/index.js')
          .then((display) => display.applyStatDisplaySettings())
          .catch((error) => logDebug(`Peer Stat Display not applied: ${error.message}`))
      } else if (key === 'customSearchTemplate') {
        windows.forEach((window) => {
          if (window && !window.isDestroyed()) {
            window.webContents.send(
              'search-engine-changed',
              this.settings.searchEngine
            )
          }
        })
      }

      logDebug(`Applied setting change: ${key} to ${windows.length} windows`)
    } catch (error) {
      logDebug(`Failed to apply setting change ${key}: ${error.message}`)
    }
  }

  // Helper methods
  getSearchEngineUrl (query) {
    const { makeSearch } = require('./utils.js')
    return makeSearch(query, this.settings.searchEngine)
  }

  getSearchEngineName () {
    const engineNames = {
      duckduckgo_noai: 'DuckDuckGo (No AI)',
      duckduckgo: 'DuckDuckGo (AI)',
      brave: 'Brave Search',
      ecosia: 'Ecosia',
      kagi: 'Kagi',
      startpage: 'Startpage',
      custom: 'Custom'
    }
    return engineNames[this.settings.searchEngine] || 'DuckDuckGo (No AI)'
  }

  // Get wallpaper path for current setting
  getWallpaperPath () {
    if (this.settings.wallpaper === 'custom' && this.settings.wallpaperCustomPath) {
      return this.settings.wallpaperCustomPath
    }
    // Return path to built-in wallpaper in wallpapers/defaults/
    const fileName = `${this.settings.wallpaper}.jpg`
    return path.join(
      __dirname,
      'pages',
      'static',
      'assets',
      'wallpapers',
      'defaults',
      fileName
    )
  }

  // Get wallpaper URL for browser usage
  getWallpaperUrl () {
    if (this.settings.wallpaper === 'custom' && this.settings.wallpaperCustomPath) {
      // Extract filename from full path and serve via peersky protocol
      const filename = path.basename(this.settings.wallpaperCustomPath)
      return `peersky://wallpaper/${filename}`
    }
    // Return URL to built-in wallpaper in wallpapers/defaults/
    const fileName = `${this.settings.wallpaper}.jpg`
    return `peersky://static/assets/wallpapers/defaults/${fileName}`
  }
}

app.on('before-quit', e => {
  if (isClearingBrowserCache) {
    e.preventDefault()
    setTimeout(() => app.quit(), 200)
  }
})

// Create singleton instance
const settingsManager = new SettingsManager()

export default settingsManager
