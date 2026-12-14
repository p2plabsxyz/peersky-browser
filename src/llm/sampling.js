// How a model's makers say to run it, for what a request leaves out. Qwen3.5
// and the Qwen3.x models after it loop without their presence penalty, the
// small ones most: Qwen3.5 0.8B, asked to explain in Marathi, wrote the same
// line until it was stopped. Their model cards give one set for answers with
// thinking and one for answers without. A value the request names always
// wins: AI Chat asks at 0.7, agents at 0.2, and a request at 0, as the web
// search's queries are, runs as it asks. Other models run as llama-server
// runs them. The phone app has the
// same table (backend/ai/sampling.mjs): keep the two alike.

const QWEN = {
  thinking: { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5 },
  answer: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5 }
}

// By the architecture in the model's header (qwen35, qwen35moe), or by its
// name when the header was not read.
const QWEN_ARCH = /^qwen35/i
const QWEN_NAME = /qwen3\.[5-9]/i

const WRAPPED = Symbol('peersky.modelSampling')

/** The model's own sampling, { thinking, answer }, or null for none. */
export function modelSampling (model) {
  const arch = typeof model?.arch === 'string' ? model.arch : ''
  const name = typeof model?.name === 'string' ? model.name : ''
  return QWEN_ARCH.test(arch) || QWEN_NAME.test(name) ? QWEN : null
}

/**
 * A chat or completion body with the model's sampling where it names none.
 * The body itself is never changed.
 */
export function withModelSampling (body, model) {
  const own = modelSampling(model)
  if (!own || !body || typeof body !== 'object') return body
  // Asked for at temperature 0, the likeliest words are wanted, as for the
  // web search's queries: the penalty only changes them. With it, Qwen3.5
  // 0.8B searched "Bundeskanzler aktuell ist Angela Merkel." for "Wer ist
  // der aktuelle Bundeskanzler von Deutschland?".
  if (body.temperature === 0) return body
  const set = body.chat_template_kwargs?.enable_thinking === true ? own.thinking : own.answer
  let out = body
  for (const [key, value] of Object.entries(set)) {
    if (typeof body[key] === 'number' && Number.isFinite(body[key])) continue
    if (out === body) out = { ...body }
    out[key] = value
  }
  return out
}

/**
 * Every run of the SDK's llama.cpp engine with its model's sampling, from
 * the engine's own model store, where the request names none: AI Chat's,
 * the local API's and the ones other devices ask this computer for. Put on
 * the engine's class before the mesh starts, so no run goes without it,
 * once only.
 */
export function useModelSampling (Engine) {
  const proto = Engine?.prototype
  const run = proto?.run
  if (typeof run !== 'function' || run[WRAPPED]) return
  function runWithSampling (modelId, request = {}, options) {
    const body = request?.body
    const filled = withModelSampling(body, this.store?.get?.(modelId))
    return run.call(this, modelId, filled === body ? request : { ...request, body: filled }, options)
  }
  runWithSampling[WRAPPED] = true
  proto.run = runWithSampling
}
