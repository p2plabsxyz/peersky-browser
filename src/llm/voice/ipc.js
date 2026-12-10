// The voice channels. AI Chat (peersky://p2p/ai-chat/) may use all of them;
// Settings (peersky://settings) may see what is here, download, cancel and
// remove models, and play a voice's sample. Every other page, P2P app or
// site is refused, and every argument is checked: audio is 16 kHz mono
// 16-bit PCM of a bounded length, text has a bounded length, voices and
// models come from the catalog, and streams and listening sessions belong
// to the page that opened them.

import { ipcMain, webContents } from 'electron'
import settingsManager from '../../settings-manager.js'
import { isPeerskyAppPage, isPeerskyPage } from '../../backup/ipc-caller.js'
import { onPageLeave } from '../page-leave.js'
import { PACKS, WHISPER_LANGUAGES, isSttChoice, isVoiceChoice, voiceById } from './catalog.js'
import * as voice from './index.js'

export const RATE = 16000
export const MAX_TRANSCRIBE_SECONDS = 120
export const MIN_TRANSCRIBE_SECONDS = 0.1
export const MAX_FEED_SECONDS = 1
export const MAX_SPEAK_CHARS = 20000
// About five minutes of speech in one WAV file.
export const MAX_RENDER_CHARS = 5000
// Open at once by one page.
export const MAX_STREAMS = 2
export const MAX_SESSIONS = 2
export const MAX_TRANSCRIBING = 2
// A speech stream nobody reads from for this long is closed.
const STREAM_IDLE = 2 * 60_000

const FORBIDDEN = 'Forbidden'
export const AI_OFF = 'AI is off. Turn it on in Settings > AI / LLMs.'

function aiOn () {
  return settingsManager.settings?.llm?.enabled === true
}

export function isAiChat (event) {
  const frame = event?.senderFrame
  if (!frame || frame.parent) return false
  return isPeerskyAppPage(frame.url, 'p2p', 'ai-chat')
}

export function isSettings (event) {
  const frame = event?.senderFrame
  if (!frame || frame.parent) return false
  return isPeerskyPage(frame.url, 'settings')
}

// The speech to text model and voice chosen in Settings, '' for PeerSky's.
export function chosen () {
  const llm = settingsManager.settings?.llm || {}
  return {
    stt: isSttChoice(llm.sttModel) ? llm.sttModel : '',
    voice: isVoiceChoice(llm.voice) ? llm.voice : ''
  }
}

// Download progress goes to the page that asked and to every Settings page.
function toSettingsPages (channel, data, except = null) {
  let all = []
  try { all = webContents.getAllWebContents() } catch {}
  for (const wc of all) {
    try {
      if (wc === except || wc.isDestroyed()) continue
      if (isPeerskyPage(wc.getURL(), 'settings')) wc.send(channel, data)
    } catch {}
  }
}

function bad (what) {
  return new TypeError(`Bad ${what}`)
}

// PCM from the page: an ArrayBuffer or a view of one, as 16-bit samples.
export function pcmFrom (value, { min = 0, max }) {
  let bytes
  if (value instanceof ArrayBuffer) bytes = new Uint8Array(value)
  else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  else throw bad('audio')
  if (bytes.byteLength % 2 !== 0) throw bad('audio')
  const samples = bytes.byteLength / 2
  if (samples < min * RATE || samples > max * RATE || samples === 0) throw bad('audio length')
  // A copy, aligned, that the page cannot change afterwards.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Int16Array(copy.buffer)
}

export function textFrom (value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw bad('text')
  return value
}

export function voiceFrom (value) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > 64 || !voiceById(value)) throw bad('voice')
  return value
}

export function speedFrom (value) {
  if (value === undefined || value === null) return 1
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.5 || value > 2) throw bad('speed')
  return value
}

export function langFrom (value, { auto = false } = {}) {
  if (value === undefined || value === null || value === '') return auto ? 'auto' : 'en'
  if (auto && value === 'auto') return 'auto'
  if (typeof value !== 'string' || !WHISPER_LANGUAGES.has(value)) throw bad('language')
  return value
}

export function packFrom (value, kind = null) {
  if (typeof value !== 'string' || !Object.hasOwn(PACKS, value)) throw bad('pack')
  if (kind && PACKS[value].kind !== kind) throw bad('pack')
  return value
}

function idFrom (value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw bad('id')
  return value
}

function number (value, min, max, fallback) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw bad('option')
  return value
}

export function listenOptionsFrom (value = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw bad('options')
  return {
    threshold: number(value.threshold, 0.1, 0.9, 0.5),
    minSilence: number(value.minSilence, 0.1, 3, 0.6),
    minSpeech: number(value.minSpeech, 0.05, 2, 0.25),
    maxSpeech: number(value.maxSpeech, 1, 60, 30)
  }
}

// What each page holds open, by its webContents id.
const pages = new Map()
let nextStream = 1

function pageOf (event) {
  const sender = event.sender
  let page = pages.get(sender.id)
  if (!page) {
    page = { streams: new Map(), sessions: new Set(), rendering: false, sampling: false, transcribing: 0 }
    pages.set(sender.id, page)
    // A reload keeps the webContents and its id: what the page held ends
    // there too, or the reloaded page could not listen again.
    onPageLeave(sender, () => {
      if (pages.get(sender.id) === page) pages.delete(sender.id)
      for (const stream of page.streams.values()) closeStream(stream)
      page.streams.clear()
      for (const id of page.sessions) voice.stopListening(id).catch(() => {})
      page.sessions.clear()
    })
  }
  return page
}

function closeStream (stream) {
  clearTimeout(stream.timer)
  stream.iterator.return?.().catch(() => {})
}

function armStream (page, id, stream) {
  clearTimeout(stream.timer)
  stream.timer = setTimeout(() => {
    page.streams.delete(id)
    closeStream(stream)
  }, STREAM_IDLE)
  stream.timer.unref?.()
}

// AI Chat only, and only while AI is on.
function handle (channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isAiChat(event)) throw new Error(FORBIDDEN)
    if (!aiOn()) throw new Error(AI_OFF)
    return fn(event, ...args)
  })
}

// AI Chat or Settings. With AI off, AI Chat gets none of them, and Settings
// may only see and remove what is here: nothing downloads or speaks.
function handleShared (channel, fn, { whileOff = false } = {}) {
  ipcMain.handle(channel, async (event, ...args) => {
    const settings = isSettings(event)
    if (!isAiChat(event) && !settings) throw new Error(FORBIDDEN)
    if (!aiOn() && !(settings && whileOff)) throw new Error(AI_OFF)
    return fn(event, ...args)
  })
}

// AI turned off: what AI Chat has open stops, and the voice worker with it.
export function stopAllVoice () {
  for (const page of pages.values()) {
    for (const stream of page.streams.values()) closeStream(stream)
    page.streams.clear()
    for (const id of page.sessions) voice.stopListening(id).catch(() => {})
    page.sessions.clear()
  }
  return voice.stopVoice().catch(() => {})
}

let ipcSet = false
export function setupVoiceIpc ({ session = null, logIn = null } = {}) {
  if (session || logIn) voice.configureVoiceNetwork({ session, logIn })
  if (ipcSet) return
  ipcSet = true
  settingsManager.onAiChange?.((on) => { if (!on) stopAllVoice() })

  handleShared('voice-status', async () => ({ ...(await voice.voiceStatus()), chosen: chosen() }), { whileOff: true })
  handleShared('voice-voices', () => voice.listVoices(), { whileOff: true })

  // Progress: { pack, received, total }; then { pack, done: true } or
  // { pack, error, stopped } once it ends.
  handleShared('voice-download', async (event, pack) => {
    const id = packFrom(pack)
    const sender = event.sender
    const tell = (data) => {
      try { if (!sender.isDestroyed?.()) sender.send('voice-download-progress', data) } catch {}
      toSettingsPages('voice-download-progress', data, sender)
    }
    try {
      const result = await voice.downloadVoicePack(id, { onProgress: tell })
      tell({ pack: id, done: true })
      return result
    } catch (err) {
      const stopped = err?.code === 'ERR_ABORTED'
      tell({ pack: id, error: stopped ? null : (err?.message || 'Download failed'), stopped })
      throw err
    }
  })
  handleShared('voice-download-cancel', (event, pack) => voice.cancelVoiceDownload(packFrom(pack)), { whileOff: true })
  handleShared('voice-remove', (event, pack) => voice.removeVoicePack(packFrom(pack)), { whileOff: true })

  // A few seconds of a voice, as a WAV file, for Play sample.
  handleShared('voice-sample', async (event, args) => {
    if (!args || typeof args !== 'object') throw bad('request')
    const id = voiceFrom(args.voice)
    if (!id) throw bad('voice')
    const page = pageOf(event)
    if (page.sampling) throw new Error('Already playing a sample')
    page.sampling = true
    try {
      return await voice.renderSample(id)
    } finally {
      page.sampling = false
    }
  })

  handle('voice-transcribe', async (event, args) => {
    if (!args || typeof args !== 'object') throw bad('request')
    const pcm = pcmFrom(args.pcm, { min: MIN_TRANSCRIBE_SECONDS, max: MAX_TRANSCRIBE_SECONDS })
    const language = langFrom(args.language, { auto: true })
    const pack = args.pack === undefined || args.pack === null ? null : packFrom(args.pack, 'stt')
    const page = pageOf(event)
    if (page.transcribing >= MAX_TRANSCRIBING) throw new Error('Still writing down what you said')
    page.transcribing++
    try {
      return await voice.transcribe(pcm, pack ? { language, pack } : { language, pack, preferred: chosen().stt || null })
    } finally {
      page.transcribing--
    }
  })

  handle('voice-speak', async (event, args) => {
    if (!args || typeof args !== 'object') throw bad('request')
    const page = pageOf(event)
    if (page.streams.size >= MAX_STREAMS) throw new Error('Too many voices at once')
    const options = { voice: voiceFrom(args.voice), speed: speedFrom(args.speed), lang: langFrom(args.lang) }
    const text = textFrom(args.text, MAX_SPEAK_CHARS)
    // No voice asked for: the one chosen in Settings, where it speaks the language.
    if (!options.voice) options.voice = await voice.pickVoice(chosen().voice || null, options.lang)
    await voice.voiceReady(options.voice, options.lang)
    const iterator = voice.speak(text, options)
    const id = nextStream++
    const stream = { iterator, timer: null }
    page.streams.set(id, stream)
    armStream(page, id, stream)
    return { id }
  })

  handle('voice-speak-next', async (event, args) => {
    const page = pageOf(event)
    const id = idFrom(args?.id)
    const stream = page.streams.get(id)
    if (!stream) throw new Error('That speech ended')
    armStream(page, id, stream)
    try {
      const result = await stream.iterator.next()
      if (result.done) {
        page.streams.delete(id)
        clearTimeout(stream.timer)
      }
      return result
    } catch (err) {
      page.streams.delete(id)
      clearTimeout(stream.timer)
      throw err
    }
  })

  handle('voice-speak-stop', (event, args) => {
    const page = pageOf(event)
    const id = idFrom(args?.id)
    const stream = page.streams.get(id)
    if (!stream) return false
    page.streams.delete(id)
    closeStream(stream)
    return true
  })

  handle('voice-render', async (event, args) => {
    if (!args || typeof args !== 'object') throw bad('request')
    const page = pageOf(event)
    if (page.rendering) throw new Error('Already making one audio file')
    const options = { voice: voiceFrom(args.voice), speed: speedFrom(args.speed), lang: langFrom(args.lang) }
    const text = textFrom(args.text, MAX_RENDER_CHARS)
    if (!options.voice) options.voice = await voice.pickVoice(chosen().voice || null, options.lang)
    page.rendering = true
    try {
      return await voice.renderWav(text, options)
    } finally {
      page.rendering = false
    }
  })

  handle('voice-listen-start', async (event, options) => {
    const page = pageOf(event)
    if (page.sessions.size >= MAX_SESSIONS) throw new Error('Already listening')
    const id = await voice.startListening(listenOptionsFrom(options ?? {}))
    page.sessions.add(id)
    return { id }
  })

  handle('voice-listen-feed', (event, args) => {
    const page = pageOf(event)
    const id = idFrom(args?.id)
    if (!page.sessions.has(id)) throw new Error('That listening session ended')
    return voice.hear(id, pcmFrom(args.pcm, { max: MAX_FEED_SECONDS }))
  })

  handle('voice-listen-stop', (event, args) => {
    const page = pageOf(event)
    const id = idFrom(args?.id)
    if (!page.sessions.delete(id)) return { segments: [] }
    return voice.stopListening(id)
  })
}
