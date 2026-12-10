// Sends '@p2plabs/peer-llm/node' to the fake SDK beside this file. The same
// function serves Node's in-thread hooks and its older loader thread.
const FAKE_SDK = new URL('./node.mjs', import.meta.url).href

export function resolve (specifier, context, nextResolve) {
  if (specifier === '@p2plabs/peer-llm/node') return { url: FAKE_SDK, shortCircuit: true }
  return nextResolve(specifier, context)
}
