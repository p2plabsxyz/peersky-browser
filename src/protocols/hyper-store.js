import path from 'path'
import { promises as fs } from 'fs'
import DeviceFile from 'device-file'
import { createLogger } from '../logger.js'

const log = createLogger('protocols:hyper')

const exists = (file) => fs.access(file).then(() => true, () => false)

// Looked at under its lock: the marker of a store in use is left as it is, for
// corestore to refuse.
async function belongsHere (marker) {
  const file = new DeviceFile(marker, { create: false, lock: true })
  try {
    await file.ready()
    return true
  } catch (error) {
    return !(error.code === 'DEVICE_FILE' && error.fatal)
  } finally {
    await file.close().catch(() => {})
  }
}

/**
 * Makes a store that came from somewhere else open here, and returns the
 * options corestore needs for it.
 *
 * corestore keeps a marker beside its database, CORESTORE, that says which disk
 * the store was made on, and refuses it anywhere else, at every start. That is
 * a computer set up from another one or from a system backup: PeerChat and
 * every hyper:// page were gone for good. With a marker for this disk the store
 * opens with its keys and data, as one from a PeerSky backup does.
 *
 * A restored store has no marker. corestore takes it for an old layout and
 * moves the DNS cache into its database, which fails the second time.
 *
 * exFAT and FAT give a new file no lasting number, so a marker never matches
 * there and corestore is told to go without. The database has a lock of its own.
 */
export async function prepareStore (storage) {
  const marker = path.join(storage, 'CORESTORE')
  const marked = await exists(marker)
  if (!marked && !await exists(path.join(storage, 'db'))) return {}
  if (marked && await belongsHere(marker)) return {}

  await fs.rm(marker, { force: true })
  const fresh = new DeviceFile(marker)
  await fresh.ready()
  await fresh.close()
  const kept = await belongsHere(marker)
  log.info(`${path.basename(storage)}/ came from another disk or a backup, ${kept ? 'and has a new marker' : 'and this disk keeps no marker'}`)
  return kept ? {} : { allowBackup: true }
}

const REASONS = [
  [/ENOSPC|EDQUOT|no space left|not enough space/i, 'This computer\'s disk is full. Free some space, then try again.'],
  [/could not be locked|lock hold by|while lock file|being used by another process|EBUSY/i, 'Another copy of PeerSky is using it. Quit it or restart this computer, then try again.'],
  [/EACCES|EPERM|EROFS|permission denied|access is denied|read-only file system/i, 'PeerSky is not allowed to write to its own folder on this computer.']
]

export const STORE_FAILED = 'PeerSky could not open its P2P storage.'

/** Why the store did not open, for the person using PeerSky. It can name their folders. */
export function storeFailureText (error) {
  const message = error?.message || ''
  const reason = REASONS.find(([pattern]) => pattern.test(`${error?.code} ${message}`))?.[1]
  return `${STORE_FAILED} ${reason || `Quit PeerSky, then open it again.${message && ` (${message})`}`}`
}
