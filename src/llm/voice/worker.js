// The voice engines run here, in a process of their own (forked by
// src/llm/voice/index.js), so a crash in native code takes down this
// process, not the browser, and the heavy work never holds up the main
// process. When the browser goes away the IPC channel closes and this
// process exits.

import { createRequire } from 'module'
import os from 'os'
import { createVoiceEngine } from './engine.js'

const require = createRequire(import.meta.url)
const CALLS = new Set(['transcribe', 'vadOpen', 'vadFeed', 'vadClose', 'unload', 'status'])
// Sentences made ahead of what the page has taken.
const AHEAD = 2

let engine = null
const streams = new Map()

function send (message) {
  if (process.connected) process.send(message)
}

function log (level, message) {
  send({ type: 'log', level, message: String(message).slice(0, 2000) })
}

function errorOf (err) {
  return { message: err?.message || String(err), code: err?.code || 'ERR_VOICE' }
}

async function onCall ({ id, method, args }) {
  try {
    if (!CALLS.has(method)) throw new Error('Unknown call')
    const value = await engine[method](...(args || []))
    send({ type: 'result', id, value })
  } catch (err) {
    send({ type: 'result', id, error: errorOf(err) })
  }
}

async function onSpeak ({ id, args }) {
  const stream = { credit: AHEAD, stopped: false, wake: null }
  streams.set(id, stream)
  try {
    for await (const chunk of engine.speak({ ...args, stopped: () => stream.stopped })) {
      send({ type: 'chunk', id, value: chunk })
      stream.credit--
      while (stream.credit <= 0 && !stream.stopped) await new Promise((resolve) => { stream.wake = resolve })
      if (stream.stopped) break
    }
    send({ type: 'end', id })
  } catch (err) {
    send({ type: 'fail', id, error: errorOf(err) })
  } finally {
    streams.delete(id)
  }
}

function poke (id, change) {
  const stream = streams.get(id)
  if (!stream) return
  change(stream)
  const wake = stream.wake
  stream.wake = null
  wake?.()
}

process.on('message', (msg) => {
  switch (msg?.type) {
    case 'start': {
      const cores = os.availableParallelism?.() || os.cpus().length || 4
      engine = createVoiceEngine({
        dir: msg.config.dir,
        threads: Math.max(1, Math.min(4, cores - 1)),
        idleMs: msg.config.idleMs,
        loadSherpa: () => require('sherpa-onnx-node'),
        loadWhisper: () => require('@fugood/whisper.node'),
        log
      })
      send({ type: 'ready' })
      return
    }
    case 'call':
      return onCall(msg)
    case 'speak':
      return onSpeak(msg)
    case 'pull':
      return poke(msg.id, (s) => { s.credit++ })
    case 'cancel':
      return poke(msg.id, (s) => { s.stopped = true })
    case 'stop':
      for (const id of streams.keys()) poke(id, (s) => { s.stopped = true })
      Promise.resolve(engine?.unload()).finally(() => process.exit(0))
  }
})

process.on('disconnect', () => process.exit(0))
