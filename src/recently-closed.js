/**
 * Recently closed tabs and windows, in the History menu, as in Chrome, Safari
 * and Firefox: the tab closed last and the window closed last come back, and
 * so does any of the last ten of each.
 *
 * Each window keeps the tabs closed in it, for Cmd+Shift+T in that window
 * (pages/tab-bar.js), and tells main the newest ones for the menu, which lists
 * the focused window's. A window closed by hand is kept here with its tabs as
 * session restore keeps them, pages for Back and Forward included, and opens
 * again where it was.
 *
 * Only in memory, so nothing here is written down. A private window's closed
 * tabs are listed only while it is in front, and go with it; a private window
 * is never kept once closed. Quitting keeps nothing: the next launch restores
 * the session.
 *
 * Only a window's own page can say what it closed. A tab's page cannot.
 */
import { ipcMain, screen } from 'electron'

export const CLOSED_TABS_CHANGED = 'closed-tabs-changed'
export const WINDOW_CLOSING = 'window-closing-tabs'
export const REOPEN_CLOSED_WINDOW = 'reopen-closed-window'

export const CLOSED_WINDOWS_KEPT = 10
export const MENU_ENTRIES = 10
// As long as Chrome shows them.
export const LABEL_LIMIT = 60
const URL_LIMIT = 8192
// A window's tabs, pages for Back and Forward included, in session restore's
// format. Far above any real window, so a page cannot make main hold a lot.
const WINDOW_STATE_LIMIT = 4 * 1024 * 1024
const TABS_LIMIT = 1000

/**
 * What a closed tab is called in the menu: its title, or else its address,
 * cut to LABEL_LIMIT. Control and direction characters are dropped, since a
 * page names itself. On Windows and Linux & marks a menu's key, so it is
 * doubled to show as itself.
 */
export function menuLabel (title, url, platform = process.platform) {
  const clean = (text) => (typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '')
  let label = clean(title) || clean(url) || 'Untitled'
  if (label.length > LABEL_LIMIT) label = `${label.slice(0, LABEL_LIMIT - 1).trimEnd()}…`
  return platform === 'darwin' ? label : label.replace(/&/g, '&&')
}

/** "Example Domain and 2 more tabs": the tab that was in front, and how many more. */
export function windowLabel (entry, platform = process.platform) {
  const label = menuLabel(entry.title, entry.url, platform)
  const more = entry.tabCount - 1
  if (more <= 0) return label
  return `${label} and ${more} more ${more === 1 ? 'tab' : 'tabs'}`
}

// A closed tab as its window reported it, or null for anything else.
export function closedTabEntry (value) {
  if (!value || typeof value !== 'object') return null
  const { key, title, url } = value
  if (!Number.isSafeInteger(key) || key < 1) return null
  if (typeof url !== 'string' || !url || url.length > URL_LIMIT) return null
  try {
    new URL(url) // eslint-disable-line no-new
  } catch {
    return null
  }
  return { key, title: typeof title === 'string' ? title.slice(0, 1000) : '', url }
}

/**
 * A closing window's tabs as its page reported them, copied, or null when
 * there is nothing to bring back: no tabs, too many, or too much.
 */
export function closedWindowState (value) {
  let json = ''
  try {
    json = JSON.stringify(value)
  } catch {
    return null
  }
  if (!json || json.length > WINDOW_STATE_LIMIT) return null
  const state = JSON.parse(json)
  if (!state || !Array.isArray(state.tabs) || !state.tabs.length || state.tabs.length > TABS_LIMIT) return null
  if (!state.tabs.every((tab) => tab && typeof tab.url === 'string' && tab.url && tab.url.length <= URL_LIMIT)) return null
  return state
}

// The bounds to open a window at again: where it was, if that is still on a
// screen, or its size alone.
function boundsToReopen (bounds) {
  if (!bounds) return {}
  const size = { width: bounds.width, height: bounds.height }
  try {
    const visible = screen.getAllDisplays().some(({ workArea: area }) =>
      bounds.x < area.x + area.width && bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height && bounds.y + 40 > area.y)
    return visible ? { ...size, x: bounds.x, y: bounds.y } : size
  } catch {
    return size
  }
}

export class RecentlyClosed {
  /**
   * windowManager opens and finds windows; onChange is told when the menu's
   * lists change.
   */
  constructor ({ windowManager, onChange = () => {}, platform = process.platform }) {
    this.windowManager = windowManager
    this.onChange = onChange
    this.platform = platform
    // By the webContents id of a window's own page: the newest of its closed
    // tabs, newest first.
    this.tabsByWindow = new Map()
    // By the same id: what a window that is closing said it had, and where.
    this.closing = new Map()
    // Closed windows, newest first.
    this.windows = []
    this.nextWindowKey = 1
    // The PeerSky window in front last, for when none is: its windows all
    // minimized, or the DevTools in front.
    this.lastFocusedId = null
  }

  /** A window came to the front (app 'browser-window-focus'). */
  windowFocused (win) {
    try {
      const id = win && !win.isDestroyed() ? win.webContents.id : null
      if (id !== null && this.windowManager.findWindowBySenderId(id)) this.lastFocusedId = id
    } catch {}
  }

  setup () {
    ipcMain.on(CLOSED_TABS_CHANGED, (event, list) => this.tabsReported(event.sender.id, list))
    ipcMain.on(WINDOW_CLOSING, (event, state) => {
      this.windowClosing(event.sender.id, state)
      event.returnValue = true
    })
    // Never from a private window, which has nothing closed in it to bring back.
    ipcMain.on(REOPEN_CLOSED_WINDOW, (event) => {
      const window = this.windowManager.findWindowBySenderId(event.sender.id)
      if (window && !window.incognito) this.reopenWindow()
    })
  }

  tabsReported (senderId, list) {
    if (!this.windowManager.findWindowBySenderId(senderId)) return
    const tabs = (Array.isArray(list) ? list.slice(0, MENU_ENTRIES) : []).map(closedTabEntry).filter(Boolean)
    if (tabs.length) this.tabsByWindow.set(senderId, tabs)
    else this.tabsByWindow.delete(senderId)
    this.onChange()
  }

  windowClosing (senderId, state) {
    const window = this.windowManager.findWindowBySenderId(senderId)
    // A private window is never kept.
    if (!window || window.incognito) return
    const kept = closedWindowState(state)
    if (!kept) {
      this.closing.delete(senderId)
      return
    }
    let bounds = null
    try {
      if (!window.window.isDestroyed()) bounds = window.window.getNormalBounds()
    } catch {}
    this.closing.set(senderId, { state: kept, bounds })
  }

  /** Called when a window has closed. Keeps it, if it was closed by hand. */
  windowClosed (window) {
    const id = window.id
    const closing = this.closing.get(id)
    this.closing.delete(id)
    const hadTabs = this.tabsByWindow.delete(id)
    const quitting = this.windowManager.isQuitting || this.windowManager.shutdownInProgress
    if (closing && !window.incognito && !quitting) {
      const { state, bounds } = closing
      const front = state.tabs.find((tab) => tab.id === state.activeTabId) || state.tabs[0]
      this.windows.unshift({
        key: this.nextWindowKey++,
        title: front.title,
        url: front.url,
        tabCount: state.tabs.length,
        state,
        bounds
      })
      this.windows.length = Math.min(this.windows.length, CLOSED_WINDOWS_KEPT)
      this.onChange()
    } else if (hadTabs) {
      this.onChange()
    }
  }

  /** Opens the closed window with this key, or the one closed last. False if there is none. */
  reopenWindow (key = null) {
    const index = key === null ? 0 : this.windows.findIndex((entry) => entry.key === key)
    const entry = this.windows[index]
    if (!entry) return false
    this.windows.splice(index, 1)
    this.onChange()
    const window = this.windowManager.open({ savedTabs: entry.state, ...boundsToReopen(entry.bounds) })
    try { window?.window?.focus() } catch {}
    return true
  }

  // The window whose page has this id, if it is one of PeerSky's and open.
  liveWindow (id) {
    const window = this.windowManager.findWindowBySenderId(id)
    return window && !window.window.isDestroyed() ? window : null
  }

  /** Brings back the closed tab with this key in the window it was closed in. */
  reopenTab (windowId, key, call) {
    const window = this.liveWindow(windowId)
    if (!window) return false
    window.window.webContents.executeJavaScript(call).catch(() => {})
    if (window.window.isMinimized()) window.window.restore()
    window.window.focus()
    return true
  }

  /**
   * The History menu, for the window in front (a BrowserWindow or null), or
   * else the PeerSky window that was. tabBarCall builds the call that runs in
   * a window's tab bar.
   */
  historyMenu (focused, { tabBarCall, reopenLast }) {
    let windowId = null
    try {
      windowId = focused && !focused.isDestroyed() ? focused.webContents.id : null
    } catch {}
    let front = windowId !== null ? this.liveWindow(windowId) : null
    if (!front && this.lastFocusedId !== null) {
      front = this.liveWindow(this.lastFocusedId)
      if (front) windowId = this.lastFocusedId
    }
    const tabs = (front && this.tabsByWindow.get(windowId)) || []
    // A private window in front sees only what was closed in it, as in Chrome.
    const windows = front?.incognito ? [] : this.windows
    const none = (label) => [{ label, enabled: false }]
    return [
      {
        label: 'Reopen Closed Tab',
        accelerator: 'CommandOrControl+Shift+T',
        // File has it with this key too. Shown here, run from there.
        registerAccelerator: false,
        enabled: tabs.length > 0 || windows.length > 0,
        click: reopenLast
      },
      {
        label: 'Reopen Closed Window',
        enabled: windows.length > 0,
        click: () => this.reopenWindow()
      },
      { type: 'separator' },
      {
        label: 'Recently Closed Tabs',
        enabled: tabs.length > 0,
        submenu: tabs.length
          ? tabs.map(({ key, title, url }) => ({
            label: menuLabel(title, url, this.platform),
            click: () => this.reopenTab(windowId, key, tabBarCall('reopenClosedTab', key))
          }))
          : none('No Closed Tabs')
      },
      {
        label: 'Recently Closed Windows',
        enabled: windows.length > 0,
        submenu: windows.length
          ? windows.map((entry) => ({
            label: windowLabel(entry, this.platform),
            click: () => this.reopenWindow(entry.key)
          }))
          : none('No Closed Windows')
      }
    ]
  }
}
