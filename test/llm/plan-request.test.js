import { expect } from 'chai'
import fs from 'fs'
import { MAX_PLAN_MESSAGES, MAX_PLAN_TEXT, planMessages, planRequest } from '../../src/llm/plan-request.js'

describe('AI mesh: a plan asked with a chat\'s messages', function () {
  it('takes each message\'s role and text, and leaves pictures where they are', function () {
    const picture = 'data:image/png;base64,' + 'A'.repeat(5000)
    const out = planMessages([
      { role: 'system', content: 'You are PeerSky.' },
      { role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: picture } }], extra: 'x' },
      { role: 'assistant', content: 'A cat.', reasoning_content: 'hidden' }
    ])
    expect(out).to.deep.equal([
      { role: 'system', content: 'You are PeerSky.' },
      { role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: '' } }] },
      { role: 'assistant', content: 'A cat.' }
    ])
    expect(JSON.stringify(out)).to.not.include('AAAA')
  })

  it('is bounded: the newest messages, each text cut, nothing that is not a message', function () {
    const many = Array.from({ length: MAX_PLAN_MESSAGES + 40 }, (_, i) => ({ role: 'user', content: 'q' + i }))
    const out = planMessages(many)
    expect(out).to.have.length(MAX_PLAN_MESSAGES)
    expect(out.at(-1).content).to.equal('q' + (MAX_PLAN_MESSAGES + 39))
    expect(planMessages([{ role: 'user', content: 'x'.repeat(MAX_PLAN_TEXT + 500) }])[0].content).to.have.length(MAX_PLAN_TEXT)
    const parts = planMessages([{ role: 'user', content: Array.from({ length: 200 }, () => ({ type: 'text', text: 'y'.repeat(4000) })) }])[0].content
    expect(parts.reduce((n, p) => n + p.text.length, 0)).to.be.at.most(MAX_PLAN_TEXT)
    expect(parts.length).to.be.at.most(64)
    expect(planMessages([null, 'text', { role: 'robot', content: 'x' }, { content: 'no role' }, { role: 'user', content: { not: 'text' } }])).to.deep.equal([{ role: 'user', content: '' }])
    for (const none of [undefined, null, 'messages', {}, [], [null]]) expect(planMessages(none)).to.equal(undefined)
  })

  it('the worker runs only a model and messages, whatever it is sent', function () {
    expect(planRequest({ model: 'auto', messages: [{ role: 'user', content: 'hi' }], contextLength: 1e9, public: true, mode: 'pipeline' }))
      .to.deep.equal({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] })
    // A plan can be kept from the public mesh, never sent to it.
    expect(planRequest({ model: 'auto', public: false })).to.deep.equal({ model: 'auto', public: false })
    for (const open of [true, 'false', 0, null]) expect(planRequest({ model: 'auto', public: open })).to.deep.equal({ model: 'auto' })
    expect(planRequest({ model: 'x'.repeat(201) })).to.deep.equal({})
    expect(planRequest({ model: 7, messages: 'hi' })).to.deep.equal({})
    for (const none of [undefined, null, 'auto', 5, []]) expect(planRequest(none)).to.deep.equal({})
  })

  it('goes from PeerSky to the worker and into the plan', function () {
    const mesh = fs.readFileSync(new URL('../../src/llm/mesh.js', import.meta.url), 'utf8')
    const worker = fs.readFileSync(new URL('../../src/llm/mesh-worker.js', import.meta.url), 'utf8')
    expect(mesh).to.include("export async function aiMeshPlan (model, messages, { ownOnly = false } = {}) {\n  const list = planMessages(messages)\n  return call('plan', { model: model || undefined, ...(list && { messages: list }), ...(ownOnly && { public: false }) })")
    expect(worker).to.include('const plan = mesh.plan(planRequest(args[0]))')
  })
})
