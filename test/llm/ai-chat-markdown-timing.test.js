import { expect } from 'chai'
import { highlight, parseBlocks, parseInline, parseTex, renderMarkdown, splitThink } from '../../src/pages/p2p/ai-chat/markdown.js'

// An answer can carry text a web page shaped (a search result can try to steer
// the model), so a crafted answer must not freeze the tab: every one of these
// renders well under a second at 1 MB.

class Node {
  constructor (tag, text = null) {
    this.tagName = tag
    this.nodeValue = text
    this.childNodes = []
    this.attributes = {}
    this.style = {}
    this.className = ''
  }

  appendChild (child) { this.childNodes.push(child); return child }
  insertBefore (child, ref) {
    const at = this.childNodes.indexOf(ref)
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }

  get firstChild () { return this.childNodes[0] || null }
  setAttribute (name, value) { this.attributes[name] = String(value) }
  addEventListener () {}
  get textContent () { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join('') }
  set textContent (value) { this.childNodes = [new Node('#text', String(value))] }
}

const doc = {
  createElement: (tag) => new Node(tag.toLowerCase()),
  createTextNode: (text) => new Node('#text', text),
  createDocumentFragment: () => new Node('#fragment')
}

const MB = 1024 * 1024
// The highlighter colours code up to 200,000 characters; past that it is plain.
const CODE = 190000
const fill = (unit, n = MB) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
const code = (lang, body) => '```' + lang + '\n' + body + '\n```'

const HOSTILE = {
  'a code span that starts with a space and does not end with one': '` ' + fill('a') + '`',
  'backtick runs of falling length': (() => {
    let s = ''
    for (let k = 1450; k > 0 && s.length < MB; k--) s += '`'.repeat(k) + 'a'
    return s
  })(),
  'unclosed code spans': fill('` a'),
  'unclosed brackets': fill('['),
  'links that never close': fill('[a](x'),
  'links that close at the very end': fill('[a](x') + ')',
  'emphasis that never closes': fill('*a '),
  'strong that never closes': fill('**a '),
  'underscores that never close': fill('_a _'),
  'emphasis around unclosed code': fill('*a `'),
  'unclosed math in brackets': fill('\\(a'),
  'unclosed display math': fill('\\[a'),
  'runs of dollars': fill('$$a'),
  'a bare address with punctuation after it': 'https://example.com/' + fill('.,'),
  'a bare address with closing brackets': 'https://example.com/' + fill(')'),
  'autolinks that never close': fill('<http:a'),
  'a heading of spaces': '# a' + fill(' ') + 'a',
  'a heading of hashes': '# ' + fill('a #') + 'x',
  'a fence with a long info string': '```' + fill('a ') + 'x',
  'a table rule that fails at the end': 'a|b\n' + fill('|-') + 'x',
  'quotes inside quotes': fill('>'),
  'lists inside lists': Array.from({ length: 1400 }, (_, i) => ' '.repeat(i * 2) + '- x').join('\n'),
  'braces inside braces in math': '$$' + fill('{') + '$$',
  'fractions inside fractions': '$$' + fill('\\frac{a}{') + '$$',
  'roots with no closing bracket': '$$' + fill('\\sqrt[') + '$$',
  'thinking that never ends': '<think>' + fill('a'),
  'many list items': fill('- a\n'),
  'many table rows': 'a|b\n-|-\n' + fill('x|y\n'),
  'HTML comments that never close': code('html', fill('<!--', CODE)),
  'block comments that never close': code('js', fill('/*', CODE)),
  'escaped quotes in a string': code('js', '"' + fill('\\"', CODE) + '\\'),
  'template strings with a backslash': code('js', fill('`\\', CODE)),
  'a long word in HTML': code('html', fill('a', CODE)),
  'open strings in HTML': code('html', fill('"a', CODE)),
  'Python triple quotes': code('py', fill('"""a', CODE)),
  'digits before a letter': code('js', fill('1', CODE) + 'a')
}

describe('AI Chat: markdown on crafted answers', function () {
  this.timeout(20000)
  for (const [what, text] of Object.entries(HOSTILE)) {
    it(`renders ${what} well under a second`, function () {
      const start = performance.now()
      splitThink(text)
      const fragment = renderMarkdown(text, doc)
      const ms = performance.now() - start
      expect(fragment.childNodes.length).to.be.at.least(1)
      expect(ms, `${Math.round(ms)} ms`).to.be.below(800)
    })
  }

  it('still reads headings and fences written by hand', function () {
    expect(parseBlocks('# Title #')[0]).to.deep.include({ type: 'heading', level: 1, text: 'Title' })
    expect(parseBlocks('## Title# ')[0]).to.deep.include({ type: 'heading', level: 2, text: 'Title#' })
    expect(parseBlocks('# #')[0]).to.deep.include({ type: 'heading', level: 1, text: '' })
    expect(parseBlocks('#hashtag')[0].type).to.equal('paragraph')
    expect(parseBlocks('####### seven')[0].type).to.equal('paragraph')
    expect(parseBlocks('~~~ py extra\nx\n~~~')[0]).to.include({ type: 'code', lang: 'py', text: 'x' })
    expect(parseBlocks('``` a`b\nx')[0].type).to.equal('paragraph')
  })

  it('closes a code span with a run of the same length only', function () {
    expect(parseInline('``a`b`` c')).to.deep.equal([{ type: 'code', text: 'a`b' }, { type: 'text', text: ' c' }])
    expect(parseInline('`a``b` c')).to.deep.equal([{ type: 'code', text: 'a``b' }, { type: 'text', text: ' c' }])
    expect(parseInline('` a `')).to.deep.equal([{ type: 'code', text: 'a' }])
    expect(parseInline('`  `')).to.deep.equal([{ type: 'code', text: '  ' }])
  })

  it('ends a bare address before punctuation and brackets it did not open', function () {
    const href = (text) => parseInline(text).find((n) => n.type === 'link')?.href
    expect(href('see https://example.com/a.')).to.equal('https://example.com/a')
    expect(href('(https://example.com/a_(b))')).to.equal('https://example.com/a_(b)')
    expect(href('[https://example.com/x]')).to.equal('https://example.com/x')
    expect(href('https://example.com/?q=1!?')).to.equal('https://example.com/?q=1')
  })

  it('reads deep nesting as text instead of failing', function () {
    const quotes = parseBlocks('>'.repeat(5000) + ' deep')
    expect(JSON.stringify(quotes)).to.include('deep')
    const inline = parseInline('*'.repeat(1).concat('[a'.repeat(30), 'x', '](b)'.repeat(30)))
    expect(inline.length).to.be.at.least(1)
    expect(parseTex('{'.repeat(10000) + 'x' + '}'.repeat(10000)).map((n) => n.text).join('')).to.include('x')
  })

  it('colours a comment or string that never closes to the end, in one go', function () {
    expect(highlight('a /* open', 'js')).to.deep.equal([{ kind: '', text: 'a ' }, { kind: 'com', text: '/* open' }])
    expect(highlight('<a> <!-- open', 'html').at(-1)).to.deep.equal({ kind: 'com', text: '<!-- open' })
    expect(highlight('x = "open\ny', 'js').find((p) => p.kind === 'str')).to.deep.equal({ kind: 'str', text: '"open' })
    expect(highlight('<a href="x">', 'html').map((p) => p.kind)).to.deep.equal(['tag', '', 'attr', '', 'str', 'tag'])
  })
})
