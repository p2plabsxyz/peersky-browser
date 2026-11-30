import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NEW_CHAT, Shelf } from '../../src/pages/p2p/ai-chat/chats.js'
import { createStore } from '../../src/pages/p2p/ai-chat/store.js'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages/p2p')
const file = (name) => ({ id: name, name, status: 'ready' })

describe('AI Chat: each chat keeps its own things', function () {
  it('keeps a chat\'s files, draft and waiting messages apart from the others', function () {
    const shelf = new Shelf()
    // Chat A has a file and a draft; the person goes to chat B.
    shelf.keep('A', { files: [file('notes.txt')], draft: 'what does it say', queued: ['m1'] })
    const b = shelf.take('B')
    expect(b).to.deep.equal({ files: [], draft: '', els: null, queued: [] })
    // B is shown with nothing of A's, and A still has all of its own.
    expect(shelf.files('B')).to.deep.equal([])
    expect(shelf.files('A').map((f) => f.name)).to.deep.equal(['notes.txt'])
    // Back to A: it gets its things, and they leave the shelf.
    const a = shelf.take('A')
    expect(a.files.map((f) => f.name)).to.deep.equal(['notes.txt'])
    expect(a.draft).to.equal('what does it say')
    expect(a.queued).to.deep.equal(['m1'])
    expect(shelf.peek('A')).to.equal(null)
  })

  it('keeps the messages of a chat whose answer is on its way, until it is done', function () {
    const shelf = new Shelf()
    const els = ['question', 'answer so far']
    shelf.keep('A', { els, draft: '' })
    expect(shelf.peek('A').els).to.equal(els)
    // Some fields change, the others stay.
    shelf.keep('A', { draft: 'next' })
    expect(shelf.peek('A').els).to.equal(els)
    expect(shelf.peek('A').draft).to.equal('next')
    // The answer is done: its messages are saved, the draft stays.
    shelf.keep('A', { els: null })
    expect(shelf.peek('A')).to.deep.equal({ files: [], draft: 'next', els: null, queued: [] })
    // Nothing left: nothing kept.
    expect(shelf.keep('A', { draft: '' })).to.equal(null)
    expect(shelf.chats.size).to.equal(0)
    expect(shelf.keep('B', { els: [] })).to.equal(null)
  })

  it('forgets a deleted chat', function () {
    const shelf = new Shelf()
    shelf.keep('A', { files: [file('a.pdf')] })
    shelf.drop('A')
    expect(shelf.peek('A')).to.equal(null)
    expect(shelf.files('A')).to.deep.equal([])
  })

  it('keeps each chat\'s draft apart, an empty new chat\'s under a name no chat has', function () {
    const sent = []
    const store = createStore({ update: async (change) => { sent.push(change); return { ok: true } } })
    store.setDraft('chat1', 'one')
    store.setDraft('chat2', 'two')
    store.setDraft(NEW_CHAT, 'next')
    expect([store.draft('chat1'), store.draft('chat2'), store.draft(NEW_CHAT)]).to.deep.equal(['one', 'two', 'next'])
    expect(NEW_CHAT).to.equal('new-chat')
    expect(sent).to.deep.equal([{ draft: ['chat1', 'one'] }, { draft: ['chat2', 'two'] }, { draft: ['new-chat', 'next'] }])
  })
})

describe('AI Chat: switching chats in the page', function () {
  const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')

  it('puts one chat\'s files and draft away and shows the other\'s', function () {
    expect(page).to.include('shelf.keep(sid, { files: pending, draft: promptBox.value, els: busy ? els : null });')
    expect(page).to.include('const kept = shelf.take(sid);\n  pending = kept.files;')
    expect(page).to.include('showDraft(kept.draft || loadDraft(sid));')
    // Each chat's draft is kept under its own key.
    expect(page).to.include('saveDraft(currentSessionId, promptBox.value);')
    expect(page).to.not.include('localStorage.setItem(LS_DRAFT')
  })

  it('lets go of the pictures and audio of messages that leave for good, not of a chat on the shelf', function () {
    const show = page.slice(page.indexOf('function showMessages('), page.indexOf('function releaseMedia('))
    expect(show).to.include('for (const entry of shelf.chats.values()) for (const m of entry.els || []) kept.add(m);')
    expect(show).to.include('if (!kept.has(m)) releaseMedia(m);')
    // Every place that changes the messages shown goes through it.
    expect(page).to.not.include("messagesEl.innerHTML = '';")
    expect(page.match(/showMessages\(/g)).to.have.length(5)
    expect(page).to.include('draw = () => showMessages(kept);')
    // A picture shown again lets go of the one before.
    const media = page.slice(page.indexOf('async function showMedia('))
    expect(media).to.include("msgEl.querySelector('.msg-media')?.remove();\n  releaseMedia(msgEl);")
    expect(media).to.include('const url = URL.createObjectURL(blob);\n  msgEl._mediaUrl = url;')
  })

  it('keeps an empty new chat\'s files and draft for the next new chat, never for a chat in the list', function () {
    expect(page).to.include('shelf.keep(NEW_CHAT, { files: moveFiles(pending, NEW_CHAT), draft: promptBox.value });')
    expect(page).to.include('const waiting = shelf.take(NEW_CHAT);')
    // Files still being read follow the box they are in.
    expect(page).to.include('pending = carry ? moveFiles(carry.files, currentSessionId) : [];')
  })

  it('builds a request from the answer\'s own chat, whichever chat is shown', function () {
    expect(page).to.include("const chat   = [...messagesEl.querySelectorAll('.message')];")
    expect(page).to.include("const systemWith = (memory) => SYSTEM_PROMPT + services + (spoken ? '\\n\\n' + VOICE_ANSWERS : '') + site + memory + facts + (askFirst ? '\\n\\n' + ASK_FIRST : answering ? '\\n\\n' + ANSWER_NOW : '');")
    expect(page).to.include("await buildRequest(systemWith(memCtx), info, msgEl, linked ? true : webAsk && fileSearch ? 'files' : webAsk, chat, { lean: memCtx ? systemWith('') : null, answerTokens: site ? SITE_MAX_TOKENS : 0 })")
    expect(page).to.include("const all = (chat || [...messagesEl.querySelectorAll('.message')])\n    .filter(m => m !== answerEl && ")
  })

  it('sends nothing to a chat the person left while its files were read', function () {
    expect(page).to.include('if (currentSessionId !== chat) return;')
  })

  it('saves an answer that finishes in the background into its own chat', function () {
    expect(page).to.include('function saveAnswerTo(sessionId, msgEl, keptQuestions = false)')
    expect(page).to.include('else saveAnswerTo(sessionId, msgEl, keptQuestions);')
    // Messages that waited there get their answer when the person is back.
    expect(page).to.include('shelf.keep(sessionId, { queued });')
    // Files read for a chat that is not shown go to that chat.
    expect(page).to.include('return sid === currentSessionId ? pending : shelf.files(sid);')
  })
})
