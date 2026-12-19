// A folder for one of AI Chat's chats answers one page (src/llm/folder/ipc.js):
// AI Chat. A folder is used only after the person said yes in PeerSky's own
// dialog over the tab, never because a page asked. These tests call the
// handlers as the main process does, with the real path checks, tools and
// loop behind them, a stub model, and the dialog answered as the person
// would.

import { expect } from 'chai'
import fs from 'fs'
import path from 'path'
import esmock from 'esmock'
import { call, stubMesh, tmp } from './fixtures/agents/stub.js'

const AI_CHAT = 'peersky://p2p/ai-chat/'
const NORMAL = { name: 'normal' }
const INCOGNITO = { name: 'incognito' }
const CHANNELS = ['ai-folder-get', 'ai-folder-allow', 'ai-folder-remove', 'ai-folder-run', 'ai-folder-answer']
const OTHERS = ['https://example.com/', 'peersky://p2p/p2pmd/', 'peersky://p2p/ai-chat-two/', 'peersky://settings/llm', 'peersky://myapps/ai-chat/', 'peersky://p2p@myapps/ai-chat/', 'hyper://example/p2p/ai-chat/', 'file:///p2p/ai-chat/index.html', '']

describe('the folder channels', function () {
  let dir, home, site
  beforeEach(function () {
    // The native one, as PeerSky's own fs.promises.realpath: on Windows the
    // plain one keeps a short name such as RUNNER~1 for the temporary folder.
    dir = fs.realpathSync.native(tmp('folder-ipc'))
    home = path.join(dir, 'home')
    site = path.join(home, 'Documents', 'site')
    fs.mkdirSync(path.join(home, 'Library'), { recursive: true })
    fs.mkdirSync(site, { recursive: true })
    fs.writeFileSync(path.join(site, 'index.html'), '<h1>Hi</h1>\n')
  })
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  async function load ({ settings = { llm: { enabled: true, provider: 'builtin' } }, script = ['Done.'], choice = 0, picked = null } = {}) {
    const handlers = new Map()
    const mesh = stubMesh(script)
    const env = { settings, aiListeners: [], streams: new Map(), nextStream: 1, dialogs: [], choice, opened: [], trashed: [], models: [] }
    const mocks = {
      '../../src/settings-manager.js': { default: { get settings () { return env.settings }, onAiChange: (fn) => env.aiListeners.push(fn) } },
      '../../src/session.js': { getIncognitoSession: () => INCOGNITO },
      '../../src/tab-dialogs.js': {
        askInTab: async (guest, dialog) => {
          env.dialogs.push({ guest: guest.id, ...dialog })
          const answer = typeof env.choice === 'function' ? await env.choice(dialog) : env.choice
          return answer === null ? null : { choice: answer }
        },
        closeTabDialogs: () => {}
      },
      '../../src/llm/agents/ipc.js': { AI_OFF: 'AI is off. Turn it on in Settings > AI / LLMs.' },
      '../../src/llm/mesh.js': {
        aiMeshAgentChat: mesh.chat,
        aiMeshAgentModel: async (agent) => { env.models.push(agent.model); return { ok: true, model: 'm'.repeat(64), name: 'Qwen3.5 4B', local: true } }
      },
      '../../src/llm/index.js': {
        friendlyMeshError: (e) => e,
        REQUEST_TIMEOUT: 1000,
        track: (event, iterator, controller) => {
          const id = env.nextStream++
          env.streams.set(id, { iterator, controller, owner: event.sender })
          return { id }
        }
      }
    }
    const ipc = await esmock.strict.p('../../src/llm/folder/ipc.js', mocks, {
      electron: {
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
        BrowserWindow: { fromWebContents: (wc) => (wc?.window ? { id: 'win' } : null) },
        app: { getPath: (name) => path.join(dir, 'app', name), isPackaged: false },
        dialog: { showOpenDialog: async (win, options) => { env.opened.push({ win: win?.id, options }); return picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] } } },
        shell: { trashItem: async (real) => { env.trashed.push(real) } }
      }
    })
    ipc.setupFolderIpc({ home, places: { closed: [path.join(home, 'Library'), path.join(dir, 'app')], homes: [home] } })
    let ids = 7
    const tab = (session = NORMAL) => {
      const listeners = new Map()
      return {
        id: ids++,
        session,
        hostWebContents: { window: true, isDestroyed: () => false },
        isDestroyed: () => false,
        on: (name, fn) => listeners.set(name, [...(listeners.get(name) || []), fn]),
        once: (name, fn) => listeners.set(name, [...(listeners.get(name) || []), fn]),
        removeListener: (name, fn) => listeners.set(name, (listeners.get(name) || []).filter((f) => f !== fn)),
        emit: (name, ...args) => (listeners.get(name) || []).forEach((fn) => fn(...args))
      }
    }
    const sender = tab()
    const ask = (url, channel, arg, from = sender) => handlers.get(channel)({ senderFrame: url === null ? null : { url }, sender: from }, arg)
    const read = async (started, answer = () => {}) => {
      const stream = env.streams.get(started.id)
      const events = []
      try {
        for (;;) {
          const { value, done } = await stream.iterator.next()
          if (done) return { events }
          events.push(value)
          await answer(value)
        }
      } catch (error) {
        return { events, error }
      }
    }
    return { ask, read, env, handlers, sender, tab, mesh }
  }

  it('answer AI Chat alone: every channel refuses every other page', async function () {
    const { ask, handlers, env } = await load()
    expect([...handlers.keys()].sort()).to.deep.equal([...CHANNELS].sort())
    const arg = { chat: 'chat1', path: site, gesture: true, messages: [{ role: 'user', content: 'x' }], run: 1, ask: 'call_1', allow: true }
    for (const channel of CHANNELS) {
      for (const url of [...OTHERS, null]) {
        let error = null
        try {
          await ask(url, channel, arg)
        } catch (e) {
          error = e
        }
        expect(error?.message, `${channel} from ${url}`).to.equal('Forbidden')
      }
    }
    expect(env.dialogs).to.deep.equal([])
  })

  it('ask the person in PeerSky\'s own dialog, naming the real path, before a folder is used', async function () {
    const { ask, env } = await load({ choice: 1 })
    fs.symlinkSync(site, path.join(home, 'Documents', 'web'))
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: path.join(home, 'Documents', 'web'), gesture: true })).to.deep.equal({ ok: false, why: 'denied' })
    expect(env.dialogs).to.have.length(1)
    expect(env.dialogs[0]).to.deep.include({
      kind: 'site-permission',
      title: `Allow AI Chat to read and change files in ${site}?`,
      origin: 'AI Chat',
      buttons: ['Allow for this chat', 'Don\'t allow']
    })
    // Said no: nothing is allowed, and nothing runs.
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' })).to.deep.equal({ folder: null })
    let error = null
    await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', messages: [{ role: 'user', content: 'x' }] }).catch((e) => { error = e })
    expect(error?.message).to.equal('This chat has no folder now. Choose it again with the folder button.')
    // A dialog that went without an answer is a no too.
    env.choice = null
    expect((await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })).why).to.equal('denied')
    env.choice = 0
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })).to.deep.equal({ ok: true, folder: { name: 'site', path: site } })
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' })).to.deep.equal({ folder: { name: 'site', path: site } })
    // Another chat has none.
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat2' })).to.deep.equal({ folder: null })
  })

  it('ask nothing for a folder it may not have, without the person\'s click, or while AI is off', async function () {
    const { ask, env } = await load()
    const allow = (arg) => ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', gesture: true, ...arg })
    expect((await allow({ path: home })).why).to.equal('home')
    expect((await allow({ path: path.join(home, 'Library') })).why).to.equal('closed')
    expect((await allow({ path: '/' })).why).to.equal('disk')
    expect((await allow({ path: path.join(home, 'nope') })).why).to.equal('missing')
    expect((await allow({ path: 'Documents/site' })).why).to.equal('bad')
    expect((await allow({ path: 'x'.repeat(5000) })).why).to.equal('bad')
    expect((await allow({ path: site, gesture: false })).why).to.equal('gesture')
    expect((await allow({ chat: '../x', path: site })).why).to.equal('bad')
    expect((await allow({ chat: 'Chat', path: site })).why).to.equal('bad')
    expect(env.dialogs).to.deep.equal([])
    env.settings = { llm: { enabled: true, provider: 'custom' } }
    expect((await allow({ path: site })).why).to.equal('not-builtin')
    env.settings = { llm: { enabled: false, provider: 'builtin' } }
    expect((await allow({ path: site })).why).to.equal('ai_off')
    expect(env.dialogs).to.deep.equal([])
  })

  it('show one dialog at a time, ask once for the same folder, and keep it for a path inside it', async function () {
    const { ask, env } = await load()
    let release, opened
    // Wait for the dialog itself, since a slow runner can take over 10 ms to open it.
    const dialogOpen = new Promise((resolve) => { opened = resolve })
    env.choice = () => new Promise((resolve) => { release = () => resolve(0); opened() })
    const first = ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })
    await dialogOpen
    expect((await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat2', path: site, gesture: true })).why).to.equal('busy')
    release()
    expect((await first).ok).to.equal(true)
    env.choice = 0
    fs.mkdirSync(path.join(site, 'css'))
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: `${site}/`, gesture: true })).to.deep.equal({ ok: true, folder: { name: 'site', path: site } })
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: path.join(site, 'css'), gesture: true })).to.deep.equal({ ok: true, folder: { name: 'site', path: site } })
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: path.join(site, 'index.html'), gesture: true })).to.deep.equal({ ok: true, folder: { name: 'site', path: site } })
    expect(env.dialogs).to.have.length(1)
  })

  it('choose a folder with the system\'s chooser over the window, then ask the same way', async function () {
    const { ask, env } = await load({ picked: null })
    expect(await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', pick: true, gesture: true })).to.deep.equal({ ok: false, why: 'canceled' })
    expect(env.opened[0]).to.deep.include({ win: 'win' })
    expect(env.opened[0].options.properties).to.include('openDirectory')
    const again = await load({ picked: path.join(home, 'Library') })
    expect((await again.ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', pick: true, gesture: true })).why).to.equal('closed')
    expect(again.env.dialogs).to.deep.equal([])
  })

  it('make a file only after the person allowed that very change, from the page that asked', async function () {
    const { ask, read, env, tab, mesh } = await load({ script: [call('write_file', { path: 'about.html', text: '<p>About</p>' }), 'Made about.html.'] })
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })
    const started = await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', messages: [{ role: 'system', content: 'You are AI Chat.' }, { role: 'user', content: 'Make an about page' }], model: '' })
    const other = tab()
    const out = await read(started, async (value) => {
      if (!value.folder?.ask) return
      const id = value.folder.ask.id
      // Nobody else answers it: another page, another run, another ask.
      expect(await ask(AI_CHAT, 'ai-folder-answer', { run: started.run, ask: id, allow: true }, other)).to.equal(false)
      expect(await ask(AI_CHAT, 'ai-folder-answer', { run: started.run + 1, ask: id, allow: true })).to.equal(false)
      expect(await ask(AI_CHAT, 'ai-folder-answer', { run: started.run, ask: 'call_other', allow: true })).to.equal(false)
      expect(fs.existsSync(path.join(site, 'about.html'))).to.equal(false)
      expect(await ask(AI_CHAT, 'ai-folder-answer', { run: started.run, ask: id, allow: true })).to.equal(true)
    })
    expect(out.error).to.equal(undefined)
    expect(fs.readFileSync(path.join(site, 'about.html'), 'utf8')).to.equal('<p>About</p>')
    expect(out.events.at(-1).folder.done.content).to.equal('Made about.html.')
    // The answer's label names the model it ran on.
    expect(out.events.find((e) => e.route).route).to.include({ model: 'Qwen3.5 4B', agent: true })
    // The model the menu had (Automatic), and every turn on the person's own devices.
    expect(env.models).to.deep.equal([{ kind: 'auto' }])
    for (const request of mesh.requests) expect(request).to.include({ agent: true, public: false })
  })

  it('stop, say no and forget every folder when AI is turned off', async function () {
    const { ask, read, env } = await load({ script: [call('remove_file', { path: 'index.html' }), 'Removed.'] })
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })
    const started = await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', messages: [{ role: 'user', content: 'Remove it' }] })
    const out = await read(started, async (value) => {
      if (!value.folder?.ask) return
      env.settings = { llm: { enabled: false, provider: 'builtin' } }
      for (const fn of env.aiListeners) fn(false)
      expect(await ask(AI_CHAT, 'ai-folder-answer', { run: started.run, ask: value.folder.ask.id, allow: true })).to.equal(false)
    })
    expect(out.error?.message).to.equal('Stopped')
    expect(env.trashed).to.deep.equal([])
    env.settings = { llm: { enabled: true, provider: 'builtin' } }
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' })).to.deep.equal({ folder: null })
  })

  it('take a folder away, and stop an answer working in it', async function () {
    const { ask, read } = await load({ script: [call('write_file', { path: 'a.txt', text: 'a' }), 'Done.'] })
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })
    const started = await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', messages: [{ role: 'user', content: 'x' }] })
    const out = await read(started, async (value) => {
      if (value.folder?.ask) expect(await ask(AI_CHAT, 'ai-folder-remove', { chat: 'chat1' })).to.deep.equal({ ok: true })
    })
    expect(out.error?.message).to.equal('Stopped')
    expect(fs.existsSync(path.join(site, 'a.txt'))).to.equal(false)
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' })).to.deep.equal({ folder: null })
  })

  it('keep an incognito window\'s folders apart, and forget them when its page goes', async function () {
    const { ask, tab } = await load()
    const ghost = tab(INCOGNITO)
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true }, ghost)
    expect((await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' }, ghost)).folder.path).to.equal(site)
    // A normal window's chat of the same id has none.
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' })).to.deep.equal({ folder: null })
    ghost.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'chat1' }, ghost)).to.deep.equal({ folder: null })
    // AI Chat's own incognito chat, in a normal window, the same.
    const page = tab()
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'incognito-abc', path: site, gesture: true }, page)
    expect((await ask(AI_CHAT, 'ai-folder-get', { chat: 'incognito-abc' }, page)).folder.name).to.equal('site')
    page.emit('destroyed')
    expect(await ask(AI_CHAT, 'ai-folder-get', { chat: 'incognito-abc' }, page)).to.deep.equal({ folder: null })
  })

  it('take only a chat\'s own messages, within bounds, one answer at a time', async function () {
    const { ask } = await load({ script: [call('write_file', { path: 'a.txt', text: 'a' }), 'Done.'] })
    await ask(AI_CHAT, 'ai-folder-allow', { chat: 'chat1', path: site, gesture: true })
    const bad = async (arg) => {
      let error = null
      await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', ...arg }).catch((e) => { error = e })
      return error?.message
    }
    expect(await bad({ messages: [] })).to.equal('Bad request')
    expect(await bad({ messages: 'hi' })).to.equal('Bad request')
    expect(await bad({ messages: [null] })).to.equal('Bad request')
    expect(await bad({ messages: Array(513).fill({ role: 'user', content: 'x' }) })).to.equal('Bad request')
    expect(await bad({ messages: [{ role: 'user', content: 'x'.repeat(22 * 1024 * 1024) }] })).to.equal('Bad request')
    await ask(AI_CHAT, 'ai-folder-run', { chat: 'chat1', messages: [{ role: 'user', content: 'x' }] })
    expect(await bad({ messages: [{ role: 'user', content: 'x' }] })).to.equal('This chat is still working. Wait for it, or stop it.')
  })
})
