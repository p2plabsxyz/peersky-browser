// What AI Chat tells a model about answering (ai-chat prompt.js).

import { expect } from 'chai'
import fs from 'fs'
import { ANSWER_RULES, SYSTEM_PROMPT } from '../../src/pages/p2p/ai-chat/prompt.js'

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
    expect(page()).to.include("import { SYSTEM_PROMPT, isNotice } from './prompt.js';")
    expect(page()).to.not.include('const SYSTEM_PROMPT =')
  })
})
