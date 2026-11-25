// Runs in Electron for p2pmd-paper-pages.e2e.test.js: lays a long paper out in
// P2PMD's own preview pages and reports what the pages hold next to what the
// note holds.
import path from 'path'
import { pathToFileURL } from 'url'
import electron from 'electron'

const { app, protocol, net, BrowserWindow } = electron

const RESULT_PREFIX = '__PEERSKY_RESULT__'
const SCHEME = 'p2pmd-pages-test'
const P2PMD = path.resolve('src/pages/p2p/p2pmd')

const userDataAt = process.argv.indexOf('--user-data')
if (userDataAt !== -1) app.setPath('userData', path.resolve(process.argv[userDataAt + 1]))

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const PAGE = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="./styles.css">
  <link rel="stylesheet" href="./lib/katex.min.css">
</head>
<body>
  <textarea id="markdownInput" hidden></textarea>
  <div id="preview-container"><div id="markdownPreview"></div><div id="slidesPreview" class="hidden"></div></div>
  <button id="viewSlidesButton" hidden></button>
  <button id="fullPreviewButton" hidden></button>
  <div id="loadingSpinner" hidden></div>
  <div id="backdrop" hidden></div>
  <script src="./lib/katex.min.js"></script>
  <script src="./lib/markdown-it-katex.min.js"></script>
  <script src="./lib/markdown-it.min.js"></script>
  <script type="module" src="./check.js"></script>
</body>
</html>`

// Builds the paper, waits for its pages and compares them with the note.
const CHECK = `
import { initMarkdown, renderDocument, renderPreview } from './noteEditor.js'

const canvas = document.createElement('canvas')
canvas.width = 320
canvas.height = 180
const context = canvas.getContext('2d')
context.fillStyle = '#4b5563'
context.fillRect(0, 0, 320, 180)
const picture = canvas.toDataURL('image/png')

const lines = ['<!-- ieee -->', '', '# Pages keep what a paragraph holds', '', '**A. Writer**', '', '## Abstract', '', 'A paper long enough for many pages, with pictures, links, code and math in its paragraphs.', '', '## 1. Body', '']
const filler = 'devices share memory and compute with each other so one model runs where no single device could hold it'
for (let i = 1; i <= 36; i++) {
  const words = filler.split(' ')
  const more = Array.from({ length: 2 + (i % 5) }, (_, n) => words.slice(n % 7).join(' ')).join(', ')
  lines.push('Paragraph ' + i + ' says **bold words ' + i + ' stay bold** and ' + more + ', with [a link ' + i + '](https://example.com/' + i + '), \`code ' + i + ' stays code\` and $a_{' + i + '} + b_{' + i + '} = c_{' + i + '}$ before ' + more + ' and *the end of ' + i + '*.', '')
  if (i % 2 === 0) {
    lines.push('![Figure ' + i + '](' + picture + ')', '*Fig. ' + i + ': A caption long enough to wrap over two lines in one column of the page, for figure ' + i + '.*', '')
  }
}
const markdown = lines.join('\\n')

const words = (el) => Array.from(el.children).map((child) => child.textContent).join(' ').split(/\\s+/).filter(Boolean)
const textsOf = (root, selector) => Array.from(root.querySelectorAll(selector)).map((el) => el.textContent).join(' ').split(/\\s+/).filter(Boolean)
const mathOf = (root) => Array.from(root.querySelectorAll('.katex annotation')).map((el) => el.textContent).sort()

async function settle () {
  const preview = document.getElementById('markdownPreview')
  let last = -1
  let still = 0
  for (let i = 0; i < 300; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const pages = preview.querySelectorAll(':scope > .ieee-page-stack > .ieee-preview-page').length
    still = pages > 0 && pages === last ? still + 1 : 0
    last = pages
    if (still >= 10) return pages
  }
  throw new Error('the pages never settled')
}

try {
  window.latexModeEnabled = true
  window.ieeeModeEnabled = true
  document.getElementById('markdownInput').value = markdown
  initMarkdown()
  await document.fonts.ready
  const pageCount = await settle()

  const host = document.createElement('div')
  host.innerHTML = renderDocument(markdown, { ieeeLayout: true })
  const source = host.querySelector('.ieee-paper-layout > .ieee-columns')
  const pages = Array.from(document.querySelectorAll('#markdownPreview .ieee-preview-page .ieee-columns'))
  const inPages = (selector) => pages.flatMap((el) => textsOf(el, selector))

  window.__result = {
    pages: pageCount,
    paragraphs: { source: source.querySelectorAll(':scope > p').length, pages: pages.reduce((sum, el) => sum + el.querySelectorAll(':scope > p').length, 0) },
    words: { same: JSON.stringify(words(source)) === JSON.stringify(pages.flatMap(words)), source: words(source).length, pages: pages.flatMap(words).length },
    pictures: { source: source.querySelectorAll('img').length, pages: pages.reduce((sum, el) => sum + el.querySelectorAll('img').length, 0) },
    // A picture and the caption written under it stay in one paragraph.
    captioned: pages.flatMap((el) => Array.from(el.querySelectorAll('img'))).filter((img) => {
      const number = img.alt.replace('Figure ', '')
      const caption = img.closest('p')?.querySelector('em')
      return caption && caption.textContent.startsWith('Fig. ' + number + ':') && caption.textContent.endsWith('figure ' + number + '.')
    }).length,
    bold: textsOf(source, 'strong').join(' ') === inPages('strong').join(' '),
    links: textsOf(source, 'a').join(' ') === inPages('a').join(' '),
    code: textsOf(source, 'code').join(' ') === inPages('code').join(' '),
    italic: textsOf(source, 'em').join(' ') === inPages('em').join(' '),
    math: { source: mathOf(source).length, same: JSON.stringify(mathOf(source)) === JSON.stringify(pages.flatMap(mathOf).sort()) }
  }
} catch (error) {
  window.__result = { error: String(error?.stack || error) }
}
`

function fileFor (url) {
  const rel = decodeURIComponent(new URL(url).pathname)
  const file = path.resolve(P2PMD, '.' + rel)
  return file.startsWith(P2PMD + path.sep) ? file : null
}

async function run () {
  protocol.handle(SCHEME, (request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/harness.html') return new Response(PAGE, { headers: { 'Content-Type': 'text/html' } })
    if (pathname === '/check.js') return new Response(CHECK, { headers: { 'Content-Type': 'text/javascript' } })
    const file = fileFor(request.url)
    if (!file) return new Response('not found', { status: 404 })
    return net.fetch(pathToFileURL(file).toString())
  })

  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 1000,
    webPreferences: { backgroundThrottling: false }
  })
  await win.loadURL(`${SCHEME}://app/harness.html`)
  for (let i = 0; i < 600; i++) {
    const result = await win.webContents.executeJavaScript('window.__result || null')
    if (result) return result
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return { error: 'no result from the page' }
}

app.whenReady()
  .then(run)
  .catch((error) => ({ error: String(error?.stack || error) }))
  .then((result) => {
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
    app.exit(0)
  })
