import { Readable } from 'node:stream'

// Files going into a Hyperdrive now, for the Peer Stat Display's transfers
// screen (src/stat-display/): each one's name and the bytes sent so far.
// Nothing about the drive or the page that sent it. Counted only while the
// display shows; otherwise a body goes on untouched.

const uploads = new Map()
let nextId = 0
let watching = false

export function watchUploads (on) {
  watching = on === true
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
 * any request without a url, or while nothing watches) is passed on as it is.
 */
export function countUpload (body, url) {
  if (!watching || !url || !(body instanceof Readable)) return body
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
