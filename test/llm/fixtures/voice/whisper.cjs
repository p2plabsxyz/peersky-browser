// A stand-in for '@fugood/whisper.node' with the parts src/llm/voice/engine.js
// uses, for test/llm/voice.test.js. It hears how many samples it was given,
// takes 50 ms, and says [BLANK_AUDIO] for silence.

const made = []

async function initWhisper (options) {
  const ctx = {
    options,
    calls: [],
    released: false,
    transcribeData (buffer, opts) {
      if (!(buffer instanceof ArrayBuffer)) throw new Error('expects an ArrayBuffer')
      ctx.calls.push({ bytes: buffer.byteLength, opts })
      const samples = new Int16Array(buffer)
      const silent = samples.every((s) => s === 0)
      const promise = new Promise((resolve) => setTimeout(() => resolve({
        result: silent ? ' [BLANK_AUDIO]' : ` heard ${samples.length} samples`,
        language: opts.language === 'auto' ? 'en' : opts.language
      }), 50))
      return { stop: async () => {}, promise }
    },
    async release () { ctx.released = true }
  }
  made.push(ctx)
  return ctx
}

module.exports = { initWhisper, made }
