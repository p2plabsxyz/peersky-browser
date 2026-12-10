// Where a web read really connected.
//
// AI Chat's web search and link reads go through the browser's own network
// (src/llm/search.js). A name is looked up before a page is asked for, and
// the browser looks it up again as it connects: a server can answer the
// first with a public address and the second with this computer's or the
// local network's (DNS rebinding). Electron cannot hold a request to the
// address that was checked without taking it off the browser's network,
// and so off the proxy or VPN the person set up. So the address the answer
// came from is checked instead, before any of its body is read or used:
// the browser says it for every request (webRequest's `ip`), and a read is
// matched to its request by a header that is taken off before the request
// is sent, so it never leaves this computer.

import { randomBytes } from 'node:crypto'

export const READ_MARK = 'x-peersky-read'
const MARK_VALUE = /^[0-9a-f]{32}$/
// Reads waiting to hear at once. A search reads a handful of pages.
const MAX_OPEN = 256
// The browser says the address before it hands the answer over, so this
// is only how long a read waits when it never does.
const WAIT_MS = 3000

/**
 * @param {{ wait?: number }} [options]
 */
export function createReadAddresses ({ wait = WAIT_MS } = {}) {
  // mark -> { sent, address: { ip, fromCache, sent } | null, resolve: function | null }
  const reads = new Map()
  // webRequest id -> mark
  const requests = new Map()
  const armed = new WeakSet()

  return {
    /** main.js, once a session's webRequest hooks call take, note and done. */
    arm (session) {
      if (session && typeof session === 'object') armed.add(session)
    },

    /**
     * Marks a request about to be sent. null when the session has no hooks
     * to take the mark off again: it must never reach a server.
     */
    mark (request, session) {
      if (!session || typeof session !== 'object' || !armed.has(session)) return null
      while (reads.size >= MAX_OPEN) reads.delete(reads.keys().next().value)
      const mark = randomBytes(16).toString('hex')
      reads.set(mark, { sent: false, address: null, resolve: null })
      request.setHeader(READ_MARK, mark)
      return mark
    },

    /**
     * onBeforeSendHeaders: takes the mark off the headers, whoever set one,
     * and remembers which request it was. True when the headers changed.
     */
    take (details) {
      const headers = details?.requestHeaders
      if (!headers || typeof headers !== 'object') return false
      let found = false
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() !== READ_MARK) continue
        const value = Array.isArray(headers[name]) ? headers[name][0] : headers[name]
        delete headers[name]
        found = true
        if (typeof value === 'string' && MARK_VALUE.test(value) && reads.has(value) && details.id !== undefined) {
          if (requests.size >= MAX_OPEN * 2) requests.delete(requests.keys().next().value)
          requests.set(details.id, value)
          // Its headers are about to go out: from here on an answer has an
          // address to come from.
          reads.get(value).sent = true
        }
      }
      return found
    },

    /** onResponseStarted and onBeforeRedirect: where this answer came from. */
    note (details) {
      const mark = requests.get(details?.id)
      if (!mark) return
      const read = reads.get(mark)
      if (!read || read.address) return
      read.address = { ip: typeof details.ip === 'string' ? details.ip : '', fromCache: details.fromCache === true, sent: true }
      read.resolve?.(read.address)
    },

    /** onCompleted and onErrorOccurred: the request is over. */
    done (details) {
      requests.delete(details?.id)
    },

    /**
     * Where a marked read's answer came from: { ip, fromCache, sent }, or
     * null when the browser never said. Asked once for each mark, when the
     * answer is there. sent: false is a request whose headers never went
     * out: the browser answered it itself, as it does when it turns http
     * into https for a site it knows to be https only, so nothing was
     * connected to. Headers always go out before an answer can come back.
     */
    addressOf (mark) {
      const read = reads.get(mark)
      if (!read) return Promise.resolve(null)
      const finish = (address) => {
        reads.delete(mark)
        return address
      }
      if (read.address) return Promise.resolve(finish(read.address))
      if (!read.sent) return Promise.resolve(finish({ ip: '', fromCache: false, sent: false }))
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          read.resolve = null
          resolve(finish(null))
        }, wait)
        timer.unref?.()
        read.resolve = (address) => {
          clearTimeout(timer)
          resolve(finish(address))
        }
      })
    },

    /** A read that ended before its answer: nothing waits for it. */
    forget (mark) {
      reads.delete(mark)
    }
  }
}

// The one the browser's session hooks and the search's fetcher share.
export const readAddresses = createReadAddresses()
