// The drives a person picked for an agent, as its read_drive_file tool
// reaches them: a file's text, or the names in a folder. Read only.
//
// Which drives and which paths an agent may read is the SDK's check
// (agentTools: only the drives in the agent's `knows`, inside the folder or
// file picked there, no path that climbs out). This file reads what it is
// asked for and nothing else: a drive by its key, never a name looked up
// anywhere, and only text, up to a size.

import { AgentError } from '@p2plabs/peer-llm/agent'
import { textFromBytes } from '../../open-in-p2pmd.js'

// A drive's key as an address has it: z-base-32 or hex.
const DRIVE_KEY = /^[a-z0-9]{52,64}$/
// The most of one file an agent reads. The loop cuts it to what the model
// has room for.
export const MAX_FILE_BYTES = 1024 * 1024
// Names in one folder, for the editor's picker.
export const MAX_NAMES = 500

export function isDriveKey (value) {
  return typeof value === 'string' && DRIVE_KEY.test(value)
}

// hyper://<drive><path>, each name of the path encoded. null for a path
// that is not one.
function address (drive, path) {
  if (!isDriveKey(drive) || typeof path !== 'string' || !path.startsWith('/') || path.length > 1024) return null
  const names = path.split('/').filter(Boolean)
  if (names.some((n) => n === '.' || n === '..' || /[\\\0]/.test(n))) return null
  const encoded = names.map(encodeURIComponent).join('/')
  return `hyper://${drive}/${encoded}${path.endsWith('/') && names.length ? '/' : ''}`
}

// What is right inside a folder, from every file under it: the files
// there, and the folders, each once.
export function folderEntries (entries, folder) {
  const base = folder.endsWith('/') ? folder : `${folder}/`
  const files = new Set()
  const folders = new Set()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const path = typeof entry?.path === 'string' ? entry.path : ''
    if (!path.startsWith(base)) continue
    const rest = path.slice(base.length)
    const cut = rest.indexOf('/')
    if (cut === -1) files.add(rest)
    else folders.add(rest.slice(0, cut))
  }
  const sorted = (set) => [...set].filter(Boolean).sort((a, b) => a.localeCompare(b))
  return [...sorted(folders).map((name) => ({ name, folder: true })), ...sorted(files).map((name) => ({ name }))].slice(0, MAX_NAMES)
}

/**
 * @param {object} deps From src/protocols/hyper-handler.js.
 * @param {() => Promise<{ name: string, host: string, private: boolean }[]>} deps.listOwnDrives
 * @param {(url: string, options?: object) => Promise<object>} deps.listHyperdrive
 * @param {(url: string, options?: object) => Promise<{ bytes: Buffer } | null>} deps.readHyperdriveFile
 */
export function createAgentDrives ({ listOwnDrives, listHyperdrive, readHyperdriveFile }) {
  async function folder (drive, path) {
    const url = address(drive, path)
    if (!url) return null
    const listed = await listHyperdrive(url, { recursive: true })
    if (!listed || typeof listed.code === 'string') return listed?.code === 'not-found' ? null : { failed: listed?.code || 'unknown' }
    return { entries: folderEntries(listed.entries, path) }
  }

  return {
    /** The drives this computer made, for the editor: [{ name, drive, private }]. */
    async list () {
      const drives = await listOwnDrives()
      return drives.filter((d) => isDriveKey(d.host)).slice(0, 200).map((d) => ({ name: d.name || `Drive ${d.host.slice(0, 8)}`, drive: d.host, private: d.private === true }))
    },

    /** What is in a folder of one of them, for the editor: { entries } or { failed }. */
    async browse (drive, path = '/') {
      const out = await folder(drive, path.endsWith('/') ? path : `${path}/`)
      return out || { entries: [] }
    },

    /** For the tool: { text } for a file, { entries } for a folder, or null. */
    async read ({ drive, path }) {
      if (path.endsWith('/')) {
        const out = await folder(drive, path)
        if (out?.failed) throw new AgentError('That drive could not be read now', 'ERR_DRIVE')
        return out
      }
      const url = address(drive, path)
      if (!url) return null
      let file
      try {
        file = await readHyperdriveFile(url, { maxBytes: MAX_FILE_BYTES })
      } catch (error) {
        if (error?.code === 'too-large') throw new AgentError('That file is too big to read: at most 1 MB of text', 'ERR_TOO_LARGE')
        if (error?.code === 'private') throw new AgentError('That drive is private and does not open on this computer', 'ERR_DRIVE')
        throw new AgentError('That drive could not be read now', 'ERR_DRIVE')
      }
      // No file of that name: it may be a folder asked for without its slash.
      if (!file) {
        const out = await folder(drive, `${path}/`)
        return out?.entries?.length ? out : null
      }
      const text = textFromBytes(file.bytes)
      if (text === null) throw new AgentError('That file is not text, so it cannot be read', 'ERR_NOT_TEXT')
      return { text }
    }
  }
}
