import { expect } from 'chai'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  applyProgress,
  imageHint,
  picturesLine,
  imageNote,
  imageOptions,
  imageReasonText,
  imageRows,
  isStopped,
  licenseUrl,
  mergeProgress,
  packRows,
  progressPercent,
  progressText,
  sampleVoice,
  sttOptions,
  unsupportedText,
  voiceLabel,
  voiceOptions,
  voiceLine,
  voiceReasonText,
  voiceSummary
} from '../../src/pages/static/js/ai-media-settings.js'
import { imageReasonText as mainImageReason } from '../../src/llm/image/catalog.js'
import { voiceReasonText as mainVoiceReason } from '../../src/llm/voice/catalog.js'

// Settings > AI / LLMs, Pictures and Voice (src/pages/static/js/
// ai-media-settings.js): what the page shows from the main process's
// answers. The page itself is checked in the app.

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8')
const GB = 1024 ** 3

const imageStatus = (patch = {}) => ({
  available: true,
  reason: null,
  engine: { release: 'master-1043-3be2378', present: true, downloads: false },
  selected: 'sdxs-512',
  busy: false,
  models: [
    { id: 'sdxs-512', name: 'SDXS 512', why: 'Tiny and fast.', bytes: 882587118, need: 2 * GB, fits: true, installed: true, downloading: null, license: { name: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/akleine/sdxs-512' } },
    { id: 'flux2-klein-4b', name: 'FLUX.2 klein 4B', why: 'Good pictures.', bytes: 5294 * 1024 * 1024, need: 8 * GB, fits: true, installed: false, downloading: null, license: { name: 'Apache 2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0' } },
    { id: 'z-image-turbo', name: 'Z-Image Turbo', why: 'The best.', bytes: 6700 * 1024 * 1024, need: 10 * GB, fits: false, installed: false, downloading: { received: 5, total: 10 }, license: { name: 'Apache 2.0', url: 'javascript:alert(1)' } }
  ],
  ...patch
})

const voiceStatus = (patch = {}) => ({
  available: true,
  reason: null,
  recommended: { stt: 'whisper-small', tts: 'supertonic-3', vad: 'silero-vad' },
  defaultVoice: 'supertonic-3:F1',
  chosen: { stt: '', voice: '' },
  packs: [
    { id: 'whisper-base', kind: 'stt', name: 'Whisper base', why: 'Fastest.', bytes: 59707625, license: 'MIT', licenseUrl: 'https://github.com/openai/whisper/blob/main/LICENSE', installed: true, downloading: null },
    { id: 'whisper-small', kind: 'stt', name: 'Whisper small', why: 'Balanced.', bytes: 190085487, license: 'MIT', licenseUrl: 'https://github.com/openai/whisper/blob/main/LICENSE', installed: false, downloading: null },
    { id: 'whisper-turbo', kind: 'stt', name: 'Whisper large v3 turbo', why: 'Best.', bytes: 574041195, license: 'MIT', installed: false, downloading: { pack: 'whisper-turbo', received: 1, total: 2 } },
    { id: 'silero-vad', kind: 'vad', name: 'Silero VAD', why: 'Hears you stop.', bytes: 643854, license: 'MIT', installed: false, downloading: null },
    { id: 'supertonic-3', kind: 'tts', name: 'Supertonic 3', why: '31 languages.', bytes: 145296000, license: 'OpenRAIL-M', licenseUrl: 'https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE', languages: new Array(31).fill('xx'), installed: true, downloading: null },
    { id: 'kokoro-en', kind: 'tts', name: 'Kokoro', why: 'English.', bytes: 154728000, license: 'Apache-2.0', licenseUrl: 'https://huggingface.co/hexgrad/Kokoro-82M', languages: ['en'], installed: false, downloading: null }
  ],
  ...patch
})

const voices = [
  { id: 'supertonic-3:F1', name: 'Female 1', pack: 'supertonic-3', languages: ['en'], accent: null, installed: true },
  { id: 'supertonic-3:M2', name: 'Male 2', pack: 'supertonic-3', languages: ['en'], accent: null, installed: true },
  { id: 'kokoro-en:af_heart', name: 'Heart', pack: 'kokoro-en', languages: ['en'], accent: 'us', installed: false },
  { id: 'kokoro-en:bf_emma', name: 'Emma', pack: 'kokoro-en', languages: ['en'], accent: 'gb', installed: false }
]

describe('Settings, Pictures and Voice: why not here', function () {
  it('says plainly why this computer cannot make pictures or use voice', function () {
    expect(imageReasonText('os-too-old')).to.equal('Making pictures needs macOS 26 or later. Update macOS to use it.')
    expect(imageReasonText('no-build')).to.equal('Pictures cannot be made on this kind of computer yet.')
    expect(imageReasonText(null)).to.equal('')
    expect(voiceReasonText('os-too-old')).to.equal('Voice needs macOS 15 or later. Update macOS to use it.')
    expect(voiceReasonText('no-build')).to.match(/not available on this kind of computer/)
    expect(voiceReasonText('not-included')).to.match(/no voice engine/)
    expect(voiceReasonText('anything else')).to.equal('')
  })

  it('asks the person to update macOS, in the words the main process sends AI Chat too', function () {
    // The page's own words are the same ones the status carries.
    for (const reason of ['os-too-old', 'no-build']) expect(imageReasonText(reason)).to.equal(mainImageReason(reason))
    for (const reason of ['os-too-old', 'no-build', 'not-included']) expect(voiceReasonText(reason)).to.equal(mainVoiceReason(reason))
    expect(mainImageReason('os-too-old')).to.equal('Making pictures needs macOS 26 or later. Update macOS to use it.')
    expect(mainVoiceReason('os-too-old')).to.equal('Voice needs macOS 15 or later. Update macOS to use it.')
    expect(unsupportedText({ available: false, reason: 'os-too-old', message: 'From the main process.' }, imageReasonText)).to.equal('From the main process.')
    expect(unsupportedText({ available: false, reason: 'os-too-old' }, voiceReasonText)).to.equal('Voice needs macOS 15 or later. Update macOS to use it.')
    expect(unsupportedText({ available: true, reason: null, message: null }, imageReasonText)).to.equal('')
    expect(unsupportedText(null, imageReasonText)).to.equal('')
    // An error line, not a note, in each open row; the closed row's line turns the error color.
    const html = read('src/pages/settings.html')
    for (const id of ['ai-image-reason', 'ai-voice-reason']) expect(html).to.contain(`<p id="${id}" class="aim-error" role="alert" hidden></p>`)
    expect(read('src/pages/static/js/ai-media-settings.js')).to.contain("classList.toggle('aim-media-problem', !!reason)")
    expect(read('src/pages/theme/settings.css')).to.match(/\.aim-media-line\.aim-media-problem \{\s*color: var\(--settings-danger-color\);/)
  })

  it('opens only https license pages', function () {
    expect(licenseUrl('https://example.com/LICENSE')).to.equal('https://example.com/LICENSE')
    for (const bad of ['javascript:alert(1)', 'http://example.com/', 'file:///etc/passwd', '', null, 'not a url']) expect(licenseUrl(bad), String(bad)).to.equal(null)
  })
})

describe('Settings, Pictures and Voice: downloads', function () {
  it('follows picture and voice downloads from progress to done, and lets a stopped one go', function () {
    let d = applyProgress(new Map(), { id: 'sdxs-512', received: 10, total: 100 })
    expect(d.get('sdxs-512')).to.include({ received: 10, total: 100, state: 'downloading' })
    expect(progressText(d.get('sdxs-512'))).to.equal('10 B of 100 B')
    expect(progressPercent(d.get('sdxs-512'))).to.equal(10)
    d = applyProgress(d, { pack: 'whisper-base', received: 1024 * 1024, total: 60 * 1024 * 1024 })
    expect(progressText(d.get('whisper-base'))).to.equal('1.0 MB of 60 MB')
    d = applyProgress(d, { id: 'sdxs-512', done: true })
    expect(d.has('sdxs-512')).to.equal(false)
    d = applyProgress(d, { pack: 'whisper-base', error: null, stopped: true })
    expect(d.size).to.equal(0)
    d = applyProgress(d, { pack: 'kokoro-en', error: 'The server answered 404' })
    expect(d.get('kokoro-en')).to.include({ state: 'failed', error: 'The server answered 404' })
    expect(progressText(d.get('kokoro-en'))).to.equal('The server answered 404')
    expect(progressText({ received: 0, total: 0, state: 'downloading' })).to.equal('Starting...')
    for (const junk of [null, 'x', {}, { id: 5 }]) expect(applyProgress(d, junk)).to.deep.equal(d)
  })

  it('picks up downloads begun elsewhere, and drops them once the main process is done', function () {
    const status = imageStatus()
    let d = mergeProgress(new Map(), status.models)
    expect(d.get('z-image-turbo')).to.include({ received: 5, total: 10, state: 'downloading' })
    // One the page just stopped is not brought back by an older answer.
    expect(mergeProgress(new Map(), status.models, new Set(['z-image-turbo'])).size).to.equal(0)
    // The page's own download stays until its request ends.
    const own = applyProgress(new Map(), { id: 'flux2-klein-4b', received: 0, total: 9 })
    expect(mergeProgress(own, status.models).has('flux2-klein-4b')).to.equal(true)
    // A later answer without it: it finished or stopped elsewhere.
    const later = status.models.map((m) => ({ ...m, downloading: null, installed: m.id === 'z-image-turbo' }))
    d = mergeProgress(d, later)
    expect(d.has('z-image-turbo')).to.equal(false)
    // Voice packs work the same way.
    expect(mergeProgress(new Map(), voiceStatus().packs).get('whisper-turbo')).to.include({ received: 1, total: 2 })
  })

  it('tells a cancelled download from a failed one', function () {
    expect(isStopped(new Error("Error invoking remote method 'voice-download': VoiceDownloadError: Stopped"))).to.equal(true)
    expect(isStopped(new Error("Error invoking remote method 'ai-image-models-download': Error: Stopped"))).to.equal(true)
    expect(isStopped(new Error('The server answered 500'))).to.equal(false)
  })
})

describe('Settings, Pictures: models', function () {
  it('shows each model with what it is good at, size, memory, fit, license, and what it offers', function () {
    const rows = imageRows(imageStatus(), new Map([['flux2-klein-4b', { received: 1, total: 2, state: 'downloading' }]]))
    expect(rows.map((r) => [r.id, r.state, r.inUse])).to.deep.equal([
      ['sdxs-512', 'installed', true],
      ['flux2-klein-4b', 'downloading', false],
      ['z-image-turbo', 'download', false]
    ])
    expect(rows[0]).to.include({ name: 'SDXS 512', why: 'Tiny and fast.', meta: '842 MB · Needs 2.0 GB of memory', fitText: 'Fits this computer' })
    expect(rows[0].license).to.deep.equal({ name: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/akleine/sdxs-512' })
    expect(rows[2]).to.include({ fit: 'too-big', fitText: 'Needs more memory than this computer has' })
    // A license address that is not https is shown without a link.
    expect(rows[2].license.url).to.equal(null)
  })

  it('offers no download where the engine cannot run, but still lets a model here go', function () {
    const rows = imageRows(imageStatus({ available: false, reason: 'os-too-old' }))
    expect(rows.map((r) => r.state)).to.deep.equal(['installed', 'unavailable', 'unavailable'])
  })

  it('lets AI Chat use Automatic or a model here, and keeps a choice that is gone', function () {
    expect(imageOptions(imageStatus(), '')).to.deep.equal({ options: [{ value: '', label: 'Automatic (SDXS 512)' }, { value: 'sdxs-512', label: 'SDXS 512' }], selected: '' })
    expect(imageOptions(imageStatus(), 'sdxs-512').selected).to.equal('sdxs-512')
    expect(imageOptions(imageStatus(), 'z-image-turbo').options.at(-1)).to.deep.equal({ value: 'z-image-turbo', label: 'Z-Image Turbo, not downloaded' })
    expect(imageOptions(null, '').options).to.deep.equal([{ value: '', label: 'Automatic' }])
  })

  it('says under the select only what is wrong: the closed row names the model', function () {
    expect(imageHint(imageStatus())).to.equal('')
    const none = imageStatus({ selected: null, models: imageStatus().models.map((m) => ({ ...m, installed: false })) })
    expect(imageHint(none)).to.equal('No picture model yet. Download one below.')
    expect(imageHint(imageStatus({ selected: null }))).to.match(/None of the models here fits/)
    expect(imageNote(imageStatus())).to.equal('Pictures are made on this computer. Models download from Hugging Face.')
    expect(imageNote(imageStatus({ engine: { present: false, downloads: true } }))).to.match(/picture engine from GitHub/)
  })
})

describe('Settings, Voice: models and voices', function () {
  it('lists speech to text with Silero VAD after it, and the voice packs with their licenses', function () {
    const stt = packRows(voiceStatus(), ['stt', 'vad'])
    expect(stt.map((r) => [r.id, r.state, r.tag])).to.deep.equal([
      ['whisper-base', 'installed', ''],
      ['whisper-small', 'download', 'Recommended'],
      ['whisper-turbo', 'download', ''],
      ['silero-vad', 'download', '']
    ])
    expect(packRows(voiceStatus({ chosen: { stt: 'whisper-base', voice: '' } }), ['stt'])[0].tag).to.equal('Chosen')
    const tts = packRows(voiceStatus(), ['tts'], new Map([['kokoro-en', { received: 1, total: 2, state: 'downloading' }]]))
    expect(tts.map((r) => [r.id, r.state, r.tag, r.rail])).to.deep.equal([
      ['supertonic-3', 'installed', 'Default', true],
      ['kokoro-en', 'downloading', '', false]
    ])
    expect(tts[0].meta).to.equal('139 MB · 31 languages')
    expect(tts[1].meta).to.equal('148 MB · English')
    expect(tts[0].license).to.deep.equal({ name: 'OpenRAIL-M', url: 'https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE' })
    expect(tts[1].license.name).to.equal('Apache 2.0')
    expect(packRows(voiceStatus({ available: false }), ['stt'])[1].state).to.equal('unavailable')
  })

  it('offers Automatic and the speech to text models here', function () {
    expect(sttOptions(voiceStatus(), '')).to.deep.equal({ options: [{ value: '', label: 'Automatic (Whisper base)' }, { value: 'whisper-base', label: 'Whisper base' }], selected: '' })
    expect(sttOptions(voiceStatus(), 'whisper-turbo').options.at(-1)).to.deep.equal({ value: 'whisper-turbo', label: 'Whisper large v3 turbo, not downloaded' })
  })

  it('offers the voices here by pack, Default first, and keeps a choice that is gone', function () {
    const { first, groups, selected } = voiceOptions(voices, '', 'supertonic-3:F1')
    expect(first).to.deep.equal([{ value: '', label: 'Default (Supertonic 3, Female 1)' }])
    expect(groups).to.deep.equal([{ pack: 'supertonic-3', label: 'Supertonic 3', options: [{ value: 'supertonic-3:F1', label: 'Female 1' }, { value: 'supertonic-3:M2', label: 'Male 2' }] }])
    expect(selected).to.equal('')
    expect(voiceOptions(voices, 'kokoro-en:bf_emma', 'supertonic-3:F1').first.at(-1)).to.deep.equal({ value: 'kokoro-en:bf_emma', label: 'Emma (British), not downloaded' })
    expect(voiceLabel(voices[2])).to.equal('Heart (American)')
    const both = voiceOptions(voices.map((v) => ({ ...v, installed: true })), '', 'supertonic-3:F1')
    expect(both.groups.map((g) => g.label)).to.deep.equal(['Supertonic 3', 'Kokoro, English'])
  })

  it('plays a sample of a voice that is here only', function () {
    expect(sampleVoice(voices, '', 'supertonic-3:F1')).to.equal('supertonic-3:F1')
    expect(sampleVoice(voices, 'supertonic-3:M2', 'supertonic-3:F1')).to.equal('supertonic-3:M2')
    expect(sampleVoice(voices, 'kokoro-en:af_heart', 'supertonic-3:F1')).to.equal(null)
  })

  it('says what voice in AI Chat still needs, never voice detection, which ships with PeerSky', function () {
    // Whisper base and Supertonic here, Silero VAD not downloaded: ready.
    expect(voiceSummary(voiceStatus())).to.equal('Voice is ready in AI Chat.')
    const none = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: false })) })
    expect(voiceSummary(none)).to.equal('For voice in AI Chat, download a speech to text model and a voice.')
    const noVoice = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: p.kind === 'stt' && p.installed })) })
    expect(voiceSummary(noVoice)).to.equal('For voice in AI Chat, download a voice.')
    const all = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: true })) })
    expect(voiceSummary(all)).to.equal('Voice is ready in AI Chat.')
    expect(voiceSummary(voiceStatus({ available: false }))).to.equal('')
  })
})

describe('Settings, Pictures and Voice: the closed rows', function () {
  it('names the picture model in use in one short line, or why there is none', function () {
    expect(picturesLine(imageStatus())).to.equal('SDXS 512 on this computer')
    expect(picturesLine(imageStatus({ available: false, reason: 'os-too-old' }))).to.equal('Needs macOS 26 or later. Update macOS.')
    expect(picturesLine(imageStatus({ available: false, reason: 'no-build' }))).to.equal('Not on this kind of computer')
    expect(picturesLine(imageStatus({ selected: null }))).to.equal('No model that fits this computer')
    const none = imageStatus({ selected: null, models: imageStatus().models.map((m) => ({ ...m, installed: false })) })
    expect(picturesLine(none)).to.equal('No model yet')
    const going = new Map([['flux2-klein-4b', { received: 1, total: 4, state: 'downloading' }]])
    expect(picturesLine(imageStatus(), going)).to.equal('Downloading FLUX.2 klein 4B, 25%')
    expect(picturesLine(null)).to.equal('')
  })

  it('names the speech to text model and voice in use, as Small + Female 4', function () {
    // A Mac with Whisper small and Supertonic 3, and no Silero VAD.
    const mac = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: p.id === 'whisper-small' || p.id === 'supertonic-3' })) })
    const here = [...voices, { id: 'supertonic-3:F4', name: 'Female 4', pack: 'supertonic-3', languages: ['en'], accent: null, installed: true }]
    expect(voiceLine(mac, here, { stt: '', voice: 'supertonic-3:F4' })).to.equal('Small + Female 4')
    expect(voiceLine(mac, here)).to.equal('Small + Female 1')
    // A choice that is not here: what is used instead.
    expect(voiceLine(mac, here, { stt: 'whisper-turbo', voice: 'kokoro-en:af_heart' })).to.equal('Small + Female 1')
    expect(voiceLine(voiceStatus(), here, { stt: 'whisper-base' })).to.equal('Base + Female 1')
    const noStt = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: p.kind === 'tts' && p.installed })) })
    expect(voiceLine(noStt, here)).to.equal('No speech to text model yet')
    const noTts = voiceStatus({ packs: voiceStatus().packs.map((p) => ({ ...p, installed: p.kind === 'stt' && p.installed })) })
    expect(voiceLine(noTts, voices.map((v) => ({ ...v, installed: false })))).to.equal('No voice yet')
    expect(voiceLine(voiceStatus({ available: false, reason: 'os-too-old' }), here)).to.equal('Needs macOS 15 or later. Update macOS.')
    expect(voiceLine(voiceStatus(), here, {}, new Map([['kokoro-en', { received: 1, total: 2, state: 'downloading' }]]))).to.equal('Downloading Kokoro, 50%')
  })
})

describe('Settings, Pictures and Voice: the page', function () {
  const html = read('src/pages/settings.html')
  const script = read('src/pages/static/js/ai-media-settings.js')
  const settingsScript = read('src/pages/static/js/settings.js')
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])

  it('has every element the script looks up, and the hidden fields settings.js saves', function () {
    const used = new Set([...script.matchAll(/(?:\$|setText)\('([^']+)'/g)].map((m) => m[1]))
    expect(used.size).to.be.greaterThan(20)
    for (const id of used) expect(ids, `#${id} is used by ai-media-settings.js`).to.include(id)
    for (const id of ['llm-image-model', 'llm-stt-model', 'llm-voice']) {
      expect(settingsScript, `settings.js saves #${id}`).to.include(`'${id}'`)
      expect(html).to.match(new RegExp(`<input type="hidden" id="${id}"`))
    }
    // Inside the AI settings that show while AI is on.
    const config = html.slice(html.indexOf('<div id="llm-config"'), html.indexOf('<div id="ai-mesh"'))
    for (const id of ['ai-pictures', 'ai-voice']) expect(config).to.contain(`id="${id}"`)
  })

  it('puts them in the model area as two closed rows, keyboard ready, with no section or heading of their own', function () {
    const modelArea = html.slice(html.indexOf('<select id="ai-model-select"'), html.indexOf('<!-- The local API'))
    expect(modelArea).to.contain('<div id="ai-media" class="aim-media-rows">')
    for (const id of ['ai-pictures', 'ai-voice']) {
      // details and summary: Tab reaches the row, Enter and Space open it.
      expect(modelArea).to.match(new RegExp(`<details id="${id}" class="setting-row aim-media-row">\\s*<summary>`))
      expect(modelArea).to.not.match(new RegExp(`<details id="${id}"[^>]*\\sopen`))
    }
    expect(html).to.not.match(/<h1 class="section-title">(Pictures|Voice)<\/h1>/)
    // With Another server they move under its fields.
    const custom = html.slice(html.indexOf('<div id="llm-custom"'), html.indexOf('<div id="llm-custom-setup"'))
    expect(custom).to.contain('<div id="ai-media-custom-slot"></div>')
    // The same arrow as Advanced: the summary's own marker, which the theme
    // colors, not one drawn here or hidden.
    const css = readFileSync(path.join(ROOT, 'src/pages/theme/settings.css'), 'utf8')
    const rules = [...css.matchAll(/([^{}]*aim-media-row[^{}]*)\{([^}]*)\}/g)].map((m) => [m[1].trim(), m[2]])
    expect(rules.length).to.be.greaterThan(0)
    for (const [selector, body] of rules) {
      expect(selector, selector).to.not.match(/::before|::-webkit-details-marker|::marker/)
      expect(body, selector).to.not.match(/list-style|display:\s*flex/)
    }
    expect(read('src/pages/theme/style.css')).to.match(/details summary::marker,\s*details summary::-webkit-details-marker \{\s*color: var\(--browser-theme-primary-highlight\);/)
    // Open or closed is kept for the session only.
    expect(script).to.contain('sessionStorage')
    expect(script).to.not.contain('localStorage')
  })

  it('loads as a module after settings.js', function () {
    const settingsAt = html.indexOf('<script src="peersky://static/js/settings.js" defer></script>')
    const mediaAt = html.indexOf('<script src="peersky://static/js/ai-media-settings.js" type="module"></script>')
    expect(settingsAt).to.be.greaterThan(-1)
    expect(mediaAt).to.be.greaterThan(settingsAt)
  })

  it('puts names and errors in as text only, never alerts, and has no em dashes', function () {
    for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\balert\(/]) expect(script, String(pattern)).to.not.match(pattern)
    const section = html.slice(html.indexOf('<details id="ai-pictures"'), html.indexOf('<div id="ai-media-custom-slot"'))
    for (const text of [script, section]) expect(text).to.not.include('\u2014')
    const words = section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    for (const text of ['Pictures', 'Model for AI Chat', 'Voice', 'Speech to text', 'Play sample', 'the microphone is used only while you use voice in AI Chat']) expect(words, text).to.contain(text)
  })

  it('gives Settings, and no other page, the picture and voice model bridges', function () {
    const preload = read('src/pages/unified-preload.js')
    const block = preload.slice(preload.indexOf('} else if (isSettings) {'), preload.indexOf('} else if (isExtensions) {'))
    expect(block).to.contain('aiImages: {')
    expect(block).to.contain('voice: {')
    const channels = [...block.matchAll(/'((?:voice|ai-image)-[a-z-]+)'/g)].map((m) => m[1]).sort()
    expect(channels).to.deep.equal([
      'ai-image-download', 'ai-image-models-cancel', 'ai-image-models-download', 'ai-image-models-remove', 'ai-image-status',
      'voice-download', 'voice-download-cancel', 'voice-download-progress', 'voice-remove', 'voice-sample', 'voice-status', 'voice-voices'
    ])
  })

  it('links the third-party notices from About, and they name each engine and model license', function () {
    expect(html).to.contain('href="peersky://static/licenses/third-party-notices.html"')
    const notices = read('src/pages/static/licenses/third-party-notices.html')
    // What sherpa-onnx 2.0.1 links, with each one's own copyright line. The
    // one place the OpenFst holder's name may appear: its license asks for it.
    for (const text of ['OpenFst 1.8.5', 'simple-sentencepiece 0.7', 'Copyright 2024 Wei Kang',
      'Copyright (c) 2008-2014, Susumu Yata All rights reserved.', 'BSD 2-Clause License']) expect(notices, text).to.contain(text)
    // OpenFst's own copyright line, matched by its shape: the holder is
    // named on the notices page only, and only once.
    const holder = notices.match(/Apache License 2\.0\. Copyright 2005-2026 (\w+) LLC\./)
    expect(holder).to.not.equal(null)
    expect(notices.split(holder[1])).to.have.length(2)
    expect(notices).to.not.contain('cppjieba')
    for (const text of ['stable-diffusion.cpp', 'ggml', 'whisper.cpp', '@fugood/whisper.node 1.1.3', 'sherpa-onnx 2.0.1', 'ONNX Runtime', 'Eigen',
      'SDXS 512', 'CreativeML Open RAIL++-M', 'FLUX.2 klein 4B', 'Z-Image Turbo', 'Whisper', 'Silero VAD', 'Supertonic 3', 'OpenRAIL-M', 'Kokoro',
      'Apache License', 'Version 2.0, January 2004', 'Mozilla Public License Version 2.0', 'Permission is hereby granted']) {
      expect(notices, text).to.contain(text)
    }
    expect(notices).to.not.include('\u2014')
    // A page of text: nothing in it runs, and it loads nothing from elsewhere.
    expect(notices).to.not.match(/<script|<img|<iframe|<link/i)
    expect(notices).to.contain("default-src 'none'")
  })
})
