// Where AI Chat may work on this computer: the one folder a person allowed
// for a chat, and the paths inside it.
//
// - A folder is taken by its real path (symlinks resolved), and only when it
//   is a folder of the person's own: never the disk, the home folder or a
//   folder that holds it, a system folder, a hidden folder, or PeerSky's own
//   data and files (closedPlaces).
// - A path inside it is relative to it, or an absolute path that is inside
//   it. No "..", no hidden name, no control or direction characters, no
//   name longer than the disk allows. What it leads to, symlinks resolved,
//   must still be inside the folder, and not hidden there either.
// - On macOS and Windows names are compared as the disk does: case and
//   Unicode form do not tell two names apart.
//
// No Electron here: what it needs is passed in, so the tests run it as it is
// (test/llm/folder.test.js).

import fs from 'fs/promises'
import path from 'path'
import { AgentError } from '@p2plabs/peer-llm/agent'

export const FOLDER_LIMITS = Object.freeze({
  // A path as typed or as the model writes it, in characters.
  pathChars: 1024,
  // One name, in bytes, as the disk allows it, and names in one path.
  nameBytes: 255,
  depth: 32,
  // What list_files shows at most, and how deep it looks.
  listed: 200,
  listDepth: 6,
  // A file read, and a file written, at most.
  readBytes: 256 * 1024,
  writeChars: 128 * 1024
})

// Controls, the characters that turn text around, and those that take no
// room: a path shown with them is not the path used.
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/
const WINDOWS_NAMES = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i

function folds (platform) {
  return platform === 'darwin' || platform === 'win32'
}

/** A path as the disk compares it. */
export function fold (value, platform = process.platform) {
  const text = String(value).normalize('NFC')
  return folds(platform) ? text.toLowerCase() : text
}

function api (platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Whether `target` is `root` or inside it. */
export function within (root, target, platform = process.platform) {
  const p = api(platform)
  const a = fold(p.resolve(root), platform)
  const b = fold(p.resolve(target), platform)
  if (a === b) return true
  return b.startsWith(a.endsWith(p.sep) ? a : a + p.sep)
}

/** Whether a name in a folder can be shown and opened as it is. */
export function plainName (name) {
  return typeof name === 'string' && !!name && !name.startsWith('.') && !UNSEEN.test(name)
}

function hiddenPart (rel, platform) {
  return rel.split(api(platform).sep).some((part) => part.startsWith('.'))
}

/**
 * The places no folder may be, be inside or hold: { closed, homes }. A
 * folder in `closed` is refused, with everything in it and every folder
 * that holds it. A folder in `homes` is refused with every folder that
 * holds it, and what is in it may be allowed: the home folder, and the
 * folders that hold other disks or people's homes.
 *
 * @param {object} where
 * @param {string} where.home The person's home folder.
 * @param {string} [where.platform]
 * @param {string[]} [where.own] PeerSky's own data and files.
 * @param {object} [where.env] For Windows' own folders.
 */
export function closedPlaces ({ home, platform = process.platform, own = [], env = process.env }) {
  const p = api(platform)
  const closed = own.filter((dir) => typeof dir === 'string' && dir)
  const homes = [home]
  if (platform === 'darwin') {
    closed.push(...['/System', '/Library', '/Applications', '/bin', '/sbin', '/usr', '/etc', '/var', '/private/etc', '/private/var', '/dev', '/cores', '/opt', '/Network'], p.join(home, 'Library'), p.join(home, 'Applications'))
    homes.push('/Users', '/Volumes')
  } else if (platform === 'win32') {
    const system = env.SystemRoot || 'C:\\Windows'
    const drive = p.parse(system).root
    closed.push(system, p.join(drive, 'Program Files'), p.join(drive, 'Program Files (x86)'), p.join(drive, 'ProgramData'), p.join(home, 'AppData'))
    homes.push(p.dirname(home))
  } else {
    closed.push(...['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/root', '/run', '/sbin', '/srv', '/sys', '/usr', '/var', '/snap', '/opt', '/lost+found'])
    homes.push(p.dirname(home), '/media', '/mnt')
  }
  return { closed, homes }
}

/** The same places with their real paths too, as a folder is compared. */
export async function realPlaces ({ closed, homes }) {
  const both = async (list) => {
    const out = new Set(list)
    for (const dir of list) out.add(await fs.realpath(dir).catch(() => dir))
    return [...out]
  }
  return { closed: await both(closed), homes: await both(homes) }
}

/** Why a real folder may not be used, or null. */
export function folderProblem (root, { closed, homes }, platform = process.platform) {
  const p = api(platform)
  if (p.parse(root).root === root) return 'disk'
  if (homes.some((h) => within(root, h, platform))) return 'home'
  if (closed.some((c) => within(c, root, platform) || within(root, c, platform))) return 'closed'
  if (hiddenPart(root, platform)) return 'closed'
  return null
}

/** A path as a person typed it: absolute, ~ for the home folder, no quotes. */
export function typedPath (input, { home, platform = process.platform }) {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (!text || text.length > FOLDER_LIMITS.pathChars || UNSEEN.test(text)) return null
  const p = api(platform)
  const full = text === '~' ? home : /^~[\\/]/.test(text) && (platform === 'win32' || text[1] === '/') ? p.join(home, text.slice(2)) : text
  return p.isAbsolute(full) ? p.resolve(full) : null
}

/**
 * The folder a person named, ready to ask about: { ok: true, root, typed,
 * name }, root its real path and typed the path as they wrote it. A file's
 * own folder stands for a file. { ok: false, why } with why 'bad' (not a
 * path), 'missing', 'disk', 'home' or 'closed'.
 */
export async function folderAt (input, { home, platform = process.platform, places }) {
  const typed = typedPath(input, { home, platform })
  if (!typed) return { ok: false, why: 'bad' }
  const p = api(platform)
  let root
  try {
    root = await fs.realpath(typed)
    const stat = await fs.stat(root)
    if (stat.isFile()) root = p.dirname(root)
    else if (!stat.isDirectory()) return { ok: false, why: 'missing' }
  } catch {
    return { ok: false, why: 'missing' }
  }
  const why = folderProblem(root, places, platform)
  if (why) return { ok: false, why }
  return { ok: true, root, typed: root === typed ? root : typed, name: p.basename(root) || root }
}

/**
 * A path the model gave, as names inside the folder. Throws an AgentError
 * the model reads for anything that is not a plain path inside it.
 */
export function namesIn (folder, input, platform = process.platform) {
  const p = api(platform)
  if (typeof input !== 'string') throw new AgentError('A path must be text', 'ERR_BAD_ARGUMENTS')
  let text = input.trim()
  if (text.length > FOLDER_LIMITS.pathChars || UNSEEN.test(text)) throw new AgentError('That path has characters a file name cannot have', 'ERR_BLOCKED')
  if (p.isAbsolute(text) || text.startsWith('~')) {
    const full = typedPath(text, { home: folder.home || '/', platform })
    const base = full && [folder.root, folder.typed].find((dir) => within(dir, full, platform))
    if (!base) throw new AgentError(`That path is outside the folder ${folder.name}. Paths are inside it, such as index.html`, 'ERR_BLOCKED')
    text = p.relative(base, full)
  }
  const parts = text.split(platform === 'win32' ? /[\\/]/ : '/').filter((part) => part && part !== '.')
  if (parts.length > FOLDER_LIMITS.depth) throw new AgentError('That path is too deep', 'ERR_BLOCKED')
  for (const part of parts) {
    if (part === '..') throw new AgentError('A path must stay inside the folder: ".." is not allowed', 'ERR_BLOCKED')
    if (part.startsWith('.')) throw new AgentError('Hidden files and folders (names that start with a dot) are left alone', 'ERR_BLOCKED')
    if (Buffer.byteLength(part) > FOLDER_LIMITS.nameBytes) throw new AgentError('A name in that path is too long', 'ERR_BLOCKED')
    if (/[\\:*?"<>|]/.test(part) || (platform === 'win32' && (WINDOWS_NAMES.test(part) || /[. ]$/.test(part)))) throw new AgentError(`"${part}" is not a name a file can have here`, 'ERR_BLOCKED')
  }
  return parts
}

/**
 * The folder as it is now: its real path must still be the one allowed. A
 * folder moved away and something else put in its place is not used.
 */
export async function stillThere (folder, platform = process.platform) {
  const now = await fs.realpath(folder.root).catch(() => null)
  const stat = now ? await fs.stat(now).catch(() => null) : null
  if (!stat?.isDirectory() || fold(now, platform) !== fold(folder.root, platform)) {
    throw new AgentError(`The folder ${folder.name} is not where it was. Ask the person to choose it again`, 'ERR_NO_FOLDER')
  }
}

/**
 * What a path inside the folder leads to now: { real, rel, stat, link } for
 * something there, symlinks resolved, or null for nothing. Throws when it
 * leads out of the folder or to a hidden name in it.
 */
export async function lookUp (folder, parts, platform = process.platform) {
  const p = api(platform)
  const joined = p.join(folder.root, ...parts)
  let own
  try {
    own = await fs.lstat(joined)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw new AgentError('That path could not be read', 'ERR_FILE')
  }
  const real = await fs.realpath(joined).catch(() => null)
  if (!real) throw new AgentError('That path is a link to nothing', 'ERR_BLOCKED')
  if (!within(folder.root, real, platform)) throw new AgentError('That path is a link to a place outside the folder, which is not opened', 'ERR_BLOCKED')
  const rel = p.relative(folder.root, real)
  if (rel && hiddenPart(rel, platform)) throw new AgentError('That path is a link to a hidden file, which is not opened', 'ERR_BLOCKED')
  return { real, rel: rel.split(p.sep).join('/'), stat: await fs.stat(real), link: own.isSymbolicLink() }
}

/**
 * The real folder a new file goes in. make: false only checks the folders
 * on the way that are there; true makes those that are not, one at a time,
 * each inside the folder allowed.
 */
export async function placeFor (folder, parts, { make = true, platform = process.platform } = {}) {
  const p = api(platform)
  let dir = folder.root
  for (const part of parts.slice(0, -1)) {
    const names = p.relative(folder.root, p.join(dir, part)).split(p.sep)
    let there = await lookUp(folder, names, platform)
    if (!there) {
      if (!make) return null
      await fs.mkdir(p.join(dir, part)).catch((error) => { if (error?.code !== 'EEXIST') throw new AgentError(`The folder ${part} could not be made`, 'ERR_FILE') })
      there = await lookUp(folder, names, platform)
      if (there?.link) throw new AgentError(`${part} is not a folder`, 'ERR_BLOCKED')
    }
    if (!there?.stat.isDirectory()) throw new AgentError(`${part} is a file, not a folder`, 'ERR_BLOCKED')
    dir = there.real
  }
  return dir
}
