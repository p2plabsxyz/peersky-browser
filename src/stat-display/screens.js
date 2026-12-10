// Peer Stat Display: a screen beside the computer, a monitor or a small USB board,
// showing PeerSky's pixel birds, PeerChat, the AI mesh, the song playing,
// transfers and the time. Off until it is turned on in Settings.
//
// This file is pure: what PeerSky knows cut down to what a screen shows, and
// the screens themselves. index.js gathers the data and drives the screen.
// A screen is one JSON object, the same for a monitor
// (pages/stat-display.html draws it) and for the board, whose firmware
// draws it:
//
//   { screen: 'sky', phase: 'day', badge: 3 }
//   { screen: 'card', title, big, lines: [...], color, bars: [0.4, -1] }
//   { screen: 'clock', time: '9:41', ampm: 'PM', date: 'Tuesday, Dec 1' }
//   { screen: 'music', title, artist, playing, pos, dur, cover }

import { STAT_SCREENS } from './settings.js'

// ------------------------------------------------------------ the data

export const MAX_ROOMS = 5
export const MAX_DEVICES = 8
export const MAX_MODELS = 6
export const MAX_TEXT = 80
export const MAX_NAME = 40
export const MAX_TRANSFERS = 3

// Control characters, and the invisible ones that turn text around or hide
// in it, by their character codes.
function unsafe (code) {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
}

// Text for a small screen: no control characters, one line, cut short. A
// long message is cut before it is looked at.
export function plain (value, max) {
  const text = Array.from(String(value ?? '').slice(0, max * 4), (ch) => unsafe(ch.codePointAt(0)) ? ' ' : ch).join('').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 3) + '...' : text
}

function count (value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

function seconds (value) {
  return Number.isFinite(value) && value >= 0 && value < 1e7 ? value : 0
}

/**
 * PeerChat: the unread total the way the home page counts it (a muted room
 * counts only where you were mentioned), and the rooms with unread messages,
 * newest first. A message's text only with `previews`.
 */
export function peerChatFeed (rooms, { previews = false } = {}) {
  const list = Array.isArray(rooms) ? rooms : []
  let unread = 0
  const waiting = []
  for (const room of list) {
    if (!room || typeof room !== 'object' || room.movedTo) continue
    const n = count(room.isMuted === true ? room.unreadMentions : room.unreadCount)
    unread += n
    if (n === 0) continue
    const last = room.lastMessage && typeof room.lastMessage === 'object' ? room.lastMessage : null
    const entry = {
      name: plain(room.name, MAX_NAME),
      dm: room.isDM === true,
      unread: n,
      mentions: count(room.unreadMentions),
      from: plain(last?.senderName, MAX_NAME),
      at: Number.isFinite(last?.timestamp) ? last.timestamp : 0
    }
    if (previews && typeof last?.message === 'string') entry.text = plain(last.message, MAX_TEXT)
    waiting.push(entry)
  }
  waiting.sort((a, b) => b.at - a.at)
  return { unread, rooms: waiting.slice(0, MAX_ROOMS) }
}

/**
 * The AI mesh: this computer and the person's own devices, the models on
 * them, and the models split across devices now. Strangers on the public
 * mesh and their models never show. A null status is the mesh not started.
 */
export function aiFeed (status) {
  if (!status || status.idle || status.running === false) return { on: false }
  const devices = [{
    name: plain(status.device || status.name, MAX_NAME),
    here: true,
    online: true,
    models: Array.isArray(status.models) ? status.models.filter((m) => m?.local).length : 0
  }]
  for (const peer of Array.isArray(status.peers) ? status.peers : []) {
    if (!peer || peer.scope !== 'private') continue
    devices.push({
      name: plain(peer.name || 'Device', MAX_NAME),
      here: false,
      online: peer.fresh === true,
      lan: peer.lan === true,
      models: Array.isArray(peer.models) ? peer.models.length : 0,
      lending: Boolean(peer.roles?.delegate || peer.roles?.stage)
    })
  }
  const own = (m) => (Array.isArray(m?.peers) ? m.peers : []).filter((p) => p?.scope === 'private').length
  const models = (Array.isArray(status.models) ? status.models : [])
    .filter((m) => m?.local === true || own(m) > 0)
    .map((m) => ({
      name: plain(m.name || m.alias || m.id, MAX_NAME),
      here: m.local === true,
      devices: (m.local === true ? 1 : 0) + own(m)
    })).filter((m) => m.name)
  const pipelines = (Array.isArray(status.pipelines) ? status.pipelines : []).map((p) => ({
    model: plain(p?.model, MAX_NAME),
    devices: Array.isArray(p?.stages) ? p.stages.length : 0,
    active: count(p?.active)
  }))
  return {
    on: true,
    devices: devices.slice(0, MAX_DEVICES),
    online: devices.filter((d) => d.online).length,
    models: models.slice(0, MAX_MODELS),
    modelCount: models.length,
    pipelines
  }
}

// A cover is a square of COVER_SIDE pixels, raw RGBA, as base64, drawn in
// the tab that plays the song (music.js). No picture format is decoded here
// or anywhere in the main process.
export const COVER_SIDE = 96
export const COVER_BASE64 = Math.ceil(COVER_SIDE * COVER_SIDE * 4 / 3) * 4
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export function coverData (value) {
  return typeof value === 'string' && value.length === COVER_BASE64 && BASE64.test(value) ? value : ''
}

/**
 * The song playing in a tab, from what the page told the browser
 * (navigator.mediaSession) or, without that, the tab's title. Null with
 * nothing to show.
 */
export function musicFeed (raw) {
  if (!raw || typeof raw !== 'object') return null
  const title = plain(raw.title, MAX_TEXT)
  if (!title) return null
  return {
    title,
    artist: plain(raw.artist, MAX_NAME),
    playing: raw.playing === true,
    pos: seconds(raw.pos),
    dur: seconds(raw.dur),
    cover: coverData(raw.cover)
  }
}

function fraction (done, total) {
  return Number.isFinite(done) && Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(1, done / total)) : null
}

/**
 * What is moving: downloads, torrents downloading and files going into a
 * Hyperdrive. Each item has a name, how far it is (null when the size is not
 * known) and its bytes so far.
 */
export function transfersFeed ({ downloads = [], torrents = [], uploads = [] } = {}) {
  const items = []
  for (const d of Array.isArray(downloads) ? downloads : []) {
    if (!d || d.paused) continue
    items.push({ kind: 'download', name: plain(d.name, MAX_NAME), progress: fraction(d.received, d.total), bytes: count(d.received) })
  }
  for (const t of Array.isArray(torrents) ? torrents : []) {
    if (!t || t.done || t.paused) continue
    const progress = Number.isFinite(t.progress) ? Math.max(0, Math.min(1, t.progress)) : null
    items.push({ kind: 'torrent', name: plain(t.name, MAX_NAME), progress, bytes: count(t.downloaded) })
  }
  for (const u of Array.isArray(uploads) ? uploads : []) {
    if (!u) continue
    items.push({ kind: 'upload', name: plain(u.name, MAX_NAME), progress: fraction(u.bytes, u.total), bytes: count(u.bytes) })
  }
  return { count: items.length, items: items.slice(0, MAX_TRANSFERS) }
}

// ------------------------------------------------------------ the screens

// The board's font is plain ASCII, and each kind of text has room for so
// many characters at its size (12 pixels a character on 320).
export const FIT = { title: 20, big: 16, line: 24, barLine: 15, musicLine: 12 }

export function fit (text, max) {
  const ascii = String(text ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim()
  return ascii.length > max ? ascii.slice(0, max - 1) + '.' : ascii
}

// The sky behind the birds, by the hour on this computer.
export function phaseFor (date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60
  if (hour >= 5 && hour < 7) return 'dawn'
  if (hour >= 7 && hour < 17.5) return 'day'
  if (hour >= 17.5 && hour < 19.5) return 'dusk'
  return 'night'
}

function card (title, big, lines, color, bars) {
  const shown = lines.filter(Boolean).slice(0, 4)
  const result = {
    screen: 'card',
    title: fit(title, FIT.title),
    big: fit(big, FIT.big),
    lines: shown.map((line) => fit(line, bars ? FIT.barLine : FIT.line)),
    color
  }
  if (bars) result.bars = bars.slice(0, result.lines.length)
  return result
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function peerChatCard (peerchat) {
  if (!peerchat) return card('PeerChat', 'Not open', ['Open PeerSky to see', 'your messages.'], 'blue')
  if (peerchat.unread === 0) return card('PeerChat', 'All read', ['No new messages.'], 'blue')
  const lines = peerchat.rooms.map((room) => `${fit(room.name, 18)}  ${room.unread}`)
  return card('PeerChat', `${peerchat.unread} new`, lines, 'blue')
}

export function aiCard (ai) {
  if (!ai || !ai.on) return card('AI mesh', 'Off', ['The AI mesh is not', 'running.'], 'purple')
  const split = ai.pipelines?.[0]
  const lines = []
  if (split) lines.push(`Split: ${fit(split.model, 13)} x${split.devices}`)
  for (const device of ai.devices) {
    if (lines.length >= 4) break
    const state = device.here ? 'here' : !device.online ? 'away' : device.lending ? 'lending' : device.lan ? 'Wi-Fi' : 'on'
    lines.push(`${fit(device.name, 16)} ${state}`)
  }
  return card(`AI mesh, ${plural(ai.modelCount, 'model')}`, plural(ai.online, 'device'), lines, 'purple')
}

export function clockScreen (now = new Date(), { hour12 = true } = {}) {
  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12 })
  const [clock, ampm = ''] = time.split(' ')
  const date = now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
  return { screen: 'clock', time: fit(clock, 5), ampm: fit(ampm, 2), date: fit(date, FIT.line) }
}

export function musicScreen (music) {
  if (!music) return { screen: 'music', title: 'Nothing playing', artist: '', playing: false, pos: 0, dur: 0, cover: '' }
  return {
    screen: 'music',
    // Three lines between them: the title gets two at most.
    title: fit(music.title, FIT.musicLine * 2),
    artist: fit(music.artist, FIT.musicLine * 2),
    playing: music.playing,
    pos: Math.round(music.pos),
    dur: Math.round(music.dur),
    // Which cover, not the picture: it goes to the screen once, apart.
    cover: music.cover ? coverId(music.cover) : ''
  }
}

// A short name for a cover, so a screen knows when it changed.
export function coverId (data) {
  let h = 0x811c9dc5
  for (let i = 0; i < data.length; i++) {
    h ^= data.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

// A cover for the board: its RGBA pixels as RGB565, high byte first, eight
// rows a line, each line base64.
export function coverLines (id, rgba, side = COVER_SIDE) {
  if (!rgba || rgba.length < side * side * 4) return []
  const lines = []
  for (let y = 0; y < side; y += 8) {
    const bytes = Buffer.alloc(8 * side * 2)
    let k = 0
    for (let row = y; row < y + 8; row++) {
      for (let x = 0; x < side; x++) {
        const i = (row * side + x) * 4
        const v = ((rgba[i] & 0xf8) << 8) | ((rgba[i + 1] & 0xfc) << 3) | (rgba[i + 2] >> 3)
        bytes[k++] = v >> 8
        bytes[k++] = v & 0xff
      }
    }
    lines.push({ cover: id, y, rows: 8, px: bytes.toString('base64') })
  }
  return lines
}

export function size (bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`
  return `${bytes} B`
}

export function transfersCard (transfers) {
  if (!transfers || transfers.count === 0) return card('Transfers', 'Nothing moving', ['Downloads, torrents and', 'Hyperdrive uploads.'], 'green')
  const lines = []
  const bars = []
  for (const item of transfers.items) {
    const amount = item.progress == null ? size(item.bytes) : `${Math.floor(item.progress * 100)}%`
    lines.push(`${fit(item.name, FIT.barLine - amount.length - 1)} ${amount}`)
    bars.push(item.progress == null ? -1 : Math.round(item.progress * 1000) / 1000)
  }
  const kinds = new Set(transfers.items.map((item) => item.kind))
  const big = kinds.size === 1 && kinds.has('upload') ? `${transfers.count} sharing` : `${transfers.count} going`
  return card('Transfers', big, lines, 'green', bars)
}

// A new message: who wrote, where, and its text when message text is on.
export function messageCard (room) {
  const lines = []
  if (!room.dm) lines.push(`in ${room.name}`)
  if (room.text) {
    const words = fit(room.text, FIT.line * 3).split(' ')
    let line = ''
    for (const word of words) {
      if ((line + ' ' + word).trim().length > FIT.line) {
        lines.push(line)
        line = word
      } else line = (line + ' ' + word).trim()
    }
    if (line) lines.push(line)
  }
  return card('New message', room.from || room.name, lines, 'blue')
}

// The rooms whose unread count went up since the last look; the newest one
// is the one to show.
export function newMessages (before, after) {
  if (!before || !after) return []
  const old = new Map(before.rooms.map((room) => [`${room.dm}:${room.name}`, room.unread]))
  return after.rooms.filter((room) => room.unread > (old.get(`${room.dm}:${room.name}`) ?? 0))
}

/**
 * The screens to go through, in order, each with how many seconds it stays.
 * Music and transfers come only while there is something to show, unless
 * they are all that was chosen.
 */
export function buildScreens ({ chosen = STAT_SCREENS, peerchat = null, ai = null, music = null, transfers = null, now = new Date(), hour12 = true } = {}) {
  const screens = []
  const alone = chosen.length === 1
  for (const name of chosen) {
    const before = screens.length
    if (name === 'birds') {
      const badge = chosen.includes('peerchat') ? (peerchat?.unread ?? 0) : 0
      screens.push({ screen: 'sky', phase: phaseFor(now), badge, seconds: 10 })
    } else if (name === 'clock') {
      screens.push({ ...clockScreen(now, { hour12 }), seconds: 6 })
    } else if (name === 'peerchat') {
      screens.push({ ...peerChatCard(peerchat), seconds: 6 })
    } else if (name === 'ai') {
      screens.push({ ...aiCard(ai), seconds: 6 })
    } else if (name === 'music') {
      if (music || alone) screens.push({ ...musicScreen(music), seconds: 8 })
    } else if (name === 'transfers') {
      if (transfers?.count || alone) screens.push({ ...transfersCard(transfers), seconds: 6 })
    }
    // Which screen it is, for keeping it on while its numbers change.
    if (screens.length > before) screens[screens.length - 1].key = name
  }
  // Nothing to show of what was chosen: the time.
  if (!screens.length) screens.push({ ...clockScreen(now, { hour12 }), seconds: 6, key: 'clock' })
  return screens
}
