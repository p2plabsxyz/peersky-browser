// The History menu brings back recently closed tabs and windows, as most
// browsers' do. Only a window's own page can say what it closed, a private
// window is never kept or shown beside a normal one, and a page's title
// cannot put anything but text in the menu.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import esmock from 'esmock'
import { appMenuShortcut } from '../../src/tab-shortcuts.js'

function peerskyWindow (id, { incognito = false } = {}) {
  const win = {
    destroyed: false,
    isDestroyed: () => win.destroyed,
    isMinimized: () => false,
    restore () {},
    focus () { win.focused = (win.focused || 0) + 1 },
    getNormalBounds: () => ({ x: 120, y: 80, width: 1100, height: 720 }),
    webContents: { id, ran: [], executeJavaScript (code) { this.ran.push(code); return Promise.resolve() } }
  }
  return { id, incognito, window: win }
}

const STATE = {
  tabs: [
    { id: 'tab-1', url: 'https://example.com/', title: 'Example Domain', navigation: { entries: [{ url: 'https://example.com/' }], index: 0 } },
    { id: 'tab-2', url: 'https://example.org/', title: 'Example Org' }
  ],
  activeTabId: 'tab-2',
  tabCounter: 3
}

describe('recently closed tabs and windows', function () {
  let recent, ipc, windows, opened, changes, mod

  beforeEach(async function () {
    ipc = new EventEmitter()
    mod = await esmock.strict('../../src/recently-closed.js', {
      electron: {
        ipcMain: ipc,
        screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] }
      }
    })
    windows = new Map()
    opened = []
    changes = 0
    const windowManager = {
      isQuitting: false,
      shutdownInProgress: false,
      findWindowBySenderId: (id) => windows.get(id) || null,
      open: (options) => {
        opened.push(options)
        return peerskyWindow(100 + opened.length)
      }
    }
    recent = new mod.RecentlyClosed({ windowManager, onChange: () => changes++, platform: 'darwin' })
    recent.setup()
  })

  const add = (id, options) => {
    const window = peerskyWindow(id, options)
    windows.set(id, window)
    return window
  }
  const send = (channel, senderId, payload) => {
    const event = { sender: { id: senderId } }
    ipc.emit(channel, event, payload)
    return event
  }
  // A window closing by hand: its page says what it had, then it goes.
  const close = (window, state = STATE) => {
    const event = send(mod.WINDOW_CLOSING, window.id, state)
    windows.delete(window.id)
    window.window.destroyed = true
    recent.windowClosed(window)
    return event
  }
  const menu = (front) => recent.historyMenu(front ? front.window : null, {
    tabBarCall: (method, ...args) => `${method}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`,
    reopenLast: () => {}
  })
  const item = (items, label) => items.find((entry) => entry.label === label)

  it('lists the tabs closed in the window in front, newest first, and brings one back in it', function () {
    const window = add(5)
    send(mod.CLOSED_TABS_CHANGED, 5, [
      { key: 2, title: 'Example Org', url: 'https://example.org/' },
      { key: 1, title: 'Example Domain', url: 'https://example.com/' }
    ])
    const tabs = item(menu(window), 'Recently Closed Tabs')
    expect(tabs.enabled).to.equal(true)
    expect(tabs.submenu.map((entry) => entry.label)).to.deep.equal(['Example Org', 'Example Domain'])
    tabs.submenu[1].click()
    expect(window.window.webContents.ran).to.deep.equal(['reopenClosedTab(1)'])
    expect(window.window.focused).to.equal(1)
  })

  it('takes closed tabs only from a window of its own, and only real ones', function () {
    add(5)
    // A tab's page, or anything else that is not a PeerSky window.
    send(mod.CLOSED_TABS_CHANGED, 77, [{ key: 1, title: 'Fake', url: 'https://example.com/' }])
    expect(recent.tabsByWindow.has(77)).to.equal(false)
    send(mod.CLOSED_TABS_CHANGED, 5, [
      { key: 0, title: 'No key', url: 'https://example.com/' },
      { key: 2, title: 'No address', url: 'not an address' },
      { key: 3, title: 'Too long', url: `https://example.com/${'a'.repeat(9000)}` },
      'nonsense',
      { key: 4, title: 'Kept', url: 'https://example.com/' },
      ...Array.from({ length: 20 }, (_, i) => ({ key: 10 + i, title: `More ${i}`, url: 'https://example.com/' }))
    ])
    const kept = recent.tabsByWindow.get(5)
    expect(kept[0].title).to.equal('Kept')
    expect(kept.length).to.be.at.most(mod.MENU_ENTRIES)
  })

  it('keeps a window closed by hand, and opens it again with its tabs where it was', function () {
    const window = add(5)
    close(window)
    const listed = item(menu(null), 'Recently Closed Windows')
    expect(listed.submenu.map((entry) => entry.label)).to.deep.equal(['Example Org and 1 more tab'])
    item(menu(null), 'Reopen Closed Window').click()
    expect(opened).to.have.length(1)
    expect(opened[0].savedTabs).to.deep.equal(STATE)
    expect(opened[0]).to.include({ x: 120, y: 80, width: 1100, height: 720 })
    expect(recent.windows).to.have.length(0)
  })

  it('answers the closing page at once, so it is not held', function () {
    const window = add(5)
    expect(close(window).returnValue).to.equal(true)
  })

  it('never keeps a private window, nor one closed while quitting, nor one with no tabs', function () {
    close(add(5, { incognito: true }))
    recent.windowManager.isQuitting = true
    close(add(6))
    recent.windowManager.isQuitting = false
    close(add(7), { tabs: [] })
    close(add(8), 'nonsense')
    close(add(9), { tabs: [{ url: '' }] })
    expect(recent.windows).to.have.length(0)
    expect(item(menu(null), 'Reopen Closed Window').enabled).to.equal(false)
  })

  it('does not hold a window too big to be real', function () {
    const huge = { tabs: [{ url: 'https://example.com/', title: 'x'.repeat(5 * 1024 * 1024) }] }
    close(add(5), huge)
    expect(recent.windows).to.have.length(0)
  })

  it('keeps the newest windows only', function () {
    for (let id = 1; id <= mod.CLOSED_WINDOWS_KEPT + 3; id++) close(add(id))
    expect(recent.windows).to.have.length(mod.CLOSED_WINDOWS_KEPT)
  })

  it('shows a private window only what was closed in it, as in Chrome', function () {
    close(add(4))
    const priv = add(5, { incognito: true })
    send(mod.CLOSED_TABS_CHANGED, 5, [{ key: 1, title: 'Private page', url: 'https://example.com/' }])
    const items = menu(priv)
    expect(item(items, 'Recently Closed Tabs').submenu.map((entry) => entry.label)).to.deep.equal(['Private page'])
    expect(item(items, 'Recently Closed Windows').enabled).to.equal(false)
    expect(item(items, 'Reopen Closed Window').enabled).to.equal(false)
    // And a normal window in front never lists the private window's tabs.
    const normal = add(6)
    expect(item(menu(normal), 'Recently Closed Tabs').enabled).to.equal(false)
  })

  it("forgets a closed window's closed tabs with it", function () {
    const priv = add(5, { incognito: true })
    send(mod.CLOSED_TABS_CHANGED, 5, [{ key: 1, title: 'Private page', url: 'https://example.com/' }])
    close(priv)
    expect(recent.tabsByWindow.has(5)).to.equal(false)
  })

  it('lists the window in front last when none is', function () {
    const window = add(5)
    send(mod.CLOSED_TABS_CHANGED, 5, [{ key: 1, title: 'Example', url: 'https://example.com/' }])
    recent.windowFocused(window.window)
    expect(item(menu(null), 'Recently Closed Tabs').submenu[0].label).to.equal('Example')
  })

  it('brings back the window closed last for Cmd+Shift+T, but never for a private window', function () {
    close(add(4))
    add(5, { incognito: true })
    send(mod.REOPEN_CLOSED_WINDOW, 5)
    expect(opened).to.have.length(0)
    send(mod.REOPEN_CLOSED_WINDOW, 77)
    expect(opened).to.have.length(0)
    add(6)
    send(mod.REOPEN_CLOSED_WINDOW, 6)
    expect(opened).to.have.length(1)
  })

  it('opens a window that was on a screen no longer there at its size only', function () {
    const window = add(5)
    window.window.getNormalBounds = () => ({ x: 5000, y: 3000, width: 900, height: 600 })
    close(window)
    recent.reopenWindow()
    expect(opened[0]).to.include({ width: 900, height: 600 })
    expect(opened[0]).to.not.have.property('x')
  })

  describe('what the menu calls them', function () {
    it('drops control and direction characters a page puts in its title, and cuts it short', function () {
      const rtl = String.fromCodePoint(0x202e)
      expect(mod.menuLabel(`Ev${rtl}il\nTitle`, 'https://example.com/', 'darwin')).to.equal('Ev il Title')
      const long = mod.menuLabel('A'.repeat(200), '', 'darwin')
      expect(long.length).to.equal(mod.LABEL_LIMIT)
      expect(long.endsWith('…')).to.equal(true)
      expect(mod.menuLabel('', 'https://example.com/', 'darwin')).to.equal('https://example.com/')
      expect(mod.menuLabel('', '', 'darwin')).to.equal('Untitled')
    })

    it('keeps & as itself on Windows and Linux, where it marks a key', function () {
      expect(mod.menuLabel('Tom & Jerry', '', 'win32')).to.equal('Tom && Jerry')
      expect(mod.menuLabel('Tom & Jerry', '', 'linux')).to.equal('Tom && Jerry')
      expect(mod.menuLabel('Tom & Jerry', '', 'darwin')).to.equal('Tom & Jerry')
    })

    it('names a window by its front tab and how many more it had', function () {
      expect(mod.windowLabel({ title: 'Docs', url: '', tabCount: 1 }, 'darwin')).to.equal('Docs')
      expect(mod.windowLabel({ title: 'Docs', url: '', tabCount: 2 }, 'darwin')).to.equal('Docs and 1 more tab')
      expect(mod.windowLabel({ title: 'Docs', url: '', tabCount: 4 }, 'darwin')).to.equal('Docs and 3 more tabs')
    })
  })
})

describe('the app menu on Windows and Linux', function () {
  const key = (props) => ({ type: 'keyDown', alt: false, control: false, meta: false, shift: false, ...props })

  for (const platform of ['win32', 'linux']) {
    it(`opens with F10, Alt+F and Alt+E on ${platform}, as Chrome's does`, function () {
      expect(appMenuShortcut(key({ key: 'F10' }), platform)).to.equal(true)
      expect(appMenuShortcut(key({ key: 'f', code: 'KeyF', alt: true }), platform)).to.equal(true)
      expect(appMenuShortcut(key({ key: 'e', code: 'KeyE', alt: true }), platform)).to.equal(true)
    })

    it(`leaves other keys to the page on ${platform}`, function () {
      expect(appMenuShortcut(key({ key: 'F10', shift: true }), platform)).to.equal(false)
      expect(appMenuShortcut(key({ key: 'F10', control: true }), platform)).to.equal(false)
      expect(appMenuShortcut(key({ key: 'f', code: 'KeyF', alt: true, control: true }), platform)).to.equal(false)
      expect(appMenuShortcut(key({ key: 'f', code: 'KeyF' }), platform)).to.equal(false)
      expect(appMenuShortcut(key({ key: 'g', code: 'KeyG', alt: true }), platform)).to.equal(false)
      expect(appMenuShortcut({ ...key({ key: 'F10' }), type: 'keyUp' }, platform)).to.equal(false)
    })
  }

  it('does nothing on a Mac, where the menu bar is always there', function () {
    expect(appMenuShortcut(key({ key: 'F10' }), 'darwin')).to.equal(false)
    expect(appMenuShortcut(key({ key: 'f', code: 'KeyF', alt: true }), 'darwin')).to.equal(false)
  })
})
