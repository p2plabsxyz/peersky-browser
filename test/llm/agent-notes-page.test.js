// P2PMD's notes page, kept out of sight for an agent's calls
// (src/llm/agents/notes-page.js): one page for a run of calls, its view held
// so a garbage collection cannot free it, never closed under a call that is
// on its way, a call made again once when its page went away, and nothing
// but P2PMD's own functions for agents can be called on it.

import { expect } from 'chai'
import esmock from 'esmock'
import sinon from 'sinon'
import v8 from 'v8'
import vm from 'vm'
import { EventEmitter } from 'events'

// What a call on a page that is gone gets: no answer, ever.
const NEVER = new Promise(() => {})

async function load () {
  const env = { opened: 0, closed: 0, scripts: [], pages: [], views: [], slow: null, slowOn: '', loading: null, on: null }
  class WebContentsView {
    constructor () {
      env.opened++
      env.views.push(new WeakRef(this))
      const contents = new EventEmitter()
      let gone = false
      Object.assign(contents, {
        loadURL: async (url) => {
          env.url = url
          if (env.loading) await env.loading
          if (gone) await NEVER
        },
        isDestroyed: () => gone,
        close: () => {
          if (gone) return
          gone = true
          env.closed++
          contents.emit('destroyed')
        },
        // Freed, or its process gone, without anybody closing it.
        die: () => {
          gone = true
          contents.emit('destroyed')
        },
        executeJavaScript: async (code) => {
          if (code.includes('typeof window.p2pmdNotes?.agent?.list')) return true
          env.scripts.push(code)
          const answer = env.on ? env.on(code, contents) : undefined
          if (answer !== undefined) return answer
          if (env.slow && code.includes(env.slowOn)) await env.slow
          if (gone) return NEVER
          return 'answer'
        }
      })
      // The page is kept here for the test to end it. The view is not:
      // only the code under test can hold that.
      env.pages.push(contents)
      this.webContents = contents
    }
  }
  const page = await esmock.strict('../../src/llm/agents/notes-page.js', {
    '../../src/session.js': { getBrowserSession: () => ({}) }
  }, { electron: { default: { WebContentsView } } })
  return { page, env }
}

const writes = (env) => env.scripts.filter((code) => code.includes('.write('))

describe('P2PMD\'s notes page for agents', function () {
  let clock
  beforeEach(function () { clock = sinon.useFakeTimers() })
  afterEach(function () { clock.restore() })

  it('opens P2PMD\'s own page once for calls that follow each other, and closes it when idle', async function () {
    const { page, env } = await load()
    expect(await page.onAgentNotesPage('find', 'Reading')).to.equal('answer')
    expect(await page.onAgentNotesPage('read', 'hs://s000abc')).to.equal('answer')
    expect(env.url).to.equal('peersky://p2p/p2pmd/notes-transfer.html')
    expect(env.opened).to.equal(1)
    await clock.tickAsync(16000)
    expect(env.closed).to.equal(1)
    await page.onAgentNotesPage('list')
    expect(env.opened).to.equal(2)
    page.closeAgentNotesPage()
  })

  it('holds the page\'s view while the page is in use, so a garbage collection cannot free the page', async function () {
    // Electron frees a view nothing holds, and its page with it: a call on
    // its way then never hears back. Real timers and a real collection.
    clock.restore()
    v8.setFlagsFromString('--expose-gc')
    const collect = vm.runInNewContext('gc')
    const turn = () => new Promise((resolve) => setImmediate(resolve))
    const { page, env } = await load()
    await page.onAgentNotesPage('list')
    await turn()
    collect()
    await turn()
    collect()
    expect(env.views[0].deref(), 'the view is still held between two calls').to.not.equal(undefined)
    // And under a call that takes a while.
    let finish
    env.slowOn = '.write('
    env.slow = new Promise((resolve) => { finish = resolve })
    const write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {})
    await turn()
    collect()
    await turn()
    collect()
    expect(env.views[0].deref(), 'the view is still held under a call').to.not.equal(undefined)
    finish()
    expect(await write).to.equal('answer')
    expect(env.opened).to.equal(1)
    page.closeAgentNotesPage()
  })

  it('is not closed under a call on its way by the wait an earlier call left', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('find', 'Reading')
    await clock.tickAsync(10000)
    // A write that takes a while, begun 10 s after the call before it.
    let finish
    env.slow = new Promise((resolve) => { finish = resolve })
    const write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {})
    await clock.tickAsync(10000)
    expect(env.closed).to.equal(0)
    finish()
    expect(await write).to.equal('answer')
    env.slow = null
    await clock.tickAsync(14000)
    expect(env.closed).to.equal(0)
    await clock.tickAsync(2000)
    expect(env.closed).to.equal(1)
  })

  it('makes a call that arrives while the page is still loading wait for it, on the one page', async function () {
    const { page, env } = await load()
    let loaded
    env.loading = new Promise((resolve) => { loaded = resolve })
    const write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {})
    const list = page.onAgentNotesPage('list')
    await clock.tickAsync(5000)
    expect(env.opened).to.equal(1)
    expect(env.scripts).to.deep.equal([])
    loaded()
    expect(await write).to.equal('answer')
    expect(await list).to.equal('answer')
    expect(env.opened).to.equal(1)
    expect(writes(env)).to.have.length(1)
    page.closeAgentNotesPage()
  })

  it('never fails a write because its page went away: while loading, between two calls, or under the write', async function () {
    const { page, env } = await load()
    // Gone while it loads: the load is never answered.
    env.loading = NEVER
    let write = page.onAgentNotesPage('write', 'hs://s000abc', 'one', {})
    await clock.tickAsync(100)
    env.loading = null
    env.pages[0].die()
    expect(await write).to.equal('answer')
    expect(env.opened).to.equal(2)
    expect(writes(env)).to.have.length(1)
    // Gone between two calls.
    env.pages[1].die()
    expect(await page.onAgentNotesPage('write', 'hs://s000abc', 'two', {})).to.equal('answer')
    expect(env.opened).to.equal(3)
    expect(writes(env)).to.have.length(2)
    // Gone under the write: the write it was sent is never answered. It
    // is made again on a new page, well before its time runs out.
    env.on = (code, contents) => {
      if (!code.includes('.write(') || contents !== env.pages[2]) return undefined
      Promise.resolve().then(() => contents.die())
      return NEVER
    }
    write = page.onAgentNotesPage('write', 'hs://s000abc', 'three', {})
    await clock.tickAsync(100)
    expect(await write).to.equal('answer')
    expect(env.opened).to.equal(4)
    // The same whole text, once more: what the page's write leaves is the same.
    expect(writes(env).slice(2)).to.deep.equal([
      '(async () => window.p2pmdNotes.agent.write(...["hs://s000abc","three",{}]))()',
      '(async () => window.p2pmdNotes.agent.write(...["hs://s000abc","three",{}]))()'
    ])
    // A page that goes away twice running is the end of it.
    env.on = (code, contents) => {
      if (!code.includes('.write(')) return undefined
      Promise.resolve().then(() => contents.die())
      return NEVER
    }
    const error = await page.onAgentNotesPage('write', 'hs://s000abc', 'four', {}).catch((e) => e)
    expect(error.message).to.equal('P2PMD notes page closed')
    expect(writes(env)).to.have.length(6)
    page.closeAgentNotesPage()
  })

  it('carries a write through when another call\'s failure closes the page under it', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('list')
    // A read that fails closes the page, while a write is on its way to it.
    let fail
    const failing = new Promise((resolve, reject) => { fail = reject })
    env.on = (code, contents) => {
      if (contents !== env.pages[0]) return undefined
      return code.includes('.read(') ? failing : NEVER
    }
    const write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {})
    const read = page.onAgentNotesPage('read', 'hs://s000abc')
    await clock.tickAsync(100)
    fail(new Error('Script failed to execute'))
    expect(await read).to.equal('answer')
    expect(await write).to.equal('answer')
    // One new page for both, and the old one closed.
    expect(env.opened).to.equal(2)
    expect(env.closed).to.equal(1)
    page.closeAgentNotesPage()
  })

  it('opens a new page for a call that arrives as the idle one is closed', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('list')
    await clock.tickAsync(15000)
    expect(env.closed).to.equal(1)
    expect(await page.onAgentNotesPage('write', 'hs://s000abc', 'text', {})).to.equal('answer')
    expect(env.opened).to.equal(2)
    expect(writes(env)).to.have.length(1)
    page.closeAgentNotesPage()
  })

  it('takes a note as made when the page that went away had made it', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('list')
    env.on = (code, contents) => {
      if (code.includes('.create(') && contents === env.pages[0]) {
        Promise.resolve().then(() => contents.die())
        return NEVER
      }
      // The new page: the key is taken, and the note has the text asked for.
      if (code.includes('.create(')) return false
      if (code.includes('.read(')) return { key: 'hs://s000abc', name: 'Diary', text: '# Diary\nfirst' }
      return undefined
    }
    expect(await page.onAgentNotesPage('create', 'hs://s000abc', '# Diary\nfirst', 'Diary')).to.equal(true)
    // Another text under that key is not this note.
    env.on = (code, contents) => {
      if (code.includes('.create(') && contents === env.pages[1]) {
        Promise.resolve().then(() => contents.die())
        return NEVER
      }
      if (code.includes('.create(')) return false
      if (code.includes('.read(')) return { key: 'hs://s000abc', name: 'Diary', text: '# Diary\nother' }
      return undefined
    }
    expect(await page.onAgentNotesPage('create', 'hs://s000abc', '# Diary\nfirst', 'Diary')).to.equal(false)
    page.closeAgentNotesPage()
  })

  it('sends arguments as data, and calls nothing but the functions for agents', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('find', '"); alert(1); ("')
    expect(env.scripts[0]).to.equal('(async () => window.p2pmdNotes.agent.find(...["\\"); alert(1); (\\""]))()')
    for (const method of ['export', 'import', 'constructor', '__proto__', 'find(1);x', '']) {
      let error = null
      await page.onAgentNotesPage(method).catch((e) => { error = e })
      expect(error?.message, method).to.equal('Unknown notes call')
    }
    expect(env.scripts.length).to.equal(1)
    page.closeAgentNotesPage()
  })

  it('opens the page again for a read that failed, and sends no write again after PeerSky closed the page or its time ran out', async function () {
    const { page, env } = await load()
    await page.onAgentNotesPage('list')
    page.closeAgentNotesPage()
    expect(await page.onAgentNotesPage('list')).to.equal('answer')
    // A read whose page fails it is made again on a new page.
    let failed = false
    env.on = (code) => {
      if (failed || !code.includes('.find(')) return undefined
      failed = true
      throw new Error('Script failed to execute')
    }
    expect(await page.onAgentNotesPage('find', 'Reading')).to.equal('answer')
    env.on = null
    // PeerSky closes the page under a write (AI went off): the write
    // fails, and is not made again.
    let finish
    env.slowOn = '.write('
    env.slow = new Promise((resolve) => { finish = resolve })
    let write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {}).catch((e) => e)
    await clock.tickAsync(10)
    const opened = env.opened
    page.closeAgentNotesPage()
    finish()
    expect((await write).message).to.equal('P2PMD notes page closed')
    expect(writes(env)).to.have.length(1)
    expect(env.opened).to.equal(opened)
    // A write the page never answers, on a page that is still there: it
    // fails when its time runs out, and is not made again.
    env.slow = null
    env.on = (code) => code.includes('.write(') ? NEVER : undefined
    write = page.onAgentNotesPage('write', 'hs://s000abc', 'text', {}).catch((e) => e)
    await clock.tickAsync(46000)
    expect((await write).message).to.equal('P2PMD notes page did not answer')
    expect(writes(env)).to.have.length(2)
  })
})
