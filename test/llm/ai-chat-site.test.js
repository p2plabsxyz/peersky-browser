import { expect } from 'chai'
import fs from 'node:fs'
import http from 'node:http'
import esmock from 'esmock'
import { EventEmitter } from 'node:events'
import {
  MAX_SITE_BYTES, MAX_SITE_FILES, PREVIEW_CSP, PREVIEW_SANDBOX, RUN_SANDBOX, SITE_RULES, asksForSite, cleanSite, siteDocument, siteFolder, siteHasScripts, siteLink, siteOf, sitePath, sitePublishFolder, siteRecord
} from '../../src/pages/p2p/ai-chat/site.js'

const fence = (lang, text) => '```' + lang + '\n' + text + '\n```'
const page = (body, head = '') => `<!DOCTYPE html>\n<html lang="mr">\n<head><meta charset="UTF-8"><title>दैनिक सुविचार</title>${head}</head>\n<body>${body}</body>\n</html>`

// What the 4B wrote for "can you create simple daily positive marathi
// suvichar site here?", cut short.
const ONE_PAGE = 'Here is a simple site.\n\n' + fence('html', page('<h1>सुविचार</h1><button onclick="next()">नवीन</button><script>function next(){}</script>', '<style>body{font-family:sans-serif}</style>')) + '\n\nSave it as index.html and open it.'

describe('AI Chat: a site in an answer', function () {
  it('finds a whole page in an html block, as index.html', function () {
    const site = siteOf(ONE_PAGE)
    expect(site.entry).to.equal('index.html')
    expect(site.files).to.have.length(1)
    expect(site.files[0].text).to.include('<h1>सुविचार</h1>')
  })

  it('shows no site for snippets, other code, plain answers, or an answer still coming', function () {
    expect(siteOf('Use `<div>` for that.\n\n' + fence('html', '<div class="card">Hi</div>'))).to.equal(null)
    expect(siteOf(fence('js', 'const a = [1, 2, 2]; console.log([...new Set(a)])'))).to.equal(null)
    expect(siteOf(fence('python', 'print("<html>")'))).to.equal(null)
    expect(siteOf('A site is a set of pages. <html> starts one.')).to.equal(null)
    expect(siteOf('```html\n<!DOCTYPE html>\n<html><body>Still wri')).to.equal(null)
    expect(siteOf(null)).to.equal(null)
  })

  it('puts named CSS and JavaScript beside the page, by the name before each block or on its first line', function () {
    const answer = [
      '### index.html',
      fence('html', page('<h1>Hi</h1><script src="js/app.js"></script>', '<link rel="stylesheet" href="./style.css">')),
      '**style.css**',
      fence('css', 'body { color: teal }'),
      fence('javascript', '// js/app.js\ndocument.title = "x"'),
      // A piece of a file shown later is not the file.
      'Then change this line in style.css:',
      fence('css', 'h1 { color: red }')
    ].join('\n\n')
    const site = siteOf(answer)
    expect(site.files.map(f => f.path)).to.deep.equal(['index.html', 'style.css', 'js/app.js'])
    expect(site.files[1].text).to.equal('body { color: teal }')
  })

  it('gives unnamed CSS and JavaScript the names the page asks for, and drops the rest', function () {
    const answer = [
      fence('html', page('<script src="script.js"></script>', '<link rel="stylesheet" href="styles.css">')),
      fence('css', 'body { margin: 0 }'),
      fence('js', 'alert(1)'),
      fence('js', 'console.log("an aside")')
    ].join('\n\n')
    expect(siteOf(answer).files.map(f => f.path)).to.deep.equal(['index.html', 'styles.css', 'script.js'])
    // "The CSS for index.html" names no CSS file.
    const misnamed = fence('html', page('x')) + '\n\nThe CSS for index.html:\n\n' + fence('css', 'p{}')
    expect(siteOf(misnamed).files.map(f => f.path)).to.deep.equal(['index.html'])
  })

  it('takes only plain paths of known kinds, and a site of a size', function () {
    for (const bad of ['../x.html', '/etc/passwd.txt', 'a/../../b.css', '.env.js', 'x.exe', 'x', 'a\\b.css', 'https://e.com/a.js', 'C:/a.css', 'a b.css', 'x'.repeat(120) + '.css']) {
      expect(sitePath(bad), bad).to.equal(null)
    }
    expect(sitePath('./css/style.css')).to.equal('css/style.css')
    const files = (n, size = 10) => Array.from({ length: n }, (_, i) => ({ path: i ? `f${i}.css` : 'index.html', text: 'x'.repeat(size) }))
    expect(cleanSite({ entry: 'index.html', files: files(MAX_SITE_FILES) })).to.not.equal(null)
    expect(cleanSite({ entry: 'index.html', files: files(MAX_SITE_FILES + 1) })).to.equal(null)
    expect(cleanSite({ entry: 'index.html', files: files(2, MAX_SITE_BYTES / 2 + 1) })).to.equal(null)
    expect(cleanSite({ entry: 'f1.css', files: files(2) })).to.equal(null)
    expect(cleanSite({ entry: 'index.html', files: [{ path: 'index.html', text: 'a' }, { path: 'INDEX.html', text: 'b' }] })).to.equal(null)
    expect(cleanSite({ entry: 'index.html', files: [{ path: 'index.html', text: 7 }] })).to.equal(null)
    expect(cleanSite('index.html')).to.equal(null)
  })

  it('previews the page in one document that loads nothing, its files inside', function () {
    const site = siteOf([
      fence('html', page('<script src="app.js"></script><script src="https://cdn.example.com/x.js"></script>', '<link rel="stylesheet" href="style.css">')),
      '`style.css`', fence('css', 'p { color: red } </style><script>bad()</script>'),
      '`app.js`', fence('js', 'const s = "</script>"')
    ].join('\n\n'))
    const doc = siteDocument(site, { head: '<script>SHIM</script>' })
    // The doctype stays first, then the rule and the shim, before the page.
    expect(doc.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="' + PREVIEW_CSP + '"><script>SHIM</script>')).to.equal(true)
    expect(doc).to.include('<style>p { color: red } <\\/style><script>bad()</script></style>')
    expect(doc).to.include('<script>const s = "<\\/script>"</script>')
    // What it names from the web stays as written, and the rule blocks it.
    expect(doc).to.include('<script src="https://cdn.example.com/x.js"></script>')
    expect(PREVIEW_CSP).to.match(/^default-src 'none';/)
    expect(PREVIEW_CSP).to.include("form-action 'none'")
    expect(PREVIEW_CSP).to.not.match(/https?:|\*/)
  })

  it('names a published folder by the title, one of its own for a title in another script', function () {
    expect(siteFolder('Daily Positive Suvichar!')).to.equal('daily-positive-suvichar')
    expect(siteFolder('  ../../etc  ')).to.equal('etc')
    expect(siteFolder('दैनिक सुविचार')).to.match(/^site-[0-9a-f]{8}$/)
    expect(siteFolder('दैनिक सुविचार')).to.equal(siteFolder('दैनिक सुविचार'))
    expect(siteFolder('दैनिक सुविचार')).to.not.equal(siteFolder('आजचा सुविचार'))
    expect(siteFolder('')).to.equal('site')
  })

  // Published again with the same title, a site went to the same folder:
  // its first link showed the second site, with the first one's other files.
  it('publishes to Hyper in a folder of its own each time, by the title and the time', function () {
    expect(sitePublishFolder('Daily Positive Suvichar!', 1764000000000)).to.equal('daily-positive-suvichar-' + (1764000000000).toString(36))
    expect(sitePublishFolder('Bakery', 1)).to.not.equal(sitePublishFolder('Bakery', 2))
    // A folder the upload takes (peerpad/share.js publish).
    for (const title of ['x'.repeat(200), 'दैनिक सुविचार', '']) expect(sitePublishFolder(title)).to.match(/^[a-z0-9][a-z0-9-]{0,79}$/)
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    expect(card).to.include("const folder = via === 'hyper' ? sitePublishFolder(named) : siteFolder(named || sitePageTitle(site));")
  })

  it('links to the first page when it is not index.html, which a folder would open', function () {
    expect(siteLink('hyper://abc/bakery-1/', { entry: 'index.html' })).to.equal('hyper://abc/bakery-1/')
    expect(siteLink('hyper://abc/todo-1/', { entry: 'todo.html' })).to.equal('hyper://abc/todo-1/todo.html')
    expect(siteLink('ipfs://bafy', { entry: 'public/index.html' })).to.equal('ipfs://bafy/public/index.html')
    const site = siteOf('**todo.html**\n\n' + fence('html', page('<h1>To do</h1>')))
    expect(site.entry).to.equal('todo.html')
    const link = siteLink('hyper://abc/todo-1/', site)
    expect(siteRecord({ links: [{ url: link, title: 'To do' }] }).links[0].url).to.equal(link)
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    expect(card).to.match(/const url = siteLink\(await publish\(\{[^\n]+\}\), site\);/)
  })

  it('tells the model how to write a site only when one is asked for', function () {
    expect(asksForSite('can you create simple daily positive marathi suvichar site here?')).to.equal(true)
    expect(asksForSite('Build me a landing page for my bakery')).to.equal(true)
    expect(asksForSite('मराठी सुविचार वेबसाइट बनाओ')).to.equal(true)
    expect(asksForSite('what is a good news site?')).to.equal(false)
    expect(asksForSite('how do I increase my site traffic')).to.equal(false)
    expect(asksForSite('Write a function that removes duplicates')).to.equal(false)
    // In the phone's languages too, as its start card asks for one.
    for (const asked of ['Створи сайт для кав\'ярні', 'Crie um site para a minha loja', 'میری دکان کے لیے ویب سائٹ بناؤ', 'আমার দোকানের জন্য একটা ওয়েবসাইট বানাও', 'माझ्या दुकानासाठी वेबसाइट बनव', 'Zrób stronę internetową dla sklepu', 'Fais un site web pour ma boulangerie']) {
      expect(asksForSite(asked), asked).to.equal(true)
    }
    expect(asksForSite('Який сайт новин найкращий?')).to.equal(false)
    expect(SITE_RULES).to.include('one ```html code block')
    expect(SITE_RULES).to.not.match(/\u2014/)
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include("const site = !made && !spoken && !folder && asksForSite(question) ? '\\n\\n' + SITE_RULES : '';")
  })

  it('keeps only the links a site was published to, hyper:// and ipfs:// ones', function () {
    expect(siteRecord({ links: [{ url: 'hyper://abc/site/', title: 'Site' }, { url: 'javascript:alert(1)' }, { url: 'https://e.com' }, 7] }))
      .to.deep.equal({ links: [{ url: 'hyper://abc/site/', title: 'Site' }] })
    expect(siteRecord({ links: [] })).to.equal(null)
    expect(siteRecord(null)).to.equal(null)
  })

  // A name another file stopped giving (safeCopy, after the message actions
  // moved to msg-actions.js) stops the whole page at its first message.
  it('names nothing in the page that nothing defines', async function () {
    const { Linter } = await import('eslint')
    const linter = new Linter()
    const config = { env: { browser: true, es2022: true }, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' }, rules: { 'no-undef': 'error' } }
    for (const file of ['ai-chat/llm-chat.js', 'ai-chat/agents-ui.js', 'ai-chat/site.js', 'ai-chat/site-card.js', 'peerpad/share.js']) {
      const source = fs.readFileSync(new URL(`../../src/pages/p2p/${file}`, import.meta.url), 'utf8')
      expect(linter.verify(source, config).map(m => m.message), file).to.deep.equal([])
    }
  })

  it('shows the same card under an agent\'s answer, and PeerSky keeps its links with the agent\'s chat', function () {
    const agents = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/agents-ui.js', import.meta.url), 'utf8')
    expect(agents).to.include("import { showSite } from './site-card.js';")
    expect(agents).to.include('onSaved: () => Promise.resolve(api.saveSite(agentId, chatId, placeOf(msg.el), msg.el._site)).catch(() => {})')
    // Once its answer is all there, and for a kept answer that did not stop short.
    expect(agents).to.include("if (!event.done.content) msg.setError('No answer');\n    else siteCard(msg, entry.agentId, entry.chatId);")
    expect(agents).to.include('if (!record.stopped) siteCard(msg, agentId, id, record.site);')
    // The card opens a site in its own window and copies a link the same way in both chats.
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    expect(card).to.include("openSite = typeof window._llmBridge?.openSite === 'function' ? (site) => window._llmBridge.openSite(site) : null")
    const preload = fs.readFileSync(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.include("saveSite: (agent, chat, at, site) => ipcRenderer.invoke('ai-agents-chat-site', { ...pair(agent, chat), at: Number.isSafeInteger(at) ? at : -1, site: { links: Array.isArray(site?.links) ? site.links.slice(-6).map((l) => ({ url: l?.url, title: l?.title })) : [] } }),")
  })

  it('shows the preview sandboxed with an origin of its own, as PeerPad does', function () {
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    expect(RUN_SANDBOX.split(' ')).to.deep.equal(['allow-scripts', 'allow-forms'])
    expect(card).to.include("import { STORAGE_SHIM, inertLinks, publish } from '../peerpad/share.js';")
  })

  // Over WebRTC a script reaches any server it names, which no
  // Content-Security-Policy stops: a site a web page talked the model into
  // sent what it held to a TURN server as its answer came in.
  it('runs none of a site\'s scripts in the preview until the person clicks Run', function () {
    expect(PREVIEW_SANDBOX).to.equal('')
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    expect([...card.matchAll(/frame\.setAttribute\('sandbox', ([A-Z_]+)\)/g)].map(m => m[1])).to.deep.equal(['PREVIEW_SANDBOX', 'RUN_SANDBOX'])
    expect(card).to.include("const runBtn = siteHasScripts(site) ? button('Run') : null;")
    expect(card).to.include("runBtn?.addEventListener('click', () => {\n    frame.setAttribute('sandbox', RUN_SANDBOX);\n    frame.srcdoc = page;")
  })

  // The browser looks up the name in a <link rel="dns-prefetch"> in a frame
  // with no script and a policy that loads nothing, and a name can carry
  // what the site holds to whoever answers for it.
  it('shows a site with no <link> until Run', async function () {
    const { inertLinks } = await import('../../src/pages/p2p/peerpad/share.js')
    const card = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/site-card.js', import.meta.url), 'utf8')
    // Still, then as it is once Run is clicked.
    expect([...card.matchAll(/frame\.srcdoc = ([^;]+);/g)].map(m => m[1])).to.deep.equal(['inertLinks(page)', 'page'])
    const site = siteOf('```html\n<!DOCTYPE html><html><head><LINK rel="dns-prefetch" href="http://a.example"><link rel=preconnect href=//b.example></head><body><p>Hi</p></body></html>\n```')
    const page = siteDocument(site)
    expect(page.match(/<link[\s/>]/gi)).to.have.length(2)
    expect(inertLinks(page)).to.not.match(/<link[\s/>]/i)
    expect(inertLinks(page)).to.include('<p>Hi</p>')
  })

  it('offers Run only for a site with scripts', function () {
    expect(siteHasScripts(siteOf(ONE_PAGE))).to.equal(true)
    const plain = siteOf(fence('html', page('<h1>सुविचार</h1><p>Online, every day.</p>', '<style>h1{color:red}</style>')))
    expect(siteHasScripts(plain)).to.equal(false)
    expect(siteHasScripts({ entry: 'index.html', files: [{ path: 'index.html', text: '<!DOCTYPE html><p>Hi</p>' }, { path: 'js/app.js', text: '' }] })).to.equal(true)
    expect(siteHasScripts({ entry: 'index.html', files: [{ path: 'index.html', text: '<!DOCTYPE html><svg onload = "x()"></svg>' }] })).to.equal(true)
    expect(siteHasScripts({ entry: 'index.html', files: [{ path: 'index.html', text: '<!DOCTYPE html><a href="JavaScript:x()">a</a>' }] })).to.equal(true)
  })
})

function request (url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('AI Chat: a site opened in its own window', function () {
  const handlers = new Map()
  const appEvents = new EventEmitter()
  let settings = { llm: { enabled: true } }
  let opened = []
  let mod

  before(async function () {
    mod = await esmock.strict('../../src/llm/site-server.js', {
      electron: { app: appEvents, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, webContents: { getAllWebContents: () => [] } },
      '../../src/settings-manager.js': { default: { get settings () { return settings } } }
    })
    mod.setupSiteIpc({ openWindow: (url) => opened.push(url) })
  })

  const site = { entry: 'index.html', files: [{ path: 'index.html', text: '<!DOCTYPE html><p>नमस्कार</p>' }, { path: 'css/style.css', text: 'p{}' }] }
  const owner = () => {
    const wc = new EventEmitter()
    wc.id = Math.floor(Math.random() * 1e9)
    return wc
  }
  const event = (wc, url = 'peersky://p2p/ai-chat/') => ({ sender: wc, senderFrame: { url } })

  // A page at 127.0.0.1 or localhost may use the local AI API, so a site has
  // a name of its own under .localhost, which the browser keeps here.
  it('serves the site on this computer alone, under a random name, its files only, read-only', async function () {
    const served = await mod.serveSite(site)
    try {
      expect(served.url).to.match(/^http:\/\/[0-9a-f]{32}\.localhost:\d+\/$/)
      const { host, port } = new URL(served.url)
      const at = (path) => `http://127.0.0.1:${port}${path}`
      const get = (path, headers = {}) => request(at(path), { Host: host, ...headers })
      const index = await get('/')
      expect(index.status).to.equal(200)
      expect(index.body).to.equal('<!DOCTYPE html><p>नमस्कार</p>')
      expect(index.headers['content-type']).to.equal('text/html; charset=utf-8')
      expect(index.headers['cache-control']).to.equal('no-store')
      expect(index.headers['x-content-type-options']).to.equal('nosniff')
      // It loads its own files and nothing from anywhere else, as its
      // preview: an <img> or fetch() to another site would carry the chat.
      expect(index.headers['content-security-policy']).to.be.a('string').and.equal(mod.SITE_CSP)
      expect(index.headers['x-dns-prefetch-control']).to.equal('off')
      const rules = mod.SITE_CSP.split(';').map((r) => r.trim().split(/\s+/))
      expect(rules.find(([name]) => name === 'default-src')).to.deep.equal(['default-src', "'self'"])
      for (const [name, ...sources] of rules) {
        const allowed = ['form-action', 'base-uri'].includes(name) ? ["'none'"] : ["'self'", "'unsafe-inline'", 'data:', 'blob:']
        expect(sources.every((s) => allowed.includes(s)), name).to.equal(true)
      }
      expect((await get('/css/style.css')).headers['content-type']).to.equal('text/css; charset=utf-8')
      expect((await get('/css/style.css')).headers['content-security-policy']).to.equal(mod.SITE_CSP)
      expect((await get('/index.html')).status).to.equal(200)
      // Outside the site, or a file it does not have: nothing.
      expect((await get('/../../etc/passwd')).status).to.equal(404)
      expect((await get('/%2e%2e/%2e%2e/etc/passwd')).status).to.equal(404)
      expect((await get('/secret.txt')).status).to.equal(404)
      // Any other name for it is turned away: 127.0.0.1, localhost, or one
      // that only points here (DNS rebinding).
      for (const other of [`127.0.0.1:${port}`, `localhost:${port}`, `evil.example.com:${port}`, `${'0'.repeat(32)}.localhost:${port}`]) {
        expect((await get('/', { Host: other })).status, other).to.equal(421)
      }
      const put = await new Promise((resolve) => {
        const req = http.request(at('/index.html'), { method: 'PUT', headers: { Host: host } }, (res) => resolve(res.statusCode))
        req.end('x')
      })
      expect(put).to.equal(405)
    } finally {
      served.close()
    }
  })

  // A model asked for a to-do list may name its page todo.html, and the
  // window said "Not found".
  it('opens at the first page whatever its name, with the files beside it', async function () {
    const first = '<!DOCTYPE html><link rel="stylesheet" href="style.css"><h1>To do</h1>'
    for (const folder of ['', 'public/']) {
      const served = await mod.serveSite({ entry: `${folder}todo.html`, files: [{ path: `${folder}todo.html`, text: first }, { path: `${folder}style.css`, text: 'h1{}' }] })
      try {
        const { host, port } = new URL(served.url)
        const get = (path) => request(`http://127.0.0.1:${port}${path}`, { Host: host })
        const home = await get('/')
        expect(home.status).to.equal(302)
        expect(home.headers.location).to.equal(`/${folder}todo.html`)
        expect((await get(home.headers.location)).body).to.equal(first)
        expect((await get(new URL('style.css', `http://${host}${home.headers.location}`).pathname)).body).to.equal('h1{}')
        expect((await get('/index.html')).status).to.equal(404)
      } finally {
        served.close()
      }
    }
  })

  it('opens only for AI Chat, with AI on, a site it can serve; one server per site, closed when the page goes', async function () {
    const open = handlers.get('ai-chat-site-open')
    const wc = owner()
    await expectReject(open(event(wc, 'peersky://p2p/peerpad/'), site), /Only AI Chat/)
    await expectReject(open(event(wc, 'https://example.com/'), site), /Only AI Chat/)
    settings = { llm: { enabled: false } }
    await expectReject(open(event(wc), site), /AI is off/)
    settings = { llm: { enabled: true } }
    await expectReject(open(event(wc), { entry: 'index.html', files: [{ path: '../index.html', text: 'x' }] }), /too big/)

    opened = []
    const { url } = await open(event(wc), site)
    expect(opened).to.deep.equal([url])
    expect((await open(event(wc), site)).url).to.equal(url)
    expect(mod.openCount(wc.id)).to.equal(1)
    const { host, port } = new URL(url)
    expect((await request(`http://127.0.0.1:${port}/`, { Host: host })).status).to.equal(200)
    wc.emit('destroyed')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mod.openCount(wc.id)).to.equal(0)
    const after = await request(`http://127.0.0.1:${port}/`, { Host: host }).catch((err) => err)
    expect(after).to.be.an('error')
  })

  it('keeps at most a few sites open for one page', async function () {
    const open = handlers.get('ai-chat-site-open')
    const wc = owner()
    for (let i = 0; i < mod.MAX_OPEN + 3; i++) {
      await open(event(wc), { entry: 'index.html', files: [{ path: 'index.html', text: `<p>${i}</p>` }] })
    }
    expect(mod.openCount(wc.id)).to.equal(mod.MAX_OPEN)
    wc.emit('destroyed')
  })

  it('keeps a frame in AI Chat from leaving its page, and nothing else', function () {
    const contents = new EventEmitter()
    let url = 'peersky://p2p/ai-chat/'
    contents.getURL = () => url
    appEvents.emit('web-contents-created', {}, contents)
    const go = (details) => {
      let stopped = false
      contents.emit('will-frame-navigate', { ...details, preventDefault: () => { stopped = true } })
      return stopped
    }
    expect(go({ isMainFrame: false, url: 'https://example.com/?leak=1' })).to.equal(true)
    expect(go({ isMainFrame: false, url: 'http://127.0.0.1:9/' })).to.equal(true)
    expect(go({ isMainFrame: false, url: 'about:srcdoc' })).to.equal(false)
    expect(go({ isMainFrame: false, url: 'about:srcdoc#top' })).to.equal(false)
    expect(go({ isMainFrame: true, url: 'peersky://p2p/ai-chat/' })).to.equal(false)
    url = 'https://example.com/'
    expect(go({ isMainFrame: false, url: 'https://example.com/frame' })).to.equal(false)
  })
})

async function expectReject (promise, pattern) {
  try {
    await promise
  } catch (err) {
    expect(err.message).to.match(pattern)
    return
  }
  throw new Error('expected a rejection')
}
