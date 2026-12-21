// Settings hold the AI server's key, so reading all of them, changing them and
// resetting them answer Settings only. The P2P apps page may pin apps.

import { expect } from 'chai'
import esmock from 'esmock'

async function handlers () {
  const ipc = new Map()
  const electron = {
    app: { getPath: () => '/tmp/peersky-settings-callers-test', on () {}, whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn), removeHandler () {} },
    BrowserWindow: { getAllWindows: () => [] },
    session: { defaultSession: {} },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
    webContents: { getAllWebContents: () => [] },
    nativeTheme: { themeSource: 'system' }
  }
  const { default: manager } = await esmock.strict('../../src/settings-manager.js', {
    '../../src/protocols/config.js': { ensCache: new Map(), ipfsCache: new Map(), hyperCache: new Map(), saveEnsCache () {}, saveIpfsCache () {}, saveHyperCache () {} },
    '../../src/ens-utils.js': { normalizeEnsHash: (v) => v },
    '../../src/permissions.js': { clearPersistedPermissions () {} },
    '../../src/p2p-app-registry.js': { default: {} }
  }, {
    electron,
    fs: {
      promises: {
        readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
        writeFile: async () => {},
        rename: async () => {},
        mkdir: async () => {},
        access: async () => {},
        appendFile: async () => {}
      }
    }
  })
  await manager.loadSettings()
  const call = (channel, url, ...args) => ipc.get(channel)({ senderFrame: { url } }, ...args)
  return { manager, call }
}

async function refusal (answer) {
  try { await answer } catch (error) { return error.message }
  return 'answered'
}

const OTHERS = ['https://example.com/', 'peersky://home/', 'peersky://myapps/settings/', 'hyper://abc/', '']

describe('the settings channels', function () {
  it('answer Settings', async function () {
    const { manager, call } = await handlers()
    const all = await call('settings-get-all', 'peersky://settings/')
    expect(all).to.equal(manager.settings)
    await call('settings-set', 'peersky://settings/', 'showClock', false)
    expect(manager.settings.showClock).to.equal(false)
    await call('settings-reset', 'peersky://settings/')
    expect(manager.settings.showClock).to.not.equal(false)
  })

  it('let the P2P apps page pin apps and nothing more', async function () {
    const { manager, call } = await handlers()
    await call('settings-set', 'peersky://p2p/', 'pinnedP2PApps', ['peerchat'])
    expect(manager.settings.pinnedP2PApps).to.deep.equal(['peerchat'])
    for (const channel of ['settings-get-all', 'settings-reset']) {
      expect(await refusal(call(channel, 'peersky://p2p/')), channel).to.equal('Forbidden')
    }
    expect(await refusal(call('settings-set', 'peersky://p2p/', 'theme', 'dark'))).to.equal('Forbidden')
  })

  it('refuse every other page', async function () {
    const { manager, call } = await handlers()
    const before = JSON.stringify(manager.settings)
    for (const url of OTHERS) {
      expect(await refusal(call('settings-get-all', url)), url).to.equal('Forbidden')
      expect(await refusal(call('settings-set', url, 'pinnedP2PApps', [])), url).to.equal('Forbidden')
      expect(await refusal(call('settings-reset', url)), url).to.equal('Forbidden')
    }
    expect(JSON.stringify(manager.settings)).to.equal(before)
  })
})
