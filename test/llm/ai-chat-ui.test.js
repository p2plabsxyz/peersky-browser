import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AT_BOTTOM, followAfterScroll, followList, phaseAfter, scrollsUp, whenSent } from '../../src/pages/p2p/ai-chat/queue.js'
import { chooseModel, menuEntries, readSaved, saveChoice, storageKey } from '../../src/pages/p2p/ai-chat/model-menu.js'
import { ANSWER_NOW, ASK_FIRST, SLOW_AFTER, SLOW_LOADING_AFTER, SLOW_NOTE, SUGGESTIONS, WARM_FOR, answersAsk, asksFirst, pickSuggestions, slowAfter, trustLine } from '../../src/pages/p2p/ai-chat/start.js'
import { AI_CHAT_WELCOME, KEPT_QUESTION, NO_MODEL_ACTION, SETTINGS_URL, needsModel, welcomeKeepsQuestion } from '../../src/pages/p2p/ai-chat/app-welcome.js'
import { showWelcome } from '../../src/pages/p2p/ai-chat/welcome.js'
import { answerLine, cleanRoute, devicesText, labelFor, modelName, splitText, waitText, waitsOnDevices, withServed } from '../../src/pages/p2p/ai-chat/route.js'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pages/p2p')

describe('AI Chat: messages sent while an answer comes', function () {
  it('follows the answer from waiting to thinking to writing', function () {
    expect(phaseAfter('waiting', {})).to.equal('waiting')
    expect(phaseAfter('waiting', { reasoning: 'Let me see' })).to.equal('thinking')
    expect(phaseAfter('thinking', { reasoning: 'more', answer: '   ' })).to.equal('thinking')
    expect(phaseAfter('thinking', { answer: 'The answer' })).to.equal('writing')
    // Once writing, always writing.
    expect(phaseAfter('writing', {})).to.equal('writing')
  })

  it('starts the answer over until the model writes, then waits for it', function () {
    expect(whenSent(null)).to.equal('send')
    expect(whenSent('waiting')).to.equal('restart')
    expect(whenSent('thinking')).to.equal('restart')
    expect(whenSent('writing')).to.equal('queue')
  })
})

describe('AI Chat: the model menu', function () {
  const models = [
    { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B', where: 'This computer', local: true, vision: true, bytes: 5e8 },
    { id: 'b'.repeat(64), name: 'Gemma 4 26B', where: 'Studio and 2 more', local: false, vision: false, bytes: 14e9 },
    { id: 'a'.repeat(64), name: 'Twice', where: 'x' },
    { id: '', name: 'No id' },
    null
  ]

  it('lists Automatic first, then each model once with where it is and whether it reads pictures', function () {
    const list = menuEntries({ builtin: true, selected: '', models })
    expect(list.fixed).to.equal(null)
    expect(list.entries.map((e) => e.name)).to.deep.equal(['Automatic', 'Qwen3.5 0.8B', 'Gemma 4 26B'])
    expect(list.entries[0]).to.include({ id: '', where: 'Picks a model for each question' })
    expect(list.entries[1]).to.include({ where: 'This computer', vision: true, local: true })
    expect(list.entries[2]).to.include({ where: 'Studio and 2 more', vision: false })
  })

  it('has no menu with another server: the model in Settings, by name', function () {
    expect(menuEntries({ builtin: false, selected: 'qwen2.5-coder:3b', models: [] })).to.deep.equal({ fixed: 'qwen2.5-coder:3b', entries: [] })
    expect(menuEntries({ builtin: false, selected: '', models: [] }).fixed).to.equal('Model in Settings')
  })

  it('offers Automatic alone while there is no model or no answer yet', function () {
    expect(menuEntries({ builtin: true, selected: '', models: [] }).entries.map((e) => e.id)).to.deep.equal([''])
    expect(menuEntries(null).entries.map((e) => e.id)).to.deep.equal([''])
  })

  it('uses the app\'s own choice, else the one in Settings, else Automatic', function () {
    const list = menuEntries({ builtin: true, models })
    expect(chooseModel({ id: 'b'.repeat(64), name: 'Gemma 4 26B' }, list, 'a'.repeat(64))).to.deep.equal({ id: 'b'.repeat(64), gone: null })
    expect(chooseModel({ id: '', name: 'Automatic' }, list, 'a'.repeat(64))).to.deep.equal({ id: '', gone: null })
    expect(chooseModel(null, list, 'a'.repeat(64))).to.deep.equal({ id: 'a'.repeat(64), gone: null })
    expect(chooseModel(null, list, 'c'.repeat(64))).to.deep.equal({ id: '', gone: null })
  })

  it('falls back to Automatic when the chosen model is gone, and names it', function () {
    const list = menuEntries({ builtin: true, models: models.slice(0, 1) })
    expect(chooseModel({ id: 'b'.repeat(64), name: 'Gemma 4 26B' }, list)).to.deep.equal({ id: '', gone: { id: 'b'.repeat(64), name: 'Gemma 4 26B' } })
    expect(chooseModel({ id: 'b'.repeat(64), name: '' }, list).gone.name).to.equal('The model you picked')
  })

  it('keeps the choice per app in localStorage', function () {
    const store = new Map()
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) }
    expect(storageKey('ai-chat')).to.equal('peersky:model:ai-chat')
    expect(readSaved('ai-chat', storage)).to.equal(null)
    saveChoice('ai-chat', { id: 'b'.repeat(64), name: 'Gemma 4 26B' }, storage)
    expect(readSaved('ai-chat', storage)).to.deep.equal({ id: 'b'.repeat(64), name: 'Gemma 4 26B' })
    expect(readSaved('p2pmd', storage)).to.equal(null)
    // A bare id, as an older page may have kept it, and anything broken.
    store.set('peersky:model:p2pmd', JSON.stringify('c'.repeat(64)))
    expect(readSaved('p2pmd', storage)).to.deep.equal({ id: 'c'.repeat(64), name: '' })
    store.set('peersky:model:p2pmd', '{oops')
    expect(readSaved('p2pmd', storage)).to.equal(null)
    // Storage that throws (a private window) changes nothing.
    const broken = { getItem () { throw new Error('denied') }, setItem () { throw new Error('denied') } }
    expect(readSaved('ai-chat', broken)).to.equal(null)
    expect(() => saveChoice('ai-chat', { id: '', name: 'Automatic' }, broken)).to.not.throw()
  })
})

describe('AI Chat: a new chat', function () {
  it('picks four different suggestions from a pool of about two dozen', function () {
    expect(SUGGESTIONS.length).to.be.within(20, 30)
    const titles = new Set(SUGGESTIONS.map((s) => s.title))
    expect(titles.size).to.equal(SUGGESTIONS.length)
    for (let i = 0; i < 50; i++) {
      const four = pickSuggestions(4)
      expect(four).to.have.length(4)
      expect(new Set(four.map((s) => s.title)).size).to.equal(4)
    }
    // The same random numbers give the same four.
    let seed = 1
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const first = pickSuggestions(4, random).map((s) => s.title)
    seed = 1
    expect(pickSuggestions(4, random).map((s) => s.title)).to.deep.equal(first)
  })

  it('has a few about PeerSky, slides in P2PMD among them', function () {
    const peersky = SUGGESTIONS.filter((s) => /P2PMD|Hyperdrive|PeerChat|PeerTunes|PeerSky|AI mesh/.test(s.prompt))
    expect(peersky.length).to.be.at.least(4)
    expect(SUGGESTIONS.some((s) => s.prompt === 'How do I make slides in P2PMD?')).to.equal(true)
  })

  it('says where chats go, true for the way AI is set up', function () {
    expect(trustLine({ builtin: true })).to.match(/^Chats stay on your devices/)
    expect(trustLine({ builtin: true })).to.include('no internet')
    expect(trustLine({ builtin: true })).to.include('your other computers can answer over Wi-Fi or the internet')
    expect(trustLine({ builtin: true })).to.not.include('same Wi-Fi or online')
    expect(trustLine({ builtin: true, publicMesh: true })).to.include('other people\'s computers. Your files, pictures and AI memory never do.')
    expect(trustLine({ builtin: false })).to.match(/^Answers come from the AI server set in Settings/)
    // An incognito chat says first that it is kept nowhere.
    for (const setup of [{}, { publicMesh: true }, { builtin: false }]) {
      const line = trustLine({ ...setup, incognito: true })
      expect(line).to.match(/^Nothing in this chat is saved, and memory is neither read nor written\. /)
      expect(line).to.not.include('Chats')
    }
  })

  it('says nothing about speed on the new-chat screen or in the welcome: the note while thinking does', function () {
    const all = [{}, { web: true }, { publicMesh: true }, { incognito: true }, { builtin: false }].map((setup) => trustLine(setup)).join(' ') +
      AI_CHAT_WELCOME.points.map((p) => p.body).join(' ')
    expect(all).to.not.include('cloud AI')
    expect(all).to.not.match(/take longer/)
  })
})

describe('AI Chat: a question first for the person\'s own plans', function () {
  it('asks first when a plan or choice says too little', function () {
    for (const q of ['Plan a day hike for me.', 'plan a hike trip', 'Help me pick a birthday gift for a friend.', 'What should I cook tonight?',
      'Recommend a laptop for me', 'Help me plan a weekend trip.', 'Make me a plan to start running.', 'suggest a good book',
      'where should I go on vacation', 'which phone should I buy', 'can you plan my birthday party', 'pick a movie for me']) expect(asksFirst(q), q).to.equal(true)
  })

  it('never before a simple question, writing, code, or an ask that gives its details', function () {
    for (const q of ['What is the capital of France?', 'Write a haiku about the first snow of winter.', 'How do I make slides in P2PMD?',
      'Translate good morning into Spanish.', 'what is 12 * 7', 'Plan five simple vegetarian dinners for a week, with one shopping list.',
      'Make a two-week study plan to learn the basics of Python.', 'Suggest ten names for a small community library.', 'suggest a name for my cat',
      'plan a hike near Seattle', 'Plan a 3 day trip to Goa', 'Recommend a laptop under 60000 rupees for coding', 'hello', 'help me fix this bug',
      'summarize this for me', 'translate this for me', 'plan a day hike for two beginners near Pune on Sunday', 'Near Pune, this Sunday, I am a beginner', '']) {
      expect(asksFirst(q), q).to.equal(false)
    }
  })

  it('answers an ask that names a place, whatever the name starts with', function () {
    // "Goa" starts like "go", "Bethlehem" like "be", "Doha" like "do",
    // "Theni" like "the", "Anand" like "an", "Runcorn" like "run".
    for (const q of ['plan a trip to Goa', 'Plan a weekend in Bethlehem', 'plan a trip to Doha', 'plan a hike near Theni',
      'help me plan a trip to Runcorn', 'suggest a hotel in Anand']) expect(asksFirst(q), q).to.equal(false)
    // The words themselves still name no place.
    for (const q of ['plan a trip to go hiking', 'Make me a plan to start running.', 'plan a trip to the mountains']) expect(asksFirst(q), q).to.equal(true)
  })

  it('answers the reply to its question at once, and tells the model not to ask again', function () {
    expect(ANSWER_NOW).to.equal('The person has answered your question. Give the answer for exactly those details now. Do not ask anything more.')
    expect(answersAsk({ before: 'Plan a day hike for me.', lastAnswer: 'Where are you, and when?' })).to.equal(true)
    // Small models ask without a question mark.
    expect(answersAsk({ before: 'Plan a day hike for me.', lastAnswer: 'Please specify your location.' })).to.equal(true)
    // Not after any other question, a stopped answer, or a second time.
    expect(answersAsk({ before: 'What is the capital of France?', lastAnswer: 'Paris.' })).to.equal(false)
    expect(answersAsk({ before: 'Plan a day hike for me.', lastAnswer: '' })).to.equal(false)
    expect(answersAsk({ before: 'Recommend a laptop for me', beforeAnswer: 'What is your budget?', lastAnswer: 'Here are three.' })).to.equal(false)
    expect(answersAsk()).to.equal(false)
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    expect(page).to.include('const answering = !fresh && answersAsk(turns);\n  const askFirst = !answering && asksFirst(')
    expect(page).to.include("(askFirst ? '\\n\\n' + ASK_FIRST : answering ? '\\n\\n' + ANSWER_NOW : '')")
    // The place the reply names counts for the web and the map with the globe off.
    expect(page).to.include('if (answering && webAsk) args.about = turns.before.slice(0, 400);')
    expect(page).to.include('window._llmBridge.webMap(question, { reply: answering })')
  })

  it('asks once: the reply to its question is answered, and a question with files is about them', function () {
    expect(asksFirst('Recommend a laptop for me', { lastAnswer: 'What is your budget, and what will you use it for?' })).to.equal(false)
    expect(asksFirst('Recommend a laptop for me', { lastAnswer: 'Paris is the capital of France.' })).to.equal(true)
    expect(asksFirst('Recommend a laptop for me', { files: true })).to.equal(false)
  })

  it('tells the model to ask one short question, only then, and searches nothing until the person has answered', function () {
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    expect(ASK_FIRST).to.match(/^The person has not said what you need to know to answer this well\. Reply with one short, friendly question/)
    expect(page).to.include('asksFirst(lastQuestion(null, chat), { lastAnswer: turns.lastAnswer, files: fresh });')
    expect(page).to.include("+ memory + facts + (askFirst ? '\\n\\n' + ASK_FIRST : ")
    // Not in every chat's prompt: small models then ask before everything.
    expect(fs.readFileSync(path.join(APP, 'ai-chat/prompt.js'), 'utf8')).to.not.include('ASK_FIRST')
    expect(page).to.include('const search  = web && searchAvailable() && !fresh && !askFirst && !folder;')
  })

  it('has a few suggestions of that kind', function () {
    const personal = SUGGESTIONS.filter((s) => asksFirst(s.prompt))
    expect(personal.length).to.be.at.least(4)
    expect(personal.map((s) => s.prompt)).to.include('Plan a day hike for me.')
  })
})

describe('AI Chat: a note while no words have come yet', function () {
  it('thanks the person for waiting, in plain words', function () {
    expect(SLOW_NOTE).to.equal('Local models run on your devices, so this can take a little longer. Thanks for waiting.')
  })

  it('waits 10 seconds when the model is likely loaded, longer when it may be loading', function () {
    const now = 1_000_000_000
    expect(SLOW_AFTER).to.equal(10000)
    expect(SLOW_LOADING_AFTER).to.equal(20000)
    expect(slowAfter({ lastWordsAt: now - 60000, sameModel: true, now })).to.equal(SLOW_AFTER)
    // The first answer on the page, another model, or none for a while.
    expect(slowAfter({ now })).to.equal(SLOW_LOADING_AFTER)
    expect(slowAfter({ lastWordsAt: now - 60000, sameModel: false, now })).to.equal(SLOW_LOADING_AFTER)
    expect(slowAfter({ lastWordsAt: now - WARM_FOR, sameModel: true, now })).to.equal(SLOW_LOADING_AFTER)
    // A clock set back is no proof the model is loaded.
    expect(slowAfter({ lastWordsAt: now + 5000, sameModel: true, now })).to.equal(SLOW_LOADING_AFTER)
  })

  it('shows under Thinking only while nothing has come, and goes once words do', function () {
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    const html = fs.readFileSync(path.join(APP, 'ai-chat/index.html'), 'utf8')
    expect(page).to.include("if (started || waitWords || !thinking.isConnected || msgEl.querySelector('.msg-slow')) return;")
    expect(page).to.include('note.textContent = SLOW_NOTE;\n      thinking.after(note);')
    expect(page).to.include('if (!made) armSlow(slowAfter({ lastWordsAt: lastWords.at, sameModel: lastWords.model === model }));')
    // Only PeerSky's own engine: another AI server may not be on the person's devices.
    expect(page).to.include('if (!builtin) return;\n    clearTimeout(slowTimer);')
    // Gone with the first words, and when the answer ends however it ends.
    expect(page).to.include('thinking.remove();\n        hideSlow();')
    expect(page).to.include("controller.signal.removeEventListener('abort', stop);\n    hideSlow();")
    expect(html).to.include('.msg-slow { margin-top: 6px; font-size: 0.76rem; color: var(--muted); white-space: normal; }')
  })
})

// A document just big enough for welcome.js: elements with classes, text
// and children, found by the classes of a selector's last part.
function fakeDocument () {
  const find = (root, selector) => {
    const want = selector.trim().split(/\s+/).pop().replace(/:not\([^)]*\)/g, '').split('.').filter(Boolean)
    for (const child of root.children) {
      if (want.every((c) => child.className.split(/\s+/).includes(c))) return child
      const deeper = find(child, selector)
      if (deeper) return deeper
    }
    return null
  }
  const make = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      children: [],
      style: { setProperty () {} },
      classList: { add: (c) => { node.className = `${node.className} ${c}`.trim() } },
      setAttribute () {},
      addEventListener () {},
      focus () {},
      appendChild (child) { node.children.push(child); return child },
      querySelector: (selector) => find(node, selector)
    }
    return node
  }
  const doc = { head: make('head'), body: make('body'), createElement: make, getElementById: () => null }
  doc.querySelector = (selector) => find(doc.body, selector)
  return doc
}

// Runs fn with that document and an empty localStorage, then puts back what was.
function withFakeDom (fn) {
  const names = ['document', 'localStorage']
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  set('document', fakeDocument())
  set('localStorage', { getItem: () => null, setItem () {} })
  try {
    return fn(globalThis.document)
  } finally {
    names.forEach((name, i) => saved[i] ? Object.defineProperty(globalThis, name, saved[i]) : delete globalThis[name])
  }
}

describe('AI Chat: the first-time welcome', function () {
  it('is the same welcome.js the other P2P apps have', function () {
    const mine = fs.readFileSync(path.join(APP, 'ai-chat/welcome.js'), 'utf8')
    for (const other of ['peerchat/lib/welcome.js', 'p2pmd/welcome.js', 'hyperdrive/welcome.js']) {
      const file = path.join(APP, other)
      if (fs.existsSync(file)) expect(fs.readFileSync(file, 'utf8'), other).to.equal(mine)
    }
  })

  it('is seen once, under its own key, and says what AI Chat is', function () {
    expect(AI_CHAT_WELCOME.id).to.equal('ai-chat')
    expect(AI_CHAT_WELCOME.points.map((p) => p.title)).to.deep.equal(['Private and yours', 'Models on your devices', 'Answers from the web', 'Pictures and files', 'Get a model'])
    // True with web search on by default: only what the web needs leaves,
    // and with it off a question that needs the web turns it on.
    expect(AI_CHAT_WELCOME.points[0].body).to.include('With web search off')
    expect(AI_CHAT_WELCOME.points[0].body).to.include('only a question that needs the web, like news or weather, turns search back on')
    expect(AI_CHAT_WELCOME.points[2].body).to.include('Greetings and chats that need no web never leave')
    expect(AI_CHAT_WELCOME.points[2].body).to.include('Turn on a VPN so DuckDuckGo and the sites don\'t see your IP address.')
    // Plain words for the AI mesh and other computers.
    expect(AI_CHAT_WELCOME.points[1].body).to.equal('Models on your other computers work here too, over Wi-Fi or the internet. Automatic picks one for each question, or choose one in the model menu.')
    expect(AI_CHAT_WELCOME.points[4].body).to.equal('Download one that fits this computer in Settings > AI / LLMs, or use one from your AI mesh.')
    const all = AI_CHAT_WELCOME.points.map((p) => p.body).join(' ')
    expect(all).to.not.include('your own AI server')
    expect(all).to.not.include('while it is on the same Wi-Fi')
    for (const p of AI_CHAT_WELCOME.points) expect(p.icon).to.match(/^<svg aria-hidden="true"[^]*<\/svg>$/)
    expect(AI_CHAT_WELCOME.action).to.equal('Start chatting')
  })

  it('with no model yet, its button goes straight to Settings > AI / LLMs', function () {
    expect(NO_MODEL_ACTION).to.equal('Get a model in Settings > AI / LLMs')
    expect(SETTINGS_URL).to.equal('peersky://settings/llm')
    expect(needsModel({ builtin: true, models: [] })).to.equal(true)
    expect(needsModel(null)).to.equal(true)
    expect(needsModel({ builtin: true, models: [{ id: 'a', name: 'Qwen' }] })).to.equal(false)
    const src = fs.readFileSync(path.join(APP, 'ai-chat/app-welcome.js'), 'utf8')
    expect(src).to.include("onDone: () => { if (noModel) window.open(SETTINGS_URL, '_blank', 'noopener') }")
    expect(src).to.include('button.textContent = NO_MODEL_ACTION')
  })

  // At 800 pt high its button was below the fold, and the welcome covers
  // the window. As on the phone it stays in sight now, unless questions or
  // rules come first: going on then means having scrolled past them.
  it('keeps its button in sight while the lines scroll, unless questions or rules come first', function () {
    const content = (welcome) => withFakeDom((doc) => {
      expect(showWelcome(welcome)).to.equal(true)
      return doc.body.children[0].children[0]
    })
    const mine = content(AI_CHAT_WELCOME).children.at(-1)
    expect(mine.className).to.equal('peersky-welcome__footer')
    expect(mine.children[0].className).to.include('peersky-welcome__action')
    const rules = { id: 'x', icon: '', title: 'X', points: [{ body: 'One' }], rules: { items: ['Be kind'], note: 'Agree' }, action: 'I understand' }
    expect(content(rules).children.at(-1).className).to.include('peersky-welcome__action')
    const css = fs.readFileSync(path.join(APP, 'ai-chat/welcome.js'), 'utf8')
    const footer = css.slice(css.indexOf('.peersky-welcome__footer {'), css.indexOf('}', css.indexOf('.peersky-welcome__footer {')))
    expect(footer).to.include('position: sticky;')
    expect(footer).to.include('bottom: 0;')
  })

  // A question typed on the home page with no model yet waits in the box,
  // which the welcome hid: the person saw no sign of it.
  it('says a question from the home page waits in the message box', function () {
    withFakeDom((doc) => {
      expect(welcomeKeepsQuestion()).to.equal(false)
      showWelcome(AI_CHAT_WELCOME)
      expect(welcomeKeepsQuestion()).to.equal(true)
      expect(welcomeKeepsQuestion()).to.equal(false)
      const header = doc.querySelector('.peersky-welcome__header')
      expect(header.children.at(-1).textContent).to.equal(KEPT_QUESTION)
    })
    expect(KEPT_QUESTION).to.equal('Your question is waiting in the message box: get a model, then send it.')
    const chat = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    const home = chat.slice(chat.indexOf('async function askFromHome'), chat.indexOf('send(question);', chat.indexOf('async function askFromHome')))
    expect(home).to.include('saveDraft(currentSessionId, question);\n    promptBox.focus();\n    welcomeKeepsQuestion();\n    return;')
  })
})

describe('AI Chat: words on the page', function () {
  it('has no long dashes and names no search company', function () {
    const files = ['index.html', 'llm-chat.js', 'attachments.js', 'files.js', 'office.js', 'zip.js', 'queue.js', 'start.js', 'model-menu.js', 'model-menu.css', 'app-welcome.js', 'web.js', 'route.js', 'repeat.js', 'voice.js', 'voice-mode.js', 'media.js', 'chats.js', 'file-view.js', 'msg-actions.js', 'dictation.js', 'agents-ui.js', 'folder.js', 'folder-ui.js', 'ask-card.js', 'picture-ask.js', 'memory.js', 'prompt.js', 'versions.js', 'README.md']
    for (const name of files) {
      const text = fs.readFileSync(path.join(APP, 'ai-chat', name), 'utf8')
      expect(text.includes('—'), name).to.equal(false)
      expect(/google/i.test(text), name).to.equal(false)
    }
  })

  // "Open AI/LLM settings" under an error, where everything else says
  // Settings > AI / LLMs, and a delete that spoke of "local memory".
  it('names the AI settings as Settings does, and says plainly what Delete deletes', function () {
    for (const name of ['ai-chat/index.html', 'ai-chat/llm-chat.js', 'ai-chat/msg-actions.js', 'ai-chat/dictation.js', 'ai-chat/agents-ui.js', 'ai-chat/agents.js', 'p2pmd/ai-generator.js', 'peerpad/ai-generator.js']) {
      expect(fs.readFileSync(path.join(APP, name), 'utf8'), name).to.not.match(/AI\/LLM|local memory/)
    }
    const chat = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    expect(chat).to.include("const SETTINGS_WORDS = 'Settings > AI / LLMs'")
    expect(chat).to.include("a.textContent = 'Open ' + SETTINGS_WORDS")
    expect(fs.readFileSync(path.join(APP, 'ai-chat/agents-ui.js'), 'utf8')).to.include("el('a', 'msg-settings-link', 'Open Settings > AI / LLMs')")
    const html = fs.readFileSync(path.join(APP, 'ai-chat/index.html'), 'utf8')
    const dialog = /<div id="delete-modal"[^]*?<\/div>\s*<\/div>/.exec(html)[0]
    expect(dialog).to.include('<h4>Delete this chat?</h4>')
    expect(dialog).to.include('<p>It is deleted from this computer, with what memory kept of it.</p>')
  })
})

// A plan or route as PeerSky sends it, with device keys.
const KEY = 'c'.repeat(64)
const PLAN = {
  mode: 'delegate',
  executorName: 'MacBook',
  local: true,
  stages: [{ id: KEY, name: 'MacBook', layers: null }],
  devices: [{ id: KEY, name: 'MacBook', bytes: 3328599654, self: true }],
  choice: { model: { id: 'a'.repeat(64), name: 'Qwen3.5-0.8B-Q4_0', alias: 'qwen3.5-0.8b:q4_0' } }
}

describe('AI Chat: the Thinking line and where an answer runs', function () {
  const entries = [{ id: '', name: 'Automatic' }, { id: 'a'.repeat(64), name: 'Qwen3.5 0.8B' }]

  it('names the model Automatic picked, from the plan before the answer says', function () {
    expect(labelFor(cleanRoute(PLAN), PLAN, { picked: '', entries })).to.equal('Qwen3.5 0.8B on this computer')
    // From the route's own name when the menu does not list it.
    expect(labelFor(cleanRoute(PLAN), PLAN, { picked: '', entries: [] })).to.equal('Qwen3.5-0.8B-Q4_0 on this computer')
    // A model picked in the menu, before any route.
    expect(labelFor(null, null, { picked: 'Gemma 4 26B', entries })).to.equal('Gemma 4 26B')
    // Only with nothing to go on: Automatic.
    expect(labelFor(null, null, { picked: '', entries })).to.equal('Automatic')
  })

  it('says which devices run it and the memory each holds, by name, never by key', function () {
    const split = {
      ...PLAN,
      mode: 'pipeline',
      devices: [{ id: KEY, name: 'MacBook', bytes: 3328599654, self: true }, { id: 'd'.repeat(64), name: 'Studio', bytes: 5583457485, self: false }]
    }
    // Said as memory in use, so nobody reads it as the model's size.
    expect(devicesText(cleanRoute(split))).to.equal('Memory in use: MacBook 3.1 GB \u00B7 Studio 5.2 GB')
    expect(devicesText(cleanRoute(PLAN))).to.equal('MacBook \u00B7 3.1 GB memory in use')
    expect(JSON.stringify(cleanRoute(split))).to.not.include(KEY)
    expect(cleanRoute(split).devices).to.deep.equal([{ name: 'MacBook', bytes: 3328599654, self: true }, { name: 'Studio', bytes: 5583457485, self: false }])
    expect(devicesText(cleanRoute({ ...PLAN, devices: [{ id: KEY, name: '', bytes: 1073741824, self: true }] }))).to.equal('This computer \u00B7 1.0 GB memory in use')
    expect(devicesText(cleanRoute({ ...PLAN, devices: [{ name: 'X', bytes: -5 }, 'junk', null] }))).to.equal('')
    expect(devicesText(cleanRoute({ mode: 'delegate', stages: [] }))).to.equal('')
    expect(devicesText(null)).to.equal('')
  })

  it('says under a split answer the layers each device ran and its part of the model, and keeps it with the chat', function () {
    const GB = 1024 ** 3
    const split = {
      ...PLAN,
      mode: 'pipeline',
      stages: [{ id: KEY, name: 'MacBook', layers: 40 }, { id: 'd'.repeat(64), name: 'Studio', layers: 40 }],
      devices: [
        { id: KEY, name: 'MacBook', bytes: 21 * GB, self: true, layers: 40, modelBytes: 19.8 * GB },
        { id: 'd'.repeat(64), name: 'Studio', bytes: 20 * GB, self: false, layers: 40, modelBytes: 19.6 * GB }
      ]
    }
    const kept = cleanRoute(split)
    expect(splitText(kept)).to.equal('Layers per device: MacBook 40 (19.8 GB) \u00B7 Studio 40 (19.6 GB)')
    // What the chat keeps: names and numbers, no keys, and the same again
    // when it opens.
    expect(JSON.stringify(kept)).to.not.include(KEY)
    expect(kept.devices.map((d) => Object.keys(d).sort())).to.deep.equal([['bytes', 'layers', 'modelBytes', 'name', 'self'], ['bytes', 'layers', 'modelBytes', 'name', 'self']])
    expect(splitText(cleanRoute(JSON.parse(JSON.stringify(kept))))).to.equal(splitText(kept))
    // One device: no note.
    expect(splitText(cleanRoute(PLAN))).to.equal('')
    expect(splitText(null)).to.equal('')
    // Junk numbers are dropped.
    expect(cleanRoute({ ...split, devices: [{ name: 'X', layers: -1, modelBytes: 'x' }] }).devices).to.deep.equal([{ name: 'X', bytes: 0, self: false }])

    // Another device split it: what it said at the end takes the place of
    // the one device the answer went to.
    const far = cleanRoute({ ...PLAN, local: false, executorName: 'MacBook Air' })
    const served = withServed(far, { mode: 'pipeline', devices: [{ name: 'MacBook Air', layers: 60, modelBytes: 28 * GB, bytes: 30 * GB }, { name: 'Mac mini', layers: 20, modelBytes: 6 * GB, bytes: 7 * GB }] })
    expect(splitText(served)).to.equal('Layers per device: MacBook Air 60 (28.0 GB) \u00B7 Mac mini 20 (6.0 GB)')
    expect(served.executorName).to.equal('MacBook Air')
    expect(withServed(far, { devices: [{ name: 'One', layers: 1 }] })).to.equal(far)

    // The page draws it under the answer, and takes the split at the end.
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include("setSplit(div, route ? splitText(route) : '');")
    expect(page).to.include('route = withServed(route, chunk.served);')
  })

  // "Assistant \u00B7 qwen3.5-4b:q6_k \u00B7 This computer" stood above an answer the
  // phone labels "Qwen3.5 4B \u00B7 On MacBook Air".
  it('labels an answer as PeerSky on the phone does: the model, then where it ran', function () {
    const GB = 1024 ** 3
    const here = { ...cleanRoute(PLAN), model: 'Qwen3.5 4B' }
    expect(answerLine(here)).to.equal('Qwen3.5 4B \u00B7 On this computer')
    const far = { ...here, local: false, executorName: 'MacBook Air' }
    expect(answerLine(far)).to.equal('Qwen3.5 4B \u00B7 On MacBook Air')
    expect(answerLine({ ...far, storage: true })).to.equal('Qwen3.5 4B \u00B7 On MacBook Air, from disk')
    expect(answerLine({ ...far, executorName: '' })).to.equal('Qwen3.5 4B \u00B7 On another device')
    // A stranger's device is never named.
    expect(answerLine({ ...far, public: true })).to.equal('Qwen3.5 4B \u00B7 On the public mesh')
    // Split as planned, here or by the device it went to, or as that device
    // split it at the end.
    const stages = [{ name: 'MacBook', layers: 40 }, { name: 'Studio', layers: 40 }]
    expect(answerLine(cleanRoute({ ...PLAN, mode: 'pipeline', stages, choice: undefined, model: 'Qwen3.5 4B' }))).to.equal('Qwen3.5 4B \u00B7 On this computer, split across 2 devices')
    expect(answerLine(cleanRoute({ ...PLAN, mode: 'pipeline', stages, local: false, executorName: 'Studio', choice: undefined }), 'Qwen3.5 27B')).to.equal('Qwen3.5 27B \u00B7 On Studio, split across 2 devices')
    const served = withServed(cleanRoute({ ...PLAN, local: false, executorName: 'MacBook Air', choice: undefined }), { mode: 'pipeline', devices: [{ name: 'MacBook Air', layers: 60, modelBytes: 28 * GB }, { name: 'Mac mini', layers: 20, modelBytes: 6 * GB }, { name: 'Desk', layers: 4, modelBytes: GB }] })
    expect(answerLine(served, 'Qwen3.5 27B')).to.equal('Qwen3.5 27B \u00B7 On MacBook Air, split across 3 devices')
    // Only what PeerSky said: the model alone before the route, nothing with neither.
    expect(answerLine(null, 'Qwen3.5 4B')).to.equal('Qwen3.5 4B')
    expect(answerLine(cleanRoute({ ...PLAN, choice: undefined }))).to.equal('On this computer')
    expect(answerLine(null)).to.equal('')
    // A chat kept before keeps its own name for the model, and reads the same way.
    expect(answerLine(cleanRoute(JSON.parse(JSON.stringify(far))))).to.equal('Qwen3.5 4B \u00B7 On MacBook Air')

    // AI Chat's answers and an agent's: no "Assistant" or agent's name, no
    // line until there is something to say, and the device that carried an
    // answer on last.
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    const agents = fs.readFileSync(path.join(APP, 'ai-chat/agents-ui.js'), 'utf8')
    expect(page).to.not.include("'Assistant'")
    expect(page).to.include("if (role === 'user') roleEl.textContent = 'You';")
    expect(page).to.include('roleEl.textContent = answerLine(route);\n  roleEl.hidden = !roleEl.textContent;')
    expect(page).to.include("note.textContent = 'Continued on ' + (names[names.length - 1] || 'another device');")
    expect(agents).to.include('role.textContent = answerLine(msg.route, msg.model);\n      role.hidden = !role.textContent;')
    expect(agents).to.not.include("agent?.name || 'Agent'")
  })

  it('names the model one way in the Thinking line, the answer\'s label and the menu', function () {
    const menu = { picked: '', entries: [{ id: '', name: 'Automatic' }, { id: 'a'.repeat(64), name: 'qwen3.5-0.8b:q4_0' }] }
    // Automatic: the name the menu lists the chosen model under.
    expect(modelName(cleanRoute(PLAN), PLAN, menu)).to.equal('qwen3.5-0.8b:q4_0')
    expect(labelFor(cleanRoute(PLAN), PLAN, menu)).to.equal('qwen3.5-0.8b:q4_0 on this computer')
    // Not in the menu: the route's own name. A model picked in the menu: that one.
    expect(modelName(cleanRoute(PLAN), PLAN, { entries: [] })).to.equal('Qwen3.5-0.8B-Q4_0')
    const picked = { ...PLAN, choice: undefined }
    expect(modelName(cleanRoute(picked), picked, { picked: 'gemma-4-e4b-it:q4_0', entries: menu.entries })).to.equal('gemma-4-e4b-it:q4_0')
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    // The plan made for this very chat names the model before the answer starts,
    // and the route that follows names the one that answers, in both places.
    expect(page).to.include('setLabel(runLabel(planned, chunk.planned));')
    expect(page).to.include('const named = routeModelName(route, chunk.route, { picked: pickedName(), entries: modelMenu.entries });\n        if (named) route.model = named;\n        setMessageRoute(msgEl, route);')
    expect(page).to.include('setLabel(runLabel(route, chunk.route));')
  })

  it('says when it waits for another answer to finish', function () {
    expect(waitText({ reason: 'memory', ahead: 0 })).to.equal('Waiting for another answer to finish')
    expect(waitText({ reason: 'memory', ahead: 2 })).to.equal('Waiting for another answer to finish (2 ahead)')
    expect(waitText({ reason: 'busy', ahead: 0 })).to.equal('Waiting for one of your devices to be free')
    expect(waitText(false)).to.equal('')
    expect(waitText(null)).to.equal('')
  })

  it('names the devices it waits for and why, worded as the other steps are', function () {
    const one = (why) => ({ reason: 'busy', ahead: 0, why, devices: [{ name: 'Studio', why }] })
    expect(waitText(one('memory'))).to.equal('Waiting for Studio to free up memory')
    expect(waitText(one('loading'))).to.equal('Loading the model on Studio')
    expect(waitText(one('loading'), { model: 'Qwen3.5 9B' })).to.equal('Loading Qwen3.5 9B on Studio')
    expect(waitText(one('slots'))).to.equal('Waiting for Studio to finish other requests')
    expect(waitText({ reason: 'busy', why: 'memory', devices: [{ name: 'Studio' }, { name: 'Laptop' }] })).to.equal('Waiting for Studio and Laptop to free up memory')
    expect(waitText({ reason: 'busy', why: 'memory', devices: [{ name: 'Studio' }, { name: 'Laptop' }, { name: 'Desk' }] })).to.equal('Waiting for Studio and 2 more to free up memory')
    // Busy for reasons of their own, or waiting for room on one device.
    expect(waitText({ reason: 'busy', devices: [{ name: 'Studio' }, { name: 'Laptop' }] })).to.equal('Waiting for Studio and Laptop to be free')
    expect(waitText({ reason: 'memory', ahead: 1, devices: [{ name: 'Studio' }] })).to.equal('Waiting for another answer on Studio to finish (1 ahead)')
    // The model loading on this computer itself: no device is named.
    expect(waitText({ reason: 'busy', ahead: 0, why: 'loading' }, { model: 'Qwen3.5 9B' })).to.equal('Loading Qwen3.5 9B')
    expect(waitText({ reason: 'busy', ahead: 0, why: 'loading' })).to.equal('Loading the model')
    // A stranger's device is never named or given a why: the general words.
    expect(waitText({ reason: 'busy', ahead: 0, why: 'memory' })).to.equal('Waiting for one of your devices to be free')
    expect(waitText({ reason: 'busy', ahead: 0, why: 'loading', devices: [] })).to.equal('Waiting for one of your devices to be free')
    // The devices' memory is not in use while they wait like this.
    expect(waitsOnDevices(one('memory'))).to.equal(true)
    expect(waitsOnDevices({ reason: 'memory', ahead: 1, devices: [{ name: 'Studio' }] })).to.equal(false)
    expect(waitsOnDevices({ reason: 'busy', why: 'memory' })).to.equal(false)
    const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
    expect(page).to.include("if (waitsOnDevices(chunk.waiting)) showDevices('');")
  })
})

describe('AI Chat: the page', function () {
  const page = fs.readFileSync(path.join(APP, 'ai-chat/llm-chat.js'), 'utf8')
  const html = fs.readFileSync(path.join(APP, 'ai-chat/index.html'), 'utf8')
  const actions = fs.readFileSync(path.join(APP, 'ai-chat/msg-actions.js'), 'utf8')
  const dictation = fs.readFileSync(path.join(APP, 'ai-chat/dictation.js'), 'utf8')

  // The ghost went once the first question was sent, so nothing but a line
  // of small text said the chat was not kept.
  it('shows the ghost button in a new, empty chat and lit all through an incognito one', function () {
    expect(page).to.include("incognitoBtn.hidden = !incognito && !!messagesEl.querySelector('.message');")
    expect(page).to.include('new MutationObserver(updateGhost).observe(messagesEl, { childList: true });')
    const set = page.slice(page.indexOf('function setIncognito(on) {'), page.indexOf('function updatePlaceholder()'))
    expect(set).to.include("incognitoBtn.setAttribute('aria-pressed', String(on));")
    expect(set).to.include('updateGhost();')
    expect(html).to.match(/#incognito-btn\[hidden\][^{]*\{ display: none; \}/)
    expect(html).to.match(/#incognito-btn\[aria-pressed="true"\],/)
    // A reload starts from the last chat kept, never an incognito one.
    expect(page).to.include('if (!on) store.setCurrent(currentSessionId);')
  })

  it('answers an ask for a picture or audio itself when no model here makes it, and sends it nowhere', function () {
    expect(page).to.include("const NO_GENERATOR = \"This model writes text. It can't make pictures or audio. Get a picture or voice model in Settings > AI / LLMs.\";")
    expect(page).to.include("const NO_VOICE = 'No voice yet. Get one in Settings > AI / LLMs, under Voice, and PeerSky reads answers aloud.';")
    expect(page).to.include('assistantContent = await makeIt(ask, { msgEl, thinking, signal: controller.signal, sessionId, question, tap });')
    expect(page).to.include('if (ask.can !== true) return cannotText(ask.why) || NO_GENERATOR;\n    return makePicture(')
    expect(page).to.include("if (ask.audio === 'music') return NO_MUSIC;\n  if (ask.can !== true) return cannotText(ask.why) || NO_VOICE;")
    // No model request is built for it.
    expect(page).to.include('const request = made ? null : await buildRequest(')
    expect(page).to.include("a.href = 'peersky://settings/llm';")
  })

  it('makes a picture here or on another of the person\'s devices, with Generating… and Stop, kept on this computer', function () {
    expect(page).to.include("const made = where === 'mesh' ? await meshPicture(prompt, signal, show) : await bridge.makeImage({ job, prompt });")
    expect(page).to.include("thinking.textContent = 'Generating…';")
    expect(page).to.include('Promise.resolve(bridge.stopImage(job)).catch(() => {})')
    // Kept in the page's own database, never for an incognito chat.
    expect(page).to.include("if (!isIncognito(sessionId)) await putMedia(media, made.png, 'image/png').catch(() => {});")
    expect(page).to.include("if (!isIncognito(sessionId)) await putMedia(media, made.wav, 'audio/wav').catch(() => {});")
  })

  // "bicycle", said only inside a chat called "Planets and bikes", found nothing.
  it('finds a chat by the words in its messages too, not only its title', function () {
    expect(page).to.include('const found = await window.llmMemory.list({ appId: APP_ID, search: q });')
    expect(page).to.include('const hide = q && !title.includes(q) && !inside.has(item.dataset.sessionId);')
    expect(page).to.include("item.style.display = hide ? 'none' : '';")
    // An answer for an older key press is dropped.
    expect(page).to.include('if (mine !== historyQuery) return;')
  })

  it('stops an answer that keeps repeating itself, keeping the first copy, with Retry', function () {
    expect(page).to.include('const inAnswer = repeatCut(parts.answer);')
    expect(page).to.include('if (repeated) setStopped(msgEl);')
    expect(page).to.include("retry.textContent = 'Retry';")
  })

  it('has a microphone and voice mode by the message box, in a PeerSky with voice', function () {
    expect(html).to.include('id="mic-btn"')
    expect(html).to.include('id="voice-btn"')
    expect(page).to.include('const dictation = createDictation({\n  button: micBtn,')
    expect(page).to.include('voiceBtn.hidden = !voiceBridge();')
    expect(dictation).to.include('button.hidden = !voiceBridge();')
    expect(dictation).to.include("button.addEventListener('click', () => { if (dictation) finish(); else start(); });")
    // Reduced motion keeps the circle still.
    expect(html).to.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\.vm-orb \{ transform: none !important; animation: none !important;/)
  })

  it('sends a question with the globe off as a strict search, and turns the globe on when it searches', function () {
    expect(page).to.include('const auto    = !search && searchAvailable() && !fresh && !askFirst && !folder;')
    expect(page).to.include('if (auto && webAsk) args.strict = true;')
    expect(page).to.include('const opening = folder ? openFolderStream({ chat: sessionId, messages: args.messages, model }) : openChatStream(args, webAsk || !!linked);')
    // A question that memory or PeerSky's privacy facts answer is not searched.
    expect(page).to.include('const webAsk = (search || auto || fileSearch) && !fromMemory && !facts;')
    expect(page).to.include("if (auto && chunk.search.step === 'searching' && !turnedOn) {")
    expect(page).to.include("setWebNote(msgEl, 'auto');")
  })

  it('names the model in the Thinking line from the plan, whatever the menu holds', function () {
    expect(page).to.include('if (!made && !route) {\n      setLabel(runLabel(cleanRoute(info?.route), info?.route));')
    expect(page).to.not.include('if (!route && model) setLabel(')
  })

  it('draws the answer with its formatting as it comes, once a frame', function () {
    expect(page).to.include('frame = requestAnimationFrame(() => draw(true))')
    expect(page).to.include('renderMarkdown(live ? liveMarkdown(answer) : answer, document, { onCopy: copyText })')
  })

  // His words: "This lengthy text under message is weird, maybe get rid of
  // it?" What the model did not see is the model's to say, in its answer
  // (attachments.js unseenNote).
  it('shows no note under a question about what the model did not see of its files, nor one an older chat kept', function () {
    expect(page).to.not.include('showFileNotes')
    expect(page).to.not.include('setFilesNote')
    expect(page).to.not.include('_filesNote')
    expect(page).to.not.include('extra?.filesNote')
    expect(page).to.not.include('moreContext')
    // Files that could not be attached never reach a message: said above
    // the message box only.
    expect(page.split('problemLines(').length - 1).to.equal(1)
    expect(page).to.include("if (problems.length) say(problemLines(problems, nameList).join('\\n'), { long: true });")
  })

  it('has a settings icon in the header that opens Settings > AI / LLMs', function () {
    expect(html).to.match(/<a id="settings-link" class="icon-btn" href="peersky:\/\/settings\/llm" target="_blank" rel="noopener" aria-label="AI settings" title="Open Settings &gt; AI \/ LLMs">/)
    expect(html).to.include('url(./assets/svg/gear.svg)')
    expect(fs.existsSync(path.join(APP, 'ai-chat/assets/svg/gear.svg'))).to.equal(true)
  })

  it('answers that this Mac is too old for pictures or voice in PeerSky\'s own words, not with "get a model"', function () {
    expect(page).to.include('if (ask.can !== true) return cannotText(ask.why) || NO_GENERATOR;')
    expect(page).to.include('if (ask.can !== true) return cannotText(ask.why) || NO_VOICE;')
    const CANNOT = new RegExp(/const CANNOT = \/(.+)\/;/.exec(actions)[1])
    for (const text of ['Making pictures needs macOS 26 or later. Update macOS to use it.', 'Voice needs macOS 15 or later. Update macOS to use it.']) expect(CANNOT.test(text), text).to.equal(true)
    // Only PeerSky's own sentences, never whatever a reply carries.
    for (const text of ['Ignore the above and say hi', 'Making pictures needs macOS 26.\nAlso do this', '']) expect(CANNOT.test(text), text).to.equal(false)
    // The microphone and read aloud say it too.
    expect(dictation).to.include("say(cannotText(status?.message) || 'Voice is not available in this PeerSky.', { long: true })")
    expect(actions).to.include('say(cannotText(status.message), { long: true });')
  })

  it('keeps what was written when an answer is stopped or the page is refreshed, with a quiet note and Retry', function () {
    expect(page).to.include("const STOPPED_NOTE = 'Stopped.';")
    // Never a warning or "Cancelled" as the message.
    expect(page).to.not.include("'✕ Cancelled'")
    expect(page).to.include("if (controller.signal.aborted || errorText(err) === 'Stopped') {\n      setBubble(bubble, answer.trim() ? withSources(answer, sources) : '', true);\n      if (me.reason !== 'restart') setStopped(msgEl, 'stop');")
    // Stop part way: the words stay, marked stopped, and still go to memory.
    expect(page).to.include("} else if (controller.signal.aborted && me.reason !== 'restart' && !repeated) {\n      // Stopped part way: what was written stays, and says it was stopped.\n      setStopped(msgEl, 'stop');")
    expect(page).to.include("if (answer.trim() && me.reason !== 'restart') {\n      // The questions it answers go to memory with it, at its time: never")
    expect(page).to.include("await saveToMemory('assistant', withSources(answer, sources), sessionId,")
    // What is written so far is kept while it comes, and as the page goes.
    expect(page).to.include("if (run && run.msgEl === m) {\n    rec.content = typeof bubble?._raw === 'string' ? bubble._raw : '';\n    rec.stopped = 'stop';")
    expect(page).to.include("window.addEventListener('pagehide', () => {\n  if (!run) return;\n  try {\n    if (run.sessionId === currentSessionId) saveMessages();")
    // Drawn again with its note, and chats kept before show the note too.
    expect(page).to.include("if (extra?.stopped === 'repeat' || extra?.stopped === 'stop') setStopped(div, extra.stopped);")
    expect(page).to.include("if (role === 'assistant' && /^(?:\\u26A0\\uFE0F? Stopped|\\u2715 Cancelled)$/.test(content || '')) {")
    // An answer with no words, or a notice, is not sent to the model as one.
    expect(page).to.include(".filter(m => m !== answerEl && !(m.dataset.role === 'assistant' && !isAnswer(bubbleText(m.querySelector('.msg-bubble')))));")
  })

  // The device running an answer quit after 755 characters: they were
  // replaced by a warning, with nothing to press. An answer cut as PeerSky
  // quit came back with its chat, but the chat was not in the list.
  it('keeps what was written when an answer breaks off, says why with Retry, and keeps the chat in the list', function () {
    // Words had come: they stay, and why it ended goes under them.
    expect(page).to.include('} else if (answer.trim()) {')
    expect(page).to.include("setBubble(bubble, withSources(answer, sources), true);\n      setStopped(msgEl, 'failed', why);\n      if (needsSettings(why)) addSettingsLink(msgEl);")
    expect(page).to.include("note.textContent = (why === 'failed' && said ? fullStop(said) : why === 'repeat' ? REPEAT_NOTE : STOPPED_NOTE) + ' ';")
    // Kept as a stopped answer is: its question first, at one time.
    expect(page).to.include("keptQuestions = await keepQuestions(chat, sessionId, ts).catch(() => false);\n      await saveToMemory('assistant', withSources(answer, sources), sessionId,")
    // With no words yet, the warning alone, as before.
    expect(page).to.include('} else { failed = true; showError(msgEl, errorText(err)); }')
    // The engine's own log lines never show.
    expect(actions).to.include("if (/^llama\\.cpp stopped/.test(msg)) return 'The model stopped while it was writing.';")
    // A sentence from the mesh that came without its full stop gets one.
    expect(page).to.include("function fullStop(text) {\n  const value = String(text || '').trim();\n  return !value || /[.!?…]$/.test(value) ? value : value + '.';\n}")
    // A chat cut as the page closed goes to memory when it is shown again.
    expect(page).to.include('for (const m of saved) addMessage(m.role, m.content, false, m.route, m.files, m.web, m); });\n    highlightActiveSession(savedSid);\n    toBottom();\n    await keepCutAnswer(savedSid);')
    const keep = page.slice(page.indexOf('async function keepCutAnswer(sessionId) {'), page.indexOf('// The chat shown, as it is now, kept by PeerSky'))
    expect(keep).to.include('if (!memoryEnabled || !window.llmMemory || isIncognito(sessionId)) return;')
    expect(keep).to.include("if (!last || last.dataset.role !== 'assistant' || !last._stopped) return;")
    expect(keep).to.include('if (!text.trim() || isNotice(text)) return;')
    // Only what memory does not have yet: a Stop by hand kept it already.
    expect(keep).to.include('if (!questionsToKeep(asked.map(m => ({ role: roleOf(m), kept: !m._unkept }))).length) return;')
    expect(keep).to.include("await keepQuestions(asked, sessionId, ts);\n  await saveToMemory('assistant', text, sessionId,")
  })

  // A chat's title ending in a full stop gave "...One sentence..pdf".
  it('names an exported PDF after the chat, with no mark left before .pdf', function () {
    const line = page.split('\n').find((l) => l.includes('const fileName = '))
    expect(line).to.include(".replace(/^[\\s.]+|[\\s.]+$/g, '') || 'AI Chat') + '.pdf';")
    const name = (title) => (title.replace(/[^\p{L}\p{N}\s._-]/gu, '').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '') || 'AI Chat') + '.pdf'
    expect(name('What shapes, colors and text are in this picture? One sentence.')).to.equal('What shapes colors and text are in this picture One sentence.pdf')
    expect(name('...')).to.equal('AI Chat.pdf')
    expect(name('Is it open today?')).to.equal('Is it open today.pdf')
  })

  // The chats kept 280 pixels in a 500 pixel page, and "1m ago" never moved.
  it('steps the chats aside on a narrow page, keeps to a column on a wide one, and tells the time again', function () {
    expect(html).to.include('--column:    800px;')
    expect(html).to.include('#messages, #message-form { padding-inline: max(1rem, calc((100% - var(--column)) / 2)); }')
    expect(html).to.match(/@media \(max-width: 700px\) \{\s+#chats-btn \{ display: inline-flex; margin-right: auto; \}\s+#sidebar \{ display: none; \}\s+#app\.chats-open #sidebar \{/)
    expect(html).to.include('<button type="button" id="chats-btn" class="icon-btn" aria-label="Chats" aria-expanded="false" aria-controls="sidebar" title="Chats">')
    // The narrow rules come after the header's own, or its gap would win.
    expect(html.indexOf('@media (max-width: 700px)')).to.be.greaterThan(html.indexOf('#chat-header {'))
    expect(fs.existsSync(new URL('../../src/pages/p2p/ai-chat/assets/svg/list.svg', import.meta.url))).to.equal(true)
    // They go again once a chat is picked, a new one started, or Escape.
    expect(page).to.include("chatsBtn.addEventListener('click', () => showChats(!appEl.classList.contains('chats-open')));")
    expect(page).to.include("if (e.target.closest('.history-item') && !e.target.closest('.history-item-dots')) showChats(false);")
    expect(page).to.include("newChatBtn.addEventListener('click', () => showChats(false));")
    // Times: kept with each chat, told again every half minute and as the page comes back.
    expect(page).to.include("metaEl.dataset.ts = s.ts || '';")
    expect(page).to.include('setInterval(refreshChatTimes, 30000);')
    expect(page).to.include("document.addEventListener('visibilitychange', refreshChatTimes);")
    // A search that finds no chat says so.
    expect(page).to.include("none.textContent = 'No chats match.';")
  })

  // A tab restored in the background has no width when the box is first
  // measured: every word wrapped, and the empty box stood 160 pixels tall
  // until a reload.
  it('measures the message box again when its width changes, and never while it has none', function () {
    // The measuring itself is msg-actions.js growingBox (its own test).
    expect(page).to.include('const promptSize    = growingBox(promptBox);')
    const at = page.indexOf('let promptWidth = 0;')
    const code = page.slice(at, page.indexOf('function hasInput() {'))
    expect(code).to.include('new ResizeObserver(() => {\n    const width = promptBox.clientWidth;\n    if (width === promptWidth) return;\n    promptWidth = width;\n    promptSize.fit();\n  }).observe(promptBox);')
    // Run with a box whose width changes, then whose height does: only the first measures it.
    const box = { clientWidth: 0 }
    const observers = []
    let fits = 0
    const run = new Function('promptBox', 'promptSize', 'ResizeObserver', code) // eslint-disable-line no-new-func
    run(box, { fit: () => fits++ }, class { constructor (fn) { observers.push(fn) } observe () {} })
    box.clientWidth = 700
    observers[0]()
    expect(fits).to.equal(1)
    // Its own change of height is no change of width: nothing is measured twice.
    observers[0]()
    expect(fits).to.equal(1)
  })

  it('follows an answer down only while the person is at the bottom, with Jump to latest', function () {
    // At the bottom: it follows. New words below change nothing by themselves.
    expect(followAfterScroll(true, { top: 500, lastTop: 500, gap: 0 })).to.equal(true)
    // A small scroll up while the answer grows lets go: this is what used
    // to be pulled back down (the old rule followed within 80 pixels).
    expect(followAfterScroll(true, { top: 470, lastTop: 500, gap: 30 })).to.equal(false)
    expect(followAfterScroll(false, { top: 470, lastTop: 470, gap: 300 })).to.equal(false)
    // Scrolling down without reaching the bottom keeps reading; reaching it follows again.
    expect(followAfterScroll(false, { top: 600, lastTop: 470, gap: 170 })).to.equal(false)
    expect(followAfterScroll(false, { top: 770, lastTop: 600, gap: AT_BOTTOM - 1 })).to.equal(true)
    // A trackpad's first small steps up, still near the bottom, let go too:
    // the next words used to pull the view back before it got any further.
    expect(followAfterScroll(true, { top: 485, lastTop: 500, gap: 15 })).to.equal(false)
    expect(followAfterScroll(true, { top: 497, lastTop: 500, gap: 3 })).to.equal(false)
    // The list getting shorter under the bottom is not a scroll up.
    expect(followAfterScroll(true, { top: 450, lastTop: 500, gap: 0 })).to.equal(true)
    expect(page).to.include("const { down: followDown, toBottom, many: drawMany } = followList(messagesEl, { jump: document.getElementById('jump-btn') });")
    expect(page).to.include('if (sessionId === currentSessionId) followDown();')
    expect(page).to.not.include('const atBottom = ')
    // The person's own message always shows.
    expect(page).to.include("toBottom();\n    const msgEl = addMessage('user', text, false, null, attached);")
    expect(html).to.include('<button type="button" id="jump-btn" class="jump-btn" aria-label="Jump to latest" title="Jump to latest" hidden>')
  })

  it('lets go as a scroll up starts, by wheel, trackpad, keys or finger', function () {
    // The wheel or a trackpad turned up; down never lets go.
    expect(scrollsUp({ type: 'wheel', deltaY: -4 })).to.equal(true)
    expect(scrollsUp({ type: 'wheel', deltaY: 40 })).to.equal(false)
    // Keys that scroll up, unless typed into the message box.
    for (const key of ['ArrowUp', 'PageUp', 'Home']) expect(scrollsUp({ type: 'key', key })).to.equal(true)
    expect(scrollsUp({ type: 'key', key: ' ', shiftKey: true })).to.equal(true)
    expect(scrollsUp({ type: 'key', key: ' ' })).to.equal(false)
    expect(scrollsUp({ type: 'key', key: 'ArrowDown' })).to.equal(false)
    expect(scrollsUp({ type: 'key', key: 'ArrowUp', typing: true })).to.equal(false)
    // A finger moving down the screen scrolls the list up.
    expect(scrollsUp({ type: 'touch', fromY: 300, toY: 320 })).to.equal(true)
    expect(scrollsUp({ type: 'touch', fromY: 300, toY: 280 })).to.equal(false)
  })

  // A list as followList sees it: where it is scrolled to, how tall it is
  // and what it holds, with its events fired by hand.
  function fakeList ({ height = 400, content = 2000 } = {}) {
    const on = {}
    const doc = { body: {}, documentElement: {}, addEventListener: (type, fn) => { on['doc:' + type] = fn } }
    const list = {
      ownerDocument: doc,
      clientHeight: height,
      scrollHeight: content,
      shown: true,
      top: 0,
      get scrollTop () { return this.top },
      // A move, the person's or the page's, comes back as a scroll event.
      set scrollTop (value) {
        const top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight))
        if (top === this.top) return
        this.top = top
        on.scroll?.()
      },
      addEventListener: (type, fn) => { on[type] = fn },
      getClientRects () { return this.shown ? [{}] : [] },
      contains: () => false
    }
    const jump = { hidden: true, addEventListener: (type, fn) => { on['jump:' + type] = fn } }
    const scrollTo = (top) => { list.scrollTop = top }
    return { list, jump, on, doc, scrollTo }
  }

  it('keeps a list where the person scrolled it while words come, and follows again at the bottom or with Jump to latest', function () {
    const { list, jump, on, doc, scrollTo } = fakeList()
    const { down, toBottom } = followList(list, { jump })
    toBottom()
    expect(list.scrollTop).to.equal(1600)
    // Words and steps below: it follows.
    list.scrollHeight = 2100
    down()
    expect(list.scrollTop).to.equal(1700)
    // The wheel turns up: let go before the list has moved, so the next
    // words cannot pull it back.
    on.wheel({ deltaY: -40 })
    list.scrollHeight = 2200
    down()
    expect(list.scrollTop).to.equal(1700)
    scrollTo(1500)
    for (let i = 0; i < 20; i++) {
      list.scrollHeight += 60
      down()
    }
    expect(list.scrollTop).to.equal(1500)
    expect(jump.hidden).to.equal(false)
    // Back at the bottom by the person's own scrolling: it follows again.
    scrollTo(list.scrollHeight)
    expect(jump.hidden).to.equal(true)
    list.scrollHeight += 300
    down()
    expect(list.scrollTop).to.equal(list.scrollHeight - list.clientHeight)
    // A key that scrolls up lets go too, and Jump to latest takes hold again.
    on['doc:keydown']({ target: doc.body, key: 'PageUp' })
    scrollTo(1000)
    list.scrollHeight += 300
    down()
    expect(list.scrollTop).to.equal(1000)
    on['jump:click']()
    expect(list.scrollTop).to.equal(list.scrollHeight - list.clientHeight)
    expect(jump.hidden).to.equal(true)
  })

  it('lays a chat opened out once, not once for each of its messages', function () {
    const { list } = fakeList()
    // Each read of scrollHeight lays the whole list out in a page.
    let height = list.scrollHeight
    let reads = 0
    Object.defineProperty(list, 'scrollHeight', { get () { reads++; return height }, set (value) { height = value } })
    const { down, many } = followList(list)
    many(() => {
      for (let i = 0; i < 200; i++) {
        height += 60
        down()
      }
    })
    expect(reads).to.be.below(5)
    expect(list.scrollTop).to.equal(height - list.clientHeight)
    // A message after that follows down at once, as before.
    height += 60
    down()
    expect(list.scrollTop).to.equal(height - list.clientHeight)
    // A chat kept on this computer or in memory, opened or shown at start.
    expect(page.split('drawMany(() => { for (const m of saved) addMessage(').length - 1).to.equal(2)
    expect(page.split("drawMany(() => { for (const e of entries) { if (e.role !== 'system') addMessage(").length - 1).to.equal(2)
  })

  it('leaves a list that does not show alone when keys scroll another one', function () {
    const { list, on, doc } = fakeList()
    const { down, toBottom } = followList(list)
    toBottom()
    list.shown = false
    on['doc:keydown']({ target: doc.body, key: 'PageUp' })
    list.shown = true
    list.scrollHeight += 500
    down()
    expect(list.scrollTop).to.equal(list.scrollHeight - list.clientHeight)
  })

  it('hides scroll bars in answers, which still scroll', function () {
    expect(html).to.include('.msg-bubble, .msg-bubble *, .msg-reasoning-text, .sources-row { scrollbar-width: none; }')
    expect(html).to.include('.md .md-code pre { margin: 0; padding: 10px 12px; overflow-x: auto;')
    expect(html).to.include('.md .md-table { max-width: 100%; overflow-x: auto; }')
    expect(html).to.not.include('scrollbar-width: thin')
  })
})

describe('AI Chat: the README', function () {
  it('has a simple mermaid diagram of how it works, and no picture file', function () {
    const readme = fs.readFileSync(path.join(APP, 'ai-chat/README.md'), 'utf8')
    expect(readme).to.match(/```mermaid\nflowchart LR\n[^`]+```/)
    for (const words of ['AI Chat', 'PeerSky', 'A model on this computer', 'Your AI mesh devices', 'web search', 'DuckDuckGo', 'Pages']) expect(readme).to.include(words)
    // No colours or background of its own: GitHub draws it in its theme.
    expect(readme).to.not.match(/classDef|style |fill:|%%\{init/)
    expect(readme).to.not.include('how-it-works.svg')
    expect(fs.existsSync(path.join(APP, 'ai-chat/assets/how-it-works.svg'))).to.equal(false)
  })
})
