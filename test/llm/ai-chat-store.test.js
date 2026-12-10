// AI Chat's chats were in its page's localStorage and IndexedDB, which
// Chromium keeps as plain files: every message, draft and chat name could be
// read off the disk. They are kept by PeerSky now, encrypted with a key that
// the system's safe storage locks (src/llm/chat-store.js), and the old plain
// copies are moved over and wiped (src/llm/ai-chat-upgrade.js).

import { expect } from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import esmock from 'esmock'
import { ClassicLevel } from 'classic-level'
import * as sealedFile from '../../src/backup/sealed-file.js'
import { LIMITS, createChatStore, isChatId } from '../../src/llm/chat-store.js'
import { OLD_KEY, oldChats, readStep, runWorkerSync, upgradeBeforeReady, importOldChats, writeStep, UPGRADE_FILE } from '../../src/llm/ai-chat-upgrade.js'
import { createStore } from '../../src/pages/p2p/ai-chat/store.js'

const { isSealedText, setSealerForTests } = sealedFile
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

function fakeSafeStorage () {
  const secret = Buffer.from('this-computer-only')
  const xor = (bytes) => Buffer.from(bytes.map((b, i) => b ^ secret[i % secret.length]))
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (text) => Buffer.concat([Buffer.from('v10'), xor(Buffer.from(text, 'utf8'))]),
    decryptString: (bytes) => {
      if (bytes.subarray(0, 3).toString() !== 'v10') throw new Error('Not ours')
      return xor(bytes.subarray(3)).toString('utf8')
    }
  }
}

function tmp (name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `peersky-${name}-`))
}

// Every file under dir, read whole.
function allBytes (dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(fs.readFileSync(path.join(entry.parentPath || entry.path, entry.name)))
  }
  return Buffer.concat(out)
}

function onDisk (dir, word) {
  const bytes = allBytes(dir)
  return bytes.includes(Buffer.from(word, 'utf8')) || bytes.includes(Buffer.from(word, 'utf16le'))
}

const CHAT = [
  { role: 'user', content: 'My cousin Velkorina grows saffron near Quillhaven.' },
  { role: 'assistant', content: 'Call it Farnum.', route: { mode: 'local' } }
]

describe('AI Chat\'s store', function () {
  let dir
  beforeEach(function () {
    setSealerForTests(fakeSafeStorage())
    dir = tmp('ai-chat-store')
  })
  afterEach(function () { setSealerForTests(undefined) })

  it('keeps chats, drafts, names, pins and pictures with nothing of them readable on the disk', async function () {
    const store = createChatStore(dir, { stateDelay: 0 })
    expect(await store.saveChat('chat1', CHAT)).to.equal(true)
    await store.update({ current: 'chat1' })
    await store.update({ title: ['chat1', 'Pumpernickel plans'] })
    await store.update({ draft: ['chat2', 'unsent obsidianpelican draft'] })
    await store.update({ pinned: ['chat1'] })
    expect(await store.putMedia({ record: { id: 'abcd-1234', kind: 'image', prompt: 'a lighthouse named Brindlecove' }, type: 'image/png', bytes: Buffer.from('PNG brindlecovebytes') })).to.equal(true)
    await store.saveState()

    for (const word of ['Velkorina', 'Quillhaven', 'Farnum', 'Pumpernickel', 'obsidianpelican', 'Brindlecove', 'brindlecovebytes']) {
      expect(onDisk(dir, word), word).to.equal(false)
    }
    expect(isSealedText(fs.readFileSync(path.join(dir, 'key.json'), 'utf8'))).to.equal(true)
    // Windows keeps no such modes.
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'chats', 'chat1.bin')).mode & 0o777).to.equal(0o600)

    // Read again as at the next start.
    const again = createChatStore(dir)
    expect(await again.open()).to.deep.equal({ current: 'chat1', titles: { chat1: 'Pumpernickel plans' }, pinned: ['chat1'], drafts: { chat2: 'unsent obsidianpelican draft' } })
    expect(await again.chat('chat1')).to.deep.equal(CHAT)
    const media = await again.getMedia('abcd-1234')
    expect(media.record).to.deep.equal({ id: 'abcd-1234', kind: 'image', prompt: 'a lighthouse named Brindlecove' })
    expect(media.type).to.equal('image/png')
    expect(Buffer.from(media.bytes).toString()).to.equal('PNG brindlecovebytes')
  })

  it('does not open a file moved to another chat\'s name, nor one changed on the disk', async function () {
    const store = createChatStore(dir)
    await store.saveChat('chat1', CHAT)
    await store.saveChat('chat2', [{ role: 'user', content: 'other' }])
    fs.copyFileSync(path.join(dir, 'chats', 'chat1.bin'), path.join(dir, 'chats', 'chat2.bin'))
    const again = createChatStore(dir)
    expect(await again.chat('chat2')).to.equal(null)
    const bytes = fs.readFileSync(path.join(dir, 'chats', 'chat1.bin'))
    bytes[bytes.length - 1] ^= 1
    fs.writeFileSync(path.join(dir, 'chats', 'chat1.bin'), bytes)
    expect(await createChatStore(dir).chat('chat1')).to.equal(null)
  })

  it('deletes a chat with its draft, name, pin and pictures, and an answer that ends later does not bring it back', async function () {
    const store = createChatStore(dir, { stateDelay: 0 })
    const picture = { id: 'pic-0001', kind: 'image', prompt: 'Brindlecove' }
    await store.putMedia({ record: picture, type: 'image/png', bytes: Buffer.from('png') })
    await store.saveChat('chat1', [...CHAT, { role: 'assistant', content: '', media: picture }])
    await store.saveChat('chat2', [{ role: 'user', content: 'keep me' }])
    await store.update({ current: 'chat1' })
    await store.update({ title: ['chat1', 'name'] })
    await store.update({ draft: ['chat1', 'draft'] })
    await store.update({ pinned: ['chat1', 'chat2'] })
    expect(await store.deleteChat('chat1')).to.equal(true)
    expect(fs.existsSync(path.join(dir, 'chats', 'chat1.bin'))).to.equal(false)
    expect(fs.existsSync(path.join(dir, 'media', 'pic-0001.bin'))).to.equal(false)
    expect(await store.getMedia('pic-0001')).to.equal(null)
    expect(await store.open()).to.deep.equal({ current: null, titles: {}, pinned: ['chat2'], drafts: {} })
    expect(await store.saveChat('chat1', CHAT)).to.equal(false)
    // Nor does the draft left in its box as it goes.
    expect(await store.update({ draft: ['chat1', 'left in the box'] })).to.equal(false)
    expect((await store.open()).drafts).to.deep.equal({})
    expect(await store.chat('chat1')).to.equal(null)
    expect(await store.chat('chat2')).to.deep.equal([{ role: 'user', content: 'keep me' }])
  })

  it('clears everything on Clear memory, and keeps no new chat for an id cleared', async function () {
    const store = createChatStore(dir, { stateDelay: 0 })
    await store.saveChat('chat1', CHAT)
    await store.update({ draft: ['chat1', 'obsidianpelican'] })
    await store.putMedia({ record: { id: 'map-0001', kind: 'map' }, type: 'application/json', bytes: Buffer.from('{"place":"Quillhaven"}') })
    await store.clear()
    expect(await store.open()).to.deep.equal({ current: null, titles: {}, pinned: [], drafts: {} })
    expect(await store.chat('chat1')).to.equal(null)
    expect(fs.existsSync(path.join(dir, 'chats'))).to.equal(false)
    expect(fs.existsSync(path.join(dir, 'media'))).to.equal(false)
    expect(await store.saveChat('chat1', CHAT)).to.equal(false)
    expect(await store.saveChat('chat9', CHAT)).to.equal(true)
  })

  it('makes nothing when asked to remove from a store that was never made', async function () {
    const store = createChatStore(dir)
    await store.deleteChat('chat1')
    await store.clear()
    expect(fs.readdirSync(dir)).to.deep.equal([])
  })

  it('takes only what it should', async function () {
    const store = createChatStore(dir, { stateDelay: 0 })
    for (const id of ['', 'Chat', '../x', 'a/b', 'incognito-abc', 'x'.repeat(65), 7, null]) {
      expect(await store.saveChat(id, CHAT), String(id)).to.equal(false)
      expect(await store.update({ draft: [id, 'x'] }), String(id)).to.equal(false)
    }
    expect(isChatId('new-chat')).to.equal(true)
    expect(await store.saveChat('new-chat', CHAT)).to.equal(false)
    expect(await store.saveChat('chat1', 'not a list')).to.equal(false)
    expect(await store.saveChat('chat1', [1, 2])).to.equal(false)
    expect(await store.saveChat('chat1', [{ content: 'x'.repeat(LIMITS.chatBytes) }])).to.equal(false)
    expect(await store.saveChat('chat1', Array.from({ length: LIMITS.messages + 1 }, () => ({})))).to.equal(false)
    expect(await store.update({ pinned: ['ok', 'Not OK'] })).to.equal(false)
    expect(await store.update({ something: 1 })).to.equal(false)
    expect(await store.update('current')).to.equal(false)
    await store.update({ draft: ['chat1', 'y'.repeat(LIMITS.draft + 50)] })
    expect((await store.open()).drafts.chat1).to.have.length(LIMITS.draft)
    // A picture that is not one, or too big.
    expect(await store.putMedia({ record: { id: 'abcd-1', kind: 'image' }, type: 'text/html', bytes: Buffer.from('x') })).to.equal(false)
    expect(await store.putMedia({ record: { id: '../../x', kind: 'image' }, type: 'image/png', bytes: Buffer.from('x') })).to.equal(false)
    expect(await store.putMedia({ record: { id: 'abcd-2', kind: 'image' }, type: 'image/png', bytes: Buffer.alloc(LIMITS.itemBytes + 1) })).to.equal(false)
    expect(await store.putMedia({ record: { id: 'abcd-3', kind: 'image' }, type: 'image/png', bytes: 'text' })).to.equal(false)
    expect(await store.getMedia('../key')).to.equal(null)
  })

  it('keeps the newest pictures within the limits', async function () {
    let t = 1000
    const store = createChatStore(dir, { now: () => ++t })
    for (let i = 0; i < LIMITS.mediaItems + 3; i++) {
      await store.putMedia({ record: { id: `pic-${String(i).padStart(4, '0')}`, kind: 'image' }, type: 'image/png', bytes: Buffer.from([i]) })
    }
    expect(await store.getMedia('pic-0000')).to.equal(null)
    expect(await store.getMedia('pic-0002')).to.equal(null)
    expect(await store.getMedia('pic-0003')).to.not.equal(null)
    expect(fs.readdirSync(path.join(dir, 'media'))).to.have.length(LIMITS.mediaItems)
  })

  it('keeps the copies of pictures sent with questions sealed, deletes them with their chat, and gives them room of their own', async function () {
    let t = 1000
    const store = createChatStore(dir, { now: () => ++t, stateDelay: 0 })
    const made = { id: 'made-0001', kind: 'image', prompt: 'a lighthouse' }
    await store.putMedia({ record: made, type: 'image/png', bytes: Buffer.from('png') })
    const sent = { id: 'sent-0001', kind: 'sent', width: 1024, height: 768 }
    expect(await store.putMedia({ record: sent, type: 'image/jpeg', bytes: Buffer.from('JPEG marrowquillsent') })).to.equal(true)
    // A copy is a JPEG and nothing else.
    expect(await store.putMedia({ record: { id: 'sent-0002', kind: 'sent' }, type: 'image/png', bytes: Buffer.from('png') })).to.equal(false)
    await store.saveChat('chat1', [{ role: 'user', content: 'What is this?', files: [{ name: 'photo.jpg', kind: 'image', media: 'sent-0001' }] }, { role: 'assistant', content: 'A red car.' }])
    await store.saveState()
    expect(onDisk(dir, 'marrowquillsent')).to.equal(false)
    const again = createChatStore(dir, { now: () => ++t, stateDelay: 0 })
    expect((await again.getMedia('sent-0001')).record).to.deep.equal(sent)
    // Copies past their own limit go, the oldest first; a picture AI Chat made stays.
    for (let i = 2; i <= LIMITS.sentItems + 1; i++) {
      await again.putMedia({ record: { id: `sent-${String(i).padStart(4, '0')}`, kind: 'sent' }, type: 'image/jpeg', bytes: Buffer.from([i]) })
    }
    expect(await again.getMedia('sent-0001')).to.equal(null)
    expect(await again.getMedia('sent-0002')).to.not.equal(null)
    expect(await again.getMedia('made-0001')).to.not.equal(null)
    await again.saveChat('chat2', [{ role: 'user', content: '', files: [{ name: 'a.jpg', kind: 'image', media: 'sent-0002' }] }])
    expect(await again.deleteChat('chat2')).to.equal(true)
    expect(await again.getMedia('sent-0002')).to.equal(null)
    expect(fs.existsSync(path.join(dir, 'media', 'sent-0002.bin'))).to.equal(false)
    expect(await again.getMedia('sent-0003')).to.not.equal(null)
  })

  it('never starts over on a key that will not open', async function () {
    const store = createChatStore(dir)
    await store.saveChat('chat1', CHAT)
    // Another computer's safe storage, or a key gone from the Keychain.
    setSealerForTests({ ...fakeSafeStorage(), decryptString: () => { throw new Error('nope') } })
    const locked = createChatStore(dir)
    let error = null
    try { await locked.open() } catch (caught) { error = caught }
    expect(error?.code).to.equal('AI_CHAT_STORE_LOCKED')
    expect(await locked.saveChat('chat2', CHAT).catch((e) => e.code)).to.equal('AI_CHAT_STORE_LOCKED')
    setSealerForTests(fakeSafeStorage())
    expect(await createChatStore(dir).chat('chat1')).to.deep.equal(CHAT)
  })

  it('keeps a draft typed just before PeerSky quits', async function () {
    const store = createChatStore(dir, { stateDelay: 60000 })
    await store.update({ draft: ['chat1', 'typed at the last moment'] })
    store.flushSync()
    expect((await createChatStore(dir).open()).drafts).to.deep.equal({ chat1: 'typed at the last moment' })
  })

  it('takes the old chats in, without changing one it has', async function () {
    const store = createChatStore(dir, { stateDelay: 0 })
    await store.saveChat('chat1', [{ role: 'user', content: 'newer' }])
    const count = await store.importOld({
      current: 'chat2',
      chats: { chat1: CHAT, chat2: CHAT, 'Bad Id': CHAT, chat3: [] },
      titles: { chat2: 'Pumpernickel plans' },
      pinned: ['chat2'],
      drafts: { chat3: 'obsidianpelican' }
    })
    expect(count).to.equal(1)
    expect(await store.chat('chat1')).to.deep.equal([{ role: 'user', content: 'newer' }])
    expect(await store.chat('chat2')).to.deep.equal(CHAT)
    expect(await store.open()).to.deep.equal({ current: 'chat2', titles: { chat2: 'Pumpernickel plans' }, pinned: ['chat2'], drafts: { chat3: 'obsidianpelican' } })
  })
})

// Chromium's localStorage in LevelDB: "_" + origin + "\x00" + name, and a
// name or value led by 1 (Latin-1) or 0 (UTF-16).
function lsKey (origin, name) {
  return Buffer.concat([Buffer.from(`_${origin}\x00`, 'latin1'), Buffer.from([1]), Buffer.from(name, 'latin1')])
}
function lsValue (text) {
  return [...text].every((c) => c.charCodeAt(0) <= 0xff)
    ? Buffer.concat([Buffer.from([1]), Buffer.from(text, 'latin1')])
    : Buffer.concat([Buffer.from([0]), Buffer.from(text, 'utf16le')])
}

async function oldProfile () {
  const userData = tmp('ai-chat-upgrade')
  const dir = path.join(userData, 'Local Storage', 'leveldb')
  fs.mkdirSync(dir, { recursive: true })
  const db = new ClassicLevel(dir, { keyEncoding: 'buffer', valueEncoding: 'buffer' })
  await db.open()
  const put = (origin, name, value) => db.put(lsKey(origin, name), lsValue(value))
  await put('peersky://p2p', 'ai-chat-sid', 'chat2')
  await put('peersky://p2p', 'ai-chat-msgs-v1-chat1', JSON.stringify(CHAT))
  await put('peersky://p2p', 'ai-chat-msgs-v1-chat2', JSON.stringify([{ role: 'user', content: 'tangerinewhistle 🍊' }]))
  await put('peersky://p2p', 'ai-chat-titles', JSON.stringify({ chat1: 'Pumpernickel plans' }))
  await put('peersky://p2p', 'ai-chat-pinned', JSON.stringify(['chat1']))
  await put('peersky://p2p', 'ai-chat-draft-chat3', 'unsent obsidianpelican draft')
  // AI Chat's keys that hold nothing said, and other apps' keys, stay.
  await put('peersky://p2p', 'peersky:welcome:ai-chat', 'seen')
  await put('peersky://p2p', 'p2pmd-test-keep', 'keepme-otherapp-value')
  await put('file://', 'peersky-browser-tabs', '{"tabs":[]}')
  // A chat deleted before: its words are still in the files.
  await put('peersky://p2p', 'ai-chat-msgs-v1-gone1', JSON.stringify([{ role: 'user', content: 'Brindlecove' }]))
  await db.del(lsKey('peersky://p2p', 'ai-chat-msgs-v1-gone1'))
  await db.close()
  return { userData, dir }
}

describe('AI Chat\'s chats from before, in its page\'s localStorage', function () {
  this.timeout(20000)
  beforeEach(function () { setSealerForTests(fakeSafeStorage()) })
  afterEach(function () { setSealerForTests(undefined) })

  it('knows its old keys from the ones that stay', function () {
    for (const name of ['ai-chat-sid', 'ai-chat-msgs-v1', 'ai-chat-msgs-v1-abc123', 'ai-chat-pinned', 'ai-chat-titles', 'ai-chat-draft', 'ai-chat-draft-abc', 'ai-chat-draft-new-chat']) {
      expect(OLD_KEY.test(name), name).to.equal(true)
    }
    for (const name of ['peersky:welcome:ai-chat', 'peersky:model:ai-chat', 'peersky:ai-chat:web', 'p2pmd-client-id', 'ai-chat-other']) {
      expect(OLD_KEY.test(name), name).to.equal(false)
    }
  })

  it('reads them as the store takes them, the oldest ways of keeping too', function () {
    const old = oldChats({
      'ai-chat-sid': 'chat2',
      'ai-chat-msgs-v1': JSON.stringify([{ role: 'user', content: 'before ids' }]),
      'ai-chat-msgs-v1-chat1': JSON.stringify(CHAT),
      'ai-chat-msgs-v1-bad': 'not json',
      'ai-chat-titles': JSON.stringify({ chat1: 'Name' }),
      'ai-chat-pinned': 'not json',
      'ai-chat-draft': 'the draft before drafts had chats'
    })
    expect(old).to.deep.equal({
      current: 'chat2',
      chats: { chat1: CHAT, chat2: [{ role: 'user', content: 'before ids' }] },
      titles: { chat1: 'Name' },
      pinned: [],
      drafts: { chat2: 'the draft before drafts had chats' }
    })
  })

  it('moves them into the store at the first start, and wipes them from the files at the next', async function () {
    const { userData, dir } = await oldProfile()
    expect(onDisk(dir, 'Velkorina')).to.equal(true)

    // First start: read before the app is ready, into the store after.
    const found = upgradeBeforeReady(userData)
    expect(found['ai-chat-msgs-v1-chat2']).to.equal(JSON.stringify([{ role: 'user', content: 'tangerinewhistle 🍊' }]))
    expect(found['peersky:welcome:ai-chat']).to.equal(undefined)
    const store = createChatStore(path.join(userData, 'ai-chat'))
    expect(await importOldChats(userData, found, store)).to.equal(2)
    expect(readStep(userData)).to.equal('purge')
    expect(await store.chat('chat1')).to.deep.equal(CHAT)
    expect(await store.chat('chat2')).to.deep.equal([{ role: 'user', content: 'tangerinewhistle 🍊' }])
    expect(await store.open()).to.deep.equal({ current: 'chat2', titles: { chat1: 'Pumpernickel plans' }, pinned: ['chat1'], drafts: { chat3: 'unsent obsidianpelican draft' } })
    // Until the next start the old copies stay, so nothing is lost.
    expect(onDisk(dir, 'Velkorina')).to.equal(true)

    // Next start: deleted and the files rewritten.
    expect(upgradeBeforeReady(userData)).to.equal(null)
    expect(readStep(userData)).to.equal('done')
    for (const word of ['Velkorina', 'Quillhaven', 'Farnum', 'tangerinewhistle', 'Pumpernickel', 'obsidianpelican', 'Brindlecove']) {
      expect(onDisk(userData, word), word).to.equal(false)
    }
    const db = new ClassicLevel(dir, { keyEncoding: 'buffer', valueEncoding: 'buffer' })
    await db.open()
    const left = []
    for await (const [key] of db.iterator()) left.push(key.toString('latin1').split('\x00').join('|').split('\x01').join('|'))
    await db.close()
    expect(left).to.deep.equal(['_file://||peersky-browser-tabs', '_peersky://p2p||p2pmd-test-keep', '_peersky://p2p||peersky:welcome:ai-chat'])
    // And never again.
    let ran = false
    upgradeBeforeReady(userData, { run: () => { ran = true; return { ok: true } } })
    expect(ran).to.equal(false)
  })

  it('leaves the old copies when the folder is held, and tries again next time', async function () {
    const { userData, dir } = await oldProfile()
    const db = new ClassicLevel(dir)
    await db.open()
    const lines = []
    try {
      expect(upgradeBeforeReady(userData, { log: (line) => lines.push(line) })).to.equal(null)
    } finally {
      await db.close()
    }
    expect(readStep(userData)).to.equal(null)
    expect(lines[0]).to.match(/^AI Chat's old chats were not read this time/)
    writeStep(userData, 'purge')
    const again = new ClassicLevel(dir)
    await again.open()
    try {
      upgradeBeforeReady(userData)
    } finally {
      await again.close()
    }
    expect(readStep(userData)).to.equal('purge')
    expect(onDisk(dir, 'Velkorina')).to.equal(true)
  })

  it('marks a new profile done without starting a worker', function () {
    const userData = tmp('ai-chat-new')
    let ran = false
    expect(upgradeBeforeReady(userData, { run: () => { ran = true } })).to.equal(null)
    expect(ran).to.equal(false)
    expect(JSON.parse(fs.readFileSync(path.join(userData, UPGRADE_FILE), 'utf8'))).to.deep.equal({ step: 'done' })
  })

  it('goes on when the worker cannot answer, and nothing stops', function () {
    const reply = runWorkerSync({ dirs: [], mode: 'read' }, { workerPath: path.join(ROOT, 'test', 'llm', 'no-such-worker.js'), waitMs: 500 })
    expect(reply).to.deep.equal({ ok: false, error: 'took too long' })
  })
})

describe('AI Chat\'s store, from the page', function () {
  const NORMAL = { name: 'normal' }
  const INCOGNITO = { name: 'incognito' }

  async function loadIpc (settings = { llm: { enabled: true } }) {
    const userData = tmp('ai-chat-ipc')
    const handlers = new Map()
    const env = { settings }
    await esmock.strict('../../src/llm/chat-store-ipc.js', {
      '../../src/settings-manager.js': { default: { get settings () { return env.settings } } },
      '../../src/session.js': { getIncognitoSession: () => INCOGNITO },
      '../../src/backup/sealed-file.js': { ...sealedFile }
    }, {
      electron: {
        app: { getPath: () => userData, on: () => {} },
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }
      }
    })
    const call = (url, channel, arg, session = NORMAL) => handlers.get(channel)({ senderFrame: url === null ? null : { url }, sender: { session } }, arg)
    call.env = env
    call.userData = userData
    return call
  }

  const AI_CHAT = 'peersky://p2p/ai-chat/'
  const CHANNELS = ['ai-chat-store-open', 'ai-chat-store-chat', 'ai-chat-store-save', 'ai-chat-store-delete', 'ai-chat-store-update', 'ai-chat-media-put', 'ai-chat-media-get']

  beforeEach(function () { setSealerForTests(fakeSafeStorage()) })
  afterEach(function () { setSealerForTests(undefined) })

  it('answers AI Chat alone', async function () {
    const call = await loadIpc()
    expect(await call(AI_CHAT, 'ai-chat-store-save', { id: 'chat1', messages: CHAT })).to.deep.equal({ ok: true })
    expect(await call(`${AI_CHAT}index.html`, 'ai-chat-store-chat', 'chat1')).to.deep.equal(CHAT)
    for (const url of ['peersky://p2p/p2pmd/', 'peersky://p2p/ai-chatx/', 'peersky://settings/', 'peersky://myapps/ai-chat/', 'https://ai-chat.example/', 'file:///ai-chat/', null]) {
      for (const channel of CHANNELS) {
        let error = null
        try { await call(url, channel, 'chat1') } catch (caught) { error = caught }
        expect(error?.message, `${channel} from ${url}`).to.equal('Forbidden')
      }
    }
  })

  it('keeps nothing for an incognito window and shows it nothing kept', async function () {
    const call = await loadIpc()
    await call(AI_CHAT, 'ai-chat-store-save', { id: 'chat1', messages: CHAT })
    expect(await call(AI_CHAT, 'ai-chat-store-chat', 'chat1', INCOGNITO)).to.equal(null)
    expect((await call(AI_CHAT, 'ai-chat-store-open', undefined, INCOGNITO)).incognito).to.equal(true)
    expect(await call(AI_CHAT, 'ai-chat-store-save', { id: 'chat2', messages: CHAT }, INCOGNITO)).to.deep.equal({ ok: false, reason: 'incognito' })
    expect(await call(AI_CHAT, 'ai-chat-store-update', { draft: ['chat2', 'x'] }, INCOGNITO)).to.deep.equal({ ok: false, reason: 'incognito' })
    expect(await call(AI_CHAT, 'ai-chat-store-chat', 'chat2')).to.equal(null)
  })

  it('keeps nothing new while AI is off, and still lets a chat go', async function () {
    const call = await loadIpc()
    await call(AI_CHAT, 'ai-chat-store-save', { id: 'chat1', messages: CHAT })
    call.env.settings = { llm: { enabled: false } }
    expect(await call(AI_CHAT, 'ai-chat-store-save', { id: 'chat2', messages: CHAT })).to.deep.equal({ ok: false, reason: 'ai_off' })
    expect(await call(AI_CHAT, 'ai-chat-store-update', { draft: ['chat2', 'x'] })).to.deep.equal({ ok: false, reason: 'ai_off' })
    expect(await call(AI_CHAT, 'ai-chat-media-put', { record: { id: 'abcd-1', kind: 'image' }, type: 'image/png', bytes: Buffer.from('x') })).to.deep.equal({ ok: false, reason: 'ai_off' })
    expect(await call(AI_CHAT, 'ai-chat-store-update', { draft: ['chat1', null] })).to.deep.equal({ ok: true })
    expect(await call(AI_CHAT, 'ai-chat-store-delete', 'chat1')).to.deep.equal({ ok: true })
    expect(await call(AI_CHAT, 'ai-chat-store-chat', 'chat1')).to.equal(null)
  })

  it('takes nothing that is not as it should be', async function () {
    const call = await loadIpc()
    expect(await call(AI_CHAT, 'ai-chat-store-save', null)).to.deep.equal({ ok: false, reason: 'invalid' })
    expect(await call(AI_CHAT, 'ai-chat-store-save', { id: '../../llm', messages: CHAT })).to.deep.equal({ ok: false, reason: 'invalid' })
    expect(await call(AI_CHAT, 'ai-chat-store-delete', { id: 'chat1' })).to.deep.equal({ ok: false, reason: 'invalid' })
    expect(await call(AI_CHAT, 'ai-chat-store-chat', { toString: () => 'chat1' })).to.equal(null)
    expect(await call(AI_CHAT, 'ai-chat-media-get', 42)).to.equal(null)
    expect(await call(AI_CHAT, 'ai-chat-media-put', 'x')).to.deep.equal({ ok: false, reason: 'invalid' })
    expect(fs.existsSync(path.join(call.userData, 'llm'))).to.equal(false)
  })
})

describe('AI Chat\'s page', function () {
  const page = fs.readFileSync(path.join(ROOT, 'src/pages/p2p/ai-chat/llm-chat.js'), 'utf8')
  const media = fs.readFileSync(path.join(ROOT, 'src/pages/p2p/ai-chat/media.js'), 'utf8')
  const preload = fs.readFileSync(path.join(ROOT, 'src/pages/unified-preload.js'), 'utf8')

  it('keeps no chat in its own storage', function () {
    expect(page).to.not.match(/localStorage|indexedDB|sessionStorage/)
    // Its old database is only read, to move what it holds, and deleted.
    expect(media).to.not.include('.objectStore(STORE).put({')
  })

  // IndexedDB as Chromium gives it, as far as moveOldMedia uses it: every
  // step is written down, so the order the old database goes in is seen.
  function fakeIndexedDB (records) {
    const steps = []
    let written = 0
    const dbs = new Map([['ai-chat-media', records]])
    const done = (req, result) => setTimeout(() => { req.result = result; req.onsuccess?.() })
    const database = (name) => ({
      objectStoreNames: { contains: () => true },
      transaction () {
        const tx = {
          objectStore: () => ({
            getAll () { steps.push(`read ${name}`); const req = {}; done(req, [...dbs.get(name)]); return req },
            put (value, key) { tx.bytes += value.length; const req = {}; done(req, key); return req }
          }),
          bytes: 0
        }
        setTimeout(() => {
          if (tx.bytes) steps.push(`write ${name}`)
          written += tx.bytes
          tx.oncomplete?.()
        })
        return tx
      },
      createObjectStore: () => steps.push(`make ${name}`),
      close: () => steps.push(`close ${name}`)
    })
    return {
      steps,
      written: () => written,
      databases: async () => [...dbs.keys()].map((name) => ({ name })),
      open (name) {
        steps.push(`open ${name}`)
        const req = {}
        setTimeout(() => {
          if (!dbs.has(name)) {
            dbs.set(name, [])
            req.result = database(name)
            req.onupgradeneeded?.()
          }
          req.result = database(name)
          req.onsuccess?.()
        })
        Object.defineProperty(req, 'transaction', { get: () => ({ abort () {} }) })
        return req
      },
      deleteDatabase (name) { steps.push(`delete ${name}`); dbs.delete(name); const req = {}; done(req); return req }
    }
  }

  it('hands its old pictures to PeerSky, then deletes their database so LevelDB writes its files again', async function () {
    const { moveOldMedia } = await import('../../src/pages/p2p/ai-chat/media.js')
    const picture = { id: 'abcd-1234', kind: 'image', prompt: 'a lighthouse named Brindlecove', type: 'image/png', at: 5, blob: new Blob(['png']) }
    const idb = fakeIndexedDB([picture, { id: 'bad', kind: 'video' }])
    const kept = []
    const keep = { putMedia: async (args) => { kept.push(args); return { ok: true } } }
    expect(await moveOldMedia({ indexedDB: idb, keep, settle: 0, wait: true })).to.equal(1)
    expect(kept.map((k) => [k.record, k.type, k.at, Buffer.from(k.bytes).toString()])).to.deep.equal([[{ id: 'abcd-1234', kind: 'image', prompt: 'a lighthouse named Brindlecove' }, 'image/png', 5, 'png']])
    // More than LevelDB keeps in memory (4 MB in Chromium) goes to a database
    // made for it, so the old records are in a file; deleting the old
    // database then writes that file again without them.
    const steps = idb.steps.filter((step, i) => step !== idb.steps[i - 1])
    expect(steps).to.deep.equal(['open ai-chat-media', 'read ai-chat-media', 'close ai-chat-media', 'open ai-chat-tidy', 'make ai-chat-tidy', 'write ai-chat-tidy', 'close ai-chat-tidy', 'delete ai-chat-tidy', 'delete ai-chat-media'])
    expect(idb.written()).to.be.at.least(8 * 1024 * 1024)
    // Gone, so it is not looked at again.
    expect(await moveOldMedia({ indexedDB: idb, keep, settle: 0, wait: true })).to.equal(0)
  })

  it('keeps its old pictures where they are while PeerSky does not take them', async function () {
    const { moveOldMedia } = await import('../../src/pages/p2p/ai-chat/media.js')
    const idb = fakeIndexedDB([{ id: 'abcd-1234', kind: 'image', type: 'image/png', at: 5, blob: new Blob(['png']) }])
    expect(await moveOldMedia({ indexedDB: idb, keep: { putMedia: async () => ({ ok: false, reason: 'ai_off' }) } })).to.equal(0)
    expect(idb.steps).to.deep.equal(['open ai-chat-media', 'read ai-chat-media', 'close ai-chat-media'])
  })

  it('gets the store from the preload, as AI Chat alone does', function () {
    expect(preload.match(/exposeInMainWorld\('aiChatStore'/g)).to.have.length(1)
    expect(preload).to.match(/if \(isAiChatApp\) \{\s*const chatId[^\n]*\n\s*contextBridge\.exposeInMainWorld\('aiChatStore'/)
  })

  it('shows what it read at once and sends each change', async function () {
    const sent = []
    const api = {
      open: async () => ({ current: 'chat1', titles: { chat1: 'Name' }, pinned: ['chat1'], drafts: { chat1: 'draft' } }),
      chat: async (id) => { sent.push(['chat', id]); return id === 'chat1' ? CHAT : null },
      save: async (id, messages) => { sent.push(['save', id, messages.length]); return { ok: true } },
      remove: async (id) => { sent.push(['remove', id]); return { ok: true } },
      update: async (change) => { sent.push(['update', change]); return { ok: true } }
    }
    const store = createStore(api)
    await store.open()
    expect([store.current, store.titles(), [...store.pinned()], store.draft('chat1')]).to.deep.equal(['chat1', { chat1: 'Name' }, ['chat1'], 'draft'])
    expect(await store.chat('chat1')).to.deep.equal(CHAT)
    expect(await store.chat('chat1')).to.deep.equal(CHAT)
    expect(await store.chat('none')).to.deep.equal([])
    store.setDraft('chat1', 'draft')
    store.setDraft('chat1', 'more')
    store.saveChat('chat2', CHAT)
    expect(store.cached('chat2')).to.equal(CHAT)
    await store.deleteChat('chat1')
    expect([store.current, store.titles(), [...store.pinned()], store.draft('chat1')]).to.deep.equal([null, {}, [], ''])
    // What the page does as a deleted chat leaves keeps nothing for it.
    store.setDraft('chat1', 'left in the box')
    expect(store.draft('chat1')).to.equal('')
    expect(sent).to.deep.equal([['chat', 'chat1'], ['chat', 'none'], ['update', { draft: ['chat1', 'more'] }], ['save', 'chat2', 2], ['remove', 'chat1']])
  })

  it('says once it has read the drafts, for a part of the page that did not ask for them', async function () {
    let answer
    const store = createStore({ open: () => new Promise((resolve) => { answer = resolve }) })
    let read = false
    store.opened.then(() => { read = true })
    const opening = store.open()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(read).to.equal(false)
    answer({ drafts: { chat1: 'what I typed' } })
    await store.opened
    // By then the drafts are there to read.
    expect(store.draft('chat1')).to.equal('what I typed')
    await opening
    // With no store at all, it settles all the same.
    const none = createStore(null)
    await none.open()
    await none.opened
  })

  // A new chat with only a draft in it, on screen as PeerSky quit: AI Chat
  // starts a new chat in its place, and the draft was left under the old id.
  it('brings the draft of a chat not sent yet back in the new chat AI Chat starts after a restart', async function () {
    const sent = []
    const store = createStore({
      open: async () => ({ current: 'old1', drafts: { old1: 'typed before quitting' } }),
      update: async (change) => { sent.push(change); return { ok: true } }
    })
    await store.open()
    store.moveDraft('old1', 'new1')
    expect([store.draft('old1'), store.draft('new1')]).to.deep.equal(['', 'typed before quitting'])
    expect(sent).to.deep.equal([{ draft: ['new1', 'typed before quitting'] }, { draft: ['old1', null] }])
    // Nothing to move, or to itself: nothing changes.
    store.moveDraft('none', 'new2')
    store.moveDraft('new1', 'new1')
    expect(sent).to.have.length(2)
    expect(store.draft('new1')).to.equal('typed before quitting')
    // The page does it once, as it starts that new chat.
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('if (!currentSessionId) {\n    startNewSession();')
    expect(page).to.include('if (savedSid) store.moveDraft(savedSid, currentSessionId);\n  }\n  showDraft(loadDraft(currentSessionId));')
  })

  it('keeps nothing, and breaks nothing, with no store', async function () {
    const store = createStore(null)
    await store.open()
    store.setDraft('chat1', 'x')
    expect(await store.chat('chat1')).to.deep.equal([])
    expect(await store.saveChat('chat1', CHAT)).to.equal(null)
  })
})
