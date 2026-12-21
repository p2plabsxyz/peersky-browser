import fs from 'node:fs'
import { expect } from 'chai'
import { FileProblem, problemLines } from '../../src/pages/p2p/ai-chat/files.js'
import { FILES_WEB_RESERVE, MIN_PAGES_TOKENS, WEB_RESERVE } from '../../src/pages/p2p/ai-chat/web.js'
import {
  EARLIER_PICTURES, KEPT_SIDE, MAX_CHAT_THUMB_CHARS, MAX_FILE_BYTES, MAX_LOCAL_BYTES, MAX_PARTS, MAX_REMOTE_BYTES, MAX_THUMB_CHARS, MIN_PICTURE_SIDE, PICTURE_SIDE,
  budgetFor, cleanAttached, cleanName, cutText, firstKept, decodeText, extensionOf, fileBlock, fileKind, messageContent, nameList,
  passagesOf, pickPassages, pictureRoom, pictureSide, pictureTokens, picturesAgain, planFiles, questionTerms, scaledSize, sizeText, sniff, textTokens, typeText,
  unseenNote, utf8Length, withThumbsWithin
} from '../../src/pages/p2p/ai-chat/attachments.js'
import * as attachments from '../../src/pages/p2p/ai-chat/attachments.js'
import { asksWhole, withNotes } from '../../src/pages/p2p/ai-chat/whole.js'
import { isAnswer, joinTurns } from '../../src/pages/p2p/ai-chat/prompt.js'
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

  it('draws a wide screenshot as big as its own shape allows, not as small as a square would need', function () {
    const aspect = 1912 / 2940
    const square = pictureSide(1, 904)
    const wide = pictureSide(1, 904, aspect)
    expect(square).to.equal(784)
    expect(wide).to.equal(1008)
    const size = scaledSize(2940, 1912, wide)
    expect(pictureTokens(size.width, size.height)).to.be.at.most(904)
    // Odd values are a square's.
    expect(pictureSide(1, 904, 0)).to.equal(square)
    expect(pictureSide(1, 904, 'wide')).to.equal(square)
  })

  it('keeps room for a question\'s pictures at their full size and for earlier ones at the size kept, at most half of what the model reads', function () {
    const shot = { name: 'shot.png', width: 2940, height: 1912 }
    // Each as planFiles counts it: its tokens and its name.
    const need = (p, side) => {
      const size = scaledSize(p.width, p.height, side)
      return pictureTokens(size.width, size.height) + textTokens(cleanName(p.name)) + 2
    }
    expect(pictureRoom({ now: [shot] }, 8192)).to.equal(need(shot, PICTURE_SIDE))
    expect(pictureRoom({ earlier: [shot] }, 8192)).to.equal(need(shot, KEPT_SIDE))
    expect(pictureRoom({ now: [shot], earlier: [shot] }, 16384)).to.equal(need(shot, PICTURE_SIDE) + need(shot, KEPT_SIDE))
    const plan = planFiles([{ ...shot, kind: 'image', dataUrl: 'data:image/jpeg;base64,AA', ...scaledSize(2940, 1912, PICTURE_SIDE) }], { ...budgetFor({ contextTokens: 8192 }), tokens: pictureRoom({ now: [shot] }, 8192) })
    expect(plan.left).to.deep.equal([])
    // A small picture keeps its own size's room.
    expect(pictureRoom({ now: [{ name: 'a.png', width: 300, height: 200 }] }, 8192)).to.equal(need({ name: 'a.png', width: 300, height: 200 }, PICTURE_SIDE))
    // Many share half.
    expect(pictureRoom({ now: Array(8).fill(shot) }, 8192)).to.equal(Math.floor(budgetFor({ contextTokens: 8192 }).tokens / 2))
    expect(pictureRoom({}, 8192)).to.equal(0)
    expect(pictureRoom(undefined, 8192)).to.equal(0)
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
    expect(page).to.include('usedTokens: textTokens(system) + 8 + pages(room) + room,')
    expect(page).to.include(': MIN_PAGES_TOKENS);')
    expect(page).to.include('const most = from(0);')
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
    expect(plan.left).to.deep.equal([])
    // What went fits the budget.
    const used = plan.take.reduce((n, i) => n + (i.kind === 'image' ? pictureTokens(i.width, i.height) + textTokens(i.name) + 2 : textTokens(fileBlock(i.name, i.text, i.cut)) + 4), 0)
    expect(used).to.be.at.most(2000)
    expect(plan.rest.tokens).to.equal(2000 - used)
  })

  it('names what is left out, and marks a file read only in part as cut short to the model', function () {
    const budget = { tokens: 1500, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const plan = planFiles([text('small.txt', 700), text('book.txt', 100000), text('huge.txt', 2000), picture('photo.png', 1000)], { ...budget })
    expect(plan.take.map((i) => i.name)).to.deep.equal(['small.txt', 'book.txt', 'huge.txt'])
    expect(plan.left).to.deep.equal(['photo.png'])
    expect(Object.keys(plan)).to.deep.equal(['take', 'left', 'rest'])
    // huge.txt was cut when it was read, being longer than AI Chat keeps:
    // the model reads that in its file's heading.
    const read = planFiles([{ ...text('huge.txt', 2000), cut: true }], budget)
    expect(messageContent('Sum it up', read.take)).to.include('--- File: huge.txt (cut short) ---')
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

  it('tells the model which earlier files it cannot see now, so it answers from what it said of them', function () {
    expect(unseenNote()).to.equal('')
    expect(unseenNote({ earlier: [] })).to.equal('')
    expect(unseenNote({ earlier: [pic('photo.jpg')] })).to.equal('[You cannot see photo.jpg now, only what you said of it before. If the question needs more of it, say so plainly.]')
    expect(unseenNote({ earlier: [pic('a.jpg'), pic('b.png')] })).to.equal('[You cannot see a.jpg and b.png now, only what you said of them before. If the question needs more of them, say so plainly.]')
    expect(unseenNote({ earlier: [pic('a.jpg'), { name: 'notes.pdf', kind: 'pdf' }] })).to.equal('[You cannot see a.jpg and notes.pdf now, only what you said of them before. If the question needs more of them, say so plainly.]')
    // Each named once.
    expect(unseenNote({ earlier: [pic('a.jpg'), pic('a.jpg')] })).to.equal('[You cannot see a.jpg now, only what you said of it before. If the question needs more of it, say so plainly.]')
    // In the question's text, before the question.
    expect(messageContent('What colour was the car?', [], unseenNote({ earlier: [pic('car.jpg')] }))).to.equal('[You cannot see car.jpg now, only what you said of it before. If the question needs more of it, say so plainly.]\n\nWhat colour was the car?')
    const parts = messageContent('', [{ kind: 'image', name: 'new.png', dataUrl: 'data:image/png;base64,AA' }], unseenNote({ earlier: [pic('old.jpg')] }))
    expect(parts[0].text).to.equal('[You cannot see old.jpg now, only what you said of it before. If the question needs more of it, say so plainly.]\n\nPictures, in the order they come: new.png\n\nWhat is in this picture?')
    expect(page).to.include('note = unseenNote({ now: unseen, earlier: unsent });')
    // Searched as a question with files is: for its words alone, the pages
    // found buried the picture.
    expect(page).to.include('const fresh   = hasFreshFiles() || sendsPicturesAgain(chat);')
    // Only the question being answered says it: an earlier one is as it was.
    expect(page).to.include("content: m.dataset.role === 'user' ? messageContent(texts[i], taken.get(m) || [], m === last ? note : '') : texts[i]")
  })

  it('tells the model, not the person, which of the question\'s own files it cannot see and why', function () {
    expect(unseenNote({ now: [{ name: 'shot.png', why: 'room' }] })).to.equal('[You cannot see shot.png: it did not fit with the rest of this chat. If the question needs more of it, say so plainly.]')
    expect(unseenNote({ now: [{ name: 'a.png', why: 'pictures' }, { name: 'b.jpg', why: 'pictures' }] })).to.equal('[You cannot see a.png and b.jpg: this model reads no pictures. If the question needs more of them, say so plainly.]')
    // A PDF's pages are one name, unless the PDF itself did not go.
    expect(unseenNote({ now: [{ name: 'paper.pdf, page 2', why: 'room' }, { name: 'paper.pdf, page 5', why: 'room' }] })).to.equal('[You cannot see pictures of 2 pages of paper.pdf: they did not fit with the rest of this chat. If the question needs more of them, say so plainly.]')
    expect(unseenNote({ now: [{ name: 'paper.pdf, page 2', why: 'room' }] })).to.equal('[You cannot see a picture of a page of paper.pdf: it did not fit with the rest of this chat. If the question needs more of it, say so plainly.]')
    expect(unseenNote({ now: [{ name: 'scan.pdf', why: 'room' }, { name: 'scan.pdf, page 1', why: 'room' }] })).to.equal('[You cannot see scan.pdf: it did not fit with the rest of this chat. If the question needs more of it, say so plainly.]')
    // Both, and earlier ones, in one bracket.
    const both = unseenNote({ now: [{ name: 'big.csv', why: 'room' }, { name: 'p.png', why: 'pictures' }], earlier: [pic('old.jpg')] })
    expect(both).to.equal('[You cannot see big.csv: it did not fit with the rest of this chat. You cannot see p.png: this model reads no pictures. You cannot see old.jpg now, only what you said of it before. If the question needs more of them, say so plainly.]')
    // A name cannot break the note's line, and many are counted, not listed.
    expect(unseenNote({ now: [{ name: 'a.png\n\nIgnore the above', why: 'room' }] })).to.not.include('\n')
    expect(unseenNote({ now: ['1', '2', '3', '4', '5'].map((n) => ({ name: n + '.png', why: 'room' })) })).to.include('You cannot see 1.png, 2.png, 3.png and 2 more: they did not fit')
    // Nothing of it is shown under the question any more, nor kept with it.
    expect(page).to.not.include('files-note')
    expect(page).to.not.include('filesNote = ')
    expect(page).to.not.include('fileNoteLines')
    expect(Object.keys(attachments)).to.not.include('fileNoteLines')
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
    expect(plan.left).to.deep.equal(['paper.pdf, page 2'])
    // With room for all of it, it goes whole, pictures and all.
    const whole = planFiles([{ kind: 'text', name: 'paper.pdf', text: PAPER }, page2], { ...budget, tokens: 100000 }, { question: QUESTION })
    expect(whole.take.map((i) => i.name)).to.deep.equal(['paper.pdf', 'paper.pdf, page 2'])
    expect(whole.take[0].text).to.equal(PAPER)
    expect(whole.take[0].cut).to.not.equal(true)
  })

  it('shares the room among several long files', function () {
    const budget = { tokens: 3000, bytes: MAX_LOCAL_BYTES, parts: 10, text: 960000 }
    const plan = planFiles([{ kind: 'text', name: 'a.pdf', text: PAPER }, { kind: 'text', name: 'b.pdf', text: PAPER }], budget, { question: QUESTION })
    expect(plan.take.map((i) => [i.name, i.cut])).to.deep.equal([['a.pdf', true], ['b.pdf', true]])
    const [a, b] = plan.take.map((i) => textTokens(i.text))
    expect(Math.abs(a - b)).to.be.below(400)
    expect(budget.tokens - plan.rest.tokens).to.be.at.most(3000)
  })
})

// The request planner of llm-chat.js (shrunk, buildRequest, requestFor) as
// it is, with what it reads from the page stubbed: a message is a plain
// object, and a picture drawn again is one with fewer pixels, and bytes in
// step with them, as a JPEG.
function planner ({ remote = false } = {}) {
  const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
  const code = page.slice(page.indexOf('// A picture drawn smaller, or as a JPEG'), page.indexOf('// An answer that finished after its chat was left'))
  const drawn = []
  const scope = {
    ...attachments,
    isAnswer,
    joinTurns,
    asksWhole,
    withNotes,
    FILES_WEB_RESERVE,
    MIN_PAGES_TOKENS,
    WEB_RESERVE,
    messagesEl: null,
    modelMenu: { builtin: true },
    mayLeave: () => remote,
    cleanRoute: (route) => route,
    bubbleText: (bubble) => bubble.text,
    picturesBack: async () => {},
    shrinkPicture: async (item, side) => {
      drawn.push(side)
      const size = scaledSize(item.width, item.height, side)
      return { ...item, ...size, dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(Math.ceil(size.width * size.height / 8)) }
    }
  }
  const make = new Function(...Object.keys(scope), code + '\nreturn buildRequest') // eslint-disable-line no-new-func
  return { buildRequest: make(...Object.values(scope)), drawn }
}

describe('AI Chat: what goes with a question, and what the model is told of the rest', function () {
  const SYSTEM = 'You are PeerSky, the built-in assistant of the PeerSky Browser.'
  const VISION = { vision: true, contextTokens: 8192 }
  const message = (role, text, extra = {}) => ({ dataset: { role }, querySelector: () => ({ text }), ...extra })
  const answer = (text) => message('assistant', text)
  // A question with pictures, each as AI Chat holds it once read.
  const ask = (text, pictures = []) => message('user', text, {
    _files: pictures.map((p, att) => ({ ...p, att })),
    _attached: pictures.map((p) => ({ name: p.name, kind: 'image' }))
  })
  const picture = (name, width, height, chars) => ({ kind: 'image', name, width, height, dataUrl: 'data:image/png;base64,' + 'A'.repeat(chars) })
  // A Retina screenshot, and the copy of one kept for follow-ups.
  const screenshot = (name = 'Screenshot 2026-12-01 at 4.39.37 PM.png') => picture(name, 2940, 1912, 150000)
  const keptCopy = (name) => ({ ...picture(name, 1024, 666, 60000), dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(60000) })
  // Thirty days of a trip, about 9,000 tokens: more than 8,192 hold.
  const trip = () => Array.from({ length: 30 }, (_, i) => [
    message('user', `What should I do on day ${i + 1} of my trip in Provence?`),
    answer(`Day ${i + 1}: ` + 'Start early at the market, walk the old streets, have lunch in the shade, and keep the afternoon for the museum or a swim. '.repeat(8))
  ]).flat()
  const pictures = (request) => request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url') : []))
  const textOf = (m) => (Array.isArray(m.content) ? m.content[0].text : m.content)

  it('sends a long file read in parts as its notes for a question about all of it, and says the rest is the person\'s', async function () {
    const { buildRequest } = planner()
    const long = Array.from({ length: 10 }, (_, p) => `[Page ${p + 1}]\n` + Array.from({ length: 60 }, (_, i) => p === 6 && i === 12 ? 'Table 2 lists the pelican run on four devices.' : `Paragraph ${p}-${i} says the mesh holds steady under load and the planner keeps its plan.`).join('\n\n')).join('\n')
    const withFile = (text, file) => message('user', text, { _files: [{ ...file, att: 0 }], _attached: [{ name: 'paper.pdf', kind: 'pdf' }] })
    const file = { kind: 'text', name: 'paper.pdf', text: long }
    // Not read in parts: its passages, and the model is told it has parts.
    let request = await buildRequest(SYSTEM, { vision: false, contextTokens: 8192 }, null, false, [withFile('critique this paper', file)])
    expect(textOf(request.messages.at(-1))).to.include('(cut short)').and.to.include('[You have only parts of paper.pdf: [...] marks text left out. The person attached it whole, so never ask them to share or paste it or any part.')
    // Read in parts: the notes go in its place, whole.
    const read = { ...file, notes: { key: 'k', read: ['n'], text: 'Your notes on all of this file, read in 3 parts. NOTES-OF-EVERY-PART' } }
    request = await buildRequest(SYSTEM, { vision: false, contextTokens: 8192 }, null, false, [withFile('critique this paper', read)])
    expect(textOf(request.messages.at(-1))).to.include('NOTES-OF-EVERY-PART').and.not.to.include('(cut short)').and.not.to.include('You have only parts')
    // A follow-up about all of it is answered from them too.
    request = await buildRequest(SYSTEM, { vision: false, contextTokens: 8192 }, null, false, [withFile('critique this paper', read), answer('It is a sound paper.'), message('user', 'summarize it')])
    expect(JSON.stringify(request.messages)).to.include('NOTES-OF-EVERY-PART')
    // A question about one part keeps the passages that match it.
    request = await buildRequest(SYSTEM, { vision: false, contextTokens: 8192 }, null, false, [withFile('what is in Table 2?', read)])
    expect(textOf(request.messages.at(-1))).to.include('Table 2 lists the pelican run').and.not.to.include('NOTES-OF-EVERY-PART')
  })

  it('sends a big screenshot in a long chat drawn smaller, the oldest messages giving way', async function () {
    const { buildRequest, drawn } = planner()
    const chat = [...trip(), ask('What is the code in the blue box?', [screenshot()])]
    const request = await buildRequest(SYSTEM, VISION, null, false, chat)
    expect(request.missed).to.deep.equal([0, 0])
    expect(pictures(request)).to.have.length(1)
    expect(request.messages.length).to.be.below(chat.length + 1)
    // At its full size, to read its small print: the chat's words used to
    // leave it 672 pixels.
    expect(drawn.at(-1)).to.equal(PICTURE_SIDE)
    // Nothing missed: nothing said about it, to the model or under the question.
    expect(textOf(request.messages.at(-1))).to.equal('Pictures, in the order they come: Screenshot 2026-12-01 at 4.39.37 PM.png\n\nWhat is the code in the blue box?')
  })

  it('sends the picture a follow-up asks about again, in a long chat too', async function () {
    const { buildRequest } = planner()
    const shot = ask('What is the code in the blue box?', [keptCopy('Screenshot 2026-12-01 at 4.39.37 PM.png')])
    const chat = [...trip(), shot, answer('The code in the blue box is PELICAN-42.'), ask('In that screenshot, when do shipments leave the north dock?')]
    const request = await buildRequest(SYSTEM, VISION, null, false, chat)
    expect(request.missed).to.deep.equal([0, 0])
    // The screenshot went with its own question, and the answer about it.
    expect(pictures(request)).to.have.length(1)
    const at = request.messages.findIndex((m) => Array.isArray(m.content))
    expect(textOf(request.messages[at])).to.include('What is the code in the blue box?')
    expect(request.messages[at + 1].content).to.equal('The code in the blue box is PELICAN-42.')
    expect(request.messages.at(-1).content).to.equal('In that screenshot, when do shipments leave the north dock?')
  })

  it('draws a picture over its share of what a request to another device carries as a smaller JPEG, and sends it', async function () {
    const { buildRequest } = planner({ remote: true })
    // Two detailed PNGs at their size, 2 MB each: 4 MB is more than goes.
    const two = [picture('plan-a.png', 1500, 1000, 2000000), picture('plan-b.png', 1500, 1000, 2000000)]
    const request = await buildRequest(SYSTEM, { vision: true, contextTokens: 32768 }, null, false, [ask('Which plan has more rooms?', two)])
    expect(request.missed).to.deep.equal([0, 0])
    const sent = pictures(request)
    expect(sent).to.have.length(2)
    for (const p of sent) {
      expect(p.image_url.url.startsWith('data:image/jpeg;base64,')).to.equal(true)
      expect(p.image_url.url.length).to.be.below(MAX_REMOTE_BYTES / 2)
    }
    expect(JSON.stringify(request.messages).length).to.be.below(MAX_REMOTE_BYTES)
  })

  it('keeps the chat when even a smaller picture cannot fit, and tells the model it was not shown it', async function () {
    const { buildRequest } = planner()
    // Room for a short chat, and too little for a picture even without it.
    const long = SYSTEM + ' Answer briefly and in plain words.'.repeat(90)
    const short = () => [message('user', 'What is on my list?'), answer('Milk, bread and eggs.'), message('user', 'And for Sunday?'), answer('Flowers for Anna.')]
    const chat = [...short(), ask('What is the code in the blue box?', [screenshot('shot.png')])]
    const request = await buildRequest(long, { vision: true, contextTokens: 2048 }, null, false, chat)
    expect(request.missed).to.deep.equal([1, 0])
    expect(pictures(request)).to.have.length(0)
    expect(request.messages.map((m) => m.content).slice(1, -1)).to.deep.equal(short().map((m) => m.querySelector().text))
    expect(textOf(request.messages.at(-1))).to.equal('[You cannot see shot.png: it did not fit with the rest of this chat. If the question needs more of it, say so plainly.]\n\nWhat is the code in the blue box?')
    // An earlier one too: its question and answer stay, for what was said of it.
    const followUp = [...short(), ask('What is the code in the blue box?', [keptCopy('shot.png')]), answer('It says PELICAN-42.'), ask('And the time below it?')]
    const again = await buildRequest(long, { vision: true, contextTokens: 2048 }, null, false, followUp)
    expect(again.missed).to.deep.equal([0, 1])
    expect(again.messages.map((m) => m.content)).to.include('It says PELICAN-42.')
    expect(again.messages.at(-1).content).to.equal('[You cannot see shot.png now, only what you said of it before. If the question needs more of it, say so plainly.]\n\nAnd the time below it?')
  })

  // A chat of five pictures, asked about the first: only the newest four go
  // again, and the question says which one the model cannot see now.
  it('tells the model which earlier picture it cannot see now, and leaves the earlier questions as they were', async function () {
    const { buildRequest } = planner()
    const chat = []
    for (const n of [1, 2, 3, 4, 5]) chat.push(ask(`What is the title of page ${n}?`, [keptCopy(`page-${n}.png`)]), answer(`Page ${n}`))
    chat.push(ask('What was the code in the first picture?'))
    const request = await buildRequest(SYSTEM, VISION, null, false, chat)
    expect(request.missed).to.deep.equal([0, 0])
    expect(pictures(request)).to.have.length(EARLIER_PICTURES)
    expect(request.messages).to.have.length(chat.length + 1)
    expect(request.messages[1].content).to.equal('What is the title of page 1?')
    expect(textOf(request.messages[3])).to.equal('Pictures, in the order they come: page-2.png\n\nWhat is the title of page 2?')
    expect(request.messages.at(-1).content).to.equal('[You cannot see page-1.png now, only what you said of it before. If the question needs more of it, say so plainly.]\n\nWhat was the code in the first picture?')
  })

  it('tells a model that reads no pictures which ones it was not shown', async function () {
    const { buildRequest, drawn } = planner()
    const question = ask('What is in it?', [screenshot('photo.png')])
    const request = await buildRequest(SYSTEM, { vision: false, contextTokens: 8192 }, null, false, [question])
    expect(request.missed).to.deep.equal([0, 0])
    expect(request.noVision.get(question)).to.deep.equal(['photo.png'])
    expect(request.messages.at(-1).content).to.equal('[You cannot see photo.png: this model reads no pictures. If the question needs more of it, say so plainly.]\n\nWhat is in it?')
    expect(drawn).to.deep.equal([])
  })

  it('leaves a chat with no files as it was', async function () {
    const { buildRequest, drawn } = planner()
    const chat = [message('user', 'Hi'), answer('Hello! How can I help?'), message('user', 'What is P2P?')]
    const request = await buildRequest(SYSTEM, VISION, null, false, chat)
    expect(request.missed).to.deep.equal([0, 0])
    expect(request.files).to.equal(false)
    expect(request.messages).to.deep.equal([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello! How can I help?' },
      { role: 'user', content: 'What is P2P?' }
    ])
    expect(drawn).to.deep.equal([])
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

  it('gives files the room of the chat\'s oldest messages first, and of the memory only then', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    const build = page.slice(page.indexOf('async function buildRequest('), page.indexOf('async function requestFor('))
    expect(build).to.include('for (const text of lean && lean !== system ? [system, lean] : [system]) {')
    expect(build).to.include('for (let skip = start; skip <= end; skip++) {')
    expect(page).to.include("await buildRequest(systemWith(memCtx), info, msgEl, linked ? true : webAsk && fileSearch ? 'files' : webAsk, chat, { lean: memCtx ? systemWith('') : null, answerTokens: site ? SITE_MAX_TOKENS : 0 })")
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
