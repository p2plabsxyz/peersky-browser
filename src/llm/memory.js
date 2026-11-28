import { app, ipcMain } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import settingsManager from '../settings-manager.js'
import { getIncognitoSession } from '../session.js'
import { isOwnPeerskyPage, isPeerskyAppPage } from '../backup/ipc-caller.js'
import { readSealedJson, writeSealedJson } from '../backup/sealed-file.js'
import { aiChatStore } from './chat-store-ipc.js'
import { agentStore } from './agents/home.js'
import { appsAsked, pickMemory, withAppEntries } from '../pages/p2p/ai-chat/memory.js'

// Every chat with the AI, from AI Chat and the other apps, is in llm.json,
// locked with the system's safe storage (sealed-file.js), as the private
// drive key is: a copy taken off the disk shows nothing. One written before
// it was locked is locked the first time it is read.
const LLM_MEMORY_FILE = path.join(app.getPath('userData'), 'llm.json')
const MAX_ENTRIES = 2000
const MAX_FILE_BYTES = 20 * 1024 * 1024 // 20 MB

let _cache = null
// llm.json is there but will not open (sealed-file.js): it is never written
// over, which would lose all of it, until Clear memory asks for that.
let _locked = false

async function load () {
  if (_cache) return _cache
  // The copy the old way of writing left behind, if it stopped half way.
  await fs.rm(LLM_MEMORY_FILE + '.tmp', { force: true }).catch(() => {})
  let read = null
  try {
    read = await readSealedJson(LLM_MEMORY_FILE)
  } catch (e) {
    if (e.code === 'SEALED_FILE_LOCKED') {
      _locked = true
      console.error('llm-memory:', e.message)
      return { version: 1, entries: [] }
    }
    console.error('llm-memory: failed to read llm.json:', e.message)
  }
  _locked = false
  const value = read?.value
  _cache = value && typeof value === 'object' && Array.isArray(value.entries) ? value : { version: 1, entries: [] }
  // Written before it was locked: locked now.
  if (read && !read.sealed) await save(_cache).catch((e) => console.error('llm-memory: could not lock llm.json:', e.message))
  return _cache
}

async function save (data) {
  if (_locked) throw new Error('llm.json is locked and could not be opened')
  // Prune oldest entries until under limit
  while (data.entries.length > 0 && Buffer.byteLength(JSON.stringify(data), 'utf8') > MAX_FILE_BYTES) {
    data.entries.shift()
  }
  await writeSealedJson(LLM_MEMORY_FILE, data)
  _cache = data
}

function isMemoryEnabled () {
  return !!(settingsManager.settings?.llm?.memoryEnabled)
}

// Mesh memory, a pool: with it on, the person's other devices in the AI mesh
// that have it on too read what this computer remembers, and AI Chat here
// reads theirs. Only with AI on, LLM Memory on, the AI mesh on and "Share
// memory with my meshes" on: off by default. Off, it neither shares nor asks.
export function meshMemoryOn (all = settingsManager.settings) {
  const llm = all?.llm
  return llm?.enabled === true && llm.memoryEnabled === true && llm.meshMemory === true && all.aiMesh?.enabled === true
}

// How far back an ask from another device looks, as AI Chat's own questions
// do: the newest entries, and an app's own newest for a question naming it.
const SHARED_LOOKBACK = 200
const SHARED_APP_LOOKBACK = 40

/**
 * What this computer tells another of the person's devices that asks what it
 * remembers ({ query, limit } from the AI mesh worker): the exchanges that
 * bear on the question, as AI Chat picks them, or [] while sharing is off.
 * Read from llm.json when asked, so Clear memory clears what is shared.
 */
export async function sharedMemory ({ query = '', limit } = {}) {
  if (!meshMemoryOn()) return []
  const question = typeof query === 'string' ? query.slice(0, 500) : ''
  const entries = (await load()).entries
  if (!Array.isArray(entries) || !entries.length) return []
  let picked = entries.slice(-SHARED_LOOKBACK)
  for (const appId of appsAsked(question)) picked = withAppEntries(picked, entries.filter((e) => e?.appId === appId).slice(-SHARED_APP_LOOKBACK))
  // Turned off while it read: nothing.
  if (!meshMemoryOn()) return []
  return pickMemory(picked, question, { limit: Number.isInteger(limit) ? limit : undefined })
}

// The memory holds every chat with the AI. The preload hands it to PeerSky's
// own pages only, and this holds even if another page got hold of it.
function assertOwnPage (event) {
  if (!isOwnPeerskyPage(event?.senderFrame?.url)) throw new Error('Forbidden')
}

// ── IPC Handlers ────────────────────────────────────────────────────────────

ipcMain.handle('llm-memory-add', async (event, entry) => {
  assertOwnPage(event)
  // Nothing new to keep while AI is off; what is kept stays.
  if (settingsManager.settings?.llm?.enabled !== true) return { ok: false, reason: 'ai_off' }
  if (!isMemoryEnabled()) return { ok: false, reason: 'memory_disabled' }
  // An incognito window keeps nothing, chats with the AI included.
  if (event.sender.session === getIncognitoSession()) return { ok: false, reason: 'incognito' }

  if (!entry || typeof entry !== 'object') return { ok: false, reason: 'invalid_entry' }

  const data = await load()

  const safeEntry = {
    ts: entry.ts || new Date().toISOString(),
    appId: String(entry.appId || 'unknown').slice(0, 64),
    sessionId: String(entry.sessionId || '').slice(0, 64),
    role: String(entry.role || 'user').slice(0, 16),
    content: typeof entry.content === 'string' ? entry.content.slice(0, 100_000) : '',
    model: String(entry.model || '').slice(0, 128),
    meta: entry.meta && typeof entry.meta === 'object' ? entry.meta : {}
  }

  if (_locked) return { ok: false, reason: 'locked' }
  data.entries.push(safeEntry)

  if (data.entries.length > MAX_ENTRIES) {
    data.entries = data.entries.slice(data.entries.length - MAX_ENTRIES)
  }

  await save(data)
  return { ok: true }
})

ipcMain.handle('llm-memory-list', async (event, opts = {}) => {
  assertOwnPage(event)
  if (!isMemoryEnabled()) return []

  const data = await load()
  let entries = data.entries

  if (opts.appId) {
    entries = entries.filter(e => e.appId === opts.appId)
  }
  if (opts.sessionId) {
    entries = entries.filter(e => e.sessionId === opts.sessionId)
  }
  if (opts.search) {
    const q = String(opts.search).toLowerCase()
    entries = entries.filter(e => e.content.toLowerCase().includes(q))
  }
  if (opts.limit && Number.isFinite(opts.limit) && opts.limit > 0) {
    entries = entries.slice(-opts.limit)
  }

  return entries
})

ipcMain.handle('llm-memory-list-sessions', async (event, opts = {}) => {
  assertOwnPage(event)
  if (!isMemoryEnabled()) return []

  const data = await load()
  let entries = data.entries

  if (opts.appId) {
    entries = entries.filter(e => e.appId === opts.appId)
  }

  // Build session map: sessionId -> { sessionId, appId, title, ts, model, messageCount }
  const sessionsMap = new Map()
  for (const e of entries) {
    if (!e.sessionId) continue
    if (!sessionsMap.has(e.sessionId)) {
      sessionsMap.set(e.sessionId, {
        sessionId: e.sessionId,
        appId: e.appId,
        title: '',
        ts: e.ts,
        model: e.model,
        messageCount: 0
      })
    }
    const s = sessionsMap.get(e.sessionId)
    s.messageCount++
    if (!s.title && e.role === 'user') {
      s.title = e.content.slice(0, 80).replace(/\n/g, ' ')
    }
    if (e.ts > s.ts) s.ts = e.ts
  }

  let sessions = Array.from(sessionsMap.values())
  sessions.sort((a, b) => (b.ts > a.ts ? 1 : -1))

  if (opts.limit && Number.isFinite(opts.limit) && opts.limit > 0) {
    sessions = sessions.slice(0, opts.limit)
  }

  return sessions
})

ipcMain.handle('llm-memory-clear', async (event, opts = {}) => {
  assertOwnPage(event)
  opts = opts && typeof opts === 'object' ? opts : {}
  const data = await load()
  const all = !opts.appId && !opts.sessionId

  if (_locked && !all) return { ok: false, reason: 'locked' }
  if (opts.appId) {
    data.entries = data.entries.filter(e => e.appId !== opts.appId)
    // When this app's memory was last cleared (clearedAtFor).
    const appId = String(opts.appId).slice(0, 64)
    if (APP_ID.test(appId)) data.clearedApps = { ...cleanCleared(data.clearedApps), [appId]: Date.now() }
  } else if (opts.sessionId) {
    data.entries = data.entries.filter(e => e.sessionId !== opts.sessionId)
  } else {
    data.entries = []
    // Clear memory deletes what will not open too: that is what was asked.
    _locked = false
    // When all of it was last cleared: P2PMD and PeerPad read it, and drop
    // what Local AI kept in their own storage before then (clearedAtFor).
    data.clearedAt = Date.now()
    delete data.clearedApps
  }

  await save(data)
  // AI Chat's own copy of its chats goes with what memory kept of them:
  // all of it with Clear memory, a chat with its chat.
  try {
    if (all || opts.appId === 'ai-chat') await aiChatStore().clear()
    else if (opts.sessionId) await aiChatStore().deleteChat(String(opts.sessionId).slice(0, 64))
  } catch (e) {
    console.error('llm-memory: could not clear AI Chat\'s chats:', e.message)
  }
  // And what AI Chat's agents keep: their chats, saved runs and what each
  // remembers. The agents themselves stay (src/llm/agents/store.js).
  try {
    if (all || opts.appId === 'ai-chat') await agentStore().clearMemory()
  } catch (e) {
    console.error('llm-memory: could not clear the agents\' chats:', e.message)
  }
  return { ok: true }
})

// Clear memory also clears what Local AI keeps outside llm.json: P2PMD and
// PeerPad keep stopped runs (their prompts and the words so far) and what a
// note keeps of the memory it used in their page's own storage, which the
// main process cannot reach. They ask when memory was last cleared, for all
// apps or for theirs, and drop what is older as they load and when History
// opens. 0 when it never was, or the file will not open.
const APP_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

function cleanCleared (value) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [id, at] of Object.entries(value).slice(0, 64)) {
    if (APP_ID.test(id) && Number.isSafeInteger(at) && at > 0) out[id] = at
  }
  return out
}

export function clearedAtFor (data, appId) {
  const all = Number.isSafeInteger(data?.clearedAt) && data.clearedAt > 0 ? data.clearedAt : 0
  const apps = cleanCleared(data?.clearedApps)
  // An app's own time only: "constructor" is an app id by its letters.
  const own = typeof appId === 'string' && Object.hasOwn(apps, appId) ? apps[appId] : 0
  return Math.max(all, own)
}

ipcMain.handle('llm-memory-cleared-at', async (event, opts) => {
  assertOwnPage(event)
  try {
    return clearedAtFor(await load(), opts && typeof opts === 'object' ? opts.appId : '')
  } catch {
    return 0
  }
})

// Messages a chat in AI Chat no longer has: one edited (as it was before)
// and what came after it, or an answer that Retry replaced. They leave
// llm.json for good, so the chat's count is what it shows, a search no
// longer finds words that were edited away, and nothing of them is left to
// remember or to share. AI Chat alone asks, for one of its own chats, by
// what each message said: the newest entry of that chat with that role and
// those words goes, and nothing else.
export const DROP_LIMITS = Object.freeze({ entries: 400, content: 100_000 })

export function cleanDrop (args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
  if (!sessionId || sessionId.length > 64) return null
  if (!Array.isArray(args.entries) || args.entries.length === 0 || args.entries.length > DROP_LIMITS.entries) return null
  const entries = []
  for (const e of args.entries) {
    if (!e || typeof e !== 'object' || (e.role !== 'user' && e.role !== 'assistant') || typeof e.content !== 'string') return null
    entries.push({ role: e.role, content: e.content.slice(0, DROP_LIMITS.content) })
  }
  return { sessionId, entries }
}

ipcMain.handle('llm-memory-drop', async (event, args) => {
  if (!isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')) throw new Error('Forbidden')
  // An incognito window keeps nothing, so it has nothing to take out.
  if (event.sender.session === getIncognitoSession()) return { ok: false, reason: 'incognito' }
  const drop = cleanDrop(args)
  if (!drop) return { ok: false, reason: 'invalid' }
  const data = await load()
  if (_locked) return { ok: false, reason: 'locked' }
  let dropped = 0
  for (const gone of drop.entries) {
    for (let i = data.entries.length - 1; i >= 0; i--) {
      const e = data.entries[i]
      if (e.appId !== 'ai-chat' || e.sessionId !== drop.sessionId || e.role !== gone.role || e.content !== gone.content) continue
      data.entries.splice(i, 1)
      dropped++
      break
    }
  }
  if (dropped) await save(data)
  return { ok: true, dropped }
})

ipcMain.handle('llm-memory-enabled', async (event) => {
  assertOwnPage(event)
  return isMemoryEnabled()
})

// What the person's other devices in the AI mesh remember about a question,
// from those in the pool with this computer: { items: [{ text, role, app,
// at, device: { id, name } }] }. Nothing is asked with AI off, memory off,
// the AI mesh off, "Share memory with my meshes" off (this computer is then
// out of the pool) or from an incognito window, and nothing of it is saved.
ipcMain.handle('llm-memory-devices', async (event, opts = {}) => {
  assertOwnPage(event)
  const off = devicesOff(event)
  if (off) return { items: [], reason: off }
  const question = opts && typeof opts.question === 'string' ? opts.question.slice(0, 4000) : ''
  try {
    const { aiMeshAskMemory } = await import('./mesh.js')
    const result = await aiMeshAskMemory(question)
    return { items: Array.isArray(result?.items) ? result.items : [] }
  } catch {
    return { items: [], reason: 'failed' }
  }
})

// Whether llm-memory-devices asks the other devices now, for AI Chat to say
// so while it waits for them. Only PeerSky's own pages ask.
ipcMain.handle('llm-memory-devices-on', (event) => {
  assertOwnPage(event)
  return devicesOff(event) === ''
})

// Why the other devices are not asked now, or '' when they are.
function devicesOff (event) {
  const all = settingsManager.settings || {}
  if (all.llm?.enabled !== true) return 'ai_off'
  if (!isMemoryEnabled()) return 'memory_disabled'
  if (event.sender.session === getIncognitoSession()) return 'incognito'
  if (all.aiMesh?.enabled !== true) return 'mesh_off'
  if (all.llm?.meshMemory !== true) return 'mesh_memory_off'
  return ''
}

export function resetCache () {
  _cache = null
  _locked = false
}
