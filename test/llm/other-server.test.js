// Another server in Settings > AI / LLMs: llama.cpp's llama-server, given
// with /v1 or without, next to Ollama. The stubs answer as llama-server
// b12063 and Ollama do.

import { expect } from 'chai'
import http from 'http'
import esmock from 'esmock'

const SETTINGS = 'peersky://settings/llm'
const GGUF = '/models/Qwen3.5-0.8B-Q4_0.gguf'
const messages = [{ role: 'user', content: 'hi' }]

function pageEvent (url) {
  return { senderFrame: { url }, sender: { isDestroyed: () => false, send () {} } }
}

function readBody (req) {
  return new Promise((resolve) => {
    let text = ''
    req.on('data', (chunk) => { text += chunk })
    req.on('end', () => resolve(text ? JSON.parse(text) : null))
  })
}

async function answer (req, res, text) {
  const body = await readBody(req)
  if (body.stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n`)
    res.end('data: [DONE]\n')
    return
  }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }))
}

function serve (routes) {
  const seen = []
  const keys = {}
  const server = http.createServer(async (req, res) => {
    const route = `${req.method} ${req.url}`
    seen.push(route)
    keys[route] = req.headers.authorization || null
    if (routes[route]) return routes[route](req, res)
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 404, message: 'File Not Found', type: 'not_found_error' } }))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      seen,
      keys,
      close: () => new Promise((resolve) => server.close(resolve))
    }))
  })
}

// llama-server has the OpenAI API alone, at / and at /v1.
function llamaServer () {
  const models = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ models: [{ name: GGUF, model: GGUF }], object: 'list', data: [{ id: GGUF, object: 'model', owned_by: 'llamacpp' }] }))
  }
  const chat = (req, res) => answer(req, res, 'from llama-server')
  return serve({ 'GET /v1/models': models, 'GET /models': models, 'POST /v1/chat/completions': chat, 'POST /chat/completions': chat })
}

function ollama () {
  return serve({
    'GET /api/tags': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'test-model:latest' }] }))
    },
    'POST /api/pull': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n')
      res.end(JSON.stringify({ status: 'success' }) + '\n')
    },
    'POST /v1/chat/completions': (req, res) => answer(req, res, 'from Ollama')
  })
}

async function loadLLM (llm) {
  const handlers = {}
  const dialogs = []
  const env = { settings: { llm: { enabled: true, provider: 'custom', builtinModel: '', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: false, ...llm } } }
  const module = await esmock.strict.p('../../src/llm/index.js', {
    electron: {
      ipcMain: { handle (name, fn) { handlers[name] = fn } },
      dialog: { showMessageBox: async (options) => { dialogs.push(options.title); return { response: 1 } } },
      shell: { openExternal: async () => {} }
    },
    '../../src/settings-manager.js': {
      default: {
        get settings () { return env.settings },
        async saveSettings () {},
        async loadSettings () { return env.settings },
        onAiChange () {}
      }
    },
    '../../src/llm/access.js': { mayUseLLM: async () => true },
    '../../src/llm/mesh.js': { applyAiMeshSettings: async () => {} }
  })
  return { llm: module, handlers, dialogs, env }
}

async function collect (iterable) {
  let text = ''
  for await (const chunk of iterable) text += chunk.content
  return text
}

const save = (llm) => ({ enabled: true, provider: 'custom', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: false, ...llm })

describe('Another server', function () {
  let server

  afterEach(async function () {
    await server?.close()
    server = null
  })

  describe('with llama-server', function () {
    beforeEach(async function () {
      server = await llamaServer()
    })

    it('chats at /v1/chat/completions, with /v1 in the Server URL or without', async function () {
      for (const suffix of ['', '/', '/v1', '/v1/', '/V1']) {
        server.seen.length = 0
        const { llm, dialogs } = await loadLLM({ baseURL: server.origin + suffix })
        expect(await collect(llm.chatStream({ messages })), suffix).to.equal('from llama-server')
        expect(await llm.chat({ messages }), suffix).to.deep.equal({ role: 'assistant', content: 'from llama-server' })
        const chats = server.seen.filter((route) => route.startsWith('POST'))
        expect(chats, suffix).to.deep.equal(['POST /v1/chat/completions', 'POST /v1/chat/completions'])
        expect(dialogs).to.deep.equal([])
      }
    })

    it("lists the server's models for the Settings page", async function () {
      for (const suffix of ['', '/v1']) {
        const { handlers } = await loadLLM({ baseURL: server.origin + suffix })
        expect(await handlers['llm-test-connection'](pageEvent(SETTINGS)), suffix).to.deep.equal({ success: true, models: [{ name: GGUF }] })
      }
      expect(server.seen).to.include('GET /v1/models')
    })

    it('saves the server without pulling a model from it', async function () {
      const { handlers, env, dialogs } = await loadLLM({ baseURL: 'http://127.0.0.1:11434/' })
      expect(await handlers['llm-update-settings'](pageEvent(SETTINGS), save({ baseURL: `${server.origin}/v1` }))).to.deep.equal({ success: true })
      expect(env.settings.llm.baseURL).to.equal(`${server.origin}/v1`)
      expect(server.seen.some((route) => route.includes('/api/pull'))).to.equal(false)
      expect(dialogs).to.deep.equal([])
    })

    it('sends the API key with the models and chats, not to the look for Ollama', async function () {
      const { llm, handlers } = await loadLLM({ baseURL: `${server.origin}/v1`, apiKey: 'sk-test' })
      await handlers['llm-test-connection'](pageEvent(SETTINGS))
      await llm.chat({ messages })
      expect(server.keys).to.deep.equal({
        'GET /api/tags': null,
        'GET /v1/models': 'Bearer sk-test',
        'POST /v1/chat/completions': 'Bearer sk-test'
      })
    })

    it("keeps only the names in the server's list", async function () {
      await server.close()
      server = await serve({ 'GET /v1/models': (req, res) => res.end(JSON.stringify({ data: [{ id: 7 }, null, { id: '' }, { id: '<b>x</b>' }] })) })
      const { handlers } = await loadLLM({ baseURL: server.origin })
      expect(await handlers['llm-test-connection'](pageEvent(SETTINGS))).to.deep.equal({ success: true, models: [{ name: '<b>x</b>' }] })
    })
  })

  describe('with Ollama', function () {
    beforeEach(async function () {
      server = await ollama()
    })

    it('finds, pulls and chats where Ollama answers, also with /v1 in the Server URL', async function () {
      for (const suffix of ['/', '/v1']) {
        server.seen.length = 0
        const { llm, handlers } = await loadLLM({ baseURL: server.origin + suffix, model: 'test-model' })
        expect(await collect(llm.chatStream({ messages })), suffix).to.equal('from Ollama')
        expect(await handlers['llm-test-connection'](pageEvent(SETTINGS)), suffix).to.deep.equal({ success: true, models: [{ name: 'test-model:latest' }] })
        expect(await handlers['llm-update-settings'](pageEvent(SETTINGS), save({ baseURL: server.origin + suffix, model: 'new-model' })), suffix).to.deep.equal({ success: true })
        expect([...new Set(server.seen)], suffix).to.deep.equal(['GET /api/tags', 'POST /v1/chat/completions', 'POST /api/pull'])
      }
    })

    it('says a model Ollama does not have is not installed', async function () {
      const { llm } = await loadLLM({ baseURL: server.origin, model: 'other-model' })
      const error = await collect(llm.chatStream({ messages })).then(() => null, (err) => err)
      expect(error?.message).to.contain("Model 'other-model' is not installed")
    })
  })

  it('takes a Server URL that starts with http:// or https:// alone', async function () {
    const { handlers, env } = await loadLLM({ baseURL: 'http://127.0.0.1:9/' })
    for (const baseURL of ['127.0.0.1:8080/v1', 'localhost:8080', 'file:///etc/hosts', 'javascript:alert(1)', '']) {
      expect(await handlers['llm-update-settings'](pageEvent(SETTINGS), save({ baseURL })), baseURL).to.deep.equal({ success: false, error: 'The server URL must start with http:// or https://' })
    }
    expect(env.settings.llm.baseURL).to.equal('http://127.0.0.1:9/')
    // Turned off, or on the built-in engine, the field is not used.
    expect(await handlers['llm-update-settings'](pageEvent(SETTINGS), save({ enabled: false, baseURL: 'localhost:8080' }))).to.deep.equal({ success: true })
    expect(await handlers['llm-update-settings'](pageEvent(SETTINGS), save({ provider: 'builtin', baseURL: 'localhost:8080' }))).to.deep.equal({ success: true })
  })

  it('offers to install Ollama only when Ollama on this computer cannot be reached', async function () {
    server = await serve({})
    const closed = server.origin
    await server.close()
    server = null
    const { handlers, dialogs } = await loadLLM({ baseURL: `${closed}/v1` })
    expect(await handlers['llm-test-connection'](pageEvent(SETTINGS))).to.deep.equal({ success: true, models: [] })
    expect(dialogs).to.deep.equal([])
  })
})
