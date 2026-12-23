// The AI memory holds every chat with the AI. PeerSky's own pages read and
// change it; an app added under peersky://myapps came from somewhere else, as
// did every website, so neither may read it or clear it.

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, readFile, writeFile } from 'fs/promises'
import esmock from 'esmock'
import * as sealedFile from '../../src/backup/sealed-file.js'

const { isSealedText, setSealerForTests } = sealedFile

const NORMAL = { name: 'normal' }
const INCOGNITO = { name: 'incognito' }

// Safe storage as the Keychain does it: only it opens what it locked.
function fakeSafeStorage () {
  const secret = Buffer.from('this-computer-only')
  const xor = (bytes) => Buffer.from(bytes.map((b, i) => b ^ secret[i % secret.length]))
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (text) => Buffer.concat([Buffer.from('v10'), xor(Buffer.from(text, 'utf8'))]),
    decryptString: (bytes) => {
      if (bytes.subarray(0, 3).toString() !== 'v10') throw new Error('Not ours')
      return xor(bytes.subarray(3)).toString('utf8')
    }
  }
}

async function loadMemory ({ settings = { llm: { enabled: true, memoryEnabled: true } }, ask = async () => ({ items: [], devices: [] }), before } = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-llm-memory-'))
  if (before) await before(userData)
  const handlers = new Map()
  // AI Chat's own store: what memory's clear asks of it.
  const chats = []
  const env = { settings, asked: [], chats, userData }
  const chatStore = { clear: async () => { chats.push('clear') }, deleteChat: async (id) => { chats.push(`delete ${id}`) } }
  // .p: the mesh, imported when a page asks the other devices.
  const memory = await esmock.strict.p('../../src/llm/memory.js', {
    '../../src/settings-manager.js': { default: { get settings () { return env.settings } } },
    '../../src/session.js': { getIncognitoSession: () => INCOGNITO },
    '../../src/llm/chat-store-ipc.js': { aiChatStore: () => chatStore },
    // AI Chat's agents: what memory's clear asks of their store.
    '../../src/llm/agents/home.js': { agentStore: () => ({ clearMemory: async () => { chats.push('agents') } }) },
    // This instance, so the test's safe storage is the one it locks with.
    '../../src/backup/sealed-file.js': { ...sealedFile },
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

const CHANNELS = ['llm-memory-add', 'llm-memory-list', 'llm-memory-list-sessions', 'llm-memory-clear', 'llm-memory-cleared-at', 'llm-memory-enabled', 'llm-memory-devices', 'llm-memory-devices-on']

describe('the AI memory', function () {
  beforeEach(function () { setSealerForTests(fakeSafeStorage()) })
  afterEach(function () { setSealerForTests(undefined) })

  it('keeps llm.json locked with safe storage: none of what was said is on the disk', async function () {
    const call = await loadMemory()
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'my locker word is tangerinewhistle' })
    const text = await readFile(path.join(call.env.userData, 'llm.json'), 'utf8')
    expect(isSealedText(text)).to.equal(true)
    expect(text).to.not.include('tangerinewhistle')
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).map((e) => e.content)).to.deep.equal(['my locker word is tangerinewhistle'])
  })

  it('locks a plain llm.json from before the first time it is read, and keeps what it holds', async function () {
    const old = { version: 1, entries: [{ ts: '2026-11-01T00:00:00.000Z', appId: 'ai-chat', sessionId: 'old1', role: 'user', content: 'Velkorina grows saffron', model: '', meta: {} }] }
    const call = await loadMemory({ before: (dir) => writeFile(path.join(dir, 'llm.json'), JSON.stringify(old, null, 2)) })
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).map((e) => e.content)).to.deep.equal(['Velkorina grows saffron'])
    const text = await readFile(path.join(call.env.userData, 'llm.json'), 'utf8')
    expect(isSealedText(text)).to.equal(true)
    expect(text).to.not.include('Velkorina')
  })

  it('never writes over an llm.json that will not open, until Clear memory asks for it', async function () {
    const call = await loadMemory({ before: (dir) => writeFile(path.join(dir, 'llm.json'), JSON.stringify({ 'peersky-sealed': 1, data: 'bm90IG91cnM=' })) })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'new' })).to.deep.equal({ ok: false, reason: 'locked' })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { sessionId: 's1' })).to.deep.equal({ ok: false, reason: 'locked' })
    expect(JSON.parse(await readFile(path.join(call.env.userData, 'llm.json'), 'utf8')).data).to.equal('bm90IG91cnM=')
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-clear', {})).to.deep.equal({ ok: true })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'new' })).to.deep.equal({ ok: true })
  })

  it('takes AI Chat\'s own copy of its chats with it: all of it on Clear memory, a chat with its chat', async function () {
    const call = await loadMemory()
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { sessionId: 'chat1' })
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { appId: 'p2pmd' })
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { appId: 'ai-chat' })
    await call('peersky://settings/', 'llm-memory-clear', {})
    // Clear memory, for AI Chat or for everything, also clears what its
    // agents keep: their chats, saved runs and what each remembers. One
    // chat deleted, or another app's memory cleared, leaves them alone.
    expect(call.env.chats).to.deep.equal(['delete chat1', 'clear', 'agents', 'clear', 'agents'])
  })

  it('says when memory was last cleared, so P2PMD and PeerPad drop what Local AI kept in their own storage', async function () {
    const call = await loadMemory()
    const P2PMD = 'peersky://p2p/p2pmd/'
    const at = (appId) => call(P2PMD, 'llm-memory-cleared-at', { appId })
    // Never cleared.
    expect(await at('p2pmd')).to.equal(0)
    await call(P2PMD, 'llm-memory-add', { appId: 'p2pmd', sessionId: 's1', role: 'user', content: 'a packing list' })
    // One item deleted in History is not a clear.
    await call(P2PMD, 'llm-memory-clear', { sessionId: 's1' })
    expect(await at('p2pmd')).to.equal(0)
    // An app's own memory cleared: that app hears it, the others do not.
    const before = Date.now()
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { appId: 'p2pmd' })
    const own = await at('p2pmd')
    expect(own).to.be.at.least(before).and.at.most(Date.now())
    expect(await at('peerpad')).to.equal(0)
    // Clear memory in Settings: every app hears it, and it is kept in the
    // locked file, so a restart still says it.
    await new Promise((resolve) => setTimeout(resolve, 5))
    await call('peersky://settings/', 'llm-memory-clear', {})
    const all = await at('peerpad')
    expect(all).to.be.above(own)
    expect(await at('p2pmd')).to.equal(all)
    expect(await at('')).to.equal(all)
    call.memory.resetCache()
    expect(await at('peerpad')).to.equal(all)
    const raw = await readFile(path.join(call.env.userData, 'llm.json'), 'utf8')
    expect(isSealedText(raw)).to.equal(true)
    // Only what an app id may be is asked about, and a bad ask says never.
    for (const odd of [undefined, null, 7, '__proto__', 'constructor', 'x'.repeat(65), '../p2pmd']) expect(await call(P2PMD, 'llm-memory-cleared-at', { appId: odd }), String(odd)).to.equal(all)
    expect(await call(P2PMD, 'llm-memory-cleared-at', null)).to.equal(all)
    expect(call.memory.clearedAtFor({ clearedAt: 'soon', clearedApps: { p2pmd: -4, peerpad: 9 } }, 'p2pmd')).to.equal(0)
    expect(call.memory.clearedAtFor({ clearedApps: { peerpad: 9 } }, 'peerpad')).to.equal(9)
    expect(call.memory.clearedAtFor(null, 'p2pmd')).to.equal(0)
  })

  it('is asked by P2PMD and PeerPad as they load and when History opens, and they drop what is older', async function () {
    const preload = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.include("clearedAt: (appId) => ipcRenderer.invoke('llm-memory-cleared-at', { appId: typeof appId === 'string' ? appId.slice(0, 64) : '' }),")
    for (const app of ['p2pmd', 'peerpad']) {
      const page = (await readFile(new URL(`../../src/pages/p2p/${app}/ai-generator.js`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
      const forget = page.slice(page.indexOf('async function forgetCleared()'), page.indexOf('forgetCleared();\n'))
      expect(forget, app).to.match(/at = Number\(await window\.llmMemory\?\.clearedAt\?\.\(APP_ID\)\) \|\| 0;/)
      expect(forget, app).to.match(/if \(!\(at > 0\)\) return;\s+dropStoppedBefore\(storage, APP_ID, at\);\s+dropRecordsBefore\(storage, APP_ID, at\);/)
      // As the page loads, and before History lists anything.
      expect(page, app).to.match(/\n}\nforgetCleared\(\);\n/)
      const history = page.slice(page.indexOf('async function renderHistory('), page.indexOf('const enabled = await memoryEnabled();', page.indexOf('async function renderHistory(')))
      expect(history, app).to.match(/await forgetCleared\(\);\s+$/)
    }
  })

  it("answers PeerSky's own pages", async function () {
    const call = await loadMemory()
    const entry = { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'a private question' }
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-add', entry)).ok).to.equal(true)
    expect((await call('peersky://p2p/p2pmd/', 'llm-memory-list', { sessionId: 's1' })).map((item) => item.content)).to.deep.equal(['a private question'])
    expect(await call('peersky://settings/', 'llm-memory-enabled')).to.equal(true)
  })

  it('refuses an app added under peersky://myapps, a website, a page that does not use it, and a frame that is gone', async function () {
    const call = await loadMemory()
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'a private question' })
    // Nor PeerSky's own pages that do not use it: PeerChat and the Wiki show
    // what strangers wrote.
    for (const url of ['peersky://myapps/notes/index.html', 'peersky://MyApps/notes/', 'https://site.example/', `hyper://${'a'.repeat(52)}/`, 'file:///tmp/page.html', null,
      'peersky://p2p/peerchat/', 'peersky://p2p/wiki/', 'peersky://p2p/hyperdrive/', 'peersky://p2p/peertunes/', 'peersky://home/', 'peersky://history/', 'peersky://p2p/ai-chatter/', 'peersky://settings.example/']) {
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

  // A chat with 8 messages on screen said "10 msg", and a search found it
  // by the words of a question that had been edited away: what Retry or an
  // edit replaced stayed in llm.json.
  it('drops the messages a chat in AI Chat no longer has, for AI Chat alone, and nothing else', async function () {
    const call = await loadMemory()
    const add = (sessionId, role, content, appId = 'ai-chat') => call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId, sessionId, role, content })
    await add('s1', 'user', 'What is the secret word?')
    await add('s1', 'assistant', 'I cannot know that.')
    await add('s1', 'assistant', 'I cannot know that.')
    await add('s2', 'user', 'What is the secret word?')
    await add('s1', 'user', 'What is the secret word?', 'p2pmd')
    const list = async (opts = {}) => (await call('peersky://p2p/ai-chat/', 'llm-memory-list', opts)).map((e) => `${e.appId} ${e.sessionId} ${e.role}: ${e.content}`)

    // The edited question as it was, and one of the two answers Retry made.
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-drop', { sessionId: 's1', entries: [{ role: 'user', content: 'What is the secret word?' }, { role: 'assistant', content: 'I cannot know that.' }] })).to.deep.equal({ ok: true, dropped: 2 })
    expect(await list()).to.deep.equal([
      'ai-chat s1 assistant: I cannot know that.',
      'ai-chat s2 user: What is the secret word?',
      'p2pmd s1 user: What is the secret word?'
    ])
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list-sessions', { appId: 'ai-chat' })).find((x) => x.sessionId === 's1').messageCount).to.equal(1)
    expect(await list({ appId: 'ai-chat', sessionId: 's1', search: 'secret word' })).to.deep.equal([])
    // Nothing of it is on the disk in any form the next read finds.
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-drop', { sessionId: 's1', entries: [{ role: 'user', content: 'What is the secret word?' }] })).to.deep.equal({ ok: true, dropped: 0 })

    // Only what is asked for exactly: a role, the whole text, that chat.
    for (const bad of [null, {}, { sessionId: 's1' }, { sessionId: 's1', entries: [] }, { sessionId: '', entries: [{ role: 'user', content: 'x' }] }, { sessionId: 'x'.repeat(65), entries: [{ role: 'user', content: 'x' }] },
      { sessionId: 's1', entries: [{ role: 'system', content: 'x' }] }, { sessionId: 's1', entries: [{ role: 'user', content: 5 }] }, { sessionId: 's1', entries: 'all' },
      { sessionId: 's1', entries: Array.from({ length: 401 }, () => ({ role: 'user', content: 'x' })) }]) {
      expect(await call('peersky://p2p/ai-chat/', 'llm-memory-drop', bad), JSON.stringify(bad)?.slice(0, 60)).to.deep.equal({ ok: false, reason: 'invalid' })
    }
    const { cleanDrop, DROP_LIMITS } = call.memory
    expect(cleanDrop({ sessionId: 's1', entries: [{ role: 'user', content: 'x'.repeat(DROP_LIMITS.content + 5), extra: 1 }] }).entries[0]).to.deep.equal({ role: 'user', content: 'x'.repeat(DROP_LIMITS.content) })

    // No other page may: not another of PeerSky's own, not a site.
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://settings/', 'peersky://p2p/ai-chat-2/', 'peersky://myapps/ai-chat/', 'https://site.example/', null]) {
      let error = null
      try { await call(url, 'llm-memory-drop', { sessionId: 's1', entries: [{ role: 'assistant', content: 'I cannot know that.' }] }) } catch (caught) { error = caught }
      expect(error?.message, String(url)).to.equal('Forbidden')
    }
    expect(await list({ sessionId: 's1', appId: 'ai-chat' })).to.have.length(1)

    // AI Chat asks on an edit, on Retry and on a switch of versions, with
    // what the messages said.
    const page = await readFile(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('forgetMessages([div, ...after]);\n      div._unkept = true;')
    expect(page).to.include('const forgotten = forgetMessages([div, ...after]);')
    expect(page).to.include('forgetMessages(gone);\n      gone.forEach(m => m.remove());')
    expect(page).to.include("if (role === 'user' ? m._unkept : (!content.trim() || isNotice(content))) continue;")
    const preload = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    // Handed to AI Chat alone, in its own bridge.
    const from = preload.indexOf("contextBridge.exposeInMainWorld('aiChatStore', {")
    const bridge = preload.slice(from, preload.indexOf('\n    })\n', from))
    expect(bridge).to.include("dropFromMemory: (args) => ipcRenderer.invoke('llm-memory-drop', {")
    expect(preload.slice(from - 200, from)).to.include('if (isAiChatApp) {')
    expect(preload.match(/llm-memory-drop/g)).to.have.length(2)
  })

  it('is handed by the preload to none but the pages that use it', async function () {
    const preload = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.include("const isMemoryPage = isSettings || (pageProtocol === 'peersky:' && pageHost === 'p2p' && /^\\/(ai-chat|p2pmd|peerpad)(\\/|$)/.test(pagePath))")
    expect(preload).to.match(/if \(isMemoryPage\) \{\s*contextBridge\.exposeInMainWorld\('llmMemory'/)
    expect(preload.match(/exposeInMainWorld\('llmMemory'/g)).to.have.length(1)
    const call = await loadMemory()
    for (const url of ['peersky://settings/llm', 'peersky://p2p/ai-chat/', 'peersky://p2p/p2pmd/peers.html', 'peersky://p2p/peerpad/']) {
      expect(await call(url, 'llm-memory-enabled'), url).to.equal(true)
    }
  })

  it('reads nothing of what is kept to an incognito window, as it keeps nothing from one', async function () {
    const call = await loadMemory()
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's1', role: 'user', content: 'my locker word is tangerinewhistle' })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 's2', role: 'user', content: 'from incognito' }, INCOGNITO)).to.deep.equal({ ok: false, reason: 'incognito' })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-list', {}, INCOGNITO)).to.deep.equal([])
    expect(await call('peersky://p2p/p2pmd/', 'llm-memory-list-sessions', {}, INCOGNITO)).to.deep.equal([])
    expect(await call('peersky://p2p/p2pmd/', 'llm-memory-enabled', undefined, INCOGNITO)).to.equal(false)
    // A normal window reads it as before.
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).map((e) => e.content)).to.deep.equal(['my locker word is tangerinewhistle'])
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list-sessions', {})).map((s) => s.sessionId)).to.deep.equal(['s1'])
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-enabled')).to.equal(true)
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

  // Qwen3.5 0.8B copied an older web answer's "(Source: [4])" into a new chat.
  it('reads an answer back without its web citations, for the next questions, an agent and the other devices, and opens its chat with them', async function () {
    const on = { llm: { enabled: true, memoryEnabled: true, meshMemory: true }, aiMesh: { enabled: true } }
    const call = await loadMemory({ settings: on })
    const ts = '2026-12-01T09:00:00.000Z'
    const asked = 'Which tram climbs the hills of Lisbon?'
    const cited = 'Tram 28 climbs the hills of Lisbon (Source: [4]) [1].\n\nSources:\n1. [Trams](https://example.com/trams)'
    const plain = 'Tram 28 climbs the hills of Lisbon.'
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'user', content: asked, ts })
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'assistant', content: cited, ts })
    // AI Chat's next questions, P2PMD's and PeerPad's: what they put in a prompt.
    for (const [page, opts] of [['peersky://p2p/ai-chat/', { limit: 50 }], ['peersky://p2p/p2pmd/', { limit: 500 }], ['peersky://p2p/peerpad/', {}]]) {
      expect((await call(page, 'llm-memory-list', opts)).map((e) => e.content), page).to.deep.equal([asked, plain])
    }
    // The chat opened again: as it was, with its sources.
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list', { sessionId: 'c1' })).map((e) => e.content)).to.deep.equal([asked, cited])
    // Another device, and an agent.
    expect((await call.memory.sharedMemory({ query: 'tram Lisbon hills' })).map((i) => i.text)).to.deep.equal([asked, plain])
    const got = (await call.memory.agentMemory({ question: asked, chatId: 'chat1' })).lines.join('\n')
    expect(got).to.include(plain)
    expect(got).to.not.match(/\[\d\]|Source/)
  })

  it('gives an agent what bears on its message, here and from the other devices, and keeps its chats as AI Chat\'s are', async function () {
    const pixel = { id: 'c'.repeat(64), name: 'Pixel' }
    const on = { llm: { enabled: true, memoryEnabled: true, meshMemory: true }, aiMesh: { enabled: true } }
    const call = await loadMemory({ settings: on, ask: async () => ({ items: [{ text: 'My seat on the Pune flight is 14C', role: 'user', app: 'ai-agent', at: Date.parse('2026-11-27T08:00:00Z'), device: pixel }] }) })
    const { agentMemory, keepAgentExchange, dropAgentMemory, dropAgentExchanges, sharedMemory, AGENT_APP } = call.memory
    expect(AGENT_APP).to.equal('ai-agent')
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'user', content: 'My flight to Pune is on December 3', ts: '2026-11-26T10:00:00.000Z' })
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'assistant', content: 'Noted: Pune, December 3.', ts: '2026-11-26T10:00:00.000Z' })
    const got = await agentMemory({ question: 'Which seat do I have on my flight to Pune?', chatId: 'chat1' })
    expect(got.devices).to.deep.equal(['Pixel'])
    // Oldest first, another device's quoted and marked with it.
    expect(got.lines).to.deep.equal([
      '[ai-chat 2026-11-26T10:00] user: My flight to Pune is on December 3',
      '[ai-chat 2026-11-26T10:00] assistant: Noted: Pune, December 3.',
      '[ai-agent on Pixel 2026-11-27T08:00] user: "My seat on the Pune flight is 14C"'
    ])
    expect(call.env.asked).to.deep.equal(['Which seat do I have on my flight to Pune?'])

    // Its exchange is kept, marked with the agent, and read by AI Chat and
    // by the other devices as any chat is.
    expect(await keepAgentExchange({ agentId: 'researcher', chatId: 'chat1', question: 'My hotel is the Lotus Inn', answer: 'Got it.', model: 'Qwen3.5 4B' })).to.equal(true)
    await keepAgentExchange({ agentId: 'notes-helper', chatId: 'chat9', question: 'The Lotus Inn has a pool', answer: 'Nice.' })
    const kept = await call('peersky://p2p/ai-chat/', 'llm-memory-list', { appId: 'ai-agent' })
    expect(kept.map((e) => [e.sessionId, e.role, e.content, e.meta.agent])).to.deep.equal([
      ['chat1', 'user', 'My hotel is the Lotus Inn', 'researcher'], ['chat1', 'assistant', 'Got it.', 'researcher'],
      ['chat9', 'user', 'The Lotus Inn has a pool', 'notes-helper'], ['chat9', 'assistant', 'Nice.', 'notes-helper']
    ])
    expect(kept[0].ts).to.equal(kept[1].ts)
    expect((await sharedMemory({ query: 'Lotus Inn' })).map((i) => [i.app, i.text])).to.deep.include(['ai-agent', 'My hotel is the Lotus Inn'])
    // The chat being answered is in the run already, so it is left out.
    expect((await agentMemory({ question: 'Lotus Inn hotel', chatId: 'chat1' })).lines.join('\n')).to.not.include('My hotel is the Lotus Inn')
    expect((await agentMemory({ question: 'Lotus Inn hotel', chatId: 'chat2' })).lines.join('\n')).to.include('My hotel is the Lotus Inn')

    // Bad ids and empty text keep nothing.
    for (const bad of [{ agentId: '../x', chatId: 'chat1' }, { agentId: 'a', chatId: 'Chat 1' }, { agentId: 'a', chatId: 'incognito-1' }]) {
      expect(await keepAgentExchange({ ...bad, question: 'q', answer: 'a' })).to.equal(false)
    }
    expect(await keepAgentExchange({ agentId: 'a', chatId: 'c', question: ' ', answer: 'a' })).to.equal(false)

    // Retry or an edit takes out what it replaced: those words, of that
    // chat with that agent, once each.
    await keepAgentExchange({ agentId: 'researcher', chatId: 'chat1', question: 'Pack a towel', answer: 'Added.' })
    expect(await dropAgentExchanges({ agentId: 'researcher', chatId: 'chat1', entries: [{ role: 'user', content: 'Pack a towel' }, { role: 'assistant', content: 'Added.' }, { role: 'assistant', content: 'Nice.' }] })).to.equal(2)
    expect(await dropAgentExchanges({ agentId: 'notes-helper', chatId: 'chat1', entries: [{ role: 'assistant', content: 'Got it.' }] })).to.equal(0)
    expect(await dropAgentExchanges({ agentId: '../x', chatId: 'chat1', entries: [{ role: 'user', content: 'My hotel is the Lotus Inn' }] })).to.equal(0)
    expect(await dropAgentExchanges({ agentId: 'researcher', chatId: 'Chat 1', entries: [{ role: 'user', content: 'My hotel is the Lotus Inn' }] })).to.equal(0)

    // One chat deleted takes its entries; Forget or Delete agent all of
    // that agent's; another agent's and AI Chat's stay.
    expect(await dropAgentMemory({ agentId: 'researcher', chatId: 'chat2' })).to.equal(0)
    expect(await dropAgentMemory({ agentId: 'researcher', chatId: 'chat1' })).to.equal(2)
    await keepAgentExchange({ agentId: 'researcher', chatId: 'chat3', question: 'Pack sunscreen', answer: 'Added.' })
    expect(await dropAgentMemory({ agentId: 'researcher' })).to.equal(2)
    expect((await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).map((e) => e.appId)).to.deep.equal(['ai-chat', 'ai-chat', 'ai-agent', 'ai-agent'])
    // AI Chat's own clear takes its agents' entries too.
    await call('peersky://p2p/ai-chat/', 'llm-memory-clear', { appId: 'ai-chat' })
    expect(await call('peersky://p2p/ai-chat/', 'llm-memory-list', {})).to.deep.equal([])

    // With AI or memory off, an agent gets nothing and keeps nothing. With
    // "Share memory with my meshes" off it gets this computer's alone.
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'user', content: 'My flight to Pune is on December 3', ts: '2026-11-26T10:00:00.000Z' })
    for (const settings of [{ ...on, llm: { ...on.llm, enabled: false } }, { ...on, llm: { ...on.llm, memoryEnabled: false } }]) {
      call.env.settings = settings
      expect(await agentMemory({ question: 'flight to Pune', chatId: 'chat1' })).to.deep.equal({ lines: [], devices: [] })
      expect(await keepAgentExchange({ agentId: 'researcher', chatId: 'chat1', question: 'q', answer: 'a' })).to.equal(false)
    }
    call.env.settings = { ...on, llm: { ...on.llm, meshMemory: false } }
    const asked = call.env.asked.length
    const here = await agentMemory({ question: 'flight to Pune', chatId: 'chat1' })
    expect(here).to.deep.equal({ lines: ['[ai-chat 2026-11-26T10:00] user: My flight to Pune is on December 3'], devices: [] })
    expect(call.env.asked.length).to.equal(asked)
  })

  it('waits no more than a few seconds for the other devices before an agent goes on', async function () {
    const on = { llm: { enabled: true, memoryEnabled: true, meshMemory: true }, aiMesh: { enabled: true } }
    const call = await loadMemory({ settings: on })
    await call('peersky://p2p/ai-chat/', 'llm-memory-add', { appId: 'ai-chat', sessionId: 'c1', role: 'user', content: 'My flight to Pune is on December 3', ts: '2026-11-26T10:00:00.000Z' })
    const started = Date.now()
    const got = await call.memory.agentMemory({ question: 'flight to Pune', chatId: 'chat1', ask: () => new Promise(() => {}) })
    expect(Date.now() - started).to.be.below(4500)
    expect(got.lines).to.have.length(1)
  })
})
