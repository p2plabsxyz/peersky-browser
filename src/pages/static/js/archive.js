/* global askFirst, loadP2PStorage */
const COPY_ICON = '<img src="peersky://static/assets/svg/copy.svg" width="16" height="16" alt="Copy">'
const OPEN_ICON = '<img src="peersky://static/assets/svg/box-arrow-up-right.svg" width="16" height="16" alt="Open">'
const REMOVE_ICON = '<img src="peersky://static/assets/svg/close.svg" width="16" height="16" alt="Remove">'
const DELETE_ICON = '<img src="peersky://static/assets/svg/trash.svg" width="16" height="16" alt="Delete">'

// The Hyper entries the lists were last drawn from, after the time filter. A
// row of P2P app drives stands for all of an app's entries, found here.
let shownHyperEntries = []

// The button that takes one row off its list. The data itself stays.
function removeButton (list, id, name) {
  const label = `Remove ${name} from the list`
  return `<button class="archive-action-btn remove-btn" data-remove-list="${list}" data-remove-id="${id}" title="Remove from the list" aria-label="${label}">${REMOVE_ICON}</button>`
}

function attachRemoveListeners (container) {
  container.querySelectorAll('.remove-btn').forEach(btn => {
    if (btn.dataset.listenerAttached) return
    btn.dataset.listenerAttached = 'true'
    btn.addEventListener('click', async () => {
      if (!settingsAPI?.settings?.removeArchiveEntries) return
      const { removeList, removeId } = btn.dataset
      const list = removeList === 'hyper-app' ? 'hyper' : removeList
      const ids = removeList === 'hyper-app'
        ? [...new Set(shownHyperEntries.filter(item => item.name === removeId).map(item => item.key))]
        : [removeId]
      if (ids.length === 0) return
      btn.disabled = true
      try {
        const result = await settingsAPI.settings.removeArchiveEntries(list, ids)
        if (!result || result.success === false) throw new Error(result?.error || 'Unknown error')
        await loadArchiveData({ keepPage: true })
        showSettingsSavedMessage('Removed from the list')
      } catch (err) {
        btn.disabled = false
        showSettingsSavedMessage('Could not remove it from the list: ' + (err?.message || String(err)), 'error')
      }
    })
  })
}

// The button that deletes an upload itself, here, and frees its space.
function deleteButton (address, name) {
  return `<button class="archive-action-btn delete-btn" data-delete-address="${address}" data-delete-name="${name}" title="Delete" aria-label="Delete ${name}">${DELETE_ICON}</button>`
}

function attachDeleteListeners (container) {
  container.querySelectorAll('.delete-btn').forEach(btn => {
    if (btn.dataset.listenerAttached) return
    btn.dataset.listenerAttached = 'true'
    btn.addEventListener('click', async () => {
      if (!settingsAPI?.settings?.deleteUpload) return
      const { deleteAddress, deleteName } = btn.dataset
      const sure = await askFirst({
        title: `Delete ${deleteName}?`,
        text: 'It is deleted from this computer and its space is freed. Copies other people already have stay with them. This cannot be undone.',
        yes: 'Delete',
        danger: true
      })
      if (!sure) return
      btn.disabled = true
      try {
        const result = await settingsAPI.settings.deleteUpload(deleteAddress)
        if (!result?.ok) throw new Error(result?.error || 'Unknown error')
        await loadArchiveData({ keepPage: true })
        loadP2PStorage()
        showSettingsSavedMessage(`${deleteName} deleted`)
      } catch (err) {
        btn.disabled = false
        showSettingsSavedMessage('Could not delete it: ' + (err?.message || String(err)), 'error')
      }
    })
  })
}

// PeerChat keeps the files sent in each room in a drive of its own, named
// from the room. Deleting one here would break the room's attachments.
const isRoomDrive = (name) => typeof name === 'string' && name.startsWith('peerchat-')

// Known names used by built-in P2P apps for their internal draft and published storage
const P2P_APP_DRIVE_NAMES = new Set([
  'p2p-editor-drafts',
  'p2pmd-drafts',
  'peerchat-rooms',
  'p2p-editor',
  'p2pmd',
  'peerchat'
])

// The lists of what was published, in the P2P data section (called Archive
// before, which these names come from)
async function loadArchiveData ({ keepPage = false } = {}) { // eslint-disable-line no-unused-vars
  if (!settingsAPI?.settings?.getArchiveData) return
  try {
    const data = await settingsAPI.settings.getArchiveData()
    const filter = document.getElementById('export-time-filter')?.value || 'all'
    // Calculate cutoff timestamp
    const now = Date.now()
    const durations = { '15m': 15 * 60 * 1000, '1h': 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000, '1w': 7 * 24 * 60 * 60 * 1000 }
    const cutoff = filter === 'all' ? 0 : now - (durations[filter] || 0)
    // Filter data by time
    const filteredHyper = (data.hyper || []).filter(item => item.timestamp >= cutoff)
    shownHyperEntries = filteredHyper
    const filteredIpfs = (data.ipfs || []).filter(item => item.timestamp >= cutoff)
    const filteredEns = normalizeEnsEntries(data.ens).filter(item => {
      if (!item.timestamp || filter === 'all') return true
      return item.timestamp >= cutoff
    })

    const attachCopyListeners = (container) => {
      container.querySelectorAll('.copy-btn').forEach(btn => {
        if (btn.dataset.listenerAttached) return
        btn.dataset.listenerAttached = 'true'
        btn.addEventListener('click', async () => {
          const text = btn.dataset.copy
          let success = false
          try {
            await navigator.clipboard.writeText(text)
            success = true
          } catch {
            try {
              const temp = document.createElement('textarea')
              temp.value = text
              temp.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0'
              document.body.appendChild(temp)
              temp.focus()
              temp.select()
              success = document.execCommand('copy')
              document.body.removeChild(temp)
            } catch {
              success = false
            }
          }
          const originalHTML = btn.innerHTML
          const w = btn.offsetWidth
          btn.style.width = w + 'px'
          btn.textContent = success ? 'Copied!' : 'Failed'
          setTimeout(() => { btn.innerHTML = originalHTML; btn.style.width = '' }, 2000)
        })
      })
    }

    const attachRowListeners = (container) => {
      attachCopyListeners(container)
      attachRemoveListeners(container)
      attachDeleteListeners(container)
    }

    await customElements.whenDefined('pagination-control')

    const allHyper = [...filteredHyper].reverse()
    const p2pDataRaw = allHyper.filter(item => P2P_APP_DRIVE_NAMES.has(item.name))
    const p2pData = [...new Map(
      [...p2pDataRaw].reverse().map(item => [item.name, item])
    ).values()]
    const individualDrives = allHyper.filter(item => !P2P_APP_DRIVE_NAMES.has(item.name))

    const p2pDataPagination = document.getElementById('p2p-data-pagination')
    if (p2pDataPagination) {
      p2pDataPagination.setup({
        data: p2pData,
        searchKeys: ['name', 'key'],
        renderWrapper: (itemsHtml) => `<table class="archive-table"><colgroup><col style="width:30%"><col style="width:50%"><col style="width:20%"></colgroup><thead><tr><th>Name</th><th>Key</th><th>Action</th></tr></thead><tbody>${itemsHtml}</tbody></table>`,
        renderItem: (item) => {
          const safeName = escapeHtml(item.name || 'Unknown')
          const safeKey = escapeHtml(item.key)
          return `<tr>
            <td>${safeName}</td>
            <td class="archive-hash">${safeKey.substring(0, 20)}...</td>
            <td>
              <button class="archive-action-btn copy-btn" data-copy="${safeKey}" title="Copy Key">${COPY_ICON}</button>
              <a href="hyper://${safeKey}/" target="_blank" rel="noopener noreferrer" class="archive-action-btn" title="Open">${OPEN_ICON}</a>
              ${removeButton('hyper-app', safeName, safeName)}
            </td>
          </tr>`
        },
        emptyMessage: '<p class="archive-empty">No P2P app drives found.</p>',
        onRendered: attachRowListeners,
        keepPage
      })
    }

    const hyperPagination = document.getElementById('hyper-pagination')
    if (hyperPagination) {
      hyperPagination.setup({
        data: individualDrives,
        searchKeys: ['name', 'key'],
        renderWrapper: (itemsHtml) => `<table class="archive-table"><colgroup><col style="width:25%"><col style="width:30%"><col style="width:25%"><col style="width:20%"></colgroup><thead><tr><th>Name</th><th>Key</th><th>Time</th><th>Action</th></tr></thead><tbody>${itemsHtml}</tbody></table>`,
        renderItem: (item) => {
          const date = new Date(item.timestamp)
          const time = date.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' }) + ', ' +
                       date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
          const safeName = escapeHtml(item.name || 'Unknown')
          const safeKey = escapeHtml(item.key)
          const safeTime = escapeHtml(time)
          return `<tr>
            <td>${safeName}</td>
            <td class="archive-hash">${safeKey.substring(0, 16)}...</td>
            <td>${safeTime}</td>
            <td>
              <button class="archive-action-btn copy-btn" data-copy="${safeKey}" title="Copy Key">${COPY_ICON}</button>
              <a href="hyper://${safeKey}/" target="_blank" rel="noopener noreferrer" class="archive-action-btn" title="Open">${OPEN_ICON}</a>
              ${isRoomDrive(item.name) ? '' : deleteButton(`hyper://${safeKey}/`, safeName)}
              ${removeButton('hyper', safeKey, safeName)}
            </td>
          </tr>`
        },
        emptyMessage: '<p class="archive-empty">No individual files found.</p>',
        onRendered: attachRowListeners,
        keepPage
      })
    }

    // Render IPFS
    const ipfsPagination = document.getElementById('ipfs-pagination')
    if (ipfsPagination) {
      ipfsPagination.setup({
        data: [...filteredIpfs].reverse(),
        searchKeys: ['name', 'cid'],
        renderWrapper: (itemsHtml) => `<table class="archive-table"><colgroup><col style="width:30%"><col style="width:25%"><col style="width:25%"><col style="width:20%"></colgroup><thead><tr><th>Name</th><th>CID</th><th>Time</th><th>Action</th></tr></thead><tbody>${itemsHtml}</tbody></table>`,
        renderItem: (item) => {
          const date = new Date(item.timestamp)
          const time = date.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' }) + ', ' +
                       date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
          const safeName = escapeHtml(item.name || 'Unknown')
          const safeCid = escapeHtml(item.cid)
          const safeUrl = escapeHtml(item.url)
          const safeTime = escapeHtml(time)
          return `<tr>
            <td>${safeName}</td>
            <td class="archive-hash">${safeCid.substring(0, 16)}...</td>
            <td>${safeTime}</td>
            <td>
              <button class="archive-action-btn copy-btn" data-copy="${safeCid}" title="Copy CID">${COPY_ICON}</button>
              <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="archive-action-btn" title="Open">${OPEN_ICON}</a>
              ${deleteButton(`ipfs://${safeCid}`, safeName)}
              ${removeButton('ipfs', safeCid, safeName)}
            </td>
          </tr>`
        },
        emptyMessage: '<p class="archive-empty">No IPFS uploads found.</p>',
        onRendered: attachRowListeners,
        keepPage
      })
    }

    // Render ENS
    const ensPagination = document.getElementById('ens-pagination')
    if (ensPagination) {
      ensPagination.setup({
        data: filteredEns,
        searchKeys: ['name', 'hash'],
        renderWrapper: (itemsHtml) => `<table class="archive-table"><colgroup><col style="width:35%"><col style="width:40%"><col style="width:25%"></colgroup><thead><tr><th>Name</th><th>Content Hash</th><th>Action</th></tr></thead><tbody>${itemsHtml}</tbody></table>`,
        renderItem: (item) => {
          const rawHash = item.hash || ''
          const safeName = escapeHtml(item.name)
          const safeHash = escapeHtml(rawHash)
          const openLinkHtml = isSupportedEnsOpenTarget(rawHash)
            ? `<a href="${safeHash}" target="_blank" rel="noopener noreferrer" class="archive-action-btn" title="Open">${OPEN_ICON}</a>`
            : ''
          return `<tr>
            <td>${safeName}</td>
            <td class="archive-hash">${safeHash.substring(0, 20)}...</td>
            <td>
              <button class="archive-action-btn copy-btn" data-copy="${safeHash}" title="Copy Hash">${COPY_ICON}</button>
              ${openLinkHtml}
              ${removeButton('ens', safeName, safeName)}
            </td>
          </tr>`
        },
        emptyMessage: '<p class="archive-empty">No ENS records cached.</p>',
        onRendered: attachRowListeners,
        keepPage
      })
    }
  } catch (err) {
    console.error('Failed to load archive data:', err);
    ['hyper', 'ipfs', 'ens'].forEach(prefix => {
      const el = document.getElementById(`${prefix}-pagination`)
      if (el) {
        if (typeof el.setup === 'function') {
          el.setup({ emptyMessage: `<p class="archive-empty error">Error: ${escapeHtml(err.message)}</p>` })
        } else {
          el.innerHTML = `<p class="archive-empty error">Error: ${escapeHtml(err.message)}</p>`
        }
      }
    })
  }
}

// Export the lists as JSON with time filtering
async function exportArchiveData () { // eslint-disable-line no-unused-vars
  if (!settingsAPI?.settings?.getArchiveData) return
  try {
    const data = await settingsAPI.settings.getArchiveData()
    const filter = document.getElementById('export-time-filter')?.value || 'all'
    // Calculate cutoff timestamp
    const now = Date.now()
    const durations = { '15m': 15 * 60 * 1000, '1h': 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000, '1w': 7 * 24 * 60 * 60 * 1000 }
    const cutoff = filter === 'all' ? 0 : now - (durations[filter] || 0)
    const filteredEns = normalizeEnsEntries(data.ens).filter(item => !item.timestamp || item.timestamp >= cutoff)
    // Filter each category by timestamp
    const filtered = {
      hyperdrives: (data.hyper || []).filter(item => item.timestamp >= cutoff).map(item => ({
        name: item.name,
        key: item.key,
        type: item.type || 'drive',
        timestamp: new Date(item.timestamp).toISOString()
      })),
      ipfs: (data.ipfs || []).filter(item => item.timestamp >= cutoff).map(item => ({
        name: item.name,
        cid: item.cid,
        url: item.url,
        timestamp: new Date(item.timestamp).toISOString()
      })),
      ens: filteredEns.map(item => ({
        name: item.name,
        contentHash: item.hash,
        ...(item.timestamp ? { timestamp: new Date(item.timestamp).toISOString() } : {})
      }))
    }
    const totalEntries = filtered.hyperdrives.length + filtered.ipfs.length + filtered.ens.length
    if (totalEntries === 0) {
      showSettingsSavedMessage('No data found for the selected time range', 'error')
      return
    }
    const jsonContent = JSON.stringify(filtered, null, 2)
    if (settingsAPI?.settings?.exportArchive) {
      // Use IPC to show native save dialog
      const result = await settingsAPI.settings.exportArchive(jsonContent)
      if (result && !result.canceled) {
        showSettingsSavedMessage(`Exported ${totalEntries} entries to ${result.filePath}`)
      }
    } else {
      // Fallback: browser download
      const blob = new Blob([jsonContent], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `peersky-p2p-data-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      showSettingsSavedMessage(`Exported ${totalEntries} entries`)
    }
  } catch (err) {
    console.error('Failed to export archive data:', err)
    showSettingsSavedMessage('Export failed: ' + err.message, 'error')
  }
}

function normalizeEnsEntries (rawEns) {
  if (!Array.isArray(rawEns)) return []
  const normalized = []

  for (const entry of rawEns) {
    // Tuple format: [name, hash, timestamp?]
    if (Array.isArray(entry)) {
      const [name, second, third] = entry
      if (typeof second === 'object' && second !== null) {
        // Legacy map value object: [name, { hash|contentHash, timestamp }]
        const hash = second.hash ?? second.contentHash
        const ts = second.timestamp ?? third ?? null
        if (name && hash) normalized.push({ name, hash, timestamp: ts })
      } else if (name && second) {
        normalized.push({ name, hash: second, timestamp: third ?? null })
      }
      continue
    }

    // Object format: { name, hash|contentHash, timestamp? }
    if (entry && typeof entry === 'object') {
      const name = entry.name
      const hash = entry.hash ?? entry.contentHash
      const ts = entry.timestamp ?? null
      if (name && hash) normalized.push({ name, hash, timestamp: ts })
    }
  }

  return normalized
}

function isSupportedEnsOpenTarget (value) {
  if (typeof value !== 'string') return false

  return (
    value.startsWith('ipfs://') ||
    value.startsWith('ipns://') ||
    value.startsWith('IPFS://') ||
    value.startsWith('IPNS://')
  )
}
