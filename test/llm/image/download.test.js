// Pinned downloads for picture making (src/llm/image/download.js): sizes and
// checksums hold, a cut download carries on, and in the app every address on
// the way is checked before a request goes to it. The network is a fake.

import { expect } from 'chai'
import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { downloadFile, netGet, startAllowed } from '../../../src/llm/image/download.js'

const URL0 = 'https://huggingface.co/org/repo/resolve/0123456789abcdef0123456789abcdef01234567/model.gguf'
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const BODY = Buffer.from('0123456789'.repeat(1000))
const roomy = async () => ({ bavail: 1e9, bsize: 4096 })

// get() serving BODY: honours Range unless told not to, in chunks.
function fakeGet ({ body = BODY, ignoreRange = false, status = null, chunk = 1000, cutAt = null } = {}) {
  const calls = []
  async function get (url, { headers = {}, signal } = {}) {
    calls.push({ url, headers })
    if (status) return { status, headers: {}, body: [], abort () {} }
    const range = /^bytes=(\d+)-$/.exec(headers.Range || '')
    const from = range && !ignoreRange ? Number(range[1]) : 0
    const part = body.subarray(from)
    return {
      status: from ? 206 : 200,
      url,
      headers: { 'content-length': String(part.length), ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) },
      abort () {},
      body: {
        async * [Symbol.asyncIterator] () {
          for (let i = 0; i < part.length; i += chunk) {
            if (signal?.aborted) throw new Error('aborted')
            if (cutAt !== null && from + i >= cutAt) throw Object.assign(new Error('net::ERR_CONNECTION_RESET'), {})
            yield part.subarray(i, i + chunk)
          }
        }
      }
    }
  }
  get.calls = calls
  return get
}

describe('AI pictures: downloads', function () {
  let dir
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'peersky-image-dl-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const file = () => path.join(dir, 'm', 'model.gguf')
  const pin = (extra = {}) => ({ url: URL0, file: file(), bytes: BODY.length, sha256: sha(BODY), statfs: roomy, retryDelay: 1, ...extra })

  it('only starts at Hugging Face or GitHub over https', () => {
    expect(startAllowed(URL0)).to.equal(true)
    expect(startAllowed('https://github.com/leejet/stable-diffusion.cpp/releases/download/x/y.zip')).to.equal(true)
    expect(startAllowed('http://huggingface.co/x')).to.equal(false)
    expect(startAllowed('https://huggingface.co.example.com/x')).to.equal(false)
    expect(startAllowed('https://user:pw@huggingface.co/x')).to.equal(false)
    expect(startAllowed('https://huggingface.co:8443/x')).to.equal(false)
  })

  it('downloads, checks and names the file, with progress', async () => {
    const seen = []
    const get = fakeGet()
    await downloadFile({ ...pin(), get, onprogress: (p) => seen.push(p) })
    expect(await readFile(file())).to.deep.equal(BODY)
    expect(seen.at(-1)).to.deep.equal({ received: BODY.length, total: BODY.length })
    // Already there: nothing is fetched.
    await downloadFile({ ...pin(), get })
    expect(get.calls).to.have.length(1)
  })

  it('throws away a download that does not match its checksum', async () => {
    const err = await downloadFile({ ...pin({ sha256: 'f'.repeat(64) }), get: fakeGet() }).then(() => null, (e) => e)
    expect(err).to.have.property('code', 'ERR_CHECKSUM')
    expect(await stat(file()).catch(() => null)).to.equal(null)
    expect(await stat(file() + '.part').catch(() => null)).to.equal(null)
  })

  it('carries on from a part, and starts over when the server sends all of it', async () => {
    await mkdir(path.dirname(file()), { recursive: true })
    await writeFile(file() + '.part', BODY.subarray(0, 4000))
    const get = fakeGet()
    await downloadFile({ ...pin(), get })
    expect(get.calls[0].headers).to.deep.equal({ Range: 'bytes=4000-' })
    expect(await readFile(file())).to.deep.equal(BODY)

    await rm(file())
    await writeFile(file() + '.part', BODY.subarray(0, 4000))
    const whole = fakeGet({ ignoreRange: true })
    await downloadFile({ ...pin(), get: whole })
    expect(await readFile(file())).to.deep.equal(BODY)
  })

  it('tries again after a dropped connection, from where it was', async () => {
    let first = true
    const get = fakeGet({ cutAt: 6000 })
    const flaky = async (url, opts) => {
      if (first) { first = false; return get(url, opts) }
      return fakeGet()(url, opts)
    }
    await downloadFile({ ...pin(), get: flaky })
    expect(await readFile(file())).to.deep.equal(BODY)
  })

  it('refuses more bytes than pinned, a failing server, a full disk and a stop', async () => {
    const big = Buffer.concat([BODY, Buffer.from('extra')])
    expect(await downloadFile({ ...pin(), get: fakeGet({ body: big }) }).then(() => null, (e) => e.code)).to.equal('ERR_TOO_BIG')
    expect(await downloadFile({ ...pin(), get: fakeGet({ status: 404 }) }).then(() => null, (e) => e.code)).to.equal('ERR_HTTP')
    expect(await downloadFile({ ...pin(), get: fakeGet(), statfs: async () => ({ bavail: 1, bsize: 4096 }) }).then(() => null, (e) => e.code)).to.equal('ERR_NO_SPACE')
    const controller = new AbortController()
    controller.abort()
    expect(await downloadFile({ ...pin(), get: fakeGet(), signal: controller.signal }).then(() => null, (e) => e.code)).to.equal('ERR_ABORTED')
    expect(await downloadFile({ ...pin({ url: 'https://example.com/model.gguf' }), get: fakeGet() }).then(() => null, (e) => e.code)).to.equal('ERR_NOT_PUBLIC')
  })

  describe("in the app, on Electron's net", () => {
    // A fake net.request. routes: url -> { status, redirect, body }.
    function fakeRequest (routes) {
      const made = []
      function request (options) {
        const req = new EventEmitter()
        req.options = options
        req.headers = {}
        req.aborted = false
        made.push(req)
        req.setHeader = (name, value) => { req.headers[name] = value }
        req.abort = () => { if (!req.aborted) { req.aborted = true; req.emit('abort') } }
        req.end = () => setImmediate(() => {
          const route = routes[options.url]
          if (!route) return req.emit('error', new Error('net::ERR_NAME_NOT_RESOLVED'))
          if (route.redirect) return req.emit('redirect', 302, 'GET', route.redirect, {})
          const res = new EventEmitter()
          res.statusCode = route.status || 200
          res.headers = { 'content-length': [String((route.body || '').length)] }
          req.emit('response', res)
          setImmediate(() => {
            if (route.body) res.emit('data', Buffer.from(route.body))
            res.emit('end')
          })
        })
        return req
      }
      request.made = made
      return request
    }

    const allowed = async (url) => new URL(url).protocol === 'https:' && !/(^|\.)local$|^10\.|^127\./.test(new URL(url).hostname)

    async function read (res) {
      const chunks = []
      for await (const c of res.body) chunks.push(c)
      return Buffer.concat(chunks).toString()
    }

    it('sends no cookies, and checks each redirect before a new request goes to it', async () => {
      const request = fakeRequest({
        [URL0]: { redirect: 'https://cdn.example.com/blob?sig=1' },
        'https://cdn.example.com/blob?sig=1': { body: 'weights' }
      })
      const session = { id: 'browser' }
      const get = netGet({ request, getSession: () => session, allowed })
      const res = await get(URL0, { headers: { Range: 'bytes=5-' } })
      expect(res.status).to.equal(200)
      expect(res.url).to.equal('https://cdn.example.com/blob?sig=1')
      expect(await read(res)).to.equal('weights')
      expect(request.made).to.have.length(2)
      for (const req of request.made) {
        expect(req.options).to.include({ useSessionCookies: false, credentials: 'omit', redirect: 'manual', session })
        expect(req.headers).to.deep.equal({ Range: 'bytes=5-' })
      }
      // The first request was ended, not followed.
      expect(request.made[0].aborted).to.equal(true)
    })

    it('never sends a request to a redirect that is not a public https address', async () => {
      const request = fakeRequest({
        [URL0]: { redirect: 'https://10.0.0.5/admin' },
        'https://10.0.0.5/admin': { body: 'secret' }
      })
      const err = await netGet({ request, allowed })(URL0).then(() => null, (e) => e)
      expect(err).to.have.property('code', 'ERR_NOT_PUBLIC')
      expect(request.made.map((r) => r.options.url)).to.deep.equal([URL0])
    })

    it('stops after five redirects', async () => {
      const routes = {}
      for (let i = 0; i < 8; i++) routes[i ? `https://cdn.example.com/${i}` : URL0] = { redirect: `https://cdn.example.com/${i + 1}` }
      const err = await netGet({ request: fakeRequest(routes), allowed })(URL0).then(() => null, (e) => e)
      expect(err).to.have.property('code', 'ERR_REDIRECTS')
    })

    it("logs in to a VPN's proxy once when it asks", async () => {
      let logins = 0
      const routes = { [URL0]: { status: 407 } }
      const request = fakeRequest(routes)
      const get = netGet({ request, allowed, logIn: async () => { logins++; routes[URL0] = { body: 'ok' }; return true } })
      const res = await get(URL0)
      expect(res.status).to.equal(200)
      expect(logins).to.equal(1)
    })
  })
})
