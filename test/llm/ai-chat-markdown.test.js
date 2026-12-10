import { expect } from 'chai'
import fs from 'node:fs'
import { highlight, liveMarkdown, parseBlocks, parseInline, parseTex, patchChildren, renderMarkdown, safeHref, splitThink } from '../../src/pages/p2p/ai-chat/markdown.js'
import { PEERSKY_PAGES, peerskyHref } from '../../src/pages/p2p/ai-chat/links.js'

// Just enough of a document to build the nodes and read them back.
class Node {
  constructor (tag, text = null) {
    this.tagName = tag
    this.nodeValue = text
    this.childNodes = []
    this.attributes = {}
    this.style = {}
    this.className = ''
    this.listeners = {}
  }

  appendChild (child) { this.childNodes.push(child); return child }
  insertBefore (child, ref) {
    const at = this.childNodes.indexOf(ref)
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }

  get firstChild () { return this.childNodes[0] || null }
  setAttribute (name, value) { this.attributes[name] = String(value) }
  addEventListener (type, fn) { this.listeners[type] = fn }
  get textContent () { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join('') }
  set textContent (value) { this.childNodes = [new Node('#text', String(value))] }
}

const doc = {
  createElement: (tag) => new Node(tag.toLowerCase()),
  createTextNode: (text) => new Node('#text', text),
  createDocumentFragment: () => new Node('#fragment')
}

function all (node, out = []) {
  out.push(node)
  for (const child of node.childNodes) all(child, out)
  return out
}

function tags (node) {
  return all(node).map((n) => n.tagName).filter((t) => !t.startsWith('#'))
}

describe('AI Chat: markdown in answers', function () {
  describe('blocks', function () {
    it('reads headings, paragraphs, rules, quotes and code', function () {
      const blocks = parseBlocks('# Title\n\nSome text\nnext line\n\n---\n\n> quoted\n> more\n\n```js\nconst a = 1\n```')
      expect(blocks.map((b) => b.type)).to.deep.equal(['heading', 'paragraph', 'rule', 'quote', 'code'])
      expect(blocks[0]).to.include({ level: 1, text: 'Title' })
      expect(blocks[1].text).to.equal('Some text\nnext line')
      expect(blocks[3].children[0].text).to.equal('quoted\nmore')
      expect(blocks[4]).to.include({ lang: 'js', text: 'const a = 1', open: false })
    })

    it('shows a code block still coming in as code', function () {
      const [code] = parseBlocks('```python\ndef f():\n    return 1')
      expect(code).to.include({ type: 'code', lang: 'python', open: true, text: 'def f():\n    return 1' })
    })

    it('reads lists, nested lists, numbered lists and tasks', function () {
      const [list] = parseBlocks('- one\n- two\n  - inner\n- [x] done\n- [ ] todo')
      expect(list).to.include({ type: 'list', ordered: false, loose: false })
      expect(list.items).to.have.length(4)
      expect(list.items[1].children.map((b) => b.type)).to.deep.equal(['paragraph', 'list'])
      expect(list.items[2].task).to.equal(true)
      expect(list.items[3].task).to.equal(false)
      const [ordered] = parseBlocks('3. three\n4. four')
      expect(ordered).to.include({ ordered: true, start: 3 })
    })

    it('nests a list indented less than its parent text, as models write it', function () {
      const [list] = parseBlocks('1. Step one\n  - detail\n2. Step two')
      expect(list.items).to.have.length(2)
      expect(list.items[0].children.map((b) => b.type)).to.deep.equal(['paragraph', 'list'])
    })

    it('reads tables with their alignment, and keeps a pipe inside code', function () {
      const [table] = parseBlocks('| Name | Size |\n|:-----|-----:|\n| `a|b` | 2 |\n| c |')
      expect(table.type).to.equal('table')
      expect(table.align).to.deep.equal(['left', 'right'])
      expect(table.rows).to.deep.equal([['`a|b`', '2'], ['c', '']])
    })

    it('reads display math in both forms', function () {
      expect(parseBlocks('$$\nx^2\n$$')[0]).to.deep.equal({ type: 'math', text: 'x^2' })
      expect(parseBlocks('\\[ a + b \\]')[0]).to.deep.equal({ type: 'math', text: 'a + b' })
    })

    it('keeps a number that starts a sentence as text', function () {
      expect(parseBlocks('It took\n2024. Then more')[0].type).to.equal('paragraph')
    })
  })

  describe('inline', function () {
    it('reads bold, italic, both, strikethrough and code', function () {
      const nodes = parseInline('**bold** and *it* and ***both*** and ~~gone~~ and `x*y`')
      expect(nodes.map((n) => n.type)).to.deep.equal(['strong', 'text', 'em', 'text', 'strong', 'text', 'del', 'text', 'code'])
      expect(nodes[4].children[0].type).to.equal('em')
      expect(nodes[8].text).to.equal('x*y')
    })

    it('leaves stars and underscores that are not emphasis alone', function () {
      expect(parseInline('2 * 3 * 4')).to.deep.equal([{ type: 'text', text: '2 * 3 * 4' }])
      expect(parseInline('snake_case_name')).to.deep.equal([{ type: 'text', text: 'snake_case_name' }])
      expect(parseInline('about ~5 minutes')).to.deep.equal([{ type: 'text', text: 'about ~5 minutes' }])
    })

    it('keeps prices as text and reads math', function () {
      expect(parseInline('from $5 to $10')).to.deep.equal([{ type: 'text', text: 'from $5 to $10' }])
      const math = parseInline('area $\\pi r^2$ here')
      expect(math[1]).to.deep.equal({ type: 'math', text: '\\pi r^2', display: false })
      expect(parseInline('\\(x\\)')[0]).to.include({ type: 'math', text: 'x' })
    })

    it('makes links of web addresses, bare or written as links', function () {
      const nodes = parseInline('see [the docs](https://example.com/a_(b)) or https://example.com/x.')
      const links = nodes.filter((n) => n.type === 'link')
      expect(links.map((l) => l.href)).to.deep.equal(['https://example.com/a_(b)', 'https://example.com/x'])
      expect(nodes[nodes.length - 1]).to.deep.equal({ type: 'text', text: '.' })
    })

    it('never links a script, data or file address, and keeps its text', function () {
      for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', 'peersky://p2p/hyperdrive/files/abc', 'peersky://settings/llm?x=1', 'peersky://nope', '//example.com']) {
        const nodes = parseInline(`[click](${href})`)
        expect(nodes.some((n) => n.type === 'link'), href).to.equal(false)
        expect(nodes.map((n) => n.text).join('')).to.equal('click')
        expect(safeHref(href), href).to.equal(null)
      }
      expect(safeHref('hyper://abc/')).to.equal('hyper://abc/')
      expect(safeHref('https://exa mple.com')).to.equal(null)
    })

    // Voice mode and typed answers point to PeerSky's own pages, which the
    // person opens with a click: only the pages that exist, by their plain
    // address (links.js).
    it('links PeerSky\'s own pages, written as a link, between < > or bare', function () {
      const nodes = parseInline('Open [P2PMD](peersky://p2p/p2pmd/), or type peersky://p2p/peerchat/ or <peersky://settings/llm>.')
      expect(nodes.filter((n) => n.type === 'link').map((l) => [l.href, l.children[0].text])).to.deep.equal([
        ['peersky://p2p/p2pmd/', 'P2PMD'],
        ['peersky://p2p/peerchat/', 'peersky://p2p/peerchat/'],
        ['peersky://settings/llm', 'peersky://settings/llm']
      ])
      expect(safeHref('PEERSKY://Settings/LLM/')).to.equal('peersky://settings/llm')
      expect(safeHref('peersky://settings/')).to.equal('peersky://settings')
      for (const page of PEERSKY_PAGES) expect(peerskyHref(page), page).to.equal(page)
      expect(PEERSKY_PAGES).to.include.members(['peersky://p2p/p2pmd/', 'peersky://p2p/peerchat/', 'peersky://settings/llm', 'peersky://bookmarks', 'peersky://history'])
      // Every one of them is a page PeerSky serves (history is drawn by the protocol handler).
      const handler = fs.readFileSync(new URL('../../src/protocols/peersky-protocol.js', import.meta.url), 'utf8')
      expect(handler).to.include("if (filePath === 'history' || filePath.startsWith('history/')) return handleHistory()")
      const pages = [...fs.readdirSync(new URL('../../src/pages/', import.meta.url)), 'history.html']
      const apps = fs.readdirSync(new URL('../../src/pages/p2p/', import.meta.url))
      for (const page of PEERSKY_PAGES) {
        const [top, sub] = page.slice('peersky://'.length).split('/')
        if (top === 'p2p') expect(!sub || apps.includes(sub), page).to.equal(true)
        else expect(pages.includes(`${top}.html`), page).to.equal(true)
      }
    })

    it('turns an image into a link that loads nothing', function () {
      const [link] = parseInline('![a cat](https://example.com/cat.png)')
      expect(link).to.deep.equal({ type: 'link', href: 'https://example.com/cat.png', image: true, children: [{ type: 'text', text: 'a cat' }] })
    })

    it('keeps HTML as text, except a line break', function () {
      const nodes = parseInline('<img src=x onerror=alert(1)> and <script>x</script><br>end')
      expect(nodes[0]).to.deep.equal({ type: 'text', text: '<img src=x onerror=alert(1)> and <script>x</script>' })
      expect(nodes[1].type).to.equal('br')
      expect(parseInline('a &lt;b&gt; &amp; &#169; &#0; &bogus;')[0].text).to.equal('a <b> & © &#0; &bogus;')
    })

    it('reads a backslash before punctuation as the character', function () {
      expect(parseInline('\\*not italic\\*')).to.deep.equal([{ type: 'text', text: '*not italic*' }])
    })
  })

  describe('math', function () {
    it('turns TeX into symbols, powers, fractions and roots', function () {
      expect(parseTex('\\alpha \\le \\beta')).to.deep.equal([{ type: 'text', text: 'α ≤ β' }])
      const frac = parseTex('\\frac{a+1}{2}')[0]
      expect(frac.type).to.equal('frac')
      expect(frac.num).to.deep.equal([{ type: 'text', text: 'a+1' }])
      expect(parseTex('x^{2}')[1]).to.deep.equal({ type: 'sup', children: [{ type: 'text', text: '2' }] })
      expect(parseTex('\\sqrt{x}')[0]).to.deep.include({ type: 'sqrt', index: null })
      expect(parseTex('\\boxed{42}')[0]).to.deep.equal({ type: 'box', children: [{ type: 'text', text: '42' }] })
      expect(parseTex('\\text{if } x')[0]).to.deep.equal({ type: 'upright', children: [{ type: 'text', text: 'if ' }] })
      expect(parseTex('\\unknowncmd')).to.deep.equal([{ type: 'text', text: '\\unknowncmd' }])
      // A real minus sign, and limits set one above the other.
      expect(parseTex('a-b')).to.deep.equal([{ type: 'text', text: 'a\u2212b' }])
      expect(parseTex('\\sum_{i=1}^{n}')[1]).to.deep.equal({ type: 'subsup', sup: [{ type: 'text', text: 'n' }], sub: [{ type: 'text', text: 'i=1' }] })
    })
  })

  describe('code', function () {
    it('colors keywords, strings, numbers and comments', function () {
      const parts = highlight('const a = "x" // note\nreturn 42', 'js')
      expect(parts.some((p) => p.kind === 'kw' && p.text === 'const')).to.equal(true)
      expect(parts.find((p) => p.kind === 'str').text).to.equal('"x"')
      expect(parts.find((p) => p.kind === 'com').text).to.equal('// note')
      expect(parts.find((p) => p.kind === 'num').text).to.equal('42')
      expect(parts.map((p) => p.text).join('')).to.equal('const a = "x" // note\nreturn 42')
    })

    it('leaves a language it does not know plain', function () {
      expect(highlight('anything <b>', 'brainfun')).to.deep.equal([{ kind: '', text: 'anything <b>' }])
    })
  })

  describe('nodes', function () {
    it('builds elements from text only, with safe links in a new tab', function () {
      const html = '<img src=x onerror=alert(1)>'
      const fragment = renderMarkdown(`## Hi\n\n${html} [ok](https://example.com) [bad](javascript:alert(1)) ![pic](https://example.com/p.png)\n\n| a |\n|---|\n| ${html} |`, doc)
      const nodes = all(fragment)
      expect(tags(fragment)).to.not.include('img')
      expect(tags(fragment)).to.not.include('script')
      const links = nodes.filter((n) => n.tagName === 'a')
      expect(links.map((a) => a.href)).to.deep.equal(['https://example.com', 'https://example.com/p.png'])
      for (const a of links) expect(a).to.include({ target: '_blank', rel: 'noopener noreferrer' })
      expect(nodes.filter((n) => n.nodeValue && n.nodeValue.includes('<img')).length).to.equal(2)
    })

    it('gives a code block a Copy button that copies the code as written', function () {
      const copied = []
      const fragment = renderMarkdown('```js\nlet x = 1 // hi\n```', doc, { onCopy: (text) => copied.push(text) })
      const button = all(fragment).find((n) => n.tagName === 'button')
      expect(button.textContent).to.equal('Copy')
      button.listeners.click()
      expect(copied).to.deep.equal(['let x = 1 // hi'])
      expect(button.textContent).to.equal('Copied')
      const code = all(fragment).find((n) => n.tagName === 'code')
      expect(code.className).to.equal('language-js')
      expect(code.textContent).to.equal('let x = 1 // hi')
    })

    it('marks tasks, and numbers a list from where it starts', function () {
      const fragment = renderMarkdown('5. five\n6. six\n\n- [x] done', doc)
      const ol = all(fragment).find((n) => n.tagName === 'ol')
      expect(ol.attributes.start).to.equal('5')
      expect(all(fragment).find((n) => n.className === 'md-check done').textContent).to.equal('☑')
    })
  })

  describe('reasoning sent inside the answer', function () {
    it('splits <think> from the answer, also while it is still thinking', function () {
      expect(splitThink('<think>hmm</think>\n\nHello')).to.deep.equal({ thought: 'hmm', answer: 'Hello' })
      expect(splitThink('  <think>still going')).to.deep.equal({ thought: 'still going', answer: '' })
      expect(splitThink('No thinking here <think>x</think>')).to.deep.equal({ thought: '', answer: 'No thinking here <think>x</think>' })
    })

    // DeepSeek R1 and its distills think in a block their prompt opened, so
    // the thinking has no opening tag. It showed as the answer.
    it('splits thinking that has no opening tag from the answer after its closing tag', function () {
      const thought = 'Alright, the user just sent "hola," which is Spanish for "hello."\nThat should do it.'
      const answer = 'Hello! How can I assist you?'
      expect(splitThink(`${thought}\n</think>\n\n${answer}`)).to.deep.equal({ thought, answer })
      expect(splitThink(`\n\n${thought}\n</think>${answer}`)).to.deep.equal({ thought, answer })
      // The block closed at once, then the model thought on and closed again.
      expect(splitThink(`\n</think>\n\n${thought}\n</think>\n\n${answer}`)).to.deep.equal({ thought, answer })
      expect(splitThink(`<think>one</think>two\n</think>${answer}`)).to.deep.equal({ thought: 'one\ntwo', answer })
      // A closing tag left over at the start.
      expect(splitThink(`</think>\n\n${answer}`)).to.deep.equal({ thought: '', answer })
    })

    it('keeps what was written as the answer until an answer follows the closing tag', function () {
      // As it streams: the words, then the tag, then the first of the answer.
      expect(splitThink('Alright, the user')).to.deep.equal({ thought: '', answer: 'Alright, the user' })
      expect(splitThink('Alright, the user said hola.\n</think>')).to.deep.equal({ thought: '', answer: 'Alright, the user said hola.\n' })
      expect(splitThink('Alright, the user said hola.\n</think>\n\n')).to.deep.equal({ thought: '', answer: 'Alright, the user said hola.\n' })
      expect(splitThink('Alright, the user said hola.\n</think>\n\nH')).to.deep.equal({ thought: 'Alright, the user said hola.', answer: 'H' })
    })

    it('leaves a tag in code, or one the answer only names, in the answer', function () {
      for (const text of [
        'Close the block with `</think>` and go on.',
        'The model writes:\n\n```\n<think>\nplan\n</think>\nanswer\n```\n\nand that is all.',
        '~~~\nstray </think> here\n~~~\ndone',
        'Use ``</think>`` in a span.',
        'DeepSeek R1 thinks between <think> and </think> tags.',
        'Its thinking ends with </think> and the answer follows.',
        'Here:\n```js\nconst tag = "</think>"'
      ]) expect(splitThink(text), text).to.deep.equal({ thought: '', answer: text })
      // Thinking with a stray backtick in it still ends at its tag.
      expect(splitThink('The user typed `hola.\nI greet them.\n</think>\n\nHello!')).to.deep.equal({ thought: 'The user typed `hola.\nI greet them.', answer: 'Hello!' })
    })
  })
})

describe('AI Chat markdown: while an answer streams', function () {
  it('draws bold, code and strikethrough that have not closed yet as formatted', function () {
    expect(liveMarkdown('Here is **bol')).to.equal('Here is **bol**')
    expect(parseInline(liveMarkdown('Here is **bol'))[1]).to.deep.include({ type: 'strong' })
    expect(liveMarkdown('**bold*')).to.equal('**bold**')
    expect(liveMarkdown('run `npm i')).to.equal('run `npm i`')
    expect(liveMarkdown('x ~~old')).to.equal('x ~~old~~')
    // At the start of a line too, as on the phone (markdown.mjs).
    expect(liveMarkdown('~~gone')).to.equal('~~gone~~')
    expect(liveMarkdown('`npm i')).to.equal('`npm i`')
    expect(liveMarkdown('**a** and *b')).to.equal('**a** and *b*')
    expect(liveMarkdown('_it')).to.equal('_it_')
  })

  it('leaves out a marker with nothing after it yet, and a half-typed line', function () {
    expect(liveMarkdown('say **')).to.equal('say ')
    expect(liveMarkdown('x `')).to.equal('x ')
    expect(liveMarkdown('Hello\n-')).to.equal('Hello\n')
    expect(liveMarkdown('Para\n\n#')).to.equal('Para')
    expect(liveMarkdown('Text\n``')).to.equal('Text\n')
  })

  it('shows a link\'s text until it is whole, and a citation only once it is', function () {
    expect(liveMarkdown('a [text](https://exa')).to.equal('a text')
    expect(liveMarkdown('a [tex')).to.equal('a tex')
    expect(liveMarkdown('see [1')).to.equal('see ')
    expect(liveMarkdown('see [1, 2')).to.equal('see ')
    expect(liveMarkdown('![alt](http://x')).to.equal('alt')
    expect(liveMarkdown('done [1]')).to.equal('done [1]')
    // Nothing of a link reaches the page as markup.
    const doc = { createElement: (t) => new Node(t), createTextNode: (x) => new Node('#text', x), createDocumentFragment: () => new Node('#fragment') }
    for (const text of ['see [this](javascript:al', 'see [this](javascript:alert)']) {
      const frag = renderMarkdown(liveMarkdown(text), doc)
      const tags = []
      const walk = (n) => { tags.push(n.tagName); n.childNodes.forEach(walk) }
      walk(frag)
      expect(tags, text).to.not.include('a')
      expect(frag.textContent, text).to.equal('see this')
    }
  })

  it('changes nothing that is finished or is not markup: arithmetic, names, lists, code', function () {
    for (const text of ['**bold**', '2 * 3 = 6', 'snake_case_name', '* item\n* it', '```js\nconst a = `x', 'a\n\n**b** c', '']) {
      expect(liveMarkdown(text), text).to.equal(text)
    }
  })

  it('costs little on a crafted answer', function () {
    const start = Date.now()
    liveMarkdown('*a '.repeat(100000))
    liveMarkdown('['.repeat(200000))
    liveMarkdown('`'.repeat(100000))
    liveMarkdown('**'.repeat(100000) + 'x')
    expect(Date.now() - start).to.be.below(500)
  })
})

describe('AI Chat: an answer drawn again as it streams', function () {
  // A page's nodes can be told apart and taken out; the page counts how many
  // it was given, as a browser lays out what is new.
  class PageNode extends Node {
    removeChild (child) { this.childNodes.splice(this.childNodes.indexOf(child), 1); return child }
    isEqualNode (other) {
      return !!other && this.tagName === other.tagName && this.nodeValue === other.nodeValue && this.className === other.className &&
        JSON.stringify(this.attributes) === JSON.stringify(other.attributes) && this.childNodes.length === other.childNodes.length &&
        this.childNodes.every((c, i) => c.isEqualNode(other.childNodes[i]))
    }
  }
  const page = { createElement: (tag) => new PageNode(tag.toLowerCase()), createTextNode: (text) => new PageNode('#text', text), createDocumentFragment: () => new PageNode('#fragment') }
  const draw = (bubble, text) => patchChildren(bubble, renderMarkdown(liveMarkdown(text), page))

  it('keeps the blocks that did not change and puts in only the end', function () {
    const bubble = page.createElement('div')
    const answer = '# Title\n\nFirst paragraph.\n\n- one\n- two\n\n```js\nconst a = 1\n```\n\nLast words'
    expect(draw(bubble, answer)).to.equal(0)
    const before = [...bubble.childNodes]
    expect(before.map((n) => n.tagName)).to.deep.equal(['h1', 'p', 'ul', 'div', 'p'])
    // More of the last paragraph came: the four blocks above are the very
    // same nodes, so the page lays out one paragraph, not the answer.
    expect(draw(bubble, answer + ' and more')).to.equal(4)
    expect(bubble.childNodes.slice(0, 4)).to.deep.equal(before.slice(0, 4))
    bubble.childNodes.slice(0, 4).forEach((n, i) => expect(n).to.equal(before[i]))
    expect(bubble.childNodes[4]).to.not.equal(before[4])
    expect(bubble.textContent).to.include('Last words and more')
    // A new block after it keeps all five.
    const five = [...bubble.childNodes]
    expect(draw(bubble, answer + ' and more\n\n## Next')).to.equal(5)
    bubble.childNodes.slice(0, 5).forEach((n, i) => expect(n).to.equal(five[i]))
    expect(bubble.childNodes.map((n) => n.tagName)).to.deep.equal(['h1', 'p', 'ul', 'div', 'p', 'h2'])
  })

  it('shows exactly what a whole new drawing would, whatever changed', function () {
    const texts = ['One', 'One\n\nTwo', 'Changed\n\nTwo', 'Changed', '', '- a\n- b', '- a\n- b\n- c\n\nEnd', 'Plain']
    const bubble = page.createElement('div')
    bubble.appendChild(page.createTextNode('Thinking'))
    for (const text of texts) {
      draw(bubble, text)
      const whole = renderMarkdown(liveMarkdown(text), page)
      expect(bubble.childNodes.length, text).to.equal(whole.childNodes.length)
      bubble.childNodes.forEach((n, i) => expect(n.isEqualNode(whole.childNodes[i]), text).to.equal(true))
    }
  })

  it('is how AI Chat draws an answer: over 100 frames of a long one, the page is given a few nodes a frame', function () {
    const source = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(source).to.include('patchChildren(bubble, drawn);')
    expect(source).to.not.match(/bubble\.replaceChildren\(renderMarkdown/)
    const bubble = page.createElement('div')
    let given = 0
    const append = bubble.appendChild.bind(bubble)
    bubble.appendChild = (child) => { given++; return append(child) }
    let answer = ''
    for (let frame = 0; frame < 100; frame++) {
      answer += `Paragraph ${frame} of the answer, with **bold** words.\n\n`
      draw(bubble, answer)
    }
    expect(bubble.childNodes.length).to.equal(100)
    // Drawn whole each frame it would be 5,050.
    expect(given).to.be.below(250)
  })
})
