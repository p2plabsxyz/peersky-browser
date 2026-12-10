// The home page's Local AI bar is keyboard first: "/" anywhere on the page
// starts a question, Esc clears it and then leaves the bar, Enter asks it, and
// a click anywhere on the bar starts typing. None of it works while the bar is
// hidden, with AI off or the bar turned off.

import { expect } from 'chai'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SCRIPT = readFileSync(new URL('../../src/pages/static/js/home-ai-bar.js', import.meta.url), 'utf8')

class FakeEvent {
  constructor (type, init = {}) {
    Object.assign(this, { type, key: '', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, defaultPrevented: false, ...init })
  }

  preventDefault () { this.defaultPrevented = true }
}

// Just enough of a page for the bar: elements with attributes, children,
// events that bubble, and focus.
async function homePage ({ ai = 'on', showAiBar = true } = {}) {
  let active = null
  class Target {
    constructor () { this.handlers = {} }
    addEventListener (type, fn) { (this.handlers[type] ||= []).push(fn) }
    dispatchEvent (event) {
      event.target ??= this
      for (let node = this; node; node = node.parentNode) {
        for (const fn of node.handlers[event.type] || []) fn(event)
      }
      return event
    }
  }
  class HTMLElement extends Target {
    constructor (tag = 'ai-home-bar') {
      super()
      Object.assign(this, { tagName: tag.toUpperCase(), attributes: {}, children: [], parentNode: null, hidden: false, value: '', isContentEditable: false })
    }

    setAttribute (name, value) { this.attributes[name] = String(value) }
    append (...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node) } }
    focus () { active = this }
    blur () { if (active === this) active = null }
    closest (selectors) {
      const tags = selectors.split(',').map((tag) => tag.trim().toUpperCase())
      for (let node = this; node instanceof HTMLElement; node = node.parentNode) if (tags.includes(node.tagName)) return node
      return null
    }
  }
  const document = new Target()
  document.parentNode = null
  document.documentElement = { dataset: { peerskyAi: ai } }
  document.createElement = (tag) => new HTMLElement(tag)
  document.body = new HTMLElement('body')
  document.body.parentNode = document
  const asked = []
  const defined = {}
  const window = {
    customElements: { define: (name, element) => { defined[name] = element } },
    location: { href: 'peersky://home/' },
    electronAPI: {
      settings: { get: async (key) => (key === 'showAiBar' ? showAiBar : undefined) },
      onShowAiBarChanged: () => {},
      askAI: async (question) => { asked.push(question); return true }
    }
  }
  vm.runInNewContext(SCRIPT, { window, document, HTMLElement, console })
  const AiHomeBar = defined['ai-home-bar']
  const bar = new AiHomeBar()
  document.body.append(bar)
  bar.connectedCallback()
  await new Promise((resolve) => setImmediate(resolve))
  const [form] = bar.children
  const [robot, input, send] = form.children
  const key = (target, name, init) => target.dispatchEvent(new FakeEvent('keydown', { key: name, ...init }))
  return { window, document, bar, form, robot, input, send, asked, key, focused: () => active }
}

describe("the Local AI bar's keys", function () {
  it('starts a question on "/" from anywhere on the page', async function () {
    const page = await homePage()
    expect(page.input.attributes['aria-keyshortcuts']).to.equal('/')
    expect(page.key(page.document.body, '/').defaultPrevented).to.equal(true)
    expect(page.focused()).to.equal(page.input)
    page.input.blur()
    page.key(page.robot, '/')
    expect(page.focused()).to.equal(page.input)
  })

  it('leaves "/" alone with a modifier, while composing, or while typing in a field', async function () {
    const page = await homePage()
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(page.key(page.document.body, '/', init).defaultPrevented, JSON.stringify(init)).to.equal(false)
    }
    // A "/" typed in the bar, or in another field, is text.
    page.input.focus()
    expect(page.key(page.input, '/').defaultPrevented).to.equal(false)
    const note = page.document.createElement('div')
    note.isContentEditable = true
    page.document.body.append(note)
    note.focus()
    expect(page.key(note, '/').defaultPrevented).to.equal(false)
    expect(page.focused()).to.equal(note)
  })

  it('does nothing while the bar is hidden: AI off, or the bar turned off', async function () {
    for (const options of [{ ai: 'off' }, { showAiBar: false }]) {
      const page = await homePage(options)
      expect(page.bar.hidden, JSON.stringify(options)).to.equal(true)
      expect(page.key(page.document.body, '/').defaultPrevented).to.equal(false)
      expect(page.focused()).to.equal(null)
    }
  })

  it('clears the question on Esc, then leaves the bar', async function () {
    const page = await homePage()
    page.input.focus()
    page.input.value = 'What is a peer to peer network?'
    page.send.hidden = false
    page.key(page.input, 'Escape', { isComposing: true })
    expect(page.input.value, 'Esc that ends typing in another script').to.equal('What is a peer to peer network?')
    page.key(page.input, 'Escape')
    expect(page.input.value).to.equal('')
    expect(page.send.hidden).to.equal(true)
    expect(page.focused()).to.equal(page.input)
    page.key(page.input, 'Escape')
    expect(page.focused()).to.equal(null)
  })

  it('asks AI Chat on Enter and opens it in this tab', async function () {
    const page = await homePage()
    page.input.value = '  What is a peer to peer network?  '
    const submit = page.form.dispatchEvent(new FakeEvent('submit'))
    await new Promise((resolve) => setImmediate(resolve))
    expect(submit.defaultPrevented).to.equal(true)
    expect(page.asked).to.deep.equal(['What is a peer to peer network?'])
    expect(page.window.location.href).to.equal('peersky://p2p/ai-chat/')
    expect(page.input.value).to.equal('')
  })

  it('starts typing on a click anywhere on the bar, and leaves its buttons alone', async function () {
    const page = await homePage()
    expect(page.form.dispatchEvent(new FakeEvent('mousedown')).defaultPrevented).to.equal(true)
    expect(page.focused()).to.equal(page.input)
    page.input.blur()
    expect(page.robot.dispatchEvent(new FakeEvent('mousedown')).defaultPrevented).to.equal(false)
    expect(page.focused()).to.equal(null)
  })
})
