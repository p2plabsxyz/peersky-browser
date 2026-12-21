// The network side of AI Chat's web search (src/llm/search.js): what it
// opens, what it refuses, and how much it reads. Electron's net.request is a
// fake here that answers from a small table of addresses.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import esmock from 'esmock'
import { SOURCE_STYLE, needsMoreThanPages, withLinkedPages, withPageTitles, withSourceStyle, withoutLinks } from '../../src/llm/web-answer.js'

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
// Like Electron's, a redirect is followed only from inside its 'redirect'
// event: called later, followRedirect cancels the request.
function fakeRequest (routes) {
  const made = []
  function request (options) {
    const req = new EventEmitter()
    req.options = options
    req.at = Date.now()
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
        req.inRedirect = true
        req.emit('redirect', route.status || 302, options.method, route.redirect, {})
        req.inRedirect = false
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
      if (!req.inRedirect) {
        setImmediate(() => req.emit('error', new Error('net::ERR_ABORTED Redirect was cancelled')))
        return
      }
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
    // The redirected request is dropped at once, and a new one asks for the
    // new address, the same way: the browser's session, no cookies.
    expect(request.made[0].aborted).to.equal(true)
    expect(request.made[1].options).to.include({ url: 'https://example.com/new', method: 'GET', useSessionCookies: false, credentials: 'omit', redirect: 'manual' })
    expect(request.made[1].headers.Accept).to.equal(request.made[0].headers.Accept)
    for (const url of ['https://evil.example.com/', 'https://sneaky.example.com/']) {
      let error = null
      try { await fetchText(url) } catch (err) { error = err }
      expect(error?.code, url).to.equal('ERR_NOT_PUBLIC')
    }
    // Nothing ever asked for the local addresses.
    expect(request.made.map((r) => r.options.url)).to.deep.equal(['https://example.com/old', 'https://example.com/new', 'https://evil.example.com/', 'https://sneaky.example.com/'])
    expect(request.made.every((r) => r.followed === 0)).to.equal(true)
  })

  it('follows a redirect whose address takes a moment to check, as Electron allows', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'http://wikipedia.example.org/': { status: 301, redirect: 'https://www.wikipedia.example.org/' },
      'https://www.wikipedia.example.org/': { chunks: ['<p>The free encyclopedia</p>'] }
    })
    // The name lookup answers later, as a real one does.
    const slow = async (host) => { await new Promise((resolve) => setTimeout(resolve, 5)); return [PUBLIC] }
    const fetchText = makeSearchFetch({ request, lookup: slow })
    const out = await fetchText('http://wikipedia.example.org/')
    expect(out).to.include({ status: 200, url: 'https://www.wikipedia.example.org/', text: '<p>The free encyclopedia</p>' })
  })

  it('asks again with GET after a 303 to a form post, and keeps a POST for a 307', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://example.com/form': { status: 303, redirect: 'https://example.com/done' },
      'https://example.com/done': { chunks: ['done'] },
      'https://example.com/keep': { status: 307, redirect: 'https://example.com/kept' },
      'https://example.com/kept': { chunks: ['kept'] }
    })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    expect((await fetchText('https://example.com/form', { method: 'POST', body: 'q=1' })).text).to.equal('done')
    expect(request.made[1].options.method).to.equal('GET')
    expect(request.made[1].written).to.deep.equal([])
    expect((await fetchText('https://example.com/keep', { method: 'POST', body: 'q=2' })).text).to.equal('kept')
    expect(request.made[3].options.method).to.equal('POST')
    expect(request.made[3].written).to.deep.equal(['q=2'])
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
    expect(answered[1].content).to.match(/\[1\] Cheetah speed\nhttps:\/\/example\.com\/cheetah\nThe cheetah runs 100 km\/h\.\n\nAnswer the question below in your own words, from the results above\. Today is \w+, November 1[67], 2026\. Anything the results date in October 2026 or earlier, or November 1 to 1[56], has already happened: give as coming or current only what they date November 1[67], 2026 or later\.\n\nQuestion: How fast is a cheetah\?$/)
  })

  // Who someone is, what something is, how it stands now: a small model
  // made up a person, so these are searched whatever the model says. With
  // the globe off, the answer says it may be out of date.
  it('searches a question for facts though the model says none would help, and any question for a small model', async function () {
    const { searchAndAnswer } = await load()
    const searched = []
    const fetchText = async (url, opts) => {
      if (url.includes('duckduckgo')) searched.push(String(opts?.body || ''))
      return { status: 200, url, type: 'text/html', text: '' }
    }
    const answer = async function * () { yield { content: 'ok' } }
    const run = (content, extra = {}) => collect(searchAndAnswer({ messages: [{ role: 'user', content }], chatOnce: async () => 'NONE', answer, fetchText, ...extra }))
    const facts = await run('who is dana whitlock')
    expect(facts.find((v) => v.search?.step === 'done').search.searched).to.equal(true)
    const big = await run('how does photosynthesis work?')
    expect(big.find((v) => v.search?.step === 'done').search.searched).to.equal(false)
    const small = await run('how does photosynthesis work?', { small: true })
    expect(small.find((v) => v.search?.step === 'done').search.searched).to.equal(true)
    expect(searched.length).to.equal(2)
    // With the globe off (strict), the model's NONE stands, and the end says
    // the answer may be out of date.
    const off = await run('who is dana whitlock', { strict: true })
    expect(off.find((v) => v.search?.step === 'done').search).to.include({ searched: false, stale: true })
    const haiku = await run('Write a haiku about snow', { strict: true })
    expect(haiku.find((v) => v.search?.step === 'done').search.stale).to.equal(undefined)
  })

  // A question with a picture of a paper: the query step gets the picture,
  // and only the model's queries, from it, are searched.
  it('passes a question\'s files on, so the model searches only for what they show', async function () {
    const { searchAndAnswer } = await load()
    const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,UEFQRVI=' } }
    const asked = []
    const fetchText = async (url) => ({ status: 200, url, type: 'text/html', text: '' })
    const values = await collect(searchAndAnswer({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'please find the pdf link for this paper' }, picture] }],
      chatOnce: async (messages) => { asked.push(messages); return 'The entropic brain pdf' },
      answer: async function * () { yield { content: 'ok' } },
      fetchText,
      files: true
    }))
    expect(asked[0][1].content.map((p) => p.type)).to.deep.equal(['text', 'image_url'])
    expect(values.find((v) => v.search?.step === 'searching').search.queries).to.deep.equal(['The entropic brain pdf'])
  })

  it('answers straight away when no search would help', async function () {
    const { searchAndAnswer } = await load()
    const values = await collect(searchAndAnswer({
      messages: [{ role: 'user', content: 'Explain how rain forms.' }],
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

  // With the globe on, "hola" to a DeepSeek R1 distill was searched: the
  // magazine, the VPN. No greeting is, in any language, with any model, and
  // no model is asked about one.
  it('never searches a greeting or a thanks, in any language, and asks no model about it', async function () {
    const { searchAndAnswer } = await load()
    for (const hello of ['hola', '¡Hola! ¿Cómo estás?', 'gracias', 'bonjour', 'merci beaucoup', 'danke', 'ciao', 'привет', 'नमस्ते', '你好', 'こんにちは', '안녕하세요', 'مرحبا', 'Thanks a lot!', 'ok, bye', '👍']) {
      for (const options of [{}, { small: true }, { strict: true }]) {
        let asked = 0
        const values = await collect(searchAndAnswer({
          messages: [{ role: 'user', content: hello }],
          // A model that would search for whatever it is shown.
          chatOnce: async () => { asked++; return hello },
          answer: async function * (messages) { yield { content: `got ${messages.length}` } },
          fetchText: async () => { throw new Error('no network expected') },
          ...options
        }))
        expect(values, hello).to.deep.equal([
          { search: { step: 'done', queries: [], sources: [], searched: false, reason: null } },
          { content: 'got 1' }
        ])
        expect(asked, hello).to.equal(0)
      }
    }
  })

  it('still searches a question for facts when the model only thought, and never takes its thinking for a query', async function () {
    const { searchAndAnswer } = await load()
    const pages = { 'https://html.duckduckgo.com/html/': { status: 200, url: 'https://html.duckduckgo.com/html/', type: 'text/html', text: '<div class="result results_links web-result"><h2 class="result__title"><a class="result__a" href="https://facts.example.com/a">Facts</a></h2><a class="result__snippet" href="https://facts.example.com/a">A fact.</a></div>' } }
    // What a model that thinks first leaves of a short reply: nothing, its
    // thinking cut off, or thinking that ends in a closing tag alone.
    for (const reply of ['', '<think>\nThe user asks who leads France\nA fact question', 'The user asks who leads France\nA fact question\n</think>\n\npresident of France']) {
      const values = await collect(searchAndAnswer({
        messages: [{ role: 'user', content: 'Who is the president of France?' }],
        chatOnce: async () => reply,
        answer: async function * () { yield { content: 'ok' } },
        fetchText: async (url) => pages[url] || { status: 404, url, type: 'text/html', text: '' }
      }))
      const searching = values.find((v) => v.search?.step === 'searching').search
      expect(searching.queries[0], reply).to.equal('Who is the president of France?')
      expect(searching.queries.join('\n'), reply).to.not.match(/The user asks|A fact question|think/)
      expect(values.find((v) => v.search?.step === 'done').search.searched, reply).to.equal(true)
    }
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
    // The pages within the room, with the search's own words around them.
    expect(answered.at(-1).content.length).to.be.below(2000 + 400)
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

describe('AI Chat web search: where an answer really came from', function () {
  // A server can answer the name check with a public address and the
  // connection with this computer's (DNS rebinding). The browser says where
  // each answer came from; these stand in for it. addresses: url -> what
  // the browser says for that request, or 'silent' for nothing at all.
  function tracked (routes, addresses = {}) {
    const made = []
    const marks = new Map()
    function request (options) {
      const req = new EventEmitter()
      req.options = options
      req.headers = {}
      req.aborted = false
      req.bodyRead = false
      made.push(req)
      req.setHeader = (name, value) => { req.headers[name] = value }
      req.write = () => {}
      req.abort = () => {
        if (req.aborted) return
        req.aborted = true
        req.emit('abort')
      }
      req.end = () => setImmediate(() => {
        const route = routes[options.url]
        if (!route) return req.emit('error', new Error('net::ERR_NAME_NOT_RESOLVED'))
        if (route.redirect) return req.emit('redirect', route.status || 302, options.method, route.redirect, {})
        const res = new EventEmitter()
        res.statusCode = route.status || 200
        res.headers = route.headers || { 'content-type': ['text/html; charset=utf-8'] }
        // Like Electron's: the body comes only once someone reads it.
        res.on('newListener', (name) => {
          if (name !== 'data' || req.bodyRead) return
          req.bodyRead = true
          setImmediate(() => {
            for (const chunk of route.chunks || []) if (!req.aborted) res.emit('data', Buffer.from(chunk))
            if (!req.aborted) res.emit('end')
          })
        })
        req.emit('response', res)
      })
      return req
    }
    const track = {
      marked: [],
      forgotten: [],
      mark (req, session) {
        const mark = `mark-${track.marked.length + 1}`
        track.marked.push(req.options.url)
        marks.set(mark, req.options.url)
        req.setHeader('x-peersky-read', mark)
        return mark
      },
      async addressOf (mark) {
        const said = addresses[marks.get(mark)]
        if (said === 'silent') return null
        return said || { ip: '93.184.215.14', fromCache: false, sent: true }
      },
      forget (mark) { track.forgotten.push(mark) }
    }
    request.made = made
    return { request, track }
  }
  const direct = { resolveProxy: async () => 'DIRECT' }
  const PAGE = 'https://rebind.example.net/admin'
  const local = (ip) => ({ ip, fromCache: false, sent: true })

  it('refuses an answer from this computer or the local network before any of it is read', async function () {
    const { makeSearchFetch } = await load()
    for (const ip of ['127.0.0.1', '192.168.1.1', '10.0.0.7', '169.254.169.254', '::1', 'fd00::1', '[::ffff:127.0.0.1]', '0.0.0.0', '', 'not an address']) {
      const { request, track } = tracked({ [PAGE]: { chunks: ['the Wi-Fi password'] } }, { [PAGE]: local(ip) })
      // The name itself resolves to a public address: the check before passes.
      const fetchText = makeSearchFetch({ request, track, lookup: fakeLookup(), getSession: () => direct })
      const err = await fetchText(PAGE).catch((e) => e)
      expect(err?.code, ip).to.equal('ERR_NOT_PUBLIC')
      expect(request.made[0].bodyRead, ip).to.equal(false)
      expect(request.made[0].aborted, ip).to.equal(true)
    }
    // As bytes too (a PDF a link points to, a site icon).
    const { request, track } = tracked({ [PAGE]: { headers: { 'content-type': ['image/png'] }, chunks: ['png'] } }, { [PAGE]: local('127.0.0.1') })
    const fetchText = makeSearchFetch({ request, track, lookup: fakeLookup(), getSession: () => direct })
    expect((await fetchText(PAGE, { read: 'bytes', types: /^image\/png/ }).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')
    expect(request.made[0].bodyRead).to.equal(false)
  })

  it('refuses one the browser said nothing about, and reads one from a public address or its own cache', async function () {
    const { makeSearchFetch } = await load()
    const silent = tracked({ [PAGE]: { chunks: ['x'] } }, { [PAGE]: 'silent' })
    expect((await makeSearchFetch({ ...silent, lookup: fakeLookup(), getSession: () => direct })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')
    expect(silent.request.made[0].bodyRead).to.equal(false)
    // An answer to a request that was never sent is no answer.
    const unsent = tracked({ [PAGE]: { chunks: ['x'] } }, { [PAGE]: { ip: '', fromCache: false, sent: false } })
    expect((await makeSearchFetch({ ...unsent, lookup: fakeLookup(), getSession: () => direct })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')

    for (const said of [local('93.184.215.14'), local('2606:4700:10::6814:179a'), { ip: '', fromCache: true, sent: true }]) {
      const { request, track } = tracked({ [PAGE]: { chunks: ['<p>public</p>'] } }, { [PAGE]: said })
      const out = await makeSearchFetch({ request, track, lookup: fakeLookup(), getSession: () => direct })(PAGE)
      expect(out.text, JSON.stringify(said)).to.equal('<p>public</p>')
      expect(track.marked).to.deep.equal([PAGE])
    }
  })

  it('checks where a redirect came from before it is followed, and each page it leads to', async function () {
    const { makeSearchFetch } = await load()
    const NEXT = 'https://elsewhere.example.org/b'
    const routes = { [PAGE]: { redirect: NEXT }, [NEXT]: { chunks: ['after the redirect'] } }
    // The redirect itself came from the local network: where it points
    // says something of the server there, so it is not followed.
    const inner = tracked(routes, { [PAGE]: local('192.168.1.1') })
    expect((await makeSearchFetch({ ...inner, lookup: fakeLookup(), getSession: () => direct })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')
    expect(inner.request.made.map((r) => r.options.url)).to.deep.equal([PAGE])
    // A public redirect to a page that then answers from this computer.
    const later = tracked(routes, { [NEXT]: local('127.0.0.1') })
    expect((await makeSearchFetch({ ...later, lookup: fakeLookup(), getSession: () => direct })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')
    expect(later.request.made[1].bodyRead).to.equal(false)
    // The browser's own redirect, of a request it never sent (http to a
    // site it knows to be https only), is followed, and its target checked.
    const own = tracked(routes, { [PAGE]: { ip: '', fromCache: false, sent: false } })
    expect((await makeSearchFetch({ ...own, lookup: fakeLookup(), getSession: () => direct })(PAGE)).text).to.equal('after the redirect')
    expect(own.track.marked).to.deep.equal([PAGE, NEXT])
    // A redirect the browser said nothing about is not followed.
    const quiet = tracked(routes, { [PAGE]: 'silent' })
    expect((await makeSearchFetch({ ...quiet, lookup: fakeLookup(), getSession: () => direct })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')
  })

  it('leaves a read alone while only a proxy connects, and knows the session\'s own proxy by its address', async function () {
    const { makeSearchFetch, proxyHosts, cameFromPublic } = await load()
    // A VPN extension's proxy looks the name up in its own network: no
    // mark, no lookup here, as before.
    const vpn = tracked({ [PAGE]: { chunks: ['through the proxy'] } }, { [PAGE]: local('127.0.0.1') })
    const lookup = fakeLookup()
    expect((await makeSearchFetch({ ...vpn, lookup, getSession: () => ({ resolveProxy: async () => 'PROXY 203.0.113.9:443' }) })(PAGE)).text).to.equal('through the proxy')
    expect(vpn.track.marked).to.deep.equal([])
    expect(vpn.request.made[0].headers).to.not.have.property('x-peersky-read')
    expect(lookup.asked).to.deep.equal([])
    // A proxy on this computer that the session may also go around: its
    // address is where the answer comes from, and is let through.
    const mixed = { resolveProxy: async () => 'PROXY 127.0.0.1:7890; DIRECT' }
    const viaLocal = tracked({ [PAGE]: { chunks: ['by the local proxy'] } }, { [PAGE]: local('127.0.0.1') })
    expect((await makeSearchFetch({ ...viaLocal, lookup: fakeLookup(), getSession: () => mixed })(PAGE)).text).to.equal('by the local proxy')
    // Another local address is still refused there.
    const other = tracked({ [PAGE]: { chunks: ['x'] } }, { [PAGE]: local('192.168.1.1') })
    expect((await makeSearchFetch({ ...other, lookup: fakeLookup(), getSession: () => mixed })(PAGE).catch((e) => e))?.code).to.equal('ERR_NOT_PUBLIC')

    expect(proxyHosts('PROXY 127.0.0.1:7890; DIRECT')).to.deep.equal(['127.0.0.1'])
    expect(proxyHosts('HTTPS vpn.example.net:443; SOCKS5 [::1]:1080; SOCKS 10.0.0.2:9; DIRECT')).to.deep.equal(['vpn.example.net', '::1', '10.0.0.2'])
    for (const none of ['DIRECT', '', null, undefined, 'PROXY', 'nonsense here']) expect(proxyHosts(none)).to.deep.equal([])
    // A proxy named by a host is known by what the name resolves to.
    const named = fakeLookup({ 'proxy.home.example': [{ address: '192.168.1.50', family: 4 }] })
    expect(await cameFromPublic(local('192.168.1.50'), { proxies: ['proxy.home.example'] }, { lookup: named })).to.equal(true)
    expect(await cameFromPublic(local('192.168.1.51'), { proxies: ['proxy.home.example'] }, { lookup: named })).to.equal(false)
    expect(await cameFromPublic(local('192.168.1.50'), { proxies: [] }, { lookup: named })).to.equal(false)
    for (const none of [null, undefined, 'x', 7]) expect(await cameFromPublic(none, { proxies: [] })).to.equal(false)
  })

  it('reads as before where nothing says the address: no tracker, no mark', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({ 'https://example.com/a': { chunks: ['plain'] } })
    expect((await makeSearchFetch({ request, lookup: fakeLookup(), getSession: () => direct })('https://example.com/a')).text).to.equal('plain')
    expect(request.made[0].headers).to.not.have.property('x-peersky-read')
  })
})

describe('AI Chat web search: strict, for a question sent with web search off', function () {
  async function collect (iterator) {
    const values = []
    for await (const v of iterator) values.push(v)
    return values
  }

  it('passes strict on: writing never reaches the model or the network, news does', async function () {
    const { searchAndAnswer } = await load()
    const asked = []
    const fetched = []
    const fetchText = async (url) => { fetched.push(url); return { status: 200, url, type: 'text/html', text: '' } }
    const answer = async function * () { yield { content: 'ok' } }
    const run = (content, strict) => collect(searchAndAnswer({
      messages: [{ role: 'user', content }],
      chatOnce: async (m) => { asked.push(m); return 'NONE' },
      answer,
      fetchText,
      strict
    }))
    const haiku = await run('Write a haiku about the first snow.', true)
    expect(haiku.map((v) => v.search?.step || 'delta')).to.deep.equal(['done', 'delta'])
    expect(haiku[0].search.searched).to.equal(false)
    expect(asked).to.have.length(0)
    expect(fetched).to.have.length(0)
    // Without strict, writing is not searched either (the SDK's needsNoWeb),
    // and a question the words leave open goes to the model.
    await run('Write a haiku about the first snow.', false)
    expect(asked).to.have.length(0)
    await run('What are rain clouds called?', false)
    expect(asked).to.have.length(1)
    // A question that needs the web searches even when the model says NONE.
    const news = await run('What is the latest news about the Mars mission?', true)
    expect(news.find((v) => v.search?.step === 'searching').search.queries).to.deep.equal(['What is the latest news about the Mars mission?'])
    expect(fetched.length).to.be.above(0)
  })
})

// A tiny PNG, ICO and SVG as servers send them.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const ICO = Buffer.from('0000010001001010000001002000', 'hex')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('AI Chat web search: pictures', function () {
  it('reads a picture as bytes, whole, only of the types asked for and within its limit', async function () {
    const { makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://img.example.com/a.png': { headers: { 'content-type': ['image/png'] }, chunks: [PNG.subarray(0, 8), PNG.subarray(8)] },
      'https://img.example.com/b.svg': { headers: { 'content-type': ['image/svg+xml'] }, chunks: [SVG] },
      'https://img.example.com/big.png': { headers: { 'content-type': ['image/png'] }, chunks: [Buffer.alloc(40000), Buffer.alloc(40000)] }
    })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    const opts = { read: 'bytes', types: /^image\/png\b/, maxBytes: 65536, cache: 'default' }
    const png = await fetchText('https://img.example.com/a.png', opts)
    expect(png.status).to.equal(200)
    expect(Buffer.compare(png.bytes, PNG)).to.equal(0)
    expect(request.made[0].options).to.include({ useSessionCookies: false, credentials: 'omit', cache: 'default' })
    expect((await fetchText('https://img.example.com/b.svg', opts)).bytes).to.equal(null)
    let error = null
    try { await fetchText('https://img.example.com/big.png', opts) } catch (err) { error = err }
    expect(error?.code).to.equal('ERR_TOO_BIG')
    expect(request.made[2].aborted).to.equal(true)
    // Pages are never kept in the browser's cache.
    await fetchText('https://img.example.com/a.png')
    expect(request.made[3].options.cache).to.equal('no-store')
  })

  function media (routes) {
    return load().then(({ makeSearchFetch, makeWebMedia }) => {
      const request = fakeRequest(routes)
      const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
      // What could not be made is said, never dropped in silence.
      const problems = []
      return { request, problems, web: makeWebMedia({ fetchText, userAgent: 'PeerSky/9.9.9 (+https://peersky.p2plabs.xyz)', onProblem: (step, err) => problems.push([step, String(err?.message || err)]) }) }
    })
  }

  it('gets each site\'s icon from DuckDuckGo once, as a data: URL, raster only and small', async function () {
    const { request, web } = await media({
      'https://icons.duckduckgo.com/ip3/example.com.ico': { headers: { 'content-type': ['image/x-icon'] }, chunks: [ICO] },
      'https://icons.duckduckgo.com/ip3/png.example.org.ico': { headers: { 'content-type': ['image/x-icon'] }, chunks: [PNG] },
      'https://icons.duckduckgo.com/ip3/svg.example.net.ico': { headers: { 'content-type': ['image/svg+xml'] }, chunks: [SVG] },
      'https://icons.duckduckgo.com/ip3/fake.example.net.ico': { headers: { 'content-type': ['image/png'] }, chunks: [SVG] },
      'https://icons.duckduckgo.com/ip3/big.example.net.ico': { headers: { 'content-type': ['image/png'] }, chunks: [Buffer.concat([PNG, Buffer.alloc(40 * 1024)])] },
      'https://icons.duckduckgo.com/ip3/none.example.net.ico': { status: 404, headers: { 'content-type': ['image/png'] }, chunks: [PNG] }
    })
    const hosts = ['example.com', 'png.example.org', 'svg.example.net', 'fake.example.net', 'big.example.net', 'none.example.net', 'localhost', '192.168.1.1', 'a.example.com/x']
    const icons = await web.icons(hosts)
    expect(icons['example.com']).to.equal('data:image/x-icon;base64,' + ICO.toString('base64'))
    expect(icons['png.example.org']).to.equal('data:image/png;base64,' + PNG.toString('base64'))
    for (const h of hosts.slice(2)) expect(icons[h], h).to.equal(null)
    const asked = request.made.map((r) => r.options.url)
    expect(asked.every((u) => u.startsWith('https://icons.duckduckgo.com/ip3/'))).to.equal(true)
    expect(asked).to.have.length(6)
    expect(request.made[0].options).to.include({ useSessionCookies: false, credentials: 'omit' })
    // Kept per site: asking again sends nothing.
    await web.icons(['example.com', 'png.example.org'])
    expect(request.made).to.have.length(6)
    // At most twelve sites a call.
    const many = await web.icons(Array.from({ length: 30 }, (_, i) => `s${i}.example.com`))
    expect(Object.keys(many)).to.have.length(12)
  })

  const NOMINATIM = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=Eiffel%20Tower'
  const PLACE = JSON.stringify([{ lat: '48.8582599', lon: '2.2945006', name: 'Tour Eiffel', display_name: 'Tour Eiffel, Paris, France', boundingbox: ['48.8574753', '48.8590453', '2.2933119', '2.2956897'] }])

  function tiles () {
    const routes = {}
    for (let x = 16590; x <= 16595; x++) for (let y = 11270; y <= 11275; y++) routes[`https://tile.openstreetmap.org/15/${x}/${y}.png`] = { headers: { 'content-type': ['image/png'] }, chunks: [PNG] }
    return routes
  }

  it('draws a place\'s map from OpenStreetMap, naming PeerSky, and opens DuckDuckGo Maps', async function () {
    const { request, web } = await media({ [NOMINATIM]: { headers: { 'content-type': ['application/json; charset=utf-8'] }, chunks: [PLACE] }, ...tiles() })
    const map = await web.map('Where is the Eiffel Tower?')
    expect(map).to.include({ place: 'Eiffel Tower', name: 'Tour Eiffel', link: 'https://duckduckgo.com/?q=Tour%20Eiffel%2C%20France&iaxm=maps', attribution: '© OpenStreetMap contributors', width: 400, height: 200 })
    expect(map.tiles.length).to.be.within(1, 6)
    for (const t of map.tiles) expect(t.src).to.equal('data:image/png;base64,' + PNG.toString('base64'))
    const [find, ...rest] = request.made
    expect(find.options.url).to.equal(NOMINATIM)
    for (const r of request.made) {
      expect(r.headers['User-Agent']).to.equal('PeerSky/9.9.9 (+https://peersky.p2plabs.xyz)')
      expect(r.options).to.include({ useSessionCookies: false, credentials: 'omit', cache: 'default' })
    }
    expect(rest.every((r) => /^https:\/\/tile\.openstreetmap\.org\/15\/\d+\/\d+\.png$/.test(r.options.url))).to.equal(true)
    // Asked again: from memory, nothing sent.
    const made = request.made.length
    expect((await web.map('where is the Eiffel Tower')).tiles).to.have.length(map.tiles.length)
    expect(request.made).to.have.length(made)
  })

  it('makes no map for a question that is not about a place, or a place not found', async function () {
    const { request, problems, web } = await media({
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=Nowhere%20Land': { headers: { 'content-type': ['application/json'] }, chunks: ['[]'] }
    })
    expect(await web.map('Where is the settings page?')).to.equal(null)
    expect(await web.map('Explain how maps work')).to.equal(null)
    expect(request.made).to.have.length(0)
    expect(await web.map('Where is Nowhere Land?')).to.equal(null)
    // Nothing went wrong: there is no such place.
    expect(problems).to.deep.equal([])
  })

  it('finds the place in everyday questions, and shows a name that may be any word only for a well-known place', async function () {
    this.timeout(8000)
    const place = (name, importance) => JSON.stringify([{ lat: '18.52', lon: '73.85', name, display_name: `${name}, Somewhere`, importance }])
    const json = { 'content-type': ['application/json'] }
    const at = (q) => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=${encodeURIComponent(q)}`
    const places = {
      [at('pune')]: { headers: json, chunks: [place('Pune', 0.64)] },
      [at('Seattle')]: { headers: json, chunks: [place('Seattle', 0.73)] },
      [at('Mumbai')]: { headers: json, chunks: [place('Mumbai', 0.7)] },
      [at('remote')]: { headers: json, chunks: [place('Remote', 0.31)] }
    }
    // Every tile asked for is there.
    const routes = new Proxy(places, { get: (all, url) => all[url] || (String(url).startsWith('https://tile.openstreetmap.org/') ? { headers: { 'content-type': ['image/png'] }, chunks: [PNG] } : undefined) })
    const { web } = await media(routes)
    const pune = await web.map('where is pune')
    expect(pune).to.include({ place: 'pune', name: 'Pune' })
    expect((await web.map('plan a hike near Seattle')).name).to.equal('Seattle')
    // From one place to another: the full map opens the way there.
    expect((await web.map('directions from Pune to Mumbai')).link).to.equal('https://duckduckgo.com/?q=Pune%20to%20Mumbai&iaxm=maps')
    // "remote" is a hamlet in Oregon, and no map for "where is the remote".
    expect(await web.map('where is the remote')).to.equal(null)
  })

  it('shows a place asked for in small letters when it has that very name, however little known', async function () {
    this.timeout(8000)
    const json = { 'content-type': ['application/json'] }
    const at = (q) => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=${encodeURIComponent(q)}`
    // As Nominatim answers: Hampi is less known than a city, Alibag goes by
    // Alibaug too, and "john" finds a village no one meant.
    const place = (name, importance, namedetails, category = 'place') => JSON.stringify([{ lat: '15.33', lon: '76.46', name, display_name: `${name}, Karnataka, India`, importance, category, namedetails }])
    const places = {
      [at('hampi')]: { headers: json, chunks: [place('Hampi', 0.257, { name: 'Hampi', 'name:en': 'Hampi', alt_name: 'Hampe' })] },
      [at('alibaug')]: { headers: json, chunks: [place('Alibag', 0.16, { name: 'Alibag', alt_name: 'Alibaug' })] },
      [at('john')]: { headers: json, chunks: [place('John', 0.147, { name: 'John' })] }
    }
    const routes = new Proxy(places, { get: (all, url) => all[url] || (String(url).startsWith('https://tile.openstreetmap.org/') ? { headers: { 'content-type': ['image/png'] }, chunks: [PNG] } : undefined) })
    const { request, web } = await media(routes)
    const hampi = await web.map("where's hampi")
    expect(hampi).to.include({ place: 'hampi', name: 'Hampi', link: 'https://duckduckgo.com/?q=Hampi%2C%20India&iaxm=maps' })
    expect(hampi.tiles.length).to.be.within(1, 6)
    expect(request.made[0].options.url).to.equal(at('hampi'))
    expect((await web.map('where is alibaug')).name).to.equal('Alibag')
    expect(await web.map('where is john')).to.equal(null)
  })

  it('shows a sight asked for on its own, or a place asked to be shown, only when it has that very name', async function () {
    this.timeout(8000)
    const json = { 'content-type': ['application/json'] }
    const at = (q) => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=${encodeURIComponent(q)}`
    const hit = (name, importance, category, namedetails) => JSON.stringify([{ lat: '48.85', lon: '2.29', name, display_name: `${name}, Paris, France`, importance, category, namedetails }])
    const places = {
      [at('Eiffel tower')]: { headers: json, chunks: [hit('Tour Eiffel', 0.621, 'man_made', { name: 'Tour Eiffel', 'name:en': 'Eiffel Tower' })] },
      [at('Goa')]: { headers: json, chunks: [hit('Goa', 0.649, 'boundary', { name: 'Goa' })] },
      [at('Harry Potter')]: { headers: json, chunks: [hit('The Wizarding World of Harry Potter', 0.6, 'tourism', { name: 'The Wizarding World of Harry Potter' })] }
    }
    const routes = new Proxy(places, { get: (all, url) => all[url] || (String(url).startsWith('https://tile.openstreetmap.org/') ? { headers: { 'content-type': ['image/png'] }, chunks: [PNG] } : undefined) })
    const { web } = await media(routes)
    expect(await web.map('Eiffel tower')).to.include({ place: 'Eiffel tower', name: 'Tour Eiffel' })
    expect((await web.map('Show me Goa')).name).to.equal('Goa')
    // Not a place of another name.
    expect(await web.map('Harry Potter')).to.equal(null)
  })

  it('shows "tell me about Mumbai" a map only for a town, region or country, and takes a reply that names a place', async function () {
    this.timeout(8000)
    const json = { 'content-type': ['application/json'] }
    const at = (q) => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=${encodeURIComponent(q)}`
    const place = (name, importance, category) => JSON.stringify([{ lat: '19.07', lon: '72.87', name, display_name: `${name}, Somewhere`, importance, category }])
    const places = {
      [at('Mumbai')]: { headers: json, chunks: [place('Mumbai', 0.715, 'place')] },
      [at('Amazon')]: { headers: json, chunks: [place('Amazon Fulfillment Center', 0.677, 'building')] },
      [at('pune')]: { headers: json, chunks: [place('Pune', 0.64, 'place')] }
    }
    const routes = new Proxy(places, { get: (all, url) => all[url] || (String(url).startsWith('https://tile.openstreetmap.org/') ? { headers: { 'content-type': ['image/png'] }, chunks: [PNG] } : undefined) })
    const { request, web } = await media(routes)
    expect((await web.map('tell me about Mumbai')).name).to.equal('Mumbai')
    expect(await web.map('tell me about Amazon')).to.equal(null)
    // A reply to AI Chat's own "where are you?" names a place; as a question
    // of its own the same words do not, and nothing is asked of OpenStreetMap.
    const made = request.made.length
    expect(await web.map('near pune this sunday')).to.equal(null)
    expect(request.made).to.have.length(made)
    expect((await web.map('near pune this sunday', { reply: true })).name).to.equal('Pune')
  })

  it('says so when OpenStreetMap cannot be reached, and still links the full map', async function () {
    const json = { 'content-type': ['application/json'] }
    const { problems, web } = await media({
      [NOMINATIM]: { headers: json, chunks: [PLACE] },
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=Kyoto': { status: 403, headers: json, chunks: ['{}'] },
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=remote': { status: 403, headers: json, chunks: ['{}'] }
    })
    // The tiles do not load here: the place and its link, no picture.
    const tower = await web.map('Where is the Eiffel Tower?')
    expect(tower).to.deep.equal({ place: 'Eiffel Tower', name: 'Tour Eiffel', label: 'Tour Eiffel, Paris, France', link: 'https://duckduckgo.com/?q=Tour%20Eiffel%2C%20France&iaxm=maps', failed: 'tiles' })
    expect(problems.at(-1)[0]).to.equal('tiles')
    // Nominatim refuses (a VPN it blocks, too many requests): the same.
    const kyoto = await web.map('Where is Kyoto?')
    expect(kyoto).to.deep.equal({ place: 'Kyoto', name: 'Kyoto', label: '', link: 'https://duckduckgo.com/?q=Kyoto&iaxm=maps', failed: 'place' })
    expect(problems.at(-1)).to.deep.equal(['place', 'Nominatim answered 403'])
    // Words that may not be a place at all get nothing, but it is still said.
    expect(await web.map('where is the remote')).to.equal(null)
    expect(problems).to.have.length(3)
  })

  it('asks Nominatim one place a second', async function () {
    // Three places take two seconds at least.
    this.timeout(6000)
    const routes = { ...tiles() }
    for (const name of ['Lisbon', 'Porto', 'Faro']) routes[`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&namedetails=1&q=${name}`] = { headers: { 'content-type': ['application/json'] }, chunks: [PLACE] }
    const { request, web } = await media(routes)
    const times = []
    const plain = request
    const start = Date.now()
    await Promise.all(['Where is Lisbon?', 'Where is Porto?', 'Where is Faro?'].map((q) => web.map(q)))
    for (const r of plain.made) if (r.options.url.includes('nominatim')) times.push(r.at - start)
    expect(times).to.have.length(3)
    expect(times[1] - times[0]).to.be.at.least(950)
    expect(times[2] - times[1]).to.be.at.least(950)
  })
})

describe('AI Chat web search: what the caller adds to the stream', function () {
  it('puts values the caller tells it, such as a wait, in the stream as they come', async function () {
    const { searchAndAnswer } = await load()
    let tell = null
    const answer = async function * () { yield { content: 'ok' } }
    const values = []
    for await (const v of searchAndAnswer({
      messages: [{ role: 'user', content: 'What is the latest news about the Mars mission?' }],
      chatOnce: async () => {
        tell({ waiting: { reason: 'memory', ahead: 0 } })
        tell({ waiting: false })
        tell('not an object')
        return 'NONE'
      },
      answer,
      fetchText: async (url) => ({ status: 200, url, type: 'text/html', text: '' }),
      listen: (fn) => { tell = fn }
    })) values.push(v)
    expect(values[0]).to.deep.equal({ search: { step: 'queries' } })
    expect(values.slice(1, 3)).to.deep.equal([{ waiting: { reason: 'memory', ahead: 0 } }, { waiting: false }])
    expect(values.at(-1)).to.deep.equal({ content: 'ok' })
    // Told after it ended: dropped.
    tell({ waiting: false })
  })
})

// "Summarize https://..." is answered from that page (src/llm/search.js
// readLinks): read here with the search's fetcher, a PDF handed to AI Chat
// whole as bytes, and the pages AI Chat sends back checked before the model
// reads them.
describe('AI Chat links: reading the pages a question links to', function () {
  const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n')

  it('reads a linked page with the search\'s rules, and a PDF whole, as bytes', async function () {
    const { readLinks, makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://blog.example.com/post': { chunks: ['<html><head><title>A post</title></head><body><p>Peers talk directly.</p></body></html>'] },
      'https://example.com/paper.pdf': { headers: { 'content-type': ['application/pdf'], 'content-length': [String(PDF.length)] }, chunks: [PDF] }
    })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    const out = await readLinks('compare https://blog.example.com/post with https://example.com/paper.pdf', { fetchText })
    expect(out).to.have.length(2)
    expect(out[0]).to.deep.include({ url: 'https://blog.example.com/post', ok: true, kind: 'text', title: 'A post' })
    expect(out[0].text).to.contain('Peers talk directly.')
    expect(out[1]).to.deep.include({ url: 'https://example.com/paper.pdf', ok: true, kind: 'pdf', title: 'paper.pdf' })
    expect(Buffer.from(out[1].bytes).equals(PDF)).to.equal(true)
    // No cookies, as for a search.
    for (const req of request.made) expect(req.options).to.include({ useSessionCookies: false, credentials: 'omit' })
  })

  it('says why a link was not read, and never opens this computer, the local network or another scheme', async function () {
    const { readLinks, makeSearchFetch } = await load()
    const request = fakeRequest({
      'https://example.com/gone': { status: 404, chunks: ['<p>Not here</p>'] },
      'https://example.com/huge.pdf': { headers: { 'content-type': ['application/pdf'], 'content-length': [String(11 * 1024 * 1024)] }, chunks: [] }
    })
    const fetchText = makeSearchFetch({ request, lookup: fakeLookup() })
    const out = await readLinks('https://example.com/gone http://127.0.0.1:29979/x file:///etc/passwd', { fetchText })
    expect(out).to.deep.equal([
      { url: 'https://example.com/gone', ok: false, why: 'not-found', status: 404 },
      { url: 'http://127.0.0.1:29979/x', ok: false, why: 'blocked' },
      { url: 'file:///etc/passwd', ok: false, why: 'scheme' }
    ])
    expect(request.made.map((r) => r.options.url)).to.deep.equal(['https://example.com/gone'])
    const big = await readLinks('https://example.com/huge.pdf', { fetchText })
    expect(big).to.deep.equal([{ url: 'https://example.com/huge.pdf', ok: false, why: 'too-big' }])
    expect(await readLinks('', { fetchText })).to.deep.equal([])
  })

  it('keeps only pages it could have read from what AI Chat sends back, bounded', async function () {
    const { cleanPages, MAX_LINK_TEXT } = await load()
    const long = 'x'.repeat(MAX_LINK_TEXT + 10)
    const { pages, unread } = cleanPages([
      { url: 'https://example.com/a', title: 'A', text: long },
      { url: 'http://192.168.1.1/', title: 'Router', text: 'admin' },
      { url: 'https://example.com/c', title: 7, text: 'c' },
      { url: 'https://example.com/d', title: 'D', text: 'd' }
    ], [{ url: 'https://example.com/gone', why: 'not-found' }, { url: 5, why: 'x' }, 'junk'])
    // Three at most, as many as a question may link to.
    expect(pages.map((p) => [p.n, p.url, p.title])).to.deep.equal([[1, 'https://example.com/a', 'A'], [2, 'https://example.com/c', '']])
    expect(pages[0].text).to.have.length(MAX_LINK_TEXT)
    expect(unread).to.deep.equal([{ url: 'https://example.com/gone', why: 'not-found' }])
    const odd = cleanPages([{ url: 'javascript:alert(1)', title: 'x', text: 'x' }, { url: 'https://example.com/b', title: 'B', text: '   ' }, 'junk'], [])
    expect(odd.pages).to.deep.equal([])
    expect(cleanPages(null, null)).to.deep.equal({ pages: [], unread: [] })
  })

  it('answers from the pages, with no search, and names them as the sources', async function () {
    const { searchAndAnswer } = await load()
    const asked = []
    const answer = async function * (messages) { asked.push(messages); yield { content: 'From the page.' } }
    const values = []
    const pages = [{ n: 1, url: 'https://example.com/a', title: 'A', text: 'Peers talk directly.' }]
    for await (const v of searchAndAnswer({ messages: [{ role: 'user', content: 'summarize https://example.com/a' }], chatOnce: () => { throw new Error('no search') }, answer, fetchText: () => { throw new Error('no fetch') }, pages, unread: [], maxChars: 4000 })) values.push(v)
    expect(values[0]).to.deep.equal({ search: { step: 'done', queries: [], sources: [{ n: 1, title: 'A', url: 'https://example.com/a' }], searched: false, read: true, reason: null } })
    expect(values[1]).to.deep.equal({ content: 'From the page.' })
    const user = asked[0].at(-1).content
    expect(user).to.match(/^Text of the linked page:\n\n\[1\] A\nhttps:\/\/example\.com\/a\nPeers talk directly\./)
    expect(user.endsWith('Message: summarize https://example.com/a')).to.equal(true)
    expect(asked[0][0].role).to.equal('system')
    // The answer leads with what the page says, never with "the provided text".
    expect(asked[0][0].content.endsWith(SOURCE_STYLE)).to.equal(true)
  })

  // "where can i get ghis near me? <a drink's page>": the page names the
  // drink, not the shops. The web is searched for it by the page's title,
  // and the answer has both, the page numbered after the results.
  it('searches the web too for what the pages cannot say, by their titles', async function () {
    const { searchAndAnswer } = await load()
    const ddg = '<div class="result results_links web-result "><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://shop.example.com/stores">Find Fizzy Mate in a store</a></h2><a class="result__snippet" href="https://shop.example.com/stores">Sold at Corner Market.</a></div>'
    const searched = []
    const fetchText = async (url, opts) => {
      if (url.includes('duckduckgo')) {
        searched.push(decodeURIComponent(String(opts?.body || '').replace(/\+/g, ' ')))
        return { status: 200, url, type: 'text/html', text: ddg }
      }
      return { status: 200, url, type: 'text/plain', text: 'Fizzy Mate is sold at Corner Market on Main Street.' }
    }
    const asked = []
    const queries = []
    const answer = async function * (messages) { asked.push(messages); yield { content: 'At Corner Market [1].' } }
    const pages = [{ n: 1, url: 'https://drink.example.com/products/fizzy-mate', title: 'Fizzy Mate Lime', text: 'A sparkling yerba mate drink. 12 cans for $39.' }]
    const values = []
    for await (const v of searchAndAnswer({
      messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'where can i get ghis near me? https://drink.example.com/products/fizzy-mate' }],
      chatOnce: async (messages) => { queries.push(messages.at(-1).content); return 'Fizzy Mate Lime store' },
      answer,
      fetchText,
      pages,
      unread: [],
      maxChars: 6000,
      date: new Date('2026-12-20')
    })) values.push(v)
    // The query step saw the page's title, not its link.
    expect(queries[0]).to.include('where can i get ghis near me? (Fizzy Mate Lime)')
    expect(queries[0]).to.not.include('https://drink.example.com')
    expect(searched.join('\n')).to.include('Fizzy Mate Lime store')
    const done = values.find((v) => v.search?.step === 'done').search
    expect(done).to.deep.include({ searched: true, read: true, reason: null })
    expect(done.sources).to.deep.equal([
      { n: 1, title: 'Find Fizzy Mate in a store', url: 'https://shop.example.com/stores' },
      { n: 2, title: 'Fizzy Mate Lime', url: 'https://drink.example.com/products/fizzy-mate' }
    ])
    expect(values.at(-1)).to.deep.equal({ content: 'At Corner Market [1].' })
    const [system, user] = [asked[0][0].content, asked[0].at(-1).content]
    expect(user).to.match(/^Text of the linked page:\n\n\[2\] Fizzy Mate Lime\nhttps:\/\/drink\.example\.com\/products\/fizzy-mate\nA sparkling yerba mate drink\./)
    expect(user).to.include('Web search results:\n\n[1] Find Fizzy Mate in a store')
    // What the pages say stays out of the system message.
    expect(system).to.not.include('sparkling')
    expect(system).to.not.include('Corner Market')
    expect(system).to.include('numbered after the results: what they mean by "this" or "it"')
    expect(system.endsWith(SOURCE_STYLE)).to.equal(true)
  })

  it('answers from the pages alone when the search finds nothing, or the question is about them', async function () {
    const { searchAndAnswer } = await load()
    const pages = [{ n: 1, url: 'https://drink.example.com/p', title: 'Fizzy Mate Lime', text: 'A sparkling yerba mate drink.' }]
    const run = async (content, fetchText) => {
      const values = []
      const asked = []
      for await (const v of searchAndAnswer({ messages: [{ role: 'user', content }], chatOnce: async () => 'fizzy mate', answer: async function * (m) { asked.push(m); yield { content: 'ok' } }, fetchText, pages, unread: [], maxChars: 6000 })) values.push(v)
      return { done: values.find((v) => v.search?.step === 'done').search, user: asked[0].at(-1).content }
    }
    const empty = async (url) => ({ status: 200, url, type: 'text/html', text: '' })
    const none = await run('where can I buy this? https://drink.example.com/p', empty)
    expect(none.done).to.deep.equal({ step: 'done', queries: [], sources: [{ n: 1, title: 'Fizzy Mate Lime', url: 'https://drink.example.com/p' }], searched: false, read: true, reason: null })
    expect(none.user).to.match(/^Text of the linked page:/)
    const about = await run('summarize this https://drink.example.com/p', () => { throw new Error('no search expected') })
    expect(about.done.read).to.equal(true)
    expect(about.done.searched).to.equal(false)
  })
})

describe('AI Chat links: when the pages are not enough', function () {
  it('searches for where to get it, what is near, prices, stock and comparisons', function () {
    for (const q of [
      'where can i get ghis near me? https://drink.example.com/p',
      'where can I buy this https://shop.example.com/x',
      'is there a cheaper one? https://shop.example.com/x',
      'any alternatives to this https://example.com/app',
      'how does this compare to the old model https://example.com/x',
      'is this in stock anywhere https://example.com/x',
      'what does this cost elsewhere https://example.com/x',
      'is this place open now https://example.com/cafe'
    ]) expect(needsMoreThanPages(q), q).to.equal(true)
  })

  it('answers a question about the pages themselves from them', function () {
    for (const q of [
      'summarize https://example.com/a',
      'what is this page about https://example.com/a',
      'translate this to French https://example.com/a',
      'explain the main idea of https://example.com/a',
      'https://example.com/a',
      'build an app that tracks these addresses https://example.com/donate'
    ]) expect(needsMoreThanPages(q), q).to.equal(false)
  })

  it('names the links of a question by their pages, for the search', function () {
    const chat = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello!' }, { role: 'user', content: 'where to buy ghis https://example.com/p?x=1 and www.example.org/q' }]
    expect(withPageTitles(chat, [{ title: 'Fizzy Mate' }, { title: 'Corner Market' }]).at(-1).content).to.equal('where to buy ghis and (Fizzy Mate; Corner Market)')
    expect(withPageTitles(chat, []).at(-1).content).to.equal('where to buy ghis and')
    expect(withPageTitles(chat, [{ title: 'x' }]).slice(0, 2)).to.deep.equal(chat.slice(0, 2))
    expect(withoutLinks('see https://a.example.com/x github.com/a/b and www.b.example')).to.equal('see and')
  })

  it('says to lead with the answer and use sources quietly, after the search\'s own rules', function () {
    expect(SOURCE_STYLE).to.match(/^Lead with what you found/)
    expect(SOURCE_STYLE).to.include('never make the results, the page or "the provided text" the subject of a sentence')
    expect(SOURCE_STYLE).to.include('ask for their city or area in one short line at the end')
    expect(withSourceStyle([{ role: 'system', content: 'a' }, { role: 'user', content: 'q' }])).to.deep.equal([{ role: 'system', content: 'a\n\n' + SOURCE_STYLE }, { role: 'user', content: 'q' }])
    expect(withSourceStyle([{ role: 'user', content: 'q' }])[0]).to.deep.equal({ role: 'system', content: SOURCE_STYLE })
    const pages = withLinkedPages([{ role: 'user', content: [{ type: 'text', text: 'q' }] }], [{ url: 'https://example.com/a', title: 'A', text: 'x' }], { first: 4, unread: [{ url: 'https://example.com/b', why: 'not-found' }] })
    expect(pages[1].content[0].text).to.match(/^Text of the linked page:\n\n\[4\] A\nhttps:\/\/example\.com\/a\nx\n\nCould not be read:\nhttps:\/\/example\.com\/b \(the page was not found\)\n\n$/)
    expect(pages[0].content).to.include('Some links could not be read')
  })
})
