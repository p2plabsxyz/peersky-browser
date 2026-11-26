// Runs in Electron for p2pmd-paper-pages.e2e.test.js: lays a long paper out in
// P2PMD's own preview pages, reports what the pages hold next to what the
// note holds, and prints the pages as Export PDF does.
import path from 'path'
import { pathToFileURL } from 'url'
import electron from 'electron'
import { buildPrintOptions } from '../../src/pages/p2p/p2pmd/pdf-export-ipc.js'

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
import { initMarkdown, renderDocument, renderPreview, paperPagesHtml } from './noteEditor.js'
import { PAPER_PAGES_CSS, PAPER_PRINT_PAGE_CSS } from './paper-pages.js'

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
  // A table of twelve columns ran over the next column in the preview.
  if (i % 12 === 6) {
    lines.push('| Model | Quantization | Blocks | File (GiB) | Needs (GiB) | 16 GiB | 32 GiB | 64 GiB | 128 GiB | 256 GiB | 512 GiB | 1 TiB |', '|' + '---|'.repeat(12))
    for (let row = 0; row < 8; row++) lines.push('| Qwen3.5 397B-A17B ' + row + ' | UD-Q4_K_XL | 60 | 227.3 | 228.4 | 21 | 11 | 5 | 3 | 2 | 1 | 1 |')
    lines.push('')
  }
}
const markdown = lines.join('\\n')

// Words text by text, so a list or paragraph split between two columns has
// the same words as before. A table split between columns has its heading
// row again in each part, so heading rows are left out.
const words = (el) => {
  const out = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('thead')) continue
    out.push(...node.data.split(/\\s+/).filter(Boolean))
  }
  return out
}
const textsOf = (root, selector) => Array.from(root.querySelectorAll(selector)).map((el) => el.textContent).join(' ').split(/\\s+/).filter(Boolean)
const mathOf = (root) => Array.from(root.querySelectorAll('.katex annotation')).map((el) => el.textContent).sort()

// The pages on show, in the preview's shadow root.
const shownPages = () => {
  const root = document.querySelector('#markdownPreview > .ieee-paper-host')?.shadowRoot
  const stack = root && Array.from(root.children).find((el) => el.classList.contains('ieee-page-stack'))
  return stack ? Array.from(stack.children).filter((el) => el.classList.contains('ieee-preview-page')) : []
}

async function settle () {
  let last = -1
  let still = 0
  for (let i = 0; i < 300; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const pages = shownPages().length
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
  // Each column of each page, in reading order.
  const pages = shownPages().flatMap((page) => Array.from(page.querySelectorAll('.ieee-preview-column')))
  const inPages = (selector) => pages.flatMap((el) => textsOf(el, selector))
  // Nothing on a page reaches into the other column or past the text box:
  // a table, a picture or a line of text.
  const spills = pages.flatMap((column) => {
    const edge = column.getBoundingClientRect().right + 1
    return Array.from(column.querySelectorAll('table, img, p, li, pre')).filter((el) => el.getBoundingClientRect().right > edge).map((el) => el.tagName)
  })
  const tables = pages.flatMap((column) => Array.from(column.querySelectorAll('table')))
  // What Export PDF prints: the pages on show.
  const katexCss = await (await fetch('./lib/katex.min.css')).text()
  const printed = await paperPagesHtml(markdown)
  window.__pdfHtml = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + katexCss + '</style><style>' + PAPER_PAGES_CSS + '</style><style>' + PAPER_PRINT_PAGE_CSS + '</style></head><body class="ieee-paper-pages">' + printed + '</body></html>'

  window.__result = {
    pages: pageCount,
    printedPages: (printed.match(/class="ieee-preview-page[ "]/g) || []).length,
    tables: tables.length,
    spills,
    paragraphs: { source: source.querySelectorAll(':scope > p').length, pages: pages.reduce((sum, el) => sum + el.querySelectorAll(':scope > p').length, 0) },
    words: {
      same: JSON.stringify(words(source)) === JSON.stringify(pages.flatMap(words)),
      source: words(source).length,
      pages: pages.flatMap(words).length,
      // Where they part, to read in a failure.
      at: (() => {
        const a = words(source)
        const b = pages.flatMap(words)
        const i = a.findIndex((word, n) => word !== b[n])
        return i === -1 ? null : { source: a.slice(i - 3, i + 4).join(' '), pages: b.slice(i - 3, i + 4).join(' ') }
      })()
    },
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
    if (result) {
      if (result.error) return result
      result.pdfPages = await printedPdfPages(await win.webContents.executeJavaScript('window.__pdfHtml'))
      return result
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return { error: 'no result from the page' }
}

// Prints the pages as P2PMD's Export PDF does (pdf-export-ipc.js) and counts
// the PDF's pages.
async function printedPdfPages (html) {
  const printWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } })
  try {
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await printWindow.webContents.printToPDF(buildPrintOptions(html))
    return (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length
  } finally {
    printWindow.destroy()
  }
}

app.whenReady()
  .then(run)
  .catch((error) => ({ error: String(error?.stack || error) }))
  .then((result) => {
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`)
    app.exit(0)
  })
