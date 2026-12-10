import crypto from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { normalizeAgent, DEFAULT_AGENTS } from '@p2plabs/peer-llm/agent'
import { readSealedJson, writeSealedJson } from '../../backup/sealed-file.js'
import { encrypt, decrypt, isChatId } from '../chat-store.js'
import { siteOf, siteRecord } from '../../pages/p2p/ai-chat/site.js'

// AI Chat's agents, kept by PeerSky next to the chats and sealed the same
// way (chat-store.js): one key, locked with the system's safe storage, and
// every file encrypted with it (AES-256-GCM), named in what it encrypts.
//
// <userData>/ai-chat/agents/
//   key.json                     the key, locked with safe storage
//   index.bin                    the agents, the chats each one has,
//                                whether the starting agents were given, and
//                                the notes agents made, by a hash of each
//                                note's key (notes.js madeNoteHash)
//   chats/<chat id>.bin          a chat with an agent: what the page shows,
//                                the model's own messages (with the tools'
//                                turns) and the run to go on from
//   memory/<agent id>.bin        what that agent remembers, and nothing else
//   files/<agent id>/<id>.bin    the text of a file dropped on that agent
//
// An agent's memory is its own file: no agent reads another's, and none of
// it is in llm.json, where AI Chat's own memory is.

export const AGENTS_DIR = 'agents'

export const LIMITS = Object.freeze({
  agents: 100,
  // Chats one agent keeps: past this the ones changed longest ago go.
  chats: 200,
  // One chat as JSON, with its saved run, and how many messages it shows.
  chatBytes: 8 * 1024 * 1024,
  messages: 2000,
  title: 200,
  // What an agent remembers: lines, and the length of one.
  memoryLines: 200,
  memoryLine: 300,
  // Files dropped on one agent, and the text kept of one.
  files: 16,
  fileChars: 512 * 1024,
  fileName: 120,
  // Notes agents made that are known as theirs, the newest kept. An older
  // one asks again before an agent adds to it.
  madeNotes: 400
})

// As the SDK's normalizeAgent takes an id, in small letters.
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const FILE_ID = /^[a-z0-9]{8,32}$/
const NOTE_HASH = /^[0-9a-f]{64}$/
const KEY_FILE = 'key.json'
const INDEX_FILE = 'index.bin'

export function isAgentId (value) {
  return typeof value === 'string' && AGENT_ID.test(value)
}

export function isFileId (value) {
  return typeof value === 'string' && FILE_ID.test(value)
}

export class AgentStoreLockedError extends Error {
  constructor (cause) {
    super('The agents are locked with this computer\'s safe storage and could not be opened')
    this.name = 'AgentStoreLockedError'
    this.code = 'AI_AGENTS_LOCKED'
    this.cause = cause
  }
}

function plain (value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function emptyIndex () {
  return { v: 1, seeded: false, agents: {}, madeNotes: [] }
}

// An agent as it is kept, or null: the SDK's one check, with the id.
function cleanAgent (value, id) {
  try {
    return { ...normalizeAgent({ ...value, id }), id }
  } catch {
    return null
  }
}

// What an index file holds, with anything that is not as it should be left
// out, so a damaged file never stops AI Chat.
export function cleanIndex (value) {
  const index = emptyIndex()
  if (!plain(value)) return index
  index.seeded = value.seeded === true
  for (const [id, entry] of Object.entries(plain(value.agents) ? value.agents : {}).slice(0, LIMITS.agents)) {
    if (!isAgentId(id) || !plain(entry)) continue
    const agent = cleanAgent(entry.agent, id)
    if (!agent) continue
    const chats = {}
    for (const [chat, info] of Object.entries(plain(entry.chats) ? entry.chats : {})) {
      if (!isChatId(chat) || !plain(info) || !Number.isFinite(info.at)) continue
      chats[chat] = { at: info.at, title: typeof info.title === 'string' ? info.title.slice(0, LIMITS.title) : '' }
    }
    const files = {}
    for (const [file, info] of Object.entries(plain(entry.files) ? entry.files : {}).slice(0, LIMITS.files)) {
      if (!isFileId(file) || !plain(info) || typeof info.name !== 'string') continue
      files[file] = { name: info.name.slice(0, LIMITS.fileName), chars: Number.isFinite(info.chars) ? info.chars : 0 }
    }
    index.agents[id] = { agent, at: Number.isFinite(entry.at) ? entry.at : 0, chats, files }
  }
  const made = Array.isArray(value.madeNotes) ? value.madeNotes.filter((hash) => typeof hash === 'string' && NOTE_HASH.test(hash)) : []
  index.madeNotes = [...new Set(made)].slice(-LIMITS.madeNotes)
  return index
}

// A list of plain objects that is JSON, or null.
function jsonList (value, max) {
  if (!Array.isArray(value) || value.length > max || !value.every(plain)) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

/**
 * A chat with an agent as it is kept, or null when it is not one:
 * { messages, model, run }. messages: what the page shows. model: the
 * model's own messages, tool turns included, to go on with. run: the state
 * of a run that has not ended, or null.
 */
export function cleanChat (value) {
  if (!plain(value)) return null
  const messages = jsonList(value.messages, LIMITS.messages)
  if (!messages) return null
  const model = value.model === undefined || value.model === null ? [] : jsonList(value.model, LIMITS.messages)
  if (!model) return null
  let run = null
  if (plain(value.run)) {
    try {
      run = JSON.parse(JSON.stringify(value.run))
    } catch {
      return null
    }
  }
  const out = { messages, model, run }
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > LIMITS.chatBytes) return null
  return out
}

// A run keeps the chat as it was when it started: the links a site was
// published to meanwhile, kept here, stay with an answer that still has
// those words.
function keepSites (messages, kept) {
  messages.forEach((m, i) => {
    const was = kept[i]
    if (m.role === 'assistant' && was?.role === 'assistant' && was.site && was.content === m.content) m.site = was.site
  })
}

function newId (bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex')
}

export function createAgentStore (dir, { now = () => Date.now(), defaults = DEFAULT_AGENTS } = {}) {
  const chatsDir = path.join(dir, 'chats')
  const memoryDir = path.join(dir, 'memory')
  const filesDir = path.join(dir, 'files')
  let key = null
  let index = null
  // Chats deleted while PeerSky runs: a run that ends after its chat was
  // deleted, or after Clear memory, does not bring it back.
  const gone = new Set()
  // One thing at a time, in the order asked: the index is small, and two
  // writes at once could leave the older one on disk.
  let last = Promise.resolve()
  const inTurn = (task) => {
    const next = last.catch(() => {}).then(task)
    last = next
    return next
  }

  async function writeFile (file, bytes) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    try {
      await fs.writeFile(temporary, bytes, { mode: 0o600 })
      await fs.rename(temporary, file)
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {})
    }
  }

  async function readFile (file) {
    try {
      return await fs.readFile(file)
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  // The key, made when there is none. One that is there and will not open
  // is an error: a new key would make every agent here unreadable.
  async function openKey () {
    if (key) return key
    let read
    try {
      read = await readSealedJson(path.join(dir, KEY_FILE))
    } catch (error) {
      throw new AgentStoreLockedError(error)
    }
    const hex = read?.value?.key
    if (typeof hex === 'string' && /^[0-9a-f]{64}$/.test(hex)) {
      key = Buffer.from(hex, 'hex')
      return key
    }
    if (read) throw new AgentStoreLockedError(new Error('The key file is damaged'))
    // No key: whatever was locked with a lost one cannot be read again.
    await fs.rm(path.join(dir, INDEX_FILE), { force: true })
    for (const folder of [chatsDir, memoryDir, filesDir]) await fs.rm(folder, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const made = crypto.randomBytes(32)
    await writeSealedJson(path.join(dir, KEY_FILE), { key: made.toString('hex') })
    key = made
    return key
  }

  async function made () {
    if (key) return true
    try {
      await fs.access(path.join(dir, KEY_FILE))
      return true
    } catch {
      return false
    }
  }

  async function readJson (file, name) {
    const k = await openKey()
    const sealed = await readFile(file)
    if (!sealed) return null
    try {
      return JSON.parse(decrypt(k, name, sealed).toString('utf8'))
    } catch {
      return null
    }
  }

  async function writeJson (file, name, value) {
    const k = await openKey()
    await writeFile(file, encrypt(k, name, Buffer.from(JSON.stringify(value), 'utf8')))
  }

  const saveIndex = () => writeJson(path.join(dir, INDEX_FILE), 'agents', index)
  const chatFile = (id) => path.join(chatsDir, `${id}.bin`)
  const memoryFile = (id) => path.join(memoryDir, `${id}.bin`)
  const fileFile = (agent, id) => path.join(filesDir, agent, `${id}.bin`)

  // The index, read once. The agents PeerSky comes with are given once: a
  // person who deletes one does not get it back.
  async function load () {
    if (index) return index
    index = cleanIndex(await readJson(path.join(dir, INDEX_FILE), 'agents'))
    if (!index.seeded) {
      for (const agent of defaults) {
        const clean = isAgentId(agent?.id) && !index.agents[agent.id] ? cleanAgent(agent, agent.id) : null
        if (clean) index.agents[clean.id] = { agent: clean, at: now(), chats: {}, files: {} }
      }
      index.seeded = true
      await saveIndex()
    }
    return index
  }

  // An agent as the page and a run get it: with the dropped files' ids in
  // what it knows.
  const shown = (entry) => JSON.parse(JSON.stringify(entry.agent))

  async function removeChatFile (id) {
    gone.add(id)
    await fs.rm(chatFile(id), { force: true })
  }

  async function pruneChats (entry) {
    const ids = Object.keys(entry.chats)
    if (ids.length <= LIMITS.chats) return
    for (const id of ids.sort((a, b) => entry.chats[a].at - entry.chats[b].at).slice(0, ids.length - LIMITS.chats)) {
      delete entry.chats[id]
      await removeChatFile(id)
    }
  }

  // The agent a chat belongs to, or null: a chat's file is read only
  // through its own agent.
  const owner = (agentId, chatId) => {
    const entry = isAgentId(agentId) ? index.agents[agentId] : null
    return entry && isChatId(chatId) ? entry : null
  }

  return {
    dir,

    /** Every agent, newest first, each with its chats: [{ ...agent, chats: [{ id, title, at }] }]. */
    list: () => inTurn(async () => {
      await load()
      return Object.values(index.agents)
        .sort((a, b) => b.at - a.at)
        .map((entry) => ({
          ...shown(entry),
          chats: Object.entries(entry.chats).map(([id, c]) => ({ id, title: c.title, at: c.at })).sort((a, b) => b.at - a.at)
        }))
    }),

    /** One agent, or null. */
    get: (id) => inTurn(async () => {
      await load()
      const entry = isAgentId(id) ? index.agents[id] : null
      return entry ? shown(entry) : null
    }),

    /**
     * Saves an agent: a new one when it has no id of an agent here. files
     * are the dropped files whose text is new: [{ name, text }]. A file in
     * `knows` is kept by its id; one no longer there is deleted. Throws the
     * SDK's ERR_BAD_AGENT for a field that is wrong, ERR_TOO_MANY past the
     * limit of agents.
     */
    save: (input, { files = [] } = {}) => inTurn(async () => {
      await load()
      const existing = isAgentId(input?.id) && index.agents[input.id] ? index.agents[input.id] : null
      if (!existing && Object.keys(index.agents).length >= LIMITS.agents) {
        throw Object.assign(new Error(`At most ${LIMITS.agents} agents`), { code: 'ERR_TOO_MANY' })
      }
      const id = existing ? input.id : `a${newId()}`
      const agent = { ...normalizeAgent({ ...input, id }), id }
      const entry = existing || { agent, at: now(), chats: {}, files: {} }
      // New text for dropped files, by name. Each gets an id here.
      const incoming = new Map()
      for (const file of Array.isArray(files) ? files : []) {
        if (!plain(file) || typeof file.name !== 'string' || typeof file.text !== 'string') continue
        incoming.set(file.name, file.text.slice(0, LIMITS.fileChars))
      }
      const kept = {}
      for (const item of agent.knows) {
        if (item.kind !== 'file') continue
        if (Object.keys(kept).length >= LIMITS.files) {
          throw Object.assign(new Error(`At most ${LIMITS.files} files`), { code: 'ERR_TOO_MANY' })
        }
        if (incoming.has(item.name)) {
          const fileId = isFileId(item.id) && entry.files[item.id] ? item.id : newId()
          await writeJson(fileFile(id, fileId), `file:${id}:${fileId}`, { name: item.name, text: incoming.get(item.name) })
          item.id = fileId
          kept[fileId] = { name: item.name, chars: incoming.get(item.name).length }
        } else if (isFileId(item.id) && entry.files[item.id]) {
          kept[item.id] = entry.files[item.id]
        } else {
          // Named with no text here: it cannot be read, so it is not kept.
          item.gone = true
        }
      }
      agent.knows = agent.knows.filter((item) => !item.gone)
      for (const fileId of Object.keys(entry.files)) {
        if (!kept[fileId]) await fs.rm(fileFile(id, fileId), { force: true })
      }
      entry.agent = agent
      entry.files = kept
      index.agents[id] = entry
      await saveIndex()
      return shown(entry)
    }),

    /** The notes an agent made, added to as it makes them. */
    addOwnNote: (id, name) => inTurn(async () => {
      await load()
      const entry = isAgentId(id) ? index.agents[id] : null
      if (!entry || typeof name !== 'string' || !name) return false
      const clean = cleanAgent({ ...entry.agent, ownNotes: [...entry.agent.ownNotes.filter((n) => n !== name), name].slice(-200) }, id)
      if (!clean) return false
      entry.agent = clean
      await saveIndex()
      return true
    }),

    /**
     * A note an agent made, by a hash of its key (notes.js madeNoteHash):
     * "Don't ask" covers it, and no other note that has its name.
     */
    noteMade: (hash) => inTurn(async () => {
      if (typeof hash !== 'string' || !NOTE_HASH.test(hash)) return false
      await load()
      if (!index.madeNotes.includes(hash)) {
        index.madeNotes = [...index.madeNotes, hash].slice(-LIMITS.madeNotes)
        await saveIndex()
      }
      return true
    }),

    /** Whether an agent made the note with this hash. */
    isNoteMade: (hash) => inTurn(async () => {
      if (typeof hash !== 'string' || !NOTE_HASH.test(hash) || !(await made())) return false
      await load()
      return index.madeNotes.includes(hash)
    }),

    /** An agent with its chats, what it remembers, its files and saved runs. */
    remove: (id) => inTurn(async () => {
      if (!isAgentId(id)) return false
      if (!(await made())) return true
      await load()
      const entry = index.agents[id]
      if (!entry) return true
      for (const chat of Object.keys(entry.chats)) await removeChatFile(chat)
      await fs.rm(memoryFile(id), { force: true })
      await fs.rm(path.join(filesDir, id), { recursive: true, force: true })
      delete index.agents[id]
      await saveIndex()
      return true
    }),

    /** The text of a file dropped on an agent: { name, text }, or null. */
    file: (agentId, fileId) => inTurn(async () => {
      await load()
      const entry = isAgentId(agentId) ? index.agents[agentId] : null
      if (!entry || !isFileId(fileId) || !entry.files[fileId]) return null
      const read = await readJson(fileFile(agentId, fileId), `file:${agentId}:${fileId}`)
      return plain(read) && typeof read.text === 'string' ? { name: entry.files[fileId].name, text: read.text } : null
    }),

    /** What an agent remembers, oldest first: [{ at, chat, text }]. */
    memory: (id) => inTurn(async () => {
      await load()
      if (!isAgentId(id) || !index.agents[id]) return []
      const read = await readJson(memoryFile(id), `memory:${id}`)
      const lines = Array.isArray(read?.lines) ? read.lines : []
      return lines.filter((l) => plain(l) && typeof l.text === 'string' && l.text).slice(-LIMITS.memoryLines)
        .map((l) => ({ at: Number.isFinite(l.at) ? l.at : 0, chat: isChatId(l.chat) ? l.chat : '', text: l.text.slice(0, LIMITS.memoryLine) }))
    }),

    /** Adds a line to what an agent remembers. Nothing for an agent whose memory is off. */
    remember: (id, text, chat = '') => inTurn(async () => {
      await load()
      const entry = isAgentId(id) ? index.agents[id] : null
      if (!entry || entry.agent.memory === false || typeof text !== 'string' || !text.trim()) return false
      const read = await readJson(memoryFile(id), `memory:${id}`)
      const lines = (Array.isArray(read?.lines) ? read.lines : []).filter(plain)
      lines.push({ at: now(), chat: isChatId(chat) ? chat : '', text: text.trim().slice(0, LIMITS.memoryLine) })
      await writeJson(memoryFile(id), `memory:${id}`, { v: 1, lines: lines.slice(-LIMITS.memoryLines) })
      return true
    }),

    /**
     * Takes lines of one chat out of what an agent remembers: those that
     * read as one of `lines` after their date ("2026-11-30").
     */
    forgetLines: (id, chat, lines) => inTurn(async () => {
      await load()
      if (!isAgentId(id) || !index.agents[id] || !isChatId(chat) || !Array.isArray(lines)) return 0
      const gone = new Set(lines.filter((l) => typeof l === 'string').map((l) => l.slice(10)))
      const read = await readJson(memoryFile(id), `memory:${id}`)
      const all = (Array.isArray(read?.lines) ? read.lines : []).filter(plain)
      const left = all.filter((l) => !(l.chat === chat && typeof l.text === 'string' && gone.has(l.text.slice(10))))
      if (left.length !== all.length) await writeJson(memoryFile(id), `memory:${id}`, { v: 1, lines: left })
      return all.length - left.length
    }),

    /** Forget: what an agent remembers is deleted. Its chats stay. */
    forget: (id) => inTurn(async () => {
      if (!isAgentId(id)) return false
      await fs.rm(memoryFile(id), { force: true })
      return true
    }),

    /** A chat with an agent: { messages, model, run, title }, or null. */
    chat: (agentId, chatId) => inTurn(async () => {
      await load()
      const entry = owner(agentId, chatId)
      if (!entry || !entry.chats[chatId]) return null
      const read = await readJson(chatFile(chatId), `chat:${agentId}:${chatId}`)
      const clean = cleanChat(read)
      return clean ? { ...clean, title: entry.chats[chatId].title } : null
    }),

    /** Keeps a chat with an agent: { messages, model, run }, and its title when given. */
    saveChat: (agentId, chatId, value, { title } = {}) => inTurn(async () => {
      await load()
      const entry = owner(agentId, chatId)
      const clean = entry && !gone.has(chatId) ? cleanChat(value) : null
      if (!clean) return false
      // A chat id is one agent's: another agent's chat is never written over.
      for (const [other, e] of Object.entries(index.agents)) if (other !== agentId && e.chats[chatId]) return false
      const was = entry.chats[chatId]
      const kept = was ? cleanChat(await readJson(chatFile(chatId), `chat:${agentId}:${chatId}`)) : null
      if (kept) keepSites(clean.messages, kept.messages)
      await writeJson(chatFile(chatId), `chat:${agentId}:${chatId}`, { v: 1, ...clean })
      entry.chats[chatId] = { at: now(), title: typeof title === 'string' && title ? title.slice(0, LIMITS.title) : (was?.title || '') }
      await pruneChats(entry)
      await saveIndex()
      return true
    }),

    /**
     * The links the site in the answer at `at` was published to (site.js
     * siteRecord), kept with it. Only an answer that holds a site.
     */
    saveSite: (agentId, chatId, at, site) => inTurn(async () => {
      await load()
      const entry = owner(agentId, chatId)
      const record = siteRecord(site)
      if (!entry || !entry.chats[chatId] || !record) return false
      const chat = cleanChat(await readJson(chatFile(chatId), `chat:${agentId}:${chatId}`))
      const answer = Number.isSafeInteger(at) ? chat?.messages[at] : null
      if (answer?.role !== 'assistant' || typeof answer.content !== 'string' || !siteOf(answer.content)) return false
      answer.site = record
      await writeJson(chatFile(chatId), `chat:${agentId}:${chatId}`, { v: 1, ...chat })
      return true
    }),

    renameChat: (agentId, chatId, title) => inTurn(async () => {
      await load()
      const entry = owner(agentId, chatId)
      if (!entry || !entry.chats[chatId] || typeof title !== 'string') return false
      entry.chats[chatId].title = title.trim().slice(0, LIMITS.title)
      await saveIndex()
      return true
    }),

    /** A chat with an agent, and its saved run. */
    deleteChat: (agentId, chatId) => inTurn(async () => {
      if (!(await made())) return true
      await load()
      const entry = owner(agentId, chatId)
      if (!entry || !entry.chats[chatId]) return false
      delete entry.chats[chatId]
      await removeChatFile(chatId)
      await saveIndex()
      return true
    }),

    /**
     * Clear memory in Settings: every agent's chats, saved runs and what it
     * remembers go. The agents stay, with what they know.
     */
    clearMemory: () => inTurn(async () => {
      if (!(await made())) return true
      await load()
      await fs.rm(chatsDir, { recursive: true, force: true })
      await fs.rm(memoryDir, { recursive: true, force: true })
      for (const entry of Object.values(index.agents)) {
        for (const chat of Object.keys(entry.chats)) gone.add(chat)
        entry.chats = {}
      }
      await saveIndex()
      return true
    }),

    /** Forgets what it read, for a profile whose folder went (Reset P2P Data). */
    reset () {
      key = null
      index = null
      gone.clear()
    }
  }
}
