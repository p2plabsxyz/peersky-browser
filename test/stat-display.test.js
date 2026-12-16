import { expect } from 'chai'
import { EventEmitter } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esmock from 'esmock'
import sinon from 'sinon'
import {
  chosenScreens, mergeStatDisplay, validateStatDisplay, STAT_DISPLAY_DEFAULTS, STAT_SCREENS
} from '../src/stat-display/settings.js'
import {
  aiFeed, buildScreens, clockScreen, coverData, coverId, coverLines, fit, messageCard, musicFeed, musicScreen,
  newMessages, peerChatCard, peerChatFeed, phaseFor, plain, transfersCard, transfersFeed, COVER_BASE64, COVER_SIDE,
  FIT, MAX_ROOMS
} from '../src/stat-display/screens.js'
import { activeUploads, countUpload, privateWindowHandlers, watchUploads } from '../src/protocols/hyper-uploads.js'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

// The Peer Stat Display: what it shows on a monitor or a USB board, the
// setting that says where and which screens, and what runs for it.
describe('Peer Stat Display', function () {
  const room = (name, unread, extra = {}) => ({
    roomKey: 'a'.repeat(64),
    name,
    unreadCount: unread,
    unreadMentions: 0,
    lastMessage: { senderName: 'Sam', message: 'see you at 6', timestamp: 1000 + unread },
    ...extra
  })

  // Every screen fits the board: plain ASCII, within its room.
  function fitsBoard (screen) {
    const ascii = (s) => /^[\x20-\x7e]*$/.test(s)
    if (screen.screen === 'card') {
      expect(screen.title.length).to.be.at.most(FIT.title)
      expect(screen.big.length).to.be.at.most(FIT.big)
      expect(screen.lines.length).to.be.at.most(4)
      for (const line of screen.lines) {
        expect(line.length).to.be.at.most(screen.bars ? FIT.barLine : FIT.line)
        expect(ascii(line)).to.equal(true)
      }
    }
    for (const value of Object.values(screen)) {
      if (typeof value === 'string') expect(ascii(value), value).to.equal(true)
    }
  }

  describe('the setting', function () {
    it('is off, with no display picked, every screen and no message text, until changed', function () {
      expect(validateStatDisplay(STAT_DISPLAY_DEFAULTS)).to.equal(true)
      expect(STAT_DISPLAY_DEFAULTS).to.include({ enabled: false, target: '', screens: 'all', previews: false })
      expect(chosenScreens(STAT_DISPLAY_DEFAULTS)).to.deep.equal(STAT_SCREENS)
    })

    it('takes a board by its id or port, a monitor, the screen sets and a custom list', function () {
      const ok = (changes) => validateStatDisplay({ ...STAT_DISPLAY_DEFAULTS, ...changes })
      expect(ok({ target: 'board:40:4C:CA:12:34:56' })).to.equal(true)
      expect(ok({ target: 'board:/dev/cu.usbmodem1101' })).to.equal(true)
      expect(ok({ target: 'board:COM5' })).to.equal(true)
      expect(ok({ target: 'screen:69733248' })).to.equal(true)
      for (const screens of ['all', 'birds', 'messages', 'ai', 'music', 'transfers', 'clock', 'custom']) expect(ok({ screens })).to.equal(true)
      expect(ok({ screens: 'custom', custom: ['music', 'clock'] })).to.equal(true)
    })

    it('turns away anything else', function () {
      const ok = (changes) => validateStatDisplay({ ...STAT_DISPLAY_DEFAULTS, ...changes })
      expect(ok({ target: 'board' })).to.equal(false)
      expect(ok({ target: 'board:a port' })).to.equal(false)
      expect(ok({ target: `board:${'a'.repeat(101)}` })).to.equal(false)
      expect(ok({ target: 'http://example.com' })).to.equal(false)
      expect(ok({ target: 'screen:abc' })).to.equal(false)
      expect(ok({ screens: 'everything' })).to.equal(false)
      expect(ok({ screens: 'toString' })).to.equal(false)
      expect(ok({ custom: [] })).to.equal(false)
      expect(ok({ custom: ['clock', 'clock'] })).to.equal(false)
      expect(ok({ custom: ['camera'] })).to.equal(false)
      expect(ok({ enabled: 'yes' })).to.equal(false)
      expect(ok({ extra: true })).to.equal(false)
      expect(validateStatDisplay(null)).to.equal(false)
      expect(validateStatDisplay([])).to.equal(false)
    })

    it('mends a saved setting that is broken or from before, with the display to pick again', function () {
      expect(mergeStatDisplay(undefined)).to.deep.equal({ ...STAT_DISPLAY_DEFAULTS, custom: [...STAT_SCREENS] })
      const mended = mergeStatDisplay({ enabled: true, target: 'board', screens: 'x', custom: ['clock', 'bad'], previews: 1 })
      expect(mended).to.deep.equal({ enabled: true, target: '', screens: 'all', custom: [...STAT_SCREENS], previews: false })
      expect(validateStatDisplay(mended)).to.equal(true)
    })

    it('picks the screens of each set, always in the same order', function () {
      const pick = (screens, custom) => chosenScreens({ ...STAT_DISPLAY_DEFAULTS, screens, custom: custom || STAT_SCREENS })
      expect(pick('clock')).to.deep.equal(['clock'])
      expect(pick('birds')).to.deep.equal(['birds'])
      expect(pick('messages')).to.deep.equal(['peerchat'])
      expect(pick('ai')).to.deep.equal(['ai'])
      expect(pick('music')).to.deep.equal(['music'])
      expect(pick('transfers')).to.deep.equal(['transfers'])
      expect(pick('custom', ['music', 'birds'])).to.deep.equal(['birds', 'music'])
    })

    it('has no AI mesh screen while AI is off, whatever was chosen', function () {
      const off = { ai: false }
      expect(chosenScreens(STAT_DISPLAY_DEFAULTS, off)).to.deep.equal(['birds', 'peerchat', 'music', 'transfers', 'clock'])
      expect(chosenScreens({ ...STAT_DISPLAY_DEFAULTS, screens: 'ai' }, off)).to.deep.equal([])
      expect(chosenScreens({ ...STAT_DISPLAY_DEFAULTS, screens: 'custom', custom: ['ai', 'music'] }, off)).to.deep.equal(['music'])
      // Nothing left to show: the time.
      expect(buildScreens({ chosen: [] }).map((s) => s.screen)).to.deep.equal(['clock'])
    })
  })

  describe('PeerChat', function () {
    it('counts unread messages like the home bar, a muted room only by mentions', async function () {
      const rooms = [
        room('Family', 3),
        room('Loud', 40, { isMuted: true, unreadMentions: 1 }),
        room('Quiet', 0),
        room('Old', 9, { movedTo: 'b'.repeat(64) })
      ]
      const feed = peerChatFeed(rooms)
      expect(feed.unread).to.equal(4)
      expect(feed.rooms.map((r) => r.name)).to.have.members(['Family', 'Loud'])
      // The same count as the home bar's badge.
      const { peerChatUnreadTotal } = await esmock('../src/p2p-app-badges.js', {}, { electron: { ipcMain: { handle () {}, on () {} }, BrowserWindow: {} } })
      expect(feed.unread).to.equal(peerChatUnreadTotal(rooms))
    })

    it('lists rooms waiting, newest first, no more than it can show', function () {
      const rooms = Array.from({ length: MAX_ROOMS + 3 }, (_, i) => room(`Room ${i}`, i + 1))
      const feed = peerChatFeed(rooms)
      expect(feed.rooms).to.have.length(MAX_ROOMS)
      expect(feed.rooms[0].name).to.equal(`Room ${MAX_ROOMS + 2}`)
    })

    it('gives who wrote but never what, unless message text is on', function () {
      const [off] = peerChatFeed([room('Family', 1)]).rooms
      expect(off.from).to.equal('Sam')
      expect(off).to.not.have.property('text')
      const [on] = peerChatFeed([room('Family', 1)], { previews: true }).rooms
      expect(on.text).to.equal('see you at 6')
    })

    it('never passes on keys or other room details', function () {
      const [entry] = peerChatFeed([room('Family', 1, { members: { x: 1 }, link: 'secret' })], { previews: true }).rooms
      expect(Object.keys(entry).sort()).to.deep.equal(['at', 'dm', 'from', 'mentions', 'name', 'text', 'unread'])
      expect(JSON.stringify(entry)).to.not.include('a'.repeat(64))
    })

    it('takes anything for rooms without throwing', function () {
      for (const rooms of [null, undefined, 'x', [null, 1, 'a', {}]]) expect(peerChatFeed(rooms).unread).to.equal(0)
    })

    it('cuts a long message before looking at it', function () {
      const [entry] = peerChatFeed([room('Family', 1, { lastMessage: { senderName: 'Sam', message: 'x'.repeat(1e6), timestamp: 1 } })], { previews: true }).rooms
      expect(entry.text.length).to.be.at.most(80)
    })

    it('shows a new message with who sent it, and its text only when on', function () {
      const before = peerChatFeed([room('Family', 1)], { previews: true })
      const after = peerChatFeed([room('Family', 2, { lastMessage: { senderName: 'Sam', message: 'Dinner at 7? Bring the board, I want to see the birds fly across it.', timestamp: 5 } })], { previews: true })
      const fresh = newMessages(before, after)
      expect(fresh).to.have.length(1)
      const card = messageCard(fresh[0])
      expect(card.big).to.equal('Sam')
      expect(card.lines[0]).to.equal('in Family')
      expect(card.lines.join(' ')).to.include('Dinner at 7?')
      fitsBoard(card)
      const quiet = messageCard(peerChatFeed([room('Family', 2)]).rooms[0])
      expect(quiet.lines).to.deep.equal(['in Family'])
      expect(newMessages(before, before)).to.deep.equal([])
      expect(newMessages(null, after)).to.deep.equal([])
    })

    it('says All read with nothing waiting', function () {
      expect(peerChatCard({ unread: 0, rooms: [] }).big).to.equal('All read')
    })
  })

  describe('AI mesh', function () {
    const status = {
      running: true,
      device: 'MacBook Air',
      models: [
        { id: 'q27', name: 'Qwen3.8-27B', local: true, peers: [{ id: 'p1', scope: 'private' }] },
        { id: 'q4', name: 'Qwen3.5-4B', local: false, peers: [{ id: 'p1', scope: 'private' }, { id: 'p2', scope: 'private' }] },
        { id: 'big', name: 'Stranger 70B', local: false, peers: [{ id: 'x9', scope: 'public' }] }
      ],
      peers: [
        { id: 'p1', scope: 'private', name: 'Mac mini', fresh: true, lan: true, models: ['q27', 'q4'], roles: { delegate: true } },
        { id: 'p2', scope: 'private', name: 'Pixel', fresh: false, models: ['q4'], roles: {} },
        { id: 'x9', scope: 'public', name: 'A stranger', fresh: true, models: ['big'], roles: { delegate: true } }
      ],
      pipelines: [{ model: 'Qwen3.8-27B', stages: [{}, {}], active: 1 }]
    }

    it('is off, and never started, when the mesh is not running', function () {
      expect(aiFeed(null)).to.deep.equal({ on: false })
      expect(aiFeed({ running: false })).to.deep.equal({ on: false })
      expect(buildScreens({ chosen: ['ai'], ai: aiFeed(null) })[0]).to.include({ big: 'Off' })
    })

    it('shows this computer and the person\'s own devices and models, never strangers\'', function () {
      const feed = aiFeed(status)
      expect(feed.devices.map((d) => d.name)).to.deep.equal(['MacBook Air', 'Mac mini', 'Pixel'])
      expect(feed.online).to.equal(2)
      expect(feed.modelCount).to.equal(2)
      expect(JSON.stringify(feed)).to.not.match(/stranger/i)
    })

    it('names the split, the devices and the models on its screen', function () {
      const screen = buildScreens({ chosen: ['ai'], ai: aiFeed(status) })[0]
      expect(screen.big).to.equal('2 devices')
      expect(screen.lines).to.deep.equal(['Split: Qwen3.8-27B x2', 'MacBook Air here', 'Mac mini lending', 'Pixel away'])
      expect(screen.title).to.equal('AI mesh, 2 models')
      fitsBoard(screen)
    })
  })

  describe('music', function () {
    const cover = Buffer.alloc(COVER_SIDE * COVER_SIDE * 4, 0x80).toString('base64')

    it('takes the song from the page, cleaned', function () {
      const song = musicFeed({ title: 'Blue\u202e Bird', artist: 'Nina', playing: true, pos: 12.4, dur: 200, cover })
      expect(song).to.deep.equal({ title: 'Blue Bird', artist: 'Nina', playing: true, pos: 12.4, dur: 200, cover })
      expect(musicFeed({ title: '' })).to.equal(null)
      expect(musicFeed(null)).to.equal(null)
      expect(musicFeed({ title: 'x', pos: -1, dur: Infinity }).dur).to.equal(0)
    })

    it('takes a cover only as the square of raw pixels it should be', function () {
      expect(COVER_BASE64).to.equal(49152)
      expect(coverData(cover)).to.equal(cover)
      expect(coverData(cover.slice(1))).to.equal('')
      expect(coverData(cover + 'AAAA')).to.equal('')
      expect(coverData('<' + cover.slice(1))).to.equal('')
      expect(coverData('iVBORw0KGgo' + 'A'.repeat(40))).to.equal('')
      expect(coverData(42)).to.equal('')
    })

    it('names the cover on its screen, not the picture', function () {
      const screen = musicScreen(musicFeed({ title: 'A very long song title that goes on', artist: 'Someone with a long name', playing: true, pos: 3, dur: 60, cover }))
      expect(screen.cover).to.equal(coverId(cover))
      expect(JSON.stringify(screen)).to.not.include(cover)
      expect(screen.title.length).to.be.at.most(FIT.musicLine * 2)
      expect(screen.artist.length).to.be.at.most(FIT.musicLine * 2)
      fitsBoard(screen)
    })

    it('turns a cover into the board\'s pixels, eight rows a line', function () {
      const rgba = Buffer.alloc(COVER_SIDE * COVER_SIDE * 4)
      // The first pixel pure red.
      rgba[0] = 255
      rgba[3] = 255
      const lines = coverLines('c1', rgba)
      expect(lines).to.have.length(12)
      expect(lines.map((l) => l.y)).to.deep.equal([0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88])
      const first = Buffer.from(lines[0].px, 'base64')
      expect(first).to.have.length(8 * COVER_SIDE * 2)
      expect([first[0], first[1]]).to.deep.equal([0xf8, 0x00])
      expect(coverLines('c1', Buffer.alloc(10))).to.deep.equal([])
    })

    it('shows only while something plays, unless it is all that was chosen', function () {
      expect(buildScreens({ chosen: ['clock', 'music'] }).map((s) => s.screen)).to.deep.equal(['clock'])
      expect(buildScreens({ chosen: ['music'] })[0]).to.include({ screen: 'music', title: 'Nothing playing' })
    })

    it('fetches a cover the page could not read only over https, hyper or ipfs, never from this computer or the local network', async function () {
      // The picture the page names, as the tab's script returns it.
      let art = ''
      const asked = []
      const tab = {
        id: 1,
        isDestroyed: () => false,
        getType: () => 'webview',
        isCurrentlyAudible: () => true,
        getURL: () => 'https://music.example.com/',
        executeJavaScriptInIsolatedWorld: async () => ({ title: 'Song', playing: true, art }),
        session: {
          isPersistent: () => true,
          fetch: async (url, options) => {
            asked.push({ url, options })
            return { ok: false }
          }
        }
      }
      const music = await esmock.strict('../src/stat-display/music.js', {
        electron: { webContents: { getAllWebContents: () => [tab] } }
      })
      const settled = () => new Promise((resolve) => setImmediate(resolve))
      for (art of [
        'http://example.com/cover.jpg',
        'https://localhost/c.jpg', 'https://LOCALHOST./c.jpg', 'https://app.localhost/c.jpg', 'https://printer.local/c.jpg',
        'https://router.lan/c.jpg', 'https://nas.home.arpa/c.jpg', 'https://box.internal/c.jpg',
        'https://127.0.0.1/c.jpg', 'https://0x7f.1/c.jpg', 'https://2130706433/c.jpg', 'https://0.0.0.0:8080/c.jpg',
        'https://10.1.2.3/c.jpg', 'https://172.16.0.1/c.jpg', 'https://172.31.255.255/c.jpg', 'https://192.168.1.1/c.jpg',
        'https://169.254.169.254/c.jpg', 'https://100.64.0.1/c.jpg',
        'https://[::1]/c.jpg', 'https://[::]/c.jpg', 'https://[fe80::1]/c.jpg', 'https://[fd12:3456::1]/c.jpg', 'https://[fec0::1]/c.jpg',
        'https://[::ffff:127.0.0.1]/c.jpg', 'https://[::ffff:192.168.1.1]/c.jpg', 'https://[::ffff:a9fe:a9fe]/c.jpg',
        'https://[::10.0.0.1]/c.jpg', 'https://[64:ff9b::192.168.0.1]/c.jpg',
        'hyper://localhost/c.jpg', 'hyper://0x7f.1/c.jpg', 'hyper://192.168.1.1/c.jpg', 'hyper://[::1]/c.jpg', 'hyper:///c.jpg',
        'ipfs://localhost/c.jpg', 'file:///etc/passwd', 'data:image/png;base64,AAAA', 'ftp://example.com/c.jpg'
      ]) {
        await music.nowPlaying()
        await settled()
      }
      expect(asked).to.deep.equal([])
      // Sites on the internet, a Hyperdrive and IPFS: fetched without
      // cookies, and through no redirect, which could lead back here.
      const fine = [
        'https://cdn.example.com/c.jpg', 'https://172.32.0.1/c.jpg', 'https://100.128.0.1/c.jpg', 'https://[2001:db8::1]/c.jpg',
        `hyper://${'a'.repeat(64)}/c.jpg`, 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/c.jpg'
      ]
      for (art of fine) {
        await music.nowPlaying()
        await settled()
      }
      expect(asked.map((a) => a.url)).to.deep.equal(fine)
      for (const { options } of asked) expect(options).to.include({ credentials: 'omit', redirect: 'error' })
    })
  })

  describe('transfers', function () {
    afterEach(function () {
      watchUploads(false)
    })

    it('lists downloads, torrents and Hyperdrive uploads, with how far each is', function () {
      const feed = transfersFeed({
        downloads: [{ name: 'report.pdf', received: 50, total: 200 }, { name: 'paused.zip', received: 1, total: 2, paused: true }],
        torrents: [{ name: 'Big Buck Bunny', progress: 0.25, downloaded: 1e8 }, { name: 'done', progress: 1, done: true }],
        uploads: [{ name: 'photo.jpg', bytes: 120e6 }]
      })
      expect(feed.count).to.equal(3)
      expect(feed.items.map((i) => [i.kind, i.progress])).to.deep.equal([['download', 0.25], ['torrent', 0.25], ['upload', null]])
      const card = transfersCard(feed)
      expect(card.big).to.equal('3 going')
      expect(card.bars).to.deep.equal([0.25, 0.25, -1])
      expect(card.lines[2]).to.match(/120 MB$/)
      fitsBoard(card)
    })

    it('shows only while something moves, unless it is all that was chosen', function () {
      expect(buildScreens({ chosen: ['transfers', 'clock'], transfers: transfersFeed() }).map((s) => s.screen)).to.deep.equal(['clock'])
      expect(buildScreens({ chosen: ['transfers'], transfers: transfersFeed() })[0].big).to.equal('Nothing moving')
    })

    it('counts a Hyperdrive upload as it goes while the display shows, and forgets it when done', async function () {
      watchUploads(true)
      const body = Readable.from([Buffer.alloc(1000), Buffer.alloc(500)])
      const counted = countUpload(body, 'hyper://abc/photos/My%20Photo.jpg')
      const seen = []
      for await (const chunk of counted) {
        seen.push(chunk.length)
        if (seen.length === 1) {
          const [upload] = activeUploads()
          expect(upload.name).to.equal('My Photo.jpg')
          expect(upload.bytes).to.be.at.least(1000)
        }
      }
      expect(seen).to.deep.equal([1000, 500])
      expect(activeUploads()).to.deep.equal([])
      // Anything but a stream, and a request that is not a PUT, as it is.
      expect(countUpload('text', 'hyper://abc/x')).to.equal('text')
      expect(countUpload(body, null)).to.equal(body)
    })

    it('leaves an upload untouched while the display is off', function () {
      const body = Readable.from([Buffer.alloc(10)])
      expect(countUpload(body, 'hyper://abc/a.txt')).to.equal(body)
    })

    it('never names an upload from a private window', async function () {
      watchUploads(true)
      // As hyper-handler.js counts a PUT, with the request it was given.
      const upload = (request) => countUpload(Readable.from([Buffer.alloc(1000), Buffer.alloc(500)]), request.url, request)
      const handlers = privateWindowHandlers({ hyperProtocolHandler: upload, fileProtocolHandler: (request) => request.url })
      const seen = []
      for await (const chunk of handlers.hyperProtocolHandler(new Request('hyper://abc/Secret%20Plans.pdf', { method: 'PUT' }))) {
        seen.push(chunk.length)
        expect(activeUploads()).to.deep.equal([])
      }
      expect(seen).to.deep.equal([1000, 500])
      // Each of its handlers marks the request, and answers as before.
      expect(handlers.fileProtocolHandler(new Request('file:///tmp/a.txt'))).to.equal('file:///tmp/a.txt')
      // The same upload from any other window is named.
      for await (const chunk of upload(new Request('hyper://abc/Shown.txt', { method: 'PUT' }))) {
        expect(chunk.length).to.be.oneOf([1000, 500])
        expect(activeUploads().map((u) => u.name)).to.deep.equal(['Shown.txt'])
      }
      // The private window's session, and only it, gets such handlers, and
      // the Hyperdrive handler counts with the request it was given.
      const main = await readFile(path.join(SRC, 'main.js'), 'utf8')
      expect(main).to.include('registerProtocolHandlers(incognito.protocol, privateWindowHandlers(await protocolHandlers))')
      expect(main.match(/privateWindowHandlers\(/g)).to.have.length(1)
      const hyper = await readFile(path.join(SRC, 'protocols', 'hyper-handler.js'), 'utf8')
      expect(hyper).to.include("countUpload(getChunkedBody(req), upperMethod === 'PUT' ? url : null, req)")
    })
  })

  describe('the board link', function () {
    class FakePort extends EventEmitter {
      constructor (options) {
        super()
        this.options = options
        this.isOpen = false
        this.writableLength = 0
        this.written = []
        FakePort.last = this
      }

      open (done) {
        this.isOpen = true
        done(null)
      }

      write (text, done) {
        this.written.push(text)
        done(null)
      }

      close (done) {
        this.isOpen = false
        this.emit('close')
        done?.()
      }
    }

    // No real serial port is ever listed or opened here.
    const loadBoard = () => esmock.strict('../src/stat-display/board.js', {
      '@serialport/bindings-cpp': { autoDetect: () => ({ list: async () => [] }) },
      '@serialport/stream': { SerialPortStream: FakePort }
    })

    it('finds boards by Espressif\'s USB id alone, each by its serial number', async function () {
      const { findBoards, isBoardPort } = await loadBoard()
      expect(isBoardPort({ vendorId: '303a' })).to.equal(true)
      expect(isBoardPort({ vendorId: '0x303A' })).to.equal(true)
      expect(isBoardPort({ vendorId: '291a' })).to.equal(false)
      expect(isBoardPort({})).to.equal(false)
      const binding = {
        list: async () => [
          { path: '/dev/tty.usbmodem1101', vendorId: '303a', serialNumber: '40:4C:CA:12:34:56' },
          { path: '/dev/cu.usbmodem1101', vendorId: '303a', serialNumber: '40:4C:CA:12:34:56' },
          { path: '/dev/cu.usbmodem2201', vendorId: '303A' },
          { path: 'COM7', vendorId: '303a', serialNumber: 'a serial with spaces' },
          { path: '/dev/tty.usbmodemSN234567892', vendorId: '291a', serialNumber: 'SN234567892' },
          { path: '/dev/tty.Bluetooth-Incoming-Port' }
        ]
      }
      expect(await findBoards({ binding })).to.deep.equal([
        { id: '40:4C:CA:12:34:56', path: '/dev/cu.usbmodem1101' },
        { id: '/dev/cu.usbmodem2201', path: '/dev/cu.usbmodem2201' },
        { id: 'COM7', path: 'COM7' }
      ])
      // Each id is one a saved setting takes.
      for (const { id } of await findBoards({ binding })) expect(validateStatDisplay({ ...STAT_DISPLAY_DEFAULTS, target: `board:${id}` })).to.equal(true)
    })

    it('reads the board\'s JSON lines, and drops a line too long to be one', async function () {
      const { openBoard } = await loadBoard()
      const events = []
      await openBoard('/dev/cu.usbmodem1101', { onEvent: (event) => events.push(event), binding: {} })
      const port = FakePort.last
      port.emit('data', Buffer.from('ESP-ROM:esp32c6\n{"ev":"hello","fw":4}\n{"ev":"but'))
      port.emit('data', Buffer.from('ton"}\n'))
      expect(events).to.deep.equal([{ ev: 'hello', fw: 4 }, { ev: 'button' }])
      port.emit('data', Buffer.from('x'.repeat(9000)))
      port.emit('data', Buffer.from('{"ev":"button"}\n'))
      expect(events).to.have.length(3)
    })

    it('sends a line the board has room for, and drops the rest instead of queueing it', async function () {
      const { openBoard, MAX_SEND } = await loadBoard()
      const board = await openBoard('/dev/cu.usbmodem1101', { binding: {} })
      const port = FakePort.last
      expect(await board.write({ cmd: 'hello' })).to.equal(true)
      expect(port.written).to.deep.equal(['{"cmd":"hello"}\n'])
      expect(await board.write({ px: 'A'.repeat(MAX_SEND) })).to.equal(false)
      port.writableLength = 70 * 1024
      expect(await board.write({ led: 'off' })).to.equal(false)
      expect(port.written).to.have.length(1)
      // Every part of a cover fits.
      for (const line of coverLines('c1', Buffer.alloc(COVER_SIDE * COVER_SIDE * 4))) {
        expect(Buffer.byteLength(JSON.stringify(line))).to.be.at.most(MAX_SEND)
      }
    })

    it('counts a write still waiting when the port closes as not sent', async function () {
      const { openBoard } = await loadBoard()
      let closes = 0
      const board = await openBoard('/dev/cu.usbmodem1101', { binding: {}, onClose: () => { closes++ } })
      const port = FakePort.last
      // A board that stopped reading: the write never comes back.
      port.write = (text) => { port.written.push(text) }
      const waiting = board.write({ led: 'blue' })
      port.isOpen = false
      port.emit('close')
      expect(await waiting).to.equal(false)
      expect(closes).to.equal(1)
      expect(await board.write({ led: 'off' })).to.equal(false)
    })

    it('closes the link when a line has not gone out in 5 seconds', async function () {
      const { openBoard } = await loadBoard()
      const why = []
      const board = await openBoard('/dev/cu.usbmodem1101', { binding: {}, onClose: (text) => why.push(text) })
      const port = FakePort.last
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        // A line that goes out lets its timer go.
        expect(await board.write({ led: 'blue' })).to.equal(true)
        expect(clock.countTimers()).to.equal(0)
        // One the serial module never calls back.
        port.write = (text) => { port.written.push(text) }
        const waiting = board.write({ led: 'off' })
        clock.tick(4999)
        expect(port.isOpen).to.equal(true)
        clock.tick(1)
        expect(await waiting).to.equal(false)
        expect(port.isOpen).to.equal(false)
        expect(why).to.deep.equal(['a line did not go out in 5 seconds'])
      } finally {
        clock.restore()
      }
    })

    it('is loaded only by the display, and only once a board is wanted', async function () {
      const files = []
      for (const entry of await readdir(SRC, { recursive: true, withFileTypes: true })) {
        const at = path.join(entry.parentPath, entry.name)
        if (entry.isFile() && /\.(c|m)?js$/.test(entry.name) && !at.includes(`${path.sep}p2p${path.sep}`) && !at.includes('node_modules')) files.push(at)
      }
      for (const file of files) {
        if ((await readFile(file, 'utf8')).includes('@serialport/')) expect(path.relative(SRC, file)).to.equal(path.join('stat-display', 'board.js'))
      }
      const index = await readFile(path.join(SRC, 'stat-display', 'index.js'), 'utf8')
      expect(index).to.include("import('./board.js')")
      expect(index).to.not.match(/from '\.\/board\.js'/)
    })
  })

  describe('in the main process', function () {
    const BOARD_A = { id: '40:4C:CA:00:00:0A', path: '/dev/cu.usbmodemA' }
    const BOARD_B = { id: '40:4C:CA:00:00:0B', path: '/dev/cu.usbmodemB' }
    const MONITOR = { id: 7, label: 'Studio Display', internal: false, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 }, size: { width: 1920, height: 1080 } }
    const SIDE = { id: 8, label: 'Side Display', internal: false, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 }, size: { width: 1280, height: 720 } }
    let clock = null
    let platform = null
    let loaded = null

    afterEach(function () {
      clock?.restore()
      clock = null
      if (loaded) esmock.purge(loaded)
      loaded = null
      if (platform) Object.defineProperty(process, 'platform', platform)
      platform = null
    })

    async function until (check, what) {
      for (let i = 0; i < 2000; i++) {
        if (check()) return
        await new Promise((resolve) => setImmediate(resolve))
      }
      throw new Error(`waited for ${what}`)
    }

    async function settle () {
      for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve))
    }

    const frames = (t) => t.board.writes.filter((w) => w.screen)

    async function loadDisplay ({ setting = {}, ai = true, boards = [], displays = [], meshStatus = null, brokenSerial = false } = {}) {
      const state = { ai, boards, displays, pointer: { x: 0, y: 0 } }
      const ipc = { on: new Map(), handle: new Map() }
      const app = new EventEmitter()
      const inside = ({ x, y }, b) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
      const screen = Object.assign(new EventEmitter(), {
        getAllDisplays: () => state.displays,
        getDisplayMatching: (rect) => state.displays.find((d) => inside(rect, d.bounds)) || state.displays[0],
        getCursorScreenPoint: () => state.pointer
      })
      const sessions = []
      const session = {
        fromPartition (name) {
          const ses = {
            name,
            webRequest: { onBeforeRequest (fn) { ses.filter = fn } },
            setPermissionRequestHandler (fn) { ses.ask = fn },
            setPermissionCheckHandler (fn) { ses.check = fn },
            setDevicePermissionHandler (fn) { ses.device = fn }
          }
          sessions.push(ses)
          return ses
        }
      }
      const windows = []
      let nextId = 1
      // A browser window unless it says show: false, as the display's do.
      class FakeWindow extends EventEmitter {
        constructor (options = {}) {
          super()
          this.options = options
          this.destroyed = false
          this.minimized = false
          this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 800, height: options.height ?? 600 }
          const wc = Object.assign(new EventEmitter(), { id: nextId++, sent: [], destroyed: false })
          wc.isDestroyed = () => wc.destroyed
          wc.send = (channel, value) => wc.sent.push([channel, value])
          wc.setWindowOpenHandler = (fn) => { wc.openHandler = fn }
          this.webContents = wc
          windows.push(this)
          app.emit('browser-window-created', {}, this)
        }

        static getAllWindows () { return windows.filter((w) => !w.destroyed) }
        static fromWebContents (wc) { return windows.find((w) => w.webContents === wc) || null }
        isDestroyed () { return this.destroyed }
        isVisible () { return !this.destroyed && (this.options.show !== false || this.shown === true || this.shownInactive === true) }
        isMinimized () { return this.minimized }
        loadFile (file, options) { this.file = file; this.loadOptions = options; return Promise.resolve() }
        show () { this.shown = true }
        showInactive () { this.shownInactive = true }
        setFullScreen (on) { this.fullScreen = on }
        getBounds () { return { ...this.bounds } }
        // The frame's title bar is outside the page's size.
        getSize () { return [this.bounds.width, this.bounds.height + (this.options.frame ? 28 : 0)] }
        setPosition (x, y) { Object.assign(this.bounds, { x, y }) }
        destroy () {
          if (this.destroyed) return
          this.destroyed = true
          this.webContents.destroyed = true
          this.webContents.emit('destroyed')
          this.emit('closed')
        }
      }
      const t = { state, ipc, app, screen, sessions, windows, FakeWindow }
      t.manager = {
        settings: { clockFormat: '12h', statDisplay: { ...STAT_DISPLAY_DEFAULTS, ...setting } },
        aiListeners: new Set(),
        onAiChange (fn) {
          t.manager.aiListeners.add(fn)
          return () => t.manager.aiListeners.delete(fn)
        },
        saveSettings: sinon.stub().resolves(),
        // As settings-manager.js does: the change goes to the display.
        applySettingChange: sinon.spy((key) => { if (key === 'statDisplay') t.display.applyStatDisplaySettings() })
      }
      t.board = { writes: [] }
      t.link = {
        findBoards: sinon.spy(async () => state.boards),
        openBoard: sinon.spy(async (portPath, { onEvent, onClose }) => {
          Object.assign(t.board, { path: portPath, onEvent, onClose })
          t.board.write = sinon.spy(async (value) => { t.board.writes.push(value); return true })
          t.board.close = sinon.spy(async () => {})
          return t.board
        })
      }
      t.mesh = { aiMeshStatusIfRunning: sinon.spy(async () => meshStatus) }
      t.uploads = { activeUploads: () => [], watchUploads: sinon.spy() }
      const mocks = {
        electron: {
          app,
          BrowserWindow: FakeWindow,
          ipcMain: { on: (channel, fn) => ipc.on.set(channel, fn), handle: (channel, fn) => ipc.handle.set(channel, fn) },
          screen,
          session
        },
        '../src/settings-manager.js': { default: t.manager },
        '../src/logger.js': { createLogger: () => ({ info () {}, warn () {}, debug () {}, error () {} }) },
        '../src/ai-on.js': { aiIsOn: () => state.ai },
        '../src/protocols/hyper-handler.js': { getPeerChatRooms: async () => [] },
        '../src/protocols/bittorrent-handler.js': { activeTorrents: () => [] },
        '../src/protocols/hyper-uploads.js': t.uploads,
        '../src/llm/mesh.js': t.mesh,
        '../src/stat-display/music.js': { nowPlaying: async () => null, forgetMusic () {} }
      }
      // A serial module that cannot load, as on a computer it was not built for.
      if (!brokenSerial) mocks['../src/stat-display/board.js'] = t.link
      // Kept for the dynamic import of board.js, and let go after the test.
      t.display = await esmock.strict('../src/stat-display/index.js', mocks, brokenSerial ? { '@serialport/bindings-cpp': {}, '@serialport/stream': {} } : {}, { purge: false })
      loaded = t.display
      clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
      return t
    }

    for (const setting of [
      { enabled: false, target: `board:${BOARD_A.id}` },
      { enabled: false, target: 'screen:7' },
      { enabled: true, target: '' }
    ]) {
      it(`runs nothing while ${setting.enabled ? 'no display is picked' : 'off'}: no timer, window, listener or serial module`, async function () {
        const t = await loadDisplay({ setting, boards: [BOARD_A], displays: [MONITOR] })
        await t.display.applyStatDisplaySettings()
        await settle()
        expect(clock.countTimers()).to.equal(0)
        expect(t.link.findBoards.called).to.equal(false)
        expect(t.link.openBoard.called).to.equal(false)
        expect(t.windows).to.have.length(0)
        expect(t.screen.listenerCount('display-added')).to.equal(0)
        expect(t.app.listenerCount('browser-window-created')).to.equal(0)
        expect(t.manager.aiListeners.size).to.equal(0)
        expect(t.uploads.watchUploads.calledWith(true)).to.equal(false)
      })
    }

    it('opens only the board picked, never another serial device', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_B.id}`, screens: 'clock' }, boards: [BOARD_A, BOARD_B] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      expect(t.link.openBoard.callCount).to.equal(1)
      expect(t.link.openBoard.firstCall.args[0]).to.equal(BOARD_B.path)
      expect(t.board.writes.slice(0, 2)).to.deep.equal([{ cmd: 'hello' }, { bright: 200 }])
      expect(frames(t)[0].screen).to.equal('clock')
    })

    it('waits for the board picked, looking every few seconds, with nothing else running', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_B.id}` }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => t.link.findBoards.called, 'a look for boards')
      await settle()
      expect(t.link.openBoard.called).to.equal(false)
      expect(clock.countTimers()).to.equal(1)
      clock.tick(3000)
      await until(() => t.link.findBoards.callCount === 2, 'another look')
      expect(t.link.openBoard.called).to.equal(false)
      expect(t.mesh.aiMeshStatusIfRunning.called).to.equal(false)
      // Plugged in: it opens at the next look.
      t.state.boards = [BOARD_A, BOARD_B]
      clock.tick(3000)
      await until(() => t.link.openBoard.called, 'the board opened')
      expect(t.link.openBoard.firstCall.args[0]).to.equal(BOARD_B.path)
    })

    it('lets everything go when turned off: the board\'s light, timers and listeners', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'clock' }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      expect(t.uploads.watchUploads.lastCall.args).to.deep.equal([true])
      expect(t.manager.aiListeners.size).to.equal(1)
      t.manager.settings.statDisplay = { ...t.manager.settings.statDisplay, enabled: false }
      await t.display.applyStatDisplaySettings()
      expect(t.board.writes.at(-1)).to.deep.equal({ led: 'off' })
      expect(t.board.close.called).to.equal(true)
      expect(clock.countTimers()).to.equal(0)
      expect(t.manager.aiListeners.size).to.equal(0)
      expect(t.uploads.watchUploads.lastCall.args).to.deep.equal([false])
    })

    it('stops showing when the board\'s link closes, and opens it again at the next look', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'clock' }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      t.board.onClose('a line did not go out in 5 seconds')
      // Only the look for boards is left.
      expect(clock.countTimers()).to.equal(1)
      expect(t.uploads.watchUploads.lastCall.args).to.deep.equal([false])
      const before = t.board.writes.length
      clock.tick(3000)
      await until(() => t.link.openBoard.callCount === 2, 'the board opened again')
      await until(() => t.board.writes.slice(before).some((w) => w.screen), 'a screen again')
      expect(t.board.writes.slice(before, before + 2)).to.deep.equal([{ cmd: 'hello' }, { bright: 200 }])
    })

    it('turns off without waiting on a board that stopped reading', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'clock' }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      t.board.write = sinon.spy(() => new Promise(() => {}))
      t.board.close = sinon.spy(() => new Promise(() => {}))
      t.manager.settings.statDisplay = { ...t.manager.settings.statDisplay, enabled: false }
      const off = t.display.applyStatDisplaySettings()
      await settle()
      clock.tick(500)
      await until(() => t.board.close.called, 'the port closed')
      await settle()
      clock.tick(500)
      await off
      expect(t.board.write.lastCall.args).to.deep.equal([{ led: 'off' }])
      expect(clock.countTimers()).to.equal(0)
      // Settings still reach the display: on again, the board opens again.
      t.manager.settings.statDisplay = { ...t.manager.settings.statDisplay, enabled: true }
      await t.display.applyStatDisplaySettings()
      await until(() => t.link.openBoard.callCount === 2, 'the board opened again')
    })

    it('stops at quit the same way', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}` }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      await t.display.stopStatDisplay()
      expect(t.board.close.called).to.equal(true)
      expect(clock.countTimers()).to.equal(0)
    })

    it('with AI off shows no AI mesh screen and asks the AI mesh nothing', async function () {
      const t = await loadDisplay({ ai: false, setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'ai' }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      clock.tick(4000)
      await settle()
      expect(t.mesh.aiMeshStatusIfRunning.called).to.equal(false)
      expect(frames(t).every((f) => f.screen === 'clock')).to.equal(true)
      expect(JSON.stringify(t.board.writes)).to.not.include('AI mesh')
    })

    it('takes the AI mesh screen away the moment AI goes off', async function () {
      const meshStatus = { running: true, device: 'MacBook Air', models: [], peers: [] }
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'ai' }, boards: [BOARD_A], meshStatus })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).some((f) => f.screen === 'card' && f.title.startsWith('AI mesh')), 'the AI mesh screen')
      const asked = t.mesh.aiMeshStatusIfRunning.callCount
      const before = frames(t).length
      t.state.ai = false
      for (const fn of t.manager.aiListeners) fn(false)
      await settle()
      expect(frames(t).length).to.be.above(before)
      clock.tick(6000)
      await settle()
      expect(t.mesh.aiMeshStatusIfRunning.callCount).to.equal(asked)
      const after = frames(t).slice(before)
      expect(after.every((f) => f.screen === 'clock')).to.equal(true)
    })

    it('goes to the next screen once for a burst of presses, and sends everything again once for a burst of hellos', async function () {
      const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}`, screens: 'custom', custom: ['birds', 'clock'] }, boards: [BOARD_A] })
      await t.display.applyStatDisplaySettings()
      await until(() => frames(t).length > 0, 'a screen on the board')
      clock.tick(300)
      let sent = frames(t).length
      for (let i = 0; i < 10; i++) t.board.onEvent({ ev: 'button' })
      expect(frames(t).length).to.equal(sent + 1)
      clock.tick(1100)
      sent = frames(t).length
      for (let i = 0; i < 10; i++) t.board.onEvent({ ev: 'hello', fw: 4 })
      expect(frames(t).length).to.equal(sent + 1)
    })

    describe('on a monitor', function () {
      const pageUrl = pathToFileURL(path.join(SRC, 'pages', 'stat-display.html')).href
      const scriptUrl = pathToFileURL(path.join(SRC, 'pages', 'static', 'js', 'stat-display.js')).href

      async function onMonitor (options = {}) {
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:7', screens: 'clock' }, displays: [MONITOR], ...options })
        t.display.setupStatDisplayIpc()
        await t.display.applyStatDisplaySettings()
        t.win = t.windows.at(-1)
        return t
      }

      it('opens a sandboxed window of its own, in a session that reaches only its own two files', async function () {
        const t = await onMonitor()
        expect(t.windows).to.have.length(1)
        const { webPreferences } = t.win.options
        expect(webPreferences).to.include({ sandbox: true, contextIsolation: true, nodeIntegration: false })
        expect(webPreferences.preload).to.equal(path.join(SRC, 'pages', 'stat-display-preload.js'))
        expect(webPreferences.session).to.equal(t.sessions[0])
        expect(t.sessions[0].name).to.equal('peer-stat-display')
        const cancels = (url) => {
          let answer = null
          t.sessions[0].filter({ url }, (result) => { answer = result })
          return answer.cancel
        }
        expect(cancels(pageUrl)).to.equal(false)
        expect(cancels(scriptUrl)).to.equal(false)
        for (const url of ['https://example.com/', 'http://127.0.0.1:9/', 'file:///etc/passwd', pathToFileURL(path.join(SRC, 'main.js')).href, 'data:text/html,hi', 'hyper://abc/', 'devtools://devtools/']) {
          expect(cancels(url), url).to.equal(true)
        }
        let allowed = null
        t.sessions[0].ask(null, 'media', (ok) => { allowed = ok })
        expect(allowed).to.equal(false)
        expect(t.sessions[0].check()).to.equal(false)
        expect(t.sessions[0].device()).to.equal(false)
        const navigation = { preventDefault: sinon.spy() }
        t.win.webContents.emit('will-navigate', navigation, 'https://example.com/')
        expect(navigation.preventDefault.called).to.equal(true)
        expect(t.win.webContents.openHandler()).to.deep.equal({ action: 'deny' })
      })

      it('sends its page the screens, and hears only that page', async function () {
        const t = await onMonitor()
        await until(() => t.win.webContents.sent.some(([channel]) => channel === 'stat-display:frame'), 'a screen on the page')
        const event = t.ipc.on.get('stat-display:event')
        event({ sender: { id: 999 } }, 'close')
        event({ sender: t.win.webContents }, { ev: 'escape' })
        expect(t.manager.applySettingChange.called).to.equal(false)
        event({ sender: t.win.webContents }, 'close')
        expect(t.manager.applySettingChange.calledWith('statDisplay', sinon.match({ enabled: false }))).to.equal(true)
        await t.display.applyStatDisplaySettings()
        expect(t.win.destroyed).to.equal(true)
        expect(clock.countTimers()).to.equal(0)
      })

      it('turns off in Settings too when the person closes its window', async function () {
        const t = await onMonitor()
        t.win.destroy()
        expect(t.manager.applySettingChange.calledWith('statDisplay', sinon.match({ enabled: false }))).to.equal(true)
        expect(t.manager.settings.statDisplay.enabled).to.equal(false)
        await t.display.applyStatDisplaySettings()
        expect(clock.countTimers()).to.equal(0)
        expect(t.screen.listenerCount('display-removed')).to.equal(0)
      })

      it('waits for its monitor, and closes when the monitor goes', async function () {
        const t = await onMonitor({ displays: [] })
        expect(t.windows).to.have.length(0)
        expect(clock.countTimers()).to.equal(0)
        t.state.displays = [MONITOR]
        t.screen.emit('display-added')
        expect(t.windows).to.have.length(1)
        t.state.displays = []
        t.screen.emit('display-removed')
        expect(t.windows[0].destroyed).to.equal(true)
        expect(clock.countTimers()).to.equal(0)
        // Still on in Settings, for when it is back.
        expect(t.manager.applySettingChange.called).to.equal(false)
      })

      it('fills a monitor none of PeerSky\'s windows is on, full screen', async function () {
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:8', screens: 'clock' }, displays: [MONITOR, SIDE] })
        const browser = new t.FakeWindow({ x: 320, y: 140, width: 1280, height: 800 })
        await t.display.applyStatDisplaySettings()
        const win = t.windows.at(-1)
        expect(win).to.not.equal(browser)
        expect(win.options).to.include({ frame: false, useContentSize: false, ...SIDE.bounds })
        expect(win.loadOptions).to.deep.equal({})
        win.emit('ready-to-show')
        expect(win.shown).to.equal(true)
        expect(win.fullScreen).to.equal(true)
        expect(win.shownInactive).to.equal(undefined)
      })

      // A Mac with one screen: full screen there hid Settings, and Esc, the
      // only way back, turned the display off, so its screens could never be
      // picked.
      it('shows in a window on the monitor PeerSky is on, where Settings stays in reach', async function () {
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:7', screens: 'all' }, displays: [MONITOR, SIDE] })
        new t.FakeWindow({ x: 320, y: 140, width: 1280, height: 800 }) // eslint-disable-line no-new
        // Settings was just used on the right, low down: the window goes top left.
        t.state.pointer = { x: 1500, y: 700 }
        t.display.setupStatDisplayIpc()
        await t.display.applyStatDisplaySettings()
        const win = t.windows.at(-1)
        expect(win.options).to.include({ frame: true, useContentSize: true, width: 640, height: 344, show: false })
        expect(win.getBounds()).to.include({ x: MONITOR.workArea.x + 16, y: MONITOR.workArea.y + 16 })
        expect(win.loadOptions).to.deep.equal({ search: 'window' })
        win.emit('ready-to-show')
        expect(win.shownInactive).to.equal(true)
        expect(win.shown).to.equal(undefined)
        expect(win.fullScreen).to.equal(undefined)
        // The screens picked in Settings now reach it, and it stays on.
        const frames = () => win.webContents.sent.filter(([channel]) => channel === 'stat-display:frame').map(([, frame]) => frame)
        await until(() => frames().length > 0, 'a screen in the window')
        expect(frames().at(-1).screen).to.not.equal('clock')
        t.manager.settings.statDisplay = { ...t.manager.settings.statDisplay, screens: 'clock' }
        await t.display.applyStatDisplaySettings()
        await until(() => frames().at(-1).screen === 'clock', 'the clock in the window')
        expect(win.destroyed).to.equal(false)
        expect(t.windows.filter((w) => w.options.show === false)).to.have.length(1)
        expect(t.manager.applySettingChange.called).to.equal(false)
      })

      it('in a corner away from the pointer, once at the board\'s size on a small screen', async function () {
        const small = { ...SIDE, id: 9, bounds: { x: 0, y: 0, width: 1024, height: 600 }, workArea: { x: 0, y: 0, width: 1024, height: 600 } }
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:9', screens: 'clock' }, displays: [small] })
        new t.FakeWindow({ x: 10, y: 10, width: 900, height: 500 }) // eslint-disable-line no-new
        t.state.pointer = { x: 100, y: 100 }
        await t.display.applyStatDisplaySettings()
        const win = t.windows.at(-1)
        expect(win.options).to.include({ width: 320, height: 172 })
        // The title bar counts: the whole window stays on the screen.
        expect(win.getBounds()).to.include({ x: 1024 - 320 - 16, y: 600 - (172 + 28) - 16 })
      })

      it('on Windows and Linux, closes with the last browser window so PeerSky can quit', async function () {
        platform = Object.getOwnPropertyDescriptor(process, 'platform')
        Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:7', screens: 'clock' }, displays: [MONITOR] })
        const browser = new t.FakeWindow()
        await t.display.applyStatDisplaySettings()
        const win = t.windows.at(-1)
        expect(win).to.not.equal(browser)
        browser.destroy()
        expect(win.destroyed).to.equal(true)
        expect(t.manager.applySettingChange.called).to.equal(false)
        expect(t.app.listenerCount('browser-window-created')).to.equal(0)
      })
    })

    describe('listing displays for Settings', function () {
      const settingsPage = (t) => ({ senderFrame: { url: 'peersky://settings/general' }, sender: t.windows[0]?.webContents || null })

      it('answers Settings alone', async function () {
        const t = await loadDisplay({ setting: { enabled: true }, boards: [BOARD_A], displays: [MONITOR] })
        t.display.setupStatDisplayIpc()
        const list = t.ipc.handle.get('stat-display-targets')
        let error = null
        await list({ senderFrame: { url: 'https://example.com/' }, sender: {} }).catch((e) => { error = e })
        expect(error?.message).to.equal('Forbidden')
        expect(t.link.findBoards.called).to.equal(false)
        const { targets, target, note } = await list(settingsPage(t))
        expect(targets.map((x) => x.value)).to.deep.equal([`board:${BOARD_A.id}`, 'screen:7'])
        expect(targets[0].label).to.equal('USB board (cu.usbmodemA)')
        expect(targets[1].label).to.equal('Studio Display (1920 x 1080)')
        expect(target).to.equal('')
        expect(note).to.equal('')
      })

      it('marks the monitor PeerSky is on, where the display shows in a window', async function () {
        const t = await loadDisplay({ setting: { enabled: true, target: 'screen:8', screens: 'clock' }, displays: [MONITOR, SIDE] })
        new t.FakeWindow({ x: 320, y: 140, width: 1280, height: 800 }) // eslint-disable-line no-new
        // Neither a window made small nor one not shown is where PeerSky is,
        // nor the display's own, full screen on the other monitor.
        new t.FakeWindow({ x: 2000, y: 100 }).minimized = true
        new t.FakeWindow({ x: 2100, y: 100, show: false }) // eslint-disable-line no-new
        t.display.setupStatDisplayIpc()
        await t.display.applyStatDisplaySettings()
        t.windows.at(-1).emit('ready-to-show')
        expect(t.windows.at(-1).fullScreen).to.equal(true)
        const { targets } = await t.ipc.handle.get('stat-display-targets')(settingsPage(t))
        expect(targets.map((x) => [x.label, x.inWindow])).to.deep.equal([
          ['Studio Display (1920 x 1080), where PeerSky is', true],
          ['Side Display (1280 x 720)', false]
        ])
      })

      it('lists no boards while the display is off, and keeps the serial module unloaded', async function () {
        const t = await loadDisplay({ setting: { enabled: false }, boards: [BOARD_A], displays: [MONITOR] })
        t.display.setupStatDisplayIpc()
        const { targets } = await t.ipc.handle.get('stat-display-targets')(settingsPage(t))
        expect(targets.map((x) => x.value)).to.deep.equal(['screen:7'])
        expect(t.link.findBoards.called).to.equal(false)
      })

      it('says so in Settings where the serial module cannot load, and runs on without it', async function () {
        const t = await loadDisplay({ setting: { enabled: true, target: `board:${BOARD_A.id}` }, displays: [MONITOR], brokenSerial: true })
        t.display.setupStatDisplayIpc()
        await t.display.applyStatDisplaySettings()
        const { targets, note } = await t.ipc.handle.get('stat-display-targets')(settingsPage(t))
        expect(note).to.equal('USB boards cannot be used on this computer.')
        expect(targets.map((x) => [x.value, x.connected])).to.deep.equal([['screen:7', true], [`board:${BOARD_A.id}`, false]])
        expect(targets[1].label).to.equal('USB board, not plugged in')
      })
    })
  })

  describe('the setting going to the display', function () {
    it('reaches PeerSky\'s open pages and the display, never a website', async function () {
      const apply = sinon.spy()
      const settingsTab = { isDestroyed: () => false, getURL: () => 'peersky://settings/general', send: sinon.spy() }
      const site = { isDestroyed: () => false, getURL: () => 'https://example.com/', send: sinon.spy() }
      const electron = {
        app: { getPath: () => '/tmp/peersky-stat-display-test', on () {}, whenReady: () => new Promise(() => {}) },
        ipcMain: { handle () {}, on () {}, removeHandler () {} },
        BrowserWindow: { getAllWindows: () => [] },
        session: { defaultSession: {} },
        safeStorage: { isEncryptionAvailable: () => false },
        dialog: {},
        webContents: { getAllWebContents: () => [settingsTab, site] },
        nativeTheme: { themeSource: 'system' }
      }
      const { default: manager } = await esmock.strict('../src/settings-manager.js', {
        '../src/protocols/config.js': { ensCache: new Map(), ipfsCache: new Map(), hyperCache: new Map(), saveEnsCache () {}, saveIpfsCache () {}, saveHyperCache () {} },
        '../src/ens-utils.js': { normalizeEnsHash: (v) => v },
        '../src/permissions.js': { clearPersistedPermissions () {} },
        '../src/p2p-app-registry.js': { default: {} },
        '../src/stat-display/index.js': { applyStatDisplaySettings: apply }
      }, { electron, fs: { promises: { readFile: async () => '{}', writeFile: async () => {}, mkdir: async () => {}, access: async () => {}, appendFile: async () => {} } } }, { purge: false })
      expect(manager.settings.statDisplay).to.deep.equal({ ...STAT_DISPLAY_DEFAULTS, custom: [...STAT_SCREENS] })
      const value = { ...STAT_DISPLAY_DEFAULTS, enabled: true, target: 'screen:7' }
      manager.applySettingChange('statDisplay', value)
      expect(settingsTab.send.calledWith('stat-display-changed', value)).to.equal(true)
      expect(site.send.called).to.equal(false)
      for (let i = 0; i < 2000 && !apply.called; i++) await new Promise((resolve) => setImmediate(resolve))
      expect(apply.called).to.equal(true)
      esmock.purge(manager)
    })

    it('shows in Settings the clock, not the AI mesh, while AI is off', async function () {
      const page = await readFile(path.join(SRC, 'pages', 'static', 'js', 'settings.js'), 'utf8')
      // The page's pass over every list (updateCustomDropdownDisplays) draws
      // each one from its hidden input, so that input holds what shows.
      expect(page).to.include("const shown = statDisplay.screens === 'ai' && isAiOff() ? 'clock' : statDisplay.screens")
      expect(page).to.include("byId('stat-display-screens').value = shown")
      expect(page).to.include("document.addEventListener('peersky-ai-change', showStatDisplay)")
    })

    it('says in Settings when it shows in a window, and the page keeps the pointer there', async function () {
      const page = await readFile(path.join(SRC, 'pages', 'static', 'js', 'settings.js'), 'utf8')
      expect(page).to.include("else if (current?.inWindow) hint.textContent = 'It shows in a window, as PeerSky is on this monitor.")
      const display = await readFile(path.join(SRC, 'pages', 'static', 'js', 'stat-display.js'), 'utf8')
      expect(display).to.include("if (location.search === '?window') document.documentElement.classList.add('in-window')")
      expect(await readFile(path.join(SRC, 'pages', 'stat-display.html'), 'utf8')).to.match(/html\.in-window, html\.in-window body \{\s*cursor: default;/)
    })
  })

  describe('the screens', function () {
    const feed = () => ({
      chosen: STAT_SCREENS,
      peerchat: peerChatFeed([room('Family', 2), room('Nina', 1, { isDM: true })]),
      ai: aiFeed({ running: true, device: 'MacBook Air', models: [], peers: [] }),
      music: musicFeed({ title: 'Song', artist: 'Band', playing: true, pos: 1, dur: 100 }),
      transfers: transfersFeed({ uploads: [{ name: 'a.mov', bytes: 5 }] }),
      now: new Date(2026, 11, 1, 21, 41)
    })

    it('go birds, PeerChat, AI mesh, music, transfers, then the time', function () {
      const screens = buildScreens(feed())
      expect(screens.map((s) => s.key)).to.deep.equal(['birds', 'peerchat', 'ai', 'music', 'transfers', 'clock'])
      expect(screens[0]).to.include({ phase: 'night', badge: 3, seconds: 10 })
      for (const screen of screens) fitsBoard(screen)
    })

    it('show messages waiting on the birds only when PeerChat is chosen too', function () {
      expect(buildScreens({ ...feed(), chosen: ['birds'] })[0].badge).to.equal(0)
    })

    it('tell the time the way the clock setting says', function () {
      const at = new Date(2026, 11, 1, 21, 5)
      expect(clockScreen(at, { hour12: true })).to.deep.equal({ screen: 'clock', time: '9:05', ampm: 'PM', date: 'Tuesday, Dec 1' })
      expect(clockScreen(at, { hour12: false })).to.include({ time: '21:05', ampm: '' })
    })

    it('follow the time of day in the sky', function () {
      const at = (h) => phaseFor(new Date(2026, 10, 30, h))
      expect([at(3), at(6), at(12), at(18), at(23)]).to.deep.equal(['night', 'dawn', 'day', 'dusk', 'night'])
    })
  })

  it('keeps text plain and short for a small screen', function () {
    expect(plain('hi\nthere\u202e\u0007 you', 80)).to.equal('hi there you')
    expect(plain('x'.repeat(100), 10)).to.have.length(10)
    expect(fit('Caf\u00e9 ok', 20)).to.equal('Cafe ok')
    expect(fit('x'.repeat(30), 10)).to.equal('xxxxxxxxx.')
  })
})
