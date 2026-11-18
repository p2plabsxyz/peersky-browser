import {
  handleURL,
  replaceErrorDocumentScript,
  failedAddressOf,
  setErrorPageKey,
  errorPageKeyOf
} from './utils.js'

const chromiumNetErrors = require('chromium-net-errors')

const { ipcRenderer } = require('electron')

// The key that marks this browser's own error pages (see failedAddressOf).
setErrorPageKey(ipcRenderer.sendSync('error-page-key'))

const DEFAULT_PAGE = 'peersky://home'
const isHomePage = (url) => url === 'peersky://home' || url === 'peersky://home/'
// The address bar shows the address that failed over its error page, as in
// Chrome, where it showed peersky://error.html/?code=...
const shownAddress = (url) => failedAddressOf(url) || url
let webviewContainer = null // Will be set dynamically for tabs
let tabBar // Holds current tab bar component
let sidePanelEl = null
let sidePanelWebview = null
const nav = document.querySelector('#navbox')
const findMenu = document.querySelector('#find')
const pageTitle = document.querySelector('title')
const isIncognitoWindow = new URLSearchParams(window.location.search).get('incognito') === '1'
const windowTitle = isIncognitoWindow ? 'Peersky Incognito' : 'Peersky Browser'

function ensureSidePanel () {
  if (sidePanelEl) return sidePanelEl

  sidePanelEl = document.createElement('aside')
  sidePanelEl.id = 'extension-side-panel'
  sidePanelEl.className = 'extension-side-panel'
  sidePanelEl.innerHTML = `
    <div class="extension-side-panel-header">
      <span class="extension-side-panel-title"></span>
      <button type="button" class="extension-side-panel-close" aria-label="Close side panel">×</button>
    </div>
    <div class="extension-side-panel-body"></div>
  `
  sidePanelEl.querySelector('.extension-side-panel-close').addEventListener('click', () => {
    closeExtensionSidePanel({ notify: true })
  })
  document.body.appendChild(sidePanelEl)
  return sidePanelEl
}

function reportSidePanelGuest () {
  if (!sidePanelWebview) return
  try {
    const id = sidePanelWebview.getWebContentsId?.()
    if (typeof id === 'number') {
      ipcRenderer.send('extensions-side-panel-webview', id)
    }
  } catch (_) {}
}

function openExtensionSidePanel ({ url, title, width }) {
  if (!url) return
  const panel = ensureSidePanel()
  const body = panel.querySelector('.extension-side-panel-body')
  const titleEl = panel.querySelector('.extension-side-panel-title')
  if (titleEl) titleEl.textContent = title || ''

  const panelWidth = typeof width === 'number' && width > 0 ? width : 380
  document.documentElement.style.setProperty('--extension-side-panel-width', `${panelWidth}px`)

  if (!sidePanelWebview) {
    sidePanelWebview = document.createElement('webview')
    sidePanelWebview.className = 'extension-side-panel-webview'
    // Media waits for a click here too, as in tabs.
    sidePanelWebview.setAttribute('webpreferences', 'contextIsolation=yes,nativeWindowOpen=yes,sandbox=yes,autoplayPolicy=document-user-activation-required')
    sidePanelWebview.setAttribute('allowpopups', '')
    sidePanelWebview.addEventListener('did-attach', reportSidePanelGuest)
    sidePanelWebview.addEventListener('dom-ready', reportSidePanelGuest)
    body.appendChild(sidePanelWebview)
  }

  const current = sidePanelWebview.getAttribute('src')
  if (current !== url) {
    sidePanelWebview.setAttribute('src', url)
  } else {
    // Already loaded; still exclude from ECE in case attach raced ahead of open intent.
    reportSidePanelGuest()
  }

  panel.classList.add('open')
  document.body.classList.add('extension-side-panel-open')
}

function closeExtensionSidePanel ({ notify = false } = {}) {
  if (sidePanelEl) sidePanelEl.classList.remove('open')
  document.body.classList.remove('extension-side-panel-open')
  document.documentElement.style.removeProperty('--extension-side-panel-width')

  // Tear down the guest so the extension page cannot keep running (timers,
  // network, etc.) after the panel is hidden. Next open recreates it lazily.
  if (sidePanelWebview) {
    try {
      sidePanelWebview.removeAttribute('src')
    } catch (_) {}
    try {
      sidePanelWebview.remove()
    } catch (_) {}
    sidePanelWebview = null
  }
  const body = sidePanelEl?.querySelector('.extension-side-panel-body')
  if (body) body.replaceChildren()

  if (notify) {
    try { ipcRenderer.send('extensions-side-panel-closed') } catch (_) {}
  }
}

// Listen for IPC messages from main process to add tabs
// A link the OS handed to the app can arrive before the tab bar exists; it
// waits here until the tab bar is connected instead of being dropped.
const tabsPendingFromMain = []
ipcRenderer.on('add-tab-from-main', (event, url) => {
  if (tabBar && typeof tabBar.addTab === 'function') {
    tabBar.addTab(url)
  } else {
    tabsPendingFromMain.push(url)
  }
})

// Tabs sent from another device, such as a phone, which open asleep.
const sleepingTabsPendingFromMain = []
ipcRenderer.on('add-tabs-from-main', (event, batch) => {
  if (!batch || !Array.isArray(batch.tabs)) return
  if (tabBar && typeof tabBar.addSleepingTabs === 'function') {
    tabBar.addSleepingTabs(batch.tabs, { group: batch.group })
  } else {
    sleepingTabsPendingFromMain.push(batch)
  }
})

// A tab dragged here from another window.
ipcRenderer.on('add-tab-at-point', (event, tab) => {
  tabBar?.insertTabAtPoint?.(tab)
})

// Several picked tabs dragged here together.
ipcRenderer.on('add-tabs-at-point', (event, batch) => {
  tabBar?.insertTabsAtPoint?.(batch)
})

// Get initial URL from search params
const searchParams = new URL(window.location.href).searchParams
const toNavigate = searchParams.has('url') ? searchParams.get('url') : DEFAULT_PAGE

async function updateBookmarkIcon (currentUrl) {
  if (!currentUrl) return
  try {
    const bookmarks = await ipcRenderer.invoke('get-bookmarks')
    const isBookmarked = bookmarks.some(
      (bookmark) => bookmark.url === currentUrl
    )
    nav?.setBookmarkState?.(isBookmarked)
  } catch (error) {
    console.error('Failed to update bookmark icon:', error)
  }
}

function setupWebviewErrorHandling (webview) {
  if (!webview || webview._errorHandlerInitialized) return
  webview._errorHandlerInitialized = true

  const isLocalUrl = (value) => {
    try {
      const { hostname } = new URL(value)
      if (!hostname) return false
      if (hostname === 'localhost' || hostname === '0.0.0.0') return true
      if (hostname.startsWith('127.')) return true
      if (hostname.startsWith('10.')) return true
      if (hostname.startsWith('192.168.')) return true
      if (hostname.startsWith('172.')) {
        const second = Number(hostname.split('.')[1])
        return Number.isFinite(second) && second >= 16 && second <= 31
      }
      return false
    } catch {
      return false
    }
  }

  const state = {
    isShowingError: false,
    lastFailedUrl: null,
    retryCounts: new Map()
  }

  const handleFailLoad = (event) => {
    const { errorCode, errorDescription, validatedURL, isMainFrame } = event

    if (!isMainFrame) return

    // Prevent error page loop
    if (validatedURL?.includes('error.html')) {
      state.isShowingError = false
      return
    }

    if (state.isShowingError && state.lastFailedUrl === validatedURL) return

    // ERR_ABORTED: navigation was cancelled, usually because another navigation
    // replaced it (redirect chains, OAuth). Not a terminal failure—do not show
    // an error page; the active navigation will emit its own result.
    if (errorCode === -3) {
      return
    }

    // Extension OAuth redirect host: Chrome resolves *.chromiumapp.org internally;
    // Electron performs a real DNS lookup → ERR_NAME_NOT_RESOLVED. Do not replace
    // the tab with peersky://error; return to the prior page (session is often already established).
    if (errorCode === -105 && validatedURL) {
      try {
        const { hostname } = new URL(validatedURL)
        if (hostname.endsWith('.chromiumapp.org')) {
          setTimeout(() => {
            try {
              if (typeof webview.canGoBack === 'function' && webview.canGoBack()) {
                webview.goBack()
              }
            } catch (_) { /* ignore */ }
          }, 0)
          return
        }
      } catch (_) { /* ignore invalid URL */ }
    }

    if (errorCode === -102 && validatedURL && isLocalUrl(validatedURL)) {
      const count = state.retryCounts.get(validatedURL) || 0
      if (count < 1) {
        state.retryCounts.set(validatedURL, count + 1)
        // Unless the tab has moved on. The failed entry keeps its address,
        // which src does not have when Back or Forward reached it.
        setTimeout(() => {
          try {
            if (webview.getURL() === validatedURL) {
              showInPlaceOfFailure(validatedURL)
            }
          } catch (e) {}
        }, 3000)
        return
      }
    }

    // Get Chromium error details
    const chromiumError = chromiumNetErrors.getErrorByCode(errorCode)
    showErrorPage({
      code: String(errorCode),
      name: chromiumError.name,
      msg: errorDescription,
      url: validatedURL
    })
  }

  function showErrorPage (errorInfo) {
    if (state.isShowingError) return

    state.isShowingError = true
    state.lastFailedUrl = errorInfo.url

    const params = new URLSearchParams({
      code: errorInfo.code,
      name: errorInfo.name,
      msg: errorInfo.msg,
      url: errorInfo.url,
      key: errorPageKeyOf() || ''
    })

    showInPlaceOfFailure(`peersky://error.html?${params}`)
    setTimeout(() => { state.isShowingError = false }, 1000)
  }

  // Loads target in the failed load's own history entry (see
  // replaceErrorDocumentScript), so Back from it goes where it did before the
  // failure and Forward still goes on. Only when the tab cannot be reached at
  // all is it loaded as a new page, as it always was.
  function showInPlaceOfFailure (target) {
    Promise.resolve()
      .then(() => webview.executeJavaScript(replaceErrorDocumentScript(target)))
      .catch(() => {
        try { webview.src = target } catch (e) {}
      })
  }

  const handleNavigate = (event) => {
    const url = event.url || ''
    if (!url.includes('error.html')) {
      state.isShowingError = false
      state.lastFailedUrl = null
      if (url) {
        state.retryCounts.delete(url)
      }
    }
  }

  const handleStartLoading = () => {
    const currentSrc = webview.src
    if (currentSrc && !currentSrc.includes('error.html') &&
        currentSrc !== state.lastFailedUrl) {
      state.isShowingError = false
    }
  }

  webview.addEventListener('did-fail-load', handleFailLoad)
  webview.addEventListener('did-navigate', handleNavigate)
  webview.addEventListener('did-start-loading', handleStartLoading)
}

document.addEventListener('DOMContentLoaded', async () => {
  // The opener passes the tab layout in the URL so the first paint is already
  // in the right mode instead of flashing horizontal chrome for the IPC round
  // trip. The async settings reads below stay authoritative.
  const startupParams = new URLSearchParams(window.location.search)
  if (isIncognitoWindow) {
    document.body.classList.add('incognito-window')
    document.title = windowTitle
  }
  const verticalFromParams = startupParams.get('verticalTabs') === '1'
  if (verticalFromParams) {
    document.body.classList.add('vertical-tabs-layout')
    if (startupParams.get('keepTabsExpanded') === '1') {
      document.body.classList.add('vertical-tabs-expanded')
    }
    document.querySelector('#titlebar')?.toggleDarwinCollapse?.(true)
  }

  // Initialize theme on page load
  try {
    const currentTheme = await ipcRenderer.invoke('settings-get', 'theme')
    if (currentTheme) {
      document.documentElement.setAttribute('data-theme', currentTheme)

      // Enable transitions after initial theme is loaded
      setTimeout(() => {
        const urlDisplay = document.querySelector('#url')
        if (urlDisplay) {
          urlDisplay.classList.remove('transition-disabled')
        }
      }, 100)
    }
  } catch (error) {
    console.error('Error loading theme:', error)
  }

  ipcRenderer.on('group-properties-updated', (_, groupId, properties) => {
    console.log('Received group properties update:', groupId, properties)
    if (tabBar && typeof tabBar.updateGroupPropertiesFromExternal === 'function') {
      tabBar.updateGroupPropertiesFromExternal(groupId, properties)
    }
  })

  ipcRenderer.on('check-has-tab', (event, tabId) => {
    let hasTab = false
    if (tabBar && typeof tabBar.hasTab === 'function') {
      hasTab = tabBar.hasTab(tabId)
    }
    event.returnValue = hasTab
  })

  // Listen for theme changes from main process
  ipcRenderer.on('theme-changed', (event, newTheme) => {
    document.documentElement.setAttribute('data-theme', newTheme)

    // Refresh tab bar styles if available
    if (tabBar && typeof tabBar.refreshGroupStyles === 'function') {
      tabBar.refreshGroupStyles()
    }

    // Notify other components
    window.dispatchEvent(new CustomEvent('theme-reload', {
      detail: { theme: newTheme }
    }))
  })

  const titleBar = document.querySelector('#titlebar')
  const verticalTabsEnabled = verticalFromParams || await ipcRenderer.invoke('settings-get', 'verticalTabs')
  if (verticalTabsEnabled) {
    const { default: VerticalTabs } = await import('./pages/vertical-tabs.js')
    tabBar = document.querySelector('#tabbar') || new VerticalTabs()
    const keepExpanded = startupParams.get('keepTabsExpanded') === '1' ||
      await ipcRenderer.invoke('settings-get', 'keepTabsExpanded')
    if (keepExpanded) {
      tabBar.updateKeepExpandedState(keepExpanded)
    }
    // IMPORTANT: append to body before creating / restoring tabs
    if (!tabBar.isConnected) {
      document.body.appendChild(tabBar)
    }
  } else {
    tabBar = document.querySelector('#tabbar') || new TabBar()
    if (titleBar && !tabBar.isConnected) {
      titleBar.connectTabBar(tabBar)
    } else if (!tabBar.isConnected) {
      document.body.appendChild(tabBar)
    }
  }

  // Create webview container AFTER tabBar is in DOM
  webviewContainer = document.createElement('div')
  webviewContainer.id = 'webview-container'
  webviewContainer.className = 'webview-container'
  document.body.appendChild(webviewContainer)

  // Mutation observer to catch webviews
  const webviewObserver = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        if (node.tagName === 'WEBVIEW') {
          setTimeout(() => setupWebviewErrorHandling(node), 0)
        }
      })
    })
  })

  webviewObserver.observe(webviewContainer, {
    childList: true,
    subtree: true
  })

  await tabBar.connectWebviewContainer(webviewContainer)
  while (tabsPendingFromMain.length) tabBar.addTab(tabsPendingFromMain.shift())
  while (sleepingTabsPendingFromMain.length) {
    const batch = sleepingTabsPendingFromMain.shift()
    tabBar.addSleepingTabs(batch.tabs, { group: batch.group })
  }

  // Setup error handling for all webviews
  tabBar.addEventListener('tab-created', (e) => {
    if (e.detail?.webview) {
      setupWebviewErrorHandling(e.detail.webview)
    }
  })

  if (tabBar.webviews?.size) {
    tabBar.webviews.forEach(wv => setupWebviewErrorHandling(wv))
  }

  ipcRenderer.on('remove-all-tempIcon', () => {
    const navBox = document.querySelector('nav-box')
    if (navBox && typeof navBox.removeAllTempIcon === 'function') {
      navBox.removeAllTempIcon()
    }
  })

  ipcRenderer.on('remove-tempIcon', (_event, extensionId) => {
    const navBox = document.querySelector('nav-box')
    if (navBox && typeof navBox.removeTempIconForExtension === 'function') {
      navBox.removeTempIconForExtension(extensionId)
    }
  })

  ipcRenderer.on('extensions-side-panel-open', (_event, payload) => {
    openExtensionSidePanel(payload || {})
  })

  ipcRenderer.on('extensions-side-panel-close', () => {
    // Main owns open-intent; don't echo closed or tab-scoped state is wiped on switch.
    closeExtensionSidePanel({ notify: false })
  })

  ipcRenderer.on('refresh-browser-actions', () => {
    const navBox = document.querySelector('nav-box')
    // Coalesced: a single change also arrives on 'browser-action-changed'.
    if (navBox && typeof navBox.scheduleBrowserActionsRender === 'function') {
      navBox.scheduleBrowserActionsRender()
    }
  })

  ipcRenderer.on('create-new-tab', async (_event, url) => {
    if (tabBar && typeof tabBar.addTab === 'function') {
      tabBar.addTab(url)
    } else {
      navigateTo(url)
    }
  })

  ipcRenderer.on('tab-stayed', (_, webContentsId) => {
    tabBar?.stayedOnPage?.(webContentsId)
  })

  // From the Tabs page: its page is asked first, as for any tab closed by hand.
  ipcRenderer.on('close-tab', (_, id) => {
    try {
      if (tabBar && typeof tabBar.askToCloseTab === 'function') {
        tabBar.askToCloseTab(id)
      }
    } catch (e) {
      console.error('Error closing tab via IPC:', e)
    }
  })

  ipcRenderer.on('activate-tab', (_, id) => {
    try {
      if (tabBar && typeof tabBar.selectTab === 'function') {
        tabBar.selectTab(id)
      }
    } catch (e) {
      console.error('Error activating tab via IPC:', e)
    }
  })
  ipcRenderer.on('group-action', (_, data) => {
    try {
      if (tabBar && typeof tabBar.handleGroupContextMenuAction === 'function') {
        const { action, groupId } = data || {}
        tabBar.handleGroupContextMenuAction(action, groupId)
      }
    } catch (e) {
      console.error('Error handling group action via IPC:', e)
    }
  })
  ipcRenderer.on('vertical-tabs-changed', async (_, enabled) => {
    const oldBar = tabBar

    // Only the strip changes shape here. The webviews stay exactly where they
    // are, because destroying them reloaded every open page.
    const carried = oldBar && oldBar.tabs?.length
      ? {
          state: oldBar.getTabsStateForSaving(),
          webviews: oldBar.webviews,
          zoomLevels: oldBar.zoomLevels,
          faviconsByTab: oldBar.faviconsByTab,
          activeTabId: oldBar.activeTabId,
          favicons: new Map(oldBar.tabs.map((t) => [t.id, document.getElementById(t.id)?.querySelector('.tab-favicon')?.style.backgroundImage]))
        }
      : null

    if (oldBar) {
      oldBar.removeEventListener('tab-selected', handleTabSelected)
      oldBar.removeEventListener('tab-navigated', handleTabNavigated)
      if (carried) oldBar.retire()
      oldBar.remove()
    }

    if (enabled) {
      const { default: VerticalTabs } = await import('./pages/vertical-tabs.js')
      tabBar = new VerticalTabs()
      const keepExpanded = await ipcRenderer.invoke('settings-get', 'keepTabsExpanded')
      if (keepExpanded) {
        tabBar.updateKeepExpandedState(true)
      }
      document.body.appendChild(tabBar)
    } else {
      if (process.platform === 'darwin' && titleBar && typeof titleBar.toggleDarwinCollapse === 'function') {
        titleBar.toggleDarwinCollapse(false)
      }
      tabBar = new TabBar()
      if (titleBar) {
        titleBar.connectTabBar(tabBar)
      } else {
        document.body.appendChild(tabBar)
      }
    }

    if (carried && carried.state) {
      tabBar.adoptTabs(carried, webviewContainer)
    } else {
      await tabBar.connectWebviewContainer(webviewContainer)
    }

    // RE-ATTACH event listeners for the new tab bar
    if (webviewContainer && nav && tabBar) {
      // Remove old event listeners first
      tabBar.removeEventListener('tab-selected', handleTabSelected)
      tabBar.removeEventListener('tab-navigated', handleTabNavigated)

      // Add fresh event listeners ( to prevent same url states in all tabs)
      tabBar.addEventListener('tab-selected', handleTabSelected)
      tabBar.addEventListener('tab-navigated', handleTabNavigated)
    }

    // Force update URL input field after restoration is complete
    setTimeout(() => {
      const activeTab = tabBar.getActiveTab()
      const urlInput = nav.querySelector('#url')
      if (activeTab && urlInput) {
        if (isHomePage(activeTab.url)) {
          urlInput.value = ''
        } else {
          urlInput.value = shownAddress(activeTab.url)
        }

        // Also update the nav display
        nav.setStyledUrl(isHomePage(activeTab.url) ? '' : shownAddress(activeTab.url), activeTab.url)
      }
    }, 300)

    // Force a layout update
    setTimeout(() => {
      if (tabBar.style) {
        tabBar.style.display = 'none'
        tabBar.offsetHeight // eslint-disable-line no-unused-expressions
        tabBar.style.display = ''
      }
    }, 100)
  })

  function updateOnboardingVisibility (url) {
    const isOb = !!(url && url.startsWith('peersky://onboarding'))
    if (nav) nav.style.display = isOb ? 'none' : ''
    if (tabBar) tabBar.style.display = isOb ? 'none' : ''
    document.body.classList.toggle('onboarding-active', isOb)
  }

  function handleTabSelected (e) {
    const { tabId, url } = e.detail

    updateOnboardingVisibility(url)

    // Hide peersky://home URL, show all others
    if (isHomePage(url)) {
      nav.setStyledUrl('', url)
    } else {
      nav.setStyledUrl(shownAddress(url), url)
    }

    const tab = tabBar.tabs.find(t => t.id === tabId)
    if (tab) {
      pageTitle.innerText = `${tab.title} - ${windowTitle}`
    }

    // Show stop or reload for the tab now in front. A tab that finished
    // loading behind another one left the stop button up after switching.
    try {
      nav.setLoading(Boolean(tabBar.getActiveWebview()?.isLoading()))
    } catch {
      nav.setLoading(false)
    }

    updateNavigationButtons(tabBar)

    // Update bookmark icon for the selected tab
    if (url) {
      updateBookmarkIcon(url)
    }
  }

  function handleTabNavigated (e) {
    const { tabId, url } = e.detail

    if (tabId === tabBar.activeTabId) {
      updateOnboardingVisibility(url)

      // Hide peersky://home URL, show all others
      if (isHomePage(url)) {
        nav.setStyledUrl('', url)
      } else {
        nav.setStyledUrl(shownAddress(url), url)
      }

      setTimeout(() => updateNavigationButtons(tabBar), 100)

      // Update bookmark icon when active tab navigates
      if (url) {
        updateBookmarkIcon(url)
      }
    }

    ipcRenderer.send('webview-did-navigate', url)
  }
  ipcRenderer.on('keep-tabs-expanded-changed', async (_, keepExpanded) => {
    const verticalTabsElement = document.querySelector('.tabbar.vertical-tabs')
    if (verticalTabsElement && typeof verticalTabsElement.updateKeepExpandedState === 'function') {
      verticalTabsElement.updateKeepExpandedState(keepExpanded)
    } else if (verticalTabsElement) {
      // Fallback for basic class toggle
      if (keepExpanded) {
        verticalTabsElement.classList.add('keep-expanded')
      } else {
        verticalTabsElement.classList.remove('keep-expanded')
      }
    }
  })

  ipcRenderer.on('hide-tab-components', () => {
    if (tabBar) {
      tabBar.style.display = 'none'
    }
  })

  ipcRenderer.on('load-tab-components', () => {
    if (tabBar) {
      tabBar.style.display = ''
    }
  })

  if (!verticalTabsEnabled && titleBar && tabBar.parentElement !== titleBar) {
    titleBar.connectTabBar(tabBar)
  }

  if (webviewContainer && nav && tabBar) {
    // Setup tab event handlers
    tabBar.addEventListener('tab-selected', handleTabSelected)
    tabBar.addEventListener('tab-navigated', handleTabNavigated)

    tabBar.addEventListener('tab-loading', (e) => {
      const { tabId, isLoading } = e.detail

      if (tabId === tabBar.activeTabId) {
        nav.setLoading(isLoading)

        if (!isLoading) {
          setTimeout(() => updateNavigationButtons(tabBar), 100)
        }
      }
    })

    // Add with other event listeners
    tabBar.addEventListener('navigation-state-changed', () => {
      updateNavigationButtons(tabBar)
    })

    tabBar.addEventListener('zoom-changed', (e) => nav?.setZoomIndicator(e.detail.percent, { zooming: e.detail.zooming }))
    tabBar.addEventListener('tab-selected', () => tabBar.emitZoomChanged())

    // Check if we need to navigate to a specific URL initially

    // Setup error handling
    tabBar.addEventListener('webview-created', (e) => {
      if (e.detail.webview) setupWebviewErrorHandling(e.detail.webview)
    })

    setTimeout(() => {
      tabBar.webviews?.forEach((webview) => setupWebviewErrorHandling(webview))
    }, 500)

    if (toNavigate !== DEFAULT_PAGE) {
      const firstTab = tabBar.tabs[0]
      if (firstTab) {
        tabBar.updateTab(firstTab.id, { url: toNavigate })
      }
    }

    // Update URL input with active tab's URL and bookmark icon
    const activeTab = tabBar.getActiveTab()
    if (activeTab && nav.querySelector('#url')) {
      // Hide peersky://home URL, show all others
      nav.querySelector('#url').value = isHomePage(activeTab.url) ? '' : shownAddress(activeTab.url)
      // Update bookmark icon for initial tab
      if (activeTab.url) {
        updateBookmarkIcon(activeTab.url)
      }
    }

    // Navigation Button Event Listeners
    nav.addEventListener('back', () => tabBar.goBackActiveTab())
    nav.addEventListener('forward', () => tabBar.goForwardActiveTab())
    nav.addEventListener('reload', () => tabBar.reloadActiveTab())
    nav.addEventListener('stop', () => tabBar.stopActiveTab())
    nav.addEventListener('home', async () => {
      await navigateTo('peersky://home')
      // Hide peersky://home URL in address bar
      nav.querySelector('#url').value = ''
    })

    nav.addEventListener('navigate', async ({ detail }) => {
      const { url } = detail
      await navigateTo(url)
      focusActivePage()
    })

    nav.addEventListener('new-window', () => {
      ipcRenderer.send('new-window')
    })
    nav.addEventListener('toggle-bookmark', async () => {
      const activeTab = tabBar.getActiveTab()
      if (!activeTab || !activeTab.url || activeTab.url.trim() === '') {
        console.error('No active tab or URL available, cannot toggle bookmark.')
        return
      }

      const url = activeTab.url
      const bookmarks = await ipcRenderer.invoke('get-bookmarks')
      const existingBookmark = bookmarks.find((b) => b.url === url)

      if (existingBookmark) {
        ipcRenderer.invoke('delete-bookmark', { url })
      } else {
        const title = activeTab.title || pageTitle.innerText
          .replace(` - ${windowTitle}`, '')
          .trim()

        const parsedUrl = new URL(url)
        const favicon = await getFavicon(parsedUrl, activeTab)
        ipcRenderer.send('add-bookmark', { url, title, favicon })
      }

      setTimeout(() => updateBookmarkIcon(url), 100)
    })

    async function getFavicon (parsedUrl, activeTab) {
      const defaultFavicon = 'peersky://static/assets/svg/globe.svg'

      if (parsedUrl.protocol === 'peersky:') {
        return 'peersky://static/assets/favicon.ico'
      }

      // Try to get favicon from the active tab's webview
      const activeWebview = tabBar.getActiveWebview()
      if (activeWebview) {
        try {
          const faviconFromWebview = await activeWebview.executeJavaScript(`
            (() => {
              const iconLink = document.querySelector(
                'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]'
              );
              return iconLink ? iconLink.href : null;
            })()
          `)

          if (faviconFromWebview) {
            try {
              const iconUrl = new URL(faviconFromWebview, parsedUrl.origin).href
              console.log('Using favicon from webview:', iconUrl)
              const response = await fetch(iconUrl)

              if (
                response.ok &&
                response.headers.get('content-type')?.startsWith('image')
              ) {
                return iconUrl
              }
            } catch (error) {
              console.warn('Error fetching favicon from webview:', error)
            }
          }
        } catch (error) {
          console.warn('Error executing script in webview for favicon:', error)
        }
      }

      // Fallback to standard favicon.ico
      try {
        const fallbackUrl = new URL('/favicon.ico', parsedUrl.origin).href
        const response = await fetch(fallbackUrl)

        if (
          response.ok &&
          response.headers.get('content-type')?.startsWith('image')
        ) {
          return fallbackUrl
        }
      } catch (error) {
        console.warn('Error fetching fallback favicon:', error)
      }

      return defaultFavicon
    }

    // Handle webview loading events to toggle refresh/stop button
    if (webviewContainer.webviewElement) {
      // The page itself, not each iframe or pushState, starts the spinner.
      webviewContainer.webviewElement.addEventListener(
        'did-start-navigation',
        (e) => {
          if (e.isMainFrame && !e.isInPlace) nav.setLoading(true)
        }
      )

      webviewContainer.webviewElement.addEventListener(
        'did-stop-loading',
        () => {
          nav.setLoading(false)
          updateNavigationButtons()
        }
      )

      webviewContainer.webviewElement.addEventListener('did-fail-load', () => {
        nav.setLoading(false)
        updateNavigationButtons()
        const activeTab = tabBar.getActiveTab()
        if (activeTab && activeTab.url) {
          updateBookmarkIcon(activeTab.url)
        }
      })

      webviewContainer.webviewElement.addEventListener('did-navigate', () => {
        updateNavigationButtons()
      })
    } else {
      console.error('webviewElement not found in webviewContainer')
    }

    // Update URL display and send navigation event
    webviewContainer.addEventListener('did-navigate', (e) => {
      if (nav) {
        // Hide peersky://home URL, show all others
        if (isHomePage(e.detail.url)) {
          nav.setStyledUrl('', e.detail.url)
        } else {
          nav.setStyledUrl(e.detail.url)
        }
      }
      ipcRenderer.send('webview-did-navigate', e.detail.url)
      updateBookmarkIcon(e.detail.url)
    })

    // Find Menu Event Listeners
    findMenu.addEventListener('next', ({ detail }) => {
      const webview = tabBar.getActiveWebview()
      if (webview) {
        webview.executeJavaScript(
          `window.find(${JSON.stringify(String(detail.value))}, ${!!detail.findNext})`
        )
      }
    })

    findMenu.addEventListener('previous', ({ detail }) => {
      const webview = tabBar.getActiveWebview()
      if (webview) {
        webview.executeJavaScript(
          `window.find(${JSON.stringify(String(detail.value))}, ${!!detail.findNext}, true)`
        )
      }
    })

    findMenu.addEventListener('hide', ({ detail }) => {
      if (detail?.restoreFocus === false) return
      const webview = tabBar.getActiveWebview()
      if (webview) {
        webview.focus()
      }
    })

    document.addEventListener('keydown', (e) => {
      if (e.key === 't' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        try {
          if (tabBar && typeof tabBar.addTab === 'function') {
            tabBar.addTab()
          }
        } catch (error) {
          console.error('Error adding tab:', error)
        }
      }
    })

    // Initial update of navigation buttons
    updateNavigationButtons(tabBar)
  }
})

async function navigateTo (url) {
  try {
    // Process URL through handleURL to ensure proper formatting
    const processedURL = await handleURL(url)

    // Check if we have tab functionality
    const tabBar = document.querySelector('#tabbar')
    if (tabBar && typeof tabBar.navigateActiveTab === 'function') {
      // Use tab-based navigation
      tabBar.navigateActiveTab(processedURL)
    } else if (webviewContainer && typeof webviewContainer.loadURL === 'function') {
      // Fallback to direct webview navigation
      webviewContainer.loadURL(processedURL)
    } else {
      console.error('No navigation method available')
    }
  } catch (error) {
    console.error('Error processing URL:', error)
    // Final fallback
    const tabBar = document.querySelector('#tabbar')
    if (tabBar && typeof tabBar.navigateActiveTab === 'function') {
      tabBar.navigateActiveTab(url)
    } else if (webviewContainer && typeof webviewContainer.loadURL === 'function') {
      webviewContainer.loadURL(url)
    }
  }
}

// Once an address is entered, the page has the keys, as in Chrome: Space, the
// arrow keys and the page's own shortcuts stayed in the address bar.
function focusActivePage () {
  const webview = tabBar?.getActiveWebview?.()
  if (!webview) return
  document.querySelector('#url')?.blur()
  webview.focus()
}

function updateNavigationButtons (currentTabBar) {
  if (!nav) return

  const bar = currentTabBar || tabBar || document.querySelector('#tabbar') || document.querySelector('vertical-tabs')
  if (!bar) return

  try {
    const webview = bar.getActiveWebview()
    const tab = (typeof bar.getActiveTab === 'function') ? bar.getActiveTab() : null

    if (webview) {
      let canGoBack = webview.canGoBack()
      let canGoForward = webview.canGoForward()

      // Fallback to saved navigation completely overriding native history
      if (tab && tab.savedNavigation && tab.savedNavigation.entries && tab.savedNavigation.entries.length > 0) {
        canGoBack = tab.savedNavigation.activeIndex > 0
        canGoForward = tab.savedNavigation.activeIndex < tab.savedNavigation.entries.length - 1
      }

      nav.setNavigationButtons(canGoBack, canGoForward)
    } else {
      nav.setNavigationButtons(false, false)
    }
  } catch (error) {
    console.error('Error updating navigation buttons:', error)
    nav.setNavigationButtons(false, false)
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'f' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    try {
      if (findMenu && typeof findMenu.toggle === 'function') {
        findMenu.toggle()
      }
    } catch (error) {
      console.error('Error toggling find menu:', error)
    }
  }
})
