// AI Chat's agents are kept by PeerSky, next to its chats and sealed the
// same way (src/llm/agents/store.js): nothing of an agent, its chats, its
// dropped files or what it remembers is readable on the disk, each agent's
// memory is its own, and Forget, Delete and Clear memory really remove.

import { expect } from 'chai'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import * as sealedFile from '../../src/backup/sealed-file.js'
import { LIMITS, cleanChat, cleanIndex, createAgentStore, isAgentId } from '../../src/llm/agents/store.js'
import { fakeSafeStorage, onDisk, tmp } from './fixtures/agents/stub.js'

const { setSealerForTests } = sealedFile

const READING = {
  name: 'Reading list',
  picture: '📚',
  instructions: 'Keep my reading list in the P2PMD note Reading. Velkorina is my cousin.',
  tools: { readPages: true, readNotes: true, writeNotes: true },
  starters: ['Add this link'],
  style: { kind: 'short' }
}

describe('the agent store', function () {
  let dir
  beforeEach(function () {
    setSealerForTests(fakeSafeStorage())
    dir = tmp('agents')
  })
  afterEach(function () {
    setSealerForTests(undefined)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('comes with the two starting agents, once: one that was deleted never comes back', async function () {
    const store = createAgentStore(dir)
    expect((await store.list()).map((a) => a.id).sort()).to.deep.equal(['notes-helper', 'researcher'])
    expect(await store.remove('researcher')).to.equal(true)
    expect((await store.list()).map((a) => a.id)).to.deep.equal(['notes-helper'])
    // PeerSky restarts.
    const again = createAgentStore(dir)
    expect((await again.list()).map((a) => a.id)).to.deep.equal(['notes-helper'])
    await again.remove('notes-helper')
    expect(await createAgentStore(dir).list()).to.deep.equal([])
  })

  it('keeps an agent with every field, and gives it back after a restart', async function () {
    const store = createAgentStore(dir)
    const saved = await store.save({
      ...READING,
      knows: [{ kind: 'note', name: 'Reading' }, { kind: 'link', url: 'https://example.com/list' }, { kind: 'drive', drive: 'a'.repeat(52), name: 'Docs', path: '/specs/' }, { kind: 'file', name: 'plan.txt' }],
      ask: { writeNotes: 'own' },
      model: { kind: 'device' },
      memory: false,
      style: { kind: 'custom', text: 'Always end with a checklist' }
    }, { files: [{ name: 'plan.txt', text: 'The plan is tangerinewhistle.' }] })
    expect(isAgentId(saved.id)).to.equal(true)
    const read = await createAgentStore(dir).get(saved.id)
    expect(read).to.deep.equal(saved)
    expect(read).to.include({ name: 'Reading list', picture: '📚', memory: false })
    expect(read.tools).to.deep.equal({ webSearch: false, readPages: true, readNotes: true, writeNotes: true, openTabs: false })
    expect(read.ask).to.deep.equal({ writeNotes: 'own' })
    expect(read.model).to.deep.equal({ kind: 'device' })
    expect(read.style).to.deep.equal({ kind: 'custom', text: 'Always end with a checklist' })
    expect(read.knows.map((k) => k.kind)).to.deep.equal(['note', 'link', 'drive', 'file'])
    const file = read.knows.find((k) => k.kind === 'file')
    expect(await store.file(saved.id, file.id)).to.deep.equal({ name: 'plan.txt', text: 'The plan is tangerinewhistle.' })
  })

  it('writes nothing readable to the disk: not the instructions, a chat, a dropped file or a memory', async function () {
    const store = createAgentStore(dir)
    const agent = await store.save({ ...READING, knows: [{ kind: 'file', name: 'plan.txt' }] }, { files: [{ name: 'plan.txt', text: 'tangerinewhistle' }] })
    await store.saveChat(agent.id, 'chat1', { messages: [{ role: 'user', content: 'my locker word is quillhaven' }], model: [{ role: 'user', content: 'quillhaven again' }], run: { v: 1, messages: [{ role: 'tool', content: 'farnumsecret' }] } }, { title: 'A quillhaven chat' })
    await store.remember(agent.id, 'the person likes saffronbread', 'chat1')
    for (const word of ['Velkorina', 'Reading list', 'tangerinewhistle', 'quillhaven', 'farnumsecret', 'saffronbread', 'plan.txt']) {
      expect(onDisk(dir, word), word).to.equal(false)
    }
    expect(sealedFile.isSealedText(fs.readFileSync(path.join(dir, 'key.json'), 'utf8'))).to.equal(true)
    // And all of it reads back.
    const chat = await createAgentStore(dir).chat(agent.id, 'chat1')
    expect(chat.messages[0].content).to.equal('my locker word is quillhaven')
    expect(chat.run.messages[0].content).to.equal('farnumsecret')
    expect(chat.title).to.equal('A quillhaven chat')
  })

  it('does not open a file moved to another agent\'s or chat\'s name', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    const b = await store.save({ ...READING, name: 'Other' })
    await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'for a only' }] })
    await store.saveChat(b.id, 'chat2', { messages: [{ role: 'user', content: 'for b' }] })
    fs.copyFileSync(path.join(dir, 'chats', 'chat1.bin'), path.join(dir, 'chats', 'chat2.bin'))
    expect(await createAgentStore(dir).chat(b.id, 'chat2')).to.equal(null)
    // A chat is read only through its own agent, and never written over by another.
    expect(await store.chat(b.id, 'chat1')).to.equal(null)
    expect(await store.saveChat(b.id, 'chat1', { messages: [{ role: 'user', content: 'mine now' }] })).to.equal(false)
    expect((await store.chat(a.id, 'chat1')).messages[0].content).to.equal('for a only')
  })

  it('keeps each agent\'s memory apart, and Forget deletes it', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    const b = await store.save({ ...READING, name: 'Other' })
    await store.remember(a.id, 'a remembers the lighthouse', 'c1')
    await store.remember(b.id, 'b remembers the orchard', 'c2')
    expect((await store.memory(a.id)).map((l) => l.text)).to.deep.equal(['a remembers the lighthouse'])
    expect((await store.memory(b.id)).map((l) => l.text)).to.deep.equal(['b remembers the orchard'])
    expect(await store.forget(a.id)).to.equal(true)
    expect(await store.memory(a.id)).to.deep.equal([])
    expect(fs.existsSync(path.join(dir, 'memory', `${a.id}.bin`))).to.equal(false)
    expect((await store.memory(b.id)).length).to.equal(1)
  })

  it('remembers nothing for an agent whose memory is off', async function () {
    const store = createAgentStore(dir)
    const a = await store.save({ ...READING, memory: false })
    expect(await store.remember(a.id, 'should not be kept', 'c1')).to.equal(false)
    expect(await store.memory(a.id)).to.deep.equal([])
  })

  it('deletes an agent with its chats, its memory, its files and its saved runs', async function () {
    const store = createAgentStore(dir)
    const a = await store.save({ ...READING, knows: [{ kind: 'file', name: 'plan.txt' }] }, { files: [{ name: 'plan.txt', text: 'x' }] })
    await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'hi' }], run: { v: 1 } })
    await store.remember(a.id, 'a line', 'chat1')
    expect(await store.remove(a.id)).to.equal(true)
    expect(await store.get(a.id)).to.equal(null)
    expect(await store.chat(a.id, 'chat1')).to.equal(null)
    for (const folder of ['chats', 'memory', path.join('files', a.id)]) {
      const at = path.join(dir, folder)
      expect(fs.existsSync(at) ? fs.readdirSync(at) : [], folder).to.deep.equal([])
    }
    // A run that ends after the delete does not bring the chat back.
    expect(await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'late' }] })).to.equal(false)
  })

  it('Clear memory deletes every agent\'s chats, saved runs and memory, and keeps the agents', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'hi' }], run: { v: 1 } })
    await store.saveChat('researcher', 'chat2', { messages: [{ role: 'user', content: 'find' }] })
    await store.remember(a.id, 'a line', 'chat1')
    expect(await store.clearMemory()).to.equal(true)
    const list = await store.list()
    expect(list.map((x) => x.name).sort()).to.deep.equal(['Notes helper', 'Reading list', 'Researcher'])
    expect(list.every((x) => x.chats.length === 0)).to.equal(true)
    expect(await store.chat(a.id, 'chat1')).to.equal(null)
    expect(await store.memory(a.id)).to.deep.equal([])
    expect(fs.existsSync(path.join(dir, 'chats'))).to.equal(false)
    // A run still on its way when memory was cleared does not bring its chat back.
    expect(await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'late' }] })).to.equal(false)
    expect((await store.get(a.id)).instructions).to.include('Velkorina')
  })

  it('refuses what is not an agent, an id that is not one, and anything past its limits', async function () {
    const store = createAgentStore(dir)
    for (const bad of [{}, { name: '' }, { name: 'x'.repeat(61) }, { name: 'ok', instructions: 'y'.repeat(8001) }, { name: 'ok', picture: 'not a picture' }]) {
      let error = null
      await store.save(bad).catch((e) => { error = e })
      expect(error?.code, JSON.stringify(bad).slice(0, 40)).to.equal('ERR_BAD_AGENT')
    }
    const a = await store.save(READING)
    expect(await store.chat(a.id, '../../key')).to.equal(null)
    expect(await store.saveChat(a.id, '../escape', { messages: [] })).to.equal(false)
    expect(await store.saveChat(a.id, 'incognito-1', { messages: [] })).to.equal(false)
    expect(await store.saveChat('../x', 'chat1', { messages: [] })).to.equal(false)
    expect(await store.remove('../x')).to.equal(false)
    expect(await store.file(a.id, '../../key')).to.equal(null)
    expect(await store.saveChat(a.id, 'big', { messages: [{ role: 'user', content: 'x'.repeat(LIMITS.chatBytes) }] })).to.equal(false)
    expect(cleanChat({ messages: 'no' })).to.equal(null)
    expect(cleanChat({ messages: new Array(LIMITS.messages + 1).fill({}) })).to.equal(null)
    expect(fs.existsSync(path.join(dir, '..', 'escape.bin'))).to.equal(false)
    // A dropped file is cut to the limit, and a file named with no text is not kept.
    const b = await store.save({ ...READING, knows: [{ kind: 'file', name: 'big.txt' }, { kind: 'file', name: 'ghost.txt' }] }, { files: [{ name: 'big.txt', text: 'z'.repeat(LIMITS.fileChars + 10) }] })
    expect(b.knows.map((k) => k.name)).to.deep.equal(['big.txt'])
    expect((await store.file(b.id, b.knows[0].id)).text.length).to.equal(LIMITS.fileChars)
  })

  it('keeps at most a set number of agents, and of chats for one agent', async function () {
    const store = createAgentStore(dir, { defaults: [] })
    for (let i = 0; i < LIMITS.agents; i++) await store.save({ name: `Agent ${i}` })
    let error = null
    await store.save({ name: 'One more' }).catch((e) => { error = e })
    expect(error?.code).to.equal('ERR_TOO_MANY')
    let at = 1000
    const timed = createAgentStore(tmp('agents-chats'), { defaults: [], now: () => at++ })
    const a = await timed.save({ name: 'Busy' })
    for (let i = 0; i < LIMITS.chats + 3; i++) await timed.saveChat(a.id, `chat${i}`, { messages: [{ role: 'user', content: String(i) }] })
    const chats = (await timed.list())[0].chats
    expect(chats.length).to.equal(LIMITS.chats)
    expect(chats[0].id).to.equal(`chat${LIMITS.chats + 2}`)
    expect(await timed.chat(a.id, 'chat0')).to.equal(null)
    fs.rmSync(timed.dir, { recursive: true, force: true })
  })

  it('drops what a damaged index holds wrong, and never reads an agent the SDK would refuse', function () {
    const index = cleanIndex({ seeded: true, agents: { good: { agent: { name: 'Good' }, at: 5, chats: { c1: { at: 1, title: 't' }, '../x': { at: 1 } }, files: { nope: { name: 'x' } } }, 'BAD ID': { agent: { name: 'x' } }, bad: { agent: { name: '' } }, worse: 'text' } })
    expect(Object.keys(index.agents)).to.deep.equal(['good'])
    expect(index.agents.good.chats).to.deep.equal({ c1: { at: 1, title: 't' } })
    expect(index.agents.good.files).to.deep.equal({})
    expect(cleanIndex(null)).to.deep.equal({ v: 1, seeded: false, agents: {}, madeNotes: [] })
  })

  it('will not open with another computer\'s safe storage, and makes no new key over the old one', async function () {
    const store = createAgentStore(dir)
    await store.save(READING)
    const key = fs.readFileSync(path.join(dir, 'key.json'), 'utf8')
    setSealerForTests({ ...fakeSafeStorage(), decryptString: () => { throw new Error('Not this computer') } })
    let error = null
    await createAgentStore(dir).list().catch((e) => { error = e })
    expect(error?.code).to.equal('AI_AGENTS_LOCKED')
    expect(fs.readFileSync(path.join(dir, 'key.json'), 'utf8')).to.equal(key)
  })

  it('keeps the notes an agent made, for "Don\'t ask"', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    expect(await store.addOwnNote(a.id, 'Reading')).to.equal(true)
    expect(await store.addOwnNote(a.id, 'Reading')).to.equal(true)
    expect((await createAgentStore(dir).get(a.id)).ownNotes).to.deep.equal(['Reading'])
    expect(await store.addOwnNote('nobody', 'Reading')).to.equal(false)
  })

  it('keeps the notes agents made by a hash of each one\'s key, the newest few hundred', async function () {
    const hash = (n) => crypto.createHash('sha256').update(String(n)).digest('hex')
    const store = createAgentStore(dir)
    // Asking makes nothing on the disk.
    expect(await store.isNoteMade(hash(1))).to.equal(false)
    expect(fs.existsSync(path.join(dir, 'key.json'))).to.equal(false)
    expect(await store.noteMade(hash(1))).to.equal(true)
    expect(await store.noteMade(hash(1))).to.equal(true)
    // Only a hash: never a note's key, which opens the note.
    for (const bad of [`hs://s000${'a'.repeat(64)}`, hash(2).toUpperCase(), hash(2).slice(1), '', null, 5]) expect(await store.noteMade(bad)).to.equal(false)
    // PeerSky restarts.
    const again = createAgentStore(dir)
    expect(await again.isNoteMade(hash(1))).to.equal(true)
    expect(await again.isNoteMade(hash(2))).to.equal(false)
    expect(await again.isNoteMade(`hs://s000${'a'.repeat(64)}`)).to.equal(false)
    // A damaged index keeps the newest it can read, each once.
    const many = Array.from({ length: LIMITS.madeNotes + 5 }, (_, n) => hash(n))
    const index = cleanIndex({ madeNotes: [hash(0), 'not a hash', 7, ...many] })
    expect(index.madeNotes).to.deep.equal(many.slice(-LIMITS.madeNotes))
    expect(cleanIndex({ madeNotes: 'x' }).madeNotes).to.deep.equal([])
  })

  it('keeps the links a site in an answer was published to, through the saves of a run that started before', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    const site = '```html\n<!DOCTYPE html><html><body><h1>Bakery</h1></body></html>\n```'
    const question = { role: 'user', content: 'Make a site for my bakery' }
    const answer = { role: 'assistant', steps: [], content: site }
    await store.saveChat(a.id, 'chat1', { messages: [question, answer] })
    const link = { url: 'hyper://abc/bakery/', title: 'Bakery' }
    expect(await store.saveSite(a.id, 'chat1', 1, { links: [link, { url: 'javascript:alert(1)' }, { url: 'https://example.com/' }] })).to.equal(true)
    expect((await store.chat(a.id, 'chat1')).messages[1].site).to.deep.equal({ links: [link] })
    // A run of the next message starts from the chat as it is now, and the
    // site is published again while it runs.
    const shown = (await store.chat(a.id, 'chat1')).messages
    const again = { url: 'hyper://abc/bakery-2/', title: 'Bakery again' }
    expect(await store.saveSite(a.id, 'chat1', 1, { links: [link, again] })).to.equal(true)
    await store.saveChat(a.id, 'chat1', { messages: [...shown, { role: 'user', content: 'Thanks' }, { role: 'assistant', steps: [], content: '', stopped: 'run' }] })
    await store.saveChat(a.id, 'chat1', { messages: [...shown, { role: 'user', content: 'Thanks' }, { role: 'assistant', steps: [], content: 'You are welcome.' }] })
    expect((await createAgentStore(dir).chat(a.id, 'chat1')).messages.map((m) => m.site || null)).to.deep.equal([null, { links: [link, again] }, null, null])
    // An answer asked again has other words: the links went with the old one.
    await store.saveChat(a.id, 'chat1', { messages: [question, { role: 'assistant', steps: [], content: 'A new site.' }] })
    expect((await store.chat(a.id, 'chat1')).messages[1].site).to.equal(undefined)
    expect(onDisk(dir, 'hyper://abc')).to.equal(false)
  })

  it('keeps site links only on an answer that holds a site, in a chat of that agent', async function () {
    const store = createAgentStore(dir)
    const a = await store.save(READING)
    const b = await store.save({ ...READING, name: 'Other' })
    const site = { links: [{ url: 'ipfs://bafy/', title: '' }] }
    await store.saveChat(a.id, 'chat1', { messages: [{ role: 'user', content: 'Make a site' }, { role: 'assistant', steps: [], content: 'I cannot.' }, { role: 'user', content: 'Again' }, { role: 'assistant', steps: [], content: '```html\n<html><body>Hi</body></html>\n```' }] })
    for (const [agent, chat, at, value] of [[a.id, 'chat1', 0, site], [a.id, 'chat1', 1, site], [a.id, 'chat1', 9, site], [a.id, 'chat1', -1, site], [a.id, 'chat1', 1.5, site], [a.id, 'chat1', 3, { links: [{ url: 'file:///etc/passwd' }] }], [a.id, 'chat2', 3, site], [b.id, 'chat1', 3, site], ['nobody', 'chat1', 3, site]]) {
      expect(await store.saveSite(agent, chat, at, value), `${agent} ${chat} ${at}`).to.equal(false)
    }
    expect((await store.chat(a.id, 'chat1')).messages.some((m) => m.site)).to.equal(false)
    expect(await store.saveSite(a.id, 'chat1', 3, site)).to.equal(true)
  })
})
