import Holesail from 'holesail'
import { createLogger } from '../logger.js'
import { askNotePortOnLan, findNoteOnLan, hostNoteOnLan, noteKeys, openNoteOnLan, reachNoteOnLan, startNoteHost } from './p2pmd-lan.js'
import http from 'http'
import fs from 'fs'
import path from 'path'
import { app, safeStorage } from 'electron'
import * as Y from 'yjs'
import { takeOpenedFile } from '../open-in-p2pmd.js'

const log = createLogger('protocols:hs')

// The largest note a page can save. A file opened with P2PMD is held to the
// same size before it becomes a note (main.js).
export const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024

const roomSessions = new Map()
const roomPorts = new Map()
let peerSequence = 0
const EDIT_ACTIVITY_DEBOUNCE_MS = 1200
const TYPING_STALE_MS = 2500

// Rate limiting: track requests per IP/action
const rateLimits = new Map() // key -> { count, resetAt }

// Debug mode - only log sensitive data in development
const DEBUG = process.env.NODE_ENV === 'development'

const MARKDOWN_IT_PATH = path.join(app.getAppPath(), 'src', 'pages', 'p2p', 'p2pmd', 'lib', 'markdown-it.min.js')
let markdownItScript = ''
try { markdownItScript = fs.readFileSync(MARKDOWN_IT_PATH, 'utf-8') } catch {}

const YJS_PATH = path.join(app.getAppPath(), 'src', 'pages', 'p2p', 'p2pmd', 'lib', 'yjs.min.js')
let yjsScript = ''
try { yjsScript = fs.readFileSync(YJS_PATH, 'utf-8') } catch {}

const FAVICON_PATH = path.join(app.getAppPath(), 'src', 'pages', 'static', 'assets', 'favicon.ico')
let faviconBuffer = null
try { faviconBuffer = fs.readFileSync(FAVICON_PATH) } catch {}

const PORTS_FILE = path.join(app.getPath('userData'), 'peersky-ports.json')
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json')

function getCurrentTheme () {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const data = fs.readFileSync(SETTINGS_FILE, 'utf8')
      const parsed = JSON.parse(data)
      return parsed.theme || 'dark'
    }
  } catch {}
  return 'dark'
}

function loadPortsFromFile () {
  try {
    if (fs.existsSync(PORTS_FILE)) {
      const data = fs.readFileSync(PORTS_FILE, 'utf8')
      const parsed = JSON.parse(data)
      Object.entries(parsed).forEach(([key, value]) => {
        // Support old format (just port number) and new format ({port, seed})
        if (typeof value === 'number') {
          roomPorts.set(key, { port: value, seed: null })
        } else if (value && typeof value === 'object') {
          // SECURITY: Decrypt seed if present
          const decryptedSeed = value.seed ? decryptSeed(value.seed) : null
          roomPorts.set(key, { port: value.port, seed: decryptedSeed })
        }
      })
      log.info('[p2pmd] loaded ports from file', { count: roomPorts.size })
    }
  } catch (err) {
    log.error('[p2pmd] failed to load ports', err)
  }
}

function savePortsToFile () {
  try {
    // SECURITY: Encrypt seeds before saving
    const obj = {}
    for (const [key, value] of roomPorts.entries()) {
      obj[key] = {
        port: value.port,
        seed: value.seed ? encryptSeed(value.seed) : null
      }
    }
    fs.writeFileSync(PORTS_FILE, JSON.stringify(obj, null, 2), 'utf8')
  } catch (err) {
    log.error('[p2pmd] failed to save ports', err)
  }
}

// SECURITY: CORS headers for local HTTP server responses
// Note: Electron custom protocols (peersky://, bt://, ipfs://, hyper://) don't send Origin headers
// Security is enforced via hostname validation (urlObj.hostname !== "p2pmd") in protocol handler
// This prevents external websites from calling hs://p2pmd APIs
function getCorsHeaders (session) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  }
}

// SECURITY: Rate limiting to prevent DoS
function checkRateLimit (key, maxRequests = 10, windowMs = 60000) {
  const now = Date.now()
  const limit = rateLimits.get(key)

  if (!limit || now > limit.resetAt) {
    rateLimits.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }

  if (limit.count >= maxRequests) {
    return false
  }

  limit.count++
  return true
}

// SECURITY: Encrypt/decrypt seeds using Electron's safeStorage
function encryptSeed (seed) {
  if (!seed) return null
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(seed)
      return encrypted.toString('base64')
    }
  } catch (err) {
    log.error('[p2pmd] Failed to encrypt seed:', err.message)
  }
  return seed // Fallback to plain text if encryption unavailable
}

/** A seed is 32 bytes, stored as hex. Rooms saved before seeds were encrypted hold this shape. */
const PLAINTEXT_SEED = /^[0-9a-f]{64}$/i

/**
 * Recover a stored seed, or null when it cannot be recovered.
 *
 * Returning the stored value unchanged on failure used to look like a harmless
 * fallback, but the stored value is ciphertext: it went on to be read as hex,
 * producing a short buffer that made holesail assert and took the whole rehost
 * request down with it. A seed that cannot be decrypted is no seed, and the
 * caller re-hosts from the room key instead, which keeps the same room URL.
 *
 * The one value worth passing through is a seed written before seeds were
 * encrypted, which is already the plaintext hex the caller wants.
 */
function decryptSeed (encryptedSeed) {
  if (!encryptedSeed) return null
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const buffer = Buffer.from(encryptedSeed, 'base64')
      return safeStorage.decryptString(buffer)
    }
    log.warn('[p2pmd] Seed decryption unavailable; re-hosting from the room key instead')
  } catch (err) {
    log.error('[p2pmd] Failed to decrypt seed:', err.message)
  }
  return PLAINTEXT_SEED.test(encryptedSeed) ? encryptedSeed : null
}

/**
 * A stored seed as the 32 bytes holesail requires, or null.
 *
 * Anything else is dropped rather than passed on: holesail asserts on a
 * wrong-sized seed, and that assertion is not catchable by the caller.
 */
function toSeedBuffer (seed) {
  if (!seed || typeof seed !== 'string') return null
  const buffer = Buffer.from(seed, 'hex')
  if (buffer.length !== 32) {
    log.warn('[p2pmd] Ignoring a stored seed that is not 32 bytes; re-hosting from the room key')
    return null
  }
  return buffer
}

/**
 * How to host a note again at the address it already has.
 *
 * A private note's key is the secret its seed is hashed from, so the key alone
 * brings the note back. A public note's key is its public key, which gives no
 * seed, so the seed saved when it was made is put back instead. Putting a seed
 * back on a private note left Holesail to make up a key of its own: the note
 * stayed reachable at its real address, but this computer took the made-up one
 * as the note's address and saved edits and line authors under it, where the
 * next open never looked. A private key is never hosted in the open either.
 */
export function rehostPlan (key, { secure = null, savedSeed = null } = {}) {
  const keyIsPrivate = Holesail.urlParser(key).secure === true
  const seed = keyIsPrivate ? null : (savedSeed || null)
  return {
    secure: keyIsPrivate || secure === true,
    key: seed ? null : key,
    seed
  }
}

// SECURITY: Redact sensitive data for logging
const CLIENT_PROXY_BIND_MS = 3000

// Whether a Holesail client's local proxy came up. It keeps an error listener
// for good, so a later failure is logged rather than thrown.
export function waitForClientProxy (instance, timeoutMs = CLIENT_PROXY_BIND_MS) {
  const client = instance?.dht
  const proxy = client?.proxy
  if (!proxy || typeof proxy.on !== 'function') return Promise.resolve({ ok: true })
  proxy.on('error', (error) => {
    log.error('[p2pmd] Local proxy error:', error?.message || error)
  })
  if (client.state === 'listening') return Promise.resolve({ ok: true })

  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: true }), timeoutMs)
    proxy.once('listening', () => finish({ ok: true }))
    proxy.once('error', (error) => finish({ ok: false, error, port: client.args?.port }))
  })
}

function redactKey (key) {
  if (!key || typeof key !== 'string') return null
  return key.length > 10 ? `${key.slice(0, 10)}...` : key
}

function buildJsonResponse (statusCode, payload) {
  return new Response(JSON.stringify(payload), {
    status: statusCode,
    headers: {
      'Content-Type': 'application/json',
      ...getCorsHeaders()
    }
  })
}

function buildTextResponse (statusCode, text) {
  return new Response(text, {
    status: statusCode,
    headers: {
      'Content-Type': 'text/plain',
      ...getCorsHeaders()
    }
  })
}

function createSession (key = null) {
  return {
    key,
    server: null,
    host: '127.0.0.1',
    port: null,
    originalPort: null,
    sseClients: new Map(),
    sockets: new Set(),
    docState: { content: '', updatedAt: Date.now() },
    holesailServer: null,
    holesailClient: null,
    ydoc: null,
    ytext: null,
    activityLog: [],
    activitySequence: 0,
    editLogTimers: new Map(),
    peerMetaByClientId: new Map(),
    unknownPeerSequence: 0,
    unknownPeerBySource: new Map()
  }
}

function initSessionCrdt (session, initialText = '', initialYjsState = null, preserveExisting = false) {
  // Preserve Y.Doc with peer edits when preserveExisting=true
  if (preserveExisting && session.ydoc && session.ytext) {
    const existingContent = session.ytext.toString()
    if (existingContent.length > 0) {
      session.docState.content = existingContent
      session.docState.updatedAt = Date.now()
      return
    }
  }

  if (session.ydoc) {
    try { session.ydoc.destroy() } catch {}
  }
  session.ydoc = new Y.Doc()
  session.ytext = session.ydoc.getText('content')

  let restoredFromYjsState = false
  if (typeof initialYjsState === 'string' && initialYjsState.length > 0) {
    try {
      const updateBytes = new Uint8Array(Buffer.from(initialYjsState, 'base64'))
      Y.applyUpdate(session.ydoc, updateBytes, 'initial-restore')
      restoredFromYjsState = true
    } catch (err) {
      console.warn('[p2pmd] Failed to restore initial Yjs state, falling back to text:', err.message)
    }
  }
  if (!restoredFromYjsState && initialText) {
    session.ydoc.transact(() => session.ytext.insert(0, initialText))
  }
  session.docState.content = session.ytext.toString()
  session.docState.updatedAt = Date.now()
}

function getExistingSession (key) {
  if (!key) return null
  return roomSessions.get(key) || null
}

/**
 * A note that is open on this computer now, for AI Chat's agents
 * (src/llm/agents/notes.js): the port its /doc answers on, and whether this
 * computer hosts it. null for a note that is not open. A change sent to
 * that port reaches every tab and device in the note, as a person's does.
 * @param {string} key The note's key, with or without hs://.
 * @returns {{ port: number, hosts: boolean } | null}
 */
export function openNote (key) {
  if (typeof key !== 'string' || !key) return null
  const bare = key.startsWith('hs://') ? key.slice(5) : key
  const session = getExistingSession(`hs://${bare}`) || getExistingSession(bare)
  if (!session || !Number.isInteger(session.port) || session.port <= 0) return null
  const hosts = Boolean(session.server && session.holesailServer)
  if (!hosts && !session.holesailClient) return null
  return { port: session.port, hosts }
}

// Every note keeps its port, and the start page offers the last one for the
// next note, so two notes made one after the other were both on 51525. Then
// neither opened while the other was open, and the error blamed "another
// PeerSky". A note now moves off a port another note open here is on, and a
// new note takes none that another note has.
function portOfAnotherOpenNote (session, port) {
  if (!port) return false
  for (const other of roomSessions.values()) {
    if (other !== session && other.port === port && (other.server || other.holesailClient)) return true
  }
  return false
}

function portOfAnotherNote (session, port) {
  if (!port) return false
  for (const [key, entry] of roomPorts) {
    if (key !== session?.key && entry?.port === port) return true
  }
  return portOfAnotherOpenNote(session, port)
}

// Holesail listens on 8989 when the host's record on the DHT gives it no port,
// as when a phone host's record lapsed while the phone slept, and a note
// joined that way showed 8989 here from then on, whatever its host's port was.
// A join now takes a free port instead. A note kept here on 8989 is joined
// without asking for it, so it takes its host's port when the host has one.
export const HOLESAIL_DEFAULT_PORT = 8989

export function landedOnDefaultPort (client, requestedPort) {
  return requestedPort !== HOLESAIL_DEFAULT_PORT && client?.info?.port === HOLESAIL_DEFAULT_PORT
}

function findFreePort () {
  return new Promise((resolve, reject) => {
    const probe = http.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

function normalizePeerRole (role) {
  if (role === 'host') return 'host'
  if (role === 'client') return 'client'
  return 'viewer'
}

function sanitizePeerName (value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/\s+/g, ' ').slice(0, 32)
}

// A color as editors draw it in a style attribute: #RRGGBB, or hsl(H S% L%)
// as the phone and getPeerColor write it. The phone's was refused, so the host
// gave the phone a color of its own: one person in two colors, the phone's on
// the lines it filed itself and the host's on the lines the host gave it.
function sanitizePeerColor (value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase()
  if (/^hsl\(\d{1,3}(\.\d+)? \d{1,3}(\.\d+)?% \d{1,3}(\.\d+)?%\)$/.test(trimmed)) return trimmed
  return ''
}

function getPeerColor (seed) {
  const source = String(seed || 'peer')
  let hash = 0
  for (let i = 0; i < source.length; i++) {
    hash = ((hash << 5) - hash) + source.charCodeAt(i)
    hash |= 0
  }
  const hue = Math.abs(hash) % 360
  return `hsl(${hue} 72% 44%)`
}

function getPeerDisplayName (client) {
  if (!client) return 'Peer'
  const sanitized = sanitizePeerName(client.name || '')
  if (sanitized) return sanitized
  if (client.id) return `Peer #${client.id}`
  if (client.clientId) return `Peer ${String(client.clientId).slice(0, 8)}`
  return 'Peer'
}

function getPeerCount (session) {
  let count = 0
  for (const client of session.sseClients.values()) {
    if (client.role !== 'host') count += 1
  }
  return count
}

// changedOnly: line authors only for the people whose authors changed since
// the last list went out. Editors merge each list into what they have, so a
// list without someone's authors takes nothing away. Anyone connecting gets
// everyone's in full when their stream opens.
function getPeerList (session, { changedOnly = false } = {}) {
  const now = Date.now()
  return Array.from(session.sseClients.values())
    .sort((a, b) => {
      if (a.role === 'host' && b.role !== 'host') return -1
      if (a.role !== 'host' && b.role === 'host') return 1
      return (a.joinedAt || 0) - (b.joinedAt || 0)
    })
    .map((client) => {
      const isFreshTyping = client.isTyping === true &&
        Number.isFinite(Number(client.lastTypingAt)) &&
        (now - Number(client.lastTypingAt) <= TYPING_STALE_MS)
      if (client.isTyping && !isFreshTyping) {
        client.isTyping = false
      }
      return {
        id: client.id,
        role: normalizePeerRole(client.role),
        clientId: client.clientId || null,
        name: getPeerDisplayName(client),
        color: client.color || getPeerColor(client.clientId || client.id),
        isTyping: isFreshTyping,
        cursorLine: Number.isFinite(Number(client.cursorLine)) ? Number(client.cursorLine) : null,
        cursorColumn: Number.isFinite(Number(client.cursorColumn)) ? Number(client.cursorColumn) : null,
        selectionStart: Number.isFinite(Number(client.selectionStart)) ? Number(client.selectionStart) : null,
        selectionEnd: Number.isFinite(Number(client.selectionEnd)) ? Number(client.selectionEnd) : null,
        joinedAt: Number.isFinite(Number(client.joinedAt)) ? Number(client.joinedAt) : Date.now(),
        updatedAt: Number.isFinite(Number(client.updatedAt)) ? Number(client.updatedAt) : Date.now(),
        lineAttributions: changedOnly && !lineAttributionsUnsent(client)
          ? null
          : (client.lineAttributions || null)
      }
    })
}

function lineAttributionsUnsent (client) {
  return (client.lineAttributionsVersion || 0) !== (client.lineAttributionsSentVersion || 0)
}

// The sender's own lines. The phone's editor sends the whole note's authors
// as lineAttributions, which its own host keeps for the note, and its own lines
// as peerLineAttributions; the desktop editor sends only its own, as
// lineAttributions. Reading lineAttributions as a phone's own filed everyone's
// lines under that phone, and the phone then showed them as written on it.
function senderLineAttributions (parsed) {
  return parsed?.peerLineAttributions ?? parsed?.lineAttributions
}

function markLineAttributionsChanged (target) {
  target.lineAttributionsVersion = (target.lineAttributionsVersion || 0) + 1
}

function findClientByClientId (session, clientId) {
  if (!session || !clientId) return null
  for (const client of session.sseClients.values()) {
    if (client.clientId === clientId) return client
  }
  return null
}

function addActivity (session, entry = {}) {
  if (!session) return null
  session.activitySequence = (session.activitySequence || 0) + 1
  const id = session.activitySequence
  const fallbackPeerName = Number.isFinite(Number(entry.peerId)) ? `Peer #${Number(entry.peerId)}` : 'Peer'
  const event = {
    id,
    type: typeof entry.type === 'string' ? entry.type : 'event',
    role: normalizePeerRole(entry.role || 'client'),
    name: sanitizePeerName(entry.name || '') || fallbackPeerName,
    clientId: typeof entry.clientId === 'string' ? entry.clientId : null,
    message: typeof entry.message === 'string' ? entry.message : '',
    timestamp: Date.now()
  }
  session.activityLog.unshift(event)
  if (session.activityLog.length > 200) {
    session.activityLog.length = 200
  }
  return event
}

function getOrCreatePeerMeta (session, clientId, hints = {}) {
  if (!session || !clientId) return null
  if (!session.peerMetaByClientId) session.peerMetaByClientId = new Map()
  let meta = session.peerMetaByClientId.get(clientId) || null
  if (!meta) {
    session.unknownPeerSequence = (session.unknownPeerSequence || 0) + 1
    meta = {
      id: session.unknownPeerSequence,
      clientId,
      role: normalizePeerRole(hints.role || 'client'),
      name: '',
      color: '',
      lastCursorLine: null,
      lastCursorColumn: null,
      updatedAt: Date.now()
    }
    session.peerMetaByClientId.set(clientId, meta)
  }

  const hintedId = Number(hints.id)
  if (Number.isInteger(hintedId) && hintedId > 0) meta.id = hintedId
  if (hints.role) meta.role = normalizePeerRole(hints.role)
  const sanitizedName = sanitizePeerName(hints.name || '')
  if (sanitizedName) {
    meta.name = sanitizedName
    renameLineAttributionOwner(meta, sanitizedName)
  }
  const sanitizedColor = sanitizePeerColor(hints.color || '')
  if (sanitizedColor) meta.color = sanitizedColor
  if (Number.isFinite(Number(hints.cursorLine))) meta.lastCursorLine = Number(hints.cursorLine)
  if (Number.isFinite(Number(hints.cursorColumn))) meta.lastCursorColumn = Number(hints.cursorColumn)
  if (hints.lineAttributions && typeof hints.lineAttributions === 'object') {
    mergeLineAttributions(meta, hints.lineAttributions, getPeerDisplayName(meta))
  }
  meta.updatedAt = Date.now()
  return meta
}

function syncPeerMetaFromActor (session, actor) {
  if (!session || !actor || !actor.clientId) return null
  return getOrCreatePeerMeta(session, actor.clientId, {
    id: actor.id,
    role: actor.role,
    name: actor.name,
    color: actor.color,
    cursorLine: actor.cursorLine,
    cursorColumn: actor.cursorColumn,
    lineAttributions: actor.lineAttributions
  })
}

// An editor sends all of its own lines every time, so what it sends replaces
// what it had: a line it no longer sends is no longer its. Kept as a union, a
// laptop that replaced a long note with one line went on owning lines 2 to 39
// for whoever typed there next. Each line keeps the time of its edit, so a
// line two people sent goes to the newer edit on every device.
function mergeLineAttributions (target, lineAttributions, fallbackName = '', session = null) {
  if (!target || !lineAttributions || typeof lineAttributions !== 'object') return
  const fallback = sanitizePeerName(fallbackName || '')
  const now = Date.now()
  const next = {}
  for (const [line, info] of Object.entries(lineAttributions)) {
    const lineNum = Number(line)
    if (!Number.isFinite(lineNum) || lineNum < 1) continue
    if (!info || typeof info !== 'object') continue
    const color = sanitizePeerColor(info.color)
    if (!color) continue
    const key = String(Math.floor(lineNum))
    const name = sanitizePeerName(typeof info.name === 'string' ? info.name : '') || fallback
    // A line that stays with the same person keeps the time it became theirs,
    // which is all a rival claim is weighed against, so typing in it does not
    // send everyone's lines out again on every key.
    const current = target.lineAttributions?.[key]
    if (current && current.name === name && current.color === color && Number(current.updatedAt) > 0) {
      next[key] = current
      continue
    }
    const editedAt = Number(info.updatedAt)
    next[key] = {
      name,
      color,
      // A clock ahead of this one does not win every line from now on.
      updatedAt: Number.isFinite(editedAt) && editedAt > 0 ? Math.min(editedAt, now) : now
    }
  }
  if (sameLineAttributions(target.lineAttributions, next)) return
  target.lineAttributions = next
  markLineAttributionsChanged(target)
  if (session) settleLineOwners(session, target)
}

function sameLineAttributions (a, b) {
  const aKeys = Object.keys(a || {})
  if (aKeys.length !== Object.keys(b || {}).length) return false
  for (const key of aKeys) {
    const x = a[key]
    const y = b[key]
    if (!x || !y || x.name !== y.name || x.color !== y.color || x.updatedAt !== y.updatedAt) return false
  }
  return true
}

// Whether one claim to a line stands over another: the newer edit, and of two
// at the same moment, the same one the editors pick (p2pmd's line-authors.js).
function isNewerLineClaim (claim, claimClientId, other, otherClientId) {
  const at = Number(claim?.updatedAt) || 0
  const otherAt = Number(other?.updatedAt) || 0
  if (at !== otherAt) return at > otherAt
  return String(claimClientId || '') >= String(otherClientId || '')
}

// One person to a line among the people here: the one whose edit of it is
// newest.
function settleLineOwners (session, owner) {
  if (!session || !owner?.lineAttributions) return
  let ownerChanged = false
  for (const client of session.sseClients.values()) {
    if (!client || client === owner || !client.lineAttributions) continue
    let changed = false
    for (const line of Object.keys(owner.lineAttributions)) {
      const theirs = client.lineAttributions[line]
      if (!theirs) continue
      if (isNewerLineClaim(owner.lineAttributions[line], owner.clientId, theirs, client.clientId)) {
        delete client.lineAttributions[line]
        changed = true
      } else {
        delete owner.lineAttributions[line]
        ownerChanged = true
      }
    }
    if (changed) markLineAttributionsChanged(client)
  }
  if (ownerChanged) markLineAttributionsChanged(owner)
}

function renameLineAttributionOwner (target, nextName) {
  if (!target || !target.lineAttributions || typeof target.lineAttributions !== 'object') return
  const sanitized = sanitizePeerName(nextName || '')
  if (!sanitized) return
  let changed = false
  for (const [line, info] of Object.entries(target.lineAttributions)) {
    if (!info || typeof info !== 'object' || typeof info.color !== 'string') continue
    if (info.name === sanitized) continue
    target.lineAttributions[line] = { ...info, name: sanitized }
    changed = true
  }
  if (changed) markLineAttributionsChanged(target)
}

function markEditedLineAttribution (session, actor, cursorLine) {
  if (!session || !actor) return
  const lineNum = Number(cursorLine)
  if (!Number.isFinite(lineNum) || lineNum < 1) return
  const lineKey = String(Math.floor(lineNum))
  // Enforce one owner per line: when someone edits a line, clear that line from others.
  for (const client of session.sseClients.values()) {
    if (!client || client === actor || !client.lineAttributions) continue
    if (Object.prototype.hasOwnProperty.call(client.lineAttributions, lineKey)) {
      delete client.lineAttributions[lineKey]
      markLineAttributionsChanged(client)
    }
  }
  if (!actor.lineAttributions) actor.lineAttributions = {}
  const next = {
    name: getPeerDisplayName(actor),
    color: actor.color || getPeerColor(actor.clientId || actor.id),
    updatedAt: Date.now()
  }
  const current = actor.lineAttributions[lineKey]
  if (current && current.name === next.name && current.color === next.color && Number(current.updatedAt) > 0) return
  actor.lineAttributions[lineKey] = next
  markLineAttributionsChanged(actor)
}

function getOrCreateUnknownPeerId (session, sourceKey = '') {
  if (!session) return null
  if (!session.unknownPeerBySource) session.unknownPeerBySource = new Map()
  const normalizedSource = String(sourceKey || 'unknown')
  let peerId = session.unknownPeerBySource.get(normalizedSource) || null
  if (!Number.isFinite(Number(peerId))) {
    session.unknownPeerSequence = (session.unknownPeerSequence || 0) + 1
    peerId = session.unknownPeerSequence
    session.unknownPeerBySource.set(normalizedSource, peerId)
  }
  return Number(peerId)
}

function scheduleEditActivity (session, entry = {}) {
  if (!session) return
  const clientId = typeof entry.clientId === 'string' ? entry.clientId : ''
  const sourceKey = typeof entry.sourceKey === 'string' ? entry.sourceKey : ''
  let hintedPeerId = Number.isFinite(Number(entry.peerId)) ? Number(entry.peerId) : null
  if (!hintedPeerId && !clientId) {
    hintedPeerId = getOrCreateUnknownPeerId(session, sourceKey || 'unknown')
  }
  const hintedCursorLine = Number.isFinite(Number(entry.cursorLine)) ? Number(entry.cursorLine) : null
  const hintedCursorColumn = Number.isFinite(Number(entry.cursorColumn)) ? Number(entry.cursorColumn) : null
  const hintedRole = normalizePeerRole(entry.role || 'client')
  const hintedName = sanitizePeerName(entry.name || '')
  const cachedMeta = clientId
    ? getOrCreatePeerMeta(session, clientId, {
      id: hintedPeerId,
      role: hintedRole,
      name: hintedName,
      cursorLine: hintedCursorLine,
      cursorColumn: hintedCursorColumn
    })
    : null

  const key = clientId || (hintedPeerId ? `peer-${hintedPeerId}` : `source-${sourceKey || 'unknown'}`)
  if (!key) return
  if (!session.editLogTimers) session.editLogTimers = new Map()
  const existing = session.editLogTimers.get(key)
  if (existing) clearTimeout(existing)

  const timer = setTimeout(() => {
    session.editLogTimers.delete(key)
    const actor = clientId ? findClientByClientId(session, clientId) : null
    const meta = actor ? syncPeerMetaFromActor(session, actor) : (cachedMeta || (clientId ? getOrCreatePeerMeta(session, clientId) : null))
    const resolvedPeerId = actor?.id || meta?.id || hintedPeerId || null
    const resolvedName = actor
      ? getPeerDisplayName(actor)
      : (sanitizePeerName(meta?.name || hintedName) || (resolvedPeerId ? `Peer #${resolvedPeerId}` : 'Peer'))
    const resolvedRole = actor?.role || meta?.role || hintedRole
    const lineNumber = Number.isFinite(Number(entry.cursorLine))
      ? Number(entry.cursorLine)
      : (Number.isFinite(Number(actor?.cursorLine))
          ? Number(actor.cursorLine)
          : (Number.isFinite(Number(meta?.lastCursorLine)) ? Number(meta.lastCursorLine) : null))
    const columnNumber = Number.isFinite(Number(entry.cursorColumn))
      ? Number(entry.cursorColumn)
      : (Number.isFinite(Number(actor?.cursorColumn))
          ? Number(actor.cursorColumn)
          : (Number.isFinite(Number(meta?.lastCursorColumn)) ? Number(meta.lastCursorColumn) : null))
    const positionHint = (lineNumber && columnNumber)
      ? ` (line ${lineNumber}, col ${columnNumber})`
      : (lineNumber ? ` (line ${lineNumber})` : '')
    const activity = addActivity(session, {
      type: 'edit',
      role: resolvedRole,
      name: resolvedName,
      peerId: resolvedPeerId,
      clientId: clientId || actor?.clientId || null,
      message: `${resolvedName} edited the document${positionHint}`
    })
    broadcastActivity(session, activity)
  }, EDIT_ACTIVITY_DEBOUNCE_MS)

  session.editLogTimers.set(key, timer)
}

function broadcastPeers (session) {
  const count = getPeerCount(session)
  for (const client of session.sseClients.values()) {
    client.res.write(`event: peers\ndata: ${count}\n\n`)
  }
}

function broadcastPeerList (session) {
  if (session.peerListTimer) {
    clearTimeout(session.peerListTimer)
    session.peerListTimer = null
  }
  // A long note worked on by many people carries thousands of line authors,
  // and sending them all with every list kept 100 people at 300 KB a second
  // each.
  const payload = JSON.stringify(getPeerList(session, { changedOnly: true }))
  for (const client of session.sseClients.values()) {
    client.lineAttributionsSentVersion = client.lineAttributionsVersion || 0
    client.res.write(`event: peerlist\ndata: ${payload}\n\n`)
  }
}

// Typing and cursor moves come several times a second from each person, and
// the list carries everyone in the note, so sending it on each one grew with
// the square of the room: 100 people, 10 of them typing, was 334 MB a second
// out of the host. It goes out four times a second, and less often in a big
// room, where nobody follows every cursor: once a second at 100 people. Joins
// and leaves still go out at once.
const PEER_LIST_INTERVAL_MS = 250
const PEER_LIST_MS_PER_PERSON = 10

function peerListInterval (session) {
  return Math.max(PEER_LIST_INTERVAL_MS, session.sseClients.size * PEER_LIST_MS_PER_PERSON)
}

function schedulePeerListBroadcast (session) {
  if (session.peerListTimer) return
  session.peerListTimer = setTimeout(() => {
    session.peerListTimer = null
    broadcastPeerList(session)
  }, peerListInterval(session))
  session.peerListTimer.unref?.()
}

function broadcastActivity (session, activity) {
  if (!session || !activity) return
  const payload = JSON.stringify(activity)
  for (const client of session.sseClients.values()) {
    client.res.write(`event: activity\ndata: ${payload}\n\n`)
  }
}

function broadcastUpdate (session) {
  const payload = JSON.stringify(session.docState)
  for (const client of session.sseClients.values()) {
    client.res.write(`event: update\ndata: ${payload}\n\n`)
  }
}

function broadcastYjsUpdate (session, base64Update) {
  for (const client of session.sseClients.values()) {
    client.res.write(`event: yjsupdate\ndata: ${base64Update}\n\n`)
  }
}

function applyTextDiffToYText (ytextRef, oldText, newText) {
  if (!ytextRef || oldText === newText) return
  let prefixLen = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefixLen < minLen && oldText[prefixLen] === newText[prefixLen]) prefixLen++

  let oldSuffix = oldText.length
  let newSuffix = newText.length
  while (oldSuffix > prefixLen && newSuffix > prefixLen &&
         oldText[oldSuffix - 1] === newText[newSuffix - 1]) {
    oldSuffix--
    newSuffix--
  }

  const deleteLen = oldSuffix - prefixLen
  const insertStr = newText.slice(prefixLen, newSuffix)
  ytextRef.doc.transact(() => {
    if (deleteLen > 0) ytextRef.delete(prefixLen, deleteLen)
    if (insertStr) ytextRef.insert(prefixLen, insertStr)
  })
}

// A note's server sits on 127.0.0.1 and answers with CORS *, so any web page
// on this machine could read a note and push edits that reach every peer. It
// answers only requests for this machine by name, which a page that rebound
// its own name to 127.0.0.1 cannot send, and only from PeerSky's pages, a
// note's own page on 127.0.0.1 (a joined device's port may differ from the
// host's), or a client that is not a web page at all.
const DOC_REQUEST_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i
const DOC_REQUEST_ORIGIN = /^(?:peersky:\/\/p2p|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?)$/i

export function docRequestAllowed (headers = {}) {
  if (!DOC_REQUEST_HOST.test(String(headers.host || ''))) return false
  return headers.origin === undefined || DOC_REQUEST_ORIGIN.test(String(headers.origin))
}

function handleDocRequest (req, res, session) {
  if (!docRequestAllowed(req.headers)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' })
    res.end('Forbidden')
    return
  }
  const url = new URL(req.url, `http://${session.host}:${session.port}`)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    })
    res.end()
    return
  }

  if (url.pathname === '/lib/markdown-it.min.js' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400'
    })
    res.end(markdownItScript)
    return
  }

  if (url.pathname === '/lib/yjs.min.js' && req.method === 'GET') {
    if (!yjsScript) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('Not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/javascript',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400'
    })
    res.end(yjsScript)
    return
  }

  if (url.pathname === '/favicon.ico' && req.method === 'GET') {
    if (faviconBuffer) {
      res.writeHead(200, {
        'Content-Type': 'image/x-icon',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400'
      })
      res.end(faviconBuffer)
    } else {
      res.writeHead(404)
      res.end()
    }
    return
  }

  if ((url.pathname === '/' || url.pathname === '/index.html') && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    })
    res.end(`<!DOCTYPE html>
<html lang="en" data-theme="${getCurrentTheme()}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <title>p2pmd</title>
  <style>
    @import url("browser://theme/index.css");
    html { 
      color-scheme: light dark;
      background: var(--browser-theme-background, #ffffff); 
      color: var(--browser-theme-text-color, #111111); 
    }
    body { 
      font-family: var(--browser-theme-font-family, system-ui, -apple-system, sans-serif); 
      margin: 0; 
      padding: 16px; 
      background: var(--browser-theme-background, #ffffff); 
      color: var(--browser-theme-text-color, #111111); 
      height: 100vh; 
      box-sizing: border-box; 
    }
    * {
      scrollbar-width: thin;
      scrollbar-color: rgba(128,128,128,0.4) transparent;
    }
    *::-webkit-scrollbar { width: 6px; }
    *::-webkit-scrollbar-track { background: transparent; }
    *::-webkit-scrollbar-thumb { background: rgba(128,128,128,0.4); border-radius: 3px; }
    #editor { 
      width: 100%; 
      height: calc(100vh - 80px); 
      border: none; 
      background: transparent; 
      color: var(--browser-theme-text-color, #111111); 
      font-size: 1rem; 
      resize: none; 
      outline: none; 
    }
    #preview { 
      display: none; 
      width: 100%; 
      height: calc(100vh - 80px); 
      overflow: auto; 
    }
    #controls { 
      position: fixed; 
      bottom: 16px; 
      left: 16px; 
      right: 16px; 
      text-align: center; 
    }
    button { 
      background: var(--peersky-nav-background, #f3f4f6); 
      color: var(--peersky-nav-button-color, #111111); 
      border: 1px solid var(--browser-theme-primary-highlight, #d1d5db); 
      padding: 4px 12px; 
      border-radius: 4px; 
      cursor: pointer; 
      font-size: 0.9rem; 
    }
    button:hover { 
      background: var(--peersky-nav-button-hover, #e5e7eb); 
    }
    html[data-theme="dark"] { 
      background: var(--browser-theme-background, #0b0b0b); 
      color: var(--browser-theme-text-color, #f3f4f6); 
    }
    html[data-theme="dark"] body { 
      background: var(--browser-theme-background, #0b0b0b); 
      color: var(--browser-theme-text-color, #f3f4f6); 
    }
    html[data-theme="dark"] #editor { 
      color: var(--browser-theme-text-color, #f3f4f6); 
    }
    html[data-theme="dark"] button { 
      background: var(--peersky-nav-background, #1f2937); 
      color: var(--peersky-nav-button-color, #f3f4f6); 
      border-color: var(--browser-theme-primary-highlight, #374151); 
    }
    html[data-theme="dark"] button:hover { 
      background: var(--peersky-nav-button-hover, #374151); 
    }
  </style>
</head>
<body>
  <textarea id="editor" placeholder="Write Markdown here..."></textarea>
  <div id="preview"></div>
  <div id="controls">
    <button id="toggle-preview">👁️</button>
  </div>
  <script src="/lib/markdown-it.min.js"></script>
  <script src="/lib/yjs.min.js"></script>
  <script type="module">
    const editor = document.getElementById('editor');
    const preview = document.getElementById('preview');
    const toggleButton = document.getElementById('toggle-preview');
    let renderer = null;
    let sendTimer = null;
    let lastContent = '';
    let isPreviewMode = false;
    let ydoc = null;
    let ytext = null;
    let prevText = '';
    let pendingUpdate = null;
    let sendUpdateTimer = null;
    let flushRetryTimer = null;
    let isApplyingRemote = false;
    const MAX_PENDING_UPDATE_BYTES = 2 * 1024 * 1024;
    const Y_ORIGIN_REMOTE = 'remote-sse';
    const Y_ORIGIN_LOCAL_INPUT = 'local-input';
    const localClientId = (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID()
      : ('inline-' + Math.random().toString(36).slice(2, 10));
    const localLineAttributions = {};

    function bytesToBase64(bytes) {
      let bin = '';
      for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    function base64ToBytes(b64) {
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }
    function applyTextDiff(ytextRef, oldText, newText, origin = null) {
      if (!ytextRef || oldText === newText) return;
      let pre = 0;
      const minLen = Math.min(oldText.length, newText.length);
      while (pre < minLen && oldText[pre] === newText[pre]) pre++;
      let oldSuf = oldText.length, newSuf = newText.length;
      while (oldSuf > pre && newSuf > pre && oldText[oldSuf-1] === newText[newSuf-1]) { oldSuf--; newSuf--; }
      const delLen = oldSuf - pre;
      const ins = newText.slice(pre, newSuf);
      ytextRef.doc.transact(() => {
        if (delLen > 0) ytextRef.delete(pre, delLen);
        if (ins)        ytextRef.insert(pre, ins);
      }, origin);
    }
    function getCursorMeta() {
      const start = Number.isFinite(editor.selectionStart) ? editor.selectionStart : 0;
      const safeStart = Math.max(0, Math.min(start, (editor.value || '').length));
      const before = (editor.value || '').slice(0, safeStart);
      const lines = before.split('\\n');
      return {
        cursorLine: lines.length,
        cursorColumn: (lines[lines.length - 1] || '').length + 1
      };
    }
    function getLocalColor() {
      const source = String(localClientId || 'peer');
      let hash = 0;
      for (let i = 0; i < source.length; i++) {
        hash = ((hash << 5) - hash) + source.charCodeAt(i);
        hash |= 0;
      }
      return 'hsl(' + (Math.abs(hash) % 360) + ' 72% 44%)';
    }
    function noteCurrentLineAttribution() {
      const cursor = getCursorMeta();
      const line = Number(cursor.cursorLine);
      if (!Number.isFinite(line) || line < 1) return;
      localLineAttributions[String(Math.floor(line))] = {
        name: '',
        color: getLocalColor()
      };
    }
    function getLineAttributionsPayload(cursor) {
      const entries = Object.entries(localLineAttributions);
      if (entries.length > 0) {
        const normalized = {};
        for (const [line, info] of entries) {
          const lineNum = Number(line);
          if (!Number.isFinite(lineNum) || lineNum < 1) continue;
          if (!info || typeof info !== 'object' || typeof info.color !== 'string') continue;
          normalized[String(Math.floor(lineNum))] = {
            name: typeof info.name === 'string' ? info.name : '',
            color: info.color
          };
        }
        if (Object.keys(normalized).length > 0) return normalized;
      }
      return undefined;
    }
    async function flushUpdate() {
      if (!pendingUpdate) return;
      const toSend = pendingUpdate; pendingUpdate = null;
      try {
        const cursor = getCursorMeta();
        const lineAttributions = getLineAttributionsPayload(cursor);
        const res = await fetch('/doc/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            update: bytesToBase64(toSend),
            clientId: localClientId,
            cursorLine: cursor.cursorLine,
            cursorColumn: cursor.cursorColumn,
            lineAttributions
          })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (flushRetryTimer) { clearTimeout(flushRetryTimer); flushRetryTimer = null; }
      } catch {
        let merged = pendingUpdate
          ? window.Y.mergeUpdates([toSend, pendingUpdate])
          : toSend;
        if (merged.byteLength > MAX_PENDING_UPDATE_BYTES && ydoc) {
          try { merged = window.Y.encodeStateAsUpdate(ydoc); } catch {}
        }
        if (merged.byteLength > MAX_PENDING_UPDATE_BYTES) {
          pendingUpdate = null;
          console.warn('[p2pmd] inline editor: dropping oversized pending CRDT update buffer');
        } else {
          pendingUpdate = merged;
        }
        if (!flushRetryTimer && pendingUpdate) {
          flushRetryTimer = setTimeout(() => {
            flushRetryTimer = null;
            flushUpdate();
          }, 1200);
        }
      }
    }

    function render() {
      const value = editor.value || '';
      if (isPreviewMode && renderer) preview.innerHTML = renderer.render(value);
      else if (isPreviewMode) preview.textContent = value;
    }

    function scheduleSend() {
      if (sendTimer) clearTimeout(sendTimer);
      sendTimer = setTimeout(async () => {
        const content = editor.value || '';
        if (content === lastContent) return;
        lastContent = content;
        try {
          const cursor = getCursorMeta();
          const lineAttributions = getLineAttributionsPayload(cursor);
          await fetch('/doc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content,
              clientId: localClientId,
              cursorLine: cursor.cursorLine,
              cursorColumn: cursor.cursorColumn,
              lineAttributions
            })
          });
        } catch {}
      }, 200);
    }

    function togglePreview() {
      isPreviewMode = !isPreviewMode;
      if (isPreviewMode) {
        editor.style.display = 'none';
        preview.style.display = 'block';
        toggleButton.textContent = '✏️';
        render();
      } else {
        editor.style.display = 'block';
        preview.style.display = 'none';
        toggleButton.textContent = '👁️';
      }
    }

    editor.addEventListener('input', () => {
      noteCurrentLineAttribution();
      if (!isPreviewMode) render();
      if (ydoc && ytext) {
        const newText = editor.value;
        const oldText = ytext.toString();
        if (newText === oldText) {
          prevText = oldText;
          return;
        }
        applyTextDiff(ytext, oldText, newText, Y_ORIGIN_LOCAL_INPUT);
        prevText = newText;
      } else {
        scheduleSend();
      }
    });
    toggleButton.addEventListener('click', togglePreview);

    try { renderer = window.markdownit({ html: false, linkify: true, breaks: true }); } catch {}

    const initRes = await fetch('/doc');
    if (initRes.ok) {
      const data = await initRes.json();
      if (data && typeof data.content === 'string') {
        editor.value = data.content;
        prevText = data.content;
        lastContent = data.content;
      }
    }

    if (window.Y) {
      ydoc = new window.Y.Doc();
      ytext = ydoc.getText('content');
      try {
        const yjsRes = await fetch('/doc/yjsstate');
        if (yjsRes.ok) {
          const yjsData = await yjsRes.json();
          if (typeof yjsData.yjsState === 'string') {
            window.Y.applyUpdate(ydoc, base64ToBytes(yjsData.yjsState), Y_ORIGIN_REMOTE);
            const ytContent = ytext.toString();
            if (ytContent) { editor.value = ytContent; prevText = ytContent; lastContent = ytContent; }
          }
        }
      } catch {}
      if (!prevText && editor.value) {
        ydoc.transact(() => ytext.insert(0, editor.value));
      }
      ydoc.on('update', (upd, origin) => {
        if (origin === Y_ORIGIN_REMOTE) return;
        if (isApplyingRemote) return;
        pendingUpdate = pendingUpdate ? window.Y.mergeUpdates([pendingUpdate, upd]) : upd;
        if (sendUpdateTimer) clearTimeout(sendUpdateTimer);
        sendUpdateTimer = setTimeout(flushUpdate, 100);
      });
      ytext.observe((event) => {
        const newContent = ytext.toString();
        // Keep local diff baseline aligned with CRDT text.
        prevText = newContent;
        if (newContent === editor.value) return;
        // Keep caret stable while applying remote inserts/deletes.
        let s = editor.selectionStart ?? 0, e = editor.selectionEnd ?? 0, pos = 0;
        for (const d of event.changes.delta) {
          if (d.retain) { pos += d.retain; }
          else if (d.insert) { const l = typeof d.insert === 'string' ? d.insert.length : 0; if (pos<s) s+=l; if (pos<e) e+=l; pos+=l; }
          else if (d.delete) { const l = d.delete; if (pos<s) s-=Math.min(l,s-pos); if (pos<e) e-=Math.min(l,e-pos); }
        }
        editor.value = newContent;
        editor.setSelectionRange(Math.max(0,Math.min(s,newContent.length)), Math.max(0,Math.min(e,newContent.length)));
        lastContent = newContent;
        render();
      });
    }

    let source = null;
    let reconnectTimer = null;
    function connectSSE() {
      if (source) { try { source.close(); } catch {} }
      source = new EventSource('/events?role=client&clientId=' + encodeURIComponent(localClientId));
      source.onopen = () => {
        if (pendingUpdate) flushUpdate();
      };
      source.addEventListener('yjsupdate', (event) => {
        if (!ydoc) return;
        try {
          isApplyingRemote = true;
          window.Y.applyUpdate(ydoc, base64ToBytes(event.data), Y_ORIGIN_REMOTE);
          prevText = ytext.toString();
          lastContent = prevText;
        } catch {} finally { isApplyingRemote = false; }
      });
      source.addEventListener('update', (event) => {
        if (ydoc) return;
        try {
          const data = JSON.parse(event.data || '{}');
          if (typeof data.content === 'string' && data.content !== editor.value) {
            editor.value = data.content;
            prevText = data.content;
            lastContent = data.content;
            render();
          }
        } catch {}
      });
      source.onerror = () => {
        source.close();
        scheduleReconnect();
      };
    }
    async function reconnect() {
      // Keep local state and let Yjs sync re-converge on reconnect
      connectSSE();
    }
    function scheduleReconnect() {
      if (reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        reconnect();
      }, 3000);
    }
    connectSSE();
  </script>
</body>
</html>`)
    return
  }

  if (url.pathname === '/doc' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    })
    res.end(JSON.stringify(session.docState))
    return
  }

  if (url.pathname === '/doc/yjsstate' && req.method === 'GET') {
    if (!session.ydoc) {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      })
      res.end(JSON.stringify({ yjsState: null }))
      return
    }
    const stateBytes = Y.encodeStateAsUpdate(session.ydoc)
    const stateBase64 = Buffer.from(stateBytes).toString('base64')
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    })
    res.end(JSON.stringify({ yjsState: stateBase64 }))
    return
  }

  if (url.pathname === '/doc/update' && req.method === 'POST') {
    if (!session.ydoc) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ ok: false, error: 'No Y.Doc on this node (client-only session)' }))
      return
    }
    let body = ''
    const MAX_UPDATE_SIZE = 1 * 1024 * 1024
    let overflow = false
    req.on('data', (chunk) => {
      body += chunk.toString()
      if (body.length > MAX_UPDATE_SIZE) {
        overflow = true
        res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: false, error: 'Update too large' }))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (overflow) return
      try {
        const requestSourceKey = `${req.socket?.remoteAddress || 'local'}|${req.headers['user-agent'] || 'ua'}`
        const parsed = JSON.parse(body || '{}')
        const base64 = typeof parsed.update === 'string' ? parsed.update : null
        const fullText = typeof parsed.fullText === 'string' ? parsed.fullText : null
        const clientId = typeof parsed.clientId === 'string' ? parsed.clientId : ''
        const providedName = sanitizePeerName(parsed.name || '')
        const providedColor = sanitizePeerColor(parsed.color || '')
        const cursorLine = Number.isFinite(Number(parsed.cursorLine)) ? Number(parsed.cursorLine) : null
        const cursorColumn = Number.isFinite(Number(parsed.cursorColumn)) ? Number(parsed.cursorColumn) : null
        const selectionStart = Number.isFinite(Number(parsed.selectionStart)) ? Number(parsed.selectionStart) : null
        const selectionEnd = Number.isFinite(Number(parsed.selectionEnd)) ? Number(parsed.selectionEnd) : null
        const actor = clientId ? findClientByClientId(session, clientId) : null
        if (actor) {
          if (providedName) {
            actor.name = providedName
            renameLineAttributionOwner(actor, providedName)
          }
          if (providedColor) actor.color = providedColor
          if (cursorLine !== null) actor.cursorLine = cursorLine
          if (cursorColumn !== null) actor.cursorColumn = cursorColumn
          if (selectionStart !== null) actor.selectionStart = selectionStart
          if (selectionEnd !== null) actor.selectionEnd = selectionEnd
          mergeLineAttributions(actor, senderLineAttributions(parsed), getPeerDisplayName(actor), session)
          actor.isTyping = true
          actor.lastTypingAt = Date.now()
          actor.updatedAt = actor.lastTypingAt
          syncPeerMetaFromActor(session, actor)
          schedulePeerListBroadcast(session)
        } else if (clientId) {
          const peerMeta = getOrCreatePeerMeta(session, clientId, {
            role: 'client',
            name: providedName,
            color: providedColor,
            cursorLine,
            cursorColumn
          })
          // Merge line attributions even for peers without SSE connection yet
          if (peerMeta && senderLineAttributions(parsed)) {
            if (!peerMeta.lineAttributions) peerMeta.lineAttributions = {}
            mergeLineAttributions(peerMeta, senderLineAttributions(parsed), getPeerDisplayName(peerMeta))
          }
        }
        if (!base64) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
          res.end(JSON.stringify({ ok: false, error: 'Missing update field' }))
          return
        }
        let updateBytes
        try {
          updateBytes = new Uint8Array(Buffer.from(base64, 'base64'))
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
          res.end(JSON.stringify({ ok: false, error: 'Invalid base64' }))
          return
        }

        const beforeContent = session.ytext.toString()
        // Only what this update changed goes out. Sending the whole note after
        // every edit grew with the note and the room: ten people in a 100 KB
        // note each received 2.7 MB a second, and every device merged the
        // whole note each time. Anyone joining or reconnecting is sent the
        // whole note when their stream opens, so a change is all an editor
        // ever lacks.
        let delta = null
        const collectDelta = (update) => { delta = delta ? Y.mergeUpdates([delta, update]) : update }
        session.ydoc.on('update', collectDelta)
        try {
          try {
            Y.applyUpdate(session.ydoc, updateBytes, 'client-update')
          } catch (applyErr) {
            console.warn('[p2pmd] /doc/update: Y.applyUpdate rejected payload:', applyErr.message)
            // Fallback path: if client sends full text, reconcile using text diff.
            if (typeof fullText === 'string') {
              try {
                applyTextDiffToYText(session.ytext, beforeContent, fullText)
              } catch (fallbackErr) {
                console.warn('[p2pmd] /doc/update fallback failed:', fallbackErr.message)
                res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
                res.end(JSON.stringify({ ok: false, error: 'Invalid Yjs update payload' }))
                return
              }
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
              res.end(JSON.stringify({ ok: false, error: 'Invalid Yjs update payload' }))
              return
            }
          }
        } finally {
          session.ydoc.off('update', collectDelta)
        }
        const afterContent = session.ytext.toString()

        const contentChanged = beforeContent !== afterContent
        session.docState.content = afterContent
        session.docState.updatedAt = Date.now()
        // A line is someone's once they change it. An update that changed no
        // text, such as a sync on joining, gave whoever sent it the line under
        // their cursor, and took it from whoever wrote it.
        if (contentChanged && actor) markEditedLineAttribution(session, actor, cursorLine !== null ? cursorLine : actor.cursorLine)

        if (delta) broadcastYjsUpdate(session, Buffer.from(delta).toString('base64'))
        if (contentChanged) {
          scheduleEditActivity(session, {
            clientId,
            peerId: actor?.id || null,
            role: actor?.role || 'client',
            name: actor ? getPeerDisplayName(actor) : providedName,
            cursorLine: cursorLine !== null ? cursorLine : actor?.cursorLine,
            cursorColumn: cursorColumn !== null ? cursorColumn : actor?.cursorColumn,
            sourceKey: requestSourceKey
          })
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        console.error('[p2pmd] /doc/update error:', err.message)
        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: false, error: 'Internal error' }))
      }
    })
    return
  }

  if (url.pathname === '/doc' && req.method === 'POST') {
    let body = ''
    const MAX_BODY_SIZE = MAX_DOCUMENT_SIZE
    let overflow = false
    req.on('data', (chunk) => {
      body += chunk.toString()
      if (body.length > MAX_BODY_SIZE) {
        overflow = true
        res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: false, error: 'Document too large' }))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (overflow) return
      try {
        const requestSourceKey = `${req.socket?.remoteAddress || 'local'}|${req.headers['user-agent'] || 'ua'}`
        const parsed = JSON.parse(body || '{}')
        const content = typeof parsed.content === 'string' ? parsed.content : ''
        const clientId = typeof parsed.clientId === 'string' ? parsed.clientId : ''
        const providedName = sanitizePeerName(parsed.name || '')
        const providedColor = sanitizePeerColor(parsed.color || '')
        const cursorLine = Number.isFinite(Number(parsed.cursorLine)) ? Number(parsed.cursorLine) : null
        const cursorColumn = Number.isFinite(Number(parsed.cursorColumn)) ? Number(parsed.cursorColumn) : null
        const selectionStart = Number.isFinite(Number(parsed.selectionStart)) ? Number(parsed.selectionStart) : null
        const selectionEnd = Number.isFinite(Number(parsed.selectionEnd)) ? Number(parsed.selectionEnd) : null
        const actor = clientId ? findClientByClientId(session, clientId) : null
        if (actor) {
          if (providedName) {
            actor.name = providedName
            renameLineAttributionOwner(actor, providedName)
          }
          if (providedColor) actor.color = providedColor
          if (cursorLine !== null) actor.cursorLine = cursorLine
          if (cursorColumn !== null) actor.cursorColumn = cursorColumn
          if (selectionStart !== null) actor.selectionStart = selectionStart
          if (selectionEnd !== null) actor.selectionEnd = selectionEnd
          mergeLineAttributions(actor, senderLineAttributions(parsed), getPeerDisplayName(actor), session)
          actor.isTyping = true
          actor.lastTypingAt = Date.now()
          actor.updatedAt = actor.lastTypingAt
          syncPeerMetaFromActor(session, actor)
          schedulePeerListBroadcast(session)
        } else if (clientId) {
          const peerMeta = getOrCreatePeerMeta(session, clientId, {
            role: 'client',
            name: providedName,
            color: providedColor,
            cursorLine,
            cursorColumn
          })
          // Merge line attributions even for peers without SSE connection yet
          if (peerMeta && senderLineAttributions(parsed)) {
            if (!peerMeta.lineAttributions) peerMeta.lineAttributions = {}
            mergeLineAttributions(peerMeta, senderLineAttributions(parsed), getPeerDisplayName(peerMeta))
          }
        }
        const beforeContent = session.ydoc && session.ytext ? session.ytext.toString() : session.docState.content
        session.docState.content = content
        session.docState.updatedAt = Date.now()
        if (beforeContent !== content && actor) markEditedLineAttribution(session, actor, cursorLine !== null ? cursorLine : actor.cursorLine)
        if (session.ydoc && session.ytext) {
          const current = session.ytext.toString()
          if (current !== content) {
            let deltaUpdate = null
            const onUpdate = (update) => {
              deltaUpdate = deltaUpdate ? Y.mergeUpdates([deltaUpdate, update]) : update
            }
            session.ydoc.on('update', onUpdate)
            try {
              applyTextDiffToYText(session.ytext, current, content)
            } finally {
              session.ydoc.off('update', onUpdate)
            }
            if (deltaUpdate) {
              const updateBase64 = Buffer.from(deltaUpdate).toString('base64')
              broadcastYjsUpdate(session, updateBase64)
            }
          }
        } else {
          broadcastUpdate(session)
        }
        if (beforeContent !== content) {
          scheduleEditActivity(session, {
            clientId,
            peerId: actor?.id || null,
            role: actor?.role || 'client',
            name: actor ? getPeerDisplayName(actor) : providedName,
            cursorLine: cursorLine !== null ? cursorLine : actor?.cursorLine,
            cursorColumn: cursorColumn !== null ? cursorColumn : actor?.cursorColumn,
            sourceKey: requestSourceKey
          })
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache'
        })
        res.end(JSON.stringify({ ok: true }))
      } catch {
        res.writeHead(400, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        })
        res.end(JSON.stringify({ ok: false }))
      }
    })
    return
  }

  if (url.pathname === '/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    })
    const role = normalizePeerRole(url.searchParams.get('role') || 'client')
    const name = sanitizePeerName(url.searchParams.get('name') || '')
    const requestedColor = sanitizePeerColor(url.searchParams.get('color') || '')
    const rawClientId = typeof url.searchParams.get('clientId') === 'string' ? url.searchParams.get('clientId') : ''
    const clientId = rawClientId ? rawClientId.slice(0, 128) : `peer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const existing = clientId ? findClientByClientId(session, clientId) : null
    if (existing?.res && existing.res !== res) {
      try { existing.res.end() } catch {}
      session.sseClients.delete(existing.res)
    }
    const peerMeta = clientId
      ? getOrCreatePeerMeta(session, clientId, { role, name, color: requestedColor })
      : null
    const peerId = Number.isFinite(Number(peerMeta?.id))
      ? Number(peerMeta.id)
      : ++peerSequence
    const resolvedRole = normalizePeerRole(peerMeta?.role || role || 'client')
    const resolvedName = sanitizePeerName(peerMeta?.name || name || '')
    const peerState = {
      res,
      id: peerId,
      role: resolvedRole,
      name: resolvedName,
      clientId,
      color: requestedColor || sanitizePeerColor(peerMeta?.color || '') || getPeerColor(clientId || peerId),
      isTyping: false,
      cursorLine: null,
      cursorColumn: null,
      selectionStart: null,
      selectionEnd: null,
      joinedAt: Date.now(),
      updatedAt: Date.now(),
      lastTypingAt: 0,
      lastEditAt: 0,
      // Preserve lineAttributions from peerMeta if available (fixes host reconnection bug)
      lineAttributions: peerMeta?.lineAttributions || {},
      lineAttributionsVersion: 1
    }
    session.sseClients.set(res, peerState)
    settleLineOwners(session, peerState)
    syncPeerMetaFromActor(session, peerState)
    const currentPeerCount = getPeerCount(session)
    log.info(`[p2pmd] SSE connected: peerId=${peerId}, role=${role}, totalClients=${session.sseClients.size}, peerCount=${currentPeerCount}`)

    res.write(`event: peers\ndata: ${currentPeerCount}\n\n`)
    res.write(`event: peerlist\ndata: ${JSON.stringify(getPeerList(session))}\n\n`)
    if (Array.isArray(session.activityLog) && session.activityLog.length > 0) {
      res.write(`event: activity\ndata: ${JSON.stringify(session.activityLog.slice(0, 100))}\n\n`)
    }
    if (session.ydoc) {
      const stateBytes = Y.encodeStateAsUpdate(session.ydoc)
      const stateBase64 = Buffer.from(stateBytes).toString('base64')
      res.write(`event: yjsupdate\ndata: ${stateBase64}\n\n`)
    } else {
      res.write(`event: update\ndata: ${JSON.stringify(session.docState)}\n\n`)
    }
    const joinActivity = addActivity(session, {
      type: 'join',
      role: resolvedRole,
      name: getPeerDisplayName(peerState),
      clientId,
      message: `${getPeerDisplayName(peerState)} joined as ${resolvedRole}`
    })
    broadcastPeers(session)
    broadcastPeerList(session)
    broadcastActivity(session, joinActivity)
    if (!session.keepaliveInterval) {
      session.keepaliveInterval = setInterval(() => {
        for (const client of session.sseClients.values()) {
          try { client.res.write(':keepalive\n\n') } catch {}
        }
      }, 20000)
    }
    req.on('close', () => {
      const departingPeer = session.sseClients.get(res)
      session.sseClients.delete(res)
      if (session.sseClients.size === 0 && session.keepaliveInterval) {
        clearInterval(session.keepaliveInterval)
        session.keepaliveInterval = null
      }
      if (departingPeer) {
        const leaveActivity = addActivity(session, {
          type: 'leave',
          role: departingPeer.role,
          name: getPeerDisplayName(departingPeer),
          clientId: departingPeer.clientId || null,
          message: `${getPeerDisplayName(departingPeer)} left the room`
        })
        broadcastActivity(session, leaveActivity)
      }
      broadcastPeers(session)
      broadcastPeerList(session)
    })
    return
  }

  if (url.pathname === '/status' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    })
    res.end(JSON.stringify({
      peers: getPeerCount(session),
      peerList: getPeerList(session),
      activityCount: Array.isArray(session.activityLog) ? session.activityLog.length : 0
    }))
    return
  }

  if (url.pathname === '/activity' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    })
    res.end(JSON.stringify({
      activity: Array.isArray(session.activityLog) ? session.activityLog.slice(0, 150) : []
    }))
    return
  }

  if (url.pathname === '/presence' && req.method === 'POST') {
    let body = ''
    let overflow = false
    const MAX_BODY_SIZE = 32 * 1024
    req.on('data', (chunk) => {
      body += chunk.toString()
      if (body.length > MAX_BODY_SIZE) {
        overflow = true
        res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: false, error: 'Presence payload too large' }))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (overflow) return
      try {
        const parsed = JSON.parse(body || '{}')
        const clientId = typeof parsed.clientId === 'string' ? parsed.clientId : ''
        const nextName = sanitizePeerName(parsed.name || '')
        const nextColor = sanitizePeerColor(parsed.color || '')
        const actor = findClientByClientId(session, clientId)
        const peerMeta = clientId
          ? getOrCreatePeerMeta(session, clientId, {
            role: parsed.role || 'client',
            name: nextName,
            color: nextColor,
            cursorLine: parsed.cursorLine,
            cursorColumn: parsed.cursorColumn,
            lineAttributions: senderLineAttributions(parsed)
          })
          : null
        if (!actor && !peerMeta) {
          res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
          res.end(JSON.stringify({ ok: false, error: 'Peer not found' }))
          return
        }
        if (actor && nextName) {
          actor.name = nextName
          renameLineAttributionOwner(actor, nextName)
        }
        if (actor && nextColor) actor.color = nextColor
        if (actor) actor.role = normalizePeerRole(parsed.role || actor.role || 'client')
        const nextTyping = parsed.isTyping === true
        if (actor) {
          mergeLineAttributions(actor, senderLineAttributions(parsed), getPeerDisplayName(actor), session)
          actor.isTyping = nextTyping
          if (nextTyping) {
            actor.lastTypingAt = Date.now()
          }
          actor.cursorLine = Number.isFinite(Number(parsed.cursorLine)) ? Number(parsed.cursorLine) : null
          actor.cursorColumn = Number.isFinite(Number(parsed.cursorColumn)) ? Number(parsed.cursorColumn) : null
          actor.selectionStart = Number.isFinite(Number(parsed.selectionStart)) ? Number(parsed.selectionStart) : null
          actor.selectionEnd = Number.isFinite(Number(parsed.selectionEnd)) ? Number(parsed.selectionEnd) : null
          actor.updatedAt = Date.now()
          syncPeerMetaFromActor(session, actor)
        }

        schedulePeerListBroadcast(session)
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: true }))
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
        res.end(JSON.stringify({ ok: false, error: 'Invalid payload' }))
      }
    })
    return
  }

  res.writeHead(404, {
    'Content-Type': 'text/plain',
    'Access-Control-Allow-Origin': '*'
  })
  res.end('Not found')
}

async function stopDocServer (session) {
  if (!session?.server) return
  if (session.peerListTimer) {
    clearTimeout(session.peerListTimer)
    session.peerListTimer = null
  }
  if (session.editLogTimers && session.editLogTimers.size > 0) {
    for (const timer of session.editLogTimers.values()) {
      clearTimeout(timer)
    }
    session.editLogTimers.clear()
  }
  if (session.keepaliveInterval) {
    clearInterval(session.keepaliveInterval)
    session.keepaliveInterval = null
  }
  for (const client of session.sseClients.values()) {
    try {
      client.res.end()
    } catch {}
  }
  session.sseClients.clear()
  for (const socket of session.sockets) {
    try {
      socket.destroy()
    } catch {}
  }
  session.sockets.clear()
  await new Promise((resolve) => {
    session.server.close(() => {
      resolve()
    })
  })
  session.server = null
  session.port = null
}

async function ensureDocServer (session, host, port, secure) {
  // Bind HTTP server to 127.0.0.1
  // Holesail server forwards tunnel traffic to this same address locally
  // DHT stores host: "127.0.0.1" so mobile clients create their proxy on localhost
  const nextHost = '127.0.0.1'

  if (session.server && session.host === nextHost && (port === null || session.port === port)) {
    return { host: session.host, port: session.port }
  }
  if (session.server) {
    await stopDocServer(session)
  }
  session.host = nextHost
  const savedEntry = session.key ? roomPorts.get(session.key) : null
  const savedPort = savedEntry?.port || null
  let requestedPort = port || session.originalPort || savedPort || 0
  if (portOfAnotherOpenNote(session, requestedPort) || (!session.key && portOfAnotherNote(session, requestedPort))) {
    log.info('[p2pmd] the port is another note\'s, taking a free one', { key: redactKey(session.key), port: requestedPort })
    requestedPort = 0
  }
  log.info('[p2pmd] ensureDocServer', { key: session.key, port, originalPort: session.originalPort, savedPort, requestedPort })
  session.server = http.createServer((req, res) => handleDocRequest(req, res, session))
  session.server.on('connection', (socket) => {
    session.sockets.add(socket)
    socket.on('close', () => session.sockets.delete(socket))
  })
  let retries = 3
  let lastError = null
  while (retries > 0) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          session.server.off('listening', onListening)
          reject(err)
        }
        const onListening = () => {
          session.server.off('error', onError)
          resolve()
        }
        session.server.once('error', onError)
        session.server.once('listening', onListening)
        session.server.listen(requestedPort, session.host)
      })
      const address = session.server.address()
      session.port = address.port
      if (!session.originalPort) {
        session.originalPort = session.port
      }
      if (session.key && !roomPorts.has(session.key)) {
        roomPorts.set(session.key, { port: session.port, seed: null })
        savePortsToFile()
        log.info('[p2pmd] saved port for room', { key: session.key, port: session.port })
      } else if (session.key && savedEntry && savedEntry.port !== session.port) {
        // It moved off another note's port, and stays on the new one.
        roomPorts.set(session.key, { ...savedEntry, port: session.port })
        savePortsToFile()
      }
      return { host: session.host, port: session.port }
    } catch (err) {
      lastError = err
      retries--
      if (retries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }
  session.server = null
  // A note keeps its port, so the note open in another PeerSky on this
  // computer holds it already. "listen EADDRINUSE" with an address said none
  // of that.
  if (lastError?.code === 'EADDRINUSE' && requestedPort) {
    throw new Error(`Port ${requestedPort}, this note's port, is in use on this computer, most likely by another PeerSky that has the note open. Open it there, or close it there first.`)
  }
  throw lastError || new Error('Failed to bind server after retries')
}

// Hosting starts on the local network as soon as Holesail has made the note's
// key pair, so a note on the same Wi-Fi opens with the internet down. When
// Holesail's own start fails for want of the internet, it is tried again in
// the background, with the same key, until the internet answers
// (p2pmd-lan.js).
const INTERNET_RETRY_MS = 60 * 1000

// Hyper's local network discovery, loaded when a note needs it rather than
// with this module, which runs without Hyper.
async function getNotesLAN () {
  try {
    const { getHyperLAN } = await import('./hyper-handler.js')
    return await getHyperLAN()
  } catch {
    return null
  }
}

async function startHolesailHost (sessionState, holesailServer, { port, udp, secure }) {
  const started = await startNoteHost(holesailServer, { lan: await getNotesLAN(), port, udp })
  sessionState.lanHost = started.lanHost
  sessionState.udp = Boolean(udp)
  if (!started.internet) {
    log.info(started.lanHost
      ? '[p2pmd] hosting on the local network until the internet answers'
      : '[p2pmd] no network answers: the note is kept on this computer until one does')
  }
  // A local network that shows up later, or starts again, is the keeper's;
  // the internet is tried again here until it answers.
  keepNotesOnLan()
  if (started.internet) return
  started.ready.catch(() => keepTryingToHost(sessionState, { port, udp, secure }))
}

const RETRY_CHECK_MS = 10 * 1000

function keepTryingToHost (sessionState, { port, udp, secure }) {
  if (sessionState.internetRetry) return
  const stop = () => {
    clearInterval(sessionState.internetRetry)
    sessionState.internetRetry = null
  }
  let trying = false
  let lastInternetTry = Date.now()
  sessionState.internetRetry = setInterval(async () => {
    if (trying) return
    trying = true
    const current = sessionState.holesailServer
    try {
      if (!current || !sessionState.key) return stop()
      if (Date.now() - lastInternetTry >= INTERNET_RETRY_MS) {
        lastInternetTry = Date.now()
        const plan = rehostPlan(sessionState.key, { secure, savedSeed: current.dht?.seed || null })
        const fresh = new Holesail({
          server: true,
          secure: plan.secure,
          udp,
          host: '127.0.0.1',
          port,
          ...(plan.key ? { key: plan.key } : {}),
          log: 1
        })
        if (plan.seed) fresh.seed = plan.seed
        let ready = true
        try {
          await fresh.ready()
        } catch {
          ready = false
          await fresh.close().catch(() => {})
        }
        if (ready) {
          if (sessionState.holesailServer !== current) {
            await fresh.close().catch(() => {})
            return stop()
          }
          sessionState.holesailServer = fresh
          await current.close().catch(() => {})
          log.info('[p2pmd] the internet answered: the note is hosted there too')
          stop()
        }
      }
    } finally {
      trying = false
    }
  }, RETRY_CHECK_MS)
  sessionState.internetRetry.unref?.()
}

// Every open note kept on the local network instance in use. A network change
// or a backup starts Hyper's local network again as a new instance: a note
// hosted on the old one could no longer be reached over the Wi-Fi, and one
// joined over it no longer reached its host, while the same note carried on
// over the internet, which Holesail runs on a DHT of its own. So offline a
// note stopped syncing once its host dropped off and came back.
const LAN_KEEP_MS = 5000
let lanKeeper = null
let keepingLan = false

function keepNotesOnLan () {
  if (lanKeeper) return
  lanKeeper = setInterval(() => { keepNotesOnLanNow().catch(() => {}) }, LAN_KEEP_MS)
  lanKeeper.unref?.()
}

export async function keepNotesOnLanNow () {
  if (keepingLan) return
  keepingLan = true
  try {
    if (roomSessions.size === 0) {
      clearInterval(lanKeeper)
      lanKeeper = null
      return
    }
    const lan = await getNotesLAN()
    if (!lan || lan.destroyed) return
    for (const session of new Set(roomSessions.values())) {
      const server = session.holesailServer
      if (server) {
        // A note hosted here, on an instance that is not the one in use.
        if (session.udp || !session.port || session.lanHost?.lan === lan) continue
        const previous = session.lanHost
        const next = await hostNoteOnLan(lan, server, { port: session.port }).catch(() => null)
        if (!next) continue
        if (session.holesailServer !== server) {
          await next.close().catch(() => {})
          continue
        }
        session.lanHost = next
        await previous?.close().catch(() => {})
        log.info('[p2pmd] the local network started again: the note is hosted on it again')
        continue
      }
      // A note joined over the local network whose instance went, or whose
      // host stopped answering at the address it had: looked for again.
      const client = session.holesailClient
      if (!client?.route || (client.route.lan === lan && !client.route.failedAt)) continue
      const address = await findNoteOnLan(lan, client.publicKey).catch(() => null)
      if (session.holesailClient !== client) continue
      if (address) {
        client.moveTo(lan, address)
        log.info('[p2pmd] found the note\'s host on the local network again')
      } else if (client.route.lan !== lan) {
        client.moveTo(lan, client.route.address)
      }
    }
  } finally {
    keepingLan = false
  }
}

// How long a join looks for a note this device could host on the person's
// other devices before hosting it here: the page's look for a shared note
// (SHARED_NOTE_LOOK_MS in p2pmd's p2p.js).
const OPEN_NOTE_LOOK_MS = 8000

// The note joined where somebody has it open, on the Wi-Fi or over the
// internet, or null when nobody answers in time.
async function joinOpenNote (key, { secure, udp, host }) {
  const deadline = Date.now() + OPEN_NOTE_LOOK_MS
  let client = udp ? null : await joinNoteOnLan(key, secure, { host, port: null })
  if (!client) {
    const options = {
      client: true,
      key,
      host,
      log: 1,
      ...(secure !== null ? { secure } : {}),
      ...(udp !== null ? { udp } : {})
    }
    let holesailClient = new Holesail(options)
    let timer = null
    const readyInTime = (instance) => Promise.race([
      instance.ready(),
      new Promise((resolve, reject) => {
        clearTimeout(timer)
        timer = setTimeout(() => reject(new Error('Nobody answered')), Math.max(0, deadline - Date.now()))
      })
    ])
    try {
      await readyInTime(holesailClient)
      let bound = await waitForClientProxy(holesailClient)
      if (!bound.ok || landedOnDefaultPort(holesailClient, null)) {
        // The note's port is taken here, or it is Holesail's default; any
        // free one does for a note joined from here.
        await holesailClient.close().catch(() => {})
        holesailClient = new Holesail({ ...options, port: await findFreePort() })
        await readyInTime(holesailClient)
        bound = await waitForClientProxy(holesailClient)
      }
      if (!bound.ok) throw bound.error || new Error('The local port is in use')
      client = holesailClient
    } catch {
      await holesailClient.close().catch(() => {})
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  const port = client.info?.port
  if (port && await noteAnswers(host, port, deadline)) return { client, port }
  await client.close().catch(() => {})
  return null
}

// Whether the note behind a joined local port answers before deadline. A join
// is listening locally whether or not anyone hosts the note.
async function noteAnswers (host, port, deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${host}:${port}/status`, {
        signal: AbortSignal.timeout(Math.min(3000, Math.max(500, deadline - Date.now())))
      })
      if (response.ok) return true
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

// A note whose host is on this Wi-Fi opens over it, internet or not. Null when
// none is found there, and the join goes to the internet as before.
async function joinNoteOnLan (key, secure, { host, port }) {
  try {
    const lan = await getNotesLAN()
    if (!lan) return null
    const keys = noteKeys(key, secure)
    const address = await findNoteOnLan(lan, keys.publicKey)
    if (!address) return null
    const route = { publicKey: keys.publicKey, keyPair: keys.keyPair, address }
    // Asked while the host is checked: the port it keeps the note on, so the
    // note has the same address here, as a join over the internet has.
    const [reached, hostPort] = await Promise.all([
      reachNoteOnLan(lan, route),
      port ? null : askNotePortOnLan(lan, route)
    ])
    if (!reached) return null
    // The port asked for, or the host's, and when it is taken here, as on
    // the host's own computer or by a note just left, any free one: going to
    // the internet instead failed outright with no internet.
    for (const wanted of [port || hostPort]) {
      if (!wanted) continue
      const client = await openNoteOnLan(lan, { ...route, host, port: wanted }).catch(() => null)
      if (client) return client
    }
    return await openNoteOnLan(lan, { ...route, host, port: 0 })
  } catch (error) {
    log.warn('[p2pmd] local network join failed, trying the internet:', error?.message || error)
    return null
  }
}

async function stopHolesailServer (session) {
  if (session?.internetRetry) {
    clearInterval(session.internetRetry)
    session.internetRetry = null
  }
  if (session?.lanHost) {
    await session.lanHost.close().catch(() => {})
    session.lanHost = null
  }
  if (!session?.holesailServer) return
  try {
    await session.holesailServer.close()
  } catch {}
  session.holesailServer = null
}

async function stopHolesailClient (session) {
  if (!session?.holesailClient) return
  try {
    await session.holesailClient.close()
  } catch {}
  session.holesailClient = null
}

function parseBoolean (value, fallback = false) {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    return value === 'true' || value === '1'
  }
  return fallback
}

function normalizeHost (value) {
  if (!value || typeof value !== 'string') return '127.0.0.1'
  const trimmed = value.trim()
  if (!trimmed) return '127.0.0.1'
  try {
    if (trimmed.includes('://')) {
      const parsed = new URL(trimmed)
      return parsed.hostname || '127.0.0.1'
    }
  } catch {}
  if (trimmed.includes('/')) {
    return trimmed.split('/')[0] || '127.0.0.1'
  }
  if (trimmed.includes(':')) {
    return trimmed.split(':')[0] || '127.0.0.1'
  }
  return trimmed
}

function normalizePort (value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function extractPort (value) {
  if (!value || typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    if (trimmed.includes('://')) {
      const parsed = new URL(trimmed)
      if (parsed.port) return Number(parsed.port)
    }
  } catch {}
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':')
    const port = Number(parts[1])
    return Number.isFinite(port) ? port : null
  }
  return null
}

function getResponseHost (session) {
  // Holesail creates a P2P tunnel that makes peers appear on the same local network
  // Clients should ALWAYS connect to localhost, regardless of secure/public mode
  // The holesail library handles the tunneling transparently
  return '127.0.0.1'
}

let portsLoaded = false

const P2PMD_PAGE = 'peersky://p2p/p2pmd/'
const NOTE_KEY = /^[a-z0-9]{32,256}$/i

// hs://<key>, a note's key, or null for anything else.
export function noteKeyOf (urlObj) {
  const key = urlObj?.hostname || ''
  return NOTE_KEY.test(key) ? `hs://${key}` : null
}

export async function createHandler () {
  // Deliberately not at import time: seeds are encrypted with safeStorage, and
  // safeStorage.isEncryptionAvailable() is false until the app is ready. Reading
  // the file before then skipped decryption silently and stored ciphertext where
  // a seed was expected, which only surfaced later as a failed rehost.
  if (!portsLoaded) {
    portsLoaded = true
    loadPortsFromFile()
  }

  const handleRequest = async (req) => {
    const { url, method } = req
    const urlObj = new URL(url)
    const action = urlObj.searchParams.get('action')

    if (urlObj.hostname !== 'p2pmd') {
      // A note's link, as shared in a chat or on a page, is a key to join, not
      // a page. It answered "Unknown hs target"; P2PMD now opens with the key
      // in its join box, as on the phone.
      const note = noteKeyOf(urlObj)
      if (note) return Response.redirect(`${P2PMD_PAGE}?join=${encodeURIComponent(note)}`, 302)
      return buildTextResponse(404, 'Unknown hs target')
    }

    if (method === 'POST' && action === 'create') {
      // SECURITY: Rate limit room creation (5 per minute)
      if (!checkRateLimit('create', 5, 60000)) {
        return buildJsonResponse(429, { error: 'Too many requests. Please wait before creating another room.' })
      }

      const body = await req.json()
      const secure = parseBoolean(body.secure, false)
      const udp = parseBoolean(body.udp, false)
      const host = normalizeHost(body.host)
      const port = normalizePort(body.port)
      if (DEBUG) {
        log.info('[p2pmd] create request', { secure, udp, host, port })
      }
      // A file the OS asked Peersky to open (open-in-p2pmd.js): the note starts
      // with its text, up to the size of a note, which never passes through
      // the page. Handed over once, so a reload or a restored tab gets nothing.
      let openedFile = null
      if (body.openedFile !== undefined) {
        openedFile = takeOpenedFile(String(body.openedFile))
        if (!openedFile) {
          return buildJsonResponse(404, { error: 'That file is no longer waiting to be opened. Open it with P2PMD again.' })
        }
      }

      const sessionState = createSession()
      const { port: boundPort } = await ensureDocServer(sessionState, host, port, secure)
      await stopHolesailServer(sessionState)
      // Pass 127.0.0.1 to holesail so clients connect to localhost
      // Holesail forwards tunnel traffic to this address, and stores it on DHT for clients
      const holesailServer = new Holesail({
        server: true,
        secure,
        udp,
        host: '127.0.0.1',
        port: boundPort,
        log: 1
      })
      await startHolesailHost(sessionState, holesailServer, { port: boundPort, udp, secure })
      const roomKey = holesailServer.info?.url || null
      // SECURITY: Redact sensitive data in logs
      log.info('[p2pmd] holesail server ready', { key: redactKey(roomKey), port: boundPort })
      if (DEBUG) {
        log.info('  Connection string:', roomKey)
        log.info('  DHT key:', holesailServer.info?.key)
      }
      sessionState.key = roomKey
      sessionState.holesailServer = holesailServer
      initSessionCrdt(sessionState, openedFile?.content || '')
      // Extract seed from holesail-server so we can recreate with the same key later
      const serverSeed = holesailServer.dht?.seed ? holesailServer.dht.seed.toString('hex') : null
      if (roomKey) {
        roomSessions.set(roomKey, sessionState)
        // Save port + seed now that we have the key (seed will be encrypted)
        roomPorts.set(roomKey, { port: boundPort, seed: serverSeed })
        savePortsToFile()
        log.info('[p2pmd] saved port+seed for room', { key: redactKey(roomKey), port: boundPort })
      }
      log.info('[p2pmd] create ready', { key: redactKey(roomKey), port: boundPort })

      const responseHost = getResponseHost(sessionState)
      return buildJsonResponse(200, {
        key: roomKey,
        localHost: responseHost,
        localPort: boundPort,
        localUrl: `http://${responseHost}:${boundPort}`,
        secure,
        udp
      })
    }

    if (method === 'POST' && action === 'rehost') {
      // SECURITY: Rate limit rehost (10 per minute)
      if (!checkRateLimit('rehost', 10, 60000)) {
        return buildJsonResponse(429, { error: 'Too many requests. Please wait before rehosting.' })
      }

      const body = await req.json()
      const key = body.key || ''
      if (!key) {
        return buildJsonResponse(400, { error: 'Missing key' })
      }
      const secure = rehostPlan(key, {
        secure: body.secure === undefined ? null : parseBoolean(body.secure, true)
      }).secure
      const udp = parseBoolean(body.udp, false)
      const host = normalizeHost(body.host)
      const port = normalizePort(body.port)
      const initialContent = typeof body.initialContent === 'string' ? body.initialContent : ''
      log.info('[p2pmd] rehost request', { key: redactKey(key), port, hasInitialContent: initialContent.length > 0 })
      const initialYjsState = typeof body.initialYjsState === 'string' ? body.initialYjsState : null

      let sessionState = getExistingSession(key)
      if (sessionState) {
        await stopHolesailServer(sessionState)
        await stopHolesailClient(sessionState)
        await stopDocServer(sessionState)
      } else {
        sessionState = createSession(key)
        roomSessions.set(key, sessionState)
      }
      const { port: boundPort } = await ensureDocServer(sessionState, host, port, secure)

      if (initialContent) {
        sessionState.docState.content = initialContent
        sessionState.docState.updatedAt = Date.now()
      }
      // Keep Y.Doc with peer edits if it exists
      initSessionCrdt(sessionState, sessionState.docState.content, initialYjsState, true)

      // Use localhost for holesail, at the note's own address (rehostPlan).
      const savedReHostEntry = roomPorts.get(key) || null
      const plan = rehostPlan(key, { secure, savedSeed: toSeedBuffer(savedReHostEntry?.seed) })
      const holesailServer = new Holesail({
        server: true,
        secure: plan.secure,
        udp,
        host: '127.0.0.1',
        port: boundPort,
        ...(plan.key ? { key: plan.key } : {}),
        log: 1
      })
      if (plan.seed) {
        holesailServer.seed = plan.seed
      }
      await startHolesailHost(sessionState, holesailServer, { port: boundPort, udp, secure: plan.secure })
      const roomKey = holesailServer.info?.url || key
      log.info('[p2pmd] rehost server ready', { key: redactKey(roomKey), port: boundPort })
      if (roomKey !== key) {
        roomSessions.delete(key)
      }
      sessionState.key = roomKey
      sessionState.holesailServer = holesailServer
      roomSessions.set(roomKey, sessionState)
      // Save seed for rehosted rooms so auto-rehost works after disconnect (will be encrypted)
      const serverSeed = holesailServer.dht?.seed ? holesailServer.dht.seed.toString('hex') : null
      if (roomKey) {
        roomPorts.set(roomKey, { port: boundPort, seed: serverSeed })
        savePortsToFile()
      }
      log.info('[p2pmd] rehost ready', { key: redactKey(roomKey), port: boundPort })

      const responseHost = getResponseHost(sessionState)
      return buildJsonResponse(200, {
        key: roomKey,
        localHost: responseHost,
        localPort: boundPort,
        localUrl: `http://${responseHost}:${boundPort}`,
        secure,
        udp
      })
    }

    if (method === 'POST' && action === 'resume') {
      const body = await req.json()
      const key = body.key || ''
      const sessionState = key ? getExistingSession(key) : (roomSessions.size === 1 ? Array.from(roomSessions.values())[0] : null)
      if (!sessionState || !sessionState.server) {
        return buildJsonResponse(404, { error: 'No active room' })
      }
      const responseHost = getResponseHost(sessionState)
      return buildJsonResponse(200, {
        key: sessionState.key,
        localHost: responseHost,
        localPort: sessionState.port,
        localUrl: `http://${responseHost}:${sessionState.port}`,
        secure: sessionState.holesailServer?.info?.secure,
        udp: sessionState.holesailServer?.info?.udp
      })
    }

    if (method === 'POST' && action === 'join') {
      const body = await req.json()
      const key = body.key || ''
      if (!key) {
        return buildJsonResponse(400, { error: 'Missing key' })
      }

      const parsedKey = Holesail.urlParser(key)
      const secure = body.secure === undefined ? null : parseBoolean(body.secure, true)
      const udp = body.udp === undefined ? null : parseBoolean(body.udp, false)
      const hostValue = typeof body.host === 'string' ? body.host : ''
      const extractedPort = extractPort(hostValue)
      const portInput = normalizePort(body.port)
      const host = hostValue ? normalizeHost(hostValue) : null
      const keyPort = parsedKey?.port || null
      const port = keyPort || extractedPort || portInput || null
      // A note on more than one of the person's devices is looked for on the
      // others before it is hosted here, so this join must only join. The page
      // hosts its own copy when nobody answers.
      const joinOnly = body.joinOnly === true
      log.info('[p2pmd] join request', { key: redactKey(key), port })

      // If this room already has a running holesail server, don't destroy it.
      // This happens when the page reloads after creating a room.
      let sessionState = getExistingSession(key)
      if (sessionState?.holesailServer && sessionState.server) {
        const responseHost = getResponseHost(sessionState)
        const localUrl = `http://${responseHost}:${sessionState.port}`
        log.info('[p2pmd] join: server already running', { key: redactKey(key), port: sessionState.port })
        return buildJsonResponse(200, {
          key,
          localHost: responseHost,
          localPort: sessionState.port,
          localUrl,
          hosted: true
        })
      }

      // If this device has a saved port+seed for this room (creator), automatically rehost on the same port with the same seed
      const savedEntry = roomPorts.get(key) || null
      const resolvedSecure = rehostPlan(key, { secure }).secure
      const resolvedUdp = udp === null ? parseBoolean(parsedKey.udp, false) : udp
      const savedSeedBuffer = savedEntry?.seed ? Buffer.from(savedEntry.seed, 'hex') : null
      if (!joinOnly && savedSeedBuffer && !sessionState?.holesailServer && !sessionState?.holesailClient) {
        // A seed here means this device could host the note: it made it, or
        // Link Device brought the seed from the device that did. That device
        // may have the note open, and hosting it here as well split it into two
        // copies that never met; on one computer it failed with the note's port
        // in use. So it is joined there when it answers, as the page does for a
        // note it knows is shared, and hosted here only when nobody does.
        const open = await joinOpenNote(key, { secure: resolvedSecure, udp: resolvedUdp, host: host || '127.0.0.1' })
        if (open) {
          if (!sessionState) {
            sessionState = createSession(key)
            roomSessions.set(key, sessionState)
          }
          sessionState.holesailClient = open.client
          sessionState.port = open.port
          if (open.client.route) keepNotesOnLan()
          log.info('[p2pmd] join: open on another device, joined there', { key: redactKey(key), port: open.port })
          const responseHost = getResponseHost(sessionState)
          return buildJsonResponse(200, {
            key,
            localHost: responseHost,
            localPort: open.port,
            localUrl: `http://${responseHost}:${open.port}`
          })
        }
        if (!sessionState) {
          sessionState = createSession(key)
          roomSessions.set(key, sessionState)
        } else {
          await stopHolesailServer(sessionState)
          await stopHolesailClient(sessionState)
          await stopDocServer(sessionState)
        }
        const { port: boundPort } = await ensureDocServer(sessionState, '127.0.0.1', savedEntry.port, resolvedSecure)
        // At the note's own address: its key for a private note, the saved
        // seed for a public one (rehostPlan).
        const plan = rehostPlan(key, { secure: resolvedSecure, savedSeed: savedSeedBuffer })
        const holesailServer = new Holesail({
          server: true,
          secure: plan.secure,
          udp: resolvedUdp,
          host: '127.0.0.1',
          port: boundPort,
          ...(plan.key ? { key: plan.key } : {}),
          log: 1
        })
        if (plan.seed) {
          holesailServer.seed = plan.seed
        }
        await startHolesailHost(sessionState, holesailServer, { port: boundPort, udp: resolvedUdp, secure: plan.secure })
        const rehostedKey = holesailServer.info?.url || key
        if (rehostedKey !== key) {
          roomSessions.delete(key)
        }
        sessionState.key = rehostedKey
        sessionState.holesailServer = holesailServer
        roomSessions.set(rehostedKey, sessionState)
        log.info('[p2pmd] join: auto-rehosted existing room', { key: redactKey(rehostedKey), port: boundPort })
        // Keep Y.Doc with peer edits if it exists
        initSessionCrdt(sessionState, sessionState.docState.content, null, true)
        const responseHost = getResponseHost(sessionState)
        return buildJsonResponse(200, {
          key: sessionState.key,
          localHost: responseHost,
          localPort: boundPort,
          localUrl: `http://${responseHost}:${boundPort}`,
          secure: resolvedSecure,
          udp: resolvedUdp,
          hosted: true
        })
      }

      if (sessionState) {
        await stopHolesailServer(sessionState)
        await stopHolesailClient(sessionState)
        await stopDocServer(sessionState)
      } else {
        sessionState = createSession(key)
        roomSessions.set(key, sessionState)
      }

      // For a pure client join, do NOT start a local doc server. Just create a Holesail client
      // and let it bind the local proxy port. If the user provided a port, honor it; otherwise
      // allow Holesail to choose (which typically mirrors the server's port).
      const requestedPort = port || savedEntry?.port || null
      const finalHost = host || '127.0.0.1'
      const clientOptions = {
        client: true,
        key,
        host: finalHost,
        log: 1
      }
      if (secure !== null) clientOptions.secure = secure
      if (udp !== null) clientOptions.udp = udp
      if (requestedPort && requestedPort !== HOLESAIL_DEFAULT_PORT) clientOptions.port = requestedPort
      let boundPort
      const lanClient = udp ? null : await joinNoteOnLan(key, secure, { host: finalHost, port: requestedPort === HOLESAIL_DEFAULT_PORT ? null : requestedPort })
      if (lanClient) {
        sessionState.holesailClient = lanClient
        boundPort = lanClient.info.port
        sessionState.port = boundPort
        keepNotesOnLan()
        log.info('[p2pmd] join over the local network', { port: boundPort })
      } else {
        if (DEBUG) {
          log.info('[p2pmd] join creating client', { port: requestedPort })
        }
        let holesailClient = new Holesail(clientOptions)
        sessionState.holesailClient = holesailClient
        await holesailClient.ready()
        // The local end binds the port the host advertised only once ready()
        // is done, and a port already in use here failed as an error event
        // nobody listened for: an uncaught exception in the main process. Wait
        // for the bind, and answer with what went wrong.
        let bound = await waitForClientProxy(holesailClient)
        if (!bound.ok || landedOnDefaultPort(holesailClient, requestedPort)) {
          // The port is taken here, by another note or by something else, or
          // it is Holesail's default: a free port instead, as the phone does.
          await stopHolesailClient(sessionState)
          holesailClient = new Holesail({ ...clientOptions, port: await findFreePort() })
          sessionState.holesailClient = holesailClient
          await holesailClient.ready()
          bound = await waitForClientProxy(holesailClient)
        }
        if (!bound.ok) {
          await stopHolesailClient(sessionState)
          roomSessions.delete(key)
          return buildJsonResponse(409, {
            error: `Port ${bound.port || 'for this note'} is already in use on this device, so the note cannot be joined from here right now.`
          })
        }
        boundPort = holesailClient.info?.port || requestedPort || 0
        sessionState.port = boundPort
        log.info('[p2pmd] join client ready', { port: boundPort })
        if (DEBUG) {
          log.info('  Client info:', JSON.stringify(holesailClient.info, null, 2))
        }
      }

      await new Promise(resolve => setTimeout(resolve, 500))

      const responseHost = getResponseHost(sessionState)
      const localUrl = `http://${responseHost}:${boundPort}`
      log.info('[p2pmd] join ready', { key: redactKey(key), port: boundPort })

      return buildJsonResponse(200, {
        key,
        localHost: responseHost,
        localPort: boundPort,
        localUrl
      })
    }

    if (method === 'POST' && action === 'close') {
      const body = await req.json()
      const key = body.key || ''
      if (key) {
        const sessionState = getExistingSession(key)
        log.info('[p2pmd] close request', { key: redactKey(key), found: Boolean(sessionState) })
        if (!sessionState) {
          return buildJsonResponse(404, { error: 'Room not found' })
        }
        await stopHolesailClient(sessionState)
        await stopHolesailServer(sessionState)
        await stopDocServer(sessionState)
        roomSessions.delete(key)
        return buildJsonResponse(200, { ok: true })
      }
      for (const sessionState of roomSessions.values()) {
        await stopHolesailClient(sessionState)
        await stopHolesailServer(sessionState)
        await stopDocServer(sessionState)
      }
      roomSessions.clear()
      return buildJsonResponse(200, { ok: true })
    }

    return buildJsonResponse(404, { error: 'Unknown action' })
  }

  return async function protocolHandler (req) {
    try {
      return await handleRequest(req)
    } catch (error) {
      // Without this the promise rejects, Electron drops the connection, and the
      // page sees an opaque "Failed to fetch" with the real reason reaching only
      // the main process log. Answer with the reason instead.
      log.error('[p2pmd] request failed:', error)
      return buildJsonResponse(500, { error: error?.message || 'Internal error' })
    }
  }
}
