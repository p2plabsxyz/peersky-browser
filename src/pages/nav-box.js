// Direct IPC access for nav-box (browser chrome with nodeIntegration: true)
// Use scoped import to avoid collision with titlebar.js
const navBoxIPC = (() => {
  const { ipcRenderer } = require('electron')
  return ipcRenderer
})()

// webUtils for getting file paths from dropped files (Electron 25+)
const { webUtils } = require('electron')

// The built-in engines by name. Their setting keys, like duckduckgo_noai, are
// not for reading: the search box said "Search with Duckduckgo_noai".
const SEARCH_ENGINE_NAMES = {
  duckduckgo_noai: 'DuckDuckGo',
  duckduckgo: 'DuckDuckGo',
  brave: 'Brave Search',
  ecosia: 'Ecosia',
  kagi: 'Kagi',
  startpage: 'Startpage'
}

// Window in which repeated "the browser actions changed" signals collapse into
// one toolbar render.
const BROWSER_ACTIONS_RENDER_COALESCE_MS = 16

// Text pasted or dropped into the address bar loses any javascript: at its
// start, as in Chrome, so a link copied from somewhere cannot run code in the
// open page. Typed by hand, javascript: still runs. Spaces and control
// characters before or between them go too.
function stripJavascriptSchemes (text) {
  const prefix = 'javascript:'
  let i = 0
  let found = false
  while (i < text.length) {
    if (text.charCodeAt(i) < 0x20 || /\s/.test(text[i])) {
      i++
    } else if (text.slice(i, i + prefix.length).toLowerCase() === prefix) {
      found = true
      i += prefix.length
    } else {
      break
    }
  }
  return found ? text.slice(i) : text
}

class NavBox extends HTMLElement {
  constructor () {
    super()
    this.isLoading = false
    this._qrPopup = null
    this._qrButton = null
    this._outsideClickListener = null
    this._resizeListener = null
    this._extensionsPopup = null
    this._downloadsPopup = null
    this._siteInfoPopup = null
    this._pageUrl = ''

    // Autocomplete state
    this._autocompleteDebounceTimer = null
    this._autocompleteSelectedIndex = -1
    this._autocompleteResults = []
    // The query the current results answer, so a stale list is not reopened for
    // a different address, and the pointer position when the list opened, so a
    // list appearing under a resting cursor does not select under it.
    this._autocompleteQuery = ''
    this._autocompleteOpenedAt = null
    this._autocompleteEpoch = 0
    this._isAutocompleteVisible = false

    this.buildNavBox()
    this.attachEvents()
    this.updateSearchPlaceholder()
    this.attachThemeListener()
    this.attachExtensionListeners()
    this.attachAutocompleteListeners()
    this.initializeExtensionsPopup()
    this.initializeDownloadsPopup()
    this.initializeSiteInfoPopup()
  }

  connectedCallback () {
    // Ensure placeholder updates when element is attached to DOM
    this.updateSearchPlaceholder()
  }

  // peersky://home hides its own address so the search placeholder shows through,
  // so the address to display and the page that is actually loaded are not always
  // the same string. The shield has to describe the page, never the empty field.
  setStyledUrl (url, pageUrl = url) {
    const urlInput = this.querySelector('#url')
    if (!urlInput) return

    this._pageUrl = pageUrl || ''
    urlInput.value = this._formatUrlForDisplay(url || '')
    this._updateSiteInfoButton(this._resolvePageUrl() || this._pageUrl)

    if (this._siteInfoPopup?.isVisible) {
      this._siteInfoPopup.refresh(this._resolvePageUrl() || this._pageUrl)
    }
  }

  _formatUrlForDisplay (url) {
    try {
      const parsed = new URL(url)
      const isHttp = parsed.protocol === 'https:' || parsed.protocol === 'http:'
      if (isHttp && parsed.pathname === '/') {
        return parsed.origin + parsed.search + parsed.hash
      }
    } catch {}
    return url
  }

  buildNavBox () {
    this.id = 'navbox'
    const buttons = [
      { id: 'back', svg: 'arrow-left.svg', position: 'start' },
      { id: 'forward', svg: 'arrow-right.svg', position: 'start' },
      { id: 'refresh', svg: 'reload.svg', position: 'start' },
      { id: 'home', svg: 'home.svg', position: 'start' },
      { id: 'bookmark', svg: 'bookmark.svg', position: 'start' },
      { id: 'extensions', svg: 'extensions.svg', position: 'end' },
      { id: 'downloads', svg: 'download.svg', position: 'end' },
      { id: 'settings', svg: 'settings.svg', position: 'end' }
    ]

    this.buttonElements = {}

    // Create buttons that should appear before the URL input
    buttons
      .filter((btn) => btn.position === 'start')
      .forEach((button) => {
        const btnElement = this.createButton(
          button.id,
          `peersky://static/assets/svg/${button.svg}`
        )
        this.appendChild(btnElement)
        this.buttonElements[button.id] = btnElement
      })

    const urlBarWrapper = document.createElement('div')
    urlBarWrapper.className = 'url-bar-wrapper'

    const siteInfoButton = this.createButton(
      'site-info',
      'peersky://static/assets/svg/shield-x.svg'
    )
    siteInfoButton.classList.add('inside-urlbar')
    siteInfoButton.title = 'Site information'
    siteInfoButton.setAttribute('aria-label', 'Site information')

    const urlInput = document.createElement('input')
    urlInput.type = 'text'
    urlInput.id = 'url'
    urlInput.setAttribute('autocomplete', 'off')
    this.updateSearchPlaceholder()

    const qrButton = this.createButton(
      'qr-code',
      'peersky://static/assets/svg/qr-code.svg'
    )
    qrButton.classList.add('inside-urlbar')

    // Create autocomplete dropdown
    const autocompleteDropdown = document.createElement('div')
    autocompleteDropdown.className = 'url-autocomplete-dropdown'
    autocompleteDropdown.id = 'url-autocomplete'

    const zoomIndicator = document.createElement('span')
    zoomIndicator.id = 'zoom-indicator'
    zoomIndicator.className = 'zoom-indicator'
    zoomIndicator.textContent = '100%'
    zoomIndicator.hidden = true

    urlBarWrapper.appendChild(siteInfoButton)
    urlBarWrapper.appendChild(urlInput)
    urlBarWrapper.appendChild(zoomIndicator)
    urlBarWrapper.appendChild(qrButton)
    urlBarWrapper.appendChild(autocompleteDropdown)
    this.appendChild(urlBarWrapper)

    this.buttonElements['site-info'] = siteInfoButton
    this.buttonElements['qr-code'] = qrButton

    // Create buttons that should appear after the URL input
    buttons
      .filter((btn) => btn.position === 'end')
      .forEach((button) => {
        const btnElement = this.createButton(
          button.id,
          `peersky://static/assets/svg/${button.svg}`
        )
        this.appendChild(btnElement)
        this.buttonElements[button.id] = btnElement

        // Add extension icons container after extensions button
        if (button.id === 'extensions') {
          this.createExtensionIconsContainer()
        }
      })
  }

  createButton (id, svgPath) {
    const button = document.createElement('button')
    button.className = 'nav-button'
    button.id = id

    // Create a container for the SVG to manage icons
    const svgContainer = document.createElement('div')
    svgContainer.className = 'svg-container'
    button.appendChild(svgContainer)

    this.loadSVG(svgContainer, svgPath)

    return button
  }

  createExtensionIconsContainer () {
    const container = document.createElement('div')
    container.className = 'extension-icons-container'
    container.id = 'extension-icons'
    this.appendChild(container)

    // Load browser actions immediately
    this.renderBrowserActions()
  }

  // HTML sanitization utilities for extension security
  escapeHtml (text) {
    if (!text || typeof text !== 'string') return ''
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }

  escapeHtmlAttribute (text) {
    if (!text || typeof text !== 'string') return ''
    return text
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }

  // Validate and sanitize extension icon URLs
  validateIconUrl (url) {
    if (!url || typeof url !== 'string') {
      return 'peersky://static/assets/svg/puzzle.svg' // Fallback icon
    }

    // Allow only safe schemes
    const allowedSchemes = ['peersky:', 'data:', 'blob:']
    const urlLower = url.toLowerCase()

    const isAllowed = allowedSchemes.some(scheme => urlLower.startsWith(scheme))

    if (!isAllowed) {
      console.warn(`[NavBox] Blocked unsafe icon URL: ${url}`)
      return 'peersky://static/assets/svg/puzzle.svg' // Fallback icon
    }

    return url
  }

  validateCssColor (color) {
    if (!color || typeof color !== 'string') return null
    const trimmed = color.trim()
    if (trimmed.length === 0 || trimmed.length > 64) return null
    try {
      if (typeof CSS !== 'undefined' && CSS.supports && CSS.supports('color', trimmed)) return trimmed
    } catch (_) { }
    return null
  }

  /**
   * Ask for a toolbar re-render.
   *
   * A single change reaches the window on two channels (browser-action-changed
   * and refresh-browser-actions), and each render rebuilds the toolbar DOM and
   * makes two IPC calls. Collapsing them means one render per change.
   */
  scheduleBrowserActionsRender () {
    if (this._browserActionsRenderTimer) return
    this._browserActionsRenderTimer = setTimeout(() => {
      this._browserActionsRenderTimer = null
      this.renderBrowserActions()
    }, BROWSER_ACTIONS_RENDER_COALESCE_MS)
  }

  async renderBrowserActions () {
    console.log('[NavBox] renderBrowserActions() called')
    const container = this.querySelector('#extension-icons')
    if (!container) {
      console.warn('[NavBox] Extension icons container not found')
      return
    }

    try {
      // Independent lookups: asking for them one after another doubled the
      // time the toolbar spends empty on every window open.
      const [actionsResult, pinnedResult] = await Promise.all([
        navBoxIPC.invoke('extensions-list-browser-actions'),
        navBoxIPC.invoke('extensions-get-pinned')
      ])

      if (actionsResult?.success && actionsResult.actions?.length > 0) {
        const allActions = actionsResult.actions
        const pinnedExtensions = pinnedResult?.success ? pinnedResult.pinnedExtensions || [] : []

        // Filter to only show pinned extensions (max 6)
        const pinnedActions = allActions.filter(action => pinnedExtensions.includes(action.id))

        // Clear container first for security
        container.innerHTML = ''

        if (pinnedActions.length > 0) {
          // Add visual separator before pinned extensions
          this.addExtensionSeparator(container)

          // Create extension buttons for pinned extensions only
          pinnedActions.forEach(action => {
            const button = document.createElement('button')
            button.className = 'extension-action-btn pinned-extension'

            // Sanitize extension ID for data attribute
            const sanitizedId = this.escapeHtmlAttribute(action.id || '')
            button.dataset.extensionId = sanitizedId

            // Sanitize title attribute
            const sanitizedTitle = this.escapeHtmlAttribute(action.title || action.name || '')
            button.title = sanitizedTitle

            // Create and validate icon
            const iconUrl = this.validateIconUrl(action.icon)
            const isInlineSvg = typeof iconUrl === 'string' && iconUrl.startsWith('peersky://') && iconUrl.endsWith('.svg')

            if (isInlineSvg) {
              // Inline SVG so it can inherit theme color via currentColor
              const iconContainer = document.createElement('div')
              iconContainer.className = 'extension-icon'
              this.loadSVG(iconContainer, iconUrl)
              button.appendChild(iconContainer)
            } else {
              const img = document.createElement('img')
              img.className = 'extension-icon'
              img.src = iconUrl
              img.alt = this.escapeHtmlAttribute(action.name || 'Extension')
              // Fallback to inline puzzle icon if image fails
              img.onerror = () => {
                const fallback = document.createElement('div')
                fallback.className = 'extension-icon'
                this.loadSVG(fallback, 'peersky://static/assets/svg/puzzle.svg')
                if (img.parentNode) {
                  img.parentNode.replaceChild(fallback, img)
                }
              }
              button.appendChild(img)
            }

            // Add badge if present (sanitized)
            if (action.badgeText) {
              const badge = document.createElement('span')
              badge.className = 'extension-badge'
              badge.textContent = action.badgeText // textContent auto-escapes
              const bg = this.validateCssColor(action.badgeBackgroundColor)
              if (bg) badge.style.backgroundColor = bg
              button.appendChild(badge)
            }

            // Add click listener
            button.addEventListener('click', (e) => {
              e.preventDefault()
              e.stopPropagation()
              this.handleExtensionActionClick(sanitizedId, button)
            })

            container.appendChild(button)
          })
        }

        console.log(`[NavBox] Rendered ${pinnedActions.length} pinned extension${pinnedActions.length !== 1 ? 's' : ''} out of ${allActions.length} total (max 6)`)
      } else {
        // Clear container if no actions
        container.innerHTML = ''
      }
    } catch (error) {
      console.error('[NavBox] Failed to render browser actions:', error)
      container.innerHTML = ''
    }
  }

  async updateBrowserActionBadges () {
    const container = this.querySelector('#extension-icons')
    if (!container) {
      return
    }

    try {
      const actionsResult = await navBoxIPC.invoke('extensions-list-browser-actions')
      if (!actionsResult?.success || !Array.isArray(actionsResult.actions)) {
        return
      }

      actionsResult.actions.forEach((action) => {
        const sanitizedId = this.escapeHtmlAttribute(action.id || '')
        if (!sanitizedId) {
          return
        }

        const button = container.querySelector(`.extension-action-btn[data-extension-id="${sanitizedId}"]`)
        if (!button) {
          return
        }

        const sanitizedTitle = this.escapeHtmlAttribute(action.title || action.name || '')
        if (sanitizedTitle && button.title !== sanitizedTitle) {
          button.title = sanitizedTitle
        }

        const badgeText = (action.badgeText != null && String(action.badgeText).length > 0) ? String(action.badgeText) : ''
        let badge = button.querySelector('.extension-badge')

        if (!badgeText) {
          if (badge) {
            badge.remove()
          }
          return
        }

        if (!badge) {
          badge = document.createElement('span')
          badge.className = 'extension-badge'
          button.appendChild(badge)
        }

        if (badge.textContent !== badgeText) {
          badge.textContent = badgeText
        }

        const bg = this.validateCssColor(action.badgeBackgroundColor)
        badge.style.backgroundColor = bg || ''
      })
    } catch (error) {
      console.error('[NavBox] Failed to update browser action badges:', error)
    }
  }

  /**
   * Add visual separator between puzzle button and pinned extensions
   */
  addExtensionSeparator (container) {
    const separator = document.createElement('div')
    separator.className = 'extension-separator'
    separator.setAttribute('aria-hidden', 'true')
    container.appendChild(separator)
  }

  async handleExtensionActionClick (extensionId, anchorElement, options = {}) {
    if (!extensionId) {
      console.warn('[NavBox] No extension ID provided for browser action click')
      return
    }

    try {
      // Get the anchor element for positioning (could be pinned icon or temp icon)
      const anchor = anchorElement || this.querySelector(`[data-extension-id="${extensionId}"]`)
      if (!anchor) {
        console.warn('[NavBox] No anchor element found for popup positioning')
        return
      }

      // Measure bounding rect for popup positioning
      const rect = anchor.getBoundingClientRect()
      const anchorRect = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      }

      // Tell the main process which webview is active instead of making it ask
      // us back: that round-trip sat in front of every popup open.
      let activeWebContentsId = null
      try {
        const tabBar = document.querySelector('#tabbar')
        const activeWebview = tabBar?.getActiveWebview?.()
        const wcId = activeWebview?.getWebContentsId?.()
        if (Number.isInteger(wcId)) activeWebContentsId = wcId
      } catch (_) { }

      // Try to open popup first, fall back to click if no popup
      const result = await navBoxIPC.invoke('extensions-open-browser-action-popup', {
        actionId: extensionId,
        anchorRect,
        activeWebContentsId
      })

      if (!result?.success) {
        // Clean up temp icon if this was from dropdown
        if (options.isPinned === false && anchor && anchor.classList.contains('temp-icon')) {
          this.removeTempIcon(anchor)
        }

        // Fallback to regular click
        const clickResult = await navBoxIPC.invoke('extensions-click-browser-action', extensionId)

        if (!clickResult?.success) {
          console.error('[NavBox] Extension action failed:', clickResult?.error)
          this.showToast('Extension action failed', 'error')
        }
      } else {
        // Set up cleanup for temp icon when popup closes (if applicable)
        if (options.isPinned === false && anchor && anchor.classList.contains('temp-icon')) {
        //  this.setupTempIconCleanup(anchor);
        }
      }
    } catch (error) {
      console.error('[NavBox] Extension action error:', error)
      this.showToast('Extension action failed', 'error')
    }
  }

  removeAllTempIcon () {
    document.querySelectorAll('.temp-icon').forEach(el => el.remove())
  }

  removeTempIconForExtension (extensionId) {
    if (!extensionId) return
    const icons = this.querySelectorAll('.temp-icon')
    for (const el of icons) {
      if (el.dataset.extensionId === extensionId) {
        this.removeTempIcon(el)
        break
      }
    }
  }

  removeTempIcon (tempIcon) {
    if (!tempIcon || !tempIcon.parentNode) return

    // Animate out
    tempIcon.style.opacity = '0'
    tempIcon.style.transform = 'scale(0.8)'

    // Remove from DOM after animation
    setTimeout(() => {
      if (tempIcon.parentNode) {
        tempIcon.parentNode.removeChild(tempIcon)
      }
    }, 120)
  }

  showToast (message, type = 'info') {
    // Simple toast notification for user feedback, with type styling
    const toast = document.createElement('div')
    toast.textContent = message
    toast.style.cssText = `
      position: fixed;
      right: 20px;
      color: white;
      padding: 12px 20px;
      border-radius: 6px;
      font-size: 14px;
      z-index: 10000;
      opacity: 0;
      transition: opacity 0.3s ease;
    `

    // Type-specific background colors (aligned with settings messages)
    let bg = '#2196f3' // info
    if (type === 'error') bg = '#f44336'
    else if (type === 'warning') bg = '#ff9800'
    else if (type === 'success') bg = '#0fba84'
    toast.style.backgroundColor = bg

    document.body.appendChild(toast)

    // Position below the nav bar to avoid overlap
    try {
      const navRect = this.getBoundingClientRect()
      const topOffset = Math.max(0, (navRect?.bottom || 0) + 16)
      toast.style.top = `${topOffset}px`
    } catch (_) {
      toast.style.top = '20px'
    }

    // Animate in
    requestAnimationFrame(() => {
      toast.style.opacity = '1'
    })

    // Remove after a short delay (longer for errors)
    const duration = type === 'error' ? 3000 : 2000
    setTimeout(() => {
      toast.style.opacity = '0'
      setTimeout(() => {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast)
        }
      }, 300)
    }, duration)
  }

  loadSVG (container, svgPath) {
    fetch(svgPath)
      .then((response) => response.text())
      .then((svgContent) => {
        container.innerHTML = svgContent
        const svgElement = container.querySelector('svg')
        if (svgElement) {
          // Set sizes by context
          if (container.closest('.extension-action-btn')) {
            // Toolbar extension icons
            svgElement.setAttribute('width', '20')
            svgElement.setAttribute('height', '20')
          } else if (svgPath.includes('extensions.svg')) {
            // Extensions puzzle button icon
            svgElement.setAttribute('width', '22')
            svgElement.setAttribute('height', '22')
          } else {
            // Default small icons for nav controls
            svgElement.setAttribute('width', '18')
            svgElement.setAttribute('height', '18')
          }
          svgElement.setAttribute('fill', 'currentColor')
          // Ensure stroke-based icons adopt theme color
          try {
            svgElement.querySelectorAll('[stroke]').forEach(el => el.setAttribute('stroke', 'currentColor'))
          } catch (_) {}
        }
      })
      .catch((error) => {
        console.error(`Error loading SVG from ${svgPath}:`, error)
      })
  }

  updateButtonIcon (button, svgFileName) {
    const svgPath = `peersky://static/assets/svg/${svgFileName}`
    const svgContainer = button.querySelector('.svg-container')
    if (svgContainer) {
      this.loadSVG(svgContainer, svgPath)
    } else {
      console.error('SVG container not found within the button.')
    }
  }

  // Bookmark state management
  setBookmarkState (isBookmarked) {
    const bookmarkButton = this.buttonElements.bookmark
    if (bookmarkButton) {
      if (isBookmarked) {
        this.updateButtonIcon(bookmarkButton, 'bookmark-fill.svg')
      } else {
        this.updateButtonIcon(bookmarkButton, 'bookmark.svg')
      }
    }
  }

  // Qr-code State Management

  _toggleQrCodePopup () {
    if (this._qrPopup) {
      this.hideQrCodePopup()
      return
    }

    const currentUrl = this.querySelector('#url').value
    if (!currentUrl) return

    let qrUrl = currentUrl
    try {
      const urlObj = new URL(currentUrl)
      if (urlObj.pathname.includes('/p2pmd/')) {
        const roomKey = urlObj.searchParams.get('roomKey')
        if (roomKey) {
          qrUrl = decodeURIComponent(roomKey)
        }
      }
    } catch {}

    this._qrPopup = document.createElement('qr-popup')
    this._qrPopup.setAttribute('url', qrUrl)
    this._qrPopup.setAttribute('visible', '')
    this._qrButton = this.buttonElements['qr-code']

    document.body.appendChild(this._qrPopup)
    this._positionQrPopup()

    this._outsideClickListener = (e) => {
      if (
        this._qrPopup &&
        !this._qrPopup.contains(e.target) &&
        !this._qrButton.contains(e.target)
      ) {
        this.hideQrCodePopup()
      }
    }
    document.addEventListener('mousedown', this._outsideClickListener)

    this._qrBlurListener = () => this.hideQrCodePopup()
    window.addEventListener('blur', this._qrBlurListener)
    this._qrKeyListener = (e) => {
      if (e.key === 'Escape') this.hideQrCodePopup()
    }
    document.addEventListener('keydown', this._qrKeyListener)

    this._resizeListener = () => {
      this._positionQrPopup()
    }
    window.addEventListener('resize', this._resizeListener)

    this._qrPopup.addEventListener('close', () => this.hideQrCodePopup())
    this._qrPopup.addEventListener('download', () => this._downloadQrCode())
  }

  _positionQrPopup () {
    if (!this._qrPopup || !this._qrButton) return

    const buttonRect = this._qrButton.getBoundingClientRect()
    const navBoxRect = this.getBoundingClientRect()

    let top = buttonRect.bottom - navBoxRect.top + 50

    const titlebar = document.querySelector('#titlebar')
    if (process.platform === 'darwin' && titlebar?.classList.contains('titlebar-collapsed-darwin')) {
      top -= 38
    }

    this._qrPopup.style.position = 'absolute'
    this._qrPopup.style.top = `${top}px`
    this._qrPopup.style.left = `${buttonRect.left - navBoxRect.left - 310}px`
  }

  hideQrCodePopup () {
    if (this._qrPopup) {
      this._qrPopup.removeAttribute('visible')
      setTimeout(() => {
        this._qrPopup.remove()
        this._qrPopup = null
      }, 300)
    }

    if (this._outsideClickListener) {
      document.removeEventListener('mousedown', this._outsideClickListener)
      this._outsideClickListener = null
    }

    if (this._qrBlurListener) {
      window.removeEventListener('blur', this._qrBlurListener)
      this._qrBlurListener = null
    }
    if (this._qrKeyListener) {
      document.removeEventListener('keydown', this._qrKeyListener)
      this._qrKeyListener = null
    }

    if (this._resizeListener) {
      window.removeEventListener('resize', this._resizeListener)
      this._resizeListener = null
    }
  }

  _downloadQrCode () {
    const img = this._qrPopup?.querySelector('qr-code img')
    if (!img) return

    const a = document.createElement('a')
    const randomId = Math.random().toString(36).substring(2, 6)
    a.href = img.src
    a.download = `psky-code-${randomId}.png`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  setLoading (isLoading) {
    this.isLoading = isLoading
    const refreshButton = this.buttonElements.refresh
    if (refreshButton) {
      if (isLoading) {
        this.updateButtonIcon(refreshButton, 'close.svg')
      } else {
        this.updateButtonIcon(refreshButton, 'reload.svg')
      }
    } else {
      console.error('Refresh button not found.')
    }
  }

  setNavigationButtons (canGoBack, canGoForward) {
    const backButton = this.buttonElements.back
    const forwardButton = this.buttonElements.forward

    if (backButton) {
      if (canGoBack) {
        backButton.classList.add('active')
        backButton.removeAttribute('disabled')
      } else {
        backButton.classList.remove('active')
        backButton.setAttribute('disabled', 'true')
      }
    }

    if (forwardButton) {
      if (canGoForward) {
        forwardButton.classList.add('active')
        forwardButton.removeAttribute('disabled')
      } else {
        forwardButton.classList.remove('active')
        forwardButton.setAttribute('disabled', 'true')
      }
    }
  }

  _titleCase (key) {
    if (!key) return 'Search'
    return key.replace(/(^|[\s-])(\w)/g, (_, p1, p2) => p1 + p2.toUpperCase())
  }

  _safeParseUrl (s) {
    try { return new URL(s) } catch {}
    try { return new URL('https://' + s) } catch {}
    return null
  }

  // Shown while the tab is zoomed in or out. A zoom that lands on 100% shows
  // it a moment longer, so a pinch passing through the page's own size never
  // leaves it blank. A tab at 100% coming up hides it.
  setZoomIndicator (percent, { zooming = false } = {}) {
    const indicator = this.querySelector('#zoom-indicator')
    if (!indicator) return
    clearTimeout(this.zoomIndicatorTimer)
    indicator.textContent = `${percent}%`
    indicator.hidden = percent === 100 && !zooming
    if (percent === 100 && zooming) {
      this.zoomIndicatorTimer = setTimeout(() => { indicator.hidden = true }, 1500)
    }
  }

  async updateSearchPlaceholder () {
    const input = this.querySelector('#url')
    if (!input) return

    try {
      const { ipcRenderer } = require('electron')
      const engineKey = await ipcRenderer.invoke('settings-get', 'searchEngine')

      let name
      if (engineKey === 'custom') {
        const tpl = await ipcRenderer.invoke('settings-get', 'customSearchTemplate')
        const u = this._safeParseUrl(tpl)

        if (u?.hostname) {
          // remove 'www.' and the top-level domain (.com, .org, .net, etc.)
          const cleanHost = u.hostname
            .replace(/^www\./i, '') // remove www.
            .replace(/\.[^.]+$/, '') // remove last dot + tld

          // capitalize first letter
          name = this._titleCase(cleanHost)
        } else {
          name = 'Custom'
        }
      } else if (engineKey) {
        name = SEARCH_ENGINE_NAMES[engineKey] || this._titleCase(engineKey)
      } else {
        name = 'DuckDuckGo'
      }

      input.placeholder = `Search with ${name} or type a P2P URL`
    } catch (err) {
      console.warn('updateSearchPlaceholder failed:', err)
      input.placeholder = 'Search or type a P2P URL'
    }
  }

  attachEvents () {
    this.addEventListener('click', (event) => {
      const button = event.target.closest('button')
      if (button) {
        if (button.id === 'refresh') {
          if (this.isLoading) {
            this.dispatchEvent(new CustomEvent('stop'))
          } else {
            this.dispatchEvent(new CustomEvent('reload'))
          }
        } else if (button.id === 'bookmark') {
          this.dispatchEvent(new CustomEvent('toggle-bookmark'))
        } else if (button.id === 'qr-code') {
          this._toggleQrCodePopup()
        } else if (button.id === 'site-info') {
          this._toggleSiteInfoPopup()
        } else if (button.id === 'extensions') {
          this._toggleExtensionsPopup()
        } else if (button.id === 'downloads') {
          this._toggleDownloadsPopup()
        } else if (button.id === 'settings') {
          this.dispatchEvent(
            new CustomEvent('navigate', {
              detail: { url: 'peersky://settings' }
            })
          )
        } else if (!button.disabled) {
          this.navigate(button.id)
        }
      }
    })

    const urlInput = this.querySelector('#url')
    if (urlInput) {
      urlInput.addEventListener('keypress', (event) => {
        if (event.key === 'Enter') {
          const url = event.target.value.trim()
          this._dismissAutocomplete()
          this.dispatchEvent(new CustomEvent('navigate', { detail: { url } }))
        }
      })

      urlInput.addEventListener('paste', (event) => {
        const text = event.clipboardData?.getData('text/plain')
        if (!text) return
        const safe = stripJavascriptSchemes(text)
        if (safe === text) return
        event.preventDefault()
        // As a paste would put it in, so Undo still takes it out.
        document.execCommand('insertText', false, safe)
      })

      // Node writes the address, so a name with #, % or %20 in it opens
      // that file. Put together by hand, # cut the name short, a stray %
      // would not open and a%20b.txt opened a b.txt.
      const normalizeFilePathToUrl = (filePath) => {
        if (!filePath) return null
        // Inside the function: the shell's scripts share one global scope.
        const { pathToFileURL } = require('url')
        return pathToFileURL(filePath).href
      }

      const handleDropNavigate = (event) => {
        event.preventDefault()
        event.stopPropagation()
        const { dataTransfer } = event
        if (!dataTransfer) return
        if (dataTransfer.files && dataTransfer.files.length > 0) {
          const file = dataTransfer.files[0]
          const filePath = webUtils.getPathForFile(file)

          // Check for .torrent BEFORE falling back to normal file browsing
          if (file.name && file.name.toLowerCase().endsWith('.torrent')) {
            navBoxIPC.invoke('resolve-torrent-file', filePath).then(torrentUrl => {
              if (torrentUrl) {
                urlInput.value = torrentUrl
                this.dispatchEvent(new CustomEvent('navigate', { detail: { url: torrentUrl } }))
              } else {
                throw new Error('Could not resolve .torrent file')
              }
            }).catch(err => {
              console.error('[NavBox] Failed to resolve torrent file:', err)
              this.showToast('Failed to open torrent file', 'error')
            })

            return
          }
          const targetUrl = normalizeFilePathToUrl(filePath)
          if (targetUrl) {
            urlInput.value = targetUrl
            this.dispatchEvent(new CustomEvent('navigate', { detail: { url: targetUrl } }))
            return
          }
        }
        const textUrl = dataTransfer.getData('text/uri-list') || dataTransfer.getData('text/plain')
        if (textUrl) {
          const url = stripJavascriptSchemes(textUrl).trim()
          if (url) {
            urlInput.value = url
            this.dispatchEvent(new CustomEvent('navigate', { detail: { url } }))
          }
        }
      }

      const preventDefaultDrag = (event) => {
        if (!event.dataTransfer) return
        if ((event.dataTransfer.files && event.dataTransfer.files.length > 0) ||
            event.dataTransfer.types?.includes('text/uri-list') ||
            event.dataTransfer.types?.includes('text/plain')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      };

      ['dragenter', 'dragover'].forEach((evt) => {
        urlInput.addEventListener(evt, preventDefaultDrag)
      })
      urlInput.addEventListener('drop', handleDropNavigate)
    } else {
      console.error('URL input not found within nav-box.')
    }
  }

  navigate (action) {
    this.dispatchEvent(new CustomEvent(action))
  }

  attachExtensionListeners () {
    // Listen for browser action changes
    if (window.electronAPI?.extensions?.onBrowserActionChanged) {
      window.electronAPI.extensions.onBrowserActionChanged(() => {
        console.log('NavBox: Browser actions changed, refreshing...')
        this.scheduleBrowserActionsRender()
      })
    }

    if (navBoxIPC && typeof navBoxIPC.on === 'function') {
      navBoxIPC.on('browser-action-updated', () => {
        this.updateBrowserActionBadges()
      })
    }
  }

  attachThemeListener () {
    // Listen for theme reload events from settings manager
    window.addEventListener('theme-reload', (event) => {
      console.log('NavBox received theme reload event:', event.detail)
      this.handleThemeChange(event.detail.theme)
    })

    // Listen for search engine changes from settings manager
    try {
      navBoxIPC.on('search-engine-changed', (event, newEngine) => {
        console.log('NavBox: Search engine changed to:', newEngine)
        this.updateSearchPlaceholder()
      })
    } catch (error) {
      console.warn('NavBox: Could not setup search engine listener:', error)
    }
  }

  handleThemeChange (theme) {
    // Force re-evaluation of CSS by toggling a class
    this.classList.remove('theme-updating')
    // Use requestAnimationFrame to ensure the class removal is processed
    requestAnimationFrame(() => {
      this.classList.add('theme-updating')
      console.log('NavBox theme updated to:', theme)

      // Remove the temporary class after a brief moment
      setTimeout(() => {
        this.classList.remove('theme-updating')
      }, 100)
    })
  }

  // Extensions Popup Management
  async initializeExtensionsPopup () {
    try {
      const { ExtensionsPopup } = await import('./static/js/extensions-popup.js')
      this._extensionsPopup = new ExtensionsPopup()
    } catch (error) {
      console.error('Failed to initialize extensions popup:', error)
    }
  }

  _toggleExtensionsPopup () {
    if (!this._extensionsPopup) {
      console.error('Extensions popup not initialized')
      return
    }

    const extensionsButton = this.buttonElements.extensions
    if (extensionsButton) {
      this._extensionsPopup.toggle(extensionsButton)
    }
  }

  async initializeDownloadsPopup () {
    try {
      const { DownloadsPopup } = await import('./static/js/downloads-popup.js')
      this._downloadsPopup = new DownloadsPopup(navBoxIPC)
    } catch (error) {
      console.error('Failed to initialize downloads popup:', error)
    }
  }

  _toggleDownloadsPopup () {
    if (!this._downloadsPopup) return
    const dlButton = this.buttonElements.downloads
    if (dlButton) this._downloadsPopup.toggle(dlButton)
  }

  async initializeSiteInfoPopup () {
    try {
      const { SiteInfoPopup, isSecurePageUrl } = await import('./static/js/site-info-popup.js')
      this._siteInfoPopup = new SiteInfoPopup(navBoxIPC)
      this._isSecurePageUrl = isSecurePageUrl
      this._updateSiteInfoButton(this._pageUrl)
    } catch (error) {
      console.error('Failed to initialize site info popup:', error)
    }
  }

  _resolvePageUrl () {
    const tabBar = document.querySelector('tab-bar')
    const fromWebview = tabBar?.getActiveWebview?.()?.getURL?.()
    if (fromWebview) return fromWebview
    return this._pageUrl || ''
  }

  async _toggleSiteInfoPopup () {
    if (!this._siteInfoPopup) return
    const button = this.buttonElements['site-info']
    if (!button) return
    await this._siteInfoPopup.toggle(button, this._resolvePageUrl())
  }

  _updateSiteInfoButton (url) {
    const button = this.buttonElements['site-info']
    if (!button) return

    const secure = typeof this._isSecurePageUrl === 'function'
      ? this._isSecurePageUrl(url)
      : false

    this.updateButtonIcon(button, secure ? 'shield-check.svg' : 'shield-x.svg')
    button.classList.toggle('is-insecure', !!url && !secure)
    button.title = !url
      ? 'Site information'
      : secure
        ? 'Connection is secure'
        : 'Connection is not secure'
    button.setAttribute('aria-label', button.title)
  }

  // Autocomplete / History Suggestions
  attachAutocompleteListeners () {
    const urlInput = this.querySelector('#url')
    const dropdown = this.querySelector('#url-autocomplete')

    if (!urlInput || !dropdown) {
      console.warn('[NavBox] Autocomplete elements not found')
      return
    }

    // Input event - search as user types
    urlInput.addEventListener('input', (e) => {
      this._handleAutocompleteInput(e.target.value)
    })

    // Keyboard navigation
    urlInput.addEventListener('keydown', (e) => {
      this._handleAutocompleteKeydown(e)
    })

    // Focus event - show suggestions if there's input
    urlInput.addEventListener('focus', () => {
      const query = urlInput.value.trim()
      if (query.length > 0 && this._autocompleteResults.length > 0 && query === this._autocompleteQuery) {
        this._showAutocomplete()
      }
    })

    // Blur event - hide suggestions (with delay for click handling)
    urlInput.addEventListener('blur', () => {
      setTimeout(() => this._hideAutocomplete(), 150)
    })

    document.addEventListener('mousemove', (e) => {
      this._pointer = { x: e.clientX, y: e.clientY }
    }, { passive: true })

    // Click outside to close
    document.addEventListener('mousedown', (e) => {
      if (!this.contains(e.target)) {
        this._hideAutocomplete()
      }
    })
  }

  async _handleAutocompleteInput (value) {
    // Clear any pending debounce timer
    if (this._autocompleteDebounceTimer) {
      clearTimeout(this._autocompleteDebounceTimer)
    }
    this._autocompleteEpoch++
    // What is typed is what Enter opens now. A suggestion picked with the arrow
    // keys stayed picked until the next search came back, and Enter in that
    // moment opened it instead of the address just edited.
    if (this._autocompleteSelectedIndex !== -1) {
      this._autocompleteSelectedIndex = -1
      this._updateAutocompleteSelection()
    }

    const query = value.trim()

    // Hide if empty
    if (query.length < 1) {
      this._hideAutocomplete()
      this._autocompleteResults = []
      this._autocompleteQuery = ''
      return
    }

    // Debounce the search (200ms)
    this._autocompleteDebounceTimer = setTimeout(async () => {
      const epoch = this._autocompleteEpoch
      try {
        const result = await navBoxIPC.invoke('history-search', query)
        // Dropped if the query moved on or Enter navigated while this was out.
        if (epoch !== this._autocompleteEpoch) return

        if (result.success && result.results && result.results.length > 0) {
          // Get current page URL from active webview via tab-bar
          const tabBar = document.querySelector('tab-bar')
          const currentPageUrl = tabBar?.getActiveWebview()?.getURL?.()

          // Filter out current page from suggestions
          const filteredResults = currentPageUrl
            ? result.results.filter(r => r.url !== currentPageUrl)
            : result.results

          if (filteredResults.length > 0) {
            this._autocompleteResults = filteredResults
            this._autocompleteQuery = query
            this._autocompleteSelectedIndex = -1
            this._renderAutocompleteResults()
            this._showAutocomplete()
          } else {
            this._autocompleteResults = []
            this._autocompleteQuery = ''
            this._hideAutocomplete()
          }
        } else {
          this._autocompleteResults = []
          this._autocompleteQuery = ''
          this._hideAutocomplete()
        }
      } catch (error) {
        console.error('[NavBox] History search failed:', error)
        this._hideAutocomplete()
      }
    }, 200)
  }

  _handleAutocompleteKeydown (e) {
    if (!this._isAutocompleteVisible) {
      return
    }

    const dropdown = this.querySelector('#url-autocomplete')
    const items = dropdown?.querySelectorAll('.autocomplete-item')

    if (!items || items.length === 0) {
      return
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        this._autocompleteSelectedIndex = Math.min(
          this._autocompleteSelectedIndex + 1,
          items.length - 1
        )
        this._updateAutocompleteSelection(true)
        break

      case 'ArrowUp':
        e.preventDefault()
        this._autocompleteSelectedIndex = Math.max(
          this._autocompleteSelectedIndex - 1,
          -1
        )
        this._updateAutocompleteSelection(true)
        break

      case 'Enter': {
        // Only while the address bar still shows the suggestion: anything else
        // is an address the person changed, and goes as they typed it.
        const selected = this._autocompleteSelectedIndex >= 0
          ? this._autocompleteResults[this._autocompleteSelectedIndex]
          : null
        if (selected && this.querySelector('#url')?.value === selected.url) {
          e.preventDefault()
          this._selectAutocompleteItem(selected)
        } else {
          this._dismissAutocomplete()
        }
        break
      }

      case 'Escape':
        e.preventDefault()
        this._hideAutocomplete()
        break

      case 'Tab':
        this._hideAutocomplete()
        break
    }
  }

  _renderAutocompleteResults () {
    const dropdown = this.querySelector('#url-autocomplete')
    if (!dropdown) return

    // Clear existing results
    dropdown.innerHTML = ''

    this._autocompleteResults.forEach((result, index) => {
      const item = document.createElement('div')
      item.className = 'autocomplete-item'
      item.dataset.index = index

      // Create content wrapper
      const content = document.createElement('div')
      content.className = 'autocomplete-content'

      // Title
      const title = document.createElement('div')
      title.className = 'autocomplete-title'
      title.textContent = result.title || result.host || 'Untitled'

      // URL
      const url = document.createElement('div')
      url.className = 'autocomplete-url'
      url.textContent = result.url || ''

      content.appendChild(title)
      content.appendChild(url)

      item.appendChild(content)

      // Click handler
      item.addEventListener('mousedown', (e) => {
        e.preventDefault() // Prevent blur
        this._selectAutocompleteItem(result)
      })

      item.addEventListener('mousemove', (e) => {
        // Opening the list under a resting cursor fires mousemove without the
        // pointer having moved; ignore until it leaves where it opened.
        const from = this._autocompleteOpenedAt
        if (from && e.clientX === from.x && e.clientY === from.y) return
        this._autocompleteOpenedAt = null
        if (this._autocompleteSelectedIndex !== index) {
          this._autocompleteSelectedIndex = index
          this._updateAutocompleteSelection()
        }
      })

      dropdown.appendChild(item)
    })
  }

  /**
   * @param {boolean} [fillInput] - Put the highlighted URL in the address bar.
   *   Arrow keys do; hovering only highlights, as in other browsers.
   */
  _updateAutocompleteSelection (fillInput = false) {
    const dropdown = this.querySelector('#url-autocomplete')
    if (!dropdown) return

    const items = dropdown.querySelectorAll('.autocomplete-item')
    items.forEach((item, index) => {
      if (index === this._autocompleteSelectedIndex) {
        item.classList.add('selected')
        item.scrollIntoView({ block: 'nearest' })
      } else {
        item.classList.remove('selected')
      }
    })

    if (!fillInput) return

    const urlInput = this.querySelector('#url')
    if (!urlInput) return

    if (this._autocompleteSelectedIndex < 0) {
      urlInput.value = this._autocompleteQuery
      return
    }
    const selected = this._autocompleteResults[this._autocompleteSelectedIndex]
    if (selected?.url) urlInput.value = selected.url
  }

  _selectAutocompleteItem (result) {
    const urlInput = this.querySelector('#url')
    if (urlInput && result.url) {
      urlInput.value = result.url
      this._dismissAutocomplete()

      // Dispatch navigate event
      this.dispatchEvent(new CustomEvent('navigate', {
        detail: { url: result.url }
      }))
    }
  }

  _showAutocomplete () {
    const dropdown = this.querySelector('#url-autocomplete')
    if (dropdown && this._autocompleteResults.length > 0) {
      this._autocompleteOpenedAt = this._pointer ? { ...this._pointer } : null
      dropdown.classList.add('visible')
      this._isAutocompleteVisible = true
    }
  }

  _hideAutocomplete () {
    const dropdown = this.querySelector('#url-autocomplete')
    if (dropdown) {
      dropdown.classList.remove('visible')
      this._isAutocompleteVisible = false
      this._autocompleteSelectedIndex = -1
    }
  }

  // Hiding alone keeps the cached query so refocusing restores the list. After
  // navigating that cache has to go, or a late debounce or the focus handler
  // reopens the dropdown over the page that just loaded.
  _dismissAutocomplete () {
    this._autocompleteEpoch++
    if (this._autocompleteDebounceTimer) {
      clearTimeout(this._autocompleteDebounceTimer)
      this._autocompleteDebounceTimer = null
    }
    this._autocompleteResults = []
    this._autocompleteQuery = ''
    this._hideAutocomplete()
  }
}

customElements.define('nav-box', NavBox)
