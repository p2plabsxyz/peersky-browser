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

const log = createLogger('ai-mesh')
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WORKER = path.join(__dirname, 'mesh-worker.js')

const GiB = 1024 ** 3
const STATE_NAMES = new Set(['identity', 'meshes', 'reputation'])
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

let worker = null
let starting = null
let lastStatus = null
let startError = null
let onBattery = false
let powerWatched = false
let nextId = 1
const calls = new Map()
const streams = new Map()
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

export function defaultDeviceName () {
  const host = os.hostname().replace(/\.(local|lan|home|localdomain)$/i, '')
  const name = host.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (name) return name.slice(0, 64)
  return process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : 'Linux computer'
}

function settings () {
  return settingsManager.settings || {}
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
    share: { enabled: lending, stage: m.shareStage !== false, memoryLimit: (m.memoryLimitGB || 0) * GiB },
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
    api: m.api === false || !builtinOn(all) ? false : { port: m.apiPort || 11435 }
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

// Whether the worker should be up without anyone asking.
export async function shouldRun (all = settings()) {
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
    case 'storage-get':
    case 'storage-put':
      onStorage(child, msg)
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
    const child = fork(WORKER, [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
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
    startError = err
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
// { delta, route }, and { delta: {}, recovered } when another device carried
// the answer on, and returns { finish_reason, usage, timings, route }.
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
        yield chunk
      } else if (msg.type === 'end') {
        finished = true
        return msg.final || {}
      } else {
        finished = true
        const error = Object.assign(new Error(msg.error?.message || 'AI failed'), { code: msg.error?.code })
        // As the SDK has it: the plan that found no device, by its cause.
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

// The models a chat may pick, for llm-models.
export async function aiMeshModels () {
  return call('models')
}

// Which model a chat would use and where it would run, for llm-model-info.
export async function aiMeshPlan (model) {
  return call('plan', { model: model || undefined })
}

export async function warmupAiMesh () {
  if (await shouldRun()) await start()
}

// After any aiMesh or llm settings change.
export async function applyAiMeshSettings () {
  if (!worker) {
    if (await shouldRun()) await start().catch(() => {})
    return
  }
  const config = workerConfig()
  await call('setNetwork', config.network)
  await call('configure', { name: config.name, share: config.share, scheduler: config.scheduler, api: config.api, contextLength: config.contextLength })
  await call('setPublic', config.public)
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
  handle('ai-mesh-status', () => status())
  handle('ai-mesh-create', (name) => call('create', typeof name === 'string' ? name.slice(0, 64) : ''))
  handle('ai-mesh-join', (code) => {
    if (typeof code !== 'string' || !CODE.test(code.trim().replace(/\s+/g, ''))) throw new Error('That is not an AI mesh code')
    return call('join', code.trim())
  })
  handle('ai-mesh-invite', (id) => call('invite', String(id || '')))
  handle('ai-mesh-leave', (id) => call('leave', String(id || '')))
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
