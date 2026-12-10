import { setPinnedState, getPinnedApps, getAllApps } from 'peersky://p2p/p2p-list.js'
// PeerSky's own question before an app is deleted, as Settings asks.
import { askFirst } from './ask-first.js'

const SKIPPED_BUNDLE_ENTRIES = new Set([
  '.git', '.hg', '.svn', '.ds_store', 'thumbs.db', 'desktop.ini',
  '.env', '.npmrc', '.netrc', '.pypirc', '.htpasswd',
  '.ssh', '.aws', '.gnupg', 'id_rsa', 'id_ed25519', 'node_modules'
])

// .env.local and server.pem carry the same thing under another name.
const SKIPPED_BUNDLE_PATTERNS = [/^\.env\./, /\.(pem|key|p12|pfx)$/]

function isSkippedBundleName (name) {
  const lower = String(name).toLowerCase()
  return SKIPPED_BUNDLE_ENTRIES.has(lower) ||
    SKIPPED_BUNDLE_PATTERNS.some((pattern) => pattern.test(lower))
}

class P2PAppManager extends HTMLElement {
  constructor () {
    super()
    this.attachShadow({ mode: 'open' })
    this.statusMessage = ''
    this.statusType = 'info'
    this.iconUploadTargetId = null
  }

  escapeHTML (str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  connectedCallback () {
    this.render()
    // Listen for pinned apps changes from other windows
    if (window.electronAPI?.onPinnedAppsChanged) {
      window.electronAPI.onPinnedAppsChanged(() => this.render())
    }
    // AI turned off or on in Settings: AI Chat leaves the list or comes back.
    document.addEventListener('peersky-ai-change', () => this.render())
  }

  async render () {
    // Asked again while it draws, as when AI goes off then: once more after.
    if (this._rendering) { this._renderAgain = true; return }
    this._rendering = true
    try {
      const p2pApps = await getAllApps()
      const style = `
        <style>
          :host {
            display: block;
          }
          h2 {
            color: var(--browser-theme-text-color, #fff);
            margin-top: 0;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin: 12px 0 0 0;
          }
          th, td {
            padding: 5px 8px;
            text-align: left;
            border-bottom: 1px solid var(--browser-theme-border, #333);
          }
          th {
            color: var(--browser-theme-text-color, #fff);
            font-weight: 600;
            font-size: 0.9rem;
            opacity: 0.7;
          }
          a {
            color: var(--browser-theme-primary-highlight, #00ffff);
            text-decoration: none;
          }
          a:hover {
            text-decoration: underline;
          }
          .pin-btn {
            background: none;
            border: 1px solid var(--browser-theme-primary-highlight, #00ffff);
            color: var(--browser-theme-primary-highlight, #00ffff);
            padding: 4px 12px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 0.85rem;
            transition: background 0.2s, color 0.2s;
          }
          .pin-btn:hover {
            background: var(--browser-theme-primary-highlight, #00ffff);
            color: var(--browser-theme-background, #18181b);
          }
          .pin-btn.pinned {
            background: var(--browser-theme-primary-highlight, #00ffff);
            color: var(--browser-theme-background, #18181b);
          }
          .open-link {
            font-size: 0.9rem;
          }
          .status {
            margin: 10px 0 0;
            font-size: 0.9rem;
            opacity: 0.95;
          }
          .status.info {
            color: var(--browser-theme-text-color, #fff);
          }
          .status.error {
            color: #f87171;
          }
          .drop-zone {
            margin: 0 0 14px;
            padding: 14px 16px;
            border: 1px dashed var(--browser-theme-primary-highlight, #00ffff);
            border-radius: 8px;
            background: color-mix(in srgb, var(--browser-theme-primary-highlight, #00ffff) 8%, transparent);
            color: var(--browser-theme-text-color, #fff);
          }
          .drop-zone.dragover {
            border-style: solid;
          }
          .drop-title {
            font-weight: 600;
            margin-bottom: 6px;
          }
          .drop-help {
            opacity: 0.75;
            font-size: 0.88rem;
          }
          /* Removed raw URL inputs to focus fully on Local Folder uploads */
          .icon-cell {
            width: 36px;
          }
          .icon-cell img {
            width: 20px;
            height: 20px;
            display: block;
            filter: brightness(0) saturate(100%) invert(48%) sepia(9%) saturate(543%) hue-rotate(169deg) brightness(92%) contrast(87%);
            opacity: 1;
          }
          @supports (filter: drop-shadow(0 0 0 var(--settings-border))) {
            .icon-cell img {
              filter: invert(48%) sepia(9%) saturate(543%) hue-rotate(169deg) brightness(92%) contrast(87%);
            }
          }
          .icon-cell img.app-logo {
            filter: none;
          }
          .icon-upload-btn {
            background: transparent;
            border: 1px solid var(--browser-theme-border, #333);
            color: var(--browser-theme-text-color, #fff);
            padding: 2px 8px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 0.8rem;
          }
          .icon-upload-btn:hover {
            border-color: var(--browser-theme-primary-highlight, #00ffff);
          }
          .icon-upload-btn[disabled] {
            opacity: 0.5;
            cursor: not-allowed;
          }
          .builtin-label {
            opacity: 0.55;
            font-size: 0.8rem;
          }
          .delete-btn {
            background: transparent;
            border: 1px solid #f87171;
            color: #f87171;
            padding: 2px 8px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 0.8rem;
            margin-left: 6px;
          }
          .delete-btn:hover {
            background: rgba(248, 113, 113, 0.1);
          }
          .update-section {
            margin-top: 0;
            padding: 0;
            border-top: 1px solid var(--browser-theme-border, #333);
            padding-top: 16px;
          }
          .update-btn {
            background: var(--browser-theme-primary-highlight, #00ffff);
            color: var(--browser-theme-background, #18181b);
            border: none;
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 0.9rem;
            font-weight: 600;
            transition: opacity 0.2s;
          }
          .update-btn:hover {
            opacity: 0.8;
          }
          .update-btn:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }
          .update-info {
            margin-top: 8px;
            font-size: 0.85rem;
            opacity: 0.8;
          }
        </style>
      `

      // Get all pinned apps once
      const pinnedIds = await getPinnedApps()
      const pinnedStates = p2pApps.map(app => pinnedIds.includes(app.id))

      const sorted = p2pApps
        .map((app, i) => ({ ...app, pinned: pinnedStates[i] }))
        .sort((a, b) => a.name.localeCompare(b.name))

      let tableHtml = `
        <h2>P2P Apps</h2>
        <div class="drop-zone" id="drop-zone">
          <div class="drop-title">Drop a folder here to add a local app</div>
          <div class="drop-help">Drag and drop a local folder containing your HTML/CSS/JS files, or click the button below to browse.</div>
          <div style="margin-top:14px;">
            <button class="icon-upload-btn" id="folder-upload-btn" style="padding: 6px 14px; font-size: 0.9rem;">Select Folder to Upload</button>
          </div>
        </div>
        ${this.statusMessage ? `<div class="status ${this.escapeHTML(this.statusType)}">${this.escapeHTML(this.statusMessage)}</div>` : ''}
        <input id="icon-file-input" type="file" accept=".svg,image/svg+xml" style="display:none;" />
        <table>
          <thead>
            <tr>
              <th>Icon</th>
              <th>Pin / Unpin</th>
              <th>App Name</th>
              <th>Actions</th>
              <th>Open</th>
            </tr>
          </thead>
          <tbody>
      `

      sorted.forEach(app => {
        const btnLabel = app.pinned ? 'Unpin' : 'Pin'
        const btnClass = app.pinned ? 'pin-btn pinned' : 'pin-btn'
        tableHtml += `
          <tr>
            <td class="icon-cell"><img${app.logo ? ' class="app-logo"' : ''} src="${this.escapeHTML(app.iconUrl)}" alt="${this.escapeHTML(app.name)} icon" /></td>
            <td><button class="${this.escapeHTML(btnClass)}" data-id="${this.escapeHTML(app.id)}" data-pinned="${app.pinned}">${this.escapeHTML(btnLabel)}</button></td>
            <td><a href="${this.escapeHTML(app.url)}">${this.escapeHTML(app.name)}</a></td>
            <td>
              ${app.source === 'user'
                ? `<button class="icon-upload-btn" data-upload-id="${this.escapeHTML(app.id)}">Upload SVG</button>
                   <button class="delete-btn" data-delete-id="${this.escapeHTML(app.id)}">Delete</button>`
                : '<span class="builtin-label">Built-in</span>'
              }
            </td>
            <td><a class="open-link" href="${this.escapeHTML(app.url)}">Open &#x2192;</a></td>
          </tr>
        `
      })

      tableHtml += `
          </tbody>
        </table>
        <div class="update-section">
          <button class="update-btn" id="update-apps-btn">Update All</button>
          <div class="update-info">Click to update all built-in P2P apps to their latest versions from GitHub</div>
        </div>
        <div style="margin-top: 15px; font-size: 0.9em; color: var(--text-secondary);">
          To delete myapps, go to <a href="peersky://settings/p2p-data">Settings -&gt; P2P data</a> -&gt; Reset P2P Data.
        </div>
      `

      this.shadowRoot.innerHTML = style + tableHtml

      // Attach event listeners to pin/unpin buttons
      this.shadowRoot.querySelectorAll('.pin-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          const appId = e.target.getAttribute('data-id')
          const currentlyPinned = e.target.getAttribute('data-pinned') === 'true'
          await setPinnedState(appId, !currentlyPinned)
          // Re-render manually to provide immediate feedback on the originating page
          this.render()
        })
      })

      this.setupDragAndDrop()
      this.setupIconUpload()
      this.setupFolderUpload()
      this.setupDelete()
      this.setupUpdateButton()
    } finally {
      this._rendering = false
      if (this._renderAgain) {
        this._renderAgain = false
        this.render()
      }
    }
  }

  setupUpdateButton () {
    const updateBtn = this.shadowRoot.getElementById('update-apps-btn')
    if (!updateBtn) return

    updateBtn.addEventListener('click', async () => {
      const updateFn = window.electronAPI?.p2pApps?.updateSubmodules
      if (!updateFn) {
        this.setStatus('Update API is unavailable on this page.', 'error')
        this.render()
        return
      }

      updateBtn.disabled = true
      updateBtn.textContent = 'Updating...'
      this.setStatus('Updating P2P apps to latest versions...', 'info')
      this.render()

      const result = await updateFn()

      if (!result?.success) {
        this.setStatus(result?.error || 'Failed to update P2P apps.', 'error')
        updateBtn.disabled = false
        updateBtn.textContent = 'Update All P2P Apps'
        this.render()
        return
      }

      this.setStatus(result.message || 'P2P apps updated successfully! Please restart the browser to see changes.', 'info')
      updateBtn.disabled = false
      updateBtn.textContent = 'Update All P2P Apps'
      this.render()
    })
  }

  setupDragAndDrop () {
    const dropZone = this.shadowRoot.getElementById('drop-zone')
    if (!dropZone) return

    dropZone.addEventListener('dragover', (event) => {
      event.preventDefault()
      dropZone.classList.add('dragover')
    })
    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('dragover')
    })
    dropZone.addEventListener('drop', async (event) => {
      event.preventDefault()
      dropZone.classList.remove('dragover')

      this.setStatus('Processing dropped folder...', 'info')
      this.render()

      try {
        if (event.dataTransfer.items && event.dataTransfer.items.length > 0) {
          const item = event.dataTransfer.items[0]
          const rootEntry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null

          if (rootEntry && rootEntry.isDirectory) {
            const filesToUpload = []

            const readEntry = async (entry, pathPrefix = '') => {
              // Version control and OS bookkeeping are not part of a site, and
              // reading a repository's history here would mean megabytes over
              // IPC for files the registry drops anyway. Kept in step with
              // SKIPPED_BUNDLE_ENTRIES in src/p2p-app-registry.js.
              if (isSkippedBundleName(entry.name)) return
              if (entry.isFile) {
                return new Promise((resolve) => {
                  entry.file(async (file) => {
                    try {
                      const arrayBuf = await file.arrayBuffer()
                      filesToUpload.push({ path: pathPrefix + file.name, data: new Uint8Array(arrayBuf) })
                    } catch (e) {
                      console.error('Failed to read dropped file', entry.name, e)
                    }
                    resolve()
                  })
                })
              } else if (entry.isDirectory) {
                const dirReader = entry.createReader()
                const getEntries = () => new Promise((resolve, reject) => dirReader.readEntries(resolve, reject))
                let entries = await getEntries()
                while (entries.length > 0) {
                  for (const child of entries) {
                    await readEntry(child, pathPrefix + entry.name + '/')
                  }
                  entries = await getEntries()
                }
              }
            }

            const dirReader = rootEntry.createReader()
            const getEntries = () => new Promise((resolve, reject) => dirReader.readEntries(resolve, reject))
            let topEntries = await getEntries()
            while (topEntries.length > 0) {
              for (const child of topEntries) {
                await readEntry(child, '')
              }
              topEntries = await getEntries()
            }

            if (filesToUpload.length > 0 && window.electronAPI?.p2pApps?.importFolder) {
              const importFn = window.electronAPI.p2pApps.importFolder
              const result = await importFn(rootEntry.name || 'Local App', filesToUpload)
              if (result?.success) {
                this.setStatus(`Imported folder app "${result.app?.name}". You can now pin it and upload an SVG icon.`, 'info')
                this.render()
                return
              } else {
                this.setStatus(result.error || 'Failed to import folder from drop.', 'error')
                this.render()
                return
              }
            }
          }
        }

        this.setStatus('Please drop a valid local folder containing an index.html file to add an app.', 'error')
        this.render()
      } catch (e) {
        console.error('Error processing drop:', e)
        this.setStatus('An error occurred during drag and drop.', 'error')
        this.render()
      }
    })
  }

  setupIconUpload () {
    const fileInput = this.shadowRoot.getElementById('icon-file-input')
    if (!fileInput) return

    this.shadowRoot.querySelectorAll('.icon-upload-btn[data-upload-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.iconUploadTargetId = btn.getAttribute('data-upload-id')
        fileInput.value = ''
        fileInput.click()
      })
    })

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0]
      const appId = this.iconUploadTargetId
      this.iconUploadTargetId = null
      if (!file || !appId) return
      if (!file.name.toLowerCase().endsWith('.svg')) {
        this.setStatus('Please upload an SVG file.', 'error')
        return
      }
      const uploadFn = window.electronAPI?.p2pApps?.uploadIcon
      if (!uploadFn) {
        this.setStatus('Icon upload API is unavailable on this page.', 'error')
        return
      }
      const buffer = await file.arrayBuffer()
      const result = await uploadFn(appId, file.name, buffer)
      if (!result?.success) {
        this.setStatus(result?.error || 'Icon upload failed.', 'error')
        return
      }
      this.setStatus(`Icon updated for "${result.app?.name || appId}".`, 'info')
      this.render()
    })
  }

  setupFolderUpload () {
    const triggerBtn = this.shadowRoot.getElementById('folder-upload-btn')
    if (!triggerBtn) return

    triggerBtn.addEventListener('click', async () => {
      const selectFn = window.electronAPI?.p2pApps?.selectAndImportFolder
      if (!selectFn) {
        this.setStatus('Select folder API is unavailable on this page.', 'error')
        this.render()
        return
      }
      const result = await selectFn()
      if (result?.canceled) return
      if (!result?.success) {
        this.setStatus(result?.error || 'Failed to import folder.', 'error')
        this.render()
        return
      }

      this.setStatus(`Imported folder app "${result.app?.name}". You can now pin it and upload an SVG icon.`, 'info')
      this.render()
    })
  }

  setupDelete () {
    this.shadowRoot.querySelectorAll('.delete-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const appId = btn.getAttribute('data-delete-id')
        if (!appId || !(await askFirst({ title: 'Are you sure you want to delete this app?', yes: 'Delete' }))) return
        const removeFn = window.electronAPI?.p2pApps?.removeApp
        if (!removeFn) {
          this.setStatus('Remove API is unavailable.', 'error')
          return
        }
        const result = await removeFn(appId)
        if (!result.success) {
          this.setStatus(result.error || 'Failed to remove app.', 'error')
          return
        }

        try {
          await setPinnedState(appId, false)
        } catch (err) {
          console.error('Failed to unpin app', err)
        }
        this.setStatus('App deleted successfully.', 'info')
        this.render()
      })
    })
  }

  isValidUrl (value) {
    try {
      const url = new URL(String(value || '').trim())
      return ['peersky:', 'ipfs:', 'ipns:', 'hyper:', 'hs:', 'web3:'].includes(url.protocol)
    } catch {
      return false
    }
  }

  setStatus (message, type = 'info') {
    this.statusMessage = message
    this.statusType = type
  }

  inferFolderName (files) {
    const first = files[0]
    const rel = first?.webkitRelativePath || ''
    const top = rel.split('/').filter(Boolean)[0]
    return top || 'Local App'
  }
}

customElements.define('p2p-app-manager', P2PAppManager)
