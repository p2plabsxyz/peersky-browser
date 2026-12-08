// A long file asked about as a whole (src/pages/p2p/ai-chat/whole.js): read
// in parts by the model, notes on each, and the answer from the notes, in
// place of a quarter of the file in passages, after which a 4B model asked
// the person to share the sections it never got.

import fs from 'node:fs'
import { expect } from 'chai'
import { budgetFor, cutNote, fileBlock, passagesOf, planFiles, textTokens } from '../../src/pages/p2p/ai-chat/attachments.js'
import { WHOLE_READ, asksWhole, notesRequest, partWords, partsOf, readInParts, readingLine, tooLong, withNotes } from '../../src/pages/p2p/ai-chat/whole.js'

// A paper as AI Chat reads a PDF's text: [Page N] where each page starts,
// numbered sections, and on each page facts found there alone.
function paper (pages = 10, words = 1100) {
  const sections = ['1. Introduction', '2. Related Work', '3. Method', '4. Experiments', '5. Discussion', '6. Conclusion']
  const out = ['A Paper About Meshes', '', 'Abstract. We split models across devices.']
  for (let page = 1; page <= pages; page++) {
    out.push(`[Page ${page}]`)
    const section = sections[Math.min(sections.length - 1, Math.floor((page - 1) * sections.length / pages))]
    out.push(section, '')
    for (let para = 0; para < 8; para++) {
      const filler = Array.from({ length: Math.floor(words / 8) }, (_, i) => `word${(page * 31 + para * 7 + i) % 97}`).join(' ')
      out.push(`FACT-p${page}-${para} holds here. ${filler}.`, '')
    }
  }
  return out.join('\n')
}

const facts = (text) => new Set(text.match(/FACT-p\d+-\d/g) || [])

// A chat stream as AI Chat opens one, answering each request with notes
// that name the facts of the part it was given.
function notesStream ({ hang = false, think = false } = {}) {
  const asked = []
  const closed = []
  const open = async (args) => {
    asked.push(args)
    const part = args.messages[1].content
    const words = `${think ? '<think>Let me look.</think>' : ''}Notes: ${[...facts(part)].join(', ')}`
    let sent = false
    const stream = {
      next: () => {
        if (hang && asked.length > 1) return new Promise(() => {})
        if (sent) return Promise.resolve({ done: true })
        sent = true
        return Promise.resolve({ done: false, value: { content: words } })
      },
      close: () => { closed.push(asked.length) }
    }
    return stream
  }
  return { open, asked, closed }
}

describe('AI Chat: a long file asked about as a whole', function () {
  const text = paper()
  const item = () => ({ kind: 'text', name: 'mesh-paper.pdf', text })

  it('is a summary, a review or its main points, never a question about one part', function () {
    for (const whole of ['critique this paper', 'Summarize it', 'Can you review this document?', 'what are the main findings?', 'tl;dr', 'What is this paper about?', 'give me your thoughts on this', 'what are its strengths and weaknesses?', 'explain this paper', 'go through the whole thing']) {
      expect(asksWhole(whole), whole).to.equal(true)
    }
    for (const part of ['what is in Table 2?', 'who wrote it?', 'summarize section 3', 'what does Figure 4 show?', 'summarize the conclusion', 'how many devices did they test?', 'critique the related work', '']) {
      expect(asksWhole(part), part).to.equal(false)
    }
  })

  it('reads in parts only a file that does not fit what the model reads at once', function () {
    const budget = budgetFor({ contextTokens: 8192, usedTokens: 400 })
    const long = item()
    const short = { kind: 'text', name: 'note.txt', text: 'A short note.' }
    const picture = { kind: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AA==', width: 10, height: 10 }
    expect(tooLong([short, long, picture], budget)).to.deep.equal([long])
    expect(tooLong([short], budget)).to.deep.equal([])
    expect(tooLong([], budget)).to.deep.equal([])
    // Sent in part, the old way, much of it never reached the model.
    const [cut] = planFiles([long], budget, { question: 'critique this paper' }).take
    expect(cut.cut).to.equal(true)
    expect(facts(cut.text).size).to.be.below(facts(text).size * 0.6)
  })

  it('cuts it in parts that hold all of it, in order, near the same size, each one fitting', function () {
    const room = 4000
    const parts = partsOf(text, room)
    expect(parts.length).to.equal(Math.ceil(passagesOf(text).reduce((n, p) => n + textTokens(p.text) + 4, 0) / room))
    for (const part of parts) expect(textTokens(part.text)).to.be.at.most(room)
    const sizes = parts.map((p) => textTokens(p.text))
    expect(Math.min(...sizes)).to.be.above(Math.max(...sizes) * 0.5)
    // Every passage once, in reading order, with where each page starts.
    const joined = parts.map((p) => p.text).join('\n')
    let at = -1
    for (const passage of passagesOf(text)) {
      const next = joined.indexOf(passage.text, at + 1)
      expect(next, passage.text.slice(0, 20)).to.be.above(at)
      at = next
    }
    expect(facts(joined)).to.deep.equal(facts(text))
    expect(parts[0].from).to.equal(1)
    expect(parts.at(-1).to).to.equal(10)
    for (let i = 1; i < parts.length; i++) expect(parts[i].from).to.be.at.least(parts[i - 1].to)
    expect(parts[1].text.startsWith(`[Page ${parts[1].from}]`)).to.equal(true)
    // Where a part is, in the step line and to the model.
    expect(partWords({ from: 3, to: 5 }, { pages: 10 })).to.equal('pages 3 to 5 of 10')
    expect(partWords({ from: 4, to: 4 }, { pages: 10 })).to.equal('page 4 of 10')
    expect(partWords({ from: 0, to: 0 }, { index: 1, count: 4 })).to.equal('part 2 of 4')
    expect(readingLine({ from: 3, to: 5 }, { pages: 10 })).to.equal('Reading pages 3 to 5 of 10')
    expect(readingLine({ from: 0, to: 0 }, { name: 'a-very-long-name-for-a-report-final.txt', index: 0, count: 3 })).to.equal('Reading a-very-long-name…t-final.txt, part 1 of 3')
  })

  it('asks the model picked for notes on each part, on the person\'s devices, and answers from all of them', async function () {
    const file = item()
    const stream = notesStream({ think: true })
    const steps = []
    await readInParts([file], { question: 'critique this paper', contextTokens: 8192, open: stream.open, onStep: (line) => steps.push(line) })
    const count = stream.asked.length
    expect(count).to.be.within(2, 6)
    expect(steps).to.have.length(count)
    expect(steps[0]).to.match(/^Reading pages 1 to \d+ of 10$/)
    expect(steps.at(-1)).to.match(/^Reading pages \d+ to 10 of 10$/)
    for (const args of stream.asked) {
      // The file's text stays on the person's own devices, without PeerSky's docs.
      expect(args).to.include({ private: true, docs: false, temperature: WHOLE_READ.temperature })
      expect(args.maxTokens).to.be.within(WHOLE_READ.minNote, WHOLE_READ.maxNote)
      expect(args.messages[0].role).to.equal('system')
      expect(args.messages[0].content).to.include('notes on it').and.to.include('no questions')
      expect(args.messages[1].content).to.include('The question about the whole file: critique this paper')
      // Each part with its rules, question and notes fits what the model reads.
      expect(textTokens(args.messages.map((m) => m.content).join('\n')) + args.maxTokens).to.be.below(8192)
    }
    // Every page went to the model, in one part or another.
    expect(new Set(stream.asked.flatMap((a) => [...facts(a.messages[1].content)]))).to.deep.equal(facts(text))
    expect(stream.closed).to.have.length(count)
    // The notes stand for the file: all of it, with where each part is, and
    // no request to share any of it. The model's reasoning is left out.
    const sent = withNotes(file)
    expect(sent).to.not.equal(file)
    expect(sent.text).to.equal(file.notes.text)
    expect(sent.text).to.not.include('Let me look')
    expect(facts(sent.text)).to.deep.equal(facts(text))
    expect(sent.text).to.include('[Pages 1 to').and.to.include('never ask them to share or paste any of it').and.to.include('without speaking of notes or parts')
    // It fits beside the question whole, where the text went in part.
    const [taken] = planFiles([sent], budgetFor({ contextTokens: 8192, usedTokens: 400 }), { question: 'critique this paper' }).take
    expect(taken.text).to.equal(sent.text)
    expect(taken.cut).to.equal(false)
    expect(fileBlock(file.name, taken.text)).to.not.include('(cut short)')
    // A file that was not read in parts goes as it is.
    expect(withNotes({ kind: 'text', name: 'a.txt', text: 'x' })).to.deep.equal({ kind: 'text', name: 'a.txt', text: 'x' })
  })

  it('names the file in the step line when several are read', async function () {
    const a = { kind: 'text', name: 'a.pdf', text }
    const b = { kind: 'text', name: 'b.pdf', text }
    const steps = []
    await readInParts([a, b], { question: 'summarize them', open: notesStream().open, onStep: (line) => steps.push(line) })
    expect(steps[0]).to.match(/^Reading a\.pdf, pages 1 to/)
    expect(steps.at(-1)).to.match(/^Reading b\.pdf, pages \d+ to 10 of 10$/)
    expect(a.notes.text).to.include('FACT-p1-0')
    expect(b.notes.text).to.include('FACT-p10-7')
  })

  it('stops at once, keeps the parts read, and reads only the rest next time', async function () {
    const file = item()
    const controller = new AbortController()
    const hanging = notesStream({ hang: true })
    const reading = readInParts([file], { question: 'summarize it', open: hanging.open, signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    let error = null
    try { await reading } catch (e) { error = e }
    expect(error?.message).to.equal('Stopped')
    // The part being read was closed, not left to run.
    expect(hanging.asked).to.have.length(2)
    expect(hanging.closed).to.deep.equal([1, 2])
    expect(file.notes.read.filter((n) => typeof n === 'string')).to.have.length(1)
    expect(file.notes.text).to.equal('')
    // Started over, as when another message came before the answer did.
    const full = notesStream()
    await readInParts([item()], { question: 'summarize it', open: full.open })
    const again = notesStream()
    await readInParts([file], { question: 'summarize it', open: again.open })
    expect(again.asked).to.have.length(full.asked.length - 1)
    expect(again.asked.some((a) => a.messages[1].content.includes('FACT-p1-0'))).to.equal(false)
    expect(facts(file.notes.text)).to.deep.equal(facts(text))
    // A later question about the whole file is answered from the notes at once.
    const later = notesStream()
    await readInParts([file], { question: 'what are its main points?', open: later.open })
    expect(later.asked).to.deep.equal([])
    // Stopped before it began: nothing is asked.
    const before = new AbortController()
    before.abort()
    const none = notesStream()
    let early = null
    try { await readInParts([item()], { question: 'summarize it', open: none.open, signal: before.signal }) } catch (e) { early = e }
    expect(early?.message).to.equal('Stopped')
    expect(none.asked).to.deep.equal([])
    // Stopped while a part's stream opens: it is closed once it is open.
    const opening = new AbortController()
    const slow = notesStream()
    let opened = null
    const later2 = readInParts([item()], { question: 'summarize it', open: (args) => new Promise((resolve) => { opened = () => resolve(slow.open(args)) }), signal: opening.signal })
    await new Promise((resolve) => setTimeout(resolve, 5))
    opening.abort()
    let late = null
    try { await later2 } catch (e) { late = e }
    expect(late?.message).to.equal('Stopped')
    expect(slow.closed).to.deep.equal([])
    opened()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(slow.closed).to.deep.equal([1])
  })

  it('reads a very long file in as many parts as it may, and says what it did not read', async function () {
    const long = { kind: 'text', name: 'book.txt', text: paper(10, 6000).repeat(2) }
    const stream = notesStream()
    await readInParts([long], { question: 'summarize it', contextTokens: 2048, open: stream.open })
    expect(stream.asked).to.have.length(WHOLE_READ.parts)
    for (const args of stream.asked) expect(args.maxTokens).to.equal(WHOLE_READ.minNote)
    expect(long.notes.text).to.match(/were not read: the file is longer than AI Chat reads in parts\.$/)
  })

  it('tells the model it has parts of a file the person attached whole, never to ask for more', function () {
    expect(cutNote([])).to.equal('')
    const one = cutNote(['paper.pdf', 'paper.pdf'])
    expect(one).to.equal('[You have only parts of paper.pdf: [...] marks text left out. The person attached it whole, so never ask them to share or paste it or any part. If the question needs a part you do not have, say which part.]')
    expect(cutNote(['a.pdf', 'b.txt'])).to.include('parts of a.pdf and b.txt').and.to.include('attached them whole')
    for (const words of [one, notesRequest({ name: 'a', part: { text: 'x', from: 1, to: 2 }, question: 'q', words: 100, pages: 3 })[0].content]) expect(words).to.not.match(/—/)
  })

  it('reads in parts in AI Chat before the answer, with the answer\'s model, and sends the notes', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    const runs = page.slice(page.indexOf('async function runInference('), page.indexOf('// A question that asks how to do something.'))
    const read = runs.indexOf('await readInParts(long, {')
    expect(read).to.be.above(-1).and.to.be.below(runs.indexOf('await buildRequest('))
    expect(runs).to.include('if (!made && !linked && !folder && asksWhole(question)) {')
    expect(runs).to.include('open: (args) => openChatStream(builtin ? { ...args, model } : args),')
    expect(runs).to.include('signal: controller.signal')
    const request = page.slice(page.indexOf('async function requestFor('), page.indexOf('function saveAnswerTo('))
    expect(request).to.include('.map(i => (whole ? withNotes(i) : i))')
    expect(request).to.include('cutNote(cut)')
  })
})
