// Web search for AI Chat: the network side. The model and the steps are in
// the SDK (@p2plabs/peer-llm/web); this file fetches what they ask for.
//
// Pages go through the browser's own network, so a VPN or proxy the person
// set up covers them too, but without cookies: a page is read as a stranger
// would see it, never as the person's signed-in account. Only public web
// pages are opened (no local network, no other ports), every redirect is
// checked before it is followed, and a page is read up to a size limit.

import { app, net, session as electronSession } from 'electron'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import {
  isPublicHttpUrl, isPublicAddress, webSearch, askedForPlace, placeFits, nominatimRequest, parseNominatim, mapTiles, duckDuckGoMapsUrl, mapsSearch,
  oneAtATime, inTurns, TILES_AT_ONCE, faviconUrl, imageDataUrl, OSM_ATTRIBUTION, OSM_COPYRIGHT_URL, MAX_ICON_BYTES, linksIn, readLink, withPages, MAX_LINKS
} from '@p2plabs/peer-llm/web'
import { needsMoreThanPages, questionOf, withLinkedPages, withPageTitles, withSourceStyle } from './web-answer.js'

export const MAX_PAGE_BYTES = 1536 * 1024
export const MAX_REDIRECTS = 3
// A file read whole, a PDF a link points to: at most this much.
export const MAX_WHOLE_BYTES = 10 * 1024 * 1024

const ACCEPT = 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1'
// What is read as text: web pages, and JSON when a caller asks for it.
const TEXT_TYPES = /^(text\/|application\/xhtml\+xml)/i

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

// The proxies a session may send a page through, by host, from its proxy
// rule ("PROXY 127.0.0.1:7890; DIRECT" gives ['127.0.0.1']).
export function proxyHosts (rule) {
  const hosts = []
  for (const entry of String(rule || '').split(';')) {
    const match = /^\s*(?:PROXY|HTTPS?|SOCKS[45]?|QUIC)\s+(\[[0-9a-f:.]+\]|[^\s:]+)(?::\d{1,5})?\s*$/i.exec(entry)
    if (match) hosts.push(match[1].replace(/^\[|\]$/g, '').toLowerCase())
  }
  return hosts
}

// A public web page this device may open, and how the session reaches it:
// null when it may not be opened; { proxied: true } when only a proxy
// connects to it; else { proxied: false, proxies } after the name resolved
// to public addresses only, with the proxies the session may try first.
// Local addresses and names are refused either way, by the address alone.
async function routeFor (url, lookup, session) {
  if (!isPublicHttpUrl(url)) return null
  if (await onlyThroughProxy(session, url)) return { proxied: true, proxies: [] }
  if (!(await resolvesPublic(new URL(url).hostname, { lookup }))) return null
  let rule = ''
  try { rule = await session?.resolveProxy?.(url) } catch {}
  return { proxied: false, proxies: proxyHosts(rule) }
}

/**
 * Whether a read's answer came from where it may. The name was looked up
 * before the page was asked for, and the browser looks it up again as it
 * connects, so a server can give the check a public address and the
 * connection this computer's or the local network's. address is where the
 * answer really came from, as the browser says it (src/llm/read-address.js):
 * a public address, the browser's own cache (nothing was connected to), or
 * one of the proxies the session may send this page through. A redirect
 * of a request that was never sent (sent: false) is the browser's own, with
 * no connection, as for http to a site it knows to be https only: where it
 * leads is checked like any address. Anything else, and an answer the
 * browser said nothing about, is refused.
 * @param {{ ip: string, fromCache: boolean, sent?: boolean } | null} address
 * @param {{ proxies: string[] }} route
 * @param {{ redirect?: boolean }} [options] redirect: the answer is a redirect.
 */
export async function cameFromPublic (address, route, { lookup = dnsLookup, redirect = false } = {}) {
  if (!address || typeof address !== 'object') return false
  if (address.fromCache === true) return true
  if (address.sent === false) return redirect === true
  const ip = String(address.ip || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!isIP(ip)) return false
  if (isPublicAddress(ip)) return true
  for (const host of Array.isArray(route?.proxies) ? route.proxies : []) {
    if (host === ip) return true
    if (isIP(host)) continue
    try {
      const found = await lookup(host, { all: true, verbatim: true })
      if (Array.isArray(found) && found.some((a) => String(a?.address).toLowerCase() === ip)) return true
    } catch {}
  }
  return false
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
// track says where each answer really came from ({ mark(request, session),
// addressOf(mark), forget(mark) }, src/llm/read-address.js): with it, an
// answer from an address that is not public is refused before any of it is
// read (cameFromPublic).
export function makeSearchFetch ({
  request = (options) => net.request(options),
  getSession = () => electronSession.defaultSession,
  logIn = null,
  lookup = dnsLookup,
  locale = appLocale(),
  maxBytes = MAX_PAGE_BYTES,
  track = null
} = {}) {
  const once = makeOneFetch({ request, getSession, lookup, locale, maxBytes, track })
  return async function fetchText (url, options = {}) {
    const res = await once(url, options)
    if (res.status === 407 && typeof logIn === 'function' && !options.signal?.aborted && await logIn()) return once(url, options)
    return res
  }
}

// A call may ask for more than a page's text: read: 'bytes' gives
// { status, url, type, bytes } (a Buffer, or null when the type is not one
// of `types`), and fails with ERR_TOO_BIG past maxBytes instead of cutting
// a picture short. types is a pattern for the Content-Type read; cache
// 'default' lets the browser's HTTP cache keep what the server says it may
// (map tiles), where pages are never cached. bytes is a pattern for the
// types read that way, whole and at most wholeBytes, while any other type
// is read as text: a link AI Chat reads may be a page or a PDF.
//
// Redirects: Electron cancels one that is not followed at once, inside its
// 'redirect' event, and the address it goes to must be checked first,
// which takes a moment (a name lookup). So the request that was redirected
// is dropped there and then, the new address is checked, and a new request
// goes to it with the same options, at most MAX_REDIRECTS times. A 301, 302
// or 303 after a POST asks for the new address with GET, as browsers do.
function makeOneFetch ({ request, getSession, lookup, locale, maxBytes: pageBytes, track = null }) {
  return async function fetchOnce (url, { method = 'GET', headers = {}, body, signal, read = 'text', types = TEXT_TYPES, maxBytes = pageBytes, accept = ACCEPT, cache = 'no-store', bytes: bytesTypes = null, wholeBytes = MAX_WHOLE_BYTES } = {}) {
    const first = String(url)
    const session = getSession()
    const firstRoute = await routeFor(first, lookup, session)
    if (!firstRoute) throw new SearchFetchError('Not a public web page', 'ERR_NOT_PUBLIC')
    if (signal?.aborted) throw stopped(signal)
    return new Promise((resolve, reject) => {
      let hops = 0
      let settled = false
      let req = null
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        signal?.removeEventListener?.('abort', onabort)
        fn(value)
      }
      const fail = (err) => {
        finish(reject, err)
        try { req?.abort() } catch {}
      }
      const onabort = () => fail(stopped(signal))
      signal?.addEventListener?.('abort', onabort, { once: true })

      const send = (current, verb, payload, route) => {
        const chunks = []
        let size = 0
        // Set when this request was dropped for a redirect: its own abort
        // event then ends nothing.
        let redirected = false
        // Where this request's answer really came from, asked before any of
        // it is used. Not when only a proxy connects: the proxy looked the
        // name up, in its own network.
        let mark = null
        const fromPublic = ({ redirect = false } = {}) => {
          if (!mark) return Promise.resolve(true)
          const asked = mark
          mark = null
          return track.addressOf(asked).then((address) => cameFromPublic(address, route, { lookup, redirect }))
        }
        const notPublic = () => {
          console.warn('AI web read: an answer came from an address that is not public, and was not read')
          fail(new SearchFetchError('Not a public web page', 'ERR_NOT_PUBLIC'))
        }
        const own = request({
          method: verb,
          url: current,
          session,
          useSessionCookies: false,
          credentials: 'omit',
          redirect: 'manual',
          referrerPolicy: 'no-referrer',
          cache: cache === 'default' ? 'default' : 'no-store'
        })
        req = own
        if (track && !route.proxied) mark = track.mark(own, session)
        own.setHeader('Accept', accept)
        own.setHeader('Accept-Language', `${locale},en;q=0.8`)
        for (const [name, value] of Object.entries(headers || {})) own.setHeader(name, String(value))

        own.on('redirect', (statusCode, _method, redirectUrl) => {
          // Where the redirect came from is asked before the request is
          // dropped, which lets go of its mark.
          const checked = fromPublic({ redirect: true })
          checked.catch(() => {})
          // Dropped at once: following later, after the check, is refused.
          redirected = true
          try { own.abort() } catch {}
          if (settled) return
          hops++
          if (hops > MAX_REDIRECTS) return fail(new SearchFetchError('Too many redirects', 'ERR_TOO_MANY_REDIRECTS'))
          let next
          try {
            next = new URL(redirectUrl, current).href
          } catch {
            return fail(new SearchFetchError('Bad redirect', 'ERR_NOT_PUBLIC'))
          }
          const get = verb !== 'GET' && verb !== 'HEAD' && [301, 302, 303].includes(statusCode)
          // The redirect itself must have come from a public address: where
          // it points says something of the server that sent it.
          checked.then((ok) => {
            if (settled) return
            if (!ok) return notPublic()
            return routeFor(next, lookup, session).then((nextRoute) => {
              if (settled) return
              if (!nextRoute) return fail(new SearchFetchError('Not a public web page', 'ERR_NOT_PUBLIC'))
              send(next, get ? 'GET' : verb, get ? undefined : payload, nextRoute)
            })
          }).catch(fail)
        })
        // A proxy that asks for a login gets none here: the request ends with
        // 407, and fetchText logs the browser in and asks again.
        own.on('login', (authInfo, callback) => callback())
        own.on('response', (res) => {
          if (!mark) return answer(res)
          // Nothing of the answer is read or used, its status and type
          // included, until it is known to come from a public address.
          fromPublic().then((ok) => {
            if (settled) return
            if (!ok) return notPublic()
            answer(res)
          }, fail)
        })
        const answer = (res) => {
          const type = header(res.headers, 'content-type')
          const whole = bytesTypes instanceof RegExp && bytesTypes.test(type)
          const bytes = read === 'bytes' || whole
          const limit = whole ? Math.min(wholeBytes, MAX_WHOLE_BYTES) : maxBytes
          // Only what was asked for is read: anything else ends here, unread.
          if (!types.test(type) && !whole) {
            finish(resolve, bytes ? { status: res.statusCode, url: current, type, bytes: null } : { status: res.statusCode, url: current, type, text: '' })
            try { own.abort() } catch {}
            return
          }
          if (bytes) {
            if (Number(header(res.headers, 'content-length')) > limit) return fail(new SearchFetchError('Too big', 'ERR_TOO_BIG'))
            res.on('data', (chunk) => {
              if (settled) return
              size += chunk.byteLength
              if (size > limit) return fail(new SearchFetchError('Too big', 'ERR_TOO_BIG'))
              chunks.push(chunk)
            })
            res.on('end', () => finish(resolve, { status: res.statusCode, url: current, type, bytes: Buffer.concat(chunks.map((c) => Buffer.from(c))) }))
            res.on('error', fail)
            res.on('aborted', () => fail(new SearchFetchError('The page stopped sending', 'ERR_ABORTED')))
            return
          }
          res.on('data', (chunk) => {
            if (settled) return
            const room = maxBytes - size
            chunks.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk)
            size += Math.min(chunk.byteLength, room)
            if (size >= maxBytes) {
              finish(resolve, { status: res.statusCode, url: current, type, text: decode(chunks, size, type) })
              try { own.abort() } catch {}
            }
          })
          res.on('end', () => finish(resolve, { status: res.statusCode, url: current, type, text: decode(chunks, size, type) }))
          res.on('error', fail)
          res.on('aborted', () => fail(new SearchFetchError('The page stopped sending', 'ERR_ABORTED')))
        }
        const unmark = () => {
          if (mark) track.forget?.(mark)
          mark = null
        }
        own.on('error', (err) => { unmark(); if (!redirected) fail(err) })
        own.on('abort', () => { if (!redirected) { unmark(); finish(reject, stopped(signal)) } })
        if (payload !== undefined) own.write(payload)
        own.end()
      }
      send(first, method, body, firstRoute)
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
// strict: a question sent with web search off, searched only when it needs
// the web (the SDK's webSearch strict). listen(tell) hands the caller a way
// to put values in the stream while the search runs, such as { waiting }
// while the model's short replies wait for another answer to finish.
// about: the question this one replies to, when AI Chat answered that one
// with a question of its own ("Plan a day hike for me." "Where are you?").
// With strict, a reply that names a place is then searched (webNeed).
// search: false answers without searching, as when no search would help.
// pages: the text of the links in the question, which AI Chat read first
// (readLinks): the answer is from them, and they are its sources. A question
// they can't answer alone is searched for too, by their titles. unread: the
// links that could not be read, for the model to say so.
// small: the model that answers is a small one (the SDK's smallModel),
// which knows too little to say no search would help.
export async function * searchAndAnswer ({ messages, chatOnce, answer, fetchText, signal, date, maxChars, strict = false, files = false, about = '', search = true, small = false, listen = null, pages = null, unread = [] }) {
  const linked = Array.isArray(pages) ? pages : []
  const shownPages = (first) => linked.map((p, i) => ({ n: first + i, title: p.title || p.url, url: p.url }))
  const fromPages = function * () {
    yield { search: { ...shownStep({ step: 'done', queries: [], sources: shownPages(1) }), searched: false, read: true, reason: null } }
  }
  const room = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 0
  const more = linked.length > 0 && search !== false && !files && needsMoreThanPages(questionOf(messages), { date })
  if (linked.length && !more) {
    yield * fromPages()
    yield * answer(withSourceStyle(withPages(messages, linked, { date, maxChars, unread })))
    return
  }
  if (search === false) {
    yield { search: { step: 'done', queries: [], sources: [], searched: false, reason: null } }
    yield * answer(messages)
    return
  }
  // The pages keep a part of the room, the results the rest.
  const pageRoom = more ? Math.floor((room || MAX_SOURCE_CHARS) * 0.4) : 0
  const result = yield * searching({
    messages: more ? withPageTitles(messages, linked) : messages,
    chatOnce,
    fetchText,
    signal,
    date,
    maxChars: room ? room - pageRoom : more ? MAX_SOURCE_CHARS - pageRoom : 0,
    strict: more ? false : strict,
    files,
    about,
    small,
    listen
  })
  if (more) {
    if (!result.sources.length) {
      yield * fromPages()
      yield * answer(withSourceStyle(withPages(messages, linked, { date, maxChars, unread })))
      return
    }
    const sources = [...result.sources, ...shownPages(result.sources.length + 1)]
    yield { search: { ...shownStep({ step: 'done', queries: result.queries, sources }), searched: true, read: true, reason: null } }
    yield * answer(withSourceStyle(withLinkedPages(result.messages, linked, { first: result.sources.length + 1, maxChars: pageRoom, unread })))
    return
  }
  // stale: not searched, though the answer may be out of date without the
  // web, for AI Chat to say so.
  yield { search: { ...shownStep({ step: 'done', queries: result.queries, sources: result.sources }), searched: result.searched, reason: result.reason || null, ...(result.stale === true ? { stale: true } : {}) } }
  yield * answer(result.searched ? withSourceStyle(result.messages) : result.messages)
}

// The SDK's webSearch, its steps yielded as they come. Resolves with what it
// found.
async function * searching ({ messages, chatOnce, fetchText, signal, date, maxChars, strict, files, about, small, listen }) {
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
  listen?.((value) => {
    if (done || !value || typeof value !== 'object') return
    queue.push(value)
    poke()
  })
  const room = maxChars > 0 ? { maxChars } : {}
  const run = webSearch({ messages, chat: chatOnce, fetchText, signal, date, strict: strict === true, files: files === true, small: small === true, about: typeof about === 'string' ? about.slice(0, 400) : '', ...room, onStep: (step) => { queue.push({ search: shownStep(step) }); poke() } })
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
  return result
}

// --- Links in a question ---
//
// "Summarize https://..." is answered from that page, read here with the
// search's own fetcher: no cookies, public addresses only (checked after the
// name is looked up and again on every redirect), through a VPN extension's
// proxy, up to a size, and only pages, text, markdown, JSON and PDF. A PDF
// goes to AI Chat as bytes: its reader (files.js) runs in the page, not in
// this process. Only http and https: hyper:// and ipfs:// drives may be the
// person's own private ones, which this process could read for any page.

// The text of one page handed to AI Chat, at most: the answer fits it to the
// model's room again.
export const MAX_LINK_TEXT = 24000
const LINK_TIMEOUT = 15000

/**
 * The links in a message read, in order: [{ url, ok: true, kind: 'text',
 * title, text } | { url, ok: true, kind: 'pdf', title, bytes } | { url,
 * ok: false, why, status? }], at most MAX_LINKS. Nothing is read for a link
 * that is not a public web page.
 */
export async function readLinks (text, { fetchText, signal, timeout = LINK_TIMEOUT } = {}) {
  const links = linksIn(typeof text === 'string' ? text.slice(0, 8000) : '', { max: MAX_LINKS })
  return Promise.all(links.map(async (link) => {
    if (link.why) return { url: link.url, ok: false, why: link.why }
    const page = await readLink(link.url, { fetchText, signal, timeout, maxChars: MAX_LINK_TEXT })
    if (!page.ok) return { url: page.url, ok: false, why: String(page.why || 'offline').slice(0, 20), ...(page.status ? { status: page.status } : {}) }
    if (page.kind === 'pdf') return { url: page.url, ok: true, kind: 'pdf', title: String(page.title || '').slice(0, 300), bytes: page.bytes }
    return { url: page.url, ok: true, kind: 'text', title: String(page.title || '').slice(0, 300), text: String(page.text || '').slice(0, MAX_LINK_TEXT) }
  }))
}

/**
 * The pages AI Chat sends back with its question once it has read them,
 * checked: at most MAX_LINKS, each an http or https address with a title
 * and text of bounded size, numbered 1 on; and the links it could not read,
 * by their address and why. Anything else is left out.
 */
export function cleanPages (pages, unread) {
  const out = []
  for (const p of Array.isArray(pages) ? pages.slice(0, MAX_LINKS) : []) {
    if (!p || typeof p !== 'object' || typeof p.url !== 'string' || typeof p.text !== 'string' || !p.text.trim()) continue
    if (p.url.length > 2048 || !/^https?:\/\//i.test(p.url) || !isPublicHttpUrl(p.url)) continue
    out.push({ n: out.length + 1, url: p.url, title: typeof p.title === 'string' ? p.title.slice(0, 300) : '', text: p.text.slice(0, MAX_LINK_TEXT) })
  }
  const missed = []
  for (const u of Array.isArray(unread) ? unread.slice(0, MAX_LINKS) : []) {
    if (!u || typeof u.url !== 'string' || u.url.length > 2048 || typeof u.why !== 'string') continue
    missed.push({ url: u.url, why: u.why.slice(0, 20) })
  }
  return { pages: out, unread: missed }
}

// The characters of web pages a chat has room for: what the model's context
// leaves after the chat (guessed at a token per three characters, and a
// thousand tokens a picture) and its answer, at three characters a token.
// Never more than the search's own limit, never less than enough for the
// snippets.
export const MAX_SOURCE_CHARS = 8000
export const MIN_SOURCE_CHARS = 1500

export function sourceRoom (messages, { contextTokens = 8192, answerTokens = 2048, max = MAX_SOURCE_CHARS } = {}) {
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
  return Math.max(MIN_SOURCE_CHARS, Math.min(max, left))
}

// --- Site icons and maps, for AI Chat's sources and place questions ---
//
// Fetched here with the same fetcher as the search (no cookies, public
// addresses only, through a VPN extension's proxy), checked to be raster
// pictures, and handed to the page as data: URLs, so the page itself loads
// nothing from the web. Kept in memory for the session.

export const MAX_TILE_BYTES = 256 * 1024
const MAX_JSON_BYTES = 256 * 1024
const ICON_TYPES = /^image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp)\b/i
const PNG = /^image\/png\b/i
const JSON_TYPE = /^application\/(json|geo\+json)\b/i
export const MAX_ICON_HOSTS = 12
const MAP_WIDTH = 400
const MAP_HEIGHT = 200

// OpenStreetMap asks every app to name itself.
export function osmUserAgent (version = appVersion()) {
  return `PeerSky/${version} (+https://peersky.p2plabs.xyz)`
}

function appVersion () {
  try {
    const v = app?.getVersion?.()
    return typeof v === 'string' && /^[\w.+-]{1,40}$/.test(v) ? v : '0'
  } catch {
    return '0'
  }
}

// A bounded cache of promises, oldest out first. A lookup that failed on
// the way (not one that found nothing) is forgotten, so it can be asked
// again later.
function cache (max) {
  const map = new Map()
  return (key, make) => {
    if (map.has(key)) {
      const hit = map.get(key)
      map.delete(key)
      map.set(key, hit)
      return hit
    }
    const value = make().catch((err) => {
      if (map.get(key) === value) map.delete(key)
      throw err
    })
    map.set(key, value)
    while (map.size > max) map.delete(map.keys().next().value)
    return value
  }
}

function timeout (ms) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined
}

// A map that could not be made is said in the log, never dropped in
// silence: which step, and why, without the place asked for.
function logMapProblem (step, err) {
  const why = String(err?.code || err?.name || 'error').slice(0, 40) + ': ' + String(err?.message || err).slice(0, 160)
  console.warn(`AI Chat map: ${step === 'place' ? 'OpenStreetMap could not look the place up' : 'OpenStreetMap map tiles did not load'} (${why})`)
}

/**
 * Site icons and place maps for AI Chat. fetchText is makeSearchFetch's.
 * @returns {{ icons: (hosts: string[]) => Promise<Object<string, string|null>>,
 *   map: (question: string) => Promise<object|null> }}
 */
export function makeWebMedia ({ fetchText, userAgent = osmUserAgent(), maxIcons = 500, maxPlaces = 200, maxTiles = 300, onProblem = logMapProblem } = {}) {
  const icons = cache(maxIcons)
  const places = cache(maxPlaces)
  const tiles = cache(maxTiles)
  // Nominatim: one request a second, in order.
  const geocode = oneAtATime((url, options) => fetchText(url, options))
  const osm = { 'User-Agent': userAgent }

  const icon = (host) => icons(host, async () => {
    const url = faviconUrl(host)
    if (!url) return null
    const res = await fetchText(url, { read: 'bytes', types: ICON_TYPES, maxBytes: MAX_ICON_BYTES, accept: 'image/png,image/x-icon,image/*;q=0.8', signal: timeout(8000) })
      .catch((err) => { if (err?.code === 'ERR_TOO_BIG') return null; throw err })
    if (!res || res.status !== 200 || !res.bytes) return null
    return imageDataUrl(res.type, res.bytes)
  })

  const spot = (place) => places(place.toLowerCase(), async () => {
    const { url, headers } = nominatimRequest(place)
    const res = await geocode(url, { types: JSON_TYPE, maxBytes: MAX_JSON_BYTES, accept: 'application/json', headers: { ...headers, ...osm }, cache: 'default', signal: timeout(10000) })
    if (res.status !== 200) throw new SearchFetchError(`Nominatim answered ${res.status}`, 'ERR_STATUS')
    return parseNominatim(res.text)
  })

  const tile = (url) => tiles(url, async () => {
    const res = await fetchText(url, { read: 'bytes', types: PNG, maxBytes: MAX_TILE_BYTES, accept: 'image/png', headers: osm, cache: 'default', signal: timeout(10000) })
    if (res.status !== 200 || !res.bytes) throw new SearchFetchError(`Tile answered ${res.status}`, 'ERR_STATUS')
    return imageDataUrl(res.type, res.bytes, { types: ['image/png'], maxBytes: MAX_TILE_BYTES })
  })

  return {
    // { host: data URL or null } for up to MAX_ICON_HOSTS hosts.
    async icons (hosts) {
      const list = [...new Set((Array.isArray(hosts) ? hosts : []).filter((h) => typeof h === 'string' && h.length <= 253).map((h) => h.toLowerCase()))].slice(0, MAX_ICON_HOSTS)
      const got = await inTurns(list, 4, (h) => icon(h).catch(() => null))
      return Object.fromEntries(list.map((h, i) => [h, got[i] || null]))
    },
    // A map for a place question, or null: not one, or no such place (a
    // name that may be any word counts only when a well-known place has
    // it, placeFits). Two tiles at a time, as OpenStreetMap asks. When
    // OpenStreetMap cannot be reached (offline, refused, a VPN it blocks),
    // the problem is logged and a question that is surely about a place
    // still gets its link to the full map: { failed: 'place' | 'tiles' }
    // with no tiles.
    // reply: the question answers AI Chat's own "where are you?".
    async map (question, { reply = false } = {}) {
      const asked = askedForPlace(question, { reply: reply === true })
      if (!asked) return null
      const linkOnly = (failed, found = null) => ({
        place: asked.place,
        name: found?.name || asked.place,
        label: found?.label || '',
        link: duckDuckGoMapsUrl(mapsSearch(asked, found)),
        failed
      })
      let found
      try {
        found = await spot(asked.place)
      } catch (err) {
        onProblem('place', err)
        return asked.sure ? linkOnly('place') : null
      }
      if (!found || !placeFits(asked, found)) return null
      const view = mapTiles(found, { width: MAP_WIDTH, height: MAP_HEIGHT })
      let problem = null
      const drawn = await inTurns(view.tiles, TILES_AT_ONCE, (t) => tile(t.url).catch((err) => { problem = err; return null }))
      const shown = view.tiles.map((t, i) => drawn[i] && { left: t.left, top: t.top, src: drawn[i] }).filter(Boolean)
      if (problem) onProblem('tiles', problem)
      if (!shown.length) return linkOnly('tiles', found)
      return {
        place: asked.place,
        name: found.name || asked.place,
        label: found.label,
        // The place found, with its area, so the full map opens on it.
        link: duckDuckGoMapsUrl(mapsSearch(asked, found)),
        attribution: OSM_ATTRIBUTION,
        copyright: OSM_COPYRIGHT_URL,
        width: view.width,
        height: view.height,
        pin: view.pin,
        tiles: shown
      }
    }
  }
}
