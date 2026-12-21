// Quiet period before a tab-state write actually runs. Short enough that a
// crash loses nothing a user would notice, long enough to collapse the burst of
// calls a single tab action produces.
const TAB_STATE_SAVE_DEBOUNCE_MS = 150

// A title for a page that never gave one: the file's name, or the site's.
// Opened straight, a video, a sound or any other file Chromium does not name
// has no title of its own, and the tab kept the one before it, so a hyper://
// video opened in a new tab said "Home". A picture gets Chromium's own name,
// "cat.png (40×30)", which is kept.
function titleFromAddress (url) {
  try {
    const parsed = new URL(url)
    const name = parsed.pathname.split('/').filter(Boolean).pop() || ''
    let decoded = name
    try { decoded = decodeURIComponent(name) } catch {}
    return decoded || parsed.host || url
  } catch {
    return ''
  }
}

// What a page with no title of its own is called: the name Chromium made for
// it from its address, such as "example.com/notes.txt", or else its file's
// name or its site.
function titleWithoutOwn (url, made) {
  if (!made || made === url) return titleFromAddress(url)
  // Chromium names a local file by its name with # and % left escaped, so
  // "Invoice #12.txt" said "Invoice %2312.txt".
  if (url.startsWith('file:')) {
    try { return decodeURIComponent(made) } catch {}
  }
  return made
}

// A failed load is shown by navigating the tab to peersky://error.html, so a
// plain reload reloads the error page and the address that failed is never
// tried again. The scheme is checked because the url parameter travels in a
// URL a page can craft.
const RELOADABLE_SCHEMES = new Set([
  'http:', 'https:', 'peersky:', 'browser:', 'ipfs:', 'ipns:', 'pubsub:',
  'hyper:', 'hs:', 'web3:', 'bittorrent:', 'bt:', 'magnet:', 'webtorrent:', 'file:'
])

function failedUrlBehindErrorPage (webview) {
  let current = ''
  try {
    current = webview.getURL?.() || webview.getAttribute('src') || ''
  } catch {
    current = webview.getAttribute('src') || ''
  }
  if (!current.includes('error.html')) return null
  try {
    const failed = new URL(current).searchParams.get('url')
    if (!failed) return null
    return RELOADABLE_SCHEMES.has(new URL(failed).protocol) ? failed : null
  } catch {
    return null
  }
}

// Two spellings of one address, such as https://example.com and
// https://example.com/.
function sameAddress (a, b) {
  try {
    return new URL(a).href === new URL(b).href
  } catch {
    return false
  }
}

// A tab whose page gave no icon. icon16.png, the one named here before, is not
// in static/assets, so those tabs showed an empty slot.
const DEFAULT_TAB_ICON = 'url(peersky://static/assets/favicon.ico)'

// The tabs a window shows as it comes back: the one in front, with the other
// half of its split. Every other web page loads the first time it is shown;
// pages that run behind other tabs still load at once (runsBehindOtherTabs).
// Loaded all at once, behind the one in front, each page was laid out in a
// webview with no size, so a page that measures the window once drew itself
// for 0 by 0, and they all loaded while uBlock Origin was still starting,
// which stopped their styles, scripts and pictures and never loaded them
// again: Wikipedia came back as plain text until reloaded.
function tabsShownAtRestore ({ tabs, activeTabId, splitPairs } = {}) {
  const ids = (Array.isArray(tabs) ? tabs : []).map(tab => tab?.id)
  const front = ids.includes(activeTabId) ? activeTabId : ids[0]
  const shown = new Set()
  if (!front) return shown
  shown.add(front)
  for (const split of Array.isArray(splitPairs) ? splitPairs : []) {
    if (split?.leftTabId === front || split?.rightTabId === front) {
      shown.add(split.leftTabId)
      shown.add(split.rightTabId)
    }
  }
  return shown
}

// Pages that keep something going behind other tabs load as their window
// comes back, shown or not, as every tab did before: PeerSky's own P2P apps,
// whose pages do work of their own (a P2PMD note this computer hosts is hosted
// again by its page, so its guests waited for the tab to be opened), and pages
// on the P2P schemes, whose drive or torrent this computer shares from the
// moment the page opens it. Memory Saver leaves PeerSky's P2P apps awake too.
const RUNS_BEHIND_SCHEMES = new Set(['hyper:', 'ipfs:', 'ipns:', 'hs:', 'bittorrent:', 'bt:', 'magnet:', 'webtorrent:'])

function runsBehindOtherTabs (url) {
  try {
    const { protocol, host } = new URL(url)
    return protocol === 'peersky:' ? host.toLowerCase() === 'p2p' : RUNS_BEHIND_SCHEMES.has(protocol)
  } catch {
    return false
  }
}

// A tab's icon as kept for its next start, so a tab that has not loaded yet
// still shows its site's icon: the address of the icon its page gave, from the
// web or the browser's own schemes, or null.
const SAVED_ICON_SCHEMES = new Set(['http:', 'https:', 'peersky:', 'browser:', 'hyper:', 'ipfs:', 'ipns:'])

function savedIconAddress (value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null
  try {
    const url = new URL(value)
    return SAVED_ICON_SCHEMES.has(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

// The icon a tab shows, read back from its style: url("...") as the browser
// writes it, quotes and backslashes escaped.
function shownIconAddress (backgroundImage) {
  const quoted = /^url\("((?:[^"\\]|\\.)*)"\)$/.exec(backgroundImage || '')
  return quoted ? savedIconAddress(quoted[1].replace(/\\(.)/g, '$1')) : null
}

// A saved icon back in a style, inside a CSS string it cannot leave.
function iconStyle (address) {
  const href = savedIconAddress(address)
  return href ? `url("${href.replace(/["\\]/g, '\\$&')}")` : null
}

// Tabs closed in this window, the last one last, for Cmd+Shift+T. Chrome keeps
// 25. Only in this window's memory, so a private window's are never written
// down, and each window reopens its own. Both tab layouts share it. The
// newest go to main for the History menu, which can bring back any of them
// by its key (recently-closed.js).
const CLOSED_TABS_KEPT = 25
const CLOSED_TABS_IN_MENU = 10
const closedTabs = []
let lastClosedTabKey = 0

function reportClosedTabs () {
  try {
    require('electron').ipcRenderer.send('closed-tabs-changed', closedTabs
      .slice(-CLOSED_TABS_IN_MENU)
      .reverse()
      .map(({ key, title, url }) => ({ key, title, url })))
  } catch (_) {}
}

// Two addresses on one site: scheme and host. URL.origin gives "null" for
// peersky: and the P2P schemes, so it cannot be used.
function sameSite (a, b) {
  try {
    const left = new URL(a)
    const right = new URL(b)
    return left.protocol === right.protocol && left.host === right.host
  } catch {
    return false
  }
}

function isWebAddress (url) {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

// This page runs with node integration, so markup built from any stored or
// page-supplied string must go through here.
function escapeHtml (value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c])
}

class TabBar extends HTMLElement {
  constructor () {
    super()
    this.tabs = []
    this.activeTabId = null
    this.tabCounter = 0
    this.webviews = new Map() // Store webviews by tab ID
    this.zoomLevels = new Map() // Zoom level by tab ID
    this.listenForPinchZoom()
    this.faviconsByTab = new Map() // By tab ID, the icons of pages it showed, by address
    // By webview, the page it last showed, and that page's icon while the new
    // page has sent none. The tab's url is no use for the first: typing an
    // address sets it before the page loads.
    this.lastPageUrl = new WeakMap()
    this.iconBeforeNavigation = new WeakMap()
    // By webview, the icon Chromium last sent for it, whichever page sent it.
    this.reportedIcon = new WeakMap()
    this._tabsStateTimer = null // Pending coalesced saveTabsState write
    this.webviewContainer = null // Will be set by connectWebviewContainer
    this.pinnedTabs = new Set() // Track pinned tabs
    this.selectedTabIds = new Set() // Tabs picked with Cmd or Ctrl to move together
    this.tabGroups = new Map() // Store tab groups
    this.tabGroupAssignments = new Map() // Track tab group assignments
    // const rootStyle = getComputedStyle(document.documentElement);
    this.groupColors = [
      'var(--browser-theme-primary-highlight)',
      'var(--browser-theme-secondary-highlight)',
      'var(--peersky-nav-button-active)',
      'var(--peersky-nav-button-hover)',
      'var(--peersky-nav-button-inactive)'
    ]
    this.memorySaverEnabled = false
    this.memorySaverExclusions = []
    this._hideHoverCard = null // Hides the tab card on its way or showing
    this.listenForPagePointer()
    this.draggedTabId = null
    const params = new URLSearchParams(window.location.search)
    this.windowId = params.get('windowId') || 'main'
    // An incognito window's tabs are never written down.
    this.isIncognito = params.get('incognito') === '1'
    this.buildTabBar()
    this.setupBrowserCloseHandler()
    this.setupTabContextMenu()
    this.splitPairs = []
    this.pendingSplit = {
      isActive: false,
      leftTabId: null
    }
  }

  // Connect to the webview container where all webviews will live
  connectWebviewContainer (container) {
    this.webviewContainer = container
    // After connecting container, restore or create initial tabs
    this.restoreOrCreateInitialTabs()

    // Force activation of the initial tab's webview after a delay
    setTimeout(() => this.forceActivateCurrentTab(), 300)

    // Initialize memory saver
    this.initMemorySaver()
  }

  disconnectedCallback () {
    // Write out anything the coalescing window was still holding, rather than
    // dropping the last edits along with the timer.
    if (this._tabsStateTimer) this.flushTabsState()
    // Cleanup Memory Saver listeners and intervals
    if (this._memorySaverInterval) {
      clearInterval(this._memorySaverInterval)
      this._memorySaverInterval = null
    }
    if (this._memorySaverListener) {
      const { ipcRenderer } = require('electron')
      ipcRenderer.removeListener('memory-saver-changed', this._memorySaverListener)
      this._memorySaverListener = null
    }
    if (this._pagePointerListener) {
      const { ipcRenderer } = require('electron')
      ipcRenderer.removeListener('page-pointer', this._pagePointerListener)
      this._pagePointerListener = null
    }
  }

  // A page is a process of its own, so a pointer that goes from a tab straight
  // into it never leaves the tab as far as this window can tell, and the tab's
  // card came up over the page a few seconds later, while you typed in it. The
  // main process says when the pointer is in a page.
  listenForPagePointer () {
    try {
      const { ipcRenderer } = require('electron')
      this._pagePointerListener = () => {
        if (this._hideHoverCard) this._hideHoverCard()
      }
      ipcRenderer.on('page-pointer', this._pagePointerListener)
    } catch (error) {
      console.warn('Tab cards will not hear about the pointer in a page:', error)
    }
  }

  async initMemorySaver () {
    try {
      const { ipcRenderer } = require('electron')

      // Load initial settings
      this.memorySaverEnabled = await ipcRenderer.invoke('settings-get', 'memorySaverEnabled')
      this.memorySaverExclusions = await ipcRenderer.invoke('settings-get', 'memorySaverExclusions')

      // Listen for changes
      this._memorySaverListener = (_, data) => {
        this.memorySaverEnabled = data.enabled
        this.memorySaverExclusions = data.exclusions || []
      }
      ipcRenderer.on('memory-saver-changed', this._memorySaverListener)

      // Start background check loop (every 1 minute)
      this._memorySaverInterval = setInterval(() => this.checkMemorySaver(), 60000)
    } catch (error) {
      console.warn('Failed to initialize memory saver in TabBar:', error)
    }
  }

  isUrlExcluded (url) {
    if (!url || !this.memorySaverExclusions || !this.memorySaverExclusions.length) return false
    try {
      const parsedUrl = new URL(url)

      for (const pattern of this.memorySaverExclusions) {
        if (!pattern) continue

        if (pattern.includes('*')) {
          try {
            const escapedPattern = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
            const regexPattern = escapedPattern.replace(/\*/g, '.*')
            const regex = new RegExp(`^${regexPattern}$`, 'i')
            if (regex.test(url) || regex.test(parsedUrl.host + parsedUrl.pathname) || regex.test(parsedUrl.hostname)) {
              return true
            }
          } catch (err) {
            console.warn(`[Memory Saver] Invalid pattern: ${pattern}`, err)
          }
        } else {
          // Ignore case (web3 hosts keep theirs) and a trailing slash.
          // hostname has no port, so localhost covers localhost:3000.
          const site = pattern.toLowerCase().replace(/\/+$/, '')
          const hosts = [parsedUrl.host, parsedUrl.hostname].map((host) => host.toLowerCase())
          const onSite = site !== '' && hosts.some((host) => host === site || host.endsWith('.' + site))
          if (onSite || url.startsWith(pattern)) {
            return true
          }
        }
      }
    } catch (e) {
      return this.memorySaverExclusions.some(pattern => url.includes(pattern.replace(/\*/g, '')))
    }
    return false
  }

  checkMemorySaver () {
    if (!this.memorySaverEnabled) return

    // 30 minutes in ms
    const IDLE_THRESHOLD = 30 * 60 * 1000
    const now = Date.now()

    for (const tab of this.tabs) {
      // Skip active tab
      if (tab.id === this.activeTabId) continue

      // Skip correctly already suspended ones, and ones not loaded yet
      if (tab.isSuspended || tab.loadWhenShown) continue

      // Skip pinned tabs
      if (this.pinnedTabs.has(tab.id)) continue

      // Check idle time
      const idleTime = now - (tab.lastActiveTime || now)
      if (idleTime > IDLE_THRESHOLD) {
        // Check exclusion list
        if (this.isUrlExcluded(tab.url)) continue

        // Check if audible (playing audio/video media)
        const webview = this.webviews.get(tab.id)
        if (webview) {
          try {
            const { ipcRenderer } = require('electron')
            const webContentsId = typeof webview.getWebContentsId === 'function'
              ? webview.getWebContentsId()
              : null
            if (webContentsId != null) {
              const isAudible = ipcRenderer.sendSync('is-webcontents-audible', webContentsId)
              if (isAudible) continue
            }
          } catch (e) {
            console.warn('Failed to determine audibility for tab', e)
          }
        }

        this.suspendTab(tab.id)
      }
    }
  }

  async suspendTab (tabId) {
    const tab = this.tabs.find(t => t.id === tabId)
    const webview = this.webviews.get(tabId)
    if (!tab || !webview) return

    // Capture webContentsId once while the webview is still alive,
    // so both the navigation save and the extension unregister can reuse it
    // safely after webview.remove() is called.
    let webContentsId = null
    try {
      webContentsId = typeof webview.getWebContentsId === 'function'
        ? webview.getWebContentsId()
        : null
    } catch (e) {
      console.warn('Failed to get webContentsId for sleeping tab', e)
    }

    // Save history only if not already tracked by fallback mechanism
    if (!tab.savedNavigation || !tab.savedNavigation.entries?.length) {
      if (webContentsId != null) {
        try {
          const { ipcRenderer } = require('electron')
          tab.savedNavigation = ipcRenderer.sendSync('get-tab-navigation', webContentsId)
        } catch (e) {
          console.warn('Failed to save nav history for sleeping tab', e)
        }
      }
    }

    // Destroy webview
    webview.remove()
    this.webviews.delete(tabId)
    this.zoomLevels.delete(tabId)
    this.faviconsByTab.delete(tabId)

    // Unregister extension cleanly (reuse the already-captured id)
    if (webContentsId != null) {
      try {
        const { ipcRenderer } = require('electron')
        ipcRenderer.invoke('extensions-unregister-webview', webContentsId).catch(err => {
          console.warn('Failed to unregister webview extensions for sleeping tab', err)
        })
      } catch (e) {
        console.warn('Error while requesting webview extension unregister for sleeping tab', e)
      }
    }

    // Mark as suspended
    tab.isSuspended = true

    // Update UI (add sleeping styling)
    const tabElement = document.getElementById(tabId)
    if (tabElement) {
      // Add sleeping UI state
      tabElement.classList.add('sleeping')
    }

    console.log(`Memory Saver: Suspended inactive tab ${tabId} (${tab.url})`)
  }

  restoreNavigationForWebview (tabId, webview, navigation, reason = 'tab') {
    if (!webview || !navigation?.entries?.length) return

    const { entries, activeIndex } = navigation
    const { ipcRenderer } = require('electron')
    let restored = false

    const attemptRestore = async () => {
      if (restored || !document.body.contains(webview)) return

      try {
        const webContentsId = webview.getWebContentsId()
        if (webContentsId == null) return

        restored = true
        const result = await ipcRenderer.invoke('restore-navigation-history', {
          webContentsId,
          entries,
          activeIndex
        })
        const tab = this.tabs.find(t => t.id === tabId)
        if (result?.success && tab) tab.savedNavigation = null

        this.dispatchEvent(new CustomEvent('navigation-state-changed', {
          detail: { tabId }
        }))
        this.saveTabsState()
      } catch (e) {
        console.warn(`Failed to restore ${reason} nav history:`, e)
      }
    }

    webview.addEventListener('dom-ready', attemptRestore, { once: true })
  }

  forceActivateCurrentTab () {
    if (!this.activeTabId) {
      if (this.tabs.length > 0) {
        const persistedTabs = this.loadPersistedTabs()
        let tabToSelect = null

        if (persistedTabs && persistedTabs.activeTabId) {
          tabToSelect = this.tabs.find(tab => tab.id === persistedTabs.activeTabId)
        }

        if (!tabToSelect) {
          tabToSelect = this.tabs[this.tabs.length - 1]
        }

        this.selectTab(tabToSelect.id)
      }
      return
    }

    // Re-select the active tab to force webview initialization
    this.selectTab(this.activeTabId)

    // Get the active webview
    const activeWebview = this.webviews.get(this.activeTabId)
    if (!activeWebview) return

    // Force display and focus
    activeWebview.style.display = 'flex'
    activeWebview.focus()

    // Get current URL and reload if needed
    const tab = this.tabs.find(tab => tab.id === this.activeTabId)
    if (activeWebview && tab) {
      const currentSrc = activeWebview.getAttribute('src')
      // Avoid aborting in-flight navigation with a duplicate src
      if (currentSrc !== tab.url && !activeWebview.isLoading?.()) {
        activeWebview.setAttribute('src', tab.url)
      }
    }

    // Multiple focus attempts with increasing delay
    const focusTimes = [50, 200, 500]
    focusTimes.forEach(time => {
      setTimeout(() => {
        if (activeWebview && document.body.contains(activeWebview)) {
          activeWebview.style.display = 'flex'
          activeWebview.focus()
        }
      }, time)
    })
    setTimeout(() => this.refreshGroupStyles(), 600)
  }

  buildTabBar () {
    this.id = 'tabbar'
    this.className = 'tabbar'

    // Create add tab button
    const addButton = document.createElement('button')
    addButton.id = 'add-tab'
    addButton.className = 'add-tab-button'
    addButton.innerHTML = '+'
    addButton.title = 'New Tab'
    addButton.addEventListener('click', (e) => {
      e.currentTarget.blur()
      this.addTab()
    })

    this.tabContainer = document.createElement('div')
    this.tabContainer.className = 'tab-container'

    this.appendChild(this.tabContainer)
    this.tabContainer.appendChild(addButton)

    // enable mouse-wheel => horizontal scroll
    this.tabContainer.addEventListener('wheel', e => {
      // only intercept vertical scrolls
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        this.tabContainer.scrollLeft += e.deltaY
      }
    })

    this.tabContainer.addEventListener('pointerdown', this.handlePointerDown.bind(this))
    // Nothing in the strip starts a native drag either, for the same reason.
    this.tabContainer.addEventListener('dragstart', (e) => e.preventDefault())

    // Don't add first tab automatically here anymore
    // Will be handled in restoreOrCreateInitialTabs
  }

  // Restore persisted tabs or create initial home tab
  restoreOrCreateInitialTabs () {
    // Check if this is an isolated window
    const searchParams = new URL(window.location.href).searchParams
    const isIsolated = searchParams.get('isolate') === 'true'
    const initialUrl = searchParams.get('url')
    const singleTabUrl = searchParams.get('singleTabUrl')
    const singleTabTitle = searchParams.get('singleTabTitle')

    const splitLeftUrl = searchParams.get('splitLeftUrl')
    const splitRightUrl = searchParams.get('splitRightUrl')

    if (isIsolated && splitLeftUrl && splitRightUrl) {
      const leftTitle = searchParams.get('splitLeftTitle') || 'New Tab'
      const rightTitle = searchParams.get('splitRightTitle') || 'New Tab'
      const ratio = parseInt(searchParams.get('splitRatio') || '50', 10)

      const leftTabId = this.addTab(splitLeftUrl, leftTitle)
      const rightTabId = this.addTab(splitRightUrl, rightTitle)

      this.splitPairs.push({ leftTabId, rightTabId, splitRatio: ratio })

      const leftTab = document.getElementById(leftTabId)
      const rightTab = document.getElementById(rightTabId)

      if (leftTab && rightTab && leftTab.parentNode) {
        leftTab.classList.add('split-left')
        rightTab.classList.add('split-right')

        if (leftTab.nextSibling !== rightTab) {
          leftTab.parentNode.insertBefore(rightTab, leftTab.nextSibling)
        }
      }

      this.selectTab(rightTabId)
      return
    }

    // Several picked tabs dragged out of another window, in their order.
    let movedTabs = []
    try { movedTabs = JSON.parse(searchParams.get('movedTabs') || '[]') } catch (_) {}
    if (isIsolated && Array.isArray(movedTabs) && movedTabs.length) {
      let first = null
      for (const tab of movedTabs) {
        if (!tab || typeof tab.url !== 'string') continue
        const tabId = `tab-${this.tabCounter++}`
        // The one shown loads now, the others when first shown, as after a restart.
        this.addTabWithId(tabId, tab.url, tab.title || 'New Tab', { navigation: tab.navigation || null, loadWhenShown: first !== null && !runsBehindOtherTabs(tab.url) })
        this.showSavedIcon(tabId, tab.favicon)
        first = first || tabId
      }
      if (first) {
        this.selectTab(first, true)
        return
      }
    }

    if (isIsolated && (singleTabUrl || initialUrl)) {
      // For isolated windows, ONLY create the specified tab and don't load any persisted tabs
      const tabUrl = singleTabUrl || initialUrl
      const tabTitle = singleTabTitle || searchParams.get('title') || 'New Tab'
      const navigation = JSON.parse(searchParams.get('singleTabNavigation') || 'null')
      const tabId = `tab-${this.tabCounter++}`
      this.addTabWithId(tabId, tabUrl, tabTitle, { navigation })
      this.selectTab(tabId, true)
      // Don't call saveTabsState() here to avoid overwriting the main window's tabs
      return
    }
    // we should ALWAYS try to load from persisted data first
    const persistedTabs = this.loadPersistedTabs()
    if (persistedTabs && persistedTabs.tabs.length > 0) {
      this.restoreTabs(persistedTabs)
      return
    }

    // if no persisted tab was there , then create new default tab
    const urlToLoad = initialUrl || 'peersky://home'
    const title = initialUrl ? 'New Tab' : 'Home'
    this.addTab(urlToLoad, title)
    this.saveTabsState()
  }

  // Load persisted tabs from localStorage
  loadPersistedTabs () {
    try {
      const stored = localStorage.getItem('peersky-browser-tabs')
      if (!stored) return null
      const allTabs = JSON.parse(stored)
      return allTabs[this.windowId] || null
    } catch (error) {
      console.error('Failed to load persisted tabs:', error)
      return null
    }
  }

  loadAllPersistedTabs () {
    try {
      const stored = localStorage.getItem('peersky-browser-tabs')
      if (!stored) return null
      return JSON.parse(stored)
    } catch (error) {
      console.error('Failed to load persisted tabs:', error)
      return {}
    }
  }

  // Get all tab groups from all windows
  getAllTabGroups () {
    const allTabsData = this.loadAllPersistedTabs()
    const allGroups = new Map()

    Object.entries(allTabsData).forEach(([windowId, windowData]) => {
      if (windowData.tabGroups && Array.isArray(windowData.tabGroups)) {
        windowData.tabGroups.forEach(group => {
        // Add window info to group
          allGroups.set(group.id, {
            ...group,
            windowId,
            windowName: windowId === 'main' ? 'Main Window' : `Window ${windowId}`
          })
        })
      }
    })

    return allGroups
  }

  // Serialize in-memory state for reliable saving during shutdown
  getTabsStateForSaving () {
    try {
      const tabsData = {
        tabs: this.tabs.map(tab => {
          const webview = this.webviews.get(tab.id)
          let navigation = tab.savedNavigation?.entries?.length ? tab.savedNavigation : null

          if (!navigation) {
            try {
              if (webview && webview.getWebContentsId) {
                const { ipcRenderer } = require('electron')
                // Ask main process for nav history of this tab
                navigation = ipcRenderer.sendSync('get-tab-navigation', webview.getWebContentsId())
              }
            } catch (e) {
              console.warn('Failed to fetch nav history for tab', tab.id, e)
            }
          }

          const icon = shownIconAddress(document.getElementById(tab.id)?.querySelector('.tab-favicon')?.style.backgroundImage)
          return {
            id: tab.id,
            url: tab.url,
            title: tab.title,
            protocol: tab.protocol,
            isPinned: this.pinnedTabs.has(tab.id),
            groupId: this.tabGroupAssignments.get(tab.id) || null,
            navigation,
            // Asleep from Memory Saver or a phone, not a tab that has only not
            // been shown since the start.
            isSuspended: tab.isSuspended === true,
            ...(icon && { favicon: icon })
          }
        }),
        activeTabId: this.activeTabId,
        tabCounter: this.tabCounter,
        splitPairs: this.splitPairs,
        tabGroups: Array.from(this.tabGroups.entries()).map(([id, group]) => ({
          id,
          name: group.name,
          color: group.color,
          expanded: group.expanded
        }))
      }
      return tabsData
    } catch (error) {
      console.error('Failed to serialize tabs state for saving:', error)
      return null
    }
  }

  // Kept for Back and Forward, which bring a page back without sending its
  // icon again: the newest 50 addresses in each tab.
  rememberFavicon (tabId, url, favicon) {
    if (!url) return
    let icons = this.faviconsByTab.get(tabId)
    if (!icons) {
      icons = new Map()
      this.faviconsByTab.set(tabId, icons)
    }
    icons.delete(url)
    icons.set(url, favicon)
    if (icons.size > 50) icons.delete(icons.keys().next().value)
  }

  /**
   * Persist the tab state.
   *
   * A single user action (open, close, drag, navigate) fans out into several
   * calls, and each one JSON-serialises every window's tabs and writes them to
   * localStorage on the UI thread, then wakes the main process to snapshot the
   * session. Coalescing a burst into one write keeps tab interactions smooth;
   * the main process reads live in-memory state via getTabsStateForSaving(), so
   * nothing downstream depends on the write having already landed.
   */
  saveTabsState () {
    if (this._retired || this._tabsStateTimer) return
    this._tabsStateTimer = setTimeout(() => {
      this._tabsStateTimer = null
      this.writeTabsStateNow()
    }, TAB_STATE_SAVE_DEBOUNCE_MS)
  }

  /** Write immediately, cancelling any coalesced write. */
  flushTabsState () {
    if (this._tabsStateTimer) {
      clearTimeout(this._tabsStateTimer)
      this._tabsStateTimer = null
    }
    this.writeTabsStateNow()
  }

  writeTabsStateNow () {
    if (this._retired || this.isIncognito) return
    try {
      const tabsData = this.getTabsStateForSaving()
      if (!tabsData) {
        return // Don't save if serialization failed
      }

      const stored = localStorage.getItem('peersky-browser-tabs')
      let allTabs = {}
      if (stored) {
        try {
          allTabs = JSON.parse(stored)
        } catch (e) {
          console.error('Failed to parse existing tabs state:', e)
        }
      }
      allTabs[this.windowId] = tabsData
      localStorage.setItem('peersky-browser-tabs', JSON.stringify(allTabs))

      // Trigger main process to save complete state
      try {
        const { ipcRenderer } = require('electron')
        ipcRenderer.send('save-state')
      } catch (e) {
        console.error('Failed to send save-state event:', e)
      }
    } catch (error) {
      console.error('Failed to save tabs state:', error)
    }
  }

  // The webviews live in the container, not the strip, so switching between
  // horizontal and vertical tabs only needs to rebuild the strip around them.
  adoptTabs ({ state, webviews, zoomLevels, faviconsByTab, activeTabId, favicons }, webviewContainer) {
    this.webviews = webviews
    this.zoomLevels = zoomLevels || new Map()
    this.faviconsByTab = faviconsByTab || new Map()
    // No container while rebuilding, so addTabWithId creates no webviews, and
    // no history for live tabs, so nothing is replayed into them.
    this.webviewContainer = null
    this.restoreTabs({
      ...state,
      activeTabId,
      tabs: state.tabs.map((tab) => ({ ...tab, navigation: webviews.has(tab.id) ? null : tab.navigation }))
    })
    this.webviewContainer = webviewContainer
    for (const [tabId, webview] of webviews) {
      this.setupWebviewEvents(webview, tabId)
      const icon = favicons?.get(tabId)
      const el = icon && document.getElementById(tabId)?.querySelector('.tab-favicon')
      if (el) el.style.backgroundImage = icon
    }
    this.saveTabsState()
  }

  // Called on the outgoing bar. Its webview listeners keep firing, so it must
  // hold nothing they could act on or persist.
  retire () {
    this._retired = true
    if (this._tabsStateTimer) clearTimeout(this._tabsStateTimer)
    this._tabsStateTimer = null
    this.tabs = []
    this.webviews = new Map()
    this.splitPairs = []
  }

  // Restore tabs from persisted data. Only the tabs on screen load now
  // (tabsShownAtRestore), with the pages that run behind other tabs
  // (runsBehindOtherTabs); the others, and any without a webview when the
  // strip is rebuilt for the other tab layout, load when first shown.
  restoreTabs (persistedData) {
    this.tabCounter = persistedData.tabCounter || 0
    const shown = tabsShownAtRestore(persistedData)

    // Restore tab groups first
    if (persistedData.tabGroups) {
      persistedData.tabGroups.forEach(groupData => {
        this.tabGroups.set(groupData.id, {
          id: groupData.id,
          name: groupData.name,
          color: groupData.color,
          expanded: groupData.expanded
        })
      })
    }

    // Restore each tab
    persistedData.tabs.forEach(tabData => {
      const later = !shown.has(tabData.id) && !this.webviews.has(tabData.id) && !runsBehindOtherTabs(tabData.url)
      const tabId = this.addTabWithId(tabData.id, tabData.url, tabData.title, later ? { ...tabData, loadWhenShown: true } : tabData)
      this.showSavedIcon(tabId, tabData.favicon)

      // Restore pinned state
      if (tabData.isPinned) {
        this.pinnedTabs.add(tabId)
        setTimeout(() => {
          const tabElement = document.getElementById(tabId)
          if (tabElement) {
            tabElement.classList.add('pinned')
          }
        }, 0)
      }

      // Restore group assignment
      if (tabData.groupId && this.tabGroups.has(tabData.groupId)) {
        this.tabGroupAssignments.set(tabId, tabData.groupId)

        // Apply group styles to tab element
        const tabElement = document.getElementById(tabId)
        const group = this.tabGroups.get(tabData.groupId)
        if (tabElement && group) {
          tabElement.dataset.groupId = tabData.groupId
          if (group.expanded) {
            tabElement.style.setProperty('--group-color', group.color)
          }
        }
      }
    })

    if (persistedData.splitPairs && persistedData.splitPairs.length > 0) {
      this.splitPairs = persistedData.splitPairs

      setTimeout(() => {
        this.splitPairs.forEach(split => {
          const leftTab = document.getElementById(split.leftTabId)
          const rightTab = document.getElementById(split.rightTabId)

          if (leftTab && rightTab) {
            leftTab.classList.add('split-left')
            rightTab.classList.add('split-right')

            if (leftTab.nextSibling !== rightTab) {
              leftTab.parentNode.insertBefore(rightTab, leftTab.nextSibling)
            }
          }
        })
      }, 0)
    }

    // Render all group headers
    for (const groupId of this.tabGroups.keys()) {
      this.renderGroupHeader(groupId)
    }
    // Older versions could save a group's tabs apart; this puts them back.
    this.normalizeGroupLayout()

    // Update grouped tabs UI
    this.updateGroupedTabsUI()

    // Restore the last active tab
    if (this.tabs.length > 0) {
      const lastActiveTabId = persistedData.activeTabId
      const tabExists = lastActiveTabId && this.tabs.find(t => t.id === lastActiveTabId)

      if (tabExists) {
        this.activeTabId = lastActiveTabId
        this.selectTab(lastActiveTabId)
      } else {
      // Fallback to first tab if persisted active tab doesn't exist
        this.activeTabId = this.tabs[0].id
        this.selectTab(this.tabs[0].id)
      }
    }

    // Force activation after a delay
    setTimeout(() => this.forceActivateCurrentTab(), 200)

    // Ensure group styles are applied after all DOM elements are ready
    setTimeout(() => this.refreshGroupStyles(), 300)
  }

  // A tab that has not loaded yet shows the icon its page had.
  showSavedIcon (tabId, address) {
    const icon = iconStyle(address)
    const element = icon && document.getElementById(tabId)?.querySelector('.tab-favicon')
    if (element) element.style.backgroundImage = icon
  }

  // Add tab with specific ID (for restoration)
  addTabWithId (tabId, url = 'peersky://home', title = 'Home', tabData = {}) { // Create tab UI
    const tab = document.createElement('div')
    tab.className = 'tab opening'
    tab.id = tabId
    tab.dataset.url = url
    // Not draggable the HTML way. The strip drags tabs itself with pointer
    // events, and a native drag that began on a slow first move cancelled
    // them, so a drag often did nothing and had to be tried again.
    tab.draggable = false

    const tabTitle = document.createElement('span')
    tabTitle.className = 'tab-title'
    tabTitle.textContent = title

    // favicon element
    const faviconElement = document.createElement('div')
    faviconElement.className = 'tab-favicon'
    faviconElement.style.backgroundImage = DEFAULT_TAB_ICON
    faviconElement.style.display = 'block'

    const closeButton = document.createElement('span')
    closeButton.className = 'close-tab'
    closeButton.innerHTML = '×'
    closeButton.addEventListener('click', (e) => {
      e.stopPropagation()
      this.askToCloseTab(tabId)
    })

    tab.appendChild(faviconElement)
    tab.appendChild(tabTitle)
    tab.appendChild(closeButton)

    tab.addEventListener('click', (e) => this.handleTabClick(tabId, e))

    tab.addEventListener('mousemove', (e) => {
      const rect = tab.getBoundingClientRect()
      tab.style.setProperty('--mouse-x', `${e.clientX - rect.left}px`)
      tab.style.setProperty('--mouse-y', `${e.clientY - rect.top}px`)
    })

    this.setupTabHoverCard(tab, tabId)

    const addButton = this.tabContainer.querySelector('#add-tab')
    if (addButton) {
      this.tabContainer.insertBefore(tab, addButton)
    } else {
      this.tabContainer.appendChild(tab)
    }
    const index = this.tabs.length
    tab.style.transitionDelay = `${index * 15}ms`
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        tab.classList.remove('opening')
        // The stagger is for the entrance only; left in place it delays every
        // later hover and close transition too.
        setTimeout(() => { tab.style.transitionDelay = '' }, 500)
      })
    })
    const protocol = this._getProtocol(url)
    this.tabs.push({
      id: tabId,
      url,
      title,
      protocol,
      lastActiveTime: Date.now(),
      isSuspended: tabData.isSuspended === true,
      // Not loaded yet: its page loads the first time the tab is shown
      // (wakeTab), so it is laid out at the size it is shown at.
      loadWhenShown: tabData.loadWhenShown === true && tabData.isSuspended !== true,
      savedNavigation: tabData.navigation || null
    })

    // Create webview for this tab if container exists and NOT suspended
    if (this.webviewContainer && !tabData.isSuspended && tabData.loadWhenShown !== true) {
      const webview = this.createWebviewForTab(tabId, url, tabData.navigation, tabData.loadToken)
      if (tabData.navigation?.entries?.length) {
        this.restoreNavigationForWebview(tabId, webview, tabData.navigation, 'new tab')
      }
    } else if (tabData.isSuspended) {
      // Setup the suspended styling correctly so UI reflects memory saver
      const tabElement = document.getElementById(tabId)
      if (tabElement) {
        tabElement.classList.add('sleeping')
      }
    }

    this._updateP2PIndicator(tabId)

    return tabId
  }

  setupTabHoverCard (tabElement, tabId) {
    let hoverCard = null
    let hoverTimeout = null

    const showHoverCard = (e) => {
      // Once per visit: moving on over the same tab does not start it again.
      if (hoverTimeout || hoverCard) return
      this._hideHoverCard = hideHoverCard

      // A collapsed vertical strip is being scanned, not read, so wait longer.
      const collapsedVertical = this.isVertical && !this.classList.contains('expanded')
      hoverTimeout = setTimeout(async () => {
        hoverTimeout = null
        const tab = this.tabs.find(t => t.id === tabId)
        if (!tab) return

        // Remove existing hover card
        const existingCard = document.querySelector('.tab-hover-card')
        if (existingCard) {
          existingCard.remove()
        }

        // Create hover card
        hoverCard = document.createElement('div')
        hoverCard.className = 'tab-hover-card'
        hoverCard.dataset.tabId = tabId // allow identification

        // Get webview to check memory usage (if available)
        const webview = this.webviews.get(tabId)

        hoverCard.innerHTML = `
          <div class="hover-card-title">${escapeHtml(tab.title)}</div>
          <div class="hover-card-url">${escapeHtml(tab.url)}</div>
          <div class="hover-card-separator"></div>
          <div class="hover-card-memory" id="hover-memory-${tabId}">Memory usage: Loading...</div>
        `

        // Beside a vertical strip, below a horizontal one.
        const tabRect = tabElement.getBoundingClientRect()
        const vertical = this.isVertical
        hoverCard.style.position = 'fixed'
        hoverCard.style.left = `${vertical ? tabRect.right + 8 : tabRect.left}px`
        hoverCard.style.top = `${vertical ? tabRect.top : tabRect.bottom + 8}px`
        hoverCard.style.zIndex = '10002'

        document.body.appendChild(hoverCard)
        const cardRect = hoverCard.getBoundingClientRect()
        const margin = 8
        let left = cardRect.left
        let top = cardRect.top
        if (cardRect.right > window.innerWidth - margin) left = window.innerWidth - cardRect.width - margin
        if (cardRect.bottom > window.innerHeight - margin) top = window.innerHeight - cardRect.height - margin
        hoverCard.style.left = `${Math.max(margin, left)}px`
        hoverCard.style.top = `${Math.max(margin, top)}px`

        // Async memory lookup
        if (webview) {
          try {
            const processId = webview.getWebContentsId()
            const { ipcRenderer } = require('electron')
            ipcRenderer.invoke('get-tab-memory-usage', processId).then(memoryUsage => {
              const memDiv = document.getElementById(`hover-memory-${tabId}`)
              if (!memDiv) return
              if (memoryUsage && memoryUsage.workingSetSize) {
                const memoryMB = Math.round(memoryUsage.workingSetSize / 1024 / 1024)
                memDiv.textContent = `Memory usage: ${memoryMB} MB`
              } else {
                memDiv.textContent = 'Memory usage: N/A'
              }
            }).catch(() => {
              const memDiv = document.getElementById(`hover-memory-${tabId}`)
              if (memDiv) memDiv.textContent = 'Memory usage: N/A'
            })
          } catch (e) {
            const memDiv = document.getElementById(`hover-memory-${tabId}`)
            if (memDiv) memDiv.textContent = 'Memory usage: N/A'
          }
        } else {
          // Tab is sleeping — no webview
          const memDiv = document.getElementById(`hover-memory-${tabId}`)
          if (memDiv) memDiv.textContent = tab.isSuspended ? 'Tab is sleeping' : 'Memory usage: N/A'
        }
      }, collapsedVertical ? 8000 : 3000)
    }

    const hideHoverCard = () => {
      if (hoverTimeout) {
        clearTimeout(hoverTimeout)
        hoverTimeout = null
      }

      if (hoverCard) {
        hoverCard.remove()
        hoverCard = null
      }
      if (this._hideHoverCard === hideHoverCard) this._hideHoverCard = null
    }

    // Started by the pointer moving over the tab, as it does when you go to
    // read it. mouseenter also comes when a tab slides under a pointer resting
    // on the list, as tabs open or close above it, and its card then came up
    // with nobody pointing at it.
    tabElement.addEventListener('mousemove', showHoverCard)
    tabElement.addEventListener('mouseleave', hideHoverCard)
  }

  // Helper to remove any visible hover card (used when tab removed)
  destroyHoverCard () {
    const card = document.querySelector('.tab-hover-card')
    if (card) card.remove()
  }

  // Tabs sent from another device, such as a phone. They open asleep, so a
  // phone's worth of tabs costs nothing until one is picked, and together in
  // a collapsed group so they do not bury the tabs already open here. A page
  // already open in this window is not opened twice.
  addSleepingTabs (tabs, { group } = {}) {
    const ids = []
    const open = new Set(this.tabs.map((tab) => tab.url))
    for (const tab of Array.isArray(tabs) ? tabs : []) {
      if (!tab || typeof tab.url !== 'string' || !tab.url || open.has(tab.url)) continue
      open.add(tab.url)
      const tabId = `tab-${this.tabCounter++}`
      this.addTabWithId(tabId, tab.url, typeof tab.title === 'string' && tab.title ? tab.title : tab.url, { isSuspended: true })
      ids.push(tabId)
    }
    if (ids.length === 0) return ids
    if (group) {
      this.createTabGroup(ids, { name: group, expanded: false })
    } else {
      this.saveTabsState()
    }
    return ids
  }

  addTab (url = 'peersky://home', title = 'Home', tabData = {}) {
    const tabId = `tab-${this.tabCounter++}`
    this.addTabWithId(tabId, url, title, tabData)
    this.selectTab(tabId, true)
    this.saveTabsState()

    // Focus the address bar straight away so a new tab is typeable at once.
    // This used to wait 400ms for the new webview to stop stealing focus on
    // dom-ready; the webview now leaves the address bar alone instead.
    const urlInput = document.getElementById('url')
    if (urlInput) {
      if (url === 'peersky://home') {
        urlInput.value = ''
      }
      urlInput.focus()
      urlInput.select()
    }

    return tabId
  }

  // A tab that loads behind the one on screen.
  addBackgroundTab (url, title, tabData = {}) {
    const tabId = `tab-${this.tabCounter++}`
    this.addTabWithId(tabId, url, title, tabData)
    this.saveTabsState()
    return tabId
  }

  // Create a new webview for a tab. loadToken: main loads the tab's first
  // page as the page that opened it asked for it, with its referrer and a
  // form's POST body (navigation-restore.js).
  createWebviewForTab (tabId, url, navigation = null, loadToken = null) {
    // Create webview element
    const webview = document.createElement('webview')
    webview.id = `webview-${tabId}`
    webview.className = 'tab-webview'

    const path = require('path')
    const { pathToFileURL } = require('url')
    const preloadPath = path.join(__dirname, 'unified-preload.js')
    const preloadURL = pathToFileURL(preloadPath).href
    webview.setAttribute('preload', preloadURL)
    // A frame inside the page still gets Electron's own dialogs (the preload
    // is the top frame's: src/page-dialogs.js), so from its second one on, the
    // person can stop it making more, as in Chrome.
    webview.setAttribute('webpreferences', 'contextIsolation=yes,nativeWindowOpen=yes,autoplayPolicy=document-user-activation-required,safeDialogs=yes,safeDialogsMessage=Prevent this page from creating additional dialogs')
    // History can only be restored before the first load, so a tab that has
    // some starts on a placeholder that main swaps for the restored history.
    let src = url
    if (navigation?.entries?.length) {
      const token = `${tabId}-${Date.now()}-${Math.random().toString(16).slice(2)}`
      require('electron').ipcRenderer.sendSync('queue-navigation-restore', { token, entries: navigation.entries, index: navigation.activeIndex, url })
      src = `about:blank#peersky-restore=${token}`
    } else if (typeof loadToken === 'string' && /^[0-9a-f-]{36}$/i.test(loadToken)) {
      src = `about:blank#peersky-load=${loadToken}`
    }
    webview.setAttribute('src', src)
    webview.setAttribute('allowpopups', '')
    // webview.setAttribute("webpreferences", "backgroundThrottling=false");
    // webview.setAttribute("nodeintegration", "");

    // Set explicit height and width to ensure it fills the container
    webview.style.width = '100%'
    webview.style.height = '100%'
    webview.style.display = 'none' // Hide by default

    // Add to container first, then set up events
    this.webviewContainer.appendChild(webview)
    this.watchTabShown(webview)

    // Track the currently-registered webContents ID so we can detect
    // guest-process replacements (Electron may create a new guest webContents
    // after a crash, site-isolation swap, or certain CDP commands like
    // Page.reload).  Re-register when the ID changes so the extension system
    // (and chrome.debugger) can still reach the tab.
    let registeredWcId = null
    let pendingWcId = null
    let registering = false
    webview.addEventListener('dom-ready', () => {
      this.applyZoomForTab(tabId)
      // Each page that loads hears whether its tab is in front.
      this.tellTabShown(webview, { again: true })
      // Ensure this webview is visible if it's the active tab
      if (this.activeTabId === tabId) {
        webview.style.display = 'flex'
        // Never pull focus out of the address bar: on a new tab the user is
        // already typing there by the time the webview finishes loading.
        const urlInput = document.getElementById('url')
        if (!urlInput || document.activeElement !== urlInput) {
          webview.focus()
        }
      }

      let currentWcId
      try { currentWcId = webview.getWebContentsId() } catch (_) { return }

      // Same webContents — nothing to do (avoids the infinite reload loop
      // that addTab() can cause when it triggers a navigation/dom-ready).
      if (currentWcId === registeredWcId || registering) return

      registering = true
      pendingWcId = currentWcId

      setTimeout(() => {
        try {
          const wcId = webview.getWebContentsId()
          if (wcId !== pendingWcId) return // changed again, skip
          const { ipcRenderer } = require('electron')
          ipcRenderer.invoke('extensions-register-webview', wcId).then(result => {
            if (!result.success) {
              console.warn(`[TabBar] Failed to register webview ${wcId}:`, result.error)
              return
            }
            if (wcId !== pendingWcId) return // changed again while registering, skip
            registeredWcId = wcId
            // A new tab is selected before its page exists, so extensions
            // hear it is the active one once it is registered.
            if (this.activeTabId === tabId) {
              ipcRenderer.invoke('extensions-pin-active-webview', wcId).catch(() => {})
            }
          }).catch(error => {
            console.error('[TabBar] Error registering webview:', error)
          }).finally(() => {
            // Keep the "in-flight" guard until the async registration settles.
            // This avoids concurrent registrations and potential reload/registration loops.
            registering = false
          })
        } catch (error) {
          console.warn('[TabBar] Could not register webview with extension system:', error)
          registering = false
        }
      }, 100) // Small delay to ensure webview is fully ready
    })

    // Set up event listeners for this webview
    this.setupWebviewEvents(webview, tabId)

    // Store reference
    this.webviews.set(tabId, webview)

    return webview
  }

  // PeerSky's own pages hear when their tab goes behind another one and when
  // it comes back: Electron gives a tab's page the visibility of its window,
  // so a page behind another tab still reads "visible" (PeerChat counted what
  // came into a chat left open there as read). A tab is in front while its
  // webview is laid out, side by side ones included. The preload marks the
  // page (data-peersky-tab) for the P2P apps alone.
  watchTabShown (webview) {
    if (typeof IntersectionObserver !== 'function') return
    if (!this._tabShownObserver) {
      this._tabShownObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.target.isConnected) {
            this._tabShownObserver.unobserve(entry.target)
            continue
          }
          this.tellTabShown(entry.target)
        }
      })
    }
    this._tabShownObserver.observe(webview)
  }

  tellTabShown (webview, { again = false } = {}) {
    const shown = webview.getClientRects().length > 0
    if (!again && webview.peerskyTabShown === shown) return
    try {
      // Throws until the page is attached; dom-ready tells it then.
      webview.send('peersky-tab-shown', shown)
      webview.peerskyTabShown = shown
    } catch (_) {}
  }

  // Set up all event handlers for a webview
  setupWebviewEvents (webview, tabId) {
    webview.addEventListener('did-start-loading', () => {
      // Update last active time on interaction/loading
      const tab = this.tabs.find(t => t.id === tabId)
      if (tab) tab.lastActiveTime = Date.now()
    })

    // did-start-loading also fires for every iframe, ad and history.pushState,
    // so a busy https page showed the spinner over and over. Only the page
    // itself starting to load counts.
    webview.addEventListener('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isInPlace) return
      const tabElement = document.getElementById(tabId)
      if (tabElement) {
        tabElement.classList.add('loading')

        const faviconElement = tabElement.querySelector('.tab-favicon')
        if (faviconElement) {
          faviconElement.style.display = 'none'
        }
      }

      this.dispatchEvent(new CustomEvent('tab-loading', {
        detail: { tabId, isLoading: true }
      }))
    })

    webview.addEventListener('did-stop-loading', () => {
      const tabElement = document.getElementById(tabId)
      // A frame finishing on a page that never showed the spinner has
      // nothing to undo.
      if (!tabElement?.classList.contains('loading')) return
      // A page that names itself has done so by now. One that has not, as a
      // video or sound opened straight has not, takes the title Chromium made
      // for it, or its file's name, never the last page's.
      const loaded = this.tabs.find(t => t.id === tabId)
      if (loaded && loaded.pageNamedItself === false) {
        const title = titleWithoutOwn(webview.getURL(), webview.getTitle())
        if (title) this.updateTab(tabId, { title })
      }
      if (tabElement) {
        tabElement.classList.remove('loading')

        const faviconElement = tabElement.querySelector('.tab-favicon')
        if (faviconElement) {
          // Always show favicon after loading, but only set default if no custom favicon exists
          if (faviconElement.style.display === 'none') {
            faviconElement.style.display = 'block'
          }
          // Only set default icon if no background image is set
          if (!faviconElement.style.backgroundImage || faviconElement.style.backgroundImage === 'none') {
            faviconElement.style.backgroundImage = this.iconBeforeNavigation.get(webview) || DEFAULT_TAB_ICON
          }
          this.iconBeforeNavigation.delete(webview)
        }
      }

      this.dispatchEvent(new CustomEvent('tab-loading', {
        detail: { tabId, isLoading: false }
      }))

      this.dispatchEvent(new CustomEvent('navigation-state-changed', {
        detail: { tabId }
      }))
    })

    webview.addEventListener('page-title-updated', (e) => {
      // A text file that Reopen Closed Tab or a move to another window brings
      // back sends an empty title: it keeps the name its address gives it, as
      // when it first loaded, not "Untitled".
      const newTitle = e.title || titleWithoutOwn(webview.getURL(), webview.getTitle()) || 'Untitled'
      const tab = this.tabs.find(t => t.id === tabId)
      if (tab) tab.pageNamedItself = Boolean(e.title)
      if (tab && tab.savedNavigation && tab.savedNavigation.entries && tab.savedNavigation.entries[tab.savedNavigation.activeIndex]) {
        tab.savedNavigation.entries[tab.savedNavigation.activeIndex].title = newTitle
      }
      this.updateTab(tabId, { title: newTitle })
    })

    webview.addEventListener('did-navigate', (e) => {
      const newUrl = e.url
      const tab = this.tabs.find(t => t.id === tabId)
      // Until the new page gives a title, the tab's is the last page's.
      if (tab) tab.pageNamedItself = false
      // The last page's icon goes too: a PDF or any page without an icon of
      // its own kept it. A new icon comes in page-favicon-updated, and
      // did-stop-loading puts the default in a slot left empty. A page this
      // tab showed before gets its icon back, since a page reached with Back
      // or Forward does not send it again.
      const faviconElement = document.getElementById(tabId)?.querySelector('.tab-favicon')
      if (faviconElement) {
        const known = this.faviconsByTab.get(tabId)?.get(newUrl)
        // Chromium sends no page-favicon-updated when a page's icons are the
        // same as the last ones it sent, as between two pages of one site, so
        // every link on Wikipedia left the tab with no icon, as did Home to
        // peersky://version. Kept here, did-stop-loading puts it back for a
        // page that sent none. A web page always has an icon to send, its
        // site's /favicon.ico at least, so one that sent none has the icon
        // Chromium sent last, whichever site that came from; a page on
        // another host sharing the last page's icon showed the default. Any
        // other page may have no icon at all, so it keeps the last page's
        // only on the same site.
        const before = faviconElement.style.backgroundImage
        const reported = this.reportedIcon.get(webview)
        if (reported && isWebAddress(newUrl)) this.iconBeforeNavigation.set(webview, `url(${reported})`)
        else if (before && before !== 'none' && sameSite(this.lastPageUrl.get(webview), newUrl)) this.iconBeforeNavigation.set(webview, before)
        else this.iconBeforeNavigation.delete(webview)
        faviconElement.style.backgroundImage = known ? `url(${known})` : ''
      }
      this.lastPageUrl.set(webview, newUrl)
      if (tab && tab.savedNavigation && tab.savedNavigation.entries) {
        if (tab.isFallbackNavigating) {
          tab.isFallbackNavigating = false
        } else {
          const expectedUrl = tab.savedNavigation.entries[tab.savedNavigation.activeIndex]?.url
          if (expectedUrl !== newUrl) {
            tab.savedNavigation.entries = tab.savedNavigation.entries.slice(0, tab.savedNavigation.activeIndex + 1)
            tab.savedNavigation.entries.push({ url: newUrl, title: newUrl })
            tab.savedNavigation.activeIndex++
          }
        }
      }
      this.updateTab(tabId, { url: newUrl })

      this.dispatchEvent(new CustomEvent('tab-navigated', {
        detail: { tabId, url: newUrl }
      }))

      setTimeout(() => {
        this.dispatchEvent(new CustomEvent('navigation-state-changed', {
          detail: { tabId }
        }))
      }, 100)
    })

    webview.addEventListener('did-navigate', () => {
      this.saveTabsState()
    })

    // Handle in-page navigation. A frame inside the page fires this too when
    // it changes its own address, and that address is not the tab's: Figma's
    // sign-in frame put /login_iframe in the address bar and the saved tabs.
    webview.addEventListener('did-navigate-in-page', (e) => {
      if (!e.isMainFrame) return
      const newUrl = e.url
      const tab = this.tabs.find(t => t.id === tabId)
      if (tab && tab.savedNavigation && tab.savedNavigation.entries) {
        if (tab.isFallbackNavigating) {
          tab.isFallbackNavigating = false
        } else {
          const expectedUrl = tab.savedNavigation.entries[tab.savedNavigation.activeIndex]?.url
          if (expectedUrl !== newUrl) {
            tab.savedNavigation.entries = tab.savedNavigation.entries.slice(0, tab.savedNavigation.activeIndex + 1)
            tab.savedNavigation.entries.push({ url: newUrl, title: newUrl })
            tab.savedNavigation.activeIndex++
          }
        }
      }
      this.updateTab(tabId, { url: newUrl })

      this.dispatchEvent(new CustomEvent('tab-navigated', {
        detail: { tabId, url: newUrl }
      }))

      setTimeout(() => {
        this.dispatchEvent(new CustomEvent('navigation-state-changed', {
          detail: { tabId }
        }))
      }, 100)
    })

    // Handle audio state changes
    webview.addEventListener('media-started-playing', () => {
      this.updateTabMuteState(tabId)
    })

    webview.addEventListener('media-paused', () => {
      this.updateTabMuteState(tabId)
    })

    webview.addEventListener('new-window', (e) => {
      e.preventDefault()
      this.addTabFromLink(e.url, typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null)
    })

    webview.addEventListener('page-favicon-updated', (e) => {
      this.iconBeforeNavigation.delete(webview)
      // Get the first favicon URL from the event
      const faviconUrl = e.favicons && e.favicons.length > 0 ? e.favicons[0] : null
      this.reportedIcon.set(webview, faviconUrl)
      const tabElement = document.getElementById(tabId)
      if (!tabElement) return

      if (faviconUrl) this.rememberFavicon(tabId, webview.getURL(), faviconUrl)

      // Find or create favicon element
      let faviconElement = tabElement.querySelector('.tab-favicon')
      if (!faviconElement) {
        faviconElement = document.createElement('div')
        faviconElement.className = 'tab-favicon'

        // Insert favicon before the title
        const titleElement = tabElement.querySelector('.tab-title')
        if (titleElement) {
          tabElement.insertBefore(faviconElement, titleElement)
        } else {
          tabElement.prepend(faviconElement)
        }
      }

      // Update favicon image
      if (faviconUrl) {
        faviconElement.style.backgroundImage = `url(${faviconUrl})`
        faviconElement.style.display = 'block'
      } else {
        // Use default icon if no favicon is available
        faviconElement.style.backgroundImage = DEFAULT_TAB_ICON
        faviconElement.style.display = 'block'
      }
    })

    webview.addEventListener('focus', () => {
      if (this.activeTabId !== tabId) {
        this.selectTab(tabId)
      }
    })
  }

  // Closing a tab asks its page first, as Chrome does: a page with a "leave
  // site?" handler gets its question, and the tab stays if the person stays
  // (leave-site.js). Taken away straight, the page was never asked. The tab
  // goes once main says the page has let it.
  askToCloseTab (tabId) {
    const webview = this.webviews.get(tabId)
    let webContentsId = null
    try {
      webContentsId = webview?.getWebContentsId?.() ?? null
    } catch {}
    if (webContentsId === null) return this.closeTab(tabId)
    this._askingToClose ||= new Set()
    if (this._askingToClose.has(tabId)) return
    this._askingToClose.add(tabId)
    const { ipcRenderer } = require('electron')
    ipcRenderer.invoke('close-tab-asking-page', webContentsId)
      .then((close) => {
        if (close) this.closeTab(tabId)
      }, () => this.closeTab(tabId))
      .finally(() => this._askingToClose.delete(tabId))
  }

  closeTab (tabId) {
    this.destroyHoverCard() // remove lingering hover card
    const tabElement = document.getElementById(tabId)
    if (!tabElement) return
    this.breakSplitView(tabId)

    // Get index of tab to close
    const tabIndex = this.tabs.findIndex(tab => tab.id === tabId)
    if (tabIndex === -1) return

    // If this is the last tab, close the entire window instead of
    // forcing a "home" tab. This matches normal browser behaviour.
    if (this.tabs.length === 1) {
      try {
        const { ipcRenderer } = require('electron')
        ipcRenderer.send('close-window')
      } catch (error) {
        console.error('Failed to close window on last-tab close:', error)
      }
      return
    }

    this.rememberClosedTab(this.tabs[tabIndex], tabIndex)

    // Remove tab from DOM and array
    tabElement.classList.add('closing')
    this.tabs.splice(tabIndex, 1)

    setTimeout(() => {
      if (tabElement.parentNode) {
        tabElement.remove()
      }
    }, 220)

    // Remove associated webview
    const webview = this.webviews.get(tabId)
    if (webview) {
      // Unregister webview from extension system before removing
      try {
        const webContentsId = webview.getWebContentsId()
        const { ipcRenderer } = require('electron')
        ipcRenderer.invoke('extensions-unregister-webview', webContentsId).catch(error => {
          console.warn('[TabBar] Error unregistering webview:', error)
        })
      } catch (error) {
        // Webview might already be destroyed, which is fine
      }

      webview.remove()
      this.webviews.delete(tabId)
      this.zoomLevels.delete(tabId)
      this.faviconsByTab.delete(tabId)
    }

    // Remove tab from group
    this.removeTabFromGroup(tabId)
    this.selectedTabIds.delete(tabId)
    if (this.selectedTabIds.size < 2) this.clearTabSelection()

    // If we closed the active tab, select another one
    if (this.activeTabId === tabId) {
      // Select the previous tab, or the next one if there is no previous
      const newTabIndex = Math.max(0, tabIndex - 1)
      if (this.tabs[newTabIndex]) {
        this.selectTab(this.tabs[newTabIndex].id)
      }
    }

    // Save state after closing tab
    this.saveTabsState()

    // Dispatch event that tab was closed
    this.dispatchEvent(new CustomEvent('tab-closed', { detail: { tabId } }))
  }

  // What Cmd+Shift+T needs to bring a closing tab back as it was: its place,
  // its pages for Back and Forward, and its pin or group.
  rememberClosedTab (tab, index) {
    let navigation = tab.savedNavigation?.entries?.length ? tab.savedNavigation : null
    const webview = this.webviews.get(tab.id)
    if (!navigation && webview) {
      try {
        navigation = require('electron').ipcRenderer.sendSync('get-tab-navigation', webview.getWebContentsId())
      } catch (_) {}
    }
    if (navigation && !navigation.entries?.some(entry => entry.url && entry.url !== 'about:blank')) navigation = null
    closedTabs.push({
      key: ++lastClosedTabKey,
      url: tab.url,
      title: tab.title,
      navigation,
      index,
      pinned: this.pinnedTabs.has(tab.id),
      groupId: this.tabGroupAssignments.get(tab.id) || null
    })
    if (closedTabs.length > CLOSED_TABS_KEPT) closedTabs.shift()
    reportClosedTabs()
  }

  // Cmd+Shift+T, as in Chrome: the tab closed last comes back where it was,
  // with its pages for Back, and is shown. Again and again, in order. With
  // none left in this window, the window closed last comes back instead, as
  // in Chrome, except in a private window. key, from the History menu, brings
  // back that tab.
  reopenClosedTab (key) {
    if (key === undefined && !closedTabs.length) {
      if (!this.isIncognito) {
        try { require('electron').ipcRenderer.send('reopen-closed-window') } catch (_) {}
      }
      return null
    }
    const at = key === undefined ? closedTabs.length - 1 : closedTabs.findIndex(closed => closed.key === key)
    if (at === -1) return null
    const [closed] = closedTabs.splice(at, 1)
    reportClosedTabs()
    const tabId = `tab-${this.tabCounter++}`
    this.addTabWithId(tabId, closed.url, closed.title, { navigation: closed.navigation })
    if (closed.pinned) {
      const pinned = this.tabs.filter(tab => this.pinnedTabs.has(tab.id)).length
      this.moveTabToPosition(tabId, Math.min(closed.index, pinned))
      this.pinnedTabs.add(tabId)
      document.getElementById(tabId)?.classList.add('pinned')
    } else {
      this.moveTabToPosition(tabId, closed.index)
      if (closed.groupId && this.tabGroups.has(closed.groupId)) {
        this.addTabToGroup(tabId, closed.groupId)
        this.normalizeGroupLayout()
        this.updateGroupedTabsUI()
      }
    }
    this.selectTab(tabId)
    this.saveTabsState()
    return tabId
  }

  // Cmd+1 to Cmd+8 show that tab, and Cmd+9 the last one, as in Chrome.
  selectTabByNumber (number) {
    const tab = number >= 9 ? this.tabs[this.tabs.length - 1] : this.tabs[number - 1]
    if (tab && tab.id !== this.activeTabId) this.selectTab(tab.id)
  }

  // The next tab (step 1) or the one before (-1), round the ends.
  selectAdjacentTab (step) {
    if (this.tabs.length < 2) return
    const index = this.tabs.findIndex(tab => tab.id === this.activeTabId)
    if (index === -1) return
    this.selectTab(this.tabs[(index + step + this.tabs.length) % this.tabs.length].id)
  }

  getSplitForTab (tabId) {
    return this.splitPairs.find(split => split.leftTabId === tabId || split.rightTabId === tabId)
  }

  initiateSplitView (tabId) {
    // Prevent splitting a tab that is already in a split
    if (this.getSplitForTab(tabId)) return

    this.pendingSplit = {
      isActive: true,
      leftTabId: tabId
    }

    const leftTab = document.getElementById(tabId)
    if (leftTab) leftTab.classList.add('split-pending')

    if (this.webviewContainer) {
      this.webviewContainer.style.display = 'flex'
      this.webviewContainer.style.flexDirection = 'row'
    }

    this.selectTab(tabId)
  }

  assignRightSplitTab (tabId) {
    if (!this.pendingSplit.isActive) return

    const leftId = this.pendingSplit.leftTabId
    const rightId = tabId

    this.splitPairs.push({ leftTabId: leftId, rightTabId: rightId, splitRatio: 50 })
    this.pendingSplit = { isActive: false, leftTabId: null }

    const leftTab = document.getElementById(leftId)
    const rightTab = document.getElementById(rightId)

    if (leftTab && rightTab && leftTab.parentNode) {
      leftTab.classList.remove('split-pending')
      leftTab.classList.add('split-left')

      rightTab.classList.add('split-right')

      leftTab.parentNode.insertBefore(rightTab, leftTab.nextSibling)
    }

    this.selectTab(rightId)
  }

  breakSplitView (tabId) {
    const splitIndex = this.splitPairs.findIndex(s => s.leftTabId === tabId || s.rightTabId === tabId)

    if (splitIndex !== -1) {
      const split = this.splitPairs[splitIndex]
      const leftTab = document.getElementById(split.leftTabId)
      const rightTab = document.getElementById(split.rightTabId)

      if (leftTab) leftTab.classList.remove('split-left')
      if (rightTab) rightTab.classList.remove('split-right')

      this.splitPairs.splice(splitIndex, 1)

      const survivingTabId = split.leftTabId === tabId ? split.rightTabId : split.leftTabId
      this.selectTab(survivingTabId)
      return
    }

    if (this.pendingSplit.isActive && this.pendingSplit.leftTabId === tabId) {
      const leftTab = document.getElementById(this.pendingSplit.leftTabId)
      if (leftTab) leftTab.classList.remove('split-pending')

      this.pendingSplit = { isActive: false, leftTabId: null }
      this.renderWebviews()
    }
  }

  // Gives a tab with no page its webview: one asleep (Memory Saver, a phone's
  // tabs) or one not loaded since the start. Called as the tab is shown, so
  // its page is laid out at the size it is shown at, with its history back.
  wakeTab (tabId) {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || (!tab.isSuspended && !tab.loadWhenShown) || !this.webviewContainer || this.webviews.has(tabId)) return
    tab.isFallbackNavigating = true
    const woken = this.createWebviewForTab(tabId, tab.url, tab.savedNavigation)
    if (tab.savedNavigation?.entries?.length) {
      this.restoreNavigationForWebview(tabId, woken, tab.savedNavigation, 'sleeping tab')
    }
    tab.isSuspended = false
    tab.loadWhenShown = false
    const tabElement = document.getElementById(tabId)
    if (tabElement) {
      tabElement.classList.remove('sleeping')
      tabElement.style.opacity = ''
      tabElement.querySelector('.sleeping-indicator')?.remove()
    }
  }

  // Update the selectTab method to handle display properly
  selectTab (tabId, isNewTab = false) {
    // Picked tabs always include the one on screen.
    if (this.selectedTabIds?.size && !this.selectedTabIds.has(tabId)) this.clearTabSelection()
    // The find bar belongs to the tab it was opened over; addTab selects too.
    // Focus must stay put: activeTabId still points at the outgoing tab here.
    if (tabId !== this.activeTabId) document.querySelector('#find')?.hide?.({ restoreFocus: false })
    if (this.activeTabId) {
      const currentActive = document.getElementById(this.activeTabId)
      if (currentActive) currentActive.classList.remove('active')
    }

    const newActive = document.getElementById(tabId)
    if (newActive) {
      newActive.classList.add('active')
      this.activeTabId = tabId

      // Close extension popups only on user-initiated tab switches.
      // If an extension creates/navigates a tab while its popup is open (eg ArchiveWeb.page "View Web Archives"),
      // closing popups here causes the popup to disappear immediately.
      if (!isNewTab) {
        try {
          const { ipcRenderer } = require('electron')
          ipcRenderer.invoke('extensions-close-all-popups').catch(error => {
            console.warn('[TabBar] Failed to close extension popups on tab switch:', error)
          })
        } catch (error) {
          console.warn('[TabBar] Error closing extension popups:', error)
        }
      }

      // Wake up suspended tabs before pinning/showing so the fresh webview is
      // used, and the other half of a split, which is shown beside it.
      const tab = this.tabs.find(t => t.id === tabId)
      if (tab) {
        this.wakeTab(tabId)
        const split = this.getSplitForTab(tabId)
        if (split) this.wakeTab(split.leftTabId === tabId ? split.rightTabId : split.leftTabId)
        tab.lastActiveTime = Date.now()
      }

      const now = Date.now()
      for (const [id, webviewEl] of this.webviews.entries()) {
        if (id !== tabId && webviewEl && webviewEl.style.display === 'flex') {
          const oldTab = this.tabs.find(t => t.id === id)
          if (oldTab) {
            oldTab.lastActiveTime = now
          }
          break
        }
      }

      const newWebview = this.webviews.get(tabId)
      this.applyZoomForTab(tabId)

      // Keep extension system in sync with tab switches so popup UIs
      // can resolve the active tab reliably.
      if (newWebview) {
        try {
          const wcId = newWebview.getWebContentsId?.()
          if (wcId) {
            const { ipcRenderer } = require('electron')
            ipcRenderer.invoke('extensions-pin-active-webview', wcId).then((res) => {
              if (res && res.success === false) {
                console.warn('[TabBar] Failed to pin active webview for extensions:', res.error || res.code || res)
              }
            }).catch((e) => {
              console.warn('[TabBar] Error pinning active webview for extensions:', e?.message || e)
            })
          }
        } catch (_) {}
      }

      // Show ONLY the newly active webview
      if (newWebview) {
        newWebview.style.display = 'flex'

        // Focus the webview after a short delay to ensure it's visible
        // Skip webview focus for new tabs to allow address bar focus
        if (!isNewTab) {
          setTimeout(() => {
            if (newWebview && document.body.contains(newWebview)) {
              newWebview.focus()
            }
          }, 10)
        }
      }

      // Find the URL for this tab
      const selectedTab = this.tabs.find(t => t.id === tabId)
      if (selectedTab) {
        // Dispatch event that tab was selected with the URL
        this.dispatchEvent(new CustomEvent('tab-selected', {
          detail: { tabId, url: selectedTab.url }
        }))
      }
    }

    this.renderWebviews()

    if (!isNewTab) {
      setTimeout(() => {
        const activeWv = this.webviews.get(tabId)
        if (activeWv && document.body.contains(activeWv)) activeWv.focus()
      }, 10)
    }

    this.saveTabsState()
  }

  renderWebviews () {
    if (!this.webviewContainer) return

    let divider = document.getElementById('split-view-divider')
    if (!divider) {
      divider = document.createElement('div')
      divider.id = 'split-view-divider'
      divider.className = 'split-view-divider'
      divider.addEventListener('pointerdown', this.handleDividerPointerDown.bind(this))
      this.webviewContainer.appendChild(divider)
    }

    divider.style.display = 'none'
    this.webviews.forEach((webview) => {
      webview.style.display = 'none'
      webview.style.flex = 'none'
      webview.style.width = '100%'
      webview.style.borderRight = 'none'
      webview.style.order = ''
    })

    const existingOverlay = document.getElementById('split-view-selector-overlay')
    if (existingOverlay) existingOverlay.style.display = 'none'

    const activeSplit = this.getSplitForTab(this.activeTabId)

    if (activeSplit) {
      const leftWv = this.webviews.get(activeSplit.leftTabId)
      const rightWv = this.webviews.get(activeSplit.rightTabId)

      if (leftWv && rightWv) {
        leftWv.style.display = 'flex'
        leftWv.style.flex = `0 0 ${activeSplit.splitRatio || 50}%`
        leftWv.style.order = '1'

        divider.style.display = 'block'
        divider.style.order = '2'

        rightWv.style.display = 'flex'
        rightWv.style.flex = `0 0 ${100 - (activeSplit.splitRatio || 50)}%`
        rightWv.style.order = '3'
      }
    } else if (this.pendingSplit.isActive && this.activeTabId === this.pendingSplit.leftTabId) {
      const leftWv = this.webviews.get(this.pendingSplit.leftTabId)
      if (leftWv) {
        leftWv.style.display = 'flex'
        leftWv.style.flex = '0 0 50%'
        leftWv.style.borderRight = '1px solid var(--settings-border)'
      }
      this.drawSplitSelectorOverlay()
    } else {
      const activeWv = this.webviews.get(this.activeTabId)
      if (activeWv) {
        activeWv.style.display = 'flex'
        activeWv.style.flex = '1'
      }
    }
  }

  drawSplitSelectorOverlay () {
    let selector = document.getElementById('split-view-selector-overlay')

    if (!selector) {
      selector = document.createElement('div')
      selector.id = 'split-view-selector-overlay'
      this.webviewContainer.appendChild(selector)
    }

    selector.style.display = 'flex'
    Object.assign(selector.style, {
      flex: '0 0 50%',
      backgroundColor: 'var(--browser-theme-background)',
      display: 'flex',
      flexDirection: 'column',
      padding: '30px',
      boxSizing: 'border-box',
      overflowY: 'auto',
      color: 'var(--browser-theme-text-color)'
    })

    selector.innerHTML = `
      <h2 style="margin-top: 0; font-weight: normal; font-size: 1.5rem;">Select a tab to split</h2>
      <p style="color: var(--settings-text-secondary); margin-bottom: 20px;">Choose a tab to open in the right panel.</p>
    `

    const newTabBtn = document.createElement('button')
    Object.assign(newTabBtn.style, {
      padding: '12px 16px',
      marginBottom: '16px',
      backgroundColor: 'var(--browser-theme-primary-highlight)',
      color: '#fff',
      border: 'none',
      borderRadius: '8px',
      cursor: 'pointer',
      fontSize: '14px',
      fontWeight: 'bold',
      textAlign: 'left',
      display: 'flex',
      alignItems: 'center',
      gap: '8px'
    })
    newTabBtn.innerHTML = '<span style="font-size:18px;">+</span> Open New Tab'
    newTabBtn.onclick = () => {
      const newTabId = this.addTab()
      this.assignRightSplitTab(newTabId)
    }
    selector.appendChild(newTabBtn)

    const tabsList = document.createElement('div')
    tabsList.style.display = 'flex'
    tabsList.style.flexDirection = 'column'
    tabsList.style.gap = '8px'

    this.tabs.forEach(tab => {
      // Don't show tabs that are already in ANY split view, or the currently pending tab
      if (tab.id !== this.pendingSplit.leftTabId && !this.getSplitForTab(tab.id)) {
        const tabBtn = document.createElement('button')
        Object.assign(tabBtn.style, {
          padding: '12px 16px',
          backgroundColor: 'var(--settings-card-bg)',
          color: 'var(--browser-theme-text-color)',
          border: '1px solid var(--settings-border)',
          borderRadius: '8px',
          cursor: 'pointer',
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          fontSize: '14px'
        })

        let currentIconUrl = 'peersky://static/assets/svg/globe.svg'

        const liveTabElement = document.getElementById(tab.id)
        if (liveTabElement) {
          const faviconDiv = liveTabElement.querySelector('.tab-favicon')
          if (faviconDiv && faviconDiv.style.backgroundImage && faviconDiv.style.backgroundImage !== 'none') {
            const match = faviconDiv.style.backgroundImage.match(/^url\(['"]?([^'"]+)['"]?\)/)
            if (match && match[1]) {
              currentIconUrl = match[1]
            }
          }
        }

        const iconImg = document.createElement('img')
        iconImg.src = currentIconUrl
        iconImg.style.width = '16px'
        iconImg.style.height = '16px'

        const titleText = document.createTextNode(` ${tab.title}`)

        tabBtn.appendChild(iconImg)
        tabBtn.appendChild(titleText)

        tabBtn.onclick = () => this.assignRightSplitTab(tab.id)
        tabsList.appendChild(tabBtn)
      }
    })

    selector.appendChild(tabsList)
  }

  updateTab (tabId, { url, title }) {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return

    if (url) {
      tab.url = url
      tab.protocol = this._getProtocol(url)
    }

    if (title) {
      tab.title = title
      const tabElement = document.getElementById(tabId)
      if (tabElement) {
        const titleElement = tabElement.querySelector('.tab-title')
        if (titleElement) {
          titleElement.textContent = title
        }
      }
      // The window is named for the tab in front, as in Chrome. The window
      // cannot hear a page's new title itself: a <webview>'s events do not
      // bubble, so it kept the title the tab had when it was selected.
      if (tabId === this.activeTabId) document.title = this.windowTitleFor(title)
    }

    this._updateP2PIndicator(tabId)

    // Save state when tab is updated
    this.saveTabsState()
  }

  getActiveTab () {
    return this.tabs.find(tab => tab.id === this.activeTabId)
  }

  // The window's title for a tab's: "Page - Peersky Browser".
  windowTitleFor (title) {
    return `${title} - ${this.isIncognito ? 'Peersky Incognito' : 'Peersky Browser'}`
  }

  hasTab (tabId) {
    return this.tabs.some(tab => tab.id === tabId)
  }

  getActiveWebview () {
    if (!this.activeTabId) return null
    return this.webviews.get(this.activeTabId)
  }

  getWebviewForTab (tabId) {
    return this.webviews.get(tabId)
  }

  navigateActiveTab (url) {
    if (!this.activeTabId) return
    const webview = this.webviews.get(this.activeTabId)
    if (webview) {
      // The address that failed, entered again over its error page, is tried
      // again in the error page's place, as a reload is.
      const failed = failedUrlBehindErrorPage(webview)
      if (failed && sameAddress(failed, url)) this.retryFailedLoad(webview, failed)
      else webview.setAttribute('src', url)
      this.updateTab(this.activeTabId, { url })
    }
  }

  // A failed load is tried again from its error page, which the address
  // replaces in the history as Chrome's reload of a failed page does. Loaded
  // as a new page, it sat after the error page, and Back from it showed the
  // error again. A page cannot open a local file, so a file is loaded as
  // before.
  retryFailedLoad (webview, failed) {
    if (failed.startsWith('file:')) {
      webview.setAttribute('src', failed)
      return
    }
    // Only over the error page, which the tab may have left by now.
    webview.executeJavaScript(`location.protocol === 'peersky:' && location.hostname === 'error.html' && location.replace(${JSON.stringify(failed)})`)
      .catch(() => webview.setAttribute('src', failed))
  }

  goBackActiveTab () {
    const webview = this.getActiveWebview()
    const tab = this.getActiveTab()

    if (tab && tab.savedNavigation && tab.savedNavigation.entries && tab.savedNavigation.entries.length > 0) {
      if (tab.savedNavigation.activeIndex > 0) {
        tab.savedNavigation.activeIndex--
        const previousUrl = tab.savedNavigation.entries[tab.savedNavigation.activeIndex].url
        tab.isFallbackNavigating = true
        this.navigateActiveTab(previousUrl)
      }
    } else if (webview && webview.canGoBack()) {
      webview.goBack()
    }
  }

  goForwardActiveTab () {
    const webview = this.getActiveWebview()
    const tab = this.getActiveTab()

    if (tab && tab.savedNavigation && tab.savedNavigation.entries && tab.savedNavigation.entries.length > 0) {
      if (tab.savedNavigation.activeIndex < tab.savedNavigation.entries.length - 1) {
        tab.savedNavigation.activeIndex++
        const nextUrl = tab.savedNavigation.entries[tab.savedNavigation.activeIndex].url
        tab.isFallbackNavigating = true
        this.navigateActiveTab(nextUrl)
      }
    } else if (webview && webview.canGoForward()) {
      webview.goForward()
    }
  }

  // ignoreCache: Cmd+Shift+R, which fetches everything again, as in Chrome.
  reloadActiveTab ({ ignoreCache = false } = {}) {
    const webview = this.getActiveWebview()
    if (!webview) return
    const failed = failedUrlBehindErrorPage(webview)
    if (failed) this.retryFailedLoad(webview, failed)
    else if (ignoreCache) webview.reloadIgnoringCache()
    else webview.reload()
  }

  // Zoom the page, not the shell, so the tab bar and address bar stay put.
  // Limits are roughly 25% to 500%, matching other browsers.
  // The zoom calls throw until the webview is dom-ready, and dom-ready reapplies
  // the tab's level, so it is safe to give up here.
  zoomActiveTab (step) {
    this.zoomTab(this.activeTabId, step)
  }

  zoomTab (tabId, step) {
    const webview = this.webviews.get(tabId)
    if (!webview || !Number.isFinite(step)) return
    try {
      const level = Math.max(-7, Math.min(9, webview.getZoomLevel() + step))
      this.zoomLevels.set(tabId, level)
      webview.setZoomLevel(level)
    } catch (_) {
      return
    }
    if (tabId === this.activeTabId) this.emitZoomChanged({ zooming: true })
  }

  // A pinch over a page, which main hands on from the page's own preload
  // (trackpad-zoom.js). In split view it may be the tab that is not active.
  zoomTabForWebContents (webContentsId, step) {
    const tab = this.findTabByWebContentsId(webContentsId)
    if (tab) this.zoomTab(tab.id, step)
  }

  // A trackpad pinch on a Mac comes to a page as Ctrl with the wheel, and
  // Electron's own pinch zoom does nothing for a page in a tab. One that
  // reaches this window over a tab zooms that tab, as much as the fingers
  // moved (pinchZoomStep in trackpad-zoom.js). Elsewhere Chromium turns Ctrl
  // with the wheel into zoom itself.
  listenForPinchZoom () {
    if (typeof process === 'undefined' || process.platform !== 'darwin') return
    window.addEventListener('wheel', (event) => {
      if (!event.isTrusted || !event.ctrlKey || event.defaultPrevented || !event.deltaY) return
      const target = event.target
      if (!target || target.tagName !== 'WEBVIEW') return
      for (const [tabId, webview] of this.webviews) {
        if (webview === target) {
          this.zoomTab(tabId, -event.deltaY / (100 * Math.log(1.2)))
          return
        }
      }
    }, { passive: true, capture: true })
  }

  resetActiveTabZoom () {
    const webview = this.getActiveWebview()
    if (!webview) return
    this.zoomLevels.set(this.activeTabId, 0)
    try {
      webview.setZoomLevel(0)
    } catch (_) {
      return
    }
    this.emitZoomChanged({ zooming: true })
  }

  // Chromium scopes zoom to the origin, so every peersky://p2p app shared one
  // level. Only one webview is on screen at a time, so reapplying the tab's own
  // level as it is shown keeps them independent.
  applyZoomForTab (tabId) {
    const webview = this.webviews.get(tabId)
    if (!webview) return
    const level = this.zoomLevels.get(tabId) || 0
    try {
      if (webview.getZoomLevel() !== level) webview.setZoomLevel(level)
    } catch (_) {}
  }

  // Zoom is per tab, so the indicator follows whichever tab is showing.
  // zooming: the level just changed, rather than another tab coming up.
  emitZoomChanged ({ zooming = false } = {}) {
    const webview = this.getActiveWebview()
    let percent = 100
    try {
      if (webview) percent = Math.round(webview.getZoomFactor() * 100)
    } catch (_) {}
    this.dispatchEvent(new CustomEvent('zoom-changed', { detail: { percent, zooming } }))
  }

  stopActiveTab () {
    const webview = this.getActiveWebview()
    if (webview) {
      webview.stop()
    }
  }

  // Setup handler to save tabs when browser closes
  setupBrowserCloseHandler () {
    // Save on window beforeunload — flush, since there is no later chance.
    window.addEventListener('beforeunload', () => {
      this.flushTabsState()
      // What this window had, so it can be opened again from the History
      // menu if it is closing (recently-closed.js). Sent before the page goes,
      // and never for a private window.
      if (this._retired || this.isIncognito) return
      try {
        require('electron').ipcRenderer.sendSync('window-closing-tabs', this.getTabsStateForSaving())
      } catch (_) {}
    })

    // Save on visibility change (when app loses focus)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.flushTabsState()
      }
    })
  }

  // Setup context menu for tabs
  setupTabContextMenu () {
    this.addEventListener('contextmenu', (e) => {
      // Check if right-click was on a tab
      const tab = e.target.closest('.tab')
      if (tab) {
        e.preventDefault()
        this.showTabContextMenu(e, tab.id)
      }
    })
  }

  // Show context menu for a tab
  showTabContextMenu (event, tabId) {
    // Remove existing context menu if any
    const existingMenu = document.querySelector('.tab-context-menu')
    if (existingMenu) {
      existingMenu.remove()
    }
    this.closeAddToGroupSubmenu()

    const menu = document.createElement('div')
    menu.className = 'tab-context-menu'
    menu.style.position = 'fixed'
    menu.style.left = `${event.clientX}px`
    menu.style.top = `${event.clientY}px`
    menu.style.zIndex = '10000'

    const webview = this.webviews.get(tabId)
    const isPinned = this.pinnedTabs.has(tabId)
    const isMuted = webview?.isAudioMuted() || false
    const isSplit = this.getSplitForTab(tabId) || (this.pendingSplit.isActive && this.pendingSplit.leftTabId === tabId)

    const iconPath = 'peersky://static/assets/svg'

    menu.innerHTML = `
      <div class="context-menu-item" data-action="reload">
        <img class="menu-icon" src="${iconPath}/reload.svg" />
        Reload page
      </div>
      <div class="context-menu-item" data-action="duplicate">
        <img class="menu-icon" src="${iconPath}/copy.svg" />
        Duplicate tab
      </div>
      ${isSplit
? `
        <div class="context-menu-item" data-action="separate-split">
          <img class="menu-icon" src="${iconPath}/layout-split.svg" />
          Separate split view
        </div>
        `
: `
        <div class="context-menu-item" data-action="split-view">
          <img class="menu-icon" src="${iconPath}/layout-split.svg" />
          Split view
        </div>
      `}
      <div class="context-menu-item" data-action="mute">
        <img class="menu-icon" src="${iconPath}/${isMuted ? 'volume-up.svg' : 'volume-mute.svg'}" />
        ${isMuted ? 'Unmute site' : 'Mute site'}
      </div>
      <div class="context-menu-item" data-action="new-tab-right">
        <img class="menu-icon" src="${iconPath}/tab-right.svg" />
        New tab to the right
      </div>
      <div class="context-menu-item" data-action="move-to-new-window">
        <img class="menu-icon" src="${iconPath}/arrow-bar-right.svg" />
        Move to new window
      </div>
      <div class="context-menu-separator"></div>
      <div class="context-menu-item" data-action="pin">
        <img class="menu-icon" src="${iconPath}/pin-angle.svg" />
        ${isPinned ? 'Unpin tab' : 'Pin tab'}
      </div>
      <div class="context-menu-separator"></div>
      <div class="context-menu-item" data-action="close-others">
        <img class="menu-icon" src="${iconPath}/close.svg" />
        Close other tabs
      </div>
      <div class="context-menu-item" data-action="close">
        <img class="menu-icon" src="${iconPath}/close.svg" />
        Close tab
      </div>
    `

    const tabGroupId = this.tabGroupAssignments.get(tabId)
    const isGrouped = !!tabGroupId

    // Get all groups from all windows to check if any exist
    const allGroups = this.getAllTabGroups()
    const hasAnyGroups = allGroups.size > 0

    // Add group-related menu items before the last separator
    const groupMenuItems = `
      <div class="context-menu-separator"></div>
      ${isGrouped
? `
        <div class="context-menu-item" data-action="remove-from-group">
          <img class="menu-icon" src="${iconPath}/folder-minus.svg" />
          Remove from group
        </div>
      `
: `
        <div class="context-menu-item" data-action="add-to-new-group">
          <img class="menu-icon" src="${iconPath}/folder.svg" />
          Add to new group
        </div>
      `}
      ${hasAnyGroups && !isGrouped
? `
        <div class="context-menu-item has-submenu" data-action="add-to-existing-group">
          <img class="menu-icon" src="${iconPath}/folder.svg" />
          Add to group
          <span class="submenu-arrow">▸</span>
        </div>
      `
: ''}
    `

    // Insert group menu items before pin option
    const menuHtml = menu.innerHTML
    const pinIndex = menuHtml.indexOf('<div class="context-menu-item" data-action="pin">')
    if (pinIndex !== -1) {
      menu.innerHTML =
        menuHtml.substring(0, pinIndex) +
        groupMenuItems +
        menuHtml.substring(pinIndex)
    }

    const cleanup = () => {
      if (menu.parentNode) menu.remove()
      document.removeEventListener('click', closeMenuOnClickOutside)
      window.removeEventListener('blur', cleanup)
    }

    // Add event listeners to menu items
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('.context-menu-item')?.dataset.action
      if (action) {
        this.handleTabContextMenuAction(action, tabId)
        cleanup()
      }
    })

    // Close menu when clicking outside
    const closeMenuOnClickOutside = (e) => {
      if (!menu.contains(e.target)) {
        cleanup()
      }
    }

    setTimeout(() => {
      document.addEventListener('click', closeMenuOnClickOutside)
      window.addEventListener('blur', cleanup)
    }, 0)

    document.body.appendChild(menu)
    this.keepInWindow(menu)
  }

  // The tabs a tab's menu acts on: all the picked tabs, in strip order, when
  // the tab is one of them, else the tab alone.
  tabsToActOn (tabId) {
    if (this.selectedTabIds.size < 2 || !this.selectedTabIds.has(tabId)) return [tabId]
    return [...this.tabContainer.querySelectorAll(':scope > .tab')]
      .map(el => el.id)
      .filter(id => this.selectedTabIds.has(id))
  }

  // A menu opened low or far right in the window ran past its edge, where
  // most of it could not be reached.
  keepInWindow (menu) {
    const rect = menu.getBoundingClientRect()
    if (rect.right > window.innerWidth) {
      menu.style.left = `${Math.max(0, window.innerWidth - rect.width - 10)}px`
    }
    if (rect.bottom > window.innerHeight) {
      menu.style.top = `${Math.max(0, window.innerHeight - rect.height - 10)}px`
    }
  }

  // Handle context menu actions
  handleTabContextMenuAction (action, tabId) {
    const webview = this.webviews.get(tabId)

    switch (action) {
      case 'reload':
        if (webview) {
          const failed = failedUrlBehindErrorPage(webview)
          if (failed) {
            webview.setAttribute('src', failed)
            this.updateTab(tabId, { url: failed })
          } else {
            webview.reload()
          }
        }
        break

      case 'duplicate':
        this.duplicateTab(tabId)
        break

      case 'split-view':
        this.initiateSplitView(tabId)
        break

      case 'separate-split':
        this.breakSplitView(tabId)
        break

      case 'mute':
        if (webview) {
          if (webview.isAudioMuted()) {
            webview.setAudioMuted(false)
          } else {
            webview.setAudioMuted(true)
          }
          this.updateTabMuteState(tabId)
        }
        break

      case 'new-tab-right':
        this.addTabToTheRight(tabId)
        break

      case 'move-to-new-window':
        this.moveTabToNewWindow(tabId)
        break

      case 'pin':
        this.togglePinTab(tabId)
        break

      case 'close-others':
        this.closeOtherTabs(tabId)
        break

      case 'close':
        this.askToCloseTab(tabId)
        break

      case 'add-to-new-group':
        this.createTabGroup(this.tabsToActOn(tabId), {}, true) // Pass true to show edit dialog
        break

      case 'remove-from-group':
        for (const id of this.tabsToActOn(tabId)) this.removeTabFromGroup(id)
        // Out past the group they left, so the group stays together.
        this.normalizeGroupLayout()
        this.saveTabsState()
        break

      case 'add-to-existing-group':
        this.showAddToGroupSubmenu(this.tabsToActOn(tabId))
        break
    }
  }

  // Duplicate a tab - creates new tab with same URL
  duplicateTab (tabId) {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return

    const newTitle = tab.title === 'Home' ? 'Home' : `${tab.title} (Copy)`

    // Find the position where we want to insert the duplicate tab
    const originalTabIndex = this.tabs.findIndex(t => t.id === tabId)
    const insertPosition = originalTabIndex + 1

    // Create the new tab
    const newTabId = `tab-${this.tabCounter++}`
    this.addTabWithId(newTabId, tab.url, newTitle)

    // Move it to the correct position immediately
    this.moveTabToPosition(newTabId, insertPosition)

    // Select the new tab and save state
    this.selectTab(newTabId, true)
    this.saveTabsState()

    // Focus address bar for new tabs
    setTimeout(() => {
      const urlInput = document.getElementById('url')
      if (urlInput) {
        urlInput.focus()
        urlInput.select()
      }
    }, 100)

    return newTabId
  }

  // Add new tab to the right of specified tab
  // A link opened in a new tab goes right after the tab it came from, and the
  // next link from that tab after the one before, as in other browsers. It
  // joins the group its tab is in. A tab of its own (the + button, Ctrl+T)
  // still goes at the end.
  // With background, as Cmd+click and a middle click open one in Chrome, the
  // tab opens behind the page: it is not selected, and the address bar stays
  // with the page. loadToken: see createWebviewForTab.
  addTabFromLink (url, openerWebContentsId = null, { background = false, loadToken = null } = {}) {
    const opener = this.findTabByWebContentsId(openerWebContentsId) ||
      this.tabs.find(t => t.id === this.activeTabId)
    const tabData = loadToken ? { loadToken } : {}
    const tabId = background ? this.addBackgroundTab(url, 'New Tab', tabData) : this.addTab(url, 'New Tab', tabData)
    if (!opener || opener.id === tabId) return tabId

    const newTab = this.tabs.find(t => t.id === tabId)
    if (newTab) newTab.openerTabId = opener.id
    let index = this.tabs.findIndex(t => t.id === opener.id)
    if (index === -1) return tabId
    const pinned = this.pinnedTabs.has(opener.id)
    // From a pinned tab, after the pinned ones, where the other tabs start.
    if (pinned) {
      while (index + 1 < this.tabs.length && this.pinnedTabs.has(this.tabs[index + 1].id)) index++
    }
    while (index + 1 < this.tabs.length && this.tabs[index + 1].id !== tabId &&
      this.tabs[index + 1].openerTabId === opener.id) index++
    this.moveTabToPosition(tabId, index + 1)

    const groupId = pinned ? null : this.tabGroupAssignments.get(opener.id)
    if (groupId && this.tabGroups.has(groupId)) {
      this.addTabToGroup(tabId, groupId)
      this.normalizeGroupLayout()
      this.updateGroupedTabsUI()
    }
    this.saveTabsState()
    return tabId
  }

  findTabByWebContentsId (webContentsId) {
    if (webContentsId == null) return null
    for (const tab of this.tabs) {
      const webview = this.webviews.get(tab.id)
      try {
        if (webview && typeof webview.getWebContentsId === 'function' && webview.getWebContentsId() === webContentsId) return tab
      } catch {}
    }
    return null
  }

  // The person stayed on a page that asked before it was left (leave-site.js):
  // the tab shows that page's address again, not the one typed for it.
  stayedOnPage (webContentsId) {
    const tab = this.findTabByWebContentsId(webContentsId)
    const webview = tab && this.webviews.get(tab.id)
    if (!webview) return
    let url = ''
    try { url = webview.getURL() } catch {}
    if (!url || url === tab.url) return
    this.updateTab(tab.id, { url })
    this.dispatchEvent(new CustomEvent('tab-navigated', { detail: { tabId: tab.id, url } }))
  }

  addTabToTheRight (tabId) {
    const newTabId = this.addTab('peersky://home', 'Home')

    const referenceIndex = this.tabs.findIndex(t => t.id === tabId)
    if (referenceIndex !== -1) {
      this.moveTabToPosition(newTabId, referenceIndex + 1)
    }

    return newTabId
  }

  moveSplitGroupToNewWindow (tabIds) {
    const [leftId, rightId] = tabIds

    const leftTab = this.tabs.find(t => t.id === leftId)
    const rightTab = this.tabs.find(t => t.id === rightId)
    const splitPair = this.splitPairs.find(s => s.leftTabId === leftId && s.rightTabId === rightId)
    const splitRatio = splitPair ? splitPair.splitRatio : 50

    if (!leftTab || !rightTab) return

    tabIds.forEach(tabId => {
      this.destroyHoverCard()
      const tabElement = document.getElementById(tabId)
      if (tabElement) tabElement.remove()

      const tabIndex = this.tabs.findIndex(t => t.id === tabId)
      if (tabIndex !== -1) this.tabs.splice(tabIndex, 1)

      const webview = this.webviews.get(tabId)
      if (webview) {
        webview.remove()
        this.webviews.delete(tabId)
        this.zoomLevels.delete(tabId)
        this.faviconsByTab.delete(tabId)
      }

      this.pinnedTabs.delete(tabId)
      this.removeTabFromGroup(tabId)
    })

    const splitIndex = this.splitPairs.findIndex(s => s.leftTabId === leftId && s.rightTabId === rightId)
    if (splitIndex !== -1) this.splitPairs.splice(splitIndex, 1)

    if (tabIds.includes(this.activeTabId)) {
      if (this.tabs.length > 0) {
        this.selectTab(this.tabs[this.tabs.length - 1].id)
      }
    }

    this.saveTabsState()

    const { ipcRenderer } = require('electron')
    ipcRenderer.send('new-window-with-split-tabs', {
      leftUrl: leftTab.url,
      leftTitle: leftTab.title,
      rightUrl: rightTab.url,
      rightTitle: rightTab.title,
      splitRatio,
      isolate: true
    })
  }

  // Cmd-click (Ctrl-click off macOS) picks a tab as well as the ones already
  // picked, or puts it back; Shift-click picks every tab from the active one to
  // it. A plain click picks one tab again. Picked tabs drag together, and into
  // a window of their own when dropped outside the strip.
  handleTabClick (tabId, e) {
    const adds = process.platform === 'darwin' ? e.metaKey : e.ctrlKey
    if (adds) return this.toggleTabSelection(tabId)
    if (e.shiftKey) return this.selectTabRange(tabId)
    // The click a drag ends on keeps what was dragged picked.
    if (Date.now() - (this.dragEndedAt || 0) > 300) this.clearTabSelection()
    this.selectTab(tabId)
  }

  toggleTabSelection (tabId) {
    if (!this.tabs.some(t => t.id === tabId)) return
    if (!this.selectedTabIds.size && this.activeTabId) this.selectedTabIds.add(this.activeTabId)
    if (!this.selectedTabIds.has(tabId)) this.selectedTabIds.add(tabId)
    // The tab on screen stays picked.
    else if (tabId !== this.activeTabId) this.selectedTabIds.delete(tabId)
    if (this.selectedTabIds.size < 2) this.selectedTabIds.clear()
    this.renderTabSelection()
  }

  selectTabRange (tabId) {
    const order = [...this.tabContainer.querySelectorAll(':scope > .tab')].map(el => el.id)
    const from = order.indexOf(this.activeTabId)
    const to = order.indexOf(tabId)
    if (from === -1 || to === -1) return this.selectTab(tabId)
    this.selectedTabIds = new Set(order.slice(Math.min(from, to), Math.max(from, to) + 1))
    if (this.selectedTabIds.size < 2) this.selectedTabIds.clear()
    this.renderTabSelection()
  }

  clearTabSelection () {
    if (!this.selectedTabIds.size) return
    this.selectedTabIds.clear()
    this.renderTabSelection()
  }

  renderTabSelection () {
    for (const el of this.tabContainer.querySelectorAll('.tab')) {
      el.classList.toggle('multi-selected', this.selectedTabIds.has(el.id))
    }
  }

  // The picked tabs in strip order, each split with its other half, or null
  // when fewer than two are picked or the tab in the hand is not one of them.
  selectionToDrag (tab) {
    if (this.selectedTabIds.size < 2 || !this.selectedTabIds.has(tab.id)) return null
    const ids = new Set(this.selectedTabIds)
    for (const id of [...ids]) {
      const split = this.getSplitForTab(id)
      if (split) {
        ids.add(split.leftTabId)
        ids.add(split.rightTabId)
      }
    }
    const elements = [...this.tabContainer.querySelectorAll(':scope > .tab')].filter(el => ids.has(el.id))
    return elements.length > 1 ? elements : null
  }

  // Picked tabs dropped outside the strip: over another Peersky window they
  // join it, anywhere else they get a window of their own, in their order. A
  // split among them comes apart, as two tabs.
  async moveTabsOut (tabIds, screenX, screenY) {
    const targetId = await this.windowAt(screenX, screenY)
    for (const id of tabIds) if (this.getSplitForTab(id)) this.breakSplitView(id)
    const moved = tabIds.map(id => this.detachTab(id)).filter(Boolean)
    this.clearTabSelection()
    if (!moved.length) return
    const { ipcRenderer } = require('electron')
    if (targetId === null) ipcRenderer.send('new-window-with-tabs', { tabs: moved })
    else ipcRenderer.send('move-tabs-to-window', { targetId, tabs: moved, x: screenX, y: screenY })
  }

  // Takes a tab out of this window and returns what another window needs to
  // recreate it. Refuses the last tab.
  detachTab (tabId, { last = false } = {}) {
    this.destroyHoverCard()
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || (this.tabs.length === 1 && !last)) return null

    let navigation = tab.savedNavigation?.entries?.length ? tab.savedNavigation : null
    const webview = this.webviews.get(tabId)
    if (!navigation && webview) {
      try {
        const { ipcRenderer } = require('electron')
        navigation = ipcRenderer.sendSync('get-tab-navigation', webview.getWebContentsId())
      } catch (_) {}
    }
    // A tab still loading its first page has no page in its history yet, and
    // the other window restored that as a blank tab. It opens the address.
    if (navigation && !navigation.entries?.some(entry => entry.url && entry.url !== 'about:blank')) navigation = null
    const favicon = shownIconAddress(document.getElementById(tabId)?.querySelector('.tab-favicon')?.style.backgroundImage)

    document.getElementById(tabId)?.remove()
    const tabIndex = this.tabs.findIndex(t => t.id === tabId)
    this.tabs.splice(tabIndex, 1)
    if (webview) {
      webview.remove()
      this.webviews.delete(tabId)
      this.zoomLevels.delete(tabId)
      this.faviconsByTab.delete(tabId)
    }
    this.pinnedTabs.delete(tabId)
    this.removeTabFromGroup(tabId)
    this.selectedTabIds.delete(tabId)

    if (this.activeTabId === tabId && this.tabs.length) {
      this.selectTab(this.tabs[Math.max(0, tabIndex - 1)].id)
    }
    this.saveTabsState()
    return { url: tab.url, title: tab.title, navigation, ...(favicon && { favicon }) }
  }

  moveTabToNewWindow (tabId) {
    const tab = this.detachTab(tabId)
    if (!tab) return

    const { ipcRenderer } = require('electron')
    ipcRenderer.send('new-window-with-tab', { url: tab.url, title: tab.title, navigation: tab.navigation, isolate: true })
    this.dispatchEvent(new CustomEvent('tab-moved-to-new-window', {
      detail: { tabId, url: tab.url, title: tab.title }
    }))
  }

  // A tab dropped over another Peersky window joins that window; anywhere else
  // it gets a window of its own.
  async moveTabOut (tabId, screenX, screenY) {
    const targetId = await this.windowAt(screenX, screenY)
    if (targetId === null) return this.moveTabToNewWindow(tabId)

    const tab = this.detachTab(tabId)
    if (!tab) return
    require('electron').ipcRenderer.send('move-tab-to-window', { targetId, ...tab, x: screenX, y: screenY })
  }

  // The window's only tab joins another window, and this window closes.
  moveLastTabToWindow (tabId, targetId, screenX, screenY) {
    const tab = this.detachTab(tabId, { last: true })
    if (!tab) return
    require('electron').ipcRenderer.send('move-tab-to-window', { targetId, closeSource: true, ...tab, x: screenX, y: screenY })
  }

  // Id of the other Peersky window under a screen point, or null.
  async windowAt (x, y) {
    try {
      return await require('electron').ipcRenderer.invoke('window-at-point', { x, y })
    } catch (_) {
      return null
    }
  }

  // The other half of moveTabOut, run in the receiving window.
  insertTabAtPoint ({ url, title, navigation, x, y }) {
    const tabs = Array.from(this.tabContainer.querySelectorAll('.tab'))
    const cx = x - window.screenX
    const cy = y - window.screenY - (window.outerHeight - window.innerHeight)
    let index = tabs.length
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].getBoundingClientRect()
      const before = this.isVertical ? cy < r.top + r.height / 2 : cx < r.left + r.width / 2
      if (before) { index = i; break }
    }

    const tabId = `tab-${this.tabCounter++}`
    this.addTabWithId(tabId, url, title, { navigation })
    this.moveTabToPosition(tabId, index)
    this.selectTab(tabId, true)
    this.saveTabsState()
    return tabId
  }

  // Several tabs dragged here from another window, side by side where they
  // were dropped, in the order they had there.
  insertTabsAtPoint ({ tabs, x, y }) {
    const list = Array.isArray(tabs) ? tabs.filter(tab => tab && typeof tab.url === 'string') : []
    if (!list.length) return []
    const ids = [this.insertTabAtPoint({ ...list[0], x, y })]
    let index = this.tabs.findIndex(t => t.id === ids[0])
    // The first is shown; the others load when first shown, as after a restart.
    for (const tab of list.slice(1)) {
      const tabId = `tab-${this.tabCounter++}`
      this.addTabWithId(tabId, tab.url, tab.title, { navigation: tab.navigation, loadWhenShown: !runsBehindOtherTabs(tab.url) })
      this.showSavedIcon(tabId, tab.favicon)
      this.moveTabToPosition(tabId, ++index)
      ids.push(tabId)
    }
    this.selectTab(ids[0], true)
    this.saveTabsState()
    return ids
  }

  // Toggle pin state of a tab
  togglePinTab (tabId) {
    const split = this.getSplitForTab(tabId)

    const tabsToProcess = split ? [split.leftTabId, split.rightTabId] : [tabId]

    const isCurrentlyPinned = this.pinnedTabs.has(tabId)

    if (isCurrentlyPinned) {
      tabsToProcess.forEach(id => {
        this.pinnedTabs.delete(id)
        const el = document.getElementById(id)
        if (el) el.classList.remove('pinned')
      })
    } else {
      tabsToProcess.forEach(id => {
        this.pinnedTabs.add(id)
        const el = document.getElementById(id)
        if (el) el.classList.add('pinned')
      })

      // Move to leftmost position while preserving split order
      if (split) {
        this.moveTabToPosition(split.leftTabId, 0)
        this.moveTabToPosition(split.rightTabId, 1)
      } else {
        // Normal single tab move
        this.moveTabToPosition(tabId, 0)
      }
    }

    this.saveTabsState()
  }

  // Move tab to specific position
  moveTabToPosition (tabId, position) {
    const tabIndex = this.tabs.findIndex(t => t.id === tabId)
    if (tabIndex === -1) return

    const maxPosition = this.tabs.length - 1
    position = Math.max(0, Math.min(position, maxPosition))

    if (tabIndex === position) return

    const [tab] = this.tabs.splice(tabIndex, 1)

    // Insert at new position in array
    this.tabs.splice(position, 0, tab)

    // Update DOM order safely
    const tabElement = document.getElementById(tabId)
    if (tabElement && this.tabContainer) {
      this.tabContainer.removeChild(tabElement)
      const addButton = this.tabContainer.querySelector('#add-tab')

      if (position === 0) {
        // Insert at beginning
        this.tabContainer.insertBefore(tabElement, this.tabContainer.firstChild)
      } else if (position >= this.tabs.length - 1) {
        // Insert at end
        if (addButton) {
          this.tabContainer.insertBefore(tabElement, addButton)
        } else {
          this.tabContainer.appendChild(tabElement)
        }
      } else {
        // Insert at specific position
        const nextTabId = this.tabs[position + 1].id
        const nextTabElement = document.getElementById(nextTabId)
        if (nextTabElement) {
          this.tabContainer.insertBefore(tabElement, nextTabElement)
        } else {
          // Fallback to inserting before add button
          if (addButton) {
            this.tabContainer.insertBefore(tabElement, addButton)
          } else {
            this.tabContainer.appendChild(tabElement)
          }
        }
      }
    }

    this.saveTabsState()
  }

  // Close all tabs except the specified one
  closeOtherTabs (keepTabId) {
    const tabsToClose = this.tabs
      .filter(tab => tab.id !== keepTabId && !this.pinnedTabs.has(tab.id))
      .map(tab => tab.id)

    tabsToClose.forEach(tabId => {
      this.askToCloseTab(tabId)
    })
  }

  // Update tab visual state based on mute status
  updateTabMuteState (tabId) {
    const tabElement = document.getElementById(tabId)
    const webview = this.webviews.get(tabId)

    if (tabElement && webview) {
      const titleElement = tabElement.querySelector('.tab-title')
      if (titleElement) {
        if (webview.isAudioMuted()) {
          tabElement.classList.add('muted')
          if (!titleElement.querySelector('.mute-indicator')) {
            const muteIndicator = document.createElement('span')
            muteIndicator.className = 'mute-indicator'
            muteIndicator.textContent = '🔇'
            muteIndicator.style.marginLeft = '4px'
            titleElement.appendChild(muteIndicator)
          }
        } else {
          tabElement.classList.remove('muted')
          const muteIndicator = titleElement.querySelector('.mute-indicator')
          if (muteIndicator) {
            muteIndicator.remove()
          }
        }
      }
    }
  }

  // Create a new tab group with the given tabs
  createTabGroup (tabIds, options = {}, showEditDialog = false) {
    const groupId = `group-${Date.now()}`
    const colorIndex = Math.floor(Math.random() * this.groupColors.length)

    // Create the group metadata
    this.tabGroups.set(groupId, {
      id: groupId,
      name: String(options.name || '').slice(0, 24),
      color: options.color || this.groupColors[colorIndex],
      expanded: options.expanded !== undefined ? options.expanded : true
    })

    // Assign tabs to this group
    tabIds.forEach(tabId => {
      this.addTabToGroup(tabId, groupId)
    })

    // Create or update the group header
    this.renderGroupHeader(groupId)
    this.normalizeGroupLayout()
    this.updateGroupedTabsUI()

    // Save the state
    this.saveTabsState()

    // Show the edit dialog immediately if requested
    if (showEditDialog) {
      setTimeout(() => this.showGroupEditDialog(groupId), 50)
    }

    return groupId
  }

  // Add a tab to an existing group
  addTabToGroup (tabId, groupId) {
    // If tab is already in a group, remove it first
    if (this.tabGroupAssignments.has(tabId)) {
      this.removeTabFromGroup(tabId)
    }

    // Assign tab to new group
    this.tabGroupAssignments.set(tabId, groupId)

    // Update UI
    const tabElement = document.getElementById(tabId)
    if (tabElement) {
      tabElement.dataset.groupId = groupId
      const group = this.tabGroups.get(groupId)
      if (group) {
        tabElement.style.setProperty('--group-color', group.color)
      }
    }
  }

  // Remove a tab from its group
  removeTabFromGroup (tabId) {
    const groupId = this.tabGroupAssignments.get(tabId)
    if (!groupId) return

    // Remove assignment
    this.tabGroupAssignments.delete(tabId)

    // Update tab UI
    const tabElement = document.getElementById(tabId)
    if (tabElement) {
      delete tabElement.dataset.groupId
      tabElement.style.removeProperty('--group-color')
    }

    // Check if group is now empty
    const groupHasTabs = Array.from(this.tabGroupAssignments.values()).some(gId => gId === groupId)
    if (!groupHasTabs) {
      this.deleteGroup(groupId)
    } else {
      this.renderGroupHeader(groupId)
    }
  }

  // Delete a group but keep its tabs
  deleteGroup (groupId) {
    if (!this.tabGroups.has(groupId)) return

    // Remove all tabs from this group
    for (const [tabId, gId] of this.tabGroupAssignments.entries()) {
      if (gId === groupId) {
        const tabElement = document.getElementById(tabId)
        if (tabElement) {
          delete tabElement.dataset.groupId
          tabElement.style.removeProperty('--group-color')
        }
        this.tabGroupAssignments.delete(tabId)
      }
    }

    // Remove the group header
    const header = document.getElementById(`group-header-${groupId}`)
    if (header) header.remove()

    // Delete group data
    this.tabGroups.delete(groupId)

    // Save state
    this.saveTabsState()
  }

  // Update only the toggle button without recreating the header
  updateGroupToggleButton (groupId) {
    const group = this.tabGroups.get(groupId)
    if (!group) return

    const header = document.getElementById(`group-header-${groupId}`)
    if (!header) return

    const toggleButton = header.querySelector('.tab-group-toggle')
    if (toggleButton) {
      toggleButton.textContent = group.expanded ? '▾' : '▸'
      toggleButton.title = group.expanded ? 'Collapse group' : 'Expand group'
    }
  }

  // Toggle group collapse state
  toggleGroupCollapse (groupId) {
    const group = this.tabGroups.get(groupId)
    if (!group) {
      console.log(`Group ${groupId} not found`)
      return
    }

    console.log(`Toggling group ${groupId} from ${group.expanded} to ${!group.expanded}`)

    // Toggle the expanded state
    group.expanded = !group.expanded

    // Update the UI immediately
    this.updateGroupedTabsUI()

    // UPDATE: Only update the toggle button text, don't re-render the entire header
    this.updateGroupToggleButton(groupId)

    // Save state
    this.saveTabsState()

    console.log(`Group ${groupId} is now ${group.expanded ? 'expanded' : 'collapsed'}`)
  }

  // Update group properties
  updateGroupProperties (groupId, properties) {
    const group = this.tabGroups.get(groupId)
    if (!group) return

    if (properties.name !== undefined) group.name = String(properties.name).slice(0, 24)
    if (properties.color !== undefined) group.color = properties.color
    if (properties.expanded !== undefined) group.expanded = properties.expanded

    // Update local UI
    this.renderGroupHeader(groupId)
    this.updateGroupedTabsUI()

    // Update all tab borders for this group
    if (properties.color !== undefined) {
      for (const [tabId, gId] of this.tabGroupAssignments.entries()) {
        if (gId === groupId) {
          const tabElement = document.getElementById(tabId)
          if (tabElement && group.expanded) {
            tabElement.style.setProperty('--group-color', properties.color)
          }
        }
      }
    }

    // Broadcast changes to all other windows
    const { ipcRenderer } = require('electron')
    ipcRenderer.send('update-group-properties', groupId, properties)

    // Save state
    this.saveTabsState()
  }

  // TODO: There are two handleGroupContextMenuAction() implementations. This one is overwritten by the later definition — decide which one to keep.
  // Enhanced handleGroupContextMenuAction to work with groups from any window
  handleGroupContextMenuAction (action, groupId) {
    console.log(`Handling group action: ${action} for group: ${groupId}`)

    switch (action) {
      case 'add-tab': {
        const newTabId = this.addTab('peersky://home', 'Home')
        this.addTabsToGroupAcrossWindows([newTabId], groupId)
        break
      }

      case 'edit':
        this.showGroupEditDialogAcrossWindows(groupId)
        break

      case 'toggle':
        this.toggleGroupCollapseAcrossWindows(groupId)
        break

      case 'ungroup':
        this.deleteGroupAcrossWindows(groupId)
        break

      case 'close-group':
        this.closeTabsInGroupAcrossWindows(groupId)
        break
    }
  }

  // Show group edit dialog for groups that might exist in other windows
  showGroupEditDialogAcrossWindows (groupId) {
    let group = this.tabGroups.get(groupId)

    // If group doesn't exist locally, get it from all windows data
    if (!group) {
      const allGroups = this.getAllTabGroups()
      group = allGroups.get(groupId)

      if (!group) {
        console.error(`Group ${groupId} not found in any window`)
        return
      }

      // Create the group locally with same properties
      this.tabGroups.set(groupId, {
        id: groupId,
        name: group.name,
        color: group.color,
        expanded: group.expanded !== undefined ? group.expanded : true
      })
    }

    // Show the edit dialog
    this.showGroupEditDialog(groupId)
  }

  // Toggle group collapse across all windows
  toggleGroupCollapseAcrossWindows (groupId) {
    let group = this.tabGroups.get(groupId)

    if (!group) {
      // Group doesn't exist locally, get from all windows
      const allGroups = this.getAllTabGroups()
      const sourceGroup = allGroups.get(groupId)

      if (!sourceGroup) {
        console.error(`Group ${groupId} not found`)
        return
      }

      // Create local group
      group = {
        id: groupId,
        name: sourceGroup.name,
        color: sourceGroup.color,
        expanded: sourceGroup.expanded !== undefined ? sourceGroup.expanded : true
      }
      this.tabGroups.set(groupId, group)
    }

    // Toggle the state
    group.expanded = !group.expanded

    // Broadcast the change to all windows
    const { ipcRenderer } = require('electron')
    ipcRenderer.send('update-group-properties', groupId, { expanded: group.expanded })

    // Update local UI
    this.updateGroupedTabsUI()
    this.updateGroupToggleButton(groupId)
    this.saveTabsState()
  }

  // Delete group across all windows
  deleteGroupAcrossWindows (groupId) {
    // Remove local group if it exists
    if (this.tabGroups.has(groupId)) {
      this.deleteGroup(groupId)
    }

    // Broadcast deletion to all windows
    const { ipcRenderer } = require('electron')
    ipcRenderer.send('update-group-properties', groupId, { delete: true })
  }

  // Close tabs in group across all windows
  closeTabsInGroupAcrossWindows (groupId) {
    // Close local tabs in this group
    const tabIds = Array.from(this.tabGroupAssignments.entries())
      .filter(([_, gId]) => gId === groupId)
      .map(([tabId, _]) => tabId);

    [...tabIds].forEach(tabId => {
      this.askToCloseTab(tabId)
    })

    // The group deletion will be handled by deleteGroupAcrossWindows if empty
    if (tabIds.length > 0) {
      this.deleteGroupAcrossWindows(groupId)
    }
  }

  // Method to handle external group property updates
  updateGroupPropertiesFromExternal (groupId, properties) {
    console.log(`External update for group ${groupId}:`, properties)

    // Handle group deletion
    if (properties.delete) {
      if (this.tabGroups.has(groupId)) {
        this.deleteGroup(groupId)
      }
      return
    }

    let group = this.tabGroups.get(groupId)

    // Create group locally if it doesn't exist
    if (!group) {
      group = {
        id: groupId,
        name: properties.name || '',
        color: properties.color || this.groupColors[0],
        expanded: properties.expanded !== undefined ? properties.expanded : true
      }
      this.tabGroups.set(groupId, group)
    } else {
      // Update existing group
      if (properties.name !== undefined) group.name = String(properties.name).slice(0, 24)
      if (properties.color !== undefined) group.color = properties.color
      if (properties.expanded !== undefined) group.expanded = properties.expanded
    }

    // Update UI
    this.renderGroupHeader(groupId)
    this.updateGroupedTabsUI()

    // Update tab borders for this group
    if (properties.color !== undefined) {
      for (const [tabId, gId] of this.tabGroupAssignments.entries()) {
        if (gId === groupId) {
          const tabElement = document.getElementById(tabId)
          if (tabElement && group.expanded) {
            tabElement.style.setProperty('--group-color', properties.color)
          }
        }
      }
    }

    // Save state
    this.saveTabsState()
  }

  // Create/update the group header element
  renderGroupHeader (groupId) {
    const group = this.tabGroups.get(groupId)
    if (!group) return

    // Find all tabs in this group
    const groupTabIds = Array.from(this.tabGroupAssignments.entries())
      .filter(([_, gId]) => gId === groupId)
      .map(([tabId, _]) => tabId)

    if (groupTabIds.length === 0) return

    // Find the first tab element in this group to position the header
    const firstTabId = groupTabIds[0]
    const firstTabElement = document.getElementById(firstTabId)

    if (!firstTabElement) return

    // Check if header already exists
    let header = document.getElementById(`group-header-${groupId}`)
    const headerExists = !!header

    if (!header) {
      header = document.createElement('div')
      header.id = `group-header-${groupId}`
      header.className = 'tab-group-header'

      // Insert before the first tab in the group
      this.tabContainer.insertBefore(header, firstTabElement)
    }

    // Update header style
    header.style.setProperty('--group-color', group.color)

    // Only recreate content if header is new
    if (!headerExists) {
      // Clear any existing content
      header.innerHTML = ''

      // Create toggle button
      const toggleButton = document.createElement('div')
      toggleButton.className = 'tab-group-toggle'
      toggleButton.title = group.expanded ? 'Collapse group' : 'Expand group'
      toggleButton.textContent = group.expanded ? '▾' : '▸'

      // Create title element
      const titleElement = document.createElement('div')
      titleElement.className = 'tab-group-title'
      titleElement.title = group.name || 'Unnamed group'
      titleElement.textContent = group.name || 'Unnamed group'

      // Create controls container
      const controlsContainer = document.createElement('div')
      controlsContainer.className = 'tab-group-controls'

      // Create edit button
      const editButton = document.createElement('span')
      editButton.className = 'tab-group-edit'
      editButton.title = 'Edit group'
      editButton.textContent = '✎'

      // Create close button
      const closeButton = document.createElement('span')
      closeButton.className = 'tab-group-close'
      closeButton.title = 'Close group'
      closeButton.textContent = '×'

      // Append controls
      controlsContainer.appendChild(editButton)
      controlsContainer.appendChild(closeButton)

      // Append all elements to header
      header.appendChild(toggleButton)
      header.appendChild(titleElement)
      header.appendChild(controlsContainer)

      // Add event listeners ONLY when creating new header
      toggleButton.addEventListener('click', (e) => {
        e.stopPropagation()
        e.preventDefault()

        console.log(`Toggle button clicked for group ${groupId}`)

        // Toggle the group state
        this.toggleGroupCollapse(groupId)

        return false // Prevent any event bubbling
      })

      editButton.addEventListener('click', (e) => {
        e.stopPropagation()
        this.showGroupEditDialog(groupId)
      })

      closeButton.addEventListener('click', (e) => {
        e.stopPropagation()
        this.closeTabsInGroup(groupId)
      })

      // Add right-click context menu for the header
      header.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        this.showGroupContextMenu(e, groupId)
      })
    } else {
      // If header exists, just update the content without recreating event listeners
      const titleElement = header.querySelector('.tab-group-title')
      if (titleElement) {
        titleElement.title = group.name || 'Unnamed group'
        titleElement.textContent = group.name || 'Unnamed group'
      }

      // Update toggle button
      this.updateGroupToggleButton(groupId)
    }
  }

  // Update visibility of tabs based on group collapse state
  updateGroupedTabsUI () {
    console.log('Updating grouped tabs UI')

    // First reset all tabs to default state
    this.tabs.forEach(tab => {
      const tabElement = document.getElementById(tab.id)
      if (tabElement) {
        tabElement.style.display = ''
      }
    })

    // Then hide tabs in collapsed groups
    for (const [groupId, group] of this.tabGroups.entries()) {
      console.log(`Group ${groupId}: expanded=${group.expanded}`)

      if (!group.expanded) {
        for (const [tabId, gId] of this.tabGroupAssignments.entries()) {
          if (gId === groupId) {
            const tabElement = document.getElementById(tabId)
            if (tabElement) {
              console.log(`Hiding tab ${tabId} in collapsed group ${groupId}`)
              tabElement.style.display = 'none'

              // If this is the active tab, activate another visible tab
              if (tabId === this.activeTabId) {
                const visibleTabs = this.tabs.filter(t =>
                  !this.tabGroupAssignments.has(t.id) ||
                  this.tabGroups.get(this.tabGroupAssignments.get(t.id))?.expanded
                )
                if (visibleTabs.length > 0) {
                  console.log(`Switching active tab from ${tabId} to ${visibleTabs[0].id}`)
                  this.selectTab(visibleTabs[0].id)
                }
              }
            }
          }
        }
      } else {
        // Make sure tabs in expanded groups are visible
        for (const [tabId, gId] of this.tabGroupAssignments.entries()) {
          if (gId === groupId) {
            const tabElement = document.getElementById(tabId)
            if (tabElement) {
              console.log(`Showing tab ${tabId} in expanded group ${groupId}`)
              tabElement.style.display = ''
            }
          }
        }
      }
    }
  }

  // Keeps every group together: its header, then all its tabs, where its
  // first tab is. Run after anything that changes the order or a tab's group,
  // so a tab added to a group from anywhere in the strip moves under it.
  normalizeGroupLayout () {
    const container = this.tabContainer
    const layout = globalThis.TabGroupLayout
    if (!container || !layout) return
    const tabEls = [...container.children].filter(el => el.classList.contains('tab') && !el.classList.contains('closing'))
    const groupIds = new Set(this.tabGroups.keys())
    for (const groupId of groupIds) {
      const hasTabs = tabEls.some(el => this.tabGroupAssignments.get(el.id) === groupId)
      if (hasTabs && !document.getElementById(`group-header-${groupId}`)) this.renderGroupHeader(groupId)
    }

    const order = layout.arrangeStrip(tabEls.map(el => ({
      id: el.id,
      groupId: this.tabGroupAssignments.get(el.id) || null,
      pairWith: this.splitPairs?.find(split => split.leftTabId === el.id)?.rightTabId || null
    })), groupIds)
    const elements = order
      .map(entry => document.getElementById(entry.type === 'header' ? `group-header-${entry.groupId}` : entry.id))
      .filter(Boolean)

    // Only what is out of place moves, so tabs already in order are left alone.
    const end = container.querySelector('#add-tab')
    let ref = [...container.children].find(el => el.classList.contains('tab') || el.classList.contains('tab-group-header'))
    for (const el of elements) {
      if (el === ref) {
        ref = ref.nextElementSibling
        continue
      }
      container.insertBefore(el, ref || end)
    }

    const ids = elements.filter(el => el.classList.contains('tab')).map(el => el.id)
    const rank = (id) => { const i = ids.indexOf(id); return i === -1 ? Number.MAX_SAFE_INTEGER : i }
    this.tabs.sort((a, b) => rank(a.id) - rank(b.id))
  }

  refreshGroupStyles () {
    // First, ensure all tabs in groups have the correct styling
    for (const [tabId, groupId] of this.tabGroupAssignments.entries()) {
      const tabElement = document.getElementById(tabId)
      const group = this.tabGroups.get(groupId)

      if (tabElement && group) {
        tabElement.dataset.groupId = groupId
        if (group.expanded) {
          tabElement.style.setProperty('--group-color', group.color)
        } else {
          tabElement.style.removeProperty('--group-color')
        }
      }
    }

    // Ensure all group headers are positioned correctly and have correct colors
    for (const groupId of this.tabGroups.keys()) {
      this.renderGroupHeader(groupId)
    }

    // Make sure collapsed groups stay collapsed
    this.updateGroupedTabsUI()
  }

  // Show dialog to edit group name and color
  showGroupEditDialog (groupId) {
    const group = this.tabGroups.get(groupId)
    if (!group) return

    // Create overlay background for modal effect
    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    overlay.style.position = 'fixed'
    overlay.style.top = '0'
    overlay.style.left = '0'
    overlay.style.right = '0'
    overlay.style.bottom = '0'
    overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.5)'
    overlay.style.zIndex = '10000'
    document.body.appendChild(overlay)

    // Create dialog if it doesn't exist
    let dialog = document.getElementById('tab-group-edit-dialog')
    if (!dialog) {
      dialog = document.createElement('div')
      dialog.id = 'tab-group-edit-dialog'
      dialog.className = 'tab-group-dialog'
      document.body.appendChild(dialog)
    }

    // Set title based on whether this is a new or existing group
    const isNewGroup = !group.name
    const dialogTitle = isNewGroup ? 'Create new tab group' : 'Edit group'

    // Populate dialog
    dialog.innerHTML = `
      <h1>${dialogTitle}</h1>
      <div class="dialog-row">
        <input type="text" id="group-name" maxlength="24" value="${escapeHtml(group.name)}" placeholder="Enter group name">
      </div>
      <div class="dialog-row">
        <div class="color-options">
          ${this.groupColors.map(color =>
            `<div class="color-option ${color === group.color ? 'selected' : ''}" 
                  style="background-color: ${color}" data-color="${color}"></div>`
          ).join('')}
        </div>
      </div>
      <div class="dialog-buttons">
        <button id="group-edit-cancel">Cancel</button>
        <button id="group-edit-save">Save</button>
      </div>
    `

    // Center the dialog in the viewport
    dialog.style.position = 'fixed'
    dialog.style.top = '50%'
    dialog.style.left = '50%'
    dialog.style.transform = 'translate(-50%, -50%)'
    dialog.style.zIndex = '10001'

    // Add event listeners
    dialog.querySelectorAll('.color-option').forEach(option => {
      option.addEventListener('click', (e) => {
        dialog.querySelectorAll('.color-option').forEach(o => o.classList.remove('selected'))
        e.target.classList.add('selected')
      })
    })

    document.getElementById('group-edit-cancel').addEventListener('click', () => {
      dialog.remove()
      overlay.remove()

      // If canceling a new group creation, delete the empty group
      if (isNewGroup) {
        this.deleteGroup(groupId)
      }
    })

    document.getElementById('group-edit-save').addEventListener('click', () => {
      const name = document.getElementById('group-name').value
      const color = dialog.querySelector('.color-option.selected')?.dataset.color || group.color

      this.updateGroupProperties(groupId, { name, color })
      dialog.remove()
      overlay.remove()
    })

    // Auto-focus the name input
    setTimeout(() => {
      const nameInput = document.getElementById('group-name')
      if (nameInput) {
        nameInput.focus()
        nameInput.select()
      }
    }, 50)

    // Show dialog
    dialog.style.display = 'block'
  }

  // Show context menu for a group header
  showGroupContextMenu (event, groupId) {
    const group = this.tabGroups.get(groupId)
    if (!group) return

    // Remove existing context menu if any
    const existingMenu = document.querySelector('.tab-context-menu')
    if (existingMenu) {
      existingMenu.remove()
    }
    this.closeAddToGroupSubmenu()

    const menu = document.createElement('div')
    menu.className = 'tab-context-menu'
    menu.style.position = 'fixed'
    menu.style.left = `${event.clientX}px`
    menu.style.top = `${event.clientY}px`
    menu.style.zIndex = '10000'

    const iconPath = 'peersky://static/assets/svg'

    menu.innerHTML = `
      <div class="context-menu-item" data-action="add-tab">
        <img class="menu-icon" src="${iconPath}/add.svg" />
        Add new tab to group
      </div>
      <div class="context-menu-item" data-action="edit">
        <img class="menu-icon" src="${iconPath}/pencil-square.svg" />
        Edit group
      </div>
      <div class="context-menu-item" data-action="toggle">
        <img class="menu-icon" src="${iconPath}/collapse.svg" />
        ${group.expanded ? 'Collapse group' : 'Expand group'}
      </div>
      <div class="context-menu-separator"></div>
      <div class="context-menu-item" data-action="ungroup">
        <img class="menu-icon" src="${iconPath}/folder-minus.svg" />
        Ungroup tabs
      </div>
      <div class="context-menu-item" data-action="close-group">
        <img class="menu-icon" src="${iconPath}/close.svg" />
        Close group
      </div>
    `

    // Add event listeners to menu items
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('.context-menu-item')?.dataset.action
      if (action) {
        this.handleGroupContextMenuAction(action, groupId)
        menu.remove()
      }
    })

    // Close menu when clicking outside
    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove()
        document.removeEventListener('click', closeMenu)
      }
    }

    setTimeout(() => {
      document.addEventListener('click', closeMenu)
    }, 0)

    document.body.appendChild(menu)
    this.keepInWindow(menu)
  }

  // TODO: This overrides the earlier enhanced version — remove or merge the logic.
  // Handle group context menu actions
  handleGroupContextMenuAction (action, groupId) { // eslint-disable-line no-dupe-class-members
    switch (action) {
      case 'add-tab': {
        const newTabId = this.addTab('peersky://home', 'Home')
        this.addTabToGroup(newTabId, groupId)
        break
      }

      case 'edit':
        this.showGroupEditDialog(groupId)
        break

      case 'toggle':
        this.toggleGroupCollapse(groupId)
        break

      case 'ungroup':
        this.deleteGroup(groupId)
        break

      case 'close-group':
        this.closeTabsInGroup(groupId)
        break
    }
  }

  // Close all tabs in a group
  closeTabsInGroup (groupId) {
    const tabIds = Array.from(this.tabGroupAssignments.entries())
      .filter(([_, gId]) => gId === groupId)
      .map(([tabId, _]) => tabId);

    // Make a copy since closeTab modifies the collection
    [...tabIds].forEach(tabId => {
      this.askToCloseTab(tabId)
    })

    // The group should be automatically deleted when empty
  }

  closeAddToGroupSubmenu () {
    if (this.addToGroupSubmenuClose) this.addToGroupSubmenuClose()
    document.querySelectorAll('.tab-context-submenu').forEach(el => el.remove())
  }

  // Show submenu to select which group to add the tabs to
  showAddToGroupSubmenu (tabIds) {
    this.closeAddToGroupSubmenu()

    const submenu = document.createElement('div')
    submenu.className = 'tab-context-submenu'

    // Get all groups from all windows
    const allGroups = this.getAllTabGroups()

    let submenuHtml = ''

    if (allGroups.size > 0) {
      for (const [groupId, group] of allGroups) {
        submenuHtml += `
          <div class="context-menu-item" data-group-id="${escapeHtml(groupId)}">
            <span class="menu-icon" style="background-color: ${escapeHtml(group.color)}; width: 10px; height: 10px; border-radius: 50%;"></span>
            ${escapeHtml(group.name || 'Unnamed group')}
          </div>
        `
      }
    } else {
      submenuHtml = '<div class="context-menu-item disabled">No groups available</div>'
    }

    submenu.innerHTML = submenuHtml

    // Position submenu next to the "Add to group" menu item
    const menuItem = document.querySelector('.context-menu-item[data-action="add-to-existing-group"]')
    if (menuItem) {
      const rect = menuItem.getBoundingClientRect()
      submenu.style.position = 'fixed'
      submenu.style.left = `${rect.right}px`
      submenu.style.top = `${rect.top}px`
      submenu.style.zIndex = '10001'
    }

    // It closed only when a group was picked, so after any other click,
    // such as Add to new group from the tab's menu, it stayed on screen.
    const close = () => {
      submenu.remove()
      document.removeEventListener('pointerdown', closeOnPointerOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
      window.removeEventListener('blur', close)
      if (this.addToGroupSubmenuClose === close) this.addToGroupSubmenuClose = null
    }
    // The press that opened it is over, so these can listen right away.
    const closeOnPointerOutside = (e) => {
      if (!submenu.contains(e.target)) close()
    }
    const closeOnEscape = (e) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', closeOnPointerOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    window.addEventListener('blur', close)
    this.addToGroupSubmenuClose = close

    submenu.addEventListener('click', (e) => {
      const groupId = e.target.closest('.context-menu-item')?.dataset.groupId
      if (groupId && !e.target.closest('.context-menu-item').classList.contains('disabled')) {
        this.addTabsToGroupAcrossWindows(tabIds, groupId)
        document.querySelector('.tab-context-menu')?.remove()
        close()
      }
    })

    // Ensure submenu doesn't go off screen
    document.body.appendChild(submenu)
    const submenuRect = submenu.getBoundingClientRect()
    if (submenuRect.right > window.innerWidth) {
      submenu.style.left = `${window.innerWidth - submenuRect.width - 10}px`
    }
    if (submenuRect.bottom > window.innerHeight) {
      submenu.style.top = `${window.innerHeight - submenuRect.height - 10}px`
    }
  }

  // Add tabs to a group that might be in another window
  addTabsToGroupAcrossWindows (tabIds, groupId) {
    // Check if group exists in current window
    if (this.tabGroups.has(groupId)) {
      // Local group: the tabs move under it, wherever they were, and are kept.
      // This used to change only the tab's colour, and saved nothing.
      for (const tabId of tabIds) this.addTabToGroup(tabId, groupId)
      this.normalizeGroupLayout()
      this.updateGroupedTabsUI()
      this.saveTabsState()
      return
    }

    // Group is in another window - need to create it locally first
    const allGroups = this.getAllTabGroups()
    const targetGroup = allGroups.get(groupId)

    if (!targetGroup) {
      console.error(`Group ${groupId} not found`)
      return
    }

    // Create the group in current window with same properties
    this.tabGroups.set(groupId, {
      id: groupId,
      name: targetGroup.name,
      color: targetGroup.color,
      expanded: targetGroup.expanded !== undefined ? targetGroup.expanded : true
    })

    for (const tabId of tabIds) this.addTabToGroup(tabId, groupId)

    // Render group header and update UI
    this.renderGroupHeader(groupId)
    this.normalizeGroupLayout()
    this.updateGroupedTabsUI()

    // Save state
    this.saveTabsState()
  }

  animateTabReorder () {
    const isVert = this.isVertical
    const elements = [...this.tabContainer.querySelectorAll('.tab:not(.dragging), .tab-group-header:not(.dragging), #add-tab')]

    const firstRects = new Map()

    elements.forEach(el => {
      firstRects.set(el, el.getBoundingClientRect())
      el.style.transition = 'none'
    })

    requestAnimationFrame(() => {
      elements.forEach(el => {
        const last = el.getBoundingClientRect()
        const first = firstRects.get(el)
        if (!first) return

        const dx = first.left - last.left
        const dy = first.top - last.top

        if (isVert && dy !== 0) {
          el.style.transform = `translateY(${dy}px)`
          requestAnimationFrame(() => {
            el.style.transition = 'transform 0.15s cubic-bezier(0.25, 0.8, 0.25, 1)'
            el.style.transform = ''
          })
          el.addEventListener('transitionend', () => { el.style.transition = '' }, { once: true })
        } else if (!isVert && dx !== 0) {
          el.style.transform = `translateX(${dx}px)`

          requestAnimationFrame(() => {
            el.style.transition = 'transform 0.15s cubic-bezier(0.25, 0.8, 0.25, 1)'
            el.style.transform = ''
          })
          el.addEventListener('transitionend', () => { el.style.transition = '' }, { once: true })
        } else {
          el.style.transition = ''
        }
      })
    })
  }

  // Where an element sits in the layout, leaving out the transform a reorder
  // animation has on it for the moment. Hit-testing the animated position made
  // the drop point flip back and forth while the neighbouring tabs moved.
  layoutRect (el) {
    const rect = el.getBoundingClientRect()
    const transform = getComputedStyle(el).transform
    if (!transform || transform === 'none') return rect
    const { m41, m42 } = new DOMMatrixReadOnly(transform)
    return { left: rect.left - m41, top: rect.top - m42, width: rect.width, height: rect.height }
  }

  // Places a dragged tab can land: before any tab or group header showing, a
  // split pair counting as one. Before a header is above that group; before
  // a group's first tab is inside it, under its header.
  tabDropTargets () {
    const items = [...this.tabContainer.children].filter(el =>
      (el.classList.contains('tab') || el.classList.contains('tab-group-header')) &&
      !el.classList.contains('dragging') && el.style.display !== 'none')
    const targets = []
    for (let i = 0; i < items.length; i++) {
      const el = items[i]
      const next = items[i + 1]
      if (el.classList.contains('split-left') && next?.classList.contains('split-right')) {
        targets.push({ elementToInsertBefore: el, rect: this.unionRect([this.layoutRect(el), this.layoutRect(next)]) })
        i++
        continue
      }
      targets.push({ elementToInsertBefore: el, rect: this.layoutRect(el) })
    }
    return targets
  }

  // Places a dragged group can land: before an ungrouped tab or before
  // another group, never inside one. A whole group counts as one target.
  groupDropTargets () {
    const children = [...this.tabContainer.children]
    const targets = []
    for (let i = 0; i < children.length; i++) {
      const el = children[i]
      if (el.classList.contains('dragging')) continue
      if (el.classList.contains('tab-group-header')) {
        const groupId = el.id.replace(/^group-header-/, '')
        const rects = [this.layoutRect(el)]
        while (children[i + 1]?.classList.contains('tab') && this.tabGroupAssignments.get(children[i + 1].id) === groupId) {
          i++
          if (children[i].style.display !== 'none') rects.push(this.layoutRect(children[i]))
        }
        targets.push({ elementToInsertBefore: el, rect: this.unionRect(rects) })
      } else if (el.classList.contains('tab') && el.style.display !== 'none') {
        const next = children[i + 1]
        if (el.classList.contains('split-left') && next?.classList.contains('split-right')) {
          targets.push({ elementToInsertBefore: el, rect: this.unionRect([this.layoutRect(el), this.layoutRect(next)]) })
          i++
          continue
        }
        targets.push({ elementToInsertBefore: el, rect: this.layoutRect(el) })
      }
    }
    return targets
  }

  unionRect (rects) {
    const left = Math.min(...rects.map(r => r.left))
    const top = Math.min(...rects.map(r => r.top))
    const right = Math.max(...rects.map(r => r.left + r.width))
    const bottom = Math.max(...rects.map(r => r.top + r.height))
    return { left, top, width: right - left, height: bottom - top }
  }

  get isVertical () {
    return document.body.classList.contains('vertical-tabs-layout') || getComputedStyle(this.tabContainer).flexDirection === 'column'
  }

  // Drag and Drop Handlers
  // The dragged element can't be drawn outside the window, so once the drag
  // leaves the strip an always-on-top window shows a copy of the tab instead.
  startDragPreview (rect) {
    const el = this.primaryDragTarget
    const titleEl = el.querySelector('.tab-title')
    const icon = /^url\(["']?(.*?)["']?\)$/.exec(el.querySelector('.tab-favicon')?.style.backgroundImage || '')
    const style = getComputedStyle(el)
    const preview = { ready: false, shown: false }
    this.dragPreview = preview
    const { ipcRenderer } = require('electron')
    ipcRenderer.invoke('tab-drag-preview-prepare', {
      title: titleEl?.textContent || '',
      favicon: icon ? icon[1] : '',
      showTitle: !!titleEl && titleEl.getBoundingClientRect().width > 0,
      width: rect.width,
      height: rect.height,
      background: this.solidBackground(el, this.tabContainer),
      color: (titleEl ? getComputedStyle(titleEl) : style).color,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      borderRadius: style.borderRadius
    }).then(ok => { if (ok) preview.ready = true }).catch(() => {})
  }

  // The tab's own background, else the first one behind the strip.
  solidBackground (tabEl, strip) {
    const opaque = c => c && c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c)
    const own = getComputedStyle(tabEl).backgroundColor
    if (opaque(own)) return own
    for (let node = strip; node; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor
      if (opaque(bg)) return bg
    }
    return '#2b2b2b'
  }

  moveDragPreview (e) {
    const preview = this.dragPreview
    if (!preview?.ready) return
    const { ipcRenderer } = require('electron')
    const shift = this.dragPreviewShift || { x: 0, y: 0 }
    ipcRenderer.send('tab-drag-preview', { type: 'move', x: e.screenX - this.dragOffsetLeft + shift.x, y: e.screenY - this.dragOffsetTop + shift.y })
    if (preview.shown) return
    preview.shown = true
    this.draggedElements.forEach(el => { el.style.visibility = 'hidden' })
  }

  hideDragPreview () {
    const preview = this.dragPreview
    if (!preview?.shown) return
    preview.shown = false
    this.draggedElements?.forEach(el => { el.style.visibility = '' })
    require('electron').ipcRenderer.send('tab-drag-preview', { type: 'hide' })
  }

  endDragPreview () {
    if (!this.dragPreview) return
    this.hideDragPreview()
    this.dragPreview = null
    require('electron').ipcRenderer.send('tab-drag-preview', { type: 'end' })
  }

  handlePointerDown (e) {
    // Only accept left-clicks. Ignore clicks on close buttons or the add tab button.
    if (e.button !== 0 || e.target.closest('.close-tab') || e.target.closest('.add-tab-button')) return

    this.dragGroupId = null
    this.dragSelection = false
    const header = e.target.closest('.tab-group-header')
    if (header) {
      // A group moves by its header, taking all its tabs along. The header's
      // own buttons still just click.
      if (e.target.closest('.tab-group-toggle, .tab-group-edit, .tab-group-close')) return
      const groupId = header.id.replace(/^group-header-/, '')
      this.dragGroupId = groupId
      this.draggedElements = [header, ...[...this.tabContainer.children].filter(el =>
        el.classList.contains('tab') && this.tabGroupAssignments.get(el.id) === groupId)]
      this.primaryDragTarget = header
    } else {
      const tab = e.target.closest('.tab')
      if (!tab) return

      const split = this.getSplitForTab(tab.id)
      const picked = this.selectionToDrag(tab)
      if (picked) {
        this.draggedElements = picked
        this.dragSelection = true
      } else if (split) {
        const leftTab = document.getElementById(split.leftTabId)
        const rightTab = document.getElementById(split.rightTabId)
        this.draggedElements = [leftTab, rightTab].filter(Boolean)
      } else {
        this.draggedElements = [tab]
      }

      this.primaryDragTarget = tab
    }

    this.dragStartX = e.clientX
    this.dragStartY = e.clientY
    this.isDragging = false
    this.isOutsideContainer = false

    this.onPointerMove = this.handlePointerMove.bind(this)
    this.onPointerUp = this.handlePointerUp.bind(this)

    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onPointerUp) // Catch system interruptions
  }

  handlePointerMove (e) {
    if (!this.draggedElements || this.draggedElements.length === 0) return

    const isVert = this.isVertical
    const dx = e.clientX - this.dragStartX
    const dy = e.clientY - this.dragStartY

    if (!this.isDragging && Math.hypot(dx, dy) > 3) {
      this.isDragging = true
      this.destroyHoverCard()

      // Collect bounding rects
      const rects = this.draggedElements.map(el => el.getBoundingClientRect())

      // Calculate total width and height dynamically based on layout mode
      let totalWidth = 0
      let totalHeight = 0

      if (this.dragGroupId) {
        // The whole block, gaps between its tabs included, so the strip
        // keeps its shape while the group is lifted out. Tabs of a folded
        // group take no room.
        const shown = rects.filter(r => r.width > 0 && r.height > 0)
        const first = shown[0] || rects[0]
        const last = shown[shown.length - 1] || rects[0]
        totalWidth = isVert ? Math.max(...shown.map(r => r.width)) : last.right - first.left
        totalHeight = isVert ? last.bottom - first.top : Math.max(...shown.map(r => r.height))
      } else if (isVert) {
        // Vertical mode: stack heights, use max width
        totalWidth = Math.max(...rects.map(r => r.width))
        totalHeight = rects.reduce((sum, r) => sum + r.height, 0)
      } else {
        // Horizontal mode: stack widths, use max height
        totalWidth = rects.reduce((sum, r) => sum + r.width, 0)
        totalHeight = Math.max(...rects.map(r => r.height))
      }

      // Measured from where the button went down, not from here: the drag
      // only starts 3px later, and using this point made the tab jump by
      // that much instead of staying under the same spot of the pointer.
      this.dragOffsetLeft = this.dragStartX - rects[0].left
      this.dragOffsetTop = this.dragStartY - rects[0].top
      // Picked tabs travel as one block in strip order, however far apart they
      // were, with the tab in the hand staying under the pointer.
      let stacked = null
      let lead = 0
      this.dragPreviewShift = { x: 0, y: 0 }
      if (this.dragSelection) {
        let along = 0
        stacked = rects.map(r => {
          const at = along
          along += isVert ? r.height : r.width
          return at
        })
        lead = Math.max(0, this.draggedElements.indexOf(this.primaryDragTarget))
        this.dragOffsetLeft = this.dragStartX - rects[lead].left + (isVert ? 0 : stacked[lead])
        this.dragOffsetTop = this.dragStartY - rects[lead].top + (isVert ? stacked[lead] : 0)
        this.dragPreviewShift = isVert ? { x: 0, y: stacked[lead] } : { x: stacked[lead], y: 0 }
      }

      this.placeholder = document.createElement('div')
      this.placeholder.className = 'tab-placeholder'
      this.placeholder.style.width = `${totalWidth}px`
      this.placeholder.style.height = `${totalHeight}px`

      this.draggedElements[0].parentNode.insertBefore(this.placeholder, this.draggedElements[0])

      if (this.webviewContainer) {
        this.webviewContainer.style.pointerEvents = 'none'
      }

      this.isMovingDOM = true
      this.draggedElements.forEach(el => document.body.appendChild(el))
      this.isMovingDOM = false

      try { this.primaryDragTarget.setPointerCapture(e.pointerId) } catch (err) {}

      // Apply drag styles to all involved elements and capture BOTH offsets
      this.draggedElements.forEach((el, index) => {
        el.classList.add('dragging')
        el.style.setProperty('position', 'fixed', 'important')
        el.style.zIndex = '9999'
        el.style.width = `${rects[index].width}px`
        el.style.height = `${rects[index].height}px`

        if (stacked) {
          el.dataset.dragOffsetX = isVert ? 0 : stacked[index]
          el.dataset.dragOffsetY = isVert ? stacked[index] : 0
        } else {
          el.dataset.dragOffsetX = index === 0 ? 0 : (rects[index].left - rects[0].left)
          el.dataset.dragOffsetY = index === 0 ? 0 : (rects[index].top - rects[0].top)
        }
      })

      this.dragTotalWidth = totalWidth
      this.dragTotalHeight = totalHeight
      // A group goes by the header in the hand. The middle of the whole block
      // sits far below it, so a group had to be pulled well past another
      // before it would move above it.
      this.dragLeadSize = this.dragGroupId ? (isVert ? rects[0].height : rects[0].width) : null
      // A group only moves within the strip, so it never needs the window
      // that carries a tab past the edge.
      if (!this.dragGroupId) this.startDragPreview(rects[lead])
    }

    if (this.isDragging) {
      if (this.dragGroupId) {
        this.isOutsideContainer = false
      } else if (isVert) {
        // Out means past the side of the strip, not 40px from where the drag
        // began. In an expanded strip, a tab dragged up or down with the
        // pointer drifting sideways kept counting as torn off, so the drop
        // point stopped following it and the tab landed somewhere else.
        const strip = this.tabContainer.getBoundingClientRect()
        this.isOutsideContainer = e.clientX < strip.left - 40 || e.clientX > strip.right + 40
      } else {
        this.isOutsideContainer = Math.abs(dy) > 30
      }

      const floatLeft = e.clientX - this.dragOffsetLeft
      const floatTop = e.clientY - this.dragOffsetTop

      if (this.isOutsideContainer) {
        this.draggedElements.forEach(el => {
          const offsetX = parseFloat(el.dataset.dragOffsetX || 0)
          const offsetY = parseFloat(el.dataset.dragOffsetY || 0)
          el.style.left = `${floatLeft + offsetX}px`
          el.style.top = `${floatTop + offsetY}px`
        })
        if (this.placeholder) this.placeholder.style.display = 'none'
        this.moveDragPreview(e)
      } else {
        this.hideDragPreview()
        const placeholderRect = this.placeholder.getBoundingClientRect()

        this.draggedElements.forEach(el => {
          const offsetX = parseFloat(el.dataset.dragOffsetX || 0)
          const offsetY = parseFloat(el.dataset.dragOffsetY || 0)
          if (isVert) {
            el.style.left = `${placeholderRect.left + offsetX}px`
            el.style.top = `${floatTop + offsetY}px`
          } else {
            el.style.top = `${placeholderRect.top + offsetY}px`
            el.style.left = `${floatLeft + offsetX}px`
          }
        })

        if (this.placeholder) this.placeholder.style.display = ''

        const draggedCenterRelative = isVert
          ? (floatTop + (this.dragLeadSize ?? this.dragTotalHeight) / 2)
          : (floatLeft + (this.dragLeadSize ?? this.dragTotalWidth) / 2)

        const logicalTargets = this.dragGroupId ? this.groupDropTargets() : this.tabDropTargets()

        let insertBeforeTab = null

        for (const target of logicalTargets) {
          const tabCenterRelative = isVert
            ? (target.rect.top + target.rect.height / 2)
            : (target.rect.left + target.rect.width / 2)

          if (draggedCenterRelative < tabCenterRelative) {
            insertBeforeTab = target.elementToInsertBefore
            break
          }
        }

        const targetNode = insertBeforeTab || this.tabContainer.querySelector('#add-tab')
        if (this.placeholder.nextElementSibling !== targetNode) {
          this.animateTabReorder()
          this.tabContainer.insertBefore(this.placeholder, targetNode)
        }
      }
    }
  }

  handlePointerUp (e) {
    if (e.type === 'pointercancel' && this.isMovingDOM) return

    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onPointerUp)

    // Re-enable webview mouse events!
    if (this.webviewContainer) {
      this.webviewContainer.style.pointerEvents = ''
    }
    this.endDragPreview()

    if (!this.isDragging || !this.draggedElements) {
      if (this.primaryDragTarget) {
        try { this.primaryDragTarget.releasePointerCapture(e.pointerId) } catch (err) {}
      }
      this.draggedElements = null
      this.primaryDragTarget = null
      return
    }

    try { this.primaryDragTarget.releasePointerCapture(e.pointerId) } catch (err) {}
    this.isDragging = false
    this.dragEndedAt = Date.now()
    const selection = this.dragSelection
    this.dragSelection = false

    const idsToMove = this.draggedElements.map(el => el.id)

    if (this.isOutsideContainer && idsToMove.length === 1 && this.tabs.length === 1) {
      // The last tab can only join another window; anywhere else it snaps back.
      this.windowAt(e.screenX, e.screenY).then(targetId => {
        if (targetId === null) return this.settleDrag()
        this.discardDraggedElements()
        this.moveLastTabToWindow(idsToMove[0], targetId, e.screenX, e.screenY)
      })
      return
    }

    if (this.isOutsideContainer && this.tabs.length > this.draggedElements.length) {
      this.discardDraggedElements()
      if (selection) {
        this.moveTabsOut(idsToMove, e.screenX, e.screenY)
      } else if (idsToMove.length === 1) {
        this.moveTabOut(idsToMove[0], e.screenX, e.screenY)
      } else if (idsToMove.length === 2) {
        this.moveSplitGroupToNewWindow(idsToMove)
      }
      return
    }

    this.settleDrag()
  }

  discardDraggedElements () {
    this.draggedElements.forEach(el => {
      el.classList.remove('dragging')
      el.remove()
    })
    if (this.placeholder && this.placeholder.parentNode) {
      this.placeholder.remove()
    }
    this.placeholder = null
    this.draggedElements = null
    this.primaryDragTarget = null
    this.dragGroupId = null
    this.isOutsideContainer = false
  }

  // Slides the dragged tabs back into the strip at the placeholder.
  settleDrag () {
    if (this.placeholder) this.placeholder.style.display = ''
    const placeholderRect = this.placeholder ? this.placeholder.getBoundingClientRect() : { left: 0, top: 0 }

    this.draggedElements.forEach(el => {
      el.classList.remove('dragging')
      el.style.transition = 'all 0.2s cubic-bezier(0.25, 0.8, 0.25, 1)'
      const offsetX = parseFloat(el.dataset.dragOffsetX || 0)
      const offsetY = parseFloat(el.dataset.dragOffsetY || 0)

      if (this.placeholder) {
        el.style.left = `${placeholderRect.left + offsetX}px`
        el.style.top = `${placeholderRect.top + offsetY}px`
      }
    })

    const elementsToCleanup = this.draggedElements
    const draggedGroupId = this.dragGroupId
    this.draggedElements = null
    this.primaryDragTarget = null
    this.dragGroupId = null

    setTimeout(() => {
      // What a tab was dropped between decides its group: under a header or
      // between a group's tabs joins it, anywhere else leaves it.
      const describe = (el) => {
        if (!el) return null
        if (el.classList.contains('tab-group-header')) return { type: 'header', groupId: el.id.replace(/^group-header-/, '') }
        if (el.classList.contains('tab')) return { type: 'tab', groupId: this.tabGroupAssignments.get(el.id) || null }
        return null
      }
      const prev = describe(this.placeholder?.previousElementSibling)
      const next = describe(this.placeholder?.nextElementSibling)

      elementsToCleanup.forEach(el => {
        el.style.position = ''
        el.style.left = ''
        el.style.top = ''
        el.style.width = ''
        el.style.height = ''
        el.style.transition = ''
        el.style.zIndex = ''
        delete el.dataset.dragOffsetX
        delete el.dataset.dragOffsetY

        if (this.placeholder && this.placeholder.parentNode) {
          this.tabContainer.insertBefore(el, this.placeholder)
        } else {
          this.tabContainer.appendChild(el)
        }
      })

      if (this.placeholder) {
        this.placeholder.remove()
        this.placeholder = null
      }

      if (!draggedGroupId && globalThis.TabGroupLayout) {
        for (const el of elementsToCleanup) {
          if (!el.classList.contains('tab')) continue
          const from = this.tabGroupAssignments.get(el.id) || null
          const to = globalThis.TabGroupLayout.groupForDrop(prev, next, from)
          if (to === from) continue
          if (to) this.addTabToGroup(el.id, to)
          else this.removeTabFromGroup(el.id)
        }
      }

      this.normalizeGroupLayout()
      this.saveTabsState()
      this.refreshGroupStyles()
    }, 200)
  }

  // Split View Divider Drag Handlers

  handleDividerPointerDown (e) {
    e.preventDefault()

    this.activeDividerSplit = this.getSplitForTab(this.activeTabId)
    if (!this.activeDividerSplit) return

    this.isDraggingDivider = true

    if (this.webviewContainer) {
      this.webviewContainer.style.pointerEvents = 'none'
    }

    const divider = document.getElementById('split-view-divider')
    if (divider) divider.classList.add('dragging')

    this.onDividerMove = this.handleDividerPointerMove.bind(this)
    this.onDividerUp = this.handleDividerPointerUp.bind(this)

    window.addEventListener('pointermove', this.onDividerMove)
    window.addEventListener('pointerup', this.onDividerUp)
  }

  handleDividerPointerMove (e) {
    if (!this.isDraggingDivider || !this.activeDividerSplit) return

    const containerRect = this.webviewContainer.getBoundingClientRect()

    let newRatio = ((e.clientX - containerRect.left) / containerRect.width) * 100

    newRatio = Math.max(10, Math.min(newRatio, 90))

    // Update the state
    this.activeDividerSplit.splitRatio = newRatio

    const leftWv = this.webviews.get(this.activeDividerSplit.leftTabId)
    const rightWv = this.webviews.get(this.activeDividerSplit.rightTabId)

    if (leftWv && rightWv) {
      leftWv.style.flex = `0 0 ${newRatio}%`
      rightWv.style.flex = `0 0 ${100 - newRatio}%`
    }
  }

  handleDividerPointerUp (e) {
    if (!this.isDraggingDivider) return
    this.isDraggingDivider = false

    const divider = document.getElementById('split-view-divider')
    if (divider) divider.classList.remove('dragging')

    if (this.webviewContainer) {
      this.webviewContainer.style.pointerEvents = ''
    }

    window.removeEventListener('pointermove', this.onDividerMove)
    window.removeEventListener('pointerup', this.onDividerUp)

    this.saveTabsState()
  }

  // --- P2P Protocol Helpers ---

  _getProtocol (url) {
    if (url.startsWith('ipfs://') || url.startsWith('ipns://')) {
      return 'ipfs'
    }
    if (url.startsWith('hyper://')) {
      return 'hyper'
    }
    if (url.startsWith('hs://')) {
      return 'hs'
    }
    if (url.startsWith('web3://')) {
      return 'web3'
    }
    if (url.startsWith('bt://') || url.startsWith('bittorrent://') || url.startsWith('magnet:') || url.startsWith('webtorrent:')) {
      return 'bt'
    }
    if (url.startsWith('peersky://') || url.startsWith('browser://')) {
      return 'peersky'
    }
    return 'http'
  }

  _updateP2PIndicator (tabId) {
    const tab = this.tabs.find(t => t.id === tabId)
    const tabElement = document.getElementById(tabId)
    if (!tab || !tabElement) return

    let indicator = tabElement.querySelector('.p2p-indicator')
    const protocol = this._getProtocol(tab.url)

    if (['ipfs', 'hyper', 'web3', 'bt', 'hs'].includes(protocol)) {
      if (!indicator) {
        indicator = document.createElement('img')
        indicator.className = 'p2p-indicator'
        indicator.src = 'peersky://static/assets/svg/diamond-fill.svg'
        indicator.style.width = '8px'
        indicator.style.height = '8px'
        indicator.style.marginLeft = '4px'

        const favicon = tabElement.querySelector('.tab-favicon')
        if (favicon) {
          favicon.insertAdjacentElement('afterend', indicator)
        } else {
          tabElement.prepend(indicator)
        }
      }

      let filterColor
      switch (protocol) {
        case 'bt':
          // Light green filter
          filterColor = 'brightness(0) saturate(100%) invert(71%) sepia(48%) saturate(651%) hue-rotate(74deg) brightness(105%) contrast(92%)'
          break
        case 'hyper':
          // Light violet filter
          filterColor = 'brightness(0) saturate(100%) invert(81%) sepia(36%) saturate(1211%) hue-rotate(266deg) brightness(95%) contrast(98%)'
          break
        case 'ipfs':
          // Cyan filter
          filterColor = 'brightness(0) saturate(100%) invert(70%) sepia(98%) saturate(1780%) hue-rotate(154deg) brightness(101%) contrast(101%)'
          break
        case 'hs':
          filterColor = 'brightness(0) saturate(100%) invert(81%) sepia(36%) saturate(1211%) hue-rotate(266deg) brightness(95%) contrast(98%)'
          break
        case 'ipns':
          // Gray filter
          filterColor = 'brightness(0) saturate(100%) invert(50%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(95%) contrast(95%)'
          break
        default:
          filterColor = 'brightness(0) saturate(100%) invert(50%)'
      }

      indicator.style.filter = filterColor
      indicator.title = `This tab is using the ${protocol} protocol.`
      indicator.style.display = 'inline-block'
    } else {
      if (indicator) {
        indicator.remove()
      }
    }
  }
}

customElements.define('tab-bar', TabBar)
