// What AI Chat tells a model about answering, and the chat as the model gets
// it (ai-chat prompt.js): every message since the last answer is answered,
// together, and a notice is never taken for an answer.

import { expect } from 'chai'
import fs from 'fs'
import { ANSWER_RULES, SYSTEM_PROMPT, askedText, isAnswer, isNotice, joinTurns, unanswered } from '../../src/pages/p2p/ai-chat/prompt.js'

const page = () => fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')

describe('AI Chat prompt: how answers are asked for', function () {
  it('asks for the answer first, plainly, for what the person meant', function () {
    expect(SYSTEM_PROMPT.startsWith("You are PeerSky's AI assistant")).to.equal(true)
    for (const rule of ANSWER_RULES) expect(SYSTEM_PROMPT).to.include('- ' + rule)
    expect(SYSTEM_PROMPT).to.match(/typos, missing words and slang/)
    expect(SYSTEM_PROMPT).to.match(/Start with the answer itself/)
    expect(SYSTEM_PROMPT).to.match(/Answer every message they sent since your last answer/)
    expect(SYSTEM_PROMPT).to.match(/Never make up facts, links or numbers/)
    expect(SYSTEM_PROMPT).to.match(/in a full sentence/)
    expect(SYSTEM_PROMPT).to.not.match(/If unclear|You value/)
    expect(SYSTEM_PROMPT).to.not.include('—')
    // Short enough for a small model to keep in mind.
    expect(SYSTEM_PROMPT.length).to.be.below(1200)
  })

  it('is the system text of every answer', function () {
    expect(page()).to.include("import { SYSTEM_PROMPT, askedText, isAnswer, isNotice, joinTurns, unanswered } from './prompt.js';")
    expect(page()).to.not.include('const SYSTEM_PROMPT =')
  })
})

describe('AI Chat prompt: messages sent before an answer came', function () {
  it('tells a notice or an empty answer from an answer', function () {
    expect(isNotice('⚠️ The model stopped')).to.equal(true)
    expect(isNotice('⚠ Busy')).to.equal(true)
    expect(isNotice('✕ No answer')).to.equal(true)
    expect(isNotice('Canberra.')).to.equal(false)
    expect(isAnswer('Canberra.')).to.equal(true)
    for (const text of ['', '   ', '✕ No answer', '⚠️ The model stopped', null, undefined]) expect(isAnswer(text), String(text)).to.equal(false)
  })

  it('answers every message since the last answer, errors and stops counting for none', function () {
    const chat = [
      { role: 'user', text: 'What is the capital of Peru?' },
      { role: 'assistant', text: 'Lima.' },
      { role: 'user', text: 'And of Chile?' },
      { role: 'assistant', text: '⚠️ The device running the model left' },
      { role: 'user', text: 'and Bolivia' },
      { role: 'assistant', text: '' },
      { role: 'user', text: 'pls' }
    ]
    expect(unanswered(chat)).to.deep.equal([2, 4, 6])
    expect(askedText(unanswered(chat).map((i) => chat[i].text))).to.equal('And of Chile?\n\nand Bolivia\n\npls')
    expect(unanswered([...chat, { role: 'assistant', text: 'Santiago and Sucre.' }])).to.deep.equal([])
    expect(unanswered([])).to.deep.equal([])
    expect(askedText(['  one ', '', 'two'])).to.equal('one\n\ntwo')
  })

  it('sends messages of one side in a row as one turn, pictures and all', function () {
    const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
    const out = joinTurns([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'Give me a name for a cat.' },
      { role: 'user', content: 'Also one for a dog.' },
      { role: 'assistant', content: 'Cat: Miso. Dog: Rex.' },
      { role: 'user', content: [{ type: 'text', text: 'what is this?' }, picture] },
      { role: 'user', content: 'and is it safe?' },
      { role: 'user', content: '' }
    ])
    expect(out).to.deep.equal([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'Give me a name for a cat.\n\nAlso one for a dog.' },
      { role: 'assistant', content: 'Cat: Miso. Dog: Rex.' },
      { role: 'user', content: [{ type: 'text', text: 'what is this?' }, picture, { type: 'text', text: 'and is it safe?' }] }
    ])
    // Turns that alternate already are left as they are.
    const plain = [{ role: 'system', content: 's' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]
    expect(joinTurns(plain)).to.deep.equal(plain)
    expect(joinTurns([{ role: 'assistant', content: 'one' }, { role: 'assistant', content: 'two' }])).to.deep.equal([{ role: 'assistant', content: 'one\n\ntwo' }])
  })

  it('builds the request from the joined turns, with a notice left out', function () {
    const source = page()
    expect(source).to.include('...joinTurns(els.map((m, i) => ({')
    expect(source).to.include("!(m.dataset.role === 'assistant' && !isAnswer(bubbleText(m.querySelector('.msg-bubble')))))")
    // The question, for links, the web and memory, is every message since
    // the last answer.
    expect(source).to.include('return askedText(unanswered(els.map((m, i) => ({ role: m.dataset.role, text: texts[i] }))).map(i => texts[i]));')
    expect(source).to.include('const question = lastQuestion(msgEl, chat);')
  })

  it('keeps messages that got no answer when an answer is tried again', function () {
    const source = page()
    const retry = source.slice(source.indexOf('const retryBtn = retryButton('), source.indexOf('actions.appendChild(retryBtn);'))
    expect(retry).to.include("const waiting = after.some(m => roleOf(m) === 'assistant') ? [] : after.filter(m => m.dataset.role === 'user');")
    expect(retry).to.include('gone.forEach(m => m.remove());')
    expect(retry).to.not.include('allMsgs.slice(idx).forEach(m => m.remove());')
  })
})
