// Web search for AI Chat: the network side. The model and the steps are in
// the SDK (@p2plabs/ai-mesh/web); this file fetches what they ask for.
//
// Pages go through the browser's own network, so a VPN or proxy the person
// set up covers them too, but without cookies: a page is read as a stranger
// would see it, never as the person's signed-in account. Only public web
// pages are opened (no local network, no other ports), every redirect is
// checked before it is followed, and a page is read up to a size limit.

import { app, net, session as electronSession } from 'electron'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isPublicHttpUrl, isPublicAddress, webSearch } from '@p2plabs/ai-mesh/web'

export const MAX_PAGE_BYTES = 1536 * 1024
export const MAX_REDIRECTS = 3

const ACCEPT = 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1'

export class SearchFetchError extends Error {
  constructor (message, code) {
    super(message)
    this.name = 'SearchFetchError'
    this.code = code
  }
}

// Whether a host name resolves only to public addresses. A name that also
// resolves to this device or the local network is refused.
export async function resolvesPublic (hostname, { lookup = dnsLookup } = {}) {
  const host = String(hostname).replace(/^\[|\]$/g, '')
  if (isIP(host)) return isPublicAddress(host)
  let addresses
  try {
    addresses = await lookup(host, { all: true, verbatim: true })
  } catch {
    return false
  }
  return Array.isArray(addresses) && addresses.length > 0 && addresses.every((a) => isPublicAddress(a.address))
}

// A public web page this device may open: the address and what it resolves to.
// Whether the session sends a page only through a proxy, as a VPN extension
// sets it: the proxy looks the name up, in its own network, so a lookup
// here would only tell this computer's DNS which sites the AI reads. A
// proxy list that may fall back to a direct connection does not count.
export async function onlyThroughProxy (session, url) {
  let rule
  try {
    rule = await session?.resolveProxy?.(url)
  } catch {
    return false
  }
  if (typeof rule !== 'string' || !rule.trim()) return false
  const entries = rule.split(';').map((e) => e.trim()).filter(Boolean)
  return entries.length > 0 && entries.every((e) => !/^DIRECT$/i.test(e))
}

// A public web page this device may open: the address, and what the name
// resolves to unless only a proxy connects to it. Local addresses and names
// are refused either way, by the address alone.
async function allowed (url, lookup, session) {
  if (!isPublicHttpUrl(url)) return false
  if (await onlyThroughProxy(session, url)) return true
  return resolvesPublic(new URL(url).hostname, { lookup })
}

function header (headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : (typeof value === 'string' ? value : '')
}

function charsetOf (type) {
  const match = /charset\s*=\s*"?([\w.:-]{1,40})/i.exec(type || '')
  return match ? match[1].toLowerCase() : 'utf-8'
}

function decode (chunks, size, type) {
  const bytes = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength }
  try {
    return new TextDecoder(charsetOf(type)).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

// The language pages are asked for: PeerSky's own, as a browser would.
function appLocale () {
  try {
    const locale = app?.getLocale?.()
    return typeof locale === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale) ? locale : 'en-US'
  } catch {
    return 'en-US'
  }
}

function stopped (signal) {
  return signal?.reason instanceof Error ? signal.reason : new SearchFetchError('Stopped', 'ERR_ABORTED')
}

// fetchText for the SDK's webSearch: resolves with { status, url, type, text }.
// getSession is the browser's session, whose proxy (a VPN extension's) pages
// go through too. logIn logs the browser's own requests in to that proxy,
// as for the updater and torrent files: a page that met the proxy's login
// (407) is asked again once after it. request and lookup are for tests.
export function makeSearchFetch ({
  request = (options) => net.request(options),
  getSession = () => electronSession.defaultSession,
  logIn = null,
  lookup = dnsLookup,
  locale = appLocale(),
  maxBytes = MAX_PAGE_BYTES
} = {}) {
  const once = makeOneFetch({ request, getSession, lookup, locale, maxBytes })
  return async function fetchText (url, options = {}) {
    const res = await once(url, options)
    if (res.status === 407 && typeof logIn === 'function' && !options.signal?.aborted && await logIn()) return once(url, options)
    return res
  }
}

function makeOneFetch ({ request, getSession, lookup, locale, maxBytes }) {
  return async function fetchOnce (url, { method = 'GET', headers = {}, body, signal } = {}) {
    const first = String(url)
    const session = getSession()
    if (!(await allowed(first, lookup, session))) throw new SearchFetchError('Not a public web page', 'ERR_NOT_PUBLIC')
    if (signal?.aborted) throw stopped(signal)
    return new Promise((resolve, reject) => {
      let current = first
      let hops = 0
      let settled = false
      const chunks = []
      let size = 0
      const req = request({
        method,
        url: first,
        session,
        useSessionCookies: false,
        credentials: 'omit',
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        cache: 'no-store'
      })
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        signal?.removeEventListener?.('abort', onabort)
        fn(value)
      }
      const fail = (err) => {
        finish(reject, err)
        try { req.abort() } catch {}
      }
      const onabort = () => fail(stopped(signal))
      signal?.addEventListener?.('abort', onabort, { once: true })

      req.setHeader('Accept', ACCEPT)
      req.setHeader('Accept-Language', `${locale},en;q=0.8`)
      for (const [name, value] of Object.entries(headers || {})) req.setHeader(name, String(value))

      req.on('redirect', (statusCode, _method, redirectUrl) => {
        hops++
        if (hops > MAX_REDIRECTS) return fail(new SearchFetchError('Too many redirects', 'ERR_TOO_MANY_REDIRECTS'))
        let next
        try {
          next = new URL(redirectUrl, current).href
        } catch {
          return fail(new SearchFetchError('Bad redirect', 'ERR_NOT_PUBLIC'))
        }
        allowed(next, lookup, session).then((ok) => {
          if (settled) return
          if (!ok) return fail(new SearchFetchError('Not a public web page', 'ERR_NOT_PUBLIC'))
          current = next
          try { req.followRedirect() } catch (err) { fail(err) }
        }, fail)
      })
      // A proxy that asks for a login gets none here: the request ends with
      // 407, and fetchText logs the browser in and asks again.
      req.on('login', (authInfo, callback) => callback())
      req.on('response', (res) => {
        const type = header(res.headers, 'content-type')
        // Only text is read: anything else ends here, unread.
        if (!/^(text\/|application\/xhtml\+xml)/i.test(type)) {
          finish(resolve, { status: res.statusCode, url: current, type, text: '' })
          try { req.abort() } catch {}
          return
        }
        res.on('data', (chunk) => {
          if (settled) return
          const room = maxBytes - size
          chunks.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk)
          size += Math.min(chunk.byteLength, room)
          if (size >= maxBytes) {
            finish(resolve, { status: res.statusCode, url: current, type, text: decode(chunks, size, type) })
            try { req.abort() } catch {}
          }
        })
        res.on('end', () => finish(resolve, { status: res.statusCode, url: current, type, text: decode(chunks, size, type) }))
        res.on('error', fail)
        res.on('aborted', () => fail(new SearchFetchError('The page stopped sending', 'ERR_ABORTED')))
      })
      req.on('error', fail)
      req.on('abort', () => finish(reject, stopped(signal)))
      if (body !== undefined) req.write(body)
      req.end()
    })
  }
}

// What AI Chat may hear about a step: the step, the queries, and each
// source's number, title and address. Nothing else from a page.
function shownStep (step) {
  const out = { step: String(step?.step || '') }
  if (Array.isArray(step?.queries)) out.queries = step.queries.map((q) => String(q).slice(0, 200)).slice(0, 5)
  if (Array.isArray(step?.sources)) out.sources = step.sources.slice(0, 12).map((s) => ({ n: s.n, title: String(s.title || '').slice(0, 300), url: String(s.url || '') }))
  if (typeof step?.query === 'string') out.query = step.query.slice(0, 200)
  if (Number.isFinite(step?.count)) out.count = step.count
  return out
}

// A web search, then the answer, as one stream for AI Chat: first
// { search: { step, ... } } values while it searches, then { search: { step:
// 'done', searched, queries, sources, reason } }, then the answer's deltas
// from answer(messages). chatOnce(messages, opts) gives a whole reply's text.
export async function * searchAndAnswer ({ messages, chatOnce, answer, fetchText, signal, date, maxChars }) {
  const queue = []
  let wake = null
  let done = false
  let result = null
  let failure = null
  const poke = () => {
    const w = wake
    wake = null
    w?.()
  }
  const room = Number.isFinite(maxChars) && maxChars > 0 ? { maxChars: Math.floor(maxChars) } : {}
  const run = webSearch({ messages, chat: chatOnce, fetchText, signal, date, ...room, onStep: (step) => { queue.push({ search: shownStep(step) }); poke() } })
    .then((r) => { result = r }, (err) => { failure = err })
    .finally(() => { done = true; poke() })
  for (;;) {
    if (queue.length) {
      yield queue.shift()
      continue
    }
    if (done) break
    await new Promise((resolve) => { wake = resolve })
  }
  await run
  if (failure) throw failure
  yield { search: { ...shownStep({ step: 'done', queries: result.queries, sources: result.sources }), searched: result.searched, reason: result.reason || null } }
  yield * answer(result.messages)
}

// The characters of web pages a chat has room for: what the model's context
// leaves after the chat (guessed at a token per three characters, and a
// thousand tokens a picture) and its answer, at three characters a token.
// Never more than the search's own limit, never less than enough for the
// snippets.
export const MAX_SOURCE_CHARS = 8000
export const MIN_SOURCE_CHARS = 1500

export function sourceRoom (messages, { contextTokens = 8192, answerTokens = 2048 } = {}) {
  let chars = 0
  let pictures = 0
  for (const m of Array.isArray(messages) ? messages : []) {
    if (typeof m?.content === 'string') chars += m.content.length
    else if (Array.isArray(m?.content)) {
      for (const part of m.content) {
        if (part?.type === 'text' && typeof part.text === 'string') chars += part.text.length
        else if (part?.type === 'image_url') pictures++
      }
    }
  }
  // Room for the rules and the template's own tokens.
  const used = Math.ceil(chars / 3) + pictures * 1000 + answerTokens + 512
  const left = (contextTokens - used) * 3
  return Math.max(MIN_SOURCE_CHARS, Math.min(MAX_SOURCE_CHARS, left))
}
