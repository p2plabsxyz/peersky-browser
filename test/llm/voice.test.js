// Voice for AI Chat (src/llm/voice/): the text that is read out, the pinned
// model catalog, the engines with fake native modules, the worker process
// as the main process forks it, the downloader with a fake network, the
// main-process side with a fake worker, and the IPC channels' checks. None
// of it needs sherpa-onnx or whisper.cpp installed.

import { expect } from 'chai'
import { createHash } from 'crypto'
import { fork } from 'child_process'
import { EventEmitter } from 'events'
import { existsSync } from 'fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { createRequire } from 'module'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import esmock from 'esmock'
import { PACKS, WHISPER_LANGUAGES, SUPERTONIC_LANGUAGES, recommendedStt, voiceById, packBytes } from '../../src/llm/voice/catalog.js'
import { cleanForSpeech, splitSentences, expandEnglishNumbers, numberToWords, ordinalWords, parseLexicon, makeKokoroPhonemizer, sayNames, MAX_SENTENCE, FIRST_SENTENCE } from '../../src/llm/voice/text.js'
import { encodeWav, toInt16, toFloat32 } from '../../src/llm/voice/wav.js'
import { createVoiceEngine } from '../../src/llm/voice/engine.js'

const require = createRequire(import.meta.url)
const fakeSherpa = require('./fixtures/voice/sherpa.cjs')
const fakeWhisper = require('./fixtures/voice/whisper.cjs')
const WORKER = fileURLToPath(new URL('../../src/llm/voice/worker.js', import.meta.url))
const REGISTER = new URL('./fixtures/voice/register.mjs', import.meta.url).href

const temps = []
async function tempDir () {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'peersky-voice-'))
  temps.push(dir)
  return dir
}
after(async function () {
  for (const dir of temps) await rm(dir, { recursive: true, force: true })
})

const sha = (data) => createHash('sha256').update(data).digest('hex')
const tone = (seconds, level = 0.5) => new Int16Array(Math.round(seconds * 16000)).fill(Math.round(level * 32767))

async function rejection (promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected it to be refused')
}

describe('voice: text to read out', function () {
  it('leaves out reasoning, code, addresses, markdown marks and emoji', function () {
    const text = '<think>plan</think>## Notes\nHere is **bold** and _it_ and `x`.\n```js\nconsole.log(1)\n```\n- Item one\n1. Step [docs](https://example.com/a) at https://example.com/b 🙂\n| a | b |\n|---|---|\n| 1 | 2 |'
    const out = cleanForSpeech(text)
    expect(out).to.not.match(/think|plan|console|https?:|\*|`|🙂|```|#/)
    // Thinking is never said: still open, or with no opening tag at all,
    // as from a model whose prompt opened the block (DeepSeek R1).
    expect(cleanForSpeech('<think>The user says hola. I will greet')).to.equal('')
    expect(cleanForSpeech('Alright, the user just sent hola.\nThat should do it.\n</think>\n\nHello! How can I assist you?')).to.equal('Hello! How can I assist you?')
    expect(cleanForSpeech('\n</think>\n\nAlright, the user just sent hola.\n</think>\n\nHello!')).to.equal('Hello!')
    expect(cleanForSpeech('Hello! How can I assist you?')).to.equal('Hello! How can I assist you?')
    // A web answer's source marks are not read out as numbers.
    expect(cleanForSpeech('Cheetahs run at 100 km/h [1][2]. They hunt by day (Source: [3], [4]).')).to.equal('Cheetahs run at 100 km/h. They hunt by day.')
    expect(out).to.include('Notes.')
    expect(out).to.include('Here is bold and it and x.')
    expect(out).to.include('Item one')
    expect(out).to.include('Step docs at')
  })

  // Said as written, the voice read "PeerSky" as "Pearski", PeerChat as
  // "Pure Chat" and P2PMD as "2PMD", as speech to text heard it.
  it('says PeerSky, PeerChat, PeerPad, PeerTunes and P2PMD as they are meant', function () {
    expect(sayNames('Welcome to PeerSky. Open PeerChat, PeerPad and PeerTunes; notes go in P2PMD.'))
      .to.equal('Welcome to Peer Sky. Open Peer Chat, Peer Pad and Peer Tunes; notes go in pee two pee em dee.')
    expect(sayNames('peersky and P2PMD')).to.equal('peer sky and pee two pee em dee')
    // Other words that start the same way stay as they are.
    expect(sayNames('Peer-to-peer, peers, Peerless and P2P apps.')).to.equal('Peer-to-peer, peers, Peerless and P2P apps.')
    expect(sayNames('')).to.equal('')
  })

  it('splits sentences in several scripts, and not at abbreviations or decimals', function () {
    expect(splitSentences('Dr. Smith paid 3.5 dollars, e.g. this. Then he left! Did he? Yes…')).to.deep.equal([
      'Dr. Smith paid 3.5 dollars, e.g. this.', 'Then he left!', 'Did he?', 'Yes…'
    ])
    expect(splitSentences('क्या आप तैयार हैं। हाँ।')).to.deep.equal(['क्या आप तैयार हैं।', 'हाँ।'])
    expect(splitSentences('你好。好的！真的？')).to.deep.equal(['你好。', '好的！', '真的？'])
    expect(splitSentences('هل أنت هنا؟ نعم.')).to.deep.equal(['هل أنت هنا؟', 'نعم.'])
    expect(splitSentences('One\nTwo')).to.deep.equal(['One', 'Two'])
    expect(splitSentences('  ...  ')).to.deep.equal([])
  })

  it('keeps the first piece short for a fast first sound, and cuts long sentences', function () {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(', ') + '.'
    const pieces = splitSentences(long + ' ' + long)
    expect(pieces[0].length).to.be.at.most(FIRST_SENTENCE)
    for (const p of pieces) expect(p.length).to.be.at.most(MAX_SENTENCE)
    expect(pieces.join(' ').replace(/\s+/g, ' ')).to.equal((long + ' ' + long).replace(/\s+/g, ' '))
  })

  it('says numbers, money, percentages, ordinals, times and years in words', function () {
    expect(numberToWords(0)).to.equal('zero')
    expect(numberToWords(1234567)).to.equal('one million two hundred thirty-four thousand five hundred sixty-seven')
    expect(ordinalWords(21)).to.equal('twenty-first')
    expect(ordinalWords(12)).to.equal('twelfth')
    expect(expandEnglishNumbers('$5.20 and $1')).to.equal('five dollars and twenty cents and one dollar')
    expect(expandEnglishNumbers('50% at 3:05 on the 3rd')).to.equal('fifty percent at three oh five on the third')
    expect(expandEnglishNumbers('in 1999, 2007 and 2026')).to.equal('in nineteen ninety-nine, two thousand seven and twenty twenty-six')
    expect(expandEnglishNumbers('1,500 and 3.14')).to.equal('one thousand five hundred and three point one four')
  })
})

describe('voice: Kokoro phonemes', function () {
  const lexicon = parseLexicon([
    'device d ə v ˈ I s', 'peer p ˈ ɪ ɹ', 'sky s k ˈ I', 'sync s ˈ ɪ ŋ k', 'make m ˈ A k', 'stop s t ˈ ɑ p',
    'load l ˈ O d', 'the ð i', 'nasa n ˈ æ s ə', 'hello h ə l ˈ O', 'happy h ˈ æ p i', 'ok ˌ O k ˈ A'
  ].join('\n'))
  const phonemize = makeKokoroPhonemizer(lexicon)

  it('reads words from the lexicon and keeps Kokoro punctuation', function () {
    expect(phonemize('Hello, the sky!')).to.equal('həlˈO, ði skˈI!')
  })

  it('makes plurals, past tenses and -ing forms the lexicon lacks', function () {
    expect(phonemize('devices')).to.equal('dəvˈIsᵻz')
    expect(phonemize('syncs')).to.equal('sˈɪŋks')
    expect(phonemize('loaded stopped')).to.equal('lˈOdᵻd stˈɑpt')
    expect(phonemize('making stopping')).to.equal('mˈAkɪŋ stˈɑpɪŋ')
    expect(phonemize('happily'.replace('ily', 'y') + 'ness')).to.equal('hˈæpinəs')
  })

  it('joins two known words and spells what it cannot read, so nothing is skipped', function () {
    expect(phonemize('PeerSky')).to.equal('pˈɪɹskˌI')
    expect(phonemize('AI')).to.equal('ˈA ˈI')
    expect(phonemize('URLs')).to.equal('jˈu ˈɑɹ ˈɛlz')
    expect(phonemize('NASA OK')).to.equal('nˈæsə ˌOkˈA')
    expect(phonemize('zq')).to.equal('zˈi kjˈu')
  })
})

describe('voice: the model catalog', function () {
  it('pins every file: https on Hugging Face or GitHub, a fixed revision, a size and a SHA-256', function () {
    for (const [id, pack] of Object.entries(PACKS)) {
      expect(pack.files.length, id).to.be.above(0)
      for (const file of pack.files) {
        const url = new URL(file.url)
        expect(url.protocol, file.url).to.equal('https:')
        expect(['huggingface.co', 'github.com']).to.include(url.hostname)
        if (url.hostname === 'huggingface.co') expect(url.pathname, file.url).to.match(/\/resolve\/[0-9a-f]{40}\//)
        else expect(url.pathname, file.url).to.match(/^\/k2-fsa\/sherpa-onnx\/releases\/download\//)
        expect(file.sha256, file.name).to.match(/^[0-9a-f]{64}$/)
        expect(file.size, file.name).to.be.a('number').above(0)
        expect(path.basename(file.name)).to.equal(file.name)
      }
    }
    expect(packBytes('supertonic-3')).to.equal(145295768)
  })

  it('names voices that exist, with their languages', function () {
    const ids = new Set()
    for (const pack of Object.values(PACKS).filter((p) => p.kind === 'tts')) {
      for (const v of pack.voices) {
        expect(ids.has(v.id)).to.equal(false)
        ids.add(v.id)
      }
    }
    expect(voiceById('supertonic-3:M1')).to.include({ pack: 'supertonic-3', sid: 5 })
    expect(voiceById('kokoro-en:af_heart')).to.include({ pack: 'kokoro-en', sid: 3, accent: 'us' })
    expect(voiceById('kokoro-en:bm_george')).to.include({ accent: 'gb' })
    expect(voiceById('whisper-base:x')).to.equal(null)
    expect(voiceById('nope')).to.equal(null)
    expect(SUPERTONIC_LANGUAGES.every((l) => WHISPER_LANGUAGES.has(l))).to.equal(true)
    expect(recommendedStt('darwin', 'arm64')).to.equal('whisper-small')
    expect(recommendedStt('win32', 'x64')).to.equal('whisper-base')
  })
})

describe('voice: WAV files', function () {
  it('writes a 16-bit mono WAV that holds every piece', function () {
    const wav = encodeWav([new Int16Array([1, -2]), new Int16Array([3])], 24000)
    const view = new DataView(wav.buffer)
    expect(String.fromCharCode(...wav.slice(0, 4))).to.equal('RIFF')
    expect(String.fromCharCode(...wav.slice(8, 12))).to.equal('WAVE')
    expect(view.getUint32(24, true)).to.equal(24000)
    expect(view.getUint16(34, true)).to.equal(16)
    expect(view.getUint32(40, true)).to.equal(6)
    expect([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)]).to.deep.equal([1, -2, 3])
    expect(Array.from(toInt16(new Float32Array([2, -2, 0])))).to.deep.equal([32767, -32768, 0])
    expect(toFloat32(new Int16Array([-32768]))[0]).to.equal(-1)
  })
})

describe('voice: the engines', function () {
  let dir
  let engine
  beforeEach(async function () {
    dir = await tempDir()
    fakeSherpa.made.length = 0
    fakeWhisper.made.length = 0
    await mkdir(path.join(dir, 'kokoro-en'), { recursive: true })
    await writeFile(path.join(dir, 'kokoro-en', 'lexicon-us-en.txt'), 'device d ə v ˈ I s\nhello h ə l ˈ O\n')
    await writeFile(path.join(dir, 'kokoro-en', 'lexicon-gb-en.txt'), 'device d ɪ v ˈ I s\nhello h ə l ˈ əʊ\n')
    engine = createVoiceEngine({ dir, loadSherpa: async () => fakeSherpa, loadWhisper: async () => fakeWhisper, threads: 2, idleMs: 60_000 })
  })
  afterEach(async function () {
    await engine.unload()
  })

  it('transcribes 16 kHz PCM with the chosen model and language, without silence marks', async function () {
    const out = await engine.transcribe({ pcm: tone(1), language: 'auto', pack: 'whisper-base' })
    expect(out.text).to.equal('heard 16000 samples')
    expect(out.language).to.equal('en')
    const ctx = fakeWhisper.made[0]
    expect(ctx.options).to.deep.equal({ filePath: path.join(dir, 'whisper-base', 'ggml-base-q5_1.bin'), useGpu: true })
    expect(ctx.calls[0]).to.deep.include({ bytes: 32000 })
    expect(ctx.calls[0].opts).to.include({ language: 'auto', temperature: 0, maxThreads: 2 })
    expect((await engine.transcribe({ pcm: new Int16Array(1600), language: 'hi', pack: 'whisper-base' })).text).to.equal('')
  })

  it('transcribes one request at a time, and swaps models when asked for another', async function () {
    const order = []
    const a = engine.transcribe({ pcm: tone(0.5), pack: 'whisper-base' }).then(() => order.push('a'))
    const b = engine.transcribe({ pcm: tone(0.5), pack: 'whisper-small' }).then(() => order.push('b'))
    await Promise.all([a, b])
    expect(order).to.deep.equal(['a', 'b'])
    expect(fakeWhisper.made).to.have.length(2)
    expect(fakeWhisper.made[0].released).to.equal(true)
    expect(engine.status().stt).to.equal('whisper-small')
    expect((await rejection(engine.transcribe({ pcm: tone(0.5), pack: 'supertonic-3' }))).code).to.equal('ERR_UNKNOWN_PACK')
  })

  it('speaks a sentence at a time as 16-bit PCM, with the voice, language and speed', async function () {
    const chunks = []
    for await (const c of engine.speak({ text: '**Hi there.** It costs $5. Bye!', voice: 'supertonic-3:M2', lang: 'en', speed: 1.2 })) chunks.push(c)
    expect(chunks.map((c) => c.text)).to.deep.equal(['Hi there.', 'It costs five dollars.', 'Bye!'])
    expect(chunks[0].pcm).to.be.instanceOf(Int16Array)
    expect(chunks[0].sampleRate).to.equal(44100)
    const tts = fakeSherpa.made[0]
    expect(tts.config.model.supertonic.voiceStyle).to.equal(path.join(dir, 'supertonic-3', 'voice.bin'))
    expect(tts.calls[0].generationConfig).to.include({ sid: 6, speed: 1.2 })
    expect(tts.calls[0].generationConfig.extra).to.deep.equal({ lang: 'en' })
  })

  it('speaks PeerSky\'s names as they are meant, while the text keeps them', async function () {
    const chunks = []
    for await (const c of engine.speak({ text: 'Welcome to **PeerSky**. Write in P2PMD.', voice: 'supertonic-3:M2', lang: 'en' })) chunks.push(c)
    expect(fakeSherpa.made.at(-1).calls.map((call) => call.text)).to.deep.equal(['Welcome to Peer Sky.', 'Write in pee two pee em dee.'])
  })

  it('gives Kokoro its phonemes, so words the lexicon lacks are not skipped', async function () {
    const chunks = []
    for await (const c of engine.speak({ text: 'Hello devices.', voice: 'kokoro-en:bf_emma', lang: 'en' })) chunks.push(c)
    const call = fakeSherpa.made.at(-1).calls[0]
    expect(String.fromCodePoint(...call.generationConfig.phonemeCodepoints[0])).to.equal('həlˈəʊ dɪvˈIsᵻz.')
    expect(fakeSherpa.made.at(-1).config.model.kokoro.lexicon).to.equal(path.join(dir, 'kokoro-en', 'lexicon-us-en.txt'))
  })

  it('refuses a voice it does not know, or a language the voice does not speak', async function () {
    expect((await rejection(engine.speak({ text: 'Hi.', voice: 'nope:x' }).next())).code).to.equal('ERR_UNKNOWN_VOICE')
    expect((await rejection(engine.speak({ text: 'Hola.', voice: 'kokoro-en:af_heart', lang: 'es' }).next())).code).to.equal('ERR_LANGUAGE')
  })

  it('stops when asked, also in the middle of a sentence', async function () {
    let stop = false
    const chunks = []
    const run = (async () => {
      for await (const c of engine.speak({ text: 'This is slow. Never said.', stopped: () => stop })) chunks.push(c)
    })()
    setTimeout(() => { stop = true }, 150)
    await run
    expect(chunks).to.have.length(0)
    expect(fakeSherpa.made[0].calls).to.have.length(1)
  })

  it('hears with the voice detection file it is given, else the downloaded one', async function () {
    const a = await engine.vadOpen({ model: '/app/Resources/voice/silero_vad.onnx' })
    expect(fakeSherpa.Vad.last.config.sileroVad.model).to.equal('/app/Resources/voice/silero_vad.onnx')
    const b = await engine.vadOpen({})
    expect(fakeSherpa.Vad.last.config.sileroVad.model).to.equal(path.join(dir, 'silero-vad', 'silero_vad.onnx'))
    engine.vadClose(a)
    engine.vadClose(b)
  })

  it('hears speech start and end in microphone chunks of any size', async function () {
    const id = await engine.vadOpen({})
    const quiet = new Int16Array(1000)
    let out = engine.vadFeed(id, quiet)
    expect(out).to.deep.equal({ speaking: false, segments: [] })
    out = engine.vadFeed(id, tone(0.2))
    expect(out.speaking).to.equal(true)
    out = engine.vadFeed(id, new Int16Array(4000))
    expect(out.speaking).to.equal(false)
    // Speech from the second 512-sample window until three quiet ones.
    expect(out.segments).to.deep.equal([{ start: 512, end: 512 * 11 }])
    expect(engine.vadClose(id)).to.deep.equal({ segments: [] })
    expect(() => engine.vadFeed(id, quiet)).to.throw('That listening session ended')
  })

  it('lets go of its models when idle', async function () {
    const quick = createVoiceEngine({ dir, loadSherpa: async () => fakeSherpa, loadWhisper: async () => fakeWhisper, idleMs: 30 })
    await quick.transcribe({ pcm: tone(0.2), pack: 'whisper-base' })
    expect(quick.status().stt).to.equal('whisper-base')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(quick.status().stt).to.equal(null)
    expect(fakeWhisper.made.at(-1).released).to.equal(true)
  })
})

describe('voice: the worker process', function () {
  let child
  let inbox
  let waiters
  function take (match) {
    const i = inbox.findIndex(match)
    if (i !== -1) return Promise.resolve(inbox.splice(i, 1)[0])
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No message from the worker: ' + JSON.stringify(inbox))), 5000)
      waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m) } })
    })
  }
  beforeEach(async function () {
    const dir = await tempDir()
    inbox = []
    waiters = []
    child = fork(WORKER, [], { execArgv: ['--import', REGISTER], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' })
    child.on('message', (m) => {
      const i = waiters.findIndex((w) => w.match(m))
      if (i === -1) inbox.push(m)
      else waiters.splice(i, 1)[0].resolve(m)
    })
    child.send({ type: 'start', config: { dir, idleMs: 60_000 } })
    await take((m) => m.type === 'ready')
  })
  afterEach(async function () {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      // A worker that does not stop when asked is killed, so no test leaves
      // one running.
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
      try {
        child.send({ type: 'stop' })
      } catch {
        child.kill('SIGKILL')
      }
      await exited
      clearTimeout(kill)
    }
  })

  it('answers calls, and refuses ones it does not have', async function () {
    child.send({ type: 'call', id: 1, method: 'transcribe', args: [{ pcm: tone(0.25), language: 'auto', pack: 'whisper-base' }] })
    expect((await take((m) => m.id === 1)).value).to.include({ text: 'heard 4000 samples', language: 'en' })
    child.send({ type: 'call', id: 2, method: 'constructor', args: [] })
    expect((await take((m) => m.id === 2)).error.message).to.equal('Unknown call')
  })

  it('makes speech only two sentences ahead of what was taken, and stops on cancel', async function () {
    child.send({ type: 'speak', id: 7, args: { text: 'One. Two. Three. Four.', voice: 'supertonic-3:F1', lang: 'en' } })
    const first = await take((m) => m.id === 7 && m.type === 'chunk')
    expect(first.value.pcm).to.be.instanceOf(Int16Array)
    await take((m) => m.id === 7 && m.type === 'chunk')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(inbox.filter((m) => m.id === 7)).to.have.length(0)
    child.send({ type: 'pull', id: 7 })
    expect((await take((m) => m.id === 7)).value.text).to.equal('Three.')
    child.send({ type: 'cancel', id: 7 })
    expect((await take((m) => m.id === 7)).type).to.equal('end')
  })

  it('reports a failed sentence as a failed stream', async function () {
    child.send({ type: 'speak', id: 9, args: { text: 'This will crash.', voice: 'supertonic-3:F1', lang: 'en' } })
    const msg = await take((m) => m.id === 9)
    expect(msg).to.deep.include({ type: 'fail' })
    expect(msg.error.message).to.equal('the engine broke')
  })

  it('exits when the browser goes away', async function () {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    child.disconnect()
    expect(await exited).to.equal(0)
  })
})

// A request as Electron's net makes it, for the downloader.
function fakeRequest (routes) {
  const made = []
  function request (options) {
    const req = new EventEmitter()
    req.options = options
    req.aborted = false
    made.push(req)
    const url = options.url
    const respond = () => {
      const route = routes[url]
      if (!route) return req.emit('error', new Error(`net::ERR_NAME_NOT_RESOLVED ${url}`))
      if (route.redirect) return req.emit('redirect', 302, 'GET', route.redirect, {})
      const res = new EventEmitter()
      res.statusCode = route.status || 200
      res.headers = {}
      req.emit('response', res)
      for (const chunk of route.chunks || []) {
        if (req.aborted) return
        res.emit('data', Buffer.from(chunk))
      }
      if (!req.aborted) res.emit('end')
    }
    req.end = () => setImmediate(respond)
    req.abort = () => { if (!req.aborted) { req.aborted = true; req.emit('abort') } }
    return req
  }
  request.made = made
  return request
}
const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }]

async function loadDownload (packs) {
  return esmock('../../src/llm/voice/download.js', {
    '../../src/llm/voice/catalog.js': { PACKS: packs, packBytes: (id) => packs[id].files.reduce((n, f) => n + f.size, 0) }
  }, {
    electron: { app: { getLocale: () => 'en-US' }, net: { request: () => { throw new Error('real net used') } }, session: { defaultSession: { resolveProxy: async () => 'DIRECT' } } }
  })
}

describe('voice: downloading models', function () {
  const A = 'model weights'
  const B = 'tokens'
  const packs = {
    tiny: {
      kind: 'tts',
      files: [
        { name: 'a.onnx', url: 'https://huggingface.co/x/y/resolve/0123456789012345678901234567890123456789/a.onnx', size: A.length, sha256: sha(A) },
        { name: 'b.txt', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/b.txt', size: B.length, sha256: sha(B) }
      ]
    }
  }
  const session = { resolveProxy: async () => 'DIRECT' }

  it('fetches through the browser session with no cookies, follows file host redirects, checks each file and moves the pack in place', async function () {
    const dl = await loadDownload(packs)
    const dir = await tempDir()
    const request = fakeRequest({
      [packs.tiny.files[0].url]: { redirect: 'https://cas-bridge.xethub.hf.co/a?sig=1' },
      'https://cas-bridge.xethub.hf.co/a?sig=1': { chunks: ['model ', 'weights'] },
      [packs.tiny.files[1].url]: { redirect: 'https://release-assets.githubusercontent.com/b' },
      'https://release-assets.githubusercontent.com/b': { chunks: [B] }
    })
    const progress = []
    await dl.downloadPack(dir, 'tiny', { request, getSession: () => session, lookup: publicLookup, onProgress: (p) => progress.push(p) })
    expect(await readFile(path.join(dir, 'tiny', 'a.onnx'), 'utf8')).to.equal(A)
    expect(await dl.isInstalled(dir, 'tiny')).to.equal(true)
    expect(await readdir(dir)).to.deep.equal(['tiny'])
    for (const req of request.made) expect(req.options).to.include({ session, useSessionCookies: false, credentials: 'omit', redirect: 'manual' })
    // Electron cancels a redirect not followed at once: each one is checked, then asked for anew.
    expect(request.made.map((r) => new URL(r.options.url).hostname)).to.deep.equal(['huggingface.co', 'cas-bridge.xethub.hf.co', 'github.com', 'release-assets.githubusercontent.com'])
    expect(request.made[0].aborted).to.equal(true)
    expect(progress.at(-1)).to.deep.equal({ pack: 'tiny', received: A.length + B.length, total: A.length + B.length })
    // Already here: nothing is fetched again.
    const again = fakeRequest({})
    await dl.downloadPack(dir, 'tiny', { request: again, getSession: () => session, lookup: publicLookup })
    expect(again.made).to.have.length(0)
  })

  it('throws away a file whose SHA-256 or size is wrong, and leaves nothing behind', async function () {
    const dl = await loadDownload(packs)
    const dir = await tempDir()
    const wrong = fakeRequest({ [packs.tiny.files[0].url]: { chunks: ['model weightz'] } })
    expect((await rejection(dl.downloadPack(dir, 'tiny', { request: wrong, getSession: () => session, lookup: publicLookup }))).code).to.equal('ERR_CHECKSUM')
    expect(await readdir(dir)).to.deep.equal([])
    const big = fakeRequest({ [packs.tiny.files[0].url]: { chunks: [A, 'more'] } })
    expect((await rejection(dl.downloadPack(dir, 'tiny', { request: big, getSession: () => session, lookup: publicLookup }))).code).to.equal('ERR_SIZE')
    const short = fakeRequest({ [packs.tiny.files[0].url]: { chunks: ['model'] } })
    expect((await rejection(dl.downloadPack(dir, 'tiny', { request: short, getSession: () => session, lookup: publicLookup }))).code).to.equal('ERR_SIZE')
    expect(await dl.isInstalled(dir, 'tiny')).to.equal(false)
  })

  it('refuses redirects to other hosts, to plain http and to local addresses', async function () {
    const dl = await loadDownload(packs)
    const dir = await tempDir()
    for (const target of ['https://example.com/a', 'http://cdn-lfs.hf.co/a', 'https://hf.co.example.com/a']) {
      const request = fakeRequest({ [packs.tiny.files[0].url]: { redirect: target }, [target]: { chunks: [A] } })
      const err = await rejection(dl.downloadPack(dir, 'tiny', { request, getSession: () => session, lookup: publicLookup }))
      expect(err.code, target).to.equal('ERR_NOT_ALLOWED')
    }
    const local = fakeRequest({ [packs.tiny.files[0].url]: { redirect: 'https://cdn-lfs.hf.co/a' }, 'https://cdn-lfs.hf.co/a': { chunks: [A] } })
    const err = await rejection(dl.downloadPack(dir, 'tiny', { request: local, getSession: () => session, lookup: async (host) => host === 'cdn-lfs.hf.co' ? [{ address: '192.168.1.5', family: 4 }] : publicLookup() }))
    expect(err.code).to.equal('ERR_NOT_ALLOWED')
    expect(dl.allowedUrl('https://huggingface.co/a', { first: true })).to.equal(true)
    expect(dl.allowedUrl('https://cdn-lfs.hf.co/a', { first: true })).to.equal(false)
    expect(dl.allowedUrl('https://huggingface.co:8443/a')).to.equal(false)
  })

  it('logs in to a VPN proxy that asks, once, and asks again', async function () {
    const dl = await loadDownload(packs)
    const dir = await tempDir()
    let asked = 0
    const routes = {
      [packs.tiny.files[0].url]: { status: 407 },
      [packs.tiny.files[1].url]: { chunks: [B] }
    }
    const request = fakeRequest(routes)
    const logIn = async () => { asked++; routes[packs.tiny.files[0].url] = { chunks: [A] }; return true }
    await dl.downloadPack(dir, 'tiny', { request, getSession: () => session, lookup: publicLookup, logIn })
    expect(asked).to.equal(1)
    expect(await dl.isInstalled(dir, 'tiny')).to.equal(true)
  })

  it('stops when cancelled, and removes a pack', async function () {
    const dl = await loadDownload(packs)
    const dir = await tempDir()
    const controller = new AbortController()
    const request = fakeRequest({ [packs.tiny.files[0].url]: { chunks: [A] } })
    controller.abort()
    expect((await rejection(dl.downloadPack(dir, 'tiny', { request, getSession: () => session, lookup: publicLookup, signal: controller.signal }))).code).to.equal('ERR_ABORTED')
    await mkdir(path.join(dir, 'tiny'))
    await dl.removePack(dir, 'tiny')
    expect(existsSync(path.join(dir, 'tiny'))).to.equal(false)
    expect((await rejection(dl.downloadPack(dir, '../x'))).code).to.equal('ERR_UNKNOWN_PACK')
  })
})

// The worker as src/llm/voice/index.js sees it.
class FakeWorker extends EventEmitter {
  constructor (env) {
    super()
    this.env = env
    this.sent = []
    this.exitCode = null
    this.stdout = new EventEmitter()
    this.stderr = new EventEmitter()
  }

  send (msg) {
    this.sent.push(msg)
    setImmediate(() => this.answer(msg))
    return true
  }

  answer (msg) {
    if (msg.type === 'start') return this.say({ type: 'ready' })
    if (msg.type === 'call') {
      const answer = this.env.answers[msg.method]
      if (answer === 'crash') return this.exit(1)
      if (answer instanceof Error) return this.say({ type: 'result', id: msg.id, error: { message: answer.message, code: answer.code } })
      return this.say({ type: 'result', id: msg.id, value: typeof answer === 'function' ? answer(...msg.args) : answer })
    }
    if (msg.type === 'speak') {
      this.say({ type: 'chunk', id: msg.id, value: { index: 0, text: 'One.', sampleRate: 44100, pcm: new Int16Array([1, 2]) } })
      this.say({ type: 'chunk', id: msg.id, value: { index: 1, text: 'Two.', sampleRate: 44100, pcm: new Int16Array([3]) } })
      if (!/more/.test(msg.args.text)) this.say({ type: 'end', id: msg.id })
    }
    if (msg.type === 'stop') this.exit(0)
  }

  say (msg) { if (this.exitCode === null) this.emit('message', structuredClone(msg)) }
  exit (code) {
    if (this.exitCode !== null) return
    this.exitCode = code
    this.emit('exit', code, null)
  }

  kill () { this.exit(null) }
}

async function loadVoice ({ engines = true, packaged = false } = {}) {
  const userData = await tempDir()
  const env = { answers: { transcribe: (args) => ({ text: `got ${args.pcm.length}`, language: args.language }), vadOpen: 1, vadFeed: { speaking: true, segments: [] }, vadClose: { segments: [] }, unload: true }, forks: [] }
  const voice = await esmock('../../src/llm/voice/index.js', {
    child_process: { fork: (file, args, options) => { const child = new FakeWorker(env); env.forks.push({ file, options, child }); return child } },
    module: { createRequire: () => ({ resolve: (name) => { if (!engines) throw new Error(`Cannot find ${name}`); return name } }) },
    '../../src/logger.js': { createLogger: () => ({ debug () {}, info () {}, warn () {}, error () {} }) }
  }, {
    electron: { app: { getPath: () => userData, getLocale: () => 'en-US', isPackaged: packaged }, net: { request: () => { throw new Error('real net used') } }, session: { defaultSession: {} } }
  })
  const install = async (id) => {
    const dir = path.join(userData, 'voice', id)
    await mkdir(dir, { recursive: true })
    const done = { files: {} }
    for (const f of PACKS[id].files) {
      // Same size, without writing hundreds of megabytes.
      const handle = await import('fs/promises').then((fs) => fs.open(path.join(dir, f.name), 'w'))
      await handle.truncate(f.size)
      await handle.close()
      done.files[f.name] = f.sha256
    }
    await writeFile(path.join(dir, '.done.json'), JSON.stringify(done))
  }
  return { voice, env, userData, install }
}

describe('voice: voice detection ships with PeerSky', function () {
  const BUNDLED = fileURLToPath(new URL('../../assets/voice/silero_vad.onnx', import.meta.url))
  const pin = PACKS['silero-vad'].files[0]
  let saved
  beforeEach(function () { saved = process.resourcesPath })
  afterEach(function () { process.resourcesPath = saved })

  it('is in the repository, byte for byte the file the catalog pins', async function () {
    const data = await readFile(BUNDLED)
    expect(data.length).to.equal(pin.size)
    expect(sha(data)).to.equal(pin.sha256)
  })

  it('is ready with only speech to text and a voice downloaded, and listens with the bundled file', async function () {
    // A Mac with whisper-small and supertonic-3 in the profile, and no Silero VAD.
    const { voice, env, install, userData } = await loadVoice()
    await install('whisper-small')
    await install('supertonic-3')
    const status = await voice.voiceStatus()
    expect(status.packs.find((p) => p.id === 'silero-vad')).to.include({ installed: true, bundled: true })
    expect(existsSync(path.join(userData, 'voice', 'silero-vad'))).to.equal(false)
    expect(await voice.vadFile()).to.equal(BUNDLED)
    const id = await voice.startListening({ threshold: 0.5 })
    expect(env.forks[0].child.sent.find((m) => m.method === 'vadOpen').args[0]).to.include({ threshold: 0.5, model: BUNDLED })
    await voice.stopListening(id)
    await voice.stopVoice()
  })

  it('reads it from Resources/voice in a packaged app, and checks it before use', async function () {
    const resources = await tempDir()
    process.resourcesPath = resources
    const { voice, env, install, userData } = await loadVoice({ packaged: true })
    expect(voice.bundledVadFile()).to.equal(path.join(resources, 'voice', 'silero_vad.onnx'))
    await mkdir(path.join(resources, 'voice'))
    // A file of the right size but other bytes is not used.
    await writeFile(path.join(resources, 'voice', 'silero_vad.onnx'), Buffer.alloc(pin.size))
    expect(await voice.vadFile()).to.equal(null)
    expect((await voice.voiceStatus()).packs.find((p) => p.id === 'silero-vad')).to.include({ installed: false })
    expect((await rejection(voice.startListening())).code).to.equal('ERR_NOT_DOWNLOADED')
    expect(env.forks).to.have.length(0)
    // One an older PeerSky downloaded still works.
    await install('silero-vad')
    expect(await voice.vadFile()).to.equal(path.join(userData, 'voice', 'silero-vad', 'silero_vad.onnx'))
    const id = await voice.startListening()
    expect(env.forks[0].child.sent.find((m) => m.method === 'vadOpen').args[0].model).to.equal(path.join(userData, 'voice', 'silero-vad', 'silero_vad.onnx'))
    await voice.stopListening(id)
    await voice.stopVoice()
  })

  it('loads the right file in a packaged app', async function () {
    const resources = await tempDir()
    process.resourcesPath = resources
    await mkdir(path.join(resources, 'voice'))
    await writeFile(path.join(resources, 'voice', 'silero_vad.onnx'), await readFile(BUNDLED))
    const { voice } = await loadVoice({ packaged: true })
    expect(await voice.vadFile()).to.equal(path.join(resources, 'voice', 'silero_vad.onnx'))
  })
})

describe('voice: the main process side', function () {
  it('says what is installed and recommended, and that the engines are missing when they are', async function () {
    const { voice, install } = await loadVoice()
    await install('silero-vad')
    const status = await voice.voiceStatus()
    expect(status.available).to.equal(true)
    expect(status.packs.find((p) => p.id === 'silero-vad')).to.include({ installed: true, kind: 'vad' })
    expect(status.packs.find((p) => p.id === 'supertonic-3')).to.include({ installed: false, license: 'OpenRAIL-M' })
    expect((await voice.listVoices()).filter((v) => v.pack === 'supertonic-3')).to.have.length(10)
    expect(status.reason).to.equal(null)
    expect(status.packs.find((p) => p.id === 'whisper-small')).to.include({ name: 'Whisper small', licenseUrl: 'https://github.com/openai/whisper/blob/main/LICENSE' })
    expect(status.packs.find((p) => p.id === 'whisper-small').why).to.be.a('string').and.not.equal('')
    const missing = await loadVoice({ engines: false })
    await missing.install('whisper-base')
    expect(await missing.voice.voiceStatus()).to.include({ available: false, reason: 'not-included', message: 'This copy of PeerSky has no voice engine for this computer.' })
    expect(status.message).to.equal(null)
    expect((await rejection(missing.voice.transcribe(tone(1)))).code).to.equal('ERR_VOICE_UNAVAILABLE')
  })

  it('says a Mac before macOS 15 must update, in the status AI Chat and Settings both get', async function () {
    if (process.platform !== 'darwin') this.skip()
    const voice = await esmock('../../src/llm/voice/index.js', {
      os: { default: { ...os, release: () => '23.6.0' } },
      module: { createRequire: () => ({ resolve: (name) => name }) },
      '../../src/logger.js': { createLogger: () => ({ debug () {}, info () {}, warn () {}, error () {} }) }
    }, {
      electron: { app: { getPath: () => os.tmpdir() }, net: {}, session: {} }
    })
    expect(await voice.voiceStatus()).to.include({ available: false, reason: 'os-too-old', message: 'Voice needs macOS 15 or later. Update macOS to use it.' })
  })

  it('looks for each engine\'s native package for this computer, not just the wrappers', async function () {
    const asked = []
    const voice = await esmock('../../src/llm/voice/index.js', {
      module: { createRequire: () => ({ resolve: (name) => { asked.push(name); if (name.startsWith('@fugood/node-whisper-')) throw new Error(`Cannot find ${name}`); return name } }) },
      '../../src/logger.js': { createLogger: () => ({ debug () {}, info () {}, warn () {}, error () {} }) }
    }, {
      electron: { app: { getPath: () => os.tmpdir() }, net: {}, session: {} }
    })
    expect(voice.enginesAvailable()).to.equal(false)
    expect(asked.some((n) => n.startsWith(`@fugood/node-whisper-${process.platform}-${process.arch}`))).to.equal(true)
  })

  it('uses the speech to text model and voice chosen in Settings while they are here', async function () {
    const { voice, env, install } = await loadVoice()
    await install('whisper-base')
    await install('supertonic-3')
    // Not here: the one PeerSky would pick.
    expect(await voice.pickStt('whisper-turbo')).to.equal('whisper-base')
    expect(await voice.pickVoice('kokoro-en:af_heart', 'en')).to.equal('supertonic-3:F1')
    await install('whisper-turbo')
    await install('kokoro-en')
    expect(await voice.pickStt('whisper-turbo')).to.equal('whisper-turbo')
    expect(await voice.pickStt('supertonic-3')).to.equal(recommendedStt() === 'whisper-small' ? 'whisper-base' : recommendedStt())
    expect(await voice.pickVoice('kokoro-en:af_heart', 'en')).to.equal('kokoro-en:af_heart')
    // Kokoro speaks English only: French gets the default voice.
    expect(await voice.pickVoice('kokoro-en:af_heart', 'fr')).to.equal('supertonic-3:F1')
    await voice.transcribe(tone(1), { language: 'en', preferred: 'whisper-turbo' })
    expect(env.forks[0].child.sent.at(-1).args[0]).to.include({ pack: 'whisper-turbo' })
    // An explicit pack wins over the choice.
    await voice.transcribe(tone(1), { language: 'en', pack: 'whisper-base', preferred: 'whisper-turbo' })
    expect(env.forks[0].child.sent.at(-1).args[0]).to.include({ pack: 'whisper-base' })
    const sample = await voice.renderSample('supertonic-3:M2')
    expect(sample.sampleRate).to.equal(44100)
    expect(env.forks[0].child.sent.filter((m) => m.type === 'speak').at(-1).args).to.include({ text: voice.SAMPLE_TEXT, voice: 'supertonic-3:M2', lang: 'en' })
    await voice.stopVoice()
  })

  it('starts the worker under Electron as Node only when used, and transcribes with an installed model', async function () {
    const { voice, env, install, userData } = await loadVoice()
    expect((await rejection(voice.transcribe(tone(1)))).code).to.equal('ERR_NOT_DOWNLOADED')
    expect(env.forks).to.have.length(0)
    await install('whisper-base')
    const out = await voice.transcribe(tone(1), { language: 'de' })
    expect(out).to.deep.equal({ text: 'got 16000', language: 'de' })
    expect(env.forks[0].options).to.deep.include({ serialization: 'advanced' })
    expect(env.forks[0].options.env.ELECTRON_RUN_AS_NODE).to.equal('1')
    expect(env.forks[0].child.sent[0]).to.deep.include({ type: 'start' })
    expect(env.forks[0].child.sent[0].config.dir).to.equal(path.join(userData, 'voice'))
    expect(env.forks[0].child.sent[1].args[0]).to.include({ pack: 'whisper-base', language: 'de' })
    await voice.stopVoice()
  })

  it('streams speech and asks for more as it is read, and cancels a stream left early', async function () {
    const { voice, env, install } = await loadVoice()
    await install('supertonic-3')
    const chunks = []
    for await (const c of voice.speak('Hi.', { voice: 'supertonic-3:F1' })) chunks.push(c.text)
    expect(chunks).to.deep.equal(['One.', 'Two.'])
    const child = env.forks[0].child
    expect(child.sent.filter((m) => m.type === 'pull')).to.have.length(2)
    const early = voice.speak('more please', { voice: 'supertonic-3:F1' })
    expect((await early.next()).value.text).to.equal('One.')
    await early.return()
    expect(child.sent.at(-1)).to.include({ type: 'cancel' })
    const { wav, sampleRate, seconds } = await voice.renderWav('Hi.', { voice: 'supertonic-3:F1' })
    expect(sampleRate).to.equal(44100)
    expect(wav.byteLength).to.equal(44 + 6)
    expect(seconds).to.equal(3 / 44100)
    const missing = await rejection(voice.speak('Hi.', { voice: 'kokoro-en:af_heart' }).next())
    expect(missing.code).to.equal('ERR_NOT_DOWNLOADED')
    // A whole sentence, never one built from a pack's title.
    expect(missing.message).to.equal('Get a voice first, in Settings > AI / LLMs, under Voice.')
    expect((await rejection(voice.speak('Hola.', { voice: 'supertonic-3:F1', lang: 'zh' }).next())).code).to.equal('ERR_LANGUAGE')
    await voice.stopVoice()
  })

  it('fails what is waiting when the worker crashes, and starts it again on the next request', async function () {
    const { voice, env, install } = await loadVoice()
    await install('whisper-base')
    env.answers.transcribe = 'crash'
    expect((await rejection(voice.transcribe(tone(1)))).code).to.equal('ERR_VOICE_STOPPED')
    env.answers.transcribe = { text: 'ok', language: 'en' }
    expect((await voice.transcribe(tone(1))).text).to.equal('ok')
    expect(env.forks).to.have.length(2)
    await voice.stopVoice()
  })

  it('keeps listening sessions apart, and only feeds open ones', async function () {
    const { voice } = await loadVoice()
    // Voice detection ships with PeerSky: nothing to download first.
    const id = await voice.startListening({ threshold: 0.5 })
    expect(await voice.hear(id, tone(0.1))).to.deep.equal({ speaking: true, segments: [] })
    await voice.stopListening(id)
    expect((await rejection(voice.hear(id, tone(0.1)))).code).to.equal('ERR_NO_SESSION')
    await voice.stopVoice()
  })
})

describe('voice: the IPC channels', function () {
  async function loadIpc (overrides = {}) {
    const handlers = new Map()
    const calls = []
    const fake = {
      configureVoiceNetwork: (n) => calls.push(['network', n]),
      voiceStatus: async () => ({ ok: true }),
      listVoices: async () => [],
      downloadVoicePack: async (id, { onProgress }) => { onProgress({ pack: id, received: 1, total: 2 }); return { pack: id, installed: true } },
      cancelVoiceDownload: (id) => { calls.push(['cancel', id]); return true },
      removeVoicePack: async (id) => { calls.push(['remove', id]); return true },
      transcribe: async (pcm, options) => { calls.push(['transcribe', pcm, options]); await new Promise((resolve) => setTimeout(resolve, 20)); return { text: 'hi' } },
      voiceReady: async (voice, lang) => { if (voice === 'kokoro-en:af_heart' && lang !== 'en') throw new Error('This voice does not speak that language') },
      speak: (text, options) => {
        calls.push(['speak', text, options])
        let n = 0
        return {
          next: async () => (n++ < 2 ? { done: false, value: { index: n - 1, pcm: new Int16Array([n]) } } : { done: true }),
          return: async () => { calls.push(['speak-closed']); return { done: true } }
        }
      },
      renderWav: async (text, options) => { calls.push(['render', text, options]); return { wav: new Uint8Array(44) } },
      renderSample: async (voice) => { calls.push(['sample', voice]); await new Promise((resolve) => setTimeout(resolve, 20)); return { wav: new Uint8Array(46), sampleRate: 44100, seconds: 1 } },
      pickVoice: async (preferred, lang) => { calls.push(['pick-voice', preferred, lang]); return preferred && (lang === 'en' || preferred.startsWith('supertonic-3')) ? preferred : 'supertonic-3:F1' },
      startListening: async (options) => { calls.push(['listen', options]); return calls.length },
      hear: async (id, pcm) => { calls.push(['hear', id, pcm]); return { speaking: false, segments: [] } },
      stopListening: async (id) => { calls.push(['unlisten', id]); return { segments: [] } },
      stopVoice: async () => { calls.push(['stop-voice']) }
    }
    Object.assign(fake, overrides)
    // The pages open now, for progress that goes to every Settings page.
    const open = []
    const settings = { llm: { enabled: true } }
    const aiListeners = []
    const ipc = await esmock.strict('../../src/llm/voice/ipc.js', {
      electron: { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, webContents: { getAllWebContents: () => open } },
      '../../src/settings-manager.js': { default: { get settings () { return settings }, onAiChange: (fn) => aiListeners.push(fn) } },
      '../../src/llm/voice/index.js': fake
    })
    ipc.setupVoiceIpc({ session: 'the-session', logIn: 'log-in' })
    let nextSender = 1
    const page = (url, { parent = null } = {}) => {
      const sender = new EventEmitter()
      sender.id = nextSender++
      sender.sent = []
      sender.send = (channel, data) => sender.sent.push([channel, data])
      sender.isDestroyed = () => false
      sender.getURL = () => url
      open.push(sender)
      return { sender, senderFrame: { url, parent } }
    }
    const invoke = (event, channel, ...args) => handlers.get(channel)(event, ...args)
    return { ipc, handlers, calls, page, invoke, settings, aiListeners }
  }

  // What Settings may do: see what is here, download, cancel and remove
  // models, and play a sample. The rest is AI Chat's.
  const SETTINGS_CHANNELS = ['voice-status', 'voice-voices', 'voice-download', 'voice-download-cancel', 'voice-remove', 'voice-sample']

  it('answers AI Chat on every channel, Settings on its own, and no other page', async function () {
    const { handlers, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/index.html')
    expect(await invoke(chat, 'voice-status')).to.deep.equal({ ok: true, chosen: { stt: '', voice: '' } })
    const settingsPage = page('peersky://settings/llm')
    expect(await invoke(settingsPage, 'voice-status')).to.deep.equal({ ok: true, chosen: { stt: '', voice: '' } })
    const others = [
      page('peersky://p2p/peerchat/'), page('peersky://p2p/ai-chat-evil/'), page('peersky://settings-evil/'),
      page('peersky://myapps/ai-chat/'), page('https://example.com/ai-chat/'), page('hyper://abc/p2p/ai-chat/'),
      page('https://settings/'), page('peersky://p2p/ai-chat/', { parent: {} }), page('peersky://settings/llm', { parent: {} }),
      { sender: chat.sender, senderFrame: null }
    ]
    for (const channel of handlers.keys()) {
      for (const other of others) {
        const err = await rejection(invoke(other, channel, {}))
        expect(err.message, `${channel} ${other.senderFrame?.url}`).to.equal('Forbidden')
      }
      if (!SETTINGS_CHANNELS.includes(channel)) {
        const err = await rejection(invoke(settingsPage, channel, {}))
        expect(err.message, `${channel} from Settings`).to.equal('Forbidden')
      }
    }
    for (const channel of SETTINGS_CHANNELS) expect(handlers.has(channel), channel).to.equal(true)
  })

  // AI off in Settings: AI Chat gets nothing, Settings may only see and
  // remove what is here, and what was open stops.
  it('answers nothing that listens, speaks or downloads while AI is off', async function () {
    const { ipc, handlers, calls, page, invoke, settings, aiListeners } = await loadIpc()
    const { AI_OFF } = ipc
    const chat = page('peersky://p2p/ai-chat/')
    const pcm = new Int16Array(16000).buffer
    const listening = await invoke(chat, 'voice-listen-start', {})
    expect(listening.id).to.be.a('number')
    settings.llm = { enabled: false }
    expect(aiListeners).to.have.length(1)
    aiListeners[0](false)
    expect(calls.map(([what]) => what)).to.include.members(['unlisten', 'stop-voice'])
    for (const channel of handlers.keys()) {
      const err = await rejection(invoke(chat, channel, { pcm, text: 'hi', id: 1 }))
      expect(err.message, channel).to.equal(AI_OFF)
    }
    const settingsPage = page('peersky://settings/llm')
    for (const channel of ['voice-download', 'voice-sample']) {
      const err = await rejection(invoke(settingsPage, channel, channel === 'voice-sample' ? { voice: 'kokoro-en:af_heart' } : 'whisper-base'))
      expect(err.message, channel).to.equal(AI_OFF)
    }
    expect(await invoke(settingsPage, 'voice-status')).to.deep.equal({ ok: true, chosen: { stt: '', voice: '' } })
    expect(await invoke(settingsPage, 'voice-remove', 'whisper-base')).to.equal(true)
    expect(calls.filter(([what]) => ['transcribe', 'speak', 'render', 'sample', 'listen'].includes(what))).to.have.length(1)
  })

  it('lets Settings download, cancel and remove packs, with progress on every Settings page', async function () {
    const { calls, page, invoke } = await loadIpc()
    const settingsPage = page('peersky://settings/llm')
    const otherSettings = page('peersky://settings/')
    const chat = page('peersky://p2p/ai-chat/')
    const peerchat = page('peersky://p2p/peerchat/')
    expect(await invoke(settingsPage, 'voice-download', 'whisper-small')).to.deep.equal({ pack: 'whisper-small', installed: true })
    const progress = { pack: 'whisper-small', received: 1, total: 2 }
    const done = { pack: 'whisper-small', done: true }
    expect(settingsPage.sender.sent).to.deep.equal([['voice-download-progress', progress], ['voice-download-progress', done]])
    expect(otherSettings.sender.sent).to.deep.equal(settingsPage.sender.sent)
    expect(chat.sender.sent).to.deep.equal([])
    expect(peerchat.sender.sent).to.deep.equal([])
    await invoke(settingsPage, 'voice-download-cancel', 'kokoro-en')
    await invoke(settingsPage, 'voice-remove', 'kokoro-en')
    expect(calls.filter((c) => c[0] === 'cancel' || c[0] === 'remove')).to.deep.equal([['cancel', 'kokoro-en'], ['remove', 'kokoro-en']])
    // AI Chat's own download is heard in Settings too.
    await invoke(chat, 'voice-download', 'silero-vad')
    expect(chat.sender.sent[0]).to.deep.equal(['voice-download-progress', { pack: 'silero-vad', received: 1, total: 2 }])
    expect(settingsPage.sender.sent.at(-1)).to.deep.equal(['voice-download-progress', { pack: 'silero-vad', done: true }])
  })

  it('says when a download stops or fails, to the page and to Settings', async function () {
    const stop = Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })
    const fail = Object.assign(new Error('The server answered 404'), { code: 'ERR_HTTP' })
    const { page, invoke } = await loadIpc({ downloadVoicePack: async (id) => { throw id === 'kokoro-en' ? stop : fail } })
    const settingsPage = page('peersky://settings/llm')
    const chat = page('peersky://p2p/ai-chat/')
    expect((await rejection(invoke(chat, 'voice-download', 'kokoro-en'))).message).to.equal('Stopped')
    expect(chat.sender.sent).to.deep.equal([['voice-download-progress', { pack: 'kokoro-en', error: null, stopped: true }]])
    expect(settingsPage.sender.sent).to.deep.equal(chat.sender.sent)
    expect((await rejection(invoke(settingsPage, 'voice-download', 'whisper-base'))).message).to.equal('The server answered 404')
    expect(settingsPage.sender.sent.at(-1)).to.deep.equal(['voice-download-progress', { pack: 'whisper-base', error: 'The server answered 404', stopped: false }])
  })

  it('plays a sample of a known voice for Settings, one at a time', async function () {
    const { calls, page, invoke } = await loadIpc()
    const settingsPage = page('peersky://settings/llm')
    const first = invoke(settingsPage, 'voice-sample', { voice: 'kokoro-en:bf_emma' })
    expect((await rejection(invoke(settingsPage, 'voice-sample', { voice: 'supertonic-3:F1' }))).message).to.equal('Already playing a sample')
    expect((await first).wav).to.be.instanceOf(Uint8Array)
    expect(calls.filter((c) => c[0] === 'sample')).to.deep.equal([['sample', 'kokoro-en:bf_emma']])
    for (const args of [{}, { voice: 'nope:x' }, { voice: 'supertonic-3' }, { voice: 5 }, null, 'supertonic-3:F1']) {
      expect((await rejection(invoke(settingsPage, 'voice-sample', args))).message, JSON.stringify(args)).to.match(/^Bad /)
    }
  })

  it('uses the speech to text model and voice chosen in Settings when AI Chat names none', async function () {
    const { calls, page, invoke, settings } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    settings.llm = { enabled: true, sttModel: 'whisper-turbo', voice: 'kokoro-en:af_heart' }
    expect((await invoke(chat, 'voice-status')).chosen).to.deep.equal({ stt: 'whisper-turbo', voice: 'kokoro-en:af_heart' })
    await invoke(chat, 'voice-transcribe', { pcm: tone(1) })
    expect(calls.at(-1)[2]).to.deep.equal({ language: 'auto', pack: null, preferred: 'whisper-turbo' })
    await invoke(chat, 'voice-transcribe', { pcm: tone(1), pack: 'whisper-base' })
    expect(calls.at(-1)[2]).to.deep.equal({ language: 'auto', pack: 'whisper-base' })
    await invoke(chat, 'voice-speak', { text: 'Hello.' })
    expect(calls.filter((c) => c[0] === 'speak').at(-1)[2]).to.include({ voice: 'kokoro-en:af_heart', lang: 'en' })
    await invoke(chat, 'voice-speak', { text: 'Bonjour.', lang: 'fr' })
    expect(calls.filter((c) => c[0] === 'speak').at(-1)[2]).to.include({ voice: 'supertonic-3:F1', lang: 'fr' })
    // A voice the page names wins; a choice that is not one PeerSky offers is not used.
    settings.llm = { enabled: true, sttModel: 'supertonic-3', voice: '../../x' }
    expect((await invoke(chat, 'voice-status')).chosen).to.deep.equal({ stt: '', voice: '' })
    await invoke(chat, 'voice-render', { text: 'Save this.', voice: 'supertonic-3:M1' })
    expect(calls.filter((c) => c[0] === 'render').at(-1)[2]).to.include({ voice: 'supertonic-3:M1' })
  })

  it('takes only 16-bit PCM of a sane length, a known language and a known speech model', async function () {
    const { calls, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    const pcm = tone(1)
    expect(await invoke(chat, 'voice-transcribe', { pcm: pcm.buffer, language: 'hi', pack: 'whisper-small' })).to.deep.equal({ text: 'hi' })
    const [, got, options] = calls.find((c) => c[0] === 'transcribe')
    expect(got).to.be.instanceOf(Int16Array)
    expect(got.length).to.equal(16000)
    expect(got.buffer).to.not.equal(pcm.buffer)
    expect(options).to.deep.equal({ language: 'hi', pack: 'whisper-small' })
    await invoke(chat, 'voice-transcribe', { pcm: new Uint8Array(pcm.buffer, 2, 3200) })
    expect(calls.at(-1)[2]).to.deep.equal({ language: 'auto', pack: null, preferred: null })
    const bad = [
      { pcm: new Uint8Array(3201) }, { pcm: new Int16Array(100) }, { pcm: new Int16Array(16000 * 121) }, { pcm: 'AAAA' }, { pcm: [1, 2] },
      { pcm: pcm.buffer, language: 'xx' }, { pcm: pcm.buffer, language: 5 }, { pcm: pcm.buffer, pack: 'supertonic-3' },
      { pcm: pcm.buffer, pack: '__proto__' }, null, 'x'
    ]
    for (const args of bad) expect((await rejection(invoke(chat, 'voice-transcribe', args))).message).to.match(/^Bad /)
  })

  it('lets a page wait on two transcriptions at most', async function () {
    const { page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    const slow = [invoke(chat, 'voice-transcribe', { pcm: tone(1) }), invoke(chat, 'voice-transcribe', { pcm: tone(1) })]
    expect((await rejection(invoke(chat, 'voice-transcribe', { pcm: tone(1) }))).message).to.equal('Still writing down what you said')
    await Promise.all(slow)
    expect(await invoke(chat, 'voice-transcribe', { pcm: tone(1) })).to.deep.equal({ text: 'hi' })
  })

  it('checks text, voice, speed and language before speaking, and keeps each stream to its page', async function () {
    const { calls, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    const other = page('peersky://p2p/ai-chat/')
    const { id } = await invoke(chat, 'voice-speak', { text: 'Hello.', voice: 'supertonic-3:F2', speed: 1.5, lang: 'fr' })
    expect(calls.find((c) => c[0] === 'speak')[2]).to.deep.equal({ voice: 'supertonic-3:F2', speed: 1.5, lang: 'fr' })
    expect((await rejection(invoke(other, 'voice-speak-next', { id }))).message).to.equal('That speech ended')
    expect((await invoke(chat, 'voice-speak-next', { id })).value.index).to.equal(0)
    expect(await invoke(other, 'voice-speak-stop', { id })).to.equal(false)
    expect(await invoke(chat, 'voice-speak-stop', { id })).to.equal(true)
    expect(calls.at(-1)).to.deep.equal(['speak-closed'])
    for (const args of [
      { text: '' }, { text: '   ' }, { text: 'x'.repeat(20001) }, { text: 5 }, { text: 'Hi', voice: 'nope:x' }, { text: 'Hi', voice: 'x'.repeat(65) },
      { text: 'Hi', speed: 3 }, { text: 'Hi', speed: '1' }, { text: 'Hi', speed: NaN }, { text: 'Hi', lang: 'english' }
    ]) {
      expect((await rejection(invoke(chat, 'voice-speak', args))).message, JSON.stringify(args)).to.match(/^Bad /)
    }
    expect((await rejection(invoke(chat, 'voice-speak', { text: 'Hola', voice: 'kokoro-en:af_heart', lang: 'es' }))).message).to.match(/language/)
    await invoke(chat, 'voice-speak', { text: 'a' })
    await invoke(chat, 'voice-speak', { text: 'b' })
    expect((await rejection(invoke(chat, 'voice-speak', { text: 'c' }))).message).to.equal('Too many voices at once')
    chat.sender.emit('destroyed')
    expect(calls.filter((c) => c[0] === 'speak-closed')).to.have.length(3)
    expect((await rejection(invoke(chat, 'voice-render', { text: 'x'.repeat(5001) }))).message).to.match(/^Bad /)
    expect((await invoke(chat, 'voice-render', { text: 'Save this.' })).wav).to.be.instanceOf(Uint8Array)
  })

  it('listens in sessions owned by the page, with bounded chunks and options', async function () {
    const { calls, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    const other = page('peersky://p2p/ai-chat/')
    const { id } = await invoke(chat, 'voice-listen-start', { minSilence: 0.8 })
    expect(calls.find((c) => c[0] === 'listen')[1]).to.deep.equal({ threshold: 0.5, minSilence: 0.8, minSpeech: 0.25, maxSpeech: 30 })
    await invoke(chat, 'voice-listen-feed', { id, pcm: tone(0.1) })
    expect(calls.at(-1)[2]).to.be.instanceOf(Int16Array)
    expect((await rejection(invoke(other, 'voice-listen-feed', { id, pcm: tone(0.1) }))).message).to.equal('That listening session ended')
    expect((await rejection(invoke(chat, 'voice-listen-feed', { id, pcm: tone(1.5) }))).message).to.match(/^Bad /)
    expect((await rejection(invoke(chat, 'voice-listen-feed', { id: -1, pcm: tone(0.1) }))).message).to.match(/^Bad /)
    expect((await rejection(invoke(chat, 'voice-listen-start', { threshold: 2 }))).message).to.match(/^Bad /)
    expect((await rejection(invoke(chat, 'voice-listen-start', []))).message).to.match(/^Bad /)
    await invoke(chat, 'voice-listen-start')
    expect((await rejection(invoke(chat, 'voice-listen-start'))).message).to.equal('Already listening')
    chat.sender.emit('destroyed')
    expect(calls.filter((c) => c[0] === 'unlisten')).to.have.length(2)
  })

  it('ends a page\'s sessions when it reloads, so the reloaded page can listen again', async function () {
    const { calls, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    const first = await invoke(chat, 'voice-listen-start')
    await invoke(chat, 'voice-listen-start')
    // A link within the page keeps them.
    chat.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect((await rejection(invoke(chat, 'voice-listen-start'))).message).to.equal('Already listening')
    chat.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(calls.filter((c) => c[0] === 'unlisten')).to.have.length(2)
    expect((await rejection(invoke(chat, 'voice-listen-feed', { id: first.id, pcm: tone(0.1) }))).message).to.equal('That listening session ended')
    expect((await invoke(chat, 'voice-listen-start')).id).to.be.a('number')
    expect(chat.sender.listenerCount('did-start-navigation')).to.equal(1)
    expect(chat.sender.listenerCount('destroyed')).to.equal(1)
  })

  it('downloads only catalog packs, sends progress to the page, and sets up the network once', async function () {
    const { calls, page, invoke } = await loadIpc()
    const chat = page('peersky://p2p/ai-chat/')
    expect(await invoke(chat, 'voice-download', 'silero-vad')).to.deep.equal({ pack: 'silero-vad', installed: true })
    expect(chat.sender.sent).to.deep.equal([['voice-download-progress', { pack: 'silero-vad', received: 1, total: 2 }], ['voice-download-progress', { pack: 'silero-vad', done: true }]])
    for (const id of ['../x', 'constructor', 5, null]) expect((await rejection(invoke(chat, 'voice-download', id))).message).to.equal('Bad pack')
    await invoke(chat, 'voice-remove', 'whisper-base')
    await invoke(chat, 'voice-download-cancel', 'whisper-base')
    expect(calls.filter((c) => c[0] === 'remove' || c[0] === 'cancel')).to.deep.equal([['remove', 'whisper-base'], ['cancel', 'whisper-base']])
    expect(calls[0]).to.deep.equal(['network', { session: 'the-session', logIn: 'log-in' }])
  })
})
