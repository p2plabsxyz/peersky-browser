// The network side of AI Chat's web search (src/llm/search.js): what it
// opens, what it refuses, and how much it reads. Electron's net.request is a
// fake here that answers from a small table of addresses.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import esmock from 'esmock'

const PUBLIC = { address: '93.184.215.14', family: 4 }

function fakeLookup (table = {}) {
  const asked = []
  async function lookup (host) {
    asked.push(host)
    if (table[host] instanceof Error) throw table[host]
    return table[host] || [PUBLIC]
  }
  lookup.asked = asked
  return lookup
}

// A fake ClientRequest. routes: url -> { status, headers, chunks, redirect }.
function fakeRequest (routes) {
  const made = []
  function request (options) {
    const req = new EventEmitter()
    req.options = options
    req.headers = {}
    req.written = []
    req.aborted = false
    req.followed = 0
    made.push(req)
    let url = options.url
    const respond = () => {
      const route = routes[url]
      if (!route) return req.emit('error', new Error(`net::ERR_NAME_NOT_RESOLVED ${url}`))
      if (route.redirect) {
        req.emit('redirect', route.status || 302, options.method, route.redirect, {})
        return
      }
      if (route.hang) return
      const res = new EventEmitter()
      res.statusCode = route.status || 200
      res.headers = route.headers || { 'content-type': ['text/html; charset=utf-8'] }
      req.emit('response', res)
      for (const chunk of route.chunks || []) {
        if (req.aborted) return
        res.emit('data', Buffer.from(chunk))
      }
      if (!req.aborted) res.emit('end')
    }
    req.setHeader = (name, value) => { req.headers[name] = value }
    req.write = (data) => req.written.push(data)
    req.end = () => setImmediate(respond)
    req.abort = () => {
      if (req.aborted) return
      req.aborted = true
      req.emit('abort')
    }
    req.followRedirect = () => {
      req.followed++
      url = routes[url].redirect.startsWith('http') ? routes[url].redirect : new URL(routes[url].redirect, url).href
      setImmediate(respond)
    }
    return req
  }
  request.made = made
  return request
}

async function load () {
  return esmock('../../src/llm/search.js', {
    electron: { app: { getLocale: () => 'en-US' }, net: { request: () => { throw new Error('real net used') } }, session: { defaultSession: { id: 'default' } } }
  })
}

describe('AI Chat web search: fetching pages', function () {
  it('opens a public page through the browser session, with no cookies, and reads its text', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({ 'https://example.com/a': { chunks: ['<p>Hello ', 'there</p>'] } })
    const fetchText = makeSearchFetch({ request, getSession: () => 'the-session', lookup: fakeLookup(), locale: 'de-DE' })
    const out = await fetchText('https://example.com/a')
    expect(out).to.deep.equal({ status: 200, url: 'https://example.com/a', type: 'text/html; charset=utf-8', text: '<p>Hello there</p>' })
    const req = request.made[0]
    expect(req.options).to.include({ method: 'GET', url: 'https://example.com/a', session: 'the-session', useSessionCookies: false, credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', cache: 'no-store' })
    expect(req.headers['Accept-Language']).to.equal('de-DE,en;q=0.8')
  })

  it('posts a search form with its body and headers', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({ 'https://html.duckduckgo.com/html/': { chunks: ['results'] } })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    const out = await fetchText('https://html.duckduckgo.com/html/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'q=x&kl=' })
    expect(out.text).to.equal('results')
    expect(request.made[0].written).to.deep.equal(['q=x&kl='])
    expect(request.made[0].headers['Content-Type']).to.equal('application/x-www-form-urlencoded')
  })

  it('refuses the local network, other ports and names that resolve to it, before any request', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({})
    const lookup = fakeLookup({ 'rebind.example.com': [PUBLIC, { address: '192.168.1.1', family: 4 }], 'gone.example.com': new Error('ENOTFOUND') })
    const fetchText = makeSearchFetch({ request, lookup })
    for (const url of ['http://127.0.0.1/', 'http://localhost:11435/v1/models', 'http://192.168.1.1/', 'https://example.com:8443/', 'file:///etc/hosts', 'https://rebind.example.com/', 'https://gone.example.com/']) {
      let error = null
      try { await fetchText(url) } catch (err) { error = err }
      expect(error?.code, url).to.equal('ERR_NOT_PUBLIC')
    }
    expect(request.made).to.have.length(0)
  })

  it('follows a redirect to a public page, and refuses one to the local network', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://example.com/old': { redirect: '/new' },
      'https://example.com/new': { chunks: ['moved here'] },
      'https://evil.example.com/': { redirect: 'http://169.254.169.254/latest/meta-data' },
      'https://sneaky.example.com/': { redirect: 'https://inside.example.com/' }
    })
    const lookup = fakeLookup({ 'inside.example.com': [{ address: '10.0.0.7', family: 4 }] })
    const fetchText = makeSearchFetch({ request, lookup })
    expect(await fetchText('https://example.com/old')).to.include({ url: 'https://example.com/new', text: 'moved here' })
    for (const url of ['https://evil.example.com/', 'https://sneaky.example.com/']) {
      let error = null
      try { await fetchText(url) } catch (err) { error = err }
      expect(error?.code, url).to.equal('ERR_NOT_PUBLIC')
    }
    expect(request.made[1].followed).to.equal(0)
    expect(request.made[1].aborted).to.equal(true)
  })

  it('stops after three redirects', async function () {
    const { makeSearchFetch } = await load()
    const routes = {}
    for (let i = 0; i < 6; i++) routes[`https://example.com/${i}`] = { redirect: `https://example.com/${i + 1}` }
    const fetchText = makeSearchFetch({ request: fakeRequest(routes), lookup: fakeLookup() })
    let error = null
    try { await fetchText('https://example.com/0') } catch (err) { error = err }
    expect(error?.code).to.equal('ERR_TOO_MANY_REDIRECTS')
  })

  it('reads a page only up to the size limit, and nothing of what is not text', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://example.com/big': { chunks: ['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(600)] },
      'https://example.com/file.zip': { headers: { 'content-type': ['application/zip'] }, chunks: ['PK...'] }
    })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup(), maxBytes: 1000 })
    const big = await fetchText('https://example.com/big')
    expect(big.text).to.equal('a'.repeat(600) + 'b'.repeat(400))
    expect(request.made[0].aborted).to.equal(true)
    const zip = await fetchText('https://example.com/file.zip')
    expect(zip).to.deep.equal({ status: 200, url: 'https://example.com/file.zip', type: 'application/zip', text: '' })
  })

  it('decodes the page in the charset it names', async function () {
    const { makeSearchFetch } = await load()
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9])
    const request = fakeRequest({ 'https://example.com/fr': { headers: { 'content-type': 'text/html; charset=ISO-8859-1' }, chunks: [latin1] } })
    const out = await makeSearchFetch({ request, lookup: fakeLookup() })('https://example.com/fr')
    expect(out.text).to.equal('café')
  })

  it('Stop ends a request at once', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({ 'https://example.com/slow': { hang: true } })
    const controller = new AbortController()
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    const pending = fetchText('https://example.com/slow', { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    let error = null
    try { await pending } catch (err) { error = err }
    expect(error?.name).to.equal('AbortError')
    expect(request.made[0].aborted).to.equal(true)
  })
})

describe('AI Chat web search: one stream of steps, then the answer', function () {
  async function collect (iterator) {
    const out = []
    for await (const value of iterator) out.push(value)
    return out
  }

  it('streams the steps, the sources, then the answer from the chat with the sources in it', async function () {
    const { searchAndAnswer } = await load()
    const page = '<div class="result results_links web-result "><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.com/cheetah">Cheetah <b>speed</b></a></h2><a class="result__snippet" href="https://example.com/cheetah">Fast cat.</a></div>'
    const fetchText = async (url) => url.includes('duckduckgo')
      ? { status: 200, url, type: 'text/html', text: page }
      : { status: 200, url, type: 'text/plain', text: 'The cheetah runs 100 km/h.' }
    let answered = null
    const answer = async function * (messages) {
      answered = messages
      yield { content: 'About 100 km/h [1].' }
    }
    const values = await collect(searchAndAnswer({
      messages: [{ role: 'user', content: 'How fast is a cheetah?' }],
      chatOnce: async () => 'cheetah top speed',
      answer,
      fetchText,
      date: new Date('2026-11-17')
    }))
    // The question itself is searched too, then the model's query.
    expect(values.map((v) => v.search?.step || 'delta')).to.deep.equal(['queries', 'searching', 'searched', 'searched', 'reading', 'answering', 'done', 'delta'])
    expect(values[6].search).to.deep.equal({ step: 'done', queries: ['How fast is a cheetah?', 'cheetah top speed'], sources: [{ n: 1, title: 'Cheetah speed', url: 'https://example.com/cheetah' }], searched: true, reason: null })
    expect(values[7]).to.deep.equal({ content: 'About 100 km/h [1].' })
    // The rules in the system message; what the pages say in the question's
    // own turn, never in the system message.
    expect(answered[0].role).to.equal('system')
    expect(answered[0].content).to.not.include('The cheetah runs')
    expect(answered[1].role).to.equal('user')
    expect(answered[1].content).to.match(/\[1\] Cheetah speed\nhttps:\/\/example\.com\/cheetah\nThe cheetah runs 100 km\/h\.\n\nQuestion: How fast is a cheetah\?$/)
  })

  it('answers straight away when no search would help', async function () {
    const { searchAndAnswer } = await load()
    const values = await collect(searchAndAnswer({
      messages: [{ role: 'user', content: 'write me a short poem about rain' }],
      chatOnce: async () => 'NONE',
      answer: async function * (messages) { yield { content: `got ${messages.length}` } },
      fetchText: async () => { throw new Error('no network expected') }
    }))
    expect(values).to.deep.equal([
      { search: { step: 'queries' } },
      { search: { step: 'done', queries: [], sources: [], searched: false, reason: null } },
      { content: 'got 1' }
    ])
  })

  it('a failing model and network still end in an answer that says the web was not checked', async function () {
    const { searchAndAnswer } = await load()
    let answered = null
    const values = await collect(searchAndAnswer({
      messages: [{ role: 'user', content: 'news today' }],
      chatOnce: async () => { throw new Error('busy') },
      answer: async function * (messages) { answered = messages; yield { content: 'ok' } },
      fetchText: async () => { throw new Error('offline') }
    }))
    expect(values.at(-2).search).to.include({ step: 'done', searched: true, reason: 'offline' })
    expect(answered[0].content).to.match(/could not reach the internet/)
  })

  it('Stop ends the stream', async function () {
    const { searchAndAnswer } = await load()
    const controller = new AbortController()
    const iterator = searchAndAnswer({
      messages: [{ role: 'user', content: 'x' }],
      chatOnce: async () => { controller.abort(); return 'x' },
      answer: async function * () { yield { content: 'never' } },
      fetchText: async () => ({ status: 200, url: '', type: 'text/html', text: '' }),
      signal: controller.signal
    })
    let error = null
    try { await collect(iterator) } catch (err) { error = err }
    expect(error).to.not.equal(null)
  })
})

describe('AI Chat web search: room for the pages', function () {
  it('gives the pages what the context leaves, between the snippets and the search\'s own limit', async function () {
    const { sourceRoom, MAX_SOURCE_CHARS, MIN_SOURCE_CHARS } = await load()
    const short = [{ role: 'user', content: 'How fast is a cheetah?' }]
    expect(sourceRoom(short, { contextTokens: 8192, answerTokens: 2048 })).to.equal(MAX_SOURCE_CHARS)
    // A long chat, docs and pictures leave less.
    const long = [{ role: 'system', content: 'd'.repeat(12000) }, { role: 'user', content: [{ type: 'text', text: 'q' }, { type: 'image_url', image_url: { url: 'data:' } }] }]
    const room = sourceRoom(long, { contextTokens: 8192, answerTokens: 2048 })
    expect(room).to.equal((8192 - (4001 + 1000 + 2048 + 512)) * 3)
    // Nothing left: still the snippets.
    expect(sourceRoom([{ role: 'user', content: 'x'.repeat(40000) }], { contextTokens: 8192 })).to.equal(MIN_SOURCE_CHARS)
    expect(sourceRoom(null)).to.equal(MAX_SOURCE_CHARS)
  })

  it('passes the room on to the search', async function () {
    const { searchAndAnswer } = await load()
    const page = '<div class="result results_links web-result "><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.com/a">A</a></h2><a class="result__snippet" href="https://example.com/a">s</a></div>'
    const fetchText = async (url) => url.includes('duckduckgo') ? { status: 200, url, type: 'text/html', text: page } : { status: 200, url, type: 'text/plain', text: 'x'.repeat(50000) }
    let answered = null
    const values = []
    for await (const value of searchAndAnswer({ messages: [{ role: 'user', content: 'q' }], chatOnce: async () => 'q', answer: async function * (m) { answered = m; yield { content: 'ok' } }, fetchText, maxChars: 2000 })) values.push(value)
    expect(values.at(-1)).to.deep.equal({ content: 'ok' })
    expect(answered.at(-1).content.length).to.be.below(2000 + 200)
  })
})

describe('AI Chat web search: through a VPN extension\'s proxy, as pages go', function () {
  const proxied = (rule) => ({ resolveProxy: async () => rule })

  it('counts a session as proxy-only when no entry can fall back to a direct connection', async function () {
    const { onlyThroughProxy } = await load()
    expect(await onlyThroughProxy(proxied('PROXY 203.0.113.9:443'), 'https://example.com/')).to.equal(true)
    expect(await onlyThroughProxy(proxied('HTTPS vpn.example.net:443; SOCKS5 203.0.113.9:1080'), 'https://example.com/')).to.equal(true)
    expect(await onlyThroughProxy(proxied('PROXY 203.0.113.9:443; DIRECT'), 'https://example.com/')).to.equal(false)
    expect(await onlyThroughProxy(proxied('DIRECT'), 'https://example.com/')).to.equal(false)
    expect(await onlyThroughProxy({ resolveProxy: async () => { throw new Error('no') } }, 'https://example.com/')).to.equal(false)
    expect(await onlyThroughProxy(null, 'https://example.com/')).to.equal(false)
  })

  it('looks no name up on this computer while a proxy connects, and still refuses local addresses and names', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://example.com/a': { redirect: 'https://elsewhere.example.org/b' },
      'https://elsewhere.example.org/b': { chunks: ['through the proxy'] }
    })
    const lookup = fakeLookup()
    const fetchText = makeSearchFetch({ request, lookup, getSession: () => proxied('PROXY 203.0.113.9:443') })
    expect((await fetchText('https://example.com/a')).text).to.equal('through the proxy')
    expect(lookup.asked).to.deep.equal([])
    for (const url of ['http://localhost/', 'http://192.168.1.1/', 'http://printer.local/', 'https://example.com:8443/']) {
      let error = null
      try { await fetchText(url) } catch (err) { error = err }
      expect(error?.code, url).to.equal('ERR_NOT_PUBLIC')
    }
  })

  it('logs in to the proxy once when it asks, then asks for the page again', async function () {
    const { makeSearchFetch } = await load()
    let logins = 0
    let gate = { status: 407, chunks: [] }
    const routes = { 'https://example.com/p': gate }
    const request = fakeRequest(routes)
    const logIn = async () => { logins++; routes['https://example.com/p'] = { chunks: ['in'] }; return true }
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup(), logIn })
    const out = await fetchText('https://example.com/p')
    expect(out).to.include({ status: 200, text: 'in' })
    expect(logins).to.equal(1)
    expect(request.made[0].listenerCount('login')).to.equal(1)

    // A login that fails leaves the 407, and nothing loops.
    gate = { status: 407, chunks: [] }
    routes['https://example.com/q'] = gate
    const failing = makeSearchFetch({ request: fakeRequest(routes), lookup: fakeLookup(), logIn: async () => { logins++; return false } })
    expect((await failing('https://example.com/q')).status).to.equal(407)
    expect(logins).to.equal(2)
  })
})
