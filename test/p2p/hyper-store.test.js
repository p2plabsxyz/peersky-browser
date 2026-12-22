// PeerChat said "Failed to fetch" and every hyper:// page was gone for good on a
// computer set up from another one: corestore refuses a store that was copied.
// Every other test makes a new store on this disk, so none of them met this.
import { expect } from 'chai'
import esmock from 'esmock'
import Corestore from 'corestore'
import DeviceFile from 'device-file'
import os from 'os'
import path from 'path'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { STORE_FAILED, prepareStore, storeFailureText } from '../../src/protocols/hyper-store.js'

describe('a Hyper store that came from somewhere else', () => {
  let root
  let made
  let storage
  const opened = new Set()
  const marker = (folder) => path.join(folder, 'CORESTORE')

  async function open (folder, options) {
    const store = new Corestore(folder, options)
    try {
      await store.ready()
    } catch (error) {
      await store.close().catch(() => {})
      throw error
    }
    opened.add(store)
    return store
  }

  async function close (store) {
    opened.delete(store)
    await store.close()
  }

  // One start of PeerSky: what this store says its key is, and what it kept.
  async function start (folder, options) {
    const store = await open(folder, options)
    const core = store.get({ name: 'notes' })
    await core.ready()
    if (!core.length) await core.append('kept')
    const found = { key: core.key.toString('hex'), text: (await core.get(0)).toString() }
    await close(store)
    return found
  }

  const failure = (promise) => promise.then(() => null, (error) => error)

  // hyper-sdk's cache of hyper:// names, beside the database.
  function visitNamedSite (folder) {
    mkdirSync(path.join(folder, 'dnsCache'), { recursive: true })
    writeFileSync(path.join(folder, 'dnsCache', 'CURRENT'), 'names')
  }

  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'peersky-hyper-store-'))
    storage = path.join(root, 'hyper')
    made = await start(storage)
  })

  afterEach(async () => {
    for (const store of [...opened]) await close(store).catch(() => {})
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('opens at every start when copied from another computer, with its keys and data', async () => {
    const copy = path.join(root, 'new-computer')
    cpSync(storage, copy, { recursive: true })
    expect(await failure(start(copy)), 'corestore on its own').to.include({ code: 'DEVICE_FILE' })
    for (const time of ['first', 'second']) {
      expect(await start(copy, await prepareStore(copy)), `${time} start`).to.deep.equal(made)
    }
    expect(await start(copy), 'an older PeerSky afterwards').to.deep.equal(made)
  })

  it('opens after each restore of a backup, and keeps the DNS cache out of the database', async () => {
    for (const time of ['first', 'second', 'third']) {
      visitNamedSite(storage)
      rmSync(marker(storage))
      expect(await start(storage, await prepareStore(storage)), `${time} restore`).to.deep.equal(made)
      expect(existsSync(path.join(storage, 'dnsCache', 'CURRENT')), `${time} restore`).to.equal(true)
    }
  })

  it('opens one that two restores had already stopped', async () => {
    for (let restores = 0; restores < 2; restores++) {
      visitNamedSite(storage)
      rmSync(marker(storage))
      if (restores === 0) await start(storage)
    }
    expect(await failure(start(storage)), 'corestore on its own').to.be.an('error')
    expect(await start(storage, await prepareStore(storage))).to.deep.equal(made)
  })

  it('opens when the marker was left empty', async () => {
    writeFileSync(marker(storage), '')
    expect(await failure(start(storage)), 'corestore on its own').to.include({ code: 'DEVICE_FILE' })
    expect(await start(storage, await prepareStore(storage))).to.deep.equal(made)
  })

  // exFAT and FAT32 number a file only once it holds something, so the marker,
  // which says the number it had while empty, is wrong as soon as it is written.
  it('opens at every start on a disk that keeps no marker, one PeerSky at a time', async () => {
    const spoil = () => writeFileSync(marker(storage), 'device/inode=1\n')
    class LostMarker extends DeviceFile {
      async close () {
        await super.close()
        spoil()
      }
    }
    spoil()
    const { prepareStore: prepare } = await esmock('../../src/protocols/hyper-store.js', { 'device-file': { default: LostMarker } })
    for (const time of ['first', 'second']) {
      const options = await prepare(storage)
      expect(options, `${time} start`).to.deep.equal({ allowBackup: true })
      expect(await start(storage, options), `${time} start`).to.deep.equal(made)
    }
    expect(await failure(start(storage)), 'corestore on its own').to.include({ code: 'DEVICE_FILE' })
    const other = await open(storage, { allowBackup: true })
    expect(storeFailureText(await failure(open(storage, { allowBackup: true })))).to.contain('Another copy of PeerSky')
    await close(other)
  })

  it('leaves a store of this computer alone, and makes nothing in a new folder', async () => {
    const before = readFileSync(marker(storage), 'utf8')
    expect(await prepareStore(storage)).to.deep.equal({})
    expect(readFileSync(marker(storage), 'utf8')).to.equal(before)

    const fresh = path.join(root, 'fresh')
    mkdirSync(fresh)
    expect(await prepareStore(fresh)).to.deep.equal({})
    expect(await prepareStore(path.join(root, 'missing'))).to.deep.equal({})
    expect(readdirSync(fresh)).to.deep.equal([])
    expect(existsSync(path.join(root, 'missing'))).to.equal(false)
  })

  // corestore moves the files of a store from before it had a db folder.
  it('leaves an old layout for corestore to move', async () => {
    const old = path.join(root, 'old')
    cpSync(path.join(storage, 'db'), old, { recursive: true })
    expect(await prepareStore(old)).to.deep.equal({})
    expect(existsSync(marker(old))).to.equal(false)
    expect(await start(old)).to.deep.equal(made)
  })

  it('leaves a store another PeerSky has open alone, and says so', async () => {
    const before = readFileSync(marker(storage), 'utf8')
    const other = await open(storage)
    const options = await prepareStore(storage)
    const refused = await failure(open(storage, options))
    await close(other)
    expect(options).to.deep.equal({})
    expect(storeFailureText(refused)).to.contain('Another copy of PeerSky')
    expect(readFileSync(marker(storage), 'utf8')).to.equal(before)
  })
})

describe('what a person is told when the store does not open', () => {
  const told = {
    'This computer\'s disk is full.': [
      { code: 'ENOSPC', message: 'ENOSPC: no space left on device, open \'/home/ada/hyper/CORESTORE\'' },
      { code: 'EIO', message: 'DB::Open() failed --- Unable to persist Options file: IO error: No space left on device' },
      { code: 'EIO', message: 'IO error: Failed to write: 000004.log: There is not enough space on the disk.' }
    ],
    'Another copy of PeerSky is using it.': [
      { message: 'File descriptor could not be locked' },
      { code: 'EIO', message: 'While lock file: /home/ada/hyper/db/LOCK: Resource temporarily unavailable' },
      { code: 'EIO', message: 'Failed to create lock file: C:\\hyper\\db\\LOCK: The process cannot access the file because it is being used by another process.' }
    ],
    'PeerSky is not allowed to write to its own folder': [
      { code: 'EACCES', message: 'EACCES: permission denied, open \'/home/ada/hyper/CORESTORE\'' },
      { code: 'EROFS', message: 'EROFS: read-only file system, mkdir \'/home/ada/hyper\'' }
    ],
    'Quit PeerSky, then open it again. (DB::Open() failed --- Corruption: bad block)': [
      { code: 'EIO', message: 'DB::Open() failed --- Corruption: bad block' }
    ]
  }

  for (const [text, errors] of Object.entries(told)) {
    it(text, () => {
      for (const error of errors) expect(storeFailureText(error)).to.contain(text).and.satisfy((said) => said.startsWith(STORE_FAILED))
    })
  }

  it('still says something when there is no reason', () => {
    expect(storeFailureText(undefined)).to.equal(`${STORE_FAILED} Quit PeerSky, then open it again.`)
  })
})
