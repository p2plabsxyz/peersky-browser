// Browsing history answers the address bar of a browser window, never a tab.

import { expect } from 'chai'
import esmock from 'esmock'

async function handlers () {
  const ipc = new Map()
  const opened = []
  class BrowserWindow {
    constructor (options) {
      opened.push(options)
      this.webContents = { on () {}, getURL: () => '', executeJavaScript: async () => ({ pages: [], sites: [] }) }
    }

    on () {}
    isDestroyed () { return false }
    destroy () {}
    async loadURL () {}
    static getAllWindows () { return [] }
    static fromWebContents () { return null }
  }
  const electron = {
    ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn), removeHandler () {} },
    BrowserWindow,
    dialog: {},
    app: { on () {}, getPath: () => '/tmp/peersky-history-callers-test' }
  }
  const { setupExtensionIpcHandlers } = await esmock.strict('../../src/extensions/extensions-ipc.js', {
    '../../src/extensions/services/side-panel.js': { clearSidePanelState () {}, syncSidePanelForActiveTab () {}, registerSidePanelGuest () {} }
  }, { electron: { default: electron } })
  const history = { name: 'peersky-history', enabled: true, electronId: 'history', source: 'preinstalled' }
  setupExtensionIpcHandlers({ loadedExtensions: new Map([['history', history]]), session: null })
  let ids = 0
  const sender = (type, url) => ({ id: ++ids, getType: () => type, getURL: () => url, once () {} })
  const call = (channel, from, ...args) => ipc.get(channel)({ sender: from }, ...args)
  return { call, sender, opened }
}

describe('history search', function () {
  it('answers the address bar of a browser window', async function () {
    const { call, sender, opened } = await handlers()
    const answer = await call('history-search', sender('window', 'file:///PeerSky/src/pages/index.html'), 'peer')
    expect(answer).to.deep.equal({ success: true, results: [] })
    expect(opened).to.have.length(1)
  })

  it('refuses a tab or any other page, and opens nothing for it', async function () {
    const { call, sender, opened } = await handlers()
    const others = [['webview', 'https://example.com/'], ['webview', 'file:///tmp/page.html'], ['window', 'peersky://settings/'], ['backgroundPage', 'chrome-extension://abc/background.html']]
    for (const [type, url] of others) {
      expect(await call('history-search', sender(type, url), 'peer'), url).to.deep.equal({ success: false, error: 'Forbidden', results: [] })
      await call('history-search-warm', sender(type, url))
    }
    expect(opened).to.have.length(0)
  })
})
