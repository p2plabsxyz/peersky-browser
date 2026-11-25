// The AI memory holds every chat with the AI. PeerSky's own pages read and
// change it; an app added under peersky://myapps came from somewhere else, as
// did every website, so neither may read it or clear it.

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, readFile } from 'fs/promises'
import esmock from 'esmock'

const NORMAL = { name: 'normal' }
const INCOGNITO = { name: 'incognito' }

async function loadMemory ({ settings = { llm: { enabled: true, memoryEnabled: true } }, ask = async () => ({ items: [], devices: [] }) } = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-llm-memory-'))
  const handlers = new Map()
  const env = { settings, asked: [] }
  // .p: the mesh, imported when a page asks the other devices.
  const memory = await esmock.strict.p('../../src/llm/memory.js', {
    '../../src/settings-manager.js': { default: { get settings () { return env.settings } } },
    '../../src/session.js': { getIncognitoSession: () => INCOGNITO },
    '../../src/llm/mesh.js': { aiMeshAskMemory: async (question) => { env.asked.push(question); return ask(question) } }
  }, {
    electron: {
      app: { getPath: () => userData },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }
    }
  })
  const call = (url, channel, arg, session = NORMAL) => handlers.get(channel)({ senderFrame: url === null ? null : { url }, sender: { session } }, arg)
  call.memory = memory
  call.env = env
  return call
}

const CHANNELS = ['llm-memory-add', 'llm-memory-list', 'llm-memory-list-sessions', 'llm-memory-clear', 'llm-memory-enabled', 'llm-memory-devices', 'llm-memory-devices-on']

describe('the AI memory', function () {
  it("answers PeerSky's own pages", async function () {
    const call = await loadMemory()
    const entry = { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'a private question' }
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-add', entry)).ok).to.equal(true)
    expect((await call('peersky://p2p/p2pmd/', 'llm-memory-list', { sessionId: 's1' })).map((item) => item.content)).to.deep.equal(['a private question'])
    expect(await call('peersky://settings/', 'llm-memory-enabled')).to.equal(true)
  })

  it('refuses an app added under peersky://myapps, a website, and a frame that is gone', async function () {
    const call = await loadMemory()
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'a private question' })
    for (const url of ['peersky://myapps/notes/index.html', 'peersky://MyApps/notes/', 'https://site.example/', `hyper://${'a'.repeat(52)}/`, 'file:///tmp/page.html', null]) {
      for (const channel of CHANNELS) {
        let error = null
        try {
          await call(url, channel, {})
        } catch (caught) {
          error = caught
        }
        expect(error?.message, `${channel} from ${url}`).to.equal('Forbidden')
      }
    }
    // The refused clears cleared nothing.
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).to.have.length(1)
  })

  it('is handed by the preload to none but PeerSky\'s own pages', async function () {
    const preload = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.match(/if \(pageProtocol === 'peersky:' && !isUserP2PApp\) \{\s*contextBridge\.exposeInMainWorld\('llmMemory'/)
    expect(preload.match(/exposeInMainWorld\('llmMemory'/g)).to.have.length(1)
  })

  it('asks the other devices for PeerSky\'s own pages only, never with AI, memory, the AI mesh or its own switch off, nor from incognito', async function () {
    const studio = { id: 'b'.repeat(64), name: 'Studio' }
    const on = { llm: { enabled: true, memoryEnabled: true, meshMemory: true }, aiMesh: { enabled: true } }
    const call = await loadMemory({ settings: on, ask: async () => ({ items: [{ text: 'Wrote the checklist', role: 'assistant', app: 'p2pmd', at: 1, device: studio }], devices: [] }) })
    const got = await call('peersky://p2p/ai-chat/', 'llm-memory-devices', { question: 'What did I do in P2PMD?' })
    expect(got).to.deep.equal({ items: [{ text: 'Wrote the checklist', role: 'assistant', app: 'p2pmd', at: 1, device: studio }] })
    expect(call.env.asked).to.deep.equal(['What did I do in P2PMD?'])
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-devices', { question: 'again' }, INCOGNITO)).to.deep.equal({ items: [], reason: 'incognito' })
    for (const [settings, reason] of [
      [{ ...on, llm: { enabled: false, memoryEnabled: true, meshMemory: true } }, 'ai_off'],
      [{ ...on, llm: { enabled: true, memoryEnabled: false, meshMemory: true } }, 'memory_disabled'],
      [{ ...on, aiMesh: { enabled: false } }, 'mesh_off'],
      // "Share memory with my meshes" off: this computer is out of the pool,
      // so it asks no one though the others share.
      [{ ...on, llm: { enabled: true, memoryEnabled: true, meshMemory: false } }, 'mesh_memory_off'],
      [{ ...on, llm: { enabled: true, memoryEnabled: true } }, 'mesh_memory_off'],
      [{ ...on, llm: { enabled: true, memoryEnabled: true, meshMemory: 'yes' } }, 'mesh_memory_off']
    ]) {
      call.env.settings = settings
      expect(await call('peersky://p2p/ai-chat/', 'llm-memory-devices', { question: 'x' })).to.deep.equal({ items: [], reason })
      // AI Chat says it asks them only when it does.
      expect(await call('peersky://p2p/ai-chat/', 'llm-memory-devices-on')).to.equal(false)
    }
    expect(call.env.asked).to.have.length(1)
    call.env.settings = on
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-devices-on')).to.equal(true)
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-devices-on', undefined, INCOGNITO)).to.equal(false)
    expect(call.env.asked).to.have.length(1)
    // A question that is not text asks with nothing.
    call.env.settings = on
    await call('peersky://p2p/ai-chat/', 'llm-memory-devices', { question: { a: 1 } })
    expect(call.env.asked.at(-1)).to.equal('')
  })

  it('shares what bears on another device\'s question, read from llm.json when asked, and nothing while it is off', async function () {
    const on = { llm: { enabled: true, memoryEnabled: true, meshMemory: true }, aiMesh: { enabled: true } }
    const call = await loadMemory({ settings: on })
    const ts = '2026-11-22T05:57:00.000Z'
    await call('peersky://p2p/p2pmd/', 'llm-memory-add', { appId: 'p2pmd', sessionId: 'n1', role: 'user', content: 'Write the release checklist', ts })
    await call('peersky://p2p/p2pmd/', 'llm-memory-add', { appId: 'p2pmd', sessionId: 'n1', role: 'assistant', content: '1. Tag the release', ts })
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'user', content: 'Plan a hike near Pune', ts: '2026-11-22T06:10:00.000Z' })
    const items = await call.memory.sharedMemory({ query: 'What did I work on in P2PMD on my Mac?' })
    expect(items).to.deep.equal([
      { text: 'Write the release checklist', role: 'user', app: 'p2pmd', at: Date.parse(ts) },
      { text: '1. Tag the release', role: 'assistant', app: 'p2pmd', at: Date.parse(ts) }
    ])
    // Off in any of its ways: nothing.
    for (const settings of [
      { ...on, llm: { ...on.llm, meshMemory: false } },
      { ...on, llm: { ...on.llm, memoryEnabled: false } },
      { ...on, llm: { ...on.llm, enabled: false } },
      { ...on, aiMesh: { enabled: false } }
    ]) {
      call.env.settings = settings
      expect(await call.memory.sharedMemory({ query: 'P2PMD' }), JSON.stringify(settings)).to.deep.equal([])
    }
    // Clear memory clears what is shared.
    call.env.settings = on
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', {})
    expect(await call.memory.sharedMemory({ query: 'P2PMD' })).to.deep.equal([])
  })
})
