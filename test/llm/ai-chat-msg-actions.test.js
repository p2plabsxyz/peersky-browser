// What a message has under it (src/pages/p2p/ai-chat/msg-actions.js), the
// same in AI Chat's own chats and an agent's: Read more, Copy, Edit and its
// box, Retry, and Read aloud, and the message boxes that grow and expand.
// A small stand-in for the page's elements.

import { expect } from 'chai'
import fs from 'fs'
import { copyButton, editAction, foldLong, growingBox, isLongMessage, readAloudButton, retryButton, READ_MORE_CHARS, READ_MORE_LINES } from '../../src/pages/p2p/ai-chat/msg-actions.js'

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
    this.hidden = false
    this.parent = null
    const el = this
    this.classList = {
      add: (c) => { if (!el.classList.contains(c)) el.className = `${el.className} ${c}`.trim() },
      remove: (c) => { el.className = el.className.split(' ').filter((x) => x !== c).join(' ') },
      contains: (c) => el.className.split(' ').includes(c),
      toggle: (c, on = !el.classList.contains(c)) => { if (on) el.classList.add(c); else el.classList.remove(c); return on }
    }
  }

  setAttribute (k, v) { this.attributes[k] = String(v) }
  getAttribute (k) { return this.attributes[k] }
  append (...nodes) { for (const node of nodes) this.appendChild(node) }
  appendChild (node) { this.children.push(node); node.parent = this; return node }
  after (node) { const at = this.parent.children.indexOf(this); this.parent.children.splice(at + 1, 0, node); node.parent = this.parent }
  remove () { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null }
  scrollIntoView () { this.scrolled = (this.scrolled || 0) + 1 }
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
    const [, send, cancel] = buttons.children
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

  // His words: "Expand input box option when i edit the ai-chat message".
  it('the edit box grows with the words up to a limit, and Expand makes it tall until it closes', function () {
    const edit = editAction(() => 'A long question', () => {})
    const [box, buttons] = edit.area.children
    const [expand] = buttons.children
    box.clientWidth = 600
    box.scrollHeight = 900
    edit.button.click()
    expect(box.style.height).to.equal('320px')
    expect(expand.hidden).to.equal(false)
    expect(expand.getAttribute('aria-label')).to.equal('Expand')
    expand.click()
    expect(box.classList.contains('big')).to.equal(true)
    // Tall by its CSS, whatever it holds.
    expect(box.style.height).to.equal('')
    expect(expand.getAttribute('aria-label')).to.equal('Collapse')
    expect(expand.querySelector('.icon').style.values['--icon']).to.equal('url(./assets/svg/arrows-angle-contract.svg)')
    expect(box.focused).to.equal(true)
    // Its Send and Cancel stay in view.
    expect(expand.scrolled).to.equal(1)
    // Typing keeps it tall; closing gives the next edit the usual box.
    for (const fn of box.listeners.input) fn()
    expect(box.style.height).to.equal('')
    edit.close()
    expect(box.classList.contains('big')).to.equal(false)
    expect(expand.getAttribute('aria-label')).to.equal('Expand')
    box.scrollHeight = 40
    edit.button.click()
    expect(box.style.height).to.equal('40px')
    // Short words: Expand is still there in the edit box.
    expect(expand.hidden).to.equal(false)
  })

  it('the message box shows Expand only once its words fill it, and never measures a box with no width', function () {
    const box = new El('textarea')
    const size = growingBox(box)
    box.clientWidth = 0
    box.scrollHeight = 4000
    size.fit()
    expect(box.style.height).to.equal(undefined)
    box.clientWidth = 700
    box.scrollHeight = 29
    size.fit()
    expect(box.style.height).to.equal('29px')
    expect(size.button.hidden).to.equal(true)
    box.scrollHeight = 400
    size.fit()
    expect(box.style.height).to.equal('160px')
    expect(size.button.hidden).to.equal(false)
    size.button.click()
    expect(box.classList.contains('big')).to.equal(true)
    // Sent: back to its usual size, and Expand goes with the words.
    box.scrollHeight = 29
    size.set(false)
    expect(box.style.height).to.equal('29px')
    expect(size.button.hidden).to.equal(true)
  })

  // His words: "Read more for longer length message in ai-chat".
  it('a long message of the person\'s is folded with Read more, by PeerChat\'s rule', function () {
    expect(READ_MORE_CHARS).to.equal(600)
    expect(READ_MORE_LINES).to.equal(12)
    expect(isLongMessage('x'.repeat(600))).to.equal(false)
    expect(isLongMessage('x'.repeat(601))).to.equal(true)
    expect(isLongMessage(Array(12).fill('line').join('\n'))).to.equal(false)
    expect(isLongMessage(Array(13).fill('line').join('\n'))).to.equal(true)
    expect(isLongMessage(null)).to.equal(false)
    expect(isLongMessage({ length: 9999 })).to.equal(false)

    const message = new El('div')
    const bubble = new El('div')
    message.append(bubble, new El('div'))
    const long = 'word '.repeat(200)
    bubble.textContent = long
    foldLong(bubble, long)
    const more = message.children[1]
    expect(more.className).to.equal('msg-read-more')
    expect(bubble.classList.contains('msg-collapsed')).to.equal(true)
    expect(more.textContent).to.equal('Read more')
    expect(more.getAttribute('aria-expanded')).to.equal('false')
    expect(more.getAttribute('aria-controls')).to.equal(bubble.id)
    more.click()
    expect(bubble.classList.contains('msg-collapsed')).to.equal(false)
    expect(more.textContent).to.equal('Show less')
    expect(more.getAttribute('aria-expanded')).to.equal('true')
    more.click()
    expect(bubble.classList.contains('msg-collapsed')).to.equal(true)
    expect(bubble.scrolled).to.equal(1)
    // Only what shows is cut: the words are all there for Copy and Edit.
    expect(bubble.textContent).to.equal(long)
    // Folded again after an edit, once; unfolded when it is short now.
    foldLong(bubble, long)
    expect(message.children.filter((c) => c.className === 'msg-read-more').length).to.equal(1)
    foldLong(bubble, 'Short now')
    expect(message.children.includes(more)).to.equal(false)
    expect(bubble.classList.contains('msg-collapsed')).to.equal(false)
    // A short one gets nothing.
    const plain = new El('div')
    message.append(plain)
    foldLong(plain, 'Hi')
    expect(plain.classList.contains('msg-collapsed')).to.equal(false)
    expect(message.children.filter((c) => c.className === 'msg-read-more').length).to.equal(0)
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

  it('folds the person\'s own long messages in both chats, never an answer, and prints them whole', function () {
    const read = (name) => fs.readFileSync(new URL(`../../src/pages/p2p/ai-chat/${name}`, import.meta.url), 'utf8')
    const agents = read('agents-ui.js')
    const chat = read('llm-chat.js')
    const page = read('index.html')
    // AI Chat's own: as drawn, after an edit, and when voice mode adds to the question.
    expect(chat).to.include("if (role === 'user') foldLong(bubble, content);")
    expect(chat).to.include('function setQuestion(bubble, text) {\n  setBubble(bubble, text);\n  foldLong(bubble, text);\n  updateTitle();\n}')
    expect(chat).to.include('setQuestion(bubble, newContent);')
    expect(chat).to.include("setQuestion(msgEl.querySelector('.msg-bubble'), text);")
    // An agent's: as drawn and after an edit.
    expect(agents).to.include('  foldLong(bubble, text);\n  return div;')
    expect(agents).to.include('bubble.replaceChildren(again.text);\n      foldLong(bubble, again.text);')
    expect((chat + agents).match(/foldLong\(/g).length).to.equal(4)
    // Folded by CSS only; a printed chat shows it all, with no Read more.
    expect(page).to.match(/\.msg-bubble\.msg-collapsed \{[^}]*max-height: 15em; overflow: hidden;/)
    expect(page).to.include('.msg-bubble.msg-collapsed { max-height: none; -webkit-mask-image: none; mask-image: none; }')
    expect(page).to.include('#sidebar, #message-form, .msg-actions, .msg-versions, .msg-edit-area, .msg-read-more, #drop-overlay,')
    // Both message boxes grow and expand the same way.
    expect(chat).to.include('const promptSize    = growingBox(promptBox);')
    expect(chat).to.include('micBtn.before(promptSize.button);')
    expect(agents).to.include('const promptSize = growingBox(promptBox);')
    for (const code of [chat, agents]) {
      expect(code).to.include('promptSize.set(false);')
      expect(code).to.not.match(/Math\.min\(promptBox\.scrollHeight/)
    }
    expect(page).to.include('.msg-edit-textarea.big, #promptBox.big, .ag-prompt.big { height: 60vh; max-height: none; }')
    expect(page).to.include('.box-expand[hidden] { display: none; }')
    for (const icon of ['arrows-angle-expand', 'arrows-angle-contract']) {
      expect(fs.existsSync(new URL(`../../src/pages/p2p/ai-chat/assets/svg/${icon}.svg`, import.meta.url))).to.equal(true)
    }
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
    expect(agents).to.include('composer.append(promptBox, promptSize.button, micBtn, voiceBtn, sendBtn);')
    expect(agents).to.include('send: (text) => send(text, { voice: true }),')
  })
})
