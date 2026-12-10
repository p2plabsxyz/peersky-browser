// An agent's loop runs in the main process and the AI mesh in its worker.
// Only the model's turns cross, through the bridge the SDK describes: the
// near side is src/llm/mesh.js aiMeshAgentChat, the far side the worker's
// agentTurn over the SDK's agentChat. Here both halves are the real code,
// the worker a real process, on the fake SDK the worker tests use. What
// must hold: whatever is sent across, the mesh is asked for an agent's
// turn that never goes to the public mesh; every event comes back as it
// was; and a turn whose route does not say it was kept private ends the
// run before any tool runs.

import { expect } from 'chai'
import { fork } from 'child_process'
import { mkdir, mkdtemp, readFile, rm } from 'fs/promises'
import os from 'os'
import path from 'path'
import esmock from 'esmock'
import { runAgent } from '@p2plabs/peer-llm/agent'
import { AI_MESH_DEFAULTS } from '../../src/llm/mesh-settings.js'

const REGISTER = new URL('./fixtures/peer-llm/register.mjs', import.meta.url).href
const loaded = []

async function loadMesh ({ llm = {} } = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-agent-bridge-'))
  // Where the fake SDK writes what it was asked.
  await mkdir(path.join(userData, 'ai-mesh'), { recursive: true })
  const children = []
  const env = { settings: { llm: { enabled: true, provider: 'builtin', builtinModel: '', ...llm }, aiMesh: { ...AI_MESH_DEFAULTS, enabled: false, api: false } } }
  const mesh = await esmock.strict.p('../../src/llm/mesh.js', {
    // The real worker, as mesh.js forks it, with the hook that puts the
    // fake SDK in place of '@p2plabs/peer-llm/node'.
    child_process: {
      fork (modulePath, args, options) {
        const child = fork(modulePath, args, { ...options, execArgv: ['--import', REGISTER] })
        children.push(child)
        return child
      }
    },
    electron: {
      app: { getPath: () => userData, isPackaged: false, getVersion: () => '1.0.0' },
      ipcMain: { handle () {} },
      powerMonitor: { isOnBatteryPower: () => false, on () {} },
      clipboard: { readText: () => '' },
      dialog: {},
      webContents: { getAllWebContents: () => [] }
    },
    '../../src/settings-manager.js': { default: { get settings () { return env.settings }, onAiChange () {} } },
    '../../src/logger.js': { createLogger: () => ({ debug () {}, info () {}, warn () {}, error () {} }) },
    '../../src/llm/image/ipc.js': {},
    '../../src/llm/memory.js': { sharedMemory: async () => [] }
  })
  const m = {
    mesh,
    env,
    userData,
    children,
    // What the fake SDK's mesh was asked, in order.
    async asked (call) {
      const text = await readFile(path.join(userData, 'ai-mesh', 'sdk.jsonl'), 'utf8').catch(() => '')
      return text.split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.call === call).map((entry) => entry.args[0])
    }
  }
  loaded.push(m)
  return m
}

async function all (events) {
  const out = []
  for (;;) {
    const { value, done } = await events.next()
    if (done) return { events: out, final: value }
    out.push(value)
  }
}

describe('the bridge an agent\'s turns cross to the AI mesh', function () {
  this.timeout(30000)

  afterEach(async function () {
    for (const m of loaded) {
      await m.mesh.shutdownAiMesh().catch(() => {})
      for (const child of m.children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      esmock.purge(m.mesh)
      await rm(m.userData, { recursive: true, force: true })
    }
    loaded.length = 0
  })

  it('asks the mesh for an agent\'s turn whatever came across, and gives every event back as it was', async function () {
    const m = await loadMesh()
    // A request that tries to be let out to the public mesh, with fields a turn does not have.
    const request = { model: 'auto', body: { messages: [{ role: 'user', content: 'hello' }] }, agent: false, public: true, local: true, kind: 'completion', share: { enabled: true } }
    const { events, final } = await all(m.mesh.aiMeshAgentChat(request))
    expect(events).to.deep.equal([
      { delta: {}, route: { mode: 'delegate', executorName: 'This Mac', stages: [], agent: true, local: true } },
      { delta: { content: 'Hi' } },
      { delta: { content: ' there' } }
    ])
    expect(final).to.deep.equal({ finish_reason: 'stop', usage: { completion_tokens: 2 } })
    expect(await m.asked('chat')).to.deep.equal([{ model: 'auto', body: request.body, local: true, agent: true, public: false }])
  })

  it('carries a whole run: the SDK\'s loop here, the mesh there, the route\'s mark all the way back', async function () {
    const m = await loadMesh()
    const run = runAgent(m.mesh.aiMeshAgentChat, { messages: [{ role: 'user', content: 'hello' }], tools: [] })
    const { final } = await all(run)
    expect(final.content).to.equal('Hi there')
    expect(final.route).to.deep.include({ agent: true, local: true })
    const [asked] = await m.asked('chat')
    expect(asked).to.deep.include({ agent: true, public: false })
    expect(asked.local).to.equal(undefined)
  })

  it('ends the run when the mesh does not say the turn was kept private, before any tool runs', async function () {
    const m = await loadMesh()
    let ran = 0
    const tools = [{ name: 'list_notes', description: 'List the notes.', parameters: { type: 'object', properties: {} }, writes: false, run: async () => { ran++; return 'none' } }]
    const run = runAgent(m.mesh.aiMeshAgentChat, { messages: [{ role: 'user', content: 'unmarked' }], tools, retries: 0 })
    let error = null
    await all(run).catch((e) => { error = e })
    expect(error?.code).to.equal('ERR_NOT_AGENT_ROUTE')
    expect(ran).to.equal(0)
  })

  it('stops the turn in the worker when the run is stopped, or its reader leaves', async function () {
    const m = await loadMesh()
    const controller = new AbortController()
    const turn = m.mesh.aiMeshAgentChat({ body: { messages: [{ role: 'user', content: 'wait' }] } }, { signal: controller.signal })
    expect((await turn.next()).value.route.agent).to.equal(true)
    expect((await turn.next()).value).to.deep.equal({ delta: { content: 'thinking' } })
    const pending = turn.next().catch((e) => e)
    controller.abort()
    expect((await pending).code).to.equal('ERR_ABORTED')
    const other = m.mesh.aiMeshAgentChat({ body: { messages: [{ role: 'user', content: 'wait' }] } })
    await other.next()
    await other.next()
    await other.return()
    const deadline = Date.now() + 5000
    while ((await m.asked('chat stopped')).length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await m.asked('chat stopped')).to.deep.equal([true, true])
  })

  it('gives the mesh\'s errors back with their codes', async function () {
    const m = await loadMesh()
    let error = null
    await all(m.mesh.aiMeshAgentChat({ body: { messages: [{ role: 'user', content: 'fail' }] } })).catch((e) => { error = e })
    expect(error).to.include({ code: 'ERR_NO_ROUTE', message: 'No model to run: download one or connect a device that has one' })
  })

  it('picks an agent\'s model where the mesh is: on the person\'s own devices, never a stranger\'s', async function () {
    const m = await loadMesh()
    const auto = await m.mesh.aiMeshAgentModel({ name: 'Reading list' })
    expect(auto.ok).to.equal(true)
    // The fake mesh's third model is only on a stranger's device.
    expect(auto.model).to.not.equal('f'.repeat(64))
    const here = await m.mesh.aiMeshAgentModel({ name: 'Reading list', model: { kind: 'device' } })
    expect(here).to.deep.include({ ok: true, model: 'a'.repeat(64), local: true })
    for (const plan of await m.asked('plan')) expect(plan).to.deep.include({ agent: true, public: false })
  })

  it('does not start for an agent while AI is off', async function () {
    const m = await loadMesh({ llm: { enabled: false } })
    let error = null
    await all(m.mesh.aiMeshAgentChat({ body: { messages: [{ role: 'user', content: 'hello' }] } })).catch((e) => { error = e })
    expect(error?.code).to.equal('ERR_AI_OFF')
    expect(m.children.length).to.equal(0)
  })
})
