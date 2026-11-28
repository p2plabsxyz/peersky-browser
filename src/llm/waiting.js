// A wait before an answer starts, as the AI mesh says it and PeerSky's pages
// may read it. The worker, the main process and the pages each pass it
// through here, so only these fields and words go on:
//   reason: 'memory' (room on the device that runs it), 'busy' (every
//     device that can run it is busy just now) or 'silent' (the device that
//     was running it sends nothing, and the mesh is still trying)
//   ahead: how many answers wait before it there, 0 when not known
//   why: when the person's devices say, 'memory' (short of memory), 'slots'
//     (every slot taken by other requests) or 'loading' (the model loading,
//     there or, with no devices, on this computer)
//   devices: the person's devices it waits on, by name, each with its why.
// Names and reasons only, never a device's key. A stranger's device on the
// public mesh is left out (the worker's `known` says which are the person's),
// so its waits keep the general words. false: it waits no more.

const WHY = new Set(['memory', 'slots', 'loading'])
// Why a device is busy, as an ERR_BUSY says it too.
export const BUSY_WHY = WHY
const MAX_DEVICES = 8

// A device's name on one line, without the characters that turn text around.
function plainName (value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64) // eslint-disable-line no-control-regex
}

/**
 * @param {unknown} waiting As the mesh, the worker or the main process sent it.
 * @param {{ known?: (id: string) => boolean }} [opts] known: whether a device
 *   is one of the person's own, by its key (the worker, which has them).
 */
export function cleanWaiting (waiting, { known = null } = {}) {
  if (!waiting || typeof waiting !== 'object' || Array.isArray(waiting)) return false
  const out = {
    reason: waiting.reason === 'busy' ? 'busy' : waiting.reason === 'silent' ? 'silent' : 'memory',
    ahead: Number.isSafeInteger(waiting.ahead) && waiting.ahead > 0 ? Math.min(waiting.ahead, 1_000_000) : 0
  }
  const devices = (Array.isArray(waiting.devices) ? waiting.devices : []).slice(0, MAX_DEVICES)
    .filter((d) => d && typeof d === 'object' && (!known || (typeof d.id === 'string' && known(d.id))))
    .map((d) => ({ name: plainName(d.name), ...(WHY.has(d.why) ? { why: d.why } : {}) }))
    .filter((d) => d.name)
  // A why without the devices it is about says nothing a person can act on,
  // and one from a stranger is not given. The model loading on this
  // computer itself names no device at all, and keeps its why.
  if (devices.length) {
    out.devices = devices
    if (WHY.has(waiting.why)) out.why = waiting.why
  } else if (!Array.isArray(waiting.devices) && waiting.why === 'loading') {
    out.why = 'loading'
  }
  return out
}
