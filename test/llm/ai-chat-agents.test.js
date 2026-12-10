// The words AI Chat says about agents (src/pages/p2p/ai-chat/agents.js):
// each step in plain words, what the person is asked before a change, and
// the notes about the model. The phone says the same.

import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_AGENTS, AGENT_STYLES, agentTools } from '@p2plabs/peer-llm/agent'
import {
  STARTING, STYLES, SWITCHES, WORDS, ago, askWords, blankAgent, canChange, deniedNote, draftKey, knowsLabel, linkOf, mayDo, memoryFromText, mergeSteps, modelLabel, modelNote, newChatDraft, saveProblem, short, sideChats, stepLine, withStarter
} from '../../src/pages/p2p/ai-chat/agents.js'
import { isChatId } from '../../src/llm/chat-store.js'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages/p2p/ai-chat')

// The body of a function in agents-ui.js, from its first line to the next
// line that starts a top-level function.
function body (ui, start) {
  const at = ui.indexOf(start)
  expect(at, start).to.be.above(-1)
  const next = ui.slice(at + start.length).search(/\n(async )?function /)
  return ui.slice(at, next === -1 ? undefined : at + start.length + next)
}

describe('AI Chat: agents in words', function () {
  it('says each step as it goes and after: searching, reading, notes, files', function () {
    expect(stepLine({ kind: 'search', status: 'running', query: 'tide energy' })).to.equal('Searching for tide energy')
    expect(stepLine({ kind: 'search', status: 'done', query: 'tide energy' })).to.equal('Searched for tide energy')
    expect(stepLine({ kind: 'page', status: 'running', host: 'example.com' })).to.equal('Reading example.com')
    expect(stepLine({ kind: 'page', status: 'done', host: 'example.com' })).to.equal('Read example.com')
    expect(stepLine({ kind: 'page', status: 'failed', host: 'example.com' })).to.equal('Could not read example.com')
    expect(stepLine({ kind: 'page', status: 'asking', host: 'example.com' })).to.equal('Wants to read example.com')
    expect(stepLine({ kind: 'notes', status: 'running' })).to.equal('Looking at your notes')
    expect(stepLine({ kind: 'notes', status: 'done' })).to.equal('Looked at your notes')
    expect(stepLine({ kind: 'note', status: 'running', name: 'Reading' })).to.equal('Reading the note Reading')
    expect(stepLine({ kind: 'note', status: 'done', name: 'Reading' })).to.equal('Read the note Reading')
    expect(stepLine({ kind: 'note', status: 'failed', name: 'Reading' })).to.equal('No note named Reading')
    expect(stepLine({ kind: 'file', status: 'running', drive: 'Docs', path: '/specs/a.md' })).to.equal('Reading specs/a.md')
    expect(stepLine({ kind: 'file', status: 'done', drive: 'Docs', path: '/specs/a.md' })).to.equal('Read specs/a.md')
  })

  it('says a change as what it wants first, then what it did, and a no as a no', function () {
    expect(stepLine({ kind: 'append', status: 'asking', name: 'Reading', lines: 3, mode: 'append' })).to.equal('Wants to add 3 lines to Reading')
    expect(stepLine({ kind: 'append', status: 'asking', name: 'Reading', lines: 1 })).to.equal('Wants to add a line to Reading')
    expect(stepLine({ kind: 'append', status: 'done', name: 'Reading', lines: 3 })).to.equal('Added 3 lines to Reading')
    // Adding to a note that is not there makes it.
    expect(stepLine({ kind: 'append', status: 'asking', name: 'Reading', lines: 3, mode: 'create' })).to.equal('Wants to make the note Reading')
    expect(stepLine({ kind: 'append', status: 'done', name: 'Reading', lines: 3, mode: 'create' })).to.equal('Made the note Reading')
    expect(stepLine({ kind: 'write', status: 'asking', name: 'Reading', exists: false })).to.equal('Wants to make the note Reading')
    expect(stepLine({ kind: 'write', status: 'asking', name: 'Reading', exists: true, mode: 'replace' })).to.equal('Wants to replace the note Reading')
    expect(stepLine({ kind: 'write', status: 'done', name: 'Reading', exists: true, mode: 'replace' })).to.equal('Replaced the note Reading')
    expect(stepLine({ kind: 'tab', status: 'asking', host: 'example.com' })).to.equal('Wants to open example.com')
    expect(stepLine({ kind: 'tab', status: 'done', host: 'example.com' })).to.equal('Opened example.com')
    expect(stepLine({ kind: 'append', status: 'denied', name: 'Reading', lines: 2 })).to.equal('Wants to add 2 lines to Reading · You said no')
    // By "Don't ask for notes it made": done, and said so.
    expect(stepLine({ kind: 'append', status: 'done', name: 'Reading', lines: 2, mode: 'append', unasked: true })).to.equal('Added 2 lines to Reading · Not asked')
    expect(stepLine({ kind: 'write', status: 'failed', name: 'Reading' })).to.equal('Could not change the note Reading')
    // Under an answer that had a no in it, whatever the model then said.
    expect(deniedNote([{ status: 'done' }, { status: 'denied' }])).to.equal('What you did not allow was not done.')
    expect(deniedNote([{ status: 'done' }])).to.equal('')
    expect(stepLine({ kind: 'tool', status: 'refused' })).to.equal('A step could not run')
    expect(stepLine(null)).to.equal('Working')
  })

  it('shows only plain text in a step: nothing hidden, nothing that turns the line around, never too long', function () {
    const line = stepLine({ kind: 'note', status: 'done', name: 'Rea\u202Eding\u200B\nnow' + 'x'.repeat(200) })
    expect([...line].some((c) => [0x202e, 0x200b, 0x0a].includes(c.codePointAt(0)))).to.equal(false)
    expect(line.length).to.be.at.most(70)
    expect(short('  a   b  ')).to.equal('a b')
  })

  it('asks before a change with the whole of it: the note, how many lines, all the text', function () {
    expect(askWords({ preview: { kind: 'note', mode: 'create', name: 'Reading', lines: 2, text: 'A\nB' } })).to.deep.equal({ title: 'Make the note Reading?', detail: '', text: 'A\nB', address: '', replaces: false, again: false })
    expect(askWords({ preview: { kind: 'note', mode: 'append', name: 'Reading', lines: 3, text: 'A\nB\nC' } }).title).to.equal('Add 3 lines to Reading?')
    expect(askWords({ preview: { kind: 'note', mode: 'append', name: 'Reading', lines: 1, text: 'A' } }).title).to.equal('Add a line to Reading?')
    // A replace says so, with both counts, so it is not taken for an add.
    const replace = askWords({ preview: { kind: 'note', mode: 'replace', name: 'Reading', before: 40, after: 1, lines: 1, text: 'gone' } })
    expect(replace).to.deep.include({ title: 'Replace the note Reading?', detail: 'It has 40 lines now and will have 1 line.', replaces: true, text: 'gone' })
    const long = 'x'.repeat(20000)
    expect(askWords({ preview: { kind: 'note', mode: 'append', name: 'N', lines: 1, text: long } }).text).to.equal(long)
    // Lines put in a list show under the line they go after (insert_note).
    expect(askWords({ preview: { kind: 'note', mode: 'append', name: 'Groceries', lines: 2, afterLine: '- rice', text: '- olive oil\n- salt' } })).to.deep.include({ title: 'Add 2 lines to Groceries?', diff: [' - rice', '+- olive oil', '+- salt'] })
    expect(askWords({ preview: { kind: 'note', mode: 'append', name: 'Groceries', lines: 1, text: 'olive oil' } })).to.not.have.property('diff')
  })

  it('asks for a tab or a page with the whole address, and says when it may have happened already', function () {
    const url = 'https://example.com/a/very/long/path?with=everything&and=more#here'
    expect(askWords({ preview: { kind: 'tab', url, host: 'example.com' } })).to.deep.include({ title: 'Open this in a new tab?', address: url })
    expect(askWords({ preview: { kind: 'page', url, host: 'example.com' } })).to.deep.include({ title: 'Read this page?', detail: 'The address did not come from you or from a page it read.', address: url })
    expect(askWords({ again: true, preview: { kind: 'note', mode: 'append', name: 'Reading', lines: 1, text: 'A' } }).again).to.equal(true)
    expect(WORDS.again).to.equal('It may have done this already before PeerSky closed. Do it again?')
    expect([WORDS.allow, WORDS.deny]).to.deep.equal(['Allow', 'Don\'t allow'])
  })

  it('asks before a search takes what PeerSky remembers to the web, with the whole query and the words from memory', function () {
    const ask = askWords({ preview: { kind: 'search', query: 'Pune airport hotels December 3', remembered: ['Pune', 'December'] } })
    expect(ask).to.deep.equal({ title: 'Search the web for this?', detail: 'It has these words from what PeerSky remembers about you: Pune, December.', text: 'Pune airport hotels December 3', address: '', replaces: false, again: false })
    expect(askWords({ preview: { kind: 'search', query: 'x' } }).detail).to.equal('Some words come from what PeerSky remembers about you.')
    // A word shown is plain text, cut short.
    expect(askWords({ preview: { kind: 'search', query: 'x', remembered: ['Pu\u202ene', 'y'.repeat(80)] } }).detail).to.equal(`It has these words from what PeerSky remembers about you: Pu ne, ${'y'.repeat(39)}….`)
    expect(stepLine({ kind: 'search', status: 'asking', query: 'Pune hotels' })).to.equal('Wants to search for Pune hotels')
    expect(stepLine({ kind: 'search', status: 'denied', query: 'Pune hotels' })).to.equal('Wants to search for Pune hotels · You said no')
    // The line above an answer that used another device's memory, as AI Chat.
    expect(memoryFromText(['Pixel'])).to.equal('From what Pixel remembers')
    expect(memoryFromText(['Pixel', 'Studio'])).to.equal('From what Pixel and Studio remembers')
    expect(memoryFromText([])).to.equal('')
    expect(memoryFromText(null)).to.equal('')
  })

  it('has the switch for what PeerSky remembers: on for a new agent, under Memory, and said in an invite', function () {
    expect(blankAgent()).to.include({ memory: true, aboutMe: true })
    expect(WORDS.aboutMe).to.equal('Use what PeerSky remembers about me')
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    // Memory off turns it off and greys it out; an invite says it is off.
    expect(ui).to.include('const aboutMe = check(WORDS.aboutMe, state.memory !== false && state.aboutMe !== false, (on) => { state.aboutMe = on; });')
    expect(ui).to.match(/if \(!on\) \{ state\.aboutMe = false; aboutMe\.input\.checked = false; \}\n\s+aboutMe\.input\.disabled = !on;/)
    expect(ui).to.include("el('p', 'ag-invite-ask', WORDS.inviteMemory)")
    expect(ui).to.include('if (event.memory) memoryNote(msg, event.memory.devices);')
    expect(ui).to.include('memoryNote(msg, record.memoryFrom);')
  })

  it('says what an agent will be able to do, switch by switch', function () {
    expect(SWITCHES.map(([, words]) => words)).to.deep.equal(['Search the web', 'Read web pages', 'Read your notes', 'Write your notes', 'Open tabs'])
    expect(mayDo({ webSearch: true, writeNotes: true, openTabs: 'yes' })).to.deep.equal(['Search the web', 'Write your notes'])
    expect(mayDo(null)).to.deep.equal([])
  })

  it('says every change asks first only for an agent that can change something', function () {
    // The switches whose tools the SDK marks as writes, each one alone.
    const app = { web: { fetchText: async () => ({}) }, notes: { list: async () => [], read: async () => null, write: async () => {}, append: async () => {} }, tabs: { open: async () => {} } }
    for (const [key] of SWITCHES) {
      const writes = agentTools({ ...app, agent: { name: 'One', tools: { [key]: true } } }).some((tool) => tool.writes === true)
      expect(canChange({ [key]: true }), key).to.equal(writes)
    }
    expect(canChange({ webSearch: true, readPages: true, readNotes: true, writeNotes: false, openTabs: false })).to.equal(false)
    expect(canChange({ writeNotes: 'yes' })).to.equal(false)
    expect(canChange(null)).to.equal(false)
    // An agent that only answers or reads said "Every change will ask you first." too.
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui).to.include("const asks = canChange(a.tools) ? [el('p', 'ag-invite-ask', WORDS.willAsk)] : [];")
    expect(ui).to.include("instr, can, ...asks, el('p', 'ag-invite-ask', WORDS.inviteMemory));")
    expect(ui.split('WORDS.willAsk').length - 1).to.equal(1)
  })

  it('notes a small model, no model, and no model on this device', function () {
    expect(modelNote({ ok: true, weak: false })).to.equal('')
    expect(modelNote({ ok: true, weak: true })).to.equal('Only a small model is available. This agent may not work well.')
    expect(modelNote({ ok: false, reason: 'no-model' })).to.equal('No model in your mesh can use tools. Add a bigger one in Settings.')
    expect(modelNote({ ok: false, reason: 'no-model', device: true })).to.equal('This device has no model that can use tools.')
    // No model at all yet, in no mesh and none here, as the phone says it.
    for (const device of [false, true]) expect(modelNote({ ok: false, reason: 'no-model', device, none: true })).to.equal('There is no model on your devices yet. Get one in Settings.')
    expect(modelNote({ ok: false, reason: 'not-builtin' })).to.include('built-in engine')
    expect(modelNote(null)).to.equal('')
    expect([modelLabel({ kind: 'auto' }), modelLabel({ kind: 'device' }), modelLabel({ kind: 'name', name: 'Qwen3.5 4B' })]).to.deep.equal(['Auto', 'Only this device', 'Qwen3.5 4B'])
  })

  it('says where a run stopped by its step limit, the same live as kept, never by counting its steps', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    // A kept answer, the limit as it comes, and the end of the run.
    const said = ui.match(/msg\.setNote\(`It stopped after \$\{[^}]+\} steps\.`\)/g) || []
    expect(said.map((line) => /\$\{([^}]+)\}/.exec(line)[1])).to.deep.equal(['record.limit', 'event.limit.steps', 'event.done.limit'])
    expect(body(ui, 'function onEvent(')).to.match(/if \(event\.done\.limit\) msg\.setNote\(/)
  })

  it('has a word for every answer style and every starting agent the SDK has', function () {
    expect(STYLES.map(([value]) => value)).to.deep.equal([...AGENT_STYLES])
    expect(Object.keys(STARTING).sort()).to.deep.equal(DEFAULT_AGENTS.map((a) => a.id).sort())
  })

  it('says why an agent was not saved, by its field', function () {
    expect(saveProblem({ ok: true })).to.equal(null)
    expect(saveProblem({ ok: false, reason: 'bad', field: 'name', why: 'missing' })).to.deep.equal({ field: 'name', text: 'Give it a name.' })
    expect(saveProblem({ ok: false, reason: 'bad', field: 'instructions', why: 'too-long', max: 8000 })).to.deep.equal({ field: 'instructions', text: 'The instructions are too long: at most 8000 characters.' })
    expect(saveProblem({ ok: false, reason: 'bad', field: 'picture', why: 'bad-item' }).text).to.equal('The picture must be one emoji or an icon.')
    expect(saveProblem({ ok: false, reason: 'too-many' }).text).to.include('too many')
  })

  it('takes a link only when it is a web address', function () {
    expect(linkOf('example.com/list')).to.equal('https://example.com/list')
    expect(linkOf(' https://example.com/a?b=c ')).to.equal('https://example.com/a?b=c')
    for (const bad of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'peersky://settings', 'just words', 'localhost']) expect(linkOf(bad), bad).to.equal('')
  })

  it('names what an agent knows, and keeps steps one each in order', function () {
    expect(knowsLabel({ kind: 'note', name: 'Reading' }).label).to.equal('Reading')
    expect(knowsLabel({ kind: 'link', url: 'https://www.example.com/list' }).label).to.equal('example.com/list')
    expect(knowsLabel({ kind: 'drive', drive: 'k', name: 'Docs', path: '/specs/' }).label).to.equal('Docs/specs/')
    expect(knowsLabel({ kind: 'file', name: 'plan.txt' }).label).to.equal('plan.txt')
    const steps = mergeSteps(mergeSteps(mergeSteps([], { id: 'a', status: 'running' }), { id: 'b', status: 'asking' }), { id: 'a', status: 'done' })
    expect(steps).to.deep.equal([{ id: 'a', status: 'done' }, { id: 'b', status: 'asking' }])
    expect(ago(1000, 1000 + 5 * 60000)).to.equal('5m ago')
    expect(blankAgent().ask).to.deep.equal({ writeNotes: 'ask' })
  })

  it('draws what a model or a page wrote as text, never as markup, and keeps none of it in the page\'s own storage', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui).to.not.match(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/)
    // Only the ids of the agent chat on screen are kept, for a reload.
    expect(ui.match(/(localStorage|sessionStorage)\.setItem\(.*/g)).to.deep.equal(["sessionStorage.setItem('ai-chat-agent-open', JSON.stringify(open));"])
    expect(ui).to.not.match(/localStorage/)
    const page = fs.readFileSync(path.join(APP, 'index.html'), 'utf8')
    expect(page).to.include('id="agents-section"').and.to.include('id="ctx-agent"').and.to.include('./agents-ui.js')
    expect(page).to.include('Make an agent from this chat')
  })

  it('keeps a row\'s options button reachable without a mouse: by keyboard, by touch and by a screen reader', function () {
    const css = fs.readFileSync(path.join(APP, 'agents.css'), 'utf8').replace(/\r\n/g, '\n')
    // In the page at all times (AI Chat's own rule hides it until hover),
    // seen with the row's focus, and always where nothing hovers.
    expect(css).to.include('.ag-side-agent .history-item-dots, .ag-side-chat .history-item-dots { display: flex; opacity: 0; }')
    expect(css).to.match(/\.ag-side-agent:focus-within \.history-item-dots, \.ag-side-chat:focus-within \.history-item-dots,\n[^{]*\{ opacity: 1; \}/)
    expect(css).to.match(/@media \(hover: none\), \(pointer: coarse\) \{\n\s*\.ag-side-agent \.history-item-dots, \.ag-side-chat \.history-item-dots \{ opacity: 1;/)
    // Nothing of the agents' own is shown by hover alone.
    for (const rule of css.match(/[^{}]*:hover[^{}]*\{[^}]*\}/g) || []) {
      if (!/display|opacity|visibility/.test(rule.slice(rule.indexOf('{')))) continue
      expect(rule, rule).to.include(':focus-within')
    }
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    const dots = ui.slice(ui.indexOf('function dots(label, items)'), ui.indexOf('function drawSidebar()'))
    expect(dots).to.include("button('history-item-dots', '', (e) => showMenu(e, items()), { label })")
    expect(dots).to.include("b.setAttribute('aria-haspopup', 'menu')")
    // Each one is named for a screen reader: the agent, or the chat.
    expect(ui.match(/dots\(`Options for [^`]+`/g)).to.have.length(2)
    expect(ui).to.include("menu.setAttribute('role', 'menu')").and.to.include("item.setAttribute('role', 'menuitem')")
  })

  it('lists a chat the moment it is sent, newest first, until PeerSky lists it itself', function () {
    const kept = [{ id: 'a', title: 'Old', at: 100 }, { id: 'b', title: 'Older', at: 50 }]
    expect(sideChats(kept, [{ id: 'n', title: 'Why is the sky blue?', at: 200 }]).map((c) => c.id)).to.deep.equal(['n', 'a', 'b'])
    // Once PeerSky lists it, it is there once, as PeerSky has it.
    const listed = sideChats([...kept, { id: 'n', title: 'Why is the sky blue?', at: 210 }], [{ id: 'n', title: 'x', at: 200 }])
    expect(listed.map((c) => [c.id, c.title, c.at])).to.deep.equal([['n', 'Why is the sky blue?', 210], ['a', 'Old', 100], ['b', 'Older', 50]])
    expect(sideChats(null, null)).to.deep.equal([])
    expect(sideChats([{ id: 'a', at: 1 }, null, { title: 'no id' }], [null, { id: 3 }, { id: 'c', title: 'New' }])).to.deep.equal([{ id: 'a', at: 1 }, { id: 'c', title: 'New', at: 0 }])
    // The list shows it from the runs on their way, not only what PeerSky listed.
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(body(ui, 'function drawSidebar()')).to.include('sideChats(agent.chats, runs.map((e) => ({ id: e.chatId, title: e.title, at: e.at })))')
  })

  it('shows or hides an agent\'s chats from its row, and never changes the chat on screen', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    const side = body(ui, 'function drawSidebar()')
    const row = side.slice(side.indexOf("const row = button('ag-side-row'"), side.indexOf('row.dataset.n'))
    expect(row).to.include('expanded.delete(agent.id)').and.to.include('expanded.add(agent.id)')
    expect(row).to.not.match(/enter\(|leave\(|openEditor\(/)
    expect(side).to.include("row.setAttribute('aria-expanded', String(shown))")
    // New chat with it is first under it, and its menu has one too.
    expect(side).to.include("button('ag-side-chat-row', '', () => enter(agent.id), { label: `New chat with $" + '{agent.name}` })')
    expect(side).to.include('[WORDS.newChat, () => enter(agent.id)]')
    // A chat at work shows the dot AI Chat's own chats have, where a long
    // title cannot cut it off, and on its agent while its chats are hidden.
    const css = fs.readFileSync(path.join(APP, 'agents.css'), 'utf8')
    expect(css).to.include('.ag-side-chat.generating .ag-side-chat-time::before, .ag-side-agent.generating .ag-side-row::after {')
    expect(side).to.include("(!shown && runs.length ? ' generating' : '')")
  })

  it('never answers an ask by leaving its chat: only its own two buttons do, and it waits while another chat is shown', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui.match(/api\.answer\(/g)).to.have.length(1)
    expect(body(ui, 'function askCard(')).to.include('Promise.resolve(api.answer(entry.run, ask.id, allow))')
    for (const start of ['function leave()', 'async function enter(', 'function openEditor(', 'function onEvent(']) {
      expect(body(ui, start), start).to.not.match(/api\.answer|denyAsk/)
    }
    // Its chat's row says it waits, in place of its time.
    expect(body(ui, 'function drawSidebar()')).to.include('run?.ask ? WORDS.waiting : ago(chat.at)')
    expect(WORDS.waiting).to.equal('Waiting for you')
    // Back in its chat, the keyboard is on Don't allow, never on Allow.
    expect(body(ui, 'async function enter(')).to.include('waiting._no.focus({ preventScroll: true })')
  })

  it('keeps each agent chat\'s draft its own, as AI Chat\'s own chats do, a new one not sent yet included', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui).to.include("import { store } from './store.js';")
    expect(ui).to.include("promptBox.addEventListener('input', () => { promptSize.fit(); updateSend(); keepDraft(); });")
    expect(body(ui, 'function keepDraft()')).to.include('store.setDraft(draftKey(fresh, open.chatId), promptBox.value)')
    const enter = body(ui, 'async function enter(')
    expect(enter).to.include('const id = chatId || fresh.get(agentId) || newChatId();')
    expect(enter).to.include('promptBox.value = store.draft(draftKey(fresh, id));')
    expect(enter).to.not.include("promptBox.value = '';")
    // Sent from the box, it and that chat's draft are empty; refused, what
    // was typed comes back. Voice mode, Retry and an edit leave the box be.
    const send = body(ui, 'async function send(')
    expect(send).to.include("if (typeof given !== 'string') {\n    promptBox.value = '';\n    promptSize.set(false);\n    store.setDraft(draftKey(fresh, chatId), '');\n  }")
    expect(send).to.include('const key = draftKey(fresh, chatId);\n        if (!store.draft(key)) store.setDraft(key, text);')
  })

  // A click on a starter put it in place of what the person had typed.
  it('keeps what the person typed when a starter is clicked: the starter first, then their words, as on the phone', function () {
    expect(withStarter('', 'Find sources on')).to.equal('Find sources on ')
    expect(withStarter(' ', 'What changed this week?')).to.equal('What changed this week?')
    expect(withStarter('mesh networks', 'Find sources on')).to.equal('Find sources on mesh networks')
    expect(withStarter('  mesh networks\nand LANs ', 'Find sources on')).to.equal('Find sources on mesh networks\nand LANs')
    // Clicked again, or typed after it: nothing is doubled.
    expect(withStarter('Find sources on mesh networks', 'Find sources on')).to.equal('Find sources on mesh networks')
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    const welcome = body(ui, 'function welcome(')
    expect(welcome).to.include('promptBox.value = withStarter(promptBox.value, starter);')
    expect(welcome).to.include('keepDraft();')
  })

  // An agent's new chat gets a new id each time PeerSky starts: what was
  // typed in it, kept by its old id, was not found again.
  it('keeps the draft of an agent\'s new chat by its agent, so it is there after PeerSky starts again', function () {
    const fresh = new Map([['researcher', 'n1'], ['a0123456789abcdef', 'n2']])
    expect(draftKey(fresh, 'n1')).to.equal('agent-new-researcher')
    expect(draftKey(fresh, 'n2')).to.equal('agent-new-a0123456789abcdef')
    // A chat that was sent keeps its draft by its own id.
    expect(draftKey(fresh, 'sent1')).to.equal('sent1')
    // After a restart its new chat has another id, and the same key.
    expect(draftKey(new Map([['researcher', 'other']]), 'other')).to.equal(draftKey(fresh, 'n1'))
    // A key PeerSky keeps (src/llm/chat-store.js), whatever the agent's id,
    // and never the one of AI Chat's own new chat.
    for (const id of ['researcher', 'a0123456789abcdef', 'chat', 'x'.repeat(64)]) {
      expect(isChatId(newChatDraft(id)), id).to.equal(true)
      expect(newChatDraft(id)).to.not.equal('new-chat')
    }
    // Every draft the page reads or writes goes by that key, and deleting
    // an agent clears its new chat's.
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui.match(/store\.(setDraft|draft)\((?!draftKey\(|key\b|newChatDraft\(|chat\.id\b)/g)).to.equal(null)
    expect(body(ui, 'function confirmDelete(')).to.include("store.setDraft(newChatDraft(agent.id), '');")
  })

  it('draws a streaming answer as a chat does: only what changed goes into the page', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    const setText = ui.slice(ui.indexOf('setText(text, {'), ui.indexOf('setStatus(text)'))
    expect(setText).to.match(/patchChildren\(bubble, renderMarkdown\(/)
    // Nothing draws the answer whole again; an empty one is only cleared.
    expect(setText.match(/bubble\.replaceChildren\([^)]*\)/g)).to.deep.equal(['bubble.replaceChildren()'])
  })

  // Each step, word, status and ask of a run used to move the list to its
  // bottom, so a person scrolling up was dragged back down.
  it('keeps an agent chat where the person scrolled it while the run goes on, as AI Chat\'s own chats', function () {
    const ui = fs.readFileSync(path.join(APP, 'agents-ui.js'), 'utf8')
    expect(ui).to.include('const { down: followDown, toBottom } = followList(messagesHost, { jump: jumpBtn });')
    expect(ui).to.include("button('jump-btn', '', null, { label: 'Jump to latest' })")
    expect(ui).to.not.match(/scrollTop\s*=/)
    const send = body(ui, 'async function send(')
    expect(send).to.include('onEvent(entry, step.value || {});\n      if (shownHere()) followDown();')
    // Only the person's own message takes the list to the bottom.
    expect(send.match(/toBottom\(\)/g)).to.have.length(1)
    expect(body(ui, 'function onEvent(')).to.not.match(/toBottom|followDown|scrollTop|scrollIntoView/)
    // Opening a chat shows its end, as a chat opened from the list does.
    expect(body(ui, 'async function enter(')).to.include('toBottom();')
    expect(fs.readFileSync(path.join(APP, 'agents.css'), 'utf8')).to.include('.ag-form { position: relative;')
  })
})
