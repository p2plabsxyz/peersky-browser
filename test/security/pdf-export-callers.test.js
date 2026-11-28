// Export PDF shows a Save dialog and writes a file. Its channel answered any
// page, and the preload handed it to every internal page and to every
// hyper://, ipfs://, ipns:// and hs:// page, so such a page could put a Save
// dialog on the screen and write a PDF of its own making. Only PeerSky's own
// P2P apps get it now, and the main process checks the caller and what it
// sends (src/pages/p2p/p2pmd/pdf-export-ipc.js).

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, readFile } from 'fs/promises'
import esmock from 'esmock'

const P2PMD = 'peersky://p2p/p2pmd/?protocol=hyper&roomKey=abc'
const AI_CHAT = 'peersky://p2p/ai-chat/'
const DOC = '<!DOCTYPE html><html><body><p>Hello</p></body></html>'
const NOTE = { html: DOC, fileName: 'note.pdf' }

const page = (url) => ({ url, parent: null })
const frameIn = (url, parent) => ({ url, parent })

async function loadExport () {
  const out = await mkdtemp(path.join(os.tmpdir(), 'peersky-pdf-export-'))
  const env = {
    out,
    window: { name: 'window' },
    saveDialogs: [],
    loaded: [],
    openWindows: 0,
    answer: async () => ({ canceled: true })
  }
  class PrintWindow {
    constructor (options) {
      env.openWindows++
      env.printOptions = options
      this.closed = false
      this.webContents = { printToPDF: async () => Buffer.from('%PDF-1.4 test') }
    }

    async loadURL (address) { env.loaded.push(address) }
    isDestroyed () { return this.closed }
    close () { this.closed = true; env.openWindows-- }
    static fromWebContents (contents) { return contents?.window ?? null }
  }
  const handlers = {}
  const mod = await esmock('../../src/pages/p2p/p2pmd/pdf-export-ipc.js', {
    electron: {
      app: { getPath: () => '/home/me/Downloads' },
      BrowserWindow: PrintWindow,
      dialog: {
        showSaveDialog: async (parent, options) => {
          env.saveDialogs.push({ parent, options })
          return env.answer(options)
        }
      },
      ipcMain: { handle (channel, fn) { handlers[channel] = fn } }
    }
  })
  mod.setupP2pmdPdfExportIpc()
  const exportPdf = (frame, args, window = env.window) =>
    handlers['p2pmd-print-to-pdf']({ senderFrame: frame, sender: { window } }, args)
  return { ...mod, env, exportPdf }
}

async function refusal (promise) {
  try {
    await promise
  } catch (err) {
    return err.message
  }
  return 'answered'
}

describe('who may export a PDF', function () {
  it("lets PeerSky's own P2P apps, and writes where the person chose", async function () {
    const { env, exportPdf } = await loadExport()
    const filePath = path.join(env.out, 'note.pdf')
    env.answer = async () => ({ canceled: false, filePath })
    expect(await exportPdf(page(P2PMD), NOTE)).to.deep.equal({ canceled: false, filePath })
    expect(await readFile(filePath, 'utf8')).to.match(/^%PDF-/)
    expect(await exportPdf(page(AI_CHAT), { html: DOC, fileName: 'chat.pdf' })).to.deep.equal({ canceled: false, filePath })
    expect(env.saveDialogs).to.have.length(2)
    expect(env.saveDialogs[0].parent).to.equal(env.window)
    expect(env.saveDialogs[1].options.defaultPath).to.equal(path.join('/home/me/Downloads', 'chat.pdf'))
    // The page's HTML prints sandboxed with scripts off, and its window closes.
    expect(env.printOptions.webPreferences).to.deep.equal({ sandbox: true, contextIsolation: true, javascript: false })
    expect(env.openWindows).to.equal(0)
  })

  it('refuses every other page, before any dialog', async function () {
    const { env, exportPdf } = await loadExport()
    env.answer = async () => ({ canceled: false, filePath: path.join(env.out, 'never.pdf') })
    const others = [
      'hyper://abc123/app/index.html',
      'ipfs://bafyabc/',
      'ipns://example.com/',
      'hs://abc/',
      'peersky://myapps/notes/',
      'peersky://myapps/p2p/p2pmd/',
      'peersky://settings',
      'peersky://home/',
      'peersky://p2p.example.com/p2pmd/',
      'https://example.com/p2p/p2pmd/',
      'http://localhost:8080/',
      'file:///tmp/p2p/p2pmd/index.html',
      'about:blank',
      'not a url',
      ''
    ]
    for (const url of others) {
      expect(await refusal(exportPdf(page(url), NOTE)), url).to.equal('Forbidden')
    }
    expect(await refusal(exportPdf(null, NOTE))).to.equal('Forbidden')
    expect(env.saveDialogs).to.have.length(0)
    expect(env.loaded).to.have.length(0)
    expect(env.openWindows).to.equal(0)
  })

  it('refuses a frame of another site inside a P2P app, and a P2P app framed by another page', async function () {
    const { env, exportPdf, mayExportPdf } = await loadExport()
    const top = page(P2PMD)
    expect(await refusal(exportPdf(frameIn('hyper://abc123/', top), NOTE))).to.equal('Forbidden')
    expect(await refusal(exportPdf(frameIn('about:blank', top), NOTE))).to.equal('Forbidden')
    expect(await refusal(exportPdf(frameIn(P2PMD, page('hyper://abc123/')), NOTE))).to.equal('Forbidden')
    expect(await refusal(exportPdf(frameIn(P2PMD, page('peersky://myapps/notes/')), NOTE))).to.equal('Forbidden')
    expect(await refusal(exportPdf(frameIn(P2PMD, page(AI_CHAT)), NOTE))).to.equal('Forbidden')
    expect(await refusal(exportPdf(frameIn(P2PMD, frameIn('https://example.com/', top)), NOTE))).to.equal('Forbidden')
    expect(env.saveDialogs).to.have.length(0)
    // A frame of the same app may.
    expect(mayExportPdf(frameIn('peersky://p2p/p2pmd/peers.html', top))).to.equal(true)
    // A frame that went away reads as no frame.
    expect(mayExportPdf({ get url () { throw new Error('Render frame was disposed before WebFrameMain could be accessed') } })).to.equal(false)
  })

  it('refuses what is not a document and a name, before any dialog', async function () {
    const { env, exportPdf, MAX_ADDRESS_LENGTH } = await loadExport()
    const bad = [
      undefined,
      null,
      'html',
      {},
      { html: DOC },
      { fileName: 'a.pdf' },
      { html: 7, fileName: 'a.pdf' },
      { html: [DOC], fileName: 'a.pdf' },
      { html: DOC, fileName: null },
      { html: DOC, fileName: { toString: () => 'a.pdf' } },
      { html: 'a'.repeat(MAX_ADDRESS_LENGTH + 1), fileName: 'a.pdf' },
      // Short enough as text, too long as the address Chromium is given.
      { html: ' '.repeat(MAX_ADDRESS_LENGTH / 2), fileName: 'a.pdf' }
    ]
    for (const args of bad) {
      expect(await refusal(exportPdf(page(P2PMD), args)), String(JSON.stringify(args)).slice(0, 60)).to.equal('Invalid export')
    }
    expect(env.saveDialogs).to.have.length(0)
    expect(env.openWindows).to.equal(0)
  })

  it('names the file by the last part of the name given, always a PDF', async function () {
    const { env, exportPdf, pdfFileName } = await loadExport()
    await exportPdf(page(P2PMD), { html: DOC, fileName: '../../.ssh/authorized_keys' })
    expect(env.saveDialogs[0].options.defaultPath).to.equal(path.join('/home/me/Downloads', 'authorized_keys.pdf'))
    expect(pdfFileName('C:\\Windows\\win.ini')).to.equal('win.ini.pdf')
    expect(pdfFileName('a\u0000b\nc.pdf')).to.equal('abc.pdf')
    expect(pdfFileName('What is a drive?..pdf')).to.equal('What is a drive?.pdf')
    expect(pdfFileName('.hidden')).to.equal('hidden.pdf')
    expect(pdfFileName('.pdf')).to.equal('p2pmd-document.pdf')
    expect(pdfFileName('..')).to.equal('p2pmd-document.pdf')
    expect(pdfFileName('x'.repeat(5000))).to.have.length(120)
  })

  it('shows one Save dialog at a time in a window', async function () {
    const { env, exportPdf } = await loadExport()
    const answers = []
    env.answer = () => new Promise((resolve) => answers.push(resolve))
    const first = exportPdf(page(P2PMD), NOTE)
    // Asked again while the first dialog is up: dropped, with no dialog.
    expect(await exportPdf(page(P2PMD), NOTE)).to.deep.equal({ canceled: true })
    expect(await exportPdf(page(AI_CHAT), NOTE)).to.deep.equal({ canceled: true })
    expect(env.saveDialogs).to.have.length(1)
    // Another window has its own.
    const other = exportPdf(page(P2PMD), NOTE, { name: 'another window' })
    expect(env.saveDialogs).to.have.length(2)
    answers[1]({ canceled: true })
    expect(await other).to.deep.equal({ canceled: true })
    expect(await exportPdf(page(P2PMD), NOTE)).to.deep.equal({ canceled: true })
    expect(env.saveDialogs).to.have.length(2)
    // Once it is answered, the next export asks again.
    answers[0]({ canceled: true })
    expect(await first).to.deep.equal({ canceled: true })
    const next = exportPdf(page(P2PMD), NOTE)
    expect(env.saveDialogs).to.have.length(3)
    answers[2]({ canceled: true })
    await next
  })
})

describe('who the preload hands Export PDF to', function () {
  it("is PeerSky's own P2P apps, and no other page", async function () {
    const preload = (await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(preload.match(/p2pmd-print-to-pdf/g)).to.have.length(1)
    expect(preload.match(/printToPdf:/g)).to.have.length(1)
    const own = preload.indexOf('} else if (isP2PPage) {')
    const others = preload.indexOf('} else if (isInternal || isP2P) {')
    expect(own).to.be.above(0)
    expect(others).to.be.above(own)
    const at = preload.indexOf('printToPdf:')
    expect(at).to.be.above(own)
    expect(at).to.be.below(others)
    // The page a hyper://, ipfs:// or other internal page gets.
    expect(preload.slice(others)).to.not.include('printToPdf')
  })

  it('is used by P2PMD and AI Chat, which print the page themselves without it', async function () {
    const p2pmd = await readFile(new URL('../../src/pages/p2p/p2pmd/p2p.js', import.meta.url), 'utf8')
    const aiChat = await readFile(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(p2pmd).to.include('if (window.peersky?.printToPdf) {')
    expect(aiChat).to.include('if (window.peersky?.printToPdf) {')
  })
})
