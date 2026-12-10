/**
 * A paper in P2PMD's preview is laid out in pages, and a paragraph that does
 * not fit is split between two. Through real Electron: the split kept only the
 * paragraph's words, so a figure at a page break lost its picture, and links,
 * bold, code and math there became plain text. Math is never cut in half, and
 * a picture stays with its caption. Export PDF prints the very pages the
 * preview shows: a wide table ran over the next column in the preview while
 * the PDF had it fit, and the PDF had other page breaks.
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
    const harness = path.resolve('test/integration/p2pmd-paper-pages-harness.mjs')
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

describe('P2PMD paper pages', function () {
  this.timeout(120000)

  let userDataDir
  let result

  before(async function () {
    userDataDir = await mkdtemp(path.join(os.tmpdir(), 'peersky-p2pmd-pages-'))
    result = await runHarness(userDataDir)
    if (result.error) throw new Error(result.error)
  })

  after(async function () {
    if (userDataDir) await rm(userDataDir, { recursive: true, force: true })
  })

  it('splits paragraphs over pages', function () {
    expect(result.pages).to.be.above(3)
    expect(result.paragraphs.pages).to.be.above(result.paragraphs.source)
  })

  it('keeps every word, once and in order', function () {
    expect(result.words.source).to.be.above(2000)
    expect(result.words.same, JSON.stringify(result.words.at)).to.equal(true)
  })

  it('keeps every picture, with its caption', function () {
    expect(result.pictures.source).to.equal(18)
    expect(result.pictures.pages).to.equal(18)
    expect(result.captioned).to.equal(18)
  })

  it('keeps links, bold, italics and code', function () {
    expect(result.links).to.equal(true)
    expect(result.bold).to.equal(true)
    expect(result.italic).to.equal(true)
    expect(result.code).to.equal(true)
  })

  it('prints the very pages the preview shows', function () {
    expect(result.printedPages).to.equal(result.pages)
    expect(result.pdfPages).to.equal(result.pages)
  })

  it('keeps every table, picture and line to its column', function () {
    expect(result.tables).to.be.above(1)
    expect(result.spills).to.deep.equal([])
  })

  it('never cuts math in half', function () {
    expect(result.math.source).to.equal(36)
    expect(result.math.same).to.equal(true)
  })
})
