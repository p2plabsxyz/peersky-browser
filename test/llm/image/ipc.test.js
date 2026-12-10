// The picture channels (src/llm/image/ipc.js): AI Chat may make pictures and
// stop them, Settings may manage the models, and no other page gets either.
// Electron, the engine and the model folder are fakes.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'
import esmock from 'esmock'

const CHANNELS = ['ai-image-status', 'ai-image-generate', 'ai-image-cancel', 'ai-image-models-download', 'ai-image-models-cancel', 'ai-image-models-remove']
const GiB = 1024 ** 3

function fakePage (url) {
  const page = new EventEmitter()
  page.url = url
  page.sent = []
  page.destroyed = false
  page.send = (channel, data) => page.sent.push([channel, data])
  page.isDestroyed = () => page.destroyed
  page.getURL = () => page.url
  return page
}

const from = (page) => ({ senderFrame: { url: page.url }, sender: page })

// memory: what this computer has, whatever the machine the tests run on (a
// CI Mac has 7 GB, under what FLUX.2 klein 4B needs).
async function load ({ settings = {}, installed = ['sdxs-512'], engineRun = null, support = { ok: true, key: 'darwin-arm64' }, memory = 16 * GiB } = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-image-ipc-'))
  const handlers = new Map()
  const chat = fakePage('peersky://p2p/ai-chat/')
  const settingsPage = fakePage('peersky://settings/llm')
  const env = {
    settings: { llm: { enabled: true, provider: 'builtin' }, ...settings },
    generated: [],
    downloads: [],
    removed: [],
    engineRun,
    aiListeners: []
  }
  class FakeModels extends EventEmitter {
    constructor ({ dir, get }) {
      super()
      env.modelsDir = dir
      this.get = get
    }

    async list ({ memory }) {
      return [['sdxs-512', 2], ['flux2-klein-4b', 8], ['z-image-turbo', 10]].map(([id, need]) => ({ id, need: need * GiB, fits: need * GiB <= memory, installed: installed.includes(id), downloading: null }))
    }

    async download (id) {
      env.downloads.push(id)
      this.emit('progress', { id, received: 5, total: 10 })
      return { id, installed: true }
    }

    cancel (id) { return env.downloads.includes(id) }
    async discard (id) { env.discarded = [...(env.discarded || []), id]; return env.downloads.includes(id) }
    async remove (id) { env.removed.push(id); return { id, installed: false } }
    async close () {}
  }
  const fakeOs = { ...os, totalmem: () => memory }
  // strict: the real modules behind these, which load Electron, never load.
  const ipc = await esmock.strict('../../../src/llm/image/ipc.js', {
    'node:os': { ...fakeOs, default: fakeOs },
    electron: {
      app: { getPath: () => userData, isPackaged: false },
      ipcMain: { handle: (channel, fn) => { if (handlers.has(channel)) throw new Error('twice'); handlers.set(channel, fn) } },
      net: { request: () => { throw new Error('no network in tests') } },
      webContents: { getAllWebContents: () => [chat, settingsPage, fakePage('https://example.com/'), fakePage('peersky://settings-evil/')] }
    },
    '../../../src/settings-manager.js': { default: { get settings () { return env.settings }, onAiChange: (fn) => env.aiListeners.push(fn) } },
    // Told when a picture model comes or goes, so the AI mesh worker lists it.
    '../../../src/llm/mesh.js': { applyAiMeshSettings: async () => { env.meshTold = (env.meshTold || 0) + 1 } },
    '../../../src/llm/search.js': { onlyThroughProxy: async () => false, resolvesPublic: async () => true },
    '../../../src/llm/image/models.js': { ImageModels: FakeModels },
    '../../../src/llm/image/binaries.js': {
      sdSupport: () => support,
      findSd: async () => ({ cli: '/sd/sd-cli' }),
      ensureSd: async () => ({ cli: '/sd/sd-cli' })
    },
    '../../../src/llm/image/engine.js': {
      // What a crash left in the temporary folder is cleared as PeerSky starts.
      sweepImageTmp: async (dir) => { env.swept = (env.swept || []).concat(dir); return 0 },
      createImageEngine: () => (env.engines = (env.engines || 0) + 1) && ({
        busy: () => false,
        stopAll: () => {},
        async generate (input, { signal, onProgress, timeout }) {
          env.generated.push({ input, signal, timeout })
          onProgress({ phase: 'start', seed: 7, width: 512, height: 512, steps: 1 })
          onProgress({ phase: 'steps', step: 1, steps: 1 })
          if (env.engineRun) return env.engineRun(input, signal)
          // A buffer that is a view on a bigger one, as Node's pool gives.
          const big = Buffer.alloc(64, 0xee)
          Buffer.from('PNGBYTES').copy(big, 8)
          return big.subarray(8, 16)
        }
      })
    }
  })
  ipc.setupAiImageIpc({ session: { id: 'browser' }, logIn: null })
  const call = (channel, page, ...args) => handlers.get(channel)(from(page), ...args)
  const rejection = (p) => p.then(() => null, (e) => e)
  return { ipc, env, handlers, chat, settingsPage, call, rejection, cleanup: () => rm(userData, { recursive: true, force: true }), userData }
}

describe('AI pictures: IPC', function () {
  let m
  afterEach(async () => { await m?.cleanup() })

  it('registers its channels once, and keeps models beside the AI mesh', async () => {
    m = await load()
    expect([...m.handlers.keys()].sort()).to.deep.equal([...CHANNELS].sort())
    m.ipc.setupAiImageIpc({})
    expect(m.handlers.size).to.equal(CHANNELS.length)
    // Once, as it starts: the folders a picture left when PeerSky crashed.
    expect(m.env.swept).to.deep.equal([os.tmpdir()])
    await m.call('ai-image-status', m.chat)
    expect(m.env.modelsDir).to.equal(path.join(m.userData, 'ai-mesh', 'images'))
  })

  it('makes pictures for AI Chat only', async () => {
    m = await load()
    for (const url of ['https://example.com/', 'peersky://settings/llm', 'peersky://p2p/ai-chat-evil/', 'peersky://p2p/peerpad/', 'peersky://myapps/ai-chat/', 'file:///ai-chat/index.html', 'hyper://abc/ai-chat/']) {
      const err = await m.rejection(m.call('ai-image-generate', fakePage(url), { job: 'j1', prompt: 'a cat' }))
      expect(err?.message, url).to.equal(m.ipc.NOT_ALLOWED)
      const cancel = await m.rejection(m.call('ai-image-cancel', fakePage(url), 'j1'))
      expect(cancel?.message, url).to.equal(m.ipc.NOT_ALLOWED)
    }
    const noFrame = await m.rejection(m.handlers.get('ai-image-generate')({ senderFrame: null, sender: m.chat }, { job: 'j1', prompt: 'a cat' }))
    expect(noFrame?.message).to.equal(m.ipc.NOT_ALLOWED)
    expect(m.env.generated).to.have.length(0)
  })

  it('makes none while AI is off', async () => {
    m = await load({ settings: { llm: { enabled: false } } })
    const err = await m.rejection(m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a cat' }))
    expect(err?.message).to.equal(m.ipc.AI_OFF)
    // Nor tells AI Chat what it could make, nor downloads a model for Settings,
    // which may still see and remove what is here.
    expect((await m.rejection(m.call('ai-image-status', m.chat)))?.message).to.equal(m.ipc.AI_OFF)
    expect((await m.rejection(m.call('ai-image-models-download', m.settingsPage, 'sdxs-512')))?.message).to.equal(m.ipc.AI_OFF)
    expect(m.env.downloads).to.deep.equal([])
    await m.call('ai-image-status', m.settingsPage)
    await m.call('ai-image-models-remove', m.settingsPage, 'sdxs-512')
    expect(m.env.removed).to.deep.equal(['sdxs-512'])
  })

  it('stops a picture being made when AI goes off', async () => {
    let stopped = null
    m = await load({ engineRun: (input, signal) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => { stopped = true; reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })) }) }) })
    const making = m.rejection(m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a cat' }))
    const deadline = performance.now() + 5000
    while (m.env.generated.length === 0 && performance.now() < deadline) await new Promise((resolve) => setImmediate(resolve))
    m.env.settings.llm = { enabled: false }
    m.env.aiListeners[0](false)
    expect((await making)?.message).to.match(/Stopped/)
    expect(stopped).to.equal(true)
  })

  it('refuses arguments of the wrong kind before anything runs', async () => {
    m = await load()
    const bad = [
      null, 'a cat', [], { prompt: 'a cat' },
      { job: '../x', prompt: 'a cat' },
      { job: 'j', prompt: { toString: () => 'a cat' } },
      { job: 'j', prompt: 'x'.repeat(9000) },
      { job: 'j', prompt: 'a cat', negativePrompt: 5 },
      { job: 'j', prompt: 'a cat', width: '512' },
      { job: 'j', prompt: 'a cat', steps: NaN },
      { job: 'j', prompt: 'a cat', seed: Infinity },
      { job: 'j', prompt: 'a cat', model: '../../models/x' },
      { job: 'j', prompt: 'a cat', model: 'sd-turbo' }
    ]
    for (const args of bad) {
      const err = await m.rejection(m.call('ai-image-generate', m.chat, args))
      expect(err, JSON.stringify(args)).to.be.an('error')
    }
    expect(m.env.generated).to.have.length(0)
  })

  it('hands back a copy of the PNG bytes, and progress to the page that asked', async () => {
    m = await load()
    const r = await m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a cat', width: 512, height: 512 })
    expect(r.png).to.be.instanceOf(Uint8Array)
    expect(Buffer.from(r.png).toString()).to.equal('PNGBYTES')
    // Only the picture's bytes, not the buffer under it.
    expect(r.png.buffer.byteLength).to.equal(8)
    expect(r).to.include({ mime: 'image/png', model: 'sdxs-512', seed: 7, width: 512, height: 512, steps: 1 })
    expect(m.env.generated[0].input).to.include({ model: 'sdxs-512', prompt: 'a cat', width: 512, height: 512 })
    expect(m.chat.sent.filter(([c]) => c === 'ai-image-progress').map(([, d]) => d)).to.deep.include({ job: 'j1', phase: 'steps', step: 1, steps: 1 })
    expect(m.settingsPage.sent.filter(([c]) => c === 'ai-image-progress')).to.have.length(0)
  })

  it('uses the model chosen in Settings while it is here, else the biggest one here that fits', async () => {
    m = await load({ installed: ['sdxs-512', 'flux2-klein-4b'], settings: { llm: { enabled: true, imageModel: 'z-image-turbo' } } })
    await m.call('ai-image-generate', m.chat, { job: 'a', prompt: 'a cat' })
    expect(m.env.generated[0].input.model).to.equal('flux2-klein-4b')
    m.env.settings.llm.imageModel = 'sdxs-512'
    await m.call('ai-image-generate', m.chat, { job: 'b', prompt: 'a cat' })
    expect(m.env.generated[1].input.model).to.equal('sdxs-512')
    // On a computer FLUX.2 klein 4B is too big for, the one that fits.
    const small = await load({ installed: ['sdxs-512', 'flux2-klein-4b'], settings: { llm: { enabled: true, imageModel: 'z-image-turbo' } }, memory: 7 * GiB })
    try {
      await small.call('ai-image-generate', small.chat, { job: 'c', prompt: 'a cat' })
      expect(small.env.generated[0].input.model).to.equal('sdxs-512')
    } finally {
      await small.cleanup()
    }
    await m.cleanup()
    m = await load({ installed: [] })
    const err = await m.rejection(m.call('ai-image-generate', m.chat, { job: 'c', prompt: 'a cat' }))
    expect(err).to.have.property('code', 'ERR_NO_MODEL')
  })

  it('lets only the page that asked stop a picture, and stops it when that page goes', async () => {
    let finish
    m = await load({ engineRun: (input, signal) => new Promise((resolve, reject) => { finish = resolve; signal.addEventListener('abort', () => reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))) }) })
    const other = fakePage('peersky://p2p/ai-chat/')
    const run = m.rejection(m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a cat' }))
    await new Promise((resolve) => setImmediate(resolve))
    expect(await m.call('ai-image-cancel', other, 'j1')).to.equal(false)
    const twice = await m.rejection(m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a dog' }))
    expect(twice?.message).to.match(/already/)
    expect(await m.call('ai-image-cancel', m.chat, 'j1')).to.equal(true)
    expect(await run).to.have.property('code', 'ERR_ABORTED')
    expect(finish).to.be.a('function')

    const gone = m.rejection(m.call('ai-image-generate', m.chat, { job: 'j2', prompt: 'a cat' }))
    await new Promise((resolve) => setImmediate(resolve))
    m.chat.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(await gone).to.have.property('code', 'ERR_ABORTED')
    const closed = m.rejection(m.call('ai-image-generate', m.chat, { job: 'j3', prompt: 'a cat' }))
    await new Promise((resolve) => setImmediate(resolve))
    m.chat.emit('destroyed')
    expect(await closed).to.have.property('code', 'ERR_ABORTED')
    // Listeners are taken off once a picture ends.
    expect(m.chat.listenerCount('destroyed')).to.equal(0)
    expect(m.chat.listenerCount('did-start-navigation')).to.equal(0)
  })

  it('tells a page what failed, never the engine output or a path', async () => {
    m = await load({ engineRun: async () => { throw Object.assign(new Error('The picture could not be made'), { code: 'ERR_ENGINE_FAILED', reason: '/Users/me/models/x.gguf', exitCode: 3 }) } })
    const err = await m.rejection(m.call('ai-image-generate', m.chat, { job: 'j1', prompt: 'a cat' }))
    expect(err.message).to.equal('The picture could not be made')
    expect(err.code).to.equal('ERR_ENGINE_FAILED')
    expect(err).to.not.have.property('reason')
    expect(err).to.not.have.property('exitCode')
  })

  it('manages models for Settings only, and tells Settings pages how downloads go', async () => {
    m = await load()
    for (const channel of ['ai-image-models-download', 'ai-image-models-cancel', 'ai-image-models-remove']) {
      for (const page of [m.chat, fakePage('https://example.com/'), fakePage('peersky://settings-evil/')]) {
        const err = await m.rejection(m.call(channel, page, 'sdxs-512'))
        expect(err?.message, `${channel} ${page.url}`).to.equal('Forbidden')
      }
      const unknown = await m.rejection(m.call(channel, m.settingsPage, '../x'))
      expect(unknown?.message).to.match(/Not a picture model/)
    }
    expect(await m.call('ai-image-models-download', m.settingsPage, { id: 'flux2-klein-4b' })).to.deep.equal({ id: 'flux2-klein-4b', installed: true })
    expect(m.settingsPage.sent).to.deep.include(['ai-image-download', { id: 'flux2-klein-4b', received: 5, total: 10 }])
    expect(m.settingsPage.sent).to.deep.include(['ai-image-download', { id: 'flux2-klein-4b', done: true }])
    expect(m.chat.sent.filter(([c]) => c === 'ai-image-download')).to.have.length(0)
    await m.call('ai-image-models-remove', m.settingsPage, 'sdxs-512')
    expect(m.env.removed).to.deep.equal(['sdxs-512'])
    // Cancel from Settings leaves nothing of the download behind.
    expect(await m.call('ai-image-models-cancel', m.settingsPage, 'flux2-klein-4b')).to.equal(true)
    expect(m.env.discarded).to.deep.equal(['flux2-klein-4b'])
  })

  it('tells the AI mesh worker when a picture model comes or goes', async () => {
    m = await load()
    const told = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); return m.env.meshTold || 0 }
    expect(await told()).to.equal(0)
    await m.call('ai-image-models-download', m.settingsPage, 'flux2-klein-4b')
    expect(await told()).to.equal(1)
    await m.call('ai-image-models-remove', m.settingsPage, 'flux2-klein-4b')
    expect(await told()).to.equal(2)
    // A refused call tells nothing.
    await m.rejection(m.call('ai-image-models-remove', m.chat, 'sdxs-512'))
    expect(await told()).to.equal(2)
  })

  it('makes the mesh worker\'s pictures with the same engine, one queue for the computer', async () => {
    m = await load({ installed: ['sdxs-512', 'flux2-klein-4b'] })
    const progress = []
    const out = await m.ipc.generateImage({ prompt: 'a boat', width: 512, height: 512 }, { onProgress: (e) => progress.push(e), timeout: 5000 })
    expect(Buffer.from(out.png).toString()).to.equal('PNGBYTES')
    expect(out).to.include({ mime: 'image/png', model: 'flux2-klein-4b', seed: 7 })
    expect(m.env.generated[0].input).to.include({ prompt: 'a boat', model: 'flux2-klein-4b' })
    expect(m.env.generated[0].timeout).to.equal(5000)
    expect(progress.map((e) => e.phase)).to.deep.equal(['start', 'steps'])
    // It goes through the engine AI Chat uses, not one of its own.
    await m.call('ai-image-generate', m.chat, { job: 'j', prompt: 'a cat', model: 'sdxs-512' })
    expect(m.env.engines).to.equal(1)
    for (const bad of [null, { prompt: 5 }, { prompt: 'x', model: 'other' }, { prompt: 'x', width: '512' }]) {
      expect(await m.rejection(m.ipc.generateImage(bad)), JSON.stringify(bad)).to.be.an('error')
    }
    expect(m.env.generated).to.have.length(2)
  })

  it('lists the picture models here that fit, for the mesh worker', async () => {
    m = await load({ installed: ['sdxs-512', 'z-image-turbo'] })
    const fits = await m.ipc.installedImageModels()
    expect(fits.map((x) => x.id)).to.deep.equal(['sdxs-512', 'z-image-turbo'])
    const small = await load({ installed: ['sdxs-512', 'z-image-turbo'], memory: 8 * GiB })
    try {
      expect((await small.ipc.installedImageModels()).map((x) => x.id)).to.deep.equal(['sdxs-512'])
    } finally {
      await small.cleanup()
    }
  })

  it('says whether a picture can be made, for the intent check', async () => {
    m = await load({ installed: [] })
    expect(await m.ipc.canMakePictures()).to.equal(false)
    await m.cleanup()
    m = await load({ installed: ['sdxs-512'] })
    expect(await m.ipc.canMakePictures()).to.equal(true)
  })

  it('tells AI Chat and Settings alike why this computer cannot make pictures', async () => {
    m = await load({ support: { ok: false, key: 'darwin-arm64', reason: 'os-too-old' } })
    for (const page of [m.chat, m.settingsPage]) {
      expect(await m.call('ai-image-status', page)).to.include({ available: false, reason: 'os-too-old', message: 'Making pictures needs macOS 26 or later. Update macOS to use it.' })
    }
    expect(await m.ipc.canMakePictures()).to.equal(false)
    await m.cleanup()
    m = await load()
    expect(await m.call('ai-image-status', m.chat)).to.include({ available: true, reason: null, message: null })
  })

  it('answers status to AI Chat and Settings only', async () => {
    m = await load({ installed: ['sdxs-512'] })
    const status = await m.call('ai-image-status', m.chat)
    expect(status).to.include({ available: true, reason: null, selected: 'sdxs-512', busy: false })
    expect(status.models.map((x) => x.id)).to.deep.equal(['sdxs-512', 'flux2-klein-4b', 'z-image-turbo'])
    expect(await m.call('ai-image-status', m.settingsPage)).to.have.property('available', true)
    const err = await m.rejection(m.call('ai-image-status', fakePage('https://example.com/')))
    expect(err?.message).to.equal('Forbidden')
  })
})
