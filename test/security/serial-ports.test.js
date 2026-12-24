// A site asking for a serial port (navigator.serial.requestPort(), as the
// CrossPoint installer does to flash an e-reader) got "No port selected by the
// user": Electron shows no chooser. Chrome shows one over the tab, naming the
// site, and hands the page only the port picked. So does PeerSky now.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import os from 'os'
import path from 'path'
import { mkdtemp } from 'fs/promises'
import esmock from 'esmock'

function contents (id, { type = 'webview', host = null, page = 'https://example.com/flash' } = {}) {
  const wc = new EventEmitter()
  wc.id = id
  wc.page = page
  wc.getURL = () => wc.page
  wc.sent = []
  wc.destroyed = false
  wc.isDestroyed = () => wc.destroyed
  wc.getType = () => type
  wc.hostWebContents = host
  wc.send = (channel, message) => wc.sent.push([channel, message])
  wc.destroy = () => {
    wc.destroyed = true
    wc.emit('destroyed')
  }
  return wc
}

function tab (id = 2, page) {
  const host = contents(1, { type: 'window' })
  return { host, guest: contents(id, { host, page }) }
}

const PORTS = [
  { portId: 'a', portName: 'cu.usbmodem101', displayName: 'USB JTAG/serial debug unit', vendorId: '12346' },
  { portId: 'b', portName: 'cu.debug-console' }
]

describe('serial port chooser', function () {
  let serial, ipc, session

  beforeEach(async function () {
    ipc = new EventEmitter()
    const tabDialogs = await esmock('../../src/tab-dialogs.js', { electron: { ipcMain: ipc } })
    tabDialogs.setupTabDialogs()
    serial = await esmock.strict('../../src/serial-ports.js', { '../../src/tab-dialogs.js': tabDialogs })
    session = new EventEmitter()
    serial.setupSerialPorts(session)
  })

  const settle = () => new Promise((resolve) => setImmediate(resolve))

  // A page's request, as Electron sends it: what the page gets goes to callback.
  function request (guest, ports = PORTS) {
    const asked = { prevented: 0, answers: [] }
    session.emit('select-serial-port', { preventDefault: () => asked.prevented++ }, ports, guest, (portId) => asked.answers.push(portId))
    return asked
  }

  const shown = (host) => host.sent.filter(([channel]) => channel === 'tab-dialog-show').map(([, dialog]) => dialog)
  const updates = (host) => host.sent.filter(([channel]) => channel === 'tab-dialog-update').map(([, change]) => change)
  const answer = (host, id, value) => ipc.emit('tab-dialog-answer', { sender: host }, { id, answer: value })

  it('shows the ports over the tab, naming the site, and hands the page the one picked', async function () {
    const { host, guest } = tab()
    const asked = request(guest)
    expect(asked.prevented).to.equal(1)
    const [dialog] = shown(host)
    expect(dialog.kind).to.equal('serial-port')
    expect(dialog.webContentsId).to.equal(guest.id)
    expect(dialog.title).to.equal('example.com wants to connect to a serial port')
    expect(dialog.ports).to.deep.equal([
      { portId: 'a', label: 'USB JTAG/serial debug unit (cu.usbmodem101)' },
      { portId: 'b', label: 'cu.debug-console' }
    ])
    answer(host, dialog.id, { portId: 'b' })
    await settle()
    expect(asked.answers).to.deep.equal(['b'])
  })

  it('gives the page nothing for Cancel, or for a port it was never offered', async function () {
    const { host, guest } = tab()
    const cancelled = request(guest)
    answer(host, shown(host)[0].id, null)
    await settle()
    expect(cancelled.answers).to.deep.equal([''])

    const forged = request(guest)
    answer(host, shown(host)[1].id, { portId: 'somebody-elses' })
    await settle()
    expect(forged.answers).to.deep.equal([''])
  })

  it('takes the answer only from the window the chooser is in', async function () {
    const { host, guest } = tab()
    const asked = request(guest)
    const { id } = shown(host)[0]
    answer(guest, id, { portId: 'a' })
    answer(contents(9, { type: 'window' }), id, { portId: 'a' })
    await settle()
    expect(asked.answers).to.deep.equal([])
    answer(host, id, { portId: 'a' })
    await settle()
    expect(asked.answers).to.deep.equal(['a'])
  })

  it('lists a port plugged in while it is up, and drops one unplugged', async function () {
    const { host, guest } = tab()
    const asked = request(guest, [PORTS[1]])
    const { id } = shown(host)[0]
    session.emit('serial-port-added', {}, PORTS[0], guest)
    expect(updates(host).at(-1)).to.deep.equal({ id, ports: [{ portId: 'b', label: 'cu.debug-console' }, { portId: 'a', label: 'USB JTAG/serial debug unit (cu.usbmodem101)' }] })
    // Electron says the same port twice: the list does not change.
    session.emit('serial-port-added', {}, PORTS[0], guest)
    expect(updates(host)).to.have.length(1)
    session.emit('serial-port-removed', {}, { portId: 'a' }, guest)
    expect(updates(host).at(-1)).to.deep.equal({ id, ports: [{ portId: 'b', label: 'cu.debug-console' }] })
    // Unplugged as Connect was pressed: the page gets nothing.
    answer(host, id, { portId: 'a' })
    await settle()
    expect(asked.answers).to.deep.equal([''])
  })

  it('ignores ports coming and going for a tab with no chooser up', function () {
    const { host, guest } = tab()
    session.emit('serial-port-added', {}, PORTS[0], guest)
    session.emit('serial-port-removed', {}, PORTS[0], guest)
    expect(host.sent).to.deep.equal([])
  })

  it('has one chooser per tab: another request while it is up gets nothing', async function () {
    const { host, guest } = tab()
    const first = request(guest)
    const second = request(guest)
    await settle()
    expect(second.answers).to.deep.equal([''])
    expect(shown(host)).to.have.length(1)
    answer(host, shown(host)[0].id, { portId: 'a' })
    await settle()
    expect(first.answers).to.deep.equal(['a'])
    // And once it is answered, the tab can ask again.
    request(guest)
    expect(shown(host)).to.have.length(2)
  })

  it('goes, picking nothing, when the tab goes to another page', async function () {
    const { host, guest } = tab()
    const asked = request(guest)
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    guest.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    await settle()
    expect(asked.answers).to.deep.equal([])
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await settle()
    expect(asked.answers).to.deep.equal([''])
    expect(host.sent.some(([channel, message]) => channel === 'tab-dialog-close' && message.id === shown(host)[0].id)).to.equal(true)
  })

  it('goes, picking nothing, when the tab closes', async function () {
    const { guest } = tab()
    const asked = request(guest)
    guest.destroy()
    await settle()
    expect(asked.answers).to.deep.equal([''])
  })

  it('answers a page that is not a tab at once, with nothing', async function () {
    const window = contents(5, { type: 'window' })
    const asked = request(window)
    await settle()
    expect(asked.prevented).to.equal(1)
    expect(asked.answers).to.deep.equal([''])
    expect(window.sent).to.deep.equal([])
  })

  it('keeps the list to PORT_LIMIT ports, and ignores ones with no id', function () {
    const { host, guest } = tab()
    const many = Array.from({ length: serial.PORT_LIMIT + 5 }, (_, i) => ({ portId: `p${i}`, portName: `cu.port${i}` }))
    request(guest, [{ portName: 'no id' }, ...many])
    expect(shown(host)[0].ports).to.have.length(serial.PORT_LIMIT)
    expect(shown(host)[0].ports[0].portId).to.equal('p0')
  })

  describe('what a port is called', function () {
    it('is its name and its path, or the path alone', function () {
      expect(serial.portLabel({ portName: 'COM3', displayName: 'USB Serial Device' })).to.equal('USB Serial Device (COM3)')
      expect(serial.portLabel({ portName: 'ttyACM0' })).to.equal('ttyACM0')
      expect(serial.portLabel({ portName: 'ttyACM0', displayName: 'ttyACM0' })).to.equal('ttyACM0')
      expect(serial.portLabel({})).to.equal('Serial port')
    })

    it('drops control and direction characters a device may put in its name', function () {
      const rtl = String.fromCodePoint(0x202e)
      const zeroWidth = String.fromCodePoint(0x200b)
      expect(serial.portLabel({ portName: 'cu.x', displayName: `Ev${rtl}il${zeroWidth}\n\tBoard` })).to.equal('EvilBoard (cu.x)')
    })

    it('cuts a long name short', function () {
      const label = serial.portLabel({ portName: 'cu.x', displayName: 'A'.repeat(500) })
      expect(label).to.have.length(serial.LABEL_LIMIT + 1)
      expect(label.endsWith('…')).to.equal(true)
    })
  })

  describe('who the chooser names', function () {
    it("names a web page's host, and any other address's scheme and host", function () {
      expect(serial.chooserTitle('https://crosspointreader.com/install')).to.equal('crosspointreader.com wants to connect to a serial port')
      expect(serial.chooserTitle('http://localhost:8080/')).to.equal('localhost:8080 wants to connect to a serial port')
      expect(serial.chooserTitle('hyper://abc123/flash.html')).to.equal('hyper://abc123 wants to connect to a serial port')
      expect(serial.chooserTitle('')).to.equal('This page wants to connect to a serial port')
    })
  })
})

describe('who may ask for a serial port', function () {
  async function checkHandlers () {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'peersky-serial-'))
    const mod = await esmock.strict('../../src/permissions.js', {
      electron: {
        app: { getPath: () => userData },
        dialog: { showMessageBox: async () => ({ response: -1 }) },
        BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] }
      },
      '../../src/tab-dialogs.js': { askInTab: async () => null, closeTabDialogs () {}, tabHost: () => null },
      '../../src/external-scheme.js': { openExternalScheme: async () => false }
    })
    const handlers = {}
    const session = (name) => ({
      setPermissionRequestHandler () {},
      setPermissionCheckHandler (fn) { handlers[name] = fn }
    })
    await mod.setupPermissionHandler(session('normal'))
    mod.setupIncognitoPermissionHandler(session('incognito'))
    return { mod, handlers }
  }

  // As Electron asks: the address of the frame that asked, and its origin,
  // which for hyper:// is its scheme and host, as Chromium has it.
  const ask = (handler, page, frame, isMainFrame = true) => {
    const { protocol, host } = new URL(frame)
    return handler(
      { getURL: () => page },
      'serial',
      frame,
      { isMainFrame, requestingUrl: frame, securityOrigin: `${protocol}//${host}/` }
    )
  }

  for (const kind of ['normal', 'incognito']) {
    const where = kind === 'normal' ? 'a normal window' : 'an incognito window'
    it(`lets a page ask from its own frames, in ${where}`, async function () {
      const { handlers } = await checkHandlers()
      const check = handlers[kind]
      expect(ask(check, 'https://crosspointreader.com/install', 'https://crosspointreader.com/')).to.equal(true)
      expect(ask(check, 'https://crosspointreader.com/install', 'https://crosspointreader.com/fonts', false)).to.equal(true)
      expect(ask(check, 'http://localhost:5173/', 'http://localhost:5173/')).to.equal(true)
      expect(ask(check, 'hyper://abc123/', 'hyper://abc123/')).to.equal(true)
    })

    // The chooser names the tab's page, so a frame from elsewhere would ask
    // in its name.
    it(`refuses a frame from another site, in ${where}`, async function () {
      const { handlers } = await checkHandlers()
      expect(ask(handlers[kind], 'https://crosspointreader.com/install', 'https://example.com/', false)).to.equal(false)
    })
  }

  it("refuses PeerSky's own pages and local files", async function () {
    const { handlers } = await checkHandlers()
    expect(ask(handlers.normal, 'peersky://settings', 'peersky://settings')).to.equal(false)
    expect(ask(handlers.normal, 'browser://theme/x.html', 'browser://theme/x.html')).to.equal(false)
    expect(ask(handlers.normal, 'file:///tmp/flash.html', 'file:///tmp/flash.html')).to.equal(false)
  })

  it('refuses a check with no tab page, or with only some of what Electron sends', async function () {
    const { mod, handlers } = await checkHandlers()
    expect(handlers.normal(null, 'serial', 'https://example.com/', { isMainFrame: true, securityOrigin: 'https://example.com/' })).to.equal(false)
    expect(mod.serialPortsAllowed('https://example.com/', [])).to.equal(false)
    expect(mod.serialPortsAllowed('https://example.com/', ['https://example.com/', 'https://evil.example/'])).to.equal(false)
    expect(mod.serialPortsAllowed('not a url', ['not a url'])).to.equal(false)
  })
})
