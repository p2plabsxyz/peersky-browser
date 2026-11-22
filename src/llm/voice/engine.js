// The voice engines, as the worker process runs them (src/llm/voice/worker.js):
// whisper.cpp for speech to text, sherpa-onnx for speech and for hearing
// when someone talks. Models load on first use and are let go after a few
// idle minutes. The native modules come in through loadSherpa and
// loadWhisper, so tests can give fakes.

import { readFile } from 'fs/promises'
import path from 'path'
import { PACKS, DEFAULT_VOICE, voiceById } from './catalog.js'
import { cleanForSpeech, expandEnglishNumbers, makeKokoroPhonemizer, parseLexicon, sayNames, splitSentences } from './text.js'
import { toFloat32, toInt16 } from './wav.js'

export const SAMPLE_RATE = 16000
const VAD_WINDOW = 512
// Supertonic's quality steps: 5 is its own default.
const SUPERTONIC_STEPS = 5
// Whisper writes these for silence or noise.
const NON_SPEECH = /\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)[^\]]*\]|\((music|silence|noise|inaudible)[^)]*\)/gi

export function createVoiceEngine ({ dir, loadSherpa, loadWhisper, threads = 4, idleMs = 5 * 60_000, log = () => {} }) {
  let stt = null // { pack, ctx }
  let tts = null // { pack, engine, phonemize }
  const vads = new Map()
  let nextVad = 1
  let idleTimer = null
  // Jobs running now: models are not let go under them.
  let active = 0
  // Whisper and each speech engine run one job at a time.
  let sttQueue = Promise.resolve()
  let ttsQueue = Promise.resolve()

  const file = (pack, name) => path.join(dir, pack, name)

  function touch () {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      if (active > 0) touch()
      else unload().catch(() => {})
    }, idleMs)
    idleTimer.unref?.()
  }

  function serial (queue, job) {
    const counted = async () => {
      active++
      try {
        return await job()
      } finally {
        active--
        touch()
      }
    }
    const run = queue.then(counted, counted)
    return { run, next: run.catch(() => {}) }
  }

  async function sttFor (packId) {
    const pack = PACKS[packId]
    if (pack?.kind !== 'stt') throw Object.assign(new Error('Unknown speech to text model'), { code: 'ERR_UNKNOWN_PACK' })
    if (stt?.pack === packId) return stt.ctx
    if (stt) {
      const old = stt
      stt = null
      await old.ctx.release().catch(() => {})
    }
    const whisper = await loadWhisper()
    const ctx = await whisper.initWhisper({ filePath: file(packId, pack.model), useGpu: true })
    stt = { pack: packId, ctx }
    log('info', `Loaded ${packId}`)
    return ctx
  }

  async function ttsFor (packId) {
    if (tts?.pack === packId) return tts
    const pack = PACKS[packId]
    const sherpa = await loadSherpa()
    let model
    if (pack.engine === 'supertonic') {
      model = {
        supertonic: {
          durationPredictor: file(packId, 'duration_predictor.int8.onnx'),
          textEncoder: file(packId, 'text_encoder.int8.onnx'),
          vectorEstimator: file(packId, 'vector_estimator.int8.onnx'),
          vocoder: file(packId, 'vocoder.int8.onnx'),
          ttsJson: file(packId, 'tts.json'),
          unicodeIndexer: file(packId, 'unicode_indexer.bin'),
          voiceStyle: file(packId, 'voice.bin')
        }
      }
    } else {
      model = {
        kokoro: {
          model: file(packId, 'model.int8.onnx'),
          voices: file(packId, 'voices.bin'),
          tokens: file(packId, 'tokens.txt'),
          lexicon: file(packId, 'lexicon-us-en.txt')
        }
      }
    }
    tts = null
    const engine = await sherpa.OfflineTts.createAsync({ model: { ...model, numThreads: threads, provider: 'cpu' }, maxNumSentences: 1 })
    // Kokoro's English lexicons, one per accent, read when a voice needs it.
    let phonemizers = null
    if (pack.engine === 'kokoro') {
      phonemizers = {}
      for (const accent of ['us', 'gb']) {
        phonemizers[accent] = async () => makeKokoroPhonemizer(parseLexicon(await readFile(file(packId, `lexicon-${accent}-en.txt`), 'utf8')))
      }
    }
    tts = { pack: packId, engine, phonemizers, ready: {}, GenerationConfig: sherpa.GenerationConfig }
    log('info', `Loaded ${packId}`)
    return tts
  }

  // 16 kHz mono 16-bit PCM to text. language is 'auto' or a Whisper code.
  function transcribe ({ pcm, language = 'auto', pack }) {
    touch()
    const job = serial(sttQueue, async () => {
      const started = Date.now()
      const ctx = await sttFor(pack)
      const bytes = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)
      const { promise } = ctx.transcribeData(bytes, { language, temperature: 0, maxThreads: threads })
      const result = await promise
      touch()
      const text = String(result?.result || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim()
      return { text, language: result?.language || language, ms: Date.now() - started }
    })
    sttQueue = job.next
    return job.run
  }

  // The sentences of `text` as speech, one after another: yields
  // { index, text, sampleRate, pcm } with 16-bit PCM. stopped() is asked
  // between and during sentences.
  async function * speak ({ text, voice = DEFAULT_VOICE, speed = 1, lang = 'en', stopped = () => false }) {
    touch()
    const v = voiceById(voice)
    if (!v) throw Object.assign(new Error('Unknown voice'), { code: 'ERR_UNKNOWN_VOICE' })
    const pack = PACKS[v.pack]
    if (!pack.languages.includes(lang)) throw Object.assign(new Error('This voice does not speak that language'), { code: 'ERR_LANGUAGE' })
    let clean = sayNames(cleanForSpeech(text))
    if (lang === 'en') clean = expandEnglishNumbers(clean)
    const sentences = splitSentences(clean)
    for (let index = 0; index < sentences.length; index++) {
      if (stopped()) return
      const sentence = sentences[index]
      const job = serial(ttsQueue, async () => {
        const t = await ttsFor(v.pack)
        const config = { sid: v.sid, speed, numSteps: SUPERTONIC_STEPS, extra: { lang } }
        if (t.phonemizers) {
          const accent = v.accent === 'gb' ? 'gb' : 'us'
          t.ready[accent] ??= t.phonemizers[accent]()
          const phonemes = (await t.ready[accent])(sentence)
          if (!phonemes) return null
          config.phonemeCodepoints = [Array.from(phonemes, (c) => c.codePointAt(0))]
        }
        return t.engine.generateAsync({
          text: sentence,
          enableExternalBuffer: false,
          generationConfig: new t.GenerationConfig(config),
          onProgress: () => (stopped() ? 0 : 1)
        })
      })
      ttsQueue = job.next
      const audio = await job.run
      touch()
      if (stopped()) return
      if (!audio?.samples?.length) continue
      yield { index, text: sentence, sampleRate: audio.sampleRate, pcm: toInt16(audio.samples) }
    }
  }

  // Voice detection: feed 16 kHz PCM as it comes from the microphone and
  // hear back whether someone is talking and where each finished stretch of
  // speech starts and ends, in samples since the session began.
  // model: the file the main process picked (the one that ships with
  // PeerSky, or a downloaded one); else the downloaded pack's.
  async function vadOpen ({ threshold = 0.5, minSilence = 0.6, minSpeech = 0.25, maxSpeech = 30, model = null } = {}) {
    touch()
    const sherpa = await loadSherpa()
    const vadModel = typeof model === 'string' && model ? model : file('silero-vad', 'silero_vad.onnx')
    const vad = new sherpa.Vad({
      sileroVad: { model: vadModel, threshold, minSilenceDuration: minSilence, minSpeechDuration: minSpeech, maxSpeechDuration: maxSpeech, windowSize: VAD_WINDOW },
      sampleRate: SAMPLE_RATE,
      numThreads: 1
    }, 60)
    const id = nextVad++
    vads.set(id, { vad, rest: new Float32Array(0) })
    return id
  }

  function segmentsOf (vad) {
    const out = []
    while (!vad.isEmpty()) {
      const seg = vad.front(false)
      out.push({ start: seg.start, end: seg.start + seg.samples.length })
      vad.pop()
    }
    return out
  }

  function vadFeed (id, pcm) {
    touch()
    const session = vads.get(id)
    if (!session) throw Object.assign(new Error('That listening session ended'), { code: 'ERR_NO_SESSION' })
    const fresh = toFloat32(pcm)
    const all = new Float32Array(session.rest.length + fresh.length)
    all.set(session.rest)
    all.set(fresh, session.rest.length)
    let at = 0
    for (; at + VAD_WINDOW <= all.length; at += VAD_WINDOW) session.vad.acceptWaveform(all.subarray(at, at + VAD_WINDOW))
    session.rest = all.slice(at)
    return { speaking: session.vad.isDetected(), segments: segmentsOf(session.vad) }
  }

  function vadClose (id) {
    const session = vads.get(id)
    if (!session) return { segments: [] }
    vads.delete(id)
    session.vad.flush()
    return { segments: segmentsOf(session.vad) }
  }

  async function unload () {
    clearTimeout(idleTimer)
    if (stt) {
      const old = stt
      stt = null
      await old.ctx.release().catch(() => {})
    }
    tts = null
    log('info', 'Voice models let go')
  }

  function status () {
    return { stt: stt?.pack || null, tts: tts?.pack || null, listening: vads.size }
  }

  return { transcribe, speak, vadOpen, vadFeed, vadClose, unload, status }
}
