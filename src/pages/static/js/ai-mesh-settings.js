// Settings > AI / LLMs: the built-in engine's models, its local API and the
// AI mesh, drawn from electronAPI.aiMesh (src/llm/mesh.js). settings.js keeps
// the llm settings themselves (the engine, the chosen model, the other
// server's fields); this file draws what the built-in engine adds.
//
// Model and repo names, device names, codes and error messages come from
// other devices, Hugging Face or the engine, so they only ever go in as text,
// never as markup.
//
// The helpers up to start() are pure, for test/llm/settings-ui.test.js.

// As src/llm/mesh-settings.js, which the page cannot import. The test checks
// the two stay alike.
export const AI_MESH_DEFAULTS = Object.freeze({
  enabled: true,
  name: '',
  share: true,
  shareStage: true,
  memoryLimitGB: 0,
  pluggedInOnly: false,
  publicUse: false,
  publicServe: false,
  publicTopic: '',
  mode: 'auto',
  contextLength: 8192,
  lambda: 1,
  alpha: 0.5,
  beta: 0.5,
  maxLatencyMs: 250,
  maxStageLatencyMs: 25,
  minTrust: 0,
  api: true,
  apiPort: 11435
})

// How long typing in the Hugging Face search pauses before it searches.
const SEARCH_PAUSE_MS = 300

// Memory to lend, in GB. 0 lets PeerSky decide.
export const MEMORY_LIMITS = Object.freeze([0, 4, 8, 16, 32, 64, 128])

// An invite code, as src/llm/mesh.js accepts it.
export const MESH_CODE = /^aimesh1[a-z0-9]{40,80}$/i

// The ranges src/llm/mesh-settings.js accepts, with the words to say so.
export const NUMBER_FIELDS = Object.freeze({
  memoryLimitGB: { min: 0, max: 4096, integer: true },
  contextLength: { min: 512, max: 1048576, integer: true },
  lambda: { min: 0, max: 100 },
  alpha: { min: 0, max: 100 },
  beta: { min: 0, max: 100 },
  maxLatencyMs: { min: 1, max: 60000 },
  maxStageLatencyMs: { min: 1, max: 60000 },
  minTrust: { min: 0, max: 1 },
  apiPort: { min: 1024, max: 65535, integer: true }
})

const BOOLEAN_FIELDS = new Set(['enabled', 'share', 'shareStage', 'pluggedInOnly', 'publicUse', 'publicServe', 'api'])
const MODES = new Set(['auto', 'delegate', 'pipeline'])
const CONTROL = /[\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex
const TOPIC = /^[A-Za-z0-9 ._-]*$/

function numberRule ({ min, max, integer }) {
  return integer ? `Use a whole number from ${min} to ${max}.` : `Use a number from ${min} to ${max}.`
}

// Why a value cannot be saved for an aiMesh field, or null when it can.
export function checkAiMeshValue (key, value) {
  if (!Object.hasOwn(AI_MESH_DEFAULTS, key)) return 'Unknown setting.'
  if (BOOLEAN_FIELDS.has(key)) return typeof value === 'boolean' ? null : 'Choose on or off.'
  if (key === 'name') {
    return typeof value === 'string' && value.length <= 64 && !CONTROL.test(value) ? null : 'Use up to 64 characters on one line.'
  }
  if (key === 'publicTopic') {
    return typeof value === 'string' && value.length <= 64 && TOPIC.test(value)
      ? null
      : 'Use up to 64 letters, numbers, spaces, dots, dashes or underscores.'
  }
  if (key === 'mode') return MODES.has(value) ? null : 'Choose a run mode.'
  const spec = NUMBER_FIELDS[key]
  const ok = typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max &&
    (!spec.integer || Number.isInteger(value))
  return ok ? null : numberRule(spec)
}

// A number typed into a field: { value } or { error }.
export function parseNumberField (key, raw) {
  const spec = NUMBER_FIELDS[key]
  if (!spec) return { error: 'Unknown setting.' }
  const text = String(raw ?? '').trim()
  const value = text === '' ? NaN : Number(text)
  const error = checkAiMeshValue(key, value)
  return error ? { error } : { value }
}

// The whole aiMesh object Settings sends: every known field, the change on
// top, nothing else. settings-manager.js refuses unknown fields.
export function buildAiMesh (current, patch = {}) {
  const out = {}
  for (const key of Object.keys(AI_MESH_DEFAULTS)) {
    const value = patch && Object.hasOwn(patch, key) ? patch[key] : current?.[key]
    out[key] = checkAiMeshValue(key, value) === null ? value : AI_MESH_DEFAULTS[key]
  }
  return out
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

// Sizes as the P2P data section writes them: 1024 to the next unit, one
// decimal under 10.
export function formatBytes (bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  let value = bytes
  let unit = 0
  while (unit < UNITS.length - 1 && value >= 1024) {
    value /= 1024
    unit++
  }
  if (unit === 0) return `${Math.round(value)} B`
  let text = value < 10 ? value.toFixed(1) : String(Math.round(value))
  // 1023.7 MB would read 1024 MB once rounded.
  if (Number(text) >= 1024 && unit < UNITS.length - 1) {
    unit++
    text = (Number(text) / 1024).toFixed(1)
  }
  return `${text} ${UNITS[unit]}`
}

// 1234567 downloads read 1.2M.
export function formatCount (count) {
  if (!Number.isFinite(count) || count <= 0) return '0'
  const steps = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
  for (const [size, suffix] of steps) {
    if (count >= size) {
      const value = count / size
      const text = value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value))
      return `${text}${suffix}`
    }
  }
  return String(Math.round(count))
}

export function formatLatency (ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  return ms < 1 ? 'Under 1 ms' : `${Math.round(ms)} ms`
}

// How well a model runs here (src/llm/mesh-worker.js fitOf), green to red.
// local is what an older worker said for any that fit.
const FITS = {
  good: 'Runs well here',
  ok: 'Runs here',
  tight: 'Tight fit here',
  local: 'Fits this computer',
  mesh: 'Needs your mesh',
  'too-big': 'Too big'
}

// Recommended models shown at once: the largest that fit, down to small ones.
const RECOMMENDED_SHOWN = 6

export function fitLabel (fit) {
  return Object.hasOwn(FITS, fit) ? FITS[fit] : ''
}

// What an IPC error says, without Electron's "Error invoking remote method"
// wrapping.
export function cleanError (err) {
  const text = String(err?.message ?? err ?? '')
    .replace(/^Error invoking remote method '[^']*': /, '')
    .replace(/^[A-Za-z]*Error: /, '')
    .trim()
  // A code with a letter wrong: the mesh's words end there, with nothing to do.
  if (text === 'This AI mesh code has a typo') return 'This AI mesh code has a typo. Copy it again from your other device.'
  return text || 'Something went wrong.'
}

export function normalizeCode (text) {
  return String(text ?? '').replace(/\s+/g, '')
}

export function isMeshCode (text) {
  return MESH_CODE.test(normalizeCode(text))
}

// What is wrong with a code typed or pasted, before it goes to the mesh, or
// '' when it looks like one. Only a whole code is checked there.
export function codeProblem (text) {
  if (isMeshCode(text)) return ''
  return /^aimesh1/i.test(normalizeCode(text))
    ? 'This AI mesh code is not whole. Copy all of it again from your other device.'
    : 'That is not an AI mesh code. It starts with aimesh1.'
}

// Text from another device or the network, on one line and not too long.
// Control characters become spaces; the ones that turn text around go, so
// a name cannot pass for another.
function plainName (value, max = 64) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max) // eslint-disable-line no-control-regex
}

export function modelLabel (model) {
  return plainName(model?.name, 120) || plainName(model?.alias, 120) ||
    (typeof model?.id === 'string' ? model.id.slice(0, 12) : 'Model')
}

// Where a model on other devices is: "Studio", "Studio and 2 more".
export function modelPlace (peers) {
  const list = Array.isArray(peers) ? peers.filter(Boolean) : []
  const named = list.filter((p) => p.scope !== 'public' && plainName(p.name)).map((p) => plainName(p.name))
  if (named.length === 0) return list.some((p) => p.scope === 'public') ? 'the public mesh' : 'another device'
  return named.length === 1 ? named[0] : `${named[0]} and ${named.length - 1} more`
}

// The model select: Automatic first, then this computer's models, then the
// ones only other devices have. A chosen model that is not around now stays
// listed, so the choice is not lost when a device goes offline. known: false
// while the engine is not running, so nobody can say where the models are.
export function modelOptions (models, saved = '', { known = true } = {}) {
  const list = Array.isArray(models) ? models.filter((m) => m && typeof m.id === 'string' && m.id) : []
  const local = list.filter((m) => m.local)
  const remote = list.filter((m) => !m.local)
  // Automatic is model 'auto': the mesh picks a model for each question. With
  // one model there is nothing to pick from.
  const auto = list.length === 1 ? `Automatic (${modelLabel(list[0])})` : list.length > 1 ? 'Automatic (picks a model for each question)' : 'Automatic'
  const options = [{ value: '', label: auto }]
  for (const m of local) options.push({ value: m.id, label: m.bytes > 0 ? `${modelLabel(m)} (${formatBytes(m.bytes)})` : modelLabel(m) })
  for (const m of remote) options.push({ value: m.id, label: `${modelLabel(m)} on ${modelPlace(m.peers)}` })
  let selected = ''
  if (saved) {
    const lower = String(saved).toLowerCase()
    const match = list.find((m) => m.id === saved || m.name === saved || (typeof m.alias === 'string' && m.alias.toLowerCase() === lower))
    if (match) {
      selected = match.id
    } else {
      // A model id says nothing to a person; an alias does.
      const named = /^[0-9a-f]{64}$/i.test(saved) ? 'Chosen model' : plainName(saved, 120) || 'Chosen model'
      options.push({ value: saved, label: known ? `${named}, not reachable now` : named })
      selected = saved
    }
  }
  return { options, selected }
}

// Where the chosen model would run, from ai-mesh-plan. A plan that reads part
// of the model from disk, where no device has the memory for all of it, says
// that it is slow.
export function planText (plan) {
  if (!plan || typeof plan !== 'object') return ''
  if (plan.ok) {
    const route = plan.route || {}
    const where = runsWhere(route)
    return route.storage === true ? `${where} from disk: slow` : where
  }
  const bound = Number.isFinite(plan.bound) && plan.bound > 0 ? Math.round(plan.bound) : null
  switch (plan.cause) {
    case 'latency':
      return bound ? `The devices that have this model are too far away: round trips over ${bound} ms.` : 'The devices that have this model are too far away.'
    case 'stage-latency':
      return bound ? `Your devices answer too slowly to split this model: round trips over ${bound} ms.` : 'Your devices answer too slowly to split this model.'
    case 'no-lenders': return 'No other device lends memory to split this model.'
    case 'no-head': return 'No device that has this model can split it across devices.'
    case 'engine': return 'The devices that lend memory run another version of the AI engine. Update PeerSky on them.'
    case 'not-lending': return notLendingText(plan.idle)
    case 'never-used': return neverUsedText(plan.idle)
  }
  switch (plan.reason) {
    case 'no-model': return 'No model yet. Choose Get models to download one.'
    case 'unknown-model': return 'That model is not on this computer or a connected device now.'
    case 'no-executor': return 'No connected device can run that model alone.'
    case 'not-enough-memory': {
      const total = plan.need?.total
      return total > 0
        ? `Your devices do not have the ${formatBytes(total)} this model needs.`
        : 'Your devices do not have enough memory for this model.'
    }
    default: return 'No device can run it now.'
  }
}

function runsWhere (route) {
  if (route.mode === 'pipeline') {
    const count = Array.isArray(route.stages) ? route.stages.length : 0
    return count > 1 ? `Runs split across ${count} devices` : 'Runs split across devices'
  }
  if (route.local) return 'Runs on this computer'
  // A stranger's device has no name, only a number from its key.
  if (route.public) return 'Runs on a stranger\'s computer in the public mesh'
  return `Runs on ${plainName(route.executorName) || 'another device'}`
}

// Reached over the local network says nothing of how: Wi-Fi or a cable.
export function deviceStatus (peer) {
  return peer?.lan ? 'Online on the local network' : 'Online'
}

// The names of a device's models, at most this many: what its list's search
// finds it by, beside its name.
const SEARCH_MODELS = 32

function modelNames (models) {
  return (Array.isArray(models) ? models : []).filter(Boolean).slice(0, SEARCH_MODELS).map(modelLabel)
}

function modelsText (models) {
  const names = (Array.isArray(models) ? models : []).filter(Boolean).map(modelLabel)
  if (names.length === 0) return 'No models'
  if (names.length <= 3) return names.join(', ')
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
}

// Why a device lends nothing, as its adverts say (the SDK's LEND_WHY).
const NOT_LENDING = Object.freeze({
  off: 'turned off',
  battery: 'on battery',
  'low-power': 'Low Power Mode',
  hot: 'too warm',
  closed: 'app not open',
  memory: 'memory is short',
  'no-model': 'no model',
  'no-engine': 'no AI engine'
})

// What the person can set another device to, in the menu on its row. Auto
// is no mark: the mesh picks by speed and memory. Its value stays 'normal',
// as before. The SDK keeps the choice on this computer only (markDevice).
export const DEVICE_MARKS = Object.freeze([
  { value: 'prefer', label: 'Prefer' },
  { value: 'normal', label: 'Auto' },
  { value: 'never', label: 'Never use' }
])
export const MARK_HINT = 'Prefer: picked first when it is about as fast as the others. Auto: picked by speed and memory. Never use: nothing from this computer runs on it.'
const MARK_WORDS = Object.freeze({ prefer: 'Preferred by you', never: 'Never used' })
const DEVICE_ID = /^[0-9a-f]{64}$/

function markOf (device) {
  return device?.mark === 'prefer' || device?.mark === 'never' ? device.mark : null
}

function markPart (mark) {
  return mark ? [{ text: MARK_WORDS[mark], mark }] : []
}

// A device that runs peer-llm itself, the command in a terminal or an app on
// the SDK with no name of its own, says so: on a computer that also runs
// PeerSky it is a device of its own, with the computer's name too.
function appPart (app) {
  return typeof app === 'string' && /^peer-llm(?:[-/]|$)/.test(app) ? [{ text: 'peer-llm' }] : []
}

// The offline devices a mesh lists, at most: as many as the SDK keeps.
const MAX_OFFLINE = 256

// A device list longer than this gets a search box and pages of this many
// rows, as Settings' lists of P2P data do (pagination.js). Ten rows fill
// about one screen of Settings under a mesh's name; most people have a few
// devices, and their lists look as before.
export const LIST_LONG = 10

// Text as a search compares it: no accents, no case.
function searchable (text) {
  return String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/**
 * One page of a device list (meshDevicesFor, publicDevices). A list of
 * LIST_LONG devices or fewer shows whole, as before. A longer one is long:
 * its search finds devices by name or by a model they have, every word typed
 * in one or the other, and it shows LIST_LONG rows a page. It stays long
 * while something is typed, so the box does not go from under the typing.
 * page counts from 0 and stays in range as the list changes.
 */
export function listView (devices, { query = '', page = 0 } = {}) {
  const all = Array.isArray(devices) ? devices : []
  const words = searchable(query).split(/\s+/).filter(Boolean).slice(0, 8)
  if (all.length <= LIST_LONG && words.length === 0) return { rows: all, long: false, query: false, total: all.length, found: all.length, page: 0, pages: 1 }
  const found = words.length === 0
    ? all
    : all.filter((d) => {
      const texts = [d?.name, ...(Array.isArray(d?.models) ? d.models : [])].map(searchable)
      return words.every((word) => texts.some((text) => text.includes(word)))
    })
  const pages = Math.max(1, Math.ceil(found.length / LIST_LONG))
  const at = Math.min(Math.max(0, Math.trunc(Number(page)) || 0), pages - 1)
  return { rows: found.slice(at * LIST_LONG, (at + 1) * LIST_LONG), long: true, query: words.length > 0, total: all.length, found: found.length, page: at, pages }
}

// Under a long list's search box, while something is typed.
export function foundText (view) {
  if (!view?.query) return ''
  if (view.found === 0) return 'No device has that name or model.'
  return view.found === 1 ? '1 device matches.' : `${view.found} devices match.`
}

// Between a long list's page buttons: "11 to 20 of 34".
export function rangeText (view) {
  if (!view?.long || view.pages <= 1) return ''
  const first = view.page * LIST_LONG + 1
  return `${first} to ${Math.min(view.found, first + LIST_LONG - 1)} of ${view.found}`
}

// A list drawn already gets its rows again and, when it is long, its count
// and its page buttons, set in place: the search box being typed in and the
// page button pressed keep their focus. A button at the end of the pages
// says so rather than turning disabled, which would drop the focus.
export function drawRows (node, view, device) {
  node?.querySelector(':scope > .aim-list')?.replaceChildren(...view.rows.map(device))
  if (!view.long) return
  const found = node.querySelector(':scope > .aim-list-tools > .aim-list-found')
  if (found && found.textContent !== foundText(view)) found.textContent = foundText(view)
  const pager = node.querySelector(':scope > .aim-pager')
  if (!pager) return
  pager.hidden = view.pages <= 1
  const [back, range, next] = pager.children
  if (range.textContent !== rangeText(view)) range.textContent = rangeText(view)
  back.setAttribute('aria-disabled', String(view.page === 0))
  next.setAttribute('aria-disabled', String(view.page >= view.pages - 1))
}

// The meshes and their devices, drawn again only where something changed.
// The devices refresh every few seconds (round trips move), and only their
// rows are drawn then: a mesh's name being typed keeps its box, its focus
// and what is typed so far. hold: a device's menu is open, so its rows wait.
// A card's view is its page of devices (listView); a long one has a search
// box and page buttons, and turning long or short draws the card again.
export function drawMeshList (list, cards, renaming, { card, device, hold = false }) {
  const views = cards.map((c) => c.view || listView(c.devices))
  const structure = JSON.stringify([cards.map((c, i) => [c.mesh.id, c.title, !!c.mesh.linked, views[i].long]), renaming || null])
  const devices = JSON.stringify(views.map((v) => [v.rows, v.page, v.pages, v.found, v.query]))
  if (list.dataset.structure !== structure) {
    list.dataset.structure = structure
    list.dataset.devices = devices
    list.replaceChildren(...cards.map(card))
    return 'all'
  }
  if (list.dataset.devices === devices || hold) return 'none'
  list.dataset.devices = devices
  views.forEach((view, i) => drawRows(list.children[i], view, device))
  return 'devices'
}

// No device lends a model, while some of the person's own have one:
// "Studio has a model but is not lending it now (on battery)."
export function notLendingText (idle) {
  const list = (Array.isArray(idle) ? idle : []).filter((d) => d && typeof d.name === 'string').slice(0, 4)
  const names = list.map((d) => plainName(d.name) || 'A device')
  if (!names.length) return 'No model yet. Choose Get models to download one.'
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  const whys = [...new Set(list.map((d) => d.why))]
  const why = whys.length === 1 && Object.hasOwn(NOT_LENDING, whys[0]) ? ` (${NOT_LENDING[whys[0]]})` : ''
  return `${who} ${names.length === 1 ? 'has a model but is' : 'have a model but are'} not lending it now${why}.`
}

// The only devices of the person's with a model are set to Never use.
export function neverUsedText (idle) {
  const names = (Array.isArray(idle) ? idle : []).filter((d) => d && typeof d.name === 'string').slice(0, 4).map((d) => plainName(d.name) || 'A device')
  if (!names.length) return 'No model yet. Choose Get models to download one.'
  return `${andList(names)} ${names.length === 1 ? 'has a model, but you set it' : 'have models, but you set them'} to Never use.`
}

// A row in the device list. self: this computer, from the status itself.
// Another device carries the person's mark on it, if any.
export function describeDevice (peer, { self = false } = {}) {
  const memory = peer?.memory || {}
  const total = Number.isFinite(memory.total) ? memory.total : 0
  const budget = Number.isFinite(memory.budget) ? memory.budget : 0
  const lends = self ? !!peer?.lends : !!(peer?.roles?.delegate || peer?.roles?.stage)
  const why = Object.hasOwn(NOT_LENDING, peer?.why) ? NOT_LENDING[peer.why] : ''
  const lending = lends ? (budget > 0 ? `Lends ${formatBytes(budget)}` : 'Lends memory') : why ? `Not lending: ${why}` : 'Not lending'
  const mark = self ? null : markOf(peer)
  const parts = [
    ...(self ? [] : appPart(peer?.app)),
    total > 0 ? { text: formatBytes(total) } : null,
    { text: lending, lends },
    { text: modelsText(peer?.models) },
    ...markPart(mark)
  ].filter(Boolean)
  return {
    name: plainName(peer?.name) || (self ? 'This computer' : 'Unnamed device'),
    ...(self ? { self: true } : { mark }),
    details: parts.map((part) => part.text).join(' · '),
    parts,
    models: modelNames(peer?.models),
    lends,
    status: self ? 'This computer' : deviceStatus(peer),
    latency: self ? '' : formatLatency(peer?.rtt),
    memory: total,
    // What it brings to the mesh's models: what it lends, and for this
    // computer what it has for models. A device that lends nothing brings
    // nothing, whatever memory it has.
    shared: self || lends ? budget : 0,
    // Counts toward what the mesh holds together: this computer, which runs
    // its own requests, and devices that run requests or lend memory.
    pooled: self || lends
  }
}

// A device of the person's meshes that cannot be reached now (the SDK's
// offline()): its name and the plain word, nothing it brings. It can be
// taken off the list (forget), as one that made new keys never comes back.
export function describeOfflineDevice (device) {
  const mark = markOf(device)
  const parts = [...appPart(device?.app), ...markPart(mark)]
  return {
    id: typeof device?.id === 'string' ? device.id : '',
    name: plainName(device?.name) || 'Unnamed device',
    mark,
    details: parts.map((part) => part.text).join(' · '),
    parts,
    lends: false,
    status: 'Offline',
    offline: true,
    forget: true,
    latency: '',
    memory: 0,
    shared: 0,
    pooled: false
  }
}

// This computer first, then the other devices of the person's meshes: the
// ones online, then the ones offline, as many as the SDK keeps
// (MAX_KNOWN_DEVICES). Strangers on the public mesh are not listed.
export function meshDevices (status, { name = '' } = {}) {
  const local = status?.local || {}
  const share = status?.share || {}
  const models = (Array.isArray(status?.models) ? status.models : []).filter((m) => m?.local)
  const self = describeDevice({
    name: name || status?.name || status?.device,
    memory: { total: local.memory?.total, budget: share.budget },
    lends: !!share.enabled,
    why: share.why,
    models
  }, { self: true })
  const peers = (Array.isArray(status?.peers) ? status.peers : [])
    .filter((p) => p && p.scope !== 'public')
    .map((p) => ({ id: typeof p.id === 'string' ? p.id : '', ...describeDevice(p) }))
  const online = new Set(peers.map((p) => p.id))
  const offline = (Array.isArray(status?.offline) ? status.offline : [])
    .filter((d) => d && typeof d.id === 'string' && !online.has(d.id))
    .slice(0, MAX_OFFLINE)
    .map(describeOfflineDevice)
  return [{ id: status?.id || 'self', ...self }, ...peers, ...offline]
}

/**
 * The line under the mesh's switch: what the mesh does, where it works, so
 * no one takes it for a home-only or an online-only thing, and where prompts
 * go. They leave the person's own devices only with the public mesh in use.
 */
export function meshHint (publicUse = false) {
  return 'Your devices run models for each other, connected directly. ' +
    'On the same Wi-Fi the mesh works with no internet, and over the internet your devices find each other anywhere in the world. ' +
    (publicUse ? 'With the public mesh in use, prompts can also go to strangers\' computers.' : 'Prompts go only to the devices in your mesh.')
}

/**
 * How many strangers' devices this computer sees on the public mesh now, and
 * how many of them lend models (the SDK's status().public seen and lending).
 * What this computer sees, not how many the public mesh has.
 */
export function publicText (pub) {
  const seen = Number.isSafeInteger(pub?.seen) && pub.seen > 0 ? pub.seen : 0
  const lending = Number.isSafeInteger(pub?.lending) && pub.lending > 0 ? Math.min(pub.lending, seen) : 0
  if (seen === 0) return 'Connected. No public devices found yet.'
  if (seen === 1) return `This computer sees 1 device on the public mesh now. ${lending ? 'It lends models.' : 'It lends no models now.'}`
  const lend = lending === 0 ? 'None of them lends models now.' : lending === 1 ? '1 of them lends models.' : `${lending} of them lend models.`
  return `This computer sees ${seen} devices on the public mesh now. ${lend}`
}

/**
 * A stranger's device on the public mesh: no name, only the start of its
 * key, what it lends, its score as it stands (0 to 100) and the person's
 * mark. online false: a device marked here that is not connected now.
 */
export function describeStranger (peer, { online = true } = {}) {
  const id = typeof peer?.id === 'string' && DEVICE_ID.test(peer.id) ? peer.id : ''
  const mark = markOf(peer)
  const lends = online && !!peer?.roles?.delegate && Array.isArray(peer?.models) && peer.models.length > 0
  const trust = Number.isFinite(peer?.trust) ? Math.round(Math.min(1, Math.max(0, peer.trust)) * 100) : null
  const parts = online
    ? [{ text: lends ? 'Lends models' : 'Lends nothing now', lends }, lends ? { text: modelsText(peer.models) } : null, trust === null ? null : { text: `Score ${trust}/100` }, ...markPart(mark)].filter(Boolean)
    : markPart(mark)
  return {
    id,
    name: `Stranger ${id.slice(0, 6)}`,
    mark,
    details: parts.map((part) => part.text).join(' · '),
    parts,
    models: lends ? modelNames(peer.models) : [],
    lends,
    status: online ? 'Online' : 'Not connected now',
    offline: !online,
    latency: online ? formatLatency(peer?.rtt) : ''
  }
}

/**
 * The strangers' devices for the public mesh's list: the ones connected now,
 * then the ones marked here that are not, which are neither online nor the
 * person's own devices met before. At most `max`: the SDK connects to 32
 * strangers at most and keeps 512 marks.
 */
export function publicDevices (status, { max = 544 } = {}) {
  const peers = Array.isArray(status?.peers) ? status.peers : []
  const online = peers.filter((p) => p?.scope === 'public' && typeof p.id === 'string' && DEVICE_ID.test(p.id))
  const known = new Set([...peers, ...(Array.isArray(status?.offline) ? status.offline : [])].map((d) => d?.id))
  const away = (Array.isArray(status?.marks) ? status.marks : []).filter((m) => m && typeof m.id === 'string' && DEVICE_ID.test(m.id) && !known.has(m.id))
  return [...online.map((p) => describeStranger(p)), ...away.map((m) => describeStranger(m, { online: false }))].slice(0, max)
}

export function meshSummary (devices) {
  const all = Array.isArray(devices) ? devices : []
  // What is offline brings nothing now.
  const list = all.filter((d) => !d?.offline)
  if (list.length <= 1) return all.length > 1 ? 'Only this computer is online now.' : 'Only this computer so far. Add a device to connect them.'
  // What the devices lend, as peer-llm serve counts it, not all their memory.
  const total = list.reduce((sum, d) => sum + (d.pooled !== false && Number.isFinite(d.shared) ? d.shared : 0), 0)
  return total > 0 ? `${list.length} devices, ${formatBytes(total)} together` : `${list.length} devices`
}

export function meshName (mesh, index = 0, count = 1) {
  return plainName(mesh?.name) || (count > 1 ? `Mesh ${index + 1}` : 'Your mesh')
}

// The longest name a mesh may have, as the SDK keeps it (cleanMeshName).
export const MESH_NAME_MAX = 40

// The name a new mesh gets when none is typed: Home for the first, then
// Mesh 2, Mesh 3 and so on, never one already taken.
export function defaultMeshName (meshes = []) {
  const taken = new Set((Array.isArray(meshes) ? meshes : []).map((m) => plainName(m?.name).toLowerCase()))
  if (!taken.has('home')) return 'Home'
  for (let n = 2; ; n++) if (!taken.has(`mesh ${n}`)) return `Mesh ${n}`
}

// The devices of one mesh: this computer, then the ones online that share
// it, then the ones of it offline. A status from before devices said their
// meshes lists every device under each mesh.
export function meshDevicesFor (status, meshId, options = {}) {
  const inMesh = (d) => !Array.isArray(d?.meshes) || d.meshes.includes(meshId)
  return meshDevices({
    ...status,
    peers: (Array.isArray(status?.peers) ? status.peers : []).filter(inMesh),
    offline: (Array.isArray(status?.offline) ? status.offline : []).filter(inMesh)
  }, options)
}

// "Home and Work", "Home, Work and Club".
function andList (names) {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * The line under "Share memory with my meshes", both ways: which meshes'
 * devices can read what this computer remembers, and that AI Chat, its
 * agents and Local AI here read theirs, from the AI mesh status (the SDK's meshMemory.readers). It is a
 * pool: only devices that have it on too are in it. On, it also says that a
 * device that joins with the code counts as one of yours, in the phone's
 * words. on: the switch; meshOn: the AI mesh switch.
 */
export function meshMemoryText ({ on = false, meshOn = false, status = null } = {}) {
  if (!meshOn) return 'Turn on the AI mesh below first. Then your devices in it that have this on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.'
  if (!status || status.idle || !status.running) {
    return on
      ? 'Once the AI mesh is running, your devices in it that have this on too can read what this computer remembers, and AI Chat, its agents and Local AI here read theirs.'
      : 'With it on, your devices in the AI mesh that have it on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.'
  }
  const readers = status.meshMemory?.readers
  const meshes = (Array.isArray(readers?.meshes) ? readers.meshes : Array.isArray(status.meshes) ? status.meshes : []).filter((m) => m && typeof m.id === 'string')
  if (meshes.length === 0) return 'Create or join a mesh below first.'
  const where = andList(meshes.map((m, i) => meshName(m, i, meshes.length)))
  // The devices that have it on now, so are in the pool with this one.
  const pooled = (Array.isArray(readers?.devices) ? readers.devices : [])
    .filter((d) => d && typeof d.id === 'string' && d.pool === true)
    .slice(0, 12)
    .map((d) => plainName(d.name) || 'Unnamed device')
  const now = pooled.length ? ` ${andList(pooled)} ${pooled.length === 1 ? 'has' : 'have'} it on now.` : ''
  return on
    ? `Your devices in ${where} that have this on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs. Any device that joins with the AI mesh code counts as one of yours.${now}`
    : `Off. With it on, your devices in ${where} that have it on too can read what this computer remembers of your chats with AI, and AI Chat, its agents and Local AI here read theirs.${now}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// When a mesh was left: "Left Nov 21", with the year when it was another.
export function leftText (leftAt, now = Date.now()) {
  if (!Number.isFinite(leftAt) || leftAt <= 0) return 'Left'
  const at = new Date(leftAt)
  const day = `${MONTHS[at.getMonth()]} ${at.getDate()}`
  return at.getFullYear() === new Date(now).getFullYear() ? `Left ${day}` : `Left ${day}, ${at.getFullYear()}`
}

function apiPort (aiMesh) {
  return Number.isInteger(aiMesh?.apiPort) ? aiMesh.apiPort : AI_MESH_DEFAULTS.apiPort
}

// The address to give apps, on the port Settings has. Right after the port
// changes the engine may still report the old one, which is not shown.
export function apiAddress (aiMesh) {
  if (aiMesh?.api === false) return null
  return `http://127.0.0.1:${apiPort(aiMesh)}/v1`
}

// The address the Local API row shows and Copy copies: where the local API
// runs now, as the engine says; before it runs, where it will run; and none
// while the port Settings has could not be used, so no app is sent to
// another program's port.
export function apiShownAddress (status, aiMesh) {
  if (aiMesh?.api === false) return null
  const running = status?.api?.url
  if (typeof running === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(running)) return `${running}/v1`
  if (apiProblem(status, aiMesh)) return null
  return apiAddress(aiMesh)
}

// The sizes Memory to lend offers besides Auto, in GB: those this computer
// can lend (what Auto lends, from its capabilities), and the one saved,
// whatever it is. All of them while that is not known yet.
const GB = 1024 * 1024 * 1024

export function lendSizes (status, saved = 0) {
  const memory = status?.local?.memory
  const most = Number.isFinite(memory?.lend) && memory.lend > 0 ? memory.lend : 0
  const all = MEMORY_LIMITS.filter((gb) => gb > 0)
  const sizes = most ? all.filter((gb) => gb * GB <= most) : all
  if (Number.isInteger(saved) && saved > 0 && !sizes.includes(saved)) sizes.push(saved)
  return sizes.sort((a, b) => a - b)
}

// The line under Lend this computer, and how it reads ('on', 'off' or
// plain): how much this computer lends, only while a device can ask for it
// (a mesh of the person's, or the public mesh it serves). A new profile
// said "Lending up to 23 GB" before it was in any mesh.
export function lendNote (aiMesh, status) {
  if (!aiMesh?.share) return { text: '', state: '' }
  if (aiMesh.pluggedInOnly && status?.onBattery) return { text: 'On battery now, so not lending until it is plugged in.', state: 'off' }
  const budget = status?.share?.enabled ? Number(status.share.budget) : 0
  if (!Number.isFinite(budget) || budget <= 0) return { text: '', state: '' }
  const inMesh = Array.isArray(status?.meshes) && status.meshes.some((x) => x && typeof x.id === 'string')
  const servesPublic = aiMesh.publicServe === true && !!status?.public?.connected
  if (!inMesh && !servesPublic) return { text: `Lends up to ${formatBytes(budget)} once you create or join a mesh.`, state: '' }
  return { text: `Lending up to ${formatBytes(budget)}.`, state: 'on' }
}

// Why the local API is not running on that port, or null.
export function apiProblem (status, aiMesh) {
  if (aiMesh?.api === false) return null
  const api = status?.api
  if (!api?.error) return null
  const port = apiPort(aiMesh)
  // An answer about the port it had before.
  if (Number.isInteger(api.port) && api.port !== port) return null
  if (api.error === 'port-in-use') return `Port ${port} is in use. Choose another port.`
  if (api.error === 'port-not-allowed') return `This computer keeps port ${port} for itself. Choose another port.`
  return `The local API did not start: ${plainName(String(api.error), 300)}`
}

// Progress events name a quantization as the store found it; requests name
// it as asked. Both read the same here.
export function downloadKey (repo, quant) {
  if (!repo) return 'import'
  return `${repo}\n${String(quant || '').toUpperCase().replace(/-/g, '_')}`
}

// Downloads from ai-mesh-download events: progress, done (gone from the
// list) or failed. A cancelled download just goes.
export function applyDownload (downloads, event) {
  const next = new Map(downloads)
  if (!event || typeof event !== 'object') return next
  const key = downloadKey(event.repo, event.quant)
  if (event.done) {
    next.delete(key)
    return next
  }
  const was = next.get(key) || { repo: event.repo || null, quant: event.quant || null, received: 0, total: 0, file: null }
  if (event.error) {
    const code = event.error.code
    if (code === 'ERR_CANCELLED' || code === 'ERR_ABORTED') {
      next.delete(key)
      return next
    }
    next.set(key, { ...was, state: 'failed', error: plainName(String(event.error.message || ''), 300) || 'The download failed.' })
    return next
  }
  const received = Number.isFinite(event.received) && event.received >= 0 ? event.received : was.received
  const total = Number.isFinite(event.total) && event.total >= 0 ? event.total : was.total
  // A file being added sends no done: its last progress is the end of it.
  if (!event.repo && total > 0 && received >= total) {
    next.delete(key)
    return next
  }
  const file = typeof event.file === 'string' ? event.file : was.file
  next.set(key, { ...was, received, total, file, state: total > 0 ? 'downloading' : 'starting', error: null })
  return next
}

// Downloads the engine has under way that the page has not heard of: begun
// before it opened, or from another window. The page's own count is newer,
// and one it just cancelled (skip) may still be listed.
export function mergeDownloads (downloads, list, skip = new Set()) {
  const next = new Map(downloads)
  for (const d of Array.isArray(list) ? list : []) {
    if (!d || typeof d.repo !== 'string' || !d.repo) continue
    const key = downloadKey(d.repo, d.quant)
    if (next.has(key) || skip.has(key)) continue
    const received = Number.isFinite(d.received) && d.received >= 0 ? d.received : 0
    const total = Number.isFinite(d.total) && d.total >= 0 ? d.total : 0
    const file = typeof d.file === 'string' ? d.file : null
    next.set(key, { repo: d.repo, quant: typeof d.quant === 'string' ? d.quant : null, received, total, file, state: total > 0 ? 'downloading' : 'starting', error: null })
  }
  return next
}

function fileBase (file) {
  return typeof file === 'string' ? file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1) : ''
}

export function downloadTitle (entry) {
  if (!entry?.repo) return entry?.file ? `Adding ${plainName(fileBase(entry.file), 200)}` : 'Adding a model file'
  return entry.quant ? `${plainName(entry.repo, 200)} ${plainName(entry.quant)}` : plainName(entry.repo, 200)
}

export function downloadPercent (entry) {
  if (!(entry?.total > 0)) return 0
  return Math.max(0, Math.min(100, Math.floor((entry.received / entry.total) * 100)))
}

export function downloadText (entry) {
  if (!entry) return ''
  if (entry.state === 'failed') return entry.error || 'The download failed.'
  if (!(entry.total > 0)) return 'Starting...'
  return `${formatBytes(entry.received)} of ${formatBytes(entry.total)}`
}

// The downloads cut off before they were done that Settings lists: checked,
// as the engine or the models folder gave them, and not one that is
// downloading now.
export function unfinishedRows (list, downloads = new Map()) {
  if (!Array.isArray(list)) return []
  const rows = []
  for (const u of list.slice(0, 50)) {
    if (!u || typeof u.id !== 'string' || !/^(?:[0-9a-f]{64}|\.staging-[0-9a-f]{32})$/.test(u.id)) continue
    if (typeof u.repo !== 'string' || !u.repo) continue
    const quant = typeof u.quant === 'string' ? u.quant : ''
    if (downloads.has(downloadKey(u.repo, quant))) continue
    const total = Number.isFinite(u.total) && u.total > 0 ? u.total : 0
    const received = Number.isFinite(u.received) && u.received > 0 ? Math.min(u.received, total) : 0
    rows.push({ id: u.id, repo: u.repo, quant, received, total })
  }
  return rows
}

export function unfinishedText (row) {
  if (!(row?.total > 0)) return 'Stopped before it began.'
  return `Stopped at ${formatBytes(row.received)} of ${formatBytes(row.total)}.`
}

// Whether a model on Hugging Face is on this computer already. The store
// names a model by the SHA-256 of its first file, which Hugging Face lists;
// without it, by the first file's name.
export function isDownloaded (q, { localIds = new Set(), localNames = new Set() } = {}) {
  const sha = typeof q?.sha256 === 'string' ? q.sha256 : q?.files?.[0]?.sha256
  if (typeof sha === 'string' && sha) return localIds.has(sha.toLowerCase())
  return typeof q?.name === 'string' && !!q.name && localNames.has(q.name)
}

// A download's size: its parts, and the file that reads pictures, which
// comes along with a model that has one.
export function sizeText (bytes, { parts = 1, projector = 0 } = {}) {
  let text = formatBytes(bytes)
  if (parts > 1) text += ` in ${parts} parts`
  if (projector > 0) text += ` + ${formatBytes(projector)} to read pictures`
  return text
}

function projectorBytes (value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

// What each quantization of a Hugging Face model offers: download it, or why
// not.
export function quantRows (repo, files, { localIds = new Set(), localNames = new Set(), downloads = new Map() } = {}) {
  const quants = Array.isArray(files?.quants) ? files.quants.filter(Boolean) : []
  const projector = projectorBytes(files?.projector?.bytes)
  return quants.map((q) => {
    const quant = typeof q.quant === 'string' ? q.quant : ''
    const name = typeof q.name === 'string' ? q.name : ''
    const active = downloads.get(downloadKey(repo, quant))
    let action = 'download'
    if (isDownloaded(q, { localIds, localNames })) action = 'downloaded'
    else if (active && active.state !== 'failed') action = 'downloading'
    else if (q.complete === false) action = 'missing'
    // Without a quantization name the store can only pick a repo's one model.
    else if (!quant && quants.length > 1) action = 'unavailable'
    return {
      quant,
      label: plainName(quant || name, 120) || 'Model',
      size: formatBytes(q.bytes),
      fit: Object.hasOwn(FITS, q.fit) ? q.fit : null,
      fitText: fitLabel(q.fit),
      parts: Number.isInteger(q.shards) && q.shards > 1 ? q.shards : 1,
      projector,
      sizeText: sizeText(q.bytes, { parts: Number.isInteger(q.shards) ? q.shards : 1, projector }),
      action
    }
  })
}

export function actionText (action) {
  switch (action) {
    case 'downloaded': return 'Downloaded'
    case 'downloading': return 'Downloading'
    case 'missing': return 'Missing parts'
    case 'unavailable': return 'Cannot be picked here'
    default: return ''
  }
}

// The aiMesh settings as the page holds them. get and set are
// electronAPI.settings'. Read once, and again by a save when that failed.
// Each change shows at once (onchange) and saves the whole object, one save
// after another. A change made before the saved settings are read waits for
// them: sent on top of the defaults, it would reset everything else. A save
// that fails puts its fields back as they are saved, unless a later change
// has set them since: that one is saved next.
export function createAiMeshSettings ({ get = null, set = null, onchange = () => {}, onerror = () => {} } = {}) {
  let value = { ...AI_MESH_DEFAULTS }
  // What the settings hold, as far as the page knows.
  let saved = value
  let loaded = false
  let loading = null
  let saving = Promise.resolve()
  // The latest change to each field, by number.
  let changes = 0
  const latest = new Map()

  function change (next) {
    const same = Object.keys(AI_MESH_DEFAULTS).every((key) => next[key] === value[key])
    value = next
    if (!same) onchange(value)
  }

  // Resolves with whether the saved settings are in.
  function load () {
    if (!loading) {
      loading = (async () => {
        try {
          if (!get) throw new Error('Settings are not available here.')
          value = saved = buildAiMesh(await get('aiMesh'))
          loaded = true
        } catch (err) {
          onerror(err)
        }
        onchange(value)
        return loaded
      })().finally(() => { loading = null })
    }
    return loading
  }

  // Resolves once saved, rejects with why not.
  function save (patch = {}) {
    const number = ++changes
    const keys = Object.keys(patch).filter((key) => Object.hasOwn(AI_MESH_DEFAULTS, key))
    for (const key of keys) latest.set(key, number)
    const own = () => keys.filter((key) => latest.get(key) === number)
    change(buildAiMesh(value, patch))
    const run = saving.then(async () => {
      if (!set) throw new Error('Settings are not available here.')
      if (!loaded && !(await load())) throw new Error('The AI mesh settings could not be read.')
      // Read in just now, the saved settings replaced this change: it goes
      // back on top of them. A field changed again since keeps that value.
      const mine = {}
      for (const key of own()) mine[key] = patch[key]
      const next = buildAiMesh(value, mine)
      change(next)
      await set('aiMesh', next)
      saved = next
    })
    saving = run.catch(() => {})
    return run.catch((err) => {
      const reverted = { ...value }
      for (const key of own()) reverted[key] = saved[key]
      change(reverted)
      throw err
    })
  }

  return {
    get value () { return value },
    get loaded () { return loaded },
    load,
    save
  }
}

// --- The page ---

/**
 * The question before something that cannot be undone, or a download that
 * may not run, in the page's own dialog (settings.html #ai-ask), not the
 * browser's. { title, text, yes, danger }: the question, what it means, and
 * the button that does it, red unless danger is false. Resolves true for
 * that button, and false for Cancel, Escape, or while another is open.
 * Cancel has the focus, so an Enter right away changes nothing.
 */
export function askFirst ({ title, text = '', yes, danger = true }) {
  const $ = (id) => document.getElementById(id)
  const dialog = $('ai-ask')
  if (dialog.open) return Promise.resolve(false)
  const no = $('ai-ask-no')
  const ok = $('ai-ask-yes')
  $('ai-ask-title').textContent = title
  $('ai-ask-text').textContent = text
  ok.textContent = yes
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`
  return new Promise((resolve) => {
    let answer = false
    const onYes = () => { answer = true; dialog.close() }
    const onNo = () => dialog.close()
    ok.addEventListener('click', onYes)
    no.addEventListener('click', onNo)
    dialog.addEventListener('close', () => {
      ok.removeEventListener('click', onYes)
      no.removeEventListener('click', onNo)
      resolve(answer)
    }, { once: true })
    dialog.showModal()
    no.focus()
  })
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') start()

function start () {
  const $ = (id) => document.getElementById(id)
  const section = $('llm-section')
  if (!section || !$('ai-model-select')) return
  const api = window.electronAPI?.aiMesh || null
  const settingsApi = window.electronAPI?.settings || null

  // Advanced: field id and aiMesh key.
  const ADVANCED = [
    ['ai-context-length', 'contextLength'],
    ['ai-lambda', 'lambda'],
    ['ai-alpha', 'alpha'],
    ['ai-beta', 'beta'],
    ['ai-max-latency', 'maxLatencyMs'],
    ['ai-max-stage-latency', 'maxStageLatencyMs'],
    ['ai-min-trust', 'minTrust'],
    ['ai-public-topic', 'publicTopic']
  ]

  const state = {
    aiMesh: { ...AI_MESH_DEFAULTS },
    llm: { enabled: !!$('llm-enabled')?.checked, provider: $('llm-provider')?.value || '' },
    status: null,
    plan: null,
    starting: false,
    downloads: new Map(),
    // Downloads cut off before they were done, as the engine lists them.
    unfinished: [],
    recommended: null,
    search: null,
    files: new Map(),
    // Per model here without one: the file that would let it read
    // pictures, as { bytes, repo, quant }, { none: true } or { loading: true }.
    projectors: new Map(),
    panelOpen: false,
    importing: false,
    inviteCode: '',
    // The mesh being renamed, and what is typed so far.
    renaming: null,
    renameValue: ''
  }

  let live = false
  let timer = null
  let request = 0
  let inFlight = false
  let dirty = false
  let updateTimer = null
  // Downloads cancelled here in the last few seconds, by key: a status asked
  // for before the cancel may still list them.
  const cancelled = new Map()
  const unsubscribe = []
  let panelSignature = ''
  let filesRequest = 0
  let searchRequest = 0
  let searchTimer = null
  let recommendedRequest = 0
  let publicOpened = false

  // --- Small helpers ---

  function el (tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (/^on[a-z]+$/.test(key) && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : String(value))
    }
    for (const child of children.flat()) {
      if (child !== null && child !== undefined && child !== false) node.append(child)
    }
    return node
  }

  function setText (id, text) {
    const node = $(id)
    if (node && node.textContent !== text) node.textContent = text
  }

  // A device's details, joined by dots, its lending in green or red.
  function detailNodes (parts) {
    const nodes = []
    for (const part of Array.isArray(parts) ? parts : []) {
      if (nodes.length) nodes.push(' \u00b7 ')
      if (typeof part?.lends === 'boolean') nodes.push(el('span', { class: part.lends ? 'aim-lend-on' : 'aim-lend-off', text: part.text }))
      else if (part?.mark) nodes.push(el('span', { class: 'aim-marked', text: part.text }))
      else nodes.push(String(part?.text ?? ''))
    }
    return nodes
  }

  function toast (message, type = 'success') {
    if (typeof window.showSettingsSavedMessage === 'function') window.showSettingsSavedMessage(message, type)
  }

  // A field the person is typing in, or left with a value we refused, keeps
  // what they typed.
  function untouched (input) {
    return input && document.activeElement !== input && input.getAttribute('aria-invalid') !== 'true'
  }

  function setField (id, value) {
    const input = $(id)
    if (untouched(input) && input.value !== String(value)) input.value = String(value)
  }

  function setChecked (id, checked) {
    const input = $(id)
    if (input && input.checked !== !!checked) input.checked = !!checked
  }

  async function copyText (text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch (_) {}
    }
    const scratch = document.createElement('textarea')
    scratch.value = text
    scratch.setAttribute('readonly', '')
    scratch.style.position = 'fixed'
    scratch.style.opacity = '0'
    document.body.appendChild(scratch)
    try {
      scratch.select()
      return document.execCommand('copy')
    } catch (_) {
      return false
    } finally {
      scratch.remove()
    }
  }

  async function copyFrom (button, text, errorId) {
    if (!text) return
    const before = button.textContent
    if (await copyText(text)) {
      button.textContent = 'Copied'
      setTimeout(() => { button.textContent = before }, 1500)
    } else {
      setText(errorId, 'Could not copy it. Select the text and copy it yourself.')
    }
  }

  function localModels () {
    return (Array.isArray(state.status?.models) ? state.status.models : []).filter((m) => m && m.local && typeof m.id === 'string')
  }

  function localNames () {
    return new Set(localModels().map((m) => m.name).filter(Boolean))
  }

  function localIds () {
    return new Set(localModels().map((m) => m.id.toLowerCase()))
  }

  // --- Settings ---

  // Typed values that could not be used, by field, shown under their group
  // until each is fixed.
  const fieldErrors = new Map()

  function showErrors (errorId) {
    const messages = [...fieldErrors.values()].filter((e) => e.errorId === errorId).map((e) => e.message)
    setText(errorId, messages.join(' '))
    if (errorId === 'ai-api-error') renderApi()
  }

  // The saved aiMesh settings, read once (and again by a save or a status
  // when that failed), and each change saved as the whole object.
  const meshSettings = createAiMeshSettings({
    get: settingsApi?.get ? (key) => settingsApi.get(key) : null,
    set: settingsApi?.set ? (key, value) => settingsApi.set(key, value) : null,
    onchange: (value) => {
      state.aiMesh = value
      render()
    },
    onerror: (err) => console.warn('Could not read the AI mesh settings:', err)
  })

  function saveAiMesh (patch, errorId) {
    for (const [key, value] of Object.entries(patch)) {
      const problem = checkAiMeshValue(key, value)
      if (problem) {
        setText(errorId, problem)
        render()
        return Promise.resolve(false)
      }
    }
    showErrors(errorId)
    return meshSettings.save(patch).then(() => {
      toast('Setting saved')
      refresh(true)
      return true
    }, (err) => {
      console.error('AI mesh setting not saved:', err)
      setText(errorId, 'Could not save that setting. Try again.')
      return false
    })
  }

  function loadAiMesh () {
    return meshSettings.load()
  }

  // The model choice is an llm setting: settings.js saves it when its hidden
  // field changes.
  function chooseModel (value) {
    const hidden = $('llm-builtin-model')
    if (!hidden || hidden.value === value) return
    hidden.value = value
    hidden.dispatchEvent(new Event('change', { bubbles: true }))
    refresh(true)
  }

  // --- Status ---

  async function refresh (force = false) {
    if (!api?.status) return
    if (inFlight && !force) {
      dirty = true
      return
    }
    const id = ++request
    inFlight = true
    dirty = false
    const slow = setTimeout(() => {
      if (id === request) {
        state.starting = true
        render()
      }
    }, 1500)
    let status
    let plan = null
    try {
      status = await api.status()
      const builtin = state.llm.provider === 'builtin' && state.llm.enabled
      if (builtin && status?.running && !status.idle && api.plan) {
        // Automatic is model 'auto', as chats ask for it: where a short
        // question would run.
        plan = await api.plan({ model: $('llm-builtin-model')?.value || 'auto' }).catch(() => null)
      }
    } catch (err) {
      status = { running: false, error: cleanError(err) }
    }
    clearTimeout(slow)
    if (id !== request) return
    inFlight = false
    state.starting = false
    state.status = status && typeof status === 'object' ? status : null
    state.plan = plan
    if (state.status?.running) {
      const now = Date.now()
      for (const [key, at] of cancelled) if (now - at > 10_000) cancelled.delete(key)
      state.downloads = mergeDownloads(state.downloads, state.status.downloads, new Set(cancelled.keys()))
    } else if (state.status) {
      // The worker went away, and its downloads with it.
      for (const [key, entry] of state.downloads) {
        if (entry.state !== 'failed') state.downloads.delete(key)
      }
    }
    render()
    // The saved settings could not be read when the page opened: try again,
    // so the switches do not go on showing the defaults.
    if (!meshSettings.loaded) loadAiMesh()
    if (dirty && live) refresh()
  }

  // The mesh says something changed: a device came or went, a model was
  // added. A burst of them asks once.
  function onUpdate (data) {
    if (data && data.running === false) state.downloads = new Map()
    if (updateTimer) return
    updateTimer = setTimeout(() => {
      updateTimer = null
      refresh()
    }, 400)
  }

  function onDownload (event) {
    const before = state.downloads.get(downloadKey(event?.repo, event?.quant))
    state.downloads = applyDownload(state.downloads, event)
    if (event?.done && event.repo) {
      toast(`Downloaded ${downloadTitle(before || event)}`)
      refresh(true)
    }
    // One that ended, either way, may leave an unfinished download or end one.
    if (event?.done || event?.error) loadUnfinished()
    renderDownloads()
    renderPanel()
    renderModels()
  }

  let unfinishedRequest = 0
  function loadUnfinished () {
    if (!api?.unfinished) return
    const mine = ++unfinishedRequest
    api.unfinished().then((list) => {
      if (mine !== unfinishedRequest) return
      state.unfinished = Array.isArray(list) ? list : []
      renderUnfinished()
    }, () => {})
  }

  // Live while the section shows: events, and a fresh status every 5 s.
  function updateLive () {
    const want = section.classList.contains('active') && document.visibilityState === 'visible' && !!api
    if (want === live) return
    live = want
    if (live) {
      try {
        if (api.onUpdate) unsubscribe.push(api.onUpdate(onUpdate))
        if (api.onDownload) unsubscribe.push(api.onDownload(onDownload))
      } catch (err) {
        console.warn('AI mesh events not available:', err)
      }
      refresh(true)
      loadUnfinished()
      timer = setInterval(() => refresh(), 5000)
    } else {
      for (const off of unsubscribe.splice(0)) {
        try { if (typeof off === 'function') off() } catch (_) {}
      }
      clearInterval(timer)
      timer = null
      clearTimeout(updateTimer)
      updateTimer = null
      // Answers on their way are dropped; the next visit asks again, and the
      // engine's list of downloads comes with it.
      request++
      inFlight = false
      state.starting = false
      state.downloads = new Map()
    }
  }

  // --- Drawing ---

  function render () {
    renderVisibility()
    renderModels()
    renderDownloads()
    renderUnfinished()
    renderPanel()
    renderApi()
    renderMesh()
    renderMeshMemory()
  }

  // Who can read this computer's memory, under its switch in LLM Memory.
  function renderMeshMemory () {
    setText('llm-mesh-memory-hint', meshMemoryText({ on: !!$('llm-mesh-memory')?.checked, meshOn: !!state.aiMesh.enabled, status: state.status }))
  }

  function renderVisibility () {
    const mesh = $('ai-mesh')
    // Only while AI is on: with AI off the mesh is off too, and nothing of it
    // shows (src/llm/mesh.js stops it).
    if (mesh) mesh.hidden = !state.llm.enabled
    const unavailable = $('ai-unavailable')
    if (unavailable) unavailable.hidden = !!api
  }

  function renderModels () {
    const status = state.status
    // Idle, the engine is not running and nobody asked it anything. With the
    // local API on that means there is no model (src/llm/mesh.js shouldRun);
    // with it off the models are not known until the engine starts.
    const unknown = !!status?.idle && state.aiMesh.api === false
    const known = !!status && !status.error && !unknown

    const select = $('ai-model-select')
    const saved = $('llm-builtin-model')?.value || ''
    const { options, selected } = modelOptions(status?.models, saved, { known })
    const signature = JSON.stringify(options)
    if (select.dataset.signature !== signature) {
      select.replaceChildren(...options.map((o) => new Option(o.label, o.value)))
      select.dataset.signature = signature
    }
    if (select.value !== selected) select.value = selected

    let hint = ''
    if (state.starting) hint = 'Starting the built-in engine...'
    else if (!status) hint = api ? 'Loading...' : ''
    else if (status.error) hint = ''
    else if (unknown) hint = 'The built-in engine starts with the first chat.'
    else if (state.plan) hint = planText(state.plan)
    else if (localModels().length === 0 && !(status.models || []).length) hint = 'No model yet. Choose Get models to download one.'
    setText('ai-model-hint', hint)
    let engineError = ''
    if (status?.error) {
      const why = plainName(String(status.error), 300)
      engineError = status.running ? why : `The built-in engine is not running: ${why}`
    }
    setText('ai-engine-error', engineError)

    const list = $('ai-model-list')
    const models = localModels()
    const failed = !!status?.error && models.length === 0
    for (const m of models) if (!m.vision && !state.projectors.has(m.id)) checkProjector(m.id)
    const adding = (m) => {
      const p = state.projectors.get(m.id)
      const d = p?.repo ? state.downloads.get(downloadKey(p.repo, p.quant)) : null
      return !!d && d.state !== 'failed'
    }
    const listSignature = JSON.stringify([!!status, unknown, failed, models.map((m) => [m.id, m.name, m.bytes, !!m.vision, state.projectors.get(m.id) || null, adding(m)])])
    if (list.dataset.signature !== listSignature) {
      list.dataset.signature = listSignature
      if (unknown) {
        list.replaceChildren(el('div', { class: 'aim-item' },
          el('div', { class: 'aim-empty aim-item-text', text: 'The built-in engine is not running, so its models are not listed.' }),
          el('button', { type: 'button', class: 'btn btn-secondary', text: 'Show models', onclick: (event) => wake(event.currentTarget) })
        ))
      } else if (failed) {
        // Its models are not known, not missing.
        list.replaceChildren(el('div', { class: 'aim-empty', text: 'The models show here once the built-in engine runs.' }))
      } else if (models.length === 0) {
        list.replaceChildren(el('div', { class: 'aim-empty', text: status ? 'No models on this computer yet.' : '' }))
      } else {
        list.replaceChildren(...models.map((m) => {
          // A model that can read pictures once its picture file is here.
          const p = state.projectors.get(m.id)
          const more = !m.vision && p?.bytes > 0
          return el('div', { class: 'aim-item' },
            el('div', { class: 'aim-item-text' },
              el('div', { class: 'aim-item-title', text: modelLabel(m) }),
              el('div', { class: 'aim-item-desc', text: m.vision ? `${formatBytes(m.bytes)} · Reads pictures` : formatBytes(m.bytes) })
            ),
            more
              ? el('button', {
                type: 'button',
                class: 'btn btn-secondary',
                text: adding(m) ? 'Adding...' : `Read pictures (+${formatBytes(p.bytes)})`,
                title: 'Download the file this model needs to read pictures',
                disabled: adding(m),
                onclick: () => addProjector(m)
              })
              : null,
            el('button', { type: 'button', class: 'btn btn-secondary aim-btn-danger', text: 'Delete', onclick: () => deleteModel(m) })
          )
        }))
      }
    }
    const importButton = $('ai-import')
    importButton.disabled = state.importing || !api
    importButton.textContent = state.importing ? 'Adding...' : 'Use a .gguf file'
  }

  // Downloads update in place: rebuilding the rows four times a second would
  // take the focus off their Cancel buttons.
  const downloadRows = new Map()

  function renderDownloads () {
    const box = $('ai-downloads')
    const row = $('ai-downloads-row')
    for (const [key, node] of downloadRows) {
      if (!state.downloads.has(key)) {
        node.remove()
        downloadRows.delete(key)
      }
    }
    for (const [key, entry] of state.downloads) {
      let node = downloadRows.get(key)
      if (!node) {
        const cancel = el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel' })
        cancel.addEventListener('click', () => cancelDownload(key))
        node = el('div', { class: 'aim-download' },
          el('div', { class: 'aim-item' },
            el('div', { class: 'aim-item-text' },
              el('div', { class: 'aim-item-title' }),
              el('div', { class: 'aim-item-desc' })
            ),
            cancel
          ),
          el('div', { class: 'aim-progress' }, el('div', { class: 'aim-progress-fill' }))
        )
        downloadRows.set(key, node)
        box.append(node)
      }
      const failed = entry.state === 'failed'
      node.classList.toggle('failed', failed)
      node.querySelector('.aim-item-title').textContent = downloadTitle(entry)
      const desc = node.querySelector('.aim-item-desc')
      desc.textContent = downloadText(entry)
      if (failed) desc.setAttribute('role', 'alert')
      else desc.removeAttribute('role')
      node.querySelector('.aim-progress').hidden = failed
      node.querySelector('.aim-progress-fill').style.width = `${downloadPercent(entry)}%`
      const button = node.querySelector('button')
      // An import cannot be stopped from here; a failed download is dismissed.
      button.hidden = !entry.repo && !failed
      button.textContent = failed ? 'Dismiss' : 'Cancel'
    }
    row.hidden = state.downloads.size === 0
    renderUnfinished()
  }

  // Unfinished downloads, each with Resume, which picks it up where it
  // stopped, and Delete, which deletes what came.
  function renderUnfinished () {
    const box = $('ai-unfinished')
    const row = $('ai-unfinished-row')
    if (!box || !row) return
    const rows = unfinishedRows(state.unfinished, state.downloads)
    const signature = JSON.stringify(rows)
    if (box.dataset.signature !== signature) {
      box.dataset.signature = signature
      box.replaceChildren(...rows.map((u) => {
        const resume = el('button', { type: 'button', class: 'btn btn-primary', text: 'Resume' })
        resume.addEventListener('click', () => {
          setText('ai-unfinished-error', '')
          // Downloading now: it shows there, and is listed here again only
          // if it stops before it is done.
          state.unfinished = state.unfinished.filter((x) => x?.id !== u.id)
          startDownload(u.repo, u.quant)
        })
        const remove = el('button', { type: 'button', class: 'btn btn-secondary aim-btn-danger', text: 'Delete' })
        remove.addEventListener('click', () => discardUnfinished(u))
        return el('div', { class: 'aim-item' },
          el('div', { class: 'aim-item-text' },
            el('div', { class: 'aim-item-title', text: downloadTitle(u) }),
            el('div', { class: 'aim-item-desc', text: unfinishedText(u) })
          ),
          el('div', { class: 'aim-actions' }, resume, remove)
        )
      }))
    }
    row.hidden = rows.length === 0
  }

  async function discardUnfinished (u) {
    setText('ai-unfinished-error', '')
    try {
      if (!(await api.discard(u.id))) setText('ai-unfinished-error', 'That download could not be deleted. It may have started again.')
    } catch (err) {
      setText('ai-unfinished-error', cleanError(err))
    }
    loadUnfinished()
  }

  function actionCell (row, onDownload) {
    if (row.action === 'download') {
      return el('button', { type: 'button', class: 'btn btn-primary', text: 'Download', onclick: onDownload })
    }
    return el('span', { class: 'aim-item-state', text: actionText(row.action) })
  }

  function renderPanel () {
    const panel = $('ai-models-panel')
    panel.hidden = !state.panelOpen
    $('ai-get-models').setAttribute('aria-expanded', String(state.panelOpen))
    if (!state.panelOpen) return
    const names = localNames()
    const ids = localIds()
    const here = { localIds: ids, localNames: names, downloads: state.downloads }
    const busy = [...state.downloads].map(([key, entry]) => [key, entry.state])
    const signature = JSON.stringify([state.recommended, state.search, [...state.files], [...ids], [...names], busy])
    if (signature === panelSignature) return
    panelSignature = signature

    // Recommended starter models
    const rec = state.recommended
    const cards = $('ai-recommended')
    if (!rec || rec.loading) {
      cards.replaceChildren(el('div', { class: 'aim-empty', text: 'Loading...' }))
    } else if (rec.error) {
      cards.replaceChildren(el('div', { class: 'aim-error', role: 'alert', text: rec.error }))
    } else if (!rec.list.length) {
      cards.replaceChildren(el('div', { class: 'aim-empty', text: 'None of the starter models fits this computer. Search for a smaller one.' }))
    } else {
      cards.replaceChildren(...rec.list.filter(Boolean).slice(0, RECOMMENDED_SHOWN).map((m) => {
        const file = typeof m.file === 'string' ? m.file.replace(/\.gguf$/i, '') : ''
        const [row] = quantRows(m.repo, { quants: [{ quant: m.quant, name: file, sha256: m.sha256, bytes: m.bytes, complete: true, fit: m.fit }], projector: { bytes: m.projector } }, here)
        const why = plainName(m.why, 200)
        const size = row.sizeText
        return el('div', { class: 'aim-card' },
          el('div', { class: 'aim-card-head' },
            el('div', { class: 'aim-item-title', text: modelLabel(m) }),
            row.fitText ? el('span', { class: `aim-fit aim-fit-${row.fit}`, text: row.fitText }) : null
          ),
          el('div', { class: 'aim-item-desc', text: why ? `${size} · ${why}` : size }),
          el('div', { class: 'aim-card-action' }, actionCell(row, () => startDownload(m.repo, m.quant, row.fit)))
        )
      }))
    }

    // Search results, each opening to its quantizations. A result that had
    // the focus keeps it through the redraw.
    const results = $('ai-search-results')
    const focused = results.contains(document.activeElement) ? document.activeElement.closest('.aim-result')?.dataset.repo : null
    const search = state.search
    if (!search) {
      results.replaceChildren()
    } else if (search.loading) {
      results.replaceChildren(el('div', { class: 'aim-empty', text: 'Searching...' }))
    } else if (search.error) {
      results.replaceChildren(el('div', { class: 'aim-error', role: 'alert', text: search.error }))
    } else if (!search.results.length) {
      results.replaceChildren(el('div', { class: 'aim-empty', text: 'No GGUF models found.' }))
    } else {
      results.replaceChildren(...search.results.filter((r) => r && typeof r.repo === 'string').map((r) => {
        const files = state.files.get(r.repo)
        const open = !!files?.open
        const head = el('button', { type: 'button', class: 'aim-result-head', 'aria-expanded': String(open) },
          el('span', { class: 'aim-result-name', text: plainName(r.repo, 200) }),
          el('span', { class: 'aim-item-desc', text: `${formatCount(r.downloads)} downloads${r.gated ? ' · Needs a Hugging Face login' : ''}` })
        )
        head.addEventListener('click', () => toggleRepo(r.repo))
        const body = el('div', { class: 'aim-result-body', hidden: !open })
        if (open) {
          if (files.loading) {
            body.append(el('div', { class: 'aim-empty', text: 'Loading...' }))
          } else if (files.error) {
            body.append(el('div', { class: 'aim-error', role: 'alert', text: files.error }))
          } else {
            const rows = quantRows(r.repo, files.data, here)
            if (!rows.length) body.append(el('div', { class: 'aim-empty', text: 'This repository has no GGUF model files.' }))
            else {
              body.append(el('div', { class: 'aim-quant aim-quant-head' },
                el('span', { text: 'Compression type' }),
                el('span', { text: 'Model size' }),
                el('span'),
                el('span')
              ))
            }
            for (const row of rows) {
              body.append(el('div', { class: 'aim-quant' },
                el('span', { class: 'aim-quant-name', text: row.label }),
                el('span', { class: 'aim-item-desc', text: row.sizeText }),
                row.fitText ? el('span', { class: `aim-fit aim-fit-${row.fit}`, text: row.fitText }) : el('span'),
                actionCell(row, () => startDownload(r.repo, row.quant, row.fit))
              ))
            }
          }
        }
        const result = el('div', { class: 'aim-result' }, head, body)
        result.dataset.repo = r.repo
        return result
      }))
      // Without moving the page: a download's progress redraws this list.
      if (focused) [...results.children].find((node) => node.dataset.repo === focused)?.querySelector('.aim-result-head')?.focus({ preventScroll: true })
    }
  }

  function renderApi () {
    const on = state.aiMesh.api !== false
    setChecked('ai-api-enabled', on)
    $('ai-api-details').hidden = !on
    const address = apiShownAddress(state.status, state.aiMesh) || ''
    setText('ai-api-url', address)
    $('ai-api-copy').disabled = !address
    setField('ai-api-port', state.aiMesh.apiPort)
    const problem = apiProblem(state.status, state.aiMesh)
    // One message at a time: a port typed wrong says so, not the port
    // before it as well.
    setText('ai-api-problem', fieldErrors.has('ai-api-port') ? '' : problem || '')
    let note = ''
    if (on && !problem && state.status && !state.status.api?.url) {
      note = state.status.idle ? 'It starts once PeerSky has a model to run.' : 'Not running yet.'
    }
    setText('ai-api-note', note)
  }

  // A mesh joined with a secret the app supplies has no code to give out
  // and nothing to leave.
  function meshActions (mesh, title) {
    if (mesh.linked) return null
    if (state.renaming === mesh.id) {
      return el('div', { class: 'aim-actions' },
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Save', onclick: (event) => rename(mesh.id, event.currentTarget) }),
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onclick: () => startRename(null) })
      )
    }
    return el('div', { class: 'aim-actions' },
      el('button', { type: 'button', class: 'btn btn-primary', text: 'Add a device', onclick: (event) => invite(mesh.id, event.currentTarget) }),
      el('button', { type: 'button', class: 'btn btn-secondary', text: 'Rename', onclick: () => startRename(mesh) }),
      el('button', { type: 'button', class: 'btn btn-secondary aim-btn-danger', text: 'Leave mesh', onclick: (event) => leave(mesh.id, title, event.currentTarget) })
    )
  }

  // Prefer, Auto or Never use, for any device but this computer.
  function markMenu (d, errorId) {
    if (typeof d.id !== 'string' || !DEVICE_ID.test(d.id)) return null
    return el('select', { class: 'aim-select aim-mark', 'aria-label': `Use of ${d.name}`, title: MARK_HINT, onchange: (event) => mark(d.id, event.currentTarget, errorId) },
      ...DEVICE_MARKS.map((m) => el('option', { value: m.value, text: m.label, selected: (d.mark || 'normal') === m.value })))
  }

  function deviceRow (d, errorId = 'ai-mesh-error') {
    return el('div', { class: d.offline ? 'aim-item aim-device aim-offline' : 'aim-item aim-device' },
      el('span', { class: d.self ? 'aim-dot self' : 'aim-dot', 'aria-hidden': 'true' }),
      el('div', { class: 'aim-item-text' },
        el('div', { class: 'aim-item-title', text: d.name }),
        el('div', { class: 'aim-item-desc' }, ...detailNodes(d.parts))
      ),
      el('div', { class: 'aim-device-state' },
        el('div', { text: d.status }),
        d.latency ? el('div', { class: 'aim-item-desc', text: d.latency }) : null
      ),
      d.self ? null : markMenu(d, errorId),
      d.forget ? forgetButton(d, errorId) : null
    )
  }

  // Off this computer's list: an offline device that will not come back,
  // such as one set up again with new keys. It shows again if it connects.
  function forgetButton (d, errorId) {
    if (typeof d.id !== 'string' || !DEVICE_ID.test(d.id)) return null
    return el('button', {
      type: 'button',
      class: 'btn btn-secondary aim-forget',
      text: 'Remove',
      title: 'Takes it off this list. It shows again if it connects.',
      'aria-label': `Remove ${d.name} from this list`,
      onclick: (event) => forgetDevice(d.id, event.currentTarget, errorId)
    })
  }

  async function forgetDevice (id, button, errorId) {
    setText(errorId, '')
    button.disabled = true
    try {
      await api.forgetDevice(id)
      toast('Removed from this list')
    } catch (err) {
      setText(errorId, cleanError(err))
      button.disabled = false
    } finally {
      refresh(true)
    }
  }

  // The search and the page of each long device list: by mesh id, and
  // 'public' for the strangers' devices.
  const lists = new Map()
  function listAt (key) {
    if (!lists.has(key)) lists.set(key, { query: '', page: 0 })
    return lists.get(key)
  }

  // The view of a list as searched and paged now, the page kept in range.
  function viewOf (key, devices) {
    const at = listAt(key)
    const view = listView(devices, at)
    at.page = view.page
    return view
  }

  // A device list: its rows and, when it is long, a search box above them
  // and page buttons below. label names the list for screen readers.
  function listParts (key, view, label, row) {
    const list = el('div', { class: 'aim-list' }, ...view.rows.map(row))
    if (!view.long) return [list]
    const at = listAt(key)
    const turn = (step) => () => { at.page = Math.max(0, at.page + step); renderMesh() }
    return [
      el('div', { class: 'aim-list-tools' },
        el('input', {
          type: 'search',
          class: 'aim-input aim-list-search',
          value: at.query,
          maxlength: '64',
          placeholder: 'Search by name or model',
          'aria-label': `Search ${label}`,
          autocomplete: 'off',
          spellcheck: 'false',
          oninput: (event) => { at.query = event.target.value; at.page = 0; renderMesh() }
        }),
        el('span', { class: 'aim-list-found', role: 'status', text: foundText(view) })
      ),
      list,
      el('div', { class: 'aim-pager', hidden: view.pages <= 1 },
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Previous', 'aria-label': `Previous page of ${label}`, 'aria-disabled': String(view.page === 0), onclick: turn(-1) }),
        el('span', { class: 'aim-pager-range', 'aria-live': 'polite', text: rangeText(view) }),
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Next', 'aria-label': `Next page of ${label}`, 'aria-disabled': String(view.page >= view.pages - 1), onclick: turn(1) })
      )
    ]
  }

  // A device list in a box of its own, the public mesh's: drawn whole when it
  // turns long or short, else only what changed, and not under an open menu.
  function drawList (box, key, view, label, errorId) {
    const row = (d) => deviceRow(d, errorId)
    const shape = String(view.long)
    const signature = JSON.stringify([view.rows, view.page, view.pages, view.found, view.query])
    if (box.dataset.shape !== shape) {
      box.dataset.shape = shape
      box.dataset.signature = signature
      box.replaceChildren(...listParts(key, view, label, row))
    } else if (box.dataset.signature !== signature && !menuOpen(box)) {
      box.dataset.signature = signature
      drawRows(box, view, row)
    }
  }

  // A device's menu is open: its list is not drawn again under it.
  function menuOpen (list) {
    const active = document.activeElement
    return !!(active && active.tagName === 'SELECT' && list.contains(active))
  }

  async function mark (id, select, errorId) {
    setText(errorId, '')
    select.disabled = true
    try {
      await api.mark(id, select.value)
      toast('Setting saved')
    } catch (err) {
      setText(errorId, cleanError(err))
    } finally {
      select.disabled = false
      select.blur()
      refresh(true)
    }
  }

  // One mesh: its name (or the box to rename it), what it is, its actions,
  // then its devices.
  function meshCard (card) {
    const { mesh, title, view } = card
    let heading
    if (state.renaming === mesh.id) {
      heading = el('input', {
        type: 'text',
        class: 'aim-input aim-name-input',
        maxlength: String(MESH_NAME_MAX),
        value: state.renameValue,
        'aria-label': `New name for ${title}`,
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: (event) => { state.renameValue = event.target.value },
        onkeydown: (event) => {
          if (event.key === 'Enter') rename(mesh.id, null)
          else if (event.key === 'Escape') startRename(null)
        }
      })
    } else {
      heading = el('div', { class: 'aim-item-title', text: title })
    }
    return el('div', { class: 'aim-mesh-card' },
      el('div', { class: 'aim-item' },
        el('div', { class: 'aim-item-text' },
          heading,
          mesh.linked ? el('div', { class: 'aim-item-desc', text: 'Linked with your devices' }) : null
        ),
        meshActions(mesh, title)
      ),
      ...listParts(mesh.id, view, `the devices of ${title}`, (d) => deviceRow(d))
    )
  }

  function leftRow (mesh) {
    const title = plainName(mesh.name) || 'Unnamed mesh'
    return el('div', { class: 'aim-item' },
      el('div', { class: 'aim-item-text' },
        el('div', { class: 'aim-item-title', text: title }),
        el('div', { class: 'aim-item-desc', text: leftText(mesh.leftAt) })
      ),
      el('div', { class: 'aim-actions' },
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Rejoin', onclick: (event) => rejoin(mesh.id, title, event.currentTarget) }),
        el('button', { type: 'button', class: 'btn btn-secondary aim-btn-danger', text: 'Forget', onclick: (event) => forget(mesh.id, title, event.currentTarget) })
      )
    )
  }

  function renderMesh () {
    const m = state.aiMesh
    const status = state.status
    setChecked('ai-mesh-enabled', m.enabled)
    $('ai-mesh-body').hidden = !m.enabled
    $('ai-lending').hidden = !m.enabled
    $('ai-public-box').hidden = !m.enabled

    setText('ai-mesh-hint', meshHint(m.publicUse))

    const meshes = Array.isArray(status?.meshes) ? status.meshes.filter((x) => x && typeof x.id === 'string') : []
    let note = ''
    if (m.enabled) {
      // Idle: a status from before the mesh was turned on; the engine is on
      // its way up.
      if (state.starting || status?.idle) note = 'Starting...'
      else if (!status) note = 'Loading...'
    }
    setText('ai-mesh-note', note)
    setText('ai-mesh-status-error', m.enabled && status?.error ? plainName(String(status.error), 300) : '')

    const left = (Array.isArray(status?.left) ? status.left : []).filter((x) => x && typeof x.id === 'string')
    const ready = !!status && !status.idle && !status.error
    $('ai-mesh-none').hidden = !ready || meshes.length > 0
    $('ai-mesh-joined').hidden = !ready || meshes.length === 0
    $('ai-mesh-add').hidden = !ready
    $('ai-mesh-left').hidden = !ready || left.length === 0
    if (ready && meshes.length > 0) {
      if (state.renaming && !meshes.some((x) => x.id === state.renaming)) state.renaming = null
      setText('ai-mesh-summary', meshSummary(meshDevices(status, { name: m.name })))
      const cards = meshes.map((mesh, index) => {
        const devices = meshDevicesFor(status, mesh.id, { name: m.name })
        return { mesh, title: meshName(mesh, index, meshes.length), devices, view: viewOf(mesh.id, devices) }
      })
      drawMeshList($('ai-mesh-list'), cards, state.renaming, { card: meshCard, device: (d) => deviceRow(d), hold: menuOpen($('ai-mesh-list')) })
    }
    if (ready && left.length > 0) {
      const box = $('ai-left-list')
      const signature = JSON.stringify(left.map((x) => [x.id, x.name, x.leftAt]))
      if (box.dataset.signature !== signature) {
        box.dataset.signature = signature
        box.replaceChildren(...left.map(leftRow))
      }
    }

    // Lending
    setChecked('ai-share', m.share)
    const limit = $('ai-memory-limit')
    if (untouched(limit)) {
      const value = String(m.memoryLimitGB)
      // Auto, then only sizes this computer can lend.
      const sizes = lendSizes(status, m.memoryLimitGB)
      const wanted = ['0', ...sizes.map(String)]
      if ([...limit.options].map((o) => o.value).join() !== wanted.join()) {
        limit.replaceChildren(new Option('Auto', '0'), ...sizes.map((gb) => new Option(`${gb} GB`, String(gb))))
      }
      if (limit.value !== value) limit.value = value
    }
    setChecked('ai-plugged-in', m.pluggedInOnly)
    setText('ai-plugged-in-hint', m.pluggedInOnly
      ? 'Stops lending while this computer is on battery.'
      : '\u26A0\uFE0F Lends on battery too, which may drain your battery.')
    setField('ai-device-name', m.name)
    const nameInput = $('ai-device-name')
    const placeholder = plainName(status?.device) || 'This computer'
    if (nameInput.placeholder !== placeholder) nameInput.placeholder = placeholder
    const lend = lendNote(m, status)
    setText('ai-share-note', lend.text)
    const shareNoteEl = $('ai-share-note')
    shareNoteEl.classList.toggle('aim-lend-on', lend.state === 'on')
    shareNoteEl.classList.toggle('aim-lend-off', lend.state === 'off')

    // Public mesh
    setChecked('ai-public-use', m.publicUse)
    setChecked('ai-public-serve', m.publicServe)
    const details = $('ai-public')
    if (!publicOpened && meshSettings.loaded) {
      publicOpened = true
      if (m.publicUse || m.publicServe) details.open = true
    }
    // With the public mesh on: how many devices this computer sees there,
    // and each of them, to prefer or never use.
    const publicOn = (m.publicUse || m.publicServe) && !!status?.public?.connected
    setText('ai-public-note', publicOn ? publicText(status.public) : '')
    const strangers = publicOn ? publicDevices(status) : []
    const box = $('ai-public-list')
    box.hidden = strangers.length === 0
    drawList(box, 'public', viewOf('public', strangers), 'the strangers\' devices', 'ai-public-error')

    // Advanced
    const mode = $('ai-mode')
    if (untouched(mode) && mode.value !== m.mode) mode.value = m.mode
    for (const [id, key] of ADVANCED) setField(id, m[key])
  }

  // --- Models ---

  // With the local API and the AI mesh off, the engine starts with the first
  // chat. Asking it where a chat would run starts it now, and then it lists
  // its models.
  async function wake (button) {
    if (!api?.plan) return
    button.disabled = true
    state.starting = true
    renderModels()
    try {
      await api.plan({ model: $('llm-builtin-model')?.value || undefined })
    } catch (err) {
      // A start that failed shows in the status, under the model.
      console.warn('The built-in engine did not start:', err)
    }
    button.disabled = false
    refresh(true)
  }

  async function openPanel (open) {
    state.panelOpen = open
    panelSignature = ''
    renderPanel()
    if (open && (!state.recommended || state.recommended.error)) loadRecommended()
    if (open) $('ai-search')?.focus()
  }

  async function loadRecommended () {
    const id = ++recommendedRequest
    state.recommended = { loading: true }
    renderPanel()
    try {
      const list = await api.recommended()
      if (id !== recommendedRequest) return
      state.recommended = { list: Array.isArray(list) ? list.filter((m) => m && typeof m.repo === 'string') : [] }
    } catch (err) {
      if (id !== recommendedRequest) return
      state.recommended = { error: cleanError(err) }
    }
    renderPanel()
  }

  async function runSearch (raw) {
    const query = String(raw || '').trim().slice(0, 100)
    const id = ++searchRequest
    if (!query) {
      state.search = null
      renderPanel()
      return
    }
    state.search = { query, loading: true }
    renderPanel()
    try {
      const results = await api.searchModels(query)
      if (id !== searchRequest) return
      state.search = { query, results: Array.isArray(results) ? results : [] }
      state.files = new Map()
    } catch (err) {
      if (id !== searchRequest) return
      state.search = { query, error: cleanError(err) }
    }
    renderPanel()
  }

  function clearSearch () {
    clearTimeout(searchTimer)
    searchRequest++
    const input = $('ai-search')
    if (input) input.value = ''
    state.search = null
    state.files = new Map()
  }

  async function toggleRepo (repo) {
    const files = state.files.get(repo)
    if (files?.open) {
      state.files.set(repo, { ...files, open: false })
      renderPanel()
      return
    }
    if (files?.data) {
      state.files.set(repo, { ...files, open: true })
      renderPanel()
      return
    }
    const id = ++filesRequest
    state.files.set(repo, { open: true, loading: true, id })
    renderPanel()
    let next
    try {
      const data = await api.modelFiles(repo)
      next = { data: data && typeof data === 'object' ? data : { quants: [] } }
    } catch (err) {
      next = { error: cleanError(err) }
    }
    const now = state.files.get(repo)
    if (!now || now.id !== id) return
    state.files.set(repo, { open: now.open, id, ...next })
    renderPanel()
  }

  async function startDownload (repo, quant, fit = null) {
    if (!api?.download) return
    if (fit === 'too-big' && !(await askFirst({ title: 'Download it anyway?', text: 'This model is too big for this computer and your mesh, so it may not run.', yes: 'Download anyway', danger: false }))) return
    if (fit === 'mesh' && !(await askFirst({ title: 'Download it anyway?', text: 'This model is too big for this computer alone. It runs split across your devices, which is slower, and each device needs enough free memory for its part.', yes: 'Download anyway', danger: false }))) return
    setText('ai-panel-error', '')
    state.downloads = applyDownload(state.downloads, { repo, quant, received: 0, total: 0 })
    // The search has done its job: it clears and its lists close, ready for
    // the next model without reloading the page.
    clearSearch()
    renderDownloads()
    renderPanel()
    showDownload()
    try {
      await api.download({ repo, quant: quant || '' })
    } catch (err) {
      state.downloads = applyDownload(state.downloads, { repo, quant, error: { message: cleanError(err) } })
      renderDownloads()
      renderPanel()
    }
  }

  // The new download's row, up in Downloading, comes into view.
  function showDownload () {
    const row = $('ai-downloads-row')
    if (row.hidden) return
    const box = row.getBoundingClientRect()
    if (box.top >= 0 && box.bottom <= window.innerHeight) return
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' })
  }

  async function cancelDownload (key) {
    const entry = state.downloads.get(key)
    if (!entry) return
    const next = new Map(state.downloads)
    next.delete(key)
    state.downloads = next
    renderDownloads()
    renderPanel()
    if (entry.state === 'failed' || !entry.repo) return
    cancelled.set(key, Date.now())
    try {
      await api.cancel({ repo: entry.repo, quant: entry.quant || '' })
    } catch (err) {
      setText('ai-models-error', cleanError(err))
    }
    // Cancel deletes what came: it is not unfinished either.
    loadUnfinished()
  }

  // Whether a model here can get a file to read pictures: asked once per
  // model while the page is open, and Hugging Face once per model ever.
  function checkProjector (id) {
    if (!api?.projector || state.projectors.has(id)) return
    state.projectors.set(id, { loading: true })
    api.projector(id).then(
      (p) => state.projectors.set(id, p && p.bytes > 0 ? { bytes: p.bytes, repo: p.repo, quant: p.quant } : { none: true }),
      () => state.projectors.set(id, { none: true })
    ).finally(() => renderModels())
  }

  async function addProjector (model) {
    const p = state.projectors.get(model.id)
    if (!api?.addProjector || !(p?.bytes > 0)) return
    setText('ai-models-error', '')
    state.downloads = applyDownload(state.downloads, { repo: p.repo, quant: p.quant, received: 0, total: 0 })
    renderDownloads()
    renderModels()
    showDownload()
    try {
      await api.addProjector(model.id)
    } catch (err) {
      state.downloads = applyDownload(state.downloads, { repo: p.repo, quant: p.quant, error: { message: cleanError(err) } })
      renderDownloads()
      renderModels()
    }
  }

  async function deleteModel (model) {
    const label = modelLabel(model)
    // The store deletes what it downloaded and leaves an imported file alone.
    if (!(await askFirst({ title: `Delete ${label}?`, text: 'Files PeerSky downloaded are removed. A file you added yourself stays where it is.', yes: 'Delete' }))) return
    setText('ai-models-error', '')
    try {
      await api.remove(model.id)
      if ($('llm-builtin-model')?.value === model.id) chooseModel('')
      toast(`Deleted ${label}`)
    } catch (err) {
      setText('ai-models-error', cleanError(err))
    }
    refresh(true)
  }

  async function importModel () {
    if (!api?.importModel || state.importing) return
    state.importing = true
    setText('ai-models-error', '')
    renderModels()
    try {
      const entry = await api.importModel()
      if (entry) toast(`Added ${modelLabel(entry)}`)
    } catch (err) {
      setText('ai-models-error', cleanError(err))
    } finally {
      state.importing = false
      const next = new Map(state.downloads)
      next.delete('import')
      state.downloads = next
      renderDownloads()
      renderModels()
      refresh(true)
    }
  }

  // --- The mesh ---

  async function create (button) {
    setText('ai-mesh-error', '')
    button.disabled = true
    const input = $('ai-mesh-create-name')
    const meshes = Array.isArray(state.status?.meshes) ? state.status.meshes : []
    try {
      const made = await api.create(plainName(input.value, MESH_NAME_MAX) || defaultMeshName(meshes))
      input.value = ''
      await refresh(true)
      if (made?.code) openInvite(made.code)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      button.disabled = false
    }
  }

  function showJoin (show) {
    $('ai-join').hidden = !show
    $('ai-mesh-add-row').hidden = show
    if (show) $('ai-join-code').focus()
    else $('ai-join-code').value = ''
    setText('ai-mesh-error', '')
  }

  async function paste () {
    setText('ai-mesh-error', '')
    let code = null
    try {
      code = await api.readCode()
    } catch (_) {}
    if (!code) {
      setText('ai-mesh-error', 'There is no AI mesh code on the clipboard. Copy the code your other device shows, then try again.')
      return
    }
    // Put in the box, where the person sees it, and joined with Join: the
    // clipboard may hold a code a web page put there, and the devices of a
    // mesh this computer joins can be given its prompts.
    $('ai-join-code').value = code
    $('ai-join-go').focus()
  }

  async function join () {
    const input = $('ai-join-code')
    const code = normalizeCode(input.value)
    const problem = codeProblem(code)
    if (problem) {
      setText('ai-mesh-error', problem)
      return
    }
    setText('ai-mesh-error', '')
    const button = $('ai-join-go')
    button.disabled = true
    try {
      await api.join(code)
      input.value = ''
      showJoin(false)
      toast('Joined the mesh')
      refresh(true)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      button.disabled = false
    }
  }

  async function invite (id, button) {
    setText('ai-mesh-error', '')
    if (button) button.disabled = true
    try {
      const res = await api.invite(id)
      if (res?.code) openInvite(res.code)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      if (button) button.disabled = false
    }
  }

  async function leave (id, title, button) {
    if (!(await askFirst({ title: `Leave ${title}?`, text: 'This computer disconnects from its devices. The mesh stays under Left meshes, so you can join it again there without a code.', yes: 'Leave' }))) return
    setText('ai-mesh-error', '')
    if (button) button.disabled = true
    try {
      await api.leave(id)
      toast('Left the mesh')
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      if (button) button.disabled = false
      refresh(true)
    }
  }

  function startRename (mesh) {
    state.renaming = mesh ? mesh.id : null
    state.renameValue = mesh ? plainName(mesh.name, MESH_NAME_MAX) : ''
    setText('ai-mesh-error', '')
    renderMesh()
    if (mesh) {
      const input = $('ai-mesh-list').querySelector('.aim-name-input')
      input?.focus()
      input?.select()
    }
  }

  // A name for this computer only: the other devices keep theirs.
  async function rename (id, button) {
    if (button) button.disabled = true
    setText('ai-mesh-error', '')
    try {
      await api.rename(id, plainName(state.renameValue, MESH_NAME_MAX))
      state.renaming = null
      await refresh(true)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      if (button) button.disabled = false
    }
  }

  async function rejoin (id, title, button) {
    setText('ai-mesh-error', '')
    if (button) button.disabled = true
    try {
      await api.rejoin(id)
      toast(`Joined ${title} again`)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      if (button) button.disabled = false
      refresh(true)
    }
  }

  async function forget (id, title, button) {
    if (!(await askFirst({ title: `Forget ${title}?`, text: 'To join it again, you will need a code from one of its devices.', yes: 'Forget' }))) return
    setText('ai-mesh-error', '')
    if (button) button.disabled = true
    try {
      await api.forget(id)
      toast(`Forgot ${title}`)
    } catch (err) {
      setText('ai-mesh-error', cleanError(err))
    } finally {
      if (button) button.disabled = false
      refresh(true)
    }
  }

  // The invite code lives only in the open dialog: the QR, the text and
  // Copy. Closing it clears all three, and the QR elf's cache of it.
  let qrLoading = null

  function openInvite (code) {
    const dialog = $('ai-invite')
    state.inviteCode = code
    setText('ai-invite-error', '')
    setText('ai-invite-code', code)
    // The elf turns a click on its QR into a page visit to the code, so the QR
    // ignores the pointer (settings.css), as on Link Device.
    const qr = document.createElement('qr-code')
    qr.dataset.bg = 'white'
    qr.dataset.fg = 'black'
    qr.setAttribute('src', code)
    $('ai-invite-qr').replaceChildren(qr)
    if (!qrLoading) {
      qrLoading = import('peersky://static/elves/qr-code.js').catch((err) => {
        qrLoading = null
        console.warn('QR code not available:', err)
      })
    }
    if (!dialog.open) dialog.showModal()
  }

  async function forgetQr (code) {
    if (!code) return
    try {
      const elf = await import('peersky://static/elves/elf.js')
      elf.teach('qr-code', null, (known) => {
        const rest = { ...known }
        delete rest[code]
        return rest
      })
    } catch (_) {}
  }

  function clearInvite () {
    const code = state.inviteCode
    state.inviteCode = ''
    setText('ai-invite-code', '')
    setText('ai-invite-error', '')
    const box = $('ai-invite-qr')
    box.querySelector('qr-code')?.removeAttribute('src')
    box.replaceChildren()
    forgetQr(code)
  }

  // --- Wiring ---

  function onToggle (id, key, errorId) {
    $(id).addEventListener('change', (event) => saveAiMesh({ [key]: event.target.checked }, errorId))
  }

  // A typed field saves when it is left or Enter is pressed, and shows why
  // when the value cannot be used. The message names the field: it shows
  // under the group, not under the field.
  function onField (id, key, errorId, read) {
    const input = $(id)
    const label = document.querySelector(`label[for="${id}"]`)?.textContent.trim()
    input.addEventListener('change', () => {
      const parsed = read(input.value)
      if (parsed.error) {
        input.setAttribute('aria-invalid', 'true')
        const message = label ? `${label}: ${parsed.error.charAt(0).toLowerCase()}${parsed.error.slice(1)}` : parsed.error
        fieldErrors.set(id, { errorId, message })
        showErrors(errorId)
        return
      }
      input.removeAttribute('aria-invalid')
      fieldErrors.delete(id)
      if (parsed.value === state.aiMesh[key]) {
        showErrors(errorId)
        return
      }
      saveAiMesh({ [key]: parsed.value }, errorId)
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.dispatchEvent(new Event('change'))
    })
  }

  const readText = (key) => (raw) => {
    const value = String(raw ?? '').trim()
    const error = checkAiMeshValue(key, value)
    return error ? { error } : { value }
  }

  // Without the bridge there is nothing to ask.
  if (!api) for (const id of ['ai-get-models', 'ai-mesh-create', 'ai-mesh-join-open']) $(id).disabled = true

  $('ai-model-select').addEventListener('change', (event) => chooseModel(event.target.value))
  $('ai-get-models').addEventListener('click', () => openPanel(!state.panelOpen))
  $('ai-search-form').addEventListener('submit', (event) => {
    event.preventDefault()
    clearTimeout(searchTimer)
    runSearch($('ai-search').value)
  })
  $('ai-search').addEventListener('input', (event) => {
    clearTimeout(searchTimer)
    const query = event.target.value.trim()
    // Cleared, or one letter that finds too much to show: no results.
    if (query.length < 2) return runSearch('')
    searchTimer = setTimeout(() => runSearch(query), SEARCH_PAUSE_MS)
  })
  $('ai-import').addEventListener('click', importModel)

  onToggle('ai-api-enabled', 'api', 'ai-api-error')
  onField('ai-api-port', 'apiPort', 'ai-api-error', (raw) => parseNumberField('apiPort', raw))
  $('ai-api-copy').addEventListener('click', (event) => copyFrom(event.currentTarget, apiShownAddress(state.status, state.aiMesh), 'ai-api-error'))

  onToggle('ai-mesh-enabled', 'enabled', 'ai-mesh-error')
  $('ai-mesh-create').addEventListener('click', (event) => create(event.currentTarget))
  $('ai-mesh-join-open').addEventListener('click', () => showJoin(true))
  $('ai-join-cancel').addEventListener('click', () => showJoin(false))
  $('ai-join-paste').addEventListener('click', paste)
  $('ai-join-go').addEventListener('click', join)
  $('ai-join-code').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') join()
  })

  onToggle('ai-share', 'share', 'ai-lending-error')
  $('ai-memory-limit').addEventListener('change', (event) => saveAiMesh({ memoryLimitGB: Number(event.target.value) }, 'ai-lending-error'))
  onToggle('ai-plugged-in', 'pluggedInOnly', 'ai-lending-error')
  onField('ai-device-name', 'name', 'ai-lending-error', readText('name'))

  onToggle('ai-public-use', 'publicUse', 'ai-public-error')
  onToggle('ai-public-serve', 'publicServe', 'ai-public-error')

  $('ai-mode').addEventListener('change', (event) => saveAiMesh({ mode: event.target.value }, 'ai-advanced-error'))
  for (const [id, key] of ADVANCED) {
    onField(id, key, 'ai-advanced-error', key === 'publicTopic' ? readText(key) : (raw) => parseNumberField(key, raw))
  }

  $('ai-invite-close').addEventListener('click', () => $('ai-invite').close())
  // Every way out of the dialog, Esc included, ends here.
  $('ai-invite').addEventListener('close', clearInvite)
  $('ai-invite-copy').addEventListener('click', (event) => copyFrom(event.currentTarget, state.inviteCode, 'ai-invite-error'))

  // What settings.js loaded and what the person switches.
  document.addEventListener('llm-settings-loaded', (event) => {
    const llm = event.detail || {}
    state.llm = { enabled: !!llm.enabled, provider: llm.provider === 'custom' ? 'custom' : 'builtin' }
    render()
    // Not forced: a status on its way is followed by a fresh one.
    if (live) refresh()
  })
  // Drawn at once; asked about once settings.js has saved them, since the
  // main process answers from the saved settings.
  $('llm-enabled')?.addEventListener('change', (event) => {
    state.llm = { ...state.llm, enabled: event.target.checked }
    renderVisibility()
  })
  $('llm-provider')?.addEventListener('change', (event) => {
    state.llm = { ...state.llm, provider: event.target.value === 'custom' ? 'custom' : 'builtin' }
    render()
  })
  document.addEventListener('llm-settings-saved', () => {
    if (live) refresh(true)
  })
  $('llm-mesh-memory')?.addEventListener('change', renderMeshMemory)
  $('llm-memory-enabled')?.addEventListener('change', renderMeshMemory)

  new MutationObserver(updateLive).observe(section, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('visibilitychange', updateLive)
  window.addEventListener('pagehide', () => {
    for (const off of unsubscribe.splice(0)) {
      try { if (typeof off === 'function') off() } catch (_) {}
    }
    clearInterval(timer)
    clearTimeout(searchTimer)
  })

  render()
  loadAiMesh()
  updateLive()
}
