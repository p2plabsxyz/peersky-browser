// AI Chat answers questions about PeerSky from PeerSky's own docs
// (src/llm/help.js): the sections that match a question go to the model with
// it, for AI Chat only, and only for a question about PeerSky.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import http from 'http'
import os from 'os'
import path from 'path'
import { promises as fs, readFileSync, existsSync } from 'fs'
import { fileURLToPath } from 'url'
import esmock from 'esmock'
import { minimatch } from 'minimatch'
import { todayLine, withToday } from '@p2plabs/peer-llm/web'
import {
  DOCS_INTRO,
  HELP_SOURCES,
  asksAboutPeersky,
  MAX_DOCS_BYTES,
  MAX_FILE_BYTES,
  SHORT_ANSWERS,
  estimateTokens,
  loadHelpIndex,
  searchHelp,
  splitSections,
  withPeerskyHelp
} from '../../src/llm/help.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SLIDES = 'how does P2PMD work, tell me the steps to create slides'
const SYSTEM = 'You are PeerSky, the built-in assistant of the PeerSky Browser.'
const AI_CHAT = 'peersky://p2p/ai-chat/'

function chat (question, before = []) {
  return [{ role: 'system', content: SYSTEM }, ...before, { role: 'user', content: question }]
}

// What withPeerskyHelp added after the page's own system message.
function added (messages) {
  const content = messages[0].content
  expect(content.startsWith(SYSTEM + '\n\n')).to.equal(true)
  return content.slice(SYSTEM.length + 2)
}

async function tempRoot (files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'peersky-help-'))
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await fs.writeFile(path.join(root, file), text)
  }
  return root
}

describe('PeerSky help in AI Chat: the docs', function () {
  it('reads only docs that ship with the app, and none written for working on PeerSky', function () {
    const { build } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    for (const { file } of HELP_SOURCES) {
      expect(existsSync(path.join(ROOT, file)), file).to.equal(true)
      expect(build.files.some((pattern) => minimatch(file, pattern, { dot: true })), `${file} in build.files`).to.equal(true)
    }
    const files = HELP_SOURCES.map((s) => s.file)
    for (const developerOnly of ['docs/Testing.md', 'docs/Logging.md']) expect(files).to.not.include(developerOnly)
  })

  it('picks the help\'s slides steps, then the slides section of P2PMD\'s README, for a question about slides', async function () {
    const picks = searchHelp(await loadHelpIndex(ROOT), SLIDES)
    expect(picks[0].label).to.equal('PeerSky help > P2PMD: slides, export and publish')
    expect(picks[0].text).to.include('"View as Slides"')
    const slides = picks.find((p) => p.label === 'P2PMD > Features > Slides Mode')
    expect(slides, picks.map((p) => p.label).join(', ')).to.not.equal(undefined)
    expect(slides.text).to.include('`---` to separate slides')
    // All about P2PMD: its steps or its README.
    expect(picks.every((p) => p.file === 'src/pages/p2p/p2pmd/README.md' || p.label.startsWith('PeerSky help > P2PMD'))).to.equal(true)

    const text = added(await withPeerskyHelp(chat(SLIDES), { root: ROOT }))
    expect(text.startsWith(SHORT_ANSWERS + '\n\n' + DOCS_INTRO)).to.equal(true)
    expect(text).to.include('P2PMD: slides, export and publish:')
    expect(text).to.include('P2PMD docs, part "Slides Mode":')
    expect(text).to.include('<!-- Speaker notes: Introduce yourself and topic -->')
  })

  // "What was the last thing we worked on in P2PMD?" is answered from
  // memory: the P2PMD docs only led a small model away from it.
  it('leaves the docs out when AI Chat asks, and still asks for short answers', async function () {
    const text = added(await withPeerskyHelp(chat(SLIDES), { root: ROOT, docs: false }))
    expect(text).to.equal(SHORT_ANSWERS)
    const src = readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(src).to.include('const messages = await withPeerskyHelp(rest.messages, { contextTokens, answerTokens: rest.maxTokens ?? DEFAULT_MAX_TOKENS, docs: docs !== false })')
  })

  it('finds the docs for what people ask about PeerSky', async function () {
    const index = await loadHelpIndex(ROOT)
    const cases = [
      ['what is the AI mesh', 'PeerSky help > AI mesh', 'docs/AI-Mesh.md'],
      ['how do I link my phone', 'PeerSky help > Link Device', 'docs/Backup.md'],
      ['how do I add music to PeerTunes', 'PeerSky help > PeerTunes', 'src/pages/p2p/peertunes/README.md'],
      ['how do I group tabs', 'PeerSky help > Tabs', 'docs/Tabs.md'],
      ['how do I download a torrent', 'BitTorrent', 'docs/BitTorrent.md'],
      ['does peersky collect my data?', 'Privacy policy', 'PRIVACY.md']
    ]
    // The help's steps first where it has them, and the docs with them.
    for (const [question, first, doc] of cases) {
      const picks = searchHelp(index, question)
      expect(picks[0]?.label.startsWith(first), `${question}: ${picks[0]?.label}`).to.equal(true)
      expect(picks.map((p) => p.file), question).to.include(doc)
    }
    const site = searchHelp(index, "what's PeerSky's GitHub / website").map((p) => p.text).join('\n')
    expect(site).to.include('https://peersky.p2plabs.xyz/')
    expect(site).to.include('https://github.com/p2plabsxyz/peersky-browser')
  })

  it('adds no docs to a question that is not about PeerSky, only the ask for short answers', async function () {
    for (const question of [
      'what is the capital of France?',
      'write a poem about the sea',
      'explain quantum computing',
      'Write a Python function to reverse a list',
      'how do I create a presentation in PowerPoint',
      'recommend a good book about history',
      'thanks!'
    ]) {
      expect(added(await withPeerskyHelp(chat(question), { root: ROOT })), question).to.equal(SHORT_ANSWERS)
    }
  })

  it('adds no docs to an ask for a picture or audio, even one that names an app', async function () {
    // The docs would match these: PeerPad and PeerTunes are named.
    expect(added(await withPeerskyHelp(chat('how do I make slides in P2PMD?'), { root: ROOT }))).to.not.equal(SHORT_ANSWERS)
    for (const question of ['draw a picture of slides in P2PMD', 'make a song about PeerChat rooms', 'Generate an image of PeerTunes playing music']) {
      expect(added(await withPeerskyHelp(chat(question), { root: ROOT })), question).to.equal(SHORT_ANSWERS)
    }
  })

  it('adds no docs to a question about its own picture or file, unless it names PeerSky', async function () {
    for (const question of ['describe this image', 'summarize this pdf', 'what does the attached document say?', 'translate these photos']) {
      expect(added(await withPeerskyHelp(chat(question), { root: ROOT })), question).to.equal(SHORT_ANSWERS)
      expect(await asksAboutPeersky(chat(question), { root: ROOT }), question).to.equal(false)
    }
    // A picture sent with the words: they are about the picture.
    const picture = [{ role: 'system', content: SYSTEM }, { role: 'user', content: [{ type: 'text', text: 'describe a new note' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }]
    expect(added(await withPeerskyHelp(picture, { root: ROOT }))).to.equal(SHORT_ANSWERS)
    expect(await asksAboutPeersky(picture, { root: ROOT })).to.equal(false)
    // Naming PeerSky's app still gets its docs, picture or not.
    const named = [{ role: 'system', content: SYSTEM }, { role: 'user', content: [{ type: 'text', text: 'how do I make slides in P2PMD?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }]
    expect(added(await withPeerskyHelp(named, { root: ROOT }))).to.not.equal(SHORT_ANSWERS)
    expect(added(await withPeerskyHelp(chat('how do I share my files in Hyperdrive?'), { root: ROOT }))).to.not.equal(SHORT_ANSWERS)
    expect(added(await withPeerskyHelp(chat('describe a new note'), { root: ROOT }))).to.not.equal(SHORT_ANSWERS)
  })

  it('reads a follow-up with the app the question before it named, but only on its own words', async function () {
    const before = [{ role: 'user', content: 'how does PeerChat work?' }, { role: 'assistant', content: 'It is a chat.' }]
    const leave = added(await withPeerskyHelp(chat('how do I leave a room?', before), { root: ROOT }))
    expect(leave).to.include('PeerChat docs')
    const poem = added(await withPeerskyHelp(chat('write a poem about the sea', before), { root: ROOT }))
    expect(poem).to.equal(SHORT_ANSWERS)
  })

  it('leaves out what only a developer needs', async function () {
    const { sections } = await loadHelpIndex(ROOT)
    const labels = sections.map((s) => s.label)
    for (const heading of ['Implementation', 'Developer API', 'LLM Memory API', 'Moderation details', 'Build a similar P2P realtime app', 'Git Submodules']) {
      expect(labels.filter((l) => l.includes(heading)), heading).to.deep.equal([])
    }
    // A section under a skipped one goes too; one kept under a dropped
    // heading's own text stays.
    expect(labels.some((l) => l.includes('Detect support'))).to.equal(false)
    expect(labels.some((l) => l.endsWith('Managing apps at peersky://p2p/'))).to.equal(true)
  })

  it('splits on headings, never on a # inside a code block', function () {
    const markdown = [
      '# App', 'What it is.',
      '## Features', '### Slides Mode', 'Use this:', '```markdown', '# Title Slide', '---', '# Key Points', '```',
      '## Implementation', 'Files.', '### Internals', 'More files.',
      '## Notes', '![a picture](x.png) See [the docs](https://example.com/docs) and [this](Other.md).'
    ].join('\n')
    const sections = splitSections(markdown, { title: 'App', skip: ['Implementation'], skipOwn: ['Features'] })
    expect(sections.map((s) => s.path.join(' > '))).to.deep.equal(['App', 'App > Features > Slides Mode', 'App > Notes'])
    expect(sections[1].text).to.include('# Title Slide')
    expect(sections[2].text).to.equal('See the docs (https://example.com/docs) and this.')
  })

  // A long doc starts with an index of its headings (scripts/docs-index.mjs).
  // A list of headings has no answer in it, and its words match any question.
  it("leaves out a long doc's index, and nothing else called Contents", async function () {
    const markdown = [
      '# App', 'What it is.',
      '## Contents', '- [Start](#start)', '- [Box contents](#box-contents)',
      '## Start', 'Open it.',
      '### Contents', 'A note has a title and words.',
      '## Box contents', 'A cable.'
    ].join('\n')
    const sections = splitSections(markdown, { title: 'App' })
    expect(sections.map((s) => s.path.join(' > '))).to.deep.equal(['App', 'App > Start', 'App > Start > Contents', 'App > Box contents'])

    // AI Chat's help from the docs as they are is the same as from the docs
    // with their indexes taken out.
    const files = {}
    for (const { file } of HELP_SOURCES) files[file] = readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
    const indexed = Object.keys(files).filter((file) => /^## Contents\n/m.test(files[file]))
    expect(indexed).to.include.members(['docs/LLM.md', 'docs/AI-Mesh.md', 'PRIVACY.md'])
    for (const file of indexed) files[file] = files[file].replace(/^## Contents\n[\s\S]*?(?=^## )/m, '')
    const shown = ({ sections }) => sections.map((s) => [s.label, s.text])
    expect(shown(await loadHelpIndex(ROOT))).to.deep.equal(shown(await loadHelpIndex(await tempRoot(files))))
  })
})

describe('PeerSky help in AI Chat: sizes', function () {
  it('reads at most MAX_FILE_BYTES of a doc and sends at most MAX_DOCS_BYTES of docs', async function () {
    // The docs as they are, with a P2PMD README far too big.
    const files = {}
    for (const { file } of HELP_SOURCES) files[file] = readFileSync(path.join(ROOT, file), 'utf8')
    const p2pmd = 'src/pages/p2p/p2pmd/README.md'
    let lines = '\n## Changes\n'
    for (let i = 0; lines.length < 2 * MAX_FILE_BYTES; i++) lines += `- Version ${i}: small fixes.\n`
    files[p2pmd] += lines
    const root = await tempRoot(files)

    const { sections } = await loadHelpIndex(root)
    const read = sections.filter((s) => s.file === p2pmd).reduce((sum, s) => sum + s.text.length, 0)
    expect(read).to.be.above(MAX_FILE_BYTES / 2)
    expect(read).to.be.at.most(MAX_FILE_BYTES)

    const text = added(await withPeerskyHelp(chat(SLIDES), { root }))
    expect(text).to.include('P2PMD docs, part "Slides Mode":')
    expect(Buffer.byteLength(text)).to.be.at.most(Buffer.byteLength(SHORT_ANSWERS + DOCS_INTRO) + 4 + MAX_DOCS_BYTES)

    // Less room: what fits, the best section first and cut at a line's end
    // when it is too big alone. Too little room gets nothing.
    const index = await loadHelpIndex(ROOT)
    const drives = 'how do linked desktops share drives'
    const whole = searchHelp(index, drives)[0]
    expect(Buffer.byteLength(whole.text)).to.be.above(1000)
    const [cut, ...others] = searchHelp(index, drives, { maxBytes: 1000 })
    expect(cut.label).to.equal(whole.label)
    expect(Buffer.byteLength(cut.text)).to.be.at.most(1000)
    expect(whole.text.startsWith(cut.text + '\n')).to.equal(true)
    expect(others).to.deep.equal([])
    const slides = searchHelp(index, SLIDES, { maxBytes: 1000 })
    expect(slides[0].label).to.equal('PeerSky help > P2PMD: slides, export and publish')
    expect(slides.reduce((sum, p) => sum + Buffer.byteLength(p.text) + 2, -2)).to.be.at.most(1000)
    expect(searchHelp(index, SLIDES, { maxBytes: 999 })).to.deep.equal([])
  })

  it('fits the docs in what the conversation leaves, and never changes the conversation', async function () {
    const talk = []
    for (let i = 0; i < 14; i++) talk.push({ role: 'user', content: 'Earlier question. '.repeat(40) }, { role: 'assistant', content: 'Earlier answer. '.repeat(40) })
    const messages = chat(SLIDES, talk)
    const copy = JSON.parse(JSON.stringify(messages))
    const out = await withPeerskyHelp(messages, { root: ROOT, contextTokens: 8192, answerTokens: 2048 })
    expect(messages).to.deep.equal(copy)
    expect(out.slice(1)).to.deep.equal(messages.slice(1))
    const text = added(out)
    expect(text).to.include(DOCS_INTRO)
    expect(Buffer.byteLength(text)).to.be.below(MAX_DOCS_BYTES)
    expect(estimateTokens(out)).to.be.at.most(8192 - 2048)

    // A conversation that already fills the context gets no docs at all.
    const long = chat(SLIDES, [{ role: 'user', content: 'x'.repeat(4 * 6000) }])
    expect(added(await withPeerskyHelp(long, { root: ROOT }))).to.equal(SHORT_ANSWERS)
  })

  it('works as before when the docs are missing', async function () {
    const root = path.join(os.tmpdir(), 'peersky-help-missing', String(Date.now()))
    const out = await withPeerskyHelp(chat(SLIDES), { root })
    expect(out).to.have.length(2)
    expect(added(out)).to.equal(SHORT_ANSWERS)
    expect(out[1]).to.deep.equal({ role: 'user', content: SLIDES })
  })

  it('reads the docs once', async function () {
    expect(loadHelpIndex(ROOT)).to.equal(loadHelpIndex(ROOT))
  })

  it('puts a system message first when the page sent none', async function () {
    const out = await withPeerskyHelp([{ role: 'user', content: SLIDES }], { root: ROOT })
    expect(out).to.have.length(2)
    expect(out[0].role).to.equal('system')
    expect(out[0].content.startsWith(SHORT_ANSWERS + '\n\n' + DOCS_INTRO)).to.equal(true)
  })
})

// window.llm through src/llm/index.js, on the built-in engine and on another
// server.

class Page extends EventEmitter {}

function pageEvent (url) {
  return { senderFrame: { url }, sender: new Page() }
}

const loaded = []

async function loadLLM ({ llm, aiMesh = {}, help } = {}) {
  const handlers = {}
  const chats = []
  const mocks = {
    electron: {
      ipcMain: { handle (name, fn) { handlers[name] = fn } },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      shell: { openExternal: async () => {} }
    },
    '../../src/settings-manager.js': { default: { settings: { llm: { enabled: true, ...llm }, aiMesh } } },
    '../../src/llm/access.js': { mayUseLLM: async () => true },
    '../../src/llm/mesh.js': {
      async * aiMeshChat (request) {
        chats.push(request.body.messages)
        yield { delta: { content: 'Use three dashes.' } }
      },
      async aiMeshPlan () { return null },
      async applyAiMeshSettings () {}
    }
  }
  if (help) mocks['../../src/llm/help.js'] = help
  const module = await esmock.strict.p('../../src/llm/index.js', mocks)
  loaded.push(module)
  return { handlers, chats }
}

async function readAll (handlers, event, id) {
  const values = []
  for (;;) {
    const { done, value } = await handlers['llm-iterate-next'](event, { id })
    if (done) return values
    values.push(value)
  }
}

async function streamFrom (handlers, url, messages) {
  const event = pageEvent(url)
  const { id } = await handlers['llm-chat-stream'](event, { messages })
  return readAll(handlers, event, id)
}

// Another server that works with OpenAI: it keeps every request body.
function openAIStub () {
  const bodies = []
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'test-model' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      bodies.push(body)
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Use three dashes.' } }] })}\n\ndata: [DONE]\n\n`)
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Use three dashes.' } }] }))
      }
      return
    }
    res.writeHead(404).end()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    origin: `http://127.0.0.1:${server.address().port}`,
    bodies,
    close: () => new Promise((resolve) => server.close(resolve))
  })))
}

describe('PeerSky help in AI Chat: who gets it', function () {
  afterEach(function () {
    for (const module of loaded.splice(0)) esmock.purge(module)
  })

  const OTHERS = ['hyper://somebody/app/', 'https://agregore.mauve.moe/', 'peersky://p2p/p2pmd/', 'peersky://myapps/ai-chat/', 'peersky://p2p/ai-chatter/']

  it('sends the docs with AI Chat\'s question on the built-in engine, and to no other page', async function () {
    const { handlers, chats } = await loadLLM({ llm: { provider: 'builtin', builtinModel: '' } })
    const values = await streamFrom(handlers, AI_CHAT, chat(SLIDES))
    expect(values).to.deep.equal([{ content: 'Use three dashes.' }])
    expect(chats[0][0].content).to.include(DOCS_INTRO)
    expect(chats[0][0].content).to.include('P2PMD docs, part "Slides Mode":')
    expect(chats[0].slice(1)).to.deep.equal(chat(SLIDES).slice(1))

    for (const url of OTHERS) {
      await streamFrom(handlers, url, chat(SLIDES))
      // PeerSky's own apps but AI Chat: today's date, and no docs.
      const own = url.startsWith('peersky://p2p/')
      expect(chats[chats.length - 1], url).to.deep.equal(own ? withToday(chat(SLIDES)) : chat(SLIDES))
    }

    // window.llm.chat, the call that waits for the whole answer, the same.
    await handlers['llm-chat'](pageEvent(AI_CHAT), { messages: chat(SLIDES) })
    expect(chats[chats.length - 1][0].content).to.include('P2PMD docs, part "Slides Mode":')
    await handlers['llm-chat'](pageEvent(OTHERS[0]), { messages: chat(SLIDES) })
    expect(chats[chats.length - 1]).to.deep.equal(chat(SLIDES))
  })

  it('fits the docs in the context the built-in engine has in Settings', async function () {
    const { handlers, chats } = await loadLLM({ llm: { provider: 'builtin', builtinModel: '' }, aiMesh: { contextLength: 2048 } })
    await streamFrom(handlers, AI_CHAT, chat(SLIDES))
    expect(chats[0][0].content).to.include(DOCS_INTRO)
    expect(estimateTokens(chats[0])).to.be.at.most(2048 - 1024)
  })

  it('sends the docs to another server too, for AI Chat only', async function () {
    const stub = await openAIStub()
    try {
      const { handlers } = await loadLLM({ llm: { provider: 'custom', baseURL: stub.origin, apiKey: 'sk-test', model: 'test-model' } })
      await streamFrom(handlers, AI_CHAT, chat(SLIDES))
      await streamFrom(handlers, OTHERS[0], chat(SLIDES))
      await streamFrom(handlers, AI_CHAT, chat('what is the capital of France?'))
      expect(stub.bodies).to.have.length(3)
      expect(stub.bodies[0].messages[0].content).to.include('P2PMD docs, part "Slides Mode":')
      expect(stub.bodies[1].messages).to.deep.equal(chat(SLIDES))
      expect(stub.bodies[2].messages[0].content).to.equal(SYSTEM + '\n\n' + todayLine() + '\n\n' + SHORT_ANSWERS)
    } finally {
      await stub.close()
    }
  })

  it('leaves the chat as the page sent it when the docs cannot be used', async function () {
    const help = { withPeerskyHelp: async () => { throw new Error('No docs') }, asksAboutPeersky: async () => { throw new Error('No docs') } }
    const { handlers, chats } = await loadLLM({ llm: { provider: 'builtin', builtinModel: '' }, help })
    const values = await streamFrom(handlers, AI_CHAT, chat(SLIDES))
    expect(values).to.deep.equal([{ content: 'Use three dashes.' }])
    // With only today's date, as every chat of PeerSky's own apps has it.
    expect(chats[0]).to.deep.equal(withToday(chat(SLIDES)))
  })
})

// "how do i create a group in peerchat?" was searched on the web, which
// found three other projects called PeerChat, and then answered from the
// docs with the steps for a tab group. The help's own steps answer it now.
describe('PeerSky help in AI Chat: the help\'s steps', function () {
  const labels = async (question, options) => searchHelp(await loadHelpIndex(ROOT), question, options).map((p) => p.label)

  it('answers a PeerChat group from PeerChat\'s steps, never a tab group', async function () {
    const picks = await labels('how do i create a group in peerchat?')
    expect(picks[0]).to.equal('PeerSky help > PeerChat: make a room (a group chat)')
    expect(picks.some((l) => /Tab/.test(l))).to.equal(false)
    const text = added(await withPeerskyHelp(chat('how do i create a group in peerchat?'), { root: ROOT }))
    expect(text).to.include('click "New Room" at the top of the chat list')
    expect(text).to.include('PeerChat: make a room (a group chat):')
    expect(await asksAboutPeersky(chat('how do i create a group in peerchat?'), { root: ROOT })).to.equal(true)
  })

  it('finds the steps for what people ask, in their words', async function () {
    const cases = [
      ['how do I make a group in peer chat', 'PeerChat: make a room (a group chat)'],
      ['how do I make a group in p2p chat?', 'PeerChat: make a room (a group chat)'],
      ['how do I invite my friends to a PeerChat room?', 'PeerChat: invite people to a room'],
      ['how do I leave a room in peerchat', 'PeerChat: leave a room'],
      ['how do I block someone in peerchat?', 'PeerChat: block or report someone'],
      ['how do I write a note together with a friend in P2PMD?', 'P2PMD: write a note together'],
      ['how do I share a folder with hyperdrive?', 'Hyperdrive: share files or a folder'],
      ['how do I download a model for AI Chat?', 'AI Chat: get a model'],
      ['how do I connect my phone to my AI mesh?', 'AI mesh: connect your devices'],
      ['how do I link my phone to PeerSky on my computer?', 'Link Device: link a phone or another computer'],
      ['how do I burn my tabs?', 'Burn tabs and clearing data'],
      ['how do I change the search engine in PeerSky?', 'Settings: change the search engine, theme or wallpaper'],
      ['how do I make a tab group?', 'Tabs: tab groups and vertical tabs'],
      ['how do I open an incognito window', 'Incognito windows'],
      ['how do I turn on dark mode?', 'Settings: change the search engine, theme or wallpaper'],
      ['how do I zoom in?', 'Pages: zoom, find text and print'],
      ['how do I send a picture to someone?', 'PeerChat: send a file or a picture'],
      ['how do I present my notes?', 'P2PMD: slides, export and publish'],
      ['how do I use a model on another computer?', 'AI mesh: connect your devices'],
      ['does the AI send my data anywhere?', 'AI: where your questions and data go']
    ]
    for (const [question, heading] of cases) expect((await labels(question))[0], question).to.equal(`PeerSky help > ${heading}`)
  })

  it('routes a question in another language by the app it names and the words it uses most', async function () {
    expect((await labels('¿Cómo creo un grupo en PeerChat?'))[0]).to.equal('PeerSky help > PeerChat: make a room (a group chat)')
    expect((await labels('PeerChat में ग्रुप कैसे बनाएं?'))[0]).to.equal('PeerSky help > PeerChat: make a room (a group chat)')
    expect((await labels('PeerChatでグループを作るには？'))[0]).to.equal('PeerSky help > PeerChat: make a room (a group chat)')
    expect((await labels('Как пригласить друзей в PeerChat?'))[0]).to.equal('PeerSky help > PeerChat: invite people to a room')
    expect((await labels('comment partager une note dans P2PMD ?'))[0]).to.equal('PeerSky help > P2PMD: write a note together')
    // Nothing it knows past the name: the app's first steps, a few.
    const some = await labels('PeerTunes kuinka?')
    expect(some.length).to.be.within(1, 4)
    expect(some.every((l) => l.startsWith('PeerSky help > PeerTunes'))).to.equal(true)
  })

  it('leaves other questions to the model and the web, and searches one that asks to', async function () {
    for (const question of [
      'how do I make a group chat on WhatsApp', 'how do i treat a burn on my hand', 'what is the weather in Paris today?',
      'what is the latest news about the Mars mission?'
    ]) expect(await labels(question), question).to.deep.equal([])
    // Nor is a question the docs quote as an example: "how does
    // photosynthesis work?", quoted in docs/LLM.md, made that question
    // PeerSky's, and AI Chat answered it with the docs and no web search.
    for (const question of ['how does photosynthesis work?', 'What is on my shopping list?', 'how do I run a lemonade stand?']) {
      expect(await labels(question), question).to.deep.equal([])
      expect(await asksAboutPeersky(chat(question), { root: ROOT }), question).to.equal(false)
    }
    // Nor one whose words only meet in the docs' text, which says how things
    // work in everyday words: "Say hi in three words." got PeerChat's steps,
    // and "find the prices of these online" was not searched.
    for (const question of ['Say hi in three words.', 'find the prices of these online', 'how do I read a file in Python?', 'how do I send a picture by email?', 'count to ten']) {
      expect(await labels(question), question).to.deep.equal([])
      expect(await asksAboutPeersky(chat(question), { root: ROOT }), question).to.equal(false)
    }
    // A question about the person is theirs, whatever words of the docs it
    // has ("draw a cat in the snow"); one that names an app is the app's.
    for (const question of ["what's my cat's name?", 'what is my cat called?', 'who is my sister?']) {
      expect(await labels(question), question).to.deep.equal([])
      expect(await asksAboutPeersky(chat(question), { root: ROOT }), question).to.equal(false)
    }
    expect((await labels('what is my name in PeerChat?')).length).to.be.above(0)
    expect(await asksAboutPeersky(chat('search the web for how to make a group in peerchat'), { root: ROOT })).to.equal(false)
    expect(DOCS_INTRO).to.include('offer to search the web')
    expect(DOCS_INTRO).to.include('Never answer with other apps or projects that have the same name.')
  })

  it('ships the help, says what filters catch and never what they miss', function () {
    expect(HELP_SOURCES[0]).to.include({ file: 'src/llm/help/desktop.md', steps: true })
    const help = readFileSync(path.join(ROOT, 'src/llm/help/desktop.md'), 'utf8')
    expect(help).to.not.match(/\b(?:miss|misses|missed|slip|bypass|get past|get through)\b/i)
    expect(help).to.not.include('Create with AI')
  })

  // Two of the person's devices that can't reach each other go through a
  // computer of theirs (peer-llm's relay), as PRIVACY.md says.
  it('says a computer of yours relays when two of your devices can\'t reach each other', function () {
    const help = readFileSync(path.join(ROOT, 'src/llm/help/desktop.md'), 'utf8')
    expect(help).to.include("connected directly and encrypted. When two of them can't reach each other directly, as on some mobile networks, a computer of yours that reaches both passes the chat along, still encrypted, and can't read it. Only computers do this, and a model split across devices runs only over direct connections.")
    expect(help).to.include("which reads it. When two of your devices can't reach each other directly, a computer of yours passes it along, still encrypted, and can't read it.")
  })

  it('tells AI Chat a question the help answers, which then goes without memory', async function () {
    const src = readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(src).to.include("const help = await asksAboutPeersky([{ role: 'user', content: words }]).catch(() => false)")
    const page = readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('const memory  = made || helpOnly || linkOnly || fileOnly || stranger ?')
  })
})
