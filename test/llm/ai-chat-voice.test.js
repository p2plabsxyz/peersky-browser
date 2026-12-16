import { expect } from 'chai'
import fs from 'node:fs'
import { REPEAT_NOTE, repeatCut } from '../../src/pages/p2p/ai-chat/repeat.js'
import { RATE, SentenceFeed, downsample, levelOf, speechLang, toFloat32, toInt16 } from '../../src/pages/p2p/ai-chat/voice.js'
import { VOICE_ANSWERS, VOICE_MAX_TOKENS, VOICE_SETUP, downloadShare, heardWords, missingForVoice, speechSlip, stateText, voiceDownloadPlan, voiceSetupText, withoutSlips } from '../../src/pages/p2p/ai-chat/voice-mode.js'
import { sizeText } from '../../src/pages/p2p/ai-chat/attachments.js'
import { MAX_ITEMS, cleanMedia, fileName, overLimit, pictureCaption, seconds } from '../../src/pages/p2p/ai-chat/media.js'

// Where AI Chat stops it: looked at every 24 characters as it comes
// (llm-chat.js), never only once it is whole.
function stopsAt (text) {
  for (let n = 24; n < text.length + 24; n += 24) {
    const cut = repeatCut(text.slice(0, Math.min(n, text.length)))
    if (cut) return { ...cut, kept: text.slice(0, cut.at).trimEnd() }
  }
  return null
}

const numbered = (count, line) => Array.from({ length: count }, (_, i) => line(i + 1)).join('\n') + '\n'
const devanagari = (n) => String(n).replace(/\d/g, (d) => '०१२३४५६७८९'[d])

describe('AI Chat: an answer that keeps repeating itself', function () {
  it('is cut after the first copy: an emoji, a line, a sentence, a paragraph', function () {
    const cases = [
      ['Sure! Here you go: ' + '😂'.repeat(60), 'Sure! Here you go: 😂'],
      ['Love ' + '❤️'.repeat(40), 'Love ❤️'],
      ['Here is a list:\n' + 'I am a helpful assistant.\n'.repeat(8), 'Here is a list:\nI am a helpful assistant.'],
      ['Steps:\n' + Array.from({ length: 8 }, (_, i) => `${i + 1}. Click the button.`).join('\n') + '\n', 'Steps:\n1. Click the button.\n'],
      ['The answer is yes. ' + 'I hope this helps! '.repeat(10), 'The answer is yes. I hope this helps!']
    ]
    for (const [text, kept] of cases) {
      const cut = repeatCut(text)
      expect(cut, kept).to.not.equal(null)
      expect(text.slice(0, cut.at).trimEnd(), kept).to.equal(kept.trimEnd())
    }
    const para = 'Intro.\n\n' + 'This is a longer paragraph that the model keeps writing again and again without end. '.repeat(5)
    expect(para.slice(0, repeatCut(para).at).trimEnd()).to.equal('Intro.\n\nThis is a longer paragraph that the model keeps writing again and again without end.')
    expect(REPEAT_NOTE).to.equal('Stopped: the model kept repeating itself.')
  })

  // Qwen3.5 0.8B, asked to explain in Marathi, wrote the same line until it
  // was stopped by hand. These are what it wrote, shortened.
  it('in Marathi, Hindi and Japanese, as Qwen3.5 0.8B wrote them, never cut inside a word or a letter', function () {
    const marathi = '**प्रासाद (Photosynthesis)** हे एक प्रकृतिगत प्रक्रिया आहे, ज्यामध्ये हिरव्या पौप्यांचे वातावरणामुळे तयार होणारा' + ' जेव्हा-जवळच्या'.repeat(40)
    let cut = stopsAt(marathi)
    expect(cut.kind).to.equal('run')
    expect(cut.kept.endsWith('तयार होणारा जेव्हा-जवळच्या'), cut.kept).to.equal(true)
    const hindi = 'प्रकाश संश्लेषण में पौधे' + ' (जैसे जलवायु) की जगह गैस'.repeat(30)
    expect(stopsAt(hindi).kept).to.equal('प्रकाश संश्लेषण में पौधे (जैसे जलवायु) की जगह गैस')
    cut = stopsAt('光合成とは、' + '植物が光を使って栄養を作ることです。'.repeat(12))
    expect(cut.kept).to.equal('光合成とは、植物が光を使って栄養を作ることです。')
    expect(stopsAt('Family: ' + '👨‍👩‍👧'.repeat(40)).kept).to.equal('Family: 👨‍👩‍👧')
  })

  it('the same few lines, only their number going up, in any script and as headings', function () {
    const block = (n) => `**${devanagari(n)}. टॅक्सी (Taxi) आणि ऑनलाइन वेब:**\nमी एक व्हिडिओ किंवा फोटो काढले आहे.\n\n*   **ज्याने?** (Who are they?) - हे जेव्हा व्हिडिओत आहेत.\n*   **ज्याने?** (Where are they?) - हे व्हिडिओत आहेत.\n*   **ज्याने?** (What are they?) - हे व्हिडिओत आहेत.\n\n`
    const intro = 'इंटरनेट म्हणजे काय:\n\n'
    let cut = stopsAt(intro + [3, 4, 5, 6, 7, 8, 9].map(block).join(''))
    expect(cut.kind).to.equal('block')
    expect(cut.kept).to.equal((intro + block(3)).trimEnd())
    const heading = (n) => `### ${n}. **تخزين البيانات في قواعد البيانات (Database)**\n*   **المنصات:** يتم استخدام قواعد بيانات مصممة خصيصاً للغة العربية.\n*   **التحقق:** يتم التحقق من صحة البيانات قبل إرسالها.\n\n`
    cut = stopsAt('كيف يعمل الإنترنت:\n\n' + [18, 19, 20, 21, 22, 23].map(heading).join(''))
    expect(cut.kind).to.equal('block')
    expect(cut.kept).to.equal(('كيف يعمل الإنترنت:\n\n' + heading(18)).trimEnd())
    const russian = 'Как это работает:\n' + numbered(9, (i) => `${i}. Ваш телефон отправляет данные на **мобильный телефон**, который подключается к сети.`)
    expect(stopsAt(russian).kept).to.equal('Как это работает:\n1. Ваш телефон отправляет данные на **мобильный телефон**, который подключается к сети.')
  })

  it('never stops counting, times tables, steps, rounds, refrains or a song\'s chorus', function () {
    const fine = [
      '| Planet | Moons |\n| --- | --- |\n' + '| - | - |\n'.repeat(12),
      '```python\nfor row in range(5):\n    print("* * * * *")\n```\n\nIt prints:\n\n```\n' + '* * * * *\n'.repeat(5) + '```',
      numbered(12, (i) => `7 x ${i} = ${7 * i}`),
      numbered(12, (i) => `${devanagari(7)} x ${devanagari(i)} = ${devanagari(7 * i)}`),
      numbered(20, (i) => `${i}. ${['एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस', 'बीस'][i - 1]}`),
      ['Verse 1:\nThe waves roll in at dawn,\nThe gulls call out their song,', 'Verse 2:\nThe boats go out to sea,\nThe nets are hauled with glee,', 'Verse 3:\nThe sun goes down in gold,\nThe stories still are told,']
        .map((verse) => `${verse}\n\nChorus:\nOh the sea, the deep blue sea,\nYou call my name, you set me free,\nOh the sea, the deep blue sea,\nForever you will be with me.\n\n`).join('') + 'Oh the sea, the deep blue sea,\nYou call my name, you set me free,\n',
      numbered(4, (i) => `Stanza ${i} speaks of something new, a different thing each time.\nAnd still the river runs to the sea.\n`),
      numbered(8, (i) => `${i}. ${['Boil a cup of water.', 'Add the ginger and cardamom.', 'Add a spoon of tea leaves.', 'Let it boil for two minutes.', 'Pour in half a cup of milk.', 'Add sugar to taste.', 'Bring it to a boil again.', 'Strain it into a cup.'][i - 1]}`),
      numbered(4, (i) => `**Round ${i}**\n- 15 jumping jacks to warm the whole body up\n- 10 push-ups with your back kept straight\n- 20 squats, slow on the way down\n- 30 seconds of plank, then rest for a minute\n`)
    ]
    for (const text of fine) expect(stopsAt(text), text.slice(0, 40)).to.equal(null)
  })

  it('never stops tables, lists, rules, code, short laughs or normal writing', function () {
    const fine = [
      '| Name | Age |\n| --- | --- |\n' + Array.from({ length: 20 }, (_, i) => `| Person ${i} | ${20 + i} |`).join('\n') + '\n',
      'Title\n' + '-'.repeat(200),
      Array.from({ length: 30 }, (_, i) => `- item ${i}`).join('\n') + '\n',
      '```js\n' + '  foo();\n'.repeat(40) + '```\nDone.',
      'Code:\n```\n' + 'x = x + 1\n'.repeat(40),
      'Paris is the capital of France. It is known for the Eiffel Tower, the Louvre, and its cafes. Many people visit every year.',
      'Funny: ' + 'ha'.repeat(20),
      'Wait' + '.'.repeat(100),
      '}\n'.repeat(30),
      ''
    ]
    for (const text of fine) expect(repeatCut(text), text.slice(0, 40)).to.equal(null)
  })

  // A small model wrote "const mass = 0.000..." for two minutes, until Stop.
  it('stops a code block that writes one short stretch hundreds of times', function () {
    const start = 'Here:\n```js\nfunction calculateE() {\n  const mass = 0.'
    for (const run of ['0'.repeat(700), '00 '.repeat(300), 'ab'.repeat(400)]) {
      const text = start + run
      const cut = repeatCut(text)
      expect(cut, run.slice(0, 6)).to.not.equal(null)
      expect(text.slice(0, cut.at).length).to.be.below(start.length + 9)
    }
    // Not yet at 600 characters, and real code, are left alone.
    for (const text of [start + '0'.repeat(500), '```\n' + '='.repeat(120) + '\n' + 'row = [0, 0, 0, 0]\n'.repeat(60), '```\n' + ' '.repeat(2000)]) {
      expect(repeatCut(text), text.slice(0, 30)).to.equal(null)
    }
  })

  // A long number in a sentence is written out, not looped, wherever the
  // answer is checked.
  it('never stops a long number written out, only digits that run on', function () {
    for (const text of ['A googol is 1' + '0'.repeat(100) + '.', '2^64 in binary is 1' + '0'.repeat(64) + '.', '1/3 to 70 places is 0.' + '3'.repeat(70) + '...']) {
      for (let n = 1; n <= text.length; n++) expect(repeatCut(text.slice(0, n)), text.slice(0, n)).to.equal(null)
    }
    expect(stopsAt('The mass is 0.' + '0'.repeat(700)).kept).to.equal('The mass is 0.0')
  })

  it('looks only at the end, quickly, however long the answer', function () {
    const start = Date.now()
    for (let i = 0; i < 50; i++) repeatCut('word '.repeat(4000) + i)
    expect(Date.now() - start).to.be.below(1500)
  })
})

describe('AI Chat: sound for voice', function () {
  it('turns microphone samples into 16 kHz 16-bit PCM', function () {
    expect(RATE).to.equal(16000)
    const input = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 10))
    const out = downsample(input, 48000)
    expect(out.length).to.equal(1600)
    expect(Array.from(downsample(Float32Array.from([1, 1, 1, 0, 0, 0]), 48000))).to.deep.equal([1, 0])
    expect(downsample(new Float32Array(0), 48000).length).to.equal(0)
    expect(Array.from(toInt16(Float32Array.from([0, 1, -1, 2, -2])))).to.deep.equal([0, 32767, -32768, 32767, -32768])
    expect(Array.from(toFloat32(Int16Array.from([0, -32768, 16384])))).to.deep.equal([0, -1, 0.5])
  })

  it('says how loud it is, 0 for silence, 1 for loud', function () {
    expect(levelOf(new Float32Array(1024))).to.equal(0)
    expect(levelOf(Float32Array.from({ length: 1024 }, () => 0.5))).to.equal(1)
    const quiet = levelOf(Float32Array.from({ length: 1024 }, (_, i) => 0.01 * Math.sin(i)))
    expect(quiet).to.be.above(0).and.below(0.5)
    expect(levelOf(null)).to.equal(0)
  })

  it('gives an answer back a sentence at a time as it streams, the first one soon, without code', function () {
    const feed = new SentenceFeed()
    expect(feed.push('Paris is the capital')).to.deep.equal([])
    expect(feed.push(' of France. It is ')).to.deep.equal(['Paris is the capital of France.'])
    expect(feed.push('big! Is it')).to.deep.equal(['It is big!'])
    expect(feed.flush()).to.deep.equal(['Is it'])
    // A long first sentence goes out at a comma.
    const long = new SentenceFeed()
    const first = long.push('When you visit the city in spring, which many people say is the best time of the year, ')
    expect(first).to.have.length(1)
    expect(first[0].endsWith(',')).to.equal(true)
    // Code blocks are not read.
    const code = new SentenceFeed()
    const said = [...code.push('Run this:\n```js\nconsole.log(1)\n```\nThen it prints one. '), ...code.flush()]
    expect(said).to.deep.equal(['Run this:', 'Then it prints one.'])
    // Only text with words is spoken.
    const marks = new SentenceFeed()
    expect([...marks.push('---\n'), ...marks.flush()]).to.deep.equal([])
  })

  it('reads text in its script\'s language, or the language the person spoke', function () {
    expect(speechLang('Hello there')).to.equal('en')
    expect(speechLang('Hola, ¿qué tal?', 'es')).to.equal('es')
    expect(speechLang('नमस्ते दुनिया')).to.equal('hi')
    expect(speechLang('안녕하세요')).to.equal('ko')
    expect(speechLang('こんにちは')).to.equal('ja')
    expect(speechLang('Привет мир')).to.equal('ru')
    expect(speechLang('Привіт, як справи? Їжак')).to.equal('uk')
    expect(speechLang('مرحبا')).to.equal('ar')
    expect(speechLang('Hello', 'not a code')).to.equal('en')
  })
})

describe('AI Chat: voice mode', function () {
  const pack = (id, kind, installed = true) => ({ id, kind, installed })
  it('is ready with speech to text and a voice: voice detection ships with PeerSky', function () {
    // A Mac with Whisper small and Supertonic 3 downloaded, and no Silero VAD.
    const mac = { available: true, packs: [pack('whisper-small', 'stt'), pack('supertonic-3', 'tts'), pack('silero-vad', 'vad', false)] }
    expect(missingForVoice(mac)).to.deep.equal([])
    expect(missingForVoice({ ...mac, packs: [pack('whisper-small', 'stt'), pack('supertonic-3', 'tts', false)] })).to.deep.equal(['tts'])
    expect(missingForVoice({ available: true, packs: [] })).to.deep.equal(['stt', 'tts'])
    expect(missingForVoice({ ...mac, available: false })).to.deep.equal(['engine'])
    expect(missingForVoice(null)).to.deep.equal(['engine'])
  })

  it('names only what is missing, and never voice detection', function () {
    expect(voiceSetupText(['stt', 'tts'])).to.equal(VOICE_SETUP)
    expect(VOICE_SETUP).to.include('Settings > AI / LLMs, under Voice')
    expect(voiceSetupText(['stt'])).to.equal('Voice mode needs a speech to text model on this computer. Get one in Settings > AI / LLMs, under Voice.')
    expect(voiceSetupText(['tts'])).to.equal('Voice mode needs a voice on this computer. Get one in Settings > AI / LLMs, under Voice.')
    expect(voiceSetupText(['engine'])).to.match(/does not run on this computer/)
    for (const text of [VOICE_SETUP, voiceSetupText(['stt']), voiceSetupText(['tts'])]) expect(text).to.not.match(/detection|VAD|Silero/i)
  })

  it('says plainly when this Mac is too old for voice, in PeerSky\'s own words', function () {
    const message = 'Voice needs macOS 15 or later. Update macOS to use it.'
    expect(voiceSetupText(['engine'], message)).to.equal(message)
    expect(voiceSetupText(['engine'], '')).to.match(/does not run on this computer/)
    // Nothing to download then.
    expect(voiceDownloadPlan({ available: false, reason: 'os-too-old', message, packs: [], recommended: { stt: 'whisper-base', tts: 'supertonic-3' } })).to.equal(null)
  })

  it('offers what is missing right there: the speech to text model for this computer and the default voice, with sizes', function () {
    const MB = 1024 * 1024
    const packs = [
      { id: 'whisper-base', kind: 'stt', name: 'Whisper Base', bytes: 148 * MB, installed: false },
      { id: 'whisper-small', kind: 'stt', name: 'Whisper Small', bytes: 480 * MB, installed: false },
      { id: 'supertonic-3', kind: 'tts', name: 'Supertonic 3', bytes: 265 * MB, installed: false },
      { id: 'silero-vad', kind: 'vad', name: 'Voice detection', bytes: 2 * MB, installed: true }
    ]
    const status = { available: true, packs, recommended: { stt: 'whisper-base', tts: 'supertonic-3', vad: 'silero-vad' } }
    const plan = voiceDownloadPlan(status)
    expect(plan.packs.map((p) => p.id)).to.deep.equal(['whisper-base', 'supertonic-3'])
    expect(plan.label).to.equal('Download voice (413 MB)')
    expect(plan.lines).to.deep.equal(['Speech to text: Whisper Base (148 MB)', 'Voice: Supertonic 3 (265 MB)'])
    // Only what is missing.
    const half = voiceDownloadPlan({ ...status, packs: packs.map((p) => (p.id === 'supertonic-3' ? { ...p, installed: true } : p)) })
    expect(half.packs.map((p) => p.id)).to.deep.equal(['whisper-base'])
    expect(half.label).to.equal('Download voice (148 MB)')
    // Nothing missing, or nothing PeerSky names to get: no button.
    expect(voiceDownloadPlan({ ...status, packs: packs.map((p) => ({ ...p, installed: true })) })).to.equal(null)
    expect(voiceDownloadPlan({ ...status, recommended: {} })).to.equal(null)
    expect(voiceDownloadPlan({ ...status, recommended: { stt: '../../etc', tts: 'supertonic-3' } })).to.equal(null)
    expect(sizeText(1.5 * 1024 ** 3)).to.equal('1.5 GB')
    expect(sizeText(0)).to.equal('')
    // One bar for all of it.
    expect(downloadShare(plan, 0, { received: 74 * MB })).to.be.closeTo(74 / 413, 0.001)
    expect(downloadShare(plan, 148 * MB, { received: 265 * MB })).to.equal(1)
    expect(downloadShare(plan, 148 * MB, null)).to.be.closeTo(148 / 413, 0.001)
    expect(stateText('downloading')).to.equal('Getting voice…')
  })

  it('downloads with progress and Cancel through PeerSky, then starts', function () {
    const src = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/voice-mode.js', import.meta.url), 'utf8')
    expect(src).to.include("get.addEventListener('click', () => download(plan))")
    expect(src).to.include('await v.download(pack.id)')
    expect(src).to.include('if (job.pack) Promise.resolve(v.cancelDownload(job.pack)).catch(() => {})')
    expect(src).to.include("// Everything is here: voice mode starts.\n    parts.setup.hidden = true\n    setState('starting')\n    start()")
    const preload = fs.readFileSync(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    const mine = preload.slice(preload.indexOf('...(isAiChatApp && {'), preload.indexOf('// LLM Memory:'))
    expect(mine).to.include("download: (pack) => ipcRenderer.invoke('voice-download', typeof pack === 'string' ? pack.slice(0, 64) : ''),")
    expect(mine).to.include("cancelDownload: (pack) => ipcRenderer.invoke('voice-download-cancel', typeof pack === 'string' ? pack.slice(0, 64) : ''),")
    expect(mine).to.include("onDownload: (callback) => createEventListener('voice-download-progress', callback)")
    // Removing packs stays in Settings.
    expect(mine).to.not.include('voice-remove')
  })

  it('says what it is doing in plain words', function () {
    expect(stateText('listening')).to.equal('Listening…')
    expect(stateText('thinking')).to.equal('Thinking…')
    expect(stateText('speaking')).to.equal('Speaking…')
    expect(stateText('muted')).to.equal('Microphone off')
  })

  // Every spoken question was answered at full length, so the person
  // waited long before the first word was said. Then, never searched with
  // the globe on, "find a link to buy a notebook" got "I can't find it" in
  // voice mode alone: it is searched as a typed question is, by the globe.
  it('asks for a short spoken answer, searched as the globe is set, links allowed', function () {
    expect(VOICE_MAX_TOKENS).to.equal(256)
    expect(VOICE_ANSWERS).to.include('one to three short sentences of plain speech')
    expect(VOICE_ANSWERS).to.include('No lists, headings, tables or code.')
    expect(VOICE_ANSWERS).to.not.include('link')
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('send: (text) => send(text, { voice: true }),')
    expect(page).to.include('msgEl._voice = voice === true;')
    expect(page).to.include("const spoken = [...chat].reverse().find(m => m.dataset.role === 'user')?._voice === true;")
    expect(page).to.include('const search  = web && searchAvailable() && !fresh && !askFirst && !folder;')
    expect(page).to.include('const fileSearch = fresh && searchAvailable() && !askFirst && !folder;')
    expect(page).to.not.match(/const (?:search|fileSearch)\s*=[^;]*!spoken/)
    expect(page).to.include("SYSTEM_PROMPT + services + (spoken ? '\\n\\n' + VOICE_ANSWERS : '') + site + memory")
    expect(page).to.include('if (spoken) args.maxTokens = VOICE_MAX_TOKENS;')
  })

  // Its [n] were plain text in voice mode: the links were only in the chat.
  it('opens a web answer\'s sources from its [n] in voice mode, as in the chat', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('tap?.end({ answer, aborted: controller.signal.aborted, sources, picture: madePicture(msgEl) });')
    const view = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/voice-mode.js', import.meta.url), 'utf8')
    expect(view).to.include("import { linkCitations } from './web.js'")
    expect(view).to.include('end ({ answer, aborted, sources, picture } = {}) {')
    expect(view).to.include('showSaid(mine.text || answer, false, sources)')
    expect(view).to.include('if (Array.isArray(sources)) linkCitations(drawn, sources, document)')
  })

  // What speech to text wrote for a moment as he began to talk, and what
  // the phone's own whisper.cpp wrote over clips of speech (passes over the
  // first second or two): never what a person said.
  it('knows a slip of speech to text from words, by rule', function () {
    const slips = [
      'XXXXAAAAAAAAACAXAXAXAXAXAXAX',
      'Make an image of the image of the image of the image of the image of the',
      'Draw a picture of a picture of a picture of a picture of a picture of',
      'draw a picture of a cat sleeping in the sun '.repeat(5),
      'no no no no no',
      '画像を生成画像を生成画像を生成画像を生成'
    ]
    for (const text of slips) expect(speechSlip(text), text).to.equal(true)
    // More than anyone says in the time: 25 letters a second and some.
    expect(speechSlip('What is the weather like in Paris today and tomorrow and next week?', 1)).to.equal(true)
    expect(speechSlip('What is the weather like in Paris today and tomorrow and next week?', 4)).to.equal(false)
    const words = [
      'What is the weather like in Paris today?',
      'very very very good',
      'What is one plus one plus one plus one?',
      'What is 1 + 1 + 1 + 1 + 1 + 1?',
      'What is 1000000 times 2?',
      'Donaudampfschifffahrtsgesellschaftskapitän',
      'Mississippi',
      '今天天气怎么样？',
      '是的是的是的',
      'Расскажи мне сказку про дракона.',
      'मुझे एक बिल्ली की तस्वीर बनाओ'
    ]
    for (const text of words) expect(speechSlip(text, 3), text).to.equal(false)
    // Written down in full: words said over and over once, no letter runs.
    expect(withoutSlips('Draw a picture of a cat sleeping in a cat sleeping in a cat sleeping in a cat sleeping in')).to.equal('Draw a picture of a cat sleeping in')
    expect(withoutSlips('Hmmmmm, what is two plus two?')).to.equal('what is two plus two?')
    expect(heardWords(withoutSlips('XXXXAAAAAAAAACAXAXAXAXAXAXAX'))).to.equal('')
    expect(withoutSlips('ありがとうございますありがとうございますありがとうございますありがとうございます')).to.equal('ありがとうございます')
    for (const text of words) expect(withoutSlips(text)).to.equal(text)
  })

  it('sends words, not a cough written down', function () {
    expect(heardWords('  What is the capital of France?  ')).to.equal('What is the capital of France?')
    expect(heardWords('[BLANK_AUDIO]')).to.equal('')
    expect(heardWords('(coughing)')).to.equal('')
    expect(heardWords('.')).to.equal('')
    expect(heardWords('[music] Hello there')).to.equal('Hello there')
  })
})

describe('AI Chat: pictures and audio kept on this computer', function () {
  it('keeps a short record with the chat, never the bytes', function () {
    expect(cleanMedia({ id: 'abc-123', kind: 'image', model: 'SDXS 512', prompt: 'a cat', ms: 1500, width: 512, height: 512, png: [1, 2] })).to.deep.equal({ id: 'abc-123', kind: 'image', model: 'SDXS 512', prompt: 'a cat', ms: 1500, width: 512, height: 512 })
    for (const bad of [null, {}, { id: 'abc-123', kind: 'video' }, { id: '../x', kind: 'image' }, { id: 'ABC', kind: 'audio' }]) expect(cleanMedia(bad)).to.equal(null)
    // A map's tiles are kept the same way, with the chat.
    expect(cleanMedia({ id: 'abc-123', kind: 'map', tiles: [] })).to.deep.equal({ id: 'abc-123', kind: 'map' })
    expect(cleanMedia({ id: 'abc-123', kind: 'audio', seconds: -1 })).to.deep.equal({ id: 'abc-123', kind: 'audio' })
  })

  it('lets the oldest go past its limits, by count and by size', function () {
    const items = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({ id: 'm' + i, at: i, size: 1000 }))
    expect(overLimit(items).sort()).to.deep.equal(['m0', 'm1', 'm2', 'm3', 'm4'])
    expect(overLimit([{ id: 'a', at: 1, size: 60 }, { id: 'b', at: 2, size: 60 }], { maxBytes: 100 })).to.deep.equal(['a'])
    expect(overLimit([])).to.deep.equal([])
  })

  it('names a picture by its model and time, and its file by its words', function () {
    expect(pictureCaption({ model: 'SDXS 512', ms: 1560 })).to.equal('SDXS 512 · 1.6 s')
    expect(seconds(27100)).to.equal('27 s')
    expect(seconds(65000)).to.equal('1 min 5 s')
    expect(fileName({ kind: 'image', prompt: 'a cat / in the "snow"' }, 'png')).to.equal('a cat in the snow.png')
    expect(fileName({ kind: 'audio' }, 'wav')).to.equal('audio.wav')
  })
})
