import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { randomBytes } from 'crypto'
import { mkdtempSync, rmSync } from 'fs'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'
import { deleteDrivePath, reclaimStoreSpace } from '../../src/protocols/hyper-space.js'
import { measureFolder } from '../../src/p2p-storage.js'

const MB = 1024 * 1024

// Deleting a file from a drive only marked its blocks gone, and Reset P2P
// data was the one way to get the space back. Delete on an upload, and Clear
// P2P cache, free it now, as these show on a real store on disk.
describe('freeing the space of Hyper data', function () {
  this.timeout(60000)
  let root

  beforeEach(function () {
    root = mkdtempSync(path.join(os.tmpdir(), 'peersky-hyper-space-'))
  })

  afterEach(function () {
    rmSync(root, { recursive: true, force: true })
  })

  async function driveWith (store, files) {
    const drive = new Hyperdrive(store)
    await drive.ready()
    for (const [name, size] of Object.entries(files)) await drive.put(name, randomBytes(size))
    return drive
  }

  it('deletes a file, then gives its space back, and the rest still reads', async function () {
    const directory = path.join(root, 'store')
    const store = new Corestore(directory)
    const files = { '/keep.bin': 2 * MB }
    for (let i = 0; i < 12; i++) files[`/big/${i}.bin`] = 2 * MB
    const drive = await driveWith(store, files)
    const before = await measureFolder(directory)

    const blob = (await drive.entry('/big/3.bin')).value.blob
    expect(await deleteDrivePath(drive, '/big/3.bin')).to.deep.equal({ files: 1, bytes: 2 * MB })
    expect(await drive.entry('/big/3.bin')).to.equal(null)
    expect(await drive.blobs.core.has(blob.blockOffset)).to.equal(false)

    // A file named as the folder is stays: '/big' is a file, '/big/' the folder.
    await drive.put('/big', Buffer.from('a file'))
    expect(await deleteDrivePath(drive, '/big/')).to.deep.equal({ files: 11, bytes: 22 * MB })
    expect((await drive.get('/big')).toString()).to.equal('a file')
    expect(await reclaimStoreSpace(store, directory)).to.equal(true)
    const after = await measureFolder(directory)
    expect(before - after, `${before} -> ${after}`).to.be.above(20 * MB)
    expect((await drive.get('/keep.bin')).length).to.equal(2 * MB)
    await drive.put('/after.txt', Buffer.from('still writes'))
    expect((await drive.get('/after.txt')).toString()).to.equal('still writes')

    // Nothing there to delete, and everything.
    expect(await deleteDrivePath(drive, '/missing')).to.deep.equal({ files: 0, bytes: 0 })
    expect(await deleteDrivePath(drive, '/')).to.deep.equal({ files: 3, bytes: 2 * MB + 12 + 6 })
    expect(await drive.entry('/keep.bin')).to.equal(null)
    await drive.close()
    await store.close()
  })

  it('leaves the blocks of a copy that still points at them', async function () {
    const store = new Corestore(path.join(root, 'store'))
    const drive = await driveWith(store, { '/a.bin': 256 * 1024 })
    await drive.putEntry('/b.bin', { blob: (await drive.entry('/a.bin')).value.blob })
    await deleteDrivePath(drive, '/a.bin')
    expect((await drive.get('/b.bin')).length).to.equal(256 * 1024)
    await drive.close()
    await store.close()
  })

  it('deletes only in a drive this device writes', async function () {
    const sharer = new Corestore(path.join(root, 'sharer'))
    const reader = new Corestore(path.join(root, 'reader'))
    const shared = await driveWith(sharer, { '/a.bin': 1024 })
    const copy = new Hyperdrive(reader, shared.key)
    await copy.ready()
    let error = null
    await deleteDrivePath(copy, '/a.bin').catch((caught) => { error = caught })
    expect(error?.message).to.equal('This drive is not one this device writes')
    await copy.close()
    await shared.close()
    await reader.close()
    await sharer.close()
  })

  it('runs one rewrite of a store at a time, and once more for a call that came during it', async function () {
    const calls = []
    let release = null
    const store = {
      storage: {
        compact: (options) => {
          calls.push(options)
          return calls.length === 1 ? new Promise((resolve) => { release = resolve }) : Promise.resolve()
        }
      }
    }
    const first = reclaimStoreSpace(store, root)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const second = reclaimStoreSpace({ storage: store.storage }, root)
    expect(second).to.equal(first)
    release()
    expect(await first).to.equal(true)
    expect(calls).to.have.length(2)
    expect(await reclaimStoreSpace({}, root)).to.equal(false)
  })
})
