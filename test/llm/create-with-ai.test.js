import { expect } from 'chai'
import { buildMessages, chooseMode as noteMode, hasSlideMarks, modeFor, wantsSlides, withoutSlideMarks } from '../../src/pages/p2p/p2pmd/ai-text.js'
import { combinePrompts, whenSent, waitStatus } from '../../src/pages/p2p/p2pmd/ai-run.js'
import { createJobStore, jobsKey, stoppedText } from '../../src/pages/p2p/p2pmd/ai-job.js'
import { memoryRecord, memoryNews } from '../../src/pages/p2p/p2pmd/ai-memory.js'
import { headingsOf, outlineTree } from '../../src/pages/p2p/p2pmd/outline.js'
import { readView, readSplit } from '../../src/pages/p2p/p2pmd/view-mode.js'
import { findLoop } from '../../src/pages/p2p/peerpad/ai-loop.js'
import { cleanList, menuEntries, resolveChoice, routeText, memoryInUse } from '../../src/pages/p2p/p2pmd/model-menu.js'
import { editScope, planEdit, hunksFor, applyHunk, undoHunks } from '../../src/pages/p2p/p2pmd/ai-edit.js'
import { STEPS, liveCode, stepRequest } from '../../src/pages/p2p/peerpad/ai-text.js'
import { historyRows, useBlocked } from '../../src/pages/p2p/p2pmd/ai-history.js'
import { chooseMode as pageMode } from '../../src/pages/p2p/peerpad/ai-mode.js'
import { planPageEdit } from '../../src/pages/p2p/peerpad/ai-edit.js'
import { readFile } from 'node:fs/promises'

// Local AI in P2PMD and PeerPad. Each app has fuller tests of its own
// (node --test test/*.test.js in its folder); these run with PeerSky's.
describe('Local AI in P2PMD and PeerPad', function () {
  // A real run, kept to try again: the ten fastest animals from AI Chat, then a
  // table of them in P2PMD, then a site made from the note.
  describe('fastest animals: table with speed and lifespan, then a site', function () {
    const prompt = 'Make a table of these animals with their speed and lifespan'
    const answer = '# Fastest animals\n\n| Animal | Speed | Lifespan |\n| --- | --- | --- |\n| Peregrine falcon | 389 km/h | 15 years |\n\n---\n\nSpeeds\n---\nTop recorded speeds.'

    it('tells the model nothing of slides', function () {
      expect(wantsSlides(prompt)).to.equal(false)
      const [system] = buildMessages(modeFor([prompt], ''), prompt, '', '', { format: '' })
      expect(system.content).to.not.match(/---|slide/i)
    })

    it('keeps the note a page, table and all', function () {
      const note = withoutSlideMarks(answer)
      expect(hasSlideMarks(answer)).to.equal(true)
      expect(hasSlideMarks(note)).to.equal(false)
      expect(note).to.include('| Peregrine falcon | 389 km/h | 15 years |')
      expect(note).to.include('\n***\n')
      expect(note).to.include('## Speeds')
    })

    it('still makes slides when they are asked for', function () {
      expect(wantsSlides('Make 4 slides about the fastest animals')).to.equal(true)
      const [system] = buildMessages('new', 'Make 4 slides', '', '', { format: 'slides' })
      // In the very format the slides view splits on: a --- with an empty
      // line on each side.
      expect(system.content).to.include('a line with only --- on it, with an empty line before it and an empty line after it')
    })
  })

  describe('prompts sent while it works', function () {
    it('start, start again with both, or wait', function () {
      expect(whenSent({ running: false })).to.equal('start')
      expect(whenSent({ running: true, writing: false })).to.equal('restart')
      expect(whenSent({ running: true, writing: true })).to.equal('queue')
      expect(combinePrompts(['a table', 'add lifespans'])).to.equal('Do all of these in one answer:\n\n1. a table\n\n2. add lifespans')
    })
  })

  describe('the model menu', function () {
    const list = cleanList({ builtin: true, selected: '', models: [{ id: 'q', name: 'Qwen3.5 9B', where: 'Studio', vision: true }] })

    it('lists Automatic, then each model with where it is', function () {
      expect(menuEntries(list, 'q').map((r) => [r.label, r.checked, r.vision])).to.deep.equal([
        ['Automatic', false, false],
        ['Qwen3.5 9B \u00b7 Studio', true, true]
      ])
    })

    it('falls back to Automatic when the model picked is gone', function () {
      expect(resolveChoice('gone', list)).to.deep.equal({ model: '', gone: true })
      expect(routeText({ local: false, executorName: 'Studio' }, 'Qwen3.5 9B')).to.equal('Qwen3.5 9B on Studio')
    })

    it('asks the person\'s other devices with the prompt of a run that uses memory, in both apps', async function () {
      const [p2pmd, peerpad] = await Promise.all(['p2pmd', 'peerpad'].map((app) => readFile(new URL(`../../src/pages/p2p/${app}/ai-generator.js`, import.meta.url), 'utf8')))
      expect(p2pmd).to.include('askDevices(window.llmMemory, prompt)')
      expect(p2pmd).to.include('memory = scope && !news ? null : await buildMemoryContext(prompt);')
      expect(peerpad).to.include('askDevices(window.llmMemory, prompt)')
      expect(peerpad).to.include("memory = mode === 'edit' ? null : await buildMemoryContext(description);")
      for (const page of [p2pmd, peerpad]) expect(page).to.match(/return \{ \.\.\.context, text: context\.text \+ devicesContext\(items\) \};/)
    })

    it('is the same file in both apps', async function () {
      for (const file of ['model-menu.js', 'model-menu.css', 'ai-run.js', 'ai-job.js', 'ai-memory.js', 'ai-loop.js', 'ai-history.js', 'test/ai-run.test.js', 'test/ai-job.test.js', 'test/ai-memory.test.js', 'test/ai-loop.test.js', 'test/ai-history.test.js']) {
        const [a, b] = await Promise.all(['p2pmd', 'peerpad'].map((app) => readFile(new URL(`../../src/pages/p2p/${app}/${file}`, import.meta.url), 'utf8')))
        expect(a, file).to.equal(b)
      }
    })
  })

  // "I want bikini emoji instead of a bird", asked of a flappy bird game in
  // PeerPad, built a whole other app: every prompt there was a new page.
  describe('what a prompt asks of the page in PeerPad', function () {
    const read = (path) => readFile(new URL(`../../src/pages/p2p/${path}`, import.meta.url), 'utf8')
    // A declaration as it stands in a file: a const on its line, or a function.
    const declared = (code, name) => new RegExp(`^(?:export )?(?:const ${name} = [^\\n]*|function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\})`, 'm').exec(code)?.[0]

    it("reads it by P2PMD's rules, the same lines as there", async function () {
      const [notes, page] = await Promise.all([read('p2pmd/ai-text.js'), read('peerpad/ai-mode.js')])
      for (const name of ['QUESTION_WORD', 'QUESTION_VERB', 'POLITE', 'READ_VERBS', 'READS', 'CHANGE_WORDS', 'CHANGES', 'ask', 'isQuestion']) {
        expect(declared(notes, name), name).to.be.a('string')
        expect(declared(page, name), name).to.equal(declared(notes, name))
      }
      // Rules 2 and 4 name the page and its code where P2PMD names the note
      // and slides (ai-mode.js says how), and a page is never a paper.
      // Giving the note a title is P2PMD's own: there the title is the
      // first heading, which it puts in itself, and "Name the ..." asked
      // of a page asks about its code.
      expect(declared(page, 'isEditRequest')).to.equal(declared(notes, 'isEditRequest').replace('INTO_NOTE', 'INTO_PAGE').replace(' || NAMES_NOTE.test(text)', '').replace('SLIDES_NAMED', 'PAGE_CHANGES').replace(' || PAPER_NAMED.test(text)', '').replace('to the note', 'to the page'))
    })

    it('answers a question and a read, and changes the page only when asked, as P2PMD does a note', function () {
      const game = { html: '<section id="bird">🐦</section>', css: '#bird { font-size: 30px; }', js: 'let score = 0;' }
      for (const prompt of ['how does the score work?', 'explain the code', 'Summarize this', 'Thanks!', 'Add a pause button', 'Fix the typo in the title', 'Make it shorter']) {
        expect(pageMode(prompt, game), prompt).to.equal(noteMode(prompt, '# Notes'))
      }
      expect(pageMode('I want bikini emoji instead of a bird', game)).to.equal('edit')
      expect(pageMode('Make a todo app', game)).to.equal('new')
      expect(pageMode('how does the score work?', { html: '', css: '', js: '' })).to.equal('new')
    })

    it('puts in only the line the change is about', function () {
      const game = { html: '<main>\n  <section id="bird">\n    🐦\n  </section>\n</main>', css: '#bird { font-size: 30px; }', js: 'let score = 0;' }
      const plan = planPageEdit(game, '```html\n<main>\n    <section id="bird">\n        👙\n    </section>\n</main>\n```', 'I want bikini emoji instead of a bird')
      expect(plan.panes).to.deep.equal({ ...game, html: game.html.replace('🐦', '👙') })
    })
  })

  // An old prompt opened in History while a run wrote a note went
  // into the note, and the run and what the note had were gone.
  describe('History during a run', function () {
    it('lists the run going on top, and puts nothing into the editor while it runs', function () {
      const rows = historyRows({
        running: { prompt: 'Write about the moon', status: 'Writing…' },
        entries: [{ role: 'user', content: 'Write about otters', ts: '2026-11-25T09:00:00.000Z' }, { role: 'assistant', content: '# Otters', ts: '2026-11-25T09:00:00.000Z' }]
      })
      expect(rows.map((r) => r.kind)).to.deep.equal(['running', 'memory'])
      expect(useBlocked({ text: '# Otters', running: true })).to.equal('running')
      expect(useBlocked({ text: '# Otters' })).to.equal('')
    })

    it('opens an item as a view in both apps, with Use this and Back to current', async function () {
      for (const app of ['p2pmd', 'peerpad']) {
        const code = await readFile(new URL(`../../src/pages/p2p/${app}/ai-generator.js`, import.meta.url), 'utf8')
        expect(code, app).to.match(/Use this/)
        expect(code, app).to.match(/Back to current/)
        expect(code, app).to.match(/badge: ["']In progress["']/)
      }
    })
  })

  describe("PeerPad's steps", function () {
    it('write the code panes as the words come, and give the CSS step what came before', function () {
      expect(STEPS.map((s) => s.pane || null)).to.deep.equal([null, null, '#htmlCode', '#javascriptCode', '#cssCode'])
      expect(liveCode('Sure, here')).to.equal(null)
      expect(liveCode('```css\nbody {', 'style')).to.equal('body {')
      const css = stepRequest('css', 'the 10 fastest animals', { name: { name: 'Fast' }, plan: 'A table.', html: '<table></table>' })
      expect(css.messages[1].content).to.include('<table></table>')
    })
  })

  // A reload in the middle of a run lost the prompt, and the run never
  // reached History, as it had not finished.
  describe('a reload in the middle of a run', function () {
    function memoryStorage () {
      const map = new Map()
      return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }
    }

    it('finds the run stopped at its step, for History and Retry, in its own note only', function () {
      const storage = memoryStorage()
      const before = createJobStore(storage, jobsKey('peerpad'))
      before.start({ id: '1', prompts: ['A page for the ten fastest animals'], model: '', step: 0, steps: 5, label: 'Naming the page', partial: '' })
      before.update('1', { step: 2, label: 'Writing the HTML', done: { name: { name: 'Fast' }, plan: 'A table.' } })
      const after = createJobStore(storage, jobsKey('peerpad'))
      const stopped = after.recover()
      expect(stoppedText(stopped)).to.equal('Stopped at step 3 of 5 (Writing the HTML): the page reloaded.')
      expect(stopped.prompts).to.deep.equal(['A page for the ten fastest animals'])
      expect(createJobStore(storage, jobsKey('p2pmd', 'hs://other')).list().stopped).to.deep.equal([])
    })
  })

  describe('once the steps are done', function () {
    it('the panel stays open in both apps', async function () {
      for (const app of ['p2pmd', 'peerpad']) {
        const code = await readFile(new URL(`../../src/pages/p2p/${app}/ai-generator.js`, import.meta.url), 'utf8')
        expect(code, app).to.not.match(/dropPanel|collapseAfter/)
      }
    })

    it('says so while the answer waits for another to finish', function () {
      expect(waitStatus({ waiting: { reason: 'memory', ahead: 0 } })).to.equal('Waiting for another answer to finish')
      expect(waitStatus({ waiting: false })).to.equal('')
      expect(waitStatus({ content: 'Hi' })).to.equal(null)
    })
  })

  // A small edit was asked for, and the whole note streamed back in.
  describe('an edit in P2PMD', function () {
    const note = '# Trip\n\n## Plan\n\nWe stay for four nigths.\n\n## Packing list\n\n- Passport\n- Umbrella\n'

    it('goes to the model as the one section it is about, and only the words that differ go into the note', function () {
      const scope = editScope(note, 'Fix the typo in the Plan section.')
      expect(note.slice(scope.start, scope.end)).to.equal('## Plan\n\nWe stay for four nigths.')
      const plan = planEdit(note.slice(scope.start, scope.end), '## Plan\n\nWe stay for four nights.', { note, kind: scope.kind })
      const [hunk] = hunksFor(note, scope, plan.hunks)
      expect([hunk.before, hunk.after]).to.deep.equal(['nigths', 'nights'])
      const done = applyHunk(note, hunk)
      expect(done.text).to.equal(note.replace('nigths', 'nights'))
      expect(undoHunks(done.text, [{ start: done.start, before: hunk.before, after: hunk.after, lead: hunk.lead }]).text).to.equal(note)
    })

    it('says memory in use beside the device, in both apps', async function () {
      expect(memoryInUse({ devices: [{ name: 'MacBook', bytes: 2040109466 }] })).to.equal('1.9 GB memory in use')
      for (const app of ['p2pmd', 'peerpad']) {
        const code = await readFile(new URL(`../../src/pages/p2p/${app}/ai-generator.js`, import.meta.url), 'utf8')
        expect(code, app).to.match(/inUse = memoryInUse\(value\.route\)/)
      }
    })

    it('has a settings icon in the panel of both apps', async function () {
      for (const app of ['p2pmd', 'peerpad']) {
        const html = await readFile(new URL(`../../src/pages/p2p/${app}/index.html`, import.meta.url), 'utf8')
        expect(html, app).to.match(/<a id="ai-settings"[^>]*href="peersky:\/\/settings\/llm"/)
      }
    })
  })

  // The 0.8B model wrote a line of the same emoji until it ran out of words.
  describe('a model that repeats itself', function () {
    it('is stopped and cut back, and repetition on purpose is not', function () {
      expect(findLoop('## Speed\n\n## ' + '\u{1F3C5} '.repeat(30)).kept).to.equal('## Speed\n\n## \u{1F3C5}')
      expect(findLoop('| Animal | Speed |\n|---|---|\n' + Array.from({ length: 20 }, (_, i) => `| Animal ${i} | ${i} km/h |`).join('\n'))).to.equal(null)
      expect(findLoop('<div class="board">\n' + '  <div class="cell"></div>\n'.repeat(9), { code: true })).to.equal(null)
    })
  })

  describe('news in AI memory about a note', function () {
    const record = memoryRecord(null, { prompt: 'Make a table of the fastest animals', result: '# Fastest animals\n\nThe cheetah and the peregrine falcon. The cheetah sprints.', usedUpTo: '2026-11-18T10:00:00.000Z' })

    it('comes from a newer chat about it, never from one about something else', function () {
      const chat = (content) => [{ appId: 'ai-chat', sessionId: 's', role: 'user', content, ts: '2026-11-18T11:00:00.000Z' }]
      expect(memoryNews(record, chat('How fast is a cheetah next to a falcon?'), { appId: 'p2pmd' })).to.not.equal(null)
      expect(memoryNews(record, chat('Write a haiku about rain'), { appId: 'p2pmd' })).to.equal(null)
    })
  })

  describe("P2PMD's outline and views (#33)", function () {
    it('nests the headings and starts in Edit, half and half in Split', function () {
      const tree = outlineTree(headingsOf('# A\n## B\n### C\n## D'))
      expect(tree[0].children.map((n) => n.text)).to.deep.equal(['B', 'D'])
      expect(readView(null)).to.equal('edit')
      expect(readSplit(null)).to.equal(0.5)
    })
  })
})
