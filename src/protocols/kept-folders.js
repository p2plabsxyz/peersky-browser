import crypto from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import z32 from 'z32'
import { driveFolderOf } from './hyperdrive-views.js'

// hyper:// folders kept on this computer, as the phone keeps them: downloaded in
// the background so they play offline. Settings lists them, and Remove frees the space.

export const KEPT_FOLDERS_FILE = 'kept-folders.json'
export const MAX_KEPT_FOLDERS = 100
const MAX_PATH_LENGTH = 2048
const MAX_SIZE_ENTRIES = 5000
const OPEN_TIMEOUT_MS = 15000
const CHECK_TIMEOUT_MS = 4000
const Z32_KEY = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/
const HEX_KEY = /^[0-9a-f]{64}$/i

/** A drive key in the z-base-32 form the list keeps, from either spelling. */
export function driveKeyOf (value) {
  if (typeof value !== 'string') return null
  if (Z32_KEY.test(value)) return value
  if (HEX_KEY.test(value)) return z32.encode(Buffer.from(value, 'hex'))
  return null
}

function normalizePath (value) {
  if (typeof value !== 'string' || !value.startsWith('/') || !value.endsWith('/')) return null
  if (value.length > MAX_PATH_LENGTH || (value !== '/' && value.includes('//'))) return null
  const names = value.split('/').filter(Boolean)
  if (names.some((name) => name === '.' || name === '..')) return null
  return value
}

function normalizeItem (value, stampKey) {
  const driveKey = driveKeyOf(value?.driveKey)
  const folder = normalizePath(value?.path)
  if (!driveKey || !folder) return null
  const at = Number(value?.[stampKey])
  return { driveKey, path: folder, [stampKey]: Number.isSafeInteger(at) && at > 0 ? at : 0 }
}

function normalizeList (values, stampKey) {
  const seen = new Set()
  const out = []
  for (const value of Array.isArray(values) ? values : []) {
    const item = normalizeItem(value, stampKey)
    if (!item || seen.has(idOf(item))) continue
    seen.add(idOf(item))
    out.push(item)
    if (out.length >= MAX_KEPT_FOLDERS) break
  }
  return out
}

function idOf ({ driveKey, path: folder }) {
  return `${driveKey}${folder}`
}

// hyper://<key>/<each name encoded>/, as PeerTunes spells a folder.
function folderAddress ({ driveKey, path: folder }) {
  const names = folder.split('/').filter(Boolean).map(encodeURIComponent)
  return `hyper://${driveKey}/${names.map((name) => `${name}/`).join('')}`
}

function within (promise, ms) {
  let timer = null
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms) })
  return Promise.race([Promise.resolve(promise).catch(() => undefined), late])
    .finally(() => clearTimeout(timer))
}

// openDrive(host) opens a drive by key or name, and reclaim(drive) gives back
// the space of its cleared blocks.
export function createKeptFolders ({ userDataDir, openDrive, reclaim = async () => {}, logger = console }) {
  const downloads = new Map()
  let writing = Promise.resolve()

  const filePath = () => path.join(userDataDir(), KEPT_FOLDERS_FILE)

  async function read () {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath(), 'utf8'))
      return {
        items: normalizeList(parsed?.items, 'keptAt'),
        removed: normalizeList(parsed?.removed, 'removedAt')
      }
    } catch {
      return { items: [], removed: [] }
    }
  }

  // One change at a time, each on what the last one wrote.
  function change (update) {
    const next = writing.catch(() => {}).then(async () => {
      const state = update(await read())
      const destination = filePath()
      const temporary = `${destination}.${crypto.randomBytes(6).toString('hex')}.tmp`
      try {
        await fs.mkdir(path.dirname(destination), { recursive: true })
        await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
        await fs.rename(temporary, destination)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {})
      }
      return state
    })
    writing = next
    return next
  }

  function startDownload (item, drive) {
    const id = idOf(item)
    if (downloads.has(id)) return
    let download
    try {
      download = drive.download(item.path)
    } catch {
      return
    }
    downloads.set(id, download)
    Promise.resolve()
      .then(() => download.done())
      .catch(() => {})
      .finally(() => {
        if (downloads.get(id) === download) downloads.delete(id)
      })
  }

  async function open (driveKey, ms = OPEN_TIMEOUT_MS) {
    return within(Promise.resolve().then(() => openDrive(driveKey)), ms)
  }

  // Keeps hyper://<drive>/<folder>/ here and starts its download.
  async function keep (url) {
    const target = typeof url === 'string' && url.length <= MAX_PATH_LENGTH ? driveFolderOf(url) : null
    if (!target) return { ok: false }
    const drive = await open(target.host)
    const driveKey = drive?.key ? z32.encode(drive.key) : null
    if (!driveKey) return { ok: false }
    // A drive this computer writes is here already, and is never cleared.
    if (drive.writable) return { ok: true, status: 'available' }
    const item = normalizeItem({ driveKey, path: target.folder, keptAt: Date.now() }, 'keptAt')
    if (!item) return { ok: false }
    // PeerTunes asks again now and then while songs are missing, which starts
    // over a download that stopped and leaves the list as it is.
    if (!(await read()).items.some((kept) => idOf(kept) === idOf(item))) {
      const { items } = await change((state) => ({
        items: [item, ...state.items.filter((kept) => idOf(kept) !== idOf(item))].slice(0, MAX_KEPT_FOLDERS),
        removed: state.removed.filter((gone) => idOf(gone) !== idOf(item))
      }))
      if (!items.some((kept) => idOf(kept) === idOf(item))) return { ok: false }
    }
    startDownload(item, drive)
    return { ok: true, status: 'downloading' }
  }

  /** Starts the download again of every kept folder not all here. */
  async function resumeAll () {
    await Promise.all((await read()).items.map(async (item) => {
      if (downloads.has(idOf(item))) return
      const drive = await open(item.driveKey)
      if (drive && await within(drive.has(item.path), CHECK_TIMEOUT_MS) !== true) startDownload(item, drive)
    }))
  }

  async function sizeOf (drive, folder) {
    let byteLength = 0
    let entries = 0
    for await (const entry of drive.list(folder, { wait: false })) {
      if (++entries > MAX_SIZE_ENTRIES) break
      byteLength += Number(entry?.value?.blob?.byteLength) || 0
    }
    return byteLength
  }

  /** Each kept folder, newest first, with where it stands and its size. */
  async function list () {
    return Promise.all((await read()).items.map(async (item) => {
      const drive = await open(item.driveKey, CHECK_TIMEOUT_MS)
      const complete = drive ? await within(drive.has(item.path), CHECK_TIMEOUT_MS) === true : false
      const byteLength = drive ? await within(sizeOf(drive, item.path), CHECK_TIMEOUT_MS) : undefined
      const names = item.path.split('/').filter(Boolean)
      return {
        driveKey: item.driveKey,
        path: item.path,
        name: names.length ? names[names.length - 1] : item.driveKey.slice(0, 12),
        url: folderAddress(item),
        keptAt: item.keptAt,
        status: complete ? 'available' : downloads.has(idOf(item)) ? 'downloading' : 'waiting',
        byteLength: Number.isSafeInteger(byteLength) ? byteLength : null
      }
    }))
  }

  // Stops keeping a folder and clears its blocks, except those another kept
  // folder of the same drive holds.
  async function remove (candidate) {
    const item = normalizeItem(candidate, 'keptAt')
    if (!item) return { ok: false, error: 'Not a kept folder' }
    const id = idOf(item)
    const state = await read()
    if (!state.items.some((kept) => idOf(kept) === id)) return { ok: false, error: 'Not a kept folder' }
    downloads.get(id)?.destroy()
    downloads.delete(id)
    const after = await change((current) => ({
      items: current.items.filter((kept) => idOf(kept) !== id),
      removed: [{ driveKey: item.driveKey, path: item.path, removedAt: Date.now() },
        ...current.removed.filter((gone) => idOf(gone) !== id)].slice(0, MAX_KEPT_FOLDERS)
    }))
    const retained = after.items.filter((kept) => kept.driveKey === item.driveKey).map((kept) => kept.path)
    let clearedBytes = 0
    try {
      const drive = await open(item.driveKey)
      if (drive && !drive.writable) {
        clearedBytes = await clearFiles(drive, item.path, retained)
        await reclaim(drive)
      }
    } catch (error) {
      logger.warn?.(`[kept folders] A removed folder's data could not all be cleared: ${error?.message || error}`)
    }
    return { ok: true, clearedBytes }
  }

  // Clear P2P cache: a kept drive's files outside its kept folders are cleared.
  // Returns the bytes cleared.
  async function clearOutside () {
    const byDrive = new Map()
    for (const item of (await read()).items) byDrive.set(item.driveKey, [...(byDrive.get(item.driveKey) || []), item.path])
    let clearedBytes = 0
    for (const [driveKey, paths] of byDrive) {
      try {
        const drive = await open(driveKey)
        if (drive && !drive.writable) clearedBytes += await clearFiles(drive, '/', paths)
      } catch (error) {
        logger.warn?.(`[kept folders] A kept drive's other files could not all be cleared: ${error?.message || error}`)
      }
    }
    return clearedBytes
  }

  // Clears the blocks of the files under `folder` here, all but those under
  // one of the `kept` folders.
  async function clearFiles (drive, folder, kept) {
    let bytes = 0
    for await (const entry of drive.list(folder, { wait: false })) {
      if (!entry?.value?.blob || kept.some((path) => entry.key.startsWith(path))) continue
      await drive.clear(entry.key)
      bytes += Number(entry.value.blob.byteLength) || 0
    }
    return bytes
  }

  // Which of PeerTunes' folders are kept, and which were removed in Settings
  // (only those lose their songs).
  async function state (urls) {
    const { items, removed } = await read()
    const kept = items.map(folderAddress)
    const gone = new Set(removed.map(folderAddress))
    const out = { ok: true, kept: [], removed: [] }
    for (const url of Array.isArray(urls) ? urls.slice(0, 1000) : []) {
      const target = typeof url === 'string' ? driveFolderOf(url) : null
      const driveKey = target ? driveKeyOf(target.host) : null
      if (!driveKey) continue
      const address = folderAddress({ driveKey, path: target.folder })
      if (kept.some((prefix) => address.startsWith(prefix))) out.kept.push(url)
      else if (gone.has(address)) out.removed.push(url)
    }
    return out
  }

  /** The discovery keys, in hex, of every kept drive's cores. */
  async function coreKeys () {
    const keys = new Set()
    await Promise.all((await read()).items.map(async (item) => {
      const drive = await open(item.driveKey, CHECK_TIMEOUT_MS)
      if (!drive) return
      keys.add(Buffer.from(drive.discoveryKey).toString('hex'))
      const blobs = await within(drive.getBlobs(), CHECK_TIMEOUT_MS)
      if (blobs?.core?.discoveryKey) keys.add(Buffer.from(blobs.core.discoveryKey).toString('hex'))
    }))
    return keys
  }

  /** Stops every download; the folders stay kept. */
  function stop () {
    for (const download of downloads.values()) download.destroy()
    downloads.clear()
  }

  return { keep, resumeAll, list, remove, clearOutside, state, coreKeys, stop }
}
