// Voice for AI Chat, from the main process: speech to text, speech from
// text, and hearing when someone talks, all on this computer. The engines
// run in a worker process (src/llm/voice/worker.js) that starts on first
// use and stops after ten idle minutes; the models are downloaded on
// request (src/llm/voice/download.js) into the profile's voice folder.
//
// Nothing runs at import time.

import { fork } from 'child_process'
import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { app } from 'electron'
import { createLogger } from '../../logger.js'
import { DEFAULT_VOICE, PACKS, nativePackages, packBytes, recommendedStt, voiceById, voiceReasonText, voiceSupport } from './catalog.js'
import { downloadPack, isInstalled, removePack } from './download.js'
import { encodeWav } from './wav.js'
import { workerEnv } from '../child-env.js'

const log = createLogger('voice')
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WORKER = path.join(__dirname, 'worker.js')
const require = createRequire(import.meta.url)

const START_TIMEOUT = 30_000
const CALL_TIMEOUT = 60_000
// Loading a model and transcribing two minutes on a slow computer.
const TRANSCRIBE_TIMEOUT = 10 * 60_000
const WORKER_IDLE = 10 * 60_000
const MODEL_IDLE = 5 * 60_000
const MAX_RESTARTS = 3
const RESTART_WINDOW = 5 * 60_000

let worker = null
let starting = null
let nextId = 1
let idleTimer = null
let network = {}
const calls = new Map()
const streams = new Map()
const listening = new Set()
const downloads = new Map()
const restarts = []

export function dataDir () {
  return path.join(app.getPath('userData'), 'voice')
}

// Voice detection (Silero VAD, 644 KB, MIT) ships with PeerSky, so it never
// has to be downloaded: Resources/voice in a packaged app (extraResources),
// assets/voice in a development checkout. A file outside the asar archive,
// as the native engine reads it itself.
export function bundledVadFile () {
  const name = PACKS['silero-vad'].files[0].name
  if (app.isPackaged) return path.join(process.resourcesPath, 'voice', name)
  return path.join(__dirname, '..', '..', '..', 'assets', 'voice', name)
}

let bundledVad = null

// The bundled file when it is whole: its size and SHA-256 are the ones the
// catalog pins. Checked once per run.
function checkedBundledVad () {
  if (!bundledVad) {
    bundledVad = (async () => {
      const file = bundledVadFile()
      const pin = PACKS['silero-vad'].files[0]
      try {
        const data = await readFile(file)
        if (data.length === pin.size && createHash('sha256').update(data).digest('hex') === pin.sha256) return file
        log.warn('The voice detection model that ships with PeerSky does not match its checksum')
      } catch {}
      return null
    })()
  }
  return bundledVad
}

// The voice detection model to use: the bundled one, else one an older
// PeerSky downloaded into the profile, else null.
export async function vadFile () {
  const bundled = await checkedBundledVad()
  if (bundled) return bundled
  if (await isInstalled(dataDir(), 'silero-vad')) return path.join(dataDir(), 'silero-vad', PACKS['silero-vad'].files[0].name)
  return null
}

// The browser's session and its login to a VPN extension's proxy, as for
// web search: model downloads go the way pages go.
export function configureVoiceNetwork ({ session = null, logIn = null } = {}) {
  network = { session, logIn }
}

// Whether this build has the native engines for this computer, and the
// computer can load them.
export function enginesAvailable () {
  if (!voiceSupport({ release: os.release() }).ok) return false
  try {
    require.resolve('sherpa-onnx-node')
    require.resolve('@fugood/whisper.node')
    for (const name of nativePackages()) require.resolve(`${name}/package.json`)
    return true
  } catch {
    return false
  }
}

function busy () {
  return calls.size > 0 || streams.size > 0 || listening.size > 0
}

function idleCheck () {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (worker && !busy()) stopVoice().catch(() => {})
  }, WORKER_IDLE)
  idleTimer.unref?.()
}

function fail (message, code) {
  return Object.assign(new Error(message), { code })
}

function onmessage (child, msg) {
  if (child !== worker) return
  switch (msg?.type) {
    case 'ready':
      child.startWaiter?.resolve()
      return
    case 'result': {
      const pending = calls.get(msg.id)
      if (!pending) return
      calls.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) pending.reject(fail(msg.error.message, msg.error.code))
      else pending.resolve(msg.value)
      idleCheck()
      return
    }
    case 'chunk':
    case 'end':
    case 'fail':
      streams.get(msg.id)?.push(msg)
      return
    case 'log': {
      const level = ['error', 'warn', 'info', 'debug'].includes(msg.level) ? msg.level : 'info'
      log[level](msg.message)
    }
  }
}

function onexit (child, code, signal) {
  if (child !== worker) return
  worker = null
  starting = null
  const err = fail('Voice stopped. It starts again when you use it.', 'ERR_VOICE_STOPPED')
  child.startWaiter?.reject(err)
  for (const [id, pending] of calls) {
    clearTimeout(pending.timer)
    pending.reject(err)
    calls.delete(id)
  }
  for (const stream of streams.values()) stream.push({ type: 'fail', error: { message: err.message, code: err.code } })
  listening.clear()
  if (code !== 0) log.warn(`Voice worker exited (code ${code}, signal ${signal})`)
}

function start () {
  if (worker && !starting) return Promise.resolve()
  if (starting) return starting
  starting = (async () => {
    if (!enginesAvailable()) throw fail('Voice is not available in this build.', 'ERR_VOICE_UNAVAILABLE')
    const now = Date.now()
    while (restarts.length && now - restarts[0] > RESTART_WINDOW) restarts.shift()
    if (restarts.length >= MAX_RESTARTS) throw fail('Voice stopped after failing several times. Restart PeerSky to try again.', 'ERR_VOICE_CRASHED')
    restarts.push(now)
    const child = fork(WORKER, [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
      // Without the secrets of PeerSky's own environment (child-env.js).
      env: await workerEnv()
    })
    worker = child
    child.stdout.on('data', (d) => log.debug(String(d).trim()))
    child.stderr.on('data', (d) => log.debug(String(d).trim()))
    child.on('message', (msg) => onmessage(child, msg))
    child.on('exit', (code, sig) => onexit(child, code, sig))
    child.on('error', (err) => log.warn(`Voice worker: ${err.message}`))
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(fail('Voice took too long to start', 'ERR_VOICE_START')), START_TIMEOUT)
      child.startWaiter = {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: (err) => { clearTimeout(timer); reject(err) }
      }
      child.send({ type: 'start', config: { dir: dataDir(), idleMs: MODEL_IDLE } })
    })
  })()
  starting.then(() => { starting = null; idleCheck() }, (err) => {
    starting = null
    log.warn(`Voice did not start: ${err.message}`)
    if (worker) { try { worker.kill('SIGKILL') } catch {} }
  })
  return starting
}

async function call (method, args = [], timeout = CALL_TIMEOUT) {
  await start()
  const child = worker
  if (!child) throw fail('Voice is not running', 'ERR_VOICE_STOPPED')
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      calls.delete(id)
      reject(fail('Voice did not answer in time', 'ERR_VOICE_TIMEOUT'))
    }, timeout)
    calls.set(id, { resolve, reject, timer })
    child.send({ type: 'call', id, method, args })
  })
}

// What a missing pack asks for, in whole sentences: never built from a
// pack's title, which once read "Download hears when you stop talking first."
const GET_FIRST = {
  stt: 'Get a speech to text model first, in Settings > AI / LLMs, under Voice.',
  tts: 'Get a voice first, in Settings > AI / LLMs, under Voice.'
}

async function needPack (id) {
  if (!(await isInstalled(dataDir(), id))) throw fail(GET_FIRST[PACKS[id]?.kind] || 'Voice is not ready on this computer.', 'ERR_NOT_DOWNLOADED')
}

// What Settings or AI Chat shows: each pack, its size and whether it is
// here or downloading, the voices that can speak now, and the defaults.
// message: the reason in words, for Settings and AI Chat alike.
// reason, when voice cannot run here: 'os-too-old', 'no-build' or
// 'not-included' (this build has no engines for this computer).
export async function voiceStatus () {
  const dir = dataDir()
  const packs = []
  for (const [id, pack] of Object.entries(PACKS)) {
    packs.push({
      id,
      kind: pack.kind,
      title: pack.title,
      name: pack.name || pack.title,
      why: pack.why || '',
      bytes: packBytes(id),
      license: pack.license,
      licenseUrl: pack.licenseUrl || null,
      languages: pack.languages || null,
      installed: await isInstalled(dir, id),
      downloading: downloads.get(id)?.progress || null
    })
  }
  // Voice detection ships with PeerSky: never something to get.
  const vad = packs.find((p) => p.kind === 'vad')
  if (vad && await checkedBundledVad()) Object.assign(vad, { installed: true, bundled: true })
  const support = voiceSupport({ release: os.release() })
  const available = enginesAvailable()
  return {
    available,
    reason: available ? null : (support.reason || 'not-included'),
    message: available ? null : voiceReasonText(support.reason || 'not-included'),
    running: !!worker,
    packs,
    recommended: { stt: recommendedStt(), tts: 'supertonic-3', vad: 'silero-vad' },
    defaultVoice: DEFAULT_VOICE
  }
}

export async function listVoices () {
  const out = []
  for (const [id, pack] of Object.entries(PACKS)) {
    if (pack.kind !== 'tts') continue
    const installed = await isInstalled(dataDir(), id)
    for (const v of pack.voices) out.push({ id: v.id, name: v.name, pack: id, languages: v.languages, accent: v.accent || null, installed })
  }
  return out
}

// Starts a download, or joins the one already running. onProgress gets
// { pack, received, total }.
export function downloadVoicePack (id, { onProgress = () => {} } = {}) {
  if (!PACKS[id]) return Promise.reject(fail('Unknown voice pack', 'ERR_UNKNOWN_PACK'))
  const running = downloads.get(id)
  if (running) {
    running.listeners.add(onProgress)
    return running.promise
  }
  const controller = new AbortController()
  const entry = { controller, listeners: new Set([onProgress]), progress: { pack: id, received: 0, total: packBytes(id) } }
  entry.promise = downloadPack(dataDir(), id, {
    ...(network.session ? { getSession: () => network.session } : {}),
    logIn: network.logIn || null,
    signal: controller.signal,
    onProgress: (p) => {
      entry.progress = p
      for (const fn of entry.listeners) { try { fn(p) } catch {} }
    }
  }).finally(() => downloads.delete(id))
  downloads.set(id, entry)
  return entry.promise
}

export function cancelVoiceDownload (id) {
  const entry = downloads.get(id)
  if (!entry) return false
  entry.controller.abort()
  return true
}

export async function removeVoicePack (id) {
  cancelVoiceDownload(id)
  // A loaded model is let go first, so its files can go.
  if (worker) await call('unload').catch(() => {})
  await removePack(dataDir(), id)
  return true
}

// 16 kHz mono 16-bit PCM (an Int16Array) to text. Without a pack: the one
// chosen in Settings (preferred) when it is here, else the recommended one.
export async function transcribe (pcm, { language = 'auto', pack = null, preferred = null } = {}) {
  const stt = pack || await pickStt(preferred)
  if (!stt) throw fail('Download a speech to text model first.', 'ERR_NOT_DOWNLOADED')
  await needPack(stt)
  const seconds = pcm.length / 16000
  return call('transcribe', [{ pcm, language, pack: stt }], Math.max(TRANSCRIBE_TIMEOUT, seconds * 5000))
}

// The speech to text model to use: the preferred one when it is a speech
// to text model and here, else the recommended one, else the first here.
export async function pickStt (preferred = null) {
  if (typeof preferred === 'string' && Object.hasOwn(PACKS, preferred) && PACKS[preferred].kind === 'stt' && await isInstalled(dataDir(), preferred)) return preferred
  return firstInstalled('stt')
}

// The voice to speak `lang` with: the preferred one when it is here and
// speaks it, else the default voice.
export async function pickVoice (preferred = null, lang = 'en') {
  const v = typeof preferred === 'string' ? voiceById(preferred) : null
  if (v && v.languages.includes(lang) && await isInstalled(dataDir(), v.pack)) return v.id
  return DEFAULT_VOICE
}

// The installed pack of a kind: the recommended one if it is here,
// otherwise the first.
async function firstInstalled (kind) {
  const recommended = kind === 'stt' ? recommendedStt() : null
  if (recommended && await isInstalled(dataDir(), recommended)) return recommended
  for (const [id, pack] of Object.entries(PACKS)) {
    if (pack.kind === kind && await isInstalled(dataDir(), id)) return id
  }
  return null
}

class Inbox {
  constructor () { this.items = []; this.waiter = null }
  push (item) {
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(item) } else this.items.push(item)
  }

  next () {
    if (this.items.length) return Promise.resolve(this.items.shift())
    return new Promise((resolve) => { this.waiter = resolve })
  }
}

// Throws unless the voice is known, downloaded and speaks `lang`.
export async function voiceReady (voice = DEFAULT_VOICE, lang = 'en') {
  const v = voiceById(voice)
  if (!v) throw fail('Unknown voice', 'ERR_UNKNOWN_VOICE')
  if (!v.languages.includes(lang)) throw fail('This voice does not speak that language', 'ERR_LANGUAGE')
  await needPack(v.pack)
  return v
}

// Speech for `text`, a sentence at a time, as an async iterator of
// { index, text, sampleRate, pcm }. Leaving the loop early stops it.
export async function * speak (text, { voice = DEFAULT_VOICE, speed = 1, lang = 'en' } = {}) {
  await voiceReady(voice, lang)
  await start()
  const child = worker
  if (!child) throw fail('Voice is not running', 'ERR_VOICE_STOPPED')
  const id = nextId++
  const inbox = new Inbox()
  streams.set(id, inbox)
  child.send({ type: 'speak', id, args: { text, voice, speed, lang } })
  let finished = false
  try {
    for (;;) {
      const msg = await inbox.next()
      if (msg.type === 'end') { finished = true; return }
      if (msg.type === 'fail') { finished = true; throw fail(msg.error.message, msg.error.code) }
      yield msg.value
      if (worker === child) child.send({ type: 'pull', id })
    }
  } finally {
    streams.delete(id)
    if (!finished && worker === child) child.send({ type: 'cancel', id })
    idleCheck()
  }
}

// The whole text as one WAV file, for "make an audio of this".
export async function renderWav (text, options = {}) {
  const pieces = []
  let sampleRate = 0
  for await (const chunk of speak(text, options)) {
    sampleRate = chunk.sampleRate
    pieces.push(chunk.pcm)
  }
  if (!pieces.length) throw fail('There was nothing to read out.', 'ERR_NOTHING')
  const samples = pieces.reduce((n, p) => n + p.length, 0)
  return { wav: encodeWav(pieces, sampleRate), sampleRate, seconds: samples / sampleRate }
}

// What Play sample in Settings says.
export const SAMPLE_TEXT = 'Hi! This is how I sound when I read your chats out loud.'

// A short sample of a voice, as a WAV file.
export function renderSample (voice) {
  return renderWav(SAMPLE_TEXT, { voice, lang: 'en' })
}

export async function startListening (options = {}) {
  const model = await vadFile()
  if (!model) throw fail('Voice detection is missing from this copy of PeerSky.', 'ERR_NOT_DOWNLOADED')
  const id = await call('vadOpen', [{ ...options, model }])
  listening.add(id)
  return id
}

export function hear (id, pcm) {
  if (!listening.has(id)) return Promise.reject(fail('That listening session ended', 'ERR_NO_SESSION'))
  return call('vadFeed', [id, pcm])
}

export async function stopListening (id) {
  if (!listening.delete(id)) return { segments: [] }
  return call('vadClose', [id])
}

// Stops the worker, after it sat idle and on quit.
export async function stopVoice () {
  clearTimeout(idleTimer)
  const child = worker
  if (!child) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} resolve() }, 3000)
    child.once('exit', () => { clearTimeout(timer); resolve() })
    try { child.send({ type: 'stop' }) } catch { clearTimeout(timer); resolve() }
  })
}

// On quit: downloads stop too, and their unfinished files are removed.
export async function shutdownVoice () {
  for (const entry of downloads.values()) entry.controller.abort()
  await stopVoice()
}
