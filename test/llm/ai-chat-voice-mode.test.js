import { expect } from 'chai'
import fs from 'node:fs'
import { LIVE_EVERY, LIVE_MAX, LIVE_MIN, VOICE_ANSWERS, VOICE_LINES, liveStretch, nextLiveAt, voiceLine } from '../../src/pages/p2p/ai-chat/voice-mode.js'
import { callEnd } from '../../src/pages/p2p/ai-chat/call-end.js'
import { PLACES, openAnswer } from '../../src/pages/p2p/ai-chat/places.js'
import { peerskyHref } from '../../src/pages/p2p/ai-chat/links.js'
import { cleanForSpeech } from '../../src/llm/voice/text.js'
import { RATE } from '../../src/pages/p2p/ai-chat/voice.js'
import { SLOW_NOTE } from '../../src/pages/p2p/ai-chat/start.js'
import { settle, voiceModeHarness } from './fixtures/voice-mode-harness.js'

const QUARTER = RATE / 4

// Voice mode as the person uses it: a stand-in microphone and PeerSky voice
// calls (fixtures/voice-mode-harness.js), the real voice mode.
async function opened (options) {
  const h = voiceModeHarness(options)
  await h.mode.show()
  await settle()
  expect(h.state()).to.equal('listening')
  return h
}

describe('AI Chat voice mode: your words as you say them', function () {
  let now
  const realNow = Date.now
  beforeEach(function () { now = 1_000_000; Date.now = () => now })
  afterEach(function () { Date.now = realNow })

  it('shows the words so far while you talk, then the whole question', async function () {
    // What speech to text hears in the first half second, a second, and the whole stretch.
    const said = { [2 * QUARTER]: 'Tell me', [4 * QUARTER]: 'Tell me a short story', [5 * QUARTER]: 'Tell me a short story about a fox.' }
    const h = await opened({ stt: (pcm) => ({ text: said[pcm.length] || '' }) })
    // Talking: voice detection hears it a little after it starts.
    await h.feed()
    await h.feed()
    expect(h.state()).to.equal('hearing')
    expect(h.heard().textContent).to.equal('Tell me')
    expect(h.heard().classList.contains('live')).to.equal(true)
    // The next pass waits a little, then reads the words so far again.
    await h.feed()
    expect(h.transcribed.length).to.equal(1)
    now += LIVE_EVERY
    await h.feed()
    expect(h.heard().textContent).to.equal('Tell me a short story')
    // The person stops: the whole stretch is written down and asked.
    await h.feed({ speaking: false, segments: [{ start: 0, end: 5 * QUARTER }] })
    expect(h.heard().textContent).to.equal('Tell me a short story about a fox.')
    expect(h.heard().classList.contains('live')).to.equal(false)
    expect(h.asked).to.deep.equal(['Tell me a short story about a fox.'])
  })

  // "XXXXAAAAAAAAACAXAXAXAXAXAXAX" showed for a moment as he began to talk.
  it('never shows a slip of speech to text, and the words before stay', async function () {
    const said = { [2 * QUARTER]: 'Tell me', [4 * QUARTER]: 'XXXXAAAAAAAAACAXAXAXAXAXAXAX', [6 * QUARTER]: 'Tell me a short story about a story about a story about a story about a', [7 * QUARTER]: 'Tell me a short story about a fox.' }
    const h = await opened({ stt: (pcm) => ({ text: said[pcm.length] || '' }) })
    await h.feed()
    await h.feed()
    expect(h.heard().textContent).to.equal('Tell me')
    await h.feed()
    now += LIVE_EVERY
    await h.feed()
    expect(h.transcribed.at(-1).samples).to.equal(4 * QUARTER)
    expect(h.heard().textContent).to.equal('Tell me')
    await h.feed()
    now += LIVE_EVERY
    await h.feed()
    expect(h.transcribed.at(-1).samples).to.equal(6 * QUARTER)
    expect(h.heard().textContent).to.equal('Tell me')
    await h.feed({ speaking: false, segments: [{ start: 0, end: 7 * QUARTER }] })
    expect(h.heard().textContent).to.equal('Tell me a short story about a fox.')
    expect(h.asked).to.deep.equal(['Tell me a short story about a fox.'])
  })

  it('asks what was said in full without a slip of speech to text in it', async function () {
    const fox = 'Tell me a short story about a fox.'
    const h = await opened({ stt: (pcm) => ({ text: pcm.length >= 7 * QUARTER ? 'Hmmmmmm, ' + [fox, fox, fox, fox].join(' ') : '' }) })
    for (let i = 0; i < 7; i++) await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: 7 * QUARTER }] })
    expect(h.heard().textContent).to.equal(fox)
    expect(h.asked).to.deep.equal([fox])
  })

  // Said quietly, "What is the capital of France?" was asked as "is the
  // capital of France.": voice detection notices quiet words late.
  it('writes a stretch down from half a second before it was noticed to a quarter second after, never from the stretch before', async function () {
    const h = await opened({ stt: () => ({ text: '' }) })
    for (let i = 0; i < 7; i++) await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 4 * QUARTER, end: 6 * QUARTER }] })
    expect(h.transcribed.at(-1).samples).to.equal(2 * QUARTER + RATE / 2 + RATE / 4)
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 6 * QUARTER + 1000, end: 10 * QUARTER }] })
    // From where the stretch before ended, to the end of what was heard.
    expect(h.transcribed.at(-1).samples).to.equal(4 * QUARTER)
  })

  it('puts back what showed before when it was only a cough', async function () {
    const h = await opened({ stt: (pcm) => ({ text: pcm.length === 2 * QUARTER ? 'Hmm' : '(coughing)' }) })
    h.heard().textContent = 'What is the capital of France?'
    await h.feed()
    await h.feed()
    expect(h.heard().textContent).to.equal('Hmm')
    await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * QUARTER }] })
    expect(h.heard().textContent).to.equal('What is the capital of France?')
    expect(h.asked).to.deep.equal([])
  })

  it('reads the words so far at most every so often, less often on a slow computer', function () {
    expect(LIVE_EVERY).to.equal(800)
    expect(nextLiveAt(10_000, 120)).to.equal(10_800)
    expect(nextLiveAt(10_000, 600)).to.equal(11_800)
    expect(nextLiveAt(10_000)).to.equal(10_800)
    // Half a second at least, the last twelve seconds at most.
    expect(liveStretch(0, LIVE_MIN - 1)).to.equal(null)
    expect(liveStretch(100, 100 + LIVE_MIN)).to.deep.equal({ start: 100, end: 100 + LIVE_MIN })
    expect(liveStretch(0, RATE * 30)).to.deep.equal({ start: RATE * 30 - LIVE_MAX, end: RATE * 30 })
    expect(LIVE_MAX).to.equal(RATE * 12)
  })
})

describe('AI Chat voice mode: more words while it thinks', function () {
  // Speech to text for two stretches, told apart by their length; the
  // passes over the words so far hear nothing here. Each is written down
  // from a little before it to a little after, never from the one before:
  // the first to the end of the three quarter seconds heard, the next from
  // where the first ended to the end of six.
  const FIRST = 9000
  const NEXT = 9500
  const FIRST_HEARD = 3 * QUARTER
  const NEXT_HEARD = 6 * QUARTER - FIRST
  const BOTH = 6 * QUARTER
  const stt = (first, next, both = '') => (pcm) => ({ text: { [FIRST_HEARD]: first, [NEXT_HEARD]: next, [BOTH]: both }[pcm.length] || '' })
  // A question said, and its answer starting to come.
  async function asked (h, words) {
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: FIRST }] })
    expect(h.asked).to.deep.equal([words])
    expect(h.state()).to.equal('thinking')
  }
  const then = { speaking: false, segments: [{ start: 3 * QUARTER, end: 3 * QUARTER + NEXT }] }

  it('adds what you say before it speaks to your question, and starts over with one answer', async function () {
    // Both stretches are written down again as one: a few words alone are often heard wrong.
    const h = await opened({ stt: stt('What is the weather', 'in Poona', 'What is the weather in Pune?'), add: () => true })
    await asked(h, 'What is the weather')
    // The person goes on talking before any of the answer is said.
    await h.feed()
    await h.feed()
    const first = h.tap
    h.tap.delta('It is sunny. ')
    await settle()
    // Nothing is said meanwhile, and the answer is not stopped.
    expect(h.player.queue.length).to.equal(0)
    expect(h.stopped).to.equal(0)
    await h.feed(then)
    expect(h.added).to.deep.equal(['What is the weather in Pune?'])
    expect(h.asked).to.deep.equal(['What is the weather'])
    expect(h.stopped).to.equal(0)
    expect(h.heard().textContent).to.equal('What is the weather in Pune?')
    expect(h.state()).to.equal('thinking')
    // The first answer is never said, so AI Chat does not keep it.
    expect(await first.heard).to.equal(false)
    // The new answer is the one spoken, and kept.
    const second = h.tap
    h.tap.delta('It is raining in Pune. ')
    h.tap.end({ answer: 'It is raining in Pune.' })
    await settle()
    expect(await second.heard).to.equal(true)
    expect(h.speaking).to.deep.equal(['It is sunny.', 'It is raining in Pune.'])
    expect(h.player.queue.length).to.equal(1)
    expect(h.state()).to.equal('speaking')
  })

  it('lets the answer go on after a cough', async function () {
    const h = await opened({ stt: stt('What is the weather', '(coughing)'), add: () => true })
    await asked(h, 'What is the weather')
    await h.feed()
    await h.feed()
    h.tap.delta('It is sunny. ')
    await settle()
    expect(h.player.queue.length).to.equal(0)
    await h.feed(then)
    expect(h.added).to.deep.equal([])
    expect(h.player.queue.length).to.equal(1)
    expect(h.state()).to.equal('speaking')
  })

  // A server that sends a model's thinking inside its answer, with no
  // opening tag (DeepSeek R1): AI Chat knows it was thinking only at its
  // closing tag, and tells voice mode to start the answer over.
  it('says no more of what turned out to be thinking, and then the answer', async function () {
    const h = await opened({ stt: stt('Hola', ''), add: () => true })
    await asked(h, 'Hola')
    // The person is still talking, so nothing is said yet.
    await h.feed()
    await h.feed()
    h.tap.delta('The user says hola. I will greet them. That should do it. ')
    await settle()
    expect(h.player.queue.length).to.equal(0)
    h.tap.restart()
    h.tap.delta('Hello! How can I help? ')
    h.tap.end({ answer: 'Hello! How can I help?' })
    await settle()
    await h.feed(then)
    await settle()
    // Only the sentence already being made when the tag came is of the
    // thinking; the rest of it was dropped, and the answer is said whole.
    expect(h.speaking).to.deep.equal(['The user says hola.', 'Hello!', 'How can I help?'])
    expect(h.answer().textContent.trim()).to.equal('Hello! How can I help?')
  })

  it('asks the words on their own when they cannot join', async function () {
    const h = await opened({ stt: stt('What is the weather', 'Tell me a joke'), add: () => false })
    await asked(h, 'What is the weather')
    await h.feed()
    await h.feed()
    await h.feed(then)
    // Not heard again as one: the words follow the question.
    expect(h.added).to.deep.equal(['What is the weather Tell me a joke'])
    expect(h.asked).to.deep.equal(['What is the weather', 'Tell me a joke'])
    expect(h.heard().textContent).to.equal('Tell me a joke')
  })

  it('still stops at once when you talk over it while it speaks', async function () {
    const h = await opened({ stt: stt('What is the weather', 'Tell me a joke'), add: () => true })
    await asked(h, 'What is the weather')
    h.tap.delta('It is sunny today. ')
    await settle()
    expect(h.state()).to.equal('speaking')
    await h.feed()
    await h.feed()
    expect(h.stopped).to.equal(1)
    expect(h.state()).to.not.equal('speaking')
    await h.feed(then)
    expect(h.added).to.deep.equal([])
    expect(h.asked).to.deep.equal(['What is the weather', 'Tell me a joke'])
  })
})

describe('AI Chat: AI turned off while voice mode is open', function () {
  const read = (name) => fs.readFileSync(new URL(`../../src/pages/p2p/ai-chat/${name}`, import.meta.url), 'utf8')
  const page = read('llm-chat.js')

  it('stops the microphone, voice mode, dictation and reading aloud at once, in AI Chat\'s own chats and an agent\'s', function () {
    const off = page.slice(page.indexOf("document.addEventListener('peersky-ai-change', () => {"))
    expect(off.startsWith("document.addEventListener('peersky-ai-change', () => {\n  if (!isAiOff()) return;\n  voiceMode.close();\n  stopReading();\n  dictation.stop();")).to.equal(true)
    expect(page).to.include("import { isAiOff } from './ai-off.js';")
    const agents = read('agents-ui.js')
    expect(agents).to.include("document.addEventListener('peersky-ai-change', () => {\n    if (!isAiOff()) return;\n    voiceMode.close();\n    stopReading();\n    dictation.stop();")
    // Stopping dictation lets go of the microphone at once.
    const stop = read('dictation.js')
    expect(stop.slice(stop.indexOf('    stop() {'))).to.match(/^ {4}stop\(\) \{\n {6}if \(!dictation\) return;\n {6}dictation\.done = true;\n {6}dictation\.mic\?\.stop\(\);/)
  })

  it('lets go of the microphone when voice mode closes', async function () {
    const h = await opened()
    const mic = h.mic
    h.mode.close()
    await settle()
    expect(h.mode.isOpen).to.equal(false)
    expect(mic.stopped).to.equal(true)
    expect(h.view()).to.equal(null)
  })
})

describe('AI Chat: a spoken question that grows', function () {
  const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
  const join = page.slice(page.indexOf('function addToQuestion(question) {'), page.indexOf('// Voice mode (voice-mode.js): over the chat'))

  it('joins the last spoken question and starts its answer over, so one answer stays', function () {
    expect(page).to.include('  add: addToQuestion,')
    expect(join).to.include('if (!text || !msgEl?._voice || (run && run.sessionId !== currentSessionId)) return false;')
    // As any question of the person's: a long one folds with Read more.
    expect(join).to.include("setQuestion(msgEl.querySelector('.msg-bubble'), text);")
    expect(join).to.include("run.reason = 'restart';\n    run.controller.abort();")
    // An answer written but not said yet goes too.
    expect(join).to.include('for (const m of els.slice(at + 1)) m.remove();')
    // A spoken answer is kept once voice mode begins to say it, and an
    // answer that starts over is never kept.
    expect(page).to.include('await Promise.race([untilStop(tap.heard, controller.signal), new Promise(resolve => setTimeout(resolve, VOICE_HOLD_MAX))]).catch(() => {});')
    expect(page).to.include("if (answer.trim() && me.reason !== 'restart') {\n      // The questions it answers go to memory with it, at its time: never")
    // The longer question goes to memory with the answer that comes now.
    expect(join).to.include('msgEl._unkept = true;')
    expect(join).to.not.include("saveToMemory('user'")
    // The run that starts over leaves no answer of its own behind.
    expect(page).to.include("if (me.reason === 'restart') {\n      // It starts over with the messages sent before it wrote anything:\n      // now, or when the person comes back to a chat left meanwhile.\n      msgEl.remove();\n      if (sessionId === currentSessionId) runInference();")
  })
})

describe('AI Chat voice mode: a long wait', function () {
  it('shows the same note as typed chat while no words come, and hides it once they do', async function () {
    const h = await opened({ stt: (pcm) => ({ text: pcm.length === 3 * QUARTER ? 'Plan a trip to Goa' : '' }) })
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * QUARTER }] })
    expect(h.state()).to.equal('thinking')
    const note = h.root.querySelector('.vm-slow')
    expect(note.hidden).to.equal(true)
    // AI Chat says when the note shows and when it goes (llm-chat.js armSlow, hideSlow).
    h.tap.slow(SLOW_NOTE)
    expect(note.hidden).to.equal(false)
    expect(note.textContent).to.equal('Local models run on your devices, so this can take a little longer. Thanks for waiting.')
    h.tap.slow('')
    expect(note.hidden).to.equal(true)
    // And it never stays once the answer is said.
    h.tap.slow(SLOW_NOTE)
    h.tap.delta('Goa is lovely in winter. ')
    await settle()
    expect(h.state()).to.equal('speaking')
    expect(note.hidden).to.equal(true)
  })

  it('is told by AI Chat with the timing typed chat uses', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('      note.textContent = SLOW_NOTE;\n      thinking.after(note);\n      tap?.slow?.(SLOW_NOTE);\n    }, ms);')
    expect(page).to.include("    if (msgEl.querySelector('.msg-slow')) tap?.slow?.('');\n    msgEl.querySelector('.msg-slow')?.remove();")
  })
})

describe('AI Chat voice mode: links in what it says', function () {
  it('draws the answer from its markdown, so its links open as in typed chat', async function () {
    const h = await opened({ stt: (pcm) => ({ text: pcm.length === 3 * QUARTER ? 'Open P2PMD' : '' }) })
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * QUARTER }] })
    h.tap.delta("As a voice assistant, I can't open apps for you. Here's how:\n\n1. Click [P2PMD](peersky://p2p/p2pmd/)")
    // Drawn as it comes, with the link it has so far.
    expect(h.answer().querySelectorAll('a').length).to.equal(1)
    h.tap.delta(' to open it in a new tab.')
    h.tap.end({ answer: "As a voice assistant, I can't open apps for you. Here's how:\n\n1. Click [P2PMD](peersky://p2p/p2pmd/) to open it in a new tab." })
    await settle()
    const links = h.answer().querySelectorAll('a')
    expect(links.map((a) => [a.href, a.target, a.textContent])).to.deep.equal([['peersky://p2p/p2pmd/', '_blank', 'P2PMD']])
    expect(h.answer().textContent).to.include('to open it in a new tab.')
    expect(h.answer().textContent).to.not.include('](')
  })
})

// "open p2pmd" in voice mode got made-up menus and buttons from the model,
// and links were not even there to click.
describe('AI Chat voice mode: asked to open something in PeerSky', function () {
  it('says it cannot, in one sentence, then gives the steps with a link to the page', function () {
    expect(openAnswer('Open P2PMD for me.')).to.equal("As a voice assistant, I can't open apps for you. Here's how:\n\n1. Click [P2PMD](peersky://p2p/p2pmd/) to open it in a new tab.\n2. Or find it on the [P2P apps](peersky://p2p/) page.")
    expect(openAnswer('Go to the settings.')).to.equal("As a voice assistant, I can't open pages for you. Here's how:\n\n1. Click [Settings](peersky://settings) to open them in a new tab.\n2. Or click the gear at the top right.")
    const asks = {
      'open p2p md': 'peersky://p2p/p2pmd/',
      'Open PeerChat.': 'peersky://p2p/peerchat/',
      // As speech to text heard "Open PeerChat" said by a voice.
      'Open Pure Chat': 'peersky://p2p/peerchat/',
      'Hey, launch Peer Tunes now.': 'peersky://p2p/peertunes/',
      'Can you open the AI settings please?': 'peersky://settings/llm',
      'take me to my bookmarks': 'peersky://bookmarks',
      'Show me my downloads': 'peersky://downloads',
      'Open Hyperdrive': 'peersky://p2p/hyperdrive/',
      'open the link device page': 'peersky://backup'
    }
    for (const [ask, url] of Object.entries(asks)) expect(openAnswer(ask), ask).to.include(`](${url})`)
  })

  it('says the same for a setting it is asked to change, with a link to its settings', function () {
    expect(openAnswer('Turn on dark mode.')).to.equal("As a voice assistant, I can't change settings for you. Here's how:\n\n1. Click [Appearance settings](peersky://settings/appearance) to open them in a new tab.\n2. Or click the gear at the top right, then pick Appearance.")
    expect(openAnswer('Can you change the search engine?')).to.include('[Search settings](peersky://settings/search)')
    expect(openAnswer('Turn off AI memory')).to.include('[AI settings](peersky://settings/llm)')
    expect(openAnswer('switch to vertical tabs')).to.include('[Tab settings](peersky://settings/tabs)')
  })

  it('leaves every other question to the model', function () {
    for (const ask of ['What is P2PMD?', 'How do I open a file in P2PMD?', 'Open a new tab', 'Open the pod bay doors', 'Open Hyperdrive and share my photos folder', 'Tell me about PeerChat', 'Turn on the lights', 'Change my password', 'Set a timer for five minutes', 'Close this tab.', '']) {
      expect(openAnswer(ask), ask).to.equal('')
    }
  })

  it('links only pages PeerSky has, and reads the link by its name', function () {
    for (const place of PLACES) expect(peerskyHref(place.url), place.name).to.equal(place.url)
    for (const ask of ['Open P2PMD', 'Open the AI settings', 'Open BitTorrent']) {
      const spoken = cleanForSpeech(openAnswer(ask))
      expect(spoken, ask).to.not.match(/peersky|:\/\/|\]\(/i)
      expect(spoken, ask).to.match(/^As a voice assistant, I can't open (apps|pages) for you\. Here's how:\nClick /)
    }
  })

  it('is answered by AI Chat itself in voice mode, with no model', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include("const steps = spoken ? openAnswer(question) : '';\n    if (steps) {\n      assistantContent = steps;\n      made = true;")
    expect(page).to.include('const ask = made ? null : await untilStop(askOf(question, chat), controller.signal);')
    // Other things it cannot do are the model's, told so.
    expect(VOICE_ANSWERS).to.include('You cannot open apps, press buttons or change settings in PeerSky. When asked to, say so in one short sentence, then say how they can do it.')
  })
})

// Someone said "please end this call", the model said
// "This conversation is now closed. Have a good day!", and voice mode went
// on listening. Asking to end the call ends voice mode, with no answer.
describe('AI Chat voice mode: ending the call by saying so', function () {
  // Speech to text writes down what the test says next, one stretch at a time.
  function speaker () {
    const next = { text: '' }
    return {
      stt: () => ({ text: next.text, language: 'en' }),
      async say (h, words) {
        next.text = words
        await h.feed()
        await h.feed()
        await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * QUARTER }] })
      }
    }
  }

  it('ends at once on "please end this call", and asks nothing', async function () {
    const you = speaker()
    const h = await opened({ stt: you.stt })
    await you.say(h, 'Please and this call')
    expect(h.asked).to.deep.equal([])
    expect(h.view()).to.equal(null)
    expect(h.mode.isOpen).to.equal(false)
    expect(h.mic.stopped).to.equal(true)
  })

  it('ends on a goodbye in other words and languages, never on talk about ending something else', async function () {
    // Whisper base wrote "Please and this call" for it in a test.
    for (const bye of ['Please and this call', 'Okay, bye.', 'Hang up, please.', 'That\u2019s all, thanks.', 'Au revoir !', 'Tschüss!', 'अलविदा।', '挂电话吧', 'Пока!']) {
      expect(callEnd(bye), bye).to.equal('end')
    }
    for (const question of ['And.', 'And then what?', 'End the loop in my code.', 'How do I end a call on Android?', 'Can you stop the timer?', 'Tell me how to say goodbye in French', 'Thank you.']) {
      expect(callEnd(question), question).to.equal('')
    }
    const you = speaker()
    const h = await opened({ stt: you.stt })
    await you.say(h, 'End the loop in my code.')
    expect(h.asked).to.deep.equal(['End the loop in my code.'])
    expect(h.mode.isOpen).to.equal(true)
  })

  it('"stop" stops the answer on its way and listens; said with nothing to stop, it ends', async function () {
    const you = speaker()
    const h = await opened({ stt: you.stt })
    await you.say(h, 'What is the weather')
    expect(h.state()).to.equal('thinking')
    // Said over the answer being spoken: it stops, and voice mode stays.
    h.tap.delta('It is sunny today. ')
    await settle()
    expect(h.state()).to.equal('speaking')
    await you.say(h, 'Stop.')
    expect(h.stopped).to.equal(1)
    expect(h.asked).to.deep.equal(['What is the weather'])
    expect(h.mode.isOpen).to.equal(true)
    expect(h.state()).to.equal('listening')
    // Said again, with nothing on its way: the call ends.
    await you.say(h, 'Stop.')
    expect(h.mode.isOpen).to.equal(false)
    expect(h.asked).to.deep.equal(['What is the weather'])
  })
})

// "Draw a cat sleeping in the snow" in voice mode: it went quiet while the
// picture was made, and said "Picture: ..." once it was in the chat.
describe('AI Chat voice mode: a picture asked for', function () {
  const picture = { src: 'blob:peersky://p2p/ai-chat/1', width: 512, height: 512, alt: 'a cat sleeping in the snow' }
  async function asked (h) {
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 0, end: 3 * QUARTER }] })
    expect(h.state()).to.equal('thinking')
  }
  const said = (text, language = 'en') => (pcm) => ({ text: pcm.length === 3 * QUARTER ? text : '', language })

  it('says it is being made and how far it is, then that it is in the chat, and shows it small until the next question', async function () {
    const h = await opened({ stt: said('Draw a cat sleeping in the snow.') })
    await asked(h)
    const tap = h.tap
    tap.making()
    tap.step('Generating…')
    await settle()
    expect(h.speaking).to.deep.equal(['Making the picture.'])
    expect(h.answer().textContent.trim()).to.equal('Making the picture.')
    expect(h.state()).to.equal('speaking')
    // Said: it thinks again while the picture is made, saying how far it is.
    h.player.finish()
    expect(h.state()).to.equal('thinking')
    expect(h.root.querySelector('.vm-state').textContent).to.equal('Generating…')
    tap.step('Generating… step 2 of 4')
    expect(h.root.querySelector('.vm-state').textContent).to.equal('Generating… step 2 of 4')
    // Said once, however often AI Chat tells it.
    tap.making()
    await settle()
    expect(h.speaking.length).to.equal(1)

    tap.end({ answer: 'Picture: a cat sleeping in the snow', picture })
    await settle()
    expect(h.speaking).to.deep.equal(['Making the picture.', 'The picture is ready in the chat.'])
    expect(h.answer().textContent.trim()).to.equal('The picture is ready in the chat.')
    const img = h.root.querySelector('.vm-picture')
    expect(img.hidden).to.equal(false)
    expect(img.src).to.equal(picture.src)
    expect(img.alt).to.equal('a cat sleeping in the snow')
    expect(await tap.heard).to.equal(true)
    h.player.finish()
    expect(h.state()).to.equal('listening')
    expect(img.hidden).to.equal(false)
    // The next question takes its place.
    await h.feed()
    await h.feed()
    await h.feed({ speaking: false, segments: [{ start: 3 * QUARTER, end: 6 * QUARTER }] })
    expect(img.hidden).to.equal(true)
    expect(img.getAttribute('src')).to.equal(null)
  })

  it('says when the picture could not be made, and an answer with no picture is as it was', async function () {
    const h = await opened({ stt: said('Draw a cat sleeping in the snow.') })
    await asked(h)
    h.tap.making()
    h.tap.end({ answer: '', failed: true })
    await settle()
    expect(h.speaking).to.deep.equal(['Making the picture.', 'The picture could not be made.'])
    h.player.finish()
    expect(h.state()).to.equal('listening')

    // No picture model: AI Chat's own answer says so, as before.
    const other = await opened({ stt: said('Draw a cat.') })
    await asked(other)
    other.tap.end({ answer: 'No model on your devices makes pictures yet.' })
    await settle()
    expect(other.speaking).to.deep.equal(['No model on your devices makes pictures yet.'])
    expect(other.root.querySelector('.vm-picture').hidden).to.equal(true)
  })

  it('stopped while it is made, says no more', async function () {
    const h = await opened({ stt: said('Draw a cat sleeping in the snow.') })
    await asked(h)
    const tap = h.tap
    tap.making()
    await settle()
    h.player.finish()
    // Stop: the picture stops as any answer does.
    h.root.querySelectorAll('.vm-btn').find((b) => b.getAttribute('aria-label') === 'Stop').click()
    tap.end({ answer: '', aborted: true })
    await settle()
    expect(h.stopped).to.equal(1)
    expect(h.speaking).to.deep.equal(['Making the picture.'])
  })

  it('says it in the language the person spoke when the voice speaks it, else in English', async function () {
    expect(voiceLine('ready', 'es')).to.deep.equal({ text: 'La imagen está lista en el chat.', lang: 'es' })
    expect(voiceLine('making', 'pt')).to.deep.equal({ text: 'Criando a imagem.', lang: 'pt' })
    expect(voiceLine('failed', 'zh')).to.deep.equal({ text: 'The picture could not be made.', lang: 'en' })
    expect(voiceLine('ready', '')).to.deep.equal({ text: 'The picture is ready in the chat.', lang: 'en' })
    // Every line in every language the voice speaks (Supertonic 3).
    const { SUPERTONIC_LANGUAGES } = await import('../../src/llm/voice/catalog.js')
    for (const lines of Object.values(VOICE_LINES)) {
      expect(Object.keys(lines).sort()).to.deep.equal([...SUPERTONIC_LANGUAGES].sort())
      for (const text of Object.values(lines)) expect(text).to.match(/\S/)
    }

    const h = await opened({ stt: said('Dibuja un gato durmiendo en la nieve.', 'es') })
    await asked(h)
    h.tap.making()
    h.tap.end({ answer: 'Picture: un gato', picture })
    await settle()
    expect(h.speaking).to.deep.equal(['Creando la imagen.', 'La imagen está lista en el chat.'])
    expect(h.langs).to.deep.equal(['es', 'es'])
  })

  it('is told by AI Chat while the picture is made and once it shows', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('  thinking.after(bar);\n  tap?.making?.();\n  tap?.step?.(thinking.textContent);')
    expect(page).to.include("    thinking.textContent = e.waiting ? waitText(e.waiting) : pictureStep(e) + (device ? ' on ' + device : '');\n    tap?.step?.(thinking.textContent);")
    expect(page).to.include('assistantContent = await makeIt(ask, { msgEl, thinking, signal: controller.signal, sessionId, question, tap });')
    expect(page).to.include('tap?.end({ answer, aborted: controller.signal.aborted, sources, picture: madePicture(msgEl) });')
    expect(page).to.include("  if (media?.kind !== 'image' || typeof msgEl._mediaUrl !== 'string' || !msgEl._mediaUrl) return null;")
  })
})
