import fs from 'node:fs'
import { expect } from 'chai'
import { FileProblem, problemLines } from '../../src/pages/p2p/ai-chat/files.js'
import { FILES_WEB_RESERVE, MIN_PAGES_TOKENS, WEB_RESERVE } from '../../src/pages/p2p/ai-chat/web.js'
import {
  EARLIER_PICTURES, KEPT_SIDE, MAX_CHAT_THUMB_CHARS, MAX_FILE_BYTES, MAX_LOCAL_BYTES, MAX_PARTS, MAX_REMOTE_BYTES, MAX_THUMB_CHARS, MIN_PICTURE_SIDE, PICTURE_SIDE,
  budgetFor, cleanAttached, cleanName, cutText, earlierNote, firstKept, decodeText, extensionOf, fileBlock, fileKind, fileNoteLines, messageContent, nameList,
  passagesOf, pickPassages, pictureSide, pictureTokens, picturesAgain, planFiles, questionTerms, scaledSize, sizeText, sniff, textTokens, typeText,
  utf8Length, withThumbsWithin
} from '../../src/pages/p2p/ai-chat/attachments.js'
import { SENT_LIMITS, TYPES, cleanMedia } from '../../src/pages/p2p/ai-chat/media.js'
import { keptOwn } from '../../src/pages/p2p/ai-chat/privacy.js'
import { createStore } from '../../src/pages/p2p/ai-chat/store.js'

const bytes = (...list) => new Uint8Array(list.flat())
const ascii = (text) => [...Buffer.from(text, 'latin1')]
const utf8 = (text) => new Uint8Array(Buffer.from(text, 'utf8'))
const kind = (name, head, extra = {}) => fileKind({ name, size: head.length || 1, ...extra }, head).kind

describe('AI Chat: what kind a file is', function () {
  it('knows pictures by their first bytes, whatever their name', function () {
    expect(kind('a.png', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).to.equal('image')
    expect(kind('photo', bytes([0xff, 0xd8, 0xff, 0xe0]))).to.equal('image')
    expect(kind('anim.dat', bytes(ascii('GIF89a')))).to.equal('image')
    expect(kind('x.webp', bytes(ascii('RIFF'), [1, 2, 3, 4], ascii('WEBPVP8 ')))).to.equal('image')
    expect(kind('x.avif', bytes([0, 0, 0, 0x1c], ascii('ftypavif')))).to.equal('image')
    expect(kind('x.bmp', bytes(ascii('BM'), new Array(20).fill(0)))).to.equal('image')
    expect(kind('favicon.ico', bytes([0, 0, 1, 0, 1, 0]))).to.equal('image')
  })

  it('reads an SVG as a picture, by its name or its start', function () {
    expect(fileKind({ name: 'logo.svg', size: 40 }, utf8('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).to.deep.equal({ kind: 'image', svg: true })
    expect(fileKind({ name: 'drawing', size: 80 }, utf8('<?xml version="1.0"?>\n<!-- made by hand -->\n<svg viewBox="0 0 1 1"/>'))).to.deep.equal({ kind: 'image', svg: true })
  })

  it('reads the start of an SVG in one pass, whatever comes before the tag', function () {
    expect(fileKind({ name: 'd', size: 99 }, utf8('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<svg/>'))).to.deep.equal({ kind: 'image', svg: true })
    expect(fileKind({ name: 'd', size: 99 }, utf8('<!-- a --> <!-- b -->\n<svg width="1">'))).to.deep.equal({ kind: 'image', svg: true })
    expect(fileKind({ name: 'd.txt', size: 99 }, utf8('<!-- never ends <svg>')).kind).to.equal('text')
    expect(fileKind({ name: 'd.txt', size: 99 }, utf8('<svgfoo>')).kind).to.equal('text')
    // Crafted starts: comments that merge, and declarations with no end.
    for (const head of ['<!-- -->'.repeat(600) + '<x', '<!--'.repeat(2000), '<?'.repeat(4000), ' '.repeat(8000)]) {
      const start = performance.now()
      fileKind({ name: 'f', size: 8192 }, utf8(head))
      expect(performance.now() - start).to.be.below(100)
    }
  })

  it('knows PDFs, Office files and text', function () {
    expect(kind('paper', bytes(ascii('%PDF-1.7\n')))).to.equal('pdf')
    expect(kind('report.docx', bytes([0x50, 0x4b, 0x03, 0x04]))).to.equal('office')
    for (const ext of ['xlsx', 'pptx', 'odt', 'ods', 'odp']) expect(kind('f.' + ext, bytes([0x50, 0x4b, 0x03, 0x04])), ext).to.equal('office')
    expect(kind('notes.md', utf8('# Notes\n- one'))).to.equal('text')
    expect(kind('data.csv', utf8('a,b\n1,2'))).to.equal('text')
    expect(kind('main.rs', utf8('fn main() {}'))).to.equal('text')
    // Text with no name it is known by.
    expect(kind('README', utf8('Read me first.\n'))).to.equal('text')
    expect(kind('notes.weird', utf8('Grüße, 你好, 🎉\n'))).to.equal('text')
  })

  it('reads older text by its name: Windows-1252 for a .csv, nothing for an unknown name', function () {
    const latin = bytes(ascii('Caf\xe9,Na\xefve\n'))
    expect(kind('prices.csv', latin)).to.equal('text')
    expect(decodeText(latin, { known: true })).to.equal('Café,Naïve\n')
    expect(kind('blob.bin2', latin)).to.equal('unsupported')
  })

  it('says audio, video, archives, programs and old Office files are not supported', function () {
    expect(kind('song.mp3', bytes(ascii('ID3'), [4, 0]))).to.equal('unsupported')
    expect(kind('clip.mp4', bytes([0, 0, 0, 0x20], ascii('ftypisom')))).to.equal('unsupported')
    expect(kind('a.zip', bytes([0x50, 0x4b, 0x03, 0x04]))).to.equal('unsupported')
    expect(kind('a.7z', bytes([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))).to.equal('unsupported')
    expect(kind('a.gz', bytes([0x1f, 0x8b, 8]))).to.equal('unsupported')
    expect(kind('tool.exe', bytes(ascii('MZ'), [0x90, 0]))).to.equal('unsupported')
    expect(kind('tool', bytes([0x7f, 0x45, 0x4c, 0x46]))).to.equal('unsupported')
    expect(kind('old.doc', bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).to.equal('unsupported')
    expect(kind('model.gguf', bytes(ascii('GGUF'), [3, 0]))).to.equal('unsupported')
    expect(kind('photo.heic', bytes([0, 0, 0, 0x18], ascii('ftypheic')))).to.equal('unsupported')
    // Bytes that are not text, under a name that says nothing.
    expect(kind('thing', bytes([1, 2, 0, 0, 5, 6, 7, 8]))).to.equal('unsupported')
    // A name for sound, with text in it, is still what its name says.
    expect(kind('notes.wav', utf8('not sound'))).to.equal('unsupported')
  })

  it('lets the browser try a picture by its name when its start is unknown', function () {
    expect(kind('odd.jpg', bytes([1, 2, 0, 0, 5]))).to.equal('image')
  })

  it('refuses files that are empty or too big, before reading them', function () {
    expect(fileKind({ name: 'big.pdf', size: MAX_FILE_BYTES + 1 }, bytes(ascii('%PDF-')))).to.deep.equal({ kind: 'unsupported', reason: 'too-big' })
    expect(fileKind({ name: 'none.txt', size: 0 }, new Uint8Array(0))).to.deep.equal({ kind: 'unsupported', reason: 'empty' })
  })

  it('reads UTF-8 and UTF-16 with their marks, and a start cut mid-character', function () {
    expect(decodeText(bytes([0xef, 0xbb, 0xbf], [...utf8('hi')]))).to.equal('hi')
    expect(decodeText(bytes([0xff, 0xfe], [...Buffer.from('hé', 'utf16le')]))).to.equal('hé')
    const cut = utf8('ab€').subarray(0, 4)
    expect(decodeText(cut, { partial: true })).to.equal('ab')
    expect(decodeText(cut)).to.equal(null)
    expect(decodeText(utf8('tab\tand\r\nlines\fand \u001b[0m colours'))).to.be.a('string')
    expect(decodeText(bytes([0x61, 0, 0x62]))).to.equal(null)
  })

  it('names files without line breaks or control characters', function () {
    expect(cleanName('a\nb\u0000c\u2028.txt')).to.equal('a b c .txt')
    expect(cleanName('')).to.equal('file')
    expect(cleanName('x'.repeat(300))).to.have.length(200)
    expect(extensionOf('Archive.Tar.GZ')).to.equal('gz')
    expect(extensionOf('Makefile')).to.equal('makefile')
    expect(extensionOf('.env')).to.equal('.env')
  })

  it('sniffs nothing from nothing', function () {
    expect(sniff(new Uint8Array(0))).to.equal(null)
    expect(sniff(null)).to.equal(null)
  })
})

describe('AI Chat: which files fit', function () {
  const text = (name, length) => ({ kind: 'text', name, text: 'word '.repeat(Math.ceil(length / 5)).slice(0, length) })
  const picture = (name, side = 1000, size = 200 * 1024) => ({ kind: 'image', name, width: side, height: side, dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(size) })

  it('estimates tokens on the high side', function () {
    expect(textTokens('a'.repeat(350))).to.equal(100)
    expect(textTokens('漢'.repeat(100))).to.equal(Math.ceil(300 / 3.5))
    expect(utf8Length('é🎉')).to.equal(6)
    expect(pictureTokens(1568, 1568)).to.equal(56 * 56 + 16)
    expect(pictureTokens(200, 100)).to.equal(576 + 16)
  })

  it('draws many pictures smaller, never below what a model still reads', function () {
    expect(pictureSide(1, 10000)).to.equal(PICTURE_SIDE)
    const four = pictureSide(4, 6000)
    expect(four).to.be.below(PICTURE_SIDE)
    expect(4 * pictureTokens(four, four)).to.be.at.most(6000)
    expect(pictureSide(50, 1000)).to.equal(MIN_PICTURE_SIDE)
    expect(scaledSize(4000, 2000, 1568)).to.deep.equal({ width: 1568, height: 784 })
    expect(scaledSize(300, 200, 1568)).to.deep.equal({ width: 300, height: 200 })
  })

  // His question in a chat of long answers: "can you create simple daily
  // positive marathi suvichar site here?" came back as "This chat is more
  // than the model can read at once", since a question without files sent
  // every message of the chat.
  it('leaves out a long chat\'s oldest messages, files or not, and keeps the question', function () {
    const essay = 'The history of bicycles. '.repeat(330)
    const chat = []
    for (let i = 0; i < 6; i++) chat.push({ role: 'user', text: `Write an essay ${i}` }, { role: 'assistant', text: essay })
    chat.push({ role: 'user', text: 'can you create simple daily positive marathi suvichar site here?' })
    const last = chat.length - 1
    const from = firstKept(chat, { last, contextTokens: 8192, usedTokens: 200 })
    expect(from).to.be.above(0)
    expect(chat[from].role).to.equal('user')
    const kept = chat.slice(from).reduce((n, m) => n + textTokens(m.text) + 8, 0)
    expect(kept).to.be.at.most(budgetFor({ contextTokens: 8192, usedTokens: 200 }).tokens)
    // The newest answer stays, for a follow-up about it.
    expect(from).to.be.at.most(last - 2)
    // A short chat goes whole, and a longer context keeps more.
    expect(firstKept(chat.slice(-3), { last: 2 })).to.equal(0)
    expect(firstKept(chat, { last, contextTokens: 65536, usedTokens: 200 })).to.equal(0)
    // A question too long for any room still goes, alone.
    const huge = [...chat.slice(0, 2), { role: 'user', text: 'x'.repeat(40000) }]
    expect(firstKept(huge, { last: 2 })).to.equal(2)
    // Two questions sent before an answer both go.
    const two = [...chat, { role: 'user', text: 'and make it blue' }]
    expect(firstKept(two, { last, contextTokens: 8192 })).to.be.at.most(last)
    // A site's longer answer takes its room from the chat.
    expect(firstKept(chat, { last, contextTokens: 8192, usedTokens: 200, answerTokens: 4096 })).to.be.above(from)
    // The search's pages keep their least.
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('usedTokens: textTokens(system) + 8 + (search ? MIN_PAGES_TOKENS : 0)')
    expect(MIN_PAGES_TOKENS).to.be.below(WEB_RESERVE.tokens)
  })

  it('leaves room for the answer and keeps a tenth back', function () {
    expect(budgetFor({ contextTokens: 8192 })).to.deep.equal({ tokens: Math.floor(6144 * 0.9), bytes: MAX_LOCAL_BYTES, parts: MAX_PARTS - 1, text: 960000 })
    expect(budgetFor({ contextTokens: 32768, usedTokens: 1000 }).tokens).to.equal(Math.floor((32768 - 2048) * 0.9) - 1000)
    expect(budgetFor({ contextTokens: 1024 }).tokens).to.equal(Math.floor(768 * 0.9))
    // A request to another device is 4 MB at most, with room for PeerSky's part.
    expect(budgetFor({ remote: true, usedBytes: 1000 }).bytes).to.equal(MAX_REMOTE_BYTES - 1000)
    expect(MAX_REMOTE_BYTES).to.be.below(4 * 1024 * 1024)
    // Not a size: the default.
    expect(budgetFor({ contextTokens: 'big' }).tokens).to.equal(Math.floor(6144 * 0.9))
    expect(budgetFor({ contextTokens: 8192, usedTokens: 99999 }).tokens).to.equal(0)
  })

  it('takes every file that fits, in the order attached', function () {
    const items = [text('a.txt', 1000), picture('b.png', 600), text('c.md', 500)]
    const plan = planFiles(items, budgetFor({ contextTokens: 32768 }))
    expect(plan.take.map((i) => i.name)).to.deep.equal(['a.txt', 'b.png', 'c.md'])
    expect(plan.left).to.deep.equal([])
    expect(plan.cut).to.deep.equal([])
    expect(plan.rest.tokens).to.be.below(budgetFor({ contextTokens: 32768 }).tokens)
  })

  it('fits the short files first, so one long file cannot crowd them out, and reads the long one in part', function () {
    const budget = { tokens: 2000, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const parts = Array.from({ length: 20 }, (_, i) => text(`part-${i}.txt`, 60))
    const plan = planFiles([text('book.txt', 100000), ...parts, picture('photo.png', 448)], budget)
    // Everything goes, in the order attached; the book in part.
    expect(plan.take.map((i) => i.name)).to.deep.equal(['book.txt', ...parts.map((p) => p.name), 'photo.png'])
    const book = plan.take[0]
    expect(book.cut).to.equal(true)
    expect(book.text.length).to.be.below(100000)
    // Read in part here, not cut when attached.
    expect(plan.cut).to.deep.equal([])
    expect(plan.read.map((r) => r.name)).to.deep.equal(['book.txt'])
    expect(plan.read[0].share).to.be.above(0).and.below(0.2)
    expect(plan.left).to.deep.equal([])
    // What went fits the budget.
    const used = plan.take.reduce((n, i) => n + (i.kind === 'image' ? pictureTokens(i.width, i.height) + textTokens(i.name) + 2 : textTokens(fileBlock(i.name, i.text, i.cut)) + 4), 0)
    expect(used).to.be.at.most(2000)
    expect(plan.rest.tokens).to.equal(2000 - used)
  })

  it('names what is left out, and says a file read only in part was cut', function () {
    const budget = { tokens: 1500, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const plan = planFiles([text('small.txt', 700), text('book.txt', 100000), text('huge.txt', 2000), picture('photo.png', 1000)], { ...budget })
    expect(plan.take.map((i) => i.name)).to.deep.equal(['small.txt', 'book.txt', 'huge.txt'])
    expect(plan.left).to.deep.equal(['photo.png'])
    // huge.txt was cut when it was read, being longer than AI Chat keeps.
    const read = planFiles([{ ...text('huge.txt', 2000), cut: true }], budget)
    expect(read.cut).to.deep.equal(['huge.txt'])
  })

  it('leaves out a text file when too little room is left to be worth reading', function () {
    const plan = planFiles([text('long.txt', 50000)], { tokens: 200, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 })
    expect(plan.take).to.deep.equal([])
    expect(plan.left).to.deep.equal(['long.txt'])
  })

  it('keeps pictures within the tokens, the bytes and the parts', function () {
    const pics = Array.from({ length: 5 }, (_, i) => picture(`p${i}.png`, 448, 100 * 1024))
    expect(planFiles(pics, { tokens: 2 * (pictureTokens(448, 448) + 4), bytes: 1e9, parts: 10, text: 1e6 }).take).to.have.length(2)
    expect(planFiles(pics, { tokens: 1e9, bytes: 250 * 1024, parts: 10, text: 1e6 }).take).to.have.length(2)
    const byParts = planFiles(pics, { tokens: 1e9, bytes: 1e9, parts: 3, text: 1e6 })
    expect(byParts.take).to.have.length(3)
    expect(byParts.left).to.deep.equal(['p3.png', 'p4.png'])
  })

  it('cuts a file to a token count at a line end, never inside a character', function () {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
    const cut = cutText(lines, 50)
    expect(textTokens(cut)).to.be.at.most(50)
    expect(lines.startsWith(cut)).to.equal(true)
    expect(lines[cut.length]).to.equal('\n')
    const emoji = cutText('🎉'.repeat(100), 10)
    expect(/[\ud800-\udbff]$/.test(emoji)).to.equal(false)
  })

  it('builds a message: text alone, or text first and then each picture', function () {
    expect(messageContent('Hi', [])).to.equal('Hi')
    const withFile = messageContent('Sum it up', [{ kind: 'text', name: 'a.txt', text: 'Hello' }])
    expect(withFile).to.equal('--- File: a.txt ---\nHello\n--- End of a.txt ---\n\nSum it up')
    const parts = messageContent('Compare', [{ kind: 'image', name: 'a.png', dataUrl: 'data:image/png;base64,AA' }, { kind: 'text', name: 'n.md', text: 'x', cut: true }])
    expect(parts).to.deep.equal([
      { type: 'text', text: '--- File: n.md (cut short) ---\nx\n--- End of n.md ---\n\nPictures, in the order they come: a.png\n\nCompare' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }
    ])
    // Pictures with no question ask what is in them, each named.
    const two = [{ kind: 'image', name: 'a.png', dataUrl: 'data:image/png;base64,AA' }, { kind: 'image', name: 'r.pdf, page 2', dataUrl: 'data:image/jpeg;base64,BB' }]
    expect(messageContent('', two.slice(0, 1))[0].text).to.equal('Pictures, in the order they come: a.png\n\nWhat is in this picture?')
    expect(messageContent('', two)[0].text).to.equal('Pictures, in the order they come: a.png; r.pdf, page 2\n\nWhat is in these pictures?')
    // With a text file and no question, the files are the question.
    expect(messageContent('', [{ kind: 'text', name: 'a.txt', text: 'Hi' }])).to.equal('--- File: a.txt ---\nHi\n--- End of a.txt ---')
    expect(messageContent('', [])).to.equal('')
  })

  it('names files in a short line', function () {
    expect(nameList(['a.pdf'])).to.equal('a.pdf')
    expect(nameList(['a.pdf', 'b.png'])).to.equal('a.pdf and b.png')
    expect(nameList(['a', 'b', 'c'])).to.equal('a, b and c')
    expect(nameList(['a', 'b', 'c', 'd', 'e'])).to.equal('a, b, c and 2 more')
  })
})

// A 9-page paper as AI Chat reads a PDF's text (files.js): a [Page N] line
// before each page, then its lines, wrapped as they were on the page.
function paper () {
  const wrap = (text) => text.match(/.{1,88}(?:\s|$)/g).map((l) => l.trim()).join('\n')
  const topics = ['soil microbes', 'river sediment', 'coral reefs', 'glacier melt', 'urban heat', 'wheat yields', 'deep ocean currents', 'forest fires', 'bird migration']
  let out = ''
  for (let p = 1; p <= 9; p++) {
    const lines = []
    if (p === 1) {
      lines.push('Soil Carbon and Microbial Networks in Alpine Meadows', 'A. Author, B. Author', 'Abstract')
      lines.push(wrap('We study how microbial networks store carbon in alpine meadow soils across three seasons. Carbon storage rose with fungal diversity. ' + 'Short filler sentence about methods and sites. '.repeat(6)))
    }
    for (let k = 0; k < 5; k++) {
      const t = topics[(p + k) % topics.length]
      lines.push(`${p}.${k + 1} ${t[0].toUpperCase() + t.slice(1)}`)
      lines.push(wrap(`Here we describe ${t} in detail. ` + `The ${t} measurements were repeated at each site and compared with earlier surveys. `.repeat(5) +
        (p === 7 && k === 2 ? 'The fungal diversity index explained most of the variation in stored carbon, with a correlation of 0.81 at the high sites. ' : '')))
    }
    if (p === 9) lines.push('Conclusions', 'Microbial networks, and fungal diversity above all, decide how much carbon alpine soils keep.')
    out += `\n[Page ${p}]\n` + lines.join('\n') + '\n'
  }
  return out.trim()
}

describe('AI Chat: a follow-up about a picture sent earlier', function () {
  const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
  const pic = (name) => ({ name, kind: 'image' })

  it('sends again the newest few pictures of earlier questions, the latest question first', function () {
    expect(EARLIER_PICTURES).to.equal(4)
    const a = [pic('a1.jpg'), { name: 'n.pdf', kind: 'pdf' }, pic('a2.jpg')]
    const b = [pic('b1.jpg')]
    const c = [{ name: 'c.txt', kind: 'text' }, pic('c1.jpg'), pic('c2.jpg')]
    const picked = picturesAgain([a, b, c])
    expect([...picked].map((f) => f.name)).to.deep.equal(['c1.jpg', 'c2.jpg', 'b1.jpg', 'a1.jpg'])
    expect(picked.has(a[2])).to.equal(false)
    expect(picturesAgain([[{ name: 'x.txt', kind: 'text' }], undefined, []]).size).to.equal(0)
    // At the size kept, four fit beside a short chat in what most models read at once.
    expect(4 * pictureTokens(KEPT_SIDE, 768)).to.be.below(budgetFor({ contextTokens: 8192, usedTokens: 800 }).tokens)
  })

  it('tells the model which earlier files did not go, so it answers from what it said about them', function () {
    expect(earlierNote([])).to.equal('')
    expect(earlierNote([pic('photo.jpg')])).to.equal('[Earlier picture photo.jpg was not sent again; if asked about it, answer from what you said before]')
    expect(earlierNote([pic('a.jpg'), pic('b.png')])).to.equal('[Earlier pictures a.jpg and b.png were not sent again; if asked about them, answer from what you said before]')
    expect(earlierNote([pic('a.jpg'), { name: 'notes.pdf', kind: 'pdf' }])).to.equal('[Earlier files a.jpg and notes.pdf were not sent again; if asked about them, answer from what you said before]')
    // In the question's text, before the question.
    expect(messageContent('What colour was the car?', [], earlierNote([pic('car.jpg')]))).to.equal('[Earlier picture car.jpg was not sent again; if asked about it, answer from what you said before]\n\nWhat colour was the car?')
    const parts = messageContent('', [{ kind: 'image', name: 'new.png', dataUrl: 'data:image/png;base64,AA' }], earlierNote([pic('old.jpg')]))
    expect(parts[0].text).to.equal('[Earlier picture old.jpg was not sent again; if asked about it, answer from what you said before]\n\nPictures, in the order they come: new.png\n\nWhat is in this picture?')
    expect(page).to.include('note = earlierNote(unsent.map(u => u.a));')
    // Searched as a question with files is: for its words alone, the pages
    // found buried the picture.
    expect(page).to.include('const fresh   = hasFreshFiles() || sendsPicturesAgain(chat);')
    expect(page).to.include("content: m.dataset.role === 'user' ? messageContent(texts[i], taken.get(m) || [], m === last ? note : '') : texts[i]")
  })

  it('tells the person when one of those pictures could not go, in the note under the question', function () {
    expect(fileNoteLines({ gone: ['photo.jpg'] })).to.deep.equal(['photo.jpg from earlier is no longer kept, so the model went by what it said about it.'])
    expect(fileNoteLines({ gone: ['a.jpg', 'b.jpg'] })).to.deep.equal(['a.jpg and b.jpg from earlier are no longer kept, so the model went by what it said about them.'])
    expect(fileNoteLines({ noVision: ['photo.jpg'] })).to.deep.equal(['photo.jpg: this model does not read pictures, so it was left out.'])
  })

  it('keeps a copy of each picture sent, at the size models read, with the chat and by id only', function () {
    expect(KEPT_SIDE).to.equal(1024)
    expect(cleanMedia({ id: 'abc-1234', kind: 'sent', width: 1024, height: 768 })).to.deep.equal({ id: 'abc-1234', kind: 'sent', width: 1024, height: 768 })
    expect(TYPES.sent.test('image/jpeg')).to.equal(true)
    expect(TYPES.sent.test('image/png')).to.equal(false)
    expect(SENT_LIMITS.maxItems * 300 * 1024).to.be.at.most(SENT_LIMITS.maxBytes)
    // A kept chat names the copy, never holds it, and only a picture names one.
    expect(cleanAttached([
      { name: 'car.jpg', kind: 'image', media: 'lx2-abc123', dataUrl: 'data:image/jpeg;base64,AAAA' },
      { name: 'odd.jpg', kind: 'image', media: '../key.json' },
      { name: 'n.txt', kind: 'text', media: 'lx2-abc124' }
    ])).to.deep.equal([{ name: 'car.jpg', kind: 'image', media: 'lx2-abc123' }, { name: 'odd.jpg', kind: 'image' }, { name: 'n.txt', kind: 'text' }])
    // Not for an incognito chat, which keeps nothing.
    expect(page).to.include("media: f.kind === 'image' && !isIncognito(chat) ? mediaId() : undefined")
    expect(page).to.include("putMedia({ id, kind: 'sent', width: c.width, height: c.height }, c.bytes, 'image/jpeg')")
    // Read back only as such a copy, else the small copy the chat shows.
    expect(page).to.include("const source = got?.kind === 'sent' ? got.blob : a.thumb;")
    // A chat with a picture stays on the person's own devices, whether it
    // goes again or not: the answers tell of it.
    expect(keptOwn([{ _attached: cleanAttached([{ name: 'car.jpg', kind: 'image', media: 'lx2-abc123' }]) }, { dataset: { role: 'assistant' } }])).to.equal(true)
    // Memory keeps a question's file names, never a picture or its copy.
    expect(page).to.include("await saveToMemory('user', bubbleText(m.querySelector('.msg-bubble')), sessionId, { files: (m._attached || []).map(f => f.name), ts });")
    expect(page).to.include('if (files?.length) meta.files = files.slice(0, 50).map(name => String(name).slice(0, 200));')
  })
})

describe('AI Chat: the parts of a long file that matter', function () {
  const PAPER = paper()
  const QUESTION = 'What correlation did the fungal diversity index have with stored carbon?'
  const pagesIn = (text) => [...text.matchAll(/^\[Page (\d+)\]$/gm)].map((m) => Number(m[1]))

  it('is a long paper: a cut from its start would miss the finding on page 7', function () {
    expect(textTokens(PAPER)).to.be.above(3000)
    expect(cutText(PAPER, 1200)).to.not.include('0.81')
  })

  it('splits a PDF\'s text into passages by page, losing no words', function () {
    const passages = passagesOf(PAPER)
    expect(passages.length).to.be.above(18)
    expect(passages[0].page).to.equal(1)
    expect(passages[passages.length - 1].page).to.equal(9)
    for (let i = 1; i < passages.length; i++) expect(passages[i].page).to.be.at.least(passages[i - 1].page)
    for (const p of passages) expect(p.text.length).to.be.at.most(1100)
    const words = (text) => text.replace(/\[Page \d+\]/g, '').split(/\s+/).filter(Boolean)
    expect(words(passages.map((p) => p.text).join(' '))).to.deep.equal(words(PAPER))
  })

  it('matches the words of a question, not the little ones, whatever their ending', function () {
    expect(questionTerms('What did the measurements say about Fungal diversity, in this PDF?')).to.deep.equal(['measurement', 'fungal', 'diversity'])
    expect(questionTerms('Summarize this paper')).to.deep.equal([])
    expect(questionTerms('')).to.deep.equal([])
  })

  it('keeps the start, then the passages that best match the question, in reading order', function () {
    const picked = pickPassages(PAPER, QUESTION, 1200)
    expect(textTokens(picked.text)).to.be.at.most(1200)
    // The title and abstract first.
    expect(picked.text.startsWith('[Page 1]\nSoil Carbon and Microbial Networks in Alpine Meadows')).to.equal(true)
    expect(picked.text).to.include('Abstract')
    // The finding the question is about, with its page.
    expect(picked.text).to.include('correlation of 0.81')
    expect(pagesIn(picked.text)).to.include(7)
    // In reading order, with [...] where text was left out.
    const pages = pagesIn(picked.text)
    expect(pages).to.deep.equal([...pages].sort((a, b) => a - b))
    expect(new Set(pages).size).to.equal(pages.length)
    expect(picked.text).to.include('\n[...]\n')
    expect(picked.matched).to.equal(true)
    expect(picked.pages).to.equal(9)
    expect(picked.share).to.be.above(0.1).and.below(0.6)
  })

  it('reads across the file for a question with no words to match, a summing up first', function () {
    const picked = pickPassages(PAPER, 'Summarize this', 1200)
    expect(picked.matched).to.equal(false)
    expect(picked.text).to.include('Abstract')
    expect(picked.text).to.include('Conclusions')
    expect(pagesIn(picked.text).length).to.be.above(2)
    expect(textTokens(picked.text)).to.be.at.most(1200)
  })

  it('fills the room it is given, and reads nothing when there is too little', function () {
    for (const tokens of [300, 800, 2500]) {
      const picked = pickPassages(PAPER, QUESTION, tokens)
      expect(textTokens(picked.text), String(tokens)).to.be.at.most(tokens)
      expect(textTokens(picked.text), String(tokens)).to.be.above(tokens * 0.6)
    }
    expect(pickPassages(PAPER, QUESTION, 100)).to.equal(null)
    expect(pickPassages('', QUESTION, 1000)).to.equal(null)
  })

  it('reads the parts of a long PDF for the question, and its page pictures only after all text', function () {
    const budget = { tokens: 1500, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const page2 = { kind: 'image', name: 'paper.pdf, page 2', page: 2, width: 448, height: 448, dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(4000) }
    const notes = { kind: 'text', name: 'notes.txt', text: 'Field notes from the high sites.' }
    const plan = planFiles([{ kind: 'text', name: 'paper.pdf', text: PAPER }, page2, notes], budget, { question: QUESTION })
    expect(plan.take.map((i) => i.name)).to.deep.equal(['paper.pdf', 'notes.txt'])
    expect(plan.take[0].cut).to.equal(true)
    expect(plan.take[0].text).to.include('correlation of 0.81')
    expect(plan.read).to.have.length(1)
    expect(plan.read[0]).to.include({ name: 'paper.pdf', pages: 9, matched: true })
    expect(plan.left).to.deep.equal(['paper.pdf, page 2'])
    expect(plan.cut).to.deep.equal([])
    // With room for all of it, it goes whole, pictures and all.
    const whole = planFiles([{ kind: 'text', name: 'paper.pdf', text: PAPER }, page2], { ...budget, tokens: 100000 }, { question: QUESTION })
    expect(whole.take.map((i) => i.name)).to.deep.equal(['paper.pdf', 'paper.pdf, page 2'])
    expect(whole.take[0].text).to.equal(PAPER)
    expect(whole.read).to.deep.equal([])
  })

  it('shares the room among several long files', function () {
    const budget = { tokens: 3000, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const plan = planFiles([{ kind: 'text', name: 'a.pdf', text: PAPER }, { kind: 'text', name: 'b.pdf', text: PAPER }], budget, { question: QUESTION })
    expect(plan.read.map((r) => r.name)).to.deep.equal(['a.pdf', 'b.pdf'])
    const [a, b] = plan.take.map((i) => textTokens(i.text))
    expect(Math.abs(a - b)).to.be.below(400)
    expect(budget.tokens - plan.rest.tokens).to.be.at.most(3000)
  })
})

describe('AI Chat: what the note under a question says about its files', function () {
  const PDF = { name: 'paper.pdf', share: 0.33, pages: 9, matched: true }

  it('says plainly that a long PDF was read in part, and how much', function () {
    expect(fileNoteLines({ read: [PDF] })).to.deep.equal(['This PDF is long, so the model read the parts that best match your question (about 3 of 9 pages).'])
    expect(fileNoteLines({ read: [{ name: 'book.txt', share: 0.2, pages: 0, matched: false }] }))
      .to.deep.equal(['This file is long, so the model read its start and parts from across it (about 20% of it).'])
  })

  it('says when the model and this computer could read more at once, once', function () {
    expect(fileNoteLines({ read: [PDF] }, { moreContext: 32768 })).to.deep.equal([
      'This PDF is long, so the model read the parts that best match your question (about 3 of 9 pages). Your model and this computer can read more at once: raise Context length to 32,768 in Settings > AI / LLMs.'
    ])
    const two = fileNoteLines({ read: [PDF, { ...PDF, name: 'other.pdf' }] }, { moreContext: 32768 })
    expect(two[0]).to.equal('paper.pdf is long, so the model read the parts that best match your question (about 3 of 9 pages).')
    expect(two[1]).to.match(/^other\.pdf is long, .* raise Context length to 32,768 in Settings > AI \/ LLMs\.$/)
  })

  // A picture sent in a long chat: the chat's oldest messages, then the
  // memory, give way to it, and the note says so. The picture used to be the
  // one left out.
  it('says what the model did not read to make room for the files', function () {
    expect(fileNoteLines({ room: { messages: 1, memory: false } })).to.deep.equal(['To make room for this, the model did not read the oldest message of this chat.'])
    expect(fileNoteLines({ room: { messages: 6, memory: true } })).to.deep.equal(['To make room for this, the model did not read the 6 oldest messages of this chat or what it remembers of other chats.'])
    expect(fileNoteLines({ room: { messages: 0, memory: true } })).to.deep.equal(['To make room for this, the model did not read what it remembers of other chats.'])
    // Some files fit even so, and some did not.
    expect(fileNoteLines({ left: ['b.png'], room: { messages: 2, memory: true } })[0]).to.equal('To make room for what fit, the model did not read the 2 oldest messages of this chat or what it remembers of other chats.')
    expect(fileNoteLines({ room: { messages: 0, memory: false } })).to.deep.equal([])
    expect(fileNoteLines({ room: null })).to.deep.equal([])
  })

  it('gives a question\'s own files the room before the chat\'s oldest messages, then before the memory', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    const build = page.slice(page.indexOf('async function buildRequest('), page.indexOf('async function requestFor('))
    // With the memory first, then without it; each time the oldest messages
    // go one by one, never the question's own.
    expect(build).to.include('for (const text of lean && lean !== system ? [system, lean] : [system]) {')
    expect(build).to.include('for (let skip = start; skip <= Math.max(start, firstFresh); skip++) {')
    expect(build).to.include('request = await requestFor(text, info, all.slice(skip), fresh, search);')
    // Stops as soon as the files fit, or straight away with no files.
    expect(build).to.include('if (request.fits || !fresh.some(m => m._files?.length)) return withRoomNote(request, fresh);')
    expect(page).to.include('const fits = fresh.every(m => !(notes.get(m)?.left.length));')
    // And the memory goes only for files that need its room.
    expect(page).to.include("await buildRequest(systemWith(memCtx), info, msgEl, linked ? true : webAsk && fileSearch ? 'files' : webAsk, chat, { lean: memCtx ? systemWith('') : null, answerTokens: site ? SITE_MAX_TOKENS : 0 })")
  })

  // A question with files keeps less room for web pages, which it may not
  // need: its pictures stay big enough to read a page's small print.
  it('keeps less room for web pages beside a question\'s files', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include("const reserve = search === 'files' ? FILES_WEB_RESERVE : WEB_RESERVE;")
    expect(FILES_WEB_RESERVE.tokens).to.be.below(WEB_RESERVE.tokens)
    // A picture beside it, on 8,192 tokens, keeps its whole size.
    const budget = budgetFor({ contextTokens: 8192, usedTokens: 200 + FILES_WEB_RESERVE.tokens })
    expect(pictureSide(1, budget.tokens)).to.equal(1568)
  })

  it('names each file left out once', function () {
    const lines = fileNoteLines({ left: ['photo.png', 'a.txt', 'photo.png'], cut: ['big.csv', 'big.csv'] })
    expect(lines).to.deep.equal([
      'big.csv was cut short to fit what the model reads at once.',
      'photo.png and a.txt did not fit what the model reads at once, so the model did not see them.'
    ])
  })

  it('says pictures of a PDF\'s pages did not fit, without naming the PDF twice', function () {
    expect(fileNoteLines({ left: ['paper.pdf, page 2', 'paper.pdf, page 5'] }))
      .to.deep.equal(['Pictures of 2 pages of paper.pdf did not fit, so the model went by its text.'])
    expect(fileNoteLines({ left: ['scan.pdf, page 1'] })).to.deep.equal(['Pictures of a page of scan.pdf did not fit, so the model went by its text.'])
    expect(fileNoteLines({ left: ['scan.pdf', 'scan.pdf, page 1'] }))
      .to.deep.equal(['scan.pdf did not fit what the model reads at once, so the model did not see it.'])
  })
})

describe('AI Chat: files that could not be attached', function () {
  it('names them in plain lines, by what went wrong', function () {
    const lines = problemLines([
      new FileProblem('song.mp3', 'unsupported'),
      new FileProblem('archive.zip', 'unsupported'),
      new FileProblem('huge.pdf', 'too-big'),
      new FileProblem('photo.png', 'no-vision'),
      new FileProblem('secret.docx', 'locked'),
      new FileProblem('scan.pdf', 'no-text-scan'),
      new FileProblem('Photos', 'folder')
    ], nameList)
    expect(lines).to.deep.equal([
      'song.mp3 and archive.zip are not supported. AI Chat reads pictures, PDFs, text and Office files.',
      'huge.pdf is too big to attach. Files can be up to 64 MB, pictures up to 100 megapixels.',
      'photo.png: this model does not read pictures. Pick one that does in the model menu.',
      'secret.docx is locked with a password.',
      'scan.pdf has no text to read. A model that reads pictures can read its pages.',
      'Photos is a folder. Attach the files in it instead.'
    ])
    expect(problemLines([new FileProblem('a.txt', 'odd')], nameList)).to.deep.equal(['a.txt could not be attached.'])
  })

  // A photo from a phone, bird.heic, got "bird.heic is not supported. AI
  // Chat reads pictures, PDFs, text and Office files."
  it('says a picture of a kind it cannot open is one, and what to do with it', function () {
    const reason = (name, head) => fileKind({ name, size: head.length || 1 }, head)
    expect(reason('photo.heic', bytes([0, 0, 0, 0x18], ascii('ftypheic')))).to.deep.equal({ kind: 'unsupported', reason: 'picture-kind' })
    // By its first bytes whatever its name, and by its name alone.
    expect(reason('IMG_0042', bytes([0, 0, 0, 0x18], ascii('ftypmif1')))).to.deep.equal({ kind: 'unsupported', reason: 'picture-kind' })
    expect(reason('scan.tiff', bytes([0x49, 0x49, 0x2a, 0x00, 8, 0]))).to.deep.equal({ kind: 'unsupported', reason: 'picture-kind' })
    expect(reason('shot.cr2', bytes([0x49, 0x49, 0x2a, 0x00, 16, 0]))).to.deep.equal({ kind: 'unsupported', reason: 'picture-kind' })
    expect(reason('poster.psd', bytes(ascii('8BPS'), [0, 1, 0, 0, 0xfe, 0xff]))).to.deep.equal({ kind: 'unsupported', reason: 'picture-kind' })
    // Sound, video and archives keep the general line.
    expect(reason('clip.mp4', bytes([0, 0, 0, 0x20], ascii('ftypisom')))).to.deep.equal({ kind: 'unsupported' })
    expect(reason('a.zip', bytes([0x50, 0x4b, 0x03, 0x04]))).to.deep.equal({ kind: 'unsupported' })
    expect(problemLines([new FileProblem('bird.heic', 'picture-kind')], nameList)).to.deep.equal([
      'bird.heic is a kind of picture AI Chat cannot open. Save it as JPEG or PNG and attach that.'
    ])
    expect(problemLines([new FileProblem('a.heic', 'picture-kind'), new FileProblem('b.tiff', 'picture-kind')], nameList)).to.deep.equal([
      'a.heic and b.tiff are a kind of picture AI Chat cannot open. Save them as JPEG or PNG and attach those.'
    ])
  })
})

describe('AI Chat: previews of a question\'s files', function () {
  const APP = new URL('../../src/pages/p2p/ai-chat/', import.meta.url)
  const page = fs.readFileSync(new URL('llm-chat.js', APP), 'utf8')
  const view = fs.readFileSync(new URL('file-view.js', APP), 'utf8')
  const thumb = (n = 40) => 'data:image/jpeg;base64,' + 'A'.repeat(n)

  it('says a file\'s kind and size in a word or two', function () {
    expect([typeText('paper.pdf', 'pdf'), typeText('Notes.Docx', 'office'), typeText('Dockerfile', 'text'), typeText('photo', 'image'), typeText('a.verylongext', 'text')])
      .to.deep.equal(['PDF', 'DOCX', 'File', 'Picture', 'File'])
    expect([sizeText(0), sizeText(300), sizeText(12 * 1024), sizeText(3.4 * 1024 ** 2), sizeText(1.5 * 1024 ** 3)])
      .to.deep.equal(['', '1 KB', '12 KB', '3 MB', '1.5 GB'])
  })

  it('keeps a file\'s name, kind, size and a small copy made here, and nothing a kept chat could point elsewhere', function () {
    const files = cleanAttached([
      { name: 'cat.png', kind: 'image', size: 2048, thumb: thumb(), items: [{ kind: 'image', dataUrl: 'data:image/png;base64,AAAA' }] },
      { name: 'line\nbreak.txt', kind: 'text', size: -1 },
      { name: 'far.png', kind: 'image', thumb: 'https://example.com/pixel.png' },
      { name: 'drawn.svg', kind: 'image', thumb: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { name: 'big.png', kind: 'image', thumb: thumb(MAX_THUMB_CHARS) },
      { name: 'odd', kind: '<b>', size: 1.5 },
      { kind: 'text' },
      null
    ])
    expect(files).to.deep.equal([
      { name: 'cat.png', kind: 'image', size: 2048, thumb: thumb() },
      { name: 'line break.txt', kind: 'text' },
      { name: 'far.png', kind: 'image' },
      { name: 'drawn.svg', kind: 'image' },
      { name: 'big.png', kind: 'image' },
      { name: 'odd', kind: 'file' }
    ])
    // One for each file with a name, in order, however many.
    const many = Array.from({ length: 300 }, (_, i) => ({ name: `f${i}.txt`, kind: 'text' }))
    expect(cleanAttached(many).map((f) => f.name)).to.deep.equal(many.map((f) => f.name))
    // A question keeps only that: what was read stays in the tab.
    expect(page).to.include('if (m._attached?.length) rec.files = cleanAttached(m._attached);')
    expect(page).to.include('const files = cleanAttached(attached);')
    // A question with no files has none to give what was read.
    expect(page).to.include('msgEl._attached?.forEach((f, i) => { f.items = files[i].items; });')
  })

  it('keeps the newest small copies of a chat within its room, the older pictures by name and size', function () {
    const big = thumb(MAX_CHAT_THUMB_CHARS / 2 - 100)
    const chat = [
      { role: 'user', content: 'old', files: [{ name: 'a.png', kind: 'image', size: 9, thumb: big }] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '', files: [{ name: 'b.png', kind: 'image', thumb: big }, { name: 'c.txt', kind: 'text' }] },
      { role: 'user', content: 'new', files: [{ name: 'd.png', kind: 'image', thumb: big }] }
    ]
    const kept = withThumbsWithin(chat)
    expect(kept.map((m) => (m.files || []).map((f) => [f.name, !!f.thumb]))).to.deep.equal([[['a.png', false]], [], [['b.png', true], ['c.txt', false]], [['d.png', true]]])
    expect(kept[0].files[0]).to.deep.equal({ name: 'a.png', kind: 'image', size: 9 })
    // The chat given is left as it was, and is given back when all fit.
    expect(chat[0].files[0].thumb).to.equal(big)
    const fits = chat.slice(1)
    expect(withThumbsWithin(fits)).to.equal(fits)
  })

  it('saves a chat with its small copies within their room', async function () {
    const saved = []
    const store = createStore({ save: async (id, messages) => { saved.push(messages); return { ok: true } } })
    const big = thumb(MAX_CHAT_THUMB_CHARS - 100)
    await store.saveChat('chat1', [
      { role: 'user', content: 'a', files: [{ name: 'a.png', kind: 'image', thumb: big }] },
      { role: 'user', content: 'b', files: [{ name: 'b.png', kind: 'image', thumb: big }] }
    ])
    expect(saved[0].map((m) => !!m.files[0].thumb)).to.deep.equal([false, true])
    expect(store.cached('chat1')).to.equal(saved[0])
  })

  it('shows a file bigger as a picture or as text, never as a page, and gives the focus back', function () {
    expect(view).to.not.match(/innerHTML|insertAdjacentHTML|srcdoc|'(?:iframe|object|embed)'/)
    expect(view).to.include("view = el('dialog', 'file-view')")
    expect(view).to.include("view.setAttribute('closedby', 'any')")
    expect(view).to.include('view.showModal()')
    expect(view).to.include('if (opener?.isConnected) opener.focus()')
    // A file's name and text are set as text.
    expect(view).to.include("el('pre', 'file-view-text', text.slice(0, MAX_VIEW_TEXT))")
    // Tab goes round inside it.
    expect(view).to.include('stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus()')
    expect(view).to.include('node.textContent = text')
    // Every preview is a button with the file's name, that opens it.
    expect(page).to.match(/open\.setAttribute\('aria-label', `Open \$\{file\.name\}`\);/)
    expect(page).to.include("open.addEventListener('click', () => openFileView(file, open));")
  })
})
