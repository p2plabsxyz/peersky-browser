// Handles LLM API with streaming support for chat and completion
import settingsManager from '../settings-manager.js'
import { ipcMain, dialog, shell } from 'electron'
import { Agent, fetch as undiciFetch } from 'undici'
import { mayUseLLM } from './access.js'
import { cleanWaiting } from './waiting.js'
import { asksAboutPeersky, withPeerskyHelp } from './help.js'
import { askedToMake, audioKind, picturePrompt, speechText } from '@p2plabs/peer-llm/intent'
import { smallModel, withToday } from '@p2plabs/peer-llm/web'
import { modelName, modelNames } from '@p2plabs/peer-llm/model-name'
import { isOwnPeerskyPage, isPeerskyAppPage, isPeerskyPage } from '../backup/ipc-caller.js'
import { onPageLeave } from './page-leave.js'

let isInitialized = false
let initializedModel = null // Track which model we initialized with
// Completion Iterators, id to iterator
const inProgress = new Map()
let streamId = 1

// Create custom undici agent with no timeouts for LLM requests
// This prevents "Headers Timeout Error" when models take long to respond
const llmAgent = new Agent({
  headersTimeout: 0, // No timeout for headers
  bodyTimeout: 0 // No timeout for body
})

// Ollama availability tracking
let ollamaMissingNotified = false

const DEFAULT_TEMPERATURE = 0.7
const DEFAULT_MAX_TOKENS = 2048

// What a page hears after it was refused at the prompt or in the site panel.
export const NOT_ALLOWED = 'AI is blocked on this page. Allow it in the site panel by the address bar.'
export const NO_MODEL = 'No model yet. Choose one in Settings > AI / LLMs.'
export const NO_VISION = 'None of your models can read pictures. Send the question without the picture.'
export const NO_VISION_MODEL = 'This model cannot read pictures. Choose one that can in Settings, or send the question without the picture.'
export const DEVICE_LEFT = 'The device running this model left. Get a model on this computer in Settings > AI / LLMs, or try again when it is back.'
// The same, when this computer has the model too and could not carry the
// answer on either (too big for it alone, say).
export const DEVICE_LEFT_MODEL_HERE = 'The device running this model left, and no other device could carry the answer on. Try again when it is back.'
export const TOO_LONG = 'This chat is more than the model can read at once. Start a new chat, or send fewer or shorter files.'
// "Use public devices when mine can't" is on, and a question that stays on the
// person's own devices found none of them to run it.
export const OWN_ONLY = 'None of your own devices can answer this now. A question with your files, pictures, notes or AI memory never goes to the public mesh.'
// What a page that is not PeerSky's own hears in place of words that name
// the person's devices or a folder on this computer.
export const NOT_LENDING_NOW = 'One of your devices has a model but is not lending it now.'
export const NEVER_USED_NOW = 'One of your devices has a model, but you set it to Never use.'
export const DEVICES_BUSY = 'Your devices are busy with other answers. Try again in a moment.'
export const COULD_NOT_ANSWER = 'AI could not answer. Try again.'

// Why a device lends nothing, in the words of the device list in Settings
// (ai-mesh-settings.js NOT_LENDING).
const NOT_LENDING = Object.freeze({
  off: 'turned off',
  battery: 'on battery',
  'low-power': 'Low Power Mode',
  hot: 'too warm',
  closed: 'app not open',
  memory: 'memory is short',
  'no-engine': 'no AI engine'
})

/**
 * No device lends a model, while some of the person's own have one:
 * "Studio has a model but is not lending it now (on battery)."
 * @param {Array<{ name: string, why: string|null }>} idle As the mesh found them.
 */
export function notLendingText (idle) {
  const list = namedDevices(idle)
  if (!list.length) return NO_MODEL
  const whys = [...new Set(list.map((d) => d.why))]
  const why = whys.length === 1 && Object.hasOwn(NOT_LENDING, whys[0]) ? ` (${NOT_LENDING[whys[0]]})` : ''
  return `${andNames(list)} ${list.length === 1 ? 'has a model but is' : 'have a model but are'} not lending it now${why}.`
}

/**
 * The only devices of the person's with a model are set to Never use:
 * "Studio has a model, but you set it to Never use. ..."
 * @param {Array<{ name: string }>} idle As the mesh found them.
 */
export function neverUsedText (idle) {
  const list = namedDevices(idle)
  if (!list.length) return NEVER_USED_NOW
  return `${andNames(list)} ${list.length === 1 ? 'has a model, but you set it' : 'have models, but you set them'} to Never use. Change that in Settings > AI / LLMs.`
}

// The devices of a plan's idle list that have a name, at most four.
function namedDevices (idle) {
  return (Array.isArray(idle) ? idle : []).filter((d) => d && typeof d.name === 'string').slice(0, 4)
}

// Their names on one line: "Studio", "Studio and Mini", "A, B and C".
function andNames (list) {
  const names = list.map((d) => d.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64) || 'A device') // eslint-disable-line no-control-regex
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

// How long one answer may take on another device. The SDK's default is ten
// minutes for the whole answer, however steadily it streams, which cut off
// long ones such as a page's CSS on a slow model. A device that stops
// writing is still caught much sooner by the mesh's stall check.
export const REQUEST_TIMEOUT = 30 * 60_000

// The built-in engine's model when Settings has Automatic: the mesh picks
// one for each question, the smallest that is up to it.
export const AUTO_MODEL = 'auto'

// The built-in engine and AI mesh (src/llm/mesh.js) are loaded on first use: they
// start a worker process and must not load where only Ollama is used.
let meshModule = null
async function aiMesh () {
  if (!meshModule) meshModule = await import('./mesh.js')
  return meshModule
}

export function isBuiltin (settings = settingsManager.settings || {}) {
  return (settings.llm?.provider || 'custom') === 'builtin'
}

// PeerSky's own pages, which may learn which of the person's devices answer.
// By the parsed address, as every other check here: an app under
// peersky://myapps opened as peersky://x@myapps/ is still that app.
function isOwnPage (event) {
  return isOwnPeerskyPage(event?.senderFrame?.url)
}

// The built-in model a request runs on. PeerSky's own apps may pick one in
// their model menu; every other page gets the one chosen in Settings.
// '' and 'auto' are Automatic.
export function modelFor (event, args, settings = settingsManager.settings || {}) {
  const saved = settings.llm?.builtinModel || AUTO_MODEL
  if (!isOwnPage(event)) return saved
  const asked = args?.model
  if (typeof asked !== 'string' || asked.length > 200) return saved
  return asked === '' ? AUTO_MODEL : asked
}

// AI Chat, PeerSky's own chat app. Its questions about PeerSky are answered
// from PeerSky's docs (src/llm/help.js). No other page gets them.
function isAiChat (event) {
  return isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')
}

// What never runs on a stranger's device, whatever "Use public devices when
// mine can't" says: a question with a picture, anything P2PMD, PeerPad and
// PeerSky's other apps send (the person's notes and pages, with what memory
// keeps of them), and what a page marks private, as AI Chat does for a
// question with files or with lines from AI memory. The AI mesh then plans
// it on the person's own devices alone (the SDK's public: false). A page
// can only ask for this, never ask to be let out of it.
const PICTURE_PARTS = new Set(['image_url', 'image', 'input_image'])
export function hasPictures (messages) {
  return Array.isArray(messages) && messages.some((m) => Array.isArray(m?.content) && m.content.some((part) => PICTURE_PARTS.has(part?.type)))
}

function isOwnApp (event) {
  return isPeerskyPage(event?.senderFrame?.url, 'p2p') && !isAiChat(event)
}

export function ownDevicesOnly (event, args) {
  return args?.private === true || args?.files === true || hasPictures(args?.messages) || isOwnApp(event)
}

function publicUseOn (settings) {
  return settings.aiMesh?.enabled === true && settings.aiMesh.publicUse === true
}

// No model on the person's own devices, in the AI mesh's words for it.
const NO_OWN_MODEL = /^(?:No model to run|That model is not on this device)/

// A chat as AI Chat sends it, with what PeerSky adds for it: the ask for
// short answers, and the docs that match a question about PeerSky. The docs
// fit in what the model's context leaves after the conversation. Other pages,
// and anything that goes wrong here, get the chat as the page sent it.
// The tokens a model reads at once: the built-in engine's context in
// Settings, and 8192 for another server, whose own we do not know.
function contextTokensOf (settings) {
  const length = settings.aiMesh?.contextLength
  return isBuiltin(settings) && Number.isInteger(length) && length >= 512 ? length : 8192
}

// docs: false, AI Chat's word for a question its memory answers ("what was
// the last thing I wrote in P2PMD?"): the docs that match "P2PMD" only led a
// small model away from it. It can only leave the docs out.
async function withHelpFor (event, args, settings) {
  const { docs, ...rest } = args && typeof args === 'object' ? args : {}
  if (!isAiChat(event) || !Array.isArray(rest.messages)) return args
  try {
    const contextTokens = contextTokensOf(settings)
    const messages = await withPeerskyHelp(rest.messages, { contextTokens, answerTokens: rest.maxTokens ?? DEFAULT_MAX_TOKENS, docs: docs !== false })
    return { ...rest, messages }
  } catch {
    return rest
  }
}

// PeerSky's own apps tell the model today's date, in the SDK's words for it,
// as its agents and web search do: AI Chat, P2PMD and PeerPad. Asked on a
// Thursday about a plan for that Saturday, a model with no date said the
// plan was in the future. Other pages get the chat as they sent it.
function withTodayFor (event, args) {
  if (!isOwnPage(event) || !Array.isArray(args?.messages)) return args
  return { ...args, messages: withToday(args.messages) }
}

// names: false for a page that is not PeerSky's own, which never hears the
// names of the person's devices (pageError).
export function friendlyMeshError (error, { names = true } = {}) {
  // Automatic found no model that reads pictures, so none was picked.
  if (error?.code === 'ERR_NO_ROUTE' && error.plan?.cause === 'vision') return new Error(NO_VISION)
  // The model chosen in Settings does not read pictures.
  if (error?.code === 'ERR_NO_ROUTE' && error.plan?.cause === 'no-vision') return new Error(NO_VISION_MODEL)
  // One of the person's devices has a model but lends nothing now.
  if (error?.code === 'ERR_NO_ROUTE' && error.plan?.cause === 'not-lending') return new Error(names ? notLendingText(error.plan.idle) : NOT_LENDING_NOW)
  // The only ones that have a model are set to Never use.
  if (error?.code === 'ERR_NO_ROUTE' && error.plan?.cause === 'never-used') return new Error(names ? neverUsedText(error.plan.idle) : NEVER_USED_NOW)
  // It stays on the person's own devices, and only a stranger's could run it.
  if (error?.code === 'ERR_NO_ROUTE' && error.plan?.cause === 'own-only') return new Error(OWN_ONLY)
  if (error?.code === 'ERR_NO_ROUTE' && /No model to run/.test(error.message || '')) return new Error(NO_MODEL)
  // The device running the answer went away, before or after its first
  // words, and no other device carried it on. The SDK says "The other device
  // went away" (ERR_PEER_GONE), or "That device is not connected" when it
  // left between the plan and the request. Getting the model here helps
  // only when this computer does not have it (here, from the worker).
  if (error?.code === 'ERR_PEER_GONE' || error?.code === 'ERR_NOT_CONNECTED') return new Error(error.here === true ? DEVICE_LEFT_MODEL_HERE : DEVICE_LEFT)
  // llama.cpp's own words ask to raise the context, which only Settings can.
  if (error?.code === 'ERR_CONTEXT') return new Error(TOO_LONG)
  return error
}

// PeerSky's own sentences for the AI being off, stopped or starting
// (src/llm/mesh.js), which name nothing of the person's.
const OWN_WORDS = new Set(['ERR_AI_OFF', 'ERR_AI_STOPPED', 'ERR_AI_CRASHED', 'ERR_ABORTED'])

/**
 * A failed answer as a page that is not PeerSky's own hears it. The AI
 * mesh's own words can name the person's devices ("Studio is short of
 * memory") and llama.cpp's can carry a path on this computer, so only
 * sentences known to carry neither go through: PeerSky's own, and a plan's
 * reason, which is about memory and round trips.
 */
export function pageError (error) {
  const friendly = friendlyMeshError(error, { names: false })
  if (friendly !== error) return friendly
  if (error?.code === 'ERR_NO_ROUTE' || OWN_WORDS.has(error?.code)) return error
  if (error?.code === 'ERR_BUSY') return new Error(DEVICES_BUSY)
  return new Error(COULD_NOT_ANSWER)
}

// A chat on the built-in engine as an iterator of OpenAI deltas. For
// PeerSky's own pages the first one also carries where it runs, and one
// carries `recovered` when the device running the answer stopped and another
// one carried it on. Other pages get neither: they name the person's devices
// and carry their public keys, the same on every site. While the answer
// waits for another one to finish, PeerSky's own pages get { waiting:
// { reason, ahead } }, then { waiting: false }; other pages get nothing until
// it starts.
// Thinking is off unless the page asks with think: true. Pages written for
// answer-only models would otherwise wait while a thinking model spends the
// whole token budget before it answers.
// plan: true (AI Chat's answers) first yields { planned: route }: the model
// and devices planned for this very chat, so the Thinking line names the
// model that will answer and not the one a short question would get. The
// answer's own route still follows with its first words.
// own: the page that asks is one of PeerSky's own, so a failure may name the
// person's devices; any other page hears it without them (pageError). Only
// these pages may name a presencePenalty, from -2 to 2: P2PMD and PeerPad
// ask for 0 for an edit, which writes the note's or the page's own words
// again. Left out, the model's own sampling fills it in (sampling.js).
// ownOnly: it stays on the person's own devices (ownDevicesOnly).
async function * builtinChatStream ({ messages = [], temperature, maxTokens, stop, think, presencePenalty, model, plan = false, ownOnly = false } = {}, signal, withRoute = false, own = withRoute) {
  const settings = settingsManager.settings || {}
  const { aiMeshChat, aiMeshPlan } = await aiMesh()
  if (plan && withRoute) {
    try {
      const planned = await aiMeshPlan(typeof model === 'string' && model ? model : (settings.llm?.builtinModel || AUTO_MODEL), messages, { ownOnly })
      if (planned?.route && !signal?.aborted) yield { planned: namedRoute(planned.route) }
    } catch {}
  }
  const body = { messages, temperature: temperature ?? DEFAULT_TEMPERATURE, max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS }
  body.chat_template_kwargs = { enable_thinking: think === true }
  if (stop) body.stop = stop
  if (own && Number.isFinite(presencePenalty) && presencePenalty >= -2 && presencePenalty <= 2) body.presence_penalty = presencePenalty
  const request = { kind: 'chat', model: typeof model === 'string' && model ? model : (settings.llm?.builtinModel || AUTO_MODEL), body, timeout: REQUEST_TIMEOUT }
  if (ownOnly) request.public = false
  try {
    const run = aiMeshChat(request, { signal })
    for (;;) {
      const { value, done } = await run.next()
      if (done) {
        // Another of the person's devices split it: how, by device name,
        // for PeerSky's own pages, which keep it with the answer.
        const served = withRoute ? servedSplit(value?.route?.served) : null
        if (served) yield { served }
        return
      }
      const { delta, route, recovered, waiting } = value
      if (waiting !== undefined) {
        if (withRoute) yield { ...delta, waiting: waitingOf(waiting) }
        continue
      }
      if (!withRoute || (!route && !recovered)) yield delta
      else yield { ...delta, ...(route && { route: namedRoute(route) }), ...(recovered && { recovered: recovered.model ? { ...recovered, model: namedModel(recovered.model) } : recovered }) }
    }
  } catch (error) {
    // Kept from the public mesh, which could have run it: said so, where
    // "No model yet" would send the person to get one they chose not to.
    if (ownOnly && publicUseOn(settings) && error?.code === 'ERR_NO_ROUTE' && !error.plan?.cause && NO_OWN_MODEL.test(error.message || '')) throw new Error(OWN_ONLY)
    throw own ? friendlyMeshError(error) : pageError(error)
  }
}

// A model as PeerSky's own pages show it, named as PeerSky on the phone
// names it (@p2plabs/peer-llm/model-name): "Qwen3.5 4B", not its file's
// name or alias, so an answer's label reads the same on both.
function namedModel (model) {
  if (!model || typeof model !== 'object') return model
  const { alias, ...rest } = model
  return { ...rest, name: modelName(model) || String(model.name || alias || '') }
}

// A route with the model Automatic picked for it (route.choice.model)
// named so.
function namedRoute (route) {
  if (!route?.choice?.model) return route
  return { ...route, choice: { ...route.choice, model: namedModel(route.choice.model) } }
}

// A split on another device as the SDK reports it at the end of an answer
// (route.served): the layers each device ran and its part of the model, by
// name. null for anything else.
function servedSplit (served) {
  if (!served || served.mode !== 'pipeline' || !Array.isArray(served.devices) || served.devices.length < 2) return null
  const size = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0)
  const devices = served.devices.slice(0, 16).filter((d) => d && typeof d === 'object').map((d) => ({
    name: String(d.name || '').slice(0, 64),
    ...(Number.isInteger(d.layers) && d.layers >= 0 && d.layers <= 4096 ? { layers: d.layers } : {}),
    ...(size(d.modelBytes) ? { modelBytes: size(d.modelBytes) } : {}),
    ...(size(d.bytes) ? { bytes: size(d.bytes) } : {})
  }))
  return { mode: 'pipeline', devices }
}

// A wait as AI Chat may see it (waiting.js): why, how many answers are
// ahead, and the person's devices it waits on, by name, with why.
function waitingOf (waiting) {
  return cleanWaiting(waiting)
}

async function builtinChat (args, own = false) {
  let content = ''
  let reasoning = ''
  for await (const delta of builtinChatStream(args, undefined, false, own)) {
    if (delta.content) content += delta.content
    if (delta.reasoning_content) reasoning += delta.reasoning_content
  }
  const message = { role: 'assistant', content }
  if (reasoning) message.reasoning_content = reasoning
  return message
}

function isUsingLocalOllama (settings) {
  const baseURL = settings.llm?.baseURL || ''
  return settings.llm?.apiKey === 'ollama' && (baseURL.includes('127.0.0.1') || baseURL.includes('localhost'))
}

function isLikelyOllamaMissing (error) {
  const message = error?.message || ''
  return message.includes('ECONNREFUSED') || message.includes('ENOTFOUND') || message.includes('fetch failed')
}

function isOpenRouterURL (url = '') {
  return url.includes('openrouter.ai')
}

function constructChatURL (baseURLRaw) {
  let url = baseURLRaw || ''

  // Default to local Ollama if nothing configured
  if (!url) {
    url = 'http://127.0.0.1:11434'
  }

  if (isOpenRouterURL(url)) {
    const normalized = url.endsWith('/') ? url.slice(0, -1) : url
    const base = normalized.includes('/api/v1') ? normalized : `${normalized}/api/v1`
    return `${base}/chat/completions`
  }

  // Ollama-style endpoints expect /v1/ prefix
  const baseURL = url.endsWith('/') ? url : url + '/'
  return baseURL + 'v1/chat/completions'
}

async function maybeShowOllamaNotInstalledDialog (error) {
  if (ollamaMissingNotified) return
  const settings = settingsManager.settings || {}
  if (!isUsingLocalOllama(settings)) return
  if (!isLikelyOllamaMissing(error)) return
  ollamaMissingNotified = true
  try {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Open Install Guide', 'Dismiss'],
      defaultId: 0,
      cancelId: 1,
      title: 'Ollama Not Detected',
      message: 'PeerSky could not connect to the local Ollama service.',
      detail: 'Install or start Ollama to enable local AI generation. You can also configure a remote endpoint under Settings > AI / LLMs.'
    })
    if (response === 0) {
      await shell.openExternal('https://ollama.com/download')
    }
  } catch (dialogError) {
    console.error('Failed to show Ollama install dialog:', dialogError)
  }
}

// Whether an Ollama model takes images. Current Ollama states this outright;
// the rest are fallbacks for versions that do not.
export function detectVision (model, info = {}) {
  const capabilities = Array.isArray(info.capabilities) ? info.capabilities : []
  if (capabilities.some(c => String(c).toLowerCase() === 'vision')) return true

  const families = info.details?.families || []
  const visionFamily = families.some(f => {
    const name = String(f).toLowerCase()
    return name === 'clip' || name === 'mllama' || name.includes('vl') || name.includes('vision')
  })
  const projector = !!(info.projector_info || info.model_info?.['clip.type'])
  const named = ['-vl', ':vl', 'llava', 'bakllava', 'moondream', 'minicpm-v', 'cogvlm']
    .some(k => String(model).toLowerCase().includes(k))
  return visionFamily || projector || named
}

// IPC Handlers. Every call a page can make passes mayUseLLM after the enabled
// check, so nothing asks while AI is off. PeerSky's own pages go straight
// through; any other page is asked once per site.
ipcMain.handle('llm-supported', async (event) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return false
  if (!(await mayUseLLM(event, { ask: false }))) return false
  return isSupported()
})

// The models PeerSky's own apps list in their model menu: Automatic, this
// computer's, then the ones on the person's other devices (and the public
// mesh's while this computer is in it). Each says where it is. Other pages
// get none: the list names the person's devices. With another server than
// the built-in engine, the one model chosen in Settings.
ipcMain.handle('llm-models', async (event) => {
  const settings = settingsManager.settings || {}
  const none = { builtin: isBuiltin(settings), selected: '', models: [] }
  if (!settings.llm?.enabled || !isOwnPage(event)) return none
  if (!(await mayUseLLM(event, { ask: false }))) return none
  if (!isBuiltin(settings)) {
    const model = typeof settings.llm.model === 'string' ? settings.llm.model.slice(0, 200) : ''
    return { builtin: false, selected: model, models: model ? [{ id: model, name: model, where: '', local: false, vision: false }] : [] }
  }
  try {
    const { aiMeshModels } = await aiMesh()
    const list = await aiMeshModels()
    // P2PMD and PeerPad's questions stay on the person's own devices: a
    // model only strangers have is left out of their menus.
    const own = (m) => m?.local === true || (Array.isArray(m?.peers) && m.peers.some((p) => p?.scope === 'private'))
    const kept = (Array.isArray(list) ? list : []).filter((m) => !isOwnApp(event) || own(m))
    // Named as PeerSky on the phone names them: "Qwen3.5 4B", with the
    // quant when two files of one model are on the list.
    const names = modelNames(kept)
    const models = kept.map((m, i) => ({
      id: m.id,
      name: String(names[i] || m.alias || m.name || 'Model').slice(0, 200),
      where: modelPlace(m.peers, m.local === true),
      local: m.local === true,
      vision: m.vision === true,
      bytes: Number.isFinite(m.bytes) ? m.bytes : 0
    }))
    models.sort((a, b) => (b.local - a.local))
    const saved = settings.llm.builtinModel || ''
    return { builtin: true, selected: saved === AUTO_MODEL ? '' : saved, models }
  } catch {
    return none
  }
})

// Where a model is: every place, this computer first ("This computer and
// Mac mini", "This computer and 2 more"), so a menu never promises one.
// Where an answer runs is the mesh's to pick, steered only by Prefer and
// Never use, and the line under the answer says it. On other devices alone:
// "Studio", "Studio and 2 more", "the public mesh", as Settings words it
// (ai-mesh-settings.js modelPlace).
function modelPlace (peers, here = false) {
  const list = Array.isArray(peers) ? peers.filter(Boolean) : []
  const named = list.filter((p) => p.scope === 'private' && typeof p.name === 'string' && p.name.trim()).map((p) => p.name.trim().slice(0, 64))
  if (here) return named.length === 0 ? 'This computer' : named.length === 1 ? `This computer and ${named[0]}` : `This computer and ${named.length} more`
  if (named.length === 0) return list.some((p) => p.scope === 'public') ? 'the public mesh' : 'another device'
  return named.length === 1 ? named[0] : `${named[0]} and ${named.length - 1} more`
}

ipcMain.handle('llm-model-info', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return { model: '', vision: false }
  if (!(await mayUseLLM(event))) return { model: '', vision: false }
  if (isBuiltin(settings)) {
    try {
      const { aiMeshPlan } = await aiMesh()
      // With Automatic, the model a short question would get. Its route
      // carries `choice`, and `elsewhere` says whether other questions may
      // go to the person's other devices. PeerSky's own apps may ask about
      // the model picked in their menu.
      // P2PMD and PeerPad's questions stay on the person's own devices, so
      // their model line never names a stranger's.
      const plan = await aiMeshPlan(modelFor(event, args, settings), undefined, { ownOnly: isOwnApp(event) })
      // Whether a chat may carry images: the chosen model reads them, or
      // with Automatic, one of the person's models does.
      const info = { model: modelName(plan?.model) || plan?.model?.name || '', vision: plan?.vision === true }
      if (isOwnPage(event) && plan?.route) {
        info.route = namedRoute(plan.route)
        if (plan.elsewhere === true) info.elsewhere = true
        // How much the model reads at once, so AI Chat can tell which
        // files fit.
        info.contextTokens = contextTokensOf(settings)
      }
      return info
    } catch {
      return { model: '', vision: false }
    }
  }
  const model = settings.llm.model || ''
  const isOllama = settings.llm.apiKey === 'ollama'
  let vision = false
  if (isOllama) {
    try {
      const rawBase = (settings.llm.baseURL || 'http://127.0.0.1:11434').replace(/\/+$/, '')
      const res = await fetch(`${rawBase}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, name: model }) // name is the older spelling
      })
      if (res.ok) vision = detectVision(model, await res.json())
    } catch { /* model info unavailable */ }
  }
  return { model, vision }
})

ipcMain.handle('llm-chat', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  args = await withHelpFor(event, withTodayFor(event, args), settings)
  if (isBuiltin(settings)) return builtinChat({ ...args, model: modelFor(event, args, settings), ownOnly: ownDevicesOnly(event, args) }, isOwnPage(event))
  return chat(args)
})

ipcMain.handle('llm-complete', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  if (isBuiltin(settings)) return builtinChat({ ...args, model: modelFor(event, args, settings), messages: [{ role: 'user', content: args?.prompt ?? '' }], ownOnly: ownDevicesOnly(event, { private: args?.private }) }, isOwnPage(event))
  return complete(args)
})

ipcMain.handle('llm-update-settings', async (event, newSettings) => {
  // Settings alone: this is the AI switch and the server PeerSky talks to.
  if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) return { success: false, error: 'Forbidden' }
  if (!newSettings || typeof newSettings !== 'object' || Array.isArray(newSettings) || typeof newSettings.enabled !== 'boolean') {
    return { success: false, error: 'Bad settings' }
  }
  try {
    // Update the settings through settings manager
    const currentSettings = settingsManager.settings || {}
    const oldModel = currentSettings.llm?.model
    const oldBaseURL = currentSettings.llm?.baseURL
    const oldApiKey = currentSettings.llm?.apiKey
    // An older Settings page sends five fields: keep the ones it leaves out.
    newSettings = {
      provider: currentSettings.llm?.provider || 'custom',
      builtinModel: currentSettings.llm?.builtinModel || '',
      meshMemory: currentSettings.llm?.meshMemory === true,
      ...newSettings
    }
    // Shared only what LLM Memory keeps: with memory off, sharing is off too.
    newSettings.meshMemory = newSettings.meshMemory === true && newSettings.memoryEnabled === true
    currentSettings.llm = newSettings
    await settingsManager.saveSettings()

    // Force reload settings to ensure backend has latest values
    await settingsManager.loadSettings()

    // Reset Ollama missing notification if connection settings changed
    if (newSettings.baseURL !== oldBaseURL || newSettings.apiKey !== oldApiKey) {
      ollamaMissingNotified = false
    }

    // Reset initialization when model changes so next API call uses new model
    if (newSettings.model !== oldModel) {
      console.log(`Model changed from ${oldModel} to ${newSettings.model}, will reinitialize on next use`)
      isInitialized = false
      initializedModel = null
    }

    import('./mesh.js').then((m) => m.applyAiMeshSettings()).catch(() => {})

    // The built-in engine downloads its models from Settings, not through
    // Ollama, so there is nothing to pull here.
    if (newSettings.provider === 'builtin') return { success: true }

    // If LLM is enabled, check if we need to download the model
    // Check even if model name didn't change (user might have deleted it with ollama rm)
    if (newSettings.enabled && newSettings.model) {
      // Always check if model exists, even if name didn't change
      const modelExists = await hasModel()

      if (!modelExists) {
        // Check if using OpenRouter - no download needed
        if (newSettings.apiKey !== 'ollama' && isOpenRouterURL(newSettings.baseURL)) {
          console.log('Using OpenRouter API, no model download needed')
          return { success: true }
        }

        // Model not found locally, auto-download for Ollama
        console.log(`Model ${newSettings.model} not found locally, starting download...`)

        try {
          // Don't show progress until we know the model exists
          let downloadStarted = false
          let lastPercent = 0
          let lastSentPercent = -1

          // Pull the model with progress tracking
          const success = await pullModel((percent, status) => {
            // Track last known percent
            if (percent >= 0) {
              lastPercent = percent
            }

            // Only send progress events after we're sure download is happening
            if (!downloadStarted && percent >= 0) {
              downloadStarted = true
              if (!event.sender.isDestroyed()) {
                event.sender.send('llm-download-progress', {
                  status: 'starting',
                  model: newSettings.model,
                  percent: 0
                })
              }
            }

            if (downloadStarted && !event.sender.isDestroyed()) {
              // Use last known non-negative percent if this update is a sentinel
              const currentPercent = percent >= 0 ? percent : lastPercent

              // Throttle to changes of at least 1% (integer step)
              if (
                currentPercent >= 0 &&
                Math.floor(currentPercent) !== Math.floor(lastSentPercent)
              ) {
                lastSentPercent = currentPercent
                event.sender.send('llm-download-progress', {
                  status: 'downloading',
                  model: newSettings.model,
                  percent: currentPercent,
                  message: status
                })
              }
            }
          })

          if (success) {
            // Send completion
            event.sender.send('llm-download-progress', {
              status: 'complete',
              model: newSettings.model,
              percent: 100
            })

            // Update the installed models list
            event.sender.send('llm-models-updated', {
              model: newSettings.model
            })
          } else {
            // Model doesn't exist in Ollama library
            event.sender.send('llm-download-progress', {
              status: 'error',
              model: newSettings.model,
              message: `Model '${newSettings.model}' not found. Check available models at ollama.com/library`,
              percent: 0
            })
            return { success: false, error: `Model '${newSettings.model}' not found in Ollama library` }
          }
        } catch (error) {
          if (error.message && (error.message.includes('not found') || error.message.includes('file does not exist'))) {
            // Model doesn't exist - don't send progress event, just return error
            console.log(`Model ${newSettings.model} not found:`, error.message)
            return { success: false, error: `Model '${newSettings.model}' not found. Check available models at ollama.com/library` }
          } else {
            // Other errors during download - send error progress
            if (!event.sender.isDestroyed()) {
              event.sender.send('llm-download-progress', {
                status: 'error',
                model: newSettings.model,
                message: error.message || 'Download failed',
                percent: 0
              })
            }
            return { success: false, error: error.message }
          }
        }
      }
    }

    return { success: true }
  } catch (error) {
    return { success: false, error: error.message }
  }
})

ipcMain.handle('llm-test-connection', async (event) => {
  // Settings alone, as the switch and the server are: it lists the server's
  // models and reaches the server PeerSky is set to use.
  if (!isPeerskyPage(event?.senderFrame?.url, 'settings')) return { success: false, error: 'Forbidden' }
  try {
    const settings = settingsManager.settings || {}
    if (!settings.llm?.enabled) {
      return { success: false, error: 'LLM is not enabled' }
    }

    // Try to list models to test Ollama connection
    const models = await listModels()
    return { success: true, models }
  } catch (error) {
    return { success: false, error: error.message }
  }
})

// A stream belongs to the page that opened it: only that page can read or
// stop it, and it stops when that page goes away. Stopping aborts the request
// at once, where an iterator's return() alone waited for the next token.
export function track (event, iterator, controller) {
  const id = streamId++
  const owner = event?.sender
  const entry = { iterator, controller, owner, release: () => {} }
  inProgress.set(id, entry)
  // Taken off when the stream ends, or a page that chats a lot piles them up.
  entry.release = onPageLeave(owner, () => {
    if (inProgress.get(id) !== entry) return
    inProgress.delete(id)
    controller.abort()
    iterator.return().catch(() => {})
  })
  return { id }
}

// AI turned off: every answer still coming stops now, whoever asked. The
// page reads that it stopped on its next read.
export function stopAllStreams () {
  for (const entry of inProgress.values()) entry.controller.abort()
}
settingsManager.onAiChange?.((on) => { if (!on) stopAllStreams() })

function streamFor (event, id) {
  const entry = inProgress.get(id)
  if (!entry) return null
  if (entry.owner && event?.sender && entry.owner !== event.sender) return null
  return entry
}

ipcMain.handle('llm-chat-stream', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  args = await withHelpFor(event, withTodayFor(event, args), settings)
  const controller = new AbortController()
  const own = isOwnPage(event)
  const stream = isBuiltin(settings) ? builtinChatStream({ ...args, model: modelFor(event, args, settings), plan: isAiChat(event), ownOnly: ownDevicesOnly(event, args) }, controller.signal, own) : chatStream(args, controller.signal)
  return track(event, own ? stream : withWords(stream), controller)
})

// What other pages read from a chat stream: only the pieces that carry
// words, each with content as a string. A piece with none (the first one,
// the one when another device carries an answer on, another server's last
// one) would add "undefined" to a page that appends chunk.content as it
// comes, as Agregore's llm-chat example does.
export async function * withWords (stream) {
  for await (const delta of stream) {
    const content = typeof delta?.content === 'string' ? delta.content : null
    const reasoning = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : null
    if (content === null && reasoning === null) continue
    yield { ...delta, content: content ?? '' }
  }
}

// AI Chat's web search: the model writes search queries, DuckDuckGo finds
// pages, PeerSky reads them, and the answer streams with numbered sources
// (src/llm/search.js). Its values are { search: { step, ... } } while it
// searches, then the answer's deltas. AI Chat only: no other page can have
// PeerSky open web pages for it.
let searchModule = null
let searchFetch = null
let webMedia = null
let searchNetwork = {}
// The browser's session and its login to a VPN extension's proxy, from
// main.js: searches go the way the person's pages go.
// track: where each read's answer really came from (src/llm/read-address.js),
// which the session's webRequest hooks in main.js feed.
export function configureWebSearch ({ session = null, logIn = null, track = null } = {}) {
  searchNetwork = { session, logIn, track }
  searchFetch = null
  webMedia = null
}
async function webSearchFor () {
  if (!searchModule) searchModule = await import('./search.js')
  if (!searchFetch) {
    const { session, logIn, track } = searchNetwork
    searchFetch = searchModule.makeSearchFetch({ ...(session ? { getSession: () => session } : {}), logIn, ...(track ? { track } : {}) })
  }
  return {
    searchAndAnswer: searchModule.searchAndAnswer,
    sourceRoom: searchModule.sourceRoom,
    readLinks: searchModule.readLinks,
    cleanPages: searchModule.cleanPages,
    MAX_LINK_TEXT: searchModule.MAX_LINK_TEXT,
    fetchText: searchFetch
  }
}
// The same fetcher for an agent's web tools (src/llm/agents/ipc.js): public
// pages only, every redirect and the answering address checked, no cookies.
export async function agentWeb () {
  const { fetchText } = await webSearchFor()
  return { fetchText }
}
// Site icons and maps go the same way as the search, with their own caches.
async function webMediaFor () {
  const { fetchText } = await webSearchFor()
  if (!webMedia) webMedia = searchModule.makeWebMedia({ fetchText })
  return webMedia
}

// Whether no device, this one or a connected one, has a model to run. A
// plan that fails for another reason, or cannot be made, leaves it to the
// chat.
// What to say instead of searching when no model can answer: none here or
// on the devices that lend, or one only devices that lend nothing now have.
// ownOnly: the question stays on the person's own devices (ownDevicesOnly).
async function noModelToRun (model, { ownOnly = false } = {}) {
  const plan = await planFor(model, { ownOnly })
  return { text: noModelText(plan, { ownOnly }), plan }
}

// The AI mesh's plan for a model, or null when it cannot be made.
async function planFor (model, { ownOnly = false } = {}) {
  try {
    const { aiMeshPlan } = await aiMesh()
    return await aiMeshPlan(model, undefined, { ownOnly })
  } catch {
    return null
  }
}

function noModelText (plan, { ownOnly = false } = {}) {
  if (plan?.ok !== false) return null
  if (plan.cause === 'not-lending') return notLendingText(plan.idle)
  if (plan.cause === 'never-used') return neverUsedText(plan.idle)
  if (plan.cause === 'own-only') return OWN_ONLY
  if (plan.cause || (plan.reason !== 'no-model' && !(ownOnly && plan.reason === 'unknown-model'))) return null
  return ownOnly && publicUseOn(settingsManager.settings || {}) ? OWN_ONLY : plan.reason === 'no-model' ? NO_MODEL : null
}

ipcMain.handle('llm-search-stream', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!isAiChat(event)) return Promise.reject(new Error(NOT_ALLOWED))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  // The pages of the links in the question, which AI Chat read first
  // (llm-read-links): answered from them with no docs, and searched too
  // only for what they cannot say (search.js searchAndAnswer).
  const linked = args?.pages ? (await webSearchFor()).cleanPages(args.pages, args.unread) : { pages: [], unread: [] }
  if (args && typeof args === 'object') {
    const { pages, unread, ...rest } = args
    args = linked.pages.length ? { ...rest, docs: false } : rest
  }
  args = await withHelpFor(event, withTodayFor(event, args), settings)
  const controller = new AbortController()
  const builtin = isBuiltin(settings)
  const model = builtin ? modelFor(event, args, settings) : undefined
  // With no model to answer, nothing goes to DuckDuckGo: the chat stops
  // here with what it would say after the search.
  // A question with files, or with lines from AI memory, stays on the
  // person's own devices, the search's own short questions to the model too.
  const ownOnly = builtin && ownDevicesOnly(event, args)
  const ran = builtin ? await noModelToRun(model, { ownOnly }) : null
  if (ran?.text) return Promise.reject(new Error(ran.text))
  // A small model knows too little to say no search would help: with the
  // globe on, any question it gets is searched (the SDK's webSearch small).
  const small = ran?.plan?.ok === true && smallModel(ran.plan.model)
  // The queries: a short reply, with thinking off. A wait for another
  // answer to finish shows in AI Chat as it would for the answer.
  let tell = null
  // The queries' reply waited out the AI mesh's minute on devices short of
  // memory: the answer would wait on them all over again, and the search
  // would send the question to DuckDuckGo for an answer that cannot come.
  // Both stop, and AI Chat says what the mesh said.
  let short = null
  const chatOnce = async (messages, { maxTokens, temperature, signal } = {}) => {
    if (!builtin) {
      const message = await chat({ messages, maxTokens, temperature })
      return typeof message?.content === 'string' ? message.content : ''
    }
    let text = ''
    let waited = false
    try {
      for await (const delta of builtinChatStream({ messages, maxTokens, temperature, model, think: false, ownOnly }, signal, true)) {
        if ('waiting' in delta) {
          waited = !!delta.waiting
          tell?.({ waiting: delta.waiting })
          continue
        }
        if (waited) { waited = false; tell?.({ waiting: false }) }
        if (delta.content) text += delta.content
      }
    } catch (error) {
      if (error?.code === 'ERR_BUSY' && error.why === 'memory' && !short) {
        short = error
        controller.abort(error)
      }
      throw error
    }
    if (waited) tell?.({ waiting: false })
    return text
  }
  const answer = (messages) => builtin
    ? builtinChatStream({ ...args, messages, model, plan: true, ownOnly }, controller.signal, true)
    : chatStream({ ...args, messages }, controller.signal)
  const { searchAndAnswer, sourceRoom, fetchText, MAX_LINK_TEXT } = await webSearchFor()
  const messages = Array.isArray(args?.messages) ? args.messages : []
  // The pages get what the context leaves after the chat, the docs added for
  // it and the answer. A linked page, which the person asked about, may take
  // more of it than search results.
  const contextTokens = builtin ? (settings.aiMesh?.contextLength || 8192) : 8192
  const maxChars = sourceRoom(messages, { contextTokens, answerTokens: args?.maxTokens ?? DEFAULT_MAX_TOKENS, ...(linked.pages.length ? { max: MAX_LINK_TEXT } : {}) })
  // strict: a question sent with web search off, searched only when it
  // needs the web (the SDK's webNeed, then the model).
  const strict = args?.strict === true
  // files: the question came with files. The model sees them and searches
  // only for something on the web about them (the SDK's webSearch files).
  const files = args?.files === true
  // A question about PeerSky is answered from its docs alone: the web knows
  // other apps by those words, and their pages led small models away from
  // the docs. The question then stays on this computer too.
  const docsOnly = !files && !linked.pages.length && await asksAboutPeersky(messages).catch(() => false)
  // The question this one replies to, when AI Chat asked one of its own
  // first: its reply naming a place is searched as that question would be.
  const about = typeof args?.about === 'string' ? args.about.slice(0, 400) : ''
  const searching = searchAndAnswer({ messages, chatOnce, answer, fetchText, signal: controller.signal, maxChars, strict, files, about, small, search: !docsOnly, listen: (fn) => { tell = fn }, pages: linked.pages, unread: linked.unread })
  const iterator = (async function * () {
    try {
      return yield * searching
    } catch (error) {
      throw short || error
    }
  })()
  return track(event, iterator, controller)
})

// The links in a question AI Chat is about to answer, read on this computer
// with the web search's fetcher (src/llm/search.js readLinks): the text of
// each page, or a PDF's bytes for AI Chat's own PDF reader, or why it could
// not be read. AI Chat only, while AI is on, a few at a time.
const MAX_LINK_READS = 3
let linkReads = 0
ipcMain.handle('llm-read-links', async (event, text) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!isAiChat(event)) return Promise.reject(new Error(NOT_ALLOWED))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  if (typeof text !== 'string' || !text.trim()) return []
  if (linkReads >= MAX_LINK_READS) return Promise.reject(new Error('Too many links are being read at once'))
  linkReads++
  try {
    const { readLinks, fetchText } = await webSearchFor()
    return await readLinks(text.slice(0, 8000), { fetchText })
  } finally {
    linkReads--
  }
})

// A source's site icon for AI Chat's source cards, from DuckDuckGo's icon
// service: { host: data URL or null }. AI Chat only, and only while AI is on.
ipcMain.handle('llm-web-icons', async (event, hosts) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled || !isAiChat(event) || !Array.isArray(hosts)) return {}
  return (await webMediaFor()).icons(hosts.slice(0, 12))
})

// A small OpenStreetMap map for a question about a place, or null. AI Chat
// only; it asks only while web search is on.
ipcMain.handle('llm-web-map', async (event, question, options) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled || !isAiChat(event) || typeof question !== 'string') return null
  // reply: the question answers AI Chat's own "where are you?".
  return (await webMediaFor()).map(question.slice(0, 400), { reply: options?.reply === true })
})

// Whether a message asks to make a picture or audio, and whether PeerSky
// can make it here: { make: 'image' | 'audio' | null, can, ... }. A picture
// ask also gets `prompt`, what to draw; an audio ask gets `audio` ('speech'
// or 'music', which no model here makes) and `text`, the words it gives to
// read aloud, or null for what came before. AI Chat answers an ask itself
// when it cannot be made.
export const makers = {
  // Where a picture can be made: 'here' (a picture model and an engine on
  // this computer, src/llm/image), 'mesh' (another of the person's own
  // devices has a picture model, src/llm/mesh.js aiMeshImage), or false.
  image: async () => {
    try {
      const { canMakePictures } = await import('./image/ipc.js')
      if ((await canMakePictures()) === true) return 'here'
    } catch {}
    if (!isBuiltin()) return false
    try {
      const { aiMeshImageModels } = await aiMesh()
      const models = await aiMeshImageModels()
      return Array.isArray(models) && models.some((m) => Array.isArray(m?.peers) && m.peers.length > 0) ? 'mesh' : false
    } catch {
      return false
    }
  },
  // A voice here to read with (src/llm/voice).
  speech: async () => {
    try {
      const { voiceStatus } = await import('./voice/index.js')
      const status = await voiceStatus()
      return status.available === true && status.packs.some((p) => p.kind === 'tts' && p.installed)
    } catch {
      return false
    }
  }
}

// Why this computer cannot make pictures or speak, whatever models it has,
// in the words Settings uses (the statuses' `message`: "Making pictures
// needs macOS 26 or later. Update macOS to use it."), or null when it can.
export const cannot = {
  image: async () => {
    try {
      const { imageStatus } = await import('./image/ipc.js')
      const status = await imageStatus()
      return status?.available === false && typeof status.message === 'string' ? status.message.slice(0, 200) : null
    } catch {
      return null
    }
  },
  speech: async () => {
    try {
      const { voiceStatus } = await import('./voice/index.js')
      const status = await voiceStatus()
      return status?.available === false && typeof status.message === 'string' ? status.message.slice(0, 200) : null
    } catch {
      return null
    }
  }
}

ipcMain.handle('llm-intent', async (event, text) => {
  if (!isAiChat(event) || !(settingsManager.settings || {}).llm?.enabled) return { make: null, can: false }
  const words = typeof text === 'string' ? text.slice(0, 4000) : ''
  const make = askedToMake(words)
  if (make === 'image') {
    const where = await makers.image()
    const out = { make, can: !!where, where: where || null, prompt: picturePrompt(words) }
    // Not for want of a model: this computer cannot make pictures at all
    // (its macOS is too old). AI Chat says that, not "get a model".
    const why = where ? null : await cannot.image()
    if (why) out.why = why
    return out
  }
  if (make === 'audio') {
    const audio = audioKind(words)
    const can = audio === 'speech' && await makers.speech()
    const out = { make, can, audio, text: speechText(words) }
    const why = can || audio !== 'speech' ? null : await cannot.speech()
    if (why) out.why = why
    return out
  }
  // help: PeerSky's own help answers it (src/llm/help.js). AI Chat leaves
  // its memory of earlier chats out then: an old answer to the same question
  // led a small model away from the help's steps.
  const help = await asksAboutPeersky([{ role: 'user', content: words }]).catch(() => false)
  return { make: null, can: false, ...(help ? { help: true } : {}) }
})

// A picture made on another of the person's own devices, for AI Chat, as a
// stream: { route: { device } } when a device starts on it, { progress } as
// it goes, { waiting } while every device that makes pictures is busy, then
// { done: { png, model, ms, width, height, device } }. Never a stranger's
// device (the AI mesh refuses the public mesh for pictures).
export const MAX_PICTURE_PROMPT = 2000
ipcMain.handle('llm-mesh-image', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!isAiChat(event) || !isBuiltin(settings)) return Promise.reject(new Error(NOT_ALLOWED))
  const prompt = typeof args?.prompt === 'string' ? args.prompt.trim().slice(0, MAX_PICTURE_PROMPT) : ''
  if (!prompt) return Promise.reject(new Error('Bad picture request'))
  const model = typeof args?.model === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(args.model) ? args.model : undefined
  const controller = new AbortController()
  const { aiMeshImage, aiMeshImageModels } = await aiMesh()
  const iterator = (async function * () {
    const job = aiMeshImage({ prompt, ...(model && { model }) }, { signal: controller.signal })
    let device = ''
    for (;;) {
      const { value, done } = await job.next()
      if (done) {
        let name = String(value.model || '')
        try { name = (await aiMeshImageModels()).find((m) => m.id === value.model)?.name || name } catch {}
        yield { done: { png: value.png, model: name.slice(0, 120), ms: value.ms, width: value.width, height: value.height, device } }
        return
      }
      if (value.route) {
        device = String(value.route.executorName || '').slice(0, 64)
        yield { route: { device, local: value.route.local === true } }
      } else if (value.progress) {
        const p = value.progress
        yield { progress: { phase: String(p.phase || ''), ...(Number.isFinite(p.step) && { step: p.step }), ...(Number.isFinite(p.steps) && { steps: p.steps }) } }
      } else if ('waiting' in value) {
        yield { waiting: waitingOf(value.waiting) }
      }
    }
  })()
  return track(event, iterator, controller)
})

ipcMain.handle('llm-complete-stream', async (event, args) => {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return Promise.reject(new Error('LLM API is disabled'))
  if (!(await mayUseLLM(event))) return Promise.reject(new Error(NOT_ALLOWED))
  const controller = new AbortController()
  const iterator = isBuiltin(settings)
    ? (async function * () {
        for await (const delta of builtinChatStream({ ...args, model: modelFor(event, args, settings), messages: [{ role: 'user', content: args?.prompt ?? '' }], ownOnly: ownDevicesOnly(event, { private: args?.private }) }, controller.signal, false, isOwnPage(event))) {
          if (delta.content) yield delta.content
        }
      })()
    : completeStream(args, controller.signal)
  return track(event, iterator, controller)
})

ipcMain.handle('llm-iterate-next', async (event, args) => {
  const { id } = args
  const entry = streamFor(event, id)
  if (!entry) throw new Error('Unknown Iterator')
  let step
  try {
    step = await entry.iterator.next()
  } catch (error) {
    // Over either way: a page that does not return a stream that failed
    // keeps nothing here.
    inProgress.delete(id)
    entry.release()
    // A stop is not an error: Stop was pressed, or the page went away. Thrown
    // from here, Electron wrote "Error occurred in handler for
    // 'llm-iterate-next': Error: Stopped" with a stack into the log each
    // time. The page is told it stopped, and hears "Stopped" as before
    // (unified-preload.js iteratorNext).
    if (!isStop(error)) throw error
    return { done: true, stopped: true }
  }
  const { done, value } = step
  if (done) {
    inProgress.delete(id)
    entry.release()
  }
  return { done, value }
})

// Whether a stream ended because it was stopped, in PeerSky's own word for
// it or a fetch's. An answer PeerSky ended itself with a reason to give
// ("Studio is short of memory...") is still an error, and says so.
export function isStop (error) {
  return error?.message === 'Stopped' || error?.name === 'AbortError'
}

ipcMain.handle('llm-iterate-return', async (event, args) => {
  const { id } = args
  const entry = streamFor(event, id)
  if (!entry) return
  inProgress.delete(id)
  entry.release()
  entry.controller.abort()
  await entry.iterator.return().catch(() => {})
})

export async function isSupported () {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) return false
  if (isBuiltin(settings)) return true

  // If API key is 'ollama', we treat it as local Ollama service
  if (settings.llm.apiKey === 'ollama') {
    // Local Ollama can always pull models on demand
    return true
  }

  // For other providers, check if API key is set
  return !!settings.llm.apiKey
}

export async function init () {
  const settings = settingsManager.settings || {}
  if (!settings.llm?.enabled) throw new Error('LLM API is disabled')

  const currentModel = settings.llm.model || 'qwen2.5-coder:3b'

  // Check if we need to reinitialize for a different model
  if (isInitialized && initializedModel === currentModel) {
    return // Already initialized with this model
  }

  // Reset initialization if model changed
  if (initializedModel && initializedModel !== currentModel) {
    console.log(`Model changed from ${initializedModel} to ${currentModel}, reinitializing...`)
    isInitialized = false
  }

  console.log(`Initializing with model ${currentModel}...`)

  try {
    if (!(await hasModel())) {
      console.log(`Model ${currentModel} not found, will be downloaded when settings are updated`)
      // Don't throw error - model will be downloaded when user selects it in settings
    }
  } catch (error) {
    console.error('Error checking for model:', error)
    // Continue anyway - model might be downloaded later
  }

  isInitialized = true
  initializedModel = currentModel // Remember which model we initialized with
}

async function listModels () {
  try {
    const settings = settingsManager.settings || {}

    // OpenRouter doesn't have a list models endpoint we can use
    if (settings.llm.apiKey !== 'ollama' && isOpenRouterURL(settings.llm.baseURL)) {
      return []
    }

    const rawBase = settings.llm.baseURL || 'http://127.0.0.1:11434/'
    const baseURL = rawBase.replace(/\/+$/, '')
    const response = await fetch(`${baseURL}/api/tags`)

    if (!response.ok) {
      throw new Error(`Failed to list models: ${response.statusText}`)
    }

    const data = await response.json()
    return data.models || []
  } catch (error) {
    console.error('Error listing models:', error)
    await maybeShowOllamaNotInstalledDialog(error)
    return []
  }
}

async function pullModel (progressCallback) {
  const settings = settingsManager.settings || {}
  const rawBase = settings.llm.baseURL || 'http://127.0.0.1:11434/'
  const baseURL = rawBase.replace(/\/+$/, '')

  const modelName = settings.llm.model || 'qwen2.5-coder:3b'

  console.log(`Pulling model ${modelName} from ${baseURL}/api/pull`)

  try {
    // Use streaming to get progress updates
    const response = await fetch(`${baseURL}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName, stream: true })
    })

    if (!response.ok) {
      throw new Error(`Failed to pull model: ${response.statusText}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let hasError = false
    let errorMessage = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (line.trim()) {
          try {
            const data = JSON.parse(line)

            // Check for error in response
            if (data.error) {
              hasError = true
              errorMessage = data.error
              console.error(`Pull error: ${data.error}`)
              // Check if it's a "not found" error
              if (data.error.includes('not found') || data.error.includes('no such file')) {
                throw new Error(`Model '${modelName}' not found in Ollama library`)
              }
            }

            if (data.status) {
              console.log(`Pull status: ${data.status}`)
              // Calculate progress if available
              if (data.completed && data.total) {
                const percent = Math.round((data.completed / data.total) * 100)
                if (progressCallback) {
                  progressCallback(percent, data.status)
                }
              } else if (progressCallback) {
                progressCallback(-1, data.status)
              }
            }
          } catch (e) {
            if (e.message && e.message.includes('not found')) {
              throw e // Re-throw "not found" errors
            }
            console.error('Error parsing pull response:', e)
          }
        }
      }
    }

    if (hasError) {
      throw new Error(errorMessage)
    }

    console.log(`Model ${modelName} pulled successfully`)
    return true // Success
  } catch (error) {
    console.error(`Error pulling model: ${error}`)
    await maybeShowOllamaNotInstalledDialog(error)
    throw error
  }
}

async function hasModel () {
  try {
    const settings = settingsManager.settings || {}

    // If using OpenRouter, assume model exists (cloud-based)
    if (settings.llm.apiKey !== 'ollama' && isOpenRouterURL(settings.llm.baseURL)) {
      return true
    }

    const models = await listModels()
    const modelName = settings.llm.model || 'qwen2.5-coder:3b'
    // Check if model exists - Ollama models have a 'name' field
    const found = models.find((model) => {
      return model.name === modelName || model.name.startsWith(modelName + ':')
    })

    if (found) {
      console.log(`Checking for model ${modelName}: found`)
      return true
    } else {
      console.log(`Checking for model ${modelName}: not found`)
      return false
    }
  } catch (error) {
    console.error('Error checking for model:', error)
    await maybeShowOllamaNotInstalledDialog(error)
    return false
  }
}

// Note: We removed the validateModelExists function because /api/show only works
// for locally installed models, not for checking if a model exists in the Ollama library.
// Instead, we let Ollama's pull endpoint handle validation - it will return an error
// if the model doesn't exist in the library.

export async function chat ({
  messages = [],
  temperature,
  maxTokens,
  stop
}) {
  await init()
  const settings = settingsManager.settings || {}

  // Get settings first
  const baseURLRaw = settings.llm.baseURL || 'http://127.0.0.1:11434/'
  const apiKey = settings.llm.apiKey || 'ollama'
  const model = settings.llm.model || 'qwen2.5-coder:3b'
  const isOpenRouter = isOpenRouterURL(baseURLRaw)

  // Only check if model is installed for Ollama (not OpenRouter)
  if (!isOpenRouter && !(await hasModel())) {
    throw new Error(`Model '${model}' is not installed. Please select it in Settings > AI / LLMs to download it.`)
  }

  // Construct the full URL for chat completions
  // OpenRouter: https://openrouter.ai/api/v1/chat/completions
  // Ollama: http://127.0.0.1:11434/v1/chat/completions
  const chatURL = constructChatURL(baseURLRaw)

  // Simple request body - let Ollama use its defaults
  console.log('Making chat request to URL:', chatURL)
  const { choices } = await post(chatURL, {
    messages,
    model,
    temperature: temperature ?? DEFAULT_TEMPERATURE,
    max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
    stop,
    stream: false
  }, 'Unable to generate chat completion', true, apiKey)

  return choices[0].message
}

export async function complete ({
  prompt,
  temperature,
  maxTokens,
  stop
}) {
  await init()

  // Most modern APIs don't have separate completion endpoints
  // Convert to chat format
  return chat({
    messages: [{ role: 'user', content: prompt }],
    temperature,
    maxTokens,
    stop
  })
}

// signal: Stop. It ends the request to the server at once, so the server
// stops writing the answer too.
export async function * chatStream ({
  messages = [],
  temperature,
  maxTokens,
  stop
} = {}, signal = null) {
  await init()
  const settings = settingsManager.settings || {}

  // Get settings first
  const baseURLRaw = settings.llm.baseURL || 'http://127.0.0.1:11434/'
  const apiKey = settings.llm.apiKey || 'ollama'
  const model = settings.llm.model || 'qwen2.5-coder:3b'
  const isOpenRouter = isOpenRouterURL(baseURLRaw)

  // Only check if model is installed for Ollama (not OpenRouter)
  if (!isOpenRouter && !(await hasModel())) {
    throw new Error(`Model '${model}' is not installed. Please select it in Settings > AI / LLMs to download it.`)
  }

  // Construct the full URL for chat completions
  const chatURL = constructChatURL(baseURLRaw)

  try {
    // Simple streaming request - let Ollama use its defaults
    for await (const { choices } of stream(chatURL, {
      messages,
      model,
      temperature: temperature ?? DEFAULT_TEMPERATURE,
      max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
      stop
    }, 'Unable to generate chat stream', apiKey, signal)) {
      if (choices && choices[0]?.delta) {
        yield choices[0].delta
      }
    }
  } catch (error) {
    const msg = error?.message || ''
    if (msg.includes('model failed to load') || msg.includes('resource limitations')) {
      throw new Error(
        `Model "${model}" failed to load — Ollama ran out of memory or hit a resource limit.\n` +
        `Try: run \`ollama run ${model}\` in a terminal to see the full error, ` +
        'or free up RAM/VRAM and retry. You can also try a smaller model in Settings > AI / LLMs.'
      )
    }
    if (!signal?.aborted) await maybeShowOllamaNotInstalledDialog(error)
    throw error
  }
}

export async function * completeStream ({
  prompt,
  temperature,
  maxTokens,
  stop
}, signal = null) {
  // Convert to chat stream
  const messages = [{ role: 'user', content: prompt }]
  try {
    for await (const delta of chatStream({ messages, temperature, maxTokens, stop }, signal)) {
      yield delta.content || ''
    }
  } catch (error) {
    if (!signal?.aborted) await maybeShowOllamaNotInstalledDialog(error)
    throw error
  }
}

async function * stream (url, data = {}, errorMessage = 'Request failed', apiKey = 'ollama', signal = null) {
  // Don't add trailing slash - URL should already be complete
  if (!data.stream) data.stream = true

  const headers = {
    'Content-Type': 'application/json; charset=utf8'
  }

  // Add authorization header for OpenRouter or other authenticated APIs
  if (apiKey && apiKey !== 'ollama') {
    headers.Authorization = `Bearer ${apiKey}`
  }

  try {
    const response = await undiciFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
      dispatcher: llmAgent, // Use custom agent with no timeouts
      signal: signal || undefined
    })

    if (!response.ok) {
      const bodyText = await response.text()
      try {
        const parsed = JSON.parse(bodyText)
        const msg = parsed.error?.message || parsed.error || bodyText
        throw new Error(`${errorMessage}: ${msg}`)
      } catch (jsonErr) {
        if (jsonErr.message && jsonErr.message.startsWith(errorMessage)) throw jsonErr
        throw new Error(`${errorMessage}: ${bodyText}`)
      }
    }

    const decoder = new TextDecoder('utf-8')
    let remaining = ''

    const reader = response.body.getReader()
    // Read to the end or not: an answer left early (Stop, or a reader that
    // breaks off) lets go of the connection, and the server stops writing.
    try {
      for await (const chunk of iterate(reader)) {
        remaining += decoder.decode(chunk, { stream: true })
        const lines = remaining.split('\n')
        remaining = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6)
            if (data === '[DONE]') return
            if (data) {
              try {
                yield JSON.parse(data)
              } catch (e) {
                console.error('Failed to parse streaming data:', e, data)
              }
            }
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {})
    }
  } catch (error) {
    if (!signal?.aborted) await maybeShowOllamaNotInstalledDialog(error)
    throw error
  }
}

async function post (url, data, errorMessage = 'Request failed', parseBody = true, apiKey = 'ollama') {
  const headers = {
    'Content-Type': 'application/json; charset=utf8'
  }

  // Add authorization header for OpenRouter or other authenticated APIs
  if (apiKey && apiKey !== 'ollama') {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const response = await undiciFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(data),
    dispatcher: llmAgent // Use custom agent with no timeouts
  })

  if (!response.ok) {
    const bodyText = await response.text()
    try {
      const parsed = JSON.parse(bodyText)
      const msg = parsed.error?.message || parsed.error || bodyText
      if (parsed.error?.code === 'model_failed_to_load') {
        throw new Error(
          'Model failed to load — Ollama ran out of memory or hit a resource limit.\n' +
          `Try: run \`ollama run ${parsed.error.model}\` in a terminal to see the full error, ` +
          'or free up RAM/VRAM and retry. You can also try a smaller model in Settings > AI / LLMs.'
        )
      }
      throw new Error(`${errorMessage}: ${msg}`)
    } catch (jsonErr) {
      if (jsonErr.message && jsonErr.message.startsWith(errorMessage)) throw jsonErr
      throw new Error(`${errorMessage}: ${bodyText}`)
    }
  }

  if (parseBody) {
    return await response.json()
  }
  return await response.text()
}

async function * iterate (reader) {
  while (true) {
    const { done, value } = await reader.read()
    if (done) return
    yield value
  }
}

export default {
  isSupported,
  init,
  chat,
  complete,
  chatStream,
  completeStream
}
