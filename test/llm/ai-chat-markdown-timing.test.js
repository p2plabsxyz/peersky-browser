import { expect } from 'chai'
import { highlight, parseBlocks, parseInline, parseTex, renderMarkdown, splitThink } from '../../src/pages/p2p/ai-chat/markdown.js'

// An answer can carry text a web page shaped (a search result can try to steer
// the model), so a crafted answer must not freeze the tab: every one of these
// renders well under a second at 1 MB, and its time grows with its length.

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

// Each crafted answer at n characters, so it can be timed at two sizes.
const HOSTILE = {
  'a code span that starts with a space and does not end with one': (n) => '` ' + fill('a', n) + '`',
  'backtick runs of falling length': (n) => {
    let s = ''
    for (let k = Math.ceil(1450 * Math.sqrt(n / MB)); k > 0 && s.length < n; k--) s += '`'.repeat(k) + 'a'
    return s
  },
  'unclosed code spans': (n) => fill('` a', n),
  'unclosed brackets': (n) => fill('[', n),
  'links that never close': (n) => fill('[a](x', n),
  'links that close at the very end': (n) => fill('[a](x', n) + ')',
  'emphasis that never closes': (n) => fill('*a ', n),
  'strong that never closes': (n) => fill('**a ', n),
  'underscores that never close': (n) => fill('_a _', n),
  'emphasis around unclosed code': (n) => fill('*a `', n),
  'unclosed math in brackets': (n) => fill('\\(a', n),
  'unclosed display math': (n) => fill('\\[a', n),
  'runs of dollars': (n) => fill('$$a', n),
  'a bare address with punctuation after it': (n) => 'https://example.com/' + fill('.,', n),
  'a bare address with closing brackets': (n) => 'https://example.com/' + fill(')', n),
  'autolinks that never close': (n) => fill('<http:a', n),
  'a heading of spaces': (n) => '# a' + fill(' ', n) + 'a',
  'a heading of hashes': (n) => '# ' + fill('a #', n) + 'x',
  'a fence with a long info string': (n) => '```' + fill('a ', n) + 'x',
  'a table rule that fails at the end': (n) => 'a|b\n' + fill('|-', n) + 'x',
  'quotes inside quotes': (n) => fill('>', n),
  'lists inside lists': (n) => Array.from({ length: Math.round(1400 * Math.sqrt(n / MB)) }, (_, i) => ' '.repeat(i * 2) + '- x').join('\n'),
  'braces inside braces in math': (n) => '$$' + fill('{', n) + '$$',
  'fractions inside fractions': (n) => '$$' + fill('\\frac{a}{', n) + '$$',
  'roots with no closing bracket': (n) => '$$' + fill('\\sqrt[', n) + '$$',
  'thinking that never ends': (n) => '<think>' + fill('a', n),
  'many list items': (n) => fill('- a\n', n),
  'many table rows': (n) => 'a|b\n-|-\n' + fill('x|y\n', n),
  'HTML comments that never close': (n) => code('html', fill('<!--', CODE * n / MB)),
  'block comments that never close': (n) => code('js', fill('/*', CODE * n / MB)),
  'escaped quotes in a string': (n) => code('js', '"' + fill('\\"', CODE * n / MB) + '\\'),
  'template strings with a backslash': (n) => code('js', fill('`\\', CODE * n / MB)),
  'a long word in HTML': (n) => code('html', fill('a', CODE * n / MB)),
  'open strings in HTML': (n) => code('html', fill('"a', CODE * n / MB)),
  'Python triple quotes': (n) => code('py', fill('"""a', CODE * n / MB)),
  'digits before a letter': (n) => code('js', fill('1', CODE * n / MB) + 'a')
}

const render = (text) => {
  const start = performance.now()
  splitThink(text)
  const fragment = renderMarkdown(text, doc)
  return { ms: performance.now() - start, fragment }
}
const fastest = (text) => Math.min(render(text).ms, render(text).ms)

describe('AI Chat: markdown on crafted answers', function () {
  this.timeout(20000)
  for (const [what, make] of Object.entries(HOSTILE)) {
    it(`renders ${what} well under a second`, function () {
      const text = make(MB)
      const { ms, fragment } = render(text)
      expect(fragment.childNodes.length).to.be.at.least(1)
      if (ms < 800) return
      // A slower computer than this one (a busy CI Mac took 1.9 s for the
      // many list items) passes when the time grows with the answer, not
      // faster: four times the text takes about four times as long, where
      // work that grows with the square of it takes sixteen.
      const quarter = fastest(make(MB / 4))
      const whole = Math.min(ms, fastest(text))
      expect(whole, `${Math.round(whole)} ms, ${Math.round(quarter)} ms for a quarter of it`).to.be.below(8 * quarter)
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
