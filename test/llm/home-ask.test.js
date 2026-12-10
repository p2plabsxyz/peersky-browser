// The home page's Local AI bar, as on the phone: a question typed there goes
// to AI Chat in the same tab, which asks it with web search on. Only the
// home page can leave one, only that tab's AI Chat can take it, once, and
// nothing goes while AI or the bar is off.

import { expect } from 'chai'
import { readFileSync } from 'node:fs'
import esmock from 'esmock'

const source = (file) => readFileSync(new URL(file, import.meta.url), 'utf8')

describe('the Local AI bar on the home page', function () {
  async function load (settings = { llm: { enabled: true }, showAiBar: true }) {
    const handlers = new Map()
    const env = { settings, now: 1000 }
    const mod = await esmock.strict.p('../../src/llm/home-ask.js', {
      '../../src/settings-manager.js': { default: { get settings () { return env.settings } } }
    }, {
      electron: { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) } }
    })
    mod.setupHomeAskIpc()
    const homeAsk = mod.createHomeAsk({ settings: () => env.settings, now: () => env.now })
    const event = (url, id = 7, parent = null) => ({ senderFrame: { url, parent }, sender: { id } })
    const ask = (text, url = 'peersky://home/', id = 7, parent = null) => homeAsk.ask(event(url, id, parent), text)
    const take = (url = 'peersky://p2p/ai-chat/', id = 7, parent = null) => homeAsk.take(event(url, id, parent))
    return { mod, env, handlers, ask, take }
  }

  it('hands the question to AI Chat in the same tab, once', async function () {
    const { ask, take } = await load()
    expect(ask('  What is a peer to peer network?  ')).to.equal(true)
    expect(take()).to.equal('What is a peer to peer network?')
    expect(take()).to.equal(null)
  })

  it('takes the question from the home page alone, in its top frame', async function () {
    const { ask } = await load()
    for (const url of ['https://example.com/', 'peersky://settings/', 'peersky://p2p/ai-chat/', 'peersky://myapps/home/', 'hyper://home/', 'not a url']) {
      expect(() => ask('Hi', url), url).to.throw('Forbidden')
    }
    expect(() => ask('Hi', 'peersky://home/', 7, { url: 'https://example.com/' }), 'a frame inside the home page').to.throw('Forbidden')
  })

  it('gives it to AI Chat in that tab alone', async function () {
    const { ask, take } = await load()
    ask('Hi')
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/ai-chat-other/', 'peersky://home/', 'https://example.com/ai-chat/']) {
      expect(() => take(url), url).to.throw('Forbidden')
    }
    expect(() => take('peersky://p2p/ai-chat/', 7, { url: 'peersky://p2p/ai-chat/' }), 'a frame inside AI Chat').to.throw('Forbidden')
    // Another tab's AI Chat gets nothing, and this tab's still gets it.
    expect(take('peersky://p2p/ai-chat/', 8)).to.equal(null)
    expect(take('peersky://p2p/ai-chat/index.html')).to.equal('Hi')
  })

  it('keeps nothing while AI or the bar is off', async function () {
    const off = await load({ llm: { enabled: false }, showAiBar: true })
    expect(off.ask('Hi')).to.equal(false)
    expect(off.take()).to.equal(null)
    const hidden = await load({ llm: { enabled: true }, showAiBar: false })
    expect(hidden.ask('Hi')).to.equal(false)
    expect(hidden.take()).to.equal(null)
    // AI turned off between Enter and AI Chat: nothing is asked.
    const late = await load()
    late.ask('Hi')
    late.env.settings = { llm: { enabled: false }, showAiBar: true }
    expect(late.take()).to.equal(null)
  })

  it('takes only text, trimmed and held to the phone\'s length, for a short while', async function () {
    const { mod, env, ask, take } = await load()
    for (const text of ['', '   ', null, 42, { text: 'Hi' }, ['Hi']]) expect(ask(text), String(text)).to.equal(false)
    ask('x'.repeat(mod.HOME_ASK_MAX_CHARS + 50))
    expect(take()).to.have.length(mod.HOME_ASK_MAX_CHARS)
    ask('Hi')
    env.now += mod.HOME_ASK_WAIT_MS + 1
    expect(take()).to.equal(null)
    // Another ask replaces the first, and ones never taken go.
    ask('First', 'peersky://home/', 9)
    env.now += mod.HOME_ASK_WAIT_MS + 1
    ask('Second')
    expect(take('peersky://p2p/ai-chat/', 9)).to.equal(null)
    expect(take()).to.equal('Second')
  })

  it('listens on the two channels the preload uses', async function () {
    const { handlers } = await load()
    expect([...handlers.keys()]).to.deep.equal(['home-ask-ai', 'ai-chat-home-question'])
    const preload = source('../../src/pages/unified-preload.js')
    expect(preload).to.include("askAI: (question) => ipcRenderer.invoke('home-ask-ai', typeof question === 'string' ? question.slice(0, 32000) : '')")
    expect(preload).to.include("homeQuestion: () => ipcRenderer.invoke('ai-chat-home-question')")
    // The home page reads the bar's setting and nothing more.
    expect(preload).to.include("const allowedKeys = ['showClock', 'showAiBar', 'wallpaper', 'clockFormat', 'pinnedP2PApps']")
  })

  it('is shown only with AI on and the bar on', async function () {
    const { mod } = await load()
    expect(mod.homeAskOn({ llm: { enabled: true } })).to.equal(true)
    expect(mod.homeAskOn({ llm: { enabled: true }, showAiBar: true })).to.equal(true)
    expect(mod.homeAskOn({ llm: { enabled: true }, showAiBar: false })).to.equal(false)
    expect(mod.homeAskOn({ llm: { enabled: false }, showAiBar: true })).to.equal(false)
    expect(mod.homeAskOn({})).to.equal(false)
    const bar = source('../../src/pages/static/js/home-ai-bar.js')
    expect(bar).to.include("this.hidden = !this.wanted || document.documentElement.dataset.peerskyAi === 'off'")
  })

  it('has AI Chat ask it in a new chat with web search on, or leave it in the box with no model yet', function () {
    const page = source('../../src/pages/p2p/ai-chat/llm-chat.js')
    const start = page.indexOf('async function askFromHome()')
    expect(start).to.be.greaterThan(-1)
    const body = page.slice(start, page.indexOf('\n}\n', start))
    expect(body).to.match(/if \(messagesEl\.querySelector\('\.message'\)\) startNewSession\(\);\s+setWeb\(true\);/)
    expect(body).to.match(/if \(needsModel\(info\)\) \{\s+showDraft\(question\);\s+saveDraft\(currentSessionId, question\);/)
    expect(body).to.include('send(question);')
    expect(page).to.match(/await modelInfoReady;\s+await askFromHome\(\);\s+\}\)\(\);/)
  })
})
