import { expect } from 'chai'
import fs from 'node:fs'
import {
  MAP_FAILED, VPN_LINE, WEB_KEY, citationParts, cleanMap, cleanSources, hostOf, hueOf, isIconUrl, linkCitations, mapRecord, mapView, noteReason, saveWeb,
  filesNote, searchStep, showIcons, sourceHosts, sourcesList, splitSources, stepText, webNote, webOn, webTitle, withSources
} from '../../src/pages/p2p/ai-chat/web.js'
import { SERVICES, servicesAsked, trustLine } from '../../src/pages/p2p/ai-chat/start.js'
import { mapsHref } from '../../src/pages/p2p/ai-chat/links.js'
import { parseInline } from '../../src/pages/p2p/ai-chat/markdown.js'

// A small document: elements and text nodes, enough to walk and rebuild.
class Node {
  constructor (doc, tag, text = null) {
    this.ownerDocument = doc
    this.tagName = tag
    this.nodeType = tag === '#text' ? 3 : 1
    this.nodeValue = text
    this.childNodes = []
    this.attributes = {}
    this.className = ''
    this.parentNode = null
    this.styles = {}
    this.style = { setProperty: (k, v) => { this.styles[k] = v } }
    this.listeners = {}
    const node = this
    this.classList = {
      add: (c) => { if (!node.className.split(' ').includes(c)) node.className = (node.className + ' ' + c).trim() },
      remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' ') },
      contains: (c) => node.className.split(' ').includes(c)
    }
  }

  addEventListener (type, fn) { this.listeners[type] = fn }
  getAttribute (name) { return this.attributes[name] ?? null }
  remove () { this.parentNode?.removeChild(this) }
  set textContent (value) { this.childNodes = String(value) ? [new Node(this.ownerDocument, '#text', String(value))] : [] }

  // '.a', '.a[b]' and a tag name: enough for web.js.
  querySelectorAll (selector) {
    const m = /^(?:\.([\w-]+))?(?:\[([\w-]+)\])?$|^([a-z]+)$/i.exec(selector)
    const out = []
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue
        const ok = m[3]
          ? c.tagName === m[3].toUpperCase()
          : (!m[1] || c.className.split(' ').includes(m[1])) && (!m[2] || m[2] in c.attributes)
        if (ok) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }

  querySelector (selector) { return this.querySelectorAll(selector)[0] || null }

  appendChild (child) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore (child, ref) {
    const at = this.childNodes.indexOf(ref)
    child.parentNode = this
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }

  removeChild (child) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }

  setAttribute (name, value) { this.attributes[name] = String(value) }
  get textContent () { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join('') }
}

function documentFor () {
  const doc = {
    createElement: (tag) => new Node(doc, tag.toUpperCase()),
    createTextNode: (text) => new Node(doc, '#text', text)
  }
  return doc
}

function tree (doc, spec) {
  if (typeof spec === 'string') return doc.createTextNode(spec)
  const [tag, ...children] = spec
  const node = doc.createElement(tag)
  for (const child of children) node.appendChild(tree(doc, child))
  return node
}

const SOURCES = [
  { n: 1, title: 'Lisbon - Wikipedia', url: 'https://en.wikipedia.org/wiki/Lisbon' },
  { n: 2, title: 'Visit Lisbon', url: 'https://www.visitlisboa.com/en' },
  { n: 3, title: 'Weather', url: 'http://weather.example.com/lisbon?days=3' }
]

describe('AI Chat: web search steps', function () {
  it('says each step in plain words: the words it searches for, then the site it reads, and Thinking once it answers', function () {
    let s = searchStep(null, { step: 'queries' })
    expect(stepText(s)).to.equal('Deciding what to search for')
    s = searchStep(s, { step: 'searching', queries: ['lisbon weather', 'lisbon trams\nnight'] })
    expect(stepText(s)).to.equal('Searching the web for “lisbon weather”')
    s = searchStep(s, { step: 'searched', query: 'lisbon weather', count: 6 })
    expect(stepText(s)).to.equal('Searching the web for “lisbon trams night”')
    s = searchStep(s, { step: 'searched', query: 'lisbon trams', count: 5 })
    expect(stepText(s)).to.equal('Searching the web for “lisbon trams night”')
    // Long words are cut at a word.
    expect(stepText(searchStep(null, { step: 'searching', queries: ['the fastest land animal on earth and how fast it runs'] }))).to.equal('Searching the web for “the fastest land animal…”')
    s = searchStep(s, { step: 'reading', sources: SOURCES.concat({ n: 4, title: 'x', url: 'https://example.com/' }) })
    expect(stepText(s)).to.equal(`Reading ${cleanSources(SOURCES)[0].host} and 3 more pages`)
    expect(stepText(searchStep(null, { step: 'reading', sources: SOURCES.slice(0, 2) }))).to.equal(`Reading ${cleanSources(SOURCES)[0].host} and 1 more page`)
    expect(stepText(searchStep(null, { step: 'reading', sources: [SOURCES[0]] }))).to.equal(`Reading ${cleanSources(SOURCES)[0].host}`)
    expect(stepText(searchStep(null, { step: 'reading', sources: [] }))).to.equal('Reading the pages')
    s = searchStep(s, { step: 'answering', sources: SOURCES })
    expect(stepText(s)).to.equal('')
    s = searchStep(s, { step: 'done', searched: true, queries: ['lisbon weather'], sources: SOURCES, reason: null })
    expect(s.done).to.deep.equal({ searched: true, reason: null, sources: cleanSources(SOURCES) })
    expect(stepText(s)).to.equal('')
    // Anything else changes nothing.
    expect(searchStep(s, { step: 'surprise' })).to.deep.equal(s)
  })

  // A picture of a paper and "find the PDF of this": the model sees the
  // picture and searches for its title. Questions with files were never
  // searched, so the paper could not be found.
  it('searches a question with files only as the model decides, having seen them, globe on or off', async function () {
    const { readFile } = await import('node:fs/promises')
    const src = await readFile(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    // A follow-up that sends earlier pictures again counts as one.
    expect(src).to.match(/const fresh\s*=\s*hasFreshFiles\(\) \|\| sendsPicturesAgain\(chat\);/)
    // Not as an ordinary search, nor an ordinary strict one.
    expect(src).to.match(/const search\s*=\s*web && searchAvailable\(\) && !fresh && !askFirst && !spoken && !folder;/)
    expect(src).to.match(/const auto\s*=\s*!search && searchAvailable\(\) && !fresh && !askFirst && !folder;/)
    // As a search with files, which the AI mesh's webSearch runs strictly.
    expect(src).to.include('const fileSearch = fresh && searchAvailable() && !askFirst && !spoken && !folder;')
    expect(src).to.match(/if \(fileSearch && webAsk\) \{\s*args\.strict = true;\s*args\.files = true;\s*\}/)
    // No longer said to stay off.
    expect(src).to.not.include("setWebNote(me.msgEl, 'files')")
    // The words it searched are named above the answer.
    expect(src).to.include('setWebNote(msgEl, fileSearch && searching.done.searched ? filesNote(searching.queries) : noteReason(searching.done) || (turnedOn ? \'auto\' : null));')
  })

  it('names the words a question with files was searched for, and nothing more', function () {
    const reason = filesNote(['The entropic brain pdf', 'entropic brain Carhart-Harris', 'third', 'a fourth'])
    expect(webNote(reason)).to.equal('Searched the web for words from your files: “The entropic brain pdf”, “entropic brain Carhart-Harris”, “third”. The files themselves stayed on this computer.')
    expect(webNote(filesNote([]))).to.equal('Searched the web for words from your files. The files themselves stayed on this computer.')
    // A saved reason that does not read is still the note, with no words.
    expect(webNote('files:not json')).to.equal('Searched the web for words from your files. The files themselves stayed on this computer.')
    // Words are plain text, cut short.
    expect(webNote(filesNote(['<b>x</b>\u202e'.repeat(1) + 'a'.repeat(300)]))).to.not.include('\u202e')
  })

  it('notes a search that could not help, and only then', function () {
    expect(webNote('blocked')).to.equal('Could not search the web, so this answer is from the model alone.')
    expect(webNote('offline')).to.equal('Could not search the web, so this answer is from the model alone.')
    expect(webNote('no-results')).to.match(/found nothing, so this answer is from the model alone\.$/)
    expect(webNote(null)).to.equal('')
    expect(webNote('<b>made up</b>')).to.equal('')
    // Saved with answers from before a question with files could be searched.
    expect(webNote('files')).to.equal('Web search stays off for questions with files, so nothing from them leaves this computer.')
    const done = (d) => searchStep(null, { step: 'done', ...d }).done
    expect(noteReason(done({ searched: true, sources: [], reason: 'offline' }))).to.equal('offline')
    // It did not search: a greeting needs no web, and no note.
    expect(noteReason(done({ searched: false, sources: [], reason: null }))).to.equal(null)
    expect(noteReason(done({ searched: true, sources: SOURCES, reason: null }))).to.equal(null)
    expect(done({ searched: true, sources: [], reason: 'whatever' }).reason).to.equal(null)
  })

  it('says an answer from the model alone may be out of date when the globe was off for a question for facts', function () {
    const done = (d) => searchStep(null, { step: 'done', ...d }).done
    expect(noteReason(done({ searched: false, sources: [], reason: null, stale: true }))).to.equal('stale')
    expect(webNote('stale')).to.equal('This answer is from the model alone, so it may be out of date. Turn on the globe to search the web for questions like this.')
    // Only when it did not search, and only when the end says so.
    expect(noteReason(done({ searched: true, sources: SOURCES, reason: null, stale: true }))).to.equal(null)
    expect(noteReason(done({ searched: false, sources: [], reason: null, stale: 'yes' }))).to.equal(null)
  })
})

describe('AI Chat: sources', function () {
  it('keeps only web addresses, numbered once, at most twelve, with plain titles', function () {
    const list = cleanSources([
      { n: 2, title: 'Two', url: 'https://example.com/2' },
      { n: 1, title: '  One\n\u0000title  ', url: 'https://www.example.org/1' },
      { n: 1, title: 'Again', url: 'https://example.com/again' },
      { n: 3, title: 'Script', url: 'javascript:alert(1)' },
      { n: 4, title: 'Data', url: 'data:text/html,hi' },
      { n: 5, title: 'Login', url: 'https://user:pass@example.com/' },
      { n: 6, title: 'File', url: 'file:///etc/passwd' },
      { n: 0, title: 'Zero', url: 'https://example.com/0' },
      { n: 100, title: 'Big', url: 'https://example.com/100' },
      { n: 7, title: '', url: 'https://example.net/seven' },
      { n: 8, title: 'Not an address', url: 'not a url' },
      null
    ])
    expect(list).to.deep.equal([
      { n: 1, title: 'One title', url: 'https://www.example.org/1', host: 'example.org' },
      { n: 2, title: 'Two', url: 'https://example.com/2', host: 'example.com' },
      { n: 7, title: 'example.net', url: 'https://example.net/seven', host: 'example.net' }
    ])
    const many = Array.from({ length: 20 }, (_, i) => ({ n: i + 1, title: `S${i}`, url: `https://example.com/${i}` }))
    expect(cleanSources(many)).to.have.length(12)
    expect(cleanSources([{ n: 1, title: 'x'.repeat(1000), url: 'https://example.com/' }])[0].title).to.have.length(200)
    expect(hostOf('https://www.example.com/a')).to.equal('example.com')
    expect(hostOf('nope')).to.equal('')
  })

  it('saves an answer with its sources after it, and reads them back', function () {
    const sources = [
      { n: 1, title: 'Brackets [and] a \\ backslash', url: 'https://example.com/a_(b)?q=1 2' },
      { n: 2, title: 'Plain', url: 'https://example.org/' }
    ]
    const saved = withSources('The answer [1][2].\n\n', sources)
    expect(saved).to.equal('The answer [1][2].\n\nSources:\n' +
      '1. [Brackets \\[and\\] a \\\\ backslash](https://example.com/a_%28b%29?q=1%202)\n' +
      '2. [Plain](https://example.org/)')
    const back = splitSources(saved)
    expect(back.answer).to.equal('The answer [1][2].')
    expect(back.sources.map((s) => s.title)).to.deep.equal(['Brackets [and] a \\ backslash', 'Plain'])
    expect(back.sources[0].url).to.equal('https://example.com/a_%28b%29?q=1%202')
    // An answer with no sources is saved as it is.
    expect(withSources('Hi', [])).to.equal('Hi')
    expect(splitSources('Hi')).to.deep.equal({ answer: 'Hi', sources: [] })
  })

  it('leaves a list it cannot read wholly as part of the answer', function () {
    const odd = 'Text\n\nSources:\n1. [A](https://example.com/)\nsee above'
    expect(splitSources(odd)).to.deep.equal({ answer: odd, sources: [] })
    const script = 'Text\n\nSources:\n1. [A](javascript:alert(1))'
    expect(splitSources(script)).to.deep.equal({ answer: script, sources: [] })
    // Only the last list counts: one the model wrote itself stays in the answer.
    const twice = 'Text\n\nSources:\n1. [Mine](https://example.com/m)\n\nSources:\n1. [Found](https://example.org/f)'
    expect(splitSources(twice).answer).to.equal('Text\n\nSources:\n1. [Mine](https://example.com/m)')
    expect(splitSources(twice).sources[0].title).to.equal('Found')
  })

  it('never shows a Sources list the model wrote itself as pages PeerSky read', function () {
    // An answer steered by a page or a file, or made up, that ends the way
    // PeerSky saves a web answer: no search ran, so it has no sources.
    const forged = 'Log in again to go on.\n\nSources:\n1. [Your bank](https://bank.example.net/login)\n2. [Help](https://example.org/help)'
    for (const answer of [forged, forged + '\n', forged + '  \n\n']) {
      const saved = withSources(answer, [])
      expect(splitSources(saved).sources, JSON.stringify(answer)).to.deep.equal([])
      // Its words are all still there, as a list in the answer.
      expect(splitSources(saved).answer).to.include('1. [Your bank](https://bank.example.net/login)')
      expect(saved.replace('Sources:\n\n', 'Sources:\n')).to.equal(forged)
      // Saved, opened again and saved again, it stays the model's.
      expect(withSources(saved, [])).to.equal(saved)
    }
    // While it comes in, piece by piece, no piece reads as sources either.
    for (let i = 1; i <= forged.length; i++) expect(splitSources(withSources(forged.slice(0, i), [])).sources, String(i)).to.deep.equal([])
    // With pages PeerSky did read, only those are the sources.
    const real = [{ n: 1, title: 'Found', url: 'https://example.org/f' }]
    const both = splitSources(withSources(forged, real))
    expect(both.sources.map((s) => s.url)).to.deep.equal(['https://example.org/f'])
    expect(both.answer).to.include('[Your bank](https://bank.example.net/login)')
    // An answer with no list of its own is saved as before.
    expect(withSources('The answer [1].', real)).to.equal('The answer [1].\n\nSources:\n1. [Found](https://example.org/f)')
    expect(withSources('Sources:\nnone', [])).to.equal('Sources:\nnone')
  })

  it('finds citations, one or several in brackets, only for sources there are', function () {
    const has = (n) => n >= 1 && n <= 3
    expect(citationParts('Lisbon [1] is hilly [2, 3]. See [9] and a[0].', has)).to.deep.equal([
      { text: 'Lisbon ' }, { n: 1 }, { text: ' is hilly ' }, { n: 2 }, { n: 3 }, { text: '. See [9] and a[0].' }
    ])
    expect(citationParts('[1][2]', has)).to.deep.equal([{ n: 1 }, { n: 2 }])
    expect(citationParts('[1, 9]', has)).to.deep.equal([{ text: '[1, 9]' }])
    expect(citationParts('no brackets', has)).to.deep.equal([{ text: 'no brackets' }])
    // A long run of blanks inside brackets costs one pass.
    const start = performance.now()
    citationParts('[1' + ' '.repeat(500000) + ',', has)
    expect(performance.now() - start).to.be.below(200)
  })

  it('links citations in text, never in code or links, as nodes only', function () {
    const doc = documentFor()
    const root = tree(doc, ['DIV',
      ['P', 'Trams run late [1]. Rain is likely [2, 3].'],
      ['P', ['CODE', 'arr[1]'], ' and ', ['A', 'link [1]'], ' then [4] and [1]'],
      ['PRE', ['CODE', 'x = [2]']]
    ])
    expect(linkCitations(root, SOURCES, doc)).to.equal(4)
    const links = []
    const walk = (n) => { if (n.tagName === 'A' && n.className === 'cite') links.push(n); n.childNodes.forEach(walk) }
    walk(root)
    expect(links.map((a) => a.textContent)).to.deep.equal(['1', '2', '3', '1'])
    expect(links[0].attributes).to.deep.include({ href: 'https://en.wikipedia.org/wiki/Lisbon', target: '_blank', rel: 'noopener noreferrer' })
    expect(links[0].attributes['aria-label']).to.equal('Source 1: Lisbon - Wikipedia')
    expect(root.textContent).to.equal('Trams run late 1. Rain is likely 23.arr[1] and link [1] then [4] and 1x = [2]')
    // No sources, or only unsafe ones: nothing changes.
    const plain = tree(doc, ['P', 'Text [1]'])
    expect(linkCitations(plain, [{ n: 1, url: 'javascript:alert(1)' }], doc)).to.equal(0)
    expect(plain.textContent).to.equal('Text [1]')
  })

  it('shows sources as a row of cards with their site, number and title, loading nothing from them', function () {
    const doc = documentFor()
    const box = sourcesList([...SOURCES, { n: 4, title: 'Bad', url: 'javascript:alert(1)' }], doc)
    expect(box.className).to.equal('msg-sources')
    const [head, row] = box.childNodes
    expect(head.textContent).to.equal('3 sources')
    expect(row.attributes).to.deep.include({ role: 'list', 'aria-label': 'Sources' })
    expect(row.childNodes).to.have.length(3)
    const [first] = row.childNodes
    expect(first.tagName).to.equal('A')
    expect(first.attributes).to.deep.include({ href: 'https://en.wikipedia.org/wiki/Lisbon', target: '_blank', rel: 'noopener noreferrer', role: 'listitem', 'aria-label': 'Source 1: Lisbon - Wikipedia, en.wikipedia.org' })
    const [top, title] = first.childNodes
    expect(top.childNodes.map((n) => n.className)).to.deep.equal(['source-badge', 'source-host', 'source-n'])
    expect(top.textContent).to.equal('Een.wikipedia.org1')
    expect(title.textContent).to.equal('Lisbon - Wikipedia')
    expect(sourcesList(SOURCES.slice(0, 1), doc).childNodes[0].textContent).to.equal('1 source')
    const tags = []
    const walk = (n) => { tags.push(n.tagName); n.childNodes.forEach(walk) }
    walk(box)
    expect(tags).to.not.include('IMG')
  })

  it('gives a site the same badge color every time', function () {
    expect(hueOf('en.wikipedia.org')).to.equal(hueOf('en.wikipedia.org'))
    expect(hueOf('example.com')).to.be.within(0, 359)
    expect(hueOf('')).to.equal(0)
  })
})

describe('AI Chat: the globe', function () {
  it('is on unless turned off, and remembers it on this computer', function () {
    const store = new Map()
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) }
    expect(WEB_KEY).to.equal('peersky:ai-chat:web')
    expect(webOn(storage)).to.equal(true)
    saveWeb(false, storage)
    expect(store.get(WEB_KEY)).to.equal('0')
    expect(webOn(storage)).to.equal(false)
    saveWeb(true, storage)
    expect(webOn(storage)).to.equal(true)
    const broken = { getItem () { throw new Error('denied') }, setItem () { throw new Error('denied') } }
    expect(webOn(broken)).to.equal(true)
    expect(() => saveWeb(false, broken)).to.not.throw()
  })

  it('says where questions go with web search on, and to turn on a VPN', function () {
    const line = trustLine({ web: true })
    expect(VPN_LINE).to.equal('Turn on a VPN so DuckDuckGo and the sites don\'t see your IP address.')
    expect(line).to.equal('Chats stay on your devices. When the web helps, web search sends your question and a few search words to DuckDuckGo and opens the pages it finds. ' + VPN_LINE)
    expect(trustLine({ web: true, incognito: true })).to.match(/^Nothing in this chat is saved, and memory is neither read nor written\. When the web helps, web search sends your question and a few search words/)
    expect(trustLine({ web: true, builtin: false })).to.equal('Answers come from the AI server set in Settings > AI / LLMs. When the web helps, web search sends your question and a few search words to DuckDuckGo and opens the pages it finds. ' + VPN_LINE + ' Chats are kept on this computer.')
    expect(trustLine({ web: true, publicMesh: true })).to.include('other people\'s computers').and.include(VPN_LINE)
    // With it off: no internet needed, but a question that needs the web turns it on.
    expect(trustLine({ web: false })).to.match(/^Chats stay on your devices and are yours\. A model on this computer works with no internet/)
    expect(trustLine({ web: false })).to.include('Only a question that needs the web, like news or weather, turns web search on.')
  })

  it('titles the globe with what it does and the VPN line', function () {
    expect(webTitle(true)).to.equal('Search the web: on\n' + VPN_LINE)
    expect(webTitle(false)).to.equal('Search the web: off\nA question that needs the web, like news or weather, turns it on.\n' + VPN_LINE)
  })

  it('says so above an answer when web search turned itself on for it', function () {
    expect(webNote('auto')).to.equal('Web search is on now, since this needs the web.')
    expect(webNote('blocked')).to.match(/^Could not search the web/)
    expect(webNote(null)).to.equal('')
  })
})

const ICON = 'data:image/png;base64,iVBORw0KGgo='
const MAP = {
  place: 'Eiffel Tower',
  name: 'Tour Eiffel',
  label: 'Tour Eiffel, Paris, France',
  link: 'https://duckduckgo.com/?q=Eiffel%20Tower&iaxm=maps',
  attribution: '© OpenStreetMap contributors',
  width: 400,
  height: 200,
  pin: { left: 200, top: 100 },
  tiles: [{ left: -235, top: -101, src: ICON }, { left: 21, top: -101, src: ICON }]
}

describe('AI Chat: site icons', function () {
  it('puts each site\'s icon in its badge, only a raster data: URL, the letter otherwise', function () {
    const doc = documentFor()
    const box = sourcesList(SOURCES, doc)
    expect(sourceHosts(box)).to.deep.equal(['en.wikipedia.org', 'visitlisboa.com', 'weather.example.com'])
    const icons = {
      'en.wikipedia.org': ICON,
      'visitlisboa.com': 'data:image/svg+xml;base64,PHN2Zz4=',
      'weather.example.com': 'https://weather.example.com/favicon.ico'
    }
    expect(showIcons(box, icons, doc)).to.equal(1)
    const badges = box.querySelectorAll('.source-badge')
    expect(badges[0].childNodes[0].tagName).to.equal('IMG')
    expect(badges[0].childNodes[0].attributes).to.include({ src: ICON, alt: '' })
    expect(badges[0].classList.contains('icon')).to.equal(true)
    expect(badges[1].textContent).to.equal('V')
    expect(badges[2].textContent).to.equal('W')
    // Shown once, however often it is asked.
    expect(showIcons(box, icons, doc)).to.equal(0)
    for (const bad of [null, '', 'data:text/html;base64,PGI+', 'data:image/png;base64,<script>', 'javascript:alert(1)', 'data:image/png;base64,' + 'A'.repeat(60000)]) {
      expect(isIconUrl(bad), String(bad).slice(0, 40)).to.equal(false)
    }
  })
})

describe('AI Chat: maps', function () {
  it('draws a map with its tiles, a pin, the place and OpenStreetMap\'s credit, opening DuckDuckGo Maps', function () {
    const doc = documentFor()
    const box = mapView(MAP, doc)
    expect(box.className).to.equal('msg-map')
    const [view, credit] = box.childNodes
    expect(view.tagName).to.equal('A')
    expect(view.attributes).to.include({ href: MAP.link, target: '_blank', rel: 'noopener noreferrer' })
    expect(credit.attributes).to.include({ href: 'https://www.openstreetmap.org/copyright', target: '_blank' })
    expect(credit.textContent).to.equal('© OpenStreetMap contributors')
    const tiles = box.querySelectorAll('.map-tile')
    expect(tiles.map((t) => [t.attributes.src, t.styles.left, t.styles.top])).to.deep.equal([[ICON, '-235px', '-101px'], [ICON, '21px', '-101px']])
    expect(box.querySelector('.map-pin').styles).to.deep.equal({ left: '200px', top: '100px' })
    expect(box.querySelector('.map-name').textContent).to.equal('Tour Eiffel')
  })

  it('draws nothing from a map that is not as PeerSky makes them', function () {
    const bad = [
      null,
      { ...MAP, link: 'https://evil.example.com/?q=x&iaxm=maps' },
      { ...MAP, link: 'javascript:alert(1)' },
      { ...MAP, tiles: [{ left: 0, top: 0, src: 'https://tile.openstreetmap.org/1/1/1.png' }] },
      { ...MAP, tiles: [{ left: 0, top: 0, src: 'data:image/svg+xml;base64,PHN2Zz4=' }] },
      { ...MAP, tiles: [] },
      { ...MAP, width: 5000 },
      { ...MAP, pin: { left: 9999, top: 0 } }
    ]
    for (const map of bad) expect(mapView(map, documentFor()), JSON.stringify(map).slice(0, 80)).to.equal(null)
    // Only the six first tiles, and names as plain text.
    const many = cleanMap({ ...MAP, name: 'A\u0007B', tiles: Array.from({ length: 9 }, () => ({ left: 0, top: 0, src: ICON })) })
    expect(many.tiles).to.have.length(6)
    expect(many.name).to.equal('A B')
  })

  it('says so when OpenStreetMap could not be reached, with the full map a click away', function () {
    for (const failed of ['place', 'tiles']) {
      const box = mapView({ place: 'Kyoto', name: 'Kyoto', link: 'https://duckduckgo.com/?q=Kyoto&iaxm=maps', failed }, documentFor())
      expect(box.className).to.equal('msg-map map-none')
      expect(box.textContent).to.equal(MAP_FAILED + ' Open Kyoto in DuckDuckGo Maps')
      expect(MAP_FAILED).to.equal('The map could not be loaded from OpenStreetMap.')
      const link = box.querySelector('.map-open')
      expect(link.attributes).to.include({ href: 'https://duckduckgo.com/?q=Kyoto&iaxm=maps', target: '_blank', rel: 'noopener noreferrer' })
    }
    // A link elsewhere, or no name: nothing.
    expect(mapView({ name: 'Kyoto', link: 'https://evil.example.com/?q=Kyoto&iaxm=maps', failed: 'place' }, documentFor())).to.equal(null)
    expect(mapView({ link: 'https://duckduckgo.com/?q=Kyoto&iaxm=maps', failed: 'place' }, documentFor())).to.equal(null)
  })

  it('keeps an answer\'s map with its chat: the place and link in the record, the tiles on this computer', function () {
    expect(mapRecord({ name: 'Tour Eiffel', link: MAP.link, id: 'abc-123', tiles: MAP.tiles })).to.deep.equal({ name: 'Tour Eiffel', link: MAP.link, id: 'abc-123' })
    expect(mapRecord({ name: 'Tour Eiffel', link: MAP.link, id: '../x' })).to.deep.equal({ name: 'Tour Eiffel', link: MAP.link })
    for (const bad of [null, {}, { name: 'X', link: 'https://evil.example.com/' }, { name: '', link: MAP.link }]) expect(mapRecord(bad)).to.equal(null)
    // Its tiles no longer kept: the place and the link to the full map, no word of a failure.
    const gone = mapView({ name: 'Tour Eiffel', link: MAP.link, failed: 'gone' }, documentFor())
    expect(gone.textContent).to.equal('Open Tour Eiffel in DuckDuckGo Maps')
    const src = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(src).to.include("if (await putMedia({ id, kind: 'map' }, bytes, 'application/json').catch(() => false)) rec.id = id;")
    expect(src).to.include('if (m._map) rec.map = m._map;')
    expect(src).to.include('if (extra?.map) showKeptMap(div, extra.map);')
    expect(src).to.include("if (!map || !showMap(msgEl, map)) showMap(msgEl, { ...rec, failed: 'gone' });")
    // Never for an incognito chat.
    expect(src).to.include('if (map.failed || isIncognito(sessionId)) return;')
  })
})

// "It suggested [a big tech maps service].. it should suggest DuckDuckGo
// Maps.. this is a big deal": every answer is told which services to point
// to, and a maps link a model or a page still writes opens DuckDuckGo Maps.
describe('AI Chat: the services an answer points to', function () {
  it('tells every answer, typed, spoken or from the web, to pick private, open services', function () {
    // The example names no place, which a model copied into answers about another.
    expect(SERVICES).to.equal('For maps, places and directions, always point to DuckDuckGo Maps, for example: "Search for it in DuckDuckGo Maps." For search, DuckDuckGo. ' +
      'Never name maps, search, chat or file services from big tech companies, not even as an example. ' +
      "For notes, chat, sharing files or music, point to PeerSky's own apps: P2PMD, PeerChat, Hyperdrive and PeerTunes.")
    const src = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    // In the system prompt of an ask that may get a service, web searches included.
    expect(src).to.include("const services = !made && !facts && servicesAsked(question) ? ' ' + SERVICES : '';")
    expect(src).to.include("const systemWith = (memory) => SYSTEM_PROMPT + services + (spoken ? '\\n\\n' + VOICE_ANSWERS : '') + site + memory")
  })

  // In every prompt, it sent 2 of 18 answers to everyday asks to PeerSky's apps.
  it('goes only with asks whose answer may point to a service', function () {
    for (const q of ['How do I get from Pune to Mumbai?', 'Directions to Central Park', "What's a good app for maps?", 'Find a cafe near me',
      'What app should I use to share files with a friend?', 'Plan a day hike for me.', 'How do I send a big video to my friend?']) {
      expect(servicesAsked(q), q).to.equal(true)
    }
    for (const q of ['Help me pick a birthday gift for a friend.', 'Write a haiku about the first snow of winter.', 'Make a two-week study plan to learn the basics of Python.',
      'What should I cook tonight?', 'Help me write a short, friendly email asking to move a meeting to next week.', 'Explain how public-key encryption works, in simple words.']) {
      expect(servicesAsked(q), q).to.equal(false)
    }
  })

  it('opens DuckDuckGo Maps for the same place from any other maps link, told by its shape', function () {
    const cases = {
      'https://maps.example.com/?q=Central+Park': 'https://duckduckgo.com/?q=Central%20Park&iaxm=maps',
      'https://www.example.com/maps/dir/Pune/Mumbai/@18.5,73.8,9z/data=!3m1': 'https://duckduckgo.com/?q=Pune%20to%20Mumbai&iaxm=maps',
      'https://www.example.com/maps/place/Eiffel+Tower/@48.85,2.29': 'https://duckduckgo.com/?q=Eiffel%20Tower&iaxm=maps',
      'https://maps.example.com/maps?saddr=Pune&daddr=Mumbai': 'https://duckduckgo.com/?q=Pune%20to%20Mumbai&iaxm=maps',
      'https://maps.example.com/': 'https://duckduckgo.com/?q=maps&iaxm=maps'
    }
    for (const [href, ddg] of Object.entries(cases)) expect(mapsHref(href), href).to.equal(ddg)
    for (const href of ['https://duckduckgo.com/?q=Pune&iaxm=maps', 'https://www.openstreetmap.org/search?query=Pune', 'https://example.com/games/maps', 'https://example.com/mapsy', 'peersky://p2p/', 'not a url']) {
      expect(mapsHref(href), href).to.equal(null)
    }
    const links = (text) => parseInline(text).filter((n) => n.type === 'link').map((l) => [l.href, l.children.map((c) => c.text).join('')])
    expect(links('Use [Example Maps](https://maps.example.com/?q=Central+Park).')).to.deep.equal([['https://duckduckgo.com/?q=Central%20Park&iaxm=maps', 'DuckDuckGo Maps']])
    expect(links('See [the route](https://www.example.com/maps/dir/Pune/Mumbai).')).to.deep.equal([['https://duckduckgo.com/?q=Pune%20to%20Mumbai&iaxm=maps', 'the route']])
    expect(links('Or https://maps.example.com/?q=Goa here.')).to.deep.equal([['https://duckduckgo.com/?q=Goa&iaxm=maps', 'https://duckduckgo.com/?q=Goa&iaxm=maps']])
    expect(links('[docs](https://example.com/a)')).to.deep.equal([['https://example.com/a', 'docs']])
  })
})
