// AI Chat's tab is named after the chat on screen, so two AI Chat tabs can
// be told apart: every one said "AI Chat" (tab-title.js).
import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAT_TITLE, chatTitle, showAgentTitle, showChatTitle } from '../../src/pages/p2p/ai-chat/tab-title.js'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages/p2p/ai-chat')
const read = (name) => fs.readFileSync(path.join(APP, name), 'utf8').replace(/\r\n/g, '\n')

describe('AI Chat: the tab is named after its chat', function () {
  it('takes the name given, else the first question, else the first file', function () {
    expect(chatTitle({ name: 'Trip plans', question: 'Plan a hike' })).to.equal('Trip plans')
    expect(chatTitle({ question: '  What is\nthe tallest   mountain?  ' })).to.equal('What is the tallest mountain?')
    expect(chatTitle({ name: '   ', question: '', file: 'notes.pdf' })).to.equal('notes.pdf')
    // Names kept by older versions began with a pin.
    expect(chatTitle({ name: '\u{1F4CC} Trip plans' })).to.equal('Trip plans')
  })

  it('is "AI Chat" for a new chat and for an incognito one, whatever was asked', function () {
    expect(CHAT_TITLE).to.equal('AI Chat')
    expect(chatTitle()).to.equal('AI Chat')
    expect(chatTitle({ name: '', question: '' })).to.equal('AI Chat')
    expect(chatTitle({ question: 'What is my blood test about?', incognito: true })).to.equal('AI Chat')
  })

  it('keeps a long question short enough for a tab', function () {
    const title = chatTitle({ question: 'Explain how the planets in our solar system formed from the disk around the young sun' })
    expect(title).to.equal('Explain how the planets in our solar system form...')
    expect(title.length).to.be.at.most(51)
  })

  it("shows an agent's chat over AI Chat's own, and AI Chat's again once it is left", function () {
    const before = globalThis.document
    globalThis.document = { title: 'AI Chat' }
    try {
      showChatTitle('Trip plans')
      expect(document.title).to.equal('Trip plans')
      showAgentTitle('Find a paper on bees')
      expect(document.title).to.equal('Find a paper on bees')
      // A new chat in AI Chat's own list meanwhile changes nothing on screen.
      showChatTitle('')
      expect(document.title).to.equal('Find a paper on bees')
      showAgentTitle(null)
      expect(document.title).to.equal('AI Chat')
      showAgentTitle('')
      expect(document.title).to.equal('AI Chat')
      showAgentTitle(null)
      showChatTitle('Trip plans')
      expect(document.title).to.equal('Trip plans')
    } finally {
      showAgentTitle(null)
      showChatTitle('')
      globalThis.document = before
    }
  })

  it('names the tab as a chat opens, is asked, edited or renamed, and as an agent chat shows', function () {
    const page = read('llm-chat.js')
    const update = page.slice(page.indexOf('function updateTitle() {'), page.indexOf('new MutationObserver(updateTitle)'))
    expect(update).to.include('name: getTitles()[currentSessionId],')
    expect(update).to.include("question: first ? bubbleText(first.querySelector('.msg-bubble')) : '',")
    expect(update).to.include('incognito: isIncognito(currentSessionId)')
    // Opening a chat, starting one and sending the first question change the
    // messages on screen.
    expect(page).to.include('new MutationObserver(updateTitle).observe(messagesEl, { childList: true });')
    // An edit, and a new name.
    expect(page.slice(page.indexOf('function setQuestion(bubble, text) {'), page.indexOf('function isNotice('))).to.include('updateTitle();')
    const at = page.indexOf("document.getElementById('rename-save')")
    const rename = page.slice(at, page.indexOf("document.getElementById('rename-input').addEventListener('keydown'", at))
    expect(rename).to.include('saveTitle(ctxTargetSession, newTitle);')
    expect(rename).to.include('updateTitle();')
    const agents = read('agents-ui.js')
    const show = agents.slice(agents.indexOf('function showTitle() {'), agents.indexOf('function drawSidebar() {'))
    expect(show).to.include('if (!inAgentMode()) return showAgentTitle(null);')
    expect(show).to.include('showAgentTitle(chatTitle({ name: chat?.title || live.get(open.chatId)?.title }));')
    expect(agents).to.match(/function drawSidebar\(\) \{\n {2}if \(!section\) return;\n {2}showTitle\(\);/)
    expect(read('index.html')).to.include('<title>AI Chat</title>')
  })
})
