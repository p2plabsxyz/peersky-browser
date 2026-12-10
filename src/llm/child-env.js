// The environment of every program PeerSky starts for AI: the engine's
// worker, the voice worker, the picture program (sd-cli) and the tools that
// unpack one. Each gets this process's environment less what holds, or may
// hold, a secret (tokens, keys, cloud and code-hosting families, proxies,
// logins in addresses): the AI mesh's own rule, cleanEnv in
// @p2plabs/peer-llm/node, which its llama.cpp programs get too. A program
// that draws a picture or speaks has no use for an AWS key, and one that
// reads files a model or a peer sent is no place to leave one.
//
// The SDK is loaded when first needed, as elsewhere in the main process.

let clean = null

async function cleanEnv () {
  clean ||= (await import('@p2plabs/peer-llm/node')).cleanEnv
  if (typeof clean !== 'function') throw new Error('The AI mesh has no cleanEnv')
  return clean
}

/**
 * For a program that only computes: sd-cli, tar, unzip. Nothing named
 * ELECTRON_ either, nor NODE_OPTIONS: Electron's settings mean nothing to
 * them.
 * @param {object} [base]
 */
export async function engineEnv (base = process.env) {
  return (await cleanEnv())(base)
}

/**
 * For a worker forked from Electron's own program: the same, run as plain
 * Node (ELECTRON_RUN_AS_NODE), with the few names it truly needs let
 * through by `pass` (the engine's worker downloads models, so it keeps the
 * person's Hugging Face token and mirror).
 * @param {object} [base]
 * @param {{ pass?: string[] }} [options]
 */
export async function workerEnv (base = process.env, { pass = [] } = {}) {
  return { ...(await cleanEnv())(base, { pass }), ELECTRON_RUN_AS_NODE: '1' }
}

// What the engine's worker keeps: it fetches models from Hugging Face for
// the person (HF_TOKEN for gated ones, HF_ENDPOINT for a mirror), and hands
// PEER_LLM_PASS_ENV on to the SDK, which reads it for llama.cpp.
export const MESH_WORKER_PASS = Object.freeze(['HF_TOKEN', 'HF_ENDPOINT', 'PEER_LLM_PASS_ENV'])
