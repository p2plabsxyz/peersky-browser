import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, readFile, writeFile } from 'fs/promises'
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

// saved: what permissions.json holds before the browser starts.
async function loadPermissions (dialog = { showMessageBox: async () => ({ response: 1 }) }, tabDialogs = NO_TABS, saved = null) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-perms-'))
  if (saved) await writeFile(path.join(userData, 'permissions.json'), JSON.stringify(saved))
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
    '../../src/tab-dialogs.js': tabDialogs,
    '../../src/external-scheme.js': { openExternalScheme: async () => false }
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
      'peersky://myapps/': 'ask',
      'peersky://MyApps/app1/': 'ask',
      'peersky://x@myapps/app1/': 'ask',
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

// Every app added under peersky://myapps/<id>/ had the one key
// "peersky://myapps", so Allow given to one of them (AI, the camera, location,
// P2P publishing) counted for all, and the question did not say which app
// asked. Each has its own key now. They still share one web origin, so this
// keeps answers apart for apps that play fair; it is not a wall between them.
describe('apps added under peersky://myapps', function () {
  const NOTES = 'peersky://myapps/notes'
  const BOARD = 'peersky://myapps/board'
  // What Electron gives a check for any of them: their one origin, no path.
  const SHARED = 'peersky://myapps/'
  const tab = (url) => ({ getURL: () => url })
  const answering = (answers, prompts = []) => ({
    showMessageBox: async (...args) => {
      // The first line of a question is the address it asks for.
      prompts.push(args.at(-1).detail.split('\n')[0])
      return { response: answers.shift() ?? 2 }
    }
  })
  const ask = (handler, url, permission) => new Promise((resolve) => handler(tab(url), permission, resolve, { requestingUrl: url, isMainFrame: true }))

  it('have a key each, which reads back as itself, and none without an app', async function () {
    const { permissionOriginFromUrl, isValidOrigin, isAddedAppOrigin, storageOriginFor } = await loadPermissions()
    const keys = {
      'peersky://myapps/notes/': NOTES,
      'peersky://myapps/notes': NOTES,
      'peersky://myapps/notes/index.html?x=1#top': NOTES,
      'peersky://myapps/notes/deep/er/page.html': NOTES,
      'peersky://x@myapps/notes/': NOTES,
      'peersky://MyApps/notes/': NOTES,
      'peersky://myapps/board/': BOARD,
      'peersky://myapps/a-1/': 'peersky://myapps/a-1',
      [`peersky://myapps/${'a'.repeat(64)}/`]: `peersky://myapps/${'a'.repeat(64)}`
    }
    for (const [url, key] of Object.entries(keys)) {
      expect(permissionOriginFromUrl(url), url).to.equal(key)
      expect(permissionOriginFromUrl(key), key).to.equal(key)
      expect(isValidOrigin(key), key).to.equal(true)
      expect(isAddedAppOrigin(key), key).to.equal(true)
      expect(storageOriginFor(key), key).to.equal('peersky://myapps')
    }
    const none = [
      'peersky://myapps',
      'peersky://myapps/',
      'peersky://myapps/?app=notes',
      'peersky://myapps/#notes',
      'peersky://myapps//notes/',
      'peersky://myapps/Notes/',
      'peersky://myapps/no_tes/',
      'peersky://myapps/n%6ftes/',
      'peersky://myapps/notes%2f..%2fboard/',
      `peersky://myapps/${'a'.repeat(65)}/`
    ]
    for (const url of none) {
      expect(permissionOriginFromUrl(url), url).to.equal(null)
      expect(isValidOrigin(url), url).to.equal(false)
      expect(isAddedAppOrigin(url), url).to.equal(false)
    }
    // Another app's folder named in the path is still the first app.
    expect(permissionOriginFromUrl('peersky://myapps/notes/board/')).to.equal(NOTES)
    expect(permissionOriginFromUrl('peersky://myapps/notes/../board/')).to.equal(BOARD)
  })

  it("leave every other page's key as it was", async function () {
    const { permissionOriginFromUrl, isAddedAppOrigin, storageOriginFor } = await loadPermissions()
    const keys = {
      'peersky://p2p/p2pmd/': 'peersky://p2p',
      'peersky://settings/llm': 'peersky://settings',
      'peersky://home': 'peersky://home',
      'peersky://myapps.example/notes/': 'peersky://myapps.example',
      'hyper://abc/myapps/notes/': 'hyper://abc',
      'ipfs://bafy/a/b': 'ipfs://bafy',
      'https://example.com/myapps/notes/': 'https://example.com',
      'http://localhost:8080/x': 'http://localhost:8080',
      'file:///Users/me/myapps/notes/index.html': 'file://'
    }
    for (const [url, key] of Object.entries(keys)) {
      expect(permissionOriginFromUrl(url), url).to.equal(key)
      expect(isAddedAppOrigin(key), key).to.equal(false)
      expect(storageOriginFor(key), key).to.equal(key)
    }
  })

  it('are asked one by one for a permission, each by its own address', async function () {
    const prompts = []
    const { requestHandler, getPermissionsForOrigin } = await loadPermissions(answering([0, 2], prompts))
    expect(await ask(requestHandler, 'peersky://myapps/notes/', 'media')).to.equal(true)
    // Allowed for one app: the other is still asked, and may be refused.
    expect(await ask(requestHandler, 'peersky://myapps/board/index.html', 'media')).to.equal(false)
    expect(await ask(requestHandler, 'peersky://myapps/notes/page.html', 'media')).to.equal(true)
    expect(prompts).to.deep.equal([NOTES, BOARD])
    expect(getPermissionsForOrigin(NOTES).media).to.equal('allow')
    expect(getPermissionsForOrigin(BOARD).media).to.equal('block')
    expect(getPermissionsForOrigin('peersky://myapps').media).to.equal('ask')
  })

  it('do not read one another\'s answer when Chromium checks, nor when a page reads it', async function () {
    const { checkHandler, savedAnswerFor, setPermission } = await loadPermissions()
    expect(setPermission(NOTES, 'geolocation', 'allow')).to.deep.equal({ ok: true })
    expect(setPermission(NOTES, 'notifications', 'allow')).to.deep.equal({ ok: true })
    const check = (url, permission, details = { requestingUrl: url, isMainFrame: true }) => checkHandler(tab(url), permission, SHARED, details)
    expect(check('peersky://myapps/notes/', 'geolocation')).to.equal(true)
    expect(check('peersky://myapps/notes/map.html', 'geolocation')).to.equal(true)
    expect(check('peersky://myapps/board/', 'geolocation')).to.equal(false)
    expect(check('peersky://myapps/board/', 'notifications')).to.equal(false)
    // navigator.permissions.query() and Notification.permission.
    expect(savedAnswerFor('peersky://myapps/notes/', 'geolocation')).to.equal('allow')
    expect(savedAnswerFor('peersky://myapps/notes/', 'notifications')).to.equal('allow')
    expect(savedAnswerFor('peersky://myapps/board/', 'geolocation')).to.equal('ask')
    expect(savedAnswerFor('peersky://myapps/board/', 'notifications')).to.equal('ask')
    expect(savedAnswerFor('peersky://myapps/', 'geolocation')).to.equal(null)
  })

  it('are told apart in a check by the tab they are in, else by the frame Electron names, else refused', async function () {
    const { checkHandler, setPermission } = await loadPermissions()
    setPermission(NOTES, 'media', 'allow')
    const details = (requestingUrl) => ({ requestingUrl, isMainFrame: false, securityOrigin: SHARED })
    // The tab is on the app: its answer, whatever frame of the shared origin asks.
    expect(checkHandler(tab('peersky://myapps/notes/'), 'media', SHARED, details(undefined))).to.equal(true)
    expect(checkHandler(tab('peersky://myapps/notes/'), 'media', 'peersky://myapps', {})).to.equal(true)
    expect(checkHandler(tab('peersky://myapps/board/'), 'media', SHARED, details('peersky://myapps/notes/'))).to.equal(false)
    // The tab is on another page, which frames the app.
    expect(checkHandler(tab('https://example.com/'), 'media', SHARED, details('peersky://myapps/notes/frame.html'))).to.equal(true)
    expect(checkHandler(tab('https://example.com/'), 'media', SHARED, details('peersky://myapps/board/'))).to.equal(false)
    // Electron names no frame for one from another origin than its tab's page.
    expect(checkHandler(tab('https://example.com/'), 'media', SHARED, details(undefined))).to.equal(false)
    expect(checkHandler(tab('https://example.com/'), 'media', SHARED, details('https://example.com/'))).to.equal(false)
    expect(checkHandler(tab('peersky://myapps/'), 'media', SHARED, details('about:blank'))).to.equal(false)
    // No tab at all.
    expect(checkHandler(null, 'media', SHARED, details('peersky://myapps/notes/'))).to.equal(true)
    expect(checkHandler(null, 'media', SHARED, undefined)).to.equal(false)
    expect(checkHandler({ getURL () { throw new Error('gone') } }, 'media', SHARED, details(undefined))).to.equal(false)
    // Another site's check never reads an added app's answer.
    expect(checkHandler(tab('peersky://myapps/notes/'), 'media', 'https://example.com/', details('https://example.com/'))).to.equal(false)
    expect(checkHandler(tab('peersky://myapps/notes/'), 'media', 'peersky://p2p/', details('peersky://p2p/p2pmd/'))).to.equal(false)
  })

  it('ask again once: an answer saved under the key they shared is not read', async function () {
    const prompts = []
    const old = {
      'peersky://myapps|llm': true,
      'peersky://myapps|media': true,
      'peersky://myapps|geolocation': false,
      'peersky://myapps|p2pPublish': true,
      'https://example.com|media': true
    }
    const { requestHandler, checkHandler, getPermissionsForOrigin, savedAnswerFor, requestSitePermission, userData } = await loadPermissions(answering([2, 0], prompts), NO_TABS, old)
    for (const key of [NOTES, BOARD, 'peersky://myapps']) {
      expect(getPermissionsForOrigin(key), key).to.deep.include({ llm: 'ask', media: 'ask', geolocation: 'ask', p2pPublish: 'ask' })
    }
    expect(checkHandler(tab('peersky://myapps/notes/'), 'media', SHARED, { requestingUrl: 'peersky://myapps/notes/' })).to.equal(false)
    expect(savedAnswerFor('peersky://myapps/notes/', 'geolocation')).to.equal('ask')
    // It was allowed for all of them: the first to ask is asked, not let in.
    expect(await ask(requestHandler, 'peersky://myapps/notes/', 'media')).to.equal(false)
    expect(await requestSitePermission(null, BOARD, 'llm')).to.equal(true)
    expect(prompts).to.have.length(2)
    // Other sites keep their answers, and the old key goes at the next save.
    expect(getPermissionsForOrigin('https://example.com').media).to.equal('allow')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(JSON.parse(await readFile(path.join(userData, 'permissions.json'), 'utf8'))).to.deep.equal({
      'https://example.com|media': true,
      'peersky://myapps/notes|media': false,
      'peersky://myapps/board|llm': true
    })
  })

  it('are set and reset one by one, as the site panel does', async function () {
    const { setPermission, getPermissionsForOrigin, resetPermissionsForOrigin } = await loadPermissions()
    expect(setPermission(NOTES, 'llm', 'allow')).to.deep.equal({ ok: true })
    expect(setPermission(NOTES, 'media', 'block')).to.deep.equal({ ok: true })
    expect(setPermission(BOARD, 'llm', 'block')).to.deep.equal({ ok: true })
    expect(getPermissionsForOrigin(NOTES)).to.deep.include({ llm: 'allow', media: 'block' })
    expect(getPermissionsForOrigin(BOARD)).to.deep.include({ llm: 'block', media: 'ask' })
    expect(resetPermissionsForOrigin(NOTES)).to.equal(2)
    expect(getPermissionsForOrigin(NOTES)).to.deep.include({ llm: 'ask', media: 'ask' })
    expect(getPermissionsForOrigin(BOARD).llm).to.equal('block')
    // The key they shared is no site any more.
    for (const key of ['peersky://myapps', 'peersky://myapps/', 'peersky://myapps/notes/']) {
      expect(setPermission(key, 'llm', 'allow'), key).to.deep.equal({ ok: false, error: 'invalid origin' })
      expect(resetPermissionsForOrigin(key), key).to.equal(0)
    }
    expect(getPermissionsForOrigin(BOARD).llm).to.equal('block')
  })

  it('are asked for AI over their tab by their own address', async function () {
    const { tab: dialogs, guest, asked, dialog } = tabWithDialogs([{ choice: 0 }, { choice: 2 }])
    const { requestSitePermission, getPermissionsForOrigin } = await loadPermissions(dialog, dialogs)
    expect(await requestSitePermission(guest, NOTES, 'llm')).to.equal(true)
    expect(await requestSitePermission(guest, BOARD, 'llm')).to.equal(false)
    expect(asked.map((d) => d.origin)).to.deep.equal([NOTES, BOARD])
    expect(getPermissionsForOrigin(NOTES).llm).to.equal('allow')
    expect(getPermissionsForOrigin(BOARD).llm).to.equal('block')
    // With no app named there is nothing to ask for.
    expect(await requestSitePermission(guest, 'peersky://myapps', 'llm')).to.equal(false)
    expect(asked).to.have.length(2)
  })

  it('are asked one by one before they publish, by the address the request gate carries', async function () {
    const { gateRequest } = await import('../../src/protocols/request-gate.js')
    const prompts = []
    const { requestSitePermission, permissionOriginFromUrl, getPermissionsForOrigin } = await loadPermissions(answering([0, 2], prompts))
    // main.js: the origin of the gate's caller, asked for P2P publishing.
    const publish = async (frameUrl) => {
      const verdict = gateRequest({ url: 'hyper://localhost/?key=site', method: 'POST', resourceType: 'xhr', initiatorOrigin: 'peersky://myapps', frameUrl, source: 'tab' })
      if (verdict.action !== 'ask') return verdict.action
      const origin = permissionOriginFromUrl(verdict.caller)
      return !!origin && await requestSitePermission(null, origin, 'p2pPublish')
    }
    expect(await publish('peersky://myapps/notes/')).to.equal(true)
    expect(await publish('peersky://myapps/board/')).to.equal(false)
    expect(await publish('peersky://myapps/notes/editor.html')).to.equal(true)
    expect(prompts).to.deep.equal([NOTES, BOARD])
    expect(getPermissionsForOrigin(NOTES).p2pPublish).to.equal('allow')
    expect(getPermissionsForOrigin(BOARD).p2pPublish).to.equal('block')
    // A frame with no address of its own, or no app in it, is never asked for.
    expect(await publish('about:blank')).to.equal('block')
    expect(await publish('')).to.equal('block')
    expect(await publish('peersky://myapps/')).to.equal(false)
    expect(prompts).to.have.length(2)
  })

  it('are kept apart in incognito too, and apart from the normal answers', async function () {
    const prompts = []
    const mod = await loadPermissions(answering([0, 1], prompts))
    let incognitoRequest = null
    let incognitoCheck = null
    mod.setupIncognitoPermissionHandler({
      setPermissionRequestHandler (fn) { incognitoRequest = fn },
      setPermissionCheckHandler (fn) { incognitoCheck = fn }
    })
    mod.setPermission(BOARD, 'media', 'allow')
    expect(await ask(incognitoRequest, 'peersky://myapps/notes/', 'media')).to.equal(true)
    expect(prompts).to.deep.equal([NOTES])
    const check = (url) => incognitoCheck(tab(url), 'media', SHARED, { requestingUrl: url, isMainFrame: true })
    expect(check('peersky://myapps/notes/')).to.equal(true)
    // Allowed in the normal profile only: not in incognito.
    expect(check('peersky://myapps/board/')).to.equal(false)
    expect(mod.savedAnswerFor('peersky://myapps/notes/', 'camera', { incognito: true })).to.equal('allow')
    expect(mod.savedAnswerFor('peersky://myapps/board/', 'camera', { incognito: true })).to.equal('ask')
    expect(mod.getPermissionsForOrigin(NOTES).media).to.equal('ask')
    expect(await ask(incognitoRequest, 'peersky://myapps/board/', 'media')).to.equal(false)
    expect(prompts).to.deep.equal([NOTES, BOARD])
    expect(incognitoCheck(tab('https://example.com/'), 'media', SHARED, { isMainFrame: false })).to.equal(false)
  })
})

// Typing mailto: in the address bar did nothing: it never reaches
// will-navigate, and the openExternal request was refused without asking.
describe('an address that belongs to another app', function () {
  async function load ({ response = 0, dialog } = {}) {
    const asked = []
    const opened = []
    const electron = {
      app: { getPath: () => os.tmpdir() },
      dialog: dialog || { showMessageBox: async (_window, options) => { asked.push(options.detail); return { response } } },
      shell: { openExternal: async (url) => { opened.push(url) } },
      BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] }
    }
    const externalScheme = await esmock.strict('../../src/external-scheme.js', {
      electron, '../../src/logger.js': { createLogger: () => ({ warn () {}, error () {} }) }
    })
    const mod = await esmock.strict('../../src/permissions.js', {
      electron, '../../src/tab-dialogs.js': NO_TABS, '../../src/external-scheme.js': externalScheme
    })
    const handlers = {}
    const session = (name) => ({ setPermissionRequestHandler (fn) { handlers[name] = fn }, setPermissionCheckHandler () {} })
    await mod.setupPermissionHandler(session('normal'))
    mod.setupIncognitoPermissionHandler(session('incognito'))
    const page = { getURL: () => 'https://example.com/' }
    // What Electron was told, once the question is answered.
    const request = async (name, externalURL) => {
      const told = []
      handlers[name](page, 'openExternal', (allowed) => told.push(allowed), { externalURL })
      await new Promise((resolve) => setImmediate(resolve))
      return told
    }
    return { request, asked, opened }
  }

  for (const name of ['normal', 'incognito']) {
    it(`asks, then opens the app once (${name})`, async function () {
      const { request, asked, opened } = await load()
      // Allowed here, Electron would open the app a second time.
      expect(await request(name, 'mailto:a@b.c')).to.deep.equal([false])
      expect(await request(name, 'tel:12345')).to.deep.equal([false])
      expect(asked).to.deep.equal(['mailto:a@b.c', 'tel:12345'])
      expect(opened).to.deep.equal(['mailto:a@b.c', 'tel:12345'])
    })
  }

  it('opens nothing when the answer is Cancel', async function () {
    const { request, asked, opened } = await load({ response: 1 })
    await request('normal', 'mailto:a@b.c')
    expect(asked).to.deep.equal(['mailto:a@b.c'])
    expect(opened).to.deep.equal([])
  })

  it('never asks for a blocked scheme', async function () {
    const { request, asked, opened } = await load()
    for (const url of ['vscode://file/a', 'smb://host/a', 'ms-msdt:/id']) {
      expect(await request('normal', url), url).to.deep.equal([false])
    }
    expect(asked).to.deep.equal([])
    expect(opened).to.deep.equal([])
  })

  it('has one question open at a time', async function () {
    const answers = []
    const { request } = await load({ dialog: { showMessageBox: () => new Promise((resolve) => answers.push(resolve)) } })
    await request('normal', 'mailto:a@b.c')
    expect(await request('normal', 'mailto:d@e.f')).to.deep.equal([false])
    expect(answers).to.have.length(1)
    answers[0]({ response: 1 })
    await new Promise((resolve) => setImmediate(resolve))
    await request('normal', 'mailto:d@e.f')
    expect(answers).to.have.length(2)
  })
})
