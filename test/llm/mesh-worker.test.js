// The AI mesh runs in a worker process of its own (src/llm/mesh-worker.js), so
// a crash in llama.cpp or the mesh never takes the browser down. These tests
// run the real worker, as the main process forks it, on a fake SDK that
// test/llm/fixtures/peer-llm/register.mjs puts in place of
// '@p2plabs/peer-llm/node', and speak its protocol from this side.

import { expect } from 'chai'
import { fork } from 'child_process'
import { chmod, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { sdSupport } from '../../src/llm/image/binaries.js'

const WORKER = fileURLToPath(new URL('../../src/llm/mesh-worker.js', import.meta.url))
const REGISTER = new URL('./fixtures/peer-llm/register.mjs', import.meta.url).href
const FAKE_SD = fileURLToPath(new URL('./image/fake-sd-cli.mjs', import.meta.url))
// SDXS 512 as src/llm/image/catalog.js pins it: a file of its size in its folder.
const SDXS = { sha256: '6cca5bfd11b588cdfb4602018c7e623d24c95fdfdc5ab2d4b9e6978b3186980f', name: 'sdxs.safetensors', bytes: 882587118 }
const GiB = 1024 ** 3
const CODE = 'aimesh1' + 'ybndrfg8ejkmcpqxot1uwisza345h769'.repeat(2).slice(0, 58)
const NOT_AVAILABLE = { error: { message: 'Not available', code: 'ERR_AI_MESH' } }

class Worker {
  constructor (child, dir) {
    this.child = child
    this.dir = dir
    this.inbox = []
    this.waiters = []
    this.output = ''
    this.nextId = 1
    // What the main process keeps sealed for the worker, here in memory.
    this.stored = new Map()
    this.storage = []
    this.storageError = null
    child.stdout.on('data', (data) => { this.output += data })
    child.stderr.on('data', (data) => { this.output += data })
    child.on('message', (msg) => this.onmessage(msg))
    this.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  }

  onmessage (msg) {
    if (msg.type === 'storage-get' || msg.type === 'storage-put') {
      this.storage.push(msg)
      if (this.storageError) return this.child.send({ type: 'storage-reply', id: msg.id, error: this.storageError })
      if (msg.type === 'storage-put') this.stored.set(msg.name, msg.value)
      const value = msg.type === 'storage-put' ? true : (this.stored.get(msg.name) ?? null)
      return this.child.send({ type: 'storage-reply', id: msg.id, value })
    }
    const i = this.waiters.findIndex((waiter) => waiter.match(msg))
    if (i === -1) return this.inbox.push(msg)
    this.waiters.splice(i, 1)[0].resolve(msg)
  }

  // The first message that matches, whether it came already or comes later.
  take (match, what = 'message') {
    const i = this.inbox.findIndex(match)
    if (i !== -1) return Promise.resolve(this.inbox.splice(i, 1)[0])
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve: (msg) => { clearTimeout(timer); resolve(msg) } }
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        reject(new Error(`No ${what} from the worker. Unread: ${JSON.stringify(this.inbox)}. Output: ${this.output.trim() || 'none'}`))
      }, 5000)
      this.waiters.push(waiter)
    })
  }

  send (msg) {
    this.child.send(msg)
  }

  start (config) {
    this.send({ type: 'start', config })
    return this.take((m) => m.type === 'ready' || m.type === 'start-failed', 'ready or start-failed')
  }

  // { value } or { error }, as the main process reads a result.
  async call (method, ...args) {
    const id = this.nextId++
    this.send({ type: 'call', id, method, args })
    const { type, id: _, ...answer } = await this.take((m) => m.type === 'result' && m.id === id, `result of ${method}`)
    return answer
  }

  async chat (request, id = this.nextId++) {
    this.send({ type: 'chat', id, request })
    const chunks = []
    for (;;) {
      const msg = await this.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === id, `answer to chat ${id}`)
      if (msg.type !== 'chunk') return { chunks, last: msg }
      chunks.push({ delta: msg.delta, route: msg.route })
    }
  }

  // What the fake SDK was asked, in order.
  async sdk () {
    const text = await readFile(path.join(this.dir, 'sdk.jsonl'), 'utf8').catch(() => '')
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  }
}

const workers = new Set()

async function startWorker () {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'peersky-mesh-worker-'))
  // As src/llm/mesh.js forks it, plus the hook that brings in the fake SDK.
  const child = fork(WORKER, [], {
    execArgv: ['--import', REGISTER],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    serialization: 'advanced'
  })
  const worker = new Worker(child, dir)
  workers.add(worker)
  return worker
}

// What src/llm/mesh.js workerConfig() sends for the default settings.
function config (dir, more = {}) {
  return {
    dir,
    llamaDir: null,
    name: 'Test Mac',
    app: 'peersky-desktop/1.0.0',
    network: false,
    lanPort: 49801,
    share: { enabled: true, stage: true, memoryLimit: 0 },
    public: { enabled: false, use: false, serve: false, topic: '' },
    scheduler: {
      mode: 'auto',
      contextLength: 8192,
      weights: { lambda: 1, alpha: 0.5, beta: 0.5 },
      constraints: { maxLatencyMs: 250, maxStageLatencyMs: 25, minTrust: 0 }
    },
    contextLength: 8192,
    api: { port: 11435 },
    ...more
  }
}

const say = (content) => ({ kind: 'chat', body: { messages: [{ role: 'user', content }] } })

describe('the AI mesh worker', function () {
  afterEach(async function () {
    for (const worker of workers) {
      if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill('SIGKILL')
      await worker.exited
      await rm(worker.dir, { recursive: true, force: true })
    }
    workers.clear()
  })

  it('starts the mesh with keys the main process keeps, and the local API beside it', async function () {
    const w = await startWorker()
    const ready = await w.start(config(w.dir, { network: true }))
    expect(ready.type).to.equal('ready')
    expect(ready.status).to.deep.include({ id: 'fake-node', name: 'Test Mac', downloads: [] })
    expect(ready.status.local.memory.usable).to.equal(12 * GiB)
    expect(ready.status.api).to.deep.equal({ port: 11435, url: 'http://127.0.0.1:11435', error: null })

    // No keys yet: the SDK made them and handed them to the main process.
    expect(w.storage.map(({ type, name }) => `${type} ${name}`)).to.deep.equal(['storage-get identity', 'storage-put identity'])
    expect(w.stored.get('identity')).to.deep.equal({ private: 'c'.repeat(64), public: 'd'.repeat(64) })

    const { scheduler, share, public: publicMesh } = config(w.dir)
    const asked = await w.sdk()
    // Not the SDK's own local network, which never leaves the address it
    // started on: the one that follows this computer (mesh-lan.js).
    const { lan } = asked[0].args[0]
    expect(lan).to.include({ port: 49801, closeSockets: true })
    expect(asked).to.deep.equal([
      {
        call: 'createNodeMesh',
        args: [{
          name: 'Test Mac',
          app: 'peersky-desktop/1.0.0',
          network: true,
          lan,
          share,
          public: publicMesh,
          scheduler,
          llama: { binDir: null, contextLength: 8192 },
          // Mesh memory is off unless Settings turned it on.
          meshMemory: { share: false },
          // The worker runs the API itself, so it can say when the port is taken.
          http: false
        }]
      },
      { call: 'createHttpServer', args: [{ port: 11435, contextLength: 8192 }] }
    ])
    // The SDK's log lines reach the main process, with or without a level.
    expect(await w.take((m) => m.type === 'log')).to.deep.equal({ type: 'log', level: 'info', message: 'fake mesh for Test Mac' })
    expect(await w.take((m) => m.type === 'log')).to.deep.equal({ type: 'log', level: 'info', message: 'llama.cpp: fake engine ready' })
  })

  it('shares memory only as the main process says, from the main process, and asks for AI Chat', async function () {
    const w = await startWorker()
    expect((await w.start(config(w.dir, { network: true, meshMemory: { share: true } }))).type).to.equal('ready')
    const [created] = await w.sdk()
    expect(created.args[0].meshMemory).to.deep.equal({ share: true })
    // Turned off in Settings: the mesh hears only that.
    await w.call('configure', { name: 'Test Mac', meshMemory: { share: false, search: 'not a function' } })
    const configured = (await w.sdk()).filter((entry) => entry.call === 'configure')
    expect(configured.at(-1).args[0].meshMemory).to.deep.equal({ share: false })

    // AI Chat asks the other devices, with the question cut short and a short wait.
    const asked = await w.call('askMemory', { query: 'x'.repeat(900) })
    expect(asked.value.items[0]).to.deep.include({ text: 'Wrote the release checklist', device: { id: 'b'.repeat(64), name: 'Studio' } })
    const ask = (await w.sdk()).find((entry) => entry.call === 'askMemory')
    expect(ask.args[0]).to.have.length(500)
    expect(ask.args[1]).to.deep.equal({ limit: 8, timeout: 2500 })

    // Another device's question goes to the main process, which reads llm.json.
    const loop = w.call('askMemory', { query: 'loopback' })
    const search = await w.take((m) => m.type === 'memory-search', 'memory-search')
    expect(search).to.deep.include({ query: 'p2pmd', limit: 8, from: 'Phone' })
    w.send({ type: 'memory-reply', id: search.id, value: [{ text: 'From llm.json', role: 'user', app: 'p2pmd' }] })
    expect((await loop).value.items).to.deep.equal([{ text: 'From llm.json', role: 'user', app: 'p2pmd' }])
  })

  it('reads keys that are there instead of making new ones', async function () {
    const w = await startWorker()
    w.stored.set('identity', { private: 'e'.repeat(64), public: 'f'.repeat(64) })
    expect((await w.start(config(w.dir))).type).to.equal('ready')
    expect(w.storage.map(({ type, name }) => `${type} ${name}`)).to.deep.equal(['storage-get identity'])
  })

  it('says why it could not start, and exits', async function () {
    const locked = await startWorker()
    locked.storageError = "identity.json is locked with this computer's safe storage and could not be opened"
    expect(await locked.start(config(locked.dir))).to.deep.equal({
      type: 'start-failed',
      error: { message: locked.storageError, code: 'ERR_AI_MESH' }
    })
    expect((await locked.exited).code).to.equal(1)

    const noEngine = await startWorker()
    expect(await noEngine.start(config(noEngine.dir, { name: 'no engine' }))).to.deep.equal({
      type: 'start-failed',
      error: { message: 'llama.cpp is not in /nowhere', code: 'ERR_NO_ENGINE' }
    })
    expect((await noEngine.exited).code).to.equal(1)
  })

  it('answers only the calls it knows, and none before it has started', async function () {
    const w = await startWorker()
    expect(await w.call('status')).to.deep.equal(NOT_AVAILABLE)
    const early = await w.chat(say('hello'), 40)
    expect(early).to.deep.equal({ chunks: [], last: { type: 'fail', id: 40, error: { message: 'AI is starting', code: 'ERR_AI_MESH' } } })

    await w.start(config(w.dir))
    for (const method of ['close', 'chat', 'complete', 'joinSecret', 'resolveModel', 'meshes', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '', null]) {
      expect(await w.call(method, 'x'), String(method)).to.deep.equal(NOT_AVAILABLE)
    }
    expect((await w.sdk()).map((entry) => entry.call)).to.deep.equal(['createNodeMesh', 'createHttpServer'])
  })

  it('passes the mesh calls to the SDK, and its errors back with their codes', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))

    expect(await w.call('create', 'Studio')).to.deep.equal({ value: { id: 'mesh-1', name: 'Studio', code: CODE } })
    expect(await w.take((m) => m.type === 'event')).to.deep.equal({ type: 'event', name: 'update' })
    expect(await w.call('join', CODE)).to.deep.equal({ value: { id: 'mesh-2', name: '' } })
    expect(await w.call('join', 'hello')).to.deep.equal({ error: { message: 'This is not an AI mesh code', code: 'ERR_BAD_CODE' } })
    expect(await w.call('invite', 'mesh-1')).to.deep.equal({ value: { code: CODE } })
    expect(await w.call('invite', 'mesh-9')).to.deep.equal({ error: { message: 'No such mesh', code: 'ERR_NO_MESH' } })
    expect(await w.call('leave', 'mesh-1')).to.deep.equal({ value: undefined })
    // Names are this computer's own; a left mesh comes back, or goes for good.
    expect(await w.call('rename', 'mesh-1', 'Home')).to.deep.equal({ value: { id: 'mesh-1', name: 'Home' } })
    expect(await w.call('rename', 'mesh-9', 'Home')).to.deep.equal({ error: { message: 'No such mesh', code: 'ERR_NO_MESH' } })
    expect(await w.call('rejoin', 'mesh-1')).to.deep.equal({ value: { id: 'mesh-1', name: 'Home' } })
    expect(await w.call('forget', 'mesh-1')).to.deep.equal({ value: true })
    expect(await w.call('setPublic', { enabled: true, use: true, serve: false, topic: '' })).to.deep.equal({ value: undefined })
    expect(await w.call('setNetwork', 1)).to.deep.equal({ value: true })

    // Only what Settings shows of a plan crosses over.
    expect(await w.call('plan', { model: 'qwen3.5-0.8b' })).to.deep.equal({
      value: {
        ok: true,
        reason: null,
        cause: null,
        bound: null,
        model: { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' },
        vision: false,
        mode: 'delegate',
        route: { mode: 'delegate', executorName: 'Studio', stages: [] },
        estimate: { tokensPerSecond: 40 },
        need: { total: 2 * GiB }
      }
    })
    // A refusal says why, without the devices' keys.
    expect(await w.call('plan', { model: 'too-far' })).to.deep.equal({
      value: { ok: false, reason: 'not-enough-memory', cause: 'stage-latency', bound: 25, model: null, vision: false, mode: null, route: null, estimate: null, need: { total: 40 * GiB } }
    })

    expect(await w.call('searchModels', 'qwen')).to.deep.equal({ value: [{ repo: 'qwen/model-GGUF', downloads: 10 }] })
    // How well each runs here, with 12 GB to give a model: tight, ok, good.
    expect((await w.call('recommended')).value.map((r) => [r.repo, r.fit])).to.deep.equal([
      ['unsloth/Qwen3-14B-GGUF', 'tight'],
      ['unsloth/Qwen3-8B-GGUF', 'ok'],
      ['unsloth/Qwen3.5-0.8B-GGUF', 'good']
    ])
    expect(await w.call('cancelDownload', { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M' })).to.deep.equal({ value: true })
    expect(await w.call('removeModel', 'model-1')).to.deep.equal({ value: true })
    expect(await w.call('importModel', '/models/mine.gguf')).to.deep.equal({ value: { id: 'model-2', file: '/models/mine.gguf' } })

    const calls = await w.sdk()
    expect(calls).to.deep.include({ call: 'search', args: ['qwen', { limit: 20 }] })
    // Recommended for the memory llama.cpp can use here.
    expect(calls).to.deep.include({ call: 'recommended', args: [{ memory: 12 * GiB }] })
    expect(calls).to.deep.include({ call: 'cancel', args: ['unsloth/Qwen3-8B-GGUF', 'Q4_K_M'] })
    expect(calls).to.deep.include({ call: 'leave', args: ['mesh-1'] })
    expect(calls).to.deep.include({ call: 'setNetwork', args: [true] })
  })

  it('says where Automatic would run and whether it may pick a model on another device, and when a plan reads from disk', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const model = { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' }
    const choice = { model, tier: 1, level: 1, reasons: ['short request'] }
    expect(await w.call('plan', { model: 'auto' })).to.deep.equal({
      value: {
        ok: true,
        reason: null,
        cause: null,
        bound: null,
        model,
        mode: 'delegate',
        route: { mode: 'delegate', executorName: 'Studio', stages: [], choice },
        estimate: { tokensPerSecond: 40 },
        need: { total: 2 * GiB },
        // Qwen3 8B is on Studio: a harder question may go there, and a
        // picture too, since it reads them.
        vision: true,
        elsewhere: true
      }
    })
    // A plan for one model says nothing of the others.
    expect(await w.call('plan', { model: 'qwen3.5-0.8b' })).to.not.have.nested.property('value.elsewhere')

    const disk = (await w.call('plan', { model: 'from-disk' })).value
    expect(disk.route).to.deep.equal({ mode: 'delegate', executorName: 'Studio', stages: [], storage: true })
    // The flags and the bytes in each tier stay with the mesh.
    expect(disk).to.not.have.any.keys('placement', 'tiers', 'storage')

    // Only this computer's model, and one a stranger has, which Automatic
    // takes only when none of the person's own can run a question.
    const alone = await startWorker()
    await alone.start(config(alone.dir, { name: 'alone' }))
    expect((await alone.call('plan', { model: 'auto' })).value.elsewhere).to.equal(false)
    // A stranger's model that reads pictures does not count.
    expect((await alone.call('plan', { model: 'auto' })).value.vision).to.equal(false)
    // One model: whether it reads them.
    expect((await w.call('plan', { model: 'qwen3.5-0.8b' })).value.vision).to.equal(false)
  })

  it('lists the models a chat may pick, with where they are and no device keys', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    expect(await w.call('models')).to.deep.equal({
      value: [
        { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B', alias: '', quant: '', bytes: 0, local: true, vision: false, peers: [] },
        { id: 'e'.repeat(64), name: 'Qwen3 8B', alias: '', quant: '', bytes: 0, local: false, vision: true, peers: [{ name: 'Studio', scope: 'private' }] },
        { id: 'f'.repeat(64), name: 'Qwen3 32B', alias: '', quant: '', bytes: 0, local: false, vision: true, peers: [{ name: '', scope: 'public' }] }
      ]
    })
  })

  it('says when an agent has no model at all yet, in no mesh and none here, and not once in a mesh', async function () {
    const w = await startWorker()
    await w.start(config(w.dir, { name: 'empty' }))
    const agent = { name: 'Reading list', model: { kind: 'auto' } }
    // A stranger's model is not the person's own.
    expect(await w.call('agentModel', agent)).to.deep.equal({ value: { ok: false, reason: 'no-model', none: true } })
    expect(await w.call('agentModel', { ...agent, model: { kind: 'device' } })).to.deep.equal({ value: { ok: false, reason: 'no-model', none: true } })
    // In a mesh, none of whose models can run it: said as before.
    await w.call('create', 'Home')
    expect(await w.call('agentModel', agent)).to.deep.equal({ value: { ok: false, reason: 'no-model' } })
    // A model of its own here is picked as ever.
    const own = await startWorker()
    await own.start(config(own.dir))
    expect((await own.call('agentModel', agent)).value).to.include({ ok: true })
  })

  it('says how well each quantization runs here, or that it needs the mesh, or neither', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const { value } = await w.call('modelFiles', 'unsloth/Qwen3-30B-GGUF')
    // 8 GB here and 16 GB lent by the one other device that runs splits; the
    // device that does not, and the public one, do not count.
    expect(value.quants.map((q) => [q.quant, q.fit])).to.deep.equal([
      ['Q4_K_M', 'good'],
      ['Q8_0', 'mesh'],
      ['F16', 'too-big']
    ])
    expect(value.projector).to.equal(null)
    // A model that reads pictures brings its 2 GB projector along, and the
    // memory it needs counts: the 4 GB one is no longer an easy fit.
    const seeing = (await w.call('modelFiles', 'unsloth/Qwen3-VL-30B-GGUF')).value
    expect(seeing.projector).to.deep.equal({ bytes: 2 * GiB })
    expect(seeing.quants.map((q) => [q.quant, q.fit])).to.deep.equal([
      ['Q4_K_M', 'ok'],
      ['Q8_0', 'mesh'],
      ['F16', 'too-big']
    ])
  })

  it('says a model larger than a separate GPU runs here partly in RAM, when the RAM beside it holds the rest', async function () {
    const w = await startWorker()
    await w.start(config(w.dir, { name: 'Gaming PC' }))
    const { value } = await w.call('modelFiles', 'unsloth/Qwen3-30B-GGUF')
    // 12 GB on the GPU and 20 GB of RAM: the 14 GB one runs here, the 60 GB
    // one fits neither here nor in the mesh.
    expect(value.quants.map((q) => [q.quant, q.fit])).to.deep.equal([
      ['Q4_K_M', 'good'],
      ['Q8_0', 'ram'],
      ['F16', 'too-big']
    ])
  })

  // Only the GPU's memory was counted, so a gaming PC was offered nothing
  // larger than its GPU.
  it('recommends a few models that run partly in RAM beside a separate GPU, and keeps the ones that fit it', async function () {
    const w = await startWorker()
    await w.start(config(w.dir, { name: 'Gaming PC' }))
    // 12 GB on the GPU and 20 GB of RAM. The 21 GB one would run too, but
    // needs the most RAM; an 8B stays the file that fits the GPU.
    expect((await w.call('recommended')).value.map((r) => [r.repo, r.quant, r.fit])).to.deep.equal([
      ['ggml-org/Qwen3.8-27B-GGUF', 'Q4_K_M', 'ram'],
      ['ggml-org/gemma-4-26B-A4B-it-GGUF', 'Q4_0', 'ram'],
      ['ggml-org/gpt-oss-20b-GGUF', 'MXFP4', 'ram'],
      ['unsloth/Qwen3-14B-GGUF', 'Q4_K_M', 'tight'],
      ['unsloth/Qwen3-8B-GGUF', 'Q4_K_M', 'ok'],
      ['unsloth/Qwen3.5-0.8B-GGUF', 'Q4_0', 'good']
    ])
    // Without a separate GPU there is one pool of memory, counted once.
    const mac = await startWorker()
    await mac.start(config(mac.dir))
    expect((await mac.call('recommended')).value.every((r) => r.fit !== 'ram')).to.equal(true)
  })

  it('offers a model here the file that lets it read pictures, once, and downloads only that', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    expect(await w.call('projector', 'model-1')).to.deep.equal({ value: { bytes: 900 * 1024 * 1024, repo: 'unsloth/Qwen3-VL-8B-GGUF', quant: 'Q4_K_M' } })
    expect(await w.call('projector', 'model-3')).to.deep.equal({ value: null })
    expect(await w.call('projector', 'model-2')).to.deep.equal({ value: null })
    expect(await w.call('projector', 'nothing')).to.deep.equal({ value: null })
    // Its download is the model's, by repo and quantization, as Settings
    // lists downloads.
    const spec = { repo: 'unsloth/Qwen3-VL-8B-GGUF', quant: 'Q4_K_M' }
    expect(await w.call('addProjector', 'model-1')).to.deep.equal({ value: { started: true, ...spec } })
    const download = (m) => m.type === 'event' && m.name === 'download'
    expect(await w.take(download)).to.deep.equal({ type: 'event', name: 'download', data: { ...spec, received: 450, total: 900 } })
    expect(await w.take(download)).to.deep.equal({ type: 'event', name: 'download', data: { ...spec, done: true, id: 'model-1' } })
    const failed = await w.call('addProjector', 'model-2')
    expect(failed.error.message).to.equal('This model has no vision projector to add')
    const calls = await w.sdk()
    expect(calls.filter((c) => c.call === 'addProjector')).to.deep.equal([{ call: 'addProjector', args: ['model-1'] }])
  })

  it('downloads in the background and reports progress, the end and failures as events', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const spec = { repo: 'unsloth/Qwen3.5-0.8B-GGUF', quant: 'Q4_0' }
    expect(await w.call('download', spec)).to.deep.equal({ value: { started: true } })
    const download = (m) => m.type === 'event' && m.name === 'download'
    expect(await w.take(download)).to.deep.equal({ type: 'event', name: 'download', data: { ...spec, received: 50, total: 100 } })
    expect(await w.take(download)).to.deep.equal({ type: 'event', name: 'download', data: { ...spec, done: true, id: 'model-1' } })

    expect(await w.call('download', { repo: spec.repo, quant: 'missing' })).to.deep.equal({ value: { started: true } })
    await w.take(download)
    expect(await w.take(download)).to.deep.equal({
      type: 'event',
      name: 'download',
      data: { repo: spec.repo, quant: 'missing', error: { message: 'That file was not found on Hugging Face', code: 'ERR_HF_NOT_FOUND' } }
    })
  })

  it('streams a chat as chunks, the first with its route, and ends with the result', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const request = { kind: 'chat', model: 'qwen3.5-0.8b', body: { messages: [{ role: 'user', content: 'hello' }], max_tokens: 64 } }
    expect(await w.chat(request, 3)).to.deep.equal({
      chunks: [
        { delta: {}, route: { mode: 'delegate', executorName: 'This Mac', stages: [] } },
        { delta: { content: 'Hi' }, route: null },
        { delta: { content: ' there' }, route: null }
      ],
      last: { type: 'end', id: 3, final: { finish_reason: 'stop', usage: { completion_tokens: 2 } } }
    })
    expect(await w.sdk()).to.deep.include({ call: 'chat', args: [request] })
    expect(await w.take((m) => m.type === 'event' && m.name === 'engine')).to.deep.equal({
      type: 'event',
      name: 'engine',
      data: { model: 'a'.repeat(64), state: 'ready', error: null }
    })

    const completion = { kind: 'completion', model: 'qwen3.5-0.8b', body: { prompt: 'Once' } }
    expect(await w.chat(completion, 4)).to.deep.equal({
      chunks: [{ delta: { content: 'once upon' }, route: null }],
      last: { type: 'end', id: 4, final: { finish_reason: 'length' } }
    })
    expect(await w.sdk()).to.deep.include({ call: 'complete', args: [completion] })
  })

  it('passes on that another device carried a chat on, as a chunk with an empty delta', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'chat', id: 11, request: { ...say('recover'), model: 'auto' } })
    const sent = []
    for (;;) {
      const msg = await w.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === 11, 'the answer')
      sent.push(msg)
      if (msg.type !== 'chunk') break
    }
    const recovered = { from: 'b'.repeat(64), fromName: 'Studio', to: 'c'.repeat(64), toName: 'Laptop', afterTokens: 1, code: 'ERR_PEER_GONE' }
    expect(sent).to.deep.equal([
      { type: 'chunk', id: 11, delta: {}, route: { mode: 'delegate', executorName: 'This Mac', stages: [] } },
      { type: 'chunk', id: 11, delta: { content: 'Hi' }, route: null },
      { type: 'chunk', id: 11, delta: {}, route: null, recovered },
      { type: 'chunk', id: 11, delta: { content: ' there' }, route: null },
      {
        type: 'end',
        id: 11,
        final: { finish_reason: 'stop', usage: { completion_tokens: 2 }, route: { mode: 'delegate', executorName: 'Laptop', stages: [], recovered: [recovered] } }
      }
    ])
  })

  it('says when the device running an answer left and this computer has its model, so nobody is told to get it here', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const gone = { message: 'A device in the pipeline went away', code: 'ERR_PEER_GONE' }
    // Its model is here (models() lists it with local: true), or with
    // Automatic, before it picked one, a model is.
    expect((await w.chat({ ...say('gone'), model: 'a'.repeat(64) }, 31)).last).to.deep.equal({ type: 'fail', id: 31, error: { ...gone, here: true } })
    expect((await w.chat({ ...say('gone'), model: 'auto' }, 33)).last).to.deep.equal({ type: 'fail', id: 33, error: { ...gone, here: true } })
    // Only another device has it, or the chat named one it does not know.
    expect((await w.chat({ ...say('gone'), model: 'e'.repeat(64) }, 32)).last).to.deep.equal({ type: 'fail', id: 32, error: gone })
    expect((await w.chat({ ...say('gone'), model: 'nowhere' }, 35)).last).to.deep.equal({ type: 'fail', id: 35, error: gone })
    // Any other failure says nothing of it.
    expect((await w.chat({ ...say('fail'), model: 'a'.repeat(64) }, 34)).last.error).to.not.have.property('here')
  })

  it('asks another of the person\'s devices for a picture: where, progress, then the PNG', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'image', id: 21, request: { prompt: 'a red fox', width: 1, height: 1 } })
    const sent = []
    for (;;) {
      const msg = await w.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === 21, 'the picture')
      sent.push(msg)
      if (msg.type !== 'chunk') break
    }
    const route = { mode: 'image', executor: 'b'.repeat(64), executorName: 'Studio', local: false }
    expect(sent.slice(0, 2)).to.deep.equal([
      { type: 'chunk', id: 21, route },
      { type: 'chunk', id: 21, progress: { phase: 'steps', step: 1, steps: 1 } }
    ])
    const end = sent[2]
    expect(end.type).to.equal('end')
    expect(end.final.png).to.be.instanceOf(Uint8Array)
    expect(Buffer.from(end.final.png).subarray(1, 4).toString()).to.equal('PNG')
    expect(end.final).to.include({ mime: 'image/png', width: 1, height: 1, model: 'sdxs-512' })
    expect((await w.sdk()).find((e) => e.call === 'image').args[0]).to.deep.equal({ prompt: 'a red fox', width: 1, height: 1 })

    // None of the person's devices can make it: why, as the SDK says.
    w.send({ type: 'image', id: 22, request: { prompt: 'nobody' } })
    const fail = await w.take((m) => m.type === 'fail' && m.id === 22, 'the refusal')
    expect(fail.error).to.deep.equal({ message: 'None of your devices can make pictures', code: 'ERR_NO_ROUTE', cause: 'no-images' })
  })

  it('has the main process make the pictures for the person\'s other devices, with the one picture engine, and stops them there', async function () {
    if (process.platform === 'win32') this.skip()
    // A computer PeerSky makes no pictures on (a Mac before macOS 26, as CI's
    // macOS 15) lists none of its own.
    if (!sdSupport().ok) this.skip()
    const w = await startWorker()
    // stable-diffusion.cpp's sd-cli, as a stand-in, and SDXS 512 as a file of
    // its size (sparse: nothing is written).
    const sd = path.join(w.dir, 'sd')
    await mkdir(sd, { recursive: true })
    await writeFile(path.join(sd, 'sd-cli'), `#!/bin/sh\nexec '${process.execPath}' '${FAKE_SD}' "$@"\n`)
    await chmod(path.join(sd, 'sd-cli'), 0o755)
    const images = path.join(w.dir, 'images')
    await mkdir(path.join(images, SDXS.sha256), { recursive: true })
    const file = await open(path.join(images, SDXS.sha256, SDXS.name), 'w')
    await file.truncate(SDXS.bytes)
    await file.close()
    const ready = await w.start(config(w.dir, { images: { dir: images, sdDirs: [path.join(w.dir, 'no-sd'), sd], model: null } }))
    expect(ready.type).to.equal('ready')
    const models = await w.call('imageModels')
    expect(models.value[0]).to.deep.equal({ id: 'sdxs-512', name: 'SDXS 512', local: true, peers: [] })

    // The worker makes no picture itself: it asks the main process, which
    // answers here as src/llm/mesh.js does.
    w.send({ type: 'image', id: 23, request: { prompt: 'a fox in snow', width: 320, height: 256 } })
    const run = await w.take((m) => m.type === 'image-run', 'the picture to be asked of the main process')
    expect(JSON.parse(JSON.stringify(run.body))).to.deep.equal({ prompt: 'a fox in snow', width: 320, height: 256, model: 'sdxs-512' })
    w.send({ type: 'image-progress', id: run.id, progress: { phase: 'start', seed: 7, width: 320, height: 256, steps: 1 } })
    w.send({ type: 'image-progress', id: run.id, progress: { phase: 'steps', step: 1, steps: 1 } })
    const png = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
    png.writeUInt32BE(13, 8)
    png.write('IHDR', 12, 'latin1')
    png.writeUInt32BE(320, 16)
    png.writeUInt32BE(256, 20)
    w.send({ type: 'image-done', id: run.id, png: new Uint8Array(png), model: 'sdxs-512' })
    const sent = []
    for (;;) {
      const msg = await w.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === 23, 'the picture')
      sent.push(msg)
      if (msg.type !== 'chunk') break
    }
    const end = sent.at(-1)
    expect(end.type, JSON.stringify(end.error)).to.equal('end')
    expect(Buffer.from(end.final.png)).to.deep.equal(png)
    expect(end.final.model).to.equal('sdxs-512')
    expect(sent.filter((m) => m.progress).map((m) => m.progress.phase)).to.deep.equal(['start', 'steps'])

    // A stop here goes to the main process, which stops sd-cli.
    w.send({ type: 'image', id: 24, request: { prompt: 'a slow fox' } })
    const second = await w.take((m) => m.type === 'image-run' && m.id !== run.id, 'the second picture')
    w.send({ type: 'cancel', id: 24 })
    const stop = await w.take((m) => m.type === 'image-stop', 'the stop')
    expect(stop.id).to.equal(second.id)
    const failed = await w.take((m) => m.type === 'fail' && m.id === 24, 'the stopped picture')
    expect(failed.error.code).to.equal('ERR_ABORTED')

    // What the main process could not make, the worker hears why.
    w.send({ type: 'image', id: 25, request: { prompt: 'a huge fox' } })
    const third = await w.take((m) => m.type === 'image-run' && m.id > second.id, 'the third picture')
    w.send({ type: 'image-failed', id: third.id, error: { message: 'Not enough memory to make this picture.', code: 'ERR_MEMORY' } })
    const why = await w.take((m) => m.type === 'fail' && m.id === 25, 'the failure')
    expect(why.error).to.include({ code: 'ERR_MEMORY', message: 'Not enough memory to make this picture.' })
  })

  it('passes on that a chat waits for room, and the devices that run it with their memory', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'chat', id: 13, request: say('queue') })
    const sent = []
    for (;;) {
      const msg = await w.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === 13, 'the answer')
      sent.push(msg)
      if (msg.type !== 'chunk') break
    }
    const route = { mode: 'delegate', executorName: 'This Mac', stages: [], devices: [{ id: 'a'.repeat(64), name: 'This Mac', bytes: 3328599654, self: true }] }
    expect(sent).to.deep.equal([
      { type: 'chunk', id: 13, delta: {}, route: null, waiting: { reason: 'memory', ahead: 1 } },
      { type: 'chunk', id: 13, delta: {}, route: null, waiting: { reason: 'memory', ahead: 0 } },
      { type: 'chunk', id: 13, delta: {}, route: null, waiting: false },
      { type: 'chunk', id: 13, delta: {}, route },
      { type: 'chunk', id: 13, delta: { content: 'Hi' }, route: null },
      { type: 'end', id: 13, final: { finish_reason: 'stop', route } }
    ])
  })

  it('passes on which of the person\'s devices a chat waits on and why, by name only, and never a stranger\'s', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'chat', id: 14, request: say('short') })
    const sent = []
    for (;;) {
      const msg = await w.take((m) => ['chunk', 'end', 'fail'].includes(m.type) && m.id === 14, 'the answer')
      sent.push(msg)
      if (msg.type !== 'chunk') break
    }
    expect(sent.slice(0, 4)).to.deep.equal([
      { type: 'chunk', id: 14, delta: {}, route: null, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }] } },
      { type: 'chunk', id: 14, delta: {}, route: null, waiting: { reason: 'busy', ahead: 0 } },
      { type: 'chunk', id: 14, delta: {}, route: null, waiting: { reason: 'memory', ahead: 2, devices: [{ name: 'Laptop' }] } },
      { type: 'chunk', id: 14, delta: {}, route: null, waiting: false }
    ])
    // The SDK's own words when the minute is up.
    expect(sent[4]).to.deep.equal({ type: 'fail', id: 14, error: { message: 'Studio is short of memory: close some apps there, or pick a smaller model', code: 'ERR_BUSY', why: 'memory' } })
  })

  it('says why no model could take a chat, when the mesh says more than its message', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const { last } = await w.chat({ ...say('picture'), model: 'auto' }, 12)
    expect(last).to.deep.equal({
      type: 'fail',
      id: 12,
      error: { message: 'No model to run: download one or connect a device that has one', code: 'ERR_NO_ROUTE', cause: 'vision' }
    })
  })

  it('fails a chat with the message and code the SDK gave', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const { chunks, last } = await w.chat(say('fail'), 5)
    expect(chunks).to.have.length(1)
    expect(last).to.deep.equal({
      type: 'fail',
      id: 5,
      error: { message: 'No model to run: download one or connect a device that has one', code: 'ERR_NO_ROUTE' }
    })
    expect(await w.take((m) => m.type === 'event' && m.name === 'engine')).to.deep.equal({
      type: 'event',
      name: 'engine',
      data: { model: 'a'.repeat(64), state: 'failed', error: 'out of memory' }
    })
  })

  it('stops a chat the main process cancels, and runs others beside it', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'chat', id: 7, request: say('wait') })
    await w.take((m) => m.type === 'chunk' && m.id === 7 && m.delta.content === 'thinking', 'the first words')

    const other = await w.chat(say('hello'), 8)
    expect(other.last.type).to.equal('end')

    w.send({ type: 'cancel', id: 7 })
    expect(await w.take((m) => m.id === 7 && m.type !== 'chunk')).to.deep.equal({
      type: 'fail',
      id: 7,
      error: { message: 'Stopped', code: 'ERR_ABORTED' }
    })
    expect(await w.sdk()).to.deep.include({ call: 'chat stopped', args: [true] })

    // A cancel for a chat that is over, or never was, changes nothing.
    w.send({ type: 'cancel', id: 7 })
    w.send({ type: 'cancel', id: 999 })
    expect((await w.call('status')).value.id).to.equal('fake-node')
  })

  it('reports when the system keeps the local API port for itself', async function () {
    const w = await startWorker()
    const ready = await w.start(config(w.dir, { api: { port: 2 } }))
    expect(ready.status.api).to.deep.equal({ port: 2, url: null, error: 'port-not-allowed' })
    expect((await w.take((m) => m.type === 'log' && m.level === 'warn')).message).to.contain('EACCES')
  })

  it('reports when the local API port is taken, and moves the API when its settings change', async function () {
    const w = await startWorker()
    const ready = await w.start(config(w.dir, { api: { port: 1 } }))
    expect(ready.status.api).to.deep.equal({ port: 1, url: null, error: 'port-in-use' })
    expect((await w.take((m) => m.type === 'log' && m.level === 'warn')).message).to.contain('EADDRINUSE')

    expect(await w.call('configure', { api: { port: 11436 }, contextLength: 4096 })).to.deep.equal({ value: true })
    expect((await w.call('status')).value.api).to.deep.equal({ port: 11436, url: 'http://127.0.0.1:11436', error: null })
    // The same API settings again leave it running as it is.
    await w.call('configure', { api: { port: 11436 }, contextLength: 4096 })
    await w.call('configure', { api: false })
    expect((await w.call('status')).value.api).to.equal(null)

    const share = { enabled: false, stage: true, memoryLimit: 16 * GiB }
    await w.call('configure', { name: 'Studio', share })

    const calls = await w.sdk()
    expect(calls.filter((entry) => entry.call.endsWith('HttpServer'))).to.deep.equal([
      { call: 'createHttpServer', args: [{ port: 11436, contextLength: 4096 }] },
      { call: 'closeHttpServer', args: [11436] }
    ])
    // The mesh hears only about changes that are its own.
    expect(calls.filter((entry) => entry.call === 'configure')).to.deep.equal([
      { call: 'configure', args: [{ name: 'Studio', share }] }
    ])
  })

  it('stops its chats, closes the mesh and exits when told to stop', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    w.send({ type: 'chat', id: 9, request: say('wait') })
    await w.take((m) => m.type === 'chunk' && m.id === 9 && m.delta.content === 'thinking', 'the first words')
    w.send({ type: 'stop' })
    expect((await w.exited).code).to.equal(0)
    const calls = await w.sdk()
    expect(calls).to.deep.include({ call: 'chat stopped', args: [true] })
    expect(calls.map((entry) => entry.call)).to.include.members(['closeHttpServer', 'close'])
    // The peer scores went to the main process to be kept.
    expect(w.stored.get('reputation')).to.deep.equal({ peers: {} })
  })

  it('closes the mesh and exits at once when the browser goes away', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    const started = Date.now()
    // What a crash or a kill of the main process looks like from the worker.
    w.child.disconnect()
    expect((await w.exited).code).to.equal(0)
    // Nobody is left to keep the peer scores; waiting for an answer would
    // hold llama.cpp's memory until the worker's own 4 s deadline.
    expect(Date.now() - started).to.be.below(3000)
    const calls = (await w.sdk()).map((entry) => entry.call)
    expect(calls).to.include.members(['closeHttpServer', 'close', 'reputation not saved'])
  })

  it('exits with code 1 after an exception nothing caught, and says what it was', async function () {
    const w = await startWorker()
    await w.start(config(w.dir))
    expect(await w.call('invite', 'crash')).to.deep.equal({ value: { code: CODE } })
    const crash = await w.take((m) => m.type === 'log' && m.level === 'error', 'the crash')
    expect(crash.message).to.contain('fake crash')
    expect((await w.exited).code).to.equal(1)
    // It still closed the mesh on the way out.
    expect(w.stored.get('reputation')).to.deep.equal({ peers: {} })
  })
})
