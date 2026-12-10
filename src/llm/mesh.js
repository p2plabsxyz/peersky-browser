// The AI mesh from the main process: starts and supervises the worker that
// runs it (src/llm/mesh-worker.js), keeps its keys sealed, answers the
// settings page, and streams chats for src/llm/index.js.
//
// Nothing runs at import time. The worker starts on first use: the AI mesh
// turned on, a chat with the built-in engine, or the local API with a model
// to serve.

import { fork } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { app, clipboard, dialog, ipcMain, powerMonitor, webContents } from 'electron'
import settingsManager from '../settings-manager.js'
import { assertCaller, isPeerskyPage } from '../backup/ipc-caller.js'
import { readSealedJson, writeSealedJson } from '../backup/sealed-file.js'
import { createLogger } from '../logger.js'
import { BUSY_WHY, cleanWaiting } from './waiting.js'
import { sdVendorDir } from './image/binaries.js'
import { planMessages } from './plan-request.js'
import { MESH_WORKER_PASS, workerEnv } from './child-env.js'
import { meshMemoryOn } from './mesh-settings.js'

const log = createLogger('ai-mesh')
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WORKER = path.join(__dirname, 'mesh-worker.js')

const GiB = 1024 ** 3
// devices: the person's devices the mesh has met, so the ones not reachable
// now still show, as offline.
// left: the meshes left, with their secrets, to join again without a code.
// marks: the devices the person set to Prefer or Never use.
const STATE_NAMES = new Set(['identity', 'meshes', 'reputation', 'devices', 'left', 'marks'])
const START_TIMEOUT = 120_000
const CALL_TIMEOUT = 60_000
// Adding a .gguf file hashes all of it, which takes minutes for a big model.
// Settings shows its progress from events; the call still fails if the worker stops.
const UNTIMED_CALLS = new Set(['importModel'])
// A worker that keeps crashing is not started again until PeerSky restarts.
const MAX_RESTARTS = 3
const RESTART_WINDOW = 5 * 60_000
// The mesh's own LAN discovery port: PeerSky's stores use 49799 and 49800.
export const DEFAULT_MESH_LAN_PORT = 49801
const CODE = /^aimesh1[a-z0-9]{40,80}$/i
const MESH_ID = /^[0-9a-f]{64}$/
// What the person can set a device to in its menu: the SDK's marks, and
// Auto for none (its value is still 'normal').
const MARKS = new Set(['prefer', 'never', 'normal'])

function meshId (id) {
  if (typeof id !== 'string' || !MESH_ID.test(id)) throw new Error('No such mesh')
  return id
}

let worker = null
let starting = null
let lastStatus = null
let startError = null
let onBattery = false
let powerWatched = false
let nextId = 1
const calls = new Map()
const streams = new Map()
// Pictures this computer makes for the person's other devices, as its worker
// asks: worker process -> (id -> AbortController).
const pictureRuns = new Map()
const restarts = []

export function dataDir () {
  return path.join(app.getPath('userData'), 'ai-mesh')
}

function stateFile (name) {
  return path.join(dataDir(), 'state', `${name}.json`)
}

// Packaged builds carry llama.cpp in Resources; a development checkout uses
// vendor/llama when `npm run fetch:llama` put it there, and otherwise the SDK
// downloads the pinned build into the profile and checks its SHA-256.
export function llamaDir () {
  if (app.isPackaged) return path.join(process.resourcesPath, 'llama')
  const vendor = path.join(__dirname, '..', '..', 'vendor', 'llama', `${process.platform}-${process.arch}`)
  return existsSync(vendor) ? vendor : null
}

// Where the worker finds the picture engine and the picture models, the
// same places src/llm/image/ipc.js uses: stable-diffusion.cpp in Resources/sd
// in a packaged build, vendor/sd in a development checkout or the copy
// downloaded into the profile, and the models in ai-mesh/images.
export function imagesConfig (all = settings()) {
  const sdDirs = app.isPackaged
    ? [path.join(process.resourcesPath, 'sd')]
    : [sdVendorDir(process.platform, process.arch), path.join(dataDir(), 'cache', 'sd')]
  const model = typeof all.llm?.imageModel === 'string' && all.llm.imageModel ? all.llm.imageModel : null
  return { dir: path.join(dataDir(), 'images'), sdDirs, model }
}

export function defaultDeviceName () {
  const host = os.hostname().replace(/\.(local|lan|home|localdomain)$/i, '')
  const name = host.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (name) return name.slice(0, 64)
  return process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : 'Linux computer'
}

function settings () {
  return settingsManager.settings || {}
}

// Why this computer lends nothing, for the person's other devices to show:
// turned off, or on battery with "Only when plugged in" on.
function lendWhy (m) {
  if (m.share === false) return { why: 'off' }
  if (m.pluggedInOnly === true && onBattery) return { why: 'battery' }
  return {}
}

export function workerConfig (all = settings()) {
  const m = all.aiMesh || {}
  const lending = m.share !== false && !(m.pluggedInOnly === true && onBattery)
  return {
    dir: dataDir(),
    llamaDir: llamaDir(),
    name: m.name || defaultDeviceName(),
    app: `peersky-desktop/${app.getVersion()}`,
    network: !!m.enabled,
    lanPort: Number(process.env.PEERSKY_MESH_LAN_PORT) || DEFAULT_MESH_LAN_PORT,
    share: { enabled: lending, stage: m.shareStage !== false, memoryLimit: (m.memoryLimitGB || 0) * GiB, ...lendWhy(m) },
    public: {
      enabled: !!m.enabled && !!(m.publicUse || m.publicServe),
      use: !!m.publicUse,
      serve: !!m.publicServe,
      topic: m.publicTopic || ''
    },
    scheduler: {
      mode: m.mode || 'auto',
      contextLength: m.contextLength || 8192,
      weights: { lambda: m.lambda ?? 1, alpha: m.alpha ?? 0.5, beta: m.beta ?? 0.5 },
      constraints: { maxLatencyMs: m.maxLatencyMs ?? 250, maxStageLatencyMs: m.maxStageLatencyMs ?? 25, minTrust: m.minTrust ?? 0 }
    },
    contextLength: m.contextLength || 8192,
    // Only while AI is on with the built-in engine, as shouldRun asks: with AI
    // off or another server, Settings hides the Local API row.
    api: m.api === false || !builtinOn(all) ? false : { port: m.apiPort || 11435 },
    // Pictures for the person's other devices, while this one lends.
    images: imagesConfig(all),
    // What this computer remembers, for the person's other devices: only
    // with "Share memory with my meshes" on, and LLM Memory and AI on.
    meshMemory: { share: meshMemoryOn(all) }
  }
}

// Downloads cut off before they were done, such as by quitting. The worker
// knows them, and the ones on their way, while it runs; while it does not,
// the models folder tells, without starting it for this.
const DOWNLOAD_ID = /^(?:[0-9a-f]{64}|\.staging-[0-9a-f]{32})$/

async function unfinishedDownloads () {
  if (!aiOn() || !builtinOn()) return []
  if (worker) return call('unfinishedDownloads')
  const { listUnfinished } = await import('@p2plabs/peer-llm/node')
  return listUnfinished(path.join(dataDir(), 'models'), { owned: await localModelIds() })
}

// Deletes what one of them left: only by its id, only a download's folder.
async function discardDownload (id) {
  if (!aiOn() || !builtinOn() || typeof id !== 'string' || !DOWNLOAD_ID.test(id)) return false
  if (worker) return call('discardDownload', id)
  const { discardUnfinished } = await import('@p2plabs/peer-llm/node')
  return discardUnfinished(path.join(dataDir(), 'models'), id, { owned: await localModelIds() })
}

// The ids of the models the index lists, read from it.
async function localModelIds () {
  try {
    const index = JSON.parse(await fs.readFile(path.join(dataDir(), 'models', 'index.json'), 'utf8'))
    const models = Array.isArray(index) ? index : index?.models
    return new Set((Array.isArray(models) ? models : []).map((m) => m?.id).filter((id) => typeof id === 'string'))
  } catch {
    return new Set()
  }
}

async function hasLocalModels () {
  try {
    const index = JSON.parse(await fs.readFile(path.join(dataDir(), 'models', 'index.json'), 'utf8'))
    const models = Array.isArray(index) ? index : index?.models
    return Array.isArray(models) && models.length > 0
  } catch {
    return false
  }
}

function builtinOn (all = settings()) {
  return !!(all.llm?.enabled && (all.llm.provider || 'builtin') === 'builtin')
}

// AI off in Settings means off: no worker, so no lending to other devices,
// no joining, no local API. The models stay on disk.
function aiOn (all = settings()) {
  return all.llm?.enabled === true
}

export const AI_OFF = 'AI is off. Turn it on in Settings > AI / LLMs.'

function aiOffError () {
  return Object.assign(new Error(AI_OFF), { code: 'ERR_AI_OFF' })
}

// Whether the worker should be up without anyone asking.
export async function shouldRun (all = settings()) {
  if (!aiOn(all)) return false
  if (all.aiMesh?.enabled) return true
  return builtinOn(all) && all.aiMesh?.api !== false && await hasLocalModels()
}

function watchPower () {
  if (powerWatched) return
  powerWatched = true
  try {
    onBattery = powerMonitor.isOnBatteryPower()
    const update = () => {
      const was = onBattery
      onBattery = powerMonitor.isOnBatteryPower()
      if (was !== onBattery && worker) call('configure', workerConfig()).catch(() => {})
    }
    powerMonitor.on('on-ac', update)
    powerMonitor.on('on-battery', update)
  } catch {}
}

function toSettingsPages (channel, data) {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue
    try {
      if (isPeerskyPage(wc.getURL(), 'settings')) wc.send(channel, data)
    } catch {}
  }
}

// One write at a time for each name, in the order the worker sent them: two
// at once can finish the other way round, leaving the older one on disk.
const stateWrites = new Map()
function writeState (name, value) {
  const write = (stateWrites.get(name) || Promise.resolve()).catch(() => {}).then(() => writeSealedJson(stateFile(name), value))
  stateWrites.set(name, write)
  return write
}

async function onStorage (child, msg) {
  // Only to the worker that asked: one started since counts its asks from 1
  // again, and would take this answer for one of its own.
  const reply = (answer) => { if (child === worker) child.send({ type: 'storage-reply', id: msg.id, ...answer }) }
  try {
    if (!STATE_NAMES.has(msg.name)) throw new Error('Unknown state')
    if (msg.type === 'storage-get') {
      const read = await readSealedJson(stateFile(msg.name))
      reply({ value: read ? read.value : null })
    } else {
      await writeState(msg.name, msg.value)
      reply({ value: true })
    }
  } catch (err) {
    reply({ error: err.message })
  }
}

function onmessage (child, msg) {
  if (child !== worker || !msg || typeof msg !== 'object') return
  switch (msg.type) {
    case 'ready':
      lastStatus = msg.status
      child.startWaiter?.resolve()
      toSettingsPages('ai-mesh-update', { running: true })
      return
    case 'start-failed':
      child.startWaiter?.reject(Object.assign(new Error(msg.error?.message || 'AI could not start'), { code: msg.error?.code }))
      return
    case 'result': {
      const pending = calls.get(msg.id)
      if (!pending) return
      calls.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) pending.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }))
      else pending.resolve(msg.value)
      return
    }
    case 'chunk':
    case 'end':
    case 'fail':
      streams.get(msg.id)?.push(msg)
      return
    case 'event':
      if (msg.name === 'download') toSettingsPages('ai-mesh-download', msg.data)
      else toSettingsPages('ai-mesh-update', { running: true, event: msg.name })
      return
    case 'image-run':
      runPicture(child, msg)
      return
    case 'image-stop':
      if (Number.isSafeInteger(msg.id)) pictureRuns.get(child)?.get(msg.id)?.abort()
      return
    case 'storage-get':
    case 'storage-put':
      onStorage(child, msg)
      return
    case 'memory-search':
      onMemorySearch(child, msg)
      return
    case 'log': {
      const level = ['error', 'warn', 'info', 'debug'].includes(msg.level) ? msg.level : 'info'
      log[level](msg.message)
    }
  }
}

// Another of the person's devices asks what this computer remembers: llm.json
// is read now, and only while sharing is on (memory.js sharedMemory).
async function onMemorySearch (child, msg) {
  const reply = (answer) => { if (child === worker) child.send({ type: 'memory-reply', id: msg.id, ...answer }) }
  try {
    const limit = Number.isInteger(msg.limit) && msg.limit > 0 ? Math.min(msg.limit, 16) : undefined
    if (!meshMemoryOn(settings())) return reply({ value: [] })
    const { sharedMemory } = await import('./memory.js')
    reply({ value: await sharedMemory({ query: typeof msg.query === 'string' ? msg.query : '', limit }) })
  } catch (err) {
    reply({ error: err.message })
  }
}

// The one picture engine this computer has, in src/llm/image/ipc.js, which
// imports this file: it is loaded when the first picture is asked for.
let pictureEngine = null
function pictures () {
  if (!pictureEngine) pictureEngine = import('./image/ipc.js').catch((err) => { pictureEngine = null; throw err })
  return pictureEngine
}

// A picture another of the person's devices asked this one for, made by the
// engine AI Chat uses, in the same queue as AI Chat's own pictures. Progress
// and the PNG go back to the worker; a stop from it, or the worker going,
// stops sd-cli.
async function runPicture (child, msg) {
  const id = msg.id
  if (!Number.isSafeInteger(id) || id < 1) return
  let runs = pictureRuns.get(child)
  if (!runs) {
    runs = new Map()
    pictureRuns.set(child, runs)
  }
  if (runs.has(id)) return
  const controller = new AbortController()
  runs.set(id, controller)
  const reply = (message) => {
    if (child !== worker || controller.signal.aborted) return
    try { child.send({ ...message, id }) } catch {}
  }
  try {
    const body = msg.body && typeof msg.body === 'object' && !Array.isArray(msg.body) ? msg.body : null
    if (!body) throw Object.assign(new Error('Bad picture request'), { code: 'ERR_BAD_REQUEST' })
    const timeout = Number.isFinite(msg.timeout) && msg.timeout > 0 ? msg.timeout : undefined
    const { generateImage } = await pictures()
    const made = await generateImage(body, {
      signal: controller.signal,
      timeout,
      onProgress: (progress) => reply({ type: 'image-progress', progress })
    })
    reply({ type: 'image-done', png: made.png, model: made.model })
  } catch (err) {
    reply({ type: 'image-failed', error: { message: err?.message || 'The picture could not be made', code: typeof err?.code === 'string' ? err.code : 'ERR_ENGINE' } })
  } finally {
    runs.delete(id)
    if (runs.size === 0 && pictureRuns.get(child) === runs) pictureRuns.delete(child)
  }
}

function onexit (child, code, signal) {
  // Pictures it asked for have no one to go to.
  for (const controller of pictureRuns.get(child)?.values() || []) controller.abort()
  pictureRuns.delete(child)
  if (child !== worker) return
  worker = null
  starting = null
  const err = Object.assign(new Error('AI stopped. It starts again on the next request.'), { code: 'ERR_AI_STOPPED' })
  child.startWaiter?.reject(err)
  for (const [id, pending] of calls) {
    clearTimeout(pending.timer)
    pending.reject(err)
    calls.delete(id)
  }
  for (const stream of streams.values()) stream.push({ type: 'fail', error: { message: err.message, code: err.code } })
  if (code !== 0) log.warn(`AI mesh worker exited (code ${code}, signal ${signal})`)
  toSettingsPages('ai-mesh-update', { running: false })
}

export function start () {
  if (!aiOn()) return Promise.reject(aiOffError())
  if (worker && !starting) return Promise.resolve()
  if (starting) return starting
  starting = (async () => {
    const now = Date.now()
    while (restarts.length && now - restarts[0] > RESTART_WINDOW) restarts.shift()
    if (restarts.length >= MAX_RESTARTS) {
      throw Object.assign(new Error('AI stopped after failing several times. Restart PeerSky to try again.'), { code: 'ERR_AI_CRASHED' })
    }
    restarts.push(now)
    watchPower()
    // Without the secrets of PeerSky's own environment (child-env.js).
    const env = await workerEnv(process.env, { pass: MESH_WORKER_PASS })
    // Turned off while that was read: Settings found no worker to stop.
    if (!aiOn()) throw aiOffError()
    const child = fork(WORKER, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced', env })
    worker = child
    child.stdout.on('data', (d) => log.debug(String(d).trim()))
    child.stderr.on('data', (d) => log.debug(String(d).trim()))
    child.on('message', (msg) => onmessage(child, msg))
    child.on('exit', (code, signal) => onexit(child, code, signal))
    child.on('error', (err) => log.warn(`AI mesh worker: ${err.message}`))
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('AI took too long to start')), START_TIMEOUT)
      child.startWaiter = {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: (err) => { clearTimeout(timer); reject(err) }
      }
      child.send({ type: 'start', config: workerConfig() })
    })
    startError = null
  })()
  starting.then(() => { starting = null }, (err) => {
    starting = null
    // Stopped by AI going off as it started: not an error to show later.
    startError = aiOn() ? err : null
    log.warn(`AI mesh did not start: ${err.message}`)
    if (worker) { try { worker.kill('SIGKILL') } catch {} }
  })
  return starting
}

async function call (method, ...args) {
  await start()
  const child = worker
  if (!child) throw new Error('AI is not running')
  const id = nextId++
  return new Promise((resolve, reject) => {
    const giveUp = () => {
      calls.delete(id)
      reject(new Error('AI did not answer in time'))
    }
    const timer = UNTIMED_CALLS.has(method) ? null : setTimeout(giveUp, CALL_TIMEOUT)
    calls.set(id, { resolve, reject, timer })
    child.send({ type: 'call', id, method, args })
  })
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

// A chat on the built-in engine, here or anywhere in the mesh. Yields
// { delta, route }, { delta: {}, recovered } when another device carried
// the answer on, and { delta: {}, waiting } while it waits for room before
// the answer starts (waiting is { reason: 'memory' | 'busy', ahead, why,
// devices } as waiting.js keeps it, then false once it waits no more), and
// returns { finish_reason, usage, timings,
// route }. route.devices: [{ id, name, bytes, self }], the devices that run
// it and the memory each holds for it.
export async function * aiMeshChat (request, { signal } = {}) {
  await start()
  const child = worker
  if (!child) throw new Error('AI is not running')
  // Stopped while the worker started: a cancel sent now would reach the
  // worker before the chat, and the chat would run to the end.
  if (signal?.aborted) throw Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })
  const id = nextId++
  const inbox = new Inbox()
  streams.set(id, inbox)
  let finished = false
  const onabort = () => {
    if (!finished) child.send({ type: 'cancel', id })
    inbox.push({ type: 'fail', error: { message: 'Stopped', code: 'ERR_ABORTED' } })
  }
  signal?.addEventListener('abort', onabort, { once: true })
  child.send({ type: 'chat', id, request })
  try {
    for (;;) {
      const msg = await inbox.next()
      if (msg.type === 'chunk') {
        const chunk = { delta: msg.delta }
        if (msg.route) chunk.route = msg.route
        if (msg.recovered) chunk.recovered = msg.recovered
        if (msg.waiting === false) chunk.waiting = false
        else if (msg.waiting && typeof msg.waiting === 'object') chunk.waiting = cleanWaiting(msg.waiting)
        yield chunk
      } else if (msg.type === 'end') {
        finished = true
        return msg.final || {}
      } else {
        finished = true
        const error = Object.assign(new Error(msg.error?.message || 'AI failed'), { code: msg.error?.code })
        // As the SDK has it: the plan that found no device, by its cause,
        // and the devices that have the model but lend nothing now.
        if (typeof msg.error?.cause === 'string') error.plan = { cause: msg.error.cause, ...(Array.isArray(msg.error.idle) && { idle: msg.error.idle }) }
        // Busy, and why, as the devices said (waiting.js).
        if (msg.error?.code === 'ERR_BUSY' && BUSY_WHY.has(msg.error.why)) error.why = msg.error.why
        // The device running it went away, and this computer has its model.
        if (msg.error?.here === true) error.here = true
        throw error
      }
    }
  } finally {
    streams.delete(id)
    signal?.removeEventListener('abort', onabort)
    if (!finished && worker === child) child.send({ type: 'cancel', id })
  }
}

/**
 * One turn of an agent's model: the bridge the SDK's runAgent talks to the
 * mesh through (src/llm/agents/run.js), as its docs/sdk.md has it. The
 * request goes to the worker as it is, where the SDK's agentChat asks the
 * mesh for an agent's turn, on the person's own devices only. Every event
 * comes back as the mesh gave it, the route with its marks included, and
 * the final one is returned. Nothing here adds to a route or reads one:
 * runAgent ends the run when a turn's route does not say it was kept
 * private. Stopping, or no longer reading, stops the turn in the worker.
 */
export async function * aiMeshAgentChat (request, { signal } = {}) {
  await start()
  const child = worker
  if (!child) throw new Error('AI is not running')
  if (signal?.aborted) throw Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })
  const id = nextId++
  const inbox = new Inbox()
  streams.set(id, inbox)
  let finished = false
  const onabort = () => {
    if (!finished) child.send({ type: 'cancel', id })
    inbox.push({ type: 'fail', error: { message: 'Stopped', code: 'ERR_ABORTED' } })
  }
  signal?.addEventListener('abort', onabort, { once: true })
  child.send({ type: 'agent', id, request })
  try {
    for (;;) {
      const msg = await inbox.next()
      if (msg.type === 'chunk') {
        yield msg.value
      } else if (msg.type === 'end') {
        finished = true
        return msg.final || {}
      } else {
        finished = true
        const error = Object.assign(new Error(msg.error?.message || 'AI failed'), { code: msg.error?.code })
        if (typeof msg.error?.cause === 'string') error.plan = { cause: msg.error.cause, ...(Array.isArray(msg.error.idle) && { idle: msg.error.idle }) }
        if (msg.error?.code === 'ERR_BUSY' && BUSY_WHY.has(msg.error.why)) error.why = msg.error.why
        throw error
      }
    }
  } finally {
    streams.delete(id)
    signal?.removeEventListener('abort', onabort)
    if (!finished && worker === child) child.send({ type: 'cancel', id })
  }
}

// The model an agent runs on now, as the SDK's agentModel picks it where
// the mesh is: { ok, model, name, alias, params, weak, local } or
// { ok: false, reason, none? }, none when there is no model at all yet.
export async function aiMeshAgentModel (agent) {
  return call('agentModel', agent)
}

const IMAGE_FIELDS = ['prompt', 'negativePrompt', 'width', 'height', 'steps', 'seed', 'model', 'timeout']

/**
 * A picture made on another of the person's own devices (or this one, when
 * its worker can make it), never a stranger's. request: { prompt,
 * negativePrompt, width, height, steps, seed, model, timeout }; the SDK
 * checks each. Yields { route } when a device starts on it, { progress:
 * { phase, step, steps, ... } } as it goes and { waiting } while the devices
 * that make pictures are busy, and returns { png (Uint8Array), mime, width,
 * height, seed, steps, model, ms, bytes, route }. Errors as aiMeshChat's:
 * ERR_NO_ROUTE when none of the person's devices can make it.
 */
export async function * aiMeshImage (request, { signal } = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Object.assign(new Error('Bad picture request'), { code: 'ERR_BAD_REQUEST' })
  const clean = {}
  for (const key of IMAGE_FIELDS) if (request[key] !== undefined) clean[key] = request[key]
  await start()
  const child = worker
  if (!child) throw new Error('AI is not running')
  if (signal?.aborted) throw Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })
  const id = nextId++
  const inbox = new Inbox()
  streams.set(id, inbox)
  let finished = false
  const onabort = () => {
    if (!finished) child.send({ type: 'cancel', id })
    inbox.push({ type: 'fail', error: { message: 'Stopped', code: 'ERR_ABORTED' } })
  }
  signal?.addEventListener('abort', onabort, { once: true })
  child.send({ type: 'image', id, request: clean })
  try {
    for (;;) {
      const msg = await inbox.next()
      if (msg.type === 'chunk') {
        if (msg.route) yield { route: msg.route }
        if (msg.progress && typeof msg.progress === 'object') yield { progress: msg.progress }
        if (msg.waiting === false) yield { waiting: false }
        else if (msg.waiting && typeof msg.waiting === 'object') yield { waiting: cleanWaiting(msg.waiting) }
      } else if (msg.type === 'end') {
        finished = true
        const final = msg.final || {}
        if (!(final.png instanceof Uint8Array)) throw Object.assign(new Error('The picture did not come back'), { code: 'ERR_BAD_OUTPUT' })
        return final
      } else {
        finished = true
        const error = Object.assign(new Error(msg.error?.message || 'AI failed'), { code: msg.error?.code })
        if (typeof msg.error?.cause === 'string') error.plan = { cause: msg.error.cause }
        throw error
      }
    }
  } finally {
    streams.delete(id)
    signal?.removeEventListener('abort', onabort)
    if (!finished && worker === child) child.send({ type: 'cancel', id })
  }
}

// The picture models on this computer and the person's other devices:
// [{ id, name, local, peers: [{ id, name }] }].
export async function aiMeshImageModels () {
  return call('imageModels')
}

/**
 * What the person's other devices remember about a question, from those in
 * the pool with this computer: { items, devices }, each item with the device
 * it came from. Out of the pool (the switch off) nothing is asked, and the
 * worker's mesh would send nothing either. The worker is never started for
 * this: with it down there is no mesh to ask.
 */
export async function aiMeshAskMemory (question) {
  if (!meshMemoryOn(settings())) return { items: [], devices: [], reason: 'off' }
  if (!aiOn() || !worker || starting) return { items: [], devices: [] }
  return call('askMemory', { query: String(question || '').slice(0, 500) })
}

// The models a chat may pick, for llm-models.
export async function aiMeshModels () {
  return call('models')
}

// Which model a chat would use and where it would run, for llm-model-info.
// With the chat's messages, the plan is the one that chat gets: Automatic
// picks a model by the question (src/llm/plan-request.js).
// ownOnly: planned on the person's own devices alone, as a question that
// never goes to the public mesh runs (src/llm/index.js ownDevicesOnly).
export async function aiMeshPlan (model, messages, { ownOnly = false } = {}) {
  const list = planMessages(messages)
  return call('plan', { model: model || undefined, ...(list && { messages: list }), ...(ownOnly && { public: false }) })
}

export async function warmupAiMesh () {
  if (await shouldRun()) await start()
}

// After any aiMesh or llm settings change. With AI off the worker stops.
export async function applyAiMeshSettings () {
  if (!aiOn()) {
    await stopWorker()
    return
  }
  if (!worker) {
    if (await shouldRun()) await start().catch(() => {})
    return
  }
  const config = workerConfig()
  await call('setNetwork', config.network)
  await call('configure', { name: config.name, share: config.share, scheduler: config.scheduler, api: config.api, contextLength: config.contextLength, images: { model: config.images.model }, meshMemory: config.meshMemory })
  await call('setPublic', config.public)
}

// Stopped because AI went off, not because it failed: that is no reason to
// count it against starting again, nor to show an error once AI is back on.
async function stopWorker () {
  if (!worker) return
  await shutdownAiMesh()
  restarts.length = 0
  startError = null
}

export async function shutdownAiMesh () {
  const child = worker
  if (!child) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      resolve()
    }, 2000)
    child.once('exit', () => { clearTimeout(timer); resolve() })
    try { child.send({ type: 'stop' }) } catch { clearTimeout(timer); resolve() }
  })
}

// Reset P2P data: keys and meshes go, downloaded models stay.
export async function resetAiMeshState () {
  await fs.rm(path.join(dataDir(), 'state'), { recursive: true, force: true }).catch(() => {})
}

async function status () {
  const all = settings()
  // Read when answering: the call may start the worker, which clears an old
  // start error and reads the power state.
  const base = () => ({
    running: !!worker,
    error: startError ? startError.message : null,
    onBattery,
    device: defaultDeviceName()
  })
  if (!worker && !(await shouldRun(all))) return { ...base(), idle: true }
  try {
    lastStatus = await call('status')
    return { ...base(), running: true, ...lastStatus }
  } catch (err) {
    return { ...base(), error: err.message }
  }
}

// The status for the Peer Stat Display (src/stat-display/): null while the
// worker isn't running, so a display asking never starts the AI mesh.
export async function aiMeshStatusIfRunning () {
  if (!worker) return null
  return status()
}

function handle (channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    assertCaller(event, 'settings')
    return fn(...args)
  })
}

let ipcSet = false
export function setupAiMeshIpc () {
  if (ipcSet) return
  ipcSet = true
  // AI turned off or on again in Settings, by any way it can be.
  settingsManager.onAiChange?.(() => {
    applyAiMeshSettings().catch((err) => log.warn(`AI mesh: ${err.message}`))
  })
  handle('ai-mesh-status', () => status())
  handle('ai-mesh-create', (name) => call('create', typeof name === 'string' ? name.slice(0, 64) : ''))
  handle('ai-mesh-join', (code) => {
    if (typeof code !== 'string' || !CODE.test(code.trim().replace(/\s+/g, ''))) throw new Error('That is not an AI mesh code')
    return call('join', code.trim())
  })
  handle('ai-mesh-invite', (id) => call('invite', String(id || '')))
  handle('ai-mesh-leave', (id) => call('leave', String(id || '')))
  // A name for this computer only; the SDK keeps it plain and short.
  handle('ai-mesh-rename', (id, name) => call('rename', meshId(id), typeof name === 'string' ? name.slice(0, 200) : ''))
  handle('ai-mesh-rejoin', (id) => call('rejoin', meshId(id)))
  handle('ai-mesh-forget', (id) => call('forget', meshId(id)))
  // A device's node id is 64 hex characters, as a mesh's id is.
  handle('ai-mesh-mark', (id, mark) => {
    if (typeof id !== 'string' || !MESH_ID.test(id) || !MARKS.has(mark)) throw new Error('No such device or choice')
    return call('markDevice', id, mark === 'normal' ? null : mark)
  })
  // An offline device of the person's off this computer's list, by its id.
  handle('ai-mesh-forget-device', (id) => {
    if (typeof id !== 'string' || !MESH_ID.test(id)) throw new Error('No such device')
    return call('forgetDevice', id)
  })
  handle('ai-mesh-read-code', () => {
    const text = (clipboard.readText() || '').trim().replace(/\s+/g, '')
    return CODE.test(text) ? text : null
  })
  handle('ai-mesh-models-search', (query) => call('searchModels', String(query || '').slice(0, 100)))
  handle('ai-mesh-models-files', (repo) => call('modelFiles', String(repo || '')))
  handle('ai-mesh-models-recommended', () => call('recommended'))
  handle('ai-mesh-models-download', (spec) => call('download', { repo: String(spec?.repo || ''), quant: String(spec?.quant || '') }))
  handle('ai-mesh-models-cancel', (spec) => call('cancelDownload', { repo: String(spec?.repo || ''), quant: String(spec?.quant || '') }))
  handle('ai-mesh-models-remove', (id) => call('removeModel', String(id || '')))
  handle('ai-mesh-models-unfinished', () => unfinishedDownloads())
  handle('ai-mesh-models-discard', (id) => discardDownload(id))
  handle('ai-mesh-models-projector', (id) => call('projector', String(id || '').slice(0, 200)))
  handle('ai-mesh-models-add-projector', (id) => call('addProjector', String(id || '').slice(0, 200)))
  handle('ai-mesh-models-import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Use a GGUF model file',
      properties: ['openFile'],
      filters: [{ name: 'GGUF model', extensions: ['gguf'] }]
    })
    if (canceled || !filePaths?.[0]) return null
    return call('importModel', filePaths[0])
  })
  handle('ai-mesh-plan', (spec) => call('plan', { model: typeof spec?.model === 'string' && spec.model ? spec.model.slice(0, 200) : undefined }))
}
