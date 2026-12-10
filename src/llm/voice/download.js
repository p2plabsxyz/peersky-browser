// Downloads a voice pack from src/llm/voice/catalog.js into the profile.
//
// Files come only from the pinned addresses, over https, through the
// browser's own network (so a VPN extension's proxy covers them, as it
// covers pages) and without cookies. A redirect may only lead to the file
// hosts of Hugging Face and GitHub, on public addresses. Each file is
// hashed as it arrives and must have its size and SHA-256; the pack is
// moved into place only when every file matched.

import { createHash } from 'crypto'
import { createWriteStream, promises as fs } from 'fs'
import { lookup as dnsLookup } from 'node:dns/promises'
import path from 'path'
import { net, session as electronSession } from 'electron'
import { PACKS, packBytes } from './catalog.js'

export const MAX_REDIRECTS = 5
const START_HOSTS = new Set(['huggingface.co', 'github.com'])
const FILE_HOSTS = ['.hf.co', '.huggingface.co', '.githubusercontent.com']
const DONE = '.done.json'

export class VoiceDownloadError extends Error {
  constructor (message, code) {
    super(message)
    this.name = 'VoiceDownloadError'
    this.code = code
  }
}

export function packDir (dir, id) {
  return path.join(dir, id)
}

// Whether an address may be fetched: https, on the hosts above.
export function allowedUrl (raw, { first = false } = {}) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false
  const host = url.hostname.toLowerCase()
  if (START_HOSTS.has(host)) return true
  return !first && FILE_HOSTS.some((end) => host.endsWith(end) && host.length > end.length)
}

// The host resolves to public addresses only, unless a VPN extension's proxy
// is the only way out (it looks the name up itself). The checks web search
// uses, loaded on first download so PeerSky's start does not wait for them.
async function reachable (url, session, lookup) {
  const { onlyThroughProxy, resolvesPublic } = await import('../search.js')
  if (await onlyThroughProxy(session, url)) return true
  return resolvesPublic(new URL(url).hostname, { lookup })
}

// Whether a pack is on disk, as its last download left it.
export async function isInstalled (dir, id) {
  const pack = PACKS[id]
  if (!pack) return false
  try {
    const done = JSON.parse(await fs.readFile(path.join(packDir(dir, id), DONE), 'utf8'))
    for (const file of pack.files) {
      if (done?.files?.[file.name] !== file.sha256) return false
      const info = await fs.stat(path.join(packDir(dir, id), file.name))
      if (info.size !== file.size) return false
    }
    return true
  } catch {
    return false
  }
}

export async function removePack (dir, id) {
  if (!PACKS[id]) throw new VoiceDownloadError('Unknown voice pack', 'ERR_UNKNOWN_PACK')
  await fs.rm(packDir(dir, id), { recursive: true, force: true })
  await fs.rm(path.join(dir, `.part-${id}`), { recursive: true, force: true })
}

function stopped () {
  return new VoiceDownloadError('Stopped', 'ERR_ABORTED')
}

// One request, without following a redirect: resolves with { redirect }
// when the server sends one (Electron cancels a redirect that is not
// followed at once, and the next address must be checked first), else
// with { sha256 } once the whole file is in `to`.
function fetchOnce (url, file, to, { request, session, signal, onBytes, logIn }) {
  return new Promise((resolve, reject) => {
    let settled = false
    let size = 0
    let out = null
    const hash = createHash('sha256')
    const req = request({
      method: 'GET',
      url,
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
      if (fn === resolve && out) return out.end(() => fn(value))
      if (fn === reject) {
        try { req.abort() } catch {}
        out?.destroy()
      }
      fn(value)
    }
    const onabort = () => finish(reject, stopped())
    signal?.addEventListener?.('abort', onabort, { once: true })
    req.on('redirect', (statusCode, method, redirectUrl) => {
      finish(resolve, { redirect: redirectUrl })
      try { req.abort() } catch {}
    })
    // A proxy that wants a login gets none here; the caller logs in and asks again.
    req.on('login', (authInfo, callback) => callback())
    req.on('response', (res) => {
      if (res.statusCode === 407 && logIn) return finish(reject, Object.assign(new VoiceDownloadError('Proxy login needed', 'ERR_PROXY_LOGIN'), { status: 407 }))
      if (res.statusCode !== 200) return finish(reject, new VoiceDownloadError(`The server answered ${res.statusCode}`, 'ERR_HTTP'))
      out = createWriteStream(to)
      out.on('error', (err) => finish(reject, err))
      res.on('data', (chunk) => {
        if (settled) return
        size += chunk.length
        if (size > file.size) return finish(reject, new VoiceDownloadError('The file is bigger than it should be', 'ERR_SIZE'))
        hash.update(chunk)
        onBytes(chunk.length)
        if (!out.write(chunk) && typeof res.pause === 'function') {
          res.pause()
          out.once('drain', () => res.resume())
        }
      })
      res.on('end', () => {
        if (size !== file.size) return finish(reject, new VoiceDownloadError('The file is not complete', 'ERR_SIZE'))
        const sha256 = hash.digest('hex')
        if (sha256 !== file.sha256) return finish(reject, new VoiceDownloadError('The file is not the one PeerSky expects', 'ERR_CHECKSUM'))
        finish(resolve, { sha256 })
      })
      res.on('error', (err) => finish(reject, err))
      res.on('aborted', () => finish(reject, new VoiceDownloadError('The download stopped', 'ERR_ABORTED')))
    })
    req.on('error', (err) => finish(reject, err))
    req.on('abort', () => finish(reject, stopped()))
    req.end()
  })
}

// One file, into `to`, hashed on the way, following redirects only to the
// file hosts and only to public addresses. Resolves with its SHA-256.
async function fetchFile (file, to, options) {
  let url = file.url
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    if (hops > 0 && !(allowedUrl(url) && await reachable(url, options.session, options.lookup))) {
      throw new VoiceDownloadError('The download went somewhere else', 'ERR_NOT_ALLOWED')
    }
    if (options.signal?.aborted) throw stopped()
    const result = await fetchOnce(url, file, to, options)
    if (!result.redirect) return result.sha256
    try {
      url = new URL(result.redirect, url).href
    } catch {
      throw new VoiceDownloadError('Bad redirect', 'ERR_NOT_ALLOWED')
    }
  }
  throw new VoiceDownloadError('Too many redirects', 'ERR_TOO_MANY_REDIRECTS')
}

// Downloads every file of a pack. onProgress gets { pack, received, total }.
// Resolves when the pack is in place; a pack already there is not fetched
// again.
export async function downloadPack (dir, id, {
  request = (options) => net.request(options),
  getSession = () => electronSession.defaultSession,
  logIn = null,
  lookup = dnsLookup,
  onProgress = () => {},
  signal
} = {}) {
  const pack = PACKS[id]
  if (!pack) throw new VoiceDownloadError('Unknown voice pack', 'ERR_UNKNOWN_PACK')
  if (await isInstalled(dir, id)) return { pack: id, installed: true }
  const total = packBytes(id)
  await fs.mkdir(dir, { recursive: true })
  if (typeof fs.statfs === 'function') {
    const disk = await fs.statfs(dir).catch(() => null)
    if (disk && disk.bavail * disk.bsize < total * 1.1) throw new VoiceDownloadError('Not enough free space on this computer', 'ERR_NO_SPACE')
  }
  const tmp = path.join(dir, `.part-${id}`)
  await fs.rm(tmp, { recursive: true, force: true })
  await fs.mkdir(tmp, { recursive: true })
  const session = getSession()
  let received = 0
  let reported = 0
  const report = (force) => {
    const now = Date.now()
    if (!force && now - reported < 250) return
    reported = now
    onProgress({ pack: id, received, total })
  }
  const done = { files: {} }
  try {
    for (const file of pack.files) {
      if (!allowedUrl(file.url, { first: true })) throw new VoiceDownloadError('Not an allowed address', 'ERR_NOT_ALLOWED')
      if (!(await reachable(file.url, session, lookup))) throw new VoiceDownloadError('Not an allowed address', 'ERR_NOT_ALLOWED')
      if (signal?.aborted) throw stopped()
      const before = received
      const to = path.join(tmp, file.name)
      const options = { request, session, lookup, signal, logIn, onBytes: (n) => { received += n; report(false) } }
      try {
        done.files[file.name] = await fetchFile(file, to, options)
      } catch (err) {
        if (err.code !== 'ERR_PROXY_LOGIN' || !(await logIn())) throw err
        received = before
        done.files[file.name] = await fetchFile(file, to, { ...options, logIn: null })
      }
    }
    await fs.writeFile(path.join(tmp, DONE), JSON.stringify(done))
    await fs.rm(packDir(dir, id), { recursive: true, force: true })
    await fs.rename(tmp, packDir(dir, id))
    report(true)
    return { pack: id, installed: true }
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
    throw err
  }
}
