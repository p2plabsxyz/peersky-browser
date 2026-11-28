/**
 * Export PDF prints the page's HTML in a window nobody sees
 * (src/pages/p2p/p2pmd/pdf-export-ipc.js). Through real Electron: what that
 * window may load while it prints. A note or a chat holds words from other
 * people and from the web, and the window got them as one data: address. A
 * frame, object or embed in them that pointed at a page on this computer
 * (http://127.0.0.1) was loaded and printed into the PDF, and a refresh tag
 * took the whole window there. A document over 2 MB never loaded at all. The
 * window now gets the HTML at an address of its own, once, under a policy.
 */

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, rm } from 'fs/promises'
import { spawn } from 'child_process'
import electronPath from 'electron'

const RESULT_PREFIX = '__PEERSKY_RESULT__'

function runHarness (userDataDir, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const harness = path.resolve('test/integration/p2pmd-pdf-export-harness.mjs')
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

describe('P2PMD Export PDF: what the print window loads', function () {
  this.timeout(120000)

  let userDataDir
  let result

  before(async function () {
    userDataDir = await mkdtemp(path.join(os.tmpdir(), 'peersky-pdf-export-'))
    result = await runHarness(userDataDir)
    if (result.error) throw new Error(result.error)
  })

  after(async function () {
    if (userDataDir) await rm(userDataDir, { recursive: true, force: true })
  })

  it('loads no frame, object or embed, from a local file or from http://127.0.0.1', function () {
    for (const part of ['iframe', 'object', 'embed', 'iframe-in-srcdoc', 'picture-in-data-frame.png']) {
      expect(result.now.asked, part).to.not.include(`/now/${part}`)
    }
    // The local page asks the service for a picture when anything shows it.
    expect(result.fileShown).to.deep.equal(['/a-local-file-was-shown.png'])
    expect(result.now.asked).to.not.include('/a-local-file-was-shown.png')
  })

  it('runs no script and stays on its document', function () {
    expect(result.now.asked).to.not.include('/now/script')
    expect(result.now.asked).to.not.include('/now/handler')
    expect(result.now.asked).to.not.include('/now/refresh')
  })

  it('asks this computer for nothing but the pictures, which print as before', function () {
    expect(result.now.asked).to.deep.equal(['/now/no-picture', '/now/picture.png'])
    expect(result.now.pdf).to.equal('%PDF-')
    expect(result.now.complete).to.equal(true)
    expect(result.now.pages).to.equal(1)
    // The picture from the service and the one inline, 40 by 30 each.
    expect(result.now.pictures.filter((size) => size === '40x30')).to.have.length(2)
  })

  it('prints no picture from a local file', function () {
    // The local picture is 60 by 40.
    expect(result.now.pictures).to.not.include('60x40')
  })

  it('serves the document once, at an address no other page can guess', function () {
    expect(result.addresses).to.deep.equal(['p2pmd-print://export/<64 hex>'])
    expect(result.again).to.equal(404)
    expect(result.windowsLeft).to.equal(0)
  })

  // The same parts as one data: address in a plain print window. It is here
  // to show that the service hears of every part that loads.
  it('is not how it was: a frame and an object reached http://127.0.0.1, and a refresh tag took the window there', function () {
    expect(result.before.asked).to.include.members(['/before/iframe', '/before/object'])
    expect(result.before.endedAt).to.equal('/before/refresh')
    expect(result.before.asked).to.not.include('/a-local-file-was-shown.png')
  })

  it('goes on with what has come when a picture never arrives', function () {
    expect(result.slow.asked).to.deep.equal(['/never.png'])
    expect(result.slow.complete).to.equal(false)
    expect(result.slow.ms).to.be.within(1400, 30000)
    expect(result.slow.pages).to.equal(1)
    expect(result.slow.pictures).to.include('40x30')
    expect(result.slow.windowsLeft).to.equal(0)
  })

  it('prints a note with big pictures inline, several times what an address holds', function () {
    expect(result.big.htmlBytes).to.be.above(5 * 1024 * 1024)
    expect(result.big.pictures).to.deep.equal(['1100x800', '1100x800', '1100x800'])
    expect(result.big.pages).to.be.at.least(3)
    expect(result.big.pdfBytes).to.be.above(1024 * 1024)
  })
})
