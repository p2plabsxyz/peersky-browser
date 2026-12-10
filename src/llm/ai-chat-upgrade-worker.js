import { workerData } from 'worker_threads'
import { promises as fs } from 'fs'
import path from 'path'

// The worker for ai-chat-upgrade.js: reads AI Chat's old localStorage keys,
// or deletes them and rewrites the folder's files, while the main thread
// waits. workerData: { dirs, mode: 'read' | 'purge', pattern (the old keys,
// OLD_KEY), shared, port }. Only Node's own modules are imported up front,
// so that it starts whatever happens, and always answers.
//
// How Chromium keeps localStorage in LevelDB: a key is "_" + the page's
// origin + "\x00" + the key's name, and a name or value starts with a byte
// that says how the rest is written: 1 for Latin-1, 0 for UTF-16.

const ORIGIN = Buffer.from('_peersky://p2p\x00', 'latin1')
const AFTER = Buffer.from('_peersky://p2p\x01', 'latin1')
// Every key LevelDB can hold sorts between these.
const FIRST = Buffer.alloc(1)
const LAST = Buffer.alloc(64, 0xff)

function text (bytes) {
  if (bytes[0] === 1) return bytes.subarray(1).toString('latin1')
  if (bytes[0] === 0 && bytes.length % 2 === 1) return bytes.subarray(1).toString('utf16le')
  return null
}

const oldKey = new RegExp(workerData.pattern)

async function oneFolder (ClassicLevel, dir, mode, found) {
  const db = new ClassicLevel(dir, { keyEncoding: 'buffer', valueEncoding: 'buffer', createIfMissing: false })
  await db.open()
  let deleted = 0
  try {
    const old = []
    for await (const [key, value] of db.iterator({ gte: ORIGIN, lt: AFTER })) {
      const name = text(key.subarray(ORIGIN.length))
      if (name && oldKey.test(name)) old.push([key, name, value])
    }
    if (mode === 'read') {
      for (const [, name, value] of old) {
        const read = text(value)
        if (read !== null && !(name in found)) found[name] = read
      }
    } else {
      if (old.length) await db.batch(old.map(([key]) => ({ type: 'del', key })))
      deleted = old.length
      // Every file is written anew without what was deleted or replaced,
      // and the old files and log are removed.
      await db.compactRange(FIRST, LAST)
    }
  } finally {
    await db.close()
  }
  if (mode === 'purge') {
    // As Chromium makes its own files there: for this user only.
    for (const name of await fs.readdir(dir).catch(() => [])) {
      await fs.chmod(path.join(dir, name), 0o600).catch(() => {})
    }
  }
  return deleted
}

async function run () {
  const { dirs, mode } = workerData
  const { ClassicLevel } = await import('classic-level')
  const found = {}
  let deleted = 0
  for (const dir of dirs) deleted += await oneFolder(ClassicLevel, dir, mode, found)
  return { ok: true, found: mode === 'read' ? found : undefined, deleted }
}

const { shared, port } = workerData
run()
  .catch((error) => ({ ok: false, error: error?.message || String(error) }))
  .then((reply) => {
    try { port.postMessage(reply) } catch {}
    port.close()
    Atomics.store(shared, 0, 1)
    Atomics.notify(shared, 0)
  })
