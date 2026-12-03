// Settings > AI / LLMs: Pictures and Voice, two closed rows in the model
// area, each with one line on what is set, opening to its models. The
// picture models AI Chat makes pictures with (electronAPI.aiImages,
// src/llm/image/ipc.js) and the voice models (electronAPI.voice,
// src/llm/voice/ipc.js), all run on this computer. settings.js saves the
// choices, from the hidden llm-image-model, llm-stt-model and llm-voice
// fields; this file draws the rest.
//
// Names, licenses and error messages come from the main process, so they
// only ever go in as text, never as markup.
//
// The helpers up to start() are pure, for test/llm/settings-media-ui.test.js.

import { cleanError, formatBytes, askFirst } from './ai-mesh-settings.js'

// How often the lists are asked for again while the section shows, for
// downloads started from AI Chat or another window.
const REFRESH_MS = 5000

const CONTROL = /[\u0000-\u001f\u007f]+/g // eslint-disable-line no-control-regex

function plain (value, max = 200) {
  return typeof value === 'string' ? value.replace(CONTROL, ' ').trim().slice(0, max) : ''
}

// Why this computer cannot make pictures, or ''.
export function imageReasonText (reason) {
  switch (reason) {
    case 'os-too-old': return 'Making pictures needs macOS 26 or later. Update macOS to use it.'
    case 'no-build': return 'Pictures cannot be made on this kind of computer yet.'
    default: return ''
  }
}

// Why voice does not run here, or ''.
export function voiceReasonText (reason) {
  switch (reason) {
    case 'os-too-old': return 'Voice needs macOS 15 or later. Update macOS to use it.'
    case 'no-build': return 'Voice is not available on this kind of computer yet.'
    case 'not-included': return 'This copy of PeerSky has no voice engine for this computer.'
    default: return ''
  }
}

// The error line for a computer that cannot make pictures or use voice: the
// words the main process sends (status.message, the ones AI Chat shows
// too), else the same words from here. '' while it can.
export function unsupportedText (status, reasonText) {
  if (!status || status.available) return ''
  return plain(status.message, 300) || reasonText(status.reason)
}

// A license's page, only when it is an https address.
export function licenseUrl (value) {
  try {
    const url = new URL(String(value))
    return url.protocol === 'https:' ? url.href : null
  } catch (_) {
    return null
  }
}

const VOICE_LICENSES = {
  MIT: 'MIT',
  'Apache-2.0': 'Apache 2.0',
  'OpenRAIL-M': 'OpenRAIL-M'
}

function licenseName (name) {
  return Object.hasOwn(VOICE_LICENSES, name) ? VOICE_LICENSES[name] : plain(name, 80)
}

/**
 * Downloads by model id, from progress events. Pictures send { id, ... },
 * voice { pack, ... }: progress with received and total, then done, or
 * error and stopped. A download that was stopped just goes.
 */
export function applyProgress (downloads, event) {
  const next = new Map(downloads)
  if (!event || typeof event !== 'object') return next
  const id = typeof event.id === 'string' ? event.id : typeof event.pack === 'string' ? event.pack : ''
  if (!id) return next
  if (event.done || event.stopped) {
    next.delete(id)
    return next
  }
  const was = next.get(id) || { received: 0, total: 0 }
  if (event.error) {
    next.set(id, { ...was, state: 'failed', error: plain(String(event.error), 300) || 'The download failed.' })
    return next
  }
  const received = Number.isFinite(event.received) && event.received >= 0 ? event.received : was.received
  const total = Number.isFinite(event.total) && event.total >= 0 ? event.total : was.total
  next.set(id, { received, total, state: 'downloading', error: null, ...(was.seen ? { seen: true } : {}) })
  return next
}

// Downloads a status lists that the page has not heard of: begun from AI
// Chat, another window, or before the page opened. skip: ones just stopped.
// One taken from an earlier status goes once a status no longer lists it;
// the page's own downloads go when their request ends.
export function mergeProgress (downloads, items, skip = new Set()) {
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i.id === 'string') : []
  const next = new Map(downloads)
  for (const [id, entry] of next) {
    if (!entry.seen) continue
    const item = list.find((i) => i.id === id)
    if (!item?.downloading || item.installed) next.delete(id)
  }
  for (const item of list) {
    const d = item.downloading
    if (!d || item.installed || skip.has(item.id)) continue
    const was = next.get(item.id)
    if (was && !was.seen) continue
    next.set(item.id, {
      received: Number.isFinite(d.received) && d.received >= 0 ? d.received : 0,
      total: Number.isFinite(d.total) && d.total >= 0 ? d.total : 0,
      state: 'downloading',
      error: null,
      seen: true
    })
  }
  return next
}

export function progressText (entry) {
  if (!entry) return ''
  if (entry.state === 'failed') return entry.error || 'The download failed.'
  if (!(entry.total > 0)) return 'Starting...'
  return `${formatBytes(entry.received)} of ${formatBytes(entry.total)}`
}

export function progressPercent (entry) {
  if (!(entry?.total > 0)) return 0
  return Math.max(0, Math.min(100, Math.floor((entry.received / entry.total) * 100)))
}

// What a row offers: download, downloading (Cancel), installed (Remove),
// or nothing where the engine cannot run.
function rowState (installed, entry, canRun) {
  if (installed) return 'installed'
  if (entry?.state === 'downloading') return 'downloading'
  if (!canRun) return 'unavailable'
  return 'download'
}

// The picture models, smallest first, as the list draws them.
export function imageRows (status, downloads = new Map()) {
  const models = Array.isArray(status?.models) ? status.models.filter((m) => m && typeof m.id === 'string') : []
  const canRun = !!status?.available
  return models.map((m) => {
    const entry = downloads.get(m.id) || null
    const meta = [formatBytes(m.bytes)]
    if (m.need > 0) meta.push(`Needs ${formatBytes(m.need)} of memory`)
    return {
      id: m.id,
      name: plain(m.name, 120) || m.id,
      why: plain(m.why, 300),
      meta: meta.join(' · '),
      fit: m.fits ? 'good' : 'too-big',
      fitText: m.fits ? 'Fits this computer' : 'Needs more memory than this computer has',
      license: { name: plain(m.license?.name, 80) || 'License', url: licenseUrl(m.license?.url) },
      state: rowState(!!m.installed, entry, canRun),
      progress: entry,
      inUse: status?.selected === m.id,
      bytes: Number.isFinite(m.bytes) ? m.bytes : 0,
      fits: !!m.fits
    }
  })
}

// The model select: Automatic, then the models here. A saved choice that is
// not here stays listed, so it is not lost.
export function imageOptions (status, saved = '') {
  const models = Array.isArray(status?.models) ? status.models.filter((m) => m && typeof m.id === 'string') : []
  const installed = models.filter((m) => m.installed)
  const auto = models.find((m) => m.id === status?.selected)
  const options = [{ value: '', label: !saved && auto ? `Automatic (${plain(auto.name, 120)})` : 'Automatic' }]
  for (const m of installed) options.push({ value: m.id, label: plain(m.name, 120) || m.id })
  let selected = ''
  if (saved) {
    if (!installed.some((m) => m.id === saved)) {
      const known = models.find((m) => m.id === saved)
      options.push({ value: saved, label: `${known ? plain(known.name, 120) : 'Chosen model'}, not downloaded` })
    }
    selected = saved
  }
  return { options, selected }
}

// What the select needs said under it, or '': the closed row already names
// the model in use.
export function imageHint (status) {
  if (!status) return ''
  const models = Array.isArray(status.models) ? status.models : []
  if (!models.some((m) => m?.installed)) return 'No picture model yet. Download one below.'
  if (!models.some((m) => m?.id === status.selected)) return 'None of the models here fits this computer. Choose one to use it anyway.'
  return ''
}

// The closed Pictures row's line: what AI Chat makes pictures with, or why
// none. The first download under way shows instead.
export function picturesLine (status, downloads = new Map()) {
  if (!status) return ''
  const models = Array.isArray(status.models) ? status.models : []
  for (const [id, entry] of downloads) {
    if (entry?.state !== 'downloading') continue
    const m = models.find((x) => x?.id === id)
    return `Downloading ${plain(m?.name, 60) || 'a model'}${entry.total > 0 ? `, ${progressPercent(entry)}%` : ''}`
  }
  if (!status.available) return status.reason === 'os-too-old' ? 'Needs macOS 26 or later. Update macOS.' : 'Not on this kind of computer'
  const used = models.find((m) => m?.id === status.selected)
  if (used) return `${plain(used.name, 60)} on this computer`
  return models.some((m) => m?.installed) ? 'No model that fits this computer' : 'No model yet'
}

export function imageNote (status) {
  if (!status?.available) return 'Models download from Hugging Face.'
  if (status.engine && !status.engine.present && status.engine.downloads) {
    return 'Pictures are made on this computer. Models download from Hugging Face, and the picture engine from GitHub the first time you make a picture.'
  }
  return 'Pictures are made on this computer. Models download from Hugging Face.'
}

// Voice packs of some kinds, as the list draws them.
export function packRows (status, kinds, downloads = new Map()) {
  const packs = Array.isArray(status?.packs) ? status.packs.filter((p) => p && typeof p.id === 'string' && kinds.includes(p.kind)) : []
  const canRun = !!status?.available
  const chosen = status?.chosen || {}
  return packs.map((p) => {
    const entry = downloads.get(p.id) || null
    const meta = [formatBytes(p.bytes)]
    if (p.kind === 'tts' && Array.isArray(p.languages)) meta.push(p.languages.length === 1 ? 'English' : `${p.languages.length} languages`)
    let tag = ''
    if (p.kind === 'stt' && p.id === (chosen.stt || status?.recommended?.stt)) tag = chosen.stt ? 'Chosen' : 'Recommended'
    if (p.kind === 'tts' && p.id === status?.recommended?.tts) tag = 'Default'
    return {
      id: p.id,
      kind: p.kind,
      name: plain(p.name, 120) || plain(p.title, 120) || p.id,
      why: plain(p.why, 300),
      meta: meta.join(' · '),
      tag,
      license: { name: licenseName(p.license) || 'License', url: licenseUrl(p.licenseUrl) },
      // The RAIL licenses list uses they do not allow; the page says so.
      rail: /RAIL/i.test(String(p.license || '')),
      state: rowState(!!p.installed, entry, canRun),
      progress: entry,
      bytes: Number.isFinite(p.bytes) ? p.bytes : 0
    }
  })
}

// The speech to text select: Automatic, then the models here.
export function sttOptions (status, saved = '') {
  const packs = Array.isArray(status?.packs) ? status.packs.filter((p) => p?.kind === 'stt') : []
  const installed = packs.filter((p) => p.installed)
  const name = (p) => plain(p.name, 120) || plain(p.title, 120) || p.id
  const recommended = packs.find((p) => p.id === status?.recommended?.stt)
  // Automatic uses the recommended model when it is here, else the first here.
  const auto = recommended?.installed ? recommended : installed[0]
  const options = [{ value: '', label: auto ? `Automatic (${name(auto)})` : 'Automatic' }]
  for (const p of installed) options.push({ value: p.id, label: name(p) })
  if (saved && !installed.some((p) => p.id === saved)) {
    const known = packs.find((p) => p.id === saved)
    options.push({ value: saved, label: `${known ? name(known) : 'Chosen model'}, not downloaded` })
  }
  return { options, selected: saved || '' }
}

const PACK_NAMES = { 'supertonic-3': 'Supertonic 3', 'kokoro-en': 'Kokoro, English' }

export function voiceLabel (v) {
  const name = plain(v?.name, 60) || 'Voice'
  if (v?.accent === 'us') return `${name} (American)`
  if (v?.accent === 'gb') return `${name} (British)`
  return name
}

// The voice select, by pack: only voices that are here, and Default first.
// A saved voice that is not here stays listed.
export function voiceOptions (voices, saved = '', defaultVoice = '') {
  const list = Array.isArray(voices) ? voices.filter((v) => v && typeof v.id === 'string') : []
  const def = list.find((v) => v.id === defaultVoice)
  const groups = []
  for (const v of list.filter((x) => x.installed)) {
    let group = groups.find((g) => g.pack === v.pack)
    if (!group) {
      group = { pack: v.pack, label: PACK_NAMES[v.pack] || plain(v.pack, 60), options: [] }
      groups.push(group)
    }
    group.options.push({ value: v.id, label: voiceLabel(v) })
  }
  const first = [{ value: '', label: def ? `Default (${PACK_NAMES[def.pack] || def.pack}, ${voiceLabel(def)})` : 'Default' }]
  if (saved && !list.some((v) => v.id === saved && v.installed)) {
    const known = list.find((v) => v.id === saved)
    first.push({ value: saved, label: `${known ? voiceLabel(known) : 'Chosen voice'}, not downloaded` })
  }
  return { first, groups, selected: saved || '' }
}

// The voice Play sample plays: the one chosen, else the default. null while
// its pack is not here.
export function sampleVoice (voices, chosen, defaultVoice) {
  const id = chosen || defaultVoice
  const v = (Array.isArray(voices) ? voices : []).find((x) => x?.id === id)
  return v?.installed ? v.id : null
}

// What is missing for voice in AI Chat, as one line. A speech to text model
// and a voice are all it needs: voice detection ships with PeerSky.
export function voiceSummary (status) {
  if (!status?.available) return ''
  const packs = Array.isArray(status.packs) ? status.packs : []
  const has = (kind) => packs.some((p) => p?.kind === kind && p.installed)
  const missing = []
  if (!has('stt')) missing.push('a speech to text model')
  if (!has('tts')) missing.push('a voice')
  if (missing.length === 0) return 'Voice is ready in AI Chat.'
  return `For voice in AI Chat, download ${missing.join(' and ')}.`
}

const STT_SHORT = { 'whisper-base': 'Base', 'whisper-small': 'Small', 'whisper-turbo': 'Turbo' }

// The speech to text model voice uses: the chosen one while it is here,
// else the recommended one, else the first here, as src/llm/voice does.
function sttInUse (packs, chosen, recommended) {
  const here = packs.filter((p) => p?.kind === 'stt' && p.installed)
  return here.find((p) => p.id === chosen) || here.find((p) => p.id === recommended) || here[0] || null
}

// The closed Voice row's line, as "Small + Female 4", or what is missing.
// The first download under way shows instead.
export function voiceLine (status, voices = [], { stt = '', voice = '' } = {}, downloads = new Map()) {
  if (!status) return ''
  const packs = Array.isArray(status.packs) ? status.packs : []
  for (const [id, entry] of downloads) {
    if (entry?.state !== 'downloading') continue
    const p = packs.find((x) => x?.id === id)
    return `Downloading ${plain(p?.name, 60) || 'a model'}${entry.total > 0 ? `, ${progressPercent(entry)}%` : ''}`
  }
  if (!status.available) return status.reason === 'os-too-old' ? 'Needs macOS 15 or later. Update macOS.' : 'Not on this computer'
  const s = sttInUse(packs, stt, status.recommended?.stt)
  const v = sampleVoice(voices, voice, status.defaultVoice) || sampleVoice(voices, '', status.defaultVoice) ||
    (Array.isArray(voices) ? voices.find((x) => x?.installed)?.id : null)
  if (!s && !v) return 'Not set up yet'
  if (!s) return 'No speech to text model yet'
  if (!v) return 'No voice yet'
  const named = voices.find((x) => x.id === v)
  return `${STT_SHORT[s.id] || plain(s.name, 40)} + ${voiceLabel(named)}`
}

// Whether an IPC error is a download that was stopped on purpose.
export function isStopped (err) {
  return err?.code === 'ERR_ABORTED' || /\bStopped$/.test(cleanError(err))
}

// --- The page ---

if (typeof window !== 'undefined' && typeof document !== 'undefined') start()

function start () {
  const $ = (id) => document.getElementById(id)
  const section = $('llm-section')
  if (!section || !$('ai-pictures') || !$('ai-voice')) return
  const images = window.electronAPI?.aiImages || null
  const voice = window.electronAPI?.voice || null

  const state = {
    image: null,
    voice: null,
    voices: [],
    imageDownloads: new Map(),
    voiceDownloads: new Map()
  }
  // Downloads cancelled here in the last few seconds: a status asked for
  // before the cancel may still list them.
  const stopped = new Map()
  const unsubscribe = []
  let live = false
  let timer = null
  let imageRequest = 0
  let voiceRequest = 0
  let player = null

  function el (tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key === 'onclick') node.addEventListener('click', value)
      else node.setAttribute(key, value === true ? '' : String(value))
    }
    for (const child of children.flat()) {
      if (child !== null && child !== undefined && child !== false) node.append(child)
    }
    return node
  }

  function setText (id, text) {
    const node = $(id)
    if (node && node.textContent !== text) node.textContent = text
  }

  function toast (message, type = 'success') {
    if (typeof window.showSettingsSavedMessage === 'function') window.showSettingsSavedMessage(message, type)
  }

  function recentlyStopped () {
    const now = Date.now()
    for (const [id, at] of stopped) if (now - at > 10_000) stopped.delete(id)
    return new Set(stopped.keys())
  }

  // A choice is an llm setting: settings.js saves it when its hidden field
  // changes.
  function choose (id, value) {
    const hidden = $(id)
    if (!hidden || hidden.value === value) return
    hidden.value = value
    hidden.dispatchEvent(new Event('change', { bubbles: true }))
  }

  // --- Status ---

  async function refreshImages () {
    if (!images?.status) return
    const id = ++imageRequest
    let status
    try {
      status = await images.status()
      setText('ai-image-error', '')
    } catch (err) {
      if (id !== imageRequest) return
      setText('ai-image-error', cleanError(err))
      return
    }
    if (id !== imageRequest) return
    state.image = status && typeof status === 'object' ? status : null
    state.imageDownloads = mergeProgress(state.imageDownloads, state.image?.models, recentlyStopped())
    renderImages()
  }

  async function refreshVoice () {
    if (!voice?.status) return
    const id = ++voiceRequest
    let status
    let voices
    try {
      [status, voices] = await Promise.all([voice.status(), voice.voices()])
      setText('ai-voice-error', '')
    } catch (err) {
      if (id !== voiceRequest) return
      setText('ai-voice-error', cleanError(err))
      return
    }
    if (id !== voiceRequest) return
    state.voice = status && typeof status === 'object' ? status : null
    state.voices = Array.isArray(voices) ? voices : []
    state.voiceDownloads = mergeProgress(state.voiceDownloads, state.voice?.packs, recentlyStopped())
    renderVoice()
  }

  function refresh () {
    refreshImages()
    refreshVoice()
  }

  // --- Rows ---

  // Rows update in place: rebuilding them four times a second, as progress
  // comes in, would take the focus off their Cancel buttons.
  function drawRows (list, rows, nodes, actions) {
    for (const [id, node] of nodes) {
      if (!rows.some((r) => r.id === id)) {
        node.remove()
        nodes.delete(id)
      }
    }
    rows.forEach((row, index) => {
      let node = nodes.get(row.id)
      if (!node) {
        const download = el('button', { type: 'button', class: 'btn btn-primary', text: 'Download' })
        download.addEventListener('click', () => actions.download(row.id))
        const cancel = el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel' })
        cancel.addEventListener('click', () => actions.cancel(row.id))
        const remove = el('button', { type: 'button', class: 'btn btn-secondary aim-btn-danger', text: 'Remove' })
        remove.addEventListener('click', () => actions.remove(row.id))
        node = el('div', { class: 'aim-media' },
          el('div', { class: 'aim-item' },
            el('div', { class: 'aim-item-text' },
              el('div', { class: 'aim-card-head aim-media-head' },
                el('div', { class: 'aim-item-title' }),
                el('span', { class: 'aim-fit' }),
                el('span', { class: 'aim-media-tag' })
              ),
              el('div', { class: 'aim-item-desc aim-media-why' }),
              el('div', { class: 'aim-item-desc aim-media-meta' },
                el('span', { class: 'aim-media-size' }),
                ' · License: ',
                el('a', { class: 'aim-media-license', target: '_blank', rel: 'noreferrer' })
              ),
              el('div', { class: 'aim-item-desc aim-media-rail', hidden: true, text: 'Its license lists uses it does not allow.' })
            ),
            el('div', { class: 'aim-actions' }, download, cancel, remove)
          ),
          el('div', { class: 'aim-progress' }, el('div', { class: 'aim-progress-fill' })),
          el('div', { class: 'aim-item-desc aim-media-progress' })
        )
        node.dataset.id = row.id
        nodes.set(row.id, node)
      }
      if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null)
      node.querySelector('.aim-item-title').textContent = row.name
      const fit = node.querySelector('.aim-fit')
      fit.hidden = !row.fitText
      if (row.fitText) {
        fit.className = `aim-fit aim-fit-${row.fit}`
        fit.textContent = row.fitText
      }
      const tag = node.querySelector('.aim-media-tag')
      const tagText = row.inUse ? 'Used by AI Chat' : row.tag || ''
      tag.hidden = !tagText
      tag.textContent = tagText
      node.querySelector('.aim-media-why').textContent = row.why
      node.querySelector('.aim-media-size').textContent = row.meta
      const link = node.querySelector('.aim-media-license')
      link.textContent = row.license.name
      if (row.license.url) link.setAttribute('href', row.license.url)
      else link.removeAttribute('href')
      node.querySelector('.aim-media-rail').hidden = !row.rail
      const [download, cancel, remove] = node.querySelectorAll('.aim-actions > button')
      download.hidden = row.state !== 'download'
      download.textContent = row.progress?.state === 'failed' ? 'Try again' : 'Download'
      download.setAttribute('aria-label', `Download ${row.name}`)
      cancel.hidden = row.state !== 'downloading'
      cancel.setAttribute('aria-label', `Cancel the download of ${row.name}`)
      remove.hidden = row.state !== 'installed'
      remove.setAttribute('aria-label', `Remove ${row.name}`)
      const going = row.state === 'downloading'
      const failed = row.progress?.state === 'failed' && row.state !== 'installed'
      node.classList.toggle('failed', failed)
      node.querySelector('.aim-progress').hidden = !going
      node.querySelector('.aim-progress-fill').style.width = `${progressPercent(row.progress)}%`
      const text = node.querySelector('.aim-media-progress')
      text.hidden = !(going || failed)
      text.textContent = going || failed ? progressText(row.progress) : ''
      if (failed) text.setAttribute('role', 'alert')
      else text.removeAttribute('role')
    })
  }

  function fillSelect (select, groups) {
    const signature = JSON.stringify(groups)
    if (select.dataset.signature === signature) return
    select.dataset.signature = signature
    const nodes = []
    for (const g of groups) {
      if (g.label === null) {
        for (const o of g.options) nodes.push(new Option(o.label, o.value))
      } else {
        const group = document.createElement('optgroup')
        group.label = g.label
        for (const o of g.options) group.append(new Option(o.label, o.value))
        nodes.push(group)
      }
    }
    select.replaceChildren(...nodes)
  }

  // --- Pictures ---

  const imageNodes = new Map()

  function renderImages () {
    const status = state.image
    const select = $('ai-image-select')
    const saved = $('llm-image-model').value || ''
    const { options, selected } = imageOptions(status, saved)
    fillSelect(select, [{ label: null, options }])
    if (select.value !== selected) select.value = selected
    select.disabled = !images
    setText('ai-image-hint', images ? imageHint(status) : 'Pictures cannot be set up from this page.')
    const reason = unsupportedText(status, imageReasonText)
    setText('ai-image-reason', reason)
    $('ai-image-reason').hidden = !reason
    $('ai-pictures-line').classList.toggle('aim-media-problem', !!reason)
    setText('ai-image-note', status ? imageNote(status) : '')
    const rows = imageRows(status, state.imageDownloads)
    drawRows($('ai-image-list'), rows, imageNodes, { download: downloadImage, cancel: cancelImage, remove: removeImage })
    setText('ai-pictures-line', picturesLine(status, state.imageDownloads))
  }

  async function downloadImage (id) {
    const row = imageRows(state.image, state.imageDownloads).find((r) => r.id === id)
    if (!row || !images?.download) return
    if (!row.fits && !(await askFirst({ title: `Download ${row.name} anyway?`, text: 'It needs more memory than this computer has, so it may not run.', yes: 'Download anyway', danger: false }))) return
    setText('ai-image-error', '')
    stopped.delete(id)
    state.imageDownloads = applyProgress(state.imageDownloads, { id, received: 0, total: row.bytes })
    renderImages()
    try {
      await images.download(id)
      toast(`Downloaded ${row.name}`)
    } catch (err) {
      if (!isStopped(err)) state.imageDownloads = applyProgress(state.imageDownloads, { id, error: cleanError(err) })
    }
    if (state.imageDownloads.get(id)?.state === 'downloading') state.imageDownloads.delete(id)
    refreshImages()
  }

  async function cancelImage (id) {
    stopped.set(id, Date.now())
    state.imageDownloads = applyProgress(state.imageDownloads, { id, stopped: true })
    renderImages()
    try {
      await images.cancel(id)
    } catch (err) {
      setText('ai-image-error', cleanError(err))
    }
    refreshImages()
  }

  async function removeImage (id) {
    const row = imageRows(state.image).find((r) => r.id === id)
    if (!row || !(await askFirst({ title: `Remove ${row.name}?`, text: 'Its files are deleted from this computer.', yes: 'Remove' }))) return
    setText('ai-image-error', '')
    try {
      await images.remove(id)
      if ($('llm-image-model').value === id) choose('llm-image-model', '')
      toast(`Removed ${row.name}`)
    } catch (err) {
      setText('ai-image-error', cleanError(err))
    }
    refreshImages()
  }

  // --- Voice ---

  const sttNodes = new Map()
  const ttsNodes = new Map()

  function renderVoice () {
    const status = state.voice
    const reason = !voice ? 'Voice cannot be set up from this page.' : unsupportedText(status, voiceReasonText)
    setText('ai-voice-reason', reason)
    $('ai-voice-reason').hidden = !reason
    $('ai-voice-line').classList.toggle('aim-media-problem', !!reason)

    const stt = $('ai-stt-select')
    const savedStt = $('llm-stt-model').value || ''
    const sttChoice = sttOptions(status, savedStt)
    fillSelect(stt, [{ label: null, options: sttChoice.options }])
    if (stt.value !== sttChoice.selected) stt.value = sttChoice.selected
    stt.disabled = !voice

    const voices = $('ai-voice-select')
    const savedVoice = $('llm-voice').value || ''
    const voiceChoice = voiceOptions(state.voices, savedVoice, status?.defaultVoice || '')
    fillSelect(voices, [{ label: null, options: voiceChoice.first }, ...voiceChoice.groups])
    if (voices.value !== voiceChoice.selected) voices.value = voiceChoice.selected
    voices.disabled = !voice
    renderPlay()

    const withChoice = status ? { ...status, chosen: { stt: savedStt, voice: savedVoice } } : status
    // Voice detection ships with PeerSky: no row for it.
    drawRows($('ai-stt-list'), packRows(withChoice, ['stt'], state.voiceDownloads), sttNodes, voiceActions)
    drawRows($('ai-tts-list'), packRows(withChoice, ['tts'], state.voiceDownloads), ttsNodes, voiceActions)
    setText('ai-voice-summary', voiceSummary(status))
    setText('ai-voice-line', voiceLine(status, state.voices, { stt: savedStt, voice: savedVoice }, state.voiceDownloads))
  }

  function renderPlay () {
    const button = $('ai-voice-play')
    const id = sampleVoice(state.voices, $('llm-voice').value || '', state.voice?.defaultVoice || '')
    if (player?.loading) {
      button.textContent = 'Loading...'
      button.disabled = true
      return
    }
    button.textContent = player ? 'Stop' : 'Play sample'
    button.disabled = !player && !(voice?.sample && state.voice?.available && id)
  }

  function packName (id) {
    const pack = (state.voice?.packs || []).find((p) => p.id === id)
    return plain(pack?.name, 120) || plain(pack?.title, 120) || id
  }

  async function downloadPack (id) {
    if (!voice?.download) return
    const pack = (state.voice?.packs || []).find((p) => p.id === id)
    setText('ai-voice-error', '')
    stopped.delete(id)
    state.voiceDownloads = applyProgress(state.voiceDownloads, { pack: id, received: 0, total: pack?.bytes || 0 })
    renderVoice()
    try {
      await voice.download(id)
      toast(`Downloaded ${packName(id)}`)
    } catch (err) {
      if (!isStopped(err)) state.voiceDownloads = applyProgress(state.voiceDownloads, { pack: id, error: cleanError(err) })
    }
    if (state.voiceDownloads.get(id)?.state === 'downloading') state.voiceDownloads.delete(id)
    refreshVoice()
  }

  async function cancelPack (id) {
    stopped.set(id, Date.now())
    state.voiceDownloads = applyProgress(state.voiceDownloads, { pack: id, stopped: true })
    renderVoice()
    try {
      await voice.cancel(id)
    } catch (err) {
      setText('ai-voice-error', cleanError(err))
    }
    refreshVoice()
  }

  async function removePack (id) {
    const name = packName(id)
    if (!(await askFirst({ title: `Remove ${name}?`, text: 'Its files are deleted from this computer.', yes: 'Remove' }))) return
    setText('ai-voice-error', '')
    try {
      await voice.remove(id)
      if ($('llm-stt-model').value === id) choose('llm-stt-model', '')
      if (($('llm-voice').value || '').split(':')[0] === id) choose('llm-voice', '')
      stopSample()
      toast(`Removed ${name}`)
    } catch (err) {
      setText('ai-voice-error', cleanError(err))
    }
    refreshVoice()
  }

  const voiceActions = { download: downloadPack, cancel: cancelPack, remove: removePack }

  function stopSample () {
    if (!player) return
    const current = player
    player = null
    try { current.audio?.pause() } catch (_) {}
    if (current.url) URL.revokeObjectURL(current.url)
    renderPlay()
  }

  async function playSample () {
    if (player) return stopSample()
    const id = sampleVoice(state.voices, $('llm-voice').value || '', state.voice?.defaultVoice || '')
    if (!id || !voice?.sample) return
    setText('ai-voice-error', '')
    const mine = { loading: true }
    player = mine
    renderPlay()
    try {
      const { wav } = await voice.sample(id)
      if (player !== mine) return
      const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
      const audio = new Audio(url)
      Object.assign(mine, { loading: false, audio, url })
      audio.addEventListener('ended', () => { if (player === mine) stopSample() })
      renderPlay()
      await audio.play()
    } catch (err) {
      if (player === mine) {
        stopSample()
        setText('ai-voice-error', cleanError(err))
      }
    }
  }

  // --- Live while the section shows ---

  function onImageDownload (event) {
    if (event?.id && stopped.has(event.id) && !event.done && !event.error) return
    state.imageDownloads = applyProgress(state.imageDownloads, event)
    if (event?.done || event?.error || event?.stopped) refreshImages()
    else renderImages()
  }

  function onVoiceDownload (event) {
    if (event?.pack && stopped.has(event.pack) && !event.done && !event.error) return
    state.voiceDownloads = applyProgress(state.voiceDownloads, event)
    if (event?.done || event?.error || event?.stopped) refreshVoice()
    else renderVoice()
  }

  function updateLive () {
    const want = section.classList.contains('active') && document.visibilityState === 'visible' && !!(images || voice)
    if (want === live) return
    live = want
    if (live) {
      try {
        if (images?.onDownload) unsubscribe.push(images.onDownload(onImageDownload))
        if (voice?.onDownload) unsubscribe.push(voice.onDownload(onVoiceDownload))
      } catch (err) {
        console.warn('Picture and voice download events not available:', err)
      }
      refresh()
      timer = setInterval(refresh, REFRESH_MS)
    } else {
      for (const off of unsubscribe.splice(0)) {
        try { if (typeof off === 'function') off() } catch (_) {}
      }
      clearInterval(timer)
      timer = null
      imageRequest++
      voiceRequest++
      stopSample()
    }
  }

  // The rows sit in the built-in engine's model area, and under the other
  // server's fields while that is the engine: pictures and voice run here
  // with either.
  function place (provider) {
    const media = $('ai-media')
    const home = $('ai-models-error')?.closest('.settings-section')
    const target = provider === 'custom' ? $('ai-media-custom-slot') : home
    if (target && media.parentElement !== target) target.append(media)
  }

  // Open or closed, for this session only.
  const OPEN_KEY = 'peersky-settings-ai-media-open'
  function rememberOpen () {
    try {
      sessionStorage.setItem(OPEN_KEY, JSON.stringify({ pictures: $('ai-pictures').open, voice: $('ai-voice').open }))
    } catch (_) {}
  }
  try {
    const was = JSON.parse(sessionStorage.getItem(OPEN_KEY) || '{}')
    if (was.pictures === true) $('ai-pictures').open = true
    if (was.voice === true) $('ai-voice').open = true
  } catch (_) {}
  for (const id of ['ai-pictures', 'ai-voice']) $(id).addEventListener('toggle', rememberOpen)

  $('ai-image-select').addEventListener('change', (event) => {
    choose('llm-image-model', event.target.value)
    renderImages()
  })
  $('ai-stt-select').addEventListener('change', (event) => {
    choose('llm-stt-model', event.target.value)
    renderVoice()
  })
  $('ai-voice-select').addEventListener('change', (event) => {
    stopSample()
    choose('llm-voice', event.target.value)
    renderVoice()
  })
  $('ai-voice-play').addEventListener('click', playSample)

  // The saved choices are in once settings.js has loaded them; which picture
  // model AI Chat uses is asked again once they are saved.
  document.addEventListener('llm-settings-loaded', (event) => {
    place(event.detail?.provider)
    renderImages()
    renderVoice()
  })
  $('llm-provider')?.addEventListener('change', (event) => place(event.target.value))
  document.addEventListener('llm-settings-saved', () => {
    if (live) refreshImages()
  })

  new MutationObserver(updateLive).observe(section, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('visibilitychange', updateLive)
  window.addEventListener('pagehide', () => {
    for (const off of unsubscribe.splice(0)) {
      try { if (typeof off === 'function') off() } catch (_) {}
    }
    clearInterval(timer)
    stopSample()
  })

  place($('llm-provider')?.value)
  renderImages()
  renderVoice()
  updateLive()
}
