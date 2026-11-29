import { promises as fs, createWriteStream, createReadStream } from 'fs'
import path from 'path'
import crypto from 'crypto'
import archiver from 'archiver'
import { Transform } from 'stream'
import { finished } from 'stream/promises'
import {
  buildPrivateDriveKeyExport,
  DEVICE_LINK_FILE,
  hashPrivateDriveKeyExport,
  PRIVATE_DRIVE_KEY_FILE
} from './private-drive-export.js'
import { isSealedText, openJson } from './sealed-file.js'

// Backup bundle format version. Bumped only on incompatible layout changes.
export const BACKUP_VERSION = '1.0.0'

export const MANIFEST_NAME = 'manifest.json'

export const STANDARD_BACKUP_TARGETS = [
  { name: 'lastOpened.json', type: 'file' },
  { name: 'tabs.json', type: 'file' },
  { name: 'bookmarks.json', type: 'file' },
  { name: 'ensCache.json', type: 'file' },
  { name: 'ipfsCache.json', type: 'file' },
  { name: 'hyperCache.json', type: 'file' },
  { name: 'hyper', type: 'dir' },
  { name: 'peersky-chat-rooms.json', type: 'file' },
  { name: 'peersky-ports.json', type: 'file' },
  { name: 'peersky-identity.json', type: 'file' }
]

export const IDENTITY_BACKUP_TARGETS = STANDARD_BACKUP_TARGETS

// Only what a phone keeps. It merges the tabs and bookmarks into its own and
// keeps the identity; the rest of a desktop profile means nothing there.
// hyper/ in particular is this desktop's own corestore, which can run to
// gigabytes, and the phone threw it away on arrival.
export const MOBILE_IDENTITY_BACKUP_TARGETS = [
  { name: 'tabs.json', type: 'file' },
  { name: 'bookmarks.json', type: 'file' },
  { name: 'peersky-identity.json', type: 'file' }
]

export const PRIVATE_HYPER_BACKUP_TARGETS = [
  { name: 'privateHyperdrives.json', type: 'file' },
  { name: 'hyper-private', type: 'dir' }
]

// A person's PeerChat for another of their devices: the profile, every room
// with its key, the link their devices share and the label this one takes.
// PeerChat reads it once on its next start (CHAT_INCOMING in its p2p.js).
export const CHAT_TRANSFER_FILE = 'peerchat-incoming.json'

// A person's recent P2PMD notes, for their phone (p2pmd-notes.js).
export const NOTES_TRANSFER_FILE = 'p2pmd-incoming.json'

const RESTORABLE_BACKUP_TARGETS = [
  ...IDENTITY_BACKUP_TARGETS,
  ...PRIVATE_HYPER_BACKUP_TARGETS,
  { name: PRIVATE_DRIVE_KEY_FILE, type: 'file' },
  { name: CHAT_TRANSFER_FILE, type: 'file' }
]

// Skip live DB lock/log files. CORESTORE is left in to stabilize manifest
// hashes, but is explicitly dropped during restore in backup-manager.js.
const SKIP_NAMES = new Set(['LOCK', 'repo.lock', '.DS_Store', 'LOG', 'LOG.old'])

function shouldSkipEntry (name) {
  const base = name.split('/').pop().split('\\').pop()
  if (SKIP_NAMES.has(base)) return true
  if (base.endsWith('.lock')) return true
  return false
}

async function pathExists (p) {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

function ensureInside (base, target) {
  const rel = path.relative(base, target)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function sha256File (filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// Recursively walk a directory, returning POSIX-relative file paths (skips locks).
async function listDirFiles (dir, baseDir = dir) {
  const out = []
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (shouldSkipEntry(entry.name)) continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...await listDirFiles(abs, baseDir))
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, abs).split(path.sep).join('/'))
    }
  }
  return out
}

// Compute a stable sha256 over a directory's files (sorted by relative path).
async function sha256Dir (dir) {
  const files = (await listDirFiles(dir)).sort()
  const hash = crypto.createHash('sha256')
  for (const rel of files) {
    hash.update(rel)
    hash.update(await sha256File(path.join(dir, rel)))
  }
  return hash.digest('hex')
}

// A phone is sent the private drive key alone, never the drives: it opens
// them from this desktop through private sync. Packed, they ran to gigabytes,
// past the 2 GB a phone takes in one send.
function selectTargets (isIdentityTransfer, targetDeviceType, includePrivate) {
  const toPhone = isIdentityTransfer && targetDeviceType === 'mobile'
  const targets = !isIdentityTransfer
    ? STANDARD_BACKUP_TARGETS
    : toPhone
      ? MOBILE_IDENTITY_BACKUP_TARGETS
      : IDENTITY_BACKUP_TARGETS
  return includePrivate && !toPhone
    ? [...targets, ...PRIVATE_HYPER_BACKUP_TARGETS]
    : targets
}

// Legacy compatibility for backups created before LOG and LOG.old were added to SKIP_NAMES.
// Safe to remove after version 2.0 when all users have re-created backups.
async function listDirFilesOld (dir, baseDir = dir) {
  const out = []
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const name = entry.name
    const base = name.split('/').pop().split('\\').pop()
    const OLD_SKIP_NAMES = new Set(['LOCK', 'repo.lock', '.DS_Store', 'CORESTORE'])
    if (OLD_SKIP_NAMES.has(base)) continue
    if (name.endsWith('.lock')) continue

    const abs = path.join(dir, name)
    if (entry.isDirectory()) {
      out.push(...await listDirFilesOld(abs, baseDir))
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, abs).split(path.sep).join('/'))
    }
  }
  return out
}

async function sha256DirOld (dir) {
  const files = (await listDirFilesOld(dir)).sort()
  const hash = crypto.createHash('sha256')
  for (const rel of files) {
    hash.update(rel)
    hash.update(await sha256File(path.join(dir, rel)))
  }
  return hash.digest('hex')
}

// Build the manifest describing which targets are present and their checksums.
export async function buildManifest (userDataDir, peerskyVersion = '', isIdentityTransfer = false, targetDeviceType = 'desktop', includePrivate = false) {
  const files = {}
  const targets = selectTargets(isIdentityTransfer, targetDeviceType, includePrivate)
  for (const target of targets) {
    const abs = path.join(userDataDir, target.name)
    if (!(await pathExists(abs))) continue
    files[target.name] = target.type === 'dir'
      ? `sha256:${await sha256Dir(abs)}`
      : `sha256:${await sha256File(abs)}`
  }
  return {
    version: BACKUP_VERSION,
    peerskyVersion,
    createdAt: new Date().toISOString(),
    files
  }
}

// Files locked with this computer's safe storage (sealed-file.js) go into a
// backup opened, as the phone packs its own: the device a backup or a
// transfer is opened on could not open them, and locks them with its own at
// its next start. A file that will not open stops the backup rather than
// going in useless. Safe storage only works on the main thread, so a backup
// made in a worker is handed these opened beforehand.
const MAX_SEALED_FILE_BYTES = 4 * 1024 * 1024

export async function openSealedBackupFiles (userDataDir, { isIdentityTransfer = false, targetDeviceType = 'desktop', includePrivate = false } = {}) {
  const opened = {}
  for (const target of selectTargets(isIdentityTransfer, targetDeviceType, includePrivate)) {
    if (target.type !== 'file') continue
    const filePath = path.join(userDataDir, target.name)
    let text
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile() || stat.size > MAX_SEALED_FILE_BYTES) continue
      text = await fs.readFile(filePath, 'utf8')
    } catch {
      continue
    }
    if (!isSealedText(text)) continue
    opened[target.name] = Buffer.from(JSON.stringify(openJson(text, filePath).value, null, 2))
  }
  return opened
}

async function appendHashedFile (archive, sourcePath, archivePath) {
  const hash = crypto.createHash('sha256')
  let bytes = 0
  const hashingStream = new Transform({
    transform (chunk, encoding, callback) {
      hash.update(chunk)
      bytes += chunk.length
      callback(null, chunk)
    }
  })
  const source = createReadStream(sourcePath)
  source.on('error', (error) => hashingStream.destroy(error))
  source.pipe(hashingStream)
  archive.append(hashingStream, { name: archivePath })
  await finished(hashingStream)
  return { bytes, digest: hash.digest('hex') }
}

// Stream all present targets plus a manifest into a single .zip at outPath.
// onProgress receives { processedBytes, totalBytes, entries } updates.
export async function createBackupZip (userDataDir, outPath, options = {}) {
  const { peerskyVersion = '', isIdentityTransfer = false, targetDeviceType = 'desktop', includePrivate = false, onProgress } = options
  const targets = selectTargets(isIdentityTransfer, targetDeviceType, includePrivate)
  const manifest = {
    version: BACKUP_VERSION,
    peerskyVersion,
    createdAt: new Date().toISOString(),
    files: {}
  }
  const opened = options.openedFiles || await openSealedBackupFiles(userDataDir, { isIdentityTransfer, targetDeviceType, includePrivate })
  await fs.mkdir(path.dirname(outPath), { recursive: true })
  const tempPath = outPath + '.tmp'
  const output = createWriteStream(tempPath)
  const archive = archiver('zip', { zlib: { level: 6 } })
  const completed = new Promise((resolve, reject) => {
    output.on('close', resolve)
    output.on('error', reject)
    archive.on('warning', (error) => {
      if (error.code !== 'ENOENT') reject(error)
    })
    archive.on('error', reject)
  })

  if (typeof onProgress === 'function') {
    archive.on('progress', (data) => {
      onProgress({
        processedBytes: data.fs.processedBytes,
        totalBytes: data.fs.totalBytes,
        entries: data.entries
      })
    })
  }

  archive.pipe(output)

  try {
    let uncompressedBytes = 0
    for (const target of targets) {
      const abs = path.join(userDataDir, target.name)
      if (!(await pathExists(abs))) continue

      if (target.type === 'file' && opened[target.name]) {
        const bytes = Buffer.from(opened[target.name])
        archive.append(bytes, { name: target.name })
        uncompressedBytes += bytes.length
        manifest.files[target.name] = `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`
        continue
      }

      if (target.type === 'file') {
        const { bytes, digest } = await appendHashedFile(archive, abs, target.name)
        uncompressedBytes += bytes
        manifest.files[target.name] = `sha256:${digest}`
        continue
      }

      const dirHash = crypto.createHash('sha256')
      const files = (await listDirFiles(abs)).sort()
      if (files.length === 0) archive.append('', { name: `${target.name}/` })
      for (const rel of files) {
        const { bytes, digest } = await appendHashedFile(
          archive,
          path.join(abs, rel),
          `${target.name}/${rel}`
        )
        uncompressedBytes += bytes
        dirHash.update(rel)
        dirHash.update(digest)
      }
      manifest.files[target.name] = `sha256:${dirHash.digest('hex')}`
    }

    if (includePrivate) {
      // Built beforehand for a backup made in a worker (see above).
      const keyBytes = options.privateKeyExport !== undefined
        ? (options.privateKeyExport ? Buffer.from(options.privateKeyExport) : null)
        : await buildPrivateDriveKeyExport(userDataDir, Date.now(), {
          forPhone: isIdentityTransfer && targetDeviceType === 'mobile'
        })
      if (keyBytes) {
        manifest.files[PRIVATE_DRIVE_KEY_FILE] = `sha256:${hashPrivateDriveKeyExport(keyBytes)}`
        archive.append(keyBytes, { name: PRIVATE_DRIVE_KEY_FILE })
        uncompressedBytes += keyBytes.length
      }
    }

    // A phone sent no private files gets a device link in place of the key,
    // when its code says it takes one (buildDeviceLinkExport).
    if (isIdentityTransfer && targetDeviceType === 'mobile' && !includePrivate && Buffer.isBuffer(options.deviceLink)) {
      manifest.files[DEVICE_LINK_FILE] = `sha256:${crypto.createHash('sha256').update(options.deviceLink).digest('hex')}`
      archive.append(options.deviceLink, { name: DEVICE_LINK_FILE })
      uncompressedBytes += options.deviceLink.length
    }

    // Only in a transfer: a backup is restored on the same device, and its
    // own chat file is already in it.
    if (isIdentityTransfer && Buffer.isBuffer(options.chatTransfer)) {
      manifest.files[CHAT_TRANSFER_FILE] = `sha256:${crypto.createHash('sha256').update(options.chatTransfer).digest('hex')}`
      archive.append(options.chatTransfer, { name: CHAT_TRANSFER_FILE })
      uncompressedBytes += options.chatTransfer.length
    }
    if (isIdentityTransfer && Buffer.isBuffer(options.notesTransfer)) {
      manifest.files[NOTES_TRANSFER_FILE] = `sha256:${crypto.createHash('sha256').update(options.notesTransfer).digest('hex')}`
      archive.append(options.notesTransfer, { name: NOTES_TRANSFER_FILE })
      uncompressedBytes += options.notesTransfer.length
    }

    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))
    uncompressedBytes += manifestBytes.length
    archive.append(manifestBytes, { name: MANIFEST_NAME })
    await archive.finalize()
    await completed
    await fs.rename(tempPath, outPath)
    return { filePath: outPath, bytes: archive.pointer(), uncompressedBytes, manifest }
  } catch (error) {
    archive.abort()
    output.destroy()
    await fs.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

// Read and parse the manifest from a backup .zip without extracting everything.
export async function readManifest (zipPath) {
  const unzipper = await import('unzipper')
  const directory = await unzipper.Open.file(zipPath)
  const entry = directory.files.find((f) => f.path === MANIFEST_NAME)
  if (!entry) throw new Error('Backup is missing manifest.json')
  const buffer = await entry.buffer()
  return JSON.parse(buffer.toString('utf-8'))
}

// Extract a backup .zip into destDir with zip-slip protection.
export async function extractBackupZip (zipPath, destDir) {
  const unzipper = await import('unzipper')
  await fs.mkdir(destDir, { recursive: true })

  const directory = await unzipper.Open.file(zipPath)
  for (const entry of directory.files) {
    const filePath = path.join(destDir, entry.path)
    if (!ensureInside(destDir, filePath)) {
      throw new Error('Backup contains illegal path traversal entries')
    }
    if (entry.type === 'Directory') {
      await fs.mkdir(filePath, { recursive: true })
    } else {
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      await new Promise((resolve, reject) => {
        entry.stream()
          .pipe(createWriteStream(filePath))
          .on('finish', resolve)
          .on('error', reject)
      })
    }
  }
}

// Verify that extracted contents match the manifest checksums.
export async function verifyManifest (extractedDir, manifest) {
  if (!manifest || typeof manifest !== 'object' || !manifest.files) {
    throw new Error('Invalid backup manifest')
  }
  for (const [name, expected] of Object.entries(manifest.files)) {
    const meta = RESTORABLE_BACKUP_TARGETS.find((t) => t.name === name)
    if (!meta) throw new Error(`Unknown backup entry: ${name}`)
    const abs = path.join(extractedDir, name)
    if (!(await pathExists(abs))) {
      throw new Error(`Backup entry missing after extraction: ${name}`)
    }
    const actual = meta.type === 'dir'
      ? `sha256:${await sha256Dir(abs)}`
      : `sha256:${await sha256File(abs)}`
    if (actual !== expected) {
      if (meta.type === 'dir') {
        const actualOld = `sha256:${await sha256DirOld(abs)}`
        if (actualOld === expected) {
          continue
        }
      }
      throw new Error(`Checksum mismatch for ${name} (expected ${expected}, got ${actual})`)
    }
  }
  return true
}
