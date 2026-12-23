// A window that comes back after a restart. Every tab used to load at once,
// the ones behind the tab in front in a webview with no size, and while uBlock
// Origin was still starting: a page that measures the window once drew itself
// for 0 by 0, and uBlock stopped every page's styles, scripts and pictures and
// never loaded them again, so a tab in a closed group came up broken until it
// was reloaded. Now only the tabs on screen load as the window comes back, and
// each other tab loads the first time it is shown. These run the tab bar's own
// methods against a small stand-in for the page.
import { describe, it } from 'mocha'
import { expect } from 'chai'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = (await readFile(new URL('../src/pages/tab-bar.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const groupColors = await readFile(new URL('../src/pages/tab-group-colors.js', import.meta.url), 'utf8')

function slice (from, to) {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  expect(start, from).to.be.above(-1)
  expect(end, to).to.be.above(start)
  return source.slice(start, end)
}

const helpers = slice('const DEFAULT_TAB_ICON', '// Tabs closed in this window')
const methods = [
  slice('  getTabsStateForSaving () {', '  // Kept for Back and Forward'),
  slice('  restoreTabs (persistedData) {', '  // Add tab with specific ID (for restoration)'),
  slice('  addTabWithId (tabId,', '  setupTabHoverCard (tabElement, tabId) {'),
  slice('  wakeTab (tabId) {', '  // Update the selectTab method to handle display properly'),
  slice('  selectTab (tabId, isNewTab = false) {', '  renderWebviews () {'),
  slice('  getSplitForTab (tabId) {', '  initiateSplitView (tabId) {')
].join('\n')

// Just enough of the DOM for these methods: elements with ids, classes,
// styles and children, found by id or by a class or id selector.
class ClassList {
  constructor () { this.names = new Set() }
  add (...names) { for (const name of names) this.names.add(name) }
  remove (...names) { for (const name of names) this.names.delete(name) }
  contains (name) { return this.names.has(name) }
}

function makeDocument () {
  const byId = new Map()
  class Element {
    constructor (tag) {
      this.tagName = tag.toUpperCase()
      this.children = []
      this.dataset = {}
      this.classList = new ClassList()
      this.style = { setProperty () {}, removeProperty () {} }
    }

    set id (value) { this._id = value; byId.set(value, this) }
    get id () { return this._id }
    set className (value) { this.classList = new ClassList(); this.classList.add(...String(value).split(/\s+/).filter(Boolean)) }
    get className () { return [...this.classList.names].join(' ') }
    appendChild (child) { this.children.push(child); child.parentNode = this; return child }
    insertBefore (child, ref) {
      const at = this.children.indexOf(ref)
      if (at === -1) this.children.push(child)
      else this.children.splice(at, 0, child)
      child.parentNode = this
      return child
    }

    addEventListener () {}
    remove () { if (this._id) byId.delete(this._id) }
    querySelector (selector) {
      for (const child of this.children) {
        if (selector.startsWith('.') && child.classList.contains(selector.slice(1))) return child
        if (selector.startsWith('#') && child.id === selector.slice(1)) return child
        const deeper = child.querySelector(selector)
        if (deeper) return deeper
      }
      return null
    }
  }
  return {
    Element,
    document: {
      createElement: (tag) => new Element(tag),
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null
    }
  }
}

function makeBar () {
  const { Element, document } = makeDocument()
  const context = {
    document,
    URL,
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
    CustomEvent: class { constructor (type, init) { this.type = type; this.detail = init?.detail } },
    require: () => ({ ipcRenderer: { invoke: async () => ({}), sendSync: () => null, send () {} } }),
    console: { log () {}, warn () {}, error () {} }
  }
  vm.runInNewContext(`${groupColors}\n${helpers}\nclass Bar {\n${methods}\n}; this.Bar = Bar; this.tabsShownAtRestore = tabsShownAtRestore; this.iconStyle = iconStyle; this.shownIconAddress = shownIconAddress; this.runsBehindOtherTabs = runsBehindOtherTabs`, context)

  class TestBar extends context.Bar {
    constructor () {
      super()
      this.tabs = []
      this.webviews = new Map()
      this.loaded = []
      this.pinnedTabs = new Set()
      this.tabGroups = new Map()
      this.tabGroupAssignments = new Map()
      this.selectedTabIds = new Set()
      this.splitPairs = []
      this.tabCounter = 0
      this.activeTabId = null
      this.tabContainer = new Element('div')
      this.webviewContainer = new Element('div')
    }

    // A webview, as the tab bar makes one, shown or hidden as the bar says.
    createWebviewForTab (tabId, url, navigation) {
      const webview = { style: { display: 'none' }, focus () {}, getWebContentsId: () => null }
      this.loaded.push({ tabId, url, navigation })
      this.webviews.set(tabId, webview)
      return webview
    }

    restoreNavigationForWebview () {}
    setupTabHoverCard () {}
    _getProtocol (url) { return new URL(url).protocol }
    _updateP2PIndicator () {}
    clearTabSelection () {}
    applyZoomForTab () {}
    dispatchEvent () {}
    saveTabsState () {}
    renderGroupHeader () {}
    normalizeGroupLayout () {}
    updateGroupedTabsUI () {}
    forceActivateCurrentTab () {}
    refreshGroupStyles () {}
    renderWebviews () {
      for (const [id, webview] of this.webviews) {
        const split = this.getSplitForTab(this.activeTabId)
        const shown = id === this.activeTabId || (split && (split.leftTabId === id || split.rightTabId === id))
        webview.style.display = shown ? 'flex' : 'none'
      }
    }
  }
  return { bar: new TestBar(), context }
}

const history = (url) => ({ entries: [{ url: 'https://example.com/before', title: 'Before' }, { url, title: url }], activeIndex: 1 })

// Two windows' worth: one with a closed group, an open group, a pinned tab and
// a split; the other with a closed group and the tab in front in an open one.
const firstWindow = {
  tabCounter: 9,
  activeTabId: 'tab-4',
  splitPairs: [{ leftTabId: 'tab-4', rightTabId: 'tab-5', splitRatio: 50 }],
  tabGroups: [
    { id: 'group-open', name: 'Open', color: 'red', expanded: true },
    { id: 'group-closed', name: 'Closed', color: 'blue', expanded: false }
  ],
  tabs: [
    { id: 'tab-0', url: 'https://example.com/pinned', title: 'Pinned', isPinned: true, navigation: history('https://example.com/pinned') },
    { id: 'tab-1', url: 'https://example.com/a', title: 'A', groupId: 'group-closed', navigation: history('https://example.com/a'), favicon: 'https://example.com/a.ico' },
    { id: 'tab-2', url: 'https://example.com/doc.pdf', title: 'doc.pdf', groupId: 'group-closed', navigation: history('https://example.com/doc.pdf') },
    { id: 'tab-3', url: 'peersky://settings/', title: 'Settings', groupId: 'group-open', navigation: history('peersky://settings/') },
    { id: 'tab-4', url: 'https://example.com/left', title: 'Left', groupId: 'group-open', navigation: history('https://example.com/left') },
    { id: 'tab-5', url: 'https://example.com/right', title: 'Right', navigation: history('https://example.com/right') },
    { id: 'tab-6', url: 'https://example.com/asleep', title: 'Asleep', isSuspended: true, navigation: history('https://example.com/asleep') },
    { id: 'tab-7', url: 'https://example.com/old', title: 'Saved before histories were' }
  ]
}

describe('a window coming back after a restart', function () {
  it('loads only the tab in front and the other half of its split', function () {
    const { bar } = makeBar()
    bar.restoreTabs(firstWindow)
    expect(bar.loaded.map(load => load.tabId)).to.have.members(['tab-4', 'tab-5'])
    expect(bar.activeTabId).to.equal('tab-4')
    expect(bar.tabs.filter(tab => tab.loadWhenShown).map(tab => tab.id)).to.have.members(['tab-0', 'tab-1', 'tab-2', 'tab-3', 'tab-7'])
    // A tab Memory Saver put to sleep stays asleep, as before.
    expect(bar.tabs.find(tab => tab.id === 'tab-6')).to.include({ isSuspended: true, loadWhenShown: false })
  })

  it('loads a tab in a closed group the first time it is shown, shown at once, with its history', function () {
    const { bar } = makeBar()
    bar.restoreTabs(firstWindow)
    bar.selectTab('tab-1')
    const load = bar.loaded.find(entry => entry.tabId === 'tab-1')
    expect(load.url).to.equal('https://example.com/a')
    expect(load.navigation.entries.map(entry => entry.url)).to.deep.equal(['https://example.com/before', 'https://example.com/a'])
    expect(bar.webviews.get('tab-1').style.display).to.equal('flex')
    expect(bar.tabs.find(tab => tab.id === 'tab-1').loadWhenShown).to.equal(false)
    // Once, not again on the next visit.
    bar.selectTab('tab-3')
    bar.selectTab('tab-1')
    expect(bar.loaded.filter(entry => entry.tabId === 'tab-1')).to.have.length(1)
    // A tab saved without history opens its address.
    bar.selectTab('tab-7')
    expect(bar.loaded.find(entry => entry.tabId === 'tab-7')).to.include({ url: 'https://example.com/old', navigation: null })
  })

  it('wakes both halves of a split shown together', function () {
    const { bar } = makeBar()
    bar.restoreTabs({ ...firstWindow, activeTabId: 'tab-3', splitPairs: [{ leftTabId: 'tab-1', rightTabId: 'tab-2', splitRatio: 40 }] })
    expect(bar.loaded.map(load => load.tabId)).to.deep.equal(['tab-3'])
    bar.selectTab('tab-2')
    expect(bar.loaded.map(load => load.tabId)).to.have.members(['tab-3', 'tab-1', 'tab-2'])
  })

  it('shows the first tab when the saved one in front is gone, and does the same in every window', function () {
    const { bar } = makeBar()
    bar.restoreTabs({ ...firstWindow, activeTabId: 'tab-99', splitPairs: [] })
    expect(bar.loaded.map(load => load.tabId)).to.deep.equal(['tab-0'])

    const other = makeBar().bar
    other.restoreTabs({
      tabCounter: 3,
      activeTabId: 'tab-2',
      tabGroups: [{ id: 'g', name: 'Closed', color: 'red', expanded: false }],
      tabs: [
        { id: 'tab-0', url: 'https://example.com/e1', title: 'E1', groupId: 'g' },
        { id: 'tab-1', url: 'https://example.com/e2', title: 'E2', groupId: 'g' },
        { id: 'tab-2', url: 'https://example.com/f1', title: 'F1' }
      ]
    })
    expect(other.loaded.map(load => load.tabId)).to.deep.equal(['tab-2'])
  })

  it('keeps a tab that was not shown as it was for the next start, with its icon', function () {
    const { bar } = makeBar()
    bar.restoreTabs(firstWindow)
    const saved = bar.getTabsStateForSaving()
    const closed = saved.tabs.find(tab => tab.id === 'tab-1')
    expect(closed).to.include({ url: 'https://example.com/a', isSuspended: false, favicon: 'https://example.com/a.ico' })
    expect(closed.navigation.entries.map(entry => entry.url)).to.deep.equal(['https://example.com/before', 'https://example.com/a'])
    expect(saved.tabs.find(tab => tab.id === 'tab-6').isSuspended).to.equal(true)
  })

  // A group's own colour comes back after a restart, and a colour that is
  // neither a theme shade nor #rrggbb comes back as the first shade.
  it('keeps each group\'s colour, and only a colour a group can have', function () {
    const { bar, context } = makeBar()
    bar.restoreTabs({
      ...firstWindow,
      tabGroups: [
        { id: 'group-open', name: 'Open', color: '#AA3311', expanded: true },
        { id: 'group-closed', name: 'Closed', color: 'red; background: url(https://example.com/x)', expanded: false }
      ]
    })
    const saved = bar.getTabsStateForSaving().tabGroups
    expect(saved.map(group => group.color)).to.deep.equal(['#aa3311', context.TabGroupColors.THEME_COLORS[0]])
  })

  it('keeps tabs that were never loaded unloaded when the strip is rebuilt for the other layout', function () {
    const { bar } = makeBar()
    // adoptTabs: the live webviews come along, and no container is set yet.
    bar.webviews.set('tab-4', { style: {} })
    bar.webviews.set('tab-5', { style: {} })
    const container = bar.webviewContainer
    bar.webviewContainer = null
    bar.restoreTabs(firstWindow)
    bar.webviewContainer = container
    expect(bar.loaded).to.deep.equal([])
    expect(bar.tabs.filter(tab => tab.loadWhenShown).map(tab => tab.id)).to.have.members(['tab-0', 'tab-1', 'tab-2', 'tab-3', 'tab-7'])
    bar.selectTab('tab-2')
    expect(bar.loaded.map(load => load.tabId)).to.deep.equal(['tab-2'])
  })
})

// PeerSky's own P2P apps and pages on the P2P schemes do work while they are
// behind other tabs: a P2PMD note this computer hosts is hosted again by its
// page, and a hyper:// drive is shared from the moment its page opens it. They
// load as their window comes back, shown or not, as every tab did before.
describe('pages that run behind other tabs after a restart', function () {
  const p2pWindow = {
    tabCounter: 10,
    activeTabId: 'tab-0',
    tabGroups: [{ id: 'closed', name: 'Closed', color: 'red', expanded: false }],
    tabs: [
      { id: 'tab-0', url: 'https://example.com/front', title: 'Front' },
      { id: 'tab-1', url: 'peersky://p2p/p2pmd/?roomKey=hs%3A%2F%2Fs000abc&hosted=true', title: 'P2PMD', groupId: 'closed', navigation: history('peersky://p2p/p2pmd/?roomKey=hs%3A%2F%2Fs000abc&hosted=true') },
      { id: 'tab-2', url: 'peersky://p2p/peerchat/', title: 'PeerChat', groupId: 'closed' },
      { id: 'tab-3', url: 'peersky://p2p/hyperdrive/', title: 'Hyperdrive', groupId: 'closed' },
      { id: 'tab-4', url: 'peersky://p2p/ai-chat/', title: 'AI Chat', groupId: 'closed' },
      { id: 'tab-5', url: 'hyper://4fd8e2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e/index.html', title: 'My site', groupId: 'closed' },
      { id: 'tab-6', url: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/', title: 'IPFS' },
      { id: 'tab-7', url: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567', title: 'Torrent' },
      { id: 'tab-8', url: 'peersky://settings/', title: 'Settings', groupId: 'closed' },
      { id: 'tab-9', url: 'https://example.com/later', title: 'Later', groupId: 'closed' }
    ]
  }

  it('load at once, in a closed group or not, while web pages and PeerSky settings wait', function () {
    const { bar } = makeBar()
    bar.restoreTabs(p2pWindow)
    expect(bar.loaded.map(load => load.tabId)).to.have.members(['tab-0', 'tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6', 'tab-7'])
    expect(bar.tabs.filter(tab => tab.loadWhenShown).map(tab => tab.id)).to.have.members(['tab-8', 'tab-9'])
    // The P2PMD note comes back with its page's history, which holds the room.
    expect(bar.loaded.find(load => load.tabId === 'tab-1').navigation.entries[1].url).to.contain('roomKey=')
    // Behind the tab in front, as before.
    expect(bar.webviews.get('tab-1').style.display).to.equal('none')
    expect(bar.webviews.get('tab-0').style.display).to.equal('flex')
  })

  it('are told apart by scheme and by the p2p host of peersky:', function () {
    const { context } = makeBar()
    const runs = context.runsBehindOtherTabs
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/peertunes/#song', 'PEERSKY://P2P/wiki/', 'hyper://abc/', 'ipns://example.com/', 'hs://s000abc', 'bittorrent://0123/', 'bt://0123', 'webtorrent:https://example.com/a.torrent']) {
      expect(runs(url), url).to.equal(true)
    }
    for (const url of ['https://example.com/', 'http://p2p/', 'peersky://home/', 'peersky://settings/', 'peersky://p2pfoo/', 'browser://p2p/', 'file:///p2p/', 'web3://example.eth/', 'not a url', '', null]) {
      expect(runs(url), String(url)).to.equal(false)
    }
  })
})

describe("a restored tab's icon", function () {
  it('is put back only from the web and the browser schemes, inside a CSS string', function () {
    const { context } = makeBar()
    expect(context.iconStyle('https://example.com/a.ico')).to.equal('url("https://example.com/a.ico")')
    expect(context.iconStyle('peersky://static/assets/favicon.ico')).to.equal('url("peersky://static/assets/favicon.ico")')
    expect(context.iconStyle('javascript:alert(1)')).to.equal(null)
    expect(context.iconStyle('data:image/png;base64,AAAA')).to.equal(null)
    expect(context.iconStyle('https://example.com/a".png')).to.equal('url("https://example.com/a%22.png")')
    expect(context.iconStyle(`https://example.com/${'a'.repeat(3000)}`)).to.equal(null)
    expect(context.iconStyle({ toString: () => 'https://example.com/' })).to.equal(null)
    // The quote cannot end the string early on a scheme with an opaque path.
    expect(context.iconStyle('peersky:a")b')).to.equal('url("peersky:a\\")b")')
  })

  it('is read back from the style the browser writes', function () {
    const { context } = makeBar()
    expect(context.shownIconAddress('url("https://example.com/a.ico")')).to.equal('https://example.com/a.ico')
    expect(context.shownIconAddress('url("peersky:a\\")b")')).to.equal('peersky:a")b')
    expect(context.shownIconAddress('none')).to.equal(null)
    expect(context.shownIconAddress('')).to.equal(null)
  })
})

// Tabs dragged out together come back the same way in the other window: the
// one shown loads, the others when first shown, each with its icon meanwhile.
describe('tabs moved to another window', function () {
  it('load when first shown, all but the one in front', function () {
    const moved = slice('    if (isIsolated && Array.isArray(movedTabs) && movedTabs.length) {', '    if (isIsolated && (singleTabUrl || initialUrl)) {')
    expect(moved).to.contain('{ navigation: tab.navigation || null, loadWhenShown: first !== null && !runsBehindOtherTabs(tab.url) }')
    expect(moved).to.contain('this.showSavedIcon(tabId, tab.favicon)')
    const inserted = slice('  insertTabsAtPoint ({ tabs, x, y }) {', '  // Toggle pin state of a tab')
    expect(inserted).to.contain('{ navigation: tab.navigation, loadWhenShown: !runsBehindOtherTabs(tab.url) }')
    expect(inserted).to.contain('this.showSavedIcon(tabId, tab.favicon)')
    expect(slice('  detachTab (tabId', '  moveTabToNewWindow (tabId) {')).to.contain('return { url: tab.url, title: tab.title, navigation, ...(favicon && { favicon }) }')
  })

  it('carry an icon address main lets through only as a short string', async function () {
    const windows = (await readFile(new URL('../src/window-manager.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    const code = windows.slice(windows.indexOf('const MAX_MOVED_TABS'), windows.indexOf('class PeerskyWindow'))
    const context = {}
    vm.runInNewContext(`${code}; this.movedTabsFrom = movedTabsFrom`, context)
    const [kept, long, odd] = context.movedTabsFrom([
      { url: 'https://example.com/', title: 'E', favicon: 'https://example.com/favicon.ico', extra: 'dropped' },
      { url: 'https://example.com/2', favicon: `https://example.com/${'a'.repeat(3000)}` },
      { url: 'https://example.com/3', favicon: { href: 'https://example.com/' } }
    ])
    expect(JSON.parse(JSON.stringify(kept))).to.deep.equal({ url: 'https://example.com/', title: 'E', favicon: 'https://example.com/favicon.ico' })
    expect(long).to.not.have.property('favicon')
    expect(odd).to.not.have.property('favicon')
  })
})

// The page of a tab on screen as it starts loading is laid out at the tab's
// size: main waits for the guest to have one before it loads the page. The
// tab in front as PeerSky started loaded its page for 0 by 0.
describe('a tab shown as its page loads', function () {
  async function loadModule () {
    const handlers = {}
    const { default: esmock } = await import('esmock')
    const mod = await esmock.strict('../src/navigation-restore.js', {
      electron: { ipcMain: { on: (ch, fn) => { handlers[ch] = fn }, handle: (ch, fn) => { handlers[ch] = fn } } },
      '../src/logger.js': { createLogger: () => ({ warn () {} }) }
    })
    mod.registerNavigationRestore()
    return { mod, handlers }
  }

  function fakeHost ({ shown }) {
    const listeners = {}
    const scripts = []
    return {
      scripts,
      on: (ev, fn) => { listeners[ev] = fn },
      emit: (ev, ...args) => listeners[ev](...args),
      mainFrame: { executeJavaScript: async (code) => { scripts.push(code); return shown } }
    }
  }

  function fakeGuest ({ sizedAfter, log }) {
    let asked = 0
    return {
      id: 40 + Math.floor(Math.random() * 1000),
      isDestroyed: () => false,
      once () {},
      setUserAgent () {},
      mainFrame: { executeJavaScript: async () => { asked++; log.push(`size? ${asked > sizedAfter}`); return asked > sizedAfter } },
      navigationHistory: { restore: async () => { log.push('restore') } },
      loadURL: async (url) => { log.push(`load ${url}`) }
    }
  }

  it('restores a shown tab once its page has a size, not before', async function () {
    const { mod, handlers } = await loadModule()
    const host = fakeHost({ shown: true })
    mod.watchHost(host)
    handlers['queue-navigation-restore']({}, { token: 'shown-1', entries: [{ url: 'https://example.com/' }], index: 0, url: 'https://example.com/' })
    host.emit('will-attach-webview', {}, {}, { src: mod.PLACEHOLDER + 'shown-1' })
    const log = []
    await host.emit('did-attach-webview', {}, fakeGuest({ sizedAfter: 2, log }))
    expect(log).to.deep.equal(['size? false', 'size? false', 'size? true', 'restore'])
    // It asked the window about this tab's own webview.
    expect(host.scripts[0]).to.contain(JSON.stringify(mod.PLACEHOLDER + 'shown-1'))
  })

  it('restores a tab behind another one at once', async function () {
    const { mod, handlers } = await loadModule()
    const host = fakeHost({ shown: false })
    mod.watchHost(host)
    handlers['queue-navigation-restore']({}, { token: 'behind-1', entries: [{ url: 'https://example.com/' }], index: 0, url: 'https://example.com/' })
    host.emit('will-attach-webview', {}, {}, { src: mod.PLACEHOLDER + 'behind-1' })
    const log = []
    await host.emit('did-attach-webview', {}, fakeGuest({ sizedAfter: 99, log }))
    expect(log).to.deep.equal(['restore'])
  })

  it('gives up when no size comes in time, or nothing answers', async function () {
    const { mod } = await loadModule()
    const host = fakeHost({ shown: true })
    const log = []
    const started = Date.now()
    expect(await mod.untilSized(host, fakeGuest({ sizedAfter: Infinity, log }), mod.PLACEHOLDER + 'never', { waitMs: 120, pollMs: 10 })).to.equal(false)
    expect(Date.now() - started).to.be.within(100, 400)
    // A window or page that never answers does not hold it either.
    const silent = { mainFrame: { executeJavaScript: () => new Promise(() => {}) } }
    const quiet = Date.now()
    expect(await mod.untilSized(silent, fakeGuest({ sizedAfter: 0, log }), mod.PLACEHOLDER + 'never', { waitMs: 80 })).to.equal(false)
    expect(Date.now() - quiet).to.be.below(400)
    expect(await mod.untilSized(host, fakeGuest({ sizedAfter: 0, log }), '')).to.equal(false)
  })

  it('opens a link in a shown tab once its page has a size too', async function () {
    const { mod } = await loadModule()
    const host = fakeHost({ shown: true })
    mod.watchHost(host)
    const token = mod.queueFirstLoad({ url: 'https://example.com/form', options: { postData: [] } })
    host.emit('will-attach-webview', {}, {}, { src: mod.LOAD_PLACEHOLDER + token })
    const log = []
    await host.emit('did-attach-webview', {}, fakeGuest({ sizedAfter: 1, log }))
    expect(log).to.deep.equal(['size? false', 'size? true', 'load https://example.com/form'])
  })
})

// A window that came back had its last page's address written over its first
// tab's, so that tab, not loaded since the start, showed and kept another
// tab's address.
describe("a window's last page", function () {
  it('is not written over the first tab of a window that came back', async function () {
    const renderer = (await readFile(new URL('../src/renderer.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    expect(renderer).to.not.match(/updateTab\(\s*firstTab\.id/)
    expect(renderer).to.not.contain('toNavigate')
    // A new window still opens on its url, as its first tab.
    expect(slice('    // if no persisted tab was there , then create new default tab', '  // Load persisted tabs from localStorage')).to.contain("const urlToLoad = initialUrl || 'peersky://home'")
  })
})
