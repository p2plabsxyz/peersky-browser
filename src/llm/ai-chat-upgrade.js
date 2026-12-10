import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Worker, MessageChannel, receiveMessageOnPort } from 'worker_threads'

// Before this version AI Chat kept its chats in its page's localStorage, which
// Chromium keeps as plain files in the profile's Local Storage folder (LevelDB),
// shared by every page. They move to AI Chat's own store, locked with the
// system's safe storage (chat-store.js):
//
// 1. At the first start of this version, before the app is ready, the old
//    keys are read. Once the app is ready, and before any page opens, they go
//    into the store.
// 2. At the next start, before the app is ready, the keys are deleted and the
//    folder's files are rewritten. LevelDB keeps a deleted value in its files
//    until it rewrites them, so deleting the keys alone would leave every
//    chat on the disk.
//
// Chromium opens that folder for the first page and holds it until it quits,
// and so both steps run before the app is ready: in a worker, with this
// thread waiting for it, so nothing else starts meanwhile. Safe storage is
// not there before the app is ready on every system, so the copy into the
// store waits for it, and the old keys stay until that copy is on disk.
//
// The step done is kept in <userData>/ai-chat-upgrade.json ("purge" between
// the two starts, then "done"). Reset P2P Data and Clear memory leave it, so
// chats deleted between the two starts never come back from the old keys.

export const UPGRADE_FILE = 'ai-chat-upgrade.json'

// AI Chat's old keys: its chats (ai-chat-msgs-v1-<chat id>, and the one
// before chats had ids), the chat shown last, pins, names and drafts. The
// rest of AI Chat's keys (the welcome seen, the model picked, web search on)
// hold nothing said in a chat and stay.
export const OLD_KEY = /^ai-chat-(?:msgs-v1(?:-[a-z0-9-]{1,64})?|sid|pinned|titles|draft(?:-[a-z0-9-]{1,64})?)$/

// How long the worker may take before this thread goes on without it. A
// profile's Local Storage is a few megabytes at most: it takes well under a
// second.
const WAIT_MS = 30_000

const WORKER_PATH = fileURLToPath(new URL('./ai-chat-upgrade-worker.js', import.meta.url))

/** The Local Storage folders PeerSky's pages can use: the default session's and persist:peersky's. */
export function localStorageDirs (userData) {
  return [
    path.join(userData, 'Local Storage', 'leveldb'),
    path.join(userData, 'Partitions', 'peersky', 'Local Storage', 'leveldb')
  ]
}

export function readStep (userData) {
  try {
    const step = JSON.parse(readFileSync(path.join(userData, UPGRADE_FILE), 'utf8'))?.step
    return step === 'purge' || step === 'done' ? step : null
  } catch {
    return null
  }
}

export function writeStep (userData, step) {
  const file = path.join(userData, UPGRADE_FILE)
  const temporary = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ step }) + '\n', { mode: 0o600 })
    renameSync(temporary, file)
  } catch {
    rmSync(temporary, { force: true })
  }
}

// Runs the worker and waits for it here, blocking this thread.
export function runWorkerSync (workerData, { workerPath = WORKER_PATH, waitMs = WAIT_MS } = {}) {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  const { port1, port2 } = new MessageChannel()
  let worker
  try {
    worker = new Worker(workerPath, { workerData: { pattern: OLD_KEY.source, ...workerData, shared, port: port2 }, transferList: [port2] })
  } catch (error) {
    port1.close()
    return { ok: false, error: error.message }
  }
  // A worker that fails is reported by what it does not answer, never by
  // an error that would stop PeerSky.
  worker.on('error', () => {})
  const waited = Atomics.wait(shared, 0, 0, waitMs)
  const reply = receiveMessageOnPort(port1)?.message
  port1.close()
  worker.unref()
  if (!reply) return { ok: false, error: waited === 'timed-out' ? 'took too long' : 'no answer' }
  return reply
}

/**
 * Step 1 or 2 above, before the app is ready. Returns the old keys read in
 * step 1 ({ key: value }), for importOldChats once the app is ready, or null.
 */
export function upgradeBeforeReady (userData, { run = runWorkerSync, log = () => {} } = {}) {
  const step = readStep(userData)
  if (step === 'done') return null
  const dirs = localStorageDirs(userData).filter((dir) => existsSync(path.join(dir, 'CURRENT')))
  if (!dirs.length) {
    // A new profile: nothing was ever kept the old way.
    writeStep(userData, 'done')
    return null
  }
  const result = run({ dirs, mode: step === 'purge' ? 'purge' : 'read' })
  if (!result?.ok) {
    log(`AI Chat's old chats were not ${step === 'purge' ? 'wiped' : 'read'} this time: ${result?.error || 'unknown'}`)
    return null
  }
  if (step === 'purge') {
    log(`AI Chat's old chats were wiped from the page storage (${result.deleted} keys)`)
    writeStep(userData, 'done')
    return null
  }
  return result.found || {}
}

function parse (text, fallback) {
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/** The old keys as the store takes them (chat-store.js importOld). */
export function oldChats (found = {}) {
  const old = { current: null, chats: {}, titles: {}, pinned: [], drafts: {} }
  const current = typeof found['ai-chat-sid'] === 'string' ? found['ai-chat-sid'] : null
  old.current = current
  for (const [name, value] of Object.entries(found)) {
    if (typeof value !== 'string') continue
    let m
    if ((m = /^ai-chat-msgs-v1-(.+)$/.exec(name))) {
      const messages = parse(value, null)
      if (Array.isArray(messages)) old.chats[m[1]] = messages
    } else if ((m = /^ai-chat-draft-(.+)$/.exec(name))) {
      old.drafts[m[1]] = value
    }
  }
  // The chat kept before chats had their own key was the one shown last.
  if (current && !old.chats[current] && typeof found['ai-chat-msgs-v1'] === 'string') {
    const messages = parse(found['ai-chat-msgs-v1'], null)
    if (Array.isArray(messages)) old.chats[current] = messages
  }
  // The draft kept before drafts were per chat was the chat shown last's.
  if (current && !old.drafts[current] && typeof found['ai-chat-draft'] === 'string') old.drafts[current] = found['ai-chat-draft']
  const titles = parse(found['ai-chat-titles'], {})
  if (titles && typeof titles === 'object' && !Array.isArray(titles)) old.titles = titles
  const pinned = parse(found['ai-chat-pinned'], [])
  if (Array.isArray(pinned)) old.pinned = pinned
  return old
}

/**
 * Once the app is ready: the old keys read before it go into the store, and
 * the next start wipes them. Wiped even when there were none, since a chat
 * deleted earlier left its words in those files all the same.
 */
export async function importOldChats (userData, found, store, { log = () => {} } = {}) {
  if (!found) return 0
  const count = await store.importOld(oldChats(found))
  writeStep(userData, 'purge')
  if (count) log(`AI Chat's chats moved to its own store: ${count}`)
  return count
}
