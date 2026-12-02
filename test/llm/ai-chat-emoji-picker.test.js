// The emoji picker under an agent's picture field
// (src/pages/p2p/ai-chat/emoji-picker.js). His words: "In agent, type emoji
// is just showing text, it should give emoji popup right?"

import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeAgent } from '@p2plabs/peer-llm/agent'
import { EMOJI_LIST_URL, MAX_QUERY, emojiEntries, emojiPicker, findEmoji, hasEmoji } from '../../src/pages/p2p/ai-chat/emoji-picker.js'

const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages')
const LIST = path.join(PAGES, EMOJI_LIST_URL.replace('peersky://', ''))

// A small stand-in for the page's elements.
class El {
  constructor (tag) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.attributes = {}
    this.listeners = {}
    this.className = ''
    this.textContent = ''
    this.value = ''
    this.hidden = false
  }

  setAttribute (k, v) { this.attributes[k] = String(v) }
  getAttribute (k) { return this.attributes[k] }
  addEventListener (type, fn) { (this.listeners[type] ||= []).push(fn) }
  fire (type, event = {}) { for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault () {}, stopPropagation () {}, ...event }) }
  replaceChildren (...nodes) { this.children = nodes; for (const n of nodes) n.parent = this }
  querySelectorAll (selector) { return this.children.filter((c) => c.className === selector.slice(1)) }
  contains (node) { return node === this || this.children.includes(node) }
  closest (selector) { return this.className === selector.slice(1) ? this : null }
  focus () { globalThis.document.activeElement = this }
  get offsetTop () { return this.parent ? Math.floor(this.parent.children.indexOf(this) / 4) * 34 : 0 }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('AI Chat: the emoji picker for an agent\'s picture', function () {
  it('reads PeerChat\'s list, served with PeerSky, and every emoji in it is a picture an agent may have', function () {
    expect(EMOJI_LIST_URL).to.equal('peersky://p2p/peerchat/lib/emojilib-emoji-en-US.json')
    const entries = emojiEntries(JSON.parse(fs.readFileSync(LIST, 'utf8')))
    expect(entries.length).to.be.above(1800)
    for (const { emoji } of entries) expect(normalizeAgent({ name: 'A', picture: emoji, instructions: 'x' }).picture, emoji).to.equal(emoji)
  })

  it('keeps only emoji with their words from the list', function () {
    expect(emojiEntries(null)).to.deep.equal([])
    expect(emojiEntries(['😀'])).to.deep.equal([])
    expect(emojiEntries({ '😀': ['grinning_face', 7, 'x'.repeat(65)], '🐱': 'cat', ['x'.repeat(17)]: ['long'] })).to.deep.equal([{ emoji: '😀', words: ['grinning_face'] }])
  })

  it('finds emoji by their words, those a word starts with first, and the emoji itself', function () {
    const entries = [
      { emoji: '🎓', words: ['graduation_cap', 'education'] },
      { emoji: '😺', words: ['grinning_cat', 'cat'] },
      { emoji: '🐈', words: ['cat', 'animal'] },
      { emoji: '🌲', words: ['tree'] }
    ]
    expect(findEmoji(entries, '').length).to.equal(4)
    expect(findEmoji(entries, ' CAT ').map((e) => e.emoji)).to.deep.equal(['😺', '🐈', '🎓'])
    expect(findEmoji(entries, '🌲').map((e) => e.emoji)).to.deep.equal(['🌲'])
    expect(findEmoji(entries, 'tree' + 'x'.repeat(MAX_QUERY))).to.deep.equal([])
    expect(findEmoji(entries, 42).length).to.equal(4)
  })

  it('tells an emoji typed from words typed to search', function () {
    for (const emoji of ['🦊', '❤️', '🇯🇵', '1️⃣', '👩‍🚀']) expect(hasEmoji(emoji), emoji).to.equal(true)
    for (const words of ['cat', '', 'A1', null]) expect(hasEmoji(words), String(words)).to.equal(false)
  })

  it('opens from the field or its button, searches what is typed, and Enter picks the first one found', async function () {
    const listeners = {}
    const was = { document: globalThis.document, fetch: globalThis.fetch }
    globalThis.document = {
      activeElement: null,
      createElement: (tag) => new El(tag),
      addEventListener: (type, fn) => { listeners[type] = fn },
      removeEventListener: (type, fn) => { if (listeners[type] === fn) delete listeners[type] }
    }
    const fetched = []
    globalThis.fetch = async (url) => {
      fetched.push(url)
      return { ok: true, json: async () => ({ '😺': ['grinning_cat'], '🐈': ['cat'], '🌲': ['tree'] }) }
    }
    try {
      const field = new El('input')
      const button = new El('button')
      const picked = []
      const { panel } = emojiPicker({ field, button, onPick: (emoji) => picked.push(emoji) })
      expect(panel.hidden).to.equal(true)
      expect(button.getAttribute('aria-expanded')).to.equal('false')
      expect(button.getAttribute('aria-controls')).to.equal(panel.id)
      field.fire('click')
      await tick()
      await tick()
      expect(fetched).to.deep.equal([EMOJI_LIST_URL])
      expect(panel.hidden).to.equal(false)
      expect(button.getAttribute('aria-expanded')).to.equal('true')
      expect(panel.children.map((c) => c.textContent)).to.deep.equal(['😺', '🐈', '🌲'])
      expect(panel.children[0].getAttribute('aria-label')).to.equal('grinning cat')
      // Typed words search; nothing is picked by them.
      field.value = 'tree'
      field.fire('input')
      expect(panel.children.map((c) => c.textContent)).to.deep.equal(['🌲'])
      expect(picked).to.deep.equal([])
      field.fire('keydown', { key: 'Enter' })
      expect(picked).to.deep.equal(['🌲'])
      expect(field.value).to.equal('🌲')
      expect(panel.hidden).to.equal(true)
      expect(listeners.pointerdown).to.equal(undefined)
      // A click on one picks it; a click elsewhere closes it.
      button.fire('click')
      await tick()
      panel.fire('click', { target: panel.children[1] })
      expect(picked).to.deep.equal(['🌲', '🐈'])
      button.fire('click')
      await tick()
      listeners.pointerdown({ target: new El('div') })
      expect(panel.hidden).to.equal(true)
      // Escape closes it from the field; nothing found says so.
      field.fire('click')
      await tick()
      field.value = 'zzz'
      field.fire('input')
      expect(panel.children[0].textContent).to.equal('No emoji found')
      field.fire('keydown', { key: 'Escape' })
      expect(panel.hidden).to.equal(true)
      // The list was read once.
      expect(fetched.length).to.equal(1)
    } finally {
      // Node's own fetch and no document again, for the tests after this one.
      globalThis.fetch = was.fetch
      if (was.document === undefined) delete globalThis.document
      else globalThis.document = was.document
    }
  })

  it('is the picture field of the agent editor: an emoji typed is the picture, words typed only search', function () {
    const ui = fs.readFileSync(path.join(PAGES, 'p2p/ai-chat/agents-ui.js'), 'utf8')
    expect(ui).to.include("import { emojiPicker, hasEmoji } from './emoji-picker.js';")
    expect(ui).to.include('if (hasEmoji(value)) pickOwn(value);')
    expect(ui).to.include('const ownPicker = emojiPicker({ field: own, button: ownBtn, onPick: pickOwn, fallback: EMOJI });')
    expect(ui).to.include("const ownBtn = button('icon-btn', '', null, { label: 'Choose emoji' });")
    expect(ui).to.include('pics.append(picRow, ownRow, ownPicker.panel, problemEl(\'picture\'));')
    expect(fs.existsSync(path.join(PAGES, 'p2p/ai-chat/assets/svg/smile.svg'))).to.equal(true)
  })
})
