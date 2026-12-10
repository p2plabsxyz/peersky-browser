// Export PDF shows a Save dialog and writes a file. Its channel answered any
// page, and the preload handed it to every internal page and to every
// hyper://, ipfs://, ipns:// and hs:// page, so such a page could put a Save
// dialog on the screen and write a PDF of its own making. Only PeerSky's own
// P2P apps get it now, and the main process checks the caller and what it
// sends (src/pages/p2p/p2pmd/pdf-export-ipc.js). The print window gets the
// HTML at an address of its own, so a note bigger than an address exports,
// and a page is told why when there is no PDF.

import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { EventEmitter } from 'events'
import { mkdtemp, readFile } from 'fs/promises'
import esmock from 'esmock'

const P2PMD = 'peersky://p2p/p2pmd/?protocol=hyper&roomKey=abc'
const AI_CHAT = 'peersky://p2p/ai-chat/'
const DOC = '<!DOCTYPE html><html><body><p>Hello</p></body></html>'
const NOTE = { html: DOC, fileName: 'note.pdf' }

const page = (url) => ({ url, parent: null })
const frameIn = (url, parent) => ({ url, parent })

async function loadExport (options) {
  const out = await mkdtemp(path.join(os.tmpdir(), 'peersky-pdf-export-'))
  const env = {
    out,
    window: { name: 'window' },
    saveDialogs: [],
    // What each print window asked its address for, and got.
    loads: [],
    windows: [],
    openWindows: 0,
    // The schemes the print windows' session answers.
    schemes: new Map(),
    answer: async () => ({ canceled: true }),
    // A print window loads its address by asking the scheme's handler, as
    // Chromium does, and has then arrived at the document.
    load: async (contents, address) => {
      const response = await env.schemes.get(address.slice(0, address.indexOf(':')))({ url: address })
      env.loads.push({ address, status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
      contents.emit('did-navigate')
    },
    print: async () => Buffer.from('%PDF-1.4 test')
  }
  const session = {
    protocol: {
      isProtocolHandled: (scheme) => env.schemes.has(scheme),
      handle: (scheme, handler) => env.schemes.set(scheme, handler)
    }
  }
  class PrintContents extends EventEmitter {
    constructor () {
      super()
      this.session = session
      this.stopped = false
    }

    setWindowOpenHandler (handler) { this.openHandler = handler }
    loadURL (address) { return env.load(this, address) }
    stop () { this.stopped = true }
    printToPDF (printOptions) { return env.print(printOptions) }
  }
  class PrintWindow {
    constructor (windowOptions) {
      env.openWindows++
      env.windows.push(this)
      this.options = windowOptions
      this.closed = false
      this.webContents = new PrintContents()
    }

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
        showSaveDialog: async (parent, saveOptions) => {
          env.saveDialogs.push({ parent, options: saveOptions })
          return env.answer(saveOptions)
        }
      },
      ipcMain: { handle (channel, fn) { handlers[channel] = fn } }
    }
  })
  mod.setupP2pmdPdfExportIpc(options)
  const exportPdf = (frame, args, window = env.window) =>
    handlers['p2pmd-print-to-pdf']({ senderFrame: frame, sender: { window } }, args)
  return { ...mod, env, exportPdf }
}

// The log line of an export that failed, kept out of the test's own output.
async function quietly (run) {
  const error = console.error
  const logged = []
  console.error = (...words) => logged.push(words.join(' '))
  try {
    return [await run(), logged]
  } finally {
    console.error = error
  }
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
    expect(env.windows[0].options).to.deep.equal({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } })
    expect(env.loads.map((load) => load.body)).to.deep.equal([DOC, DOC])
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
    expect(env.loads).to.have.length(0)
    expect(env.windows).to.have.length(0)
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
    const { env, exportPdf } = await loadExport()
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
      { html: DOC, fileName: { toString: () => 'a.pdf' } }
    ]
    for (const args of bad) {
      expect(await refusal(exportPdf(page(P2PMD), args)), String(JSON.stringify(args)).slice(0, 60)).to.equal('Invalid export')
    }
    expect(env.saveDialogs).to.have.length(0)
    expect(env.windows).to.have.length(0)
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

// The print window got the HTML as one data: address. Chromium loads none
// over 2 MB, and with one character more the load never ended: the person
// chose where to save and nothing was written. A frame or object in the
// document that pointed at http://127.0.0.1 was loaded and printed too.
describe('the window Export PDF prints in', function () {
  const ADDRESS = /^p2pmd-print:\/\/export\/[0-9a-f]{64}$/

  it('gets the HTML at an address made for that export, answered once', async function () {
    const { env, exportPdf } = await loadExport()
    env.answer = async () => ({ canceled: false, filePath: path.join(env.out, 'once.pdf') })
    await exportPdf(page(P2PMD), NOTE)
    await exportPdf(page(AI_CHAT), NOTE)
    const [first, second] = env.loads
    expect(first.address).to.match(ADDRESS)
    expect(second.address).to.match(ADDRESS)
    expect(first.address).to.not.equal(second.address)
    expect(first.headers).to.deep.include({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    // Asked again, by the print window or by any other page: gone.
    const serve = env.schemes.get('p2pmd-print')
    for (const address of [first.address, second.address, 'p2pmd-print://export/', `p2pmd-print://export/${'0'.repeat(64)}`]) {
      expect((await serve({ url: address })).status, address).to.equal(404)
    }
  })

  it('may hold no frame, object or script, and stays on its document', async function () {
    const { env, exportPdf, PRINT_POLICY } = await loadExport()
    env.answer = async () => ({ canceled: false, filePath: path.join(env.out, 'policy.pdf') })
    await exportPdf(page(P2PMD), NOTE)
    expect(env.loads[0].headers['content-security-policy']).to.equal(PRINT_POLICY)
    expect(PRINT_POLICY.split('; ')).to.have.members(["frame-src 'none'", "child-src 'none'", "object-src 'none'", "script-src 'none'", "form-action 'none'", "base-uri 'none'"])
    // A refresh tag took the window to another page, which was then printed.
    const contents = env.windows[0].webContents
    for (const leaving of ['will-navigate', 'will-redirect']) {
      let prevented = 0
      contents.emit(leaving, { preventDefault: () => { prevented++ } }, 'http://127.0.0.1:8080/')
      expect(prevented, leaving).to.equal(1)
    }
    expect(contents.openHandler({ url: 'https://example.com/' })).to.deep.equal({ action: 'deny' })
  })

  it('takes a note far bigger than an address holds', async function () {
    const { env, exportPdf } = await loadExport()
    const filePath = path.join(env.out, 'big.pdf')
    env.answer = async () => ({ canceled: false, filePath })
    const big = `<p>${'\u0928\u094b\u091f \ud83d\ude00 note '.repeat(400000)}</p>`
    expect(Buffer.byteLength(big)).to.be.above(5 * 1024 * 1024)
    expect(await exportPdf(page(P2PMD), { html: big, fileName: 'big.pdf' })).to.deep.equal({ canceled: false, filePath })
    expect(env.loads[0].body).to.equal(big)
  })

  it('goes on with what has come when a picture never arrives', async function () {
    const { env, exportPdf } = await loadExport({ loadDeadlineMs: 30 })
    const filePath = path.join(env.out, 'slow.pdf')
    env.answer = async () => ({ canceled: false, filePath })
    env.load = (contents) => { contents.emit('did-navigate'); return new Promise(() => {}) }
    // Saved, and said to lack what had not come.
    expect(await exportPdf(page(P2PMD), NOTE)).to.deep.equal({ canceled: false, filePath, incomplete: true })
    expect(env.windows[0].webContents.stopped).to.equal(true)
    expect(env.openWindows).to.equal(0)
  })
})

// An export that made no PDF did nothing the person could see.
describe('an export that makes no PDF', function () {
  it('tells the page a document over the limit is too large, before any dialog', async function () {
    const { env, exportPdf, MAX_HTML_BYTES } = await loadExport()
    expect(MAX_HTML_BYTES).to.equal(64 * 1024 * 1024)
    expect(await exportPdf(page(P2PMD), { html: 'a'.repeat(MAX_HTML_BYTES + 1), fileName: 'a.pdf' })).to.deep.equal({ canceled: false, error: 'too-large' })
    // Counted as it is stored, not by its characters.
    expect(await exportPdf(page(P2PMD), { html: '\u0928'.repeat(MAX_HTML_BYTES / 3 + 1), fileName: 'a.pdf' })).to.deep.equal({ canceled: false, error: 'too-large' })
    expect(env.saveDialogs).to.have.length(0)
    expect(env.windows).to.have.length(0)
  })

  it('tells the page it failed when the document does not load or print, and leaves no window', async function () {
    const { env, exportPdf } = await loadExport({ loadDeadlineMs: 30 })
    env.answer = async () => ({ canceled: false, filePath: path.join(env.out, 'never.pdf') })
    const load = env.load
    env.load = async () => { throw new Error('ERR_FAILED (-2) loading the document') }
    const [refused, logged] = await quietly(() => exportPdf(page(P2PMD), NOTE))
    expect(refused).to.deep.equal({ canceled: false, error: 'failed' })
    expect(logged).to.deep.equal(['[p2pmd] PDF export failed: Error'])
    env.load = load
    env.print = async () => { throw new Error('printing failed') }
    expect((await quietly(() => exportPdf(page(P2PMD), NOTE)))[0]).to.deep.equal({ canceled: false, error: 'failed' })
    // The address it asked for is gone with it.
    expect((await env.schemes.get('p2pmd-print')({ url: env.loads[0].address })).status).to.equal(404)
    // The document itself never comes.
    env.load = () => new Promise(() => {})
    expect((await quietly(() => exportPdf(page(P2PMD), NOTE)))[0]).to.deep.equal({ canceled: false, error: 'failed' })
    expect(env.openWindows).to.equal(0)
  })

  it('tells the page it was not saved when the PDF cannot be written there, and logs no path', async function () {
    const { env, exportPdf } = await loadExport()
    env.answer = async () => ({ canceled: false, filePath: path.join(env.out, 'no-such-folder', 'private-name.pdf') })
    const [result, logged] = await quietly(() => exportPdf(page(P2PMD), NOTE))
    expect(result).to.deep.equal({ canceled: false, error: 'not-saved' })
    expect(logged).to.deep.equal(['[p2pmd] PDF not saved: ENOENT'])
    expect(env.openWindows).to.equal(0)
  })

  it('is told to the person by P2PMD and by AI Chat', async function () {
    const p2pmd = (await readFile(new URL('../../src/pages/p2p/p2pmd/p2p.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    const aiChat = (await readFile(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(p2pmd).to.match(/result = await window\.peersky\.printToPdf\(html, fileName\);\s+\} catch \{\s+result = \{ error: "failed" \};/)
    expect(p2pmd).to.match(/const problem = pdfExportProblem\(result\);\s+if \(problem\) alert\(problem\);/)
    expect(aiChat).to.match(/result = await window\.peersky\.printToPdf\(html, fileName\);\s+\} catch \{\s+result = \{ error: 'failed' \};/)
    expect(aiChat).to.match(/const problem = pdfExportProblem\(result\);\s+if \(problem\) say\(problem, \{ long: true \}\);/)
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
