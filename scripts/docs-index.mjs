// Long docs start with an index of their sections, so a reader can go
// straight to one. `node scripts/docs-index.mjs` writes or updates the index
// of every long doc in docs/ and the repository's root, and
// `node scripts/docs-index.mjs --check` lists the docs whose index is missing
// or out of date. The tests run the check.
//
// The index is a "Contents" section just before the doc's first section:
// its ## and ### headings, linked the way GitHub links them.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A doc this long, with this many ## sections, gets an index.
export const LONG_DOC_LINES = 200
export const MIN_SECTIONS = 4
export const INDEX_HEADING = 'Contents'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/

// The doc's headings, in order, outside code blocks: { line, level, text }.
export function headings (markdown) {
  const list = []
  let fence = null
  const lines = markdown.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const marker = lines[i].match(FENCE)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1]
      continue
    }
    const heading = lines[i].match(HEADING)
    if (heading && heading[2]) list.push({ line: i, level: heading[1].length, text: heading[2] })
  }
  return list
}

// Odd parts are inline code.
const parts = (text) => text.split(/(`+[^`]*`+)/)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

// A heading as GitHub shows it: no markup, links as their text.
export function plainText (text) {
  return parts(text).map((part, i) => i % 2
    ? part.replace(/^`+ ?|(?: ?`+)$/g, '')
    : part
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '')
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name) => ENTITIES[name])
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/(^|[^\p{L}\p{N}])[*_~]+|[*_~]+(?=[^\p{L}\p{N}]|$)/gu, '$1')
      .replace(/\*+/g, '')
      .replace(/\\([!-/:-@[-`{-~])/g, '$1')
  ).join('').trim()
}

// GitHub's anchor for a heading's text: lower case, only letters, marks,
// digits, _, - and spaces kept, each space a -.
export function slug (text) {
  return plainText(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-')
}

// Anchors for a list of headings, in order: a repeated one gets -1, -2.
export function anchors (list) {
  const seen = new Map()
  return list.map(({ text }) => {
    const base = slug(text)
    let anchor = base
    while (seen.has(anchor)) {
      seen.set(base, seen.get(base) + 1)
      anchor = `${base}-${seen.get(base)}`
    }
    seen.set(anchor, 0)
    return anchor
  })
}

const isIndex = (h) => h.level === 2 && plainText(h.text) === INDEX_HEADING

// A heading as link text: links as their text, code as it is, brackets escaped.
function linkText (text) {
  return parts(text).map((part, i) => i % 2
    ? part
    : part.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/([[\]])/g, '\\$1')
  ).join('').replace(/\s+/g, ' ').trim()
}

// Where the doc's index goes and what it says. The index lists the ## and ###
// headings below it, and its own heading takes its place among the anchors.
function plan (markdown) {
  const all = headings(markdown)
  const index = all.find(isIndex)
  const at = index ?? all.find((h) => h.level === 2)
  if (!at) return null
  const order = index ? all : [...all.slice(0, all.indexOf(at)), { level: 2, text: INDEX_HEADING }, ...all.slice(all.indexOf(at))]
  const ids = anchors(order)
  const list = order
    .map((h, i) => ({ ...h, id: ids[i] }))
    .filter((h) => (h.level === 2 || h.level === 3) && !isIndex(h) && h.line > (index?.line ?? -1))
    .map((h) => `${h.level === 3 ? '  ' : ''}- [${linkText(h.text)}](#${h.id})`)
  return { index, at, all, list }
}

// The doc's lines and ## sections, its index left out.
function size (markdown) {
  const all = headings(markdown)
  const index = all.find(isIndex)
  let lines = markdown.replace(/\n+$/, '').split('\n').length
  if (index) {
    const next = all.find((h) => h.line > index.line)
    lines -= (next ? next.line : lines) - index.line
  }
  return { lines, sections: all.filter((h) => h.level === 2 && !isIndex(h)).length }
}

// Whether a doc is long enough to need an index.
export function needsIndex (markdown) {
  const { lines, sections } = size(markdown.replace(/\r\n/g, '\n'))
  return lines >= LONG_DOC_LINES && sections >= MIN_SECTIONS
}

export function hasIndex (markdown) {
  return headings(markdown.replace(/\r\n/g, '\n')).some(isIndex)
}

// The doc with its index written or brought up to date. A doc that has no
// index and does not need one comes back as it was. Line endings are kept.
export function withIndex (markdown) {
  const crlf = markdown.includes('\r\n')
  const text = markdown.replace(/\r\n/g, '\n')
  if (!hasIndex(text) && !needsIndex(text)) return markdown
  const p = plan(text)
  if (!p) return markdown
  const lines = text.split('\n')
  const block = [`## ${INDEX_HEADING}`, '', ...p.list, '']
  let out
  if (p.index) {
    const next = p.all.find((h) => h.line > p.index.line)
    const end = next ? next.line : lines.length
    out = [...lines.slice(0, p.index.line), ...block, ...lines.slice(end)]
  } else {
    out = [...lines.slice(0, p.at.line), ...block, ...lines.slice(p.at.line)]
  }
  const result = out.join('\n')
  return crlf ? result.replace(/\n/g, '\r\n') : result
}

// The Markdown files an index can go in: the root's and everything in docs/.
export function docFiles (root = ROOT) {
  const files = readdirSync(root).filter((name) => name.endsWith('.md'))
  const walk = (dir) => readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) return walk(rel)
    return entry.name.endsWith('.md') ? [rel] : []
  })
  return [...files, ...walk('docs')].sort()
}

// Docs whose index is missing or out of date.
export function staleDocs (root = ROOT) {
  return docFiles(root).filter((file) => {
    const text = readFileSync(path.join(root, file), 'utf8')
    return withIndex(text) !== text
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const stale = staleDocs()
  for (const file of stale) {
    if (check) {
      console.error(`${file}: its index is missing or out of date`)
    } else {
      const full = path.join(ROOT, file)
      writeFileSync(full, withIndex(readFileSync(full, 'utf8')))
      console.log(`${file}: index written`)
    }
  }
  if (check && stale.length) {
    console.error('Run node scripts/docs-index.mjs to write them.')
    process.exitCode = 1
  }
}
