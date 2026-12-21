import { app, BrowserWindow, ipcMain, webContents, session } from 'electron'
import { createLogger } from './logger.js'
import path from 'path'
import fs from 'fs-extra'
import ScopedFS from 'scoped-fs'
import { fileURLToPath } from 'url'
import { attachContextMenus } from './context-menu.js'
import { randomUUID } from 'crypto'
import settingsManager from './settings-manager.js'
import { getIncognitoSession, getPartition, INCOGNITO_PARTITION } from './session.js'
import { clearIncognitoPermissions } from './permissions.js'
import extensionManager from './extensions/index.js'
import { createCoalescedTask } from './coalesce.js'
import { goBackActiveTab, goForwardActiveTab } from './history-nav.js'
import { registerTabDragPreview } from './tab-drag-preview.js'
import { watchHost } from './navigation-restore.js'

const log = createLogger('window-manager')

const __dirname = fileURLToPath(new URL('.', import.meta.url))

const USER_DATA_PATH = app.getPath('userData')
const BOOKMARKS_FILE = path.join(USER_DATA_PATH, 'bookmarks.json')
const PERSIST_FILE = path.join(USER_DATA_PATH, 'lastOpened.json')

const DEFAULT_SAVE_INTERVAL = 30 * 1000

// Quiet period before a requested session save actually runs, and the longest a
// continuous burst (a window drag, a fast series of tab edits) may defer it.
// A save costs one renderer round-trip per window plus two JSON writes, so it
// must not track raw event frequency.
const SAVE_DEBOUNCE_MS = 400
const SAVE_MAX_WAIT_MS = 2000

// A wedged renderer must not hold up the whole snapshot.
const TAB_STATE_TIMEOUT_MS = 2000

// Grace period after the last restored window loads, before autosaves resume.
const RESTORE_SETTLE_MS = 3000
// Hard ceiling on the gate, so a window that never loads cannot wedge it shut.
const RESTORE_GATE_MAX_MS = 30000
const cssPath = path.join(__dirname, 'pages', 'theme')
const cssFS = new ScopedFS(cssPath)

ipcMain.handle('peersky-read-css', async (_event, name) => {
  try {
    const safeName = path.basename(name).replace(/\.css$/, '') + '.css'
    const data = await new Promise((resolve, reject) => {
      cssFS.readFile(safeName, (err, buffer) => {
        if (err) {
          reject(err)
        } else {
          resolve(buffer.toString('utf8'))
        }
      })
    })
    return data
  } catch (err) {
    log.error(`Failed to read CSS ${name}:`, err)
    return ''
  }
})

/**
 * Reject if a renderer round-trip has not answered in time, so one unresponsive
 * window cannot stall a whole session snapshot.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
function withTimeout (promise, ms) {
  let timer
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Renderer did not respond within ${ms}ms`)), ms)
      timer.unref?.()
    })
  ]).finally(() => clearTimeout(timer))
}

class WindowManager {
  constructor () {
    this.windows = new Set()
    this.saverTimer = null
    this.saverInterval = DEFAULT_SAVE_INTERVAL
    this.isSaving = false
    this.isQuitting = false
    this.shutdownInProgress = false
    this.finalSaveCompleted = false
    this.saveQueue = Promise.resolve()
    this.skipSaveOnQuit = false
    this.restoringSession = false
    this.pendingRestores = 0
    this.restoreGateTimer = null

    // High-frequency triggers go through this instead of calling saveOpened
    // directly; see SAVE_DEBOUNCE_MS.
    this.pendingSave = createCoalescedTask({
      run: () => this.saveOpened(),
      waitMs: SAVE_DEBOUNCE_MS,
      maxWaitMs: SAVE_MAX_WAIT_MS,
      onError: (error) => log.error('Error in coalesced session save:', error)
    })

    this.registerListeners()

    // Treat Ctrl+C / SIGTERM as explicit quits in dev:
    if (!app.isPackaged) {
      const handleSignal = (signal) => {
        if (this.shutdownInProgress) {
          log.info(`${signal} received while shutdown already in progress – ignoring.`)
          return
        }

        this.isQuitting = true
        this.shutdownInProgress = true
        this.stopSaver()

        log.info(`${signal} received – saving session state WITHOUT clearing it, then exiting.`);

        (async () => {
          try {
            await this.saveFinal()
          } catch (error) {
            log.error(`Error during ${signal} shutdown save:`, error)
          } finally {
            this.finalSaveCompleted = true
            app.exit(0)
          }
        })()
      }

      process.on('SIGINT', () => handleSignal('SIGINT'))
      process.on('SIGTERM', () => handleSignal('SIGTERM'))
    }

    // Shutdown has exactly one owner, the before-quit handler in main.js. This
    // class used to register a second one that also preventDefault'd, saved the
    // same two files under the same temp names and then called app.exit(0) on
    // its own. The two raced: whichever finished first tore the windows down
    // under the other, which is how a quit could take minutes, die by signal
    // instead of exiting, and leave a half-written session behind.
  }

  registerListeners () {
    // Handles tearing off a single tab into a new window
    ipcMain.on('new-window-with-tab', (event, data) => {
      log.info('Creating new window for torn off tab:', data.url)
      this.open({
        isolate: true,
        // A tab torn out of an incognito window stays incognito.
        incognito: this.findWindowByWebContentsId(event.sender.id)?.incognito === true,
        singleTab: {
          url: data.url,
          title: data.title,
          navigation: data.navigation
        }
      })
    })

    // Which other window, if any, is under a screen point. Used at the end of
    // a tab drag to decide between joining that window and opening a new one.
    // Only a window of the same kind counts: a private tab dropped on a normal
    // window would carry on in the saved session, and the other way round.
    ipcMain.handle('window-at-point', (event, { x, y }) => {
      const incognito = this.findWindowBySenderId(event.sender.id)?.incognito === true
      for (const peersky of this.windows) {
        const win = peersky.window
        if (win.isDestroyed() || win.webContents.id === event.sender.id) continue
        if (peersky.incognito !== incognito) continue
        const b = win.getBounds()
        if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return win.webContents.id
      }
      return null
    })

    // The windows open now, so a tab's menu offers the groups in them only: a
    // window that closed leaves its tabs stored in the page.
    ipcMain.handle('open-window-ids', () => this.all.filter((peersky) => !peersky.window.isDestroyed()).map((peersky) => peersky.windowId))

    // closeSource: the tab was the sender's last, so the sender goes away.
    // The target is focused once it has, or the closing steals focus back.
    ipcMain.on('move-tab-to-window', (event, { targetId, closeSource, ...tab }) => {
      const target = this.findWindowBySenderId(targetId)
      if (!target || target.window.isDestroyed()) return
      // window-at-point never offers a window of the other kind. A request
      // naming one anyway gets a window of the sender's kind, since the sender
      // has already let go of the tab.
      const incognito = this.findWindowBySenderId(event.sender.id)?.incognito === true
      if (target.incognito !== incognito) {
        this.open({ isolate: true, incognito, singleTab: { url: tab.url, title: tab.title, navigation: tab.navigation } })
        if (closeSource) BrowserWindow.fromWebContents(event.sender)?.close()
        return
      }
      target.window.webContents.send('add-tab-at-point', tab)
      const source = closeSource && BrowserWindow.fromWebContents(event.sender)
      if (source && !source.isDestroyed()) {
        source.once('closed', () => { if (!target.window.isDestroyed()) target.window.focus() })
        source.close()
        return
      }
      target.window.focus()
    })
    // Several picked tabs dragged out together: a window of their own, or the
    // window they were dropped on, in the order they had.
    ipcMain.on('new-window-with-tabs', (event, data) => {
      const tabs = movedTabsFrom(data?.tabs)
      if (!tabs.length) return
      log.info(`Creating new window for ${tabs.length} torn off tabs`)
      this.open({
        isolate: true,
        incognito: this.findWindowByWebContentsId(event.sender.id)?.incognito === true,
        ...(tabs.length === 1 ? { singleTab: tabs[0] } : { movedTabs: tabs })
      })
    })

    ipcMain.on('move-tabs-to-window', (event, { targetId, tabs, x, y }) => {
      const list = movedTabsFrom(tabs)
      if (!list.length) return
      const target = this.findWindowBySenderId(targetId)
      const incognito = this.findWindowBySenderId(event.sender.id)?.incognito === true
      // The sender has let go of them already, so they need somewhere to go.
      if (!target || target.window.isDestroyed() || target.incognito !== incognito) {
        this.open({ isolate: true, incognito, ...(list.length === 1 ? { singleTab: list[0] } : { movedTabs: list }) })
        return
      }
      target.window.webContents.send('add-tabs-at-point', { tabs: list, x, y })
      target.window.focus()
    })
    registerTabDragPreview()

    // Handles tearing off a split tab pair into a new window
    ipcMain.on('new-window-with-split-tabs', (event, data) => {
      log.info('Creating new window for torn off split pair')
      this.open({
        isolate: true,
        incognito: this.findWindowByWebContentsId(event.sender.id)?.incognito === true,
        splitLeftUrl: data.leftUrl,
        splitLeftTitle: data.leftTitle,
        splitRightUrl: data.rightUrl,
        splitRightTitle: data.rightTitle,
        splitRatio: data.splitRatio
      })
    })

    // Explicit quit from UI (custom Quit button, etc.).
    // We just call app.quit(); app.on('before-quit') will save session files.
    ipcMain.on('quit-app', () => {
      log.info('Quit app requested from UI')
      this.isQuitting = true
      app.quit()
    })

    // Close the current window and let Electron/main.js decide
    // whether the app should quit (non-macOS) or stay alive (macOS).
    ipcMain.on('close-window', (event) => {
      const senderId = event.sender.id
      const window = this.findWindowBySenderId(senderId)

      if (window) {
        window.window.close()
      }
    })

    ipcMain.on('add-bookmark', (_, { url, title, favicon }) => {
      this.addBookmark({ url, title, favicon })
    })

    ipcMain.handle('get-bookmarks', () => {
      return this.loadBookmarks()
    })

    ipcMain.handle('delete-bookmark', (_event, { url }) => {
      return this.deleteBookmark(url)
    })

    ipcMain.handle('get-tabs', () => {
      return this.getTabs()
    })

    ipcMain.handle('close-tab', (_event, id) => {
      this.sendToMainWindow('close-tab', id)
    })

    ipcMain.handle('activate-tab', async (_event, id) => {
      log.info('Activating tab:', id)

      // Find which window contains this tab
      let targetWindow = null

      for (const peerskyWindow of this.windows.values()) {
        if (peerskyWindow.window && !peerskyWindow.window.isDestroyed()) {
          try {
            const hasTab = await peerskyWindow.window.webContents.executeJavaScript(`
              (function() {
                try {
                  const tabBar = document.querySelector('#tabbar');
                  if (tabBar && tabBar.tabs) {
                    return tabBar.tabs.some(tab => tab.id === ${JSON.stringify(id)});
                  }
                  return false;
                } catch (error) {
                  console.error('Error checking for tab:', error);
                  return false;
                }
              })()
            `)

            if (hasTab) {
              targetWindow = peerskyWindow
              break
            }
          } catch (error) {
            log.info('Error checking tab in window:', error)
            // Continue to next window
          }
        }
      }

      if (targetWindow) {
        // Bring the window to front
        if (targetWindow.window.isMinimized()) {
          targetWindow.window.restore()
        }
        targetWindow.window.focus()
        targetWindow.window.show()

        // Activate the tab in that window
        targetWindow.window.webContents.send('activate-tab', id)

        return { success: true, windowId: targetWindow.windowId }
      } else {
        // Fallback to main window if tab not found
        log.warn(`Tab ${id} not found in any window, falling back to main window`)
        this.sendToMainWindow('activate-tab', id)
        return { success: false, message: 'Tab not found, sent to main window' }
      }
    })

    ipcMain.handle('group-action', (event, data) => {
      const { action } = data

      // For "add-tab" action, send to specific window
      if (action === 'add-tab' || action === 'edit') {
        // Find the window that sent this request
        let senderWindow = this.findWindowByWebContentsId(event.sender.id)

        // If not found directly, it might be a webview - try to find parent window
        if (!senderWindow) {
          // Try to find the parent window by checking all webContents
          const allWebContents = webContents.getAllWebContents()

          for (const wc of allWebContents) {
            if (wc.id === event.sender.id) {
              // Check if this webContents has a hostWebContents (parent)
              if (wc.hostWebContents) {
                senderWindow = this.findWindowByWebContentsId(wc.hostWebContents.id)
                if (senderWindow) {
                  break
                }
              }
            }
          }
        }

        if (senderWindow) {
          // Send the action to the originating window (or its parent if it was a webview)
          this.sendToSpecificWindow(senderWindow, 'group-action', data)
        } else {
          // Fallback to main window if sender not found
          log.warn('Could not find sender window for group action, falling back to main window')
          this.sendToMainWindow('group-action', data)
        }
        this.saveOpened(true)
      } else {
        // For edit, toggle, ungroup, close-group actions, broadcast to ALL windows
        this.windows.forEach(peerskyWindow => {
          if (peerskyWindow.window && !peerskyWindow.window.isDestroyed()) {
            peerskyWindow.window.webContents.send('group-action', data)
          }
        })
      }
      return { success: true }
    })

    // Handle save-state events from renderer (tabs/windows changed)
    ipcMain.on('save-state', () => {
      this.requestSave()
    })
  }

  findWindowBySenderId (senderId) {
    for (const window of this.windows) {
      if (window.window.webContents.id === senderId) {
        return window
      }
    }
    return null
  }

  findWindowByWebContentsId (webContentsId) {
    for (const window of this.windows) {
      if (window.window.webContents.id === webContentsId) {
        return window
      }
    }
    return null
  }

  setQuitting (flag) {
    this.isQuitting = flag
  }

  setSkipSaveOnQuit (flag) {
    this.skipSaveOnQuit = flag
  }

  addBookmark (newBookmark) {
    if (!newBookmark || !newBookmark.url) {
      log.error('Invalid bookmark data provided.')
      return
    }
    try {
      const bookmarks = this.loadBookmarks()
      const existingIndex = bookmarks.findIndex(
        (b) => b.url === newBookmark.url
      )

      if (existingIndex > -1) {
        bookmarks[existingIndex] = {
          ...bookmarks[existingIndex],
          ...newBookmark
        }
        log.info(`Bookmark updated: ${newBookmark.url}`)
      } else {
        bookmarks.push({ ...newBookmark, dateAdded: new Date().toISOString() })
        log.info(`Bookmark added: ${newBookmark.url}`)
      }

      fs.writeJsonSync(BOOKMARKS_FILE, bookmarks, { spaces: 2 })
    } catch (error) {
      log.error('Error adding bookmark:', error)
    }
  }

  deleteBookmark (urlToDelete) {
    if (!urlToDelete) return false
    try {
      log.info(`Attempting to delete bookmark: ${urlToDelete}`)
      const bookmarks = this.loadBookmarks()
      const updatedBookmarks = bookmarks.filter((b) => b.url !== urlToDelete)

      if (bookmarks.length === updatedBookmarks.length) {
        log.warn(
          `Attempted to delete a non-existent bookmark: ${urlToDelete}`
        )
        return false
      }

      fs.writeJsonSync(BOOKMARKS_FILE, updatedBookmarks, { spaces: 2 })
      log.info(`Bookmark deleted: ${urlToDelete}`)
      return true
    } catch (error) {
      log.error(`Error deleting bookmark: ${urlToDelete}`, error)
      return false
    }
  }

  loadBookmarks () {
    try {
      if (!fs.existsSync(BOOKMARKS_FILE)) {
        log.info('Bookmarks file does not exist, creating a new one.')
        fs.writeJsonSync(BOOKMARKS_FILE, [], { spaces: 2 })
      }
      const bookmarks = fs.readJsonSync(BOOKMARKS_FILE)
      if (!Array.isArray(bookmarks)) {
        log.error(
          'Bookmarks file is not an array, resetting to empty array.'
        )
        return []
      }
      return bookmarks
    } catch (error) {
      log.error('Error loading bookmarks:', error)
      return []
    }
  }

  getMainWindow () {
    const entry = this.windows.values().next()
    if (entry && entry.value) {
      return entry.value.window
    }
    return null
  }

  getMainPeerskyWindow () {
    const entry = this.windows.values().next()
    if (entry && entry.value) {
      return entry.value
    }
    return null
  }

  sendToMainWindow (channel, data) {
    const win = this.getMainWindow()
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, data)
    }
  }

  sendToSpecificWindow (peerskyWindow, channel, data) {
    const win = peerskyWindow.window
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, data)
    }
  }

  async getTabs () {
    const { results } = await this.collectTabs()
    return Object.keys(results).length > 0 ? results : null
  }

  /**
   * Read every window's tab state, reporting how many failed to answer so
   * callers can tell an empty session from an unreadable one.
   */
  async collectTabs () {
    const results = {}
    let failed = 0
    // Incognito windows are never written down.
    const validWindows = Array.from(this.windows).filter(w =>
      !w.incognito && w.window && !w.window.isDestroyed() && !w.window.webContents.isDestroyed()
    )

    log.debug(`Getting tabs from ${validWindows.length} windows`)

    // One renderer round-trip per window, run together: with several windows
    // open, doing these in sequence made every save as slow as the sum of them.
    await Promise.all(validWindows.map(async (peerskyWin) => {
      const win = peerskyWin.window

      try {
        const windowId = peerskyWin.windowId
        const tabsData = await withTimeout(win.webContents.executeJavaScript(`
        (() => {
          try {
            const tabBar = document.querySelector('tab-bar, vertical-tabs');
            if (tabBar && typeof tabBar.getTabsStateForSaving === 'function') {
              return tabBar.getTabsStateForSaving();
            }
            // Fallback to localStorage if the new method isn't available for some reason.
            console.warn('Falling back to localStorage to get tab state for window ${windowId}');
            const stored = localStorage.getItem("peersky-browser-tabs");
            if (!stored) return null;
            const allTabs = JSON.parse(stored);
            return allTabs["${windowId}"] || null;
          } catch (e) {
            console.error("Failed to get tabs data from renderer:", e);
            return null;
          }
        })()
      `), TAB_STATE_TIMEOUT_MS)

        if (tabsData && tabsData.tabs) {
          results[windowId] = tabsData
          log.debug(`Got ${tabsData.tabs.length} tabs from window ${windowId}`)
        }
      } catch (e) {
        failed++
        log.error(`Failed to read tabs from window ${peerskyWin.windowId}:`, e.message)
      }
    }))

    return { results, failed, attempted: validWindows.length }
  }

  open (options = {}) {
    const window = new PeerskyWindow(options, this)
    this.windows.add(window)

    window.window.on('closed', () => {
      const wasLastWindow = this.windows.size === 1
      this.windows.delete(window)
      // The last incognito window takes everything its pages kept with it.
      if (window.incognito && !this.all.some((other) => other.incognito)) {
        clearIncognitoPermissions()
        const incognito = getIncognitoSession()
        Promise.all([incognito.clearStorageData(), incognito.clearCache(), incognito.clearAuthCache()])
          .catch((error) => log.warn('Unable to clear the incognito session:', error?.message || error))
      }
      ipcMain.removeListener(
        `webview-did-navigate-${window.id}`,
        window.navigateListener
      )

      // Only save if not shutting down and not closing the last window
      if (!wasLastWindow) {
        this.requestSave()
      }
      // Recently closed windows (recently-closed.js).
      try {
        this.onWindowClosed?.(window)
      } catch (error) {
        log.warn('Unable to note a closed window:', error?.message || error)
      }
    })

    window.window.on('close', (event) => {
      if (this.shutdownInProgress && !this.finalSaveCompleted) {
        log.info(`Preventing window ${window.id} from closing until save completes`)
        event.preventDefault()
        return
      }

      // If this is the last window, mark that we're clearing state
      if (this.windows.size === 1) {
        this.stopSaver()
      }
    })

    // The extra buttons on a mouse arrive as app commands, which Electron only
    // emits on Windows and Linux.
    window.window.on('app-command', (_event, command) => {
      if (command === 'browser-backward') goBackActiveTab(window.window)
      else if (command === 'browser-forward') goForwardActiveTab(window.window)
    })

    // A drag emits move events continuously and a resize emits one per frame;
    // both are coalesced so the snapshot cost does not track the event rate.
    window.window.on('move', () => this.requestSave())
    window.window.on('resize', () => this.requestSave())
    window.webContents.on('did-navigate', () => this.requestSave())

    return window
  }

  get all () {
    return [...this.windows.values()]
  }

  hasIncognitoWindow () {
    return this.all.some((window) => window.incognito)
  }

  async clearSavedState () {
    try {
      log.info('Clearing saved session state (files and browser data)...')
      const TABS_FILE = path.join(USER_DATA_PATH, 'tabs.json')

      // Promise to clear session storage (localStorage, etc.)
      const clearSessionPromise = session.defaultSession.clearStorageData()

      // Promise to clear our custom state files
      const clearFilesPromise = (async () => {
        await fs.outputJson(PERSIST_FILE, [], { spaces: 2 })
        await fs.outputJson(TABS_FILE, {}, { spaces: 2 })
      })()

      await Promise.all([clearSessionPromise, clearFilesPromise])

      log.info('Session state has been cleared successfully.')
    } catch (error) {
      log.error('Error clearing saved session state:', error)
    }
  }

  async saveCompleteState () {
    if (this.skipSaveOnQuit) {
      log.info('Skipping saveCompleteState because skipSaveOnQuit is true.')
      return
    }

    // Save both window positions/sizes and tab data
    const savePromises = [
      this.saveWindowStates(),
      this.saveAllTabsData()
    ]

    await Promise.allSettled(savePromises)
  }

  async saveWindowStates () {
    log.debug(`Starting saveWindowStates with ${this.windows.size} windows`)

    // Filter out destroyed windows BEFORE starting async operations
    const validWindows = Array.from(this.windows).filter(window => {
      try {
        return !window.incognito &&
          !window.window.isDestroyed() &&
          !window.window.webContents.isDestroyed()
      } catch (e) {
        log.error(`Error checking window ${window.id}:`, e)
        return false
      }
    })

    log.debug(`Found ${validWindows.length} valid windows to save`)

    // If there are no live windows…
    if (validWindows.length === 0) {
      // When the app is quitting (Cmd+Q, menu Quit, SIGINT, etc.), we MUST NOT clear
      // the session files. We just leave whatever was last saved on disk.
      if (this.isQuitting || this.shutdownInProgress) {
        log.warn('No valid windows to save during quit – leaving window state file untouched.')
        return
      }

      // Only private windows are open, and those are never written down.
      // Closing the last normal window beside one used to save an empty
      // session here, so the next launch restored nothing.
      if (this.hasIncognitoWindow()) {
        log.info('Only private windows are open, leaving window state file untouched.')
        return
      }

      // But if the app is still running and the user has closed the last window,
      // we DO clear the file so the next launch starts fresh
      log.warn('No valid windows to save – clearing window state file so session does not restore.')
      try {
        const tempPath = PERSIST_FILE + '.tmp'
        await fs.outputJson(tempPath, [], { spaces: 2 })
        await fs.move(tempPath, PERSIST_FILE, { overwrite: true })
        log.info(`Wrote empty window state to ${PERSIST_FILE}`)
      } catch (error) {
        log.error('Error clearing window state file:', error)
      }
      return
    }

    // One round-trip per window for the active URL, run together for the same
    // reason as getTabs(). Promise.all keeps the results in window order;
    // windows that could not be read come back as null and are dropped below.
    const collected = await Promise.all(validWindows.map(async (window) => {
      try {
        // Double-check window is still valid
        if (window.window.isDestroyed() || window.window.webContents.isDestroyed()) {
          log.debug(`Window ${window.id} was destroyed during save, skipping`)
          return null
        }

        // Get window properties synchronously to avoid race conditions
        const position = window.window.getPosition()
        const size = window.window.getSize()
        const windowId = window.windowId

        const url = await withTimeout(window.getURL(), TAB_STATE_TIMEOUT_MS)

        log.debug(`Saved state for window ${windowId}: ${url}`)
        return { windowId, url, position, size }
      } catch (error) {
        log.error(`Error saving window ${window.id}:`, error.message)
        // Continue with other windows
        return null
      }
    }))

    const windowStates = collected.filter(Boolean)

    // Windows are open but none answered. A renderer that timed out is not a
    // window without state, and overwriting the file here loses the session
    // because the main process was busy.
    if (windowStates.length === 0) {
      log.warn(`Keeping window state file: none of the ${validWindows.length} open window(s) reported a URL.`)
      return
    }

    try {
      const tempPath = PERSIST_FILE + '.tmp'
      await fs.outputJson(tempPath, windowStates, { spaces: 2 })
      await fs.move(tempPath, PERSIST_FILE, { overwrite: true })
      log.debug(`Successfully saved ${windowStates.length} window states to ${PERSIST_FILE}`)
    } catch (error) {
      log.error('Error writing window states to file:', error)
      throw error
    }
  }

  async saveAllTabsData () {
    log.debug('Starting saveAllTabsData...')

    try {
      const { results, failed, attempted } = await this.collectTabs()
      const allTabsData = Object.keys(results).length > 0 ? results : null
      const TABS_FILE = path.join(USER_DATA_PATH, 'tabs.json')

      // 🔑 If there are no tabs/windows, clear the tabs file
      if (!allTabsData || Object.keys(allTabsData).length === 0) {
        // Same logic as window states: if we're quitting, do NOT clear the file.
        if (this.isQuitting || this.shutdownInProgress) {
          log.warn('No tabs data to save during quit – leaving tabs file untouched.')
          return
        }

        // Same reasoning as the window state file: a window that did not answer
        // is not a window without tabs.
        if (failed > 0) {
          log.warn(`Keeping tabs file: ${failed} window(s) did not report their tabs.`)
          return
        }

        // Only private windows are open; see saveWindowStates.
        if (attempted === 0 && this.hasIncognitoWindow()) {
          log.info('Only private windows are open, leaving tabs file untouched.')
          return
        }

        log.warn('No tabs data to save – clearing tabs file so session does not restore.')
        try {
          const tempPath = TABS_FILE + '.tmp'
          await fs.outputJson(tempPath, {}, { spaces: 2 })
          await fs.move(tempPath, TABS_FILE, { overwrite: true })
          log.info(`Wrote empty tabs data to ${TABS_FILE}`)
        } catch (error) {
          log.error('Error clearing tabs data file:', error)
        }
        return
      }

      const windowCount = Object.keys(allTabsData).length

      log.debug(`Saving tabs for ${windowCount} windows...`)

      const tempPath = TABS_FILE + '.tmp'
      await fs.outputJson(tempPath, allTabsData, { spaces: 2 })
      await fs.move(tempPath, TABS_FILE, { overwrite: true })

      log.debug(`Successfully saved tabs data to ${TABS_FILE} (${windowCount} windows)`)
    } catch (error) {
      log.error('Error writing tabs data to file:', error)
      throw error
    }
  }

  /**
   * Ask for a session save. Bursts collapse into one run; the last request in a
   * burst is always the one that gets written.
   */
  requestSave () {
    if (this.isQuitting || this.shutdownInProgress) return
    // A restored window navigates before its tab bar has taken the saved tabs,
    // and that navigation used to schedule a save. The save then read an empty
    // tab bar and overwrote the very session it was still restoring.
    if (this.restoringSession) return
    this.pendingSave.schedule()
  }

  /**
   * The final save on the way out. saveOpened refuses to run once shutdown has
   * started, and saveCompleteState on its own skips the queue that keeps saves
   * from overlapping. A quit landing while an interval save is mid-flight would
   * then put two writers on the same two temp paths, and the losing rename can
   * move a torn file into place, which reads back as a corrupt session.
   */
  async saveFinal () {
    const run = this.saveQueue.catch(() => {}).then(() => this.saveCompleteState())
    this.saveQueue = run.catch(() => {})
    return run
  }

  beginSessionRestore (windowCount) {
    if (windowCount <= 0) return
    this.restoringSession = true
    this.pendingRestores = windowCount
    // A window that fails to load, or is closed before it does, never reports
    // back. Without this the gate would stay shut and autosaving would stop for
    // the rest of the run, so the gate always opens on its own eventually.
    clearTimeout(this.restoreGateTimer)
    this.restoreGateTimer = setTimeout(() => this.endSessionRestore(), RESTORE_GATE_MAX_MS)
    this.restoreGateTimer.unref?.()
  }

  finishSessionRestore () {
    if (!this.restoringSession) return
    // A reload of a restored window fires did-finish-load again, so clamp
    // rather than letting the count run negative.
    this.pendingRestores = Math.max(0, this.pendingRestores - 1)
    if (this.pendingRestores > 0) return
    this.endSessionRestore(RESTORE_SETTLE_MS)
  }

  endSessionRestore (delay = 0) {
    clearTimeout(this.restoreGateTimer)
    this.restoreGateTimer = null
    if (!delay) {
      this.restoringSession = false
      return
    }
    const settle = setTimeout(() => { this.restoringSession = false }, delay)
    settle.unref?.()
  }

  /**
   * Run a coalesced save that is still waiting, if any. Used on the way out so
   * the last edits before a quit are not lost to the debounce window.
   */
  async flushPendingSave () {
    return this.pendingSave.flush()
  }

  // A window that comes back with no saved tabs of its own still shows tabs,
  // from its own copy, and is saved like any other. Saves used to stop while
  // it was the only window, so tabs.json, which a send or a backup packs,
  // never got its tabs.
  async saveOpened (forceSave = false) {
    // Never save(periodic saves) during shutdown. The final save on quit goes
    // through saveCompleteState, which deliberately bypasses this.
    if (this.shutdownInProgress) {
      log.info('Shutdown in progress - saveOpened blocked')
      return
    }

    // The interval saver reaches here too, and mid-restore it would snapshot a
    // tab bar that has not taken its tabs yet.
    if (this.restoringSession) {
      log.info('Session restore in progress - saveOpened deferred')
      return
    }

    if (this.finalSaveCompleted) {
      log.info('Final save completed - saveOpened blocked')
      return
    }

    // Queue saves to prevent concurrent operations
    this.saveQueue = this.saveQueue.then(async () => {
      // Double-check we're not shutting down
      if (this.shutdownInProgress || this.finalSaveCompleted) {
        return
      }

      if (this.isSaving && !forceSave) {
        log.warn('Save already in progress')
        return
      }

      this.isSaving = true

      try {
        await this.saveCompleteState()
        return true
      } catch (error) {
        log.error('Error in saveOpened:', error)
        return false
      } finally {
        this.isSaving = false
      }
    })

    return this.saveQueue
  }

  async loadSaved () {
    try {
      const exists = await fs.pathExists(PERSIST_FILE)
      if (!exists) {
        log.info('Persist file does not exist.')
        return []
      }

      const data = await fs.readFile(PERSIST_FILE, 'utf8')
      if (!data.trim()) {
        log.info('Persist file is empty.')
        return []
      }

      let windowStates
      try {
        windowStates = JSON.parse(data)
      } catch (parseError) {
        log.error('Error parsing JSON from lastOpened.json:', parseError)
        const backupPath = PERSIST_FILE + '.backup'
        await fs.move(PERSIST_FILE, backupPath, { overwrite: true })
        log.warn(`Corrupted lastOpened.json backed up to ${backupPath}. Starting fresh.`)
        windowStates = []
      }

      if (!Array.isArray(windowStates)) {
        log.error('Invalid format for window states. Expected an array.')
        return []
      }

      log.info(`Loaded ${windowStates.length} window state(s) from persist file.`)
      return windowStates
    } catch (e) {
      log.error('Error loading saved windows', e)
      return []
    }
  }

  async loadSavedTabs () {
    const TABS_FILE = path.join(USER_DATA_PATH, 'tabs.json')

    try {
      const exists = await fs.pathExists(TABS_FILE)
      if (!exists) {
        log.info('Tabs file does not exist.')
        return {}
      }

      const data = await fs.readFile(TABS_FILE, 'utf8')
      if (!data.trim()) {
        log.info('Tabs file is empty.')
        return {}
      }

      let tabsData
      try {
        tabsData = JSON.parse(data)
      } catch (parseError) {
        log.error('Error parsing JSON from tabs.json:', parseError)
        const backupPath = TABS_FILE + '.backup'
        await fs.move(TABS_FILE, backupPath, { overwrite: true })
        log.warn(`Corrupted tabs.json backed up to ${backupPath}. Starting fresh.`)
        tabsData = {}
      }

      return tabsData
    } catch (e) {
      log.error('Error loading saved tabs', e)
      return {}
    }
  }

  async openSavedWindows () {
    const [windowStates, savedTabs] = await Promise.all([
      this.loadSaved(),
      this.loadSavedTabs()
    ])

    if (windowStates.length === 0) {
      log.info('No windows to restore, creating default window.')
      this.open() // Create default window
      return
    }

    // Hold autosaves off until the restored tabs are actually on screen. Only
    // windows that have tabs to restore report back, and a window can be listed
    // in lastOpened.json with no entry in tabs.json, so counting every window
    // would leave the gate owed a report that never arrives.
    this.beginSessionRestore(windowStates.filter((state) => savedTabs[state.windowId]).length)

    for (const [index, state] of windowStates.entries()) {
      log.info(`Opening saved window ${index + 1}:`, state)
      const options = {
        windowId: state.windowId,
        savedTabs: savedTabs[state.windowId] || null
      }

      if (state.position && Array.isArray(state.position)) {
        const [x, y] = state.position
        options.x = x
        options.y = y
      }

      if (state.size && Array.isArray(state.size)) {
        const [width, height] = state.size
        options.width = width
        options.height = height
      }

      if (state.url) {
        options.url = state.url
      } else {
        options.url = 'peersky://home'
      }

      this.open(options)
    }

    log.info(`${windowStates.length} window(s) restored.`)
  }

  startSaver () {
    this.saverTimer = setInterval(() => {
      this.saveOpened()
    }, this.saverInterval)
    log.info(
      `Window state saver started with interval ${this.saverInterval}ms.`
    )
  }

  stopSaver () {
    // Drop any coalesced save still waiting: shutdown does its own final save,
    // and a late one could overwrite it with a half-torn-down window list.
    this.pendingSave.cancel()
    if (this.saverTimer) {
      clearInterval(this.saverTimer)
      this.saverTimer = null
      log.info('Window state saver stopped.')
    }
  }
}

// What a window is handed for tabs moved into it: their address, title,
// history and icon, nothing else, and at most a window's worth.
const MAX_MOVED_TABS = 100

function movedTabsFrom (list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((tab) => tab && typeof tab.url === 'string' && tab.url)
    .slice(0, MAX_MOVED_TABS)
    .map((tab) => ({
      url: tab.url,
      title: typeof tab.title === 'string' ? tab.title : '',
      ...(tab.navigation && typeof tab.navigation === 'object' && { navigation: tab.navigation }),
      // Its icon's address, shown until it loads (tab-bar.js checks it).
      ...(typeof tab.favicon === 'string' && tab.favicon.length <= 2048 && { favicon: tab.favicon })
    }))
}

class PeerskyWindow {
  constructor (options = {}, windowManager) {
    const { url, isMainWindow = false, newWindow = false, windowId, savedTabs, isolate, singleTab, movedTabs, incognito, ...windowOptions } = options // eslint-disable-line no-unused-vars
    this.window = new BrowserWindow({
      width: 1280,
      height: 800,
      transparent: true,
      backgroundColor: '#00000000',
      frame: false,
      titleBarStyle: 'hidden',
      webPreferences: {
        // The window itself loads favicons, so an incognito one stays in the
        // in-memory session too.
        partition: incognito ? INCOGNITO_PARTITION : getPartition(),
        nodeIntegration: true,
        contextIsolation: false,
        nativeWindowOpen: true,
        webviewTag: true
      },
      ...windowOptions
    })

    this.id = this.window.webContents.id
    this.windowId = windowId || randomUUID()
    // Its pages run in an in-memory session, its tabs are never saved, and
    // extensions never see it.
    this.incognito = incognito === true
    watchHost(this.window.webContents)
    this.savedTabs = savedTabs // Store saved tabs for restoration

    const loadURL = path.join(__dirname, 'pages', 'index.html')
    const query = {
      query: {
        url: url || 'peersky://home',
        ...(settingsManager.settings?.verticalTabs && { verticalTabs: '1' }),
        ...(settingsManager.settings?.keepTabsExpanded && { keepTabsExpanded: '1' }),
        ...(newWindow && { newWindow: 'true' }),
        windowId: this.windowId,
        ...(savedTabs && { restoreTabs: 'true' }),
        ...((isolate || incognito) && { isolate: 'true' }),
        ...(incognito && { incognito: '1' }),
        ...(singleTab && {
          singleTabUrl: singleTab.url,
          singleTabTitle: singleTab.title,
          ...(singleTab.navigation && { singleTabNavigation: JSON.stringify(singleTab.navigation) })
        }),
        ...(movedTabs?.length && { movedTabs: JSON.stringify(movedTabs) }),
        ...(options.splitLeftUrl && {
          splitLeftUrl: options.splitLeftUrl,
          splitLeftTitle: options.splitLeftTitle,
          splitRightUrl: options.splitRightUrl,
          splitRightTitle: options.splitRightTitle,
          splitRatio: options.splitRatio
        })
      }
    }
    this.window.loadFile(loadURL, query)

    // Frost/blur: vibrancy (macOS only), Mica (Win11 only). Win10 gets plain transparent from constructor.
    if (process.platform === 'darwin') {
      this.window.setVibrancy('fullscreen-ui')
    } else if (process.platform === 'win32' && typeof this.window.setBackgroundMaterial === 'function') {
      this.window.setBackgroundMaterial('mica')
    }

    // Attach context menus
    attachContextMenus(this.window, windowManager)

    // Register window with extension system for browser actions
    // Important: Do NOT register this.window.webContents as a tab - it's the shell UI.
    try {
      if (!this.incognito) extensionManager.addWindow(this.window)
    } catch (error) {
      log.warn('Failed to register window with extension system:', error)
    }

    // Register webviews with the extension system as soon as they attach
    // This ensures extensions (especially MV3) can target tabs at document_start
    try {
      this.window.webContents.on('did-attach-webview', (_event, webviewWebContents) => {
        try {
          if (!this.incognito && webviewWebContents && !webviewWebContents.isDestroyed()) {
            // addWindow skips side-panel guests (see SidePanelService.isSidePanelGuest).
            extensionManager.addWindow(this.window, webviewWebContents)
          }
        } catch (e) {
          log.warn('Failed to register attached webview with extension system:', e)
        }
      })
    } catch (e) {
      log.warn('Unable to observe did-attach-webview for extension registration:', e)
    }

    // Reference to windowManager for saving state
    this.windowManager = windowManager

    // Define the listener function
    this.navigateListener = (_event, url) => {
      this.currentURL = url
      log.debug(`Navigation detected in window ${this.id}: ${url}`)
      windowManager.requestSave()
    }

    // Listen for navigation events from renderer
    ipcMain.on(`webview-did-navigate-${this.id}`, this.navigateListener)

    // Inject JavaScript into renderer to set up IPC communication
    this.window.webContents.on('did-finish-load', () => {
      if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
        if (this.savedTabs) {
          this.window.webContents.executeJavaScript(`
        (function() {
          try {
            // CRITICAL: Merge with existing localStorage, don't overwrite
            const existingData = localStorage.getItem('peersky-browser-tabs');
            let allTabsData = {};
            
            if (existingData) {
              try {
                allTabsData = JSON.parse(existingData);
              } catch (e) {
                console.error('Failed to parse existing tabs data:', e);
              }
            }
            
            // Add this window's tabs to the collection
            allTabsData['${this.windowId}'] = ${JSON.stringify(this.savedTabs)};
            
            // Save merged data
            localStorage.setItem('peersky-browser-tabs', JSON.stringify(allTabsData));
            
            console.log('Restored tabs for window ${this.windowId}');
            
            // Trigger tab restoration
            window.dispatchEvent(new CustomEvent('restore-tabs', { 
              detail: { windowId: '${this.windowId}' }
            }));
          } catch (error) {
            console.error('Error restoring tabs:', error);
          }
        })();
      `).catch(error => {
            log.error('Error restoring tabs:', error)
          }).finally(() => {
            this.windowManager?.finishSessionRestore()
          })
        }

        this.window.webContents.executeJavaScript(`
      (function () {
        const { ipcRenderer } = require('electron');
        const sendNav = (url) => ipcRenderer.send('webview-did-navigate-${this.id}', url);
        const tabBar = document.querySelector('#tabbar');

        if (tabBar) {
          tabBar.addEventListener('tab-navigated', (e) => {
            if (e && e.detail && e.detail.url) sendNav(e.detail.url);
          });
        }
        ipcRenderer.send('set-window-id', ${this.id});
      })();
    `).catch((error) => {
          log.error('Error injecting script into webContents:', error)
        })
      }
    })

    this.window.on('closed', () => {
      // Unregister window from extension system
      try {
        // Store webContents reference before window is fully destroyed
        const webContents = this.window?.webContents
        if (webContents && !webContents.isDestroyed()) {
          extensionManager.removeWindow(webContents)
        }
      } catch (error) {
        // Silently ignore errors during shutdown - the extension system is likely shutting down too
        console.debug('Extension system cleanup during shutdown:', error.message)
      }

      ipcMain.removeListener(
        `webview-did-navigate-${this.id}`,
        this.navigateListener
      )
    })
  }

  get webContents () {
    return this.window.webContents
  }

  async getURL () {
    // First check if window is destroyed to avoid unnecessary errors
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) {
      return 'peersky://home'
    }

    try {
      // Increase timeout to 2000ms to handle slow shutdowns
      const timeoutPromise = new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('getURL timeout')), 2000)
      })

      const urlPromise = this.window.webContents.executeJavaScript(`
      (function() {
        try {
          // Try to get URL from the tab bar system
          const tabBar = document.querySelector('#tabbar');
          if (tabBar && tabBar.activeTabId) {
            const activeTab = tabBar.tabs.find(tab => tab.id === tabBar.activeTabId);
            return activeTab ? activeTab.url : 'peersky://home';
          }
          
          // Fallback: try to get from nav box URL input
          const urlInput = document.querySelector('#url');
          if (urlInput && urlInput.value) {
            return urlInput.value;
          }
          
          return 'peersky://home';
        } catch (error) {
          return 'peersky://home';
        }
      })()
    `)

      // Race the promises to ensure we don't hang
      const url = await Promise.race([urlPromise, timeoutPromise])
      return url
    } catch (error) {
      // Don't log timeout errors during shutdown
      if (!this.windowManager || !this.windowManager.shutdownInProgress) {
        log.error('Error getting URL:', error)
      }
      return 'peersky://home'
    }
  }
}
// handling for isolated windows
export function createIsolatedWindow (options = {}) {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      partition: getPartition(),
      nodeIntegration: true,
      contextIsolation: false,
      nativeWindowOpen: true,
      webviewTag: true
    }
  })

  if (options.isolate && options.singleTab) {
    // For isolated windows, pass the specific tab data as URL parameters
    const url = new URL(path.join(__dirname, 'pages', 'index.html'), 'file:')
    url.searchParams.set('url', options.singleTab.url)
    url.searchParams.set('title', options.singleTab.title)
    url.searchParams.set('isolate', 'true')
    win.loadURL(url.toString())
  } else if (options.url) {
    // Regular new window with specific URL
    const url = new URL(path.join(__dirname, 'pages', 'index.html'), 'file:')
    url.searchParams.set('url', options.url)
    win.loadURL(url.toString())
  } else {
    // Default window
    win.loadFile(path.join(__dirname, 'pages', 'index.html'))
  }

  // Frost/blur: vibrancy (macOS only), Mica (Win11 only). Win10 gets plain transparent.
  if (process.platform === 'darwin') {
    win.setVibrancy('fullscreen-ui')
  } else if (process.platform === 'win32' && typeof win.setBackgroundMaterial === 'function') {
    win.setBackgroundMaterial('mica')
  }

  return win
}

export default WindowManager
