import { expect } from 'chai'
import esmock from 'esmock'
import os from 'os'
import path from 'path'
import { mkdtempSync, rmSync } from 'fs'
import { readFile } from 'fs/promises'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'
import z32 from 'z32'
import { createPeerTunesKeeper, MAX_KEEP_DRIVES, MAX_KEEP_SONGS, songState } from '../../src/protocols/peertunes-keep.js'

// A song a few blocks long, so a part of it can be here without the rest.
const SONG = Buffer.alloc(200 * 1024, 7)

async function until (check, ms = 10000) {
  const end = Date.now() + ms
  while (!await check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

// Keep On This Device in PeerTunes on this computer. Before, the option was
// on the phone alone, and only for a playlist shared as a playlist.
describe('PeerTunes Keep On This Device', function () {
  this.timeout(30000)

  describe('with a drive shared by someone else', function () {
    let root, sharerStore, readerStore, shared, reader, streams, key

    beforeEach(async function () {
      root = mkdtempSync(path.join(os.tmpdir(), 'peersky-peertunes-keep-'))
      sharerStore = new Corestore(path.join(root, 'sharer'))
      readerStore = new Corestore(path.join(root, 'reader'))
      shared = new Hyperdrive(sharerStore)
      await shared.ready()
      await shared.put('/just again/01 Tone.mp3', SONG)
      await shared.put('/just again/disc 2/02 Tone.mp3', SONG)
      await shared.put('/other/03 Tone.mp3', SONG)
      key = z32.encode(shared.key)
      reader = new Hyperdrive(readerStore, shared.key)
      await reader.ready()
      streams = connect()
      await reader.core.update({ wait: true })
    })

    afterEach(async function () {
      disconnect()
      await reader.close()
      await shared.close()
      await readerStore.close()
      await sharerStore.close()
      rmSync(root, { recursive: true, force: true })
    })

    function connect () {
      const left = sharerStore.replicate(true)
      const right = readerStore.replicate(false)
      left.pipe(right).pipe(left)
      return [left, right]
    }

    function disconnect () {
      for (const stream of streams || []) stream.destroy()
      streams = null
    }

    it('keeps every song of the folder imported, and nothing beside it', async function () {
      const opened = []
      const keeper = createPeerTunesKeeper({ openDrive: async (host) => { opened.push(host); return reader } })
      const folder = `hyper://${key}/just%20again/`
      expect(await keeper.keepFolder(folder)).to.deep.equal({ ok: true, status: 'downloading' })
      // Asked again while it downloads: the one download goes on.
      expect(await keeper.keepFolder(folder)).to.deep.equal({ ok: true, status: 'downloading' })
      expect(opened).to.deep.equal([key])
      await until(() => keeper.downloading === 0)

      disconnect()
      await until(() => reader.core.peers.length === 0)
      expect(await reader.has('/just again/01 Tone.mp3')).to.equal(true)
      expect(await reader.has('/just again/disc 2/02 Tone.mp3')).to.equal(true)
      const songs = [
        `hyper://${key}/just%20again/01%20Tone.mp3`,
        `hyper://${key}/just%20again/disc%202/02%20Tone.mp3`,
        `hyper://${key}/other/03%20Tone.mp3`
      ]
      // With the sharer gone, the kept songs are here and the other one waits.
      expect(await keeper.keepSongs(songs)).to.deep.equal({ ok: true, saved: songs.slice(0, 2), saving: [], waiting: songs.slice(2) })
      expect(await (await reader.get('/just again/01 Tone.mp3')).equals(SONG)).to.equal(true)
    })

    it('fetches the songs of a kept playlist one by one until each is all here', async function () {
      const keeper = createPeerTunesKeeper({ openDrive: async () => reader })
      const song = `hyper://${key}/other/03%20Tone.mp3`
      const first = await keeper.keepSongs([song])
      expect(first.saved).to.deep.equal([])
      expect(first.waiting).to.deep.equal([])
      await until(async () => (await keeper.keepSongs([song])).saved.length === 1)
      expect(await reader.has('/other/03 Tone.mp3')).to.equal(true)
      expect(await reader.has('/just again/01 Tone.mp3')).to.equal(false)
    })
  })

  describe('where a song stands', function () {
    const blob = { blockOffset: 4, blockLength: 3 }
    const drive = ({ entry = { value: { blob } }, has = false, peers = 0, started = false } = {}) => ({
      entry: async () => entry,
      blobs: { core: { has: async () => started, peers: [] } },
      getBlobs: async () => null,
      has: async () => has,
      core: { peers: new Array(peers).fill({}) },
      download: () => ({ done: () => new Promise(() => {}) })
    })

    it('is saved, saving, waiting or not started', async function () {
      expect(await songState(drive({ has: true }), '/a.mp3')).to.equal('saved')
      expect(await songState(drive({ peers: 1, started: true }), '/a.mp3')).to.equal('saving')
      expect(await songState(drive({ peers: 1 }), '/a.mp3')).to.equal('queued')
      expect(await songState(drive({ entry: null, peers: 1 }), '/a.mp3')).to.equal('queued')
      expect(await songState(drive(), '/a.mp3')).to.equal('waiting')
      expect(await songState(drive({ entry: null }), '/a.mp3')).to.equal('waiting')
    })

    it('answers with each song in its list and the rest in none', async function () {
      const states = { 'a.mp3': drive({ has: true }), 'b.mp3': drive({ peers: 1, started: true }), 'c.mp3': drive(), 'd.mp3': drive({ peers: 1 }) }
      const keeper = createPeerTunesKeeper({ openDrive: async (host) => states[host.replace('-', '.')] || null })
      // One drive each, named after the song in it.
      const url = (name) => `hyper://${name.replace('.', '-')}/${name}`
      const answer = await keeper.keepSongs(Object.keys(states).map(url))
      expect(answer).to.deep.equal({ ok: true, saved: [url('a.mp3')], saving: [url('b.mp3')], waiting: [url('c.mp3')] })
    })
  })

  describe('what it takes', function () {
    it('keeps a folder of a hyper:// drive and nothing else', async function () {
      const opened = []
      const keeper = createPeerTunesKeeper({ openDrive: async (host) => { opened.push(host); return null } })
      for (const url of [
        'https://example.com/music/',
        'hyper://localhost/music/',
        'hyper://abc/a%2Fb/',
        'hyper://abc/bad%E0%A4%A/',
        `hyper://abc/${'a'.repeat(5000)}/`,
        undefined,
        { url: 'hyper://abc/' }
      ]) {
        expect(await keeper.keepFolder(url), String(url).slice(0, 40)).to.deep.equal({ ok: false })
      }
      expect(opened).to.deep.equal([])
      // A drive that cannot be opened is not kept.
      expect(await keeper.keepFolder('hyper://abc/music/')).to.deep.equal({ ok: false })
      const broken = createPeerTunesKeeper({ openDrive: () => { throw new Error('no such drive') } })
      expect(await broken.keepFolder('hyper://abc/music/')).to.deep.equal({ ok: false })
      expect(await broken.keepSongs(['hyper://abc/music/a.mp3'])).to.deep.equal({ ok: true, saved: [], saving: [], waiting: [] })
    })

    it('asks about songs alone, as many as a call may and from as many drives', async function () {
      const opened = new Set()
      const keeper = createPeerTunesKeeper({
        openDrive: async (host) => {
          opened.add(host)
          return { entry: async () => null, core: { peers: [] }, download: () => ({ done: async () => {} }) }
        }
      })
      const answer = await keeper.keepSongs(['hyper://abc/music/', 'https://example.com/a.mp3', 'hyper://localhost/a.mp3', 42, 'hyper://abc/a.mp3'])
      expect(answer.waiting).to.deep.equal(['hyper://abc/a.mp3'])

      const many = Array.from({ length: MAX_KEEP_SONGS + 50 }, (_, index) => `hyper://abc/${index}.mp3`)
      expect((await keeper.keepSongs(many)).waiting).to.have.length(MAX_KEEP_SONGS)

      const drives = Array.from({ length: MAX_KEEP_DRIVES + 5 }, (_, index) => `hyper://drive${index}/a.mp3`)
      await keeper.keepSongs(drives)
      expect(opened.size).to.equal(MAX_KEEP_DRIVES)
    })
  })

  describe('who may ask', function () {
    let handlers, asked

    beforeEach(async function () {
      handlers = new Map()
      asked = []
      const { setupPeerTunesKeepIpc } = await esmock.strict('../../src/protocols/peertunes-keep-ipc.js', {
        '../../src/protocols/hyper-handler.js': { openDriveToKeep: async () => null }
      }, {
        electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } }
      })
      setupPeerTunesKeepIpc({
        keeper: {
          keepFolder: async (url) => { asked.push(['folder', url]); return { ok: true, status: 'downloading' } },
          keepSongs: async (urls) => { asked.push(['songs', urls]); return { ok: true, saved: [], saving: [], waiting: [] } }
        }
      })
    })

    const from = (url) => ({ senderFrame: { url } })

    it('answers PeerTunes alone', async function () {
      const folder = 'hyper://abc/music/'
      expect(await handlers.get('peertunes-keep-folder')(from('peersky://p2p/peertunes/'), folder)).to.deep.equal({ ok: true, status: 'downloading' })
      expect(await handlers.get('peertunes-keep-songs')(from('peersky://p2p/peertunes/index.html'), [`${folder}a.mp3`])).to.have.property('ok', true)
      for (const page of ['peersky://p2p/hyperdrive/', 'peersky://p2p/peertunesx/', 'https://example.com/peertunes/', 'hyper://abc/peertunes/', undefined]) {
        for (const channel of ['peertunes-keep-folder', 'peertunes-keep-songs']) {
          let error = null
          await Promise.resolve().then(() => handlers.get(channel)(from(page), folder)).catch((caught) => { error = caught })
          expect(error?.message, `${channel} from ${page}`).to.equal('Forbidden')
        }
      }
      expect(asked).to.deep.equal([['folder', folder], ['songs', [`${folder}a.mp3`]]])
    })

    it('is given to PeerTunes alone, and set up as PeerSky starts', async function () {
      const preload = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
      const p2p = preload.slice(preload.indexOf('} else if (isP2PPage) {'), preload.indexOf('} else if (isInternal || isP2P) {'))
      expect(p2p).to.match(/if \(pagePath === '\/peertunes' \|\| pagePath\.startsWith\('\/peertunes\/'\)\) \{\n\s+contextBridge\.exposeInMainWorld\('peerskyKeepOffline', \(url\) => ipcRenderer\.invoke\('peertunes-keep-folder', url\)\)\n\s+contextBridge\.exposeInMainWorld\('peerskyKeepSongs', \(urls\) => ipcRenderer\.invoke\('peertunes-keep-songs', urls\)\)\n\s+\}/)
      expect(preload.split('peertunes-keep-').length - 1).to.equal(2)
      // No host on this computer answers which folders it keeps, so PeerTunes
      // never forgets a playlist by itself here.
      expect(preload).to.not.include('peerskyKeptFolders')
      const main = await readFile(new URL('../../src/main.js', import.meta.url), 'utf8')
      expect(main).to.match(/\n {2}setupPeerTunesKeepIpc\(\)\n/)
    })
  })
})
