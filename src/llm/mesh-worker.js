// The AI mesh runs here, in a process of its own: the mesh, the llama.cpp
// engine and its child processes, and the local API. A crash in any of them
// takes down this process, not the browser, and when the browser goes away
// (quit, crash or a kill for an update) the IPC channel closes and this
// process stops its children and exits.
//
// It talks to the main process (src/llm/mesh.js) over the fork IPC
// channel. Keys and mesh secrets are kept by the main process, sealed with
// the system's safe storage; this process asks for them by name.

import os from 'node:os'
import { createNodeMesh, createHttpServer, pickProjector, projectorNeed } from '@p2plabs/peer-llm/node'
// The SDK's llama.cpp engine is looked up by name, so an SDK that no longer
// has it still starts, without the models' own sampling (sampling.js).
import * as peerLlmNode from '@p2plabs/peer-llm/node'
import { agentChat, agentModel } from '@p2plabs/peer-llm/agent'
import { ImageModels } from './image/models.js'
import { IMAGE_MODELS } from './image/catalog.js'
import { findSd, sdSupport } from './image/binaries.js'
import { MeshLAN } from './mesh-lan.js'
import { planRequest } from './plan-request.js'
import { useModelSampling } from './sampling.js'
import { cleanWaiting } from './waiting.js'

const CALLS = new Set([
  'status', 'create', 'join', 'invite', 'leave', 'rename', 'rejoin', 'forget', 'setPublic', 'configure', 'setNetwork',
  'searchModels', 'modelFiles', 'recommended', 'download', 'cancelDownload', 'removeModel', 'unfinishedDownloads', 'discardDownload',
  'importModel', 'plan', 'projector', 'addProjector', 'models', 'imageModels', 'askMemory', 'agentModel', 'markDevice',
  'forgetDevice'
])
// How long a question to the person's other devices waits for them.
const ASK_MEMORY_MS = 2500
// How often the picture models on this computer are looked at again: Settings
// downloads them in the main process.
const PICTURES_EVERY = 30_000

let node = null
let pictures = null
let server = null
let apiError = null
let config = null
let stopping = false
const chats = new Map()
const waiting = new Map()
let nextId = 1

function send (message) {
  if (process.connected) process.send(message)
}

function log (level, message) {
  send({ type: 'log', level, message: String(message).slice(0, 2000) })
}

function ask (type, body) {
  // With the browser gone nothing can answer. Waiting would hold up closing
  // the mesh, which saves on the way out, until the 4 s deadline in stop().
  if (!process.connected) return Promise.reject(new Error('PeerSky closed'))
  const id = nextId++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    send({ type, id, ...body })
  })
}

// What this computer remembers, for another of the person's devices that
// asks: the main process reads llm.json, and gives nothing while sharing is
// off there (src/llm/memory.js sharedMemory).
function searchMemory (question, { peer } = {}) {
  return ask('memory-search', { query: question.query, limit: question.limit, from: typeof peer?.name === 'string' ? peer.name.slice(0, 64) : '' })
}

// Storage that lives in the main process, sealed there.
const storage = {
  get: (name) => ask('storage-get', { name }),
  put: (name, value) => ask('storage-put', { name, value })
}

// What the mesh says when the device running an answer went away and no
// other device carried it on.
const GONE = new Set(['ERR_PEER_GONE', 'ERR_NOT_CONNECTED'])

// model: the model the answer ran on, for a chat.
function errorOf (err, { model = null } = {}) {
  const out = { message: err?.message || String(err), code: err?.code || 'ERR_AI_MESH' }
  // Why no device could run it, when the mesh says more than its message.
  if (typeof err?.plan?.cause === 'string') out.cause = err.plan.cause
  const idle = idleOf(err?.plan)
  if (idle) out.idle = idle
  // Busy, and why: short of memory ends a wait the mesh gave up on.
  if (out.code === 'ERR_BUSY' && ['memory', 'slots', 'loading'].includes(err?.why)) out.why = err.why
  // That model is on this computer too, which could not carry it on: the
  // person is not told to get it here (src/llm/index.js friendlyMeshError).
  if (GONE.has(out.code) && hasModel(model)) out.here = true
  return out
}

// Whether this computer has the model, or with Automatic before it picked
// one, any model.
function hasModel (model) {
  if (!node) return false
  try {
    if (typeof model !== 'string' || !model || model === 'auto') return node.mesh.models().some((m) => m.local === true)
    return node.mesh.resolveModel(model)?.local === true
  } catch {
    return false
  }
}

// The person's devices that have the model but lend nothing now, and why,
// as the mesh found them (plan.cause 'not-lending'), or that the person set
// to Never use ('never-used'): names and reasons only.
const IDLE_WHY = new Set(['off', 'battery', 'low-power', 'hot', 'closed', 'memory', 'no-engine'])
function idleOf (plan) {
  if ((plan?.cause !== 'not-lending' && plan?.cause !== 'never-used') || !Array.isArray(plan.idle)) return null
  const out = plan.idle.slice(0, 4).map((d) => ({
    name: typeof d?.name === 'string' ? d.name.slice(0, 64) : '',
    why: IDLE_WHY.has(d?.why) ? d.why : null
  }))
  return out.length ? out : null
}

// What Settings and PeerSky's pages read of a plan's route. A plan that
// reads part of the model from disk says so: it runs, slowly.
function routeOf (plan) {
  if (!plan.route) return null
  return plan.storage === true ? { ...plan.route, storage: true } : plan.route
}

// Model 'auto' picks by the question, so where one question runs says
// little about the next: whether any model it may pick is on another of
// the person's devices.
function elsewhere (mesh) {
  return mesh.models().some((m) => Array.isArray(m.peers) && m.peers.some((p) => p?.scope === 'private'))
}

async function startApi () {
  await server?.close().catch(() => {})
  server = null
  apiError = null
  if (!config.api) return
  try {
    server = await createHttpServer(node.mesh, { port: config.api.port, contextLength: config.contextLength })
  } catch (err) {
    // Taken by another program, or kept by the system: Windows keeps
    // ranges of ports for itself (Hyper-V, WSL) and refuses them.
    apiError = err.code === 'EADDRINUSE' ? 'port-in-use' : err.code === 'EACCES' ? 'port-not-allowed' : (err.message || 'failed')
    log('warn', `Local API not started: ${err.message}`)
  }
}

// Pictures being made for the person's other devices in the main process:
// id -> { resolve, reject, onProgress }.
const pictureRuns = new Map()
let nextPicture = 1

// Make a picture in the main process, with the one picture engine this
// computer has, in the same queue as AI Chat's own pictures.
function runPicture (body, { signal, onProgress, timeout } = {}) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))
  if (!process.connected) return Promise.reject(new Error('PeerSky closed'))
  const id = nextPicture++
  return new Promise((resolve, reject) => {
    const done = () => {
      pictureRuns.delete(id)
      signal?.removeEventListener('abort', onabort)
    }
    // A stop ends it here at once, and the main process stops sd-cli.
    const onabort = () => {
      done()
      send({ type: 'image-stop', id })
      reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))
    }
    pictureRuns.set(id, {
      onProgress,
      resolve: (value) => { done(); resolve(value) },
      reject: (err) => { done(); reject(err) }
    })
    signal?.addEventListener('abort', onabort, { once: true })
    send({ type: 'image-run', id, body, ...(timeout > 0 ? { timeout } : {}) })
  })
}

// What the main process says of a picture it makes for this one.
function onPicture (msg) {
  const run = pictureRuns.get(msg.id)
  if (!run) return
  if (msg.type === 'image-progress') {
    try { run.onProgress?.(msg.progress) } catch {}
  } else if (msg.type === 'image-done') {
    if (msg.png instanceof Uint8Array) run.resolve({ png: msg.png, model: msg.model })
    else run.reject(Object.assign(new Error('The picture did not come back'), { code: 'ERR_BAD_OUTPUT' }))
  } else {
    run.reject(Object.assign(new Error(msg.error?.message || 'The picture could not be made'), { code: typeof msg.error?.code === 'string' ? msg.error.code : 'ERR_ENGINE' }))
  }
}

// Pictures for the person's other devices, from the picture models Settings
// downloaded, made by the main process (src/llm/image/ipc.js). Nothing is
// downloaded here. The mesh lists the models in its adverts to the person's
// own devices only, and makes one picture at a time.
function createPictures (cfg) {
  if (!cfg || typeof cfg.dir !== 'string' || !sdSupport().ok) return null
  const models = new ImageModels({ dir: cfg.dir, get: () => { throw new Error('Pictures are downloaded in Settings') } })
  const sdDirs = Array.isArray(cfg.sdDirs) ? cfg.sdDirs.filter((d) => typeof d === 'string' && d) : []
  const findCli = async () => {
    for (const dir of sdDirs) {
      const found = await findSd(dir)
      if (found) return found.cli
    }
    return null
  }
  let chosen = typeof cfg.model === 'string' ? cfg.model : null
  // [{ id, name }] of the models here that fit this computer, smallest
  // first, and only while the engine is here too.
  let installed = []
  const refresh = async () => {
    const next = []
    if (await findCli()) {
      for (const m of IMAGE_MODELS) {
        if (m.need <= os.totalmem() && await models.installed(m.id)) next.push({ id: m.id, name: m.name })
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(installed)
    installed = next
    if (changed) node?.mesh.advertise()
    return installed
  }
  const timer = setInterval(() => refresh().catch(() => {}), PICTURES_EVERY)
  timer.unref()
  return {
    refresh,
    setModel (id) { chosen = typeof id === 'string' ? id : null },
    stop () {
      clearInterval(timer)
      // The main process stops what it makes for this one when it goes.
      for (const run of pictureRuns.values()) run.reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))
    },
    hook: {
      models: () => installed,
      // The model asked for, else the one chosen in Settings, else the
      // biggest one here, as AI Chat picks.
      async generate (body, { signal, onProgress, timeout } = {}) {
        const model = body.model || (installed.some((m) => m.id === chosen) ? chosen : installed.at(-1)?.id)
        if (!model) throw Object.assign(new Error('No picture model here'), { code: 'ERR_NO_MODEL' })
        return runPicture({ ...body, model }, { signal, onProgress, timeout })
      }
    }
  }
}

async function start (cfg) {
  config = cfg
  pictures = createPictures(cfg.images)
  await pictures?.refresh().catch(() => {})
  // Each model runs as its makers say where a request names nothing else:
  // Qwen3.5 0.8B looped without it (sampling.js).
  useModelSampling(peerLlmNode.LlamaEngine)
  node = await createNodeMesh({
    dir: cfg.dir,
    storage,
    name: cfg.name,
    app: cfg.app,
    network: cfg.network,
    // One that follows this computer to another network (mesh-lan.js).
    lan: cfg.lanPort ? new MeshLAN({ port: cfg.lanPort, log }) : false,
    share: cfg.share,
    public: cfg.public,
    scheduler: cfg.scheduler,
    llama: { binDir: cfg.llamaDir, contextLength: cfg.contextLength },
    ...(pictures ? { images: pictures.hook } : {}),
    // Off unless Settings turned it on (mesh.js workerConfig).
    meshMemory: { share: cfg.meshMemory?.share === true, search: searchMemory },
    http: false,
    // The SDK's engine and model store call log(line), with no level.
    log: (level, message) => message === undefined ? log('info', level) : log(level, message)
  })
  node.mesh.on('update', () => send({ type: 'event', name: 'update' }))
  node.mesh.on('warning', (err) => log('warn', err?.message || err))
  node.store.on('progress', (data) => send({ type: 'event', name: 'download', data }))
  node.store.on('added', () => send({ type: 'event', name: 'update' }))
  node.store.on('removed', () => send({ type: 'event', name: 'update' }))
  node.engine.on('instance', (data) => send({ type: 'event', name: 'engine', data: { model: data.model, state: data.state, error: data.error?.message || null } }))
  await startApi()
}

async function status () {
  const mesh = node.mesh.status()
  let local = null
  try { local = await node.engine.capabilities() } catch {}
  return {
    ...mesh,
    local,
    downloads: node.store.downloads?.() || [],
    api: config.api ? { port: config.api.port, url: server ? `http://127.0.0.1:${server.port}` : null, error: apiError } : null
  }
}

// How a model that needs `need` bytes runs, against what this device and
// the mesh can hold: good with room to spare, ok, tight (it fits, with
// little left for other apps), ram (the rest in the RAM beside a separate
// GPU), mesh (only split across devices) or too-big.
function fitOf (need, local, mesh, ram = 0) {
  const here = local || 0
  if (need <= here * 0.65) return 'good'
  if (need <= here * 0.9) return 'ok'
  if (need <= here) return 'tight'
  if (need <= here + ram) return 'ram'
  if (need <= (mesh || 0)) return 'mesh'
  return 'too-big'
}

// What this computer can run for itself: budget() is what it lends, which
// Memory to lend can cap. ram is the free RAM beside a separate GPU, where
// llama.cpp runs what the GPU cannot hold.
async function memoryHere () {
  const memory = (await node.engine.capabilities().catch(() => null))?.memory
  return { local: memory?.usable ?? node.mesh.budget(), ram: memory?.unified === false ? memory.ram || 0 : 0 }
}

// The starter models for this computer, the largest first. Beside a
// separate GPU, the few that need the least RAM on top of it come too.
const PARTLY_IN_RAM = 3
function recommendedFor ({ local, ram }) {
  const here = node.store.recommended({ memory: local })
  const larger = ram > 0 ? node.store.recommended({ memory: local + ram }).filter((r) => !here.some((h) => h.repo === r.repo)) : []
  return [...larger.slice(-PARTLY_IN_RAM), ...here].map((r) => ({ ...r, fit: fitOf(r.need, local, 0, ram) }))
}

// What one quantization of a Hugging Face model needs, before its header is
// read: the weights, a margin for the cache, and room to start.
function fileNeed (bytes) {
  return bytes * 1.15 + 512 * 1024 * 1024
}

// The model one of AI Chat's agents runs on now (the SDK's agentModel): the
// strongest that calls tools, on the person's own devices only. When there
// is no model at all yet, in no mesh and none on this computer, it says so
// (none: true), and AI Chat says to get one, not a bigger one, as the phone
// does.
function agentModelOf (mesh, agent) {
  const picked = agentModel(mesh, agent)
  if (picked.ok || picked.reason !== 'no-model') return picked
  const none = mesh.meshes().length === 0 && !mesh.models().some((m) => m.local === true)
  return none ? { ...picked, none: true } : picked
}

async function call (method, args = []) {
  const { mesh, store, hf } = node
  switch (method) {
    case 'status': return status()
    case 'models': return chatModels(mesh)
    case 'agentModel': return agentModelOf(mesh, args[0])
    // The picture models on this computer and the person's other devices.
    case 'imageModels': return mesh.imageModels()
    // What the person's other devices remember, from those that share it.
    case 'askMemory': return mesh.askMemory(typeof args[0]?.query === 'string' ? args[0].query.slice(0, 500) : '', { limit: 8, timeout: ASK_MEMORY_MS })
    case 'create': return mesh.create(args[0] || '')
    case 'join': return mesh.join(args[0], args[1] || '')
    case 'invite': return { code: mesh.invite(args[0]) }
    case 'leave': return mesh.leave(args[0])
    case 'rename': return mesh.rename(args[0], args[1])
    case 'rejoin': return mesh.rejoin(args[0])
    case 'forget': return mesh.forget(args[0])
    case 'setPublic': return mesh.setPublic(args[0] || {})
    case 'setNetwork': return mesh.setNetwork?.(!!args[0])
    // Prefer, Never use or Normal (null) for a device: kept by the SDK, in
    // this computer's sealed state only.
    case 'markDevice': return mesh.markDevice(args[0], args[1])
    case 'forgetDevice': return mesh.forgetDevice(args[0])
    case 'configure': {
      const next = args[0] || {}
      if (next.name !== undefined || next.share || next.scheduler || next.meshMemory) {
        await mesh.configure({ ...next, meshMemory: next.meshMemory ? { share: next.meshMemory.share === true } : undefined })
      }
      if (next.images && pictures) {
        pictures.setModel(next.images.model)
        await pictures.refresh().catch(() => {})
      }
      if (next.api !== undefined || next.contextLength !== undefined) {
        const restartApi = JSON.stringify(next.api) !== JSON.stringify(config.api)
        config = { ...config, ...next }
        if (restartApi) await startApi()
      }
      return true
    }
    case 'searchModels': return hf.search(String(args[0] || ''), { limit: 20 })
    case 'modelFiles': {
      const files = await hf.files(String(args[0] || ''))
      const { local, ram } = await memoryHere()
      let pooled = local
      for (const peer of mesh.peers()) if (peer.scope === 'private' && peer.roles?.stage) pooled += peer.memory?.budget || 0
      // The vision projector a download brings along: the model reads
      // images, and the projector's memory counts too.
      const projector = pickProjector(files.extras?.mmproj)
      const extra = projectorNeed(projector?.bytes)
      return {
        ...files,
        projector: projector ? { bytes: projector.bytes } : null,
        quants: files.quants.map((q) => ({ ...q, fit: fitOf(fileNeed(q.bytes) + extra, local, pooled, ram) }))
      }
    }
    // Each one fits this computer; how well is its color in Settings.
    case 'recommended': return recommendedFor(await memoryHere())
    case 'download': {
      const { repo, quant } = args[0] || {}
      // Answer at once; progress and the result come as events.
      store.add({ repo, quant }).then(
        (entry) => send({ type: 'event', name: 'download', data: { repo, quant, done: true, id: entry.id } }),
        (err) => send({ type: 'event', name: 'download', data: { repo, quant, error: errorOf(err) } })
      )
      return { started: true }
    }
    case 'cancelDownload': {
      const { repo, quant } = args[0] || {}
      return store.cancel(repo, quant)
    }
    // The vision projector a model here could add: { bytes, repo, quant },
    // or null. Hugging Face is asked once per model.
    case 'projector': {
      const id = String(args[0] || '')
      const entry = store.get(id)
      const found = entry ? await store.projector(id) : null
      return found ? { bytes: found.bytes, repo: entry.repo, quant: entry.quant } : null
    }
    // Download it, as a download of that model: progress and the result
    // come as its events.
    case 'addProjector': {
      const id = String(args[0] || '')
      const entry = store.get(id)
      if (!entry?.repo) throw new Error('This model has no vision projector to add')
      const { repo, quant } = entry
      store.addProjector(id).then(
        () => send({ type: 'event', name: 'download', data: { repo, quant, done: true, id } }),
        (err) => send({ type: 'event', name: 'download', data: { repo, quant, error: errorOf(err) } })
      )
      return { started: true, repo, quant }
    }
    case 'removeModel': return store.remove(args[0])
    // Downloads cut off before they were done, and deleting what one left.
    case 'unfinishedDownloads': return store.unfinished()
    case 'discardDownload': return store.discard(String(args[0] || ''))
    case 'importModel': return store.importFile(args[0])
    case 'plan': {
      // The model, and the chat's messages when the caller has them.
      const plan = mesh.plan(planRequest(args[0]))
      const out = {
        ok: plan.ok,
        reason: plan.reason || null,
        // Why nothing can run it, and the round-trip limit in ms when that is why.
        cause: typeof plan.cause === 'string' ? plan.cause : null,
        bound: Number.isFinite(plan.bound) ? plan.bound : null,
        model: plan.model || null,
        // Whether a request may carry images: the model reads them, or with
        // model 'auto', one of the person's models does.
        vision: plan.choice ? readsImages(mesh) : plan.model?.vision === true,
        mode: plan.mode || null,
        // With model 'auto', route.choice says which model and why.
        route: routeOf(plan),
        estimate: plan.estimate || null,
        need: plan.need ? { total: plan.need.total } : null
      }
      const idle = idleOf(plan)
      if (idle) out.idle = idle
      if (plan.choice) out.elsewhere = elsewhere(mesh)
      return out
    }
  }
  throw new Error(`Unknown call ${method}`)
}

// The models a chat may pick, for the model menu in PeerSky's own apps:
// this device's and the person's other devices', and strangers' only while
// this device is in the public mesh (their adverts arrive only then).
function chatModels (mesh) {
  return mesh.models()
    .filter((m) => m && typeof m.id === 'string' && m.id)
    .map((m) => ({
      id: m.id,
      name: m.name || '',
      alias: m.alias || '',
      // From the model's header: two files of one model are told apart by it.
      quant: typeof m.quant === 'string' ? m.quant.slice(0, 16) : '',
      bytes: m.bytes || 0,
      local: m.local === true,
      vision: m.vision === true,
      peers: Array.isArray(m.peers) ? m.peers.map((p) => ({ name: p?.name || '', scope: p?.scope === 'private' ? 'private' : 'public' })) : []
    }))
}

// Whether one of the models on this device or the person's other devices
// reads images, for model 'auto'. A stranger's does not count.
function readsImages (mesh) {
  return mesh.models().some((m) => m.vision === true && (m.local || m.peers?.some((p) => p.scope === 'private')))
}

// What a chat says while it waits (waiting.js): why, how many are ahead, and
// which of the person's devices it waits on and why, by name. A stranger's
// device is never named.
function waitingOf (waiting) {
  const own = new Set(node.mesh.peers().filter((p) => p.scope === 'private').map((p) => p.id))
  return cleanWaiting(waiting, { known: (id) => own.has(id) })
}

async function chat (id, request) {
  const controller = new AbortController()
  chats.set(id, controller)
  // The model the answer runs on: the one asked for, or the one Automatic
  // picked, first or when the answer moved.
  let model = request.model
  try {
    const run = request.kind === 'completion'
      ? node.mesh.complete(request, { signal: controller.signal })
      : node.mesh.chat(request, { signal: controller.signal })
    let final = null
    for (;;) {
      const { value, done } = await run.next()
      if (done) { final = value; break }
      const chunk = { type: 'chunk', id, delta: value.delta, route: value.route || null }
      model = value.route?.choice?.model?.id || value.recovered?.model?.id || model
      // The device running the answer stopped and another one carries it on:
      // { from, fromName, to, toName, afterTokens, code }, with an empty delta.
      if (value.recovered) chunk.recovered = value.recovered
      // It waits for room before the answer starts: { reason, ahead }, then
      // false once it waits no more, with an empty delta.
      if (value.waiting !== undefined) chunk.waiting = waitingOf(value.waiting)
      send(chunk)
    }
    send({ type: 'end', id, final: final || null })
  } catch (err) {
    send({ type: 'fail', id, error: errorOf(err, { model }) })
  } finally {
    chats.delete(id)
  }
}

// One turn of an agent's model, for the main process, which runs the loop
// and the tools (src/llm/agents/run.js). The SDK's agentChat asks the mesh:
// whatever came across, the turn is asked as an agent's, so it is planned
// on the person's own devices and never on the public mesh. Every event
// goes back as it came, the route with its mark included: the loop on the
// other side ends the run when the mark is missing, so nothing here may
// add one or pick fields.
async function agentTurn (id, request) {
  const controller = new AbortController()
  chats.set(id, controller)
  try {
    const run = agentChat(node.mesh, request, { signal: controller.signal })
    for (;;) {
      const { value, done } = await run.next()
      if (done) {
        send({ type: 'end', id, final: value || null })
        break
      }
      send({ type: 'chunk', id, value: value?.waiting === undefined ? value : { ...value, waiting: waitingOf(value.waiting) } })
    }
  } catch (err) {
    send({ type: 'fail', id, error: errorOf(err) })
  } finally {
    chats.delete(id)
  }
}

// A picture made here or on another of the person's devices: progress,
// waiting and where it is made go out as chunks, the PNG with the end.
async function image (id, request) {
  const controller = new AbortController()
  chats.set(id, controller)
  try {
    const run = node.mesh.image(request, { signal: controller.signal })
    let final = null
    for (;;) {
      const { value, done } = await run.next()
      if (done) { final = value; break }
      const chunk = { type: 'chunk', id }
      if (value.progress) chunk.progress = value.progress
      if (value.route) chunk.route = value.route
      if (value.waiting !== undefined) chunk.waiting = waitingOf(value.waiting)
      send(chunk)
    }
    // A copy of the picture's own bytes: a view would carry the whole buffer.
    send({ type: 'end', id, final: { ...final, png: new Uint8Array(final.png) } })
  } catch (err) {
    send({ type: 'fail', id, error: errorOf(err) })
  } finally {
    chats.delete(id)
  }
}

async function stop (code = 0) {
  if (stopping) return
  stopping = true
  pictures?.stop()
  for (const controller of chats.values()) controller.abort()
  const timer = setTimeout(() => process.exit(code), 4000)
  timer.unref()
  try {
    await server?.close()
    await node?.close()
  } catch {}
  process.exit(code)
}

process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return
  switch (msg.type) {
    case 'start':
      try {
        await start(msg.config)
        send({ type: 'ready', status: await status() })
      } catch (err) {
        send({ type: 'start-failed', error: errorOf(err) })
        await stop(1)
      }
      return
    case 'call':
      if (!CALLS.has(msg.method) || !node) {
        send({ type: 'result', id: msg.id, error: { message: 'Not available', code: 'ERR_AI_MESH' } })
        return
      }
      try {
        send({ type: 'result', id: msg.id, value: await call(msg.method, msg.args) })
      } catch (err) {
        send({ type: 'result', id: msg.id, error: errorOf(err) })
      }
      return
    case 'chat':
      if (!node) return send({ type: 'fail', id: msg.id, error: { message: 'AI is starting', code: 'ERR_AI_MESH' } })
      chat(msg.id, msg.request)
      return
    case 'image':
      if (!node) return send({ type: 'fail', id: msg.id, error: { message: 'AI is starting', code: 'ERR_AI_MESH' } })
      image(msg.id, msg.request)
      return
    case 'agent':
      if (!node) return send({ type: 'fail', id: msg.id, error: { message: 'AI is starting', code: 'ERR_AI_MESH' } })
      agentTurn(msg.id, msg.request)
      return
    case 'cancel':
      chats.get(msg.id)?.abort()
      return
    case 'image-progress':
    case 'image-done':
    case 'image-failed':
      onPicture(msg)
      return
    case 'storage-reply':
    case 'memory-reply': {
      const w = waiting.get(msg.id)
      if (!w) return
      waiting.delete(msg.id)
      if (msg.error) w.reject(new Error(msg.error))
      else w.resolve(msg.value ?? null)
      return
    }
    case 'stop':
      await stop(0)
  }
})

// The browser is gone: stop the children and leave.
process.on('disconnect', () => {
  for (const w of waiting.values()) w.reject(new Error('PeerSky closed'))
  waiting.clear()
  for (const run of pictureRuns.values()) run.reject(new Error('PeerSky closed'))
  stop(0)
})
// After an uncaught exception nothing here can be trusted: stop, and let the
// main process start a fresh one on the next use.
process.on('uncaughtException', (err) => {
  log('error', err?.stack || err)
  stop(1)
})
process.on('unhandledRejection', (err) => {
  log('warn', err?.stack || err)
})
