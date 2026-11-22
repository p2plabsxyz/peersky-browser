import { expect } from 'chai'
import { LIVE_EVERY, LIVE_MAX, LIVE_MIN, liveStretch, nextLiveAt } from '../../src/pages/p2p/ai-chat/voice-mode.js'
import { RATE } from '../../src/pages/p2p/ai-chat/voice.js'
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
