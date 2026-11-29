import { expect } from 'chai'
import {
  checkDeviceSyncLinkProof,
  checkDeviceSyncProof,
  deviceSyncLink,
  deviceSyncLinkProof,
  deviceSyncProof,
  deviceSyncTopic,
  helloFrame,
  MAX_ANNOUNCED_DRIVES,
  parseDeviceSyncFrame,
  proofFrame,
  readDeviceSyncLink,
  tookMark
} from '../../src/protocols/device-sync-protocol.js'

const KEY = '0f'.repeat(32)
const HANDSHAKE = '0e'.repeat(64)
const SENDER = '0d'.repeat(32)

describe('device sync protocol', function () {
  // PeerSky Mobile pins the same values in test/protocol/device-sync-protocol.test.mjs.
  it('makes the topic and the proof the phone makes, byte for byte', function () {
    expect(deviceSyncTopic(KEY).toString('hex')).to.equal('e702b30ef6aaa58eb3694a8888c6ddeda12383813d5121dec0db65df9b9c3cc8')
    expect(deviceSyncProof(KEY, HANDSHAKE, SENDER)).to.equal('8beb43aaede8fa35e6b0558e88ebeae7c1b3e809c00a68ec98e698fdae438c6c')
  })

  // A device link is the topic and the proof key, so a phone with one makes
  // the very proof a phone with the key makes, and old devices take it.
  it('makes the same proof from a device link, and the took mark the phone makes', function () {
    const link = deviceSyncLink(KEY)
    expect(link.topic.toString('hex')).to.equal('e702b30ef6aaa58eb3694a8888c6ddeda12383813d5121dec0db65df9b9c3cc8')
    expect(link.proofKey.toString('hex')).to.equal('2f4a72e27e93b162ada67603c2a50ba4674d042a435575db9e5bbb5bb3f60957')
    expect(deviceSyncLinkProof(link.proofKey, HANDSHAKE, SENDER)).to.equal('8beb43aaede8fa35e6b0558e88ebeae7c1b3e809c00a68ec98e698fdae438c6c')
    expect(checkDeviceSyncLinkProof(link.proofKey, HANDSHAKE, SENDER, deviceSyncProof(KEY, HANDSHAKE, SENDER))).to.equal(true)
    expect(tookMark('0c'.repeat(32))).to.equal('103416ed6c48d159d18c8933f404abddac99ae97b2baf3ae086a95f871b67e15')
    expect(tookMark('nope')).to.equal('')

    const read = readDeviceSyncLink({ topic: link.topic.toString('hex'), proofKey: link.proofKey.toString('hex') })
    expect(read.topic.equals(link.topic) && read.proofKey.equals(link.proofKey)).to.equal(true)
    expect(readDeviceSyncLink({ topic: 'aa' })).to.equal(null)
    expect(readDeviceSyncLink(null)).to.equal(null)
  })

  it('takes a proof only for its key, its connection and its sender', function () {
    const proof = deviceSyncProof(KEY, HANDSHAKE, SENDER)
    expect(checkDeviceSyncProof(KEY, HANDSHAKE, SENDER, proof)).to.equal(true)
    expect(checkDeviceSyncProof('01'.repeat(32), HANDSHAKE, SENDER, proof)).to.equal(false)
    expect(checkDeviceSyncProof(KEY, '0b'.repeat(64), SENDER, proof)).to.equal(false)
    expect(checkDeviceSyncProof(KEY, HANDSHAKE, '0c'.repeat(32), proof)).to.equal(false)
  })

  it('reads the frames the phone writes and refuses anything off', function () {
    const proof = deviceSyncProof(KEY, HANDSHAKE, SENDER)
    expect(parseDeviceSyncFrame(proofFrame(proof))).to.deep.equal({ t: 'proof', proof })
    const hello = helloFrame({ device: 'phone', drives: [{ id: 'aa'.repeat(32) }, { id: 'bb'.repeat(32), key: 'cc'.repeat(32) }], metered: true })
    expect(parseDeviceSyncFrame(hello)).to.deep.equal({
      t: 'hello',
      device: 'phone',
      drives: [{ id: 'aa'.repeat(32) }, { id: 'bb'.repeat(32), key: 'cc'.repeat(32) }],
      metered: true
    })
    expect(parseDeviceSyncFrame(JSON.stringify({ t: 'hello', device: 'phone', drives: [{ id: 'bad' }] }))).to.equal(null)
    const many = Array.from({ length: MAX_ANNOUNCED_DRIVES + 1 }, (_, index) => ({ id: index.toString(16).padStart(64, '0') }))
    expect(parseDeviceSyncFrame(JSON.stringify({ t: 'hello', device: 'phone', drives: many }))).to.equal(null)
    expect(parseDeviceSyncFrame('nope')).to.equal(null)
  })

  it('says a device has a link, and which send it took', function () {
    const proof = deviceSyncProof(KEY, HANDSHAKE, SENDER)
    expect(parseDeviceSyncFrame(proofFrame(proof, { link: true }))).to.deep.equal({ t: 'proof', proof, link: true })
    expect(parseDeviceSyncFrame(JSON.stringify({ t: 'proof', proof, link: 'yes' }))).to.deep.equal({ t: 'proof', proof })
    const took = tookMark('0c'.repeat(32))
    expect(parseDeviceSyncFrame(helloFrame({ device: 'phone', took }))).to.deep.equal({ t: 'hello', device: 'phone', drives: [], metered: false, took })
    // Anything else in its place is left out, on both ends.
    expect(JSON.parse(helloFrame({ device: 'phone', took: 'x'.repeat(64) })).took).to.equal(undefined)
    expect(parseDeviceSyncFrame(JSON.stringify({ t: 'hello', device: 'phone', drives: [], took: 42 }))).to.deep.equal({ t: 'hello', device: 'phone', drives: [], metered: false })
  })
})
