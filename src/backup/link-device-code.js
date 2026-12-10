// What Link Device and onboarding take from Paste, the camera or their fields:
// a pairing code, which says "send to me", or a transfer link, which is
// something to get. Pages may not read the clipboard, so the main process
// reads it and hands over only text that starts like one of the two.
import { decodePairingString, repairPairingString } from './identity-transfer.js'
import { decodeDriveId } from './private-drive-export.js'

const MAX_CODE_LENGTH = 4096
const PAIRING_PREFIX = 'peersky-identity:'
const TRANSFER_PREFIX = 'hyper://'
// A drive key as it is typed: z-base-32 (52 characters) or hex (64).
const PARTIAL_KEY = /^(?:[ybndrfg8ejkmcpqxot1uwisza345h769]{0,52}|[0-9a-f]{0,64})$/

// A pairing code copied from a mail, put back as the other device made it
// (repairPairingString).
function asTyped (text) {
  const value = String(text || '').trim()
  return value.toLowerCase().startsWith(PAIRING_PREFIX) ? repairPairingString(value) : value
}

export function linkDeviceCodeFrom (text) {
  const value = asTyped(text)
  if (value.length > MAX_CODE_LENGTH) return ''
  return /^(peersky-identity:|hyper:\/\/)\S+$/i.test(value) ? value : ''
}

function isTransferLink (value) {
  if (!/^hyper:\/\/[^/?#\s]+(?:\/\S*)?$/i.test(value)) return false
  return decodeDriveId(value) !== null
}

function isPairingCode (value) {
  try {
    decodePairingString(value)
    return true
  } catch {
    return false
  }
}

// Text that is not one yet but could still become one as it is typed.
function couldBecomeOne (value) {
  const lower = value.toLowerCase()
  if (PAIRING_PREFIX.startsWith(lower) || TRANSFER_PREFIX.startsWith(lower)) return true
  if (lower.startsWith(TRANSFER_PREFIX)) return PARTIAL_KEY.test(lower.slice(TRANSFER_PREFIX.length))
  if (lower.startsWith(PAIRING_PREFIX)) {
    const [key, query] = lower.slice(PAIRING_PREFIX.length).split('?')
    return query === undefined ? /^[0-9a-f]{0,64}$/.test(key) : /^[0-9a-f]{64}$/.test(key) && !/\s/.test(query)
  }
  return false
}

/**
 * 'pairing' or 'transfer' for a whole code or link, 'empty', 'partial' for
 * text that may still become one as it is typed, and 'invalid' for anything
 * else: another scheme, a key of the wrong length or with letters no key has.
 */
export function linkDeviceCodeKind (text) {
  const value = asTyped(text)
  if (!value) return 'empty'
  if (value.length > MAX_CODE_LENGTH) return 'invalid'
  if (value.toLowerCase().startsWith(PAIRING_PREFIX) && isPairingCode(value)) return 'pairing'
  if (value.toLowerCase().startsWith(TRANSFER_PREFIX) && isTransferLink(value)) return 'transfer'
  return couldBecomeOne(value) ? 'partial' : 'invalid'
}
