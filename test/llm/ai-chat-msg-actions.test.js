// What a message has under it (src/pages/p2p/ai-chat/msg-actions.js), the
// same in AI Chat's own chats and an agent's: Copy, Edit and its box,
// Retry, and Read aloud. A small stand-in for the page's elements.

import { expect } from 'chai'
import fs from 'fs'
import { copyButton, editAction, readAloudButton, retryButton } from '../../src/pages/p2p/ai-chat/msg-actions.js'

class El {
  constructor (tag) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.className = ''
    this.attributes = {}
    this.listeners = {}
    this.style = { values: {}, setProperty (k, v) { this.values[k] = v } }
    this.textContent = ''
    this.value = ''
    this.title = ''
    const el = this
    this.classList = {
      add: (c) => { if (!el.classList.contains(c)) el.className = `${el.className} ${c}`.trim() },
      remove: (c) => { el.className = el.className.split(' ').filter((x) => x !== c).join(' ') },
      contains: (c) => el.className.split(' ').includes(c)
    }
  }

  setAttribute (k, v) { this.attributes[k] = String(v) }
  getAttribute (k) { return this.attributes[k] }
  append (...nodes) { this.children.push(...nodes) }
  appendChild (node) { this.children.push(node); return node }
  addEventListener (type, fn) { (this.listeners[type] ||= []).push(fn) }
  click () { for (const fn of this.listeners.click || []) fn({ target: this }) }
  focus () { this.focused = true }
  querySelector (selector) {
    const name = selector.replace(/^\./, '')
    for (const child of this.children) {
      if (child.classList?.contains(name)) return child
      const found = child.querySelector?.(selector)
      if (found) return found
    }
    return null
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('AI Chat: what a message has under it', function () {
  let copied
  before(function () {
    globalThis.document = { createElement: (tag) => new El(tag) }
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (text) => { copied.push(text) } } }, configurable: true })
    globalThis.window = {}
  })
  after(function () {
    delete globalThis.document
    delete globalThis.window
  })
  beforeEach(function () { copied = [] })

  it('Copy copies the words as they are when pressed, and says so for a moment', function () {
    let words = 'First'
    const btn = copyButton(() => words)
    expect(btn.getAttribute('aria-label')).to.equal('Copy')
    words = 'The answer, all of it'
    btn.click()
    expect(copied).to.deep.equal(['The answer, all of it'])
    expect(btn.title).to.equal('Copied')
    expect(btn.classList.contains('done')).to.equal(true)
  })

  it('Edit opens a box with the message, sends what was typed, and Cancel closes it', function () {
    const sent = []
    const edit = editAction(() => 'What is Dune?', (words) => sent.push(words))
    expect(edit.button.getAttribute('aria-label')).to.equal('Edit')
    expect(edit.area.classList.contains('open')).to.equal(false)
    edit.button.click()
    const [box, buttons] = edit.area.children
    const [send, cancel] = buttons.children
    expect(edit.area.classList.contains('open')).to.equal(true)
    expect(box.value).to.equal('What is Dune?')
    expect(box.focused).to.equal(true)
    box.value = '  What is Hyperion?  '
    send.click()
    expect(sent).to.deep.equal(['What is Hyperion?'])
    // Open until the chat takes the words.
    expect(edit.area.classList.contains('open')).to.equal(true)
    edit.close()
    expect(edit.area.classList.contains('open')).to.equal(false)
    edit.button.click()
    cancel.click()
    expect(edit.area.classList.contains('open')).to.equal(false)
    expect(sent.length).to.equal(1)
  })

  it('Retry runs what it was given', function () {
    let runs = 0
    const btn = retryButton(() => runs++)
    expect(btn.getAttribute('aria-label')).to.equal('Retry')
    btn.click()
    expect(runs).to.equal(1)
  })

  it('Read aloud reads an answer with the voice from Settings, and a second press stops it', async function () {
    const said = []
    const spoken = []
    const stopped = []
    let finish = null
    let packs = []
    window._llmBridge = {
      voice: {
        status: async () => ({ available: true, packs }),
        speak: async ({ text }) => { spoken.push(text); return { id: `s${spoken.length}` } },
        speakNext: () => new Promise((resolve) => { finish = () => resolve({ done: true }) }),
        speakStop: async (id) => { stopped.push(id) }
      }
    }
    const say = (text) => said.push(text)
    const one = readAloudButton('a1', () => 'Tide pools are left by the sea.', say)
    // No voice yet: said where to get one, and nothing is read.
    one.click()
    await tick()
    expect(said).to.deep.equal(['No voice yet. Get one in Settings > AI / LLMs, under Voice.'])
    expect(spoken).to.deep.equal([])
    packs = [{ kind: 'tts', installed: true }]
    one.click()
    await tick()
    await tick()
    expect(spoken).to.deep.equal(['Tide pools are left by the sea.'])
    expect(one.title).to.equal('Stop reading')
    // The same answer again: it stops, and is not read again.
    one.click()
    await tick()
    expect(stopped).to.deep.equal(['s1'])
    expect(spoken.length).to.equal(1)
    finish()
    await tick()
    expect(one.title).to.equal('Read aloud')
    // An answer with nothing to read (one that failed) reads nothing.
    const none = readAloudButton('a2', () => '', say)
    none.click()
    await tick()
    expect(spoken.length).to.equal(1)
    delete window._llmBridge
  })

  it('is the one set both chats use: an agent\'s chat builds none of its own', function () {
    const read = (name) => fs.readFileSync(new URL(`../../src/pages/p2p/ai-chat/${name}`, import.meta.url), 'utf8')
    const agents = read('agents-ui.js')
    const chat = read('llm-chat.js')
    for (const page of [agents, chat]) {
      expect(page).to.match(/import \{[^}]*copyButton[^}]*editAction[^}]*readAloudButton[^}]*retryButton[^}]*\} from '\.\/msg-actions\.js';/)
      expect(page).to.include("import { createDictation, joinWords } from './dictation.js';")
      expect(page).to.not.match(/'msg-action-btn'|function makeActionBtn|function safeCopy/)
    }
    // Under an agent's question Copy and Edit; under its answer Copy, Retry
    // and Read aloud; and by its box the microphone and voice mode.
    expect(agents).to.include('actions.append(copyButton(() => bubble.textContent), edit.button);')
    expect(agents).to.include("actions.append(copyButton(() => msg.text), retry, readAloudButton(div, () => (msg.failed ? '' : msg.text), say));")
    expect(agents).to.include('send(words, { again: { at: placeOf(div), text: words } });')
    expect(agents).to.include("send('', { again: { at: placeOf(div) } });")
    expect(agents).to.include('composer.append(promptBox, micBtn, voiceBtn, sendBtn);')
    expect(agents).to.include('send: (text) => send(text, { voice: true }),')
  })
})
