/**
 * A tab that gets its history back (after a restart, reopened, woken from
 * sleep or moved to another window) tells a site the same about the browser as
 * a new tab does, through real Electron. Electron alone leaves it with an
 * empty navigator.userAgentData and no sec-ch-ua headers for as long as it is
 * open, and a shop's payment form did not work in such a tab.
 */

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, rm } from 'fs/promises'
import { spawn } from 'child_process'
import electronPath from 'electron'

const RESULT_PREFIX = '__PEERSKY_RESULT__'

function runHarness (userDataDir, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const harness = path.resolve('test/integration/restored-tab-identity-harness.mjs')
    const env = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(electronPath, [harness, '--user-data', userDataDir], {
      cwd: path.resolve('.'),
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error(`Harness timed out\nstdout=${stdout}\nstderr=${stderr}`))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', () => {
      clearTimeout(timer)
      const line = stdout.split(/\r?\n/).find((text) => text.startsWith(RESULT_PREFIX))
      if (!line) return reject(new Error(`Harness gave no result\nstdout=${stdout}\nstderr=${stderr}`))
      resolve(JSON.parse(line.slice(RESULT_PREFIX.length)))
    })
  })
}

describe('what a restored tab says about the browser', function () {
  this.timeout(120000)

  let userDataDir
  let result

  before(async function () {
    userDataDir = await mkdtemp(path.join(os.tmpdir(), 'peersky-restored-tab-'))
    result = await runHarness(userDataDir)
    if (result.error) throw new Error(result.error)
  })

  after(async function () {
    if (userDataDir) await rm(userDataDir, { recursive: true, force: true })
  })

  it('is what a new tab says', () => {
    expect(result.told.new.brands).to.not.deep.equal([])
    expect(result.told.new.headers).to.not.include(null)
    expect(result.told.restored).to.deep.equal(result.told.new)
  })

  it('does not cost it its history, or a second load of its page', () => {
    expect(result.canGoBack).to.equal(true)
    expect(result.loads).to.deep.equal({ host: 1, new: 1, restored: 1 })
  })
})
