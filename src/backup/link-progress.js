import { tookMark } from '../protocols/device-sync-protocol.js'

// Link Device sends from this desktop that a phone has not said it took yet.
// A phone says so in its private sync hello once the send is in place there
// (tookMark), which is how Send from here knows the phone is linked and the
// job is done without anyone closing anything. Kept for half an hour: the
// phone asks to be opened again first, and a person may take a while.
export const TOOK_WAIT_MS = 30 * 60 * 1000
const MAX_WAITING = 16

const waiting = new Map()

function prune (now) {
  for (const [mark, entry] of waiting) {
    if (now - entry.since > TOOK_WAIT_MS) waiting.delete(mark)
  }
  while (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value)
}

/** A send went out for the transfer with this channel. Returns its mark, or ''. */
export function expectTook (channel, now = Date.now()) {
  const mark = tookMark(channel)
  if (!mark) return ''
  prune(now)
  waiting.set(mark, { since: now, tookAt: 0, device: null })
  return mark
}

/** A linked device said it took a send. Only one this desktop is waiting on counts. */
export function noteTook (mark, device = null, now = Date.now()) {
  const entry = typeof mark === 'string' ? waiting.get(mark) : null
  if (!entry || entry.tookAt) return false
  entry.tookAt = now
  entry.device = device?.type === 'phone' || device?.type === 'desktop' ? device.type : null
  return true
}

/** When the device said it took the send with this mark, or 0. */
export function tookAt (mark) {
  return (typeof mark === 'string' && waiting.get(mark)?.tookAt) || 0
}

export function resetTookWaits () {
  waiting.clear()
}
