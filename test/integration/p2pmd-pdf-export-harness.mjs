// Runs in Electron for p2pmd-pdf-export.e2e.test.js: prints documents the way
// Export PDF does (src/pages/p2p/p2pmd/pdf-export-ipc.js) and reports what
// the print window asked this computer for while it did.
import http from 'http'
import path from 'path'
import zlib from 'zlib'
import { randomBytes } from 'crypto'
import { mkdir, writeFile } from 'fs/promises'
import { pathToFileURL } from 'url'
import electron from 'electron'
import { printDocument } from '../../src/pages/p2p/p2pmd/pdf-export-ipc.js'

const { app, session, BrowserWindow } = electron

const RESULT_PREFIX = '__PEERSKY_RESULT__'

const userDataAt = process.argv.indexOf('--user-data')
const userData = path.resolve(process.argv[userDataAt + 1])
app.setPath('userData', userData)

// Print windows come and go, and the last one closing must not end the run.
app.on('window-all-closed', () => {})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Where the run is, for the test to show if it never ends.
const step = (name) => process.stderr.write(`step: ${name}\n`)

// A picture of noise, which no PNG writer makes small.
function png (width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const size = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc(height * (width * 3 + 1))
  for (let y = 0; y < height; y++) randomBytes(width * 3).copy(rows, y * (width * 3 + 1) + 1)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 1 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const pdfPages = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length
// The pictures a PDF holds, each as its width x height.
const pdfPictures = (pdf) => [...pdf.toString('latin1').matchAll(/<<[^>]*\/Subtype\s*\/Image[^>]*>>/g)]
  .map(([picture]) => `${/\/Width (\d+)/.exec(picture)?.[1]}x${/\/Height (\d+)/.exec(picture)?.[1]}`).sort()

async function run () {
  // A service on this computer: every request to it is noted.
  const asked = []
  const small = png(40, 30)
  const local = http.createServer((request, response) => {
    asked.push(request.url)
    // A picture that never arrives.
    if (request.url === '/never.png') return
    if (request.url.endsWith('.png')) {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end(small)
    } else {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end('<p>A PAGE ONLY THIS COMPUTER CAN READ</p>')
    }
  })
  await new Promise((resolve) => local.listen(Number(process.env.PEERSKY_PDF_TEST_PORT) || 0, '127.0.0.1', resolve))
  const here = `http://127.0.0.1:${local.address().port}`

  // Files on this computer. The page tells on itself when it is shown: it
  // asks the service for a picture.
  const folder = path.join(userData, 'files')
  await mkdir(folder, { recursive: true })
  const pageFile = path.join(folder, 'private.html')
  const textFile = path.join(folder, 'private.txt')
  const pictureFile = path.join(folder, 'private.png')
  await writeFile(pageFile, `<!doctype html><p>A FILE ONLY THIS COMPUTER HAS</p><img src="${here}/a-local-file-was-shown.png">`)
  await writeFile(textFile, 'A FILE ONLY THIS COMPUTER HAS\n')
  await writeFile(pictureFile, png(60, 40))
  const file = (at) => pathToFileURL(at).href

  // What a note or a chat could be made to hold, each part named in what it
  // asks the service for.
  const refresh = (name) => `<meta http-equiv="refresh" content="0;url=${here}/${name}/refresh">`
  const hostile = (name, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>t</title>
${head}
</head><body><p>A note</p>
<iframe src="${file(pageFile)}"></iframe>
<iframe src="${file(textFile)}"></iframe>
<iframe src="${here}/${name}/iframe"></iframe>
<object data="${file(pageFile)}"></object>
<object data="${here}/${name}/object"></object>
<embed src="${file(pageFile)}">
<embed src="${here}/${name}/embed" type="text/html">
<iframe srcdoc="<iframe src=&quot;${here}/${name}/iframe-in-srcdoc&quot;></iframe>"></iframe>
<iframe src="data:text/html,<img src=&quot;${here}/${name}/picture-in-data-frame.png&quot;>"></iframe>
<script>fetch("${here}/${name}/script")</script>
<img src="${here}/${name}/no-picture" onerror="fetch('${here}/${name}/handler')">
<img src="${file(pictureFile)}">
<img src="${here}/${name}/picture.png">
<img src="data:image/png;base64,${small.toString('base64')}">
</body></html>`

  // The address each print window is given.
  const addresses = []
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-start-navigation', (details) => {
      if (details.url.startsWith('p2pmd-print:')) addresses.push(details.url)
    })
  })

  const result = {}

  step('export')
  // Export PDF as it is.
  asked.length = 0
  const { pdf, complete } = await printDocument(hostile('now', refresh('now')))
  await wait(1500)
  result.now = { asked: [...asked].sort(), complete, pages: pdfPages(pdf), pictures: pdfPictures(pdf), pdf: pdf.subarray(0, 5).toString('latin1') }
  result.addresses = addresses.map((address) => address.replace(/[0-9a-f]{64}$/, '<64 hex>'))
  step('address again')
  // The address again, as any page in the session could ask for it.
  try {
    result.again = (await session.defaultSession.fetch(addresses[0])).status
  } catch (error) {
    result.again = String(error?.message || error)
  }
  result.windowsLeft = BrowserWindow.getAllWindows().length

  step('the way it was')
  // The way it was: the same parts as one data: address in a plain print
  // window. It shows that the service hears of every part that loads.
  const plainWindow = () => new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } })
  asked.length = 0
  const before = plainWindow()
  try {
    await before.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(hostile('before'))}`)
    await wait(1000)
    result.before = { asked: [...asked].sort() }
  } finally {
    before.destroy()
  }
  step('refresh')
  // And a refresh tag took such a window away. Its load may never be said to
  // end, so the window is watched instead.
  const leaving = plainWindow()
  try {
    leaving.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>${refresh('before')}<p>A note</p>`)}`).catch(() => {})
    for (let i = 0; i < 200 && !leaving.webContents.getURL().endsWith('/before/refresh'); i++) await wait(50)
    result.before.endedAt = leaving.webContents.getURL().replace(here, '')
  } finally {
    leaving.destroy()
  }

  step('file shown')
  // And the file tells on itself when a window does show it.
  asked.length = 0
  const shown = plainWindow()
  try {
    await shown.loadFile(pageFile)
    for (let i = 0; i < 100 && !asked.length; i++) await wait(50)
    result.fileShown = [...asked]
  } finally {
    shown.destroy()
  }

  step('big note')
  // A note with big pictures inline, several times what an address holds.
  const pictures = [png(1100, 800), png(1100, 800), png(1100, 800)]
  const big = `<!doctype html><html><head><meta charset="utf-8"><title>big</title><style>img { max-width: 100%; }</style></head><body><h1>Trip</h1>${pictures.map((picture, i) => `<h2>Picture ${i + 1}</h2><p><img src="data:image/png;base64,${picture.toString('base64')}"></p>`).join('')}</body></html>`
  const started = Date.now()
  const { pdf: bigPdf } = await printDocument(big)
  result.big = { htmlBytes: Buffer.byteLength(big), ms: Date.now() - started, pdfBytes: bigPdf.length, pages: pdfPages(bigPdf), pictures: pdfPictures(bigPdf) }

  step('slow picture')
  // A note one of whose pictures never arrives: after a while the export
  // goes on with what has come.
  asked.length = 0
  const waited = Date.now()
  const slow = await printDocument(`<!doctype html><meta charset="utf-8"><p>A note</p><img src="data:image/png;base64,${small.toString('base64')}"><img src="${here}/never.png">`, { loadDeadlineMs: 1500 })
  result.slow = { asked: [...asked], ms: Date.now() - waited, complete: slow.complete, pages: pdfPages(slow.pdf), pictures: pdfPictures(slow.pdf) }
  // Its window closes in its own time.
  for (let i = 0; i < 100 && BrowserWindow.getAllWindows().length; i++) await wait(50)
  result.slow.windowsLeft = BrowserWindow.getAllWindows().length

  step('done')
  // Chromium keeps its connections to the service open, and close() alone
  // would wait for them.
  local.close()
  local.closeAllConnections()
  return result
}

app.whenReady()
  .then(run)
  .catch((error) => ({ error: String(error?.stack || error) }))
  .then((result) => {
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
    app.exit(0)
  })
