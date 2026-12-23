/**
 * Settings Page JavaScript - Unified Preload Frontend
 *
 * Secure settings interface using unified preload script with context-aware API exposure.
 * Receives full electronAPI access when on settings pages with comprehensive fallbacks.
 *
 */

let settingsAPI
let eventCleanupFunctions = []
let navigationInProgress = false

// Hidden fields that hold llm settings chosen in ai-media-settings.js: the
// picture model, the speech to text model and the voice.
const LLM_MEDIA_FIELDS = [
  ['llm-image-model', 'imageModel'],
  ['llm-stt-model', 'sttModel'],
  ['llm-voice', 'voice']
]

// Memory Saver State
let memoryExclusionsList = []

// Whether the Local AI bar shows on the home page, as saved. It shows only
// while AI is on, so with AI off the switch shows off whatever this is.
let aiBarWanted = true

const isAiOff = () => document.documentElement.dataset.peerskyAi === 'off'

// PeerSky's own question before something is changed or removed, as AI
// Settings asks (ask-first.js), not the browser's own box. This script is
// not a module, so it loads that one when it asks.
async function askFirst (question) {
  const { askFirst: ask } = await import('peersky://static/js/ask-first.js')
  return ask(question)
}

function showAiBarSetting () {
  const toggle = document.getElementById('show-ai-bar')
  const note = document.getElementById('show-ai-bar-note')
  if (toggle) toggle.checked = aiBarWanted && !isAiOff()
  if (note && !isAiOff()) note.hidden = true
}

function renderExclusionList () {
  const container = document.getElementById('exclusion-list-container')
  if (!container) return
  container.innerHTML = ''

  if (memoryExclusionsList.length === 0) {
    container.innerHTML = '<div style="color: var(--peersky-text-muted); font-style: italic; padding: 4px;">No sites added</div>'
    return
  }

  memoryExclusionsList.forEach((site, index) => {
    const item = document.createElement('div')
    item.style.display = 'flex'
    item.style.justifyContent = 'space-between'
    item.style.alignItems = 'center'
    item.style.padding = '6px 4px'
    item.style.borderBottom = '1px solid var(--peersky-border)'
    if (index === memoryExclusionsList.length - 1) item.style.borderBottom = 'none'

    const text = document.createElement('span')
    text.textContent = site
    text.style.wordBreak = 'break-all'
    text.style.paddingRight = '12px'

    const removeBtn = document.createElement('button')
    removeBtn.textContent = 'Remove'
    removeBtn.className = 'btn btn-secondary'
    removeBtn.style.padding = '4px 8px'
    removeBtn.style.fontSize = '12px'
    removeBtn.style.minWidth = 'fit-content'

    removeBtn.onclick = async () => {
      memoryExclusionsList.splice(index, 1)
      renderExclusionList()
      await saveSettingToBackend('memorySaverExclusions', memoryExclusionsList)
    }

    item.appendChild(text)
    item.appendChild(removeBtn)
    container.appendChild(item)
  })
}

function validateSearchTemplate (tpl) {
  if (typeof tpl !== 'string') { return { valid: false, reason: 'Template must be a string.' } }

  const s = tpl.trim()
  if (!s) return { valid: false, reason: 'Template cannot be empty.' }

  let protocol
  try {
    protocol = new URL(s).protocol
  } catch {
    return { valid: false, reason: 'Template must be a valid URL.' }
  }
  // As isSearchTemplate in src/utils.js: a javascript: template ran its code
  // in whatever page was open.
  if (!['https:', 'http:', 'hyper:', 'ipfs:', 'ipns:', 'hs:'].includes(protocol)) {
    return { valid: false, reason: 'Use a web or P2P address, such as https://example.com/search?q=%s' }
  }
  return { valid: true }
}

function setTemplateFieldState (inputEl, messageEl, state) {
  inputEl.classList.remove('invalid', 'valid')
  messageEl.classList.remove('error', 'success')

  if (state.valid) {
    inputEl.classList.add('valid')
    messageEl.classList.add('success')
    messageEl.innerHTML =
      '✅ Press <b>Enter</b> to set this custom search engine.'
  } else {
    inputEl.classList.add('invalid')
    messageEl.classList.add('error')
    messageEl.textContent = state.reason || 'Invalid template.'
  }
}

/**
 * Checks if the provided search template matches any built-in search engine.
 * @param {string} tpl - The custom search template URL.
 * @returns {boolean} - True if it's a built-in search engine, otherwise false.
 */
async function isBuiltInSearchEngine (tpl) {
  try {
    if (!window.electronAPI?.onCheckBuiltInEngine) {
      console.warn('onCheckBuiltInEngine API not available in this context')
      return false
    }

    const result = await window.electronAPI.onCheckBuiltInEngine(tpl)
    return result
  } catch (err) {
    console.error('IPC check failed:', err)
    return false
  }
}

// Initialize API access with fallback handling
function initializeAPI () {
  console.log('Settings: Attempting to initialize API...')
  console.log('Settings: window.electronAPI available:', !!window.electronAPI)
  console.log('Settings: window.peersky available:', !!window.peersky)

  // Primary: unified preload electronAPI (for settings pages)
  if (window.electronAPI?.settings) {
    console.log('Settings: Using electronAPI from unified preload')
    settingsAPI = window.electronAPI
    return true
  }

  // Secondary: peersky API (fallback if context detection fails)
  if (window.peersky?.settings) {
    console.log('Settings: Using peersky.settings API')
    settingsAPI = {
      settings: window.peersky.settings,
      ...window.peersky.events,
      readCSS: window.peersky.css?.readCSS
    }
    return true
  }

  // Fallback: Direct IPC (development mode)
  if (window.electronIPC) {
    settingsAPI = createFallbackAPI(window.electronIPC)
    return true
  }

  // Legacy fallbacks
  const ipcSources = [
    () => require('electron').ipcRenderer,
    () => parent.require('electron').ipcRenderer,
    () => top.require('electron').ipcRenderer
  ]

  for (const getIPC of ipcSources) {
    try {
      const ipc = getIPC()
      if (ipc) {
        settingsAPI = createFallbackAPI(ipc)
        return true
      }
    } catch (e) {
      // Continue to next fallback
    }
  }

  return false
}

function openResetP2PModal () {
  return new Promise((resolve) => {
    const $ = (h) => {
      const t = document.createElement('template')
      t.innerHTML = h.trim()
      return t.content.firstChild
    }

    const backdrop = $('<div class="modal-backdrop"></div>')
    const modal = $(`
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="reset-title">
        <div class="modal-header">
          <h3 id="reset-title" class="modal-title">Reset P2P Data</h3>
        </div>

        <div class="modal-body">
          <div class="copy">
            This clears the IPFS and public Hyper data on this computer, with PeerChat's rooms, profile and messages here, AI Chat's chats, agents and memory, your AI meshes and the P2P apps you added. PeerChat and Hyper start fresh, so other people see this computer as a <span class="emphasis">new device</span>. Your private drives, torrent downloads and AI models are kept. PeerSky restarts to finish.
          </div>

          <label class="checkbox-row">
            <input type="checkbox" id="modal-reset-identities">
            <span>
              Also reset the IPFS peer identity (<code>libp2p-key</code>), not recommended
            </span>
          </label>
        </div>

        <div class="modal-actions">
          <button class="btn-ghost" id="modal-cancel">Cancel <span class="kbd">Esc</span></button>
          <button class="btn-warning-solid" id="modal-confirm">Reset</button>
        </div>
      </div>
    `)

    document.body.append(backdrop, modal)

    const confirmBtn = modal.querySelector('#modal-confirm')
    const cancelBtn = modal.querySelector('#modal-cancel')
    const idsCb = modal.querySelector('#modal-reset-identities')

    // Toggle confirm button style (warning ↔ danger) based on checkbox
    const updateConfirmStyle = () => {
      confirmBtn.classList.toggle('btn-danger-solid', idsCb.checked)
      confirmBtn.classList.toggle('btn-warning-solid', !idsCb.checked)
    }
    idsCb.addEventListener('change', updateConfirmStyle)
    updateConfirmStyle()

    const cleanup = () => {
      modal.remove()
      backdrop.remove()
      document.removeEventListener('keydown', onKey)
    }

    const onKey = (e) => {
      if (e.key === 'Escape') { cleanup(); resolve({ confirmed: false }) }
      if (e.key === 'Enter') { doConfirm() }
      if (e.key === 'Tab') {
        // simple focus trap
        const order = [idsCb, cancelBtn, confirmBtn]
        const idx = order.indexOf(document.activeElement)
        const next = (idx + (e.shiftKey ? -1 : 1) + order.length) % order.length
        order[next].focus()
        e.preventDefault()
      }
    }
    document.addEventListener('keydown', onKey)

    const doConfirm = () => {
      confirmBtn.disabled = true
      const resetIdentities = !!idsCb.checked
      cleanup()
      resolve({ confirmed: true, resetIdentities })
    }

    cancelBtn.addEventListener('click', () => { cleanup(); resolve({ confirmed: false }) })
    confirmBtn.addEventListener('click', doConfirm)

    // initial focus
    setTimeout(() => idsCb.focus(), 10)
  })
}

// Create fallback API wrapper
function createFallbackAPI (ipc) {
  const wrapCallback = (eventName, callback) => {
    const wrappedCallback = (event, ...args) => callback(...args) // eslint-disable-line n/no-callback-literal
    ipc.on(eventName, wrappedCallback)
    return () => ipc.removeListener(eventName, wrappedCallback)
  }

  return {
    settings: {
      getAll: () => ipc.invoke('settings-get-all'),
      get: (key) => ipc.invoke('settings-get', key),
      set: (key, value) => ipc.invoke('settings-set', key, value),
      reset: () => ipc.invoke('settings-reset'),
      clearBrowserCache: () => ipc.invoke('settings-clear-cache'),
      resetP2P: (opts = {}) => ipc.invoke('settings-reset-p2p', opts),
      getP2PStorage: () => ipc.invoke('settings-get-p2p-storage'),
      clearP2PCache: () => ipc.invoke('settings-clear-p2p-cache'),
      deletePrivateUploads: () => ipc.invoke('settings-delete-private-uploads'),
      deleteUpload: (url) => ipc.invoke('settings-delete-upload', url),
      getKeptFolders: () => ipc.invoke('settings-kept-folders'),
      removeKeptFolder: (folder) => ipc.invoke('settings-remove-kept-folder', folder),
      uploadWallpaper: (filePath) => ipc.invoke('settings-upload-wallpaper', filePath),
      getArchiveData: () => ipc.invoke('settings-get-archive-data'),
      exportArchive: (jsonContent) => ipc.invoke('settings-export-archive', jsonContent),
      clearArchive: (cutoff) => ipc.invoke('settings-clear-archive', cutoff),
      removeArchiveEntries: (list, ids) => ipc.invoke('settings-remove-archive-entries', { list, ids }),
      clearEnsCache: () => ipc.invoke('settings-clear-ens-cache')
    },
    onThemeChanged: (callback) => wrapCallback('theme-changed', callback),
    onSearchEngineChanged: (callback) => wrapCallback('search-engine-changed', callback),
    onShowClockChanged: (callback) => wrapCallback('show-clock-changed', callback),
    onClockFormatChanged: (callback) => wrapCallback('clock-format-changed', callback),
    onWallpaperChanged: (callback) => wrapCallback('wallpaper-changed', callback)
  }
}

// Escape HTML to prevent XSS
function escapeHtml (text) { // eslint-disable-line no-unused-vars
  if (!text) return text
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

document.addEventListener('DOMContentLoaded', async () => {
  // Initialize API access
  if (!initializeAPI()) {
    console.error('Settings: No API access available - settings will not persist')
    showSettingsSavedMessage('Settings API not available', 'error')
    loadDefaultSettings()
    return
  }

  // Set up event listeners with cleanup tracking
  try {
    if (settingsAPI.onThemeChanged) {
      const cleanup1 = settingsAPI.onThemeChanged((newTheme) => {
        const themeToggle = document.getElementById('theme-toggle')
        if (themeToggle && themeToggle.value !== newTheme) {
          themeToggle.value = newTheme
          updateCustomDropdownDisplays()
        }
        // Theme variables update automatically with unified theme system
        // reloadThemeCSS(); // No longer needed
      })
      eventCleanupFunctions.push(cleanup1)
    }

    if (settingsAPI.onSearchEngineChanged) {
      const cleanup2 = settingsAPI.onSearchEngineChanged((newEngine) => {
        const searchEngine = document.getElementById('search-engine')
        if (searchEngine && searchEngine.value !== newEngine) {
          searchEngine.value = newEngine
          updateCustomDropdownDisplays()
        }

        // Toggle the Custom URL row live when engine changes
        const row = document.getElementById('custom-search-row')
        if (row) {
          row.style.display = newEngine === 'custom' ? '' : 'none'
        }
      })
      eventCleanupFunctions.push(cleanup2)
    }

    if (settingsAPI.onShowClockChanged) {
      const cleanup3 = settingsAPI.onShowClockChanged((showClock) => {
        const clockToggle = document.getElementById('show-clock')
        if (clockToggle && clockToggle.checked !== showClock) {
          clockToggle.checked = showClock
        }
      })
      eventCleanupFunctions.push(cleanup3)
    }

    if (settingsAPI.onShowAiBarChanged) {
      eventCleanupFunctions.push(settingsAPI.onShowAiBarChanged((showAiBar) => {
        aiBarWanted = showAiBar !== false
        showAiBarSetting()
      }))
    }
    document.addEventListener('peersky-ai-change', showAiBarSetting)

    if (settingsAPI.onClockFormatChanged) {
      const cleanupFormat = settingsAPI.onClockFormatChanged((format) => {
        const clockFormatToggle = document.getElementById('clock-format')
        if (clockFormatToggle && clockFormatToggle.value !== format) {
          clockFormatToggle.value = format
          updateCustomDropdownDisplays()
        }
      })
      eventCleanupFunctions.push(cleanupFormat)
    }

    if (settingsAPI.onWallpaperChanged) {
      const cleanup4 = settingsAPI.onWallpaperChanged((wallpaperType) => {
        const wallpaperSelector = document.getElementById('wallpaper-selector')
        if (wallpaperSelector && wallpaperSelector.value !== wallpaperType) {
          wallpaperSelector.value = wallpaperType
          updateCustomDropdownDisplays()
        }
      })
      eventCleanupFunctions.push(cleanup4)
    }

    if (settingsAPI.onVerticalTabsChanged) {
      const cleanup4 = settingsAPI.onVerticalTabsChanged((enabled) => {
        const verticalToggle = document.getElementById('vertical-tabs')
        if (verticalToggle && verticalToggle.checked !== enabled) {
          verticalToggle.checked = enabled
        }
      })
      eventCleanupFunctions.push(cleanup4)
    }
  } catch (error) {
    console.error('Settings: Failed to set up event listeners:', error)
  }

  // Initialize sidebar navigation
  initializeSidebarNavigation()

  // Load and display app version
  await loadAppVersion()

  // Populate wallpaper dropdown from wallpaper/defaults/
  await populateWallpaperDropdown()

  // Initialize custom dropdowns
  initializeCustomDropdowns()

  // Get form elements
  const searchEngine = document.getElementById('search-engine')
  const customSearchRow = document.getElementById('custom-search-row')
  const customSearchTemplate = document.getElementById(
    'custom-search-template'
  )
  const customSearchMessage = document.getElementById('custom-search-message')

  const themeToggle = document.getElementById('theme-toggle')
  const showClock = document.getElementById('show-clock')
  const clockFormat = document.getElementById('clock-format')
  const verticalTabs = document.getElementById('vertical-tabs')
  const keepTabsExpanded = document.getElementById('keep-tabs-expanded')
  const wallpaperSelector = document.getElementById('wallpaper-selector')
  const wallpaperFile = document.getElementById('wallpaper-file')
  const wallpaperBrowse = document.getElementById('wallpaper-browse')
  const wallpaperRemove = document.getElementById('wallpaper-remove')
  const clearBrowserCacheBtn = document.getElementById('clear-browser-cache')
  const resetP2PBtn = document.getElementById('reset-p2p')
  const clearP2PCacheBtn = document.getElementById('clear-p2p-cache')
  const deletePrivateUploadsBtn = document.getElementById('delete-private-uploads')

  const autoUpdateEnabled = document.getElementById('auto-update-enabled')
  const checkForUpdatesBtn = document.getElementById('check-for-updates')
  const setDefaultBrowserBtn = document.getElementById('set-default-browser')
  const defaultBrowserHint = document.getElementById('default-browser-hint')
  const memorySaverEnabled = document.getElementById('memory-saver-enabled')
  const memoryExclusionInput = document.getElementById('memory-exclusion-input')
  const addExclusionBtn = document.getElementById('add-exclusion-btn')
  // Handle built-in wallpaper selector change
  wallpaperSelector?.addEventListener('change', async (e) => {
    const selectedValue = e.target.value
    console.log('Built-in wallpaper changed to:', selectedValue)
    await saveSettingToBackend('wallpaper', selectedValue)
  })

  // Handle browse button click
  wallpaperBrowse?.addEventListener('click', () => {
    wallpaperFile.click()
  })

  // Handle remove custom wallpaper
  wallpaperRemove?.addEventListener('click', async () => {
    if (await askFirst({ title: 'Remove custom wallpaper and switch to default?', yes: 'Remove' })) {
      try {
        // Switch back to default wallpaper
        await saveSettingToBackend('wallpaper', 'ten_lakes')

        // Update UI
        wallpaperSelector.value = 'ten_lakes'
        updateCustomDropdownDisplays()
        updateCustomWallpaperUI(false)

        showSettingsSavedMessage('Custom wallpaper removed', 'success')
      } catch (error) {
        console.error('Failed to remove custom wallpaper:', error)
        showSettingsSavedMessage('Failed to remove custom wallpaper', 'error')
      }
    }
  })

  // Handle wallpaper file selection
  wallpaperFile?.addEventListener('change', async (e) => {
    const file = e.target.files[0]
    if (file) {
      try {
        console.log('Selected wallpaper file:', file.name)

        // Check if settingsAPI supports wallpaper upload
        if (!settingsAPI.settings.uploadWallpaper) {
          showSettingsSavedMessage('Wallpaper upload not supported', 'error')
          return
        }

        // Validate file size (max 10MB)
        if (file.size > 10 * 1024 * 1024) {
          showSettingsSavedMessage('File too large. Please select an image smaller than 10MB.', 'error')
          return
        }

        showSettingsSavedMessage('Uploading wallpaper...', 'warning')

        // Read file content using FileReader
        const fileContent = await readFileAsBase64(file)

        // Upload wallpaper using file data
        const result = await settingsAPI.settings.uploadWallpaper({
          name: file.name,
          content: fileContent
        })

        if (result.success) {
          // Update UI to show custom wallpaper is active
          updateCustomWallpaperUI(true)

          showSettingsSavedMessage('Wallpaper uploaded successfully!', 'success')
          console.log('Wallpaper uploaded:', result.path)
        } else {
          showSettingsSavedMessage('Failed to upload wallpaper', 'error')
        }
      } catch (error) {
        console.error('Failed to upload wallpaper:', error)
        showSettingsSavedMessage(`Failed to upload wallpaper: ${error.message}`, 'error')
      }
    }
  })

  // Handle clear cache button
  clearBrowserCacheBtn?.addEventListener('click', async () => {
    if (!settingsAPI?.settings?.clearBrowserCache) return
    if (!(await askFirst({ title: 'Clear browser cache?', text: 'This removes website cache, cookies, and temporary storage.', yes: 'Clear' }))) return

    try {
      clearBrowserCacheBtn.disabled = true
      const res = await settingsAPI.settings.clearBrowserCache()
      showSettingsSavedMessage(res?.message || 'Browser cache cleared', 'success')
    } catch (err) {
      console.error(err)
      showSettingsSavedMessage(`Failed to clear browser cache: ${err.message}`, 'error')
    } finally {
      clearBrowserCacheBtn.disabled = false
    }
  })

  clearP2PCacheBtn?.addEventListener('click', async () => {
    const sure = await askFirst({
      title: 'Clear downloaded P2P cache?',
      text: 'This removes Hyper and IPFS data downloaded from other peers. Your own drives and uploads, folders kept offline, PeerChat rooms and message history are kept.',
      yes: 'Clear'
    })
    if (!sure) return
    await runP2PDataAction(clearP2PCacheBtn, 'Clearing...', async () => {
      const result = await settingsAPI.settings.clearP2PCache()
      if (!result?.success) throw new Error(result?.error || 'Unknown error')
      showSettingsSavedMessage('P2P cache cleared')
    }, 'Unable to clear downloaded P2P cache')
  })

  deletePrivateUploadsBtn?.addEventListener('click', async () => {
    const sure = await askFirst({
      title: 'Delete your private uploads?',
      text: 'Every file you uploaded in private from this computer is deleted, here and on your linked devices, and its space is freed. Private files from your other devices stay. This cannot be undone.',
      yes: 'Delete'
    })
    if (!sure) return
    await runP2PDataAction(deletePrivateUploadsBtn, 'Deleting...', async () => {
      const result = await settingsAPI.settings.deletePrivateUploads()
      if (!result?.success) throw new Error(result?.error || 'Unknown error')
      showSettingsSavedMessage(result.files === 1 ? '1 private file deleted' : `${result.files || 0} private files deleted`)
    }, 'Unable to delete private uploads')
  })

  resetP2PBtn?.addEventListener('click', async () => {
    const choice = await openResetP2PModal() // { confirmed, resetIdentities }
    if (!choice?.confirmed) return

    try {
      resetP2PBtn.disabled = true
      const res = await settingsAPI.settings.resetP2P({ resetIdentities: !!choice.resetIdentities })
      showSettingsSavedMessage(res?.message || 'P2P data reset', 'success')
    } catch (err) {
      console.error(err)
      showSettingsSavedMessage(`Failed to reset P2P data: ${err.message}`, 'error')
    } finally {
      resetP2PBtn.disabled = false
      // What is left, after a reset that worked or one that stopped halfway.
      loadP2PStorage()
    }
  })

  // Add change listeners for form elements
  searchEngine?.addEventListener('change', async (e) => {
    const value = e.target.value
    console.log('Search engine changed (UI):', value)

    if (value === 'custom') {
      // Show inline input/modal, but do NOT save the engine yet
      if (customSearchRow) customSearchRow.style.display = ''
      // optional UX: prefill from existing template and focus
      customSearchTemplate?.focus()
      customSearchTemplate?.select?.()
      return // do NOT call settings.set('searchEngine', 'custom') yet
    }

    // For all non-custom engines, persist immediately and hide the row
    await saveSettingToBackend('searchEngine', value)
    if (customSearchRow) customSearchRow.style.display = 'none'
  })

  customSearchTemplate?.addEventListener('input', async () => {
    const tpl = customSearchTemplate.value.trim()
    const state = validateSearchTemplate(tpl)

    const isBuiltIn = await isBuiltInSearchEngine(tpl)

    if (isBuiltIn) {
      state.valid = false
      state.reason = 'This search engine already exists in the browser.'
    }

    setTemplateFieldState(customSearchTemplate, customSearchMessage, state)
  })

  // Save custom search template on Enter
  customSearchTemplate?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return
    const tpl = customSearchTemplate.value.trim()
    const state = validateSearchTemplate(tpl)

    const isBuiltIn = await isBuiltInSearchEngine(tpl)

    if (isBuiltIn) {
      state.valid = false
      state.reason = 'This search engine already exists in the browser.'
    }
    setTemplateFieldState(customSearchTemplate, customSearchMessage, state)
    if (!state.valid) return

    // 🚫 Check for built-in search engines
    if (isBuiltIn) {
      customSearchMessage.style.display = 'block'
      customSearchMessage.textContent = 'This search engine already exists in the browser.'
      return
    }

    try {
      // Save template first
      await saveSettingToBackend('customSearchTemplate', tpl)
      // Then set engine to custom (only now)
      if (searchEngine && searchEngine.value !== 'custom') {
        searchEngine.value = 'custom'
      }
      await saveSettingToBackend('searchEngine', 'custom')

      // ✅ Hide the helper message once successfully set
      customSearchMessage.textContent = ''
      customSearchMessage.style.display = 'none'

      if (customSearchRow) customSearchRow.style.display = ''
      showSettingsSavedMessage('Custom search template saved', 'success')
    } catch (err) {
      console.error(err)
      showSettingsSavedMessage('Failed to save custom template', 'error')
    }
  })

  themeToggle?.addEventListener('change', async (e) => {
    console.log('Theme changed:', e.target.value)

    // Apply theme immediately for instant feedback
    applyThemeImmediately(e.target.value)

    await saveSettingToBackend('theme', e.target.value)
  })

  showClock?.addEventListener('change', async (e) => {
    console.log('Show clock changed:', e.target.checked)
    await saveSettingToBackend('showClock', e.target.checked)
  })

  clockFormat?.addEventListener('change', async (e) => {
    console.log('Clock format changed:', e.target.value)
    await saveSettingToBackend('clockFormat', e.target.value)
  })

  // With AI off the switch does not move: it says why instead.
  const showAiBar = document.getElementById('show-ai-bar')
  showAiBar?.addEventListener('click', (e) => {
    if (!isAiOff()) return
    e.preventDefault()
    document.getElementById('show-ai-bar-note').hidden = false
  })
  showAiBar?.addEventListener('change', async (e) => {
    aiBarWanted = e.target.checked
    await saveSettingToBackend('showAiBar', aiBarWanted)
  })
  document.getElementById('show-ai-bar-llm')?.addEventListener('click', (e) => {
    e.preventDefault()
    navigateToSection('llm')
  })

  verticalTabs?.addEventListener('change', async (e) => {
    const enabled = e.target.checked
    console.log('Vertical tabs changed:', enabled)
    await saveSettingToBackend('verticalTabs', enabled)
    try {
      if (enabled) {
        settingsAPI.hideTabComponents?.()
      } else {
        settingsAPI.loadTabComponents?.()
      }
    } catch (err) {
      console.error('Failed to toggle tab components:', err)
    }
  })

  keepTabsExpanded?.addEventListener('change', async (e) => {
    const keepExpanded = e.target.checked
    console.log('Keep tabs expanded changed:', keepExpanded)
    await saveSettingToBackend('keepTabsExpanded', keepExpanded)
  })

  addExclusionBtn?.addEventListener('click', async () => {
    const val = memoryExclusionInput?.value.trim()
    if (!val) return

    let processedVal = val
    try {
      if (val.startsWith('http')) {
        const url = new URL(val)
        processedVal = url.origin + url.pathname
      }
    } catch (e) {}

    if (!memoryExclusionsList.includes(processedVal)) {
      memoryExclusionsList.push(processedVal)
      renderExclusionList()
      await saveSettingToBackend('memorySaverExclusions', memoryExclusionsList)
    }
    if (memoryExclusionInput) memoryExclusionInput.value = ''
  })

  memoryExclusionInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && addExclusionBtn) {
      addExclusionBtn.click()
    }
  })

  autoUpdateEnabled?.addEventListener('change', async (e) => {
    await saveSettingToBackend('autoUpdateEnabled', e.target.checked)
  })

  // Peer Stat Display: where it shows, which screens, and message text.
  setupStatDisplay()

  const refreshDefaultBrowserRow = async () => {
    if (!setDefaultBrowserBtn || !settingsAPI?.settings?.getDefaultBrowserStatus) return
    try {
      const { isDefault, support } = await settingsAPI.settings.getDefaultBrowserStatus()
      // Only disabled once it is already true. A button that cannot explain
      // itself is indistinguishable from a broken one.
      setDefaultBrowserBtn.disabled = isDefault
      setDefaultBrowserBtn.textContent = isDefault ? 'Default Browser' : 'Set as Default'
      if (defaultBrowserHint) {
        defaultBrowserHint.textContent = isDefault
          ? 'Peersky opens links from other apps'
          : support === 'unavailable'
            ? 'Only the installed Peersky can be the default browser'
            : support === 'system-settings'
              ? 'Choose Peersky in your system settings'
              : 'Open links from other apps in Peersky'
      }
    } catch (err) {
      console.warn('Could not read default browser status', err)
    }
  }
  refreshDefaultBrowserRow()
  if (setDefaultBrowserBtn) window.addEventListener('focus', refreshDefaultBrowserRow)

  setDefaultBrowserBtn?.addEventListener('click', async () => {
    if (!settingsAPI?.settings?.setAsDefaultBrowser) return
    try {
      setDefaultBrowserBtn.disabled = true
      const result = await settingsAPI.settings.setAsDefaultBrowser()
      if (result?.isDefault) {
        showSettingsSavedMessage('Peersky is now your default browser.', 'success')
      } else if (result?.support === 'unavailable') {
        showSettingsSavedMessage('This is a dev run. Only the installed Peersky can be the default browser.', 'error')
      } else if (result?.support === 'system-settings') {
        showSettingsSavedMessage('Pick Peersky under default apps in your system settings.', 'success')
      } else if (result?.error) {
        showSettingsSavedMessage(`Could not set Peersky as default: ${result.error}`, 'error')
      } else {
        showSettingsSavedMessage('Asked macOS to make Peersky the default. Confirm in the system dialog, which can open behind this window.', 'success')
      }
    } catch (err) {
      showSettingsSavedMessage(`Could not set Peersky as default: ${err.message}`, 'error')
    } finally {
      await refreshDefaultBrowserRow()
    }
  })

  checkForUpdatesBtn?.addEventListener('click', async () => {
    if (!settingsAPI?.settings?.checkForUpdates) return
    try {
      checkForUpdatesBtn.disabled = true
      checkForUpdatesBtn.textContent = 'Checking...'
      const status = await settingsAPI.settings.checkForUpdates()
      if (status === 'up-to-date') {
        showSettingsSavedMessage('You are on the latest version!', 'success')
      } else if (status === 'update-available') {
        showSettingsSavedMessage('Update is ready. Follow the prompt to restart.', 'success')
      } else if (status === 'error' || status === 'timeout') {
        showSettingsSavedMessage('Could not check for updates. Please try again later.', 'error')
      } else if (status === 'not-initialized') {
        showSettingsSavedMessage('Still starting up. Try again in a moment.', 'error')
      } else {
        showSettingsSavedMessage('Update check triggered.', 'success')
      }
    } catch (err) {
      console.error(err)
      showSettingsSavedMessage(`Update check failed: ${err.message}`, 'error')
    } finally {
      checkForUpdatesBtn.disabled = false
      checkForUpdatesBtn.textContent = 'Check for Updates'
    }
  })

  memorySaverEnabled?.addEventListener('change', async (e) => {
    const enabled = e.target.checked
    await saveSettingToBackend('memorySaverEnabled', enabled)
    const exclusionsSection = document.getElementById('memory-exclusions-section')
    if (exclusionsSection) {
      exclusionsSection.style.display = enabled ? '' : 'none'
    }
  })

  // Initialize custom wallpaper UI state
  updateCustomWallpaperUI(false)

  // Initialize LLM settings handlers
  initializeLLMSettings()

  // Load settings from backend
  loadSettingsFromBackend()
})

function loadDefaultSettings () {
  const searchEngine = document.getElementById('search-engine')
  const themeToggle = document.getElementById('theme-toggle')
  const showClock = document.getElementById('show-clock')
  const verticalTabs = document.getElementById('vertical-tabs')
  const keepTabsExpanded = document.getElementById('keep-tabs-expanded')
  const wallpaperSelector = document.getElementById('wallpaper-selector')

  if (searchEngine) searchEngine.value = 'duckduckgo_noai'
  if (themeToggle) themeToggle.value = 'dark'
  if (showClock) showClock.checked = true
  if (verticalTabs) verticalTabs.checked = false
  if (keepTabsExpanded) keepTabsExpanded.checked = false
  if (wallpaperSelector) wallpaperSelector.value = 'ten_lakes'

  const autoUpdateEnabled = document.getElementById('auto-update-enabled')
  const memorySaverEnabled = document.getElementById('memory-saver-enabled')
  if (autoUpdateEnabled) autoUpdateEnabled.checked = true
  if (memorySaverEnabled) memorySaverEnabled.checked = false
  const exclusionsSection = document.getElementById('memory-exclusions-section')
  if (exclusionsSection) exclusionsSection.style.display = 'none'
}

// Load settings from backend
async function loadSettingsFromBackend () {
  if (!settingsAPI?.settings) {
    console.warn('Settings: API not available, using defaults')
    loadDefaultSettings()
    return
  }

  try {
    const settings = await settingsAPI.settings.getAll()
    populateFormFields(settings)
  } catch (error) {
    console.error('Settings: Failed to load settings:', error)
    showSettingsSavedMessage(`Failed to load settings: ${error.message}`, 'error')
    loadDefaultSettings()
  }
}

// Populate form fields with settings data
function populateFormFields (settings) {
  const searchEngine = document.getElementById('search-engine')
  const customSearchRow = document.getElementById('custom-search-row')
  const customSearchTemplate = document.getElementById(
    'custom-search-template'
  )
  const customSearchMessage = document.getElementById('custom-search-message')

  const themeToggle = document.getElementById('theme-toggle')
  const showClock = document.getElementById('show-clock')
  const clockFormat = document.getElementById('clock-format')
  const verticalTabs = document.getElementById('vertical-tabs')
  const keepTabsExpanded = document.getElementById('keep-tabs-expanded')
  const wallpaperSelector = document.getElementById('wallpaper-selector')
  const autoUpdateEnabled = document.getElementById('auto-update-enabled')
  const memorySaverEnabled = document.getElementById('memory-saver-enabled')

  if (searchEngine && settings.searchEngine) {
    searchEngine.value = settings.searchEngine
  }

  // Show/hide the custom row based on saved engine
  if (customSearchRow) {
    customSearchRow.style.display =
      settings.searchEngine === 'custom' ? '' : 'none'
  }

  // Prefill template input
  if (customSearchTemplate) {
    const tpl = settings.customSearchTemplate || 'https://duckduckgo.com/?q=%s'
    customSearchTemplate.value = tpl

    const state = validateSearchTemplate(tpl)

    // Apply only visual input state (valid/invalid)…
    customSearchTemplate.classList.remove('invalid', 'valid')
    if (state.valid) customSearchTemplate.classList.add('valid')
    else customSearchTemplate.classList.add('invalid')

    // …and control the message based on whether the engine is already set
    // If engine is already 'custom' and template is valid, HIDE the message.
    if (settings.searchEngine === 'custom' && state.valid) {
      customSearchMessage.textContent = ''
      customSearchMessage.classList.remove('error', 'success')
      customSearchMessage.style.display = 'none'
    } else {
      // Otherwise show the neutral hint (not the success text)
      customSearchMessage.style.display = ''
      customSearchMessage.classList.remove('error', 'success')
      customSearchMessage.innerHTML = 'Please include a placeholder for the search term. If none, the browser will automatically add a search query parameter <code>?q=</code>.'
    }
  }

  if (themeToggle && settings.theme) {
    themeToggle.value = settings.theme

    // Apply theme immediately on page load (no transition disabling for settings)
    applyThemeImmediately(settings.theme)
  }
  if (showClock && typeof settings.showClock === 'boolean') {
    showClock.checked = settings.showClock
  }
  aiBarWanted = settings.showAiBar !== false
  showAiBarSetting()
  if (clockFormat && settings.clockFormat) {
    clockFormat.value = settings.clockFormat
  }
  if (verticalTabs && typeof settings.verticalTabs === 'boolean') {
    verticalTabs.checked = settings.verticalTabs
  }
  if (keepTabsExpanded && typeof settings.keepTabsExpanded === 'boolean') {
    keepTabsExpanded.checked = settings.keepTabsExpanded
  }

  if (autoUpdateEnabled && typeof settings.autoUpdateEnabled === 'boolean') {
    autoUpdateEnabled.checked = settings.autoUpdateEnabled
  }
  if (settings.statDisplay && typeof settings.statDisplay === 'object') {
    statDisplay = { ...statDisplay, ...settings.statDisplay }
    showStatDisplay()
    if (statDisplay.enabled) loadStatTargets()
  }
  if (memorySaverEnabled && typeof settings.memorySaverEnabled === 'boolean') {
    memorySaverEnabled.checked = settings.memorySaverEnabled
  }
  if (memorySaverEnabled) {
    const exclusionsSection = document.getElementById('memory-exclusions-section')
    if (exclusionsSection) {
      exclusionsSection.style.display = memorySaverEnabled.checked ? '' : 'none'
    }
  }

  if (settings.memorySaverExclusions && Array.isArray(settings.memorySaverExclusions)) {
    memoryExclusionsList = [...settings.memorySaverExclusions]
    renderExclusionList()
  }

  if (wallpaperSelector && settings.wallpaper) {
    // Only set built-in wallpaper values, ignore custom
    if (settings.wallpaper !== 'custom') {
      wallpaperSelector.value = settings.wallpaper
    } else {
      // For custom wallpaper, show custom UI but keep built-in selector unchanged
      updateCustomWallpaperUI(true)
    }
  }

  // Populate LLM settings (supports both Ollama and OpenRouter)
  if (settings.llm) {
    const llmEnabled = document.getElementById('llm-enabled')
    const llmConfig = document.getElementById('llm-config')
    const ollamaUrl = document.getElementById('ollama-url')
    const apiKey = document.getElementById('api-key')
    const ollamaModel = document.getElementById('ollama-model')

    if (llmEnabled) {
      llmEnabled.checked = settings.llm.enabled || false
      if (llmConfig) {
        llmConfig.style.display = settings.llm.enabled ? 'block' : 'none'
      }
      const memoryRow = document.getElementById('llm-memory-row')
      if (memoryRow) memoryRow.hidden = !settings.llm.enabled
      const clearRow = document.getElementById('llm-memory-clear-row')
      if (clearRow) clearRow.hidden = !settings.llm.enabled
    }

    if (ollamaUrl && settings.llm.baseURL) {
      ollamaUrl.value = settings.llm.baseURL
    }

    if (apiKey && settings.llm.apiKey) {
      // Mask API key if it's not 'ollama'
      if (settings.llm.apiKey !== 'ollama') {
        apiKey.type = 'password'
        apiKey.value = settings.llm.apiKey
      } else {
        apiKey.type = 'text'
        apiKey.value = settings.llm.apiKey
      }
    }

    if (ollamaModel && settings.llm.model) {
      ollamaModel.value = settings.llm.model
    }

    const llmMemoryEnabled = document.getElementById('llm-memory-enabled')
    if (llmMemoryEnabled) {
      llmMemoryEnabled.checked = settings.llm.memoryEnabled || false
    }
    const llmMeshMemory = document.getElementById('llm-mesh-memory')
    if (llmMeshMemory) llmMeshMemory.checked = settings.llm.meshMemory === true && settings.llm.memoryEnabled === true
    showMeshMemoryRow()

    // Saved without a provider: from before the built-in engine, so the
    // server above, as the main process reads it.
    const provider = setLLMProvider(settings.llm.provider === 'builtin' ? 'builtin' : 'custom')
    const builtinModel = document.getElementById('llm-builtin-model')
    if (builtinModel) {
      builtinModel.value = typeof settings.llm.builtinModel === 'string' ? settings.llm.builtinModel : ''
    }
    // The picture model, speech to text model and voice: ai-media-settings.js
    // shows them and sets these fields when one is chosen.
    for (const [id, key] of LLM_MEDIA_FIELDS) {
      const input = document.getElementById(id)
      if (input) input.value = typeof settings.llm[key] === 'string' ? settings.llm[key] : ''
    }

    // ai-mesh-settings.js draws the built-in engine and the AI mesh from these.
    document.dispatchEvent(new CustomEvent('llm-settings-loaded', {
      detail: { enabled: !!settings.llm.enabled, provider, builtinModel: builtinModel?.value || '' }
    }))
  }

  // Update custom dropdown displays after loading settings
  updateCustomDropdownDisplays()

  // Remove any remaining loader
  const loader = document.getElementById('theme-loader')
  if (loader) {
    loader.style.opacity = '0'
    setTimeout(() => loader.remove(), 200)
  }

  console.log('Form fields populated with settings')
}

async function saveSettingToBackend (key, value) {
  if (!settingsAPI?.settings) {
    console.warn('Settings: API not available, setting not saved:', key, value)
    showSettingsSavedMessage('Settings not available', 'error')
    return
  }

  try {
    const result = await settingsAPI.settings.set(key, value)

    // Create user-friendly success messages
    const successMessages = {
      searchEngine: 'Search engine updated successfully!',
      customSearchTemplate: 'Custom template updated successfully!',
      theme: 'Theme updated successfully!',
      showClock: 'Clock setting updated successfully!',
      showAiBar: 'Local AI bar setting updated successfully!',
      clockFormat: 'Clock format updated successfully!',
      wallpaper: 'Wallpaper updated successfully!',
      verticalTabs: 'Vertical tabs setting updated successfully!',
      keepTabsExpanded: 'Tabs setting updated successfully!',
      autoUpdateEnabled: 'Automatic updates setting updated successfully!',
      statDisplay: 'Peer Stat Display updated successfully!',
      memorySaverEnabled: 'Memory saver setting updated successfully!',
      memorySaverExclusions: 'Memory saver sites updated successfully!',
      llm: 'AI settings updated successfully!'
    }

    // Never the setting's own name in the code: turning AI off said "llm
    // updated successfully!".
    const message = successMessages[key] || 'Settings updated successfully!'
    showSettingsSavedMessage(message, 'success')
    return result
  } catch (error) {
    console.error('Settings: Failed to save setting:', error)

    // Create user-friendly error messages
    const errorMessages = {
      searchEngine: 'Failed to save search engine setting',
      customSearchTemplate: 'Failed to save custom template',
      theme: 'Failed to save theme setting',
      showClock: 'Failed to save clock setting',
      showAiBar: 'Failed to save Local AI bar setting',
      wallpaper: 'Failed to save wallpaper setting',
      verticalTabs: 'Failed to save vertical tabs setting'
    }

    const errorMessage = errorMessages[key] || `Failed to save ${key} setting`
    showSettingsSavedMessage(`${errorMessage}: ${error.message}`, 'error')

    // Reload settings to sync UI with backend state
    await loadSettingsFromBackend()
    throw error
  }
}

async function resetSettingsToDefaults () { // eslint-disable-line no-unused-vars
  if (!settingsAPI?.settings) {
    console.warn('Settings: API not available, cannot reset settings')
    showSettingsSavedMessage('Settings not available', 'error')
    return
  }

  if (!(await askFirst({ title: 'Are you sure you want to reset all settings to defaults?', text: 'This cannot be undone.', yes: 'Reset' }))) {
    return
  }

  try {
    const result = await settingsAPI.settings.reset()
    await loadSettingsFromBackend()
    showSettingsSavedMessage('Settings have been reset to defaults', 'success')
    return result
  } catch (error) {
    console.error('Settings: Failed to reset settings:', error)
    showSettingsSavedMessage(`Failed to reset settings: ${error.message}`, 'error')
    throw error
  }
}

// Apply theme immediately to current page for instant feedback
function applyThemeImmediately (themeName) {
  try {
    // Set theme attribute FIRST for immediate variable updates
    document.documentElement.setAttribute('data-theme', themeName)

    // Remove old theme classes (legacy support)
    document.documentElement.classList.remove(...Array.from(document.documentElement.classList).filter(c => c.startsWith('theme-')))

    console.log('Theme applied immediately:', themeName)
  } catch (error) {
    console.error('Failed to apply theme immediately:', error)
  }
}

// Sidebar navigation functionality for page switching
function initializeSidebarNavigation () {
  const navItems = document.querySelectorAll('.nav-item')

  // Handle nav clicks for page switching
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      const sectionName = item.getAttribute('data-section')

      // If no data-section attribute, allow normal navigation (for external links like bookmarks)
      if (!sectionName) {
        return // Allow default behavior
      }

      e.preventDefault()
      navigateToSection(sectionName)
    })
  })

  // Parse URL subpath and navigate to appropriate section
  const targetSection = sectionForLocation(window.location)

  // An old link, such as one to Archive, shows the section's address now.
  if (SECTION_ALIASES.has(requestedSection(window.location))) {
    try {
      window.history.replaceState({ section: targetSection }, '', `peersky://settings/${targetSection}`)
    } catch (_) {}
  }

  // Update UI to show the determined section (don't trigger navigation on page load)
  updateSectionUI(targetSection)

  // Handle browser back/forward navigation
  window.addEventListener('popstate', (event) => {
    const fromHistory = event.state && event.state.section
    updateSectionUI(fromHistory
      ? SECTION_ALIASES.get(fromHistory) || fromHistory
      : sectionForLocation(window.location))
  })

  // Back on a settings tab left on P2P data, its numbers are read again.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (document.getElementById('p2p-data-section')?.classList.contains('active')) loadP2PStorage()
  })
}

// Sections under an old name, so a link made before a rename still opens
// them. Archive is P2P data now.
const SECTION_ALIASES = new Map([['archive', 'p2p-data']])

// The section an address asks for, as peersky://settings/<name> or #<name>.
// Read the hash on its own: pathname is "/" for peersky://settings#name, so
// "pathname || hash" never reached it and every #section deep link opened
// Appearance.
function requestedSection ({ pathname = '', href = '', hash = '' } = {}) {
  const subpath = pathname.match(/\/settings\/([\w-]+)/) || href.match(/\/settings\/([\w-]+)/)
  return subpath ? subpath[1] : hash.replace('#', '')
}

// The section to show for an address, under its name now, or Appearance when
// the address names none on this page.
function sectionForLocation (location) {
  const requested = requestedSection(location)
  const section = SECTION_ALIASES.get(requested) || requested
  return section && isKnownSection(section) ? section : 'appearance'
}

// Navigate to a specific settings section
function navigateToSection (sectionName) {
  // Prevent rapid successive navigation attempts
  if (navigationInProgress) {
    return
  }

  const targetURL = `peersky://settings/${sectionName}`

  // Check if we're already on the target URL to avoid unnecessary reloads
  const currentURL = window.location.href.split('#')[0] // Remove any hash
  if (currentURL === targetURL) {
    updateSectionUI(sectionName)
    return
  }

  // Set navigation lock
  navigationInProgress = true
  setTimeout(() => { navigationInProgress = false }, 300)

  // Swap sections in place; pushState keeps the URL proper without a reload.
  try {
    window.history.pushState({ section: sectionName }, '', targetURL)
  } catch (_) {
    window.location.href = targetURL
    return
  }
  updateSectionUI(sectionName)
}

// Update the UI to show the correct section (separated for reuse)
function updateSectionUI (sectionName) {
  const navItems = document.querySelectorAll('.nav-item')
  const pages = document.querySelectorAll('.settings-page')
  const targetPageId = sectionName + '-section'

  // Update active nav item
  navItems.forEach(nav => nav.classList.remove('active'))
  const targetNavItem = document.querySelector(`[data-section="${sectionName}"]`)
  if (targetNavItem) {
    targetNavItem.classList.add('active')
  }

  // Show corresponding page
  pages.forEach(page => page.classList.remove('active'))
  const targetPage = document.getElementById(targetPageId)
  if (targetPage) {
    targetPage.classList.add('active')
  }

  // Load data for the P2P data section, called Archive before
  if (sectionName === 'p2p-data') {
    loadArchiveData()
    loadP2PStorage()
    loadKeptFolders()

    // Attach export button handler
    const exportBtn = document.getElementById('export-archive-btn')
    if (exportBtn && !exportBtn.dataset.bound) {
      exportBtn.addEventListener('click', () => exportArchiveData())
      exportBtn.dataset.bound = 'true'
    }

    // Attach clear button handler
    const clearBtn = document.getElementById('clear-archive-btn')
    if (clearBtn && !clearBtn.dataset.bound) {
      clearBtn.addEventListener('click', async () => {
        const filter = document.getElementById('export-time-filter')?.value || 'all'
        const isAll = filter === 'all'
        const title = isAll ? 'Clear everything from these lists?' : 'Clear the entries from the selected time range?'
        if (!(await askFirst({ title, text: 'The P2P data itself stays. This cannot be undone.', yes: 'Clear' }))) return
        const now = Date.now()
        const durations = { '15m': 15 * 60 * 1000, '1h': 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000, '1w': 7 * 24 * 60 * 60 * 1000 }
        const cutoff = isAll ? 0 : now - (durations[filter] || 0)
        try {
          const result = await settingsAPI.settings.clearArchive(cutoff)
          if (!result || result.success === false) {
            const errorMsg = result && result.error ? String(result.error) : 'Unknown error'
            showSettingsSavedMessage('Failed to clear the lists: ' + errorMsg, 'error')
            return
          }
          loadArchiveData()
          showSettingsSavedMessage(isAll ? 'Lists cleared' : 'Entries from that time range cleared')
        } catch (err) {
          const errorMsg = err && err.message ? err.message : String(err)
          showSettingsSavedMessage('Failed to clear the lists: ' + errorMsg, 'error')
        }
      })
      clearBtn.dataset.bound = 'true'
    }

    // Attach time filter change handler
    const timeFilter = document.getElementById('export-time-filter')
    if (timeFilter && !timeFilter.dataset.bound) {
      timeFilter.addEventListener('change', () => {
        loadArchiveData()
        updateClearBtnLabel()
      })
      timeFilter.dataset.bound = 'true'
    }
    updateClearBtnLabel()
  }
}

function updateClearBtnLabel () {
  const filter = document.getElementById('export-time-filter')?.value || 'all'
  const clearBtn = document.getElementById('clear-archive-btn')
  if (clearBtn) clearBtn.textContent = filter === 'all' ? 'Clear All' : 'Clear'
}

// How much space P2P data takes, read again each time P2P data opens. The
// main process adds up the folders, so a big store keeps the numbers from
// before, or "Calculating...", on screen a little longer and holds up nothing
// else. An answer to an older request never replaces a newer one.
let p2pStorageRequest = 0
async function loadP2PStorage () {
  const total = document.getElementById('p2p-storage-total')
  if (!total || !settingsAPI?.settings?.getP2PStorage) return
  const request = ++p2pStorageRequest
  try {
    const storage = await settingsAPI.settings.getP2PStorage()
    if (request !== p2pStorageRequest) return
    total.textContent = formatStorageSize(storage?.total)
    for (const cell of document.querySelectorAll('[data-storage-part]')) {
      cell.textContent = formatStorageSize(storage?.parts?.[cell.dataset.storagePart])
    }
  } catch (error) {
    if (request !== p2pStorageRequest) return
    console.error('Failed to measure P2P data:', error)
    total.textContent = 'Could not be measured'
    for (const cell of document.querySelectorAll('[data-storage-part]')) cell.textContent = '-'
  }
}

// A button of P2P data that frees space: busy while it runs, and the numbers
// read again after, whether it worked or stopped halfway.
async function runP2PDataAction (button, busyText, action, failure) {
  const label = button.textContent
  button.disabled = true
  button.textContent = busyText
  try {
    await action()
  } catch (err) {
    console.error(err)
    showSettingsSavedMessage(`${failure}: ${err.message}`, 'error')
  } finally {
    button.disabled = false
    button.textContent = label
    loadP2PStorage()
    loadKeptFolders()
  }
}

// The hyper:// folders kept on this computer, with their size and a Remove.
const KEPT_FOLDER_STATUS = { available: 'Available offline', downloading: 'Downloading for offline use', waiting: 'Waiting for its drive' }
let keptFoldersRequest = 0
let keptFoldersTimer = null
async function loadKeptFolders () {
  const list = document.getElementById('kept-folders')
  if (!list || !settingsAPI?.settings?.getKeptFolders) return
  const request = ++keptFoldersRequest
  clearTimeout(keptFoldersTimer)
  let folders
  try {
    folders = (await settingsAPI.settings.getKeptFolders())?.folders || []
  } catch (error) {
    console.error('Failed to read offline folders:', error)
    folders = null
  }
  if (request !== keptFoldersRequest) return
  const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text })
  if (!folders?.length) {
    list.replaceChildren(make('li', 'p2p-storage-about', folders ? 'No folders are kept offline.' : 'Unable to read offline folders.'))
    return
  }
  // Read again while one downloads, so its size and status follow it.
  if (folders.some((folder) => folder.status === 'downloading') && document.getElementById('p2p-data-section')?.classList.contains('active')) {
    keptFoldersTimer = setTimeout(loadKeptFolders, 3000)
  }
  list.replaceChildren(...folders.map((folder) => {
    const row = make('li', 'p2p-storage-part kept-folder')
    const text = make('div', 'kept-folder-text')
    text.append(make('div', 'p2p-storage-name', folder.name || folder.url))
    const size = Number.isFinite(folder.byteLength) ? formatStorageSize(folder.byteLength) : ''
    text.append(make('div', 'p2p-storage-about', [KEPT_FOLDER_STATUS[folder.status], size].filter(Boolean).join(' - ')))
    text.append(make('div', 'p2p-storage-about archive-hash', folder.url))
    const remove = make('button', 'btn btn-secondary', 'Remove')
    remove.type = 'button'
    remove.setAttribute('aria-label', `Remove ${folder.name || 'this folder'}`)
    remove.addEventListener('click', async () => {
      const sure = await askFirst({
        title: 'Remove offline copy?',
        text: `${folder.name || 'This folder'} stays available from peers, but its downloaded files are removed from this computer, and any songs PeerTunes took from it leave PeerTunes.`,
        yes: 'Remove'
      })
      if (!sure) return
      await runP2PDataAction(remove, 'Removing...', async () => {
        const result = await settingsAPI.settings.removeKeptFolder({ driveKey: folder.driveKey, path: folder.path })
        if (!result?.ok) throw new Error(result?.error || 'Unknown error')
        showSettingsSavedMessage('Offline copy removed')
      }, 'Unable to update the offline folder')
    })
    row.append(text, remove)
    return row
  }))
}

function formatStorageSize (bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const KB = 1024
  const MB = KB * 1024
  const GB = MB * 1024
  if (bytes < KB) return `${bytes} B`
  // Each unit as it will read once rounded, so 1023.8 KB says 1.0 MB, not 1024 KB.
  if (Math.round(bytes / KB) < 1024) return `${Math.round(bytes / KB)} KB`
  if (Number((bytes / MB).toFixed(1)) < 1024) return `${(bytes / MB).toFixed(1)} MB`
  return `${(bytes / GB).toFixed(2)} GB`
}

// Read the sections off the page so a new one cannot be missed here.
function isKnownSection (name) {
  return [...document.querySelectorAll('.settings-page')]
    .some((page) => page.id === `${name}-section`)
}

// Load and display app version
async function loadAppVersion () {
  const elements = ['app-version', 'about-version']
    .map((id) => document.getElementById(id))
    .filter(Boolean)
  if (!elements.length) return

  try {
    const version = await settingsAPI.settings.getVersion()
    for (const el of elements) el.textContent = `v${version}`
  } catch (error) {
    console.error('Failed to load app version:', error)
    for (const el of elements) el.textContent = 'Unknown'
  }
}

// ---------------------------------------------------------------- Peer Stat Display

const STAT_SCREENS = ['birds', 'peerchat', 'ai', 'music', 'transfers', 'clock']
const STAT_SETS = { all: STAT_SCREENS, clock: ['clock'], birds: ['birds'], messages: ['peerchat'], ai: ['ai'], music: ['music'], transfers: ['transfers'] }
let statDisplay = { enabled: false, target: '', screens: 'all', custom: STAT_SCREENS.slice(), previews: false }
let statTargets = []
// Why there are no boards, or why the one picked is not on, from PeerSky.
let statNote = ''

// The screens that show: the AI mesh's only while AI is on.
function statChosen () {
  const names = statDisplay.screens === 'custom' ? statDisplay.custom : (STAT_SETS[statDisplay.screens] || STAT_SCREENS)
  return names.filter((name) => name !== 'ai' || !isAiOff())
}

function showStatDisplay () {
  const byId = (id) => document.getElementById(id)
  if (!byId('stat-display-enabled')) return
  const on = statDisplay.enabled === true
  byId('stat-display-enabled').checked = on
  byId('stat-display-target-row').hidden = !on
  byId('stat-display-screens-row').hidden = !on
  byId('stat-display-custom-row').hidden = !on || statDisplay.screens !== 'custom'
  byId('stat-display-previews-row').hidden = !on || !statChosen().includes('peerchat')
  byId('stat-display-previews').checked = statDisplay.previews === true
  // With AI off the AI mesh choice is hidden, and the clock shows instead,
  // in the hidden input too: the page's pass over every list reads it.
  const shown = statDisplay.screens === 'ai' && isAiOff() ? 'clock' : statDisplay.screens
  byId('stat-display-screens').value = shown
  const screensSelect = byId('stat-display-screens-select')
  const option = screensSelect.querySelector(`.select-option[data-value="${shown}"]`)
  if (option) {
    const display = screensSelect.querySelector('.select-display')
    display.textContent = option.textContent
    display.dataset.value = shown
    screensSelect.querySelectorAll('.select-option').forEach((o) => o.classList.toggle('selected', o === option))
  }
  const boxes = [...document.querySelectorAll('#stat-display-custom-row input[data-screen]')]
  boxes.forEach((box) => { box.checked = statDisplay.custom.includes(box.dataset.screen) })
  // One screen always stays, of those showing.
  const showing = boxes.filter((box) => box.checked && (box.dataset.screen !== 'ai' || !isAiOff()))
  boxes.forEach((box) => { box.disabled = showing.length === 1 && showing[0] === box })
  showStatTarget()
}

function showStatTarget () {
  const select = document.getElementById('stat-display-target-select')
  const hint = document.getElementById('stat-display-target-hint')
  if (!select) return
  const display = select.querySelector('.select-display')
  const current = statTargets.find((t) => t.value === statDisplay.target)
  if (current) display.textContent = current.label
  else if (statTargets.length) display.textContent = 'Pick a display'
  display.dataset.value = statDisplay.target
  select.querySelectorAll('.select-option').forEach((o) => o.classList.toggle('selected', o.dataset.value === statDisplay.target))
  if (statNote) hint.textContent = statNote
  else if (statDisplay.target.startsWith('board:')) hint.textContent = 'Press BOOT on the board for the next screen.'
  else if (current?.inWindow) hint.textContent = 'It shows in a window, as PeerSky is on this monitor. Press Esc on it to close it, or Space for the next screen.'
  else if (statDisplay.target) hint.textContent = 'Press Esc on it to close it, or Space for the next screen.'
  else hint.textContent = ''
}

async function saveStatDisplay (changes) {
  statDisplay = { ...statDisplay, ...changes }
  showStatDisplay()
  await saveSettingToBackend('statDisplay', statDisplay)
}

// The monitors and boards there are now. Nothing shows until one is
// picked here.
async function loadStatTargets () {
  const select = document.getElementById('stat-display-target-select')
  if (!select || !settingsAPI?.settings?.statDisplayTargets) return
  let result = null
  try {
    result = await settingsAPI.settings.statDisplayTargets()
  } catch (error) {
    console.error('Failed to list displays:', error)
  }
  statTargets = Array.isArray(result?.targets) ? result.targets : []
  statNote = typeof result?.note === 'string' ? result.note : ''
  const dropdown = select.querySelector('.select-dropdown')
  dropdown.textContent = ''
  for (const target of statTargets) {
    const option = document.createElement('div')
    option.className = 'select-option'
    option.dataset.value = target.value
    option.textContent = target.label
    option.addEventListener('click', (e) => {
      e.stopPropagation()
      select.classList.remove('open')
      if (target.value !== statDisplay.target) saveStatDisplay({ target: target.value })
    })
    dropdown.appendChild(option)
  }
  if (!statTargets.length) select.querySelector('.select-display').textContent = 'No display found'
  showStatTarget()
}

function setupStatDisplay () {
  const enabled = document.getElementById('stat-display-enabled')
  if (!enabled) return
  enabled.addEventListener('change', async () => {
    await saveStatDisplay({ enabled: enabled.checked })
    if (enabled.checked) loadStatTargets()
  })
  // Turned off on the monitor itself, or changed in another Settings tab.
  if (settingsAPI?.onStatDisplayChanged) {
    eventCleanupFunctions.push(settingsAPI.onStatDisplayChanged((value) => {
      if (!value || typeof value !== 'object') return
      statDisplay = { ...statDisplay, ...value }
      showStatDisplay()
      if (statDisplay.enabled && !statTargets.length) loadStatTargets()
    }))
  }
  document.addEventListener('peersky-ai-change', showStatDisplay)
  document.getElementById('stat-display-screens')?.addEventListener('change', (e) => {
    if (STAT_SETS[e.target.value] || e.target.value === 'custom') saveStatDisplay({ screens: e.target.value })
  })
  document.querySelectorAll('#stat-display-custom-row input[data-screen]').forEach((box) => {
    box.addEventListener('change', () => {
      const custom = STAT_SCREENS.filter((name) => {
        const input = document.querySelector(`#stat-display-custom-row input[data-screen="${name}"]`)
        return input?.checked
      })
      if (custom.length) saveStatDisplay({ custom })
      else showStatDisplay()
    })
  })
  document.getElementById('stat-display-previews')?.addEventListener('change', (e) => {
    saveStatDisplay({ previews: e.target.checked })
  })
  // A board plugged in or a monitor connected since: the list is looked at
  // again when it opens.
  const targetDisplay = document.querySelector('#stat-display-target-select .select-display')
  targetDisplay?.addEventListener('click', () => {
    if (document.getElementById('stat-display-target-select').classList.contains('open')) loadStatTargets()
  })
  // Near the bottom of the page a list opens upward, so all of it shows.
  for (const select of document.querySelectorAll('#stat-display-section .custom-select')) {
    select.querySelector('.select-display')?.addEventListener('click', () => {
      const list = select.querySelector('.select-dropdown')
      const scroller = select.closest('.settings-content') || document.documentElement
      const below = scroller.getBoundingClientRect().bottom - select.getBoundingClientRect().bottom
      select.classList.toggle('drop-up', list.scrollHeight > below - 8)
    })
  }
}

// Populate wallpaper dropdown dynamically
async function populateWallpaperDropdown () {
  const wallpaperSelect = document.getElementById('wallpaper-select')
  if (!wallpaperSelect) return

  const dropdown = wallpaperSelect.querySelector('.select-dropdown')
  if (!dropdown) return

  try {
    const names = await settingsAPI.settings.getDefaultWallpapers()
    if (!names || names.length === 0) return

    dropdown.innerHTML = ''
    names.forEach(name => {
      const option = document.createElement('div')
      option.className = 'select-option'
      option.dataset.value = name
      option.textContent = name.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
      dropdown.appendChild(option)
    })
  } catch (error) {
    console.error('Failed to populate wallpaper dropdown:', error)
  }
}

// Custom dropdown functionality
function initializeCustomDropdowns () {
  const customSelects = document.querySelectorAll('.custom-select')

  customSelects.forEach(select => {
    const display = select.querySelector('.select-display')
    const options = select.querySelectorAll('.select-option')
    const hiddenInput = select.parentElement.querySelector('input[type="hidden"]')

    // Toggle dropdown on display click
    display.addEventListener('click', (e) => {
      e.stopPropagation()

      // Close other dropdowns
      document.querySelectorAll('.custom-select.open').forEach(otherSelect => {
        if (otherSelect !== select) {
          otherSelect.classList.remove('open')
        }
      })

      // Toggle current dropdown
      select.classList.toggle('open')
    })

    // Handle option selection
    options.forEach(option => {
      option.addEventListener('click', (e) => {
        e.stopPropagation()

        const value = option.dataset.value
        const text = option.textContent

        // Update display
        display.textContent = text
        display.dataset.value = value

        // Update hidden input
        if (hiddenInput) {
          hiddenInput.value = value

          // Trigger change event for settings saving
          const changeEvent = new Event('change', { bubbles: true })
          hiddenInput.dispatchEvent(changeEvent)
        }

        // Update selected state
        options.forEach(opt => opt.classList.remove('selected'))
        option.classList.add('selected')

        // Close dropdown
        select.classList.remove('open')
      })
    })
  })

  // Close dropdowns when clicking outside
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.custom-select')) {
      document.querySelectorAll('.custom-select.open').forEach(select => {
        select.classList.remove('open')
      })
    }
  })

  // Update dropdown displays based on current values
  updateCustomDropdownDisplays()
}

// Update custom wallpaper UI state
function updateCustomWallpaperUI (isCustomActive) {
  const wallpaperRemove = document.getElementById('wallpaper-remove')
  const wallpaperPreview = document.getElementById('wallpaper-preview')

  if (isCustomActive) {
    wallpaperRemove?.style.setProperty('display', 'inline-flex')
    wallpaperPreview?.style.setProperty('display', 'block')
  } else {
    wallpaperRemove?.style.setProperty('display', 'none')
    wallpaperPreview?.style.setProperty('display', 'none')
  }
}

// Read file as base64 using FileReader
function readFileAsBase64 (file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      // Remove the data URL prefix (data:image/jpeg;base64,)
      const base64Content = reader.result.split(',')[1]
      resolve(base64Content)
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// Update custom dropdown displays with current values
function updateCustomDropdownDisplays () {
  const customSelects = document.querySelectorAll('.custom-select')

  customSelects.forEach(select => {
    const display = select.querySelector('.select-display')
    const options = select.querySelectorAll('.select-option')
    const hiddenInput = select.parentElement.querySelector('input[type="hidden"]')

    if (hiddenInput && hiddenInput.value) {
      const selectedOption = [...options].find(opt => opt.dataset.value === hiddenInput.value)
      if (selectedOption) {
        display.textContent = selectedOption.textContent
        display.dataset.value = selectedOption.dataset.value

        // Update selected state
        options.forEach(opt => opt.classList.remove('selected'))
        selectedOption.classList.add('selected')
      }
    }
  })
}

// Show temporary message with type support (success, error, warning)
function showSettingsSavedMessage (message, type = 'success') {
  // Remove any existing message
  const existingMessage = document.querySelector('.settings-saved-message')
  if (existingMessage) {
    existingMessage.remove()
  }

  // Create new message element with appropriate styling
  const messageEl = document.createElement('div')
  messageEl.className = `settings-saved-message ${type}`
  messageEl.textContent = message

  // Minimal styling
  messageEl.style.position = 'fixed'
  messageEl.style.top = '20px'
  messageEl.style.right = '20px'
  messageEl.style.padding = '12px 20px'
  messageEl.style.borderRadius = '6px'
  messageEl.style.fontFamily = 'Arial, sans-serif'
  messageEl.style.zIndex = '10000'
  messageEl.style.opacity = '0'
  messageEl.style.transition = 'opacity 0.2s ease-in-out'

  // Add type-specific styling
  if (type === 'error') {
    messageEl.style.backgroundColor = '#f44336'
    messageEl.style.color = 'white'
  } else if (type === 'warning') {
    messageEl.style.backgroundColor = '#ff9800'
    messageEl.style.color = 'white'
  } else {
    messageEl.style.backgroundColor = '#0fba84'
    messageEl.style.color = 'white'
  }

  document.body.appendChild(messageEl)

  // Fade in
  setTimeout(() => {
    messageEl.style.opacity = '1'
  }, 10)

  const duration = type === 'error' ? 3000 : 2000
  setTimeout(() => {
    messageEl.style.opacity = '0'
    setTimeout(() => {
      if (messageEl.parentNode) {
        messageEl.parentNode.removeChild(messageEl)
      }
    }, 300)
  }, duration)
}

// Cleanup function for event listeners
function cleanup () {
  eventCleanupFunctions.forEach(cleanupFn => {
    try {
      cleanupFn()
    } catch (error) {
      console.error('Settings: Error during cleanup:', error)
    }
  })
  eventCleanupFunctions = []
}

const LLM_PROVIDER_HINTS = {
  builtin: 'PeerSky runs the model itself, on this computer or across your devices.',
  custom: 'Ollama, OpenRouter or another server that works with OpenAI.'
}

// Built in or Another server: which fields show. The caller saves.
// "Share memory with my meshes" shows only while AI and LLM Memory are on:
// with either off there is nothing to share.
function showMeshMemoryRow () {
  const row = document.getElementById('llm-mesh-memory-row')
  if (!row) return
  const ai = document.getElementById('llm-enabled')?.checked === true
  const memory = document.getElementById('llm-memory-enabled')?.checked === true
  row.hidden = !(ai && memory)
}

function setLLMProvider (provider) {
  const value = provider === 'custom' ? 'custom' : 'builtin'
  const input = document.getElementById('llm-provider')
  if (input) input.value = value
  for (const [id, own] of [['llm-provider-builtin', 'builtin'], ['llm-provider-custom', 'custom']]) {
    const button = document.getElementById(id)
    if (button) {
      button.setAttribute('aria-checked', String(own === value))
      button.tabIndex = own === value ? 0 : -1
    }
  }
  const builtin = document.getElementById('llm-builtin')
  if (builtin) builtin.hidden = value !== 'builtin'
  for (const id of ['llm-custom', 'llm-custom-setup']) {
    const block = document.getElementById(id)
    if (block) block.hidden = value !== 'custom'
  }
  const hint = document.getElementById('llm-provider-hint')
  if (hint) hint.textContent = LLM_PROVIDER_HINTS[value]
  return value
}

// Initialize LLM settings handlers
function initializeLLMSettings () {
  // One llm save at a time (saveLLMSettings below).
  let llmSaving = Promise.resolve()
  const llmEnabled = document.getElementById('llm-enabled')
  const llmConfig = document.getElementById('llm-config')

  if (!llmEnabled) return // LLM section not present

  // Engine: Built in or Another server. Arrow keys move between the two, as
  // in any radio group.
  const providerInput = document.getElementById('llm-provider')
  const providerButtons = ['llm-provider-builtin', 'llm-provider-custom'].map((id) => document.getElementById(id)).filter(Boolean)
  const chooseProvider = (provider) => {
    if (!providerInput || providerInput.value === provider) return
    setLLMProvider(provider)
    // settings.js saves it below; ai-mesh-settings.js redraws for it.
    providerInput.dispatchEvent(new Event('change', { bubbles: true }))
  }
  for (const button of providerButtons) {
    const provider = button.id === 'llm-provider-custom' ? 'custom' : 'builtin'
    button.addEventListener('click', () => chooseProvider(provider))
    button.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      const other = provider === 'custom' ? 'builtin' : 'custom'
      chooseProvider(other)
      document.getElementById(`llm-provider-${other}`)?.focus()
    })
  }

  // The engine and the built-in engine's model save as the fields below do.
  // ai-mesh-settings.js sets the model when one is picked from its list.
  providerInput?.addEventListener('change', () => saveLLMSettings())
  document.getElementById('llm-builtin-model')?.addEventListener('change', () => saveLLMSettings())
  for (const [id] of LLM_MEDIA_FIELDS) document.getElementById(id)?.addEventListener('change', () => saveLLMSettings())

  // Settings loaded: the other server's model says what it takes as input.
  document.addEventListener('llm-settings-loaded', () => updateModelCapability())

  // Clean up any leftover progress containers on page load
  const existingProgress = document.getElementById('llm-download-progress')
  if (existingProgress) {
    // Always remove on page load if LLM is disabled
    if (!llmEnabled.checked) {
      existingProgress.remove()
    }
  }

  // Toggle LLM configuration visibility
  llmEnabled?.addEventListener('change', async (e) => {
    const enabled = e.target.checked
    llmConfig.style.display = enabled ? 'block' : 'none'
    const memoryRow = document.getElementById('llm-memory-row')
    if (memoryRow) memoryRow.hidden = !enabled
    const clearRow = document.getElementById('llm-memory-clear-row')
    if (clearRow) clearRow.hidden = !enabled
    if (!enabled) askToClearMemory(false)
    showMeshMemoryRow()

    // Clean up progress container when LLM is disabled
    if (!enabled) {
      const progressContainer = document.getElementById('llm-download-progress')
      if (progressContainer) {
        progressContainer.remove()
      }
    }

    // Save the complete LLM settings with the new enabled state
    await saveLLMSettings()
  })

  // Memory toggle – save immediately when changed
  const llmMemoryToggle = document.getElementById('llm-memory-enabled')
  llmMemoryToggle?.addEventListener('change', async () => {
    // What memory keeps is all there is to share: with memory off, sharing
    // goes off too, and stays off when memory comes back on.
    const share = document.getElementById('llm-mesh-memory')
    if (share && !llmMemoryToggle.checked) share.checked = false
    showMeshMemoryRow()
    await saveLLMSettings()
  })

  // Clear memory: the row asks again itself, then LLM memory's own clear
  // empties llm.json, which what the meshes read comes from too. With memory
  // off what was kept stays, so it can be cleared then as well.
  const clearMemoryButton = document.getElementById('llm-memory-clear')
  const clearMemoryConfirm = document.getElementById('llm-memory-clear-confirm')
  const clearMemoryHint = document.getElementById('llm-memory-clear-hint')
  const CLEAR_MEMORY_HINT = clearMemoryHint?.textContent || ''
  let clearMemoryTimer = null
  function askToClearMemory (asking) {
    if (!clearMemoryButton || !clearMemoryConfirm || !clearMemoryHint) return
    clearTimeout(clearMemoryTimer)
    clearMemoryButton.hidden = asking
    clearMemoryConfirm.hidden = !asking
    clearMemoryHint.textContent = asking ? 'Delete everything AI remembers on this computer? This cannot be undone.' : CLEAR_MEMORY_HINT
    if (asking) document.getElementById('llm-memory-clear-no')?.focus()
  }
  function saidClearMemory (text) {
    askToClearMemory(false)
    clearMemoryHint.textContent = text
    clearMemoryTimer = setTimeout(() => { clearMemoryHint.textContent = CLEAR_MEMORY_HINT }, 5000)
  }
  clearMemoryButton?.addEventListener('click', () => askToClearMemory(true))
  document.getElementById('llm-memory-clear-no')?.addEventListener('click', () => {
    askToClearMemory(false)
    clearMemoryButton.focus()
  })
  clearMemoryConfirm?.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    askToClearMemory(false)
    clearMemoryButton.focus()
  })
  document.getElementById('llm-memory-clear-yes')?.addEventListener('click', async () => {
    try {
      await window.llmMemory.clear({})
      saidClearMemory('Memory cleared.')
    } catch {
      saidClearMemory('Memory could not be cleared. Try again.')
    }
    clearMemoryButton.focus()
  })

  // Share memory with my meshes – saved at once; off by default.
  document.getElementById('llm-mesh-memory')?.addEventListener('change', async () => {
    await saveLLMSettings()
  })

  // Listen for download progress updates
  if (window.electronAPI) {
    console.log('Setting up LLM event listeners...')

    if (window.electronAPI.onLLMDownloadProgress) {
      window.electronAPI.onLLMDownloadProgress((progress) => {
        console.log('Download progress:', progress)
        updateDownloadProgress(progress)
      })
    } else {
      console.warn('onLLMDownloadProgress not available')
    }

    if (window.electronAPI.onLLMModelsUpdated) {
      console.log('Setting up onLLMModelsUpdated listener')
      window.electronAPI.onLLMModelsUpdated((data) => {
        console.log('Models updated for:', data.model)
      })
    } else {
      console.warn('onLLMModelsUpdated not available')
    }
  } else {
    console.warn('electronAPI not available for LLM events')
  }

  // Save settings on input change
  const ollamaUrl = document.getElementById('ollama-url')
  const apiKey = document.getElementById('api-key')
  const ollamaModel = document.getElementById('ollama-model')

  // Add show/hide toggle for API key with eye icons
  const toggleApiKeyIcon = document.getElementById('toggle-api-key-visibility')

  // Function to update icon based on input type
  const updateIcon = () => {
    if (!toggleApiKeyIcon || !apiKey) return
    if (apiKey.type === 'password') {
      toggleApiKeyIcon.src = 'peersky://static/assets/svg/eye.svg'
      toggleApiKeyIcon.title = 'Show API key'
    } else {
      toggleApiKeyIcon.src = 'peersky://static/assets/svg/eye-slash.svg'
      toggleApiKeyIcon.title = 'Hide API key'
    }
  }

  // Toggle API key visibility based on value
  const updateApiKeyMasking = () => {
    const value = apiKey.value.trim()
    // Show as password if it's not 'ollama'
    if (value && value !== 'ollama') {
      apiKey.type = 'password'
    } else {
      apiKey.type = 'text'
    }
    updateIcon() // Update icon when input type changes
  }
  // Only toggle masking when the value is “settled”
  apiKey.addEventListener('change', updateApiKeyMasking)
  apiKey.addEventListener('blur', updateApiKeyMasking)

  if (toggleApiKeyIcon && apiKey) {
    // Set initial state
    updateIcon()

    // Toggle on click
    toggleApiKeyIcon.addEventListener('click', () => {
      if (apiKey.type === 'password') {
        apiKey.type = 'text'
      } else {
        apiKey.type = 'password'
      }
      updateIcon()
    })
  }

  if (ollamaUrl) {
    ollamaUrl.addEventListener('change', () => saveLLMSettings())
  }

  if (apiKey) {
    apiKey.addEventListener('change', () => saveLLMSettings())
  }

  // Handle model input changes - save and check/install on blur
  if (ollamaModel) {
    ollamaModel.addEventListener('blur', async function () {
      const modelName = this.value.trim()
      if (modelName) {
        await saveLLMSettings()
      }
    })

    // Also handle Enter key
    ollamaModel.addEventListener('keypress', async function (e) {
      if (e.key === 'Enter') {
        const modelName = this.value.trim()
        if (modelName) {
          await saveLLMSettings()
        }
      }
    })
  }

  // Saves run one after another, each reading the fields when its turn
  // comes: two at once could each send the whole llm object, and the one
  // that read the fields first could land last and undo the other.
  function saveLLMSettings () {
    const run = llmSaving.then(() => saveLLMSettingsNow())
    llmSaving = run.catch(() => {})
    return run
  }

  // Helper function to save LLM settings: the built-in engine, or another
  // server such as Ollama or OpenRouter
  async function saveLLMSettingsNow () {
    const llmEnabled = document.getElementById('llm-enabled')
    const ollamaModelInput = document.getElementById('ollama-model')
    const apiKeyInput = document.getElementById('api-key')
    const baseURLInput = document.getElementById('ollama-url')

    // Get values from inputs
    const ollamaModelValue = ollamaModelInput?.value?.trim() || 'qwen2.5-coder:3b'
    const apiKeyValue = apiKeyInput?.value?.trim() || 'ollama'
    const baseURLValue = baseURLInput?.value?.trim() || 'http://127.0.0.1:11434/'

    let provider = document.getElementById('llm-provider')?.value
    let builtinModel = document.getElementById('llm-builtin-model')?.value || ''
    const media = {}
    for (const [id, key] of LLM_MEDIA_FIELDS) media[key] = document.getElementById(id)?.value || ''
    if (provider !== 'builtin' && provider !== 'custom') {
      // Changed before the settings loaded: keep the saved engine and model,
      // which the whole llm object saved below would otherwise drop.
      const saved = await settingsAPI?.settings?.get?.('llm')?.catch?.(() => null)
      if (!saved || typeof saved !== 'object') {
        // Guessed, the engine could move to the other one.
        showSettingsSavedMessage('Settings have not loaded yet. Try again.', 'error')
        return
      }
      provider = saved.provider === 'builtin' ? 'builtin' : 'custom'
      builtinModel = typeof saved.builtinModel === 'string' ? saved.builtinModel : ''
      for (const [, key] of LLM_MEDIA_FIELDS) media[key] = typeof saved[key] === 'string' ? saved[key] : ''
    }

    // The other server's fields are checked only while it is the engine; on
    // the built-in engine they are kept as they are.
    if (provider === 'custom') {
      // Basic validation - just check it's not empty
      if (!ollamaModelValue) {
        showSettingsSavedMessage('Please enter a model name', 'error')
        return
      }

      // Check if using OpenRouter and validate API key
      const isOpenRouter = baseURLValue.includes('openrouter.ai')
      if (isOpenRouter && (!apiKeyValue || apiKeyValue === 'ollama')) {
        showSettingsSavedMessage('Please enter your OpenRouter API key', 'error')
        return
      }
    }

    const llmMemoryEnabledInput = document.getElementById('llm-memory-enabled')

    // Simple settings structure config
    const settings = {
      enabled: llmEnabled?.checked || false,
      provider,
      baseURL: baseURLValue,
      apiKey: apiKeyValue,
      model: ollamaModelValue,
      builtinModel: builtinModel.slice(0, 200),
      memoryEnabled: llmMemoryEnabledInput?.checked || false,
      // Only what memory keeps can be shared.
      meshMemory: !!(llmMemoryEnabledInput?.checked && document.getElementById('llm-mesh-memory')?.checked),
      ...media
    }

    console.log('Saving LLM settings with model:', settings.model)

    // Save to backend and trigger model download if needed
    try {
      // Use the LLM IPC handler to trigger download if model changed
      if (window.electronAPI?.llm?.updateSettings) {
        console.log('Using IPC to update settings and check model...')
        const result = await window.electronAPI.llm.updateSettings(settings)
        if (result.success) {
          console.log('LLM settings saved and model check initiated')
          // Also save to regular settings to persist
          await saveSettingToBackend('llm', settings)
        } else {
          throw new Error(result.error || 'Failed to update LLM settings')
        }
      } else {
        console.log('electronAPI.llm not available, using fallback')
        // Fallback to regular save
        await saveSettingToBackend('llm', settings)
      }
      // ai-mesh-settings.js asks the engine again, now that it has them.
      document.dispatchEvent(new CustomEvent('llm-settings-saved', { detail: { enabled: settings.enabled, provider: settings.provider } }))
    } catch (error) {
      console.error('Failed to save LLM settings:', error)

      // Don't show progress bar for model not found errors
      if (error.message && error.message.includes('not found')) {
        showSettingsSavedMessage('Model not found. Please check available models at ollama.com/library', 'error')
      } else {
        showSettingsSavedMessage(`Failed to save LLM settings: ${error.message}`, 'error')
      }
    }
    await updateModelCapability()
  }

  async function updateModelCapability () {
    const capEl = document.getElementById('model-capability')
    if (!capEl) return
    // Only for the other server's model field. On the built-in engine the
    // question would start the engine, and its Model row says where it runs.
    if (document.getElementById('llm-provider')?.value !== 'custom') {
      capEl.textContent = ''
      return
    }
    try {
      const info = await window._llmBridge?.modelInfo()
      if (!info?.model) { capEl.textContent = ''; return }
      capEl.textContent = 'Input: ' + (info.vision ? 'text, vision' : 'text')
    } catch { capEl.textContent = '' }
  }

  // Function to update download progress
  function updateDownloadProgress (progress) {
    // Create or update progress bar
    let progressContainer = document.getElementById('llm-download-progress')
    if (!progressContainer) {
      // Create progress container after the model selector
      const modelRow = document.getElementById('ollama-model')?.closest('.setting-row')
      if (modelRow) {
        progressContainer = document.createElement('div')
        progressContainer.id = 'llm-download-progress'
        progressContainer.className = 'setting-row'
        progressContainer.style.display = 'none'
        progressContainer.innerHTML = `
          <div class="setting-control">
            <div class="progress-bar-container" style="width: 100%; background: var(--settings-bg-primary); border-radius: 4px; height: 20px; position: relative;">
              <div class="progress-bar" style="background: var(--accent-color); height: 100%; border-radius: 4px; transition: width 0.3s; width: 0%;"></div>
              <div class="progress-text" style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); color: white; font-size: 12px;">0%</div>
            </div>
            <div class="progress-status" style="font-size: 12px; color: var(--settings-text-secondary);"></div>
          </div>
        `
        modelRow.parentNode.insertBefore(progressContainer, modelRow.nextSibling)
      }
    }

    if (progressContainer) {
      const progressBar = progressContainer.querySelector('.progress-bar')
      const progressText = progressContainer.querySelector('.progress-text')
      const progressStatus = progressContainer.querySelector('.progress-status')

      if (progress.status === 'starting') {
        progressContainer.style.display = 'block'
        progressBar.style.width = '0%'
        progressBar.style.backgroundColor = '#06b6d4'
        progressText.textContent = '0%'
        progressStatus.textContent = `Starting download of ${progress.model}...`
      } else if (progress.status === 'downloading') {
        progressContainer.style.display = 'block'
        const percent = progress.percent >= 0 ? progress.percent : 0
        progressBar.style.width = `${percent}%`
        progressBar.style.backgroundColor = '#06b6d4'
        progressText.textContent = `${percent}%`
        progressStatus.textContent = progress.message || 'Downloading...'
      } else if (progress.status === 'complete') {
        progressBar.style.width = '100%'
        progressBar.style.backgroundColor = '#28a745'
        progressText.textContent = '100%'
        progressStatus.textContent = 'Download complete!'
        // Remove focus from model input
        const modelInput = document.getElementById('ollama-model')
        if (modelInput) {
          modelInput.blur()
        }
        // Remove progress container after 2 seconds
        setTimeout(() => {
          progressContainer.remove()
        }, 2000)
      } else if (progress.status === 'error') {
        // Show error briefly then remove
        progressContainer.style.display = 'block'
        progressBar.style.width = '100%'
        progressBar.style.backgroundColor = '#dc3545'
        progressText.textContent = 'Error'

        // Check if model doesn't exist vs other errors
        if (progress.message && (progress.message.includes('does not exist') || progress.message.includes('file does not exist'))) {
          // Model doesn't exist - show error briefly then remove
          progressStatus.textContent = 'Model not found'
          setTimeout(() => {
            progressContainer.remove()
            // Show alert dialog after removing progress
            alert(`Model '${progress.model}' does not exist in the Ollama library.\n\nPlease check available models at ollama.com/library`)
          }, 1000)
        } else {
          // Other error - show message and remove after 3 seconds
          progressStatus.textContent = progress.message || 'Download failed'
          setTimeout(() => {
            progressContainer.remove()
          }, 3000)
        }
      }
    }
  }

  // Check for incomplete downloads from previous session. Ollama pulls are
  // for the other server only.
  setTimeout(async () => {
    try {
      const settings = await settingsAPI?.settings?.getAll?.()
      if (settings?.llm?.model && settings.llm.provider !== 'builtin') {
        checkForIncompleteDownloads(settings.llm.model)
      }
    } catch (err) {
      console.error('Error checking for incomplete LLM downloads:', err)
    }
  }, 100)

  updateModelCapability()

  // Function to check for incomplete downloads and auto-resume
  async function checkForIncompleteDownloads (modelName) {
    if (!modelName) return

    try {
      // Check if LLM is enabled first
      const llmEnabled = document.getElementById('llm-enabled')
      if (!llmEnabled?.checked) {
        console.log('LLM not enabled, skipping download check')
        return
      }

      // Ollama lists its models at its root, also when the URL names its
      // OpenAI API (/v1). Other servers have no list here: nothing to resume.
      const baseURLInput = document.getElementById('ollama-url')
      const baseURL = (baseURLInput?.value?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '').replace(/\/v1$/i, '')
      const tagsURL = `${baseURL}/api/tags`

      const response = await fetch(tagsURL)
      if (response.ok) {
        const data = await response.json()
        if (!Array.isArray(data?.models)) return
        const modelExists = data.models.some(m => m?.name === modelName)

        if (!modelExists) {
          // Model doesn't exist locally, auto-resume download
          console.log(`Model ${modelName} not found locally, auto-resuming download...`)

          // Check if using Ollama (not OpenRouter)
          const baseURLInput = document.getElementById('ollama-url')
          const isOpenRouter = baseURLInput?.value?.includes('openrouter.ai')

          if (!isOpenRouter) {
            // Trigger download by saving settings (which will check and download)
            await saveLLMSettings()
          }
        } else {
          console.log(`Model ${modelName} is already installed`)
        }
      }
    } catch (error) {
      console.error('Error checking for incomplete downloads:', error)
    }
  }
}

// Gracefully detach webviews before clearing
window.detachWebviews = () => {
  const webviews = document.querySelectorAll('webview')
  webviews.forEach(wv => {
    try {
      wv.remove()
    } catch (err) {
      console.warn('Failed to detach webview:', err)
    }
  })
  console.log('All WebViews detached for safe cache clearing')
}

// Reinitialize after clear
window.electronAPI.on('reload-ui-after-cache', () => {
  console.log('Reloading UI after cache clear...')
  window.location.reload()
})

// Cleanup on page unload
window.addEventListener('beforeunload', cleanup)
