// node --import <this file> src/llm/voice/worker.js runs the real worker on
// the fake engines beside this file (test/llm/voice.test.js), whether or not
// the native packages are installed.
import module from 'node:module'

const FAKES = {
  'sherpa-onnx-node': new URL('./sherpa.cjs', import.meta.url).href,
  '@fugood/whisper.node': new URL('./whisper.cjs', import.meta.url).href
}

module.registerHooks({
  resolve (specifier, context, nextResolve) {
    if (Object.hasOwn(FAKES, specifier)) return { url: FAKES[specifier], format: 'commonjs', shortCircuit: true }
    return nextResolve(specifier, context)
  }
})
