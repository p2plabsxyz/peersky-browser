import crypto from 'crypto'
import { promises as fs, mkdirSync, writeFileSync, renameSync, rmSync } from 'fs'
import path from 'path'
import { readSealedJson, writeSealedJson } from '../backup/sealed-file.js'
import { MAX_BYTES, MAX_ITEMS, MAX_ITEM_BYTES, SENT_LIMITS, TYPES, cleanMedia, overLimit } from '../pages/p2p/ai-chat/media.js'

// AI Chat's chats, kept by PeerSky and not by the page: every message, the
// draft in each chat's message box, the names given to chats, the pinned
// ones, and the pictures, audio and maps made in them. A page's own storage
// (localStorage, IndexedDB) is plain files on disk, so none of it goes
// there.
//
// Everything here is encrypted with one key (AES-256-GCM), and the key is
// locked with the system's safe storage (sealed-file.js), as the key to the
// private drives is: a copy of the folder taken off the disk shows nothing,
// and only PeerSky, run by the same user on the same computer, opens it.
// Where the system has no safe storage (Linux with no keyring) the key file
// stays plain, as sealed-file.js does for every locked file there, and
// these files are then only as safe as the disk.
//
// <userData>/ai-chat/
//   key.json            the key, locked with safe storage
//   state.bin           the chat shown last, drafts, names, pins, and an
//                       index of the chats and pictures kept
//   chats/<chat id>.bin a chat's messages
//   media/<id>.bin      a picture, audio file or map, with its record, or the
//                       copy of a picture sent with a question ('sent')
//
// Each file is named in what it encrypts (the AES-GCM extra data), so a file
// moved to another name does not open.

export const STORE_DIR = 'ai-chat'

export const LIMITS = Object.freeze({
  // Chats kept: past this the ones changed longest ago go.
  chats: 1000,
  // One chat's messages, as JSON, and how many.
  chatBytes: 8 * 1024 * 1024,
  messages: 5000,
  // The message box of one chat, in characters, and how many chats keep one.
  draft: 100_000,
  drafts: 500,
  title: 200,
  pinned: 1000,
  // Pictures, audio and maps: as many as AI Chat kept in its own database.
  mediaItems: MAX_ITEMS,
  mediaBytes: MAX_BYTES,
  itemBytes: MAX_ITEM_BYTES,
  // Copies of pictures sent with questions: room of their own.
  sentItems: SENT_LIMITS.maxItems,
  sentBytes: SENT_LIMITS.maxBytes
})

// A chat's id as AI Chat makes them, and the draft of the next new chat
// ('new-chat'). An incognito chat (incognito-...) is kept nowhere.
const CHAT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const MEDIA_ID = /^[a-z0-9-]{4,40}$/

const MAGIC = Buffer.from('PSAC1', 'latin1')
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_FILE = 'key.json'
const STATE_FILE = 'state.bin'
// Drafts change with each key pressed; they are written this long after the
// last change, and at once when PeerSky quits.
const STATE_DELAY = 300

export function isChatId (value) {
  return typeof value === 'string' && CHAT_ID.test(value) && !value.startsWith('incognito-')
}

export function isMediaId (value) {
  return typeof value === 'string' && MEDIA_ID.test(value)
}

export class ChatStoreLockedError extends Error {
  constructor (cause) {
    super('AI Chat\'s chats are locked with this computer\'s safe storage and could not be opened')
    this.name = 'ChatStoreLockedError'
    this.code = 'AI_CHAT_STORE_LOCKED'
    this.cause = cause
  }
}

// Also what an agent's files are sealed with (src/llm/agents/store.js).
export function encrypt (key, name, plain) {
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(name, 'utf8'))
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body])
}

export function decrypt (key, name, sealed) {
  if (sealed.length < MAGIC.length + IV_BYTES + TAG_BYTES || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Not an AI Chat file')
  }
  let at = MAGIC.length
  const iv = sealed.subarray(at, at += IV_BYTES)
  const tag = sealed.subarray(at, at += TAG_BYTES)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from(name, 'utf8'))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(sealed.subarray(at)), decipher.final()])
}

function emptyState () {
  return { current: null, titles: {}, pinned: [], drafts: {}, chats: {}, media: {} }
}

function plainObject (value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// What a state file holds, with anything that is not as it should be left
// out, so a damaged file never stops AI Chat.
export function cleanState (value) {
  const state = emptyState()
  if (!plainObject(value)) return state
  if (isChatId(value.current)) state.current = value.current
  for (const [id, title] of Object.entries(plainObject(value.titles) ? value.titles : {})) {
    if (isChatId(id) && typeof title === 'string' && title) state.titles[id] = title.slice(0, LIMITS.title)
  }
  if (Array.isArray(value.pinned)) state.pinned = [...new Set(value.pinned.filter(isChatId))].slice(0, LIMITS.pinned)
  for (const [id, text] of Object.entries(plainObject(value.drafts) ? value.drafts : {})) {
    if (isChatId(id) && typeof text === 'string' && text) state.drafts[id] = text.slice(0, LIMITS.draft)
  }
  for (const [id, at] of Object.entries(plainObject(value.chats) ? value.chats : {})) {
    if (isChatId(id) && Number.isFinite(at)) state.chats[id] = at
  }
  for (const [id, item] of Object.entries(plainObject(value.media) ? value.media : {})) {
    if (isMediaId(id) && plainObject(item) && Number.isFinite(item.at) && Number.isFinite(item.size)) state.media[id] = { at: item.at, size: item.size, ...(item.kind === 'sent' && { kind: 'sent' }) }
  }
  return state
}

/**
 * A chat's messages as AI Chat keeps them, or null when they are not: a list
 * of plain objects, at most LIMITS.messages, at most LIMITS.chatBytes as
 * JSON. AI Chat draws them with its own code, which shows text as text.
 */
export function cleanMessages (value) {
  if (!Array.isArray(value) || value.length > LIMITS.messages) return null
  if (!value.every(plainObject)) return null
  let json
  try {
    json = JSON.stringify(value)
  } catch {
    return null
  }
  if (Buffer.byteLength(json, 'utf8') > LIMITS.chatBytes) return null
  return JSON.parse(json)
}

/** A picture, audio file or map's record, as AI Chat cleans it (media.js), or null. */
export function cleanMediaRecord (value, type) {
  const rec = cleanMedia(value)
  if (!rec || typeof type !== 'string' || !TYPES[rec.kind].test(type)) return null
  return rec
}

function toBuffer (bytes) {
  if (Buffer.isBuffer(bytes)) return bytes
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes)
  return null
}

// The media ids a chat's messages show: pictures and audio, maps, and the
// copies of the pictures its questions went with, in every version of an
// edited question too (AI Chat's versions.js).
const MAX_VERSION_DEPTH = 40
export function mediaIn (messages, ids = new Set(), depth = 0) {
  for (const m of Array.isArray(messages) ? messages : []) {
    if (isMediaId(m?.media?.id)) ids.add(m.media.id)
    if (isMediaId(m?.map?.id)) ids.add(m.map.id)
    for (const f of Array.isArray(m?.files) ? m.files : []) if (isMediaId(f?.media)) ids.add(f.media)
    if (depth >= MAX_VERSION_DEPTH || !Array.isArray(m?.versions)) continue
    for (const v of m.versions) if (Array.isArray(v?.after)) mediaIn(v.after, ids, depth + 1)
  }
  return ids
}

export function createChatStore (dir, { now = () => Date.now(), stateDelay = STATE_DELAY } = {}) {
  const chatsDir = path.join(dir, 'chats')
  const mediaDir = path.join(dir, 'media')
  let key = null
  let state = null
  let loading = null
  let stateTimer = null
  let stateWrite = Promise.resolve()
  // Chats deleted while PeerSky runs: an answer that ends after its chat was
  // deleted does not bring it back.
  const deleted = new Set()
  const queues = new Map()

  // One file operation at a time per file, in the order asked.
  function queue (name, task) {
    const next = (queues.get(name) || Promise.resolve()).catch(() => {}).then(task)
    queues.set(name, next)
    const clear = () => { if (queues.get(name) === next) queues.delete(name) }
    next.then(clear, clear)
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

  // The key, made when there is none. One that is there and will not open is
  // an error: a new key would make every chat here unreadable.
  async function openKey () {
    if (key) return key
    let read
    try {
      read = await readSealedJson(path.join(dir, KEY_FILE))
    } catch (error) {
      throw new ChatStoreLockedError(error)
    }
    const hex = read?.value?.key
    if (typeof hex === 'string' && /^[0-9a-f]{64}$/.test(hex)) {
      key = Buffer.from(hex, 'hex')
      return key
    }
    if (read) throw new ChatStoreLockedError(new Error('The key file is damaged'))
    // No key: whatever was locked with a lost one cannot be read again.
    await fs.rm(path.join(dir, STATE_FILE), { force: true })
    await fs.rm(chatsDir, { recursive: true, force: true })
    await fs.rm(mediaDir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const made = crypto.randomBytes(32)
    await writeSealedJson(path.join(dir, KEY_FILE), { key: made.toString('hex') })
    key = made
    return key
  }

  // Whether anything was ever kept here: removing from a store that was never
  // made makes nothing.
  async function made () {
    if (key) return true
    try {
      await fs.access(path.join(dir, KEY_FILE))
      return true
    } catch {
      return false
    }
  }

  async function load () {
    if (state) return state
    if (!loading) {
      loading = (async () => {
        const k = await openKey()
        const sealed = await readFile(path.join(dir, STATE_FILE))
        let value = null
        if (sealed) {
          try {
            value = JSON.parse(decrypt(k, 'state', sealed).toString('utf8'))
          } catch {
            value = null
          }
        }
        state = cleanState(value)
        return state
      })().finally(() => { loading = null })
    }
    return loading
  }

  function stateBytes () {
    return encrypt(key, 'state', Buffer.from(JSON.stringify(state), 'utf8'))
  }

  function saveStateSoon () {
    clearTimeout(stateTimer)
    stateTimer = setTimeout(() => { stateTimer = null; saveState().catch(() => {}) }, stateDelay)
    stateTimer.unref?.()
  }

  function saveState () {
    clearTimeout(stateTimer)
    stateTimer = null
    if (!state || !key) return Promise.resolve()
    stateWrite = stateWrite.catch(() => {}).then(() => writeFile(path.join(dir, STATE_FILE), stateBytes()))
    return stateWrite
  }

  // Before PeerSky quits: the drafts typed in the last moment are kept.
  function flushSync () {
    if (!stateTimer || !state || !key) return
    clearTimeout(stateTimer)
    stateTimer = null
    const file = path.join(dir, STATE_FILE)
    const temporary = `${file}.${process.pid}.quit.tmp`
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, stateBytes(), { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      rmSync(temporary, { force: true })
    }
  }

  const chatFile = (id) => path.join(chatsDir, `${id}.bin`)
  const mediaFile = (id) => path.join(mediaDir, `${id}.bin`)

  async function readChat (id) {
    const k = await openKey()
    const sealed = await readFile(chatFile(id))
    if (!sealed) return null
    try {
      return cleanMessages(JSON.parse(decrypt(k, `chat:${id}`, sealed).toString('utf8')).messages)
    } catch {
      return null
    }
  }

  async function removeMedia (ids) {
    for (const id of ids) {
      delete state.media[id]
      await queue(`media:${id}`, () => fs.rm(mediaFile(id), { force: true }))
    }
  }

  // Past LIMITS.chats, the chats changed longest ago go, with their pictures.
  async function pruneChats () {
    const ids = Object.keys(state.chats)
    if (ids.length <= LIMITS.chats) return
    const oldest = ids.sort((a, b) => state.chats[a] - state.chats[b]).slice(0, ids.length - LIMITS.chats)
    for (const id of oldest) await removeChat(id)
  }

  async function removeChat (id) {
    const messages = await readChat(id).catch(() => null)
    await queue(`chat:${id}`, () => fs.rm(chatFile(id), { force: true }))
    delete state.chats[id]
    delete state.titles[id]
    delete state.drafts[id]
    state.pinned = state.pinned.filter((p) => p !== id)
    if (state.current === id) state.current = null
    // Its pictures, audio and maps go with it: each was made in one chat.
    await removeMedia([...mediaIn(messages)])
  }

  return {
    dir,

    /** What AI Chat shows before any chat: the chat shown last, drafts, names and pins. */
    async open () {
      const s = await load()
      return { current: s.current, titles: { ...s.titles }, pinned: [...s.pinned], drafts: { ...s.drafts } }
    },

    /** A chat's messages, or null when it is not kept. */
    async chat (id) {
      if (!isChatId(id) || deleted.has(id)) return null
      await load()
      const messages = await queue(`chat:${id}`, () => readChat(id))
      // Written just before PeerSky stopped, with the list not yet saved.
      if (messages && !(id in state.chats)) {
        state.chats[id] = now()
        saveStateSoon()
      }
      return messages
    },

    async saveChat (id, messages) {
      if (!isChatId(id) || id === 'new-chat' || deleted.has(id)) return false
      const clean = cleanMessages(messages)
      if (!clean) return false
      await load()
      const bytes = encrypt(key, `chat:${id}`, Buffer.from(JSON.stringify({ messages: clean }), 'utf8'))
      await queue(`chat:${id}`, () => writeFile(chatFile(id), bytes))
      state.chats[id] = now()
      await pruneChats()
      await saveState()
      return true
    },

    /** A chat, its draft, name and pin, and the pictures, audio and maps made in it. */
    async deleteChat (id) {
      if (!isChatId(id)) return false
      deleted.add(id)
      if (!(await made())) return true
      await load()
      await removeChat(id)
      await saveState()
      return true
    },

    /**
     * One change to what open() gives: { current }, { title: [id, text] },
     * { draft: [id, text] } or { pinned: [ids] }. '' or null for a title or
     * draft removes it.
     */
    async update (change) {
      if (!plainObject(change)) return false
      await load()
      if ('current' in change) {
        if (change.current !== null && !isChatId(change.current)) return false
        state.current = change.current
      } else if (Array.isArray(change.title)) {
        const [id, text] = change.title
        if (!isChatId(id) || deleted.has(id) || (text !== null && typeof text !== 'string')) return false
        if (text) state.titles[id] = text.slice(0, LIMITS.title)
        else delete state.titles[id]
      } else if (Array.isArray(change.draft)) {
        const [id, text] = change.draft
        if (!isChatId(id) || deleted.has(id) || (text !== null && typeof text !== 'string')) return false
        if (text) {
          if (!(id in state.drafts) && Object.keys(state.drafts).length >= LIMITS.drafts) return false
          state.drafts[id] = text.slice(0, LIMITS.draft)
        } else {
          delete state.drafts[id]
        }
      } else if (Array.isArray(change.pinned)) {
        if (change.pinned.length > LIMITS.pinned || !change.pinned.every(isChatId)) return false
        state.pinned = [...new Set(change.pinned)]
      } else {
        return false
      }
      saveStateSoon()
      return true
    },

    /** Keeps a picture, audio file or map: { record, type, bytes, at }. */
    async putMedia ({ record, type, bytes, at } = {}) {
      const rec = cleanMediaRecord(record, type)
      const data = toBuffer(bytes)
      if (!rec || !data || !data.length || data.length > LIMITS.itemBytes) return false
      await load()
      const when = Number.isFinite(at) && at > 0 && at <= now() ? at : now()
      const meta = Buffer.from(JSON.stringify({ ...rec, type, at: when, size: data.length }), 'utf8')
      const head = Buffer.alloc(4)
      head.writeUInt32BE(meta.length)
      const sealed = encrypt(key, `media:${rec.id}`, Buffer.concat([head, meta, data]))
      await queue(`media:${rec.id}`, () => writeFile(mediaFile(rec.id), sealed))
      state.media[rec.id] = { at: when, size: data.length, ...(rec.kind === 'sent' && { kind: 'sent' }) }
      const items = Object.entries(state.media).map(([id, item]) => ({ id, ...item }))
      await removeMedia([
        ...overLimit(items.filter((item) => item.kind !== 'sent')),
        ...overLimit(items.filter((item) => item.kind === 'sent'), { maxItems: LIMITS.sentItems, maxBytes: LIMITS.sentBytes })
      ])
      saveStateSoon()
      return true
    },

    /** A picture, audio file or map as { record, type, bytes }, or null when it is gone. */
    async getMedia (id) {
      if (!isMediaId(id)) return null
      await load()
      if (!state.media[id]) return null
      const sealed = await queue(`media:${id}`, () => readFile(mediaFile(id)))
      if (!sealed) return null
      try {
        const plain = decrypt(key, `media:${id}`, sealed)
        const length = plain.readUInt32BE(0)
        const meta = JSON.parse(plain.subarray(4, 4 + length).toString('utf8'))
        const record = cleanMediaRecord(meta, meta.type)
        if (!record || record.id !== id) return null
        return { record, type: meta.type, at: meta.at, bytes: plain.subarray(4 + length) }
      } catch {
        return null
      }
    },

    /**
     * Chats from before, as AI Chat kept them in its page's storage:
     * { current, chats: { id: messages }, titles, pinned, drafts }. A chat
     * already here keeps what it has. Returns how many chats came in.
     */
    async importOld (old = {}) {
      if (!plainObject(old)) return 0
      await load()
      let count = 0
      for (const [id, messages] of Object.entries(plainObject(old.chats) ? old.chats : {})) {
        if (!isChatId(id) || id in state.chats) continue
        const clean = cleanMessages(messages)
        if (!clean || !clean.length) continue
        const bytes = encrypt(key, `chat:${id}`, Buffer.from(JSON.stringify({ messages: clean }), 'utf8'))
        await queue(`chat:${id}`, () => writeFile(chatFile(id), bytes))
        state.chats[id] = now() - Object.keys(state.chats).length
        count++
      }
      const merged = cleanState({ titles: old.titles, pinned: old.pinned, drafts: old.drafts, current: old.current })
      state.titles = { ...merged.titles, ...state.titles }
      state.drafts = { ...merged.drafts, ...state.drafts }
      state.pinned = [...new Set([...state.pinned, ...merged.pinned])].slice(0, LIMITS.pinned)
      if (!state.current && merged.current) state.current = merged.current
      await pruneChats()
      await saveState()
      return count
    },

    /** Everything AI Chat kept, as Clear memory asks. The key stays. */
    async clear () {
      if (!(await made())) return true
      await load()
      for (const id of Object.keys(state.chats)) deleted.add(id)
      clearTimeout(stateTimer)
      stateTimer = null
      await Promise.all([...queues.values()].map((p) => p.catch(() => {})))
      await fs.rm(chatsDir, { recursive: true, force: true })
      await fs.rm(mediaDir, { recursive: true, force: true })
      state = emptyState()
      await saveState()
      return true
    },

    saveState,
    flushSync,

    /** Forgets what it read, for a profile whose folder went (Reset P2P Data). */
    reset () {
      clearTimeout(stateTimer)
      stateTimer = null
      key = null
      state = null
      deleted.clear()
    }
  }
}
