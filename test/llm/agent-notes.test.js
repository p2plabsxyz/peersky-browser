// The person's P2PMD notes as an agent's tools reach them
// (src/llm/agents/notes.js), over P2PMD's own functions for them. What has
// to hold: a name means one note, a note an agent made keeps its name, a
// note that is open takes the change where everyone in it sees it, and a
// change that could be lost is refused, not made.

import { expect } from 'chai'
import { createAgentNotes, madeNoteHash } from '../../src/llm/agents/notes.js'
import { fakeP2pmd, noteKey } from './fixtures/agents/p2pmd.js'

// Notes open on this computer: key -> { port, hosts, content }. Their /doc
// answers as hs-handler's does, and remembers what was posted.
function openNotes (open = {}) {
  const posts = []
  const fetchImpl = async (url, options = {}) => {
    const port = Number(new URL(url).port)
    const note = Object.values(open).find((n) => n.port === port)
    if (!note || note.down) throw new Error('connect ECONNREFUSED')
    if (options.method === 'POST') {
      const body = JSON.parse(options.body)
      posts.push({ port, ...body })
      note.content = body.content
      return { ok: true, json: async () => ({ ok: true }) }
    }
    return { ok: true, json: async () => ({ content: note.content, updatedAt: 1 }) }
  }
  const openNote = (key) => (open[key] ? { port: open[key].port, hosts: open[key].hosts === true } : null)
  return { fetchImpl, openNote, posts, open }
}

function notesOver (p2pmd, live = openNotes()) {
  let n = 0
  const notes = createAgentNotes({ onPage: p2pmd.onPage, openNote: live.openNote, fetchImpl: live.fetchImpl, makeKey: () => noteKey('xyzw'[n++]), author: () => 'Reading list' })
  return notes
}

async function refused (promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  return null
}

describe('an agent\'s notes are the person\'s P2PMD notes', function () {
  it('lists them by their headings, each name once, and reads one in any capitals', async function () {
    const p2pmd = fakeP2pmd({ a: '# Reading\n\n- Dune', b: '# Plans\n\nTrip', c: '- Bread\n- Milk' })
    const notes = notesOver(p2pmd)
    expect((await notes.list()).map((n) => n.name)).to.deep.equal(['Bread, Milk', 'Plans', 'Reading'])
    expect(await notes.read('reading')).to.deep.equal({ name: 'Reading', text: '# Reading\n\n- Dune' })
    expect(await notes.read('  PLANS ')).to.deep.equal({ name: 'Plans', text: '# Plans\n\nTrip' })
    expect(await notes.read('Nothing')).to.equal(null)
  })

  it('makes a new note as a private P2PMD note with its name as its heading, found by that name after', async function () {
    const p2pmd = fakeP2pmd()
    const notes = notesOver(p2pmd)
    await notes.append('Reading', 'Mesh networks\n#networks')
    expect(p2pmd.text(noteKey('x'))).to.equal('# Reading\n\nMesh networks\n#networks')
    expect(JSON.parse(p2pmd.storage.getItem(`p2pmd-room-${noteKey('x')}`))).to.include({ key: noteKey('x'), creator: true, secure: true })
    // The next message finds the same note, and adds to it.
    await notes.append('reading', 'Tides\n#sea')
    expect(p2pmd.text(noteKey('x'))).to.equal('# Reading\n\nMesh networks\n#networks\nTides\n#sea')
    expect((await notes.list()).map((n) => n.name)).to.deep.equal(['Reading'])
    expect((await notes.read('Reading')).text).to.include('Tides')
    // A name the start screen would word otherwise still holds.
    await notes.write('Notes', '- Bread\n- Milk')
    expect((await notes.read('notes')).text).to.equal('# Notes\n\n- Bread\n- Milk')
  })

  it('writes a note that is not open to every place P2PMD reads it from, and keeps its name on a replace', async function () {
    const p2pmd = fakeP2pmd({ a: '# Reading\n\n- Dune' })
    const notes = notesOver(p2pmd)
    await notes.append('Reading', '- Hyperion')
    expect(p2pmd.text(noteKey('a'))).to.equal('# Reading\n\n- Dune\n- Hyperion')
    expect(p2pmd.files.get(`${noteKey('a')} copy`)).to.equal('# Reading\n\n- Dune\n- Hyperion')
    expect(JSON.parse(p2pmd.files.get(`${noteKey('a')} draft`)).content).to.equal('# Reading\n\n- Dune\n- Hyperion')
    await notes.write('Reading', 'Only this now')
    expect(p2pmd.text(noteKey('a'))).to.equal('# Reading\n\nOnly this now')
    expect((await notes.read('Reading')).name).to.equal('Reading')
  })

  it('does not change anything when the drafts drive does not take the write, and says so', async function () {
    const p2pmd = fakeP2pmd({ a: '# Reading\n\n- Dune' }, { driveDown: true })
    const error = await refused(notesOver(p2pmd).append('Reading', '- Hyperion'))
    expect(error?.message).to.equal('The note "Reading" could not be saved now')
    expect(p2pmd.text(noteKey('a'))).to.equal('# Reading\n\n- Dune')
  })

  it('refuses to write when two notes have the name, and reads the newest', async function () {
    const p2pmd = fakeP2pmd({ a: '# Reading\n\nold', b: '# reading\n\nnew' })
    const notes = notesOver(p2pmd)
    expect((await notes.read('Reading')).text).to.equal('# reading\n\nnew')
    for (const write of [notes.append('Reading', 'x'), notes.write('Reading', 'x')]) {
      expect((await refused(write))?.message).to.include('There are 2 notes named "reading"')
    }
    expect(p2pmd.text(noteKey('a'))).to.equal('# Reading\n\nold')
    expect(p2pmd.text(noteKey('b'))).to.equal('# reading\n\nnew')
  })

  it('refuses a closed note that lives on another device or on several of the person\'s devices', async function () {
    const p2pmd = fakeP2pmd()
    p2pmd.add(noteKey('a'), '# Shared\n\none', { shared: true })
    p2pmd.add(noteKey('b'), '# Theirs\n\ntwo', { creator: false })
    const notes = notesOver(p2pmd)
    expect((await refused(notes.append('Shared', 'x')))?.message).to.include('is also on the person\'s other devices').and.to.include('open it in P2PMD first')
    expect((await refused(notes.append('Theirs', 'x')))?.message).to.include('is kept on another device')
    expect(p2pmd.text(noteKey('a'))).to.equal('# Shared\n\none')
    expect(p2pmd.text(noteKey('b'))).to.equal('# Theirs\n\ntwo')
    expect(p2pmd.files.size).to.equal(0)
    // Both can still be read.
    expect((await notes.read('Theirs')).text).to.equal('# Theirs\n\ntwo')
  })

  it('sends a change to a note that is open through the note itself, so every tab and device in it shows it', async function () {
    const p2pmd = fakeP2pmd({ a: '# Reading\n\n- Dune' })
    // Open in a tab, with a line typed that this page's own copy does not have yet.
    const live = openNotes({ [noteKey('a')]: { port: 29530, hosts: true, content: '# Reading\n\n- Dune\n- typed just now' } })
    const notes = notesOver(p2pmd, live)
    expect((await notes.read('Reading')).text).to.equal('# Reading\n\n- Dune\n- typed just now')
    await notes.append('Reading', '- Hyperion')
    expect(live.posts).to.deep.equal([{ port: 29530, content: '# Reading\n\n- Dune\n- typed just now\n- Hyperion', name: 'Reading list' }])
    // And this computer's own copy has it too, for when no tab is left to save it.
    expect(p2pmd.text(noteKey('a'))).to.equal('# Reading\n\n- Dune\n- typed just now\n- Hyperion')
    expect(p2pmd.files.get(`${noteKey('a')} copy`)).to.equal('# Reading\n\n- Dune\n- typed just now\n- Hyperion')
  })

  it('writes a shared or joined note while it is open, and only then', async function () {
    const p2pmd = fakeP2pmd()
    p2pmd.add(noteKey('a'), '# Shared\n\none', { shared: true })
    p2pmd.add(noteKey('b'), '# Theirs\n\ntwo', { creator: false })
    const live = openNotes({ [noteKey('a')]: { port: 29531, hosts: false, content: '# Shared\n\none' }, [noteKey('b')]: { port: 29532, hosts: false, content: '# Theirs\n\ntwo' } })
    const notes = notesOver(p2pmd, live)
    await notes.append('Shared', 'x')
    await notes.append('Theirs', 'y')
    expect(live.posts.map((p) => [p.port, p.content])).to.deep.equal([[29531, '# Shared\n\none\nx'], [29532, '# Theirs\n\ntwo\ny']])
    // A guest's write never touches the drafts drive: the host keeps the note.
    expect(p2pmd.files.size).to.equal(0)
    expect(p2pmd.text(noteKey('b'))).to.equal('# Theirs\n\ntwo\ny')
    // The host stops answering: nothing is written anywhere.
    live.open[noteKey('b')].down = true
    expect((await refused(notes.append('Theirs', 'z')))?.message).to.include('does not answer now')
    expect(p2pmd.text(noteKey('b'))).to.equal('# Theirs\n\ntwo\ny')
  })

  it('knows a note an agent made by its key, never by its name alone', async function () {
    const p2pmd = fakeP2pmd({ a: '# Groceries\n\n- Milk' })
    const kept = []
    const madeNotes = { add: async (hash) => { kept.push(hash) }, has: async (hash) => kept.includes(hash) }
    let n = 0
    const notes = createAgentNotes({ onPage: p2pmd.onPage, openNote: openNotes().openNote, makeKey: () => noteKey('xyzw'[n++]), madeNotes })
    await notes.append('Reading', 'Dune')
    // Kept by a hash of its key: the key itself opens the note.
    expect(kept).to.deep.equal([madeNoteHash(noteKey('x'))])
    expect(kept[0]).to.match(/^[0-9a-f]{64}$/).and.not.include('x'.repeat(16))
    expect(await notes.made('Reading')).to.equal(true)
    expect(await notes.made(' READING ')).to.equal(true)
    // The person's own note, even once an agent added to it, and a name no note has.
    await notes.append('Groceries', '- Bread')
    expect(await notes.made('Groceries')).to.equal(false)
    expect(await notes.made('Plans')).to.equal(false)
    // The person renames the agent's note and calls one of their own Reading.
    p2pmd.storage.setItem(`p2pmd-room-content-${noteKey('x')}`, '# Books\n\nDune')
    p2pmd.add(noteKey('b'), '# Reading\n\nmy own')
    expect(await notes.made('Reading')).to.equal(false)
    expect(await notes.made('Books')).to.equal(true)
    // Or deletes it, and makes one again with its name.
    for (const name of [`p2pmd-room-${noteKey('x')}`, `p2pmd-room-${noteKey('x').slice(5)}`, `p2pmd-room-content-${noteKey('x')}`]) p2pmd.storage.map.delete(name)
    p2pmd.add(noteKey('c'), '# Books\n\nmine too')
    expect(await notes.made('Books')).to.equal(false)
    // Two notes of one name: neither, though one is the agent's.
    await notes.write('Plans', 'Trip')
    expect(await notes.made('Plans')).to.equal(true)
    p2pmd.add(noteKey('d'), '# plans\n\nmine')
    expect(await notes.made('Plans')).to.equal(false)
    // With no list of the notes agents made, no note is one.
    expect(await notesOver(p2pmd).made('Reading')).to.equal(false)
  })

  it('never makes a note under a name that cannot name one, or with more text than a note takes', async function () {
    const p2pmd = fakeP2pmd()
    const notes = notesOver(p2pmd)
    expect(await notes.read('***')).to.equal(null)
    expect((await refused(notes.write('***', 'body')))?.message).to.include('The note "***" could not be made')
    expect((await refused(notes.append('Big', 'x'.repeat(2 * 1024 * 1024 + 1))))?.message).to.include('The note "Big" could not be made')
    expect(p2pmd.storage.length).to.equal(0)
  })
})
