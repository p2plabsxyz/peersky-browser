import { Readable } from 'node:stream'

// Files going into a Hyperdrive now, for the Peer Stat Display's transfers
// screen (src/stat-display/): each one's name and the bytes sent so far.
// Nothing about the drive or the page that sent it, and never a private
// window's: main.js gives its session privateWindowHandlers. Counted only
// while the display shows; otherwise a body goes on untouched.

const uploads = new Map()
let nextId = 0
let watching = false
// The requests a private window's pages made (privateWindowHandlers).
const fromPrivateWindow = new WeakSet()

export function watchUploads (on) {
  watching = on === true
}

/**
 * A private window's protocol handlers: each marks the request it is given
 * as a private window's, then handles it as before. What such a request
 * uploads is never counted, so the display never names it.
 */
export function privateWindowHandlers (handlers) {
  const marked = {}
  for (const [name, handler] of Object.entries(handlers)) {
    marked[name] = (request) => {
      fromPrivateWindow.add(request)
      return handler(request)
    }
  }
  return marked
}

function fileName (url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    return decodeURIComponent(parts.at(-1) || '')
  } catch {
    return ''
  }
}

/**
 * The body of a PUT to url, counted as it goes. Anything but a stream (and
 * any request without a url, a private window's request, or while nothing
 * watches) is passed on as it is.
 */
export function countUpload (body, url, request) {
  if (!watching || !url || fromPrivateWindow.has(request) || !(body instanceof Readable)) return body
  const id = ++nextId
  const entry = { name: fileName(url) || 'File', bytes: 0 }
  async function * counted () {
    uploads.set(id, entry)
    try {
      for await (const chunk of body) {
        entry.bytes += chunk?.length || 0
        yield chunk
      }
    } finally {
      uploads.delete(id)
    }
  }
  return Readable.from(counted())
}

export function activeUploads () {
  return [...uploads.values()].map((entry) => ({ ...entry }))
}
