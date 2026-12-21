import { expect } from 'chai'
import { readFileSync } from 'fs'
import path from 'path'
import vm from 'vm'
import { fileURLToPath } from 'url'
import { AI_MESH_DEFAULTS as MAIN_DEFAULTS, validateAiMesh } from '../../src/llm/mesh-settings.js'
import { askFirst as sharedAskFirst } from '../../src/pages/static/js/ask-first.js'
import {
  AI_MESH_DEFAULTS,
  askFirst,
  MEMORY_LIMITS,
  NUMBER_FIELDS,
  actionText,
  apiAddress,
  apiProblem,
  apiShownAddress,
  lendNote,
  lendSizes,
  unfinishedRows,
  unfinishedText,
  applyDownload,
  buildAiMesh,
  checkAiMeshValue,
  cleanError,
  createAiMeshSettings,
  describeDevice,
  deviceStatus,
  downloadKey,
  downloadPercent,
  downloadText,
  downloadTitle,
  fitLabel,
  formatBytes,
  formatCount,
  formatLatency,
  isDownloaded,
  isMeshCode,
  meshDevices,
  meshDevicesFor,
  defaultMeshName,
  leftText,
  describeOfflineDevice,
  meshMemoryText,
  meshName,
  meshSummary,
  mergeDownloads,
  modelLabel,
  modelOptions,
  modelPlace,
  normalizeCode,
  parseNumberField,
  planText,
  drawMeshList,
  drawRows,
  foundText,
  listView,
  LIST_LONG,
  rangeText,
  codeProblem,
  quantRows,
  DEVICE_MARKS,
  MARK_HINT,
  describeStranger,
  meshHint,
  publicDevices,
  publicText
} from '../../src/pages/static/js/ai-mesh-settings.js'

// Settings > AI / LLMs: the built-in engine's models, its local API and the
// AI mesh (src/pages/static/js/ai-mesh-settings.js), and the llm fields
// settings.js saves for it. The page itself is checked in a browser; these
// are the parts that decide what it shows and what it saves.

const PAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages')
const read = (file) => readFileSync(path.join(PAGES, file), 'utf8')
const GiB = 1024 ** 3

describe('Settings, AI: what the page saves for the AI mesh', function () {
  it('starts from the same defaults as the main process', function () {
    expect(AI_MESH_DEFAULTS).to.deep.equal(MAIN_DEFAULTS)
    expect(Object.isFrozen(AI_MESH_DEFAULTS)).to.equal(true)
  })

  // The page refuses what settings-manager.js would refuse, and nothing else,
  // so a refusal shows next to the field rather than as a failed save.
  // [field, values to try]
  const SAMPLES = [
    ['enabled', [true, false, 'true', 1, null]],
    ['name', ['', 'Studio', 'Living room PC’s GPU', 'x'.repeat(64), 'x'.repeat(65), 'two\nlines', 'tab\there', 'del\u007f', 42, null]],
    ['share', [true, false, 'false', 0]],
    ['shareStage', [true, 'yes', undefined]],
    ['memoryLimitGB', [0, 4, 128, 4096, -1, 4097, 1.5, '8', NaN, null]],
    ['pluggedInOnly', [true, false, 1]],
    ['publicUse', [false, 'true']],
    ['publicServe', [true, 0]],
    ['publicTopic', ['', 'peersky', 'my.mesh_1 two-3', 'x'.repeat(64), 'x'.repeat(65), 'a/b', '<b>', 'emoji 🙂', 'a\nb', 7]],
    ['mode', ['auto', 'delegate', 'pipeline', 'split', 'Auto', '', null]],
    ['contextLength', [512, 8192, 1048576, 511, 1048577, 8192.5, '8192', Infinity]],
    ['lambda', [0, 1, 2.5, 100, -0.1, 100.1, NaN, Infinity, '1']],
    ['alpha', [0, 0.5, 100, -1, 101, NaN]],
    ['beta', [0, 0.5, 100, -1, 101, Infinity, null]],
    ['maxLatencyMs', [1, 250, 60000, 0, 60001, -5, NaN, '250']],
    ['maxStageLatencyMs', [1, 25, 60000, 0, 60001, Infinity]],
    ['minTrust', [0, 0.5, 1, -0.01, 1.01, NaN, '0']],
    ['api', [true, false, 'on', 1]],
    ['apiPort', [1024, 11435, 65535, 1023, 65536, 0, 11435.5, '11435', -1]]
  ]

  for (const [field, values] of SAMPLES) {
    it(`checks ${field} as settings-manager.js does`, function () {
      for (const value of values) {
        const pageAccepts = checkAiMeshValue(field, value) === null
        expect(pageAccepts, `${field} = ${JSON.stringify(value)}`).to.equal(validateAiMesh({ [field]: value }))
      }
    })
  }

  it('covers every field, and refuses one it does not know', function () {
    expect(SAMPLES.map(([field]) => field).sort()).to.deep.equal(Object.keys(MAIN_DEFAULTS).sort())
    expect(checkAiMeshValue('evil', true)).to.be.a('string')
    expect(checkAiMeshValue('constructor', {})).to.be.a('string')
  })

  it('sends the whole object, with the change, and nothing settings-manager.js would refuse', function () {
    const saved = { ...AI_MESH_DEFAULTS, enabled: true, name: 'Studio' }
    const next = buildAiMesh(saved, { share: false })
    expect(next).to.deep.equal({ ...saved, share: false })
    expect(Object.keys(next)).to.deep.equal(Object.keys(AI_MESH_DEFAULTS))
    expect(validateAiMesh(next)).to.equal(true)
    // A field from somewhere else, or a bad value read back, never goes out.
    const odd = buildAiMesh({ ...saved, evil: 1, contextLength: 'big', __proto__: { polluted: true } }, { apiPort: 11436 })
    expect(odd).to.not.have.property('evil')
    expect(odd.contextLength).to.equal(AI_MESH_DEFAULTS.contextLength)
    expect(odd.apiPort).to.equal(11436)
    expect(validateAiMesh(odd)).to.equal(true)
    expect(buildAiMesh(undefined)).to.deep.equal({ ...AI_MESH_DEFAULTS })
    expect(buildAiMesh(null, { mode: 'pipeline' }).mode).to.equal('pipeline')
  })

  it('reads typed numbers, and says the range when one does not fit', function () {
    expect(parseNumberField('contextLength', ' 16384 ')).to.deep.equal({ value: 16384 })
    expect(parseNumberField('alpha', '0.25')).to.deep.equal({ value: 0.25 })
    expect(parseNumberField('maxLatencyMs', '1e3')).to.deep.equal({ value: 1000 })
    expect(parseNumberField('apiPort', '80').error).to.equal('Use a whole number from 1024 to 65535.')
    expect(parseNumberField('contextLength', '8192.5').error).to.equal('Use a whole number from 512 to 1048576.')
    expect(parseNumberField('minTrust', '2').error).to.equal('Use a number from 0 to 1.')
    expect(parseNumberField('lambda', '').error).to.be.a('string')
    expect(parseNumberField('lambda', 'abc').error).to.be.a('string')
    expect(parseNumberField('name', '1').error).to.be.a('string')
    for (const [key, spec] of Object.entries(NUMBER_FIELDS)) {
      expect(parseNumberField(key, String(spec.min)).value, key).to.equal(spec.min)
      expect(parseNumberField(key, String(spec.max)).value, key).to.equal(spec.max)
    }
  })

  // electronAPI.settings as settings-manager.js answers: get gives the saved
  // object, set checks it and keeps it. Each set takes a moment, as the IPC
  // and the file write do.
  function settingsStore (saved = { ...AI_MESH_DEFAULTS }) {
    const store = { saved, sets: [], failSets: 0, failGets: 0, getDelay: 0, busy: 0, overlapped: false }
    store.get = async (key) => {
      expect(key).to.equal('aiMesh')
      if (store.getDelay) await new Promise((resolve) => setTimeout(resolve, store.getDelay))
      if (store.failGets > 0) {
        store.failGets--
        throw new Error("Error invoking remote method 'settings-get': Error: boom")
      }
      return structuredClone(store.saved)
    }
    store.set = async (key, value) => {
      expect(key).to.equal('aiMesh')
      if (++store.busy > 1) store.overlapped = true
      await new Promise((resolve) => setTimeout(resolve, 5))
      store.busy--
      store.sets.push(structuredClone(value))
      if (store.failSets > 0) {
        store.failSets--
        throw new Error("Error invoking remote method 'settings-set': Error: boom")
      }
      if (!validateAiMesh(value)) throw new Error('Invalid value for aiMesh')
      store.saved = structuredClone(value)
      return { success: true }
    }
    return store
  }

  function meshSettingsOn (store) {
    const shown = []
    const settings = createAiMeshSettings({ get: store.get, set: store.set, onchange: (value) => shown.push(value) })
    return { settings, shown }
  }

  it('reads the saved settings, with defaults for what is missing or bad', async function () {
    const store = settingsStore({ enabled: true, name: 'Studio', contextLength: 'big', evil: 1 })
    const { settings, shown } = meshSettingsOn(store)
    expect(settings.loaded).to.equal(false)
    expect(settings.value).to.deep.equal({ ...AI_MESH_DEFAULTS })
    expect(await settings.load()).to.equal(true)
    expect(settings.loaded).to.equal(true)
    expect(settings.value).to.deep.equal({ ...AI_MESH_DEFAULTS, enabled: true, name: 'Studio' })
    expect(shown.at(-1)).to.equal(settings.value)
  })

  it('shows a change at once and saves the whole object', async function () {
    const store = settingsStore({ ...AI_MESH_DEFAULTS, enabled: true, name: 'Studio' })
    const { settings } = meshSettingsOn(store)
    await settings.load()
    const saving = settings.save({ share: false })
    expect(settings.value.share).to.equal(false)
    await saving
    expect(store.sets).to.deep.equal([{ ...AI_MESH_DEFAULTS, enabled: true, name: 'Studio', share: false }])
    expect(store.saved.share).to.equal(false)
  })

  it('puts a change back when it does not save', async function () {
    const store = settingsStore()
    const { settings, shown } = meshSettingsOn(store)
    await settings.load()
    store.failSets = 1
    const saving = settings.save({ share: false })
    expect(settings.value.share).to.equal(false)
    let failed = null
    await saving.catch((err) => { failed = err })
    expect(failed).to.be.an('error')
    // The switch shows what is saved, not the change that was refused.
    expect(settings.value.share).to.equal(true)
    expect(shown.at(-1).share).to.equal(true)
    expect(store.saved.share).to.equal(true)
  })

  it('saves one change after another, and a failed one leaves the later ones', async function () {
    const store = settingsStore()
    const { settings } = meshSettingsOn(store)
    await settings.load()
    store.failSets = 1
    const results = await Promise.allSettled([
      settings.save({ share: false }),
      settings.save({ name: 'Laptop' }),
      settings.save({ memoryLimitGB: 8 })
    ])
    expect(results.map((r) => r.status)).to.deep.equal(['rejected', 'fulfilled', 'fulfilled'])
    expect(store.overlapped).to.equal(false)
    expect(settings.value).to.include({ share: true, name: 'Laptop', memoryLimitGB: 8 })
    expect(store.saved).to.deep.equal(settings.value)
  })

  it('keeps the latest choice when a field changes again while it saves', async function () {
    const store = settingsStore()
    const { settings, shown } = meshSettingsOn(store)
    await settings.load()
    store.failSets = 1
    const first = settings.save({ memoryLimitGB: 8 })
    const second = settings.save({ memoryLimitGB: 16 })
    await Promise.allSettled([first, second])
    expect(settings.value.memoryLimitGB).to.equal(16)
    expect(store.saved.memoryLimitGB).to.equal(16)
    // Never shown going back to 8 or to the old value on the way.
    expect(shown.map((v) => v.memoryLimitGB)).to.deep.equal([0, 8, 16])
  })

  it('waits for the saved settings before saving a change made before they are read', async function () {
    const store = settingsStore({ ...AI_MESH_DEFAULTS, enabled: true, name: 'Saved Name', minTrust: 0.5 })
    store.getDelay = 20
    const { settings } = meshSettingsOn(store)
    const reading = settings.load()
    const saving = settings.save({ share: false })
    expect(settings.value.share).to.equal(false)
    await Promise.all([reading, saving])
    // On top of what was saved, not of the defaults.
    expect(store.sets).to.deep.equal([{ ...AI_MESH_DEFAULTS, enabled: true, name: 'Saved Name', minTrust: 0.5, share: false }])
    expect(settings.value).to.deep.equal(store.saved)
  })

  it('reads again for a save when the first read failed, and saves nothing it cannot read', async function () {
    const store = settingsStore({ ...AI_MESH_DEFAULTS, name: 'Saved Name' })
    store.failGets = 1
    const errors = []
    const settings = createAiMeshSettings({ get: store.get, set: store.set, onerror: (err) => errors.push(err) })
    expect(await settings.load()).to.equal(false)
    expect(errors).to.have.length(1)
    await settings.save({ share: false })
    expect(store.sets).to.deep.equal([{ ...AI_MESH_DEFAULTS, name: 'Saved Name', share: false }])

    const unread = settingsStore()
    unread.failGets = 2
    const blind = createAiMeshSettings({ get: unread.get, set: unread.set })
    let failed = null
    await blind.save({ enabled: false }).catch((err) => { failed = err })
    expect(failed?.message).to.equal('The AI mesh settings could not be read.')
    expect(unread.sets).to.deep.equal([])
    expect(blind.value.enabled).to.equal(true)
  })

  it('offers the memory limits the main process takes', function () {
    expect([...MEMORY_LIMITS]).to.deep.equal([0, 4, 8, 16, 32, 64, 128])
    for (const gb of MEMORY_LIMITS) expect(validateAiMesh({ memoryLimitGB: gb })).to.equal(true)
    const options = [...read('settings.html').matchAll(/<select id="ai-memory-limit"[^>]*>([\s\S]*?)<\/select>/g)][0][1]
    expect([...options.matchAll(/value="(\d+)"/g)].map((m) => Number(m[1]))).to.deep.equal([...MEMORY_LIMITS])
  })
})

describe('Settings, AI: words and numbers', function () {
  it('writes sizes as the P2P data section does', function () {
    expect(formatBytes(0)).to.equal('0 B')
    expect(formatBytes(undefined)).to.equal('0 B')
    expect(formatBytes(NaN)).to.equal('0 B')
    expect(formatBytes(900)).to.equal('900 B')
    expect(formatBytes(1536)).to.equal('1.5 KB')
    expect(formatBytes(563036064)).to.equal('537 MB')
    expect(formatBytes(1282439264)).to.equal('1.2 GB')
    expect(formatBytes(4590807392)).to.equal('4.3 GB')
    expect(formatBytes(64 * GiB)).to.equal('64 GB')
    // 1023.7 MB would read 1024 MB once rounded.
    expect(formatBytes(1023.7 * 1024 * 1024)).to.equal('1.0 GB')
    expect(formatBytes(2 * 1024 * GiB)).to.equal('2.0 TB')
  })

  it('counts downloads short', function () {
    expect(formatCount(0)).to.equal('0')
    expect(formatCount(undefined)).to.equal('0')
    expect(formatCount(999)).to.equal('999')
    expect(formatCount(1000)).to.equal('1K')
    expect(formatCount(1234)).to.equal('1.2K')
    expect(formatCount(98213)).to.equal('98K')
    expect(formatCount(1234567)).to.equal('1.2M')
    expect(formatCount(3e9)).to.equal('3B')
  })

  it('says how far a device is', function () {
    expect(formatLatency(undefined)).to.equal('')
    expect(formatLatency(null)).to.equal('')
    expect(formatLatency(NaN)).to.equal('')
    expect(formatLatency(-1)).to.equal('')
    expect(formatLatency(0.4)).to.equal('Under 1 ms')
    expect(formatLatency(3.4)).to.equal('3 ms')
    expect(formatLatency(48.6)).to.equal('49 ms')
  })

  it('labels how well a model runs here, green to red', function () {
    expect(fitLabel('good')).to.equal('Runs well here')
    expect(fitLabel('ok')).to.equal('Runs here')
    expect(fitLabel('tight')).to.equal('Tight fit here')
    expect(fitLabel('ram')).to.equal('Runs here, partly in RAM')
    expect(fitLabel('local')).to.equal('Fits this computer')
    expect(fitLabel('mesh')).to.equal('Needs your mesh')
    expect(fitLabel('too-big')).to.equal('Too big')
    const css = read('theme/settings.css')
    for (const [fit, color] of [['good', '#22c55e'], ['ok', '#eab308'], ['tight', '#f97316'], ['ram', '#f97316'], ['mesh', '#f97316'], ['too-big', '#ef4444']]) {
      expect(css, fit).to.match(new RegExp(`\\.aim-fit-${fit}[^{]*\\{\\s*--fit: ${color};`))
    }
    expect(fitLabel(undefined)).to.equal('')
    expect(fitLabel('constructor')).to.equal('')
    expect(fitLabel('__proto__')).to.equal('')
  })

  it('shows what went wrong without Electron\'s wrapping', function () {
    expect(cleanError(new Error("Error invoking remote method 'ai-mesh-join': Error: That is not an AI mesh code"))).to.equal('That is not an AI mesh code')
    expect(cleanError(new Error("Error invoking remote method 'ai-mesh-models-search': TypeError: fetch failed"))).to.equal('fetch failed')
    expect(cleanError(new Error('Not enough disk space'))).to.equal('Not enough disk space')
    expect(cleanError('plain')).to.equal('plain')
    expect(cleanError(null)).to.equal('Something went wrong.')
    // A code with one letter wrong said only "This AI mesh code has a typo".
    expect(cleanError(new Error("Error invoking remote method 'ai-mesh-join': Error: This AI mesh code has a typo"))).to.equal('This AI mesh code has a typo. Copy it again from your other device.')
    expect(cleanError(new Error(''))).to.equal('Something went wrong.')
  })

  it('takes an invite code as the main process does, spaces and all', function () {
    const code = 'aimesh1' + 'kq3ypj8w1sxo6tbf5dzy7nmgrhe4cu9ax3kt8pqs5w6yh1oj2ne'
    expect(isMeshCode(code)).to.equal(true)
    expect(isMeshCode(` ${code.slice(0, 20)}\n${code.slice(20)} `)).to.equal(true)
    expect(normalizeCode(` ${code.slice(0, 20)}\n${code.slice(20)} `)).to.equal(code)
    expect(isMeshCode(code.toUpperCase())).to.equal(true)
    expect(isMeshCode('aimesh1short')).to.equal(false)
    expect(isMeshCode('peersky-identity:' + code)).to.equal(false)
    expect(isMeshCode(code + '!')).to.equal(false)
    expect(isMeshCode(null)).to.equal(false)
    expect(isMeshCode({})).to.equal(false)
  })
})

// Turning AI off said "llm updated successfully!": the setting's own name
// in the code.
describe('Settings: the line that says a setting was saved', function () {
  it('names what was saved in plain words, for every setting saved this way, and never by its key', function () {
    const page = read('static/js/settings.js')
    const saved = new Set([...page.matchAll(/saveSettingToBackend\('([A-Za-z]+)'/g)].map((m) => m[1]))
    expect(saved.has('llm')).to.equal(true)
    const table = page.slice(page.indexOf('const successMessages = {'), page.indexOf("const message = successMessages[key] || 'Settings updated successfully!'"))
    expect(table).to.not.equal('')
    for (const key of saved) expect(table, key).to.match(new RegExp(`\\b${key}: '[A-Z][^']+ updated successfully!'`))
    expect(table).to.include("llm: 'AI settings updated successfully!'")
    expect(page).to.not.include('{key} updated successfully!')
  })
})

// Under 750px the sections were hidden, and under 600px the page kept a
// floor of 600px with its scroll bars hidden, so its right side was cut off.
describe('Settings: a narrow window', function () {
  it('fits a narrow window or a split tab: nothing sticks out sideways, and every section stays in reach', function () {
    const css = read('theme/settings.css')
    // The body of an @media block, by its braces.
    const media = (query) => {
      const at = css.indexOf(`@media (${query}) {`)
      expect(at, query).to.be.above(-1)
      let depth = 0
      for (let i = css.indexOf('{', at); i < css.length; i++) {
        if (css[i] === '{') depth++
        else if (css[i] === '}' && --depth === 0) return { body: css.slice(at, i + 1), end: i + 1 }
      }
      return { body: '', end: -1 }
    }
    // A floor of 600px cut the page off, with the scroll bars hidden.
    expect(css).to.not.match(/min-width: 600px/)
    const narrow = media('max-width: 600px')
    expect(narrow.body).to.match(/\.setting-row \{\s*flex-wrap: wrap;/)
    expect(narrow.body).to.match(/\.setting-control,\s*#llm-config \.setting-control \{\s*margin-left: 0;\s*min-width: 0;\s*max-width: 100%;/)
    expect(narrow.body).to.match(/\.aim-item \{\s*flex-wrap: wrap;/)
    // Last in the file, so it wins over the rules it changes.
    expect(css.slice(narrow.end).trim()).to.equal('')
    // Under 750px the sections were hidden with no other way to them.
    const small = media('max-width: 749px')
    expect(small.body).to.not.match(/\.settings-sidebar \{\s*display: none;/)
    expect(small.body).to.match(/\.sidebar-nav \{\s*flex-direction: row;\s*flex-wrap: wrap;/)
  })
})

describe('Settings, AI: models', function () {
  const local = { id: 'a'.repeat(64), name: 'Qwen3-1.7B-Q4_K_M', alias: 'qwen3-1.7b:q4_k_m', bytes: 1282439264, quant: 'Q4_K_M', local: true, peers: [] }
  const second = { id: 'b'.repeat(64), name: 'gemma-4-E2B-it-Q4_0', alias: 'gemma-4-e2b-it:q4_0', bytes: 2841481184, quant: 'Q4_0', local: true, peers: [] }
  const remote = { id: 'c'.repeat(64), name: 'gemma-4-E4B-it-Q4_0', alias: 'gemma-4-e4b-it:q4_0', bytes: 4590807392, local: false, peers: [{ id: 'p1', name: 'Studio', scope: 'private' }] }

  it('lists Automatic, this computer\'s models, then the ones only other devices have', function () {
    const { options, selected } = modelOptions([remote, local, second], '')
    expect(options).to.deep.equal([
      // Model 'auto': the mesh picks one by the question.
      { value: '', label: 'Automatic (picks a model for each question)' },
      { value: local.id, label: 'Qwen3-1.7B-Q4_K_M (1.2 GB)' },
      { value: second.id, label: 'gemma-4-E2B-it-Q4_0 (2.6 GB)' },
      { value: remote.id, label: 'gemma-4-E4B-it-Q4_0 on Studio' }
    ])
    expect(selected).to.equal('')
    expect(modelOptions([], '').options).to.deep.equal([{ value: '', label: 'Automatic' }])
    expect(modelOptions(undefined).options).to.deep.equal([{ value: '', label: 'Automatic' }])
    // With one model, here or on another device, Automatic is that one.
    expect(modelOptions([remote]).options[0].label).to.equal('Automatic (gemma-4-E4B-it-Q4_0)')
    expect(modelOptions([local]).options[0].label).to.equal('Automatic (Qwen3-1.7B-Q4_K_M)')
    expect(modelOptions([local, remote]).options[0].label).to.equal('Automatic (picks a model for each question)')
  })

  it('selects the chosen model by id or alias, and keeps one that is away', function () {
    expect(modelOptions([local, remote], remote.id).selected).to.equal(remote.id)
    expect(modelOptions([local, remote], 'QWEN3-1.7B:Q4_K_M').selected).to.equal(local.id)
    expect(modelOptions([local, remote], local.name).selected).to.equal(local.id)
    const away = modelOptions([local], remote.id)
    expect(away.selected).to.equal(remote.id)
    expect(away.options.at(-1)).to.deep.equal({ value: remote.id, label: 'Chosen model, not reachable now' })
    // An alias is a name a person can read.
    expect(modelOptions([local], 'mistral-7b:q5_k_m').options.at(-1).label).to.equal('mistral-7b:q5_k_m, not reachable now')
    // With the engine not running nobody knows where it is.
    expect(modelOptions([], remote.id, { known: false }).options.at(-1)).to.deep.equal({ value: remote.id, label: 'Chosen model' })
    // Entries without an id are skipped rather than listed blank.
    expect(modelOptions([{ name: 'x' }, null, local]).options).to.have.length(2)
  })

  it('names where a model is', function () {
    expect(modelPlace([{ name: 'Studio', scope: 'private' }])).to.equal('Studio')
    expect(modelPlace([{ name: 'Studio', scope: 'private' }, { name: 'Laptop', scope: 'private' }, { name: 'Pi', scope: 'private' }])).to.equal('Studio and 2 more')
    expect(modelPlace([{ name: '', scope: 'public' }])).to.equal('the public mesh')
    expect(modelPlace([{ name: 'stranger', scope: 'public' }])).to.equal('the public mesh')
    expect(modelPlace([{ name: '', scope: 'private' }])).to.equal('another device')
    expect(modelPlace(undefined)).to.equal('another device')
  })

  it('names a model on one line, whatever it is called', function () {
    expect(modelLabel(local)).to.equal('Qwen3-1.7B-Q4_K_M')
    expect(modelLabel({ alias: 'mystery:latest' })).to.equal('mystery:latest')
    expect(modelLabel({ id: 'f'.repeat(64) })).to.equal('ffffffffffff')
    expect(modelLabel({ name: 'evil\nname\u0000here' })).to.equal('evil name here')
    expect(modelLabel(null)).to.equal('Model')
  })

  it('says where the chosen model runs, or why it cannot', function () {
    expect(planText(null)).to.equal('')
    expect(planText({ ok: true, route: { mode: 'delegate', local: true } })).to.equal('Runs on this computer')
    expect(planText({ ok: true, route: { mode: 'delegate', local: false, executorName: 'Studio' } })).to.equal('Runs on Studio')
    expect(planText({ ok: true, route: { mode: 'delegate', local: false } })).to.equal('Runs on another device')
    expect(planText({ ok: true, route: { mode: 'delegate', local: false, public: true, executorName: 'Device 3fa2c1' } })).to.equal('Runs on a stranger\'s computer in the public mesh')
    expect(planText({ ok: true, route: { mode: 'pipeline', stages: [{}, {}, {}] } })).to.equal('Runs split across 3 devices')
    expect(planText({ ok: false, reason: 'no-model' })).to.equal('No model yet. Choose Get models to download one.')
    expect(planText({ ok: false, reason: 'unknown-model' })).to.equal('That model is not on this computer or a connected device now.')
    expect(planText({ ok: false, reason: 'no-executor' })).to.equal('No connected device can run that model alone.')
    expect(planText({ ok: false, reason: 'not-enough-memory', need: { total: 40 * GiB } })).to.equal('Your devices do not have the 40 GB this model needs.')
    expect(planText({ ok: false, reason: 'not-enough-memory' })).to.equal('Your devices do not have enough memory for this model.')
    expect(planText({ ok: false, reason: 'something-new' })).to.equal('No device can run it now.')
    // Why nothing can run it, when the mesh can tell.
    expect(planText({ ok: false, reason: 'not-enough-memory', cause: 'stage-latency', bound: 25 })).to.equal('Your devices answer too slowly to split this model: round trips over 25 ms.')
    expect(planText({ ok: false, reason: 'no-executor', cause: 'latency', bound: 250 })).to.equal('The devices that have this model are too far away: round trips over 250 ms.')
    expect(planText({ ok: false, reason: 'not-enough-memory', cause: 'no-lenders' })).to.equal('No other device lends memory to split this model.')
    expect(planText({ ok: false, reason: 'not-enough-memory', cause: 'no-head' })).to.equal('No device that has this model can split it across devices.')
    expect(planText({ ok: false, reason: 'not-enough-memory', cause: 'engine' })).to.equal('The devices that lend memory run another version of the AI engine. Update PeerSky on them.')
    expect(planText({ ok: false, reason: 'not-enough-memory', cause: 'memory', need: { total: 40 * GiB } })).to.equal('Your devices do not have the 40 GB this model needs.')
    // A device of the person's has a model and lends nothing now.
    expect(planText({ ok: false, reason: 'no-model', cause: 'not-lending', idle: [{ name: 'Studio', why: 'battery' }] })).to.equal('Studio has a model but is not lending it now (on battery).')
    expect(planText({ ok: false, reason: 'no-model', cause: 'not-lending', idle: [{ name: 'Studio', why: 'off' }, { name: 'Pi', why: 'off' }] })).to.equal('Studio and Pi have a model but are not lending it now (turned off).')
    // The only ones with a model are set to Never use.
    expect(planText({ ok: false, reason: 'no-model', cause: 'never-used', idle: [{ name: 'Studio' }] })).to.equal('Studio has a model, but you set it to Never use.')
    expect(planText({ ok: false, reason: 'unknown-model', cause: 'never-used', idle: [{ name: 'Studio' }, { name: '<b>Pi</b>\n' }] })).to.equal('Studio and <b>Pi</b> have models, but you set them to Never use.')
  })

  it('says when the model would run from disk, where no device has the memory for it', function () {
    expect(planText({ ok: true, route: { mode: 'delegate', local: true, storage: true } })).to.equal('Runs on this computer from disk: slow')
    expect(planText({ ok: true, route: { mode: 'delegate', local: false, executorName: 'Studio', storage: true } })).to.equal('Runs on Studio from disk: slow')
    expect(planText({ ok: true, route: { mode: 'pipeline', stages: [{}, {}], storage: true } })).to.equal('Runs split across 2 devices from disk: slow')
    // Only a plan that says so.
    expect(planText({ ok: true, route: { mode: 'delegate', local: true, storage: 'yes' } })).to.equal('Runs on this computer')
    // Automatic's plan reads the same: its route also says which model and why.
    const choice = { model: { id: local.id, name: local.name }, tier: 1, level: 1, reasons: ['short request'] }
    expect(planText({ ok: true, route: { mode: 'delegate', local: true, choice } })).to.equal('Runs on this computer')
  })

  it('asks where Automatic would run as chats ask for it, by model \'auto\'', function () {
    const page = read('static/js/ai-mesh-settings.js')
    expect(page).to.match(/api\.plan\(\{ model: \$\('llm-builtin-model'\)\?\.value \|\| 'auto' \}\)/)
  })
})

describe('Settings, AI: the mesh\'s devices', function () {
  it('draws only the device rows again while a mesh is renamed, so its name box keeps what is typed', function () {
    const node = (cls) => {
      const n = { className: cls, children: [], replaced: 0 }
      n.replaceChildren = (...kids) => { n.children = kids; n.replaced++ }
      n.querySelector = (sel) => sel === ':scope > .aim-list' ? n.children.find((c) => c.className === 'aim-list') || null : null
      return n
    }
    const list = node('list')
    list.dataset = {}
    const card = (c) => { const k = node('aim-mesh-card'); k.children = [node('aim-item'), node('aim-list')]; k.title = c.title; return k }
    const device = (d) => ({ row: d })
    const cards = (rtt) => [{ mesh: { id: 'm1' }, title: 'Home', devices: [{ name: 'Studio', rtt }] }]
    expect(drawMeshList(list, cards(4), 'm1', { card, device })).to.equal('all')
    const box = list.children[0]
    // A round trip moved: the same card, with its rows drawn again.
    expect(drawMeshList(list, cards(19), 'm1', { card, device })).to.equal('devices')
    expect(list.children[0]).to.equal(box)
    expect(box.children[1].children).to.deep.equal([{ row: { name: 'Studio', rtt: 19 } }])
    expect(drawMeshList(list, cards(19), 'm1', { card, device })).to.equal('none')
    // A device's menu is open: its row stays under it until it closes.
    expect(drawMeshList(list, cards(25), 'm1', { card, device, hold: true })).to.equal('none')
    expect(box.children[1].children).to.deep.equal([{ row: { name: 'Studio', rtt: 19 } }])
    expect(drawMeshList(list, cards(25), 'm1', { card, device })).to.equal('devices')
    // Saved or cancelled, or a mesh renamed elsewhere: all of it.
    expect(drawMeshList(list, cards(19), null, { card, device })).to.equal('all')
    expect(list.children[0]).to.not.equal(box)
  })

  it('shows a short device list whole, and a long one by pages, found by name or model', function () {
    const device = (i, models = []) => ({ id: String(i), name: `Desk ${String(i).padStart(2, '0')}`, models })
    const few = Array.from({ length: LIST_LONG }, (_, i) => device(i))
    expect(LIST_LONG).to.equal(10)
    expect(listView(few)).to.deep.include({ rows: few, long: false, pages: 1 })
    expect(listView(null)).to.deep.include({ rows: [], long: false })
    const many = Array.from({ length: 34 }, (_, i) => device(i, i % 3 === 0 ? ['Qwen3.5-4B-Q4_K_M'] : ['Llama-3.2-1B']))
    many[5] = { ...many[5], name: 'Café Mac' }
    let view = listView(many)
    expect(view).to.include({ long: true, query: false, total: 34, found: 34, page: 0, pages: 4 })
    expect(view.rows).to.deep.equal(many.slice(0, 10))
    expect(rangeText(view)).to.equal('1 to 10 of 34')
    expect(foundText(view)).to.equal('')
    view = listView(many, { page: 3 })
    expect(view.rows).to.deep.equal(many.slice(30))
    expect(rangeText(view)).to.equal('31 to 34 of 34')
    // Out of range, or not a number: the nearest page.
    expect(listView(many, { page: 99 }).page).to.equal(3)
    expect(listView(many, { page: -2 }).page).to.equal(0)
    expect(listView(many, { page: 'x' }).page).to.equal(0)
    // By a model or a name, in any case and without accents; every word is
    // found in one or the other.
    view = listView(many, { query: 'QWEN' })
    expect(view).to.include({ query: true, found: 12, pages: 2 })
    expect(foundText(view)).to.equal('12 devices match.')
    expect(rangeText(view)).to.equal('1 to 10 of 12')
    expect(listView(many, { query: ' desk  07 ' }).rows).to.deep.equal([many[7]])
    expect(foundText(listView(many, { query: 'desk 07' }))).to.equal('1 device matches.')
    expect(listView(many, { query: 'desk 09 qwen' }).rows).to.deep.equal([many[9]])
    expect(listView(many, { query: 'desk 10 qwen' }).found).to.equal(0)
    expect(listView(many, { query: 'cafe' }).rows).to.deep.equal([many[5]])
    expect(foundText(listView(many, { query: 'nothing here' }))).to.equal('No device has that name or model.')
    expect(rangeText(listView(many, { query: 'nothing here' }))).to.equal('')
    // A short list being searched keeps its box, so it does not go from
    // under the typing; spaces alone are no search.
    expect(listView(few, { query: 'desk 03' })).to.include({ long: true, found: 1 })
    expect(listView(few, { query: '   ' }).long).to.equal(false)
    // Hundreds of devices: one page of them is drawn.
    const lots = Array.from({ length: 800 }, (_, i) => device(i, ['Qwen3.5-4B', 'Llama-3.2-1B']))
    expect(listView(lots).rows).to.have.length(LIST_LONG)
    expect(listView(lots, { query: 'qwen', page: 79 }).rows).to.have.length(LIST_LONG)
  })

  it('draws a long list\'s rows, count and page buttons in place, so the focus stays', function () {
    const node = (cls, kids = []) => {
      const n = { className: cls, children: kids, textContent: '', hidden: false, attrs: {} }
      n.replaceChildren = (...k) => { n.children = k }
      n.setAttribute = (k, v) => { n.attrs[k] = v }
      n.querySelector = (sel) => {
        const path = sel.replace(':scope > ', '').split(' > ').map((c) => c.slice(1))
        let at = n
        for (const cls of path) at = at?.children.find((c) => c.className === cls)
        return at || null
      }
      return n
    }
    const many = Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: `Desk ${i}` }))
    const card = () => node('aim-mesh-card', [node('aim-item'), node('aim-list-tools', [node('aim-input'), node('aim-list-found')]), node('aim-list'), node('aim-pager', [node('btn'), node('aim-pager-range'), node('btn')])])
    const list = node('list')
    list.dataset = {}
    const row = (d) => ({ row: d.id })
    const cards = (view) => [{ mesh: { id: 'm1' }, title: 'Home', devices: many, view }]
    expect(drawMeshList(list, cards(listView(many)), null, { card, device: row })).to.equal('all')
    const box = list.children[0]
    // The next page: the same card, its rows and its buttons set again.
    expect(drawMeshList(list, cards(listView(many, { page: 2 })), null, { card, device: row })).to.equal('devices')
    expect(list.children[0]).to.equal(box)
    const [, tools, rows, pager] = box.children
    expect(rows.children).to.deep.equal(['20', '21', '22', '23', '24'].map((id) => ({ row: id })))
    expect(pager.children[1].textContent).to.equal('21 to 25 of 25')
    expect(pager.children[0].attrs['aria-disabled']).to.equal('false')
    expect(pager.children[2].attrs['aria-disabled']).to.equal('true')
    // Typed in its box: what matches (1, 10 to 19 and 21), on two pages.
    expect(drawMeshList(list, cards(listView(many, { query: 'desk 1' })), null, { card, device: row })).to.equal('devices')
    expect(tools.children[1].textContent).to.equal('12 devices match.')
    expect(pager.hidden).to.equal(false)
    expect(drawMeshList(list, cards(listView(many, { query: 'desk 2' })), null, { card, device: row })).to.equal('devices')
    expect(tools.children[1].textContent).to.equal('7 devices match.')
    expect(pager.hidden).to.equal(true)
    // Short again with nothing typed: the card is drawn as it was before.
    expect(drawMeshList(list, cards(listView(many.slice(0, 3))), null, { card, device: row })).to.equal('all')
    // Short lists are drawn with only their rows.
    const plain = node('aim-mesh-card', [node('aim-list')])
    drawRows(plain, listView(many.slice(0, 2)), row)
    expect(plain.children[0].children).to.deep.equal([{ row: '0' }, { row: '1' }])
  })

  it('wires each mesh\'s list and the public one to the same search and pages', function () {
    const page = read('static/js/ai-mesh-settings.js')
    expect(page).to.match(/\.\.\.listParts\(mesh\.id, view, `the devices of \$\{title\}`, \(d\) => deviceRow\(d\)\)/)
    expect(page).to.include('view: viewOf(mesh.id, devices)')
    expect(page).to.include("drawList(box, 'public', viewOf('public', strangers), 'the strangers\\' devices', 'ai-public-error')")
    expect(page).to.match(/type: 'search',[\s\S]*?'aria-label': `Search \$\{label\}`/)
    expect(page).to.match(/'aria-live': 'polite', text: rangeText\(view\)/)
    const html = read('settings.html')
    expect(html).to.include('<div id="ai-public-list" class="setting-row aim-block aim-public-list" hidden></div>')
  })

  it('says when a code is cut short, and when it is no code at all', function () {
    expect(codeProblem('aimesh1taeqyyzxwxobce1spybfp9pk5k9zcda49dnszz3pco7ndnha775z46e')).to.equal('')
    expect(codeProblem('aimesh1taeqyyzxwx')).to.equal('This AI mesh code is not whole. Copy all of it again from your other device.')
    expect(codeProblem('AIMESH1 abc')).to.equal('This AI mesh code is not whole. Copy all of it again from your other device.')
    expect(codeProblem('hyper://abc')).to.equal('That is not an AI mesh code. It starts with aimesh1.')
  })

  const studio = {
    id: 'p1',
    scope: 'private',
    name: 'Studio',
    lan: true,
    rtt: 3.4,
    memory: { total: 64 * GiB, free: 40 * GiB, budget: 48 * GiB },
    models: [{ id: 'x', name: 'gemma-4-E4B-it-Q4_0' }],
    roles: { delegate: true, stage: true }
  }
  const phone = { id: 'p2', scope: 'private', name: 'Pixel 9', lan: false, rtt: 48.6, memory: { total: 12 * GiB, budget: 0 }, models: [], roles: { delegate: false, stage: false } }
  const stranger = { id: 'p3', scope: 'public', name: '', lan: false, rtt: 120, memory: { total: 8 * GiB }, models: [], roles: { delegate: true } }

  it('says a device is online, and on Wi-Fi when it is on the same network', function () {
    // A computer on a cable is on the local network too, not on Wi-Fi.
    expect(deviceStatus({ lan: true })).to.equal('Online on the local network')
    expect(deviceStatus({ lan: false })).to.equal('Online')
    expect(deviceStatus(undefined)).to.equal('Online')
  })

  it('describes each device by name, memory, lending, models and latency', function () {
    expect(describeDevice(studio)).to.deep.equal({
      name: 'Studio',
      mark: null,
      details: '64 GB · Lends 48 GB · gemma-4-E4B-it-Q4_0',
      parts: [{ text: '64 GB' }, { text: 'Lends 48 GB', lends: true }, { text: 'gemma-4-E4B-it-Q4_0' }],
      models: ['gemma-4-E4B-it-Q4_0'],
      lends: true,
      status: 'Online on the local network',
      latency: '3 ms',
      memory: 64 * GiB,
      shared: 48 * GiB,
      pooled: true
    })
    expect(describeDevice(phone)).to.include({ name: 'Pixel 9', details: '12 GB · Not lending · No models', lends: false, status: 'Online', latency: '49 ms' })
    // The lending part is marked, so the list colors it: green or red.
    expect(describeDevice(phone).parts[1]).to.deep.equal({ text: 'Not lending', lends: false })
    const many = describeDevice({ ...studio, models: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name })) })
    expect(many.details).to.equal('64 GB · Lends 48 GB · a, b, c and 2 more')
    // Whatever another device calls itself stays one line of text.
    expect(describeDevice({ name: 'Evil\n<img src=x>\u0007' }).name).to.equal('Evil <img src=x>')
    expect(describeDevice({})).to.include({ name: 'Unnamed device', details: 'Not lending · No models', latency: '' })
  })

  it('says why a device lends nothing, when it says', function () {
    const iphone = { name: 'iPhone', memory: { total: 8 * GiB }, roles: { delegate: false, stage: false }, models: [] }
    const said = (why) => describeDevice({ ...iphone, why }).parts[1]
    expect(said('battery')).to.deep.equal({ text: 'Not lending: on battery', lends: false })
    expect(said('low-power').text).to.equal('Not lending: Low Power Mode')
    expect(said('hot').text).to.equal('Not lending: too warm')
    expect(said('closed').text).to.equal('Not lending: app not open')
    expect(said('off').text).to.equal('Not lending: turned off')
    expect(said('memory').text).to.equal('Not lending: memory is short')
    // Nothing, or a word it does not know: no reason.
    expect(said(null).text).to.equal('Not lending')
    expect(said('<b>hi</b>').text).to.equal('Not lending')
    expect(said('constructor').text).to.equal('Not lending')
    // A device that lends has no reason to give.
    expect(describeDevice({ ...iphone, roles: { delegate: true }, why: 'battery' }).parts[1].text).to.equal('Lends memory')
    // This computer, from its own status.
    const [self] = meshDevices({ id: 'me', name: 'MacBook', share: { enabled: false, why: 'battery' }, local: { memory: { total: 16 * GiB } } })
    expect(self.details).to.equal('16 GB · Not lending: on battery · No models')
  })

  it('shows the person\'s mark on a device, and offers Prefer, Auto and Never use', function () {
    expect(DEVICE_MARKS.map((m) => [m.value, m.label])).to.deep.equal([['prefer', 'Prefer'], ['normal', 'Auto'], ['never', 'Never use']])
    expect(MARK_HINT).to.equal('Prefer: picked first when it is about as fast as the others. Auto: picked by speed and memory. Never use: nothing from this computer runs on it.')
    expect(describeDevice({ ...studio, mark: 'prefer' })).to.include({ mark: 'prefer', details: '64 GB · Lends 48 GB · gemma-4-E4B-it-Q4_0 · Preferred by you' })
    expect(describeDevice({ ...studio, mark: 'never' }).parts.at(-1)).to.deep.equal({ text: 'Never used', mark: 'never' })
    // A mark it does not know is no mark.
    for (const mark of ['block', '<b>', 'constructor', 1, null]) expect(describeDevice({ ...studio, mark }).mark, String(mark)).to.equal(null)
    // An offline device shows its mark, so it can be changed there too.
    expect(describeOfflineDevice({ id: 'p'.repeat(64), name: 'Pi', mark: 'never' })).to.include({ mark: 'never', details: 'Never used', status: 'Offline' })
    // This computer has none, and no menu.
    const [self, other] = meshDevices({ id: 'me', name: 'MacBook', peers: [{ ...studio, mark: 'prefer' }] })
    expect(self).to.include({ self: true })
    expect(self).to.not.have.property('mark')
    expect(other).to.include({ mark: 'prefer' })
    expect(other).to.not.have.property('self')
  })

  it('says how many devices this computer sees on the public mesh, and how many lend', function () {
    expect(publicText({ seen: 0, lending: 0 })).to.equal('Connected. No public devices found yet.')
    expect(publicText({})).to.equal('Connected. No public devices found yet.')
    expect(publicText({ seen: 1, lending: 1 })).to.equal('This computer sees 1 device on the public mesh now. It lends models.')
    expect(publicText({ seen: 1, lending: 0 })).to.equal('This computer sees 1 device on the public mesh now. It lends no models now.')
    expect(publicText({ seen: 12, lending: 0 })).to.equal('This computer sees 12 devices on the public mesh now. None of them lends models now.')
    expect(publicText({ seen: 12, lending: 1 })).to.equal('This computer sees 12 devices on the public mesh now. 1 of them lends models.')
    expect(publicText({ seen: 12, lending: 3 })).to.equal('This computer sees 12 devices on the public mesh now. 3 of them lend models.')
    // Never more lending than seen, and nothing odd as a number.
    expect(publicText({ seen: 2, lending: 9 })).to.equal('This computer sees 2 devices on the public mesh now. 2 of them lend models.')
    expect(publicText({ seen: '5', lending: NaN })).to.equal('Connected. No public devices found yet.')
  })

  it('lists strangers by the start of their key, with what they lend, their score and the mark', function () {
    const id = '3f9a2c' + 'a'.repeat(58)
    const lender = { id, scope: 'public', name: 'Evil name', rtt: 80, trust: 0.62, models: [{ name: 'Qwen3-8B-Q4_K_M' }], roles: { delegate: true }, mark: 'prefer' }
    expect(describeStranger(lender)).to.deep.equal({
      id,
      name: 'Stranger 3f9a2c',
      mark: 'prefer',
      details: 'Lends models · Qwen3-8B-Q4_K_M · Score 62/100 · Preferred by you',
      parts: [{ text: 'Lends models', lends: true }, { text: 'Qwen3-8B-Q4_K_M' }, { text: 'Score 62/100' }, { text: 'Preferred by you', mark: 'prefer' }],
      models: ['Qwen3-8B-Q4_K_M'],
      lends: true,
      status: 'Online',
      offline: false,
      latency: '80 ms'
    })
    expect(describeStranger({ ...lender, roles: { delegate: false }, mark: null, trust: 2 }).details).to.equal('Lends nothing now · Score 100/100')
    const status = {
      peers: [studio, lender, { ...lender, id: 'nope' }, { ...lender, id: 'b'.repeat(64), mark: null }],
      offline: [{ id: 'c'.repeat(64), name: 'Pi', mark: 'never' }],
      // Marked here: one online, the person's own Pi offline, and one not
      // connected now.
      marks: [{ id, mark: 'prefer' }, { id: 'c'.repeat(64), mark: 'never' }, { id: 'd'.repeat(64), mark: 'never' }, { id: '<x>', mark: 'never' }]
    }
    const list = publicDevices(status)
    expect(list.map((d) => [d.name, d.status, d.details])).to.deep.equal([
      ['Stranger 3f9a2c', 'Online', 'Lends models · Qwen3-8B-Q4_K_M · Score 62/100 · Preferred by you'],
      ['Stranger bbbbbb', 'Online', 'Lends models · Qwen3-8B-Q4_K_M · Score 62/100'],
      ['Stranger dddddd', 'Not connected now', 'Never used']
    ])
    // As many as the SDK can have: 32 connected and 512 marked.
    expect(publicDevices({ peers: Array.from({ length: 600 }, (_, i) => ({ ...lender, id: i.toString(16).padStart(64, '0') })) })).to.have.length(544)
    expect(publicDevices(null)).to.deep.equal([])
  })

  it('lists this computer first, and leaves strangers on the public mesh out', function () {
    const status = {
      id: 'me',
      name: 'MacBook',
      device: 'Akhileshs MacBook Pro',
      local: { memory: { total: 48 * GiB } },
      share: { enabled: true, budget: 36 * GiB },
      models: [{ id: 'm1', name: 'Qwen3-1.7B-Q4_K_M', local: true }, { id: 'm2', name: 'remote', local: false }],
      peers: [studio, phone, stranger]
    }
    const devices = meshDevices(status)
    expect(devices.map((d) => d.name)).to.deep.equal(['MacBook', 'Studio', 'Pixel 9'])
    expect(devices[0]).to.include({ id: 'me', status: 'This computer', latency: '', details: '48 GB · Lends 36 GB · Qwen3-1.7B-Q4_K_M' })
    expect(meshDevices(status, { name: 'Studio Mac' })[0].name).to.equal('Studio Mac')
    expect(meshDevices({ ...status, name: '' })[0].name).to.equal('Akhileshs MacBook Pro')
    expect(meshDevices({})[0].name).to.equal('This computer')
    // What the devices lend is counted, not all their memory: 36 GB here and
    // 48 GB from the Studio. The phone lends nothing.
    expect(meshSummary(devices)).to.equal('3 devices, 84 GB together')
    expect(meshSummary(devices.slice(0, 1))).to.equal('Only this computer so far. Add a device to connect them.')
    expect(meshSummary([])).to.equal('Only this computer so far. Add a device to connect them.')
  })

  // A device of the mesh that cannot be reached now shows as Offline, after
  // the ones online, and brings nothing to what the mesh holds.
  // A renamed device keeps its id: the list has it once, by its new name.
  // The row left with an old name is another id, such as peer-llm in a
  // terminal on the same computer, which takes the computer's name too: it
  // says peer-llm, and an offline one can be removed.
  it('says which devices run peer-llm, and offers Remove on an offline one', function () {
    const mesh = 'm'.repeat(64)
    const status = {
      id: 'me',
      name: 'MacBook Air',
      peers: [{ ...studio, meshes: [mesh] }, { ...studio, id: 'e'.repeat(64), name: 'Pi', app: 'peer-llm-cli', meshes: [mesh] }],
      offline: [{ id: 'f'.repeat(64), name: 'Akhileshs MacBook Air', app: 'peer-llm-cli', meshes: [mesh] }, { id: 'p'.repeat(64), name: 'Phone', app: 'peersky-mobile/1.1.0', meshes: [mesh], mark: 'never' }]
    }
    const devices = meshDevicesFor(status, mesh)
    expect(devices.map((d) => [d.name, d.status, d.details.split(' · ')[0]])).to.deep.equal([
      ['MacBook Air', 'This computer', 'Not lending'],
      ['Studio', deviceStatus(studio), '64 GB'],
      ['Pi', deviceStatus(studio), 'peer-llm'],
      ['Akhileshs MacBook Air', 'Offline', 'peer-llm'],
      ['Phone', 'Offline', 'Never used']
    ])
    expect(devices[2].parts[0]).to.deep.equal({ text: 'peer-llm' })
    expect(devices.map((d) => !!d.forget)).to.deep.equal([false, false, false, true, true])
    expect(describeOfflineDevice({ id: 'g'.repeat(64), name: 'x', app: 'peersky-desktop/1.2.0' }).details).to.equal('')
    expect(describeOfflineDevice({ id: 'g'.repeat(64), name: 'x', app: 'peer-llmish' }).details).to.equal('')
    expect(describeOfflineDevice({ id: 'g'.repeat(64), name: 'x', app: 'peer-llm' }).details).to.equal('peer-llm')
    // The page draws Remove only on such a row, named for screen readers.
    const page = read('static/js/ai-mesh-settings.js')
    expect(page).to.include('d.forget ? forgetButton(d, errorId) : null')
    expect(page).to.match(/'aria-label': `Remove \$\{d\.name\} from this list`/)
    expect(page).to.include('await api.forgetDevice(id)')
  })

  it('lists a device that is not reachable now as Offline', function () {
    const status = {
      id: 'me',
      name: 'MacBook',
      local: { memory: { total: 48 * GiB } },
      share: { enabled: true, budget: 36 * GiB },
      peers: [studio],
      offline: [
        { id: 'p'.repeat(64), name: 'Pixel 9', app: 'peersky-mobile/1.0.0', meshes: ['m'.repeat(64)], seenAt: 1 },
        // Online again already: listed once, as online.
        { id: studio.id, name: 'Studio', meshes: ['m'.repeat(64)] },
        { id: 'q'.repeat(64), name: '<b>\u202eodd</b>', meshes: ['m'.repeat(64)] },
        null,
        { name: 'no id' }
      ]
    }
    const devices = meshDevices(status)
    expect(devices.map((d) => [d.name, d.status])).to.deep.equal([
      ['MacBook', 'This computer'], ['Studio', deviceStatus(studio)], ['Pixel 9', 'Offline'], ['<b>odd</b>', 'Offline']
    ])
    expect(devices[2]).to.include({ offline: true, details: '', latency: '', shared: 0, pooled: false })
    expect(meshSummary(devices)).to.equal('2 devices, 84 GB together')
    expect(meshSummary(meshDevices({ ...status, peers: [] }))).to.equal('Only this computer is online now.')
    expect(describeOfflineDevice({ id: 'x', name: '' }).name).to.equal('Unnamed device')
    // Each can be taken off the list.
    expect(devices.slice(2).map((d) => d.forget)).to.deep.equal([true, true])
    expect(devices.slice(0, 2).map((d) => d.forget)).to.deep.equal([undefined, undefined])
  })

  // Several meshes at once: each lists its own devices, online and offline.
  it('lists each mesh with the devices it shares', function () {
    const home = 'h'.repeat(64)
    const work = 'w'.repeat(64)
    const status = {
      id: 'me',
      name: 'MacBook',
      local: { memory: { total: 48 * GiB } },
      share: { enabled: true, budget: 36 * GiB },
      peers: [{ ...studio, meshes: [home] }, { ...phone, meshes: [home, work] }],
      offline: [{ id: 'l'.repeat(64), name: 'Laptop', meshes: [work] }]
    }
    expect(meshDevicesFor(status, home).map((d) => d.name)).to.deep.equal(['MacBook', 'Studio', 'Pixel 9'])
    expect(meshDevicesFor(status, work).map((d) => [d.name, d.status])).to.deep.equal([['MacBook', 'This computer'], ['Pixel 9', deviceStatus(phone)], ['Laptop', 'Offline']])
    // From an SDK that did not say: every device under each mesh.
    expect(meshDevicesFor({ ...status, peers: [studio] }, work).map((d) => d.name)).to.deep.equal(['MacBook', 'Studio', 'Laptop'])
  })

  it('names a new mesh plainly when no name is typed, and says when one was left', function () {
    expect(defaultMeshName([])).to.equal('Home')
    expect(defaultMeshName([{ name: 'Home' }])).to.equal('Mesh 2')
    expect(defaultMeshName([{ name: 'home' }, { name: 'Mesh 2' }])).to.equal('Mesh 3')
    expect(defaultMeshName(null)).to.equal('Home')
    const now = new Date(2026, 10, 21, 12).getTime()
    expect(leftText(new Date(2026, 10, 20, 9).getTime(), now)).to.equal('Left Nov 20')
    expect(leftText(new Date(2025, 0, 3).getTime(), now)).to.equal('Left Jan 3, 2025')
    expect(leftText(0, now)).to.equal('Left')
  })

  it('offers a name when a mesh is made, rename, Left meshes with Rejoin and Forget', function () {
    const html = readFileSync(new URL('../../src/pages/settings.html', import.meta.url), 'utf8')
    const script = readFileSync(new URL('../../src/pages/static/js/ai-mesh-settings.js', import.meta.url), 'utf8')
    expect(html).to.match(/<input type="text" id="ai-mesh-create-name" class="aim-input aim-name-input" maxlength="40"/)
    // Another mesh can be made or joined while in one.
    expect(html.indexOf('id="ai-mesh-add"')).to.be.above(html.indexOf('id="ai-mesh-joined"'))
    expect(html.slice(html.indexOf('id="ai-mesh-none"'), html.indexOf('id="ai-mesh-joined"'))).to.not.contain('ai-mesh-create')
    expect(html).to.match(/<div id="ai-mesh-left" class="aim-mesh-left" hidden>\s*<p class="aim-field-label">Left meshes<\/p>/)
    expect(script).to.match(/text: 'Rename', onclick: \(\) => startRename\(mesh\)/)
    expect(script).to.match(/text: 'Rejoin', onclick:/)
    expect(script).to.match(/askFirst\(\{ title: `Forget \$\{title\}\?`, text: 'To join it again, you will need a code from one of its devices\.', yes: 'Forget' \}\)/)
    // Leaving no longer needs a code to come back, and says so.
    expect(script).to.match(/askFirst\(\{ title: `Leave \$\{title\}\?`, text: 'This computer disconnects from its devices\. The mesh stays under Left meshes, so you can join it again there without a code\.', yes: 'Leave' \}\)/)
    expect(script).to.not.match(/To join again, you need the code/)
  })

  it('asks in the page\'s own dialog, not the browser\'s, before deleting a model, leaving or forgetting a mesh, or a download that may not run', async function () {
    const html = readFileSync(new URL('../../src/pages/settings.html', import.meta.url), 'utf8')
    const mesh = readFileSync(new URL('../../src/pages/static/js/ai-mesh-settings.js', import.meta.url), 'utf8')
    const media = readFileSync(new URL('../../src/pages/static/js/ai-media-settings.js', import.meta.url), 'utf8')
    // The browser's own box said "peersky://settings says" over OK.
    expect(mesh + media).to.not.match(/\bconfirm\(/)
    expect(html).to.match(/<dialog id="ai-ask" class="aim-dialog" aria-labelledby="ai-ask-title" aria-describedby="ai-ask-text">/)
    expect(html).to.match(/<button type="button" class="btn btn-secondary" id="ai-ask-no">Cancel<\/button>\s*<button type="button" class="btn btn-danger" id="ai-ask-yes"><\/button>/)
    expect(mesh).to.match(/askFirst\(\{ title: `Delete \$\{label\}\?`, text: 'Files PeerSky downloaded are removed\. A file you added yourself stays where it is\.', yes: 'Delete' \}\)/)
    expect(mesh).to.include("askFirst({ title: 'Download it anyway?', text: 'This model is too big for this computer and your mesh, so it may not run.', yes: 'Download anyway', danger: false })")
    expect(media).to.match(/askFirst\(\{ title: `Remove \$\{row\.name\}\?`, text: 'Its files are deleted from this computer\.', yes: 'Remove' \}\)/)
    expect(media).to.match(/askFirst\(\{ title: `Remove \$\{name\}\?`, text: 'Its files are deleted from this computer\.', yes: 'Remove' \}\)/)
    expect(media).to.match(/askFirst\(\{ title: `Download \$\{row\.name\} anyway\?`, text: 'It needs more memory than this computer has, so it may not run\.', yes: 'Download anyway', danger: false \}\)/)

    // The dialog itself, on a page of stand-ins: what it shows is text,
    // Cancel has the focus, and only the button that does it is a yes.
    const focused = []
    const node = (id) => {
      const on = {}
      return {
        id,
        open: false,
        textContent: '',
        className: '',
        on,
        addEventListener (type, fn, options) { (on[type] ||= []).push({ fn, once: options?.once === true }) },
        removeEventListener (type, fn) { on[type] = (on[type] || []).filter((l) => l.fn !== fn) },
        fire (type) { for (const l of [...(on[type] || [])]) { if (l.once) this.removeEventListener(type, l.fn); l.fn() } },
        focus () { focused.push(id) },
        showModal () { this.open = true },
        close () { if (this.open) { this.open = false; this.fire('close') } }
      }
    }
    const els = Object.fromEntries(['ai-ask', 'ai-ask-no', 'ai-ask-yes', 'ai-ask-title', 'ai-ask-text'].map((id) => [id, node(id)]))
    globalThis.document = { getElementById: (id) => els[id] || null }
    try {
      const asked = askFirst({ title: 'Delete <b>Qwen</b>?', text: 'Files PeerSky downloaded are removed.', yes: 'Delete' })
      expect(els['ai-ask'].open).to.equal(true)
      expect(focused).to.deep.equal(['ai-ask-no'])
      expect([els['ai-ask-title'].textContent, els['ai-ask-text'].textContent, els['ai-ask-yes'].textContent, els['ai-ask-yes'].className]).to.deep.equal(['Delete <b>Qwen</b>?', 'Files PeerSky downloaded are removed.', 'Delete', 'btn btn-danger'])
      // Another ask while one is open is a no, and leaves the first as it is.
      expect(await askFirst({ title: 'Leave Home?', yes: 'Leave' })).to.equal(false)
      expect(els['ai-ask-title'].textContent).to.equal('Delete <b>Qwen</b>?')
      els['ai-ask-no'].fire('click')
      expect(await asked).to.equal(false)
      const download = askFirst({ title: 'Download it anyway?', text: 'It may not run.', yes: 'Download anyway', danger: false })
      expect(els['ai-ask-yes'].className).to.equal('btn btn-primary')
      els['ai-ask-yes'].fire('click')
      expect(await download).to.equal(true)
      // Escape closes the dialog: a no.
      const leave = askFirst({ title: 'Leave Home?', yes: 'Leave' })
      expect(els['ai-ask-text'].textContent).to.equal('')
      els['ai-ask'].close()
      expect(await leave).to.equal(false)
      // Nothing is left listening once it closed.
      expect(['ai-ask', 'ai-ask-no', 'ai-ask-yes'].map((id) => Object.values(els[id].on).flat().length)).to.deep.equal([0, 0, 0])
    } finally {
      delete globalThis.document
    }
  })

  // Settings, the extensions page and the P2P apps page asked with the
  // browser's own box ("peersky://settings says" over OK).
  it('asks the same way on Settings, the extensions page and the P2P apps page, with the words their confirm() had', async function () {
    const read = (file) => readFileSync(new URL(`../../src/pages/${file}`, import.meta.url), 'utf8')
    const settings = read('static/js/settings.js')
    const extensions = read('static/js/extensions-page.js')
    const apps = read('static/js/p2p-app-manager.js')
    for (const [name, script] of [['settings.js', settings], ['extensions-page.js', extensions], ['p2p-app-manager.js', apps]]) expect(script, name).to.not.match(/\bconfirm\(/)
    expect(settings).to.include("askFirst({ title: 'Remove custom wallpaper and switch to default?', yes: 'Remove' })")
    expect(settings).to.include("askFirst({ title: 'Clear browser cache?', text: 'This removes website cache, cookies, and temporary storage.', yes: 'Clear' })")
    expect(settings).to.include("askFirst({ title: 'Are you sure you want to reset all settings to defaults?', text: 'This cannot be undone.', yes: 'Reset' })")
    expect(settings).to.include("const title = isAll ? 'Clear everything from these lists?' : 'Clear the entries from the selected time range?'")
    expect(settings).to.include("askFirst({ title, text: 'The P2P data itself stays. This cannot be undone.', yes: 'Clear' })")
    expect(extensions).to.match(/askFirst\(\{ title: `Remove "\$\{disp\}" extension\?`, text: 'This action cannot be undone\.', yes: 'Remove' \}\)/)
    // The two that are not modules load it when they ask; the P2P apps page imports it.
    for (const script of [settings, extensions]) expect(script).to.include("await import('peersky://static/js/ask-first.js')")
    expect(apps).to.include("import { askFirst } from './ask-first.js'")
    expect(apps).to.include("askFirst({ title: 'Are you sure you want to delete this app?', yes: 'Delete' })")
    expect(askFirst).to.equal(sharedAskFirst)
    // Its look: Settings and the extensions page have it through settings.css,
    // the P2P apps page imports it.
    const theme = read('theme/settings.css')
    expect(theme.startsWith("@import url('browser://theme/vars.css');\n@import url('browser://theme/style.css');\n@import url('browser://theme/ask.css');\n")).to.equal(true)
    expect(theme).to.not.include('.aim-dialog {')
    const ask = read('theme/ask.css')
    expect(ask).to.include('.aim-dialog {')
    // On the P2P apps page too, a question with no text has no empty line
    // under it, and the button with the focus has Settings' ring.
    expect(theme).to.match(/\.aim-note:empty,[^{]*\{\s*display: none;/)
    expect(ask).to.include(':where(#ai-ask .aim-note:empty) {\n  display: none;\n}')
    const ring = 'outline: 2px solid var(--browser-theme-secondary-highlight);'
    expect(read('theme/style.css')).to.include(`*:focus {\n  ${ring}\n}`)
    expect(ask).to.include(`:where(#ai-ask .btn:focus) {\n  ${ring}\n}`)
    expect(read('extensions.html')).to.include('@import url("browser://theme/settings.css");')
    expect(read('p2p/index.html')).to.include('@import url("browser://theme/ask.css");')

    // A page with no dialog of its own gets the one settings.html has.
    const byId = new Map()
    const focused = []
    const node = (tag) => {
      const on = {}
      return {
        tag,
        id: '',
        className: '',
        textContent: '',
        open: false,
        children: [],
        attrs: {},
        on,
        setAttribute (name, value) { this.attrs[name] = value },
        append (...kids) { this.children.push(...kids) },
        addEventListener (type, fn, options) { (on[type] ||= []).push({ fn, once: options?.once === true }) },
        removeEventListener (type, fn) { on[type] = (on[type] || []).filter((l) => l.fn !== fn) },
        fire (type) { for (const l of [...(on[type] || [])]) { if (l.once) this.removeEventListener(type, l.fn); l.fn() } },
        focus () { focused.push(this.id) },
        showModal () { this.open = true },
        close () { if (this.open) { this.open = false; this.fire('close') } }
      }
    }
    const index = (n) => { if (n.id) byId.set(n.id, n); n.children.forEach(index) }
    const body = node('body')
    body.append = (...kids) => { body.children.push(...kids); kids.forEach(index) }
    globalThis.document = { getElementById: (id) => byId.get(id) || null, createElement: node, body }
    try {
      const asked = sharedAskFirst({ title: 'Are you sure you want to delete this app?', yes: 'Delete' })
      const dialog = byId.get('ai-ask')
      expect(body.children).to.deep.equal([dialog])
      expect([dialog.tag, dialog.className, dialog.attrs, dialog.open]).to.deep.equal(['dialog', 'aim-dialog', { 'aria-labelledby': 'ai-ask-title', 'aria-describedby': 'ai-ask-text' }, true])
      const [head, main] = dialog.children
      expect([head.className, head.children.map((n) => [n.tag, n.id, n.className])]).to.deep.equal(['aim-dialog-head', [['div', 'ai-ask-title', 'aim-dialog-title']]])
      const [text, buttons] = main.children
      expect([main.className, text.tag, text.id, text.className, buttons.className]).to.deep.equal(['aim-dialog-body', 'p', 'ai-ask-text', 'aim-note', 'aim-dialog-buttons'])
      expect(buttons.children.map((b) => [b.tag, b.type, b.id, b.className])).to.deep.equal([['button', 'button', 'ai-ask-no', 'btn btn-secondary'], ['button', 'button', 'ai-ask-yes', 'btn btn-danger']])
      expect([byId.get('ai-ask-title').textContent, text.textContent, byId.get('ai-ask-no').textContent, byId.get('ai-ask-yes').textContent]).to.deep.equal(['Are you sure you want to delete this app?', '', 'Cancel', 'Delete'])
      expect(focused).to.deep.equal(['ai-ask-no'])
      byId.get('ai-ask-yes').fire('click')
      expect(await asked).to.equal(true)
      // Asked again, the same dialog: Cancel is a no.
      const again = sharedAskFirst({ title: 'Clear browser cache?', text: 'This removes website cache, cookies, and temporary storage.', yes: 'Clear' })
      expect(body.children).to.have.length(1)
      expect(text.textContent).to.equal('This removes website cache, cookies, and temporary storage.')
      byId.get('ai-ask-no').fire('click')
      expect(await again).to.equal(false)
    } finally {
      delete globalThis.document
    }
  })

  it('Paste puts the clipboard\'s code in the box, and only Join joins', function () {
    const script = readFileSync(new URL('../../src/pages/static/js/ai-mesh-settings.js', import.meta.url), 'utf8')
    const paste = script.slice(script.indexOf('async function paste ()'), script.indexOf('async function join ()'))
    expect(paste).to.include("$('ai-join-code').value = code")
    expect(paste).to.include("$('ai-join-go').focus()")
    // A code a web page left on the clipboard never joins a mesh by itself.
    expect(paste).to.not.match(/\bjoin\(/)
    expect(paste).to.not.include('api.join')
    expect(script).to.include("$('ai-join-go').addEventListener('click', join)")
    expect(script).to.include("$('ai-join-paste').addEventListener('click', paste)")
  })

  it('names a mesh that has no name', function () {
    expect(meshName({ name: 'Home' })).to.equal('Home')
    expect(meshName({ name: '' })).to.equal('Your mesh')
    expect(meshName({ name: '' }, 1, 2)).to.equal('Mesh 2')
  })
})

describe('Settings, AI: the local API', function () {
  const settings = { ...AI_MESH_DEFAULTS }

  it('gives apps the address with /v1, on the port Settings has', function () {
    expect(apiAddress(settings)).to.equal('http://127.0.0.1:11435/v1')
    expect(apiAddress({ ...settings, apiPort: 12000 })).to.equal('http://127.0.0.1:12000/v1')
    expect(apiAddress(null)).to.equal('http://127.0.0.1:11435/v1')
    expect(apiAddress({ ...settings, apiPort: 'evil.example:80' })).to.equal('http://127.0.0.1:11435/v1')
    expect(apiAddress({ ...settings, api: false })).to.equal(null)
  })

  it('says when the port is taken', function () {
    expect(apiProblem({ api: { port: 11435, url: null, error: 'port-in-use' } }, settings)).to.equal('Port 11435 is in use. Choose another port.')
    // Windows keeps ranges of ports for itself.
    expect(apiProblem({ api: { port: 11435, url: null, error: 'port-not-allowed' } }, settings)).to.equal('This computer keeps port 11435 for itself. Choose another port.')
    expect(apiProblem({ api: { port: 11435, url: null, error: 'EACCES' } }, settings)).to.equal('The local API did not start: EACCES')
    expect(apiProblem({ api: { port: 11435, url: 'http://127.0.0.1:11435', error: null } }, settings)).to.equal(null)
    expect(apiProblem({ api: { error: 'port-in-use' } }, { ...settings, api: false })).to.equal(null)
    expect(apiProblem(null, settings)).to.equal(null)
    // Just after a new port is chosen, the engine may still answer about the
    // old one.
    expect(apiProblem({ api: { port: 11435, url: null, error: 'port-in-use' } }, { ...settings, apiPort: 11436 })).to.equal(null)
    expect(apiProblem({ api: { url: null, error: 'port-in-use' } }, { ...settings, apiPort: 11436 })).to.equal('Port 11436 is in use. Choose another port.')
  })

  // With 28931 taken, the row showed http://127.0.0.1:28931/v1 and Copy gave
  // apps another program's port.
  it('shows the address the local API runs on, and none while its port is taken', function () {
    const running = { api: { port: 12000, url: 'http://127.0.0.1:12000', error: null } }
    expect(apiShownAddress(running, { ...settings, apiPort: 12000 })).to.equal('http://127.0.0.1:12000/v1')
    // The engine is the one that knows: the port it really listens on.
    expect(apiShownAddress(running, { ...settings, apiPort: 12001 })).to.equal('http://127.0.0.1:12000/v1')
    expect(apiShownAddress({ api: { port: 12001, url: null, error: 'port-in-use' } }, { ...settings, apiPort: 12001 })).to.equal(null)
    // Not running yet: where it will run.
    expect(apiShownAddress({ api: { port: 12000, url: null, error: null } }, { ...settings, apiPort: 12000 })).to.equal('http://127.0.0.1:12000/v1')
    expect(apiShownAddress(null, settings)).to.equal('http://127.0.0.1:11435/v1')
    expect(apiShownAddress({ api: { url: 'http://evil.example:80' } }, settings)).to.equal('http://127.0.0.1:11435/v1')
    expect(apiShownAddress(running, { ...settings, api: false })).to.equal(null)
    // With no address, the row showed an empty box beside Copy.
    expect(read('theme/settings.css')).to.match(/\.aim-address:empty \{\s*display: none;\s*\}/)
  })

  it('shows one message at a time: a port typed wrong hides the one about the port before', function () {
    const page = readFileSync(path.join(PAGES, 'static/js/ai-mesh-settings.js'), 'utf8')
    expect(page).to.include("setText('ai-api-problem', fieldErrors.has('ai-api-port') ? '' : problem || '')")
    expect(page).to.include("if (errorId === 'ai-api-error') renderApi()")
    expect(page).to.include("copyFrom(event.currentTarget, apiShownAddress(state.status, state.aiMesh), 'ai-api-error')")
  })
})

describe('Settings, AI: unfinished downloads', function () {
  const ID = 'c'.repeat(64)
  it('lists the ones cut off, checked, and not one downloading now', function () {
    const cut = { id: ID, repo: 'test-org/Tiny-GGUF', quant: 'Q4_K_M', received: 400, total: 1000, at: 1 }
    expect(unfinishedRows([cut])).to.deep.equal([{ id: ID, repo: 'test-org/Tiny-GGUF', quant: 'Q4_K_M', received: 400, total: 1000 }])
    const downloading = applyDownload(new Map(), { repo: 'test-org/Tiny-GGUF', quant: 'q4_k_m', received: 500, total: 1000 })
    expect(unfinishedRows([cut], downloading)).to.deep.equal([])
    for (const bad of [null, { ...cut, id: '../x' }, { ...cut, repo: '' }, { ...cut, id: 7 }]) expect(unfinishedRows([bad])).to.deep.equal([])
    expect(unfinishedRows('nope')).to.deep.equal([])
    expect(unfinishedRows([{ ...cut, received: 5000 }])[0].received).to.equal(1000)
    expect(unfinishedText({ received: 400 * 1024 * 1024, total: 1000 * 1024 * 1024 })).to.equal('Stopped at 400 MB of 1000 MB.')
    expect(unfinishedText({ received: 0, total: 0 })).to.equal('Stopped before it began.')
  })

  it('offers Resume, which downloads it again from where it stopped, and Delete', function () {
    const page = readFileSync(path.join(PAGES, 'static/js/ai-mesh-settings.js'), 'utf8')
    const html = readFileSync(path.join(PAGES, 'settings.html'), 'utf8')
    expect(html).to.include('<div class="setting-row aim-block" id="ai-unfinished-row" hidden>')
    expect(html).to.include('<div class="aim-subhead">Unfinished downloads</div>')
    const draw = page.slice(page.indexOf('  function renderUnfinished () {'), page.indexOf('  function actionCell ('))
    expect(draw).to.include('startDownload(u.repo, u.quant)')
    expect(draw).to.include('await api.discard(u.id)')
    // Asked when the section shows, and after a download ends either way.
    expect(page).to.include('if (event?.done || event?.error) loadUnfinished()')
    expect(page).to.include('      loadUnfinished()\n      timer = setInterval')
  })
})

describe('Settings, AI: Memory to lend', function () {
  const GB = 1024 ** 3
  // A 32 GB Mac offered 64 and 128 GB.
  it('offers only sizes this computer can lend, and the one saved', function () {
    const mac = (lend) => ({ local: { memory: { total: 32 * GB, lend } } })
    expect(lendSizes(mac(22.96 * GB))).to.deep.equal([4, 8, 16])
    expect(lendSizes(mac(100 * GB))).to.deep.equal([4, 8, 16, 32, 64])
    expect(lendSizes(mac(2 * GB))).to.deep.equal([])
    expect(lendSizes(mac(22.96 * GB), 64)).to.deep.equal([4, 8, 16, 64])
    // Before the engine says: all of them.
    expect(lendSizes(null)).to.deep.equal([4, 8, 16, 32, 64, 128])
    expect(lendSizes({ local: { memory: { lend: 'a lot' } } })).to.deep.equal([4, 8, 16, 32, 64, 128])
  })

  // A new profile said "Lending up to 23 GB" before it was in any mesh.
  it('says it lends only while a device can ask: in a mesh, or serving the public mesh', function () {
    const m = { share: true, pluggedInOnly: false, publicServe: false }
    const status = { share: { enabled: true, budget: 23 * GB }, meshes: [] }
    expect(lendNote(m, status)).to.deep.equal({ text: 'Lends up to 23 GB once you create or join a mesh.', state: '' })
    expect(lendNote(m, { ...status, meshes: [{ id: 'home' }] })).to.deep.equal({ text: 'Lending up to 23 GB.', state: 'on' })
    expect(lendNote({ ...m, publicServe: true }, { ...status, public: { connected: true } })).to.deep.equal({ text: 'Lending up to 23 GB.', state: 'on' })
    expect(lendNote({ ...m, publicServe: true }, { ...status, public: { connected: false } }).state).to.equal('')
    expect(lendNote(m, { ...status, meshes: [null, { id: 7 }] }).state).to.equal('')
    expect(lendNote({ ...m, pluggedInOnly: true }, { ...status, meshes: [{ id: 'home' }], onBattery: true })).to.deep.equal({ text: 'On battery now, so not lending until it is plugged in.', state: 'off' })
    for (const [aiMesh, s] of [[{ ...m, share: false }, status], [m, { ...status, share: { enabled: false, budget: 23 * GB } }], [m, { share: { enabled: true, budget: 0 } }], [m, { share: { enabled: true, budget: 'all' } }], [m, null], [null, status]]) {
      expect(lendNote(aiMesh, s)).to.deep.equal({ text: '', state: '' })
    }
  })
})

describe('Settings, AI: downloads', function () {
  const repo = 'ggml-org/Qwen3-1.7B-GGUF'

  it('keys a download the same whether the store or the request names its quantization', function () {
    expect(downloadKey(repo, 'Q4_K_M')).to.equal(downloadKey(repo, 'q4-k-m'))
    expect(downloadKey(repo, 'Q4_0')).to.not.equal(downloadKey(repo, 'Q8_0'))
    expect(downloadKey(repo, null)).to.equal(downloadKey(repo, ''))
    expect(downloadKey(null, 'Q4_0')).to.equal('import')
  })

  it('follows a download from its first event to done', function () {
    const empty = new Map()
    const started = applyDownload(empty, { repo, quant: 'Q4_0', received: 0, total: 0 })
    expect(empty.size).to.equal(0)
    expect(started.get(downloadKey(repo, 'Q4_0'))).to.include({ state: 'starting', received: 0, total: 0 })
    expect(downloadText(started.get(downloadKey(repo, 'Q4_0')))).to.equal('Starting...')
    const half = applyDownload(started, { repo, quant: 'q4_0', received: 512 * 1024 * 1024, total: GiB, file: 'Qwen3-1.7B-Q4_0.gguf' })
    const entry = half.get(downloadKey(repo, 'Q4_0'))
    expect(half.size).to.equal(1)
    expect(entry).to.include({ state: 'downloading', file: 'Qwen3-1.7B-Q4_0.gguf' })
    expect(downloadPercent(entry)).to.equal(50)
    expect(downloadText(entry)).to.equal('512 MB of 1.0 GB')
    expect(downloadTitle(entry)).to.equal('ggml-org/Qwen3-1.7B-GGUF Q4_0')
    expect(applyDownload(half, { repo, quant: 'Q4_0', done: true, id: 'a'.repeat(64) }).size).to.equal(0)
  })

  it('keeps a failed download with its reason, and lets a cancelled one go', function () {
    const running = applyDownload(new Map(), { repo, quant: 'Q8_0', received: 1, total: 10 })
    const failed = applyDownload(running, { repo, quant: 'Q8_0', error: { message: 'Not enough disk space', code: 'ERR_NO_SPACE' } })
    expect(failed.get(downloadKey(repo, 'Q8_0'))).to.include({ state: 'failed', error: 'Not enough disk space' })
    expect(downloadText(failed.get(downloadKey(repo, 'Q8_0')))).to.equal('Not enough disk space')
    expect(applyDownload(running, { repo, quant: 'Q8_0', error: { message: 'The download was cancelled', code: 'ERR_CANCELLED' } }).size).to.equal(0)
    expect(applyDownload(running, { repo, quant: 'Q8_0', error: { code: 'ERR_ABORTED' } }).size).to.equal(0)
    expect(applyDownload(running, { repo, quant: 'Q8_0', error: {} }).get(downloadKey(repo, 'Q8_0')).error).to.equal('The download failed.')
    expect(applyDownload(running, null)).to.deep.equal(running)
  })

  it('shows a file being added under its own name, checked until it is all read', function () {
    const adding = applyDownload(new Map(), { repo: null, quant: 'Q5_K_M', received: GiB, total: 2 * GiB, file: '/Users/me/Models/Mistral-7B-Q5_K_M.gguf' })
    expect(downloadTitle(adding.get('import'))).to.equal('Mistral-7B-Q5_K_M.gguf')
    expect(downloadText(adding.get('import'))).to.equal('Checking the file · 1.0 GB of 2.0 GB checked')
    expect(downloadText(applyDownload(new Map(), { repo: null, received: 0, total: 0 }).get('import'))).to.equal('Checking the file')
    expect(downloadText({ repo: null, state: 'failed' })).to.equal('The file could not be added.')
    expect(downloadTitle({ repo: null, file: 'C:\\Models\\x.gguf' })).to.equal('x.gguf')
    expect(downloadTitle({ repo: null })).to.equal('A model file')
    expect(downloadPercent({ received: 5, total: 0 })).to.equal(0)
    expect(downloadPercent({ received: 20, total: 10 })).to.equal(100)
    // Adding a file has no done event: the last progress is the end.
    expect(applyDownload(adding, { repo: null, quant: 'Q5_K_M', received: 2 * GiB, total: 2 * GiB }).size).to.equal(0)
    // A download's last bytes are not the end: it is checked and named after.
    const last = applyDownload(new Map(), { repo, quant: 'Q4_0', received: GiB, total: GiB })
    expect(last.get(downloadKey(repo, 'Q4_0'))).to.include({ state: 'downloading' })
    expect(downloadText(last.get(downloadKey(repo, 'Q4_0')))).to.equal('1.0 GB of 1.0 GB')
  })

  it('lists a file being added under Adding, apart from downloads', function () {
    const html = readFileSync(new URL('../../src/pages/settings.html', import.meta.url), 'utf8')
    const script = readFileSync(new URL('../../src/pages/static/js/ai-mesh-settings.js', import.meta.url), 'utf8')
    expect(html).to.match(/<div class="setting-row aim-block" id="ai-downloads-row" hidden>\s*<div class="aim-subhead">Downloading<\/div>/)
    expect(html).to.match(/<div class="setting-row aim-block" id="ai-adding-row" hidden>\s*<div class="aim-subhead">Adding<\/div>\s*<div id="ai-adding" class="aim-list"><\/div>/)
    const render = script.slice(script.indexOf('function renderDownloads ()'), script.indexOf('function renderUnfinished ()'))
    expect(render).to.include("$(entry.repo ? 'ai-downloads' : 'ai-adding').append(node)")
    expect(render).to.include("$('ai-downloads-row').hidden = !entries.some((entry) => entry.repo)")
    expect(render).to.include("$('ai-adding-row').hidden = !entries.some((entry) => !entry.repo)")
  })

  it('picks up downloads the engine has that the page has not heard of', function () {
    const mine = applyDownload(new Map(), { repo, quant: 'Q4_0', received: 700, total: 1000 })
    const listed = [
      // Older than the page's own count: the page's stays.
      { repo, quant: 'Q4_0', received: 500, total: 1000, file: 'a.gguf', files: [] },
      { repo: 'unsloth/gemma-4-E4B-it-GGUF', quant: 'UD-Q4_K_XL', received: 10, total: 100, file: 'b.gguf', files: [] },
      { repo: 'ggml-org/gemma-4-E2B-it-GGUF', quant: 'Q8_0', received: 1, total: 2 },
      { repo: null, quant: 'Q4_0', received: 1, total: 2 },
      null
    ]
    const merged = mergeDownloads(mine, listed, new Set([downloadKey('ggml-org/gemma-4-E2B-it-GGUF', 'Q8_0')]))
    expect([...merged.keys()]).to.deep.equal([downloadKey(repo, 'Q4_0'), downloadKey('unsloth/gemma-4-E4B-it-GGUF', 'ud-q4-k-xl')])
    expect(merged.get(downloadKey(repo, 'Q4_0')).received).to.equal(700)
    expect(merged.get(downloadKey('unsloth/gemma-4-E4B-it-GGUF', 'UD-Q4_K_XL'))).to.include({ state: 'downloading', received: 10, total: 100, file: 'b.gguf' })
    expect(mine.size).to.equal(1)
    expect(mergeDownloads(mine, undefined).size).to.equal(1)
  })

  it('offers each quantization to download, or says why not', function () {
    const files = {
      quants: [
        { quant: 'Q4_0', name: 'Qwen3-1.7B-Q4_0', bytes: 1054867456, shards: 1, complete: true, fit: 'local' },
        { quant: 'Q4_K_M', name: 'Qwen3-1.7B-Q4_K_M', bytes: 1282439264, shards: 1, complete: true, fit: 'local' },
        { quant: 'Q8_0', name: 'Qwen3-1.7B-Q8_0', bytes: 1834426016, shards: 1, complete: true, fit: 'mesh' },
        { quant: 'F32', name: 'Qwen3-1.7B-F32', bytes: 180 * GiB, shards: 4, complete: true, fit: 'too-big' },
        { quant: 'Q2_K', name: 'Qwen3-1.7B-Q2_K', bytes: 1, shards: 2, complete: false, fit: 'local' },
        { quant: null, name: 'Qwen3-1.7B-custom', bytes: 2, shards: 1, complete: true, fit: 'local' }
      ]
    }
    const downloads = applyDownload(new Map(), { repo, quant: 'q8_0', received: 1, total: 2 })
    const rows = quantRows(repo, files, { localNames: new Set(['Qwen3-1.7B-Q4_K_M']), downloads })
    expect(rows.map((r) => [r.label, r.action])).to.deep.equal([
      ['Q4_0', 'download'],
      ['Q4_K_M', 'downloaded'],
      ['Q8_0', 'downloading'],
      ['F32', 'download'],
      ['Q2_K', 'missing'],
      // Without a quantization name the store cannot pick it among others.
      ['Qwen3-1.7B-custom', 'unavailable']
    ])
    expect(rows[0]).to.include({ quant: 'Q4_0', size: '1006 MB', fit: 'local', fitText: 'Fits this computer', parts: 1 })
    expect(rows[2]).to.include({ fitText: 'Needs your mesh' })
    expect(rows[3]).to.include({ fit: 'too-big', fitText: 'Too big', parts: 4, sizeText: '180 GB in 4 parts' })
    expect(rows[0]).to.include({ projector: 0, sizeText: '1006 MB' })
    // A repo with a file that reads pictures: it comes along, so it shows.
    const seeing = quantRows(repo, { ...files, projector: { bytes: 900 * 1024 * 1024 } })
    expect(seeing[0]).to.include({ projector: 900 * 1024 * 1024, sizeText: '1006 MB + 900 MB to read pictures' })
    expect(seeing[3].sizeText).to.equal('180 GB in 4 parts + 900 MB to read pictures')
    for (const bytes of [-1, 'x', 1.5, null]) expect(quantRows(repo, { ...files, projector: { bytes } })[0].projector).to.equal(0)
    // A repo's only model needs no quantization name.
    expect(quantRows(repo, { quants: [files.quants[5]] })[0].action).to.equal('download')
    // A failed download can be tried again.
    const failed = applyDownload(downloads, { repo, quant: 'Q8_0', error: { message: 'no', code: 'ERR_NETWORK' } })
    expect(quantRows(repo, files, { downloads: failed })[2].action).to.equal('download')
    expect(quantRows(repo, null)).to.deep.equal([])
    expect(quantRows(repo, { quants: [{ quant: 'Q4_0', fit: 'constructor' }] })[0]).to.include({ fit: null, fitText: '' })
    expect(actionText('downloaded')).to.equal('Downloaded')
    expect(actionText('missing')).to.equal('Missing parts')
    expect(actionText('download')).to.equal('')
  })

  it('knows a model is here by its first file\'s checksum, whatever repo it came from', function () {
    const sha = 'd2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5'
    const here = { localIds: new Set([sha]), localNames: new Set(['Qwen3-1.7B-Q4_K_M']) }
    // As modelFiles lists a quantization, and as recommended lists a starter.
    expect(isDownloaded({ name: 'Qwen3-1.7B-Q4_K_M', files: [{ path: 'Qwen3-1.7B-Q4_K_M.gguf', sha256: sha }] }, here)).to.equal(true)
    expect(isDownloaded({ name: 'Qwen3 1.7B', sha256: sha.toUpperCase() }, here)).to.equal(true)
    // The same file name from another repo is another file.
    expect(isDownloaded({ name: 'Qwen3-1.7B-Q4_K_M', files: [{ sha256: 'e'.repeat(64) }] }, here)).to.equal(false)
    // A file kept outside LFS has no checksum listed: its name decides.
    expect(isDownloaded({ name: 'Qwen3-1.7B-Q4_K_M', files: [{ sha256: null }] }, here)).to.equal(true)
    expect(isDownloaded({ name: 'other', files: [] }, here)).to.equal(false)
    expect(isDownloaded(null, here)).to.equal(false)
    const rows = quantRows(repo, { quants: [{ quant: 'Q4_K_M', name: 'x', bytes: 1, complete: true, files: [{ sha256: sha }] }] }, here)
    expect(rows[0].action).to.equal('downloaded')
  })
})

describe('Settings, AI: the page', function () {
  const html = read('settings.html')
  const script = read('static/js/ai-mesh-settings.js')
  const settingsScript = read('static/js/settings.js')
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  const llmSection = html.slice(html.indexOf('<div id="llm-section"'), html.indexOf('<!-- Extensions Section -->'))

  it('has every element the scripts look up, each id once', function () {
    const used = new Set([...script.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))
    expect(used.size).to.be.greaterThan(40)
    for (const id of used) expect(ids, `#${id} is used by ai-mesh-settings.js`).to.include(id)
    for (const id of ['llm-provider', 'llm-provider-builtin', 'llm-provider-custom', 'llm-provider-hint', 'llm-builtin', 'llm-custom', 'llm-custom-setup', 'llm-builtin-model']) {
      expect(settingsScript, `settings.js uses #${id}`).to.include(`'${id}'`)
      expect(ids, `#${id} is used by settings.js`).to.include(id)
    }
    const seen = new Set()
    for (const id of ids) {
      expect(seen.has(id), `#${id} is on the page twice`).to.equal(false)
      seen.add(id)
    }
  })

  it('loads the AI script as a module after settings.js, whose toast and fields it uses', function () {
    const settingsAt = html.indexOf('<script src="peersky://static/js/settings.js" defer></script>')
    const meshAt = html.indexOf('<script src="peersky://static/js/ai-mesh-settings.js" type="module"></script>')
    expect(settingsAt).to.be.greaterThan(-1)
    expect(meshAt).to.be.greaterThan(settingsAt)
  })

  it('puts names, codes and errors in as text only, and never alerts', function () {
    for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\balert\(/, /\.html\(/]) {
      expect(script, String(pattern)).to.not.match(pattern)
    }
  })

  it('keeps the old fields, with the words the page promises', function () {
    for (const id of ['llm-enabled', 'llm-config', 'ollama-url', 'api-key', 'ollama-model', 'model-capability', 'llm-memory-enabled', 'llm-setup-section']) {
      expect(llmSection, id).to.contain(`id="${id}"`)
    }
    const words = llmSection.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    for (const text of [
      'Enable AI', 'Built in', 'Another server', 'Get models', 'Use a .gguf file',
      'Enable LLM Memory', 'Lets other apps on this computer use your models.',
      'Connect this computer with your other devices', 'Create a mesh', 'Join a mesh',
      'Lend this computer', 'Memory to lend', 'Only when plugged in', 'Device name',
      "Requests you send to the public mesh are read by strangers' computers.",
      "Use public devices when mine can't", 'Run requests for others',
      'Run mode', 'One device', 'Split across devices', 'Context length', 'Max latency', 'Max split latency', 'Min trust', 'Public mesh name'
    ]) expect(words, text).to.contain(text)
    const dialog = html.slice(html.indexOf('<dialog id="ai-invite"'), html.indexOf('</dialog>', html.indexOf('<dialog id="ai-invite"')))
    expect(dialog).to.contain('Anyone with this code can join your mesh. Share it only with your own devices.')
    expect(dialog).to.contain('id="ai-invite-qr"')
    expect(dialog).to.not.match(/aimesh1[a-z0-9]/i)
  })

  it('keeps a click on the QR from leaving the page, as on Link Device', function () {
    const css = read('theme/settings.css')
    expect(css).to.match(/\.aim-qr qr-code \{[^}]*pointer-events: none;/)
  })

  it('says under the mesh\'s switch that it works on one Wi-Fi with no internet, and over the internet anywhere', function () {
    const what = 'Your devices run models for each other, connected directly.'
    // Two that cannot meet go through a computer of the person's own
    // (peer-llm's relay), which this computer can be.
    const how = 'Two that can\'t reach each other connect through one of your computers, such as this one.'
    const where = 'On the same Wi-Fi the mesh works with no internet, and over the internet your devices find each other anywhere in the world.'
    expect(meshHint(false)).to.equal(`${what} ${how} ${where} Prompts go only to the devices in your mesh.`)
    expect(meshHint(true)).to.equal(`${what} ${how} ${where} With the public mesh in use, prompts can also go to strangers' computers.`)
    // Anything but off says strangers may read prompts, never the other way.
    for (const on of [true, 1, 'true']) expect(meshHint(on)).to.contain('strangers')
    expect(meshHint()).to.equal(meshHint(false))
    // The page says the same before its script runs, and the script draws it.
    const hint = html.match(/<div class="aim-hint" id="ai-mesh-hint">([^<]*)<\/div>/)
    expect(hint?.[1]).to.equal(meshHint(false))
    expect(script).to.include("setText('ai-mesh-hint', meshHint(m.publicUse))")
  })

  it('names no em dashes', function () {
    expect(llmSection).to.not.include('\u2014')
    expect(script).to.not.include('\u2014')
  })
})

// settings.js is a page script: here it runs with just enough of a page for
// its LLM functions, as test/p2p/p2p-storage.test.js runs its top level.
describe('Settings, AI: the llm settings settings.js saves', function () {
  class FakeElement extends EventTarget {
    constructor (id) {
      super()
      this.id = id
      this.value = ''
      this.checked = false
      this.hidden = false
      this.textContent = ''
      this.type = 'text'
      this.tabIndex = 0
      this.style = {}
      this.attributes = {}
    }

    setAttribute (name, value) { this.attributes[name] = String(value) }
    getAttribute (name) { return this.attributes[name] ?? null }
    click () { this.dispatchEvent(new Event('click')) }
    focus () {}
    blur () {}
    remove () {}
    closest () { return null }
    appendChild () {}
  }

  const LLM_IDS = [
    'llm-enabled', 'llm-config', 'ollama-url', 'api-key', 'ollama-model', 'model-capability', 'toggle-api-key-visibility',
    'llm-memory-enabled', 'llm-memory-row', 'llm-mesh-memory-row', 'llm-mesh-memory', 'llm-provider', 'llm-provider-builtin', 'llm-provider-custom', 'llm-provider-hint',
    'llm-builtin', 'llm-custom', 'llm-custom-setup', 'llm-builtin-model',
    'llm-image-model', 'llm-stt-model', 'llm-voice',
    'llm-memory-clear-row', 'llm-memory-clear', 'llm-memory-clear-confirm', 'llm-memory-clear-hint', 'llm-memory-clear-no', 'llm-memory-clear-yes'
  ]

  function loadPage ({ saved = { provider: 'builtin', model: 'qwen2.5-coder:3b' } } = {}) {
    const elements = new Map(LLM_IDS.map((id) => [id, new FakeElement(id)]))
    const document = new EventTarget()
    document.getElementById = (id) => elements.get(id) || null
    document.querySelector = () => null
    document.querySelectorAll = () => []
    document.createElement = (tag) => new FakeElement(tag)
    document.body = new FakeElement('body')
    document.documentElement = new FakeElement('html')
    const calls = []
    const loaded = []
    const savedEvents = []
    document.addEventListener('llm-settings-loaded', (event) => loaded.push(event.detail))
    document.addEventListener('llm-settings-saved', (event) => savedEvents.push(event.detail))
    const api = {
      settings: {
        get: async (key) => (key === 'llm' ? saved : undefined),
        getAll: async () => ({ llm: saved }),
        set: async (key, value) => { calls.push(['set', key, value]); return { success: true } }
      }
    }
    const window = {
      electronAPI: {
        on () {},
        settings: api.settings,
        llm: { updateSettings: async (value) => { calls.push(['updateSettings', value]); return { success: true } } }
      },
      _llmBridge: { modelInfo: async () => { calls.push(['modelInfo']); return { model: 'qwen2.5-coder:3b', vision: false } } },
      addEventListener () {}
    }
    const errors = []
    const quiet = { log () {}, info () {}, warn () {}, error: (...args) => errors.push(args) }
    const context = { console: quiet, window, document, Event, CustomEvent, setTimeout: () => 0, clearTimeout () {}, __api: api }
    vm.createContext(context)
    vm.runInContext(read('static/js/settings.js'), context)
    vm.runInContext('settingsAPI = __api', context)
    return { context, elements, calls, loaded, savedEvents, errors }
  }

  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)) }
  const savedLlm = (calls) => calls.filter(([kind, key]) => kind === 'set' && key === 'llm').map(([, , value]) => value)

  it('shows the built-in engine, with its model, when the saved llm says builtin', function () {
    const { context, elements, loaded } = loadPage()
    context.populateFormFields({ llm: { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: 'qwen3-1.7b:q4_k_m', memoryEnabled: true } })
    expect(elements.get('llm-provider').value).to.equal('builtin')
    expect(elements.get('llm-builtin-model').value).to.equal('qwen3-1.7b:q4_k_m')
    expect(elements.get('llm-builtin').hidden).to.equal(false)
    expect(elements.get('llm-custom').hidden).to.equal(true)
    expect(elements.get('llm-custom-setup').hidden).to.equal(true)
    expect(elements.get('llm-provider-builtin').getAttribute('aria-checked')).to.equal('true')
    expect(elements.get('llm-provider-custom').getAttribute('aria-checked')).to.equal('false')
    expect(loaded).to.deep.equal([{ enabled: true, provider: 'builtin', builtinModel: 'qwen3-1.7b:q4_k_m' }])
  })

  it('shows the other server for an llm saved before the built-in engine', function () {
    const { context, elements, loaded } = loadPage()
    context.populateFormFields({ llm: { enabled: true, baseURL: 'https://openrouter.ai/api/v1/', apiKey: 'sk-or-1', model: 'x/y' } })
    expect(elements.get('llm-provider').value).to.equal('custom')
    expect(elements.get('llm-builtin').hidden).to.equal(true)
    expect(elements.get('llm-custom').hidden).to.equal(false)
    expect(elements.get('llm-custom-setup').hidden).to.equal(false)
    expect(loaded[0]).to.deep.equal({ enabled: true, provider: 'custom', builtinModel: '' })
  })

  it('saves the engine and the built-in model with the other fields', async function () {
    const { context, elements, calls, savedEvents, errors } = loadPage()
    // In the page's order: handlers first, then the settings.
    context.initializeLLMSettings()
    context.populateFormFields({ llm: { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: true } })
    await settle()
    // Opening Settings on the built-in engine does not ask it anything:
    // the model question would start it.
    expect(calls.filter(([kind]) => kind === 'modelInfo')).to.have.length(0)
    expect(savedLlm(calls)).to.have.length(0)

    // ai-mesh-settings.js picks a model through the hidden field.
    elements.get('llm-builtin-model').value = 'c'.repeat(64)
    elements.get('llm-builtin-model').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls).at(-1)).to.deep.equal({
      enabled: true,
      provider: 'builtin',
      baseURL: 'http://127.0.0.1:11434/',
      apiKey: 'ollama',
      model: 'qwen2.5-coder:3b',
      builtinModel: 'c'.repeat(64),
      memoryEnabled: true,
      meshMemory: false,
      imageModel: '',
      sttModel: '',
      voice: ''
    })
    expect(calls.find(([kind]) => kind === 'updateSettings')[1]).to.include({ provider: 'builtin', builtinModel: 'c'.repeat(64) })
    // ai-mesh-settings.js asks the engine again once they are saved.
    expect(savedEvents).to.deep.equal([{ enabled: true, provider: 'builtin' }])

    // Another server: the same fields, the model kept for coming back.
    elements.get('llm-provider-custom').click()
    await settle()
    expect(elements.get('llm-custom').hidden).to.equal(false)
    expect(elements.get('llm-builtin').hidden).to.equal(true)
    expect(savedLlm(calls).at(-1)).to.include({ provider: 'custom', builtinModel: 'c'.repeat(64), model: 'qwen2.5-coder:3b' })
    // Its model now says what it takes, as before.
    expect(calls.filter(([kind]) => kind === 'modelInfo')).to.have.length(1)
    expect(elements.get('model-capability').textContent).to.equal('Input: text')

    // Clicking the engine already chosen saves nothing.
    const before = savedLlm(calls).length
    elements.get('llm-provider-custom').click()
    await settle()
    expect(savedLlm(calls)).to.have.length(before)
    expect(errors).to.deep.equal([])
  })

  it('Share memory with my meshes shows only with AI and memory on, is off by default, and goes off with memory', async function () {
    const { context, elements, calls, errors } = loadPage()
    context.initializeLLMSettings()
    const base = { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '' }
    const row = elements.get('llm-mesh-memory-row')
    const share = elements.get('llm-mesh-memory')
    const memory = elements.get('llm-memory-enabled')
    context.populateFormFields({ llm: { ...base, memoryEnabled: true } })
    expect(row.hidden).to.equal(false)
    expect(share.checked).to.equal(false)
    // Saved on: on. Saved on with memory off: off, and hidden.
    context.populateFormFields({ llm: { ...base, memoryEnabled: true, meshMemory: true } })
    expect(share.checked).to.equal(true)
    context.populateFormFields({ llm: { ...base, memoryEnabled: false, meshMemory: true } })
    expect(share.checked).to.equal(false)
    expect(row.hidden).to.equal(true)
    context.populateFormFields({ llm: { ...base, enabled: false, memoryEnabled: true } })
    expect(row.hidden).to.equal(true)

    context.populateFormFields({ llm: { ...base, memoryEnabled: true } })
    share.checked = true
    share.dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls).at(-1)).to.include({ memoryEnabled: true, meshMemory: true })
    // Memory off takes sharing with it.
    memory.checked = false
    memory.dispatchEvent(new Event('change'))
    await settle()
    expect(share.checked).to.equal(false)
    expect(row.hidden).to.equal(true)
    expect(savedLlm(calls).at(-1)).to.include({ memoryEnabled: false, meshMemory: false })
    // AI off hides it too.
    memory.checked = true
    memory.dispatchEvent(new Event('change'))
    await settle()
    expect(row.hidden).to.equal(false)
    elements.get('llm-enabled').checked = false
    elements.get('llm-enabled').dispatchEvent(new Event('change'))
    await settle()
    expect(row.hidden).to.equal(true)
    expect(errors).to.deep.equal([])
  })

  // There was no way to clear what LLM Memory keeps but Reset P2P data.
  it('Clear memory shows with AI on, asks again in its own row, and clears all of llm.json', async function () {
    const { context, elements, errors } = loadPage()
    const cleared = []
    context.window.llmMemory = { clear: async (opts) => { cleared.push(opts) } }
    elements.get('llm-memory-clear-hint').textContent = 'Deletes every chat kept in llm.json.'
    elements.get('llm-memory-clear-confirm').hidden = true
    context.initializeLLMSettings()
    const base = { provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: false }
    const row = elements.get('llm-memory-clear-row')
    const button = elements.get('llm-memory-clear')
    const confirm = elements.get('llm-memory-clear-confirm')
    const hint = elements.get('llm-memory-clear-hint')
    context.populateFormFields({ llm: { ...base, enabled: false } })
    expect(row.hidden).to.equal(true)
    // Memory off still has what it kept: it can be cleared.
    context.populateFormFields({ llm: { ...base, enabled: true } })
    expect(row.hidden).to.equal(false)

    button.click()
    expect(button.hidden).to.equal(true)
    expect(confirm.hidden).to.equal(false)
    expect(hint.textContent).to.equal('Delete everything AI remembers on this computer? This cannot be undone.')
    elements.get('llm-memory-clear-no').click()
    expect(button.hidden).to.equal(false)
    expect(confirm.hidden).to.equal(true)
    expect(hint.textContent).to.equal('Deletes every chat kept in llm.json.')
    expect(cleared).to.deep.equal([])

    button.click()
    elements.get('llm-memory-clear-yes').click()
    await settle()
    expect(cleared).to.deep.equal([{}])
    expect(hint.textContent).to.equal('Memory cleared.')
    expect(confirm.hidden).to.equal(true)

    // A failure says so; AI off hides the row and drops the question.
    context.window.llmMemory.clear = async () => { throw new Error('Forbidden') }
    button.click()
    elements.get('llm-memory-clear-yes').click()
    await settle()
    expect(hint.textContent).to.equal('Memory could not be cleared. Try again.')
    button.click()
    elements.get('llm-enabled').checked = false
    elements.get('llm-enabled').dispatchEvent(new Event('change'))
    await settle()
    expect(row.hidden).to.equal(true)
    expect(confirm.hidden).to.equal(true)
    expect(errors).to.deep.equal([])
    // Asked in the page, never in a dialog of its own.
    const code = read('static/js/settings.js')
    const block = code.slice(code.indexOf('// Clear memory: the row asks again itself'), code.indexOf('// Share memory with my meshes'))
    expect(block).to.include('await window.llmMemory.clear({})')
    expect(block).to.not.match(/\bconfirm\(|showMessageBox/)
    expect(read('settings.html')).to.include('<div class="setting-row aim-toggle-row" id="llm-memory-clear-row" hidden>')
  })

  it('says both ways which meshes and devices share what they remember with this computer', function () {
    const status = {
      running: true,
      meshes: [{ id: 'a'.repeat(64), name: 'Home' }, { id: 'b'.repeat(64), name: 'Club' }],
      meshMemory: {
        share: true,
        pool: true,
        readers: {
          meshes: [{ id: 'a'.repeat(64), name: 'Home' }, { id: 'b'.repeat(64), name: 'Club' }],
          devices: [
            { id: 'c'.repeat(64), name: 'iPhone', online: true, pool: true },
            { id: 'd'.repeat(64), name: '\u202eStudio', online: true, pool: true },
            // Its own switch off, or offline: not in the pool now.
            { id: 'e'.repeat(64), name: 'Laptop', online: true, pool: false },
            { id: 'f'.repeat(64), name: 'Tablet', online: false, pool: false }
          ]
        }
      }
    }
    // On, it names the code it means, in words that stand alone: the same
    // words as the phone.
    expect(meshMemoryText({ on: true, meshOn: true, status })).to.equal('Your devices in Home and Club that have this on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs. Any device that joins with the AI mesh code counts as one of yours. iPhone and Studio have it on now.')
    expect(meshMemoryText({ on: false, meshOn: true, status })).to.equal('Off. With it on, your devices in Home and Club that have it on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs. iPhone and Studio have it on now.')
    const one = { ...status, meshMemory: { ...status.meshMemory, readers: { ...status.meshMemory.readers, devices: status.meshMemory.readers.devices.slice(1) } } }
    expect(meshMemoryText({ on: true, meshOn: true, status: one })).to.match(/ Studio has it on now\.$/)
    expect(meshMemoryText({ on: true, meshOn: false, status })).to.equal('Turn on the AI mesh below first. Then your devices in it that have this on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.')
    expect(meshMemoryText({ on: true, meshOn: true, status: { running: true, meshes: [], meshMemory: { readers: { meshes: [], devices: [] } } } })).to.equal('Create or join a mesh below first.')
    expect(meshMemoryText({ on: true, meshOn: true, status: { idle: true } })).to.equal('Once the AI mesh is running, your devices in it that have this on too can read what this computer remembers, and AI Chat, its agents and Local AI here read theirs.')
    expect(meshMemoryText({ on: false, meshOn: true, status: { idle: true } })).to.equal('With it on, your devices in the AI mesh that have it on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.')
    // Only one mesh and no device in the pool yet.
    expect(meshMemoryText({ on: true, meshOn: true, status: { running: true, meshMemory: { readers: { meshes: [{ id: 'a'.repeat(64), name: '' }], devices: [{ id: 'e'.repeat(64), name: 'Laptop', online: true, pool: false }] } } } })).to.equal('Your devices in Your mesh that have this on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs. Any device that joins with the AI mesh code counts as one of yours.')
    // The row, its switch and its line are in the page, off by default.
    const html = read('settings.html')
    expect(html).to.match(/<div class="setting-row aim-toggle-row" id="llm-mesh-memory-row" hidden>/)
    expect(html).to.include('<div>Share memory with my meshes</div>')
    expect(html).to.match(/<input type="checkbox" id="llm-mesh-memory" class="toggle-input" aria-label="Share memory with my meshes">/)
    expect(html).to.include('id="llm-mesh-memory-hint" role="status">With it on, your devices in the AI mesh that have it on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.</div>')
  })

  it('still says what the other server\'s model takes when Settings opens on it', async function () {
    const { context, elements, calls } = loadPage()
    context.initializeLLMSettings()
    context.populateFormFields({ llm: { enabled: true, provider: 'custom', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: false } })
    await settle()
    expect(calls.filter(([kind]) => kind === 'modelInfo')).to.have.length(1)
    expect(elements.get('model-capability').textContent).to.equal('Input: text')
    expect(savedLlm(calls)).to.have.length(0)
  })

  it('checks the other server\'s fields only while it is the engine', async function () {
    const { context, elements, calls, savedEvents } = loadPage()
    context.initializeLLMSettings()
    context.populateFormFields({ llm: { enabled: true, provider: 'custom', baseURL: 'https://openrouter.ai/api/v1/', apiKey: 'ollama', model: 'x/y', builtinModel: '', memoryEnabled: false } })
    elements.get('api-key').value = ''
    await settle()
    // OpenRouter without a key is refused, as before.
    elements.get('ollama-url').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls)).to.have.length(0)
    expect(savedEvents).to.have.length(0)
    // On the built-in engine it is kept as it is and the choice saves.
    elements.get('llm-provider-builtin').click()
    await settle()
    expect(savedLlm(calls)).to.have.length(1)
    expect(savedLlm(calls)[0]).to.include({ provider: 'builtin', baseURL: 'https://openrouter.ai/api/v1/' })
  })

  it('keeps the saved engine when a field changes before the settings load', async function () {
    const { context, elements, calls } = loadPage({ saved: { provider: 'builtin', builtinModel: 'qwen3-1.7b:q4_k_m', model: 'qwen2.5-coder:3b' } })
    elements.get('ollama-model').value = 'qwen2.5-coder:3b'
    context.initializeLLMSettings()
    elements.get('llm-enabled').checked = true
    elements.get('llm-enabled').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls).at(-1)).to.include({ enabled: true, provider: 'builtin', builtinModel: 'qwen3-1.7b:q4_k_m' })
  })

  it('loads and saves the picture model, speech to text model and voice with the rest', async function () {
    const { context, elements, calls, errors } = loadPage()
    context.initializeLLMSettings()
    context.populateFormFields({ llm: { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: true, imageModel: 'sdxs-512', sttModel: 'whisper-small', voice: 'kokoro-en:af_heart' } })
    expect(elements.get('llm-image-model').value).to.equal('sdxs-512')
    expect(elements.get('llm-stt-model').value).to.equal('whisper-small')
    expect(elements.get('llm-voice').value).to.equal('kokoro-en:af_heart')
    await settle()
    expect(savedLlm(calls)).to.have.length(0)
    // ai-media-settings.js sets a hidden field and says it changed.
    elements.get('llm-voice').value = 'supertonic-3:M2'
    elements.get('llm-voice').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls).at(-1)).to.include({ provider: 'builtin', imageModel: 'sdxs-512', sttModel: 'whisper-small', voice: 'supertonic-3:M2' })
    expect(errors).to.deep.equal([])
  })

  it('saves two choices made at once one after the other, so the second keeps the first', async function () {
    const { context, elements, calls } = loadPage()
    context.initializeLLMSettings()
    context.populateFormFields({ llm: { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: true } })
    await settle()
    // The main process answers the first save last, as a slow disk would.
    let first = true
    context.window.electronAPI.llm.updateSettings = async (value) => {
      calls.push(['updateSettings', value])
      if (first) {
        first = false
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return { success: true }
    }
    elements.get('llm-stt-model').value = 'whisper-turbo'
    elements.get('llm-stt-model').dispatchEvent(new Event('change'))
    elements.get('llm-image-model').value = 'sdxs-512'
    elements.get('llm-image-model').dispatchEvent(new Event('change'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    await settle()
    const saves = savedLlm(calls)
    expect(saves).to.have.length(2)
    expect(saves.at(-1)).to.include({ sttModel: 'whisper-turbo', imageModel: 'sdxs-512' })
  })

  it('keeps the saved choices when a field changes before the settings load', async function () {
    const { context, elements, calls } = loadPage({ saved: { provider: 'builtin', builtinModel: '', model: 'qwen2.5-coder:3b', imageModel: 'z-image-turbo', voice: 'supertonic-3:F2' } })
    context.initializeLLMSettings()
    elements.get('llm-enabled').checked = true
    elements.get('llm-enabled').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls).at(-1)).to.include({ imageModel: 'z-image-turbo', sttModel: '', voice: 'supertonic-3:F2' })
  })

  it('saves nothing then when the saved engine cannot be read, rather than guess it', async function () {
    const { context, elements, calls } = loadPage({ saved: null })
    context.initializeLLMSettings()
    elements.get('llm-enabled').checked = true
    elements.get('llm-enabled').dispatchEvent(new Event('change'))
    await settle()
    expect(savedLlm(calls)).to.have.length(0)
    expect(calls.filter(([kind]) => kind === 'updateSettings')).to.have.length(0)
  })
})
