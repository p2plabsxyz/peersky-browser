// "Open in new window" for a site AI Chat made (its site-card.js): the
// site's files, served read-only from this computer at
// http://<random>.localhost:<port>/, in a window of its own. An ordinary web
// page there, with none of PeerSky's own powers: a peersky:// address would
// be one of PeerSky's pages, and a blob: one would be AI Chat's own origin.
//
// Each site gets a server of its own, on 127.0.0.1 only, on a port the
// system picks, for GET and HEAD of that site's files and nothing else. Its
// name is a random one under .localhost, which the browser keeps on this
// computer: an origin of its own that nothing trusts. Pages at localhost or
// 127.0.0.1 may use PeerSky's local AI API (and Ollama's), and PeerSky asks
// before giving localhost window.llm; a made site gets neither. The servers
// close when AI Chat's page goes (closes, reloads or leaves).
//
// Its preview in the chat is a sandboxed frame that loads nothing, goes
// nowhere (guardPreviews keeps a frame in AI Chat from leaving its page) and
// runs no script until the person clicks Run: over WebRTC a script reaches
// any server it names, which no rule on loading stops. Served, it loads its
// own files and nothing from anywhere else either (SITE_CSP), and its
// scripts run, as the person asked by opening it: like any page, it can go
// to another address or use WebRTC with what it holds, never the chat.

import crypto from 'node:crypto'
import http from 'node:http'
import { app, ipcMain, webContents } from 'electron'
import settingsManager from '../settings-manager.js'
import { isPeerskyAppPage } from '../backup/ipc-caller.js'
import { onPageLeave } from './page-leave.js'
import { SITE_TYPES, cleanSite } from '../pages/p2p/ai-chat/site.js'

export const NOT_ALLOWED = 'Only AI Chat can open its sites.'
export const AI_OFF = 'AI is off. Turn it on in Settings > AI / LLMs.'
export const NOT_A_SITE = 'This site is too big, or has a file name PeerSky cannot serve.'
// Sites one AI Chat page keeps open at once; the oldest closes past this.
export const MAX_OPEN = 8
const HOST = '127.0.0.1'
// The preview's rule (site.js PREVIEW_CSP), with the site's own files.
export const SITE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; form-action 'none'; base-uri 'none'"

const isAiChatUrl = (url) => isPeerskyAppPage(url, 'p2p', 'ai-chat')

/**
 * Serves a site (site.js cleanSite) until close(). Resolves with its address.
 * @returns {Promise<{ url: string, close: () => void }>}
 */
export async function serveSite (site) {
  const name = crypto.randomBytes(16).toString('hex') + '.localhost'
  const files = new Map(site.files.map((f) => [f.path, Buffer.from(f.text, 'utf8')]))
  let host = ''
  const server = http.createServer((req, res) => {
    const send = (status, body = '', type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, {
        'Content-Type': type,
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': SITE_CSP,
        // Nor a name looked up to say something.
        'X-DNS-Prefetch-Control': 'off',
        ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
        ...(status === 302 ? { Location: `/${site.entry}` } : {})
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    // A name that only points here (DNS rebinding) is not this site.
    if (req.headers.host !== host) return send(421, 'Misdirected request')
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed')
    let path
    try {
      path = decodeURIComponent(new URL(req.url, `http://${host}`).pathname)
    } catch {
      return send(400, 'Bad request')
    }
    path = path.slice(1)
    // The first page may have another name: a model writes todo.html too.
    if (path === '' && !files.has('index.html')) return send(302)
    if (path === '' || path.endsWith('/')) path += 'index.html'
    const body = files.get(path)
    if (!body) return send(404, 'Not found')
    send(200, body, SITE_TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()])
  })
  server.maxConnections = 32
  server.requestTimeout = 30_000
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, resolve)
  })
  host = `${name}:${server.address().port}`
  return {
    url: `http://${host}/`,
    close () {
      server.close()
      server.closeAllConnections?.()
    }
  }
}

// The sites each AI Chat page has open: its webContents id, then the
// site's files as one key to its server.
const open = new Map()

function keyOf (site) {
  return crypto.createHash('sha256').update(JSON.stringify(site)).digest('hex')
}

/**
 * The site's address, served for this page: the same server for the same
 * site, a new one otherwise.
 */
export async function siteFor (owner, site) {
  let sites = open.get(owner.id)
  if (!sites) {
    sites = new Map()
    open.set(owner.id, sites)
    onPageLeave(owner, () => {
      for (const served of sites.values()) served.then((s) => s.close(), () => {})
      open.delete(owner.id)
    })
  }
  const key = keyOf(site)
  if (!sites.has(key)) {
    if (sites.size >= MAX_OPEN) {
      const [oldest, served] = sites.entries().next().value
      sites.delete(oldest)
      served.then((s) => s.close(), () => {})
    }
    const served = serveSite(site)
    sites.set(key, served)
    served.catch(() => sites.delete(key))
  }
  return (await sites.get(key)).url
}

/** For the tests: how many sites a page has open. */
export function openCount (ownerId) {
  return open.get(ownerId)?.size || 0
}

/**
 * A frame inside AI Chat's page stays where it is: a site's preview may not
 * take itself to an address on the web, which would load from there with
 * no click. Its own page (about:srcdoc) and links inside it still work.
 */
export function guardPreviews (contents) {
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame || !isAiChatUrl(contents.getURL())) return
    if (/^about:(?:srcdoc|blank)(?:#|$)/.test(details.url)) return
    details.preventDefault()
  })
}

/**
 * @param {{ openWindow: (url: string, owner: Electron.WebContents) => void }} o
 */
export function setupSiteIpc ({ openWindow }) {
  for (const contents of webContents.getAllWebContents()) guardPreviews(contents)
  app.on('web-contents-created', (_event, contents) => guardPreviews(contents))
  ipcMain.handle('ai-chat-site-open', async (event, args) => {
    if (!isAiChatUrl(event?.senderFrame?.url)) throw new Error(NOT_ALLOWED)
    if (!settingsManager.settings?.llm?.enabled) throw new Error(AI_OFF)
    const site = cleanSite(args)
    if (!site) throw new Error(NOT_A_SITE)
    const url = await siteFor(event.sender, site)
    openWindow(url, event.sender)
    return { url }
  })
}
