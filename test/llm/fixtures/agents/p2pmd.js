// P2PMD's notes page, without a page: its own functions for agents
// (src/pages/p2p/p2pmd/notes-agent.js) over a storage and a drafts drive
// held in memory, as src/llm/agents/notes-page.js calls them.

import { createAgentNote, findAgentNotes, listAgentNotes, readAgentNote, textNamed, writeAgentNote } from '../../../../src/pages/p2p/p2pmd/notes-agent.js'

export class MemoryStorage {
  constructor (entries = {}) {
    this.map = new Map(Object.entries(entries))
  }

  get length () {
    return this.map.size
  }

  key (index) {
    return [...this.map.keys()][index] ?? null
  }

  getItem (name) {
    return this.map.has(name) ? this.map.get(name) : null
  }

  setItem (name, value) {
    this.map.set(name, String(value))
  }
}

export const noteKey = (letter) => `hs://s000${letter.repeat(64)}`

/** A P2PMD with notes: { name: text } become notes this computer hosts. */
export function fakeP2pmd (notes = {}, { driveDown = false } = {}) {
  const storage = new MemoryStorage()
  const files = new Map()
  const calls = []
  let at = 1000
  const add = (key, text, state = {}) => {
    const value = JSON.stringify({ key, savedAt: at++, creator: true, ...state })
    storage.setItem(`p2pmd-room-${key}`, value)
    storage.setItem(`p2pmd-room-${key.slice(5)}`, value)
    storage.setItem(`p2pmd-room-content-${key}`, text)
  }
  let letter = 0
  for (const text of Object.values(notes)) add(noteKey('abcdefghij'[letter++]), text)
  const drive = {
    read: async (key, kind) => (driveDown ? { found: false, text: '', failed: true } : files.has(`${key} ${kind}`) ? { found: true, text: files.get(`${key} ${kind}`) } : { found: false, text: '' }),
    write: async (key, kind, text) => { if (driveDown) return false; files.set(`${key} ${kind}`, text); return true }
  }
  const api = {
    list: () => listAgentNotes(storage),
    find: (name) => findAgentNotes(storage, name),
    read: (key) => readAgentNote(storage, key),
    named: (name, text) => textNamed(name, text),
    create: (key, text, name) => createAgentNote(storage, key, text, { name, now: at++ }),
    write: (key, text, options) => writeAgentNote(storage, key, text, { drive, local: options?.local === true, now: at++ })
  }
  return {
    storage,
    files,
    calls,
    add,
    text: (key) => storage.getItem(`p2pmd-room-content-${key}`),
    // As executeJavaScript does: arguments and the answer go as JSON.
    onPage: async (method, ...args) => {
      calls.push([method, ...args])
      const out = await api[method](...JSON.parse(JSON.stringify(args)))
      return out === undefined ? undefined : JSON.parse(JSON.stringify(out))
    }
  }
}
