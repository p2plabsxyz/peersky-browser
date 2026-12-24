import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp } from 'fs/promises'
import esmock from 'esmock'
import { connectionFor, connectionForPage, failedAddressOf, setErrorPageKey } from '../../src/utils.js'
import { clearDataText, isSecurePageUrl } from '../../src/pages/static/js/site-info-popup.js'

describe('site-info connection labels', function () {
  it('marks http as not secure', function () {
    expect(connectionFor('http:')).to.deep.equal({
      secure: false,
      label: 'Not secure'
    })
  })

  it('keeps https wording about TLS', function () {
    expect(connectionFor('https:').label).to.equal('Connection is secure')
    expect(connectionFor('https:').secure).to.equal(true)
  })

  it('uses protocol names for p2p schemes instead of https wording', function () {
    expect(connectionFor('ipfs:').label).to.equal('IPFS')
    expect(connectionFor('ipns:').label).to.equal('IPFS')
    expect(connectionFor('hyper:').label).to.equal('Hypercore')
    expect(connectionFor('bt:').label).to.equal('BitTorrent')
    expect(connectionFor('peersky:').label).to.equal('PeerSky page')
    expect(connectionFor('hs:').label).to.equal('Holesail')
    expect(connectionFor('pubsub:').label).to.equal('PubSub')
  })

  it('covers other navigable schemes that used to fall through', function () {
    expect(connectionFor('about:').secure).to.equal(true)
    expect(connectionFor('browser:').label).to.equal('PeerSky page')
    expect(connectionFor('blob:').secure).to.equal(true)
    expect(connectionFor('data:').secure).to.equal(false)
  })
})

/**
 * peersky://home blanks its own address bar so the search placeholder shows
 * through. That blank string used to be what drove the shield as well, so the
 * home page reported "not secure" with a crossed-out shield. The address to
 * display and the page that is loaded have to stay separate values.
 */
describe('site-info shield on the home page', function () {
  it('treats the home page as secure', function () {
    expect(isSecurePageUrl('peersky://home')).to.equal(true)
    expect(isSecurePageUrl('peersky://home/')).to.equal(true)
  })

  it('reports a blank address as not secure, which is why it must not drive the shield', function () {
    expect(isSecurePageUrl('')).to.equal(false)
  })

  it('still crosses out plain http', function () {
    expect(isSecurePageUrl('http://example.com')).to.equal(false)
  })
})

// An error page showed peersky://error.html/?code=... in the address bar, and a
// site whose certificate failed showed "Connection is secure".
describe('an error page', function () {
  const key = 'k'.repeat(48)
  const failed = 'https://self-signed.example/a?b=1'
  const page = 'peersky://error.html/?' + new URLSearchParams({ code: '-202', name: 'CertAuthorityInvalidError', msg: 'ERR_CERT_AUTHORITY_INVALID', url: failed, key })
  before(function () { setErrorPageKey(key) })
  after(function () { setErrorPageKey(null) })

  it('stands for the address that failed', function () {
    expect(failedAddressOf(page)).to.equal(failed)
  })

  it('stands for no address the browser would not load, and other pages for none', function () {
    expect(failedAddressOf('peersky://error.html/?url=' + encodeURIComponent('javascript:alert(1)'))).to.equal(null)
    expect(failedAddressOf('peersky://error.html/?code=-105')).to.equal(null)
    expect(failedAddressOf('peersky://home')).to.equal(null)
    expect(failedAddressOf('https://example.com/error.html?url=https://a.example/')).to.equal(null)
    expect(failedAddressOf(undefined)).to.equal(null)
  })

  // Any page can open peersky://error.html with an address and text of its
  // own, which put a bank's address in the address bar over the page's text.
  it('stands for nothing on an error page a page made up', function () {
    const madeUp = (extra) => 'peersky://error.html/?' + new URLSearchParams({ code: '-2', name: 'Account locked', msg: 'Call us', url: 'https://www.paypal.com/', ...extra })
    expect(failedAddressOf(madeUp({}))).to.equal(null)
    expect(failedAddressOf(madeUp({ key: 'guess' }))).to.equal(null)
    expect(failedAddressOf(madeUp({ key }))).to.equal('https://www.paypal.com/')
    setErrorPageKey(null)
    expect(failedAddressOf(madeUp({ key }))).to.equal(null)
    setErrorPageKey(key)
  })

  it('takes its key from the browser window, which only that window gets', async function () {
    const { readFile } = await import('fs/promises')
    const renderer = (await readFile(new URL('../../src/renderer.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    const main = (await readFile(new URL('../../src/main.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(renderer).to.contain("setErrorPageKey(ipcRenderer.sendSync('error-page-key'))")
    expect(renderer).to.contain("key: errorPageKeyOf() || ''")
    expect(main).to.contain("event.sender.getType() === 'window' && event.sender.getURL().startsWith('file:')")
    expect(main).to.contain('event.returnValue = shell ? errorPageKey : null')
  })

  it('is not secure', function () {
    expect(connectionForPage(page)).to.deep.equal({ secure: false, label: 'Not secure' })
    expect(isSecurePageUrl(page)).to.equal(false)
    expect(connectionForPage('https://example.com/')).to.deep.equal({ secure: true, label: 'Connection is secure' })
    expect(isSecurePageUrl('peersky://settings')).to.equal(true)
  })

  it('tells about the site that failed in the site panel', async function () {
    const handlers = new Map()
    const { setupSiteInfoIpc } = await esmock.strict('../../src/site-info-ipc.js', {
      electron: { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, BrowserWindow: { fromWebContents: () => null } },
      '../../src/permissions.js': {
        MANAGED_PERMISSIONS: [],
        getPermissionsForOrigin: () => ({}),
        setPermission () {},
        resetPermissionsForOrigin () {},
        isValidOrigin: () => true,
        permissionOriginFromUrl: (url) => new URL(url).origin,
        permissionsShownFor: () => [],
        storageOriginFor: (origin) => origin
      },
      '../../src/extensions/index.js': { default: { listExtensions: async () => [] } },
      '../../src/session.js': { getIncognitoSession: () => null }
    })
    setupSiteInfoIpc({ cookies: { get: async () => [] } })
    const info = await handlers.get('site-info-get')({ sender: {} }, page)
    expect(info.hostname).to.equal('self-signed.example')
    expect(info.origin).to.equal('https://self-signed.example')
    expect(info.connection).to.deep.equal({ secure: false, label: 'Not secure' })
  })

  it('is what the window shows in the address bar while the tab is on it', async function () {
    const { readFile } = await import('fs/promises')
    const renderer = (await readFile(new URL('../../src/renderer.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(renderer).to.contain('const shownAddress = (url) => failedAddressOf(url) || url')
    expect(renderer.match(/nav\.setStyledUrl\(shownAddress\(url\), url\)/g)).to.have.length(2)
  })
})

// Each app added under peersky://myapps has its own answers, kept under
// peersky://myapps/<id>. The panel shows and changes those of the app in the
// tab. Site data is another matter: the added apps share one web origin, so
// Clear site data clears it for all of them, and says so.
describe('the site panel on an app added under peersky://myapps', function () {
  const NOTES = 'peersky://myapps/notes'
  const BOARD = 'peersky://myapps/board'

  // The panel's handlers over the real permission store.
  async function loadPanel () {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-site-info-'))
    const handlers = new Map()
    const cleared = []
    const counted = []
    const electron = {
      app: { getPath: () => userData },
      dialog: { showMessageBox: async () => ({ response: 2 }) },
      shell: {},
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] }
    }
    const { setupSiteInfoIpc } = await esmock.strict('../../src/site-info-ipc.js', {
      '../../src/extensions/index.js': { default: { listExtensions: async () => [], listBrowserActions: async () => [] } },
      '../../src/session.js': { getIncognitoSession: () => null }
    }, { electron })
    setupSiteInfoIpc({
      cookies: { get: async ({ url }) => { counted.push(url); return [] } },
      clearStorageData: async (options) => { cleared.push(options) }
    })
    // The browser window, which the panel is part of.
    const panel = { sender: { isDestroyed: () => false, getType: () => 'window' } }
    const call = (channel, ...args) => handlers.get(channel)(panel, ...args)
    return { call, cleared, counted }
  }

  it('shows the app by name, with its own answers', async function () {
    const { call, counted } = await loadPanel()
    const info = await call('site-info-get', 'peersky://myapps/notes/write.html?draft=1')
    expect(info).to.deep.include({ ok: true, origin: NOTES, hostname: 'myapps/notes', protocol: 'peersky:', canEditPermissions: true, sharedData: true })
    expect(info.permissions.llm).to.equal('ask')
    expect(counted).to.deep.equal(['peersky://myapps/notes/'])
    // The site settings page opens with the key alone, which reads the same.
    expect(await call('site-info-get', NOTES)).to.deep.include({ origin: NOTES, hostname: 'myapps/notes', sharedData: true })
    // With no app in the address there is nothing to set.
    const none = await call('site-info-get', 'peersky://myapps/')
    expect(none).to.deep.include({ origin: '', hostname: 'myapps', canEditPermissions: false, sharedData: false })
  })

  it('sets and resets one app\'s answers, and leaves the other\'s', async function () {
    const { call } = await loadPanel()
    expect(await call('site-info-set-permission', { origin: NOTES, permission: 'llm', state: 'allow' })).to.deep.equal({ ok: true })
    expect(await call('site-info-set-permission', { origin: BOARD, permission: 'llm', state: 'block' })).to.deep.equal({ ok: true })
    expect((await call('site-info-get', 'peersky://myapps/notes/')).permissions.llm).to.equal('allow')
    expect((await call('site-info-get', 'peersky://myapps/board/')).permissions.llm).to.equal('block')
    expect(await call('site-info-reset-permissions', NOTES)).to.deep.equal({ ok: true, cleared: 1 })
    expect((await call('site-info-get', 'peersky://myapps/notes/')).permissions.llm).to.equal('ask')
    expect((await call('site-info-get', 'peersky://myapps/board/')).permissions.llm).to.equal('block')
    // The key the added apps shared is no site any more.
    expect(await call('site-info-set-permission', { origin: 'peersky://myapps', permission: 'llm', state: 'allow' })).to.deep.equal({ ok: false, error: 'invalid origin' })
    expect(await call('site-info-reset-permissions', 'peersky://myapps')).to.deep.equal({ ok: false, error: 'invalid origin' })
    expect(await call('site-info-clear-data', 'peersky://myapps')).to.deep.equal({ ok: false, error: 'invalid origin' })
  })

  it('clears site data by the web origin, which the added apps share', async function () {
    const { call, cleared } = await loadPanel()
    expect(await call('site-info-clear-data', NOTES)).to.deep.equal({ ok: true })
    expect(await call('site-info-clear-data', 'https://example.com')).to.deep.equal({ ok: true })
    expect(await call('site-info-clear-data', 'hyper://abc123')).to.deep.equal({ ok: true })
    expect(cleared.map((options) => options.origin)).to.deep.equal(['peersky://myapps', 'https://example.com', 'hyper://abc123'])
    expect(cleared[0].storages).to.include('localstorage')
  })

  it('says that clearing clears it for every added app, and for a site names the site', async function () {
    const { call } = await loadPanel()
    const app = clearDataText(await call('site-info-get', 'peersky://myapps/notes/'))
    expect(app.title).to.equal('Clear data from every app you added?')
    expect(app.detail).to.match(/^The apps you added keep their site data together, .* for all of them\. Permissions are not changed\.$/)
    const site = await call('site-info-get', 'https://example.com/page')
    expect(site).to.deep.include({ origin: 'https://example.com', hostname: 'example.com', sharedData: false })
    expect(clearDataText(site)).to.deep.equal({
      title: 'Clear data from example.com?',
      detail: 'This will remove cookies, local storage, IndexedDB, cached data, and service workers for this origin. Permissions are not changed.'
    })
    // The site settings page is a plain script: it says the same.
    const { readFile } = await import('fs/promises')
    const page = (await readFile(new URL('../../src/pages/static/js/site-settings-page.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    const html = (await readFile(new URL('../../src/pages/site-settings.html', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(page).to.include('const shared = currentInfo?.sharedData === true')
    expect(page).to.include(`'${app.title}'`)
    expect(page).to.include(`'${app.detail}'`)
    expect(page).to.include(`'${clearDataText(site).detail}'`)
    expect(html).to.include('id="clear-detail"')
  })

  it('leaves the panel for every other page as it was', async function () {
    const { call, counted } = await loadPanel()
    expect(await call('site-info-get', 'peersky://p2p/p2pmd/')).to.deep.include({ origin: 'peersky://p2p', hostname: 'p2p', sharedData: false })
    expect(await call('site-info-get', 'hyper://abc123/app/')).to.deep.include({ origin: 'hyper://abc123', hostname: 'abc123', sharedData: false })
    expect(await call('site-info-get', 'http://localhost:8080/x')).to.deep.include({ origin: 'http://localhost:8080', hostname: 'localhost', sharedData: false })
    expect(counted).to.deep.equal(['peersky://p2p/', 'hyper://abc123/', 'http://localhost:8080/'])
  })
})
