// Downloads for picture making: the engine's release and the model files.
// Each one has a pinned size and SHA-256. The bytes go to <file>.part, a
// download cut short carries on from there, and the file gets its real name
// only once all of it matches the checksum.
//
// In the app the requests go through the browser's own network (Electron's
// net with the browser's session), so a VPN extension's proxy covers them as
// it covers pages, but without cookies. Only https and public addresses,
// every redirect checked first. Build scripts use Node's fetch instead.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const PROGRESS_INTERVAL = 250
const MAX_REDIRECTS = 5
const RETRIES = 3
const RETRY_DELAY = 1000
// A download leaves at least this much disk free.
export const SPACE_MARGIN = GiB
// Where pinned downloads start. Their redirects may go elsewhere (a CDN),
// but only to public https addresses.
export const START_HOSTS = Object.freeze(['huggingface.co', 'github.com'])

export class DownloadError extends Error {
  constructor (message, code, extra = {}) {
    super(message)
    this.name = code === 'ERR_ABORTED' ? 'AbortError' : 'DownloadError'
    this.code = code
    Object.assign(this, extra)
  }
}

function stopped (signal) {
  return signal?.reason instanceof Error && signal.reason.name !== 'AbortError'
    ? signal.reason
    : new DownloadError('Stopped', 'ERR_ABORTED')
}

function sleep (ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(stopped(signal))
    const onabort = () => { clearTimeout(timer); reject(stopped(signal)) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onabort); resolve() }, ms)
    signal?.addEventListener('abort', onabort, { once: true })
  })
}

export function startAllowed (url) {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && START_HOSTS.includes(u.hostname)
  } catch {
    return false
  }
}

function lowerHeaders (headers) {
  const out = {}
  if (!headers) return out
  const entries = typeof headers.entries === 'function' && !Array.isArray(headers) && typeof headers.get === 'function'
    ? headers.entries()
    : Object.entries(headers)
  for (const [name, value] of entries) out[String(name).toLowerCase()] = Array.isArray(value) ? value[0] : String(value)
  return out
}

// A response from Electron's net, which emits data, end, error and aborted,
// as chunks to read in order. Reading pauses it, so a slow disk slows the
// download instead of filling memory.
function eventBody (res) {
  const queue = []
  let ended = false
  let failure = null
  let wake = null
  const poke = () => { const w = wake; wake = null; w?.() }
  res.on('data', (chunk) => {
    queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    if (queue.length > 16) res.pause?.()
    poke()
  })
  res.on('end', () => { ended = true; poke() })
  res.on('error', (err) => { failure = err; poke() })
  res.on('aborted', () => { failure = new DownloadError('The server stopped sending', 'ERR_NETWORK'); poke() })
  return {
    async * [Symbol.asyncIterator] () {
      for (;;) {
        if (queue.length) {
          const chunk = queue.shift()
          if (queue.length < 4) res.resume?.()
          yield chunk
          continue
        }
        if (failure) throw failure
        if (ended) return
        await new Promise((resolve) => { wake = resolve })
      }
    }
  }
}

/**
 * get(url, { headers, signal }) for the app: Electron's net.request on the
 * browser's session, no cookies. Electron cancels a redirect not followed in
 * the same tick, and the address it goes to is only checked after a lookup,
 * so each redirect ends its request and the next address gets a request of
 * its own once allowed(url) says it is a public https one. A proxy that asks
 * for a login (407) gets logIn() and one more try. Resolves with { status,
 * url, headers, body } once the headers are in; body is read with for await.
 */
export function netGet ({ request, getSession = () => null, logIn = null, allowed }) {
  const hop = (url, { headers = {}, signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(stopped(signal))
    let settled = false
    const req = request({
      method: 'GET',
      url,
      session: getSession() || undefined,
      useSessionCookies: false,
      credentials: 'omit',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    })
    const settle = (fn, value) => {
      if (settled) return false
      settled = true
      signal?.removeEventListener('abort', onabort)
      fn(value)
      return true
    }
    const fail = (err) => {
      settle(reject, err)
      try { req.abort() } catch {}
    }
    const onabort = () => fail(stopped(signal))
    signal?.addEventListener('abort', onabort, { once: true })
    for (const [name, value] of Object.entries(headers)) req.setHeader(name, String(value))
    req.on('redirect', (status, method, next) => {
      let target
      try { target = new URL(next, url).href } catch { return fail(new DownloadError('Bad redirect', 'ERR_NOT_PUBLIC')) }
      settle(resolve, { redirect: target })
      try { req.abort() } catch {}
    })
    req.on('login', (authInfo, callback) => callback())
    req.on('response', (res) => {
      // Stopping after the headers ends the request too.
      const abort = () => { try { req.abort() } catch {} }
      if (!settle(resolve, { status: res.statusCode, url, headers: lowerHeaders(res.headers), body: eventBody(res), abort })) return
      signal?.addEventListener('abort', abort, { once: true })
    })
    req.on('error', fail)
    req.on('abort', () => fail(stopped(signal)))
    req.end()
  })
  return async function get (url, opts = {}) {
    let current = url
    let loggedIn = false
    for (let hops = 0; ; hops++) {
      if (!(await allowed(current))) throw new DownloadError('The download went to an address that is not a public https one', 'ERR_NOT_PUBLIC')
      const res = await hop(current, opts)
      if (res.redirect) {
        if (hops >= MAX_REDIRECTS) throw new DownloadError('Too many redirects', 'ERR_REDIRECTS')
        current = res.redirect
        continue
      }
      if (res.status === 407 && !loggedIn && typeof logIn === 'function' && !opts.signal?.aborted) {
        res.abort()
        loggedIn = true
        if (await logIn()) { hops--; continue }
      }
      return res
    }
  }
}

// get() for scripts that run outside the app, on Node's own fetch.
export function nodeGet (fetchImpl = globalThis.fetch) {
  return async function get (url, { headers = {}, signal } = {}) {
    const res = await fetchImpl(url, { headers, signal, redirect: 'follow' })
    const body = res.body
    return {
      status: res.status,
      url: res.url || url,
      headers: lowerHeaders(res.headers),
      body: {
        async * [Symbol.asyncIterator] () {
          if (!body) return
          for await (const chunk of body) yield Buffer.from(chunk)
        }
      },
      abort: () => { try { body?.cancel?.() } catch {} }
    }
  }
}

async function sizeOf (file) {
  try { return (await fs.stat(file)).size } catch { return 0 }
}

async function hashInto (hash, file, size, signal) {
  if (size <= 0) return
  try {
    for await (const chunk of createReadStream(file, { end: size - 1, highWaterMark: MiB, signal })) hash.update(chunk)
  } catch (err) {
    if (signal?.aborted) throw stopped(signal)
    throw err
  }
}

function retryable (err) {
  return err.code === 'ERR_NETWORK' || err.code === 'ERR_HTTP_RETRY' || /^net::ERR_(CONNECTION|NETWORK|TIMED_OUT|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE)/.test(err.message || '')
}

/**
 * Download one pinned file to `file`: { url, file, bytes, sha256, get,
 * signal, onprogress({ received, total }), statfs }. A file already there at
 * its size was checked when it got its name and is kept. Resolves with the
 * file's path.
 */
export async function downloadFile ({ url, file, bytes, sha256, get, signal, onprogress, statfs = (p) => fs.statfs(p), retries = RETRIES, retryDelay = RETRY_DELAY }) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !/^[0-9a-f]{64}$/.test(sha256)) throw new DownloadError('A download needs its size and checksum', 'ERR_BAD_PIN')
  if (!startAllowed(url)) throw new DownloadError('Not an address PeerSky downloads from', 'ERR_NOT_PUBLIC')
  if (await sizeOf(file) === bytes) return file
  const part = `${file}.part`
  await fs.mkdir(path.dirname(file), { recursive: true })
  let have = await sizeOf(part)
  if (have > bytes) { await fs.rm(part, { force: true }); have = 0 }
  const stat = await statfs(path.dirname(file)).catch(() => null)
  if (stat && Number(stat.bavail) * Number(stat.bsize) < bytes - have + SPACE_MARGIN) {
    throw new DownloadError(`Not enough free disk space: this needs ${((bytes - have + SPACE_MARGIN) / GiB).toFixed(1)} GB`, 'ERR_NO_SPACE')
  }

  let last = 0
  const report = (received, force = false) => {
    const now = Date.now()
    if (!force && now - last < PROGRESS_INTERVAL) return
    last = now
    try { onprogress?.({ received, total: bytes }) } catch {}
  }

  for (let attempt = 0; ; attempt++) {
    try {
      have = await sizeOf(part)
      const hash = createHash('sha256')
      await hashInto(hash, part, have, signal)
      report(have, true)
      if (have < bytes) {
        const res = await get(url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal })
        if (res.status >= 500 || res.status === 408 || res.status === 429) { res.abort(); throw new DownloadError(`The server answered ${res.status}`, 'ERR_HTTP_RETRY') }
        if (res.status !== 200 && res.status !== 206) { res.abort(); throw new DownloadError(`The server answered ${res.status}`, 'ERR_HTTP', { status: res.status }) }
        if (res.status === 206 && Number(/^bytes (\d+)-/.exec(res.headers['content-range'] || '')?.[1]) !== have) {
          res.abort()
          throw new DownloadError('The server sent another part of the file', 'ERR_HTTP', { status: 206 })
        }
        // A server that sends all of it again starts the file over.
        if (res.status === 200) have = 0
        const fresh = res.status === 200 ? createHash('sha256') : hash
        const length = Number(res.headers['content-length'])
        if (Number.isFinite(length) && length > bytes - have) { res.abort(); throw new DownloadError('The file is bigger than it should be', 'ERR_TOO_BIG') }
        const fh = await fs.open(part, res.status === 200 ? 'w' : 'a', 0o600)
        try {
          for await (const chunk of res.body) {
            if (signal?.aborted) { res.abort(); throw stopped(signal) }
            if (have + chunk.byteLength > bytes) { res.abort(); throw new DownloadError('The file is bigger than it should be', 'ERR_TOO_BIG') }
            await fh.write(chunk)
            fresh.update(chunk)
            have += chunk.byteLength
            report(have)
          }
        } finally {
          await fh.close()
        }
        if (signal?.aborted) throw stopped(signal)
        if (have < bytes) throw new DownloadError('The download ended early', 'ERR_NETWORK')
        const digest = fresh.digest('hex')
        if (digest !== sha256) {
          await fs.rm(part, { force: true })
          throw new DownloadError('The download does not match its checksum', 'ERR_CHECKSUM')
        }
      } else {
        const digest = hash.digest('hex')
        if (digest !== sha256) {
          await fs.rm(part, { force: true })
          throw new DownloadError('The download does not match its checksum', 'ERR_CHECKSUM')
        }
      }
      await fs.rename(part, file)
      report(bytes, true)
      return file
    } catch (err) {
      if (signal?.aborted) throw stopped(signal)
      if (attempt >= retries || !retryable(err)) throw err
      await sleep(Math.min(retryDelay * 2 ** attempt, 30_000), signal)
    }
  }
}
