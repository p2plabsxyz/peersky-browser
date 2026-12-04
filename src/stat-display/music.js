import { webContents } from 'electron'
import { COVER_SIDE, coverData, musicFeed } from './screens.js'

// The song for the Peer Stat Display's music screen: from the tab playing
// now, or the one that played last, never a private window's. Its cover is
// made a small square of raw pixels inside that tab, where the page's own
// pictures are decoded, never in PeerSky's main process.

// A world of its own, so nothing on the page sees or changes the scripts.
const WORLD = 1407
const SCRIPT_MS = 2500

// The picture made a square cover: centred, on the display's dark sky,
// as base64 RGBA.
const SQUARE = `function square (source, width, height) {
  const side = Math.min(width, height)
  if (!side) return ''
  const canvas = new OffscreenCanvas(${COVER_SIDE}, ${COVER_SIDE})
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#080a10'
  ctx.fillRect(0, 0, ${COVER_SIDE}, ${COVER_SIDE})
  ctx.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, ${COVER_SIDE}, ${COVER_SIDE})
  const bytes = ctx.getImageData(0, 0, ${COVER_SIDE}, ${COVER_SIDE}).data
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(text)
}`

// What the page told the browser it plays (navigator.mediaSession), or the
// title of a tab playing audio or video. A cover is made once per picture,
// while the script returns at once.
const NOW_PLAYING = `(() => {
  ${SQUARE}
  const session = navigator.mediaSession
  const meta = session && session.metadata
  const media = Array.from(document.querySelectorAll('audio, video'))
  const playingMedia = media.find((m) => !m.paused) || media[0] || null
  const playing = playingMedia ? !playingMedia.paused : session?.playbackState === 'playing'
  const title = (meta && meta.title) || (playingMedia ? document.title : '')
  if (!title) return null
  const art = meta && meta.artwork && meta.artwork.length ? String(meta.artwork[meta.artwork.length - 1].src || '') : ''
  const kept = window.__peerStatCover && window.__peerStatCover.src === art ? window.__peerStatCover : { src: art, data: '' }
  window.__peerStatCover = kept
  if (art && !kept.data && !kept.busy && !kept.failed) {
    kept.busy = true
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = art
    img.decode()
      .then(() => { kept.data = square(img, img.naturalWidth, img.naturalHeight) })
      .catch(() => { kept.failed = true })
      .finally(() => { kept.busy = false })
  }
  const timed = playingMedia && Number.isFinite(playingMedia.duration) ? playingMedia : null
  return {
    title: String(title),
    artist: String((meta && meta.artist) || ''),
    playing,
    pos: timed ? timed.currentTime : 0,
    dur: timed ? timed.duration : 0,
    cover: kept.data,
    // A picture the page could not read, such as one from another site
    // without CORS, for PeerSky to fetch.
    art: kept.failed ? art : ''
  }
})()`

// A cover the page could not read is fetched through the tab's own session
// (so hyper:// and ipfs:// work too), without cookies, one at a time, and
// its bytes go back to the tab to be made a cover. Only over https, hyper
// or ipfs, never from this computer or the local network (localHost), and
// through no redirect, which could lead there: a page that plays could
// otherwise have PeerSky ask a router or a local server for any address.
const FETCHED = new Set(['https:', 'hyper:', 'ipfs:'])
// Names only this computer or the local network answers, "localhost." too.
const LOCAL_NAME = /(?:^|\.)(?:localhost|local|lan|internal|home\.arpa)\.*$/
const MAX_FETCH = 4 * 1024 * 1024
const FETCH_MS = 5000
const MAX_KEPT = 20
const covers = new Map() // picture URL -> cover, '' for none
let fetching = false
let musicTab = null

function isTab (wc) {
  try {
    return !wc.isDestroyed() && wc.getType() === 'webview' && wc.session.isPersistent()
  } catch {
    return false
  }
}

function run (tab, code) {
  let timer
  return Promise.race([
    tab.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], false),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), SCRIPT_MS) })
  ]).catch(() => null).finally(() => clearTimeout(timer))
}

async function fetchCover (tab, url) {
  const page = tab.getURL()
  const res = await tab.session.fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) })
  if (!res.ok || !res.body) return ''
  const parts = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > MAX_FETCH) return ''
    parts.push(chunk)
  }
  // Only to the page that asked for it.
  if (tab.isDestroyed() || tab.getURL() !== page) return ''
  const base64 = Buffer.concat(parts).toString('base64')
  return coverData(await run(tab, `(async () => {
    ${SQUARE}
    const text = atob('${base64}')
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    const bitmap = await createImageBitmap(new Blob([bytes]))
    try {
      return square(bitmap, bitmap.width, bitmap.height)
    } finally {
      bitmap.close()
    }
  })()`))
}

// An IPv4 address of this computer or the local network, by its first two
// bytes: 0.0.0.0/8 (which reaches this computer too), loopback, the private
// ranges, the range networks share (100.64.0.0/10) and link-local.
function localV4 ([a, b]) {
  return a === 0 || a === 127 || a === 10 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

// The same for IPv6, as a URL writes it (::1, ::ffff:7f00:1): :: and ::1,
// unique local (fc00::/7), link-local (fe80::/10), the old site-local
// (fec0::/10), and an IPv4 address inside, mapped (::ffff:0:0/96),
// compatible (::/96) or through NAT64 (64:ff9b::/96).
function localV6 (text) {
  const [head, tail] = text.split('::')
  const groups = (part) => (part ? part.split(':').map((group) => parseInt(group, 16)) : [])
  const front = groups(head)
  const back = groups(tail)
  const g = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill(0), ...back]
  if (g.length !== 8 || !g.every((n) => n >= 0 && n <= 0xffff)) return true
  const zero = (from, to) => g.slice(from, to).every((n) => n === 0)
  if ((zero(0, 5) && g[5] === 0xffff) || zero(0, 6) || (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6))) {
    return localV4([g[6] >> 8, g[6] & 0xff])
  }
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0
}

// Whether a host is this computer or the local network: a LOCAL_NAME or a
// local address. Read as an https address reads it, so hyper://0x7f.1 is
// 127.0.0.1 too. No host, or one no address could be, is never fetched.
function localHost (hostname) {
  let host
  try {
    host = new URL(`https://${hostname}`).hostname
  } catch {
    return true
  }
  if (LOCAL_NAME.test(host)) return true
  if (host.startsWith('[')) return localV6(host.slice(1, -1))
  const v4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  return v4 ? localV4([Number(v4[1]), Number(v4[2])]) : false
}

// Whether a cover may be fetched from url (FETCHED, above).
function fetchable (url) {
  if (typeof url !== 'string' || url.length > 4096) return false
  try {
    const { protocol, hostname } = new URL(url)
    return FETCHED.has(protocol) && !localHost(hostname)
  } catch {
    return false
  }
}

// The cover for url if it has come, starting to fetch it if not.
function coverFor (tab, url) {
  if (!fetchable(url)) return ''
  if (covers.has(url)) return covers.get(url)
  if (fetching) return ''
  fetching = true
  fetchCover(tab, url).catch(() => '').then((data) => {
    if (covers.size >= MAX_KEPT) covers.delete(covers.keys().next().value)
    covers.set(url, data)
  }).finally(() => { fetching = false })
  return ''
}

/** The song playing now, or in the tab that played last. Null for none. */
export async function nowPlaying () {
  const tabs = webContents.getAllWebContents().filter(isTab)
  const audible = tabs.filter((wc) => wc.isCurrentlyAudible())
  const tab = audible.find((wc) => wc.id === musicTab) || audible[0] || tabs.find((wc) => wc.id === musicTab)
  if (!tab) {
    musicTab = null
    return null
  }
  const raw = await run(tab, NOW_PLAYING)
  if (raw && typeof raw === 'object' && !raw.cover) raw.cover = coverFor(tab, raw.art)
  const song = musicFeed(raw)
  musicTab = song ? tab.id : null
  return song
}

/** Forgets the song and the covers, when the display goes off. */
export function forgetMusic () {
  musicTab = null
  covers.clear()
}
