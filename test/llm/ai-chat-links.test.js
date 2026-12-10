// AI Chat reads the links in a question before it answers (ai-chat read.js):
// PeerSky reads each page, AI Chat reads a PDF with its own reader, and a
// link that could not be read is said plainly, never made up.

import { expect } from 'chai'
import { readFileSync } from 'fs'
import { MAX_LINKS, NEEDS_WEB, hasLinks, linkLabel, linksOf, readQuestionLinks, readingText, unreadAnswer, whyText } from '../../src/pages/p2p/ai-chat/read.js'
import { linksNote, webNote } from '../../src/pages/p2p/ai-chat/web.js'

describe('AI Chat links: the links in a question', function () {
  it('finds links with a scheme, www. or a site and a path, without the end of the sentence', function () {
    expect(linksOf('can you read and summarize this issue? https://github.com/p2plabsxyz/peersky-mobile/issues/51')).to.deep.equal(['https://github.com/p2plabsxyz/peersky-mobile/issues/51'])
    expect(linksOf('compare https://en.wikipedia.org/wiki/Queen_(band), and www.example.com/a.pdf.')).to.deep.equal(['https://en.wikipedia.org/wiki/Queen_(band)', 'www.example.com/a.pdf'])
    expect(linksOf('read github.com/a/b/blob/main/README.md')).to.deep.equal(['github.com/a/b/blob/main/README.md'])
    expect(linksOf('a b c'.split(' ').map((x) => `https://${x}.example.com/`).join(' ') + ' https://d.example.com/')).to.have.length(MAX_LINKS)
    expect(hasLinks('node.js is great, see example.com')).to.equal(false)
    expect(hasLinks('how do I create a group in PeerChat?')).to.equal(false)
    // Any scheme counts: PeerSky says why it does not read hyper:// or file:.
    expect(hasLinks('open hyper://abc/index.html')).to.equal(true)
  })

  it('says a link as a person reads it, and what it reads', function () {
    expect(linkLabel('https://www.github.com/p2plabsxyz/peersky-mobile/issues/51')).to.equal('github.com/p2plabsxyz/peersky-mobile/issues/51')
    expect(linkLabel('github.com/a/b')).to.equal('github.com/a/b')
    expect(linkLabel('https://en.wikipedia.org/wiki/Caf%C3%A9')).to.equal('en.wikipedia.org/wiki/Café')
    expect(linkLabel('https://example.com/' + 'a'.repeat(100))).to.have.length(48)
    expect(readingText(['https://github.com/p2plabsxyz/peersky-mobile/issues/51'])).to.equal('Reading github.com/p2plabsxyz/peersky-mobile/issues/51')
    expect(readingText(['https://a.example.com/x', 'https://b.example.com/'])).to.equal('Reading a.example.com/x and 1 more link')
  })
})

describe('AI Chat links: reading them', function () {
  it('reads each page through PeerSky, and a PDF with its own reader', async function () {
    const asked = []
    const readLinks = async (text) => {
      asked.push(text)
      return [
        { url: 'https://example.com/a', ok: true, kind: 'text', title: 'A', text: 'Peers talk directly.' },
        { url: 'https://example.com/paper.pdf', ok: true, kind: 'pdf', title: 'paper.pdf', bytes: new Uint8Array([1]) },
        { url: 'https://example.com/gone', ok: false, why: 'not-found', status: 404 }
      ]
    }
    const pdfs = []
    const readPdf = async (bytes, name) => { pdfs.push(name); return 'The paper says this.' }
    const out = await readQuestionLinks('compare these', { readLinks, readPdf })
    expect(asked).to.deep.equal(['compare these'])
    expect(pdfs).to.deep.equal(['paper.pdf'])
    expect(out).to.deep.equal({
      pages: [
        { url: 'https://example.com/a', title: 'A', text: 'Peers talk directly.' },
        { url: 'https://example.com/paper.pdf', title: 'paper.pdf', text: 'The paper says this.' }
      ],
      unread: [{ url: 'https://example.com/gone', why: 'not-found', status: 404 }]
    })
  })

  it('says why a PDF could not be read', async function () {
    const readLinks = async () => [1, 2, 3].map((n) => ({ url: `https://example.com/${n}.pdf`, ok: true, kind: 'pdf', title: `${n}.pdf`, bytes: new Uint8Array([n]) }))
    const kinds = { 1: 'locked', 2: 'no-text-scan', 3: 'unreadable' }
    const readPdf = async (bytes) => { throw Object.assign(new Error('x'), { kind: kinds[bytes[0]] }) }
    const out = await readQuestionLinks('x', { readLinks, readPdf })
    expect(out.pages).to.deep.equal([])
    expect(out.unread.map((u) => u.why)).to.deep.equal(['pdf-locked', 'pdf-scan', 'pdf'])
  })

  it('answers itself when no link could be read, in plain words, and notes the ones that failed', function () {
    expect(unreadAnswer([{ url: 'https://en.wikipedia.org/wiki/Nope', why: 'not-found', status: 404 }])).to.equal("I couldn't read en.wikipedia.org/wiki/Nope: the page was not found (404).")
    expect(unreadAnswer([{ url: 'http://192.168.1.1/admin', why: 'blocked' }])).to.match(/^I couldn't read 192\.168\.1\.1\/admin: AI Chat opens only public web pages/)
    expect(unreadAnswer([{ url: 'hyper://abc/', why: 'scheme' }, { url: 'https://example.com/x', why: 'timeout' }])).to.equal("I couldn't read these links:\n\n- hyper://abc: AI Chat reads http and https links. Open this one in a tab\n- example.com/x: the site took too long to answer")
    expect(whyText('too-big')).to.equal('it is too big to read')
    expect(whyText('pdf-locked')).to.equal('the PDF is locked with a password')
    expect(NEEDS_WEB).to.match(/globe/)
    const note = linksNote([{ url: 'https://example.com/gone', why: 'not-found', status: 404 }])
    expect(webNote(note)).to.equal('Could not read example.com/gone: the page was not found (404).')
    expect(linksNote([])).to.equal(null)
    expect(webNote('links:not json')).to.equal('')
  })

  it('reads the links before answering, and sends their pages with the question, not as a search', function () {
    const source = readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(source).to.contain('readQuestionLinks(question, { readLinks: window._llmBridge.readLinks, readPdf: pdfText })')
    expect(source).to.contain('args.pages = linked.pages;')
    expect(source).to.contain('openChatStream(args, webAsk || !!linked)')
    const preload = readFileSync(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
    expect(preload).to.match(/readLinks: \(text\) => ipcRenderer\.invoke\('llm-read-links'/)
  })
})
