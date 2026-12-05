import { expect } from 'chai'
import os from 'os'
import path from 'path'
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'fs/promises'

import { getDeviceKeys, getPublicDeviceInfo } from '../../src/backup/device-keys.js'
import { validateUploadEnvelope } from '../../src/backup/backup-envelope.js'
import { computeIdentityId } from '../../src/backup/identity-metadata.js'
import {
  createIdentityTransferZip,
  decodePairingString,
  decryptIdentityTransferZip,
  deriveVerificationCode,
  encodePairingString,
  extractAndVerifyIdentityPayload
} from '../../src/backup/identity-transfer.js'
import { extractBackupZip, readManifest } from '../../src/backup/backup-core.js'
import { getPrivateDriveKey } from '../../src/backup/private-drive-key.js'
import { deviceSyncLink } from '../../src/protocols/device-sync-protocol.js'

async function makeTempDir (prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix))
}

async function seedIdentityData (dir) {
  await writeFile(path.join(dir, 'tabs.json'), JSON.stringify({ 1: { tabs: [{ url: 'https://example.com/', title: 'Example' }] } }))
  await writeFile(path.join(dir, 'bookmarks.json'), JSON.stringify([{ url: 'https://example.com/', title: 'Example', dateAdded: '2026-01-01T00:00:00.000Z' }]))
  await writeFile(path.join(dir, 'peersky-ports.json'), JSON.stringify({ room: { seed: 'secret' } }))
  await writeFile(path.join(dir, 'peersky-chat-rooms.json'), JSON.stringify({ rooms: ['room'] }))
  await mkdir(path.join(dir, 'hyper'), { recursive: true })
  await writeFile(path.join(dir, 'hyper', 'core'), 'core-data')
  await mkdir(path.join(dir, 'hyper-private'), { recursive: true })
  await writeFile(path.join(dir, 'hyper-private', 'private-core'), 'private-core-data')
  await writeFile(path.join(dir, 'privateHyperdrives.json'), '[]')
}

function mobilePairingPayload (publicKey, nonce = '0123456789abcdef0123456789abcdef') {
  return `peersky-identity:${publicKey}?nonce=${nonce}&deviceType=mobile`
}

describe('identity-transfer', function () {
  this.timeout(20000)

  it('creates a local encrypted identity zip that only the target device can decrypt', async function () {
    const source = await makeTempDir('peersky-id-src-')
    const target = await makeTempDir('peersky-id-target-')
    await seedIdentityData(source)

    const targetKeys = await getDeviceKeys(target)
    const targetInfo = getPublicDeviceInfo(targetKeys)
    const outPath = path.join(await makeTempDir('peersky-id-out-'), 'identity.zip')

    const created = await createIdentityTransferZip(source, outPath, {
      targetPairingPayload: mobilePairingPayload(targetInfo.encryptionPublicKey),
      peerskyVersion: 'test'
    })

    expect(created.bytes).to.be.greaterThan(0)
    expect(created.manifest.kind).to.equal('peersky-identity-transfer')
    expect((await validateUploadEnvelope(outPath)).kind).to.equal('peersky-identity-transfer')

    const extracted = await makeTempDir('peersky-id-wrapper-')
    await extractBackupZip(outPath, extracted)
    const manifest = await readManifest(outPath)
    const innerZip = path.join(await makeTempDir('peersky-id-inner-'), 'inner.zip')
    const decrypted = await decryptIdentityTransferZip(target, extracted, manifest, innerZip)

    expect(decrypted.transfer.targetDeviceType).to.equal('mobile')
    expect(decrypted.verificationCode).to.equal(deriveVerificationCode(decrypted.transfer))

    const payloadDir = await makeTempDir('peersky-id-payload-')
    const innerManifest = await extractAndVerifyIdentityPayload(innerZip, payloadDir)
    expect(Object.keys(innerManifest.files)).to.include.members([
      'tabs.json',
      'bookmarks.json',
      'peersky-identity.json',
      'private-drive-key.json'
    ])
    // The phone throws these away, and hyper/ can run to gigabytes. The
    // private drives it opens through private sync, with the key.
    for (const name of ['hyper', 'peersky-ports.json', 'peersky-chat-rooms.json', 'lastOpened.json', 'hyper-private', 'privateHyperdrives.json']) {
      expect(innerManifest.files).not.to.have.property(name)
    }

    const bookmarks = JSON.parse(await readFile(path.join(payloadDir, 'bookmarks.json'), 'utf-8'))
    expect(bookmarks[0].url).to.equal('https://example.com/')
  })

  it('derives the same verification code as PeerSky Mobile', function () {
    const transfer = {
      sourceSigningPublicKey: '11'.repeat(32),
      targetEncryptionPublicKey: '22'.repeat(32),
      nonce: '33'.repeat(16)
    }
    expect(deriveVerificationCode(transfer)).to.equal('BE0D93')
    expect(deriveVerificationCode(transfer)).to.match(/^[0-9A-F]{6}$/)
  })

  it('takes device type from the receiver pairing payload', function () {
    const payload = mobilePairingPayload('44'.repeat(32))
    expect(decodePairingString(payload)).to.deep.include({
      deviceType: 'mobile',
      encryptionPublicKey: '44'.repeat(32)
    })
    expect(() => decodePairingString(
      `peersky-identity:${'44'.repeat(32)}?nonce=${'55'.repeat(16)}`
    )).to.throw(/device type/i)
    expect(() => decodePairingString('44'.repeat(32))).to.throw(/device pairing code/i)
  })

  it('says in its code that it takes PeerChat only when it does, and reads that from a code', function () {
    const session = { deviceType: 'desktop', nonce: '55'.repeat(16), encryptionPublicKey: '44'.repeat(32) }
    expect(decodePairingString(encodePairingString(session, { chat: true }))).to.deep.include({ deviceType: 'desktop', chat: true })
    // A PeerChat without transfers says nothing, and neither does an older app.
    expect(encodePairingString(session)).not.to.include('chat=')
    expect(decodePairingString(encodePairingString(session)).chat).to.equal(false)
    expect(decodePairingString(mobilePairingPayload('44'.repeat(32))).chat).to.equal(false)
  })

  // He mailed the phone's code to himself and pasted it here: the mail showed
  // "&notes=1" as "¬es=1", and the send went with no PeerChat and no notes.
  it('reads a code that came through a mail app as the device made it', function () {
    const key = '44'.repeat(32)
    const made = `${mobilePairingPayload(key)}&chat=1&notes=1&link=1`
    const mailed = made.replace('&notes', '¬es').replace('&deviceType', '\n&deviceType').replace('&link', ' &link')
    expect(new URLSearchParams(mailed.split('?')[1]).get('chat')).not.to.equal('1')
    expect(decodePairingString(mailed)).to.deep.equal(decodePairingString(made))
    expect(decodePairingString(mailed)).to.deep.include({ deviceType: 'mobile', encryptionPublicKey: key, chat: true, notes: true, link: true })
  })

  it('sends PeerChat only to a device whose code says it takes it', async function () {
    const source = await makeTempDir('peersky-id-chat-src-')
    const target = await makeTempDir('peersky-id-chat-target-')
    await seedIdentityData(source)
    const targetInfo = getPublicDeviceInfo(await getDeviceKeys(target))
    const chat = { version: 1, label: 'mobile', rooms: [{ roomKey: 'aa'.repeat(32) }] }
    const asked = []
    const exportChat = (deviceType) => {
      asked.push(deviceType)
      return chat
    }

    const contents = async (payload) => {
      const outPath = path.join(await makeTempDir('peersky-id-chat-out-'), 'identity.zip')
      await createIdentityTransferZip(source, outPath, { targetPairingPayload: payload, exportChat })
      const extracted = await makeTempDir('peersky-id-chat-wrapper-')
      await extractBackupZip(outPath, extracted)
      const innerZip = path.join(await makeTempDir('peersky-id-chat-inner-'), 'inner.zip')
      await decryptIdentityTransferZip(target, extracted, await readManifest(outPath), innerZip)
      const payloadDir = await makeTempDir('peersky-id-chat-payload-')
      const manifest = await extractAndVerifyIdentityPayload(innerZip, payloadDir)
      return { manifest, payloadDir }
    }

    const older = await contents(mobilePairingPayload(targetInfo.encryptionPublicKey))
    expect(asked).to.deep.equal([])
    expect(older.manifest.files).not.to.have.property('peerchat-incoming.json')

    const newer = await contents(`${mobilePairingPayload(targetInfo.encryptionPublicKey)}&chat=1`)
    expect(asked).to.deep.equal(['mobile'])
    expect(JSON.parse(await readFile(path.join(newer.payloadDir, 'peerchat-incoming.json'), 'utf8'))).to.deep.equal(chat)
  })

  it('says in its code that it takes P2PMD notes only when it does, and reads that from a code', function () {
    const session = { deviceType: 'desktop', nonce: '55'.repeat(16), encryptionPublicKey: '44'.repeat(32) }
    expect(decodePairingString(encodePairingString(session, { chat: true, notes: true }))).to.deep.include({ chat: true, notes: true })
    expect(encodePairingString(session, { chat: true })).not.to.include('notes=')
    expect(decodePairingString(encodePairingString(session)).notes).to.equal(false)
  })

  it('sends P2PMD notes only to a phone whose code says it takes them', async function () {
    const source = await makeTempDir('peersky-id-notes-src-')
    const target = await makeTempDir('peersky-id-notes-target-')
    await seedIdentityData(source)
    const targetInfo = getPublicDeviceInfo(await getDeviceKeys(target))
    const notes = { version: 1, name: 'Ada', notes: [{ key: `hs://${'q'.repeat(52)}`, role: 'host', content: '# Plans', updatedAt: 1, openedAt: 2 }] }

    const contents = async (payload) => {
      const outPath = path.join(await makeTempDir('peersky-id-notes-out-'), 'identity.zip')
      await createIdentityTransferZip(source, outPath, { targetPairingPayload: payload, notes })
      const extracted = await makeTempDir('peersky-id-notes-wrapper-')
      await extractBackupZip(outPath, extracted)
      const innerZip = path.join(await makeTempDir('peersky-id-notes-inner-'), 'inner.zip')
      await decryptIdentityTransferZip(target, extracted, await readManifest(outPath), innerZip)
      // Read as the phone reads it. A desktop never takes notes in a transfer,
      // and its own restore refuses the file.
      const payloadDir = await makeTempDir('peersky-id-notes-payload-')
      await extractBackupZip(innerZip, payloadDir)
      const manifest = JSON.parse(await readFile(path.join(payloadDir, 'manifest.json'), 'utf8'))
      return { manifest, payloadDir }
    }

    // A phone that does not say so refuses a file it does not know.
    const older = await contents(mobilePairingPayload(targetInfo.encryptionPublicKey))
    expect(older.manifest.files).not.to.have.property('p2pmd-incoming.json')

    const newer = await contents(`${mobilePairingPayload(targetInfo.encryptionPublicKey)}&notes=1`)
    expect(newer.manifest.files).to.have.property('p2pmd-incoming.json')
    expect(JSON.parse(await readFile(path.join(newer.payloadDir, 'p2pmd-incoming.json'), 'utf8'))).to.deep.equal(notes)
  })

  // He left private files out of a send to his phone, and the phone never
  // met this desktop: it had no key to meet under. A phone whose code says it
  // takes one gets a device link instead, which meets and opens nothing.
  it('sends a phone a device link in place of the key when private files stay here', async function () {
    const source = await makeTempDir('peersky-id-link-src-')
    const target = await makeTempDir('peersky-id-link-target-')
    await seedIdentityData(source)
    const targetInfo = getPublicDeviceInfo(await getDeviceKeys(target))

    const contents = async (payload, includePrivate) => {
      const outPath = path.join(await makeTempDir('peersky-id-link-out-'), 'identity.zip')
      const created = await createIdentityTransferZip(source, outPath, { targetPairingPayload: payload, includePrivate })
      const extracted = await makeTempDir('peersky-id-link-wrapper-')
      await extractBackupZip(outPath, extracted)
      const innerZip = path.join(await makeTempDir('peersky-id-link-inner-'), 'inner.zip')
      await decryptIdentityTransferZip(target, extracted, await readManifest(outPath), innerZip)
      const payloadDir = await makeTempDir('peersky-id-link-payload-')
      await extractBackupZip(innerZip, payloadDir)
      const manifest = JSON.parse(await readFile(path.join(payloadDir, 'manifest.json'), 'utf8'))
      return { created, manifest, payloadDir }
    }
    const phone = mobilePairingPayload(targetInfo.encryptionPublicKey)

    const linked = await contents(`${phone}&link=1`, false)
    expect(linked.manifest.files).to.have.property('device-link.json')
    expect(linked.manifest.files).not.to.have.property('private-drive-key.json')
    const file = JSON.parse(await readFile(path.join(linked.payloadDir, 'device-link.json'), 'utf8'))
    const expected = deviceSyncLink(await getPrivateDriveKey(source))
    expect(file).to.deep.include({ version: 1, topic: expected.topic.toString('hex'), proofKey: expected.proofKey.toString('hex') })
    expect(JSON.stringify(file)).not.to.include((await getPrivateDriveKey(source)).toString('hex'))
    expect(linked.created.included).to.deep.include({ privateFiles: false, linked: true, saysTook: true })

    // A phone that does not say so refuses a file it does not know.
    const older = await contents(phone, false)
    expect(older.manifest.files).not.to.have.property('device-link.json')
    expect(older.created.included).to.deep.include({ linked: false, saysTook: false })

    // With private files, the key goes, as before, and no link.
    const full = await contents(`${phone}&link=1`, true)
    expect(full.manifest.files).to.have.property('private-drive-key.json')
    expect(full.manifest.files).not.to.have.property('device-link.json')
    expect(full.created.included).to.deep.include({ privateFiles: true, linked: true, saysTook: true })
  })

  it('stores a stable random identity id', async function () {
    const source = await makeTempDir('peersky-id-stable-')
    const first = await computeIdentityId(source)
    const second = await computeIdentityId(source)
    expect(first).to.equal(second)
    expect(first).to.match(/^[0-9a-f]{64}$/)
  })

  // A profile's private drives came to 4 GB, and the phone stopped the
  // download at its 2 GB limit.
  it('sends big private drives to another desktop, and never to a phone', async function () {
    const source = await makeTempDir('peersky-id-size-src-')
    const target = await makeTempDir('peersky-id-size-target-')
    await seedIdentityData(source)
    await writeFile(
      path.join(source, 'hyper-private', 'large-core'),
      Buffer.alloc(50 * 1024 * 1024 + 1)
    )
    const targetInfo = getPublicDeviceInfo(await getDeviceKeys(target))
    const transferTo = async (deviceType) => {
      const outPath = path.join(await makeTempDir('peersky-id-size-out-'), 'identity.zip')
      const created = await createIdentityTransferZip(source, outPath, {
        targetPairingPayload: `peersky-identity:${targetInfo.encryptionPublicKey}?nonce=${'0123456789abcdef'.repeat(2)}&deviceType=${deviceType}`
      })
      expect((await stat(outPath)).size).to.equal(created.bytes)
      return created.bytes
    }

    expect(await transferTo('desktop')).to.be.greaterThan(50 * 1024)
    expect(await transferTo('mobile')).to.be.lessThan(50 * 1024)
  })
})
