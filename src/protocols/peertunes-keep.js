import { driveFolderOf, hyperFileUrl } from './hyperdrive-views.js'

// Keep On This Device, for PeerTunes on this computer. A folder it imported
// from a drive, or the songs of one of its playlists, is downloaded into the
// drive's own store, where whatever a tab reads stays too, so the songs play
// with nobody sharing them. The page gets the answers PeerSky on a phone
// gives it (backend/peertunes/song-keeper.mjs there): each song saved, saving
// or waiting, and saved only once every block of it is here.

// Songs one call asks about. The page asks for a whole playlist at once.
export const MAX_KEEP_SONGS = 1000
// The longest address taken, as the page's own imports take.
const MAX_URL_LENGTH = 4096
// Separate drives one keeper opens. A playlist can name songs in any drive,
// and each drive opened joins its swarm and stays open.
export const MAX_KEEP_DRIVES = 100
// Folders and songs being fetched at once. What is left is started by the
// page's next look, a few seconds later.
const MAX_FOLDER_DOWNLOADS = 20
const MAX_SONG_DOWNLOADS = 50
// Songs checked at once. A check reads only what is already here.
const CHECK_CONCURRENCY = 16
// A drive or a header that would have to come from the network first does
// not get to hold a check up. A drive still opening is asked again next time.
const CHECK_TIMEOUT_MS = 4000
// A drive is open by the time the page asks to keep it, since it was just
// read from. One that does not open by then is not kept.
const OPEN_TIMEOUT_MS = 15000

/**
 * @param {{ openDrive: (host: string) => Promise<object> }} options
 *   openDrive opens the drive with that key or name.
 */
export function createPeerTunesKeeper ({ openDrive }) {
  const folders = new Map()
  const songs = new Map()
  const drives = new Set()

  function mayOpen (host) {
    if (drives.has(host)) return true
    if (drives.size >= MAX_KEEP_DRIVES) return false
    drives.add(host)
    return true
  }

  /**
   * Starts the download of a folder of a drive, every song under it. The
   * page asks again now and then while songs are missing, which starts over
   * one that stopped.
   * @param {string} url hyper://<drive>/<folder>/
   * @returns {Promise<{ ok: boolean, status?: string }>}
   */
  async function keepFolder (url) {
    const target = isAddress(url) ? driveFolderOf(url) : null
    if (!target || !mayOpen(target.host)) return { ok: false }
    const id = `${target.host}${target.folder}`
    if (folders.has(id)) return { ok: true, status: 'downloading' }
    if (folders.size >= MAX_FOLDER_DOWNLOADS) return { ok: false }
    const drive = await within(Promise.resolve().then(() => openDrive(target.host)), OPEN_TIMEOUT_MS)
    if (!drive || !fetchInto(folders, id, drive, target.folder, MAX_FOLDER_DOWNLOADS)) return { ok: false }
    return { ok: true, status: 'downloading' }
  }

  /**
   * Which of these songs are on this computer. One that is not is fetched,
   * and reported as saving (part of it is here and someone has the rest) or
   * waiting (nobody who has it is online). One it cannot tell yet is in no
   * list.
   * @param {string[]} urls
   */
  async function keepSongs (urls) {
    const list = []
    for (const url of Array.isArray(urls) ? urls.slice(0, MAX_KEEP_SONGS) : []) {
      const file = isAddress(url) ? hyperFileUrl(url) : null
      const target = file ? driveFolderOf(file) : null
      if (!target || !mayOpen(target.host)) continue
      list.push({ url, host: target.host, path: target.folder.slice(0, -1) })
    }

    // Each drive is opened once for the lot.
    const opened = new Map()
    const open = (host) => {
      if (!opened.has(host)) opened.set(host, within(Promise.resolve().then(() => openDrive(host)), CHECK_TIMEOUT_MS))
      return opened.get(host)
    }
    const states = new Array(list.length)
    let next = 0
    const worker = async () => {
      while (next < list.length) {
        const index = next++
        states[index] = await check(list[index], open)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, list.length) }, worker))

    const answer = { ok: true, saved: [], saving: [], waiting: [] }
    // Queued (someone has it, none of it here yet) and unknown are in no list.
    list.forEach((song, index) => {
      if (answer[states[index]]) answer[states[index]].push(song.url)
    })
    return answer
  }

  async function check ({ url, host, path }, open) {
    try {
      const drive = await open(host)
      if (!drive) return 'unknown'
      const state = await songState(drive, path)
      if (state !== 'saved') fetchInto(songs, url, drive, path, MAX_SONG_DOWNLOADS)
      return state
    } catch {
      return 'unknown'
    }
  }

  // Done, failed or stopped, the next look starts over whatever is missing.
  function fetchInto (downloads, id, drive, path, limit = Infinity) {
    if (downloads.has(id)) return true
    if (downloads.size >= limit) return false
    let download
    try {
      download = drive.download(path)
    } catch {
      return false
    }
    downloads.set(id, download)
    Promise.resolve()
      .then(() => download.done())
      .catch(() => {})
      .finally(() => {
        if (downloads.get(id) === download) downloads.delete(id)
      })
    return true
  }

  return {
    keepFolder,
    keepSongs,
    get downloading () { return folders.size + songs.size }
  }
}

/**
 * Where one song of a drive stands: 'saved', 'saving', 'waiting', or
 * 'queued' when someone has it but none of it has arrived yet.
 */
export async function songState (drive, path) {
  // What is on this computer only. A song whose entry is not here yet is not
  // here, and asking the network for it is the download's job.
  const entry = await within(drive.entry(path, { wait: false, update: false }), CHECK_TIMEOUT_MS)
  const blob = entry?.value?.blob || null
  const blobs = blob ? drive.blobs || await within(drive.getBlobs(), CHECK_TIMEOUT_MS) : null
  if (blob && blobs && await within(drive.has(path), CHECK_TIMEOUT_MS) === true) return 'saved'
  if (!hasPeers(drive)) return 'waiting'
  const started = blob && blobs ? await within(blobs.core.has(blob.blockOffset), CHECK_TIMEOUT_MS) : false
  return started === true ? 'saving' : 'queued'
}

function isAddress (url) {
  return typeof url === 'string' && url.length <= MAX_URL_LENGTH
}

function hasPeers (drive) {
  const count = (core) => (Array.isArray(core?.peers) ? core.peers.length : 0)
  return count(drive.core) > 0 || count(drive.blobs?.core) > 0
}

// The value, or undefined once ms have gone by or when it fails. A promise
// left over settles on its own and is ignored.
function within (promise, ms) {
  let timer = null
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms) })
  return Promise.race([Promise.resolve(promise).catch(() => undefined), late])
    .finally(() => clearTimeout(timer))
}
