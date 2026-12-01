// The tools AI Chat has in a folder the person allowed, for the SDK's
// runAgent: list_files and read_file run without asking; write_file,
// edit_file and remove_file change something, so runAgent asks the person
// first, with describe()'s preview of that very change: the whole new file,
// the edit as lines taken out and put in, or the file that goes to the
// Trash. What runs after a yes is what was shown: a file that changed in
// the meantime is left as it is.
//
// Text files only, within FOLDER_LIMITS, and every path through places.js.
// Nothing is deleted for good: a file removed goes to the Trash.

import crypto from 'crypto'
import { constants } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { AgentError } from '@p2plabs/peer-llm/agent'
import { FOLDER_LIMITS, lookUp, namesIn, placeFor, plainName, stillThere } from './places.js'

const NOFOLLOW = constants.O_NOFOLLOW || 0
// Characters that change how text shows from what it is: a preview with
// them is not what is written.
// eslint-disable-next-line no-control-regex
const SHOWS_OTHERWISE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/
// A diff over more lines than this, side by side, is shown as the new file.
const DIFF_CELLS = 4_000_000
const DIFF_CHARS = 192 * 1024

const STEP_KINDS = { list_files: 'files', read_file: 'read-file', write_file: 'write-file', edit_file: 'edit-file', remove_file: 'remove-file' }

function lines (text) {
  return text ? text.split('\n').length : 0
}

function digest (bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function size (bytes) {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// What a file says, as text: { text, cut, digest }. whole: all of it or an
// error, for a file about to change.
async function readText (real, { whole = false } = {}) {
  const max = FOLDER_LIMITS.readBytes
  let handle
  try {
    handle = await fs.open(real, constants.O_RDONLY | NOFOLLOW)
  } catch {
    throw new AgentError('That file could not be opened', 'ERR_FILE')
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new AgentError('That is not a file', 'ERR_FILE')
    if (whole && stat.size > max) throw new AgentError(`That file is over ${size(max)}, too long to change here`, 'ERR_TOO_LARGE')
    const bytes = Buffer.alloc(Math.min(stat.size, max))
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const read = bytes.subarray(0, bytesRead)
    const cut = stat.size > bytesRead
    if (read.includes(0)) throw new AgentError('That is not a text file', 'ERR_NOT_TEXT')
    let text = null
    for (let drop = 0; drop <= (cut ? 3 : 0) && text === null; drop++) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(read.subarray(0, read.length - drop))
      } catch {}
    }
    if (text === null) throw new AgentError('That is not a text file', 'ERR_NOT_TEXT')
    return { text: text.replace(/^\ufeff/, ''), cut, digest: digest(read) }
  } finally {
    await handle.close().catch(() => {})
  }
}

function newText (value) {
  if (typeof value !== 'string') throw new AgentError('The text must be a string', 'ERR_BAD_ARGUMENTS')
  if (value.length > FOLDER_LIMITS.writeChars) throw new AgentError(`A file written here is at most ${FOLDER_LIMITS.writeChars} characters`, 'ERR_TOO_LARGE')
  if (SHOWS_OTHERWISE.test(value)) throw new AgentError('The text has control or direction characters that would show differently from what is written. Write it without them', 'ERR_BAD_ARGUMENTS')
  return value
}

/**
 * The lines that change from `before` to `after`, as the person reads
 * them: '-' a line taken out, '+' one put in, ' ' one around them that
 * stays, and '…' for lines left out between. null when the files are too
 * long to compare line by line.
 */
export function lineDiff (before, after, { context = 2 } = {}) {
  const a = before.split('\n')
  const b = after.split('\n')
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const n = a.length - head - tail
  const m = b.length - head - tail
  if (n * m > DIFF_CELLS) return null
  const width = m + 1
  const table = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[head + i] === b[head + j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const ops = a.slice(0, head).map((line) => ' ' + line)
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[head + i] === b[head + j]) {
      ops.push(' ' + a[head + i++])
      j++
    } else if (i < n && (j === m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      ops.push('-' + a[head + i++])
    } else {
      ops.push('+' + b[head + j++])
    }
  }
  for (const line of a.slice(a.length - tail)) ops.push(' ' + line)
  const changed = ops.map((op) => op[0] !== ' ')
  const out = []
  let gap = false
  ops.forEach((op, k) => {
    let near = false
    for (let d = -context; d <= context && !near; d++) near = changed[k + d] === true
    if (near) {
      out.push(op)
      gap = false
    } else if (!gap) {
      out.push('…')
      gap = true
    }
  })
  return out
}

// The change from the text there now to `after`, for the person: the
// lines that change, or, when that would be too long, the whole new text.
function change (before, after) {
  const diff = lineDiff(before, after)
  if (diff && diff.reduce((n, line) => n + line.length + 1, 0) <= DIFF_CHARS) return { diff }
  return { text: after }
}

/**
 * A step as AI Chat shows it and keeps it: what kind, how far, and the
 * path. Never what a file says.
 */
export function folderStep (step) {
  const preview = step?.preview && typeof step.preview === 'object' ? step.preview : {}
  const args = step?.args && typeof step.args === 'object' ? step.args : {}
  const out = {
    id: String(step?.id || '').slice(0, 128),
    n: Number.isInteger(step?.n) ? step.n : 0,
    kind: STEP_KINDS[step?.tool] || 'tool',
    status: typeof step?.status === 'string' ? step.status : 'running'
  }
  const where = typeof preview.path === 'string' ? preview.path : typeof args.path === 'string' ? args.path : ''
  if (where) out.path = where.slice(0, 200)
  if (['create', 'replace', 'edit', 'remove'].includes(preview.mode)) out.mode = preview.mode
  if (step?.error?.code) out.error = String(step.error.code).slice(0, 64)
  return out
}

/**
 * The tools for one folder: { root, typed, name, home } as the person
 * allowed it (places.js folderAt). trash(realPath) moves a file to the
 * Trash. Each call's preview is kept by its id until it runs.
 */
export function folderTools (folder, { trash, platform = process.platform } = {}) {
  if (typeof trash !== 'function') throw new TypeError('folderTools needs trash')
  const shown = new Map()
  const string = (max, description) => ({ type: 'string', minLength: 1, maxLength: max, description })
  const pathArg = (what) => string(FOLDER_LIMITS.pathChars, what)

  // A path that names a file, and the folder there now.
  const fileAt = async (raw) => {
    const parts = namesIn(folder, raw, platform)
    if (!parts.length) throw new AgentError('Give the path of a file in the folder, such as index.html', 'ERR_BAD_ARGUMENTS')
    await stillThere(folder, platform)
    const there = await lookUp(folder, parts, platform)
    // A new file's folders on the way: there or to be made, and inside.
    if (!there) await placeFor(folder, parts, { make: false, platform })
    if (there?.stat.isDirectory()) throw new AgentError(`${there.rel} is a folder, not a file`, 'ERR_FILE')
    if (there && !there.stat.isFile()) throw new AgentError('That is not a file', 'ERR_FILE')
    return { parts, there, rel: there ? there.rel : parts.join('/') }
  }
  const changeable = (there) => {
    if (there.link) throw new AgentError(`${there.rel} is a link. Links are not changed here: change the file it points to`, 'ERR_BLOCKED')
  }
  // A change that changes nothing is not asked about.
  const changes = (there, before, after) => {
    if (before === after) throw new AgentError(`${there.rel} has that text already, so nothing was changed`, 'ERR_SAME')
  }
  // What a call was shown with, checked again before it runs.
  const keep = (id, value) => {
    if (shown.size > 64) shown.delete(shown.keys().next().value)
    shown.set(String(id), value)
  }
  const sameAsShown = (id, value) => {
    const was = shown.get(String(id))
    shown.delete(String(id))
    if (was === undefined || was !== value) throw new AgentError('The file changed after the person was asked, so nothing was done. Ask again if it is still wanted', 'ERR_CHANGED')
  }

  const tools = []
  tools.push({
    name: 'list_files',
    description: `List the files in the folder ${folder.name}, or in a folder inside it: their paths and sizes. Folders end with /. Hidden files are not shown.`,
    parameters: { type: 'object', properties: { path: { type: 'string', maxLength: FOLDER_LIMITS.pathChars, description: 'A folder inside it, or nothing for all of it.' } } },
    writes: false,
    async run (args) {
      const parts = namesIn(folder, typeof args.path === 'string' ? args.path : '', platform)
      await stillThere(folder, platform)
      const start = parts.length ? await lookUp(folder, parts, platform) : { real: folder.root, rel: '', stat: { isDirectory: () => true } }
      if (!start) throw new AgentError(`There is no ${parts.join('/')} in the folder. Call list_files without a path to see what is there`, 'ERR_NO_FILE')
      if (!start.stat.isDirectory()) throw new AgentError(`${start.rel} is a file: read it with read_file`, 'ERR_FILE')
      const out = []
      let more = false
      const queue = [[start.real, start.rel, 0]]
      while (queue.length && !more) {
        const [dir, rel, depth] = queue.shift()
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
        entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
        for (const entry of entries) {
          if (!plainName(entry.name)) continue
          if (out.length >= FOLDER_LIMITS.listed) {
            more = true
            break
          }
          const name = rel ? `${rel}/${entry.name}` : entry.name
          if (entry.isSymbolicLink()) out.push(`${name} (a link)`)
          else if (entry.isDirectory()) {
            out.push(`${name}/`)
            if (depth + 1 < FOLDER_LIMITS.listDepth && entry.name !== 'node_modules') queue.push([path.join(dir, entry.name), name, depth + 1])
          } else if (entry.isFile()) {
            const stat = await fs.lstat(path.join(dir, entry.name)).catch(() => null)
            out.push(stat ? `${name} (${size(stat.size)})` : name)
          }
        }
      }
      const where = start.rel ? `${start.rel} in ${folder.name}` : `the folder ${folder.name}`
      if (!out.length) return { text: `${where} is empty.`, source: where }
      return { text: out.join('\n') + (more ? '\n(There is more that is not listed. List a folder inside it to see more.)' : ''), source: where }
    }
  })

  tools.push({
    name: 'read_file',
    description: 'Read a text file in the folder.',
    parameters: { type: 'object', properties: { path: pathArg('The path of the file in the folder, such as index.html.') }, required: ['path'] },
    writes: false,
    async run (args) {
      const { there, rel } = await fileAt(args.path)
      if (!there) throw new AgentError(`There is no file ${rel} in the folder`, 'ERR_NO_FILE')
      const read = await readText(there.real)
      const text = read.text || '(The file is empty.)'
      return { text: read.cut ? `(The file is longer: this is its first ${size(FOLDER_LIMITS.readBytes)}.)\n${text}` : text, source: `${there.rel} in ${folder.name}` }
    }
  })

  tools.push({
    name: 'write_file',
    description: 'Make a new file in the folder, or replace all of a file that is there. The person is asked first. To change one part of a file, use edit_file.',
    parameters: {
      type: 'object',
      properties: { path: pathArg('The path of the file in the folder, such as index.html or css/style.css.'), text: { type: 'string', maxLength: FOLDER_LIMITS.writeChars, description: 'All of the text of the file.' } },
      required: ['path', 'text']
    },
    writes: true,
    async describe (args, { id }) {
      const { there, rel } = await fileAt(args.path)
      const text = newText(args.text)
      if (!there) {
        keep(id, 'none')
        return { kind: 'file', mode: 'create', folder: folder.name, path: rel, lines: lines(text), text }
      }
      changeable(there)
      const old = await readText(there.real, { whole: true })
      changes(there, old.text, text)
      keep(id, old.digest)
      return { kind: 'file', mode: 'replace', folder: folder.name, path: rel, before: lines(old.text), after: lines(text), ...change(old.text, text) }
    },
    async run (args, { id }) {
      const { parts, there, rel } = await fileAt(args.path)
      const text = newText(args.text)
      if (!there) {
        sameAsShown(id, 'none')
        const target = path.join(await placeFor(folder, parts, { platform }), parts.at(-1))
        let handle
        try {
          handle = await fs.open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o666)
        } catch (error) {
          throw new AgentError(error?.code === 'EEXIST' ? `There is a file ${rel} now, so nothing was written` : `${rel} could not be made`, 'ERR_FILE')
        }
        try {
          await handle.writeFile(text, 'utf8')
        } finally {
          await handle.close()
        }
        return { text: `Made ${rel} (${lines(text)} lines).`, source: folder.name }
      }
      changeable(there)
      sameAsShown(id, (await readText(there.real, { whole: true })).digest)
      await replace(there, text)
      return { text: `Replaced all of ${there.rel} (${lines(text)} lines).`, source: folder.name }
    }
  })

  // The file with the one place old_text is replaced, or an error the
  // model can act on.
  const edited = async (args) => {
    const { there, rel } = await fileAt(args.path)
    if (!there) throw new AgentError(`There is no file ${rel} in the folder`, 'ERR_NO_FILE')
    changeable(there)
    const old = await readText(there.real, { whole: true })
    const find = String(args.old_text)
    const at = old.text.indexOf(find)
    if (at === -1) throw new AgentError(`That text is not in ${there.rel}. Read the file and copy the text to change exactly`, 'ERR_NOT_FOUND')
    if (old.text.indexOf(find, at + 1) !== -1) throw new AgentError(`That text is in ${there.rel} more than once. Give more of it, so it is found once`, 'ERR_NOT_FOUND')
    const text = old.text.slice(0, at) + newText(args.new_text) + old.text.slice(at + find.length)
    changes(there, old.text, text)
    if (Buffer.byteLength(text) > FOLDER_LIMITS.readBytes) throw new AgentError(`${there.rel} would be over ${size(FOLDER_LIMITS.readBytes)}, too long to change here`, 'ERR_TOO_LARGE')
    return { there, old, text }
  }
  tools.push({
    name: 'edit_file',
    description: 'Change one part of a text file in the folder: old_text, exactly as it is in the file and found once, becomes new_text. The person is asked first.',
    parameters: {
      type: 'object',
      properties: {
        path: pathArg('The path of the file in the folder.'),
        old_text: string(FOLDER_LIMITS.writeChars, 'The text to change, exactly as it is in the file.'),
        new_text: { type: 'string', maxLength: FOLDER_LIMITS.writeChars, description: 'What it becomes.' }
      },
      required: ['path', 'old_text', 'new_text']
    },
    writes: true,
    async describe (args, { id }) {
      const { there, old, text } = await edited(args)
      keep(id, old.digest)
      return { kind: 'file', mode: 'edit', folder: folder.name, path: there.rel, before: lines(old.text), after: lines(text), ...change(old.text, text) }
    },
    async run (args, { id }) {
      const { there, old, text } = await edited(args)
      sameAsShown(id, old.digest)
      await replace(there, text)
      return { text: `Changed ${there.rel}.`, source: folder.name }
    }
  })

  tools.push({
    name: 'remove_file',
    description: 'Move a file in the folder to the Trash. The person is asked first. Folders are not removed.',
    parameters: { type: 'object', properties: { path: pathArg('The path of the file in the folder.') }, required: ['path'] },
    writes: true,
    async describe (args, { id }) {
      const { there, rel } = await fileAt(args.path)
      if (!there) throw new AgentError(`There is no file ${rel} in the folder`, 'ERR_NO_FILE')
      changeable(there)
      keep(id, `${there.real}\n${there.stat.size}\n${there.stat.mtimeMs}`)
      return { kind: 'file', mode: 'remove', folder: folder.name, path: there.rel, bytes: there.stat.size }
    },
    async run (args, { id }) {
      const { there, rel } = await fileAt(args.path)
      if (!there) throw new AgentError(`There is no file ${rel} in the folder now`, 'ERR_NO_FILE')
      changeable(there)
      sameAsShown(id, `${there.real}\n${there.stat.size}\n${there.stat.mtimeMs}`)
      try {
        await trash(there.real)
      } catch {
        throw new AgentError(`${there.rel} could not be moved to the Trash, so it is still there`, 'ERR_FILE')
      }
      return { text: `Moved ${there.rel} to the Trash.`, source: folder.name }
    }
  })
  return tools
}

// A file's text replaced as one step: written beside it, then put in its
// place, with the file's own permissions.
async function replace (there, text) {
  const dir = path.dirname(there.real)
  const temp = path.join(dir, `.peersky-${crypto.randomBytes(8).toString('hex')}.tmp`)
  let handle
  try {
    handle = await fs.open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, there.stat.mode & 0o777)
    await handle.writeFile(text, 'utf8')
    await handle.close()
    handle = null
    await fs.rename(temp, there.real)
  } catch {
    await handle?.close().catch(() => {})
    await fs.rm(temp, { force: true }).catch(() => {})
    throw new AgentError(`${there.rel} could not be written`, 'ERR_FILE')
  }
}
