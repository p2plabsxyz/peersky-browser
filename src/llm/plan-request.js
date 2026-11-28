// What a plan is asked with. Automatic picks a model by the question, so a
// plan made to say which model will answer needs the question too: the
// chat's messages, bounded, with pictures left out (that there are some is
// all a plan needs). Used on both sides of the worker: src/llm/mesh.js
// sends it, src/llm/mesh-worker.js checks it again.

export const MAX_PLAN_MESSAGES = 256
export const MAX_PLAN_TEXT = 64 * 1024
const MAX_PARTS = 64
const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool'])
const PICTURES = new Set(['image_url', 'image', 'input_image'])

function partsOf (content) {
  if (typeof content === 'string') return content.slice(0, MAX_PLAN_TEXT)
  if (!Array.isArray(content)) return ''
  const out = []
  let room = MAX_PLAN_TEXT
  for (const part of content.slice(0, MAX_PARTS)) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string') {
      const text = part.text.slice(0, room)
      room -= text.length
      out.push({ type: 'text', text })
    } else if (PICTURES.has(part.type)) {
      // The picture itself stays where it is.
      out.push({ type: 'image_url', image_url: { url: '' } })
    }
  }
  return out
}

/**
 * A chat's messages as a plan takes them, or undefined when there are none:
 * the newest MAX_PLAN_MESSAGES, each a role and its text.
 * @param {unknown} messages
 * @returns {Array<{ role: string, content: string | Array<object> }> | undefined}
 */
export function planMessages (messages) {
  if (!Array.isArray(messages) || messages.length === 0) return undefined
  const out = []
  for (const m of messages.slice(-MAX_PLAN_MESSAGES)) {
    if (!m || typeof m !== 'object' || !ROLES.has(m.role)) continue
    out.push({ role: m.role, content: partsOf(m.content) })
  }
  return out.length ? out : undefined
}

/**
 * A plan request as the worker runs it: the model asked for, the messages
 * when given, and public: false for a question that stays on the person's
 * own devices. Anything else is dropped: a plan can be kept from the public
 * mesh here, never sent to it.
 * @param {unknown} spec
 */
export function planRequest (spec) {
  const out = {}
  if (spec && typeof spec === 'object') {
    if (typeof spec.model === 'string' && spec.model && spec.model.length <= 200) out.model = spec.model
    const messages = planMessages(spec.messages)
    if (messages) out.messages = messages
    if (spec.public === false) out.public = false
  }
  return out
}
