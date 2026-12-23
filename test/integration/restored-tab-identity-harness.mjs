// Runs in Electron for restored-tab-identity.e2e.test.js: a new tab and a tab
// that gets its history back, as the tab bar makes them, load the same site,
// and it reports what each told it about the browser.
import http from 'http'
import path from 'path'
import electron from 'electron'

import { PLACEHOLDER, registerNavigationRestore, watchHost } from '../../src/navigation-restore.js'

const { app, BrowserWindow } = electron

const RESULT_PREFIX = '__PEERSKY_RESULT__'

const userDataAt = process.argv.indexOf('--user-data')
if (userDataAt !== -1) app.setPath('userData', path.resolve(process.argv[userDataAt + 1]))

const PAGE = `<!doctype html><title>who are you</title><script>
  const { brands, platform } = navigator.userAgentData
  fetch('/told' + location.pathname, { method: 'POST', body: JSON.stringify({ userAgent: navigator.userAgent, brands, platform }) })
</script>`

async function run () {
  const loads = {}
  const told = {}
  const server = http.createServer((req, res) => {
    const tab = req.url.split('/').pop()
    if (req.method === 'POST') {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        const headers = ['user-agent', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'].map((name) => req.headers[name] ?? null)
        told[tab] = { ...JSON.parse(body), headers }
        res.end()
      })
      return
    }
    loads[tab] = (loads[tab] || 0) + 1
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(tab === 'host' ? '<!doctype html><title>host</title>' : PAGE)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const site = `http://localhost:${server.address().port}`

  registerNavigationRestore()
  const win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, nodeIntegration: true, contextIsolation: false } })
  watchHost(win.webContents)
  const guests = []
  win.webContents.on('did-attach-webview', (_event, guest) => guests.push(guest))
  await win.loadURL(site + '/host')
  await win.webContents.executeJavaScript(`{
    const open = (src) => {
      const webview = document.createElement('webview')
      webview.setAttribute('src', src)
      document.body.append(webview)
    }
    open('${site}/new')
    const entries = [{ url: '${site}/before' }, { url: '${site}/restored' }]
    require('electron').ipcRenderer.sendSync('queue-navigation-restore', { token: 'one', entries, index: 1, url: '${site}/restored' })
    open('${PLACEHOLDER}one')
    0
  }`)
  const until = Date.now() + 20000
  while (!(told.new && told.restored) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
  // A page that loads twice does so right away.
  await new Promise((resolve) => setTimeout(resolve, 700))
  const restored = guests.find((guest) => guest.getURL().endsWith('/restored'))

  console.log(`${RESULT_PREFIX}${JSON.stringify({ told, loads, canGoBack: restored?.navigationHistory.canGoBack() })}`)
  server.close()
}

app.whenReady()
  .then(run)
  .catch((error) => console.log(`${RESULT_PREFIX}${JSON.stringify({ error: error?.stack || String(error) })}`))
  .finally(() => {
    app.exit(0)
    setTimeout(() => process.exit(0), 3000)
  })
