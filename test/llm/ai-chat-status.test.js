// The line AI Chat shows while an answer works: what it does right now,
// never Thinking for everything. Each step comes from where it happens
// (llm-chat.js runInference), and the words are the phone's too.

import { expect } from 'chai'
import fs from 'node:fs'
import { fileLabel, statusWords, stepFor, stepLine, thinkingLine, WRITING } from '../../src/pages/p2p/ai-chat/status.js'
import { memoryAbout } from '../../src/pages/p2p/ai-chat/memory.js'
import { waitText } from '../../src/pages/p2p/ai-chat/route.js'
import { cleanWaiting } from '../../src/llm/waiting.js'
import { RATE } from '../../src/pages/p2p/ai-chat/voice.js'
import { settle, voiceModeHarness } from './fixtures/voice-mode-harness.js'

const page = () => fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')

describe('AI Chat: the line while it works', function () {
  // A device asleep mid-answer: a minute with nothing new on screen.
  it('says a device that was writing the answer is not answering, and that the mesh is still trying', function () {
    const laptop = { id: 'a'.repeat(64), name: 'Laptop' }
    const silent = { reason: 'silent', ahead: 0, devices: [laptop] }
    expect(waitText(silent)).to.equal('Laptop is not answering. Still trying.')
    expect(waitText({ ...silent, devices: [laptop, { id: 'b'.repeat(64), name: 'Studio' }] })).to.equal('Laptop and Studio are not answering. Still trying.')
    // Through the worker and the main process it keeps its reason and the
    // names of the person's own devices, never a key; a stranger's is not named.
    const own = cleanWaiting(cleanWaiting(silent, { known: () => true }))
    expect(own).to.deep.equal({ reason: 'silent', ahead: 0, devices: [{ name: 'Laptop' }] })
    expect(waitText(own)).to.equal('Laptop is not answering. Still trying.')
    expect(waitText(cleanWaiting(silent, { known: () => false }))).to.equal('A device is not answering. Still trying.')
  })

  it('is a few of the person\'s words, cut at a word, never a whole prompt', function () {
    expect(statusWords('Explain how public-key encryption works, in simple words.')).to.equal('Explain how public-key…')
    expect(statusWords('What is peer-to-peer networking? And how is it different?')).to.equal('What is peer-to-peer…')
    expect(statusWords('What is a mesh? And how?')).to.equal('What is a mesh')
    expect(statusWords('Say "Where is it?" in Spanish')).to.equal('Say Where is it')
    expect(statusWords('  \n\nhi there\nsecond line')).to.equal('hi there')
    expect(statusWords("what's 2.5 + 3?")).to.equal("what's 2.5 + 3")
    expect(statusWords('a'.repeat(100))).to.equal('a'.repeat(24) + '…')
    expect(statusWords('evil@BIDI@word'.replace('@BIDI@', String.fromCodePoint(0x202e)))).to.equal('evil word')
    expect(statusWords('')).to.equal('')
    expect(statusWords(null)).to.equal('')
    for (const text of ['x'.repeat(5000), 'word '.repeat(500)]) expect(Array.from(statusWords(text)).length).to.be.at.most(25)
    expect(fileLabel('report.pdf')).to.equal('report.pdf')
    expect(fileLabel('quarterly-results-for-the-whole-company-2026-final.pdf')).to.equal('quarterly-result…6-final.pdf')
  })

  it('says each step before the words come, as the phone does', function () {
    expect(stepLine({ kind: 'devices' })).to.equal('Asking your other devices what they remember')
    expect(stepLine({ kind: 'remember', about: ['rivers', 'Europe'] })).to.equal('Remembering what you said about rivers and Europe')
    expect(stepLine({ kind: 'remember', about: [] })).to.equal('Remembering what you said')
    expect(stepLine(stepFor('', [{ kind: 'image', name: 'a.png' }]))).to.equal('Looking at your picture')
    expect(stepLine(stepFor('what is this', [{ kind: 'image' }, { kind: 'image' }, { kind: 'image' }]))).to.equal('Looking at your 3 pictures')
    expect(stepLine(stepFor('sum it up', [{ kind: 'pdf', name: 'notes.pdf' }]))).to.equal('Reading notes.pdf')
    expect(stepLine(stepFor('compare', [{ kind: 'pdf', name: 'a.pdf' }, { kind: 'image', name: 'b.png' }]))).to.equal('Reading your 2 files')
    expect(stepLine(stepFor('Plan five simple vegetarian dinners for a week'))).to.equal('Thinking about “Plan five simple…”')
    expect(stepLine(null)).to.equal('Thinking…')
    expect(thinkingLine('')).to.equal('Thinking…')
    expect(WRITING).to.equal('Writing the answer')
  })

  it('names what a question about the past is about, as the person wrote it', function () {
    expect(memoryAbout('What did I ask about rivers in Europe?')).to.deep.equal(['rivers', 'Europe'])
    expect(memoryAbout('Rivers of Kyoto, did I say?')).to.deep.equal(['rivers', 'Kyoto'])
    expect(memoryAbout('what did I ask last time?')).to.deep.equal([])
    expect(memoryAbout('Which rivers did I ask about on my Studio?')).to.deep.equal(['rivers'])
  })

  it('says the model loads on this computer, which the AI mesh names no device for', function () {
    // As the mesh says it, through the worker, the main process and the page.
    let waiting = { reason: 'busy', ahead: 0, why: 'loading' }
    for (let i = 0; i < 3; i++) waiting = cleanWaiting(waiting, { known: () => true })
    expect(waiting).to.deep.equal({ reason: 'busy', ahead: 0, why: 'loading' })
    expect(waitText(waiting, { model: 'Qwen3.5 0.8B' })).to.equal('Loading Qwen3.5 0.8B')
    // A stranger's device loading it: not named, no why, general words.
    const stranger = cleanWaiting({ reason: 'busy', ahead: 0, why: 'loading', devices: [{ id: 'c'.repeat(64), name: 'Stranger', why: 'loading' }] }, { known: () => false })
    expect(stranger).to.deep.equal({ reason: 'busy', ahead: 0 })
    expect(waitText(cleanWaiting(stranger), { model: 'Qwen3.5 0.8B' })).to.equal('Waiting for one of your devices to be free')
  })

  it('is set from each step where it happens, in the chat and in voice mode', function () {
    const src = page()
    // A wait, then the web search, then its own step.
    expect(src).to.include("return waitWords || stepWords || (label && (!doing || doing.kind === 'think') ? own + ' · ' + label : own);")
    expect(src).to.include('tap?.step?.(waitWords || stepWords || stepLine(doing));')
    // The files that go with the question, then memory where it is read.
    expect(src).to.include('const own = stepFor(question, sent);')
    expect(src).to.include('if (!made && !helpOnly && !linkOnly && memoryEnabled && !isIncognito(sessionId) && (asksRecent(question) || pointsBack(question) || aboutMe)) setDoing(remember);')
    expect(src).to.include('if (!made) setDoing(fromMemory ? remember : own);')
    expect(src).to.include('try { if (await window.llmMemory.devicesOn?.() === true) onAsking(); } catch {}')
    // Deciding whether to search shows only when the person asked for the web.
    expect(src).to.include("stepWords = (auto || fileSearch) && searching.phase === 'queries' ? '' : stepText(searching);")
    // The model loading, by name.
    expect(src).to.include("waitWords = chunk.waiting ? waitText(chunk.waiting, { model: modelWord }) : '';")
    // A device gone quiet mid-answer: said under the answer, whose words stay.
    expect(src).to.include("if (chunk.waiting?.reason === 'silent') {\n          quiet = true;\n          showDevices(waitWords);\n        } else if (quiet) {\n          quiet = false;\n          showDevices(moved ? '' : devicesText(route));")
    // Carried on by another device: the memory in use under the answer was
    // the devices' it left, so that line goes, and a quiet spell after does
    // not bring it back.
    expect(src).to.include("setMessageRoute(msgEl, route);\n        moved = true;\n        showDevices('');")
  })
})

describe('AI Chat voice mode: what it does while it thinks', function () {
  it('says the step typed chat shows, then Writing the answer until it speaks', async function () {
    const h = voiceModeHarness({ stt: (pcm) => ({ text: pcm.length === 3 * (RATE / 4) ? 'What is the weather in Goa' : '' }) })
    await h.mode.show()
    await settle()
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * (RATE / 4) }] })
    expect(h.state()).to.equal('thinking')
    const line = h.root.querySelector('.vm-state')
    expect(line.textContent).to.equal('Thinking…')
    h.tap.step('Searching the web for “weather in Goa”')
    expect(line.textContent).to.equal('Searching the web for “weather in Goa”')
    // The words come, not yet a whole sentence to say.
    h.tap.delta('Goa is warm')
    expect(line.textContent).to.equal('Writing the answer')
    h.tap.delta(' and sunny today. ')
    await settle()
    expect(h.state()).to.equal('speaking')
    expect(line.textContent).to.equal('Speaking…')
    // A late step does not take the line back.
    h.tap.step('Thinking about “weather in Goa”')
    expect(line.textContent).to.equal('Speaking…')
  })
})
