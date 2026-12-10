import { expect } from 'chai'
import sinon from 'sinon'
import esmock from 'esmock'
import os from 'os'
import path from 'path'
import { readFile, mkdtemp, rm } from 'fs/promises'

// The manager logs heavily on every save; keep the suite output readable.
process.env.PEERSKY_LOGS = process.env.PEERSKY_LOGS || '-window-manager'
// Each esmock load is a fresh module instance registering its own signal
// handlers. Production loads it once, so the accumulation is a test artefact.
process.setMaxListeners(0)

/**
 * Session restore across a browser restart.
 *
 * Drives the real WindowManager save/load code with userData pointed at a temp
 * directory, so lastOpened.json and tabs.json are genuinely written and read
 * back. Only BrowserWindow and the renderer bridge are faked.
 */

const HOME = 'peersky://home'

function makeTabs (urls, { activeIndex = 0, pinnedIndex = -1 } = {}) {
  return {
    tabs: urls.map((url, i) => ({
      id: `tab-${i}`,
      url,
      title: `Tab ${i}`,
      protocol: url.split(':')[0],
      isPinned: i === pinnedIndex,
      groupId: null,
      navigation: { entries: [{ url }], index: 0 },
      isSuspended: false
    })),
    activeTabId: `tab-${activeIndex}`,
    tabCounter: urls.length,
    splitPairs: [],
    tabGroups: []
  }
}

/**
 * A stand-in for PeerskyWindow: only the surface saveWindowStates() and
 * getTabs() actually touch.
 */
function makeWindow ({ windowId, url, position, size, tabs }) {
  return {
    windowId,
    getURL: async () => url,
    window: {
      isDestroyed: () => false,
      getPosition: () => position,
      getSize: () => size,
      webContents: {
        isDestroyed: () => false,
        executeJavaScript: async () => tabs
      }
    }
  }
}

/** A window whose renderer never answers, so the save times out on it. */
function makeUnresponsiveWindow ({ windowId, url, position = [0, 0], size = [1200, 800] }) {
  const win = makeWindow({ windowId, url, position, size, tabs: null })
  win.getURL = () => new Promise(() => {})
  win.window.webContents.executeJavaScript = () => new Promise(() => {})
  return win
}

async function loadWindowManager (userDataPath) {
  const electron = {
    app: {
      getPath: () => userDataPath,
      on: () => {},
      whenReady: async () => {},
      quit: () => {}
    },
    ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
    BrowserWindow: Object.assign(function BrowserWindow () {}, {
      getAllWindows: () => [],
      fromWebContents: () => null
    }),
    webContents: { fromId: () => null, getAllWebContents: () => [] },
    session: { fromPartition: () => ({}), defaultSession: {} },
    Menu: { buildFromTemplate: () => ({ popup: () => {} }), setApplicationMenu: () => {} },
    shell: { openExternal: async () => {} },
    dialog: {},
    safeStorage: {}
  }

  // All of these are direct imports of window-manager, so they belong in the
  // local map. esmock's global map (third argument) resolves module ids with
  // native separators and misdetects ESM as CJS on Windows.
  const { default: WindowManager } = await esmock.strict('../../src/window-manager.js', {
    electron,
    '../../src/extensions/index.js': { default: { addWindow: () => {}, removeWindow: () => {} } },
    '../../src/context-menu.js': { attachContextMenus: () => {}, setWindowManager: () => {} },
    '../../src/session.js': { getPartition: () => 'persist:peersky', usePersist: () => true, getIncognitoSession: () => null, INCOGNITO_PARTITION: 'peersky-incognito' },
    '../../src/permissions.js': { clearIncognitoPermissions: () => {} },
    '../../src/settings-manager.js': { default: { settings: {} } },
    '../../src/tab-drag-preview.js': { registerTabDragPreview: () => {} },
    '../../src/navigation-restore.js': { watchHost: () => {} }
  })
  return WindowManager
}

describe('Session restore across restart', function () {
  this.timeout(20000)

  let userData
  let WindowManager

  beforeEach(async function () {
    userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-session-'))
    WindowManager = await loadWindowManager(userData)
  })

  afterEach(async function () {
    sinon.restore()
    await rm(userData, { recursive: true, force: true })
  })

  const readJson = async (name) => JSON.parse(await readFile(path.join(userData, name), 'utf8'))

  /** Four windows at distinct positions, each with its own set of tabs. */
  function fourWindows () {
    return [
      makeWindow({
        windowId: 'win-a',
        url: HOME,
        position: [0, 0],
        size: [1200, 800],
        tabs: makeTabs([HOME, 'ipfs://bafyone/', 'https://example.com/'], { activeIndex: 1 })
      }),
      makeWindow({
        windowId: 'win-b',
        url: 'hyper://chat/',
        position: [340, 120],
        size: [1000, 700],
        tabs: makeTabs(['hyper://chat/', 'peersky://settings'], { pinnedIndex: 0 })
      }),
      makeWindow({
        windowId: 'win-c',
        url: 'peersky://backup',
        position: [700, 260],
        size: [900, 640],
        tabs: makeTabs(['peersky://backup'])
      }),
      makeWindow({
        windowId: 'win-d',
        url: 'ipns://peersky.p2plabs.xyz/',
        position: [1080, 400],
        size: [1400, 900],
        tabs: makeTabs(['ipns://peersky.p2plabs.xyz/', 'bt://somehash/', HOME], { activeIndex: 2 })
      })
    ]
  }

  async function saveSession (manager, windows) {
    manager.windows = new Set(windows)
    await manager.saveCompleteState()
  }

  describe('the quit path actually writes', function () {
    // These two lock the contract the before-quit handler in main.js depends
    // on: the save it calls must still run with the shutdown flags set, and
    // saveOpened does not. They do not exercise main.js itself, which has no
    // test harness, so they cannot catch it calling the wrong one.
    it('saveFinal writes even though shutdown flags are already set', async function () {
      const manager = new WindowManager()
      manager.windows = new Set(fourWindows())
      manager.setQuitting(true)
      manager.shutdownInProgress = true
      manager.stopSaver()

      await manager.saveFinal()

      const states = await readJson('lastOpened.json')
      const tabs = await readJson('tabs.json')
      expect(states).to.have.lengthOf(4)
      expect(Object.keys(tabs)).to.have.members(['win-a', 'win-b', 'win-c', 'win-d'])
    })

    it('refuses the periodic save once shutdown has started', async function () {
      const manager = new WindowManager()
      manager.windows = new Set(fourWindows())
      manager.shutdownInProgress = true

      await manager.saveOpened()

      let wrote = true
      try { await readJson('lastOpened.json') } catch { wrote = false }
      expect(wrote, 'the periodic save must stay out of the way during shutdown').to.equal(false)
    })

    // Both write the same two temp paths and then rename, so overlapping them
    // can move a half-written file into place.
    it('does not run alongside a save that is already in flight', async function () {
      const manager = new WindowManager()
      manager.windows = new Set(fourWindows())

      let running = 0
      let overlapped = false
      sinon.stub(manager, 'saveCompleteState').callsFake(async () => {
        running += 1
        if (running > 1) overlapped = true
        await new Promise((resolve) => setTimeout(resolve, 20))
        running -= 1
      })

      await Promise.all([manager.saveOpened(), manager.saveFinal()])

      expect(overlapped, 'the quit save must queue behind the in-flight one').to.equal(false)
    })
  })

  describe('the restore gate', function () {
    // Only windows with tabs to restore report back, so the gate must not be
    // armed for the ones that never will. Counting all of them left it owed a
    // report that never came, which suppressed every autosave until the
    // ceiling expired.
    it('is not armed for a window that has no saved tabs', async function () {
      const manager = new WindowManager()
      await saveSession(manager, [makeWindow({ windowId: 'win-empty', url: HOME, position: [0, 0], size: [800, 600], tabs: null })])

      const restarted = new WindowManager()
      sinon.stub(restarted, 'open')
      await restarted.openSavedWindows()

      expect(restarted.restoringSession, 'nothing will report back, so the gate must never shut').to.equal(false)

      restarted.windows = new Set(fourWindows())
      await restarted.saveOpened()
      const states = await readJson('lastOpened.json')
      expect(states, 'autosaving must still work right after restore').to.have.lengthOf(4)
    })

    // Its tab bar shows the tabs from its own copy. Saves used to stop while
    // it was the only window, so tabs.json, which a send to a phone packs,
    // never got them.
    it('saves the tabs of a window that came back without saved tabs of its own', async function () {
      const manager = new WindowManager()
      const urls = [HOME, 'https://example.com/', 'https://example.org/']
      const restored = makeWindow({ windowId: 'win-lost', url: HOME, position: [0, 0], size: [1200, 800], tabs: makeTabs(urls) })
      restored.savedTabs = null
      manager.windows = new Set([restored])

      await manager.saveOpened()

      const tabs = await readJson('tabs.json')
      expect(tabs['win-lost'].tabs.map((tab) => tab.url)).to.deep.equal(urls)
    })

    it('is armed only for the windows that will report back', async function () {
      const manager = new WindowManager()
      await saveSession(manager, [
        makeWindow({ windowId: 'win-a', url: HOME, position: [0, 0], size: [800, 600], tabs: makeTabs([HOME]) }),
        makeWindow({ windowId: 'win-empty', url: HOME, position: [0, 0], size: [800, 600], tabs: null })
      ])

      const restarted = new WindowManager()
      sinon.stub(restarted, 'open')
      await restarted.openSavedWindows()

      expect(restarted.restoringSession).to.equal(true)
      expect(restarted.pendingRestores, 'only win-a can report').to.equal(1)
    })

    it('never lets the outstanding count go negative', function () {
      const manager = new WindowManager()
      manager.beginSessionRestore(1)
      manager.finishSessionRestore()
      manager.finishSessionRestore()
      manager.finishSessionRestore()
      expect(manager.pendingRestores).to.equal(0)
    })

    it('reopens on its own if a restored window never reports back', async function () {
      const clock = sinon.useFakeTimers()
      try {
        const manager = new WindowManager()
        manager.beginSessionRestore(2)
        expect(manager.restoringSession).to.equal(true)

        // Only one of the two windows ever finishes loading.
        manager.finishSessionRestore()
        await clock.tickAsync(5000)
        expect(manager.restoringSession, 'still shut with one window outstanding').to.equal(true)

        await clock.tickAsync(30000)
        expect(manager.restoringSession, 'the ceiling must reopen it').to.equal(false)
      } finally {
        clock.restore()
      }
    })

    it('opens after a settle once every window reports back', async function () {
      const clock = sinon.useFakeTimers()
      try {
        const manager = new WindowManager()
        manager.beginSessionRestore(2)
        manager.finishSessionRestore()
        manager.finishSessionRestore()
        expect(manager.restoringSession, 'settle has not elapsed').to.equal(true)
        await clock.tickAsync(3100)
        expect(manager.restoringSession).to.equal(false)
      } finally {
        clock.restore()
      }
    })
  })

  it('restores every window with its position, size and tabs', async function () {
    const manager = new WindowManager()
    const windows = fourWindows()
    await saveSession(manager, windows)

    const states = await readJson('lastOpened.json')
    const tabs = await readJson('tabs.json')
    expect(states).to.have.lengthOf(4)
    expect(Object.keys(tabs)).to.have.members(['win-a', 'win-b', 'win-c', 'win-d'])

    // Restart: a fresh manager reads what the previous run wrote.
    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    expect(open.callCount).to.equal(4)

    for (const original of windows) {
      const call = open.getCalls().find((c) => c.args[0].windowId === original.windowId)
      expect(call, `window ${original.windowId} was not restored`).to.not.equal(undefined)

      const options = call.args[0]
      const [x, y] = original.window.getPosition()
      const [width, height] = original.window.getSize()
      expect(options.x).to.equal(x)
      expect(options.y).to.equal(y)
      expect(options.width).to.equal(width)
      expect(options.height).to.equal(height)
      expect(options.url).to.equal(await original.getURL())
    }
  })

  it('gives each window back its own tabs, not those of another window', async function () {
    const manager = new WindowManager()
    await saveSession(manager, fourWindows())

    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    const optionsFor = (id) => open.getCalls().find((c) => c.args[0].windowId === id).args[0]

    expect(optionsFor('win-a').savedTabs.tabs.map((t) => t.url)).to.deep.equal([
      HOME, 'ipfs://bafyone/', 'https://example.com/'
    ])
    expect(optionsFor('win-b').savedTabs.tabs.map((t) => t.url)).to.deep.equal([
      'hyper://chat/', 'peersky://settings'
    ])
    expect(optionsFor('win-d').savedTabs.tabs).to.have.lengthOf(3)

    // Per-window UI state survives too.
    expect(optionsFor('win-a').savedTabs.activeTabId).to.equal('tab-1')
    expect(optionsFor('win-d').savedTabs.activeTabId).to.equal('tab-2')
    expect(optionsFor('win-b').savedTabs.tabs[0].isPinned).to.equal(true)
  })

  it('does not restore a window that was closed before quitting', async function () {
    const manager = new WindowManager()
    const windows = fourWindows()
    await saveSession(manager, windows)

    // Close one window, then save again as the app would on the next tick.
    const closed = windows[2]
    await saveSession(manager, windows.filter((w) => w !== closed))

    const states = await readJson('lastOpened.json')
    expect(states.map((s) => s.windowId)).to.not.include(closed.windowId)

    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    expect(open.callCount).to.equal(3)
    const restored = open.getCalls().map((c) => c.args[0].windowId)
    expect(restored).to.have.members(['win-a', 'win-b', 'win-d'])
    expect(restored).to.not.include('win-c')
  })

  it('keeps the remaining windows at their own positions after one closes', async function () {
    const manager = new WindowManager()
    const windows = fourWindows()
    await saveSession(manager, windows.filter((w) => w.windowId !== 'win-b'))

    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    const byId = Object.fromEntries(open.getCalls().map((c) => [c.args[0].windowId, c.args[0]]))
    expect(byId['win-a'].x).to.equal(0)
    expect(byId['win-a'].y).to.equal(0)
    expect(byId['win-c'].x).to.equal(700)
    expect(byId['win-c'].y).to.equal(260)
    expect(byId['win-d'].width).to.equal(1400)
    expect(byId['win-d'].height).to.equal(900)
  })

  // Both tab modes must persist the same way, or one of them silently loses its
  // session. VerticalTabs extends BaseTabBar rather than reimplementing the
  // serializer, and getTabs() queries for both custom elements.
  describe('horizontal and vertical tab modes', function () {
    const read = async (file) => readFile(new URL(`../../src/${file}`, import.meta.url), 'utf8')

    it('collects tabs from either tab bar element', async function () {
      const source = await read('window-manager.js')
      const selector = source.match(/querySelector\('([^']*tab-bar[^']*)'\)/)

      expect(selector, 'tab bar lookup not found in getTabs()').to.not.equal(null)
      expect(selector[1]).to.contain('tab-bar')
      expect(selector[1]).to.contain('vertical-tabs')
    })

    it('serializes vertical tabs with the shared implementation', async function () {
      const vertical = await read('pages/vertical-tabs.js')
      const horizontal = await read('pages/tab-bar.js')

      expect(vertical).to.match(/class VerticalTabs extends BaseTabBar/)
      // An override here would let the two modes drift apart.
      expect(vertical).to.not.contain('getTabsStateForSaving (')
      expect(horizontal).to.contain('getTabsStateForSaving (')
    })

    it('restores a window saved in either mode identically', async function () {
      const manager = new WindowManager()
      const urls = [HOME, 'ipfs://bafyone/']

      // Same payload either way, since the serializer is shared.
      await saveSession(manager, [
        makeWindow({
          windowId: 'win-horizontal',
          url: HOME,
          position: [0, 0],
          size: [1200, 800],
          tabs: makeTabs(urls, { activeIndex: 1 })
        }),
        makeWindow({
          windowId: 'win-vertical',
          url: HOME,
          position: [500, 300],
          size: [1000, 700],
          tabs: makeTabs(urls, { activeIndex: 1 })
        })
      ])

      const restarted = new WindowManager()
      const open = sinon.stub(restarted, 'open')
      await restarted.openSavedWindows()

      const byId = Object.fromEntries(open.getCalls().map((c) => [c.args[0].windowId, c.args[0]]))
      expect(byId['win-horizontal'].savedTabs).to.deep.equal(byId['win-vertical'].savedTabs)
      expect(byId['win-vertical'].savedTabs.tabs.map((t) => t.url)).to.deep.equal(urls)
      expect(byId['win-vertical'].x).to.equal(500)
    })
  })

  describe('a busy main process must not wipe the session', function () {
    // The renderer round-trip has a 2s timeout. When the main process is pegged,
    // as it was by a libp2p DHT spin, every window misses it and the save used
    // to conclude there were no tabs and clear both files.
    this.timeout(30000)

    it('keeps both files when no window answers in time', async function () {
      const saved = new WindowManager()
      await saveSession(saved, fourWindows())
      const windowsBefore = await readJson('lastOpened.json')
      const tabsBefore = await readJson('tabs.json')
      expect(windowsBefore).to.have.lengthOf(4)

      const stalled = new WindowManager()
      await saveSession(stalled, [
        makeUnresponsiveWindow({ windowId: 'win-a', url: HOME }),
        makeUnresponsiveWindow({ windowId: 'win-b', url: 'hyper://chat/' })
      ])

      expect(await readJson('lastOpened.json'), 'window state was wiped').to.deep.equal(windowsBefore)
      expect(await readJson('tabs.json'), 'tabs were wiped').to.deep.equal(tabsBefore)
    })

    it('keeps the tabs of windows that did answer, and drops nothing else', async function () {
      const manager = new WindowManager()
      const [good] = fourWindows()
      await saveSession(manager, [good, makeUnresponsiveWindow({ windowId: 'win-b', url: 'hyper://chat/' })])

      const windows = await readJson('lastOpened.json')
      const tabs = await readJson('tabs.json')
      expect(windows.map(w => w.windowId)).to.deep.equal(['win-a'])
      expect(Object.keys(tabs)).to.deep.equal(['win-a'])
    })

    it('still clears the files when the windows are genuinely gone', async function () {
      const manager = new WindowManager()
      await saveSession(manager, fourWindows())
      expect(await readJson('lastOpened.json')).to.have.lengthOf(4)

      const empty = new WindowManager()
      await saveSession(empty, [])

      expect(await readJson('lastOpened.json'), 'a real empty session should clear').to.deep.equal([])
    })

    it('reports how many windows failed', async function () {
      const manager = new WindowManager()
      const [good] = fourWindows()
      manager.windows = new Set([good, makeUnresponsiveWindow({ windowId: 'win-b', url: HOME })])

      const { results, failed, attempted } = await manager.collectTabs()
      expect(attempted).to.equal(2)
      expect(failed).to.equal(1)
      expect(Object.keys(results)).to.deep.equal(['win-a'])
    })
  })

  describe('private windows', function () {
    function privateWindow () {
      const win = makeWindow({
        windowId: 'win-private',
        url: 'https://example.com/',
        position: [60, 60],
        size: [1000, 700],
        tabs: makeTabs(['https://example.com/', 'https://example.org/'])
      })
      win.incognito = true
      return win
    }

    it('keeps the session when the last normal window closes beside a private one', async function () {
      const manager = new WindowManager()
      await saveSession(manager, fourWindows())
      const windowsBefore = await readJson('lastOpened.json')
      const tabsBefore = await readJson('tabs.json')

      await saveSession(manager, [privateWindow()])

      expect(await readJson('lastOpened.json'), 'window state was wiped').to.deep.equal(windowsBefore)
      expect(await readJson('tabs.json'), 'tabs were wiped').to.deep.equal(tabsBefore)
    })

    it('never writes a private window down', async function () {
      const manager = new WindowManager()
      const [normal] = fourWindows()
      await saveSession(manager, [normal, privateWindow()])

      expect((await readJson('lastOpened.json')).map(w => w.windowId)).to.deep.equal(['win-a'])
      expect(Object.keys(await readJson('tabs.json'))).to.deep.equal(['win-a'])
    })
  })

  it('opens a single default window when nothing was saved', async function () {
    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    expect(open.calledOnce).to.equal(true)
    expect(open.firstCall.args[0]).to.equal(undefined)
  })

  it('falls back to the home page for a window with no saved tabs', async function () {
    const manager = new WindowManager()
    const windows = [
      makeWindow({
        windowId: 'win-empty',
        url: HOME,
        position: [10, 20],
        size: [800, 600],
        tabs: null
      })
    ]
    await saveSession(manager, windows)

    const restarted = new WindowManager()
    const open = sinon.stub(restarted, 'open')
    await restarted.openSavedWindows()

    const options = open.firstCall.args[0]
    expect(options.savedTabs).to.equal(null)
    expect(options.url).to.equal(HOME)
  })
})
