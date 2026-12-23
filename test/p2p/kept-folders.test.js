import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'
import z32 from 'z32'
import { createKeptFolders, KEPT_FOLDERS_FILE, MAX_KEPT_FOLDERS } from '../../src/protocols/kept-folders.js'
import { measureFolder } from '../../src/p2p-storage.js'
import { reclaimStoreSpace } from '../../src/protocols/hyper-space.js'

const SONG = Buffer.alloc(3 * 1024 * 1024, 7)

async function until (check, ms = 20000) {
  const end = Date.now() + ms
  while (!await check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

// A hyper:// folder PeerTunes adds is kept on this computer, as on a phone:
// downloaded in the background, listed in Settings, P2P data with its size,
// and Remove gives the space back.
describe('hyper:// folders kept on this computer', function () {
  this.timeout(60000)
  let root, profile, sharerStore, readerStore, shared, reader, streams, key, folders

  beforeEach(async function () {
    root = mkdtempSync(path.join(os.tmpdir(), 'peersky-kept-folders-'))
    profile = path.join(root, 'profile')
    mkdirSync(profile)
    sharerStore = new Corestore(path.join(root, 'sharer'))
    readerStore = new Corestore(path.join(root, 'reader'))
    shared = new Hyperdrive(sharerStore)
    await shared.ready()
    for (let i = 0; i < 4; i++) await shared.put(`/just again/${i} Tone.mp3`, SONG)
    await shared.put('/just again/disc 2/9 Tone.mp3', SONG)
    await shared.put('/other/03 Tone.mp3', SONG)
    key = z32.encode(shared.key)
    reader = new Hyperdrive(readerStore, shared.key)
    await reader.ready()
    const left = sharerStore.replicate(true)
    const right = readerStore.replicate(false)
    left.pipe(right).pipe(left)
    streams = [left, right]
    await reader.core.update({ wait: true })
    folders = makeFolders()
  })

  afterEach(async function () {
    folders?.stop()
    for (const stream of streams || []) stream.destroy()
    await reader.close()
    await shared.close()
    await readerStore.close()
    await sharerStore.close()
    rmSync(root, { recursive: true, force: true })
  })

  function makeFolders (options = {}) {
    return createKeptFolders({
      userDataDir: () => profile,
      openDrive: async (host) => (host === key || host === shared.key.toString('hex') ? reader : null),
      reclaim: (drive) => reclaimStoreSpace(drive.corestore, path.join(root, 'reader')),
      logger: { warn () {} },
      ...options
    })
  }

  const folder = () => `hyper://${key}/just%20again/`

  it('downloads a folder it is given, lists it with its size, and keeps it after a restart', async function () {
    expect(await folders.keep(folder())).to.deep.equal({ ok: true, status: 'downloading' })
    await until(async () => await reader.has('/just again/'))
    expect(await reader.has('/just again/disc 2/9 Tone.mp3')).to.equal(true)
    expect(await reader.has('/other/03 Tone.mp3')).to.equal(false)

    const [listed] = await folders.list()
    expect(listed).to.include({ driveKey: key, path: '/just again/', name: 'just again', url: folder(), status: 'available', byteLength: 5 * SONG.length })
    // Asked again, as PeerTunes does now and then: still one folder.
    expect(await folders.keep(folder())).to.deep.equal({ ok: true, status: 'downloading' })
    expect(JSON.parse(await readFile(path.join(profile, KEPT_FOLDERS_FILE), 'utf8')).items).to.have.length(1)

    // What PeerTunes asks after a restart: its folder is kept here.
    const again = makeFolders()
    const songs = `${folder()}0%20Tone.mp3`
    expect(await again.state([folder(), songs, `hyper://${key}/other/`])).to.deep.equal({ ok: true, kept: [folder(), songs], removed: [] })
    expect((await again.coreKeys()).size).to.equal(2)
  })

  it('frees the space of a folder removed, and PeerTunes hears it went', async function () {
    await folders.keep(folder())
    await until(async () => await reader.has('/just again/'))
    const directory = path.join(root, 'reader')
    const before = await measureFolder(directory)

    const result = await folders.remove({ driveKey: key, path: '/just again/' })
    expect(result).to.deep.equal({ ok: true, clearedBytes: 5 * SONG.length })
    expect(await reader.has('/just again/0 Tone.mp3')).to.equal(false)
    const after = await measureFolder(directory)
    expect(before - after, `${before} -> ${after}`).to.be.above(4 * SONG.length)
    expect(await folders.list()).to.deep.equal([])
    expect(await folders.state([folder()])).to.deep.equal({ ok: true, kept: [], removed: [folder()] })
    expect(await folders.remove({ driveKey: key, path: '/just again/' })).to.deep.equal({ ok: false, error: 'Not a kept folder' })

    // Kept again, it is no longer one that was removed.
    await folders.keep(folder())
    expect(await folders.state([folder()])).to.deep.equal({ ok: true, kept: [folder()], removed: [] })
  })

  it('keeps the part of a folder another kept folder holds', async function () {
    await folders.keep(folder())
    await folders.keep(`hyper://${key}/just%20again/disc%202/`)
    await until(async () => await reader.has('/just again/'))
    const result = await folders.remove({ driveKey: key, path: '/just again/' })
    expect(result.clearedBytes).to.equal(4 * SONG.length)
    expect(await reader.has('/just again/disc 2/9 Tone.mp3')).to.equal(true)
  })

  it('clears the rest of a kept drive on Clear P2P cache, and keeps the folder', async function () {
    await folders.keep(folder())
    await until(async () => await reader.has('/just again/'))
    await reader.get('/other/03 Tone.mp3')
    expect(await reader.has('/other/03 Tone.mp3')).to.equal(true)

    expect(await folders.clearOutside()).to.equal(SONG.length)
    expect(await reader.has('/other/03 Tone.mp3')).to.equal(false)
    expect(await reader.has('/just again/')).to.equal(true)
    expect((await folders.list())[0].status).to.equal('available')
  })

  it('starts again the folders not all here', async function () {
    await folders.keep(folder())
    folders.stop()
    const again = makeFolders()
    await again.resumeAll()
    await until(async () => await reader.has('/just again/'))
    expect((await again.list())[0].status).to.equal('available')
    again.stop()
  })

  it('takes a folder of someone else\'s drive alone, and so many', async function () {
    for (const url of [
      'https://example.com/music/',
      'hyper://localhost/music/',
      `hyper://${key}/a%2Fb/`,
      `hyper://${key}/bad%E0%A4%A/`,
      `hyper://${key}/${'a'.repeat(5000)}/`,
      undefined,
      { url: folder() },
      'hyper://abc/music/'
    ]) {
      expect(await folders.keep(url), String(url).slice(0, 40)).to.deep.equal({ ok: false })
    }
    // A drive this computer writes is here already, and never cleared.
    const own = makeFolders({ openDrive: async () => shared })
    expect(await own.keep(`hyper://${key}/other/`)).to.deep.equal({ ok: true, status: 'available' })
    expect(await own.list()).to.deep.equal([])

    // A list someone edited by hand is read with what it can take, and no
    // more than the limit.
    const items = Array.from({ length: MAX_KEPT_FOLDERS + 20 }, (_, index) => ({ driveKey: key, path: `/f${index}/`, keptAt: index }))
    items.push({ driveKey: key, path: '/../x/' }, { driveKey: 'nope', path: '/a/' }, { driveKey: key, path: 'a/' })
    await writeFile(path.join(profile, KEPT_FOLDERS_FILE), JSON.stringify({ items, removed: 'x' }))
    expect(await folders.state(items.map((item) => `hyper://${key}${item.path}`))).to.have.property('kept').with.length(MAX_KEPT_FOLDERS)
  })
})
