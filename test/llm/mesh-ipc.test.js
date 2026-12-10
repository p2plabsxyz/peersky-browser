// src/llm/mesh.js runs the AI mesh from the main process: it forks the worker
// that runs it, keeps the worker's keys sealed, answers the Settings page and
// streams chats. Here the worker is a fake ChildProcess that speaks its side
// of the protocol, and Electron is a fake as well.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import { existsSync } from 'fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import esmock from 'esmock'
import sinon from 'sinon'
import { setSealerForTests } from '../../src/backup/sealed-file.js'
import { AI_MESH_DEFAULTS, meshMemoryOn } from '../../src/llm/mesh-settings.js'

const GiB = 1024 ** 3
const CODE = 'aimesh1' + 'ybndrfg8ejkmcpqxot1uwisza345h769'.repeat(2).slice(0, 58)
const STOPPED = 'AI stopped. It starts again on the next request.'
const CHANNELS = [
  'ai-mesh-status', 'ai-mesh-create', 'ai-mesh-join', 'ai-mesh-invite', 'ai-mesh-leave', 'ai-mesh-read-code',
  'ai-mesh-rename', 'ai-mesh-rejoin', 'ai-mesh-forget', 'ai-mesh-mark', 'ai-mesh-forget-device',
  'ai-mesh-models-search', 'ai-mesh-models-files', 'ai-mesh-models-recommended', 'ai-mesh-models-download',
  'ai-mesh-models-cancel', 'ai-mesh-models-remove', 'ai-mesh-models-import', 'ai-mesh-plan',
  'ai-mesh-models-projector', 'ai-mesh-models-add-projector', 'ai-mesh-models-unfinished', 'ai-mesh-models-discard'
]

const from = (url) => ({ senderFrame: url === null ? null : { url }, sender: {} })
const SETTINGS = from('peersky://settings/llm')
const messages = [{ role: 'user', content: 'hi' }]

// A worker as src/llm/mesh.js sees it. It answers 'start' with 'ready' and each
// call from `answers` (a value, a function of the args, an Error, or 'hang'),
// and the test can say anything else with say().
class FakeWorker extends EventEmitter {
  constructor (answers) {
    super()
    this.answers = answers
    this.sent = []
    this.signals = []
    this.exitCode = null
    this.stdout = new EventEmitter()
    this.stderr = new EventEmitter()
  }

  send (msg) {
    msg = structuredClone(msg)
    this.sent.push(msg)
    setImmediate(() => this.answer(msg))
    return true
  }

  answer (msg) {
    const { answers } = this
    if (msg.type === 'start') {
      if (answers.start === 'hang') return
      if (answers.start) return this.say({ type: 'start-failed', error: answers.start })
      return this.say({ type: 'ready', status: { id: 'node-1' } })
    }
    if (msg.type === 'call') {
      const answer = answers[msg.method]
      if (answer === 'hang') return
      if (answer instanceof Error) return this.say({ type: 'result', id: msg.id, error: { message: answer.message, code: answer.code } })
      return this.say({ type: 'result', id: msg.id, value: typeof answer === 'function' ? answer(...msg.args) : answer })
    }
    if (msg.type === 'stop' && !answers.ignoreStop) this.exit(0)
  }

  say (msg) {
    if (this.exitCode === null) this.emit('message', structuredClone(msg))
  }

  exit (code, signal = null) {
    if (this.exitCode !== null) return
    this.exitCode = code ?? signal
    this.emit('exit', code, signal)
  }

  kill (signal = 'SIGTERM') {
    this.signals.push(signal)
    setImmediate(() => this.exit(null, signal))
    return true
  }
}

function fakePage (url, destroyed = false) {
  return {
    received: [],
    isDestroyed: () => destroyed,
    getURL: () => url,
    send (channel, data) { this.received.push([channel, data]) }
  }
}

const loaded = []

async function loadMesh ({ settings = {}, battery = false, packaged = false, answers = {} } = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-ai-mesh-'))
  const handlers = new Map()
  const forks = []
  const settingsPage = fakePage('peersky://settings/llm')
  const otherPage = fakePage('peersky://p2p/ai-chat/')
  const closedPage = fakePage('peersky://settings/', true)
  // Starts like the Settings address, but is another host.
  const lookalikePage = fakePage('peersky://settings-evil/')
  const power = Object.assign(new EventEmitter(), { onBattery: battery, isOnBatteryPower () { return this.onBattery } })
  const env = {
    settings: {
      llm: { enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true },
      aiMesh: { ...AI_MESH_DEFAULTS, enabled: false },
      ...settings
    },
    answers: { status: { meshes: [], peers: [] }, ...answers },
    clipboard: { text: '', reads: 0 },
    dialog: { result: { canceled: true, filePaths: [] }, shown: [] },
    logs: [],
    aiListeners: [],
    shared: [],
    sharedMemory: async (args) => { env.shared.push(args); return [{ text: 'From llm.json', role: 'user', app: 'p2pmd' }] }
  }
  const logger = {}
  for (const level of ['debug', 'info', 'warn', 'error']) logger[level] = (line) => env.logs.push([level, line])
  const app = { getPath: () => userData, isPackaged: packaged, getVersion: () => '1.0.0' }
  // .p keeps the mocks for what mesh.js imports later: the picture engine.
  const mesh = await esmock.strict.p('../../src/llm/mesh.js', {
    child_process: {
      fork (modulePath, args, options) {
        const child = new FakeWorker(env.answers)
        forks.push({ modulePath, args, options, child })
        return child
      }
    },
    electron: {
      app,
      ipcMain: {
        handle (channel, handler) {
          // As Electron does.
          if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
          handlers.set(channel, handler)
        }
      },
      powerMonitor: power,
      clipboard: { readText: () => { env.clipboard.reads++; return env.clipboard.text } },
      dialog: { showOpenDialog: async (options) => { env.dialog.shown.push(options); return env.dialog.result } },
      webContents: { getAllWebContents: () => [settingsPage, otherPage, closedPage, lookalikePage] }
    },
    '../../src/settings-manager.js': {
      default: {
        get settings () { return env.settings },
        onAiChange (fn) { env.aiListeners.push(fn) }
      }
    },
    '../../src/logger.js': { createLogger: () => logger },
    // The one picture engine this computer has, which AI Chat uses too.
    // mesh.js imports it when the first picture is asked for.
    '../../src/llm/image/ipc.js': { generateImage: (input, opts) => env.generateImage(input, opts) },
    // What this computer shares of llm.json, read when another device asks.
    '../../src/llm/memory.js': { sharedMemory: (args) => env.sharedMemory(args) }
  })
  const m = {
    mesh,
    env,
    app,
    power,
    forks,
    userData,
    settingsPage,
    otherPage,
    closedPage,
    lookalikePage,
    handle: (channel, ...args) => handlers.get(channel)(SETTINGS, ...args),
    handlers,
    child: () => forks.at(-1)?.child,
    // What the current worker was asked, by method.
    calls: (method) => (forks.at(-1)?.child.sent || []).filter((msg) => msg.type === 'call' && msg.method === method),
    async addModel (index = { version: 1, models: [{ id: 'a'.repeat(64) }] }) {
      await mkdir(path.join(userData, 'ai-mesh', 'models'), { recursive: true })
      await writeFile(path.join(userData, 'ai-mesh', 'models', 'index.json'), typeof index === 'string' ? index : JSON.stringify(index))
    }
  }
  loaded.push(m)
  return m
}

// performance.now, since some tests fake Date and setTimeout.
async function until (predicate, what = 'it') {
  const deadline = performance.now() + 5000
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(`Gave up waiting for ${what}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function rejection (promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected it to be refused')
}

describe('the AI mesh in the main process', function () {
  const lanPort = process.env.PEERSKY_MESH_LAN_PORT
  let clock = null

  beforeEach(function () {
    delete process.env.PEERSKY_MESH_LAN_PORT
  })

  afterEach(async function () {
    clock?.restore()
    clock = null
    setSealerForTests(undefined)
    for (const m of loaded) {
      esmock.purge(m.mesh)
      await rm(m.userData, { recursive: true, force: true })
    }
    loaded.length = 0
  })

  after(function () {
    if (lanPort === undefined) delete process.env.PEERSKY_MESH_LAN_PORT
    else process.env.PEERSKY_MESH_LAN_PORT = lanPort
  })

  describe('the Settings page channels', function () {
    it('answer the Settings page and refuse every other caller before doing anything', async function () {
      const m = await loadMesh({ settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } } })
      m.env.clipboard.text = CODE
      m.env.dialog.result = { canceled: false, filePaths: ['/models/mine.gguf'] }
      m.mesh.setupAiMeshIpc()
      // Set up once, however often it is asked.
      m.mesh.setupAiMeshIpc()
      expect([...m.handlers.keys()].sort()).to.deep.equal([...CHANNELS].sort())

      const callers = ['peersky://p2p/ai-chat/', 'peersky://myapps/settings/', 'peersky://settingsx/', 'browser://settings/',
        'https://settings.example/', 'hyper://settings/', 'file:///settings', 'about:blank', '', null]
      for (const url of callers) {
        for (const channel of CHANNELS) {
          const error = await rejection(m.handlers.get(channel)(from(url), CODE))
          expect(error.message, `${channel} from ${url}`).to.equal('Forbidden')
        }
      }
      expect(m.forks).to.have.length(0)
      expect(m.env.clipboard.reads).to.equal(0)
      expect(m.env.dialog.shown).to.have.length(0)

      expect(await m.handle('ai-mesh-read-code')).to.equal(CODE)
    })

    it('join with an AI mesh code and nothing else', async function () {
      const m = await loadMesh({ answers: { join: (code) => ({ id: 'mesh-2', code }) } })
      m.mesh.setupAiMeshIpc()
      const refused = [undefined, null, 42, {}, [CODE], '', 'hello', 'aimesh1', 'aimesh1' + 'a'.repeat(39),
        'aimesh1' + 'a'.repeat(81), 'aimesh2' + 'a'.repeat(58), CODE.slice(0, -1) + '!', CODE + '<b>',
        `https://example.com/${CODE}`, `my code is ${CODE}`]
      for (const code of refused) {
        const error = await rejection(m.handle('ai-mesh-join', code))
        expect(error.message, String(code)).to.equal('That is not an AI mesh code')
      }
      expect(m.forks).to.have.length(0)

      // As pasted from a chat: spaces, a line break, capitals. The SDK reads past them.
      const pasted = `  ${CODE.slice(0, 30)}\n${CODE.slice(30).toUpperCase()}  `
      expect(await m.handle('ai-mesh-join', pasted)).to.deep.equal({ id: 'mesh-2', code: pasted.trim() })
      expect(m.forks).to.have.length(1)
    })

    it('read a code from the clipboard only when the clipboard holds one', async function () {
      const m = await loadMesh()
      m.mesh.setupAiMeshIpc()
      const cases = [
        [CODE, CODE],
        [`${CODE.slice(0, 20)} \n ${CODE.slice(20)}\n`, CODE],
        ['', null],
        ['hello', null],
        [`my code is ${CODE}`, null],
        ['https://example.com/', null],
        ['aimesh1' + 'a'.repeat(81), null]
      ]
      for (const [text, expected] of cases) {
        m.env.clipboard.text = text
        expect(await m.handle('ai-mesh-read-code'), text).to.equal(expected)
      }
      expect(m.forks).to.have.length(0)
    })

    it('hand the worker clean arguments', async function () {
      const m = await loadMesh({ answers: { create: 'made', invite: 'code', leave: 'left', searchModels: [], modelFiles: {}, download: { started: true }, cancelDownload: true, removeModel: true, plan: {} } })
      m.mesh.setupAiMeshIpc()
      await m.handle('ai-mesh-create', 'x'.repeat(100))
      await m.handle('ai-mesh-create', { name: 'Studio' })
      await m.handle('ai-mesh-invite', 'mesh-1')
      await m.handle('ai-mesh-leave')
      await m.handle('ai-mesh-models-search', 'q'.repeat(300))
      await m.handle('ai-mesh-models-files', 'unsloth/Qwen3-8B-GGUF')
      await m.handle('ai-mesh-models-download', { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M', path: '/etc' })
      await m.handle('ai-mesh-models-download', null)
      await m.handle('ai-mesh-models-cancel', { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M' })
      await m.handle('ai-mesh-models-remove', 7)
      await m.handle('ai-mesh-plan', { model: 'qwen3-8b' })
      await m.handle('ai-mesh-plan')
      const sent = m.child().sent.filter((msg) => msg.type === 'call').map(({ method, args }) => [method, ...args])
      expect(sent).to.deep.equal([
        ['create', 'x'.repeat(64)],
        ['create', ''],
        ['invite', 'mesh-1'],
        ['leave', ''],
        ['searchModels', 'q'.repeat(100)],
        ['modelFiles', 'unsloth/Qwen3-8B-GGUF'],
        ['download', { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M' }],
        ['download', { repo: '', quant: '' }],
        ['cancelDownload', { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M' }],
        ['removeModel', '7'],
        ['plan', { model: 'qwen3-8b' }],
        ['plan', { model: undefined }]
      ])
    })

    it('rename, rejoin and forget only a mesh by its id, with a name kept short', async function () {
      const id = 'a'.repeat(64)
      const m = await loadMesh({ answers: { rename: (meshId, name) => ({ id: meshId, name }), rejoin: (meshId) => ({ id: meshId, name: 'Home' }), forget: true } })
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-rename', id, 'n'.repeat(500))).to.deep.equal({ id, name: 'n'.repeat(200) })
      expect(await m.handle('ai-mesh-rename', id, { name: 'x' })).to.deep.equal({ id, name: '' })
      expect(await m.handle('ai-mesh-rejoin', id)).to.deep.equal({ id, name: 'Home' })
      expect(await m.handle('ai-mesh-forget', id)).to.equal(true)
      for (const bad of ['mesh-1', '', null, 7, 'A'.repeat(64), `${id}x`, ['x']]) {
        for (const channel of ['ai-mesh-rename', 'ai-mesh-rejoin', 'ai-mesh-forget']) {
          const error = await rejection(m.handle(channel, bad, 'x'))
          expect(error.message, `${channel} ${JSON.stringify(bad)}`).to.equal('No such mesh')
        }
      }
      expect(m.calls('rename')).to.have.length(2)
      expect(m.calls('rejoin')).to.have.length(1)
      expect(m.calls('forget')).to.have.length(1)
    })

    it('mark only a device by its id, as Prefer, Never use or Auto', async function () {
      const id = 'b'.repeat(64)
      const m = await loadMesh({ answers: { markDevice: (device, mark) => (mark ? [{ id: device, mark }] : []) } })
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-mark', id, 'never')).to.deep.equal([{ id, mark: 'never' }])
      expect(await m.handle('ai-mesh-mark', id, 'prefer')).to.deep.equal([{ id, mark: 'prefer' }])
      expect(await m.handle('ai-mesh-mark', id, 'normal')).to.deep.equal([])
      for (const [bad, mark] of [['mesh-1', 'never'], ['', 'never'], [null, 'never'], ['A'.repeat(64), 'never'], [`${id}x`, 'never'], [id, 'block'], [id, null], [id, ''], [id, { mark: 'never' }], [id, '__proto__']]) {
        const error = await rejection(m.handle('ai-mesh-mark', bad, mark))
        expect(error.message, `${JSON.stringify(bad)} ${JSON.stringify(mark)}`).to.equal('No such device or choice')
      }
      expect(m.calls('markDevice').map((c) => c.args)).to.deep.equal([[id, 'never'], [id, 'prefer'], [id, null]])
    })

    it('takes only a device, by its id, off the list of offline ones', async function () {
      const id = 'b'.repeat(64)
      const m = await loadMesh({ answers: { forgetDevice: (device) => device === id } })
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-forget-device', id)).to.equal(true)
      for (const bad of ['mesh-1', '', null, 7, 'A'.repeat(64), `${id}x`, ['x'], { id }]) {
        const error = await rejection(m.handle('ai-mesh-forget-device', bad))
        expect(error.message, JSON.stringify(bad)).to.equal('No such device')
      }
      expect(m.calls('forgetDevice').map((c) => c.args)).to.deep.equal([[id]])
    })

    it('import a .gguf file the person picks, and nothing when they cancel', async function () {
      const m = await loadMesh({ answers: { importModel: (file) => ({ id: 'model-2', file }) } })
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-models-import')).to.equal(null)
      expect(m.forks).to.have.length(0)
      expect(m.env.dialog.shown[0]).to.deep.include({ properties: ['openFile'], filters: [{ name: 'GGUF model', extensions: ['gguf'] }] })

      m.env.dialog.result = { canceled: false, filePaths: ['/models/mine.gguf'] }
      expect(await m.handle('ai-mesh-models-import')).to.deep.equal({ id: 'model-2', file: '/models/mine.gguf' })
    })
  })

  // After quitting mid-download, Settings said nothing of it.
  describe('unfinished downloads', function () {
    const ID = 'c'.repeat(64)
    async function cutOff (m) {
      const folder = path.join(m.userData, 'ai-mesh', 'models', ID)
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, '.download.json'), JSON.stringify({ version: 1, repo: 'test-org/Tiny-GGUF', revision: 'main', quant: 'Q4_K_M', files: [{ path: 'Tiny-Q4_K_M.gguf', bytes: 1000 }], extras: [], at: 1 }))
      await writeFile(path.join(folder, 'Tiny-Q4_K_M.gguf.part'), Buffer.alloc(400))
      return folder
    }

    it('are read from the models folder while no worker runs, and none is started for it', async function () {
      const m = await loadMesh()
      m.mesh.setupAiMeshIpc()
      const folder = await cutOff(m)
      await m.addModel()
      expect(await m.handle('ai-mesh-models-unfinished')).to.deep.equal([
        { id: ID, repo: 'test-org/Tiny-GGUF', revision: 'main', quant: 'Q4_K_M', name: 'Tiny-Q4_K_M', received: 400, total: 1000, at: 1 }
      ])
      // Only a download's folder, by its id.
      for (const bad of ['a'.repeat(64), '../models', '', 42]) expect(await m.handle('ai-mesh-models-discard', bad)).to.equal(false)
      expect(existsSync(path.join(m.userData, 'ai-mesh', 'models', 'index.json'))).to.equal(true)
      expect(await m.handle('ai-mesh-models-discard', ID)).to.equal(true)
      expect(existsSync(folder)).to.equal(false)
      expect(await m.handle('ai-mesh-models-unfinished')).to.deep.equal([])
      expect(m.forks).to.have.length(0)
    })

    it('are asked of the worker while it runs, which knows the ones on their way', async function () {
      const m = await loadMesh({ answers: { unfinishedDownloads: [{ id: ID }], discardDownload: (id) => id === ID, searchModels: [] } })
      m.mesh.setupAiMeshIpc()
      await m.handle('ai-mesh-models-search', 'tiny')
      expect(await m.handle('ai-mesh-models-unfinished')).to.deep.equal([{ id: ID }])
      expect(await m.handle('ai-mesh-models-discard', ID)).to.equal(true)
      expect(m.calls('unfinishedDownloads')).to.have.length(1)
      expect(m.calls('discardDownload').map((c) => c.args)).to.deep.equal([[ID]])
    })

    it('are none, and nothing is deleted, with AI off or on another server', async function () {
      for (const llm of [{ enabled: false, provider: 'builtin' }, { enabled: true, provider: 'custom' }]) {
        const m = await loadMesh({ settings: { llm } })
        m.mesh.setupAiMeshIpc()
        const folder = await cutOff(m)
        expect(await m.handle('ai-mesh-models-unfinished')).to.deep.equal([])
        expect(await m.handle('ai-mesh-models-discard', ID)).to.equal(false)
        expect(existsSync(folder)).to.equal(true)
        expect(m.forks).to.have.length(0)
      }
    })
  })

  describe('starting the worker', function () {
    it('starts nothing and says it is idle while nothing needs it', async function () {
      for (const settings of [
        { llm: { enabled: false, provider: 'builtin' } },
        { llm: { enabled: true, provider: 'custom' } },
        // The built-in engine with no model yet and the mesh off.
        { llm: { enabled: true, provider: 'builtin' } },
        { llm: { enabled: true, provider: 'builtin' }, aiMesh: { ...AI_MESH_DEFAULTS, enabled: false, api: false } }
      ]) {
        const m = await loadMesh({ settings })
        m.mesh.setupAiMeshIpc()
        expect(await m.handle('ai-mesh-status'), JSON.stringify(settings)).to.deep.equal({
          running: false,
          error: null,
          onBattery: false,
          device: m.mesh.defaultDeviceName(),
          idle: true
        })
        await m.mesh.warmupAiMesh()
        await m.mesh.applyAiMeshSettings()
        expect(m.forks, JSON.stringify(settings)).to.have.length(0)
      }
    })

    it('starts for the mesh, and for the local API once a model is downloaded', async function () {
      const meshOn = await loadMesh({ settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } } })
      expect(await meshOn.mesh.shouldRun()).to.equal(true)
      await meshOn.mesh.warmupAiMesh()
      expect(meshOn.forks).to.have.length(1)

      const api = await loadMesh()
      expect(await api.mesh.shouldRun()).to.equal(false)
      await api.addModel('not json')
      expect(await api.mesh.shouldRun()).to.equal(false)
      await api.addModel({ version: 1, models: [] })
      expect(await api.mesh.shouldRun()).to.equal(false)
      await api.addModel()
      expect(await api.mesh.shouldRun()).to.equal(true)
      // Not with the local API off, nor with AI off or on another server.
      expect(await api.mesh.shouldRun({ ...api.env.settings, aiMesh: { ...AI_MESH_DEFAULTS, enabled: false, api: false } })).to.equal(false)
      expect(await api.mesh.shouldRun({ ...api.env.settings, llm: { enabled: false, provider: 'builtin' } })).to.equal(false)
      expect(await api.mesh.shouldRun({ ...api.env.settings, llm: { enabled: true, provider: 'custom' } })).to.equal(false)
      await api.mesh.warmupAiMesh()
      expect(api.forks).to.have.length(1)
    })

    it('forks the worker with its own IPC channel, starts it, and tells Settings', async function () {
      const m = await loadMesh({ settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } } })
      m.mesh.setupAiMeshIpc()
      const status = await m.handle('ai-mesh-status')
      expect(m.forks).to.have.length(1)
      const [{ modulePath, args, options, child }] = m.forks
      expect(modulePath).to.equal(path.resolve('src/llm/mesh-worker.js'))
      expect(args).to.deep.equal([])
      expect(options).to.deep.include({ stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' })
      // Electron's own binary, run as Node.
      expect(options.env.ELECTRON_RUN_AS_NODE).to.equal('1')
      expect(child.sent[0]).to.deep.equal({ type: 'start', config: m.mesh.workerConfig() })
      expect(status).to.deep.include({ running: true, error: null, onBattery: false, meshes: [], peers: [] })
      expect(m.settingsPage.received).to.deep.include(['ai-mesh-update', { running: true }])
      expect(m.otherPage.received).to.deep.equal([])
      expect(m.closedPage.received).to.deep.equal([])
      // One worker, however many ask at once.
      await Promise.all([m.handle('ai-mesh-status'), m.mesh.aiMeshPlan(), m.mesh.warmupAiMesh()])
      expect(m.forks).to.have.length(1)
    })

    it('reports a worker that could not start, and kills it', async function () {
      const m = await loadMesh({ answers: { start: { message: 'llama.cpp is not in /nowhere', code: 'ERR_NO_ENGINE' } } })
      m.mesh.setupAiMeshIpc()
      const error = await rejection(m.mesh.aiMeshPlan('qwen'))
      expect(error.message).to.equal('llama.cpp is not in /nowhere')
      expect(error.code).to.equal('ERR_NO_ENGINE')
      await until(() => m.child().exitCode !== null, 'the kill')
      expect(m.child().signals).to.deep.equal(['SIGKILL'])
      expect(m.env.logs).to.deep.include(['warn', 'AI mesh did not start: llama.cpp is not in /nowhere'])
      m.env.settings.aiMesh = { ...AI_MESH_DEFAULTS, enabled: true }
      m.env.answers.start = 'hang'
      const status = m.handle('ai-mesh-status')
      // The error stays until a start works.
      await until(() => m.forks.length === 2, 'the second start')
      m.child().say({ type: 'ready', status: {} })
      expect((await status).error).to.equal(null)
    })

    it('gives up on a worker that takes too long to start', async function () {
      clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      const m = await loadMesh({ answers: { start: 'hang' } })
      const plan = rejection(m.mesh.aiMeshPlan('qwen'))
      await until(() => m.child()?.sent.length === 1, 'the start message')
      clock.tick(120_000)
      expect((await plan).message).to.equal('AI took too long to start')
      await until(() => m.child().exitCode !== null, 'the kill')
      expect(m.child().signals).to.deep.equal(['SIGKILL'])
    })
  })

  describe('calls and chats', function () {
    it('pass results and errors back, and give up on a call nobody answers', async function () {
      const failure = Object.assign(new Error('No such mesh'), { code: 'ERR_NO_MESH' })
      const m = await loadMesh({ answers: { plan: { ok: true, model: { name: 'Qwen3.5 0.8B' } }, invite: failure, leave: 'hang' } })
      m.mesh.setupAiMeshIpc()
      expect(await m.mesh.aiMeshPlan('qwen3.5-0.8b')).to.deep.equal({ ok: true, model: { name: 'Qwen3.5 0.8B' } })
      expect(m.calls('plan')[0].args).to.deep.equal([{ model: 'qwen3.5-0.8b' }])
      const error = await rejection(m.handle('ai-mesh-invite', 'mesh-9'))
      expect(error.message).to.equal('No such mesh')
      expect(error.code).to.equal('ERR_NO_MESH')

      clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      const leave = rejection(m.handle('ai-mesh-leave', 'mesh-1'))
      await until(() => m.calls('leave').length === 1, 'the leave call')
      clock.tick(60_000)
      expect((await leave).message).to.equal('AI did not answer in time')
      // A late answer finds nobody waiting, and harms nothing.
      m.child().say({ type: 'result', id: m.calls('leave')[0].id, value: true })
      expect(await m.mesh.aiMeshPlan()).to.deep.equal({ ok: true, model: { name: 'Qwen3.5 0.8B' } })
    })

    it('wait for a .gguf file to be added as long as its hashing takes, and no longer than the worker lives', async function () {
      clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      const m = await loadMesh({ answers: { importModel: 'hang' } })
      m.mesh.setupAiMeshIpc()
      m.env.dialog.result = { canceled: false, filePaths: ['/models/big.gguf'] }
      let settled = false
      const imported = m.handle('ai-mesh-models-import')
      imported.then(() => { settled = true }, () => { settled = true })
      await until(() => m.calls('importModel').length === 1, 'the import call')
      // Hashing 40 GB from a slow disk.
      clock.tick(10 * 60_000)
      await new Promise((resolve) => setImmediate(resolve))
      expect(settled).to.equal(false)
      m.child().say({ type: 'result', id: m.calls('importModel')[0].id, value: { id: 'model-3' } })
      expect(await imported).to.deep.equal({ id: 'model-3' })

      const again = rejection(m.handle('ai-mesh-models-import'))
      await until(() => m.calls('importModel').length === 2, 'the second import call')
      m.child().exit(null, 'SIGKILL')
      expect((await again).message).to.equal(STOPPED)
    })

    it('stream a chat from the worker until it ends', async function () {
      const m = await loadMesh()
      const request = { kind: 'chat', model: 'qwen3.5-0.8b', body: { messages } }
      const chat = m.mesh.aiMeshChat(request)
      const first = chat.next()
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id, request: sent } = m.child().sent.find((msg) => msg.type === 'chat')
      expect(sent).to.deep.equal(request)

      const route = { mode: 'delegate', executorName: 'Studio', stages: [] }
      m.child().say({ type: 'chunk', id, delta: {}, route })
      expect(await first).to.deep.equal({ done: false, value: { delta: {}, route } })
      // Another chat's chunks are not this one's.
      m.child().say({ type: 'chunk', id: id + 100, delta: { content: 'not mine' }, route: null })
      m.child().say({ type: 'chunk', id, delta: { content: 'Hi' }, route: null })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: { content: 'Hi' } } })
      const final = { finish_reason: 'stop', usage: { completion_tokens: 1 }, route }
      m.child().say({ type: 'end', id, final })
      expect(await chat.next()).to.deep.equal({ done: true, value: final })
      expect(m.child().sent.filter((msg) => msg.type === 'cancel')).to.deep.equal([])
    })

    it('pass on that another device carried the answer on, as an event of its own', async function () {
      const m = await loadMesh()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', model: 'auto', body: { messages } })
      const first = chat.next()
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      const choice = { model: { id: 'a'.repeat(64), name: 'Qwen3 8B' }, tier: 2, level: 3, reasons: ['code'] }
      const route = { mode: 'delegate', executorName: 'Studio', stages: [], choice }
      m.child().say({ type: 'chunk', id, delta: {}, route })
      expect(await first).to.deep.equal({ done: false, value: { delta: {}, route } })
      m.child().say({ type: 'chunk', id, delta: { content: 'Hi' }, route: null })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: { content: 'Hi' } } })
      const recovered = { from: 'b'.repeat(64), fromName: 'Studio', to: 'c'.repeat(64), toName: 'Laptop', afterTokens: 1, code: 'ERR_PEER_GONE' }
      m.child().say({ type: 'chunk', id, delta: {}, route: null, recovered })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: {}, recovered } })
      const final = { finish_reason: 'stop', route: { mode: 'delegate', executorName: 'Laptop', stages: [], choice, recovered: [recovered] } }
      m.child().say({ type: 'end', id, final })
      expect(await chat.next()).to.deep.equal({ done: true, value: final })
    })

    it('ask another of the person\'s devices for a picture: where, progress, then the PNG', async function () {
      const m = await loadMesh()
      const job = m.mesh.aiMeshImage({ prompt: 'a red fox', width: 512, path: '/etc/hosts', body: { x: 1 } })
      const first = job.next()
      await until(() => m.child()?.sent.some((msg) => msg.type === 'image'), 'the picture request')
      const sent = m.child().sent.find((msg) => msg.type === 'image')
      // Only the fields a picture takes go to the worker.
      expect(sent.request).to.deep.equal({ prompt: 'a red fox', width: 512 })
      const route = { mode: 'image', executor: 'b'.repeat(64), executorName: 'Studio', local: false }
      m.child().say({ type: 'chunk', id: sent.id, waiting: { reason: 'busy', ahead: 0 } })
      expect(await first).to.deep.equal({ done: false, value: { waiting: { reason: 'busy', ahead: 0 } } })
      m.child().say({ type: 'chunk', id: sent.id, waiting: false })
      expect((await job.next()).value).to.deep.equal({ waiting: false })
      m.child().say({ type: 'chunk', id: sent.id, route })
      expect((await job.next()).value).to.deep.equal({ route })
      m.child().say({ type: 'chunk', id: sent.id, progress: { phase: 'steps', step: 1, steps: 4 } })
      expect((await job.next()).value).to.deep.equal({ progress: { phase: 'steps', step: 1, steps: 4 } })
      const final = { png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mime: 'image/png', width: 512, height: 512, route }
      m.child().say({ type: 'end', id: sent.id, final })
      expect(await job.next()).to.deep.equal({ done: true, value: final })

      // An end without the picture's bytes is no picture.
      const broken = m.mesh.aiMeshImage({ prompt: 'fox' })
      const next = rejection(broken.next())
      await until(() => m.child().sent.filter((msg) => msg.type === 'image').length === 2, 'the second request')
      const second = m.child().sent.filter((msg) => msg.type === 'image')[1]
      m.child().say({ type: 'end', id: second.id, final: { png: 'not bytes' } })
      expect((await next).code).to.equal('ERR_BAD_OUTPUT')
    })

    it('starts no worker when AI is turned off while it starts', async function () {
      const m = await loadMesh()
      const starting = m.mesh.start()
      m.env.settings.llm.enabled = false
      for (const fn of m.env.aiListeners) await fn(false)
      expect((await rejection(starting)).code).to.equal('ERR_AI_OFF')
      expect(m.forks).to.have.length(0)
    })

    it('make the pictures the worker is asked for with the engine AI Chat uses, and stop them as asked', async function () {
      const m = await loadMesh()
      await m.mesh.start()
      const jobs = []
      // Like the engine: progress, then the PNG, or a stop.
      m.env.generateImage = (input, { signal, onProgress, timeout }) => new Promise((resolve, reject) => {
        const job = { input, signal, timeout, stopped: false }
        jobs.push(job)
        onProgress({ phase: 'start', seed: 7, width: 64, height: 64, steps: 1 })
        job.finish = () => resolve({ png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), model: 'sdxs-512', mime: 'image/png' })
        signal.addEventListener('abort', () => { job.stopped = true; reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })) }, { once: true })
      })
      const child = m.child()
      child.say({ type: 'image-run', id: 1, body: { prompt: 'a fox', model: 'sdxs-512' }, timeout: 60000 })
      await until(() => jobs.length === 1, 'the picture to start')
      expect(jobs[0].input).to.deep.equal({ prompt: 'a fox', model: 'sdxs-512' })
      expect(jobs[0].timeout).to.equal(60000)
      await until(() => child.sent.some((msg) => msg.type === 'image-progress'), 'progress')
      expect(child.sent.find((msg) => msg.type === 'image-progress')).to.deep.equal({ type: 'image-progress', id: 1, progress: { phase: 'start', seed: 7, width: 64, height: 64, steps: 1 } })
      jobs[0].finish()
      await until(() => child.sent.some((msg) => msg.type === 'image-done'), 'the picture')
      expect(child.sent.find((msg) => msg.type === 'image-done')).to.deep.equal({ type: 'image-done', id: 1, png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), model: 'sdxs-512' })

      // A stop from the worker stops the engine, and nothing more goes back.
      child.say({ type: 'image-run', id: 2, body: { prompt: 'a slow fox' } })
      await until(() => jobs.length === 2, 'the second picture')
      child.say({ type: 'image-stop', id: 2 })
      await until(() => jobs[1].stopped, 'the second picture to stop')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(child.sent.filter((msg) => msg.id === 2 && msg.type !== 'image-progress')).to.deep.equal([])

      // A failure goes back with its code; a bad request too.
      m.env.generateImage = async () => { throw Object.assign(new Error('Not enough memory to make this picture.'), { code: 'ERR_MEMORY' }) }
      child.say({ type: 'image-run', id: 3, body: { prompt: 'a big fox' } })
      child.say({ type: 'image-run', id: 4, body: 'a fox' })
      await until(() => child.sent.filter((msg) => msg.type === 'image-failed').length === 2, 'the failures')
      const failed = child.sent.filter((msg) => msg.type === 'image-failed').map((msg) => [msg.id, msg.error.code]).sort((a, b) => a[0] - b[0])
      expect(failed).to.deep.equal([[3, 'ERR_MEMORY'], [4, 'ERR_BAD_REQUEST']])

      // The worker goes: what it asked for stops.
      m.env.generateImage = (input, { signal }) => new Promise((resolve, reject) => {
        const job = { input, signal, stopped: false }
        jobs.push(job)
        signal.addEventListener('abort', () => { job.stopped = true; reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })) }, { once: true })
      })
      child.say({ type: 'image-run', id: 5, body: { prompt: 'a last fox' } })
      await until(() => jobs.length === 3, 'the last picture')
      child.exit(1)
      await until(() => jobs[2].stopped, 'the last picture to stop')
    })

    it('pass on that a chat waits for room, then the devices that run it', async function () {
      const m = await loadMesh()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const first = chat.next()
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      m.child().say({ type: 'chunk', id, delta: {}, route: null, waiting: { reason: 'busy', ahead: 0 } })
      expect(await first).to.deep.equal({ done: false, value: { delta: {}, waiting: { reason: 'busy', ahead: 0 } } })
      // Which devices and why, by name: nothing else of what the worker sent.
      m.child().say({ type: 'chunk', id, delta: {}, route: null, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ id: 'b'.repeat(64), name: 'Studio\u0000', why: 'memory', bytes: 9 }], secret: 'x' } })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: {}, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }] } } })
      m.child().say({ type: 'chunk', id, delta: {}, route: null, waiting: { reason: 'busy', ahead: 0, why: 'loading', devices: [{ name: 'Laptop', why: 'loading' }] } })
      expect((await chat.next()).value.waiting).to.deep.equal({ reason: 'busy', ahead: 0, why: 'loading', devices: [{ name: 'Laptop', why: 'loading' }] })
      m.child().say({ type: 'chunk', id, delta: {}, route: null, waiting: false })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: {}, waiting: false } })
      const route = { mode: 'pipeline', executorName: 'MacBook', stages: [], devices: [{ id: 'a'.repeat(64), name: 'MacBook', bytes: 3328599654, self: true }, { id: 'b'.repeat(64), name: 'Studio', bytes: 5583457485, self: false }] }
      m.child().say({ type: 'chunk', id, delta: {}, route })
      expect(await chat.next()).to.deep.equal({ done: false, value: { delta: {}, route } })
      m.child().say({ type: 'end', id, final: { finish_reason: 'stop', route } })
      expect(await chat.next()).to.deep.equal({ done: true, value: { finish_reason: 'stop', route } })
    })

    it('keep why no device could run a chat, as the SDK\'s error has it', async function () {
      const m = await loadMesh()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', model: 'auto', body: { messages } })
      const next = rejection(chat.next())
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      m.child().say({ type: 'fail', id, error: { message: 'No model to run: download one or connect a device that has one', code: 'ERR_NO_ROUTE', cause: 'vision' } })
      const error = await next
      expect(error.code).to.equal('ERR_NO_ROUTE')
      expect(error.plan).to.deep.equal({ cause: 'vision' })

      // Without one, the error has no plan.
      const other = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const failed = rejection(other.next())
      await until(() => m.child().sent.filter((msg) => msg.type === 'chat').length === 2, 'the second chat')
      const second = m.child().sent.filter((msg) => msg.type === 'chat')[1].id
      m.child().say({ type: 'fail', id: second, error: { message: 'AI failed', code: 'ERR_ENGINE' } })
      expect((await failed).plan).to.equal(undefined)
    })

    it('keep why a device was busy, when the mesh ended a wait on it', async function () {
      const m = await loadMesh()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const next = rejection(chat.next())
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      m.child().say({ type: 'fail', id, error: { message: 'Studio is short of memory: close some apps there, or pick a smaller model', code: 'ERR_BUSY', why: 'memory' } })
      const error = await next
      expect(error.code).to.equal('ERR_BUSY')
      expect(error.why).to.equal('memory')
      expect(error.message).to.equal('Studio is short of memory: close some apps there, or pick a smaller model')
      // A why it does not know, or on another error, is not kept.
      const other = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const failed = rejection(other.next())
      await until(() => m.child().sent.filter((msg) => msg.type === 'chat').length === 2, 'the second chat')
      const second = m.child().sent.filter((msg) => msg.type === 'chat')[1].id
      m.child().say({ type: 'fail', id: second, error: { message: 'x', code: 'ERR_ENGINE', why: 'memory' } })
      expect((await failed).why).to.equal(undefined)
    })

    it('fail a chat with the worker\'s message and code', async function () {
      const m = await loadMesh()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const next = rejection(chat.next())
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      m.child().say({ type: 'fail', id, error: { message: 'No model to run: download one or connect a device that has one', code: 'ERR_NO_ROUTE' } })
      const error = await next
      expect(error.message).to.equal('No model to run: download one or connect a device that has one')
      expect(error.code).to.equal('ERR_NO_ROUTE')
      expect(m.child().sent.filter((msg) => msg.type === 'cancel')).to.deep.equal([])
    })

    it('tell the worker to stop a chat the reader stopped, once', async function () {
      const m = await loadMesh()
      const controller = new AbortController()
      const chat = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } }, { signal: controller.signal })
      const first = chat.next()
      await until(() => m.child()?.sent.some((msg) => msg.type === 'chat'), 'the chat')
      const { id } = m.child().sent.find((msg) => msg.type === 'chat')
      m.child().say({ type: 'chunk', id, delta: { content: 'Hi' }, route: null })
      await first
      // Stopped while waiting for the next words: no need to wait for them.
      const pending = rejection(chat.next())
      controller.abort()
      const error = await pending
      expect(error.message).to.equal('Stopped')
      expect(error.code).to.equal('ERR_ABORTED')
      expect(m.child().sent.filter((msg) => msg.type === 'cancel')).to.deep.equal([{ type: 'cancel', id }])

      // A reader that just stops reading stops the chat too.
      const other = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const otherFirst = other.next()
      await until(() => m.child().sent.filter((msg) => msg.type === 'chat').length === 2, 'the second chat')
      const otherId = m.child().sent.filter((msg) => msg.type === 'chat')[1].id
      m.child().say({ type: 'chunk', id: otherId, delta: { content: 'Hi' }, route: null })
      await otherFirst
      await other.return()
      expect(m.child().sent.filter((msg) => msg.type === 'cancel').map((msg) => msg.id)).to.deep.equal([id, otherId])

      // Stopped before it was sent: it is never sent.
      const early = new AbortController()
      early.abort()
      const error2 = await rejection(m.mesh.aiMeshChat({ kind: 'chat', body: { messages } }, { signal: early.signal }).next())
      expect(error2.code).to.equal('ERR_ABORTED')
      expect(m.child().sent.filter((msg) => msg.type === 'chat')).to.have.length(2)
    })

    it('fail what is pending when the worker dies, and start a new worker on the next request', async function () {
      const m = await loadMesh({ answers: { plan: 'hang' } })
      const plan = rejection(m.mesh.aiMeshPlan('qwen'))
      const chat = m.mesh.aiMeshChat({ kind: 'chat', body: { messages } })
      const next = rejection(chat.next())
      await until(() => m.calls('plan').length === 1 && m.child().sent.some((msg) => msg.type === 'chat'), 'the call and the chat')
      m.child().exit(null, 'SIGSEGV')
      for (const error of [await plan, await next]) {
        expect(error.message).to.equal(STOPPED)
        expect(error.code).to.equal('ERR_AI_STOPPED')
      }
      expect(m.settingsPage.received.at(-1)).to.deep.equal(['ai-mesh-update', { running: false }])
      expect(m.env.logs).to.deep.include(['warn', 'AI mesh worker exited (code null, signal SIGSEGV)'])

      m.env.answers.plan = { ok: true }
      expect(await m.mesh.aiMeshPlan('qwen')).to.deep.equal({ ok: true })
      expect(m.forks).to.have.length(2)
    })

    it('stay stopped after three crashes in five minutes, until the five minutes pass', async function () {
      clock = sinon.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      const m = await loadMesh({ settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } }, answers: { plan: { ok: true } } })
      m.mesh.setupAiMeshIpc()
      for (let i = 0; i < 3; i++) {
        expect(await m.mesh.aiMeshPlan()).to.deep.equal({ ok: true })
        m.child().exit(null, 'SIGSEGV')
        clock.tick(60_000)
      }
      const error = await rejection(m.mesh.aiMeshPlan())
      expect(error.message).to.equal('AI stopped after failing several times. Restart PeerSky to try again.')
      expect(error.code).to.equal('ERR_AI_CRASHED')
      expect((await m.handle('ai-mesh-status')).error).to.equal(error.message)
      expect(m.forks).to.have.length(3)

      // Five minutes after the first of the three, one more try.
      clock.tick(2 * 60_000 + 1)
      expect(await m.mesh.aiMeshPlan()).to.deep.equal({ ok: true })
      expect(m.forks).to.have.length(4)
    })
  })

  describe('keys and meshes the worker keeps', function () {
    async function store (m, msg) {
      const child = m.child()
      child.say(msg)
      await until(() => child.sent.some((sent) => sent.type === 'storage-reply' && sent.id === msg.id), `the reply to ${msg.id}`)
      const { type, id, ...reply } = child.sent.find((sent) => sent.type === 'storage-reply' && sent.id === msg.id)
      return reply
    }

    it('are kept in files under ai-mesh/state, by the names the mesh uses and no others', async function () {
      // No safe storage here, as on Linux without a keyring: plain files.
      setSealerForTests(null)
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.aiMeshPlan()
      const identity = { private: 'a'.repeat(64), public: 'b'.repeat(64) }
      const meshes = [{ secret: 'c'.repeat(64), name: 'Home', joinedAt: 1 }]
      expect(await store(m, { type: 'storage-get', id: 1, name: 'identity' })).to.deep.equal({ value: null })
      expect(await store(m, { type: 'storage-put', id: 2, name: 'identity', value: identity })).to.deep.equal({ value: true })
      expect(await store(m, { type: 'storage-put', id: 3, name: 'meshes', value: meshes })).to.deep.equal({ value: true })
      expect(await store(m, { type: 'storage-put', id: 4, name: 'reputation', value: { peers: {} } })).to.deep.equal({ value: true })
      expect(await store(m, { type: 'storage-get', id: 5, name: 'identity' })).to.deep.equal({ value: identity })
      expect(await store(m, { type: 'storage-get', id: 6, name: 'meshes' })).to.deep.equal({ value: meshes })
      // The devices the mesh has met, so one not reachable now shows offline.
      const devices = [{ id: 'd'.repeat(64), name: 'Phone', app: 'peersky-mobile/1.0.0', meshes: ['e'.repeat(64)], seenAt: 1 }]
      expect(await store(m, { type: 'storage-put', id: 7, name: 'devices', value: devices })).to.deep.equal({ value: true })
      expect(await store(m, { type: 'storage-get', id: 8, name: 'devices' })).to.deep.equal({ value: devices })
      // The meshes left, with their secrets, kept as the joined ones are.
      const left = [{ secret: 'f'.repeat(64), name: 'Old home', named: true, joinedAt: 1, leftAt: 2 }]
      expect(await store(m, { type: 'storage-put', id: 9, name: 'left', value: left })).to.deep.equal({ value: true })
      if (process.platform !== 'win32') expect((await stat(path.join(m.userData, 'ai-mesh', 'state', 'left.json'))).mode & 0o777).to.equal(0o600)

      const state = path.join(m.userData, 'ai-mesh', 'state')
      expect((await readdir(state)).sort()).to.deep.equal(['devices.json', 'identity.json', 'left.json', 'meshes.json', 'reputation.json'])
      expect(JSON.parse(await readFile(path.join(state, 'identity.json'), 'utf8'))).to.deep.equal(identity)
      if (process.platform !== 'win32') expect((await stat(path.join(state, 'meshes.json'))).mode & 0o777).to.equal(0o600)

      let id = 10
      for (const name of ['settings', '../identity', 'identity/../../escape', '../../../settings', '__proto__', 'constructor', '', null, 7]) {
        expect(await store(m, { type: 'storage-put', id: ++id, name, value: { x: 1 } }), String(name)).to.deep.equal({ error: 'Unknown state' })
        expect(await store(m, { type: 'storage-get', id: ++id, name }), String(name)).to.deep.equal({ error: 'Unknown state' })
      }
      expect((await readdir(state)).sort()).to.deep.equal(['devices.json', 'identity.json', 'left.json', 'meshes.json', 'reputation.json'])
      expect((await readdir(path.join(m.userData, 'ai-mesh'))).sort()).to.deep.equal(['state'])
    })

    it('are sealed with the system\'s safe storage where it has one', async function () {
      setSealerForTests({
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text, 'utf8').reverse(),
        decryptString: (buffer) => Buffer.from(buffer).reverse().toString('utf8')
      })
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.aiMeshPlan()
      const meshes = [{ secret: 'c'.repeat(64), name: 'Home', joinedAt: 1 }]
      expect(await store(m, { type: 'storage-put', id: 1, name: 'meshes', value: meshes })).to.deep.equal({ value: true })
      const text = await readFile(path.join(m.userData, 'ai-mesh', 'state', 'meshes.json'), 'utf8')
      expect(text).to.not.contain('c'.repeat(64))
      expect(JSON.parse(text)).to.have.property('peersky-sealed', 1)
      expect(await store(m, { type: 'storage-get', id: 2, name: 'meshes' })).to.deep.equal({ value: meshes })

      // A file this computer cannot open is an error, never a fresh start.
      setSealerForTests({ isEncryptionAvailable: () => true, encryptString: () => Buffer.from(''), decryptString: () => { throw new Error('locked') } })
      const { error } = await store(m, { type: 'storage-get', id: 3, name: 'meshes' })
      expect(error).to.match(/meshes\.json is locked/)
    })

    it('end up as the last one the worker sent, however fast it sends them', async function () {
      setSealerForTests(null)
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.aiMeshPlan()
      const child = m.child()
      // Leave one mesh and join another at once: each put carries the whole
      // list, so only the last one is right.
      for (let id = 1; id <= 10; id++) {
        child.say({ type: 'storage-put', id, name: 'meshes', value: [{ secret: String(id).repeat(64).slice(0, 64), pad: 'x'.repeat(id % 2 ? 50000 : 10) }] })
      }
      await until(() => child.sent.filter((msg) => msg.type === 'storage-reply').length === 10, 'ten replies')
      const saved = JSON.parse(await readFile(path.join(m.userData, 'ai-mesh', 'state', 'meshes.json'), 'utf8'))
      expect(saved[0].secret).to.equal('10'.repeat(32))
    })

    it('are answered to the worker that asked, never to the one after it', async function () {
      setSealerForTests(null)
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.aiMeshPlan()
      const first = m.child()
      first.say({ type: 'storage-put', id: 1, name: 'identity', value: { private: 'a'.repeat(64), public: 'b'.repeat(64) } })
      // It dies while the file is written, and a new worker starts. That one
      // counts its own asks from 1: the old answer would read as its own.
      first.exit(null, 'SIGSEGV')
      await m.mesh.aiMeshPlan()
      const second = m.child()
      expect(second).to.not.equal(first)
      await until(() => existsSync(path.join(m.userData, 'ai-mesh', 'state', 'identity.json')), 'the write')
      // Time for the write to finish and its answer to go out, if it would.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(second.sent.filter((msg) => msg.type === 'storage-reply')).to.deep.equal([])
      expect(first.sent.filter((msg) => msg.type === 'storage-reply')).to.deep.equal([])
    })

    it('go with Reset P2P data, and the downloaded models stay', async function () {
      const m = await loadMesh()
      await m.addModel()
      await mkdir(path.join(m.userData, 'ai-mesh', 'state'), { recursive: true })
      await writeFile(path.join(m.userData, 'ai-mesh', 'state', 'identity.json'), '{}')
      await m.mesh.resetAiMeshState()
      expect(existsSync(path.join(m.userData, 'ai-mesh', 'state'))).to.equal(false)
      expect(existsSync(path.join(m.userData, 'ai-mesh', 'models', 'index.json'))).to.equal(true)
      // Nothing there to remove is fine too.
      await m.mesh.resetAiMeshState()
    })
  })

  describe('settings', function () {
    it('become the worker\'s config', async function () {
      const aiMesh = {
        ...AI_MESH_DEFAULTS,
        enabled: true,
        name: 'Studio',
        shareStage: false,
        memoryLimitGB: 16,
        publicUse: true,
        publicTopic: 'club',
        mode: 'pipeline',
        contextLength: 16384,
        lambda: 2,
        alpha: 0.25,
        beta: 0.75,
        maxLatencyMs: 300,
        maxStageLatencyMs: 40,
        minTrust: 0.5,
        apiPort: 12345
      }
      const m = await loadMesh({ settings: { aiMesh } })
      expect(m.mesh.workerConfig()).to.deep.equal({
        dir: path.join(m.userData, 'ai-mesh'),
        llamaDir: m.mesh.llamaDir(),
        name: 'Studio',
        app: 'peersky-desktop/1.0.0',
        network: true,
        lanPort: 49801,
        share: { enabled: true, stage: false, memoryLimit: 16 * GiB },
        public: { enabled: true, use: true, serve: false, topic: 'club' },
        scheduler: {
          mode: 'pipeline',
          contextLength: 16384,
          weights: { lambda: 2, alpha: 0.25, beta: 0.75 },
          constraints: { maxLatencyMs: 300, maxStageLatencyMs: 40, minTrust: 0.5 }
        },
        contextLength: 16384,
        api: { port: 12345 },
        // Where the worker finds the picture engine and models, as AI Chat does.
        images: { dir: path.join(m.userData, 'ai-mesh', 'images'), sdDirs: m.mesh.imagesConfig().sdDirs, model: null },
        // Off until Share memory with my meshes is turned on.
        meshMemory: { share: false }
      })
      expect(m.mesh.imagesConfig().sdDirs.at(-1)).to.equal(path.join(m.userData, 'ai-mesh', 'cache', 'sd'))

      // With the mesh off: no network and no public mesh, whatever else is set.
      m.env.settings.aiMesh = { ...aiMesh, enabled: false }
      expect(m.mesh.workerConfig()).to.include({ network: false })
      expect(m.mesh.workerConfig().public).to.deep.equal({ enabled: false, use: true, serve: false, topic: 'club' })
      m.env.settings.aiMesh = { ...aiMesh, api: false, share: false, name: '' }
      expect(m.mesh.workerConfig()).to.include({ api: false, name: m.mesh.defaultDeviceName() })
      expect(m.mesh.workerConfig().share.enabled).to.equal(false)
      // No local API while AI is off or answers from another server: Settings
      // shows no Local API row then.
      m.env.settings.aiMesh = aiMesh
      for (const llm of [{ enabled: false, provider: 'builtin' }, { enabled: true, provider: 'custom' }]) {
        m.env.settings.llm = llm
        expect(m.mesh.workerConfig().api, JSON.stringify(llm)).to.equal(false)
      }
      m.env.settings.llm = { enabled: true, provider: 'builtin' }
      // A second profile or a test can take another LAN port.
      process.env.PEERSKY_MESH_LAN_PORT = '29801'
      expect(m.mesh.workerConfig().lanPort).to.equal(29801)
    })

    it('keep lending on battery by default', async function () {
      const m = await loadMesh({ battery: true, settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } } })
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-status')).to.include({ running: true, onBattery: true })
      expect(m.child().sent[0].config.share.enabled).to.equal(true)
    })

    it('stop lending while on battery when asked to, and lend again on power', async function () {
      const m = await loadMesh({ battery: true, settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true, pluggedInOnly: true } } })
      m.mesh.setupAiMeshIpc()
      // The status that starts the worker already knows the power state.
      expect(await m.handle('ai-mesh-status')).to.include({ running: true, onBattery: true })
      // And says why, for the person's other devices to show.
      expect(m.child().sent[0].config.share).to.deep.equal({ enabled: false, stage: true, memoryLimit: 0, why: 'battery' })

      // Plugged in: the running worker hears at once.
      m.power.onBattery = false
      m.power.emit('on-ac')
      await until(() => m.calls('configure').length === 1, 'the configure call')
      expect(m.calls('configure')[0].args[0].share).to.deep.equal({ enabled: true, stage: true, memoryLimit: 0 })

      // Lending on battery as well, when the person said so.
      m.env.settings.aiMesh = { ...AI_MESH_DEFAULTS, enabled: true, pluggedInOnly: false }
      m.power.onBattery = true
      m.power.emit('on-battery')
      await until(() => m.calls('configure').length === 2, 'the second configure call')
      expect(m.calls('configure')[1].args[0].share.enabled).to.equal(true)
      expect(m.calls('configure')[1].args[0].share.why).to.equal(undefined)
      // Lending turned off: off.
      expect(m.mesh.workerConfig({ ...m.env.settings, aiMesh: { ...m.env.settings.aiMesh, share: false } }).share.why).to.equal('off')
      // A power event that changes nothing sends nothing.
      m.power.emit('on-battery')
      await new Promise((resolve) => setImmediate(resolve))
      expect(m.calls('configure')).to.have.length(2)
    })

    it('reach the running worker when they change', async function () {
      const m = await loadMesh({ settings: { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } } })
      await m.mesh.warmupAiMesh()
      m.env.settings.aiMesh = { ...AI_MESH_DEFAULTS, enabled: true, name: 'Desk', publicServe: true, apiPort: 12000, mode: 'delegate' }
      await m.mesh.applyAiMeshSettings()
      const config = m.mesh.workerConfig()
      const calls = m.child().sent.filter((msg) => msg.type === 'call').map(({ method, args }) => [method, ...args])
      expect(calls).to.deep.equal([
        ['setNetwork', true],
        ['configure', { name: 'Desk', share: config.share, scheduler: config.scheduler, api: { port: 12000 }, contextLength: 8192, images: { model: null }, meshMemory: { share: false } }],
        ['setPublic', { enabled: true, use: false, serve: true, topic: '' }]
      ])
    })

    it('find llama.cpp in the app, or in vendor/llama for a development checkout', async function () {
      const m = await loadMesh({ packaged: true })
      const resourcesPath = process.resourcesPath
      process.resourcesPath = path.join(m.userData, 'Resources')
      try {
        expect(m.mesh.llamaDir()).to.equal(path.join(m.userData, 'Resources', 'llama'))
      } finally {
        if (resourcesPath === undefined) delete process.resourcesPath
        else process.resourcesPath = resourcesPath
      }
      m.app.isPackaged = false
      const vendor = path.resolve('vendor', 'llama', `${process.platform}-${process.arch}`)
      // Fetched with npm run fetch:llama, or downloaded by the SDK on first use.
      expect(m.mesh.llamaDir()).to.equal(existsSync(vendor) ? vendor : null)
    })
  })

  describe('mesh memory', function () {
    it('is shared only with AI, LLM Memory, the AI mesh and its own switch on', async function () {
      const on = { llm: { enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: true }, aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } }
      const m = await loadMesh({ settings: on })
      expect(m.mesh.workerConfig().meshMemory).to.deep.equal({ share: true })
      expect(meshMemoryOn(on)).to.equal(true)
      for (const off of [
        { ...on, llm: { ...on.llm, enabled: false } },
        { ...on, llm: { ...on.llm, memoryEnabled: false } },
        { ...on, llm: { ...on.llm, meshMemory: false } },
        { ...on, llm: { ...on.llm, meshMemory: 'yes' } },
        { ...on, aiMesh: { ...on.aiMesh, enabled: false } }
      ]) {
        expect(m.mesh.workerConfig(off).meshMemory, JSON.stringify(off)).to.deep.equal({ share: false })
      }
      // Turned off while the worker runs: it hears so with the other settings.
      await m.mesh.warmupAiMesh()
      m.env.settings = { ...on, llm: { ...on.llm, meshMemory: false } }
      await m.mesh.applyAiMeshSettings()
      expect(m.calls('configure').at(-1).args[0].meshMemory).to.deep.equal({ share: false })
    })

    it('answers another device\'s question from llm.json only while it is shared, and only to its own worker', async function () {
      const on = { llm: { enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: true }, aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } }
      const m = await loadMesh({ settings: on })
      await m.mesh.warmupAiMesh()
      const child = m.child()
      child.say({ type: 'memory-search', id: 7, query: 'p2pmd', limit: 99, from: 'Phone' })
      await until(() => child.sent.some((msg) => msg.type === 'memory-reply'), 'the memory reply')
      expect(child.sent.find((msg) => msg.type === 'memory-reply')).to.deep.equal({ type: 'memory-reply', id: 7, value: [{ text: 'From llm.json', role: 'user', app: 'p2pmd' }] })
      expect(m.env.shared).to.deep.equal([{ query: 'p2pmd', limit: 16 }])
      // Off: nothing is read, and the answer is empty.
      m.env.settings = { ...on, llm: { ...on.llm, meshMemory: false } }
      child.say({ type: 'memory-search', id: 8, query: 'p2pmd' })
      await until(() => child.sent.some((msg) => msg.type === 'memory-reply' && msg.id === 8), 'the second reply')
      expect(child.sent.find((msg) => msg.id === 8 && msg.type === 'memory-reply').value).to.deep.equal([])
      expect(m.env.shared).to.have.length(1)
    })

    it('asks the other devices only with its own switch on, through a worker already running, and never starts one for it', async function () {
      const on = { llm: { enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: true }, aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } }
      const m = await loadMesh({ settings: on, answers: { askMemory: (args) => ({ items: [{ text: args.query, device: { id: 'b'.repeat(64), name: 'Studio' } }], devices: [] }) } })
      expect(await m.mesh.aiMeshAskMemory('what did I do')).to.deep.equal({ items: [], devices: [] })
      expect(m.forks).to.have.length(0)
      await m.mesh.warmupAiMesh()
      const got = await m.mesh.aiMeshAskMemory('x'.repeat(900))
      expect(got.items[0].text).to.have.length(500)
      // Its own switch off: out of the pool, so nothing is asked.
      m.env.settings = { ...on, llm: { ...on.llm, meshMemory: false } }
      expect(await m.mesh.aiMeshAskMemory('what did I do')).to.deep.equal({ items: [], devices: [], reason: 'off' })
      // AI off, or LLM Memory off: nothing is asked.
      for (const llm of [{ ...on.llm, enabled: false }, { ...on.llm, memoryEnabled: false }]) {
        m.env.settings = { ...on, llm }
        expect(await m.mesh.aiMeshAskMemory('what did I do')).to.deep.equal({ items: [], devices: [], reason: 'off' })
      }
      expect(m.calls('askMemory')).to.have.length(1)
    })
  })

  describe('quitting', function () {
    it('stops the worker, and kills it when it does not stop within 2 s', async function () {
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.shutdownAiMesh()
      expect(m.forks).to.have.length(0)

      await m.mesh.aiMeshPlan()
      await m.mesh.shutdownAiMesh()
      expect(m.forks[0].child.sent.at(-1)).to.deep.equal({ type: 'stop' })
      expect(m.forks[0].child.signals).to.deep.equal([])

      m.env.answers.ignoreStop = true
      await m.mesh.aiMeshPlan()
      clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      const shutdown = m.mesh.shutdownAiMesh()
      await until(() => m.forks[1].child.sent.at(-1).type === 'stop', 'the stop message')
      clock.tick(2000)
      await shutdown
      expect(m.forks[1].child.signals).to.deep.equal(['SIGKILL'])
    })
  })

  // AI off in Settings means off: nothing of the mesh runs, so this computer
  // lends to no device, joins none and serves no local API. The models stay.
  describe('with AI off', function () {
    const meshOn = { aiMesh: { ...AI_MESH_DEFAULTS, enabled: true } }

    it('starts nothing, the mesh turned on or not', async function () {
      const m = await loadMesh({ settings: { ...meshOn, llm: { enabled: false, provider: 'builtin' } } })
      await m.addModel()
      m.mesh.setupAiMeshIpc()
      expect(await m.mesh.shouldRun()).to.equal(false)
      await m.mesh.warmupAiMesh()
      await m.mesh.applyAiMeshSettings()
      expect(await m.handle('ai-mesh-status')).to.include({ running: false, idle: true, error: null })
      expect(m.forks).to.have.length(0)
    })

    it('refuses to join, create, invite or chat, before any worker starts', async function () {
      const m = await loadMesh({ settings: { ...meshOn, llm: { enabled: false, provider: 'builtin' } } })
      m.mesh.setupAiMeshIpc()
      for (const [channel, arg] of [['ai-mesh-join', CODE], ['ai-mesh-create', 'Home'], ['ai-mesh-invite', 'x'], ['ai-mesh-models-recommended']]) {
        const error = await rejection(m.handle(channel, arg))
        expect(error.message, channel).to.equal(m.mesh.AI_OFF)
      }
      expect((await rejection(m.handle('ai-mesh-mark', 'b'.repeat(64), 'never'))).message).to.equal(m.mesh.AI_OFF)
      expect((await rejection(m.handle('ai-mesh-forget-device', 'b'.repeat(64)))).message).to.equal(m.mesh.AI_OFF)
      const chat = await rejection(m.mesh.aiMeshChat({ messages }).next())
      expect(chat.code).to.equal('ERR_AI_OFF')
      expect(m.forks).to.have.length(0)
    })

    it('stops a running worker when AI goes off, and starts it again when it is back', async function () {
      const m = await loadMesh({ settings: meshOn })
      await m.addModel()
      m.mesh.setupAiMeshIpc()
      expect(await m.handle('ai-mesh-status')).to.include({ running: true })
      expect(m.env.aiListeners).to.have.length(1)
      m.env.settings.llm = { enabled: false, provider: 'builtin' }
      m.env.aiListeners[0](false)
      await until(() => m.forks[0].child.exitCode !== null, 'the worker to stop')
      expect(m.forks[0].child.sent.at(-1).type).to.equal('stop')
      expect(await m.handle('ai-mesh-status')).to.include({ running: false, idle: true, error: null })
      // Off and on again, many times: never "failed several times".
      for (let i = 0; i < 4; i++) {
        m.env.settings.llm = { enabled: true, provider: 'builtin' }
        m.env.aiListeners[0](true)
        await until(() => m.forks.length === i + 2 && m.child().sent.some((msg) => msg.type === 'start'), 'the worker to start again')
        expect(await m.handle('ai-mesh-status')).to.include({ running: true, error: null })
        m.env.settings.llm = { enabled: false, provider: 'builtin' }
        m.env.aiListeners[0](false)
        await until(() => m.child().exitCode !== null, 'the worker to stop again')
      }
      // The models stay where they are.
      expect(existsSync(path.join(m.userData, 'ai-mesh', 'models', 'index.json'))).to.equal(true)
    })
  })

  describe('events from the worker', function () {
    it('reach the Settings pages and no others', async function () {
      const m = await loadMesh({ answers: { plan: {} } })
      await m.mesh.aiMeshPlan()
      const progress = { repo: 'unsloth/Qwen3.5-0.8B-GGUF', quant: 'Q4_0', received: 50, total: 100 }
      m.child().say({ type: 'event', name: 'download', data: progress })
      m.child().say({ type: 'event', name: 'update' })
      m.child().say({ type: 'event', name: 'engine', data: { model: 'x', state: 'ready', error: null } })
      await until(() => m.settingsPage.received.length === 4, 'the events')
      expect(m.settingsPage.received).to.deep.equal([
        ['ai-mesh-update', { running: true }],
        ['ai-mesh-download', progress],
        ['ai-mesh-update', { running: true, event: 'update' }],
        ['ai-mesh-update', { running: true, event: 'engine' }]
      ])
      expect(m.otherPage.received).to.deep.equal([])
      expect(m.closedPage.received).to.deep.equal([])
      expect(m.lookalikePage.received).to.deep.equal([])
    })
  })
})
