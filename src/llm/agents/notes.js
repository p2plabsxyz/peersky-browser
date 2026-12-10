// The person's P2PMD notes, as an agent's tools reach them: by name.
//
// P2PMD keeps its notes in its own page's storage, and only its own code
// reads and writes them there (src/pages/p2p/p2pmd/notes-agent.js, run on
// P2PMD's hidden notes page, as Link Device does). This file decides which
// note a name means and which way a change goes:
//
// - A note's name is its own heading. Names are compared without markdown,
//   in any capitals. Reading takes the newest note of that name; writing is
//   refused when two notes share it, so a change never lands in the wrong
//   one.
// - A note that is open now (a tab here has it, or this computer hosts it)
//   takes the change through its own /doc, so every tab and device in it
//   shows it at once, and nothing a person types meanwhile is lost.
// - A note that is not open is written where P2PMD keeps it, when this
//   computer is the only one that holds it. One that lives on another
//   device, or on several of the person's devices, is not written while it
//   is closed: the other copy would win the next time it opens. The model
//   is told to ask the person to open it first.
// - A new note is a private P2PMD note, made here, with its name as its
//   heading. It is known after by its key, not its name: "Don't ask"
//   covers only a note an agent made (made below), never one of the
//   person's that has the name now.
//
// Nothing here asks the person: the tools ask before any write gets here
// (the SDK's runAgent), with the note's name and the whole text.

import crypto from 'crypto'
import { AgentError } from '@p2plabs/peer-llm/agent'

const DOC_TIMEOUT = 5000
// What an agent's write may leave in a note, as P2PMD's notes-agent.js has it.
export const MAX_NOTE_TEXT = 2 * 1024 * 1024

/**
 * What a note an agent made is known by: a hash of its key, never the key,
 * which opens the note. The phone keeps the same (backend/ai/agent-notes.mjs).
 */
export function madeNoteHash (key) {
  return crypto.createHash('sha256').update(`peersky-agent-note:${String(key).trim()}`).digest('hex')
}

function newNoteKey () {
  // As Holesail makes a private note's key: 32 random bytes, in hex.
  return `hs://s000${crypto.randomBytes(32).toString('hex')}`
}

function within (ms, signal) {
  const signals = [AbortSignal.timeout(ms)]
  if (signal) signals.push(signal)
  return AbortSignal.any(signals)
}

/**
 * @param {object} deps
 * @param {(method: string, ...args: any[]) => Promise<any>} deps.onPage Runs
 *   one of P2PMD's own note functions on its notes page.
 * @param {(key: string) => { port: number, hosts: boolean } | null} deps.openNote
 *   A note open on this computer now (src/protocols/hs-handler.js).
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => string} [deps.author] Who a change to an open note is from,
 *   in its activity list.
 * @param {{ add: (hash: string) => Promise<unknown>, has: (hash: string) => Promise<boolean> }} [deps.madeNotes]
 *   The notes agents made, by madeNoteHash (store.js). Without it no note
 *   counts as one an agent made.
 */
export function createAgentNotes ({ onPage, openNote, fetchImpl = fetch, makeKey = newNoteKey, author = () => 'AI Chat agent', madeNotes = null }) {
  // An open note's text, from its own /doc: { port, hosts, text }, or with
  // text null when nobody answers there.
  async function live (key, signal) {
    const open = openNote(key)
    if (!open) return null
    try {
      const res = await fetchImpl(`http://127.0.0.1:${open.port}/doc`, { signal: within(DOC_TIMEOUT, signal) })
      const data = res.ok ? await res.json() : null
      return { ...open, text: typeof data?.content === 'string' ? data.content : null }
    } catch {
      return { ...open, text: null }
    }
  }

  async function post (port, content, signal) {
    const res = await fetchImpl(`http://127.0.0.1:${port}/doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, name: String(author()).slice(0, 40) }),
      signal: within(DOC_TIMEOUT, signal)
    })
    return res.ok
  }

  // The note a name means, with its text as it is now: null when there is
  // none. `many` says how many notes have that name.
  async function find (name, signal) {
    const found = await onPage('find', name)
    const list = Array.isArray(found) ? found : []
    if (!list.length) return null
    const note = await onPage('read', list[0].key)
    if (!note) return null
    const open = await live(note.key, signal)
    return { ...note, many: list.length, open, text: typeof open?.text === 'string' ? open.text : note.text }
  }

  // Why a note cannot be written now, as the model is told, or null.
  function refusal (note) {
    if (note.many > 1) return `There are ${note.many} notes named "${note.name}". Tell the person to rename one in P2PMD, so a change goes to the right one`
    if (note.open) {
      return note.open.text === null ? `The note "${note.name}" is open, but the device that hosts it does not answer now. Tell the person to try again when it does` : null
    }
    if (!note.hosted) return `The note "${note.name}" is kept on another device. Tell the person to open it in P2PMD first, then try again`
    if (note.shared) return `The note "${note.name}" is also on the person's other devices. Tell the person to open it in P2PMD first, so the change reaches them, then try again`
    return null
  }

  async function put (note, text, signal) {
    if (text.length > MAX_NOTE_TEXT) throw new AgentError('That is more text than a note can take from an agent', 'ERR_TOO_LARGE')
    if (note.open) {
      // To everyone in the note, then to this computer's own copy of it.
      let sent = false
      try { sent = await post(note.open.port, text, signal) } catch {}
      if (!sent) throw new AgentError(`The note "${note.name}" is open, but the change did not reach it`, 'ERR_NOTE')
      await onPage('write', note.key, text, { local: !note.open.hosts || !note.hosted }).catch(() => null)
      return
    }
    const done = await onPage('write', note.key, text, {})
    if (done?.ok === true) return
    // Not the note's name or text: only where it stopped.
    console.warn(`An agent's note was not saved: ${String(done?.reason || 'no answer').slice(0, 20)} ${String(done?.at || '').slice(0, 10)}`)
    if (done?.reason === 'guest') throw new AgentError(`The note "${note.name}" is kept on another device. Tell the person to open it in P2PMD first`, 'ERR_NOTE')
    throw new AgentError(`The note "${note.name}" could not be saved now`, 'ERR_NOTE')
  }

  // A new private note, its name as its heading. P2PMD makes it only when
  // it would be found again under that name.
  async function make (name, text) {
    const key = makeKey()
    const made = await onPage('create', key, await onPage('named', name, text), name)
    if (made !== true) throw new AgentError(`The note "${name}" could not be made. Its name needs letters or digits, and its text must fit a note`, 'ERR_NOTE')
    // If this is not kept, adding to the note later asks first, as for any.
    try {
      await madeNotes?.add(madeNoteHash(key))
    } catch {}
  }

  return {
    /** The names of the person's notes, each once, newest first. */
    async list () {
      const all = await onPage('list')
      const seen = new Set()
      const out = []
      for (const note of Array.isArray(all) ? all : []) {
        const name = typeof note?.name === 'string' ? note.name : ''
        const key = name.toLocaleLowerCase()
        if (!name || seen.has(key)) continue
        seen.add(key)
        out.push({ name, chars: Number.isFinite(note.chars) ? note.chars : 0 })
      }
      return out
    },

    /** { name, text } for the note a name means, or null. */
    async read (name, { signal } = {}) {
      const note = await find(name, signal)
      return note ? { name: note.name, text: note.text } : null
    },

    /**
     * Whether the one note of this name is one an agent made, by its key.
     * One the person made, or renamed to it, is not, nor is a name two
     * notes share.
     */
    async made (name) {
      if (!madeNotes) return false
      const found = await onPage('find', name)
      const list = Array.isArray(found) ? found : []
      if (list.length !== 1 || typeof list[0]?.key !== 'string') return false
      return (await madeNotes.has(madeNoteHash(list[0].key))) === true
    },

    /** Makes the note, or replaces all of its text. Its name stays its heading. */
    async write (name, text, { signal } = {}) {
      const note = await find(name, signal)
      if (!note) {
        return make(name, text)
      }
      const why = refusal(note)
      if (why) throw new AgentError(why, 'ERR_NOTE')
      await put(note, await onPage('named', note.name, text), signal)
    },

    /** Adds text on a new line at the end, and makes the note when there is none. */
    async append (name, text, { signal } = {}) {
      const note = await find(name, signal)
      if (!note) {
        return make(name, text)
      }
      const why = refusal(note)
      if (why) throw new AgentError(why, 'ERR_NOTE')
      const before = note.text
      await put(note, before && !before.endsWith('\n') ? `${before}\n${text}` : `${before}${text}`, signal)
    }
  }
}
