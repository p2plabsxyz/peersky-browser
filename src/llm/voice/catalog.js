// The voice models PeerSky can download, pinned: each file has one address
// at a fixed revision, its size and its SHA-256. A download that does not
// match is thrown away. Nothing here is fetched until the person asks.
//
// Speech to text: OpenAI Whisper (MIT) as whisper.cpp files, run by
// @fugood/whisper.node (MIT, the whisper.rn team).
// Text to speech and voice detection: sherpa-onnx (Apache-2.0), with
// Supertonic 3 voices (OpenRAIL-M), Kokoro (Apache-2.0) and Silero VAD (MIT).

const WHISPER = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1'
const SUPERTONIC = 'https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4'
const KOKORO = 'https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2'
const SHERPA_ASR = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models'
// OpenAI released the Whisper models under the MIT license.
const WHISPER_LICENSE = 'https://github.com/openai/whisper/blob/main/LICENSE'

// Whisper's languages, by the codes it detects and takes.
export const WHISPER_LANGUAGES = new Set([
  'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja', 'pt', 'tr', 'pl', 'ca', 'nl', 'ar', 'sv', 'it', 'id', 'hi', 'fi', 'vi',
  'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no', 'th', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml', 'cy', 'sk',
  'te', 'fa', 'lv', 'bn', 'sr', 'az', 'sl', 'kn', 'et', 'mk', 'br', 'eu', 'is', 'hy', 'ne', 'mn', 'bs', 'kk', 'sq', 'sw',
  'gl', 'mr', 'pa', 'si', 'km', 'sn', 'yo', 'so', 'af', 'oc', 'ka', 'be', 'tg', 'sd', 'gu', 'am', 'yi', 'lo', 'uz', 'fo',
  'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl', 'mg', 'as', 'tt', 'haw', 'ln', 'ha', 'ba', 'jw', 'su', 'yue'
])

// Supertonic 3 reads these 31 languages from plain text, with no
// pronunciation dictionary.
export const SUPERTONIC_LANGUAGES = [
  'en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu',
  'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi'
]

// voice.bin holds the styles in file name order: F1 to F5, then M1 to M5.
const SUPERTONIC_VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'].map((name, sid) => ({
  id: `supertonic-3:${name}`,
  name: `${name[0] === 'F' ? 'Female' : 'Male'} ${name[1]}`,
  sid,
  languages: SUPERTONIC_LANGUAGES
}))

// Kokoro's English voices (speaker ids 0 to 27 in voices.bin). Its other
// languages need a pronunciation step sherpa-onnx no longer has.
const KOKORO_NAMES = [
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore', 'af_nicole', 'af_nova', 'af_river', 'af_sarah', 'af_sky',
  'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'am_santa',
  'bf_alice', 'bf_emma', 'bf_isabella', 'bf_lily', 'bm_daniel', 'bm_fable', 'bm_george', 'bm_lewis'
]
const KOKORO_VOICES = KOKORO_NAMES.map((name, sid) => ({
  id: `kokoro-en:${name}`,
  name: name.slice(3, 4).toUpperCase() + name.slice(4),
  sid,
  accent: name[0] === 'b' ? 'gb' : 'us',
  languages: ['en']
}))

export const PACKS = {
  'whisper-base': {
    kind: 'stt',
    engine: 'whisper',
    title: 'Speech to text, fast',
    name: 'Whisper base',
    why: 'The fastest. Good for clear speech in English.',
    license: 'MIT',
    licenseUrl: WHISPER_LICENSE,
    model: 'ggml-base-q5_1.bin',
    files: [
      { name: 'ggml-base-q5_1.bin', url: `${WHISPER}/ggml-base-q5_1.bin`, size: 59707625, sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898' }
    ]
  },
  'whisper-small': {
    kind: 'stt',
    engine: 'whisper',
    title: 'Speech to text, balanced',
    name: 'Whisper small',
    why: 'Good in most languages, and still quick.',
    license: 'MIT',
    licenseUrl: WHISPER_LICENSE,
    model: 'ggml-small-q5_1.bin',
    files: [
      { name: 'ggml-small-q5_1.bin', url: `${WHISPER}/ggml-small-q5_1.bin`, size: 190085487, sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb' }
    ]
  },
  'whisper-turbo': {
    kind: 'stt',
    engine: 'whisper',
    title: 'Speech to text, best',
    name: 'Whisper large v3 turbo',
    why: 'The most accurate, best for languages other than English. Slower, and it needs more memory.',
    license: 'MIT',
    licenseUrl: WHISPER_LICENSE,
    model: 'ggml-large-v3-turbo-q5_0.bin',
    files: [
      { name: 'ggml-large-v3-turbo-q5_0.bin', url: `${WHISPER}/ggml-large-v3-turbo-q5_0.bin`, size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }
    ]
  },
  'silero-vad': {
    kind: 'vad',
    engine: 'silero',
    title: 'Hears when you stop talking',
    name: 'Silero VAD',
    why: 'Hears when you stop talking, so you can talk back and forth with AI Chat.',
    license: 'MIT',
    licenseUrl: 'https://github.com/snakers4/silero-vad/blob/master/LICENSE',
    files: [
      { name: 'silero_vad.onnx', url: `${SHERPA_ASR}/silero_vad.onnx`, size: 643854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' }
    ]
  },
  'supertonic-3': {
    kind: 'tts',
    engine: 'supertonic',
    title: 'Voices in 31 languages',
    name: 'Supertonic 3',
    why: 'Natural voices in 31 languages, and fast. 10 voices.',
    license: 'OpenRAIL-M',
    licenseUrl: 'https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE',
    sampleRate: 44100,
    languages: SUPERTONIC_LANGUAGES,
    voices: SUPERTONIC_VOICES,
    files: [
      { name: 'duration_predictor.int8.onnx', url: `${SUPERTONIC}/duration_predictor.int8.onnx`, size: 3700147, sha256: 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db' },
      { name: 'text_encoder.int8.onnx', url: `${SUPERTONIC}/text_encoder.int8.onnx`, size: 36416150, sha256: 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff' },
      { name: 'vector_estimator.int8.onnx', url: `${SUPERTONIC}/vector_estimator.int8.onnx`, size: 78400833, sha256: '20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd' },
      { name: 'vocoder.int8.onnx', url: `${SUPERTONIC}/vocoder.int8.onnx`, size: 25991073, sha256: 'e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152' },
      { name: 'tts.json', url: `${SUPERTONIC}/tts.json`, size: 8253, sha256: '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09' },
      { name: 'unicode_indexer.bin', url: `${SUPERTONIC}/unicode_indexer.bin`, size: 262144, sha256: '8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30' },
      { name: 'voice.bin', url: `${SUPERTONIC}/voice.bin`, size: 517168, sha256: '67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8' }
    ]
  },
  'kokoro-en': {
    kind: 'tts',
    engine: 'kokoro',
    title: 'English voices',
    name: 'Kokoro',
    why: 'English voices with American and British accents. 28 voices, a little slower.',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/hexgrad/Kokoro-82M',
    sampleRate: 24000,
    languages: ['en'],
    voices: KOKORO_VOICES,
    files: [
      { name: 'model.int8.onnx', url: `${KOKORO}/model.int8.onnx`, size: 114202993, sha256: '75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e' },
      { name: 'voices.bin', url: `${KOKORO}/voices.bin`, size: 28200960, sha256: '1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29' },
      { name: 'tokens.txt', url: `${KOKORO}/tokens.txt`, size: 687, sha256: '6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425' },
      { name: 'lexicon-us-en.txt', url: `${KOKORO}/lexicon-us-en.txt`, size: 5956885, sha256: '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14' },
      { name: 'lexicon-gb-en.txt', url: `${KOKORO}/lexicon-gb-en.txt`, size: 6366635, sha256: 'c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7' }
    ]
  }
}

export const DEFAULT_VOICE = 'supertonic-3:F1'

export function packBytes (id) {
  return PACKS[id]?.files.reduce((sum, f) => sum + f.size, 0) || 0
}

export function voiceById (id) {
  if (typeof id !== 'string') return null
  const pack = PACKS[id.split(':')[0]]
  if (pack?.kind !== 'tts') return null
  const voice = pack.voices.find((v) => v.id === id)
  return voice ? { pack: id.split(':')[0], ...voice } : null
}

// Speech to text for this computer when the person has not picked one: the
// mid-size model where the GPU runs it, the small one elsewhere.
export function recommendedStt (platform = process.platform, arch = process.arch) {
  return platform === 'darwin' && arch === 'arm64' ? 'whisper-small' : 'whisper-base'
}

// The npm packages that hold each engine's native code for a computer.
// sherpa-onnx calls Windows "win".
export function nativePackages (platform = process.platform, arch = process.arch) {
  return [
    `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`,
    `@fugood/node-whisper-${platform}-${arch}`
  ]
}

/**
 * Whether the voice engines run here: { ok, reason }. Both have builds for
 * macOS, Windows and Linux on x64 and arm64 only. On a Mac, whisper.node
 * 1.1.3 and sherpa-onnx 2.0.1 are built for macOS 15 (Darwin 24) and later:
 * older versions cannot load them. reason: 'no-build' or 'os-too-old'.
 */
export function voiceSupport ({ platform = process.platform, arch = process.arch, release = '' } = {}) {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) return { ok: false, reason: 'no-build' }
  if (platform === 'darwin' && !(Number(String(release).split('.')[0]) >= 24)) return { ok: false, reason: 'os-too-old' }
  return { ok: true, reason: null }
}

// Why voice does not run on this computer, as Settings and AI Chat say it,
// or null: both show the status's `message`, so they say the same.
export function voiceReasonText (reason) {
  if (reason === 'os-too-old') return 'Voice needs macOS 15 or later. Update macOS to use it.'
  if (reason === 'no-build') return 'Voice is not available on this kind of computer yet.'
  if (reason === 'not-included') return 'This copy of PeerSky has no voice engine for this computer.'
  return null
}

// What a person may choose in Settings: a speech to text model and a voice,
// or '' for the one PeerSky picks.
export function isSttChoice (value) {
  return value === '' || (typeof value === 'string' && Object.hasOwn(PACKS, value) && PACKS[value].kind === 'stt')
}

export function isVoiceChoice (value) {
  return value === '' || (typeof value === 'string' && value.length <= 64 && !!voiceById(value))
}
