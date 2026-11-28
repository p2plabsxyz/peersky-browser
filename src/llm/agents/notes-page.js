// P2PMD's hidden notes page, for AI Chat's agents: P2PMD keeps its notes in
// its own page's storage, so its own page reads and writes them
// (src/pages/p2p/p2pmd/notes-transfer-page.js window.p2pmdNotes.agent), as
// it does for Link Device (src/backup/p2pmd-notes.js). The page is loaded
// out of sight in the session P2PMD's tabs use, kept for a moment between
// an agent's calls, and closed when it has been idle.
//
// The page lives in a view no window shows. Electron frees such a view,
// and the page with it, at the next garbage collection unless something
// holds the view itself, and a call on its way to a page freed that way is
// never answered. So the view is held here for as long as the page is, a
// call hears at once when its page goes away, and it is then made again,
// once, on a new page.

import electron from 'electron'
import { getBrowserSession } from '../../session.js'

const NOTES_PAGE = 'peersky://p2p/p2pmd/notes-transfer.html'
const CALL_TIMEOUT_MS = 45000
const IDLE_MS = 15000
const METHODS = new Set(['list', 'find', 'read', 'named', 'create', 'write'])
const READS = new Set(['list', 'find', 'read', 'named'])
// The page went away by itself, under a call or between two.
const GONE = 'ERR_NOTES_PAGE_GONE'
// PeerSky closed it: it quits, or AI went off.
const CLOSED = 'ERR_NOTES_PAGE_CLOSED'

// The page in use: { view, contents, ready, gone, lose, shut }.
let page = null
let idle = null
// Calls on their way: the page is not closed for being idle under one.
let using = 0

function withTimeout (promise, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), CALL_TIMEOUT_MS)
    })
  ]).finally(() => clearTimeout(timer))
}

// Starts a page. It is given back at once, loading: a call that arrives
// meanwhile waits for `ready` and shares it.
function open () {
  const { WebContentsView } = electron
  const view = new WebContentsView({
    webPreferences: { session: getBrowserSession(), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  const contents = view.webContents
  // `view` stays in the entry, and the entry in `page`: see the top.
  const entry = { view, contents, shut: false }
  entry.gone = new Promise((resolve, reject) => {
    entry.lose = () => reject(Object.assign(new Error('P2PMD notes page closed'), { code: entry.shut ? CLOSED : GONE }))
  })
  entry.gone.catch(() => {})
  contents.once('destroyed', entry.lose)
  contents.on('render-process-gone', entry.lose)
  entry.ready = (async () => {
    await withTimeout(Promise.race([contents.loadURL(NOTES_PAGE), entry.gone]), 'P2PMD notes page did not load')
    const ready = await withTimeout(Promise.race([contents.executeJavaScript(`(async () => {
      for (let i = 0; i < 50 && !window.p2pmdNotes; i++) await new Promise((resolve) => setTimeout(resolve, 100))
      return typeof window.p2pmdNotes?.agent?.list === 'function'
    })()`), entry.gone]), 'P2PMD notes page did not answer')
    if (!ready) throw new Error('This P2PMD does not work with agents yet')
  })()
  entry.ready.catch(() => {})
  return entry
}

// Closes this page. Calls on their way to it hear so now, not when their
// time runs out. Another page opened since is left alone.
function drop (entry, onPurpose = false) {
  if (!entry) return
  if (page === entry) {
    page = null
    clearTimeout(idle)
    idle = null
  }
  if (onPurpose) entry.shut = true
  entry.lose()
  try { if (!entry.contents.isDestroyed()) entry.contents.close() } catch {}
}

async function once (entry, method, args) {
  await entry.ready
  if (entry.contents.isDestroyed()) throw Object.assign(new Error('P2PMD notes page closed'), { code: entry.shut ? CLOSED : GONE })
  const call = `window.p2pmdNotes.agent.${method}(...${JSON.stringify(args)})`
  return withTimeout(Promise.race([entry.contents.executeJavaScript(`(async () => ${call})()`), entry.gone]), 'P2PMD notes page did not answer')
}

/**
 * Runs one of P2PMD's note functions for agents and gives its answer. The
 * arguments go as JSON, never as code.
 * @param {string} method One of list, find, read, named, create, write.
 */
export async function onAgentNotesPage (method, ...args) {
  if (!METHODS.has(method)) throw new Error('Unknown notes call')
  using++
  clearTimeout(idle)
  idle = null
  try {
    for (let attempt = 0; ; attempt++) {
      // The page there is, loading or loaded, or a new one.
      const entry = page || (page = open())
      try {
        const answer = await once(entry, method, args)
        // A new note asked for twice: the page that went away may have
        // made it before it went, and the same key is then taken.
        if (method === 'create' && attempt > 0 && answer !== true) {
          const made = await once(entry, 'read', [args[0]])
          return made?.text === args[1]
        }
        return answer
      } catch (error) {
        drop(entry)
        // Made again once, on a new page: a read whatever went wrong, and
        // a write when its page went away, before it or under it. The
        // page's write puts the whole text of one note, so the same write
        // twice leaves what one leaves. A write that ran out of time or
        // that the page refused is not sent again, and nothing is after
        // PeerSky closed the page itself.
        if (attempt > 0 || error?.code === CLOSED || !(READS.has(method) || error?.code === GONE)) throw error
      }
    }
  } finally {
    using--
    // Closed once nothing has used it for a while.
    clearTimeout(idle)
    idle = null
    if (page && using === 0) {
      idle = setTimeout(() => drop(page), IDLE_MS)
      idle.unref?.()
    }
  }
}

/** Closes the page now: PeerSky quits, or AI went off. */
export function closeAgentNotesPage () {
  drop(page, true)
}
