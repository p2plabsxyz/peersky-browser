import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RELEVANT_CHARS, RELEVANT_EXCHANGES, memoryContext } from '../../src/pages/p2p/ai-chat/memory.js'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages/p2p/ai-chat')

function exchange (appId, prompt, answer, minute) {
  const ts = `2026-11-19T09:${String(minute).padStart(2, '0')}:00.000Z`
  return [
    { appId, sessionId: `s${minute}`, role: 'user', content: prompt, ts },
    { appId, sessionId: `s${minute}`, role: 'assistant', content: answer, ts }
  ]
}

// Every recent entry went with every question, and Qwen3.5 0.8B took it for
// the subject: "Help me pick a gift" was asked to choose between P2PMD and
// PeerChat, and a hiking checklist came back as a P2PMD release checklist.
describe('AI Chat: the memory that goes with a question', function () {
  const entries = [
    ...exchange('p2pmd', 'Make a checklist for the P2PMD 1.2 release.', '- [ ] Test rooms on desktop and phone\n- [ ] Export to PDF', 1),
    ...exchange('p2pmd', 'Write the next part of my note on the P2PMD host.', 'The host is the device that made the room. While it is online it keeps the room open.', 2),
    ...exchange('ai-chat', 'What can PeerSky do?', 'P2PMD notes, PeerChat, PeerTunes, Hyperdrive and local AI, with no server.', 3),
    ...exchange('ai-chat', 'Plan a hiking trip near Pune for two beginners.', 'Try Sinhagad fort: a short climb with views, start early and carry water.', 4)
  ]

  it('gives none to an everyday ask that memory says nothing about', function () {
    expect(memoryContext(entries, 'Help me pick a birthday gift for a friend.')).to.equal('')
    expect(memoryContext(entries, 'Write a haiku about the first snow of winter.')).to.equal('')
    expect(memoryContext([], 'How do P2PMD rooms work?')).to.equal('')
    // One shared word ("checklist") is not a topic: the hiking trip is.
    const pack = memoryContext(entries, 'Make a packing checklist for a three-day hiking trip.')
    expect(pack).to.include('Plan a hiking trip near Pune')
    expect(pack).to.not.match(/P2PMD|release/)
  })

  it('gives what bears on the question: a name, two topic words, or a question that points back', function () {
    const host = memoryContext(entries, 'How does the P2PMD host keep a room open?')
    expect(host).to.include('picked for this question. Use them only if the question needs them:')
    expect(host).to.include('[p2pmd 2026-11-19T09:02] user: Write the next part of my note on the P2PMD host.')
    expect(host).to.not.include('hiking')
    const hike = memoryContext(entries, 'Which hiking trip near Pune did you suggest?')
    expect(hike).to.include('Sinhagad')
    expect(hike).to.not.match(/checklist|host/)
    expect(memoryContext(entries, 'What did I ask you last time?')).to.include('Plan a hiking trip near Pune')
  })

  it('stays few and short, and within the room it is given', function () {
    const many = [...entries]
    for (let minute = 5; minute < 45; minute++) many.push(...exchange('p2pmd', `P2PMD rooms note ${minute}`, 'P2PMD rooms sync over Hyperswarm. '.repeat(20), minute))
    const text = memoryContext(many, 'How do P2PMD rooms sync?')
    expect(text.length).to.be.at.most(RELEVANT_CHARS + 200)
    expect(text.split('\n').filter((line) => line.startsWith('[')).length).to.be.at.most(RELEVANT_EXCHANGES * 2)
    expect(memoryContext(many, 'How do P2PMD rooms sync?', { room: 500 }).length).to.be.at.most(700)
  })

  it('is what AI Chat sends, picked from the newest entries for the question being answered', function () {
    const page = fs.readFileSync(path.join(APP, 'llm-chat.js'), 'utf8')
    expect(page).to.include("import { memoryContext } from './memory.js';")
    expect(page).to.include('return memoryContext(Array.isArray(recent) ? recent : [], question, { room });')
    expect(page).to.include("await buildMemoryContext(sessionId, info?.contextTokens, [answering ? turns.before : '', question].filter(Boolean).join('\\n'))")
    expect(page).to.not.include("The user\\'s recent activity across PeerSky apps")
  })
})
