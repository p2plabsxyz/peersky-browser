// What the programs PeerSky starts for AI get of its environment: the
// engine's worker, the voice worker, sd-cli and the unpack tools. They used
// to get nearly all of it, an AWS key or a GitHub token included.

import { expect } from 'chai'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { MESH_WORKER_PASS, engineEnv, workerEnv } from '../../src/llm/child-env.js'

const SECRET = 'scratch-secret-7f3a'
const PARENT = {
  PATH: process.env.PATH,
  HOME: '/h',
  LANG: 'en_US.UTF-8',
  VK_ICD_FILENAMES: '/etc/vulkan/icd.d/x.json',
  AWS_SECRET_ACCESS_KEY: SECRET,
  GITHUB_TOKEN: SECRET,
  OPENAI_API_KEY: SECRET,
  ANTHROPIC_API_KEY: SECRET,
  NPM_TOKEN: SECRET,
  MY_SERVICE_PASSWORD: SECRET,
  SSH_AUTH_SOCK: '/tmp/agent.' + SECRET,
  HTTPS_PROXY: `http://me:${SECRET}@proxy.example.com:8080`,
  DATABASE_URL: `postgres://me:${SECRET}@db.example.com/x`,
  NODE_OPTIONS: '--require /tmp/' + SECRET,
  ELECTRON_ENABLE_LOGGING: '1',
  LLAMA_ARG_HOST: '0.0.0.0',
  HF_TOKEN: 'hf_' + SECRET,
  HF_ENDPOINT: 'https://mirror.example.com'
}

describe('AI programs: the environment they are started with', function () {
  it('gives a program that only computes nothing that holds a secret, and keeps what a GPU driver reads', async function () {
    const env = await engineEnv(PARENT)
    expect(env).to.deep.equal({ PATH: process.env.PATH, HOME: '/h', LANG: 'en_US.UTF-8', VK_ICD_FILENAMES: '/etc/vulkan/icd.d/x.json' })
    expect(JSON.stringify(env)).to.not.include(SECRET)
  })

  it('runs a worker as plain Node, with no secret but the names it truly needs', async function () {
    const voice = await workerEnv(PARENT)
    expect(voice.ELECTRON_RUN_AS_NODE).to.equal('1')
    expect(JSON.stringify(voice)).to.not.include(SECRET)
    expect(voice).to.not.have.any.keys('NODE_OPTIONS', 'ELECTRON_ENABLE_LOGGING', 'LLAMA_ARG_HOST', 'HF_TOKEN')
    // The engine's worker downloads models for the person: their Hugging
    // Face token and mirror go along, and nothing else that is secret.
    const mesh = await workerEnv(PARENT, { pass: MESH_WORKER_PASS })
    expect(mesh.HF_TOKEN).to.equal('hf_' + SECRET)
    expect(mesh.HF_ENDPOINT).to.equal('https://mirror.example.com')
    expect(mesh.ELECTRON_RUN_AS_NODE).to.equal('1')
    const { HF_TOKEN, ...rest } = mesh
    expect(HF_TOKEN).to.be.a('string')
    expect(JSON.stringify(rest)).to.not.include(SECRET)
    expect(mesh).to.not.have.any.keys('AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'HTTPS_PROXY', 'NODE_OPTIONS', 'LLAMA_ARG_HOST')
  })

  it('a secret in the parent does not reach a child started with it', async function () {
    const env = await engineEnv(PARENT)
    const out = await new Promise((resolve, reject) => {
      execFile(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { env }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
    })
    expect(out).to.not.include(SECRET)
    expect(JSON.parse(out).HOME).to.equal('/h')
  })

  it('is what every program under src/llm is started with', function () {
    const read = (file) => fs.readFileSync(new URL('../../src/llm/' + file, import.meta.url), 'utf8')
    expect(read('mesh.js')).to.include('const env = await workerEnv(process.env, { pass: MESH_WORKER_PASS })')
    expect(read('voice/index.js')).to.include('env: await workerEnv()')
    expect(read('image/engine.js')).to.include('const env = await childEnv()')
    expect(read('image/engine.js')).to.include('return engineEnv(base)')
    expect(read('image/binaries.js')).to.include("const child = spawn(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })")
    // No program is started with the whole of process.env any more.
    for (const file of ['mesh.js', 'voice/index.js', 'image/engine.js', 'image/binaries.js', 'mesh-worker.js']) {
      expect(read(file), file).to.not.match(/env: \{ \.\.\.process\.env/)
      for (const call of read(file).match(/\b(?:spawn|fork|execFile)\([^\n]*\{[^\n]*\}/g) || []) expect(call, file).to.match(/\benv\b/)
    }
  })
})
