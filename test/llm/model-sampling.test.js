import { expect } from 'chai'
import fs from 'fs'
import { LlamaEngine } from '@p2plabs/peer-llm/node'
import { modelSampling, useModelSampling, withModelSampling } from '../../src/llm/sampling.js'

// Qwen3.5 0.8B, asked to explain in Marathi, wrote the same line until it
// was stopped: llama-server ran it without the presence penalty its model
// card gives. Each run on this computer now has its model's sampling where
// the request names none (src/llm/sampling.js).

const QWEN = { id: 'a'.repeat(64), name: 'Qwen3.5-0.8B-Q8_0', arch: 'qwen35' }
const KEYS = ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty']
const sampling = (body) => Object.fromEntries(KEYS.filter((key) => key in body).map((key) => [key, body[key]]))
const chat = (extra = {}) => ({ messages: [{ role: 'user', content: 'Explain in Marathi' }], ...extra })

describe('AI mesh: a model run as its makers say', function () {
  it('runs Qwen3.5 and later Qwen3.x with their model card\'s sampling, with and without thinking', function () {
    expect(sampling(withModelSampling(chat({ temperature: 0.7, chat_template_kwargs: { enable_thinking: false } }), QWEN)))
      .to.deep.equal({ temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5 })
    expect(sampling(withModelSampling(chat({ chat_template_kwargs: { enable_thinking: true } }), QWEN)))
      .to.deep.equal({ temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5 })
    // Known by the architecture in its header, or by its name.
    for (const model of [{ arch: 'qwen35moe', name: 'model' }, { name: 'Qwen3.6-35B-A3B-Q4_K_M' }, { name: 'Qwen3.8 27B', arch: '' }]) {
      expect(modelSampling(model), JSON.stringify(model)).to.not.equal(null)
    }
  })

  it('keeps what a request names, leaves other models alone and never changes the body it was given', function () {
    // Agents at 0.2.
    const agent = chat({ temperature: 0.2, top_k: 40, presence_penalty: 0 })
    expect(sampling(withModelSampling(agent, QWEN))).to.deep.equal({ temperature: 0.2, top_p: 0.8, top_k: 40, min_p: 0, presence_penalty: 0 })
    expect(agent).to.not.have.property('top_p')
    // At 0, as the web search's queries are, the likeliest words are wanted:
    // nothing is put in.
    const search = chat({ temperature: 0, max_tokens: 64 })
    expect(withModelSampling(search, QWEN)).to.equal(search)
    for (const model of [{ name: 'Qwen3-1.7B-Q4_K_M', arch: 'qwen3' }, { name: 'gemma-3-12b', arch: 'gemma3' }, null, undefined]) {
      const body = chat({ temperature: 0.7 })
      expect(withModelSampling(body, model)).to.equal(body)
    }
    expect(withModelSampling(undefined, QWEN)).to.equal(undefined)
  })

  it('goes into every run of the SDK\'s llama.cpp engine, from its own model store, once only', async function () {
    const original = LlamaEngine.prototype.run
    try {
      useModelSampling(LlamaEngine)
      const wrapped = LlamaEngine.prototype.run
      useModelSampling(LlamaEngine)
      expect(LlamaEngine.prototype.run).to.equal(wrapped)
      // An engine as the SDK makes it, short of llama-server: what reaches
      // the step that sends the request is kept.
      const engine = Object.create(LlamaEngine.prototype)
      const asked = []
      engine.store = { get: (id) => (id === QWEN.id ? QWEN : null) }
      engine._run = async function * (modelId, request) {
        asked.push({ modelId, request })
        return { done: true, finish_reason: 'stop' }
      }
      for (const id of [QWEN.id, 'b'.repeat(64)]) {
        const run = engine.run(id, { kind: 'chat', body: chat({ temperature: 0.7, max_tokens: 2048 }) }, {})
        for (let step = await run.next(); !step.done; step = await run.next());
      }
      expect(asked[0].request.kind).to.equal('chat')
      expect(sampling(asked[0].request.body)).to.deep.equal({ temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5 })
      expect(asked[0].request.body.max_tokens).to.equal(2048)
      expect(sampling(asked[1].request.body)).to.deep.equal({ temperature: 0.7 })
    } finally {
      LlamaEngine.prototype.run = original
    }
  })

  it('is put on the engine before the mesh starts, so no run goes without it', function () {
    const worker = fs.readFileSync(new URL('../../src/llm/mesh-worker.js', import.meta.url), 'utf8')
    const start = worker.slice(worker.indexOf('async function start ('))
    expect(start.indexOf('useModelSampling(peerLlmNode.LlamaEngine)')).to.be.above(-1)
    expect(start.indexOf('useModelSampling(peerLlmNode.LlamaEngine)')).to.be.below(start.indexOf('await createNodeMesh('))
  })

  it('lets the mesh start with an SDK that has no such engine', function () {
    // A name the SDK does not export, imported by name, stops the worker
    // from loading at all; looked up on the module, it is only undefined.
    const worker = fs.readFileSync(new URL('../../src/llm/mesh-worker.js', import.meta.url), 'utf8')
    expect(worker).to.not.match(/import\s*\{[^}]*\bLlamaEngine\b[^}]*\}\s*from/)
    expect(worker).to.match(/import \* as peerLlmNode from '@p2plabs\/peer-llm\/node'/)
    for (const engine of [undefined, null, {}, class {}, { prototype: { run: 'not a function' } }]) {
      expect(() => useModelSampling(engine)).to.not.throw()
    }
  })
})
