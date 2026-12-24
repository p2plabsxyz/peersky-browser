// AI off in Settings > AI / LLMs means off: the search engine leaves
// DuckDuckGo's AI, PeerSky's own pages hear it and hide every AI option,
// and nothing answers a prompt. The mesh, the streams, voice and pictures
// have their own tests next to theirs; these are the switch itself and the
// pages.

import { expect } from 'chai'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import esmock from 'esmock'
import { searchEngineForAI } from '../../src/search-engine.js'

const source = (file) => readFile(new URL(file, import.meta.url), 'utf8')

async function until (predicate, what = 'it') {
  const deadline = performance.now() + 5000
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(`Gave up waiting for ${what}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('the search engine with AI off', function () {
  it('moves DuckDuckGo to its No AI search, and back only if AI off moved it', function () {
    expect(searchEngineForAI({ searchEngine: 'duckduckgo', searchEngineAI: '' }, false)).to.deep.equal({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
    expect(searchEngineForAI({ searchEngine: 'duckduckgo', searchEngineAI: 'on' }, false)).to.deep.equal({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
    expect(searchEngineForAI({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' }, true)).to.deep.equal({ searchEngine: 'duckduckgo', searchEngineAI: 'on' })
    // Already set for it: nothing more.
    expect(searchEngineForAI({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' }, false)).to.deep.equal({})
    expect(searchEngineForAI({ searchEngine: 'duckduckgo', searchEngineAI: 'on' }, true)).to.deep.equal({})
  })

  it('leaves an engine the person picked', function () {
    for (const engine of ['brave', 'kagi', 'custom', 'duckduckgo_noai']) {
      expect(searchEngineForAI({ searchEngine: engine, searchEngineAI: 'on' }, false), engine).to.deep.equal({ searchEngineAI: 'off' })
      expect(searchEngineForAI({ searchEngine: engine, searchEngineAI: 'off' }, true), engine).to.deep.equal({ searchEngineAI: 'on' })
    }
    // DuckDuckGo with AI picked while AI was off stays.
    expect(searchEngineForAI({ searchEngine: 'duckduckgo', searchEngineAI: 'off' }, false)).to.deep.equal({})
    // No AI picked after the move: on again does not put the AI one back.
    expect(searchEngineForAI({ searchEngine: 'brave', searchEngineAI: 'moved' }, true)).to.deep.equal({ searchEngineAI: 'on' })
    expect(searchEngineForAI({ searchEngine: 'duckduckgo', searchEngineAI: 'nonsense' }, false)).to.deep.equal({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
  })
})

describe('the AI switch in the main process', function () {
  async function loadManager (saved) {
    const written = []
    const ipc = new Map()
    const sent = []
    const page = (url) => ({ url, isDestroyed: () => false, getURL: () => url, send: (channel, value) => sent.push([url, channel, value]) })
    const pages = [page('peersky://home/'), page('peersky://p2p/p2pmd/'), page('peersky://myapps/notes/'), page('https://example.com/')]
    const windowContents = { isDestroyed: () => false, send: (channel, value) => sent.push(['window', channel, value]) }
    const electron = {
      app: { getPath: () => '/tmp/peersky-ai-off-test', on () {}, whenReady: () => new Promise(() => {}) },
      ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn), removeHandler () {} },
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: windowContents }] },
      session: { defaultSession: {} },
      safeStorage: { isEncryptionAvailable: () => false },
      dialog: {},
      webContents: { getAllWebContents: () => pages },
      nativeTheme: { themeSource: 'system' }
    }
    let file = saved === undefined ? null : JSON.stringify(saved)
    const { default: manager } = await esmock.strict('../../src/settings-manager.js', {
      '../../src/protocols/config.js': { ensCache: new Map(), ipfsCache: new Map(), hyperCache: new Map(), saveEnsCache () {}, saveIpfsCache () {}, saveHyperCache () {} },
      '../../src/ens-utils.js': { normalizeEnsHash: (v) => v },
      '../../src/permissions.js': { clearPersistedPermissions () {} },
      '../../src/p2p-app-registry.js': { default: {} }
    }, {
      electron,
      fs: {
        promises: {
          readFile: async () => {
            if (file === null) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
            return file
          },
          writeFile: async (name, text) => { file = text; written.push(JSON.parse(text)) },
          rename: async () => {},
          mkdir: async () => {},
          access: async () => {},
          appendFile: async () => {}
        }
      }
    })
    await manager.loadSettings()
    const heard = []
    manager.onAiChange((on) => heard.push(on))
    const set = (key, value) => ipc.get('settings-set')({ senderFrame: { url: 'peersky://settings/' } }, key, value)
    const syncFrom = (url) => {
      const event = { senderFrame: { url } }
      ipc.get('ai-enabled-sync')(event)
      return event.returnValue
    }
    return { manager, written, sent, heard, set, syncFrom, saved: () => JSON.parse(file) }
  }

  const OLD = { onboardingCompleted: true, tabLayoutV1: true, llmBuiltinV2: true }
  const llm = (enabled) => ({ enabled, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: true })

  it('moves a profile saved with AI off and DuckDuckGo with AI to No AI as it loads, once', async function () {
    const m = await loadManager({ ...OLD, llm: llm(false), searchEngine: 'duckduckgo' })
    expect(m.manager.settings).to.include({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
    expect(m.saved()).to.include({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
    const writes = m.written.length
    await m.manager.loadSettings()
    expect(m.written).to.have.length(writes)
  })

  it('does not write an old profile with AI on just for the search engine', async function () {
    const m = await loadManager({ ...OLD, llm: llm(true), searchEngine: 'duckduckgo' })
    expect(m.manager.settings.searchEngine).to.equal('duckduckgo')
    expect(m.written).to.deep.equal([])
  })

  it('turns everything off and on with the switch, and tells only PeerSky\'s own pages', async function () {
    const m = await loadManager({ ...OLD, llm: llm(true), searchEngine: 'duckduckgo' })
    expect(m.syncFrom('peersky://p2p/ai-chat/')).to.equal(true)

    // Settings saves llm with settings-set; the switch follows from that.
    await m.set('llm', llm(false))
    await until(() => m.heard.length === 1, 'AI off')
    expect(m.manager.settings).to.include({ searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' })
    expect(m.heard).to.deep.equal([false])
    expect(m.syncFrom('peersky://p2p/ai-chat/')).to.equal(false)
    const told = m.sent.filter(([, channel]) => channel === 'ai-enabled-changed')
    expect(told).to.deep.equal([['peersky://home/', 'ai-enabled-changed', false], ['peersky://p2p/p2pmd/', 'ai-enabled-changed', false]])
    // The windows and an open Settings tab show the engine it moved to.
    expect(m.sent).to.deep.include(['window', 'search-engine-changed', 'duckduckgo_noai'])
    expect(m.sent).to.deep.include(['peersky://home/', 'search-engine-changed', 'duckduckgo_noai'])

    await m.set('llm', llm(true))
    await until(() => m.heard.length === 2, 'AI on')
    expect(m.manager.settings).to.include({ searchEngine: 'duckduckgo', searchEngineAI: 'on' })
    expect(m.heard).to.deep.equal([false, true])
    expect(m.saved()).to.include({ searchEngine: 'duckduckgo' })
  })

  it('keeps an engine picked while AI is off, through a restart and AI on again', async function () {
    const m = await loadManager({ ...OLD, llm: llm(false), searchEngine: 'duckduckgo' })
    await m.set('searchEngine', 'duckduckgo')
    expect(m.manager.settings).to.include({ searchEngine: 'duckduckgo', searchEngineAI: 'off' })
    await m.manager.loadSettings()
    expect(m.manager.settings.searchEngine).to.equal('duckduckgo')
    await m.set('searchEngine', 'brave')
    await m.set('llm', llm(true))
    await until(() => m.heard.length === 1, 'AI on')
    expect(m.manager.settings.searchEngine).to.equal('brave')
  })

  // The home page's Local AI bar shows while AI is on, unless Settings >
  // Appearance turns it off: on for a new profile and an older one alike.
  it('has the Local AI bar on by default, and tells only PeerSky\'s own pages when it moves', async function () {
    expect((await loadManager()).manager.settings.showAiBar).to.equal(true)
    const m = await loadManager({ ...OLD, llm: llm(true) })
    expect(m.manager.settings.showAiBar).to.equal(true)
    for (const value of ['false', 0, null, undefined]) {
      let refused = false
      try { await m.set('showAiBar', value) } catch { refused = true }
      expect(refused, String(value)).to.equal(true)
    }
    await m.set('showAiBar', false)
    expect(m.saved().showAiBar).to.equal(false)
    const told = m.sent.filter(([, channel]) => channel === 'show-ai-bar-changed')
    expect(told).to.deep.equal([['peersky://home/', 'show-ai-bar-changed', false], ['peersky://p2p/p2pmd/', 'show-ai-bar-changed', false]])
    expect((await loadManager(m.saved())).manager.settings.showAiBar).to.equal(false)
  })

  it('answers a website or an app under peersky://myapps nothing', async function () {
    const m = await loadManager({ ...OLD, llm: llm(true) })
    expect(m.syncFrom('https://example.com/')).to.equal(null)
    expect(m.syncFrom('peersky://myapps/notes/')).to.equal(null)
    expect(m.syncFrom('peersky://MyApps/notes/')).to.equal(null)
    expect(m.syncFrom(undefined)).to.equal(null)
  })
})

describe('the site panel with AI off', function () {
  it('has no AI row on any page', async function () {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-perms-'))
    const permissions = await esmock.strict('../../src/permissions.js', {
      electron: { app: { getPath: () => userData }, dialog: {}, BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] } },
      '../../src/tab-dialogs.js': { askInTab: async () => null, closeTabDialogs () {}, tabHost: () => null },
      '../../src/external-scheme.js': { openExternalScheme: async () => false }
    })
    const ai = await import('../../src/ai-on.js')
    const rows = (url) => permissions.permissionsShownFor(url).map((p) => p.id)
    ai.setAiOn(true)
    expect(rows('hyper://abc/')).to.include('llm')
    ai.setAiOn(false)
    try {
      expect(rows('hyper://abc/')).to.not.include('llm')
      expect(rows('ipfs://bafy/')).to.not.include('llm')
    } finally {
      ai.setAiOn(true)
    }
  })
})

describe("PeerSky's own pages with AI off", function () {
  it('are marked before they draw, and told when the switch moves', async function () {
    const preload = await source('../../src/pages/unified-preload.js')
    const start = preload.indexOf("if (pageProtocol === 'peersky:' && !isUserP2PApp) {\n  let aiOn = true")
    const end = preload.indexOf("console.log('Unified-preload: URL detection'")
    expect(start).to.be.above(-1)
    const block = preload.slice(start, end)
    const run = ({ protocol = 'peersky:', myapps = false, on = false, root = { dataset: {} } } = {}) => {
      const listeners = new Map()
      const events = []
      const observers = []
      const document = { documentElement: root, dispatchEvent: (event) => events.push(event.type) }
      const ipcRenderer = {
        asked: 0,
        sendSync (channel) { this.asked++; return channel === 'ai-enabled-sync' ? on : undefined },
        on: (channel, fn) => listeners.set(channel, fn)
      }
      class MutationObserver {
        constructor (fn) { this.fn = fn; observers.push(this) }
        observe () {}
        disconnect () { this.done = true }
      }
      vm.runInNewContext(block, { pageProtocol: protocol, isUserP2PApp: myapps, ipcRenderer, document, window: { addEventListener: (type, fn) => listeners.set(type, fn) }, Event: class { constructor (type) { this.type = type } }, MutationObserver })
      return { listeners, events, document, observers, ipcRenderer }
    }
    const page = run()
    expect(page.document.documentElement.dataset.peerskyAi).to.equal('off')
    page.listeners.get('ai-enabled-changed')({}, true)
    expect(page.document.documentElement.dataset.peerskyAi).to.equal('on')
    page.listeners.get('ai-enabled-changed')({}, true)
    expect(page.events).to.deep.equal(['peersky-ai-change'])

    // No <html> yet: marked as soon as there is one.
    const early = run({ root: null })
    expect(early.observers).to.have.length(1)
    early.document.documentElement = { dataset: {} }
    early.observers[0].fn()
    expect(early.document.documentElement.dataset.peerskyAi).to.equal('off')
    expect(early.observers[0].done).to.equal(true)

    for (const other of [run({ protocol: 'https:' }), run({ myapps: true })]) {
      expect(other.ipcRenderer.asked).to.equal(0)
      expect(other.listeners.size).to.equal(0)
    }
  })

  it('leave AI Chat out of the home page and the P2P apps page, keeping its pin', async function () {
    const list = await import('../../src/pages/p2p/p2p-list.js')
    const root = { dataset: { peerskyAi: 'on' } }
    globalThis.document = { documentElement: root }
    globalThis.window = { electronAPI: { p2pApps: { list: async () => ({ success: true, apps: [] }) }, settings: { get: async () => null } } }
    try {
      expect((await list.getAllApps()).map((a) => a.id)).to.include('ai-chat')
      root.dataset.peerskyAi = 'off'
      const ids = (await list.getAllApps()).map((a) => a.id)
      expect(ids).to.not.include('ai-chat')
      expect(ids).to.include('chat')
      // Still pinned underneath: it is back once AI is on.
      expect(await list.getPinnedApps()).to.include('ai-chat')
    } finally {
      delete globalThis.document
      delete globalThis.window
    }
    for (const file of ['../../src/pages/peer-bar.js', '../../src/pages/static/js/p2p-app-manager.js']) {
      expect(await source(file), file).to.match(/addEventListener\('peersky-ai-change'/)
    }
  })

  it('hide Local AI in P2PMD and PeerPad', async function () {
    for (const app of ['p2pmd', 'peerpad']) {
      const css = await source(`../../src/pages/p2p/${app}/styles.css`)
      // P2PMD's notice of what Local AI put in the note goes too.
      expect(css, app).to.match(/html\[data-peersky-ai="off"\] #ai-toggle-container,\nhtml\[data-peersky-ai="off"\] #ai-container,\nhtml\[data-peersky-ai="off"\] #aiLogDialog(?:,\nhtml\[data-peersky-ai="off"\] \.ai-done)? \{\n\s+display: none !important;\n\}/)
      expect(await source(`../../src/pages/p2p/${app}/ai-generator.js`), app).to.match(/addEventListener\(["']peersky-ai-change["']/)
    }
  })

  it('show only a note with the way to the setting in AI Chat', async function () {
    const html = await source('../../src/pages/p2p/ai-chat/index.html')
    expect(html).to.match(/html\[data-peersky-ai="off"\] body > :not\(#ai-off\) \{ display: none !important; \}/)
    const note = /<main id="ai-off"[\s\S]*?<\/main>/.exec(html)?.[0] || ''
    expect(note).to.match(/<h1 id="ai-off-title">AI is off<\/h1>/)
    expect(note).to.match(/<a href="peersky:\/\/settings\/llm" target="_blank" rel="noopener">Settings &gt; AI \/ LLMs<\/a>/)
    expect(html.indexOf('./ai-off.js')).to.be.below(html.indexOf('./llm-chat.js'))
    const welcome = await source('../../src/pages/p2p/ai-chat/app-welcome.js')
    expect(welcome).to.match(/if \(typeof document !== 'undefined' && !isAiOff\(\)\) \{/)
    const { isAiOff } = await import('../../src/pages/p2p/ai-chat/ai-off.js')
    expect(isAiOff({ dataset: { peerskyAi: 'off' } })).to.equal(true)
    expect(isAiOff({ dataset: { peerskyAi: 'on' } })).to.equal(false)
    expect(isAiOff({ dataset: {} })).to.equal(false)
  })

  it('show nothing of the AI mesh in Settings while AI is off', async function () {
    const code = await source('../../src/pages/static/js/ai-mesh-settings.js')
    expect(code).to.match(/if \(mesh\) mesh\.hidden = !state\.llm\.enabled\n/)
  })
})
