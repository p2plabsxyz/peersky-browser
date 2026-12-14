// Voice mode (src/pages/p2p/ai-chat/voice-mode.js) run as it runs in AI Chat,
// with a small stand-in page, microphone, player and PeerSky voice calls, so
// a test can talk to it and see what it shows and asks.

import { createVoiceMode } from '../../../src/pages/p2p/ai-chat/voice-mode.js'
import { RATE } from '../../../src/pages/p2p/ai-chat/voice.js'

class FakeClassList {
  constructor (el) { this.el = el }
  get set () { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)) }
  add (...names) { const s = this.set; for (const n of names) s.add(n); this.el.className = [...s].join(' ') }
  remove (...names) { const s = this.set; for (const n of names) s.delete(n); this.el.className = [...s].join(' ') }
  toggle (name, on) { const has = this.set.has(name); const want = on === undefined ? !has : !!on; if (want) this.add(name); else this.remove(name); return want }
  contains (name) { return this.set.has(name) }
}

export class FakeNode {
  constructor (tag, doc) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = doc
    this.children = []
    this.parent = null
    this.className = ''
    this.dataset = {}
    this.attributes = {}
    this.listeners = {}
    this.hidden = false
    this.disabled = false
    this._text = ''
    const props = {}
    this.style = { setProperty: (k, v) => { props[k] = String(v) }, getPropertyValue: (k) => props[k] || '' }
    this.classList = new FakeClassList(this)
  }

  get textContent () { return this.tagName === '#TEXT' ? this._text : this._text + this.children.map((c) => c.textContent).join('') }
  set textContent (v) { this._text = String(v ?? ''); for (const c of this.children) c.parent = null; this.children = [] }
  get innerText () { return this.textContent }
  setAttribute (k, v) { this.attributes[k] = String(v) }
  removeAttribute (k) { delete this.attributes[k]; if (k in this) delete this[k] }
  getAttribute (k) { return k in this.attributes ? this.attributes[k] : null }
  appendChild (c) { if (c.tagName === '#FRAGMENT') { for (const k of [...c.children]) this.appendChild(k); return c } c.parent?.removeChild(c); c.parent = this; this.children.push(c); return c }
  append (...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n) }
  replaceChildren (...nodes) { this.textContent = ''; this.append(...nodes) }
  removeChild (c) { this.children = this.children.filter((x) => x !== c); c.parent = null; return c }
  remove () { this.parent?.removeChild(this) }
  addEventListener (type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener (type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn) }
  click () { for (const fn of this.listeners.click || []) fn({ type: 'click', target: this, preventDefault () {} }) }
  focus () {}
  matches (sel) {
    if (sel.startsWith('.')) return sel.slice(1).split('.').every((c) => this.classList.contains(c))
    return this.tagName === sel.toUpperCase()
  }

  querySelectorAll (sel) {
    const out = []
    const walk = (n) => { for (const c of n.children) { if (sel.split(',').some((s) => c.matches(s.trim().split(' ').pop()))) out.push(c); walk(c) } }
    walk(this)
    return out
  }

  querySelector (sel) { return this.querySelectorAll(sel)[0] || null }
}

export function fakeDocument () {
  const doc = {
    listeners: {},
    createElement: (tag) => new FakeNode(tag, doc),
    createTextNode: (text) => { const n = new FakeNode('#text', doc); n._text = String(text); return n },
    createDocumentFragment: () => new FakeNode('#fragment', doc),
    addEventListener (type, fn) { (doc.listeners[type] ||= []).push(fn) },
    removeEventListener (type, fn) { doc.listeners[type] = (doc.listeners[type] || []).filter((f) => f !== fn) }
  }
  return doc
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
export async function settle (times = 6) { for (let i = 0; i < times; i++) await tick() }

/**
 * A voice mode with stand-ins. `vad` answers each quarter second fed to
 * voice detection; `stt(pcm, language)` what speech to text writes down
 * (a promise is fine, to hold it). Returns the parts to drive and read.
 */
export function voiceModeHarness ({ stt = () => ({ text: '' }), add = null } = {}) {
  const doc = fakeDocument()
  globalThis.document = doc
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  const root = doc.createElement('section')
  const h = {
    doc,
    root,
    vad: [],
    transcribed: [],
    asked: [],
    added: [],
    stopped: 0,
    said: [],
    speaking: [],
    langs: [],
    pieces: new Map(),
    tap: null,
    mic: null,
    player: null
  }
  const voice = {
    status: async () => ({ available: true, packs: [{ kind: 'stt', installed: true }, { kind: 'tts', installed: true }] }),
    transcribe: async ({ pcm, language }) => {
      const samples = new Int16Array(pcm)
      // The warm-up on half a second of silence is not a question.
      if (samples.every((x) => x === 0) && samples.length === RATE / 2) return { text: '' }
      h.transcribed.push({ samples: samples.length, language })
      return stt(samples, language)
    },
    listenStart: async () => ({ id: 1 }),
    listenFeed: async () => h.vad.shift() || { speaking: false, segments: [] },
    listenStop: async () => ({}),
    // Each sentence is one piece of sound.
    speak: async ({ text, lang }) => { h.speaking.push(text); h.langs.push(lang); h.pieces.set(h.speaking.length, 1); return { id: h.speaking.length } },
    speakNext: async (id) => {
      const left = h.pieces.get(id) || 0
      h.pieces.set(id, left - 1)
      return left > 0 ? { done: false, value: { pcm: new Int16Array(10), sampleRate: 24000 } } : { done: true }
    },
    speakStop: async (id) => { h.pieces.delete(id) }
  }
  class Mic {
    constructor ({ onChunk, onLevel }) { this.onChunk = onChunk; this.onLevel = onLevel; h.mic = this }
    async start () {}
    stop () { this.stopped = true }
    // A quarter second of sound (or `samples` of it).
    talk (samples = RATE / 4) { this.onChunk(new Int16Array(samples).fill(1000)) }
  }
  class Player {
    constructor ({ onLevel, onIdle }) { this.onIdle = onIdle; this.queue = []; this.level = 0; h.player = this }
    get playing () { return this.queue.length > 0 }
    enqueue (pcm) { this.queue.push(pcm) }
    stop () { this.queue = [] }
    close () { this.queue = [] }
    finish () { this.queue = []; this.onIdle() }
  }
  h.mode = createVoiceMode({
    root,
    voice: () => voice,
    send: async (text) => { h.asked.push(text) },
    stopAnswer: () => { h.stopped++ },
    whenIdle: async () => {},
    setTap: (tap) => { h.tap = tap },
    say: (text) => { h.said.push(text) },
    ...(add ? { add: async (words) => { h.added.push(words); return add(words) } } : {}),
    Mic,
    Player
  })
  h.voice = voice
  h.view = () => root.querySelector('.voice-mode')
  h.heard = () => root.querySelector('.vm-heard')
  h.answer = () => root.querySelector('.vm-said')
  h.state = () => h.mode.state
  // A quarter second of talking (or silence), heard by voice detection as `result`.
  h.feed = async (result = { speaking: true, segments: [] }) => {
    h.vad.push(result)
    h.mic.talk()
    await settle()
  }
  return h
}
