import { expect } from 'chai'
import { promises as fs } from 'fs'
import { expectTook, noteTook, resetTookWaits, TOOK_WAIT_MS, tookAt } from '../../src/backup/link-progress.js'
import { tookMark } from '../../src/protocols/device-sync-protocol.js'

const CHANNEL = '0c'.repeat(32)

describe('Link Device: hearing that a phone took a send', function () {
  afterEach(resetTookWaits)

  it('counts the mark of a send made here, once, and nothing else', function () {
    const mark = expectTook(CHANNEL, 1000)
    expect(mark).to.equal(tookMark(CHANNEL))
    expect(tookAt(mark)).to.equal(0)
    expect(noteTook(tookMark('0d'.repeat(32)), { type: 'phone' }, 2000)).to.equal(false)
    expect(noteTook(42, { type: 'phone' }, 2000)).to.equal(false)
    expect(noteTook(mark, { type: 'phone' }, 2000)).to.equal(true)
    expect(tookAt(mark)).to.equal(2000)
    // Said again, as a phone does in every hello for a while: the first counts.
    expect(noteTook(mark, { type: 'phone' }, 3000)).to.equal(false)
    expect(tookAt(mark)).to.equal(2000)
  })

  it('makes no mark from a channel that is off', function () {
    expect(expectTook('nope')).to.equal('')
    expect(tookAt('')).to.equal(0)
  })

  it('stops waiting after half an hour, and keeps only a few', function () {
    const first = expectTook(CHANNEL, 0)
    expectTook('0d'.repeat(32), TOOK_WAIT_MS + 1)
    expect(noteTook(first, { type: 'phone' }, TOOK_WAIT_MS + 2)).to.equal(false)

    const marks = []
    for (let i = 0; i < 20; i++) marks.push(expectTook(i.toString(16).padStart(64, '0'), TOOK_WAIT_MS + 10))
    expect(noteTook(marks[0], { type: 'phone' })).to.equal(false)
    expect(noteTook(marks[19], { type: 'phone' })).to.equal(true)
  })

  it('is heard from the private sync and asked for by the Link Device page', async function () {
    const hyper = await fs.readFile(new URL('../../src/protocols/hyper-handler.js', import.meta.url), 'utf8')
    expect(hyper).to.contain('onTook: (mark, device) => noteTook(mark, device)')
    const ipc = await fs.readFile(new URL('../../src/backup/ipc.js', import.meta.url), 'utf8')
    const upload = ipc.slice(ipc.indexOf("handle('backup-identity-upload-hyper'"), ipc.indexOf("handle('backup-read-code'"))
    expect(upload).to.contain('expectTook(result.manifest.identityTransfer.channel)')
    expect(ipc).to.contain("handle('backup-identity-send-status'")
    const preload = await fs.readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.contain("sendStatus: (address) => ipcRenderer.invoke('backup-identity-send-status', { address })")
  })
})
