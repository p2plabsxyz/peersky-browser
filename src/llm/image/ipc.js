// Pictures for AI Chat, made on this computer (engine.js), and the picture
// models Settings offers (models.js). AI Chat may ask for a picture and stop
// it; Settings may download and remove models. No other page gets any of it.
//
// Nothing runs at import time: main.js calls setupAiImageIpc once, with the
// browser's session and its VPN proxy login, so model downloads go the way
// pages go.

import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, ipcMain, net, webContents } from 'electron'
import { isPublicHttpUrl } from '@p2plabs/peer-llm/web'
import settingsManager from '../../settings-manager.js'
import { isPeerskyAppPage, isPeerskyPage } from '../../backup/ipc-caller.js'
import { onlyThroughProxy, resolvesPublic } from '../search.js'
import { applyAiMeshSettings } from '../mesh.js'
import { SD_RELEASE, imageModel, imageReasonText } from './catalog.js'
import { ensureSd, findSd, sdSupport } from './binaries.js'
import { netGet } from './download.js'
import { createImageEngine, sweepImageTmp } from './engine.js'
import { ImageModels } from './models.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const JOB = /^[A-Za-z0-9_-]{1,64}$/
// A page's text before it is cleaned; the engine keeps less of it.
const MAX_TEXT = 8000

export const NOT_ALLOWED = 'Only AI Chat can make pictures.'
export const AI_OFF = 'AI is off. Turn it on in Settings > AI / LLMs.'

export function imagesDir () {
  return path.join(app.getPath('userData'), 'ai-mesh', 'images')
}

// Packaged builds carry stable-diffusion.cpp in Resources/sd; a development
// checkout uses vendor/sd when `node src/llm/image/binaries.js` put it there,
// and otherwise downloads the pinned build into the profile on first use.
export function sdDir () {
  if (app.isPackaged) return path.join(process.resourcesPath, 'sd')
  const vendor = path.join(__dirname, '..', '..', '..', 'vendor', 'sd', `${process.platform}-${process.arch}`)
  return existsSync(vendor) ? vendor : null
}

function profileSdDir () {
  return path.join(app.getPath('userData'), 'ai-mesh', 'cache', 'sd')
}

export const isAiChat = (event) => isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')
export const isSettings = (event) => isPeerskyPage(event?.senderFrame?.url, 'settings')

function settings () {
  return settingsManager.settings || {}
}

function toSettingsPages (channel, data) {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue
    try {
      if (isPeerskyPage(wc.getURL(), 'settings')) wc.send(channel, data)
    } catch {}
  }
}

// What a page may hear about a failure: the message and the code, never a
// path or the engine's own output.
function plainError (err) {
  const out = new Error(err?.message || 'Something went wrong')
  if (err?.code) out.code = err.code
  return out
}

let network = { session: null, logIn: null }
let models = null
let engine = null
let ensuring = null
const jobs = new Map() // job id -> { controller, owner }

function getModels () {
  if (!models) {
    const getSession = () => network.session
    const allowed = async (url) => {
      let u
      try { u = new URL(url) } catch { return false }
      if (u.protocol !== 'https:' || !isPublicHttpUrl(u.href)) return false
      if (await onlyThroughProxy(getSession(), url)) return true
      return resolvesPublic(u.hostname)
    }
    // Read when asked: main.js may hand over the proxy login after this.
    const logIn = async () => (typeof network.logIn === 'function' ? network.logIn() : false)
    const get = netGet({ request: (options) => net.request(options), getSession, logIn, allowed })
    models = new ImageModels({ dir: imagesDir(), get })
    models.on('progress', (p) => toSettingsPages('ai-image-download', p))
  }
  return models
}

// sd-cli's path, or null where it cannot run. A development checkout without
// vendor/sd downloads it into the profile the first time.
async function findCli (onprogress) {
  if (!sdSupport().ok) return null
  const dir = sdDir()
  if (dir) return (await findSd(dir))?.cli || null
  if (app.isPackaged) return null
  if (!ensuring) {
    ensuring = ensureSd({ dir: profileSdDir(), get: getModels().get, onprogress }).finally(() => { ensuring = null })
  }
  return (await ensuring).cli
}

function getEngine () {
  if (!engine) engine = createImageEngine({ models: getModels(), findCli: () => findCli() })
  return engine
}

// Whether pictures can be made here, and the models: { available, reason,
// message, engine, models, selected, busy }. message: the reason in words,
// for Settings and AI Chat alike. reason: 'no-build' (no engine for this
// computer), 'os-too-old' (macOS before 26) or null.
export async function imageStatus () {
  const support = sdSupport()
  const list = await getModels().list({ memory: os.totalmem() })
  const dir = sdDir()
  // A development checkout without vendor/sd may have it in the profile.
  const present = !!(dir ? await findSd(dir) : (!app.isPackaged && await findSd(path.join(profileSdDir(), SD_RELEASE))))
  return {
    available: support.ok,
    reason: support.ok ? null : support.reason,
    message: support.ok ? null : imageReasonText(support.reason),
    engine: { release: SD_RELEASE, present, downloads: !present && !app.isPackaged },
    models: list,
    selected: await selectedModel(list),
    busy: engine ? engine.busy() : false
  }
}

// Whether AI Chat can make a picture now: an engine for this computer and a
// picture model here. For llm-intent's answer (src/llm/index.js).
export async function canMakePictures () {
  if (!sdSupport().ok) return false
  try {
    return !!(await selectedModel())
  } catch {
    return false
  }
}

// The model AI Chat uses: the one chosen in Settings while it is here, else
// the biggest one here that fits this computer.
async function selectedModel (list = null) {
  const all = list || await getModels().list({ memory: os.totalmem() })
  const chosen = settings().llm?.imageModel
  const installed = all.filter((m) => m.installed)
  if (typeof chosen === 'string' && installed.some((m) => m.id === chosen)) return chosen
  const fitting = installed.filter((m) => m.fits)
  return fitting.length ? fitting[fitting.length - 1].id : null
}

function num (value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Bad picture request')
  return value
}

// A picture request, checked field by field. Anything that is not the type
// it should be is refused, not guessed at.
export function readPicture (args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Bad picture request')
  const { model, prompt, negativePrompt } = args
  if (model !== undefined && model !== null && model !== '' && (typeof model !== 'string' || !imageModel(model))) throw new Error('Not a picture model PeerSky offers')
  if (typeof prompt !== 'string' || prompt.length > MAX_TEXT) throw new Error('Bad picture request')
  if (negativePrompt !== undefined && negativePrompt !== null && (typeof negativePrompt !== 'string' || negativePrompt.length > MAX_TEXT)) throw new Error('Bad picture request')
  return {
    model: model || null,
    prompt,
    negativePrompt: negativePrompt || '',
    width: num(args.width),
    height: num(args.height),
    steps: num(args.steps),
    seed: num(args.seed)
  }
}

// A generate request from AI Chat: a picture request with the page's job id.
export function readRequest (args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Bad picture request')
  const { job } = args
  if (typeof job !== 'string' || !JOB.test(job)) throw new Error('Bad picture request')
  return { job, ...readPicture(args) }
}

// A job ends when its page closes or goes to another page.
function watchOwner (owner, controller) {
  if (!owner || typeof owner.once !== 'function') return () => {}
  const stop = () => controller.abort()
  const onnavigate = (details, url, isInPlace, isMainFrame) => {
    const d = details && typeof details === 'object' && 'isMainFrame' in details ? details : { isMainFrame, isSameDocument: isInPlace }
    if (d.isMainFrame && !d.isSameDocument) stop()
  }
  owner.once('destroyed', stop)
  owner.on?.('did-start-navigation', onnavigate)
  return () => {
    owner.removeListener?.('destroyed', stop)
    owner.removeListener?.('did-start-navigation', onnavigate)
  }
}

/**
 * One picture engine per computer: AI Chat's pictures and the ones the AI
 * mesh worker makes for the person's other devices wait in one queue, so
 * two never run at once. input: { model, prompt, negativePrompt, width,
 * height, steps, seed }, checked as AI Chat's are; no model: the one AI Chat
 * would use. Resolves with { png (a Uint8Array of just the picture), mime,
 * model, ms, seed, width, height, steps }. onProgress hears the engine's
 * events, and { phase: 'engine', received, total } while a development
 * checkout fetches the engine.
 */
export async function generateImage (input, { signal, onProgress, timeout } = {}) {
  const req = readPicture(input)
  const modelId = req.model || await selectedModel()
  if (!modelId) throw Object.assign(new Error('No picture model yet. Get one in Settings > AI / LLMs.'), { code: 'ERR_NO_MODEL' })
  const tell = (data) => { try { onProgress?.(data) } catch {} }
  const started = Date.now()
  let info = {}
  // A development checkout may fetch the engine first.
  if (!sdDir() && !app.isPackaged && sdSupport().ok) {
    await findCli(({ received, total }) => tell({ phase: 'engine', received, total }))
  }
  const png = await getEngine().generate({ ...req, model: modelId }, {
    signal,
    timeout,
    onProgress: (e) => {
      if (e.phase === 'start') info = { seed: e.seed, width: e.width, height: e.height, steps: e.steps }
      tell(e)
    }
  })
  // A copy of just the picture's bytes: a view would send the whole buffer under it.
  return { png: new Uint8Array(png), mime: 'image/png', model: modelId, ms: Date.now() - started, ...info }
}

// [{ id, name }] of the picture models here that fit this computer, the
// smallest first, while the engine is here: what this computer offers the
// person's other devices. Nothing is downloaded to find out.
export async function installedImageModels () {
  if (!sdSupport().ok) return []
  const dir = sdDir()
  const engineHere = dir ? await findSd(dir) : (!app.isPackaged && await findSd(path.join(profileSdDir(), SD_RELEASE)))
  if (!engineHere) return []
  const list = await getModels().list({ memory: os.totalmem() })
  return list.filter((m) => m.installed && m.fits).map((m) => ({ id: m.id, name: m.name }))
}

async function generateFor (event, args) {
  const req = readRequest(args)
  if (jobs.has(req.job)) throw new Error('That picture is already being made')
  const controller = new AbortController()
  const owner = event.sender
  jobs.set(req.job, { controller, owner })
  const unwatch = watchOwner(owner, controller)
  const tell = (data) => {
    try { if (!owner.isDestroyed?.()) owner.send('ai-image-progress', { job: req.job, ...data }) } catch {}
  }
  try {
    const { job, ...input } = req
    return await generateImage(input, { signal: controller.signal, onProgress: tell })
  } finally {
    unwatch()
    jobs.delete(req.job)
  }
}

// The AI mesh worker lists the picture models here to the person's other
// devices: it hears at once when one comes or goes, instead of on its next
// look.
function modelsChanged () {
  Promise.resolve().then(() => applyAiMeshSettings()).catch(() => {})
}

function aiChatOnly (fn, { needsAi = true } = {}) {
  return async (event, ...args) => {
    if (!isAiChat(event)) throw new Error(NOT_ALLOWED)
    if (needsAi && !settings().llm?.enabled) throw new Error(AI_OFF)
    try {
      return await fn(event, ...args)
    } catch (err) {
      throw plainError(err)
    }
  }
}

// whileOff: Settings may do it with AI off too (cancel, remove).
function settingsOnly (fn, { whileOff = false } = {}) {
  return async (event, ...args) => {
    if (!isSettings(event)) throw new Error('Forbidden')
    if (!whileOff && !settings().llm?.enabled) throw new Error(AI_OFF)
    try {
      return await fn(event, ...args)
    } catch (err) {
      throw plainError(err)
    }
  }
}

function modelId (spec) {
  const id = typeof spec === 'string' ? spec : spec?.id
  if (typeof id !== 'string' || !imageModel(id)) throw new Error('Not a picture model PeerSky offers')
  return id
}

let ipcSet = false
export function setupAiImageIpc ({ session = null, logIn = null } = {}) {
  network = { session, logIn }
  if (ipcSet) return
  ipcSet = true
  // What a picture left in the temporary folder when PeerSky last crashed
  // or was killed: what was asked for, and maybe the picture.
  sweepImageTmp(os.tmpdir()).catch(() => {})
  ipcMain.handle('ai-image-status', async (event) => {
    if (!isAiChat(event) && !isSettings(event)) throw new Error('Forbidden')
    if (isAiChat(event) && !settings().llm?.enabled) throw new Error(AI_OFF)
    return imageStatus()
  })
  // AI turned off: a picture being made stops.
  settingsManager.onAiChange?.((on) => {
    if (on) return
    for (const { controller } of jobs.values()) controller.abort()
  })
  ipcMain.handle('ai-image-generate', aiChatOnly((event, args) => generateFor(event, args)))
  ipcMain.handle('ai-image-cancel', aiChatOnly(async (event, job) => {
    if (typeof job !== 'string' || !JOB.test(job)) return false
    const entry = jobs.get(job)
    if (!entry || entry.owner !== event.sender) return false
    entry.controller.abort()
    return true
  }, { needsAi: false }))
  ipcMain.handle('ai-image-models-download', settingsOnly(async (event, spec) => {
    const id = modelId(spec)
    try {
      const result = await getModels().download(id)
      toSettingsPages('ai-image-download', { id, done: true })
      modelsChanged()
      return result
    } catch (err) {
      toSettingsPages('ai-image-download', { id, error: err.code === 'ERR_ABORTED' ? null : (err.message || 'Download failed'), stopped: err.code === 'ERR_ABORTED' })
      throw err
    }
  }))
  // Cancel leaves nothing of the download behind; at quit, downloads keep
  // what they have and carry on next time (shutdownAiImages).
  ipcMain.handle('ai-image-models-cancel', settingsOnly(async (event, spec) => getModels().discard(modelId(spec)), { whileOff: true }))
  ipcMain.handle('ai-image-models-remove', settingsOnly(async (event, spec) => {
    const result = await getModels().remove(modelId(spec))
    modelsChanged()
    return result
  }, { whileOff: true }))
}

// At quit: a picture being made stops, and downloads stop where they are
// (they carry on from there next time).
export async function shutdownAiImages () {
  for (const { controller } of jobs.values()) controller.abort()
  engine?.stopAll()
  await models?.close()
}
