// Text before it is spoken: what to leave out of an AI answer (code, links,
// markdown marks), where the sentences end, numbers as words, and English
// words as Kokoro's phonemes.

import { withoutThinking } from '@p2plabs/peer-llm/think'

// A sentence ends at . ! ? or an ellipsis before a space, and at the full
// stops of Chinese and Japanese, Hindi and Marathi (danda) and Arabic and Urdu.
const END = /([.!?…]+["'”’)\]]*)(?=\s)|([。！？।॥؟۔]+)|\n{1,}/g
// Short words that end with a dot but do not end the sentence.
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no', 'fig', 'approx', 'inc', 'ltd', 'co'])
// Room for a sentence: longer ones are cut at a comma, or at a space.
export const MAX_SENTENCE = 240
// The first piece is kept short so the first sound comes soon.
export const FIRST_SENTENCE = 120

const EMOJI = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\u{FE0F}|\u{200D}/gu

// An AI answer as it should be read out: no reasoning, no code blocks, no
// addresses, no markdown marks. A model's thinking is never said, whichever
// way it came: between its tags, still open, or before a closing tag that
// nothing opened (DeepSeek R1, whose prompt opens the block).
export function cleanForSpeech (text) {
  return withoutThinking(String(text || ''))
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?|hyper|ipfs|ipns|peersky|file):\/\/\S+/gi, '')
    // A web answer's [n] marks, and what is left of "(Source: [2], [3])".
    .replace(/\[\d{1,3}\]/g, '')
    .replace(/\(\s*(?:sources?|see)?\s*:?[\s,;]*\)/gi, '')
    .replace(/<[^>\n]{1,200}>/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*\d{1,3}[.)]\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~\n]+?)(?<=\S)\1/g, '$2')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(EMOJI, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// PeerSky's own names as the voice should say them. Said as written, the
// voice read "PeerSky" as "Pearski" and "PeerChat" as "Pure Chat", and P2PMD
// lost its P ("2PMD"), as speech to text heard the voice; P2PMD as letters
// still lost one now and then, and spelled out as words it did not. Only
// what is spoken changes: the answer on the page keeps the names as written.
const NAMES = [
  [/\b(peer)(sky|chat|pad|tunes)\b/gi, '$1 $2'],
  [/\bp2pmd\b/gi, 'pee two pee em dee']
]

export function sayNames (text) {
  let out = String(text || '')
  for (const [re, said] of NAMES) out = out.replace(re, said)
  return out
}

function cutLong (sentence, max) {
  const out = []
  let rest = sentence
  while (rest.length > max) {
    const window = rest.slice(0, max)
    let at = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf('، '), window.lastIndexOf('、'), window.lastIndexOf('，'))
    if (at < max / 3) at = window.lastIndexOf(' ')
    if (at < max / 3) at = max - 1
    out.push(rest.slice(0, at + 1).trim())
    rest = rest.slice(at + 1).trim()
  }
  if (rest) out.push(rest)
  return out
}

// The text in pieces to speak one after another, each a sentence or part of
// a long one. The first is short, so speech starts while the rest is made.
export function splitSentences (text, { max = MAX_SENTENCE, first = FIRST_SENTENCE } = {}) {
  const source = String(text || '')
  const pieces = []
  let start = 0
  let match
  END.lastIndex = 0
  while ((match = END.exec(source)) !== null) {
    const end = match.index + match[0].length
    const piece = source.slice(start, end)
    const word = /([\p{L}.]+)\.$/u.exec(piece.trim())?.[1]?.toLowerCase()
    // "Dr. Smith", "e.g. this", "3.5": not the end of a sentence.
    if (match[1] && match[1] === '.' && word && (ABBREVIATIONS.has(word) || word.length === 1)) continue
    pieces.push(piece)
    start = end
  }
  pieces.push(source.slice(start))
  const out = []
  for (const raw of pieces) {
    const piece = raw.replace(/\s+/g, ' ').trim()
    if (!piece || !/[\p{L}\p{N}]/u.test(piece)) {
      // Lone punctuation joins the sentence before it.
      if (piece && out.length) out[out.length - 1] += piece
      continue
    }
    out.push(...cutLong(piece, out.length === 0 ? first : max))
  }
  return out
}

// ---------------------------------------------------------------- numbers

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const SCALES = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]
const ORDINAL = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' }

function below1000 (n) {
  const words = []
  if (n >= 100) {
    words.push(ONES[Math.floor(n / 100)], 'hundred')
    n %= 100
  }
  if (n >= 20) {
    words.push(TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''))
  } else if (n > 0 || words.length === 0) {
    words.push(ONES[n])
  }
  return words.join(' ')
}

export function numberToWords (n) {
  if (!Number.isFinite(n)) return ''
  if (n < 0) return 'minus ' + numberToWords(-n)
  n = Math.floor(n)
  if (n >= 1e15) return String(n).split('').map((d) => ONES[d]).join(' ')
  if (n < 1000) return below1000(n)
  const words = []
  for (const [size, name] of SCALES) {
    if (n >= size) {
      words.push(below1000(Math.floor(n / size)), name)
      n %= size
    }
  }
  if (n > 0) words.push(below1000(n))
  return words.join(' ')
}

export function ordinalWords (n) {
  const words = numberToWords(n)
  return words.replace(/([a-z]+)$/, (last) => {
    if (ORDINAL[last]) return ORDINAL[last]
    if (last.endsWith('y')) return last.slice(0, -1) + 'ieth'
    return last + 'th'
  })
}

// A year as people say it: 1999 nineteen ninety-nine, 2007 two thousand seven.
function yearWords (n) {
  if (n % 1000 < 10 && n < 2010) return numberToWords(n)
  const high = Math.floor(n / 100)
  const low = n % 100
  return numberToWords(high) + ' ' + (low === 0 ? 'hundred' : low < 10 ? 'oh ' + ONES[low] : numberToWords(low))
}

function decimalWords (int, frac) {
  return numberToWords(Number(int)) + (frac ? ' point ' + frac.split('').map((d) => ONES[d]).join(' ') : '')
}

const CURRENCY = { $: ['dollar', 'dollars', 'cent', 'cents'], '€': ['euro', 'euros', 'cent', 'cents'], '£': ['pound', 'pounds', 'penny', 'pence'], '₹': ['rupee', 'rupees', 'paisa', 'paise'] }

// Numbers, money, percentages, ordinals and times in English words, for a
// voice that would skip digits.
export function expandEnglishNumbers (text) {
  return String(text || '')
    .replace(/([$€£₹])\s?(\d[\d,]*)(?:\.(\d{1,2}))?\b/g, (_, sign, int, cents) => {
      const [one, many, cent, centsWord] = CURRENCY[sign]
      const whole = Number(int.replace(/,/g, ''))
      let out = `${numberToWords(whole)} ${whole === 1 ? one : many}`
      const c = cents ? Number(cents.padEnd(2, '0')) : 0
      if (c) out += ` and ${numberToWords(c)} ${c === 1 ? cent : centsWord}`
      return out
    })
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => `${numberToWords(Number(h))} ${m === '00' ? "o'clock" : Number(m) < 10 ? 'oh ' + ONES[Number(m)] : numberToWords(Number(m))}`)
    .replace(/\b(\d[\d,]*)(st|nd|rd|th)\b/gi, (_, n) => ordinalWords(Number(n.replace(/,/g, ''))))
    .replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (_, n) => `${expandEnglishNumbers(n)} percent`)
    .replace(/\b(1[1-9]\d\d|20\d\d)\b(?![.,]\d)/g, (_, y) => yearWords(Number(y)))
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\b/g, (m) => {
      const [int, frac] = m.replace(/,/g, '').split('.')
      return decimalWords(int, frac)
    })
}

// ---------------------------------------------------------------- Kokoro

// Letter names, for words spelled out, in misaki's symbols (A, I, O are the
// diphthongs in day, my, go).
const LETTERS = Object.fromEntries(('a ˈA,b bˈi,c sˈi,d dˈi,e ˈi,f ˈɛf,g ʤˈi,h ˈAʧ,i ˈI,j ʤˈA,k kˈA,l ˈɛl,m ˈɛm,' +
  'n ˈɛn,o ˈO,p pˈi,q kjˈu,r ˈɑɹ,s ˈɛs,t tˈi,u jˈu,v vˈi,w dˈʌbəljˌu,x ˈɛks,y wˈI,z zˈi').split(',').map((pair) => pair.split(' ')))
const KOKORO_PUNCTUATION = /^[;:,.!?\u2014…"()“”]$/
const VOICELESS = /[ptkfθ]$/
const SIBILANT = /(s|z|ʃ|ʒ|ʧ|ʤ)$/

function plural (p) {
  if (SIBILANT.test(p)) return p + 'ᵻz'
  return p + (VOICELESS.test(p) ? 's' : 'z')
}
function past (p) {
  if (/[td]$/.test(p)) return p + 'ᵻd'
  return p + (/[pkfθsʃʧ]$/.test(p) ? 't' : 'd')
}

// Parses sherpa-onnx's Kokoro lexicon: one word a line, then its phonemes
// separated by spaces.
export function parseLexicon (text) {
  const lexicon = new Map()
  for (const line of String(text).split('\n')) {
    const at = line.indexOf(' ')
    if (at <= 0) continue
    const word = line.slice(0, at)
    if (!lexicon.has(word)) lexicon.set(word, line.slice(at + 1).replace(/ /g, ''))
  }
  return lexicon
}

// English text as Kokoro phonemes, from the lexicon. The lexicon lacks many
// plurals and new words, which sherpa-onnx would skip; they are made from
// the word's stem, or from two words in the lexicon, or spelled out.
export function makeKokoroPhonemizer (lexicon) {
  const get = (w) => lexicon.get(w)
  function stemmed (w) {
    let m
    if ((m = /^(.+)'s$/.exec(w)) && get(m[1])) return plural(get(m[1]))
    if ((m = /^(.+)s'$/.exec(w)) && get(m[1])) return plural(get(m[1]))
    if ((m = /^(.+)ies$/.exec(w)) && get(m[1] + 'y')) return plural(get(m[1] + 'y'))
    if ((m = /^(.+?)e?s$/.exec(w))) {
      if (get(w.slice(0, -1))) return plural(get(w.slice(0, -1)))
      if (get(m[1])) return plural(get(m[1]))
    }
    if ((m = /^(.+)ied$/.exec(w)) && get(m[1] + 'y')) return past(get(m[1] + 'y'))
    if ((m = /^(.+?)(e?)d$/.exec(w))) {
      if (get(w.slice(0, -1))) return past(get(w.slice(0, -1)))
      if (get(m[1])) return past(get(m[1]))
      if (/(.)\1$/.test(m[1]) && get(m[1].slice(0, -1))) return past(get(m[1].slice(0, -1)))
    }
    if ((m = /^(.+)ing$/.exec(w))) {
      const base = m[1]
      const p = get(base) || get(base + 'e') || (/(.)\1$/.test(base) && get(base.slice(0, -1)))
      if (p) return p + 'ɪŋ'
    }
    if ((m = /^(.+)ly$/.exec(w)) && get(m[1])) return get(m[1]) + 'li'
    if ((m = /^(.+)ness$/.exec(w)) && get(m[1])) return get(m[1]) + 'nəs'
    if ((m = /^(.+)ers?$/.exec(w)) && (get(m[1]) || get(m[1] + 'e'))) return (get(m[1]) || get(m[1] + 'e')) + (w.endsWith('s') ? 'ɚz' : 'ɚ')
    return null
  }
  function compound (w) {
    for (let i = w.length - 3; i >= 3; i--) {
      const a = get(w.slice(0, i)) || stemmedShort(w.slice(0, i))
      const b = get(w.slice(i)) || stemmedShort(w.slice(i))
      if (a && b) return a + b.replace(/ˈ/g, 'ˌ')
    }
    return null
  }
  function stemmedShort (w) {
    return w.length >= 3 ? stemmed(w) : null
  }
  function spell (w) {
    return w.split('').map((c) => LETTERS[c] || '').filter(Boolean).join(' ')
  }
  function word (raw) {
    const w = raw.toLowerCase().replace(/’/g, "'")
    // Short words in capitals are said letter by letter (AI, URLs, PDF),
    // longer ones too unless the lexicon has them (NASA).
    const caps = /^[A-Z]{2,5}(s?)$/.exec(raw)
    if (caps && raw !== 'OK') {
      const letters = w.slice(0, w.length - caps[1].length)
      if (letters.length <= 3 || !get(letters)) return spell(letters) + (caps[1] ? 'z' : '')
    }
    return get(w) || stemmed(w) || (w.includes('-') ? w.split('-').map(word).join(' ') : null) || compound(w) || spell(w.replace(/[^a-z]/g, ''))
  }
  return function phonemize (sentence) {
    const tokens = String(sentence).match(/[A-Za-z]+(?:['’-][A-Za-z]+)*|\S/g) || []
    let out = ''
    for (const t of tokens) {
      if (KOKORO_PUNCTUATION.test(t)) {
        out = out.trimEnd() + t + ' '
        continue
      }
      if (!/[A-Za-z]/.test(t)) continue
      const p = word(t)
      if (p) out += p + ' '
    }
    return out.trim()
  }
}
