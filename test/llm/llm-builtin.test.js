// With the built-in engine (llm.provider 'builtin'), window.llm goes to the AI
// mesh in src/llm/mesh.js instead of a server. Here the mesh is a fake, so
// these tests are about src/llm/index.js: what it asks the mesh for, what pages
// get back, and that Stop stops at once.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import fs from 'fs'
import http from 'http'
import esmock from 'esmock'
import { todayLine } from '@p2plabs/peer-llm/web'
import { withModelSampling } from '../../src/llm/sampling.js'

const ROUTE = { mode: 'delegate', executorName: 'Studio', stages: [] }
const messages = [{ role: 'user', content: 'hi' }]

// What the fake mesh streams unless a test says otherwise: the route first,
// as the SDK sends it, then the words.
const CHUNKS = [
  { delta: {}, route: ROUTE },
  { delta: { reasoning_content: 'Thinking.' } },
  { delta: { content: 'Hi' } },
  { delta: { content: ' there' } }
]

class Page extends EventEmitter {}

function pageEvent (url, sender = new Page()) {
  return { senderFrame: { url }, sender }
}

const OWN = 'peersky://p2p/ai-chat/'
const SITE = 'hyper://somebody/app/'

function fakeMesh () {
  const mesh = {
    chunks: CHUNKS,
    hang: false,
    error: null,
    plan: { ok: true, model: { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' }, route: ROUTE },
    chats: [],
    plans: [],
    // Plans asked with a chat's messages, for the answer about to come.
    planned: [],
    applied: 0,
    async * aiMeshChat (request, { signal } = {}) {
      const chat = { request, signal }
      mesh.chats.push(chat)
      for (const chunk of mesh.chunks) yield chunk
      // As src/llm/mesh.js does: a stop ends the wait for the next words.
      if (mesh.hang) {
        await new Promise((resolve, reject) => {
          const stop = () => reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))
          if (signal?.aborted) stop()
          signal?.addEventListener('abort', stop, { once: true })
        })
      }
      if (mesh.error) throw mesh.error
      return { finish_reason: 'stop', route: mesh.finalRoute || ROUTE }
    },
    list: [
      { id: 'b'.repeat(64), name: 'Gemma 4 26B', alias: '', bytes: 14e9, local: false, vision: true, peers: [{ name: 'Studio', scope: 'private' }] },
      // Here, and on Mac mini too.
      { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B', alias: '', bytes: 5e8, local: true, vision: false, peers: [{ name: 'Mac mini', scope: 'private' }] },
      // A computer sends its file's name.
      { id: 'c'.repeat(64), name: 'gpt-oss-20b-MXFP4', alias: '', bytes: 12e9, local: false, vision: false, peers: [{ name: 'Rack', scope: 'public' }] }
    ],
    async aiMeshModels () {
      return mesh.list
    },
    // Plans asked for the person's own devices alone.
    ownPlans: [],
    async aiMeshPlan (model, messages, options) {
      mesh.plans.push(model)
      if (options?.ownOnly === true) mesh.ownPlans.push(model)
      if (messages !== undefined) mesh.planned.push({ model, messages })
      if (mesh.plan instanceof Error) throw mesh.plan
      return mesh.plan
    },
    async applyAiMeshSettings () {
      mesh.applied++
    },
    imageModels: [],
    images: [],
    async aiMeshImageModels () {
      return mesh.imageModels
    },
    async * aiMeshImage (request) {
      mesh.images.push(request)
      yield { route: { mode: 'image', executor: 'd'.repeat(64), executorName: 'Studio', local: false } }
      yield { waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }] } }
      yield { waiting: false }
      yield { progress: { phase: 'steps', step: 1, steps: 4, secret: 'x' } }
      return { png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mime: 'image/png', model: 'sdxs-512', ms: 1500, width: 512, height: 512, route: { executorName: 'Studio' } }
    }
  }
  return mesh
}

async function loadLLM ({ llm = {}, mesh = fakeMesh() } = {}) {
  const handlers = {}
  const search = { calls: [], queries: [], network: [], media: [] }
  const env = { settings: { llm: { enabled: true, provider: 'builtin', builtinModel: '', baseURL: 'http://127.0.0.1:9/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: true, ...llm } }, aiListeners: [] }
  // .p keeps the mocks for later: src/llm/index.js imports ./mesh.js on first use.
  const module = await esmock.strict.p('../../src/llm/index.js', {
    electron: {
      ipcMain: { handle (name, fn) { handlers[name] = fn } },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      shell: { openExternal: async () => {} }
    },
    '../../src/settings-manager.js': {
      default: {
        get settings () { return env.settings },
        async saveSettings () {},
        async loadSettings () { return env.settings },
        onAiChange (fn) { env.aiListeners.push(fn) }
      }
    },
    '../../src/llm/access.js': { mayUseLLM: async () => true },
    '../../src/llm/mesh.js': {
      aiMeshChat: mesh.aiMeshChat,
      aiMeshPlan: mesh.aiMeshPlan,
      aiMeshModels: mesh.aiMeshModels,
      applyAiMeshSettings: mesh.applyAiMeshSettings,
      aiMeshImage: (...args) => mesh.aiMeshImage(...args),
      aiMeshImageModels: (...args) => mesh.aiMeshImageModels(...args)
    },
    // The web search's own steps are tested in web-search-fetch.test.js;
    // here it asks for queries once and answers with what it was given.
    '../../src/llm/search.js': {
      makeSearchFetch: (options) => { search.network.push(options); return async () => { throw new Error('no network in this test') } },
      sourceRoom: () => 4321,
      makeWebMedia: ({ fetchText }) => ({
        icons: async (hosts) => { search.media.push(['icons', hosts]); return Object.fromEntries(hosts.map((h) => [h, null])) },
        map: async (question) => { search.media.push(['map', question]); return null }
      }),
      searchAndAnswer: async function * ({ messages, chatOnce, answer, signal, maxChars, strict, about, small, listen, search: web }) {
        search.calls.push({ messages, signal, maxChars, strict, about, small, web })
        const told = []
        listen?.((value) => told.push(value))
        search.queries.push(await chatOnce([{ role: 'user', content: 'queries for: ' + messages.at(-1).content }], { maxTokens: 96, temperature: 0.1, signal }))
        yield * told
        yield { search: { step: 'done', searched: true, sources: [{ n: 1, title: 'A page', url: 'https://example.com/' }] } }
        yield * answer([{ role: 'system', content: 'sources' }, ...messages])
      }
    }
  })
  loaded.push(module)
  // AI Chat's answers start with { planned }, the route planned for that
  // very chat. The tests read what comes after it, as before; `planned`
  // keeps each one, and handlers.raw reads a stream with nothing skipped.
  const planned = []
  const next = handlers['llm-iterate-next']
  handlers.raw = next
  handlers['llm-iterate-next'] = async (event, args) => {
    for (;;) {
      const result = await next(event, args)
      if (result?.done || !result?.value || typeof result.value !== 'object' || !('planned' in result.value)) return result
      planned.push(result.value.planned)
    }
  }
  return { handlers, mesh, env, module, search, planned }
}

const loaded = []

function purgeLoaded () {
  for (const module of loaded.splice(0)) esmock.purge(module)
}

// Every value of a stream, read the way the preload reads it.
async function readAll (handlers, event, id) {
  const values = []
  for (;;) {
    const { done, value } = await handlers['llm-iterate-next'](event, { id })
    if (done) return values
    values.push(value)
  }
}

async function rejection (promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected it to be refused')
}

// Settles within ms, or says it did not.
function within (promise, ms = 1000) {
  return Promise.race([
    promise.then(() => 'resolved', () => 'rejected'),
    new Promise((resolve) => setTimeout(() => resolve('still waiting'), ms))
  ])
}

describe('window.llm on the built-in engine', function () {
  afterEach(purgeLoaded)

  it('answers llm-chat and llm-complete with one message put together from the stream', async function () {
    const { handlers, mesh } = await loadLLM()
    const page = pageEvent(SITE)
    expect(await handlers['llm-chat'](page, { messages })).to.deep.equal({
      role: 'assistant',
      content: 'Hi there',
      reasoning_content: 'Thinking.'
    })
    // Automatic, as Settings starts: the mesh picks a model for the question.
    // A long answer on another device gets the SDK's longest deadline.
    expect(mesh.chats[0].request).to.deep.equal({
      kind: 'chat',
      model: 'auto',
      body: { messages, temperature: 0.7, max_tokens: 2048, chat_template_kwargs: { enable_thinking: false } },
      timeout: 30 * 60_000
    })

    mesh.chunks = [{ delta: {}, route: ROUTE }, { delta: { content: 'Once' } }]
    expect(await handlers['llm-complete'](page, { prompt: 'Tell a story', temperature: 0.2, maxTokens: 64, stop: ['\n'] })).to.deep.equal({
      role: 'assistant',
      content: 'Once'
    })
    expect(mesh.chats[1].request).to.deep.equal({
      kind: 'chat',
      model: 'auto',
      body: { messages: [{ role: 'user', content: 'Tell a story' }], temperature: 0.2, max_tokens: 64, chat_template_kwargs: { enable_thinking: false }, stop: ['\n'] },
      timeout: 30 * 60_000
    })
  })

  it('lets a thinking model think only when the page asks', async function () {
    const { handlers, mesh } = await loadLLM()
    await handlers['llm-chat'](pageEvent(SITE), { messages, think: true })
    await handlers['llm-chat'](pageEvent(SITE), { messages, think: 'yes' })
    expect(mesh.chats.map((chat) => chat.request.body.chat_template_kwargs)).to.deep.equal([
      { enable_thinking: true },
      { enable_thinking: false }
    ])
  })

  it('asks for the model chosen in Settings, or for model \'auto\' with Automatic', async function () {
    const { handlers, mesh, env } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    await handlers['llm-chat'](pageEvent(OWN), { messages })
    expect(mesh.chats[0].request.model).to.equal('qwen3.5-0.8b')
    env.settings.llm.builtinModel = ''
    await handlers['llm-chat'](pageEvent(OWN), { messages })
    expect(mesh.chats[1].request.model).to.equal('auto')
    // An llm saved before the built-in model had a field for it.
    delete env.settings.llm.builtinModel
    const site = pageEvent(SITE)
    const { id } = await handlers['llm-chat-stream'](site, { messages })
    await readAll(handlers, site, id)
    expect(mesh.chats[2].request.model).to.equal('auto')
  })

  it('streams chat deltas, the first carrying where it runs for PeerSky\'s own pages only', async function () {
    const { handlers } = await loadLLM()
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect(await readAll(handlers, own, id)).to.deep.equal([
      { route: ROUTE },
      { reasoning_content: 'Thinking.' },
      { content: 'Hi' },
      { content: ' there' }
    ])

    // The route names the person's devices and their keys: not for websites,
    // nor for apps someone added under peersky://myapps.
    for (const url of [SITE, 'peersky://myapps/notes/', 'https://agregore.mauve.moe/']) {
      const event = pageEvent(url)
      const { id } = await handlers['llm-chat-stream'](event, { messages })
      const values = await readAll(handlers, event, id)
      // Only pieces with words, content always a string, so a page that
      // appends chunk.content as it comes never shows "undefined".
      expect(values, url).to.deep.equal([{ reasoning_content: 'Thinking.', content: '' }, { content: 'Hi' }, { content: ' there' }])
    }
  })

  // Asked on a Thursday what was planned for that Saturday, a model that was
  // never told the date said the plan was in the future.
  it('tells the model today\'s date for PeerSky\'s own apps, once, and leaves other pages\' chats as they sent them', async function () {
    const { handlers, mesh, search } = await loadLLM()
    const line = todayLine()
    const asked = [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'What did I plan for Saturday?' }]
    const sent = async (url, args) => {
      const event = pageEvent(url)
      const from = mesh.chats.length
      await handlers['llm-chat'](event, args)
      const { id } = await handlers['llm-chat-stream'](event, args)
      await readAll(handlers, event, id)
      return mesh.chats.slice(from).map((chat) => chat.request.body.messages)
    }
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/peerpad/']) {
      for (const messages of await sent(url, { messages: asked })) expect(messages, url).to.deep.equal([{ role: 'system', content: `Be brief.\n\n${line}` }, asked[1]])
      // A chat with no system message gets one of its own.
      for (const messages of await sent(url, { messages: [asked[1]] })) expect(messages, url).to.deep.equal([{ role: 'system', content: line }, asked[1]])
    }
    // AI Chat, its answers and its web search, once however often it is sent.
    const once = (messages) => messages[0].content.split('Today is ').length - 1
    for (const messages of await sent(OWN, { messages: asked })) {
      expect(messages[0].content).to.include(`Be brief.\n\n${line}`)
      expect(once(messages)).to.equal(1)
    }
    const told = (await sent(OWN, { messages: asked }))[0]
    for (const messages of await sent(OWN, { messages: told })) expect(once(messages)).to.equal(1)
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages: asked })
    await readAll(handlers, own, id)
    expect(search.calls.at(-1).messages[0].content).to.include(line)
    expect(once(search.calls.at(-1).messages)).to.equal(1)
    // Websites and apps someone added get the chat as they sent it.
    for (const url of [SITE, 'peersky://myapps/notes/']) {
      for (const messages of await sent(url, { messages: asked })) expect(messages, url).to.deep.equal(asked)
    }
  })

  // An edit writes a note's or a page's own words again, and the presence
  // penalty Qwen3.5's model card asks for pushed Qwen3.5 0.8B off them: it
  // pasted today's date and the ask into notes. P2PMD and PeerPad name none
  // for an edit; AI Chat names none at all and runs with the card's.
  it('runs the presence penalty PeerSky\'s own pages name, AI Chat\'s from the model card, and drops anything else', async function () {
    const { handlers, mesh } = await loadLLM()
    const qwen = { id: 'a'.repeat(64), name: 'Qwen3.5-0.8B-Q4_K_M', arch: 'qwen35' }
    // What each request asked for, and what the model ran with once this
    // computer's engine put in its model's sampling.
    const penalties = async (url, args) => {
      const event = pageEvent(url)
      const from = mesh.chats.length
      await handlers['llm-chat'](event, { messages, temperature: 0.6, ...args })
      const { id } = await handlers['llm-chat-stream'](event, { messages, temperature: 0.6, ...args })
      await readAll(handlers, event, id)
      return mesh.chats.slice(from).map(({ request }) => [request.body.presence_penalty, withModelSampling(request.body, qwen).presence_penalty])
    }
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/peerpad/']) {
      for (const value of [0, -2, 2, 1.5]) expect(await penalties(url, { presencePenalty: value }), `${url} ${value}`).to.deep.equal([[value, value], [value, value]])
      // A new note or page, a question, and anything but a number from -2 to 2.
      for (const value of [undefined, null, '0', true, NaN, Infinity, -2.5, 3, [0], { value: 0 }]) {
        expect(await penalties(url, { presencePenalty: value }), `${url} ${String(value)}`).to.deep.equal([[undefined, 1.5], [undefined, 1.5]])
      }
    }
    expect(await penalties(OWN, {})).to.deep.equal([[undefined, 1.5], [undefined, 1.5]])
    // Websites and apps someone added get what they got before.
    for (const url of [SITE, 'peersky://myapps/notes/']) expect(await penalties(url, { presencePenalty: 0 }), url).to.deep.equal([[undefined, 1.5], [undefined, 1.5]])
  })

  it('gives other pages only pieces with words, content always a string, from any server', async function () {
    const { module } = await loadLLM()
    async function * stream () {
      yield { role: 'assistant' }
      yield { content: 'Hi' }
      yield {}
      yield { content: null, reasoning_content: 'Hmm.' }
      yield { content: ' there' }
      yield { content: null }
    }
    const out = []
    for await (const value of module.withWords(stream())) out.push(value)
    expect(out).to.deep.equal([{ content: 'Hi' }, { content: '', reasoning_content: 'Hmm.' }, { content: ' there' }])
    expect(out.every((v) => typeof v.content === 'string')).to.equal(true)
  })

  it('says when another device carried an answer on, to PeerSky\'s own pages only', async function () {
    const mesh = fakeMesh()
    const recovered = { from: 'a'.repeat(64), fromName: 'Studio', to: 'b'.repeat(64), toName: 'Laptop', afterTokens: 1, code: 'ERR_PEER_GONE' }
    mesh.chunks = [
      { delta: {}, route: ROUTE },
      { delta: { content: 'Hi' } },
      { delta: {}, recovered },
      { delta: { content: ' there' } }
    ]
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect(await readAll(handlers, own, id)).to.deep.equal([{ route: ROUTE }, { content: 'Hi' }, { recovered }, { content: ' there' }])

    // Other pages read nothing in its place, as for the route.
    const site = pageEvent(SITE)
    const other = await handlers['llm-chat-stream'](site, { messages })
    expect(await readAll(handlers, site, other.id)).to.deep.equal([{ content: 'Hi' }, { content: ' there' }])
    // The answer is whole either way, and a completion's text has none of it.
    expect(await handlers['llm-chat'](site, { messages })).to.deep.equal({ role: 'assistant', content: 'Hi there' })
    const completion = await handlers['llm-complete-stream'](own, { prompt: 'hi' })
    expect(await readAll(handlers, own, completion.id)).to.deep.equal(['Hi', ' there'])
  })

  // "qwen3.5-4b:q6_k" showed above an answer the phone labels "Qwen3.5 4B".
  it('names models as PeerSky on the phone does, in the menu and in what an answer says of its model', async function () {
    const mesh = fakeMesh()
    const id = (c) => c.repeat(64)
    mesh.list = [
      { id: id('a'), name: 'Qwen3.5-4B-Q6_K', alias: 'qwen3.5-4b:q6_k', quant: 'Q6_K', bytes: 3e9, local: true, vision: false, peers: [] },
      { id: id('b'), name: 'Qwen3.5-0.8B-Q4_K_M', alias: 'qwen3.5-0.8b:q4_k_m', quant: 'Q4_K_M', bytes: 5e8, local: false, vision: false, peers: [{ name: 'Studio', scope: 'private' }] },
      { id: id('c'), name: 'Qwen3.5-0.8B-Q8_0', alias: 'qwen3.5-0.8b:q8_0', quant: 'Q8_0', bytes: 9e8, local: false, vision: false, peers: [{ name: 'Studio', scope: 'private' }] },
      // A phone sends the name it shows.
      { id: id('d'), name: 'Gemma 3 270M', alias: 'gemma 3 270m:q4_k_m', quant: 'Q4_K_M', bytes: 2e8, local: false, vision: false, peers: [{ name: 'iPhone', scope: 'private' }] }
    ]
    const model = { id: id('a'), name: 'Qwen3.5-4B-Q6_K', alias: 'qwen3.5-4b:q6_k' }
    const route = { ...ROUTE, local: true, choice: { model, tier: 2 } }
    mesh.plan = { ok: true, model, route }
    const recovered = { to: id('b'), toName: 'Studio', afterTokens: 1, model }
    mesh.chunks = [{ delta: {}, route }, { delta: { content: 'Hi' } }, { delta: {}, recovered }]
    const { handlers, planned } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    expect((await handlers['llm-models'](own)).models.map((m) => m.name)).to.deep.equal(['Qwen3.5 4B', 'Qwen3.5 0.8B Q4_K_M', 'Qwen3.5 0.8B Q8_0', 'Gemma 3 270M'])
    const named = { id: id('a'), name: 'Qwen3.5 4B' }
    const namedRoute = { ...route, choice: { model: named, tier: 2 } }
    expect(await handlers['llm-model-info'](own)).to.deep.include({ model: 'Qwen3.5 4B', route: namedRoute })
    const { id: run } = await handlers['llm-chat-stream'](own, { messages, plan: true })
    expect(await readAll(handlers, own, run)).to.deep.equal([{ route: namedRoute }, { content: 'Hi' }, { recovered: { ...recovered, model: named } }])
    expect(planned).to.deep.equal([namedRoute])
    // What the mesh holds is left as it is.
    expect(route.choice.model).to.equal(model)
  })

  it('says how another device split an answer, by name and numbers, to PeerSky\'s own pages only', async function () {
    const mesh = fakeMesh()
    mesh.chunks = [{ delta: {}, route: ROUTE }, { delta: { content: 'Hi' } }]
    mesh.finalRoute = {
      ...ROUTE,
      served: {
        mode: 'pipeline',
        stages: 2,
        devices: [
          { name: 'Studio', bytes: 21e9, layers: 40, modelBytes: 19e9, id: 'a'.repeat(64) },
          { name: 'Laptop', bytes: 20e9, layers: 40, modelBytes: 18e9, secret: 'x' }
        ]
      }
    }
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect(await readAll(handlers, own, id)).to.deep.equal([
      { route: ROUTE },
      { content: 'Hi' },
      { served: { mode: 'pipeline', devices: [{ name: 'Studio', layers: 40, modelBytes: 19e9, bytes: 21e9 }, { name: 'Laptop', layers: 40, modelBytes: 18e9, bytes: 20e9 }] } }
    ])
    const site = pageEvent(SITE)
    const other = await handlers['llm-chat-stream'](site, { messages })
    expect(await readAll(handlers, site, other.id)).to.deep.equal([{ content: 'Hi' }])
    // An answer one device ran alone says nothing more.
    mesh.finalRoute = { ...ROUTE, served: { mode: 'delegate', stages: 1 } }
    const alone = await handlers['llm-chat-stream'](own, { messages })
    expect(await readAll(handlers, own, alone.id)).to.deep.equal([{ route: ROUTE }, { content: 'Hi' }])
  })

  it('streams a completion as plain text', async function () {
    const { handlers, mesh } = await loadLLM()
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-complete-stream'](own, { prompt: 'Say hi' })
    expect(await readAll(handlers, own, id)).to.deep.equal(['Hi', ' there'])
    expect(mesh.chats[0].request.body.messages).to.deep.equal([{ role: 'user', content: 'Say hi' }])
  })

  it('searches the web for AI Chat only, with the model it picked, thinking off for the queries', async function () {
    const { handlers, mesh, search } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    for (const url of [SITE, 'peersky://p2p/p2pmd/', 'peersky://settings/llm', 'peersky://myapps/ai-chat/']) {
      expect((await rejection(handlers['llm-search-stream'](pageEvent(url), { messages }))).message, url).to.equal('AI is blocked on this page. Allow it in the site panel by the address bar.')
    }
    expect(search.calls).to.have.length(0)
    expect(mesh.chats).to.have.length(0)

    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages, model: 'b'.repeat(64) })
    const values = await readAll(handlers, own, id)
    expect(values[0]).to.deep.equal({ search: { step: 'done', searched: true, sources: [{ n: 1, title: 'A page', url: 'https://example.com/' }] } })
    // The answer streams as a chat does, its route first for PeerSky's page.
    expect(values.slice(1)).to.deep.equal([{ route: ROUTE }, { reasoning_content: 'Thinking.' }, { content: 'Hi' }, { content: ' there' }])
    // Queries: the model AI Chat picked, thinking off, a short reply.
    expect(mesh.chats[0].request.model).to.equal('b'.repeat(64))
    expect(mesh.chats[0].request.body.chat_template_kwargs).to.deep.equal({ enable_thinking: false })
    expect(mesh.chats[0].request.body.max_tokens).to.equal(96)
    expect(search.queries).to.deep.equal(['Hi there'])
    // The pages get the room the chat leaves.
    expect(search.calls[0].maxChars).to.equal(4321)
    // The answer: the same model, with the sources in the chat.
    expect(mesh.chats[1].request.model).to.equal('b'.repeat(64))
    expect(mesh.chats[1].request.body.messages[0]).to.deep.equal({ role: 'system', content: 'sources' })
  })

  it('searches a question sent with web search off only when it needs the web (strict)', async function () {
    const { handlers, search } = await loadLLM()
    const own = pageEvent(OWN)
    for (const [args, strict] of [[{ messages, strict: true }, true], [{ messages }, false], [{ messages, strict: 'yes' }, false]]) {
      const { id } = await handlers['llm-search-stream'](own, args)
      await readAll(handlers, own, id)
      expect(search.calls.at(-1).strict, JSON.stringify(args)).to.equal(strict)
    }
  })

  // A small model knows too little to say no search would help: the search
  // is told, from the plan already made for the model, with no other plan.
  it('tells the search when the model is a small one, from the plan it made', async function () {
    const { handlers, search, mesh } = await loadLLM()
    const own = pageEvent(OWN)
    for (const [model, small] of [[{ id: 'a'.repeat(64), params: 752e6, bytes: 5e8 }, true], [{ id: 'b'.repeat(64), params: 26e9, bytes: 14e9 }, false], [{ id: 'c'.repeat(64), bytes: 5e8 }, true], [{ id: 'd'.repeat(64) }, false]]) {
      mesh.plan = { ok: true, model, route: ROUTE }
      const plans = mesh.plans.length
      const { id } = await handlers['llm-search-stream'](own, { messages })
      await readAll(handlers, own, id)
      expect(search.calls.at(-1).small, JSON.stringify(model)).to.equal(small)
      // One plan before the search, as before.
      expect(mesh.plans.length - plans).to.be.at.most(2)
    }
  })

  it('tells AI Chat when a message asks for a picture or audio, and whether it can be made here', async function () {
    const { handlers, module } = await loadLLM()
    const own = pageEvent(OWN)
    const saved = { ...module.makers }
    try {
      module.makers.image = async () => false
      module.makers.speech = async () => false
      expect(await handlers['llm-intent'](own, 'draw a cat in the snow')).to.deep.equal({ make: 'image', can: false, where: null, prompt: 'a cat in the snow' })
      expect(await handlers['llm-intent'](own, 'make a song about rain')).to.deep.equal({ make: 'audio', can: false, audio: 'music', text: null })
      expect(await handlers['llm-intent'](own, 'describe this image')).to.deep.equal({ make: null, can: false })
      for (const bad of [null, 42, { text: 'draw a cat' }]) expect(await handlers['llm-intent'](own, bad)).to.deep.equal({ make: null, can: false })
      // Other pages, PeerSky's own included, learn nothing.
      for (const url of [SITE, 'peersky://p2p/p2pmd/']) expect(await handlers['llm-intent'](pageEvent(url), 'draw a cat')).to.deep.equal({ make: null, can: false })
      // A picture model here, or on another of the person's devices.
      module.makers.image = async () => 'here'
      expect(await handlers['llm-intent'](own, 'draw a cat')).to.include({ make: 'image', can: true, where: 'here' })
      module.makers.image = async () => 'mesh'
      expect(await handlers['llm-intent'](own, 'draw a cat')).to.include({ can: true, where: 'mesh' })
      // A voice reads words aloud; music it cannot make.
      module.makers.speech = async () => true
      expect(await handlers['llm-intent'](own, 'make an audio of this: Hello there.')).to.deep.equal({ make: 'audio', can: true, audio: 'speech', text: 'Hello there.' })
      expect(await handlers['llm-intent'](own, 'read this aloud')).to.deep.equal({ make: 'audio', can: true, audio: 'speech', text: null })
      expect(await handlers['llm-intent'](own, 'make a song about rain')).to.include({ can: false, audio: 'music' })
    } finally {
      Object.assign(module.makers, saved)
    }
  })

  it('says when this computer cannot make pictures or speak at all, such as a macOS that is too old', async function () {
    const { handlers, module } = await loadLLM()
    const own = pageEvent(OWN)
    const makers = { ...module.makers }
    const cannot = { ...module.cannot }
    try {
      module.makers.image = async () => false
      module.makers.speech = async () => false
      module.cannot.image = async () => 'Making pictures needs macOS 26 or later. Update macOS to use it.'
      module.cannot.speech = async () => 'Voice needs macOS 15 or later. Update macOS to use it.'
      expect(await handlers['llm-intent'](own, 'draw a cat in the snow')).to.deep.equal({ make: 'image', can: false, where: null, prompt: 'a cat in the snow', why: 'Making pictures needs macOS 26 or later. Update macOS to use it.' })
      expect(await handlers['llm-intent'](own, 'read this aloud')).to.deep.equal({ make: 'audio', can: false, audio: 'speech', text: null, why: 'Voice needs macOS 15 or later. Update macOS to use it.' })
      // Music is not for want of macOS.
      expect(await handlers['llm-intent'](own, 'make a song about rain')).to.not.have.property('why')
      // Another of the person's devices can draw it: nothing is wrong.
      module.makers.image = async () => 'mesh'
      expect(await handlers['llm-intent'](own, 'draw a cat')).to.not.have.property('why')
      // It can, with a model: the usual answer.
      module.makers.image = async () => false
      module.cannot.image = async () => null
      expect(await handlers['llm-intent'](own, 'draw a cat')).to.not.have.property('why')
    } finally {
      Object.assign(module.makers, makers)
      Object.assign(module.cannot, cannot)
    }
    const src = fs.readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(src).to.include("return status?.available === false && typeof status.message === 'string' ? status.message.slice(0, 200) : null")
  })

  it('finds a picture model on the person\'s other devices, and makes a picture there for AI Chat only', async function () {
    const { handlers, mesh, module, env } = await loadLLM()
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    mesh.imageModels = [{ id: 'sdxs-512', name: 'SDXS 512', local: false, peers: [{ id: 'd'.repeat(64), name: 'Studio' }] }]
    mesh.images = []
    // The picture engine here is not loaded in this test: the mesh decides.
    expect(await module.makers.image()).to.equal('mesh')
    mesh.imageModels = [{ id: 'sdxs-512', name: 'SDXS 512', local: true, peers: [] }]
    expect(await module.makers.image()).to.equal(false)
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-mesh-image'](own, { prompt: '  a cat in the snow  ', model: 'sdxs-512', steps: 99 })
    const values = await readAll(handlers, own, id)
    expect(mesh.images[0]).to.deep.equal({ prompt: 'a cat in the snow', model: 'sdxs-512' })
    expect(values).to.deep.equal([
      { route: { device: 'Studio', local: false } },
      { waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }] } },
      { waiting: false },
      { progress: { phase: 'steps', step: 1, steps: 4 } },
      { done: { png, model: 'SDXS 512', ms: 1500, width: 512, height: 512, device: 'Studio' } }
    ])
    // Other pages, an empty prompt, another server and AI off are refused.
    for (const url of [SITE, 'peersky://p2p/p2pmd/']) expect((await rejection(handlers['llm-mesh-image'](pageEvent(url), { prompt: 'a cat' }))).message).to.equal('AI is blocked on this page. Allow it in the site panel by the address bar.')
    expect((await rejection(handlers['llm-mesh-image'](own, { prompt: '   ' }))).message).to.equal('Bad picture request')
    env.settings.llm.provider = 'custom'
    expect((await rejection(handlers['llm-mesh-image'](own, { prompt: 'a cat' }))).message).to.match(/blocked/)
    env.settings.llm.enabled = false
    expect((await rejection(handlers['llm-mesh-image'](own, { prompt: 'a cat' }))).message).to.equal('LLM API is disabled')
    expect(mesh.images).to.have.length(1)
  })

  it('shows a wait while the search\'s own model call waits for another answer', async function () {
    const { handlers, mesh, search } = await loadLLM()
    mesh.chunks = [{ delta: {}, waiting: { reason: 'memory', ahead: 1 } }, { delta: {}, waiting: false }, ...CHUNKS]
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages })
    const values = await readAll(handlers, own, id)
    // The queries' wait comes first, then the search, then the answer's own.
    expect(values.slice(0, 2)).to.deep.equal([{ waiting: { reason: 'memory', ahead: 1 } }, { waiting: false }])
    expect(values[2]).to.have.property('search')
    expect(search.queries).to.deep.equal(['Hi there'])
  })

  it('gets site icons and place maps for AI Chat only, while AI is on', async function () {
    const { handlers, env, search } = await loadLLM()
    const own = pageEvent(OWN)
    const hosts = Array.from({ length: 20 }, (_, i) => `site${i}.example.com`)
    const icons = await handlers['llm-web-icons'](own, hosts)
    expect(Object.keys(icons)).to.have.length(12)
    expect(await handlers['llm-web-map'](own, 'Where is the Eiffel Tower?')).to.equal(null)
    expect(search.media.map((m) => m[0])).to.deep.equal(['icons', 'map'])
    expect(search.media[0][1]).to.have.length(12)
    // Other pages, bad arguments and AI off get nothing, and ask nothing.
    expect(await handlers['llm-web-icons'](pageEvent(SITE), hosts)).to.deep.equal({})
    expect(await handlers['llm-web-map'](pageEvent('peersky://p2p/p2pmd/'), 'Where is Lisbon?')).to.equal(null)
    expect(await handlers['llm-web-icons'](own, 'example.com')).to.deep.equal({})
    expect(await handlers['llm-web-map'](own, { place: 'Lisbon' })).to.equal(null)
    env.settings.llm.enabled = false
    expect(await handlers['llm-web-icons'](own, hosts)).to.deep.equal({})
    expect(await handlers['llm-web-map'](own, 'Where is Lisbon?')).to.equal(null)
    expect(search.media).to.have.length(2)
  })

  it('passes a wait for another answer on to PeerSky\'s own pages, and to no other page', async function () {
    const { handlers, mesh } = await loadLLM()
    mesh.chunks = [
      { delta: {}, waiting: { reason: 'memory', ahead: 2, extra: 'x' } },
      { delta: {}, waiting: { reason: 'odd', ahead: -1 } },
      // Which of the person's devices and why, by name: a key, another why
      // or a why with no device to name does not pass.
      { delta: {}, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ id: 'b'.repeat(64), name: 'Studio', why: 'memory' }, { name: 'Laptop', why: 'hungry' }] } },
      { delta: {}, waiting: { reason: 'busy', ahead: 0, why: 'memory' } },
      { delta: {}, waiting: false },
      ...CHUNKS
    ]
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    const values = await readAll(handlers, own, id)
    expect(values.slice(0, 5)).to.deep.equal([
      { waiting: { reason: 'memory', ahead: 2 } },
      { waiting: { reason: 'memory', ahead: 0 } },
      { waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }, { name: 'Laptop' }] } },
      { waiting: { reason: 'busy', ahead: 0 } },
      { waiting: false }
    ])
    expect(values[5]).to.deep.equal({ route: ROUTE })
    const site = pageEvent(SITE)
    const other = await handlers['llm-chat-stream'](site, { messages })
    const theirs = await readAll(handlers, site, other.id)
    expect(theirs.some((v) => 'waiting' in v)).to.equal(false)
    expect(theirs).to.deep.equal([{ reasoning_content: 'Thinking.', content: '' }, { content: 'Hi' }, { content: ' there' }])
  })

  it('searches the way pages go: the browser\'s session, and its login to a VPN extension\'s proxy', async function () {
    const { handlers, module, search } = await loadLLM()
    const logIn = async () => true
    module.configureWebSearch({ session: 'browser-session', logIn })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages })
    await readAll(handlers, own, id)
    expect(search.network).to.have.length(1)
    expect(search.network[0].getSession()).to.equal('browser-session')
    expect(search.network[0].logIn).to.equal(logIn)
  })

  // With the globe on, "How do I make slides in P2PMD?" went to DuckDuckGo,
  // and pages about other apps' slides led the model to invent the steps.
  it('answers a question about PeerSky from its docs, without a web search', async function () {
    const { handlers, mesh, search } = await loadLLM()
    const own = pageEvent(OWN)
    for (const [content, web] of [['How do I make slides in P2PMD?', false], ['how do I leave a PeerChat room?', false], ['How fast is a cheetah?', true], ['Where is Hampi?', true]]) {
      const { id } = await handlers['llm-search-stream'](own, { messages: [{ role: 'user', content }] })
      await readAll(handlers, own, id)
      expect(search.calls.at(-1).web, content).to.equal(web)
    }
    // The docs still go with it.
    expect(mesh.chats.some((c) => c.request.body.messages.some((m) => String(m.content).includes('P2PMD docs, part "Slides Mode":')))).to.equal(true)
    // A question with files is the files' own search.
    const { id } = await handlers['llm-search-stream'](own, { messages: [{ role: 'user', content: 'How do I make slides in P2PMD?' }], files: true, strict: true })
    await readAll(handlers, own, id)
    expect(search.calls.at(-1).web).to.equal(true)
  })

  it('stops a search whose question to the model waited out the minute on devices short of memory, and says so', async function () {
    const { handlers, mesh, search } = await loadLLM()
    mesh.chunks = [{ delta: {}, waiting: { reason: 'busy', ahead: 0, why: 'memory', devices: [{ name: 'Studio', why: 'memory' }] } }]
    mesh.error = Object.assign(new Error('Studio is short of memory: close some apps there, or pick a smaller model'), { code: 'ERR_BUSY', why: 'memory' })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages })
    const values = []
    let error = null
    try {
      for (;;) {
        const step = await handlers['llm-iterate-next'](own, { id })
        if (step.done) break
        values.push(step.value)
      }
    } catch (err) {
      error = err
    }
    expect(error?.message).to.equal('Studio is short of memory: close some apps there, or pick a smaller model')
    // Only the queries were asked for, never the answer, and the search
    // was stopped before it could send anything.
    expect(values.some((v) => v?.content)).to.equal(false)
    expect(mesh.chats).to.have.length(1)
    expect(search.calls[0].signal.aborted).to.equal(true)
  })

  it('sends nothing to the web when no device has a model to answer', async function () {
    const { handlers, mesh, search } = await loadLLM()
    mesh.plan = { ok: false, reason: 'no-model', cause: null, model: null }
    const own = pageEvent(OWN)
    expect((await rejection(handlers['llm-search-stream'](own, { messages }))).message).to.equal('No model yet. Choose one in Settings > AI / LLMs.')
    expect(search.calls).to.have.length(0)
    expect(mesh.chats).to.have.length(0)
    expect(mesh.plans).to.deep.equal(['auto'])

    // Another reason, or no plan at all, leaves it to the chat.
    for (const plan of [{ ok: false, reason: 'not-enough-memory', cause: null }, { ok: false, reason: 'no-model', cause: 'no-vision' }, new Error('AI did not answer in time')]) {
      mesh.plan = plan
      const { id } = await handlers['llm-search-stream'](own, { messages })
      await readAll(handlers, own, id)
    }
    expect(search.calls).to.have.length(3)
  })

  it('lists the models for the model menu in PeerSky\'s own apps, this computer\'s first, and none to other pages', async function () {
    const { handlers, env, mesh } = await loadLLM({ llm: { builtinModel: 'b'.repeat(64) } })
    const out = await handlers['llm-models'](pageEvent(OWN))
    expect(out.builtin).to.equal(true)
    expect(out.selected).to.equal('b'.repeat(64))
    expect(out.models.map((m) => [m.name, m.where, m.local, m.vision])).to.deep.equal([
      ['Qwen3.5 0.8B', 'This computer and Mac mini', true, false],
      ['Gemma 4 26B', 'Studio', false, true],
      ['gpt oss 20b', 'the public mesh', false, false]
    ])
    // Every place a model is, this computer first: the menu promises none.
    const places = (local, peers) => {
      mesh.list = [{ id: 'd'.repeat(64), name: 'Qwen3.5 4B', alias: '', bytes: 3e9, local, vision: false, peers }]
      return handlers['llm-models'](pageEvent(OWN)).then((list) => list.models[0].where)
    }
    const studio = { name: 'Studio', scope: 'private' }
    const mini = { name: 'Mac mini', scope: 'private' }
    const stranger = { name: 'Rack', scope: 'public' }
    expect(await places(true, [])).to.equal('This computer')
    expect(await places(true, [stranger])).to.equal('This computer')
    expect(await places(true, [studio, mini])).to.equal('This computer and 2 more')
    expect(await places(false, [studio, mini, stranger])).to.equal('Studio and 1 more')
    for (const url of [SITE, 'peersky://myapps/notes/', 'file:///tmp/a.html']) {
      expect(await handlers['llm-models'](pageEvent(url)), url).to.deep.equal({ builtin: true, selected: '', models: [] })
    }
    env.settings.llm.builtinModel = 'auto'
    expect((await handlers['llm-models'](pageEvent(OWN))).selected).to.equal('')
    env.settings.llm.enabled = false
    expect((await handlers['llm-models'](pageEvent(OWN))).models).to.deep.equal([])
  })

  it('with another server, lists only the model chosen in Settings', async function () {
    const { handlers } = await loadLLM({ llm: { provider: 'custom', model: 'qwen2.5-coder:3b' } })
    expect(await handlers['llm-models'](pageEvent(OWN))).to.deep.equal({
      builtin: false,
      selected: 'qwen2.5-coder:3b',
      models: [{ id: 'qwen2.5-coder:3b', name: 'qwen2.5-coder:3b', where: '', local: false, vision: false }]
    })
  })

  it('runs a chat on the model PeerSky\'s own apps pick, and other pages on the one in Settings', async function () {
    const { handlers, mesh } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    const own = pageEvent(OWN)
    const picked = await handlers['llm-chat-stream'](own, { messages, model: 'b'.repeat(64) })
    await readAll(handlers, own, picked.id)
    const auto = await handlers['llm-chat-stream'](own, { messages, model: '' })
    await readAll(handlers, own, auto.id)
    const site = pageEvent(SITE)
    const other = await handlers['llm-chat-stream'](site, { messages, model: 'b'.repeat(64) })
    await readAll(handlers, site, other.id)
    const tooLong = await handlers['llm-chat-stream'](own, { messages, model: 'x'.repeat(201) })
    await readAll(handlers, own, tooLong.id)
    await handlers['llm-chat'](own, { messages, model: 'c'.repeat(64) })
    await handlers['llm-complete'](own, { prompt: 'hi', model: 'c'.repeat(64) })
    expect(mesh.chats.map((c) => c.request.model)).to.deep.equal(['b'.repeat(64), 'auto', 'qwen3.5-0.8b', 'qwen3.5-0.8b', 'c'.repeat(64), 'c'.repeat(64)])

    await handlers['llm-model-info'](own, { model: 'b'.repeat(64) })
    await handlers['llm-model-info'](site, { model: 'b'.repeat(64) })
    expect(mesh.plans.slice(-2)).to.deep.equal(['b'.repeat(64), 'qwen3.5-0.8b'])
  })

  it('names the model that would answer, and only PeerSky\'s own pages hear where it runs', async function () {
    const { handlers, mesh, env } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false, route: ROUTE, contextTokens: 8192 })
    expect(await handlers['llm-model-info'](pageEvent('peersky://settings/llm'))).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false, route: ROUTE, contextTokens: 8192 })
    for (const url of [SITE, 'peersky://myapps/notes/']) {
      expect(await handlers['llm-model-info'](pageEvent(url)), url).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false })
    }
    expect(mesh.plans).to.deep.equal(['qwen3.5-0.8b', 'qwen3.5-0.8b', 'qwen3.5-0.8b', 'qwen3.5-0.8b'])

    // Nowhere to run it: no model, and no error for the page to show.
    mesh.plan = { ok: false, reason: 'no-model', model: null, route: null }
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: '', vision: false })
    mesh.plan = new Error('AI stopped after failing several times. Restart PeerSky to try again.')
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: '', vision: false })

    env.settings.llm.enabled = false
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: '', vision: false })
    expect(mesh.plans).to.have.length(6)
  })

  it('with Automatic, names the model a short question would get, and tells PeerSky\'s own pages when others may go elsewhere', async function () {
    const { handlers, mesh } = await loadLLM()
    const choice = { model: { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' }, tier: 1, level: 1, reasons: ['short request'] }
    const route = { ...ROUTE, local: true, choice }
    mesh.plan = { ok: true, model: { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' }, route, elsewhere: true }
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false, route, elsewhere: true, contextTokens: 8192 })
    for (const url of [SITE, 'peersky://myapps/notes/']) {
      expect(await handlers['llm-model-info'](pageEvent(url)), url).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false })
    }
    expect(mesh.plans).to.deep.equal(['auto', 'auto', 'auto'])
    // Every model it may pick is on this computer.
    mesh.plan = { ...mesh.plan, elsewhere: false }
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false, route, contextTokens: 8192 })
  })

  it('tells AI Chat a picture may go along only when the model reads pictures', async function () {
    const { handlers, mesh } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    expect((await handlers['llm-model-info'](pageEvent(OWN))).vision).to.equal(false)
    mesh.plan = { ...mesh.plan, vision: true }
    expect(await handlers['llm-model-info'](pageEvent(OWN))).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: true, route: ROUTE, contextTokens: 8192 })
    // Only true counts.
    mesh.plan = { ...mesh.plan, vision: 'yes' }
    expect((await handlers['llm-model-info'](pageEvent(OWN))).vision).to.equal(false)
  })

  it('says no model reads pictures when Automatic finds none for a question with one', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    // As src/llm/mesh.js passes the SDK's error on: the plan's cause with it.
    mesh.error = Object.assign(new Error('No model to run: download one or connect a device that has one'), { code: 'ERR_NO_ROUTE', plan: { cause: 'vision' } })
    const { handlers, module } = await loadLLM({ mesh })
    expect((await rejection(handlers['llm-chat'](pageEvent(OWN), { messages }))).message).to.equal(module.NO_VISION)
    expect(module.NO_VISION).to.equal('None of your models can read pictures. Send the question without the picture.')
  })

  it('says the chosen model cannot read pictures when the one in Settings cannot', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    mesh.error = Object.assign(new Error('This model does not read images'), { code: 'ERR_NO_ROUTE', plan: { cause: 'no-vision' } })
    const { handlers, module } = await loadLLM({ mesh, llm: { builtinModel: 'qwen3.5-0.8b' } })
    expect((await rejection(handlers['llm-chat'](pageEvent(OWN), { messages }))).message).to.equal(module.NO_VISION_MODEL)
    expect(module.NO_VISION_MODEL).to.match(/^This model cannot read pictures\./)
  })

  it('stops a stream at once when the page stops it, even while it waits for the next words', async function () {
    const mesh = fakeMesh()
    mesh.chunks = [{ delta: {}, route: ROUTE }, { delta: { content: 'Hi' } }]
    mesh.hang = true
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect(await handlers['llm-iterate-next'](own, { id })).to.deep.equal({ done: false, value: { route: ROUTE } })
    expect(await handlers['llm-iterate-next'](own, { id })).to.deep.equal({ done: false, value: { content: 'Hi' } })
    const waiting = handlers['llm-iterate-next'](own, { id })
    waiting.catch(() => {})

    expect(await within(handlers['llm-iterate-return'](own, { id }))).to.equal('resolved')
    expect(mesh.chats[0].signal.aborted).to.equal(true)
    expect(await within(waiting)).to.not.equal('still waiting')
    expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal('Unknown Iterator')
    // The page no longer has anything listening for it to close.
    expect(own.sender.listenerCount('destroyed')).to.equal(0)
  })

  it('keeps a stream to the page that opened it, and stops it when that page goes away', async function () {
    const mesh = fakeMesh()
    mesh.hang = true
    const { handlers } = await loadLLM({ mesh })
    const owner = pageEvent(OWN)
    const other = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](owner, { messages })
    expect((await handlers['llm-iterate-next'](owner, { id })).value).to.deep.equal({ route: ROUTE })

    // Another page that guesses the id can neither read it nor stop it.
    expect((await rejection(handlers['llm-iterate-next'](other, { id }))).message).to.equal('Unknown Iterator')
    expect(await handlers['llm-iterate-return'](other, { id })).to.equal(undefined)
    expect(mesh.chats[0].signal.aborted).to.equal(false)
    expect((await handlers['llm-iterate-next'](owner, { id })).value).to.deep.equal({ reasoning_content: 'Thinking.' })

    owner.sender.emit('destroyed')
    expect(mesh.chats[0].signal.aborted).to.equal(true)
    expect((await rejection(handlers['llm-iterate-next'](owner, { id }))).message).to.equal('Unknown Iterator')
  })

  it('lets go of the page once a stream has ended', async function () {
    const { handlers } = await loadLLM()
    const own = pageEvent(OWN)
    for (let i = 0; i < 3; i++) {
      const { id } = await handlers['llm-chat-stream'](own, { messages })
      await readAll(handlers, own, id)
    }
    expect(own.sender.listenerCount('destroyed')).to.equal(0)
  })

  it('lets go of the page after a stream that failed, once the page returns it', async function () {
    const mesh = fakeMesh()
    mesh.error = Object.assign(new Error('The connected devices do not have the 18.2 GB this model needs'), { code: 'ERR_NO_ROUTE' })
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect((await rejection(readAll(handlers, own, id))).message).to.equal(mesh.error.message)
    // window.llm returns every stream it opened, however it ended.
    await handlers['llm-iterate-return'](own, { id })
    expect(own.sender.listenerCount('destroyed')).to.equal(0)
    expect(own.sender.listenerCount('did-start-navigation')).to.equal(0)
  })

  it('lets go of a stream that failed even when the page never returns it, as AI Chat does', async function () {
    const mesh = fakeMesh()
    mesh.error = Object.assign(new Error('The other device went away'), { code: 'ERR_PEER_GONE' })
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    for (let i = 0; i < 3; i++) {
      const { id } = await handlers['llm-chat-stream'](own, { messages })
      expect((await rejection(readAll(handlers, own, id))).message).to.match(/^The device running this model left/)
      expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal('Unknown Iterator')
    }
    expect(own.sender.listenerCount('destroyed')).to.equal(0)
    expect(own.sender.listenerCount('did-start-navigation')).to.equal(0)
  })

  it('stops a stream when its page goes elsewhere, and not for a link within the page', async function () {
    const mesh = fakeMesh()
    mesh.hang = true
    const { handlers } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    await handlers['llm-iterate-next'](own, { id })

    // A link to a place in the page, or a frame in it that goes elsewhere:
    // the page still reads its stream.
    own.sender.emit('did-start-navigation', { url: `${OWN}#notes`, isMainFrame: true, isSameDocument: true })
    own.sender.emit('did-start-navigation', { url: 'https://example.com/', isMainFrame: false, isSameDocument: false })
    expect(mesh.chats[0].signal.aborted).to.equal(false)
    expect((await handlers['llm-iterate-next'](own, { id })).value).to.deep.equal({ reasoning_content: 'Thinking.' })

    // A reload or another address: nobody reads it any more.
    own.sender.emit('did-start-navigation', { url: OWN, isMainFrame: true, isSameDocument: false })
    expect(mesh.chats[0].signal.aborted).to.equal(true)
    expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal('Unknown Iterator')
    expect(own.sender.listenerCount('did-start-navigation')).to.equal(0)

    // The same with Electron's older form of the event: (event, url, isInPlace, isMainFrame).
    const older = pageEvent(OWN)
    const second = await handlers['llm-chat-stream'](older, { messages })
    await handlers['llm-iterate-next'](older, { id: second.id })
    older.sender.emit('did-start-navigation', {}, `${OWN}#notes`, true, true)
    expect(mesh.chats[1].signal.aborted).to.equal(false)
    older.sender.emit('did-start-navigation', {}, 'peersky://settings/', false, true)
    expect(mesh.chats[1].signal.aborted).to.equal(true)
  })

  it('says plainly when the device running the answer left and none can carry it on', async function () {
    const mesh = fakeMesh()
    mesh.chunks = [{ delta: {}, route: ROUTE }, { delta: { content: '1, 2, 3,' } }]
    // What the SDK throws when that device quits PeerSky or leaves the mesh,
    // before or after its first words (reproduced with two meshes).
    mesh.error = Object.assign(new Error('The other device went away'), { code: 'ERR_PEER_GONE' })
    const { handlers, module } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect((await handlers['llm-iterate-next'](own, { id })).value).to.deep.equal({ route: ROUTE })
    expect((await handlers['llm-iterate-next'](own, { id })).value).to.deep.equal({ content: '1, 2, 3,' })
    expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal(module.DEVICE_LEFT)
    expect(module.DEVICE_LEFT).to.equal('The device running this model left. Get a model on this computer in Settings > AI / LLMs, or try again when it is back.')

    // It left between the plan and the request.
    mesh.chunks = []
    mesh.error = Object.assign(new Error('That device is not connected'), { code: 'ERR_NOT_CONNECTED' })
    expect((await rejection(handlers['llm-chat'](own, { messages }))).message).to.equal(module.DEVICE_LEFT)
    // Other pages hear the same words.
    expect((await rejection(handlers['llm-chat'](pageEvent(SITE), { messages }))).message).to.equal(module.DEVICE_LEFT)
  })

  // A split across Studio and Home server lost Home server, and Studio had
  // the model: being told to get it here was wrong.
  it('does not send the person to get a model this computer has when the device running the answer left', async function () {
    const mesh = fakeMesh()
    mesh.chunks = [{ delta: {}, route: ROUTE }, { delta: { content: '1, 2, 3,' } }]
    // The worker says this computer has the answer's model (mesh-worker.js errorOf).
    mesh.error = Object.assign(new Error('A device in the pipeline went away'), { code: 'ERR_PEER_GONE', here: true })
    const { handlers, module } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    await handlers['llm-iterate-next'](own, { id })
    await handlers['llm-iterate-next'](own, { id })
    expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal(module.DEVICE_LEFT_MODEL_HERE)
    expect(module.DEVICE_LEFT_MODEL_HERE).to.equal('The device running this model left, and no other device could carry the answer on. Try again when it is back.')
    expect((await rejection(handlers['llm-chat'](pageEvent(SITE), { messages }))).message).to.equal(module.DEVICE_LEFT_MODEL_HERE)
    // AI Chat links to Settings only for the words that send the person there.
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    const at = page.indexOf('function needsSettings(text) {')
    const needsSettings = new Function(`${page.slice(at, page.indexOf('\n}\n', at) + 2)}; return needsSettings`)() // eslint-disable-line no-new-func
    expect(needsSettings(module.DEVICE_LEFT)).to.equal(true)
    expect(needsSettings(module.DEVICE_LEFT_MODEL_HERE)).to.equal(false)
    expect(needsSettings(module.NO_MODEL)).to.equal(true)
  })

  it('maps the SDK errors it knows, and keeps the rest as they are', function () {
    return loadLLM().then(({ module }) => {
      const err = (code, message = 'x', extra = {}) => Object.assign(new Error(message), { code, ...extra })
      expect(module.friendlyMeshError(err('ERR_PEER_GONE', 'A device in the pipeline went away')).message).to.equal(module.DEVICE_LEFT)
      expect(module.friendlyMeshError(err('ERR_CONTEXT', 'the request exceeds the available context size, try increasing it')).message).to.equal(module.TOO_LONG)
      const other = err('ERR_TOO_LARGE', 'The request is too large to send to another device')
      expect(module.friendlyMeshError(other)).to.equal(other)
      const aborted = err('ERR_ABORTED', 'Stopped')
      expect(module.friendlyMeshError(aborted)).to.equal(aborted)
    })
  })

  it('tells PeerSky\'s own pages how much the model reads at once', async function () {
    const { handlers, env } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    env.settings.aiMesh = { contextLength: 32768 }
    expect((await handlers['llm-model-info'](pageEvent(OWN))).contextTokens).to.equal(32768)
    // Other pages are not told.
    expect(await handlers['llm-model-info'](pageEvent(SITE))).to.not.have.property('contextTokens')
    // A setting that is not a size falls back to the default.
    env.settings.aiMesh = { contextLength: 'big' }
    expect((await handlers['llm-model-info'](pageEvent(OWN))).contextTokens).to.equal(8192)
  })

  it('tells the person to choose a model when there is none anywhere', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    mesh.error = Object.assign(new Error('No model to run: download one or connect a device that has one'), { code: 'ERR_NO_ROUTE' })
    const { handlers, module } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    expect((await rejection(handlers['llm-chat'](own, { messages }))).message).to.equal(module.NO_MODEL)
    expect((await rejection(handlers['llm-complete'](own, { prompt: 'hi' }))).message).to.equal(module.NO_MODEL)
    const { id } = await handlers['llm-chat-stream'](own, { messages })
    expect((await rejection(handlers['llm-iterate-next'](own, { id }))).message).to.equal(module.NO_MODEL)
    const completion = await handlers['llm-complete-stream'](own, { prompt: 'hi' })
    expect((await rejection(handlers['llm-iterate-next'](own, { id: completion.id }))).message).to.equal(module.NO_MODEL)
    expect(module.NO_MODEL).to.match(/^No model yet\. Choose one in Settings > AI/)

    // Any other failure keeps its own words.
    mesh.error = Object.assign(new Error('The connected devices do not have the 18.2 GB this model needs'), { code: 'ERR_NO_ROUTE' })
    expect((await rejection(handlers['llm-chat'](own, { messages }))).message).to.equal('The connected devices do not have the 18.2 GB this model needs')
  })

  it('names the device that has a model but lends nothing now, and why, instead of no model', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    mesh.error = Object.assign(new Error('Studio has a model but is not lending it now: it is on battery'), { code: 'ERR_NO_ROUTE', plan: { cause: 'not-lending', idle: [{ name: 'Studio', why: 'battery' }] } })
    const { handlers, module } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    expect((await rejection(handlers['llm-chat'](own, { messages }))).message).to.equal('Studio has a model but is not lending it now (on battery).')
    // Before a web search too: nothing goes to the web.
    mesh.plan = { ok: false, reason: 'no-model', cause: 'not-lending', idle: [{ name: 'Studio', why: 'off' }, { name: 'Laptop', why: 'off' }], model: null }
    expect((await rejection(handlers['llm-search-stream'](own, { messages }))).message).to.equal('Studio and Laptop have a model but are not lending it now (turned off).')
    // Reasons that differ, or one it does not know, are left out; a name
    // keeps to one line.
    expect(module.notLendingText([{ name: 'Studio', why: 'battery' }, { name: 'Pi', why: 'off' }])).to.equal('Studio and Pi have a model but are not lending it now.')
    expect(module.notLendingText([{ name: 'Evil\nName', why: 'on fire' }])).to.equal('Evil Name has a model but is not lending it now.')
    expect(module.notLendingText([])).to.equal(module.NO_MODEL)
  })

  it('says the only devices with a model are set to Never use, instead of no model', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    mesh.error = Object.assign(new Error('Studio has a model, but you set it to never use'), { code: 'ERR_NO_ROUTE', plan: { cause: 'never-used', idle: [{ name: 'Studio' }] } })
    const { handlers, module } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    expect((await rejection(handlers['llm-chat'](own, { messages }))).message).to.equal('Studio has a model, but you set it to Never use. Change that in Settings > AI / LLMs.')
    mesh.plan = { ok: false, reason: 'no-model', cause: 'never-used', idle: [{ name: 'Studio' }, { name: 'Mini\nMac' }], model: null }
    expect((await rejection(handlers['llm-search-stream'](own, { messages }))).message).to.equal('Studio and Mini Mac have models, but you set them to Never use. Change that in Settings > AI / LLMs.')
    expect(module.neverUsedText([])).to.equal(module.NEVER_USED_NOW)
  })

  it('never names the person\'s devices or folders to a page that is not PeerSky\'s own', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    const { handlers, module } = await loadLLM({ mesh })
    const failed = async (url, error) => {
      mesh.error = error
      const page = pageEvent(url)
      const { id } = await handlers['llm-chat-stream'](page, { messages })
      const completion = await handlers['llm-complete-stream'](page, { prompt: 'hi' })
      const said = [
        (await rejection(handlers['llm-chat'](page, { messages }))).message,
        (await rejection(handlers['llm-complete'](page, { prompt: 'hi' }))).message,
        (await rejection(handlers['llm-iterate-next'](page, { id }))).message,
        (await rejection(handlers['llm-iterate-next'](page, { id: completion.id }))).message
      ]
      expect(new Set(said).size, said.join(' | ')).to.equal(1)
      return said[0]
    }
    const idle = Object.assign(new Error('Studio has a model but lends nothing now: it is on battery'), { code: 'ERR_NO_ROUTE', plan: { cause: 'not-lending', idle: [{ name: 'Studio', why: 'battery' }] } })
    const never = Object.assign(new Error('Studio has a model, but you set it to never use'), { code: 'ERR_NO_ROUTE', plan: { cause: 'never-used', idle: [{ name: 'Studio' }] } })
    const busy = Object.assign(new Error('Studio is short of memory: close some apps there, or pick a smaller model'), { code: 'ERR_BUSY', why: 'memory' })
    const engine = Object.assign(new Error('llama.cpp is not in /Users/ada/Library/Application Support/peersky-browser/ai-mesh/cache/llama'), { code: 'ERR_NO_ENGINE' })
    const nameless = new Error('Studio went quiet')
    const memory = Object.assign(new Error('The connected devices do not have the 18.2 GB this model needs'), { code: 'ERR_NO_ROUTE' })
    for (const url of [SITE, 'peersky://myapps/notes/', 'file:///tmp/a.html', 'http://localhost:8080/']) {
      expect(await failed(url, idle), url).to.equal(module.NOT_LENDING_NOW)
      expect(await failed(url, never), url).to.equal(module.NEVER_USED_NOW)
      expect(await failed(url, busy), url).to.equal(module.DEVICES_BUSY)
      expect(await failed(url, engine), url).to.equal(module.COULD_NOT_ANSWER)
      expect(await failed(url, nameless), url).to.equal(module.COULD_NOT_ANSWER)
      // A plan's own reason names no device.
      expect(await failed(url, memory), url).to.equal(memory.message)
      expect(await failed(url, Object.assign(new Error('No model to run: download one or connect a device that has one'), { code: 'ERR_NO_ROUTE' })), url).to.equal(module.NO_MODEL)
      expect(await failed(url, Object.assign(new Error('AI stopped. It starts again on the next request.'), { code: 'ERR_AI_STOPPED' })), url).to.match(/^AI stopped/)
    }
    for (const text of [module.NOT_LENDING_NOW, module.NEVER_USED_NOW, module.DEVICES_BUSY, module.COULD_NOT_ANSWER]) expect(text).to.not.match(/Studio|\/Users/)
    // PeerSky's own pages still hear which device, and what the engine said.
    for (const url of [OWN, 'peersky://p2p/p2pmd/']) {
      expect(await failed(url, idle), url).to.equal('Studio has a model but is not lending it now (on battery).')
      expect(await failed(url, busy), url).to.equal(busy.message)
      expect(await failed(url, engine), url).to.equal(engine.message)
    }
  })

  it('does not take an app under peersky://myapps for one of PeerSky\'s own by a login in its address', async function () {
    const { handlers } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    for (const url of ['peersky://x@myapps/notes/', 'peersky://x:y@myapps/notes/index.html', 'peersky://myapps:80/notes/']) {
      const page = pageEvent(url)
      expect(await handlers['llm-models'](page), url).to.deep.equal({ builtin: true, selected: '', models: [] })
      expect(await handlers['llm-model-info'](page, { model: 'b'.repeat(64) }), url).to.deep.equal({ model: 'Qwen3.5 0.8B', vision: false })
      const { id } = await handlers['llm-chat-stream'](page, { messages, model: 'b'.repeat(64) })
      const values = await readAll(handlers, page, id)
      expect(values.some((v) => 'route' in v || 'planned' in v), url).to.equal(false)
    }
  })

  it('keeps a question with files, pictures, notes or AI memory on the person\'s own devices', async function () {
    const mesh = fakeMesh()
    const { handlers, env } = await loadLLM({ mesh })
    env.settings.aiMesh = { enabled: true, publicUse: true }
    const picture = [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }]
    const chat = pageEvent(OWN)
    const ask = async (page, args, channel = 'llm-chat-stream') => {
      const before = mesh.chats.length
      const { id } = await handlers[channel](page, args)
      await readAll(handlers, page, id)
      const sent = mesh.chats.slice(before).map((c) => c.request.public)
      expect(new Set(sent).size, 'every request of one question goes the same way').to.equal(1)
      return sent[0]
    }
    // AI Chat: a plain question may go where the person's prompts go. One
    // it marks private (files, lines from memory), or with a picture, may not.
    expect(await ask(chat, { messages })).to.equal(undefined)
    expect(await ask(chat, { messages, private: true })).to.equal(false)
    expect(await ask(chat, { messages: picture })).to.equal(false)
    expect(await ask(chat, { messages, ownOnly: false, public: true })).to.equal(undefined)
    expect(await ask(chat, { messages, private: true, ownOnly: false, public: true })).to.equal(false)
    // Its web search too: the search's own question to the model and the answer.
    expect(await ask(chat, { messages }, 'llm-search-stream')).to.equal(undefined)
    expect(await ask(chat, { messages, private: true }, 'llm-search-stream')).to.equal(false)
    expect(await ask(chat, { messages, files: true, strict: true }, 'llm-search-stream')).to.equal(false)
    // The plan for the Thinking line is made the same way.
    expect(mesh.ownPlans.length).to.be.above(0)
    // P2PMD, PeerPad and PeerSky's other apps: always, with nothing to ask.
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/peerpad/index.html', 'peersky://p2p/wiki/']) {
      const app = pageEvent(url)
      expect(await ask(app, { messages }), url).to.equal(false)
      expect(await ask(app, { prompt: 'hi' }, 'llm-complete-stream'), url).to.equal(false)
      mesh.chats.length = 0
      await handlers['llm-chat'](app, { messages })
      await handlers['llm-complete'](app, { prompt: 'hi' })
      expect(mesh.chats.map((c) => c.request.public), url).to.deep.equal([false, false])
    }
    // Another page's prompts are its own, and go where the person's go; its
    // pictures do not, and it may ask to stay on their devices.
    const site = pageEvent(SITE)
    expect(await ask(site, { messages })).to.equal(undefined)
    expect(await ask(site, { messages: picture })).to.equal(false)
    expect(await ask(site, { messages, private: true })).to.equal(false)
  })

  it('plans P2PMD and PeerPad on the person\'s own devices, and lists them no model only strangers have', async function () {
    const mesh = fakeMesh()
    const { handlers } = await loadLLM({ mesh, llm: { builtinModel: 'qwen3.5-0.8b' } })
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/peerpad/']) {
      mesh.ownPlans.length = 0
      await handlers['llm-model-info'](pageEvent(url))
      expect(mesh.ownPlans, url).to.deep.equal(['qwen3.5-0.8b'])
      expect((await handlers['llm-models'](pageEvent(url))).models.map((m) => m.name), url).to.deep.equal(['Qwen3.5 0.8B', 'Gemma 4 26B'])
    }
    mesh.ownPlans.length = 0
    for (const url of [OWN, 'peersky://settings/llm', SITE]) await handlers['llm-model-info'](pageEvent(url))
    expect(mesh.ownPlans).to.deep.equal([])
    expect((await handlers['llm-models'](pageEvent(OWN))).models.map((m) => m.name)).to.include('gpt oss 20b')
  })

  it('says so when only the public mesh could have answered a question that stays on the person\'s devices', async function () {
    const mesh = fakeMesh()
    mesh.chunks = []
    const { handlers, module, env } = await loadLLM({ mesh })
    const own = pageEvent(OWN)
    const notes = pageEvent('peersky://p2p/p2pmd/')
    const said = async (page, args, channel = 'llm-chat') => (await rejection(handlers[channel](page, args))).message
    for (const words of ['No model to run: download one or connect a device that has one', 'That model is not on this device or any connected one']) {
      mesh.error = Object.assign(new Error(words), { code: 'ERR_NO_ROUTE' })
      // The public mesh off: there is no model, as before.
      env.settings.aiMesh = { enabled: true, publicUse: false }
      expect(await said(notes, { messages })).to.equal(/^No model to run/.test(words) ? module.NO_MODEL : words)
      env.settings.aiMesh = { enabled: true, publicUse: true }
      expect(await said(notes, { messages })).to.equal(module.OWN_ONLY)
      expect(await said(notes, { prompt: 'hi' }, 'llm-complete')).to.equal(module.OWN_ONLY)
      expect(await said(own, { messages, private: true })).to.equal(module.OWN_ONLY)
      // A plain question in AI Chat was not kept from it.
      expect(await said(own, { messages })).to.not.equal(module.OWN_ONLY)
    }
    // Why the person's own devices cannot run it stays in its own words.
    mesh.error = Object.assign(new Error('Studio has a model but lends nothing now'), { code: 'ERR_NO_ROUTE', plan: { cause: 'not-lending', idle: [{ name: 'Studio', why: 'off' }] } })
    expect(await said(notes, { messages })).to.equal('Studio has a model but is not lending it now (turned off).')
    // The AI mesh found that only a stranger's device could run it, a model
    // too big for theirs or one they do not have: said so on every page,
    // never that memory is short.
    mesh.error = Object.assign(new Error('This stays on your own devices, and none of them can run it now'), { code: 'ERR_NO_ROUTE', plan: { cause: 'own-only' } })
    for (const page of [own, notes, pageEvent(SITE)]) expect(await said(page, { messages, private: true })).to.equal(module.OWN_ONLY)
    mesh.plan = { ok: false, reason: 'not-enough-memory', cause: 'own-only', model: { name: 'Open 1B' }, need: { total: 1e9 } }
    expect(await said(own, { messages, private: true }, 'llm-search-stream')).to.equal(module.OWN_ONLY)
    // Before a web search, nothing goes to the web either.
    mesh.plan = { ok: false, reason: 'no-model', model: null }
    expect(await said(own, { messages, private: true }, 'llm-search-stream')).to.equal(module.OWN_ONLY)
    expect(await said(own, { messages }, 'llm-search-stream')).to.equal(module.NO_MODEL)
    expect(module.OWN_ONLY).to.match(/^None of your own devices can answer this now\./)
  })

  it('is there whenever AI is on, and stays quiet while it is off', async function () {
    const { handlers, env, mesh } = await loadLLM()
    expect(await handlers['llm-supported'](pageEvent(SITE))).to.equal(true)
    env.settings.llm.enabled = false
    expect(await handlers['llm-supported'](pageEvent(SITE))).to.equal(false)
    expect((await rejection(handlers['llm-chat'](pageEvent(SITE), { messages }))).message).to.equal('LLM API is disabled')
    expect((await rejection(handlers['llm-chat-stream'](pageEvent(SITE), { messages }))).message).to.equal('LLM API is disabled')
    expect(mesh.chats).to.have.length(0)
  })

  it('stops every answer on its way when AI goes off, and asks nothing more', async function () {
    const mesh = fakeMesh()
    mesh.hang = true
    const { handlers, env } = await loadLLM({ mesh })
    const page = new Page()
    const own = await handlers['llm-chat-stream'](pageEvent(OWN, page), { messages })
    const site = await handlers['llm-chat-stream'](pageEvent(SITE, page), { messages })
    for (const { id } of [own, site]) {
      for (let i = 0; i < 4; i++) {
        const { done, value } = await handlers['llm-iterate-next'](pageEvent(OWN, page), { id })
        if (done || (value?.content ?? value?.delta?.content) === ' there') break
      }
    }
    env.settings.llm.enabled = false
    expect(env.aiListeners).to.have.length(1)
    env.aiListeners[0](false)
    // A stop is told to the page, not thrown: thrown, each one put "Error
    // occurred in handler for 'llm-iterate-next': Error: Stopped" and a
    // stack into PeerSky's log. The preload turns it into the "Stopped" the
    // pages have always heard.
    for (const { id } of [own, site]) {
      expect(await handlers['llm-iterate-next'](pageEvent(OWN, page), { id })).to.deep.equal({ done: true, stopped: true })
      // It is gone, as a stream that ended is.
      expect((await rejection(handlers['llm-iterate-next'](pageEvent(OWN, page), { id }))).message).to.equal('Unknown Iterator')
    }
    const preload = fs.readFileSync(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload.match(/if \(result\?\.stopped\) (?:\{\s+chatStreams\.delete\(localId\)\s+)?throw new Error\('Stopped'\)/g)).to.have.length(2)
    expect((await rejection(handlers['llm-chat-stream'](pageEvent(OWN), { messages }))).message).to.equal('LLM API is disabled')
    expect(await handlers['llm-intent'](pageEvent(OWN), 'draw a cat')).to.deep.equal({ make: null, can: false })
  })

  it('takes the AI switch and the server from the Settings page alone', async function () {
    const { handlers, env } = await loadLLM()
    const saved = { enabled: false, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: true }
    for (const url of [OWN, SITE, 'peersky://settings-evil/', 'peersky://myapps/settings/']) {
      expect(await handlers['llm-update-settings'](pageEvent(url), saved), url).to.deep.equal({ success: false, error: 'Forbidden' })
    }
    for (const bad of [null, 'off', [], { enabled: 'no' }]) {
      expect(await handlers['llm-update-settings'](pageEvent('peersky://settings/llm'), bad)).to.deep.equal({ success: false, error: 'Bad settings' })
    }
    expect(env.settings.llm.enabled).to.equal(true)
  })

  it('tests the connection for the Settings page alone', async function () {
    const { handlers } = await loadLLM()
    for (const url of [OWN, SITE, 'peersky://settings-evil/', 'peersky://myapps/settings/', 'file:///tmp/settings.html']) {
      expect(await handlers['llm-test-connection'](pageEvent(url)), url).to.deep.equal({ success: false, error: 'Forbidden' })
    }
    // The Settings page gets the server's list (none here: nothing listens).
    expect(await handlers['llm-test-connection'](pageEvent('peersky://settings/llm'))).to.deep.equal({ success: true, models: [] })
  })

  it('keeps the engine and model when a Settings page that knows only five fields saves', async function () {
    const { handlers, env, mesh } = await loadLLM({ llm: { builtinModel: 'qwen3.5-0.8b' } })
    const saved = { enabled: true, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: true }
    expect(await handlers['llm-update-settings'](pageEvent('peersky://settings/llm'), saved)).to.deep.equal({ success: true })
    expect(env.settings.llm).to.deep.equal({ provider: 'builtin', builtinModel: 'qwen3.5-0.8b', ...saved, meshMemory: false })
    // The running mesh hears about it; nothing is pulled from Ollama.
    const deadline = performance.now() + 5000
    while (mesh.applied === 0 && performance.now() < deadline) await new Promise((resolve) => setImmediate(resolve))
    expect(mesh.applied).to.equal(1)
  })
})

function startOllama () {
  const seen = []
  const server = http.createServer(async (req, res) => {
    seen.push(`${req.method} ${req.url}`)
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'test-model' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const body = await new Promise((resolve) => {
        let text = ''
        req.on('data', (chunk) => { text += chunk })
        req.on('end', () => resolve(JSON.parse(text)))
      })
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'from Ollama' } }] })}\n`)
        res.end('data: [DONE]\n')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'from Ollama' } }] }))
      return
    }
    res.writeHead(404).end()
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}/`,
      seen,
      close: () => new Promise((resolve) => server.close(resolve))
    }))
  })
}

describe('window.llm on another server', function () {
  let ollama

  beforeEach(async function () { ollama = await startOllama() })
  afterEach(async function () {
    purgeLoaded()
    await ollama.close()
  })

  it('still goes to Ollama, and never to the mesh', async function () {
    // A profile saved before the built-in engine has no provider at all.
    for (const provider of ['custom', undefined]) {
      const { handlers, mesh } = await loadLLM({ llm: { provider, baseURL: ollama.origin, model: 'test-model' } })
      const own = pageEvent(OWN)
      expect(await handlers['llm-chat'](own, { messages })).to.deep.equal({ role: 'assistant', content: 'from Ollama' })
      const { id } = await handlers['llm-chat-stream'](own, { messages })
      expect(await readAll(handlers, own, id)).to.deep.equal([{ content: 'from Ollama' }])
      expect(await handlers['llm-model-info'](own)).to.deep.equal({ model: 'test-model', vision: false })
      expect(mesh.chats, String(provider)).to.have.length(0)
      expect(mesh.plans, String(provider)).to.have.length(0)
    }
    expect(ollama.seen).to.include('POST /v1/chat/completions')
  })
})

describe('AI Chat: what the model info tells it of the context', function () {
  // How much the model reads at once, for which files fit. The hint to raise
  // Context length went with the note under a question that said it.
  it('says what the model reads at once, and no more than that', function () {
    const src = fs.readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(src).to.include('info.contextTokens = contextTokensOf(settings)')
    expect(src).to.not.include('moreContext')
    expect(src).to.not.include('readModelIndex')
  })
})

describe('AI Chat: the model named while it thinks is the one planned for that chat', function () {
  afterEach(purgeLoaded)

  it('plans with the chat\'s own messages and says the route before the answer starts', async function () {
    const { handlers, mesh } = await loadLLM()
    const own = pageEvent(OWN)
    const asked = [{ role: 'user', content: 'Compare three database designs for a ledger, with trade-offs.' }]
    const { id } = await handlers['llm-chat-stream'](own, { messages: asked })
    const values = []
    for (;;) {
      const { done, value } = await handlers.raw(own, { id })
      if (done) break
      values.push(value)
    }
    // First the plan for this chat, then the answer with the route it took.
    expect(values[0]).to.deep.equal({ planned: ROUTE })
    expect(values[1]).to.deep.equal({ route: ROUTE })
    // The plan was asked with what the chat is asked with, and the same model.
    expect(mesh.planned).to.have.length(1)
    expect(mesh.planned[0].model).to.equal(mesh.chats[0].request.model)
    expect(mesh.planned[0].messages).to.deep.equal(mesh.chats[0].request.body.messages)
    expect(mesh.planned[0].messages.at(-1)).to.deep.equal(asked[0])
  })

  it('is for AI Chat only, and an answer comes even when no plan can be made', async function () {
    const { handlers, mesh } = await loadLLM()
    // Another of PeerSky's own pages reads its stream as before.
    const pad = pageEvent('peersky://p2p/p2pmd/')
    const first = await handlers['llm-chat-stream'](pad, { messages })
    expect((await handlers.raw(pad, { id: first.id })).value).to.deep.equal({ route: ROUTE })
    const site = pageEvent(SITE)
    const second = await handlers['llm-chat-stream'](site, { messages })
    expect((await handlers.raw(site, { id: second.id })).value).to.not.have.any.keys('planned', 'route')
    expect(mesh.planned).to.have.length(0)
    // A page cannot ask for it either.
    const third = await handlers['llm-chat-stream'](pad, { messages, plan: true })
    expect((await handlers.raw(pad, { id: third.id })).value).to.deep.equal({ route: ROUTE })
    mesh.plan = new Error('no plan')
    const own = pageEvent(OWN)
    const fourth = await handlers['llm-chat-stream'](own, { messages })
    expect((await handlers.raw(own, { id: fourth.id })).value).to.deep.equal({ route: ROUTE })
  })

  it('passes the question a reply answers to the search, and that it is a reply to the map, bounded', async function () {
    const { handlers, search } = await loadLLM()
    const own = pageEvent(OWN)
    const asked = [{ role: 'user', content: 'Plan a day hike for me.' }, { role: 'assistant', content: 'Where are you?' }, { role: 'user', content: 'Near Pune, this Sunday' }]
    const first = await handlers['llm-search-stream'](own, { messages: asked, strict: true, about: 'Plan a day hike for me.' })
    await readAll(handlers, own, first.id)
    expect(search.calls.at(-1)).to.include({ strict: true, about: 'Plan a day hike for me.' })
    for (const bad of [42, null, { text: 'x' }]) {
      const { id } = await handlers['llm-search-stream'](own, { messages: asked, strict: true, about: bad })
      await readAll(handlers, own, id)
      expect(search.calls.at(-1).about).to.equal('')
    }
    const long = await handlers['llm-search-stream'](own, { messages: asked, strict: true, about: 'x'.repeat(5000) })
    await readAll(handlers, own, long.id)
    expect(search.calls.at(-1).about).to.have.length(400)
    const src = fs.readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(src).to.include('return (await webMediaFor()).map(question.slice(0, 400), { reply: options?.reply === true })')
    const preload = fs.readFileSync(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.include("webMap: (question, options) => ipcRenderer.invoke('llm-web-map', typeof question === 'string' ? question.slice(0, 400) : '', { reply: options?.reply === true }),")
  })

  it('says it for a web search\'s answer too, planned with the pages it read', async function () {
    const { handlers, mesh } = await loadLLM()
    const own = pageEvent(OWN)
    const { id } = await handlers['llm-search-stream'](own, { messages: [{ role: 'user', content: 'What is the latest news about the Mars mission?' }] })
    const values = []
    for (;;) {
      const { done, value } = await handlers.raw(own, { id })
      if (done) break
      values.push(value)
    }
    const at = values.findIndex((v) => v.planned)
    expect(values[at]).to.deep.equal({ planned: ROUTE })
    expect(values[at + 1]).to.deep.equal({ route: ROUTE })
    // Once, for the answer: not for the search words.
    expect(mesh.planned).to.have.length(1)
    expect(mesh.planned[0].messages[0]).to.deep.equal({ role: 'system', content: 'sources' })
  })
})
