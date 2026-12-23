// A stand-in for '@p2plabs/peer-llm/node' with the parts src/llm/mesh-worker.js
// uses, for test/llm/mesh-worker.test.js. It writes what it is asked to
// <dir>/sdk.jsonl, where the test reads it, and answers by what it is sent: a
// chat that says 'fail' fails, one that says 'wait' runs until it is stopped,
// one that says 'recover' moves to another device halfway, one that says
// 'gone' loses the device running it halfway, one that says
// 'queue' waits for room first, one that says 'short' waits on devices
// short of memory and then fails as the SDK ends it, one that says
// 'picture' finds no model for it, and an invite to 'crash' throws where no
// call can catch it. A plan for model 'auto' picks a model as the SDK does,
// and one for 'from-disk' reads part of it from disk.
//
// It also has the llama.cpp parts scripts/fetch-llama.js uses, for running
// `npm run fetch:llama` in test/llm/llama-packaging.test.js: a download that
// writes two empty programs instead of fetching a build.
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// The real rule for what a started program gets of the environment.
export { cleanEnv } from '../../../../node_modules/@p2plabs/peer-llm/lib/node/system.js'

export const LLAMA_BUILD = 12063
export const ASSETS = Object.freeze(Object.fromEntries(
  ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'].map((target) => [target, {}])
))

const exe = (name, platform) => platform === 'win32' ? `${name}.exe` : name

export async function findLlama (dir, { platform = process.platform } = {}) {
  for (const folder of [dir, path.join(dir, `b${LLAMA_BUILD}`)]) {
    const server = path.join(folder, exe('llama-server', platform))
    const rpc = path.join(folder, exe('ggml-rpc-server', platform))
    if (existsSync(server) && existsSync(rpc)) return { dir: folder, server, rpc }
  }
  return null
}

export async function ensureLlama ({ dir, platform = process.platform, onprogress }) {
  onprogress?.({ received: 1024 * 1024, total: 1024 * 1024 })
  const build = path.join(dir, `b${LLAMA_BUILD}`)
  mkdirSync(build, { recursive: true })
  for (const name of ['llama-server', 'ggml-rpc-server']) writeFileSync(path.join(build, exe(name, platform)), '', { mode: 0o755 })
  return findLlama(dir, { platform })
}

const GiB = 1024 ** 3
const CODE = 'aimesh1' + 'ybndrfg8ejkmcpqxot1uwisza345h769'.repeat(2).slice(0, 58)

class MeshError extends Error {
  constructor (message, code, extra = {}) {
    super(message)
    this.code = code
    Object.assign(this, extra)
  }
}

function stopped (signal) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new MeshError('Stopped', 'ERR_ABORTED'))
    if (signal.aborted) fail()
    else signal.addEventListener('abort', fail, { once: true })
  })
}

// The SDK's llama.cpp engine, by the name the worker knows it by.
export class LlamaEngine extends EventEmitter {
  constructor (options = {}) {
    super()
    this.options = options
  }

  async capabilities () {
    // A PC with a separate 12 GB GPU and 20 GB of RAM free beside it.
    if (this.options.name === 'Gaming PC') return { platform: 'test', memory: { total: 32 * GiB, usable: 12 * GiB, unified: false, ram: 20 * GiB } }
    return { platform: 'test', memory: { total: 16 * GiB, usable: 12 * GiB } }
  }
}

class FakeMesh extends EventEmitter {
  constructor (options, engine, note) {
    super()
    this.options = options
    this.engine = engine
    this.note = note
    // The worker's picture hook, when it makes pictures: { models(), generate() }.
    this.images = options.images || null
    // The meshes made or joined here, as meshes() lists them.
    this.joined = []
  }

  advertise () { this.note('advertise') }

  meshes () {
    return this.joined.map((m) => ({ ...m }))
  }

  // As the SDK lists them: this device's picture models, and Studio's.
  imageModels () {
    const local = this.images ? this.images.models().map((m) => ({ ...m, local: true, peers: [] })) : []
    return [...local, { id: 'flux2-klein-4b', name: 'FLUX.2 klein 4B', local: false, peers: [{ id: 'b'.repeat(64), name: 'Studio' }] }]
  }

  // A picture with this device's hook when it has one, the way the SDK runs
  // it: route, progress, then the PNG. Without one, Studio makes a 1x1 one.
  async * image (request, { signal } = {}) {
    this.note('image', request)
    if (this.images && this.images.models().length) {
      yield { route: { mode: 'image', executor: 'c'.repeat(64), executorName: this.options.name, local: true } }
      const progress = []
      const result = await this.images.generate({ prompt: request.prompt, width: request.width, height: request.height, steps: request.steps }, { signal, onProgress: (p) => progress.push(p) })
      for (const p of progress) yield { progress: p }
      return { png: result.png, mime: 'image/png', model: result.model, width: request.width, height: request.height, route: { mode: 'image', local: true } }
    }
    if (request.prompt === 'nobody') throw new MeshError('None of your devices can make pictures', 'ERR_NO_ROUTE', { plan: { ok: false, cause: 'no-images' } })
    yield { route: { mode: 'image', executor: 'b'.repeat(64), executorName: 'Studio', local: false } }
    yield { progress: { phase: 'steps', step: 1, steps: 1 } }
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b55', 'hex')
    return { png, mime: 'image/png', width: 1, height: 1, model: 'sdxs-512', route: { mode: 'image', executor: 'b'.repeat(64), executorName: 'Studio', local: false } }
  }

  status () {
    return { id: 'fake-node', name: this.options.name, meshes: [], peers: [], models: [] }
  }

  async create (name) {
    this.note('create', name)
    this.joined.push({ id: 'mesh-1', name })
    this.emit('update')
    return { id: 'mesh-1', name, code: CODE }
  }

  async join (code, name) {
    this.note('join', code, name)
    if (!code.startsWith('aimesh1')) throw new MeshError('This is not an AI mesh code', 'ERR_BAD_CODE')
    this.joined.push({ id: 'mesh-2', name })
    return { id: 'mesh-2', name }
  }

  invite (id) {
    if (id === 'crash') {
      setTimeout(() => { throw new Error('fake crash') })
      return CODE
    }
    if (id !== 'mesh-1') throw new MeshError('No such mesh', 'ERR_NO_MESH')
    return CODE
  }

  async leave (id) {
    this.note('leave', id)
    this.joined = this.joined.filter((m) => m.id !== id)
  }

  async rename (id, name) {
    this.note('rename', id, name)
    if (id !== 'mesh-1') throw new MeshError('No such mesh', 'ERR_NO_MESH')
    return { id, name }
  }

  async rejoin (id) { this.note('rejoin', id); return { id, name: 'Home' } }
  async forget (id) { this.note('forget', id); return true }
  async setPublic (opts) { this.note('setPublic', opts) }
  async configure (opts) { this.note('configure', opts) }

  // As the SDK asks the devices that share their memory with this one. A
  // question that says 'loopback' is put to this device's own search hook,
  // the way another device's question reaches it.
  async askMemory (query, opts) {
    this.note('askMemory', query, opts)
    if (query === 'loopback') {
      const items = await this.options.meshMemory.search({ query: 'p2pmd', limit: 8 }, { signal: new AbortController().signal, peer: { id: 'b'.repeat(64), name: 'Phone', meshes: [] } })
      return { items, devices: [] }
    }
    return { items: [{ text: 'Wrote the release checklist', role: 'assistant', app: 'p2pmd', at: 1, device: { id: 'b'.repeat(64), name: 'Studio' } }], devices: [{ id: 'b'.repeat(64), name: 'Studio', ok: true, count: 1 }] }
  }

  async setNetwork (enabled) {
    this.note('setNetwork', enabled)
    return enabled
  }

  budget () { return 8 * GiB }

  peers () {
    return [
      { id: 'b'.repeat(64), name: 'Studio', scope: 'private', roles: { stage: true }, memory: { budget: 16 * GiB } },
      // Neither of these adds to what the mesh can hold together.
      { id: 'c'.repeat(64), name: 'Laptop', scope: 'private', roles: { stage: false }, memory: { budget: 64 * GiB } },
      { id: '9'.repeat(64), name: '', scope: 'public', roles: { stage: true }, memory: { budget: 512 * GiB } }
    ]
  }

  // What models() lists: one here, one only another of the person's devices
  // has, and one only a stranger's has. A mesh named 'alone' has no second,
  // and one named 'empty' only the stranger's: nothing of its own yet.
  models () {
    const models = [
      { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B', local: true, peers: [] },
      { id: 'e'.repeat(64), name: 'Qwen3 8B', local: false, vision: true, peers: [{ id: 'b'.repeat(64), name: 'Studio', scope: 'private' }] },
      { id: 'f'.repeat(64), name: 'Qwen3 32B', local: false, vision: true, peers: [{ id: '9'.repeat(64), name: '', scope: 'public' }] }
    ]
    if (this.options.name === 'empty') return [models[2]]
    return this.options.name === 'alone' ? [models[0], models[2]] : models
  }

  // The SDK's lookup, by id or name only.
  resolveModel (ref) {
    return this.models().find((m) => m.id === ref || m.name === ref) || null
  }

  plan (request) {
    this.note('plan', request)
    if (request?.model === 'too-far') {
      return { ok: false, reason: 'not-enough-memory', cause: 'stage-latency', bound: 25, reasons: [{ id: 'b'.repeat(64), reason: 'stage-latency' }], need: { total: 40 * GiB } }
    }
    const plan = {
      ok: true,
      model: { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' },
      mode: 'delegate',
      route: { mode: 'delegate', executorName: 'Studio', stages: [] },
      estimate: { tokensPerSecond: 40 },
      need: { total: 2 * GiB, layers: [1, 2, 3] },
      considered: [{ id: 'b'.repeat(64) }]
    }
    if (request?.model === 'from-disk') {
      // The SDK says so on the plan, beside placement and tiers.
      Object.assign(plan, { storage: true, placement: { cpuMoe: 'all', loadMode: 'mmap' }, tiers: { fast: GiB, ram: 0, storage: 30 * GiB } })
    }
    if (request?.model === 'auto') {
      plan.choice = { model: { ...plan.model }, tier: 1, level: 1, reasons: ['short request'] }
      plan.route.choice = plan.choice
    }
    return plan
  }

  async * chat (request, { signal }) {
    this.note('chat', request)
    const text = request.body?.messages?.at(-1)?.content
    if (text === 'short') {
      // The person's Studio is short of memory, then only a stranger's device
      // is busy, and after the SDK's minute the wait ends with why.
      yield { delta: {}, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ id: 'b'.repeat(64), name: 'Studio\u202e', why: 'memory' }, { id: '9'.repeat(64), name: 'Device 999999', why: 'memory' }] } }
      yield { delta: {}, waiting: { reason: 'busy', ahead: 0, devices: [{ id: '9'.repeat(64), name: 'Device 999999' }] } }
      yield { delta: {}, waiting: { reason: 'memory', ahead: 2, devices: [{ id: 'c'.repeat(64), name: 'Laptop' }] } }
      yield { delta: {}, waiting: false }
      throw Object.assign(new Error('Studio is short of memory: close some apps there, or pick a smaller model'), { code: 'ERR_BUSY', why: 'memory' })
    }
    if (text === 'queue') {
      // Two answers ahead of it hold the memory its model needs: it waits,
      // then runs, as the SDK says it.
      yield { delta: {}, waiting: { reason: 'memory', ahead: 1 } }
      yield { delta: {}, waiting: { reason: 'memory', ahead: 0 } }
      yield { delta: {}, waiting: false }
      const route = { mode: 'delegate', executorName: 'This Mac', stages: [], devices: [{ id: 'a'.repeat(64), name: 'This Mac', bytes: 3328599654, self: true }] }
      yield { delta: {}, route }
      yield { delta: { content: 'Hi' } }
      return { finish_reason: 'stop', route }
    }
    // As the SDK's Mesh does: a turn asked as an agent's, and not for the
    // public mesh, is planned on the person's own devices, and its route
    // says so. A chat that says 'unmarked' gets a route that does not.
    const kept = request.agent === true && request.public === false && text !== 'unmarked'
    yield { delta: {}, route: { mode: 'delegate', executorName: 'This Mac', stages: [], ...(kept ? { agent: true, local: true } : {}) } }
    if (text === 'fail') {
      this.engine.emit('instance', { model: 'a'.repeat(64), key: 'local', state: 'failed', error: new Error('out of memory') })
      throw new MeshError('No model to run: download one or connect a device that has one', 'ERR_NO_ROUTE')
    }
    if (text === 'picture') {
      throw new MeshError('No model to run: download one or connect a device that has one', 'ERR_NO_ROUTE', { plan: { ok: false, reason: 'no-model', cause: 'vision', reasons: [] } })
    }
    if (text === 'gone') {
      yield { delta: { content: 'Hi' } }
      throw new MeshError('A device in the pipeline went away', 'ERR_PEER_GONE', { peer: 'b'.repeat(64) })
    }
    if (text === 'recover') {
      yield { delta: { content: 'Hi' } }
      // Studio went away; Laptop carries the answer on from there.
      yield { delta: {}, recovered: { from: 'b'.repeat(64), fromName: 'Studio', to: 'c'.repeat(64), toName: 'Laptop', afterTokens: 1, code: 'ERR_PEER_GONE' } }
      yield { delta: { content: ' there' } }
      return { finish_reason: 'stop', usage: { completion_tokens: 2 }, route: { mode: 'delegate', executorName: 'Laptop', stages: [], recovered: [{ from: 'b'.repeat(64), fromName: 'Studio', to: 'c'.repeat(64), toName: 'Laptop', afterTokens: 1, code: 'ERR_PEER_GONE' }] } }
    }
    if (text === 'wait') {
      yield { delta: { content: 'thinking' } }
      try {
        await stopped(signal)
      } finally {
        this.note('chat stopped', signal.aborted)
      }
    }
    this.engine.emit('instance', { model: 'a'.repeat(64), key: 'local', state: 'ready' })
    yield { delta: { content: 'Hi' } }
    yield { delta: { content: ' there' } }
    return { finish_reason: 'stop', usage: { completion_tokens: 2 } }
  }

  async * complete (request) {
    this.note('complete', request)
    yield { delta: { content: 'once upon' } }
    return { finish_reason: 'length' }
  }
}

class FakeStore extends EventEmitter {
  constructor (note) {
    super()
    this.note = note
  }

  recommended (opts) {
    this.note('recommended', opts)
    return [
      { repo: 'ggml-org/gpt-oss-120b-GGUF', quant: 'MXFP4', bytes: 59 * GiB, need: 60 * GiB },
      { repo: 'ggml-org/Qwen3.6-35B-A3B-GGUF', quant: 'Q4_K_M', bytes: 19 * GiB, need: 21 * GiB },
      { repo: 'ggml-org/Qwen3.8-27B-GGUF', quant: 'Q4_K_M', bytes: 18 * GiB, need: 20 * GiB },
      { repo: 'ggml-org/gemma-4-26B-A4B-it-GGUF', quant: 'Q4_0', bytes: 14 * GiB, need: 16 * GiB },
      { repo: 'ggml-org/gpt-oss-20b-GGUF', quant: 'MXFP4', bytes: 11 * GiB, need: 13 * GiB },
      // The larger file of a model whose smaller one fits a 12 GB GPU.
      { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'F16', bytes: 15 * GiB, need: 16.5 * GiB },
      { repo: 'unsloth/Qwen3-14B-GGUF', quant: 'Q4_K_M', bytes: 9 * GiB, need: 11.5 * GiB },
      { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M', bytes: 5 * GiB, need: 10 * GiB },
      { repo: 'unsloth/Qwen3.5-0.8B-GGUF', quant: 'Q4_0', bytes: 563036064, need: 2 * GiB }
    ].filter((r, i, all) => r.need <= opts.memory && all.findIndex((o) => o.repo === r.repo && o.need <= opts.memory) === i)
  }

  async add (spec) {
    this.note('add', spec)
    this.emit('progress', { ...spec, received: 50, total: 100 })
    await new Promise((resolve) => setImmediate(resolve))
    if (spec.quant === 'missing') throw new MeshError('That file was not found on Hugging Face', 'ERR_HF_NOT_FOUND')
    this.emit('added', { id: 'model-1' })
    return { id: 'model-1', ...spec }
  }

  cancel (repo, quant) {
    this.note('cancel', repo, quant)
    return true
  }

  async remove (id) {
    this.note('remove', id)
    this.emit('removed', { id })
    return true
  }

  async importFile (file) {
    this.note('importFile', file)
    return { id: 'model-2', file }
  }

  // model-1 came from a repo with a vision projector; model-3 from one
  // without; model-2 was a file the person added.
  get (id) {
    if (id === 'model-1') return { id, repo: 'unsloth/Qwen3-VL-8B-GGUF', quant: 'Q4_K_M' }
    if (id === 'model-3') return { id, repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M' }
    if (id === 'model-2') return { id, repo: null, quant: null }
    return null
  }

  async projector (id) {
    this.note('projector', id)
    return id === 'model-1' ? { path: 'mmproj-F16.gguf', bytes: 900 * 1024 * 1024 } : null
  }

  async addProjector (id) {
    this.note('addProjector', id)
    const { repo, quant } = this.get(id)
    this.emit('progress', { repo, quant, received: 450, total: 900 })
    await new Promise((resolve) => setImmediate(resolve))
    this.emit('added', { id })
    return { id }
  }
}

// As the SDK picks a vision projector, and counts its memory.
export function pickProjector (list) {
  const f = Array.isArray(list) ? list.find((x) => x && x.bytes > 0) : null
  return f ? { path: f.path, bytes: f.bytes } : null
}

export function projectorNeed (bytes) {
  return bytes > 0 ? bytes + Math.max(256 * 1024 * 1024, bytes / 2) : 0
}

export async function createNodeMesh ({ dir, storage, log, ...options }) {
  const note = (call, ...args) => appendFileSync(path.join(dir, 'sdk.jsonl'), JSON.stringify({ call, args }) + '\n')
  note('createNodeMesh', options)
  // The keys come from the main process, through the worker.
  const identity = await storage.get('identity')
  if (!identity) await storage.put('identity', { private: 'c'.repeat(64), public: 'd'.repeat(64) })
  if (options.name === 'no engine') throw new MeshError('llama.cpp is not in /nowhere', 'ERR_NO_ENGINE')
  log('info', `fake mesh for ${options.name}`)
  // The SDK's engine and model store log a line with no level.
  log('llama.cpp: fake engine ready')
  // An open mesh keeps the process alive, as the SDK's sockets and llama.cpp
  // processes do, until it is closed.
  const open = setInterval(() => {}, 60_000)
  const engine = new LlamaEngine(options)
  const hf = {
    async search (query, opts) {
      note('search', query, opts)
      return [{ repo: `${query}/model-GGUF`, downloads: 10 }]
    },
    async files (repo) {
      // A repo named for its vision projector has one.
      const extras = { mmproj: repo.includes('-VL-') ? [{ path: 'mmproj-F16.gguf', bytes: 2 * GiB }] : [], mtp: [] }
      return { repo, quants: [{ quant: 'Q4_K_M', bytes: 4 * GiB }, { quant: 'Q8_0', bytes: 14 * GiB }, { quant: 'F16', bytes: 60 * GiB }], extras }
    }
  }
  return {
    mesh: new FakeMesh(options, engine, note),
    engine,
    store: new FakeStore(note),
    hf,
    server: null,
    // As in the SDK, the peer scores are saved on the way out.
    async close () {
      note('close')
      await storage.put('reputation', { peers: {} }).catch((err) => note('reputation not saved', err.message))
      clearInterval(open)
    }
  }
}

// Port 1 stands for a port another program holds, port 2 for one the
// system keeps for itself (as Windows does with ranges of ports).
export async function createHttpServer (mesh, { port, contextLength }) {
  if (port === 1) throw Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:1'), { code: 'EADDRINUSE' })
  if (port === 2) throw Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:2'), { code: 'EACCES' })
  mesh.note('createHttpServer', { port, contextLength })
  return { port, close: async () => mesh.note('closeHttpServer', port) }
}
