// 16-bit PCM and WAV files, for audio the person keeps or plays.

// Float samples (-1 to 1) as 16-bit PCM.
export function toInt16 (samples) {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0))
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
  }
  return out
}

export function toFloat32 (pcm) {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768
  return out
}

// A mono 16-bit WAV file from one or more pieces of PCM.
export function encodeWav (pieces, sampleRate) {
  const list = Array.isArray(pieces) ? pieces : [pieces]
  const samples = list.reduce((n, p) => n + p.length, 0)
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i) }
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples * 2, true)
  let at = 44
  for (const p of list) {
    for (let i = 0; i < p.length; i++, at += 2) view.setInt16(at, p[i], true)
  }
  return bytes
}
