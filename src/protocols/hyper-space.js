import { promises as fs } from 'fs'
import { measureFolder } from '../p2p-storage.js'

// Deleting from a Hyper store only marks blocks gone. Their space comes back
// when the store rewrites its files, which needs room for a copy, so on a full
// disk only the files with nothing in use are dropped.

// By the store's storage, which every session and namespace of it shares.
const reclaiming = new Map()

// Gives back the space of a store's deleted blocks. One rewrite runs per store,
// and a call during one runs it once more after.
export function reclaimStoreSpace (store, directory, { logger = console } = {}) {
  const storage = store?.storage
  if (typeof storage?.compact !== 'function') return Promise.resolve(false)
  const running = reclaiming.get(storage)
  if (running) {
    running.again = true
    return running.done
  }
  const state = { again: false, done: null }
  state.done = (async () => {
    try {
      do {
        state.again = false
        await storage.compact(await hasRoomToRewrite(directory) ? { reclaim: true } : {})
      } while (state.again)
      return true
    } catch (error) {
      logger.warn?.(`[hyper] Could not give back the space of deleted data: ${error?.message || error}`)
      return false
    } finally {
      reclaiming.delete(storage)
    }
  })()
  reclaiming.set(storage, state)
  return state.done
}

async function hasRoomToRewrite (directory) {
  try {
    const [disk, used] = await Promise.all([fs.statfs(directory), measureFolder(directory)])
    return Number(disk.bavail) * Number(disk.bsize) > used
  } catch {
    return false
  }
}

// Deletes '/name', a folder '/name/' or everything '/' from a writable drive.
// The entries go first in one write, then their blocks, so no listed file lacks them.
export async function deleteDrivePath (drive, target) {
  await drive.ready()
  if (!drive.writable) throw new Error('This drive is not one this device writes')
  const gone = []
  if (target.endsWith('/')) {
    for await (const entry of drive.list(target, { wait: false })) gone.push(entry)
  } else {
    const file = await drive.entry(target, { wait: false })
    if (file) gone.push(file)
  }
  if (!gone.length) return { files: 0, bytes: 0 }

  const batch = drive.batch()
  for (const entry of gone) await batch.del(entry.key)
  await batch.flush()

  const blobs = gone.map((entry) => entry.value?.blob).filter(Boolean)
  await clearUnusedBlobs(drive, blobs)
  return { files: gone.length, bytes: blobs.reduce((sum, blob) => sum + (Number(blob.byteLength) || 0), 0) }
}

// A copy of a file in the same drive points at the same blocks, which stay
// while any entry still points at them.
async function clearUnusedBlobs (drive, blobs) {
  if (!blobs.length) return
  const inUse = new Set()
  for await (const entry of drive.list('/', { wait: false })) {
    if (entry.value?.blob) inUse.add(entry.value.blob.blockOffset)
  }
  const store = await drive.getBlobs()
  for (const blob of blobs) {
    if (blob.blockLength > 0 && !inUse.has(blob.blockOffset)) await store.clear(blob)
  }
}

// Deletes every core of a closed store that this device doesn't write, except
// those whose discovery key (hex) is in `keep`.
export async function clearDownloadedCores (store, { keep = new Set() } = {}) {
  const stored = []
  for await (const entry of store.storage.createCoreStream()) {
    if (entry?.discoveryKey && entry.core) stored.push(entry)
  }
  const result = { removed: 0, kept: 0, failed: 0 }
  for (const { discoveryKey, core: pointer } of stored) {
    if (keep.has(Buffer.from(discoveryKey).toString('hex'))) {
      result.kept++
      continue
    }
    const core = store.get({ discoveryKey })
    try {
      await core.ready()
      const writable = core.writable
      await core.close()
      if (writable) {
        result.kept++
        continue
      }
      await store.storage.deleteCore(pointer)
      result.removed++
    } catch {
      result.failed++
      await core.close().catch(() => {})
    }
  }
  return result
}
