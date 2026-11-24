import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, readFile } from 'fs/promises'
import esmock from 'esmock'
import { EventEmitter } from 'events'

// The tab dialogs (src/tab-dialogs.js): no page here is a tab's, unless a
// test says otherwise.
const NO_TABS = { askInTab: async () => null, closeTabDialogs () {}, tabHost: () => null }

// A tab's page and the dialogs over it: askInTab answers from the list.
function tabWithDialogs (answers) {
  const asked = []
  const closed = []
  const guest = new EventEmitter()
  guest.id = 7
  guest.getType = () => 'webview'
  const tab = {
    tabHost: (contents) => contents?.getType?.() === 'webview' ? { id: 1 } : null,
    askInTab: async (contents, dialog) => {
      asked.push(dialog)
      return answers.shift() ?? null
    },
    closeTabDialogs: (id, kinds) => closed.push([id, kinds])
  }
  const dialog = {
    calls: 0,
    async showMessageBox () {
      dialog.calls++
      return { response: 1 }
    }
  }
  return { tab, guest, asked, closed, dialog }
}

async function loadPermissions (dialog = { showMessageBox: async () => ({ response: 1 }) }, tabDialogs = NO_TABS) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-perms-'))
  let requestHandler = null
  let checkHandler = null

  const mod = await esmock.strict('../../src/permissions.js', {
    electron: {
      app: { getPath: () => userData },
      dialog,
      BrowserWindow: {
        fromWebContents: () => null,
        getAllWindows: () => []
      }
    },
    '../../src/tab-dialogs.js': tabDialogs
  })

  const session = {
    setPermissionRequestHandler (fn) { requestHandler = fn },
    setPermissionCheckHandler (fn) { checkHandler = fn }
  }
  await mod.setupPermissionHandler(session)

  return { ...mod, userData, requestHandler, checkHandler }
}

describe('permission cache', function () {
  it('accepts http(s) and browser scheme origins, rejects opaque ones', async function () {
    const { setPermission, isValidOrigin, permissionOriginFromUrl } = await loadPermissions()
    expect(isValidOrigin('https://example.com')).to.equal(true)
    expect(isValidOrigin('peersky://backup')).to.equal(true)
    expect(isValidOrigin('ipfs://bafy')).to.equal(true)
    expect(isValidOrigin('file://')).to.equal(true)
    expect(permissionOriginFromUrl('peersky://backup/scan')).to.equal('peersky://backup')
    expect(permissionOriginFromUrl('file:///C:/x')).to.equal('file://')
    expect(isValidOrigin('unknown')).to.equal(false)
    expect(isValidOrigin('null')).to.equal(false)
    expect(setPermission('about:blank', 'geolocation', 'allow')).to.deep.equal({
      ok: false,
      error: 'invalid origin'
    })
    expect(setPermission('data:text/html,hi', 'geolocation', 'allow')).to.deep.equal({
      ok: false,
      error: 'invalid origin'
    })
  })

  it('sets, reads, and resets permanent decisions', async function () {
    const {
      setPermission,
      getPermissionsForOrigin,
      resetPermissionsForOrigin
    } = await loadPermissions()
    const origin = 'https://example.com'

    expect(getPermissionsForOrigin(origin).geolocation).to.equal('ask')
    expect(setPermission(origin, 'geolocation', 'allow')).to.deep.equal({ ok: true })
    expect(getPermissionsForOrigin(origin).geolocation).to.equal('allow')

    expect(setPermission(origin, 'notifications', 'block')).to.deep.equal({ ok: true })
    expect(getPermissionsForOrigin(origin).notifications).to.equal('block')

    expect(setPermission(origin, 'geolocation', 'ask')).to.deep.equal({ ok: true })
    expect(getPermissionsForOrigin(origin).geolocation).to.equal('ask')

    expect(resetPermissionsForOrigin(origin)).to.be.at.least(1)
    expect(getPermissionsForOrigin(origin).notifications).to.equal('ask')
  })

  it('silently grants clipboard-sanitized-write on request and check', async function () {
    const { requestHandler, checkHandler } = await loadPermissions()
    let granted = null
    requestHandler({ getURL: () => 'peersky://settings' }, 'clipboard-sanitized-write', (ok) => {
      granted = ok
    })
    expect(granted).to.equal(true)
    expect(checkHandler(null, 'clipboard-sanitized-write', 'peersky://settings')).to.equal(true)
  })

  // PeerChat's media viewer saved through the save dialog, and the write that
  // followed was refused, so it fell back to a download link that asked where
  // to save a second time. The file the person picked is now writable, by the
  // browser's own pages only.
  it('lets the browser\'s own pages use a file the person picked, and nothing more', async function () {
    const { requestHandler, checkHandler, isOwnPageFileAccess } = await loadPermissions()
    const own = { getURL: () => 'peersky://p2p/peerchat/' }
    const site = { getURL: () => 'https://example.com/' }
    const ask = (webContents, details) => new Promise((resolve) => requestHandler(webContents, 'fileSystem', resolve, details))
    const file = { filePath: '/Users/me/Downloads/photo.png', isDirectory: false, fileAccessType: 'writable' }
    expect(await ask(own, { ...file, requestingUrl: 'peersky://p2p/peerchat/' })).to.equal(true)
    expect(await ask(own, file)).to.equal(true)
    expect(await ask(own, { ...file, isDirectory: true, requestingUrl: 'peersky://p2p/peerchat/' })).to.equal(false)
    expect(await ask(site, { ...file, requestingUrl: 'https://example.com/' })).to.equal(false)
    expect(checkHandler(own, 'fileSystem', 'peersky://p2p', { isDirectory: false })).to.equal(true)
    expect(checkHandler(site, 'fileSystem', 'https://example.com', { isDirectory: false })).to.equal(false)
    expect(isOwnPageFileAccess('media', { requestingUrl: 'peersky://p2p/peerchat/' })).to.equal(false)
    expect(isOwnPageFileAccess('fileSystem', null, 'peersky://p2p/peerchat/')).to.equal(false)
  })

  it('prompts on peersky pages instead of denying', async function () {
    const { requestHandler, getPermissionsForOrigin } = await loadPermissions()
    const wc = { getURL: () => 'peersky://backup' }
    await new Promise((resolve) => {
      requestHandler(wc, 'media', () => resolve())
    })
    expect(getPermissionsForOrigin('peersky://backup').media).to.equal('allow-session')
  })

  it('asks once for P2P publishing, however many writes are waiting', async function () {
    let prompts = 0
    const { requestSitePermission, getPermissionsForOrigin } = await loadPermissions({
      showMessageBox: async () => { prompts++; return { response: 0 } }
    })
    const wc = { getURL: () => 'https://site.example/' }
    const ask = () => requestSitePermission(wc, 'https://site.example', 'p2pPublish')
    expect(await Promise.all([ask(), ask(), ask()])).to.deep.equal([true, true, true])
    expect(await ask()).to.equal(true)
    expect(prompts).to.equal(1)
    expect(getPermissionsForOrigin('https://site.example').p2pPublish).to.equal('allow')
  })

  it('remembers a blocked site without asking again', async function () {
    let prompts = 0
    const { requestSitePermission } = await loadPermissions({
      showMessageBox: async () => { prompts++; return { response: 2 } }
    })
    const ask = () => requestSitePermission(null, 'hyper://abc', 'p2pPublish')
    expect(await ask()).to.equal(false)
    expect(await ask()).to.equal(false)
    expect(prompts).to.equal(1)
  })

  it('keeps Allow this time in memory only', async function () {
    const { requestHandler, getPermissionsForOrigin } = await loadPermissions()
    const wc = { getURL: () => 'https://example.com/page' }
    await new Promise((resolve) => {
      requestHandler(wc, 'geolocation', () => resolve())
    })
    expect(getPermissionsForOrigin('https://example.com').geolocation).to.equal('allow-session')
  })
})

describe('incognito permissions', function () {
  async function loadIncognito (dialog) {
    const mod = await loadPermissions(dialog)
    let requestHandler = null
    let checkHandler = null
    mod.setupIncognitoPermissionHandler({
      setPermissionRequestHandler (fn) { requestHandler = fn },
      setPermissionCheckHandler (fn) { checkHandler = fn }
    })
    return { ...mod, incognitoRequest: requestHandler, incognitoCheck: checkHandler }
  }

  const ask = (handler, url, permission) => new Promise((resolve) => {
    handler({ getURL: () => url }, permission, resolve)
  })

  it('asks with Allow and Block, and never touches the normal answers', async function () {
    const seen = []
    const { incognitoRequest, incognitoCheck, getPermissionsForOrigin, setPermission, userData } = await loadIncognito({
      showMessageBox: async (...args) => { seen.push(args.at(-1).buttons); return { response: 0 } }
    })
    setPermission('https://example.com', 'media', 'block')

    expect(await ask(incognitoRequest, 'https://example.com/call', 'media')).to.equal(true)
    expect(seen).to.deep.equal([['Allow', 'Block']])
    expect(incognitoCheck(null, 'media', 'https://example.com')).to.equal(true)
    expect(getPermissionsForOrigin('https://example.com').media).to.equal('block')
    expect(getPermissionsForOrigin('https://example.com', { incognito: true }).media).to.equal('allow-session')

    // Nothing from incognito reaches the file the normal answers are saved in.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const saved = JSON.parse(await readFile(path.join(userData, 'permissions.json'), 'utf8'))
    expect(saved).to.deep.equal({ 'https://example.com|media': false })
  })

  it('does not use what the normal profile allowed', async function () {
    let prompts = 0
    const { incognitoRequest, setPermission } = await loadIncognito({
      showMessageBox: async () => { prompts++; return { response: 1 } }
    })
    setPermission('https://example.com', 'geolocation', 'allow')
    expect(await ask(incognitoRequest, 'https://example.com/', 'geolocation')).to.equal(false)
    expect(await ask(incognitoRequest, 'https://example.com/', 'geolocation')).to.equal(false)
    expect(prompts).to.equal(1)
  })

  it('forgets every answer once incognito ends', async function () {
    const { incognitoRequest, incognitoCheck, clearIncognitoPermissions } = await loadIncognito({
      showMessageBox: async () => ({ response: 0 })
    })
    await ask(incognitoRequest, 'https://example.com/', 'fullscreen')
    expect(incognitoCheck(null, 'fullscreen', 'https://example.com')).to.equal(true)
    clearIncognitoPermissions()
    expect(incognitoCheck(null, 'fullscreen', 'https://example.com')).to.equal(false)
  })

  it('never offers P2P publishing', async function () {
    let prompts = 0
    const { incognitoRequest } = await loadIncognito({
      showMessageBox: async () => { prompts++; return { response: 0 } }
    })
    expect(await ask(incognitoRequest, 'hyper://abc/', 'p2pPublish')).to.equal(false)
    expect(prompts).to.equal(0)
  })
})

describe('the AI permission', function () {
  it('asks only on the pages that get window.llm', async function () {
    const { llmAccessFor } = await loadPermissions()
    const expected = {
      'peersky://p2p/ai-chat/': 'own',
      'peersky://settings': 'own',
      'peersky://myapps/app1/': 'ask',
      'hyper://abc/': 'ask',
      'ipfs://bafy/': 'ask',
      'ipns://example.org/': 'ask',
      'hs://abc/': 'ask',
      'file:///tmp/page.html': 'ask',
      'http://localhost:8080/': 'ask',
      'https://agregore.mauve.moe/': 'ask',
      'https://example.com/': 'none',
      'http://localhost.example.com/': 'none',
      'about:blank': 'none',
      'not a url': 'none'
    }
    for (const [url, access] of Object.entries(expected)) {
      expect(llmAccessFor(url), url).to.equal(access)
    }
  })

  it('shows AI in the site panel only where a page can ask for it', async function () {
    const { permissionsShownFor, MANAGED_PERMISSIONS } = await loadPermissions()
    const rows = (url) => permissionsShownFor(url).map(p => p.id)
    const others = MANAGED_PERMISSIONS.map(p => p.id).filter(id => id !== 'llm')
    expect(rows('hyper://abc/')).to.include('llm')
    expect(rows('ipfs://bafy/')).to.include('llm')
    expect(rows('peersky://p2p/ai-chat/')).to.deep.equal(others)
    expect(rows('https://example.com/')).to.deep.equal(others)
  })

  // It asked in a window of its own (dialog.showMessageBox), outside the
  // page and over every app on the screen.
  it('asks over the tab that asks, with the same answers, and remembers them as before', async function () {
    const { tab, guest, asked, dialog } = tabWithDialogs([{ choice: 0 }])
    const { requestSitePermission, getPermissionsForOrigin } = await loadPermissions(dialog, tab)
    expect(await requestSitePermission(guest, 'hyper://abc', 'llm')).to.equal(true)
    expect(await requestSitePermission(guest, 'hyper://abc', 'llm')).to.equal(true)
    expect(asked).to.have.length(1)
    expect(asked[0]).to.deep.include({ kind: 'site-permission', title: 'Allow "AI"?', origin: 'hyper://abc', buttons: ['Allow always', 'Allow this time', 'Block'] })
    expect(asked[0].detail).to.match(/^This page wants to send prompts/)
    expect(dialog.calls).to.equal(0)
    expect(getPermissionsForOrigin('hyper://abc').llm).to.equal('allow')
  })

  it('refuses once and remembers nothing when the tab closes, goes to another page, or Escape is pressed', async function () {
    const { tab, guest, asked, dialog, closed } = tabWithDialogs([null, { choice: 9 }, { choice: 2 }])
    const { requestSitePermission, getPermissionsForOrigin } = await loadPermissions(dialog, tab)
    expect(await requestSitePermission(guest, 'ipfs://bafy', 'llm')).to.equal(false)
    expect(getPermissionsForOrigin('ipfs://bafy').llm).to.equal('ask')
    // An answer that is no button is none.
    expect(await requestSitePermission(guest, 'ipfs://bafy', 'llm')).to.equal(false)
    expect(getPermissionsForOrigin('ipfs://bafy').llm).to.equal('ask')
    expect(await requestSitePermission(guest, 'ipfs://bafy', 'llm')).to.equal(false)
    expect(getPermissionsForOrigin('ipfs://bafy').llm).to.equal('block')
    expect(asked).to.have.length(3)
    // Another page in the tab takes the question down; a frame or the same
    // page does not.
    guest.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(closed).to.deep.equal([])
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(closed).to.deep.equal([[7, ['site-permission']]])
  })

  it('asks with Allow and Block in incognito, and the other permissions as before', async function () {
    const { tab, guest, asked, dialog } = tabWithDialogs([{ choice: 0 }])
    const { requestSitePermission } = await loadPermissions(dialog, tab)
    expect(await requestSitePermission(guest, 'hyper://abc', 'llm', { incognito: true })).to.equal(true)
    expect(asked[0].buttons).to.deep.equal(['Allow', 'Block'])
    // The camera still asks in a window of its own.
    await requestSitePermission(guest, 'https://example.com', 'media')
    expect(dialog.calls).to.equal(1)
    expect(asked).to.have.length(1)
  })

  it('asks in a window of its own for a page that is not a tab\'s', async function () {
    const { tab, asked, dialog } = tabWithDialogs([{ choice: 0 }])
    const { requestSitePermission } = await loadPermissions(dialog, tab)
    await requestSitePermission({ id: 3, getType: () => 'window' }, 'hyper://abc', 'llm')
    expect(asked).to.have.length(0)
    expect(dialog.calls).to.equal(1)
  })

  it('remembers an AI answer like any other permission', async function () {
    const { setPermission, getPermissionsForOrigin } = await loadPermissions()
    expect(getPermissionsForOrigin('hyper://abc').llm).to.equal('ask')
    expect(setPermission('hyper://abc', 'llm', 'block')).to.deep.equal({ ok: true })
    expect(getPermissionsForOrigin('hyper://abc').llm).to.equal('block')
  })
})

// Web MIDI asks as midiSysex, which matched no row, so a site's request was
// refused without asking.
describe('Web MIDI', function () {
  const site = { getURL: () => 'https://midi.example/', hostWebContents: null }
  const answering = (response, prompts) => ({
    showMessageBox: async (win, options) => {
      prompts.push((options ?? win).message)
      return { response }
    }
  })

  it('asks under the MIDI devices row, and keeps the answer there for both names', async function () {
    const prompts = []
    const { requestHandler, checkHandler, getPermissionsForOrigin } = await loadPermissions(answering(1, prompts))
    const granted = await new Promise((resolve) => requestHandler(site, 'midiSysex', resolve, {}))
    expect(granted).to.equal(true)
    expect(prompts).to.deep.equal(['Allow "MIDI devices"?'])
    expect(getPermissionsForOrigin('https://midi.example').midi).to.equal('allow-session')
    expect(checkHandler(site, 'midiSysex', 'https://midi.example/')).to.equal(true)
    expect(checkHandler(site, 'midi', 'https://midi.example/')).to.equal(true)
  })

  it('stays refused once blocked, whichever name it comes under', async function () {
    const prompts = []
    const { requestHandler, checkHandler } = await loadPermissions(answering(2, prompts))
    expect(await new Promise((resolve) => requestHandler(site, 'midiSysex', resolve, {}))).to.equal(false)
    expect(await new Promise((resolve) => requestHandler(site, 'midi', resolve, {}))).to.equal(false)
    expect(prompts).to.have.length(1)
    expect(checkHandler(site, 'midiSysex', 'https://midi.example/')).to.equal(false)
  })

  it('asks the same way in an incognito window', async function () {
    const prompts = []
    const { setupIncognitoPermissionHandler } = await loadPermissions(answering(0, prompts))
    let request, check
    setupIncognitoPermissionHandler({ setPermissionRequestHandler (fn) { request = fn }, setPermissionCheckHandler (fn) { check = fn } })
    expect(await new Promise((resolve) => request(site, 'midiSysex', resolve, {}))).to.equal(true)
    expect(prompts).to.deep.equal(['Allow "MIDI devices"?'])
    expect(check(site, 'midi', 'https://midi.example/')).to.equal(true)
  })
})

// Electron shows a page "denied" for any permission the check handler refuses,
// including one nobody was asked for yet; the preload shows the page this
// answer instead (src/pages/unified-preload.js).
describe('what a page reads before it asks', function () {
  it('is ask until the site is answered, then the answer', async function () {
    const { savedAnswerFor, setPermission, requestHandler } = await loadPermissions({ showMessageBox: async () => ({ response: 1 }) })
    const page = 'https://example.com/map?q=1'
    expect(savedAnswerFor(page, 'geolocation')).to.equal('ask')
    setPermission('https://example.com', 'geolocation', 'block')
    expect(savedAnswerFor(page, 'geolocation')).to.equal('block')
    setPermission('https://example.com', 'notifications', 'allow')
    expect(savedAnswerFor(page, 'notifications')).to.equal('allow')
    // Allow this time reads as allowed while it lasts.
    await new Promise((resolve) => requestHandler({ getURL: () => page }, 'midiSysex', resolve, {}))
    expect(savedAnswerFor(page, 'midi')).to.equal('allow')
  })

  it('reads the camera and microphone under the one row, by every name a status has', async function () {
    const { savedAnswerFor, setPermission } = await loadPermissions()
    setPermission('https://call.example', 'media', 'allow')
    for (const name of ['camera', 'microphone', 'video_capture', 'audio_capture']) {
      expect(savedAnswerFor('https://call.example/room', name), name).to.equal('allow')
    }
  })

  it('covers nothing it would not ask for, and no page without a site', async function () {
    const { savedAnswerFor } = await loadPermissions()
    for (const name of ['clipboard-read', 'push', 'persistent-storage', 'p2pPublish', 'llm', 'fullscreen', '__proto__', 'toString']) {
      expect(savedAnswerFor('https://example.com/', name), name).to.equal(null)
    }
    for (const page of ['about:blank', 'data:text/html,hi', 'null', '', undefined]) {
      expect(savedAnswerFor(page, 'geolocation'), String(page)).to.equal(null)
    }
  })

  it('keeps incognito answers apart from the normal ones', async function () {
    const { savedAnswerFor, setPermission } = await loadPermissions()
    setPermission('https://example.com', 'notifications', 'allow')
    expect(savedAnswerFor('https://example.com/', 'notifications', { incognito: true })).to.equal('ask')
    setPermission('https://example.com', 'notifications', 'block', { incognito: true })
    expect(savedAnswerFor('https://example.com/', 'notifications', { incognito: true })).to.equal('block')
    expect(savedAnswerFor('https://example.com/', 'notifications')).to.equal('allow')
  })
})
