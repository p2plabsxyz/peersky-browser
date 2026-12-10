// A stand-in for 'sherpa-onnx-node' with the parts src/llm/voice/engine.js
// uses, for test/llm/voice.test.js. Speech is 10 ms of samples per letter
// at 44.1 kHz; a sentence with 'slow' takes 300 ms and asks to stop between
// pieces; a sentence with 'crash' fails. The voice detector hears speech in
// any window louder than 0.1.

const made = []

class GenerationConfig {
  constructor (opts = {}) { Object.assign(this, opts) }
}

class OfflineTts {
  static async createAsync (config) {
    const tts = new OfflineTts()
    tts.config = config
    tts.calls = []
    made.push(tts)
    return tts
  }

  async generateAsync (request) {
    this.calls.push(request)
    if (request.enableExternalBuffer !== false) throw new Error('External buffers are not allowed')
    if (/crash/.test(request.text)) throw new Error('the engine broke')
    const rate = 44100
    const letters = request.generationConfig.phonemeCodepoints ? request.generationConfig.phonemeCodepoints[0].length : request.text.length
    if (/slow/.test(request.text)) {
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (request.onProgress && request.onProgress({ samples: new Float32Array(10), progress: i / 3 }) === 0) {
          return { samples: new Float32Array(10), sampleRate: rate }
        }
      }
    }
    const samples = new Float32Array(Math.round(letters * rate / 100)).fill(0.5)
    return { samples, sampleRate: rate }
  }
}

class Vad {
  constructor (config, seconds) {
    Vad.last = this
    this.config = config
    this.windows = []
    this.speaking = false
    this.start = 0
    this.at = 0
    this.done = []
    this.quiet = 0
  }

  acceptWaveform (window) {
    if (window.length !== this.config.sileroVad.windowSize) throw new Error('wrong window')
    this.windows.push(window.length)
    const loud = window.some((s) => Math.abs(s) > 0.1)
    if (loud && !this.speaking) {
      this.speaking = true
      this.start = this.at
      this.quiet = 0
    } else if (!loud && this.speaking && ++this.quiet >= 3) {
      this.speaking = false
      this.done.push({ start: this.start, samples: new Float32Array(this.at - this.start) })
    }
    if (loud) this.quiet = 0
    this.at += window.length
  }

  isDetected () { return this.speaking }
  isEmpty () { return this.done.length === 0 }
  front (external) {
    if (external !== false) throw new Error('External buffers are not allowed')
    return this.done[0]
  }

  pop () { this.done.shift() }
  flush () {
    if (this.speaking) this.done.push({ start: this.start, samples: new Float32Array(this.at - this.start) })
    this.speaking = false
  }
}

module.exports = { OfflineTts, GenerationConfig, Vad, made }
