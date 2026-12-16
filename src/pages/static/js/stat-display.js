// The Peer Stat Display's page, on a monitor. PeerSky
// (src/stat-display/index.js) sends it a screen at a time, as JSON
// (src/stat-display/screens.js says what each holds), and it draws them the
// same as the USB board does, on a 320 by 172 grid scaled up to fill the
// monitor, or its window on the monitor PeerSky is on. Space, Enter, the
// right arrow or a click goes to the next screen; Esc closes it.

/* global peerStat */

// Full screen hides the pointer; a window keeps it.
if (location.search === '?window') document.documentElement.classList.add('in-window')

const W = 320
const H = 172
const COVER = 96
// A cover is COVER by COVER pixels, raw RGBA, as base64.
const COVER_BASE64 = Math.ceil(COVER * COVER * 4 / 3) * 4
// Smooth enough for the birds and the record, and half the work of 60.
const FRAME_MS = 1000 / 30

let frame = { screen: 'sky', phase: 'night', badge: 0 }
let frameAt = performance.now()

// ---------------------------------------------------------------- drawing

const canvas = document.getElementById('screen')
const ctx = canvas.getContext('2d')

const BG = '#080a10'
const FG = '#ebeef5'
const DIM = '#828a9b'
const COLORS = {
  green: '#3cdc78',
  amber: '#ffb428',
  red: '#ff5050',
  blue: '#46aaff',
  cyan: '#3cd2e6',
  purple: '#aa78ff',
  white: FG
}

// PeerSky's pixel bird, the same as the board's (and peer-llm's terminal
// bird): s body, b edge, e eye white, k pupil, y beak.
const BIRD = [
  '.....bbbbbb.....',
  '...bbssssseeb...',
  '..bssssseeeeeyy.',
  '.bsssssseekeb...',
  '.bsssssseeeeb...',
  'bbssssssssssb...',
  '.bssssssssssb...',
  '.bssssssssssb...',
  '..bssssssssb....',
  '...bbssssbb.....',
  '.....bbbbb......'
]
const WING_UP = [[4, 4], [4, 5], [5, 5], [4, 6], [5, 6], [6, 6], [3, 7], [4, 7], [5, 7], [6, 7]]
const WING_DOWN = [[3, 4], [4, 4], [5, 4], [6, 4], [4, 5], [5, 5], [6, 5], [4, 6], [5, 6], [4, 7]]
const BIRD_COLORS = { s: '#34acff', b: '#1595ed', e: '#ffffff', k: '#101418', y: '#c8a77a' }
const WING = '#1f5f99'
const LINE = '#134a73'

function rect (x, y, w, h, color) {
  ctx.fillStyle = color
  ctx.fillRect(Math.round(x), Math.round(y), w, h)
}

// A filled circle in whole pixels, as the board draws it.
function circle (cx, cy, r, color) {
  ctx.fillStyle = color
  for (let dy = -r; dy <= r; dy++) {
    const half = Math.floor(Math.sqrt(r * r - dy * dy))
    ctx.fillRect(Math.round(cx - half), Math.round(cy + dy), half * 2 + 1, 1)
  }
}

function ring (cx, cy, r, color) {
  ctx.fillStyle = color
  for (let a = 0; a < 360; a += 2) {
    const t = a * Math.PI / 180
    ctx.fillRect(Math.round(cx + r * Math.cos(t)), Math.round(cy + r * Math.sin(t)), 1, 1)
  }
}

function filled (x, y) {
  return x >= 0 && y >= 0 && x < 16 && y < 11 && BIRD[y][x] !== '.'
}

function bird (ox, oy, s, wingDown) {
  ox = Math.round(ox)
  oy = Math.round(oy)
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 16; x++) {
      const c = BIRD[y][x]
      if (c !== '.') rect(ox + x * s, oy + y * s, s, s, BIRD_COLORS[c])
    }
  }
  for (const [x, y] of wingDown ? WING_DOWN : WING_UP) rect(ox + x * s, oy + y * s, s, s, WING)
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 16; x++) {
      if (!filled(x, y)) continue
      const px = ox + x * s
      const py = oy + y * s
      if (!filled(x, y - 1)) rect(px, py, s, 1, LINE)
      if (!filled(x, y + 1)) rect(px, py + s - 1, s, 1, LINE)
      if (!filled(x - 1, y)) rect(px, py, 1, s, LINE)
      if (!filled(x + 1, y)) rect(px + s - 1, py, 1, s, LINE)
    }
  }
}

// The board's font is 6 by 8 pixels a character at size 1.
function text (value, x, y, size, color, align = 'left') {
  ctx.fillStyle = color
  ctx.font = `bold ${8 * size}px ui-monospace, Menlo, Consolas, monospace`
  ctx.textBaseline = 'top'
  ctx.textAlign = align
  ctx.fillText(String(value ?? ''), x, y)
}

function textWidth (value, size) {
  ctx.font = `bold ${8 * size}px ui-monospace, Menlo, Consolas, monospace`
  return ctx.measureText(String(value ?? '')).width
}

// ---------------------------------------------------------------- the sky

const SKIES = {
  night: [[6, 10, 34], [24, 34, 82]],
  dawn: [[70, 90, 170], [255, 176, 130]],
  day: [[70, 160, 250], [185, 228, 255]],
  dusk: [[36, 34, 96], [246, 120, 86]]
}
const stars = Array.from({ length: 28 }, () => ({ x: Math.floor(Math.random() * W), y: Math.floor(Math.random() * (H - 30)), p: Math.random() * 255 }))
const clouds = Array.from({ length: 4 }, () => ({ x: Math.random() * (W + 60), y: 10 + Math.random() * 100, s: 3 + Math.floor(Math.random() * 3) }))

function cloud (x, y, s, color) {
  rect(x + 2 * s, y, 4 * s, s, color)
  rect(x + s, y + s, 7 * s, s, color)
  rect(x, y + 2 * s, 10 * s, s, color)
}

function sky (now, dt, phase) {
  const [top, bottom] = SKIES[phase] || SKIES.night
  for (let y = 0; y < H; y += 2) {
    const k = y / (H - 1)
    const c = top.map((v, i) => Math.round(v + (bottom[i] - v) * k))
    rect(0, y, W, 2, `rgb(${c[0]},${c[1]},${c[2]})`)
  }
  if (phase === 'night') {
    for (const star of stars) {
      const b = Math.round(120 + 120 * (0.5 + 0.5 * Math.sin(now / 600 + star.p)))
      rect(star.x, star.y, 2, 2, `rgb(${b},${b},${b})`)
    }
    circle(268, 34, 16, '#f0ecd2')
    circle(276, 28, 14, '#090e2a')
  } else {
    const sun = phase === 'day' ? '#ffe678' : '#ffc478'
    circle(phase === 'dusk' ? 52 : 270, phase === 'day' ? 30 : 136, phase === 'day' ? 16 : 20, sun)
  }
  const color = phase === 'night' ? '#283460' : phase === 'day' ? '#ffffff' : '#ffded2'
  for (const c of clouds) {
    c.x -= (0.6 + c.s * 0.15) * 30 * dt
    if (c.x < -12 * c.s) {
      c.x = W + Math.random() * 80
      c.y = 10 + Math.random() * 100
    }
    cloud(c.x, c.y, c.s, color)
  }
}

function badge (count) {
  if (!(count > 0)) return
  const label = count > 99 ? '99+' : String(count)
  const w = 30 + label.length * 12
  const x = W - w - 8
  const y = 8
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.roundRect(x, y, w, 26, 8)
  ctx.fill()
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.strokeRect(x + 7.5, y + 7.5, 15, 11)
  ctx.beginPath()
  ctx.moveTo(x + 7.5, y + 7.5)
  ctx.lineTo(x + 15, y + 13)
  ctx.lineTo(x + 22.5, y + 7.5)
  ctx.stroke()
  text(label, x + 28, y + 6, 2, LINE)
}

function flock (now, dt) {
  sky(now, dt, frame.phase)
  const t = now / 1000
  bird(40 + 10 * Math.sin(t * 0.7), 34 + 6 * Math.sin(t * 2.1), 2, Math.floor(now / 180) % 2 === 1)
  bird(84 + 8 * Math.sin(t * 0.9 + 1), 104 + 5 * Math.sin(t * 2.4 + 1), 2, Math.floor(now / 160 + 1) % 2 === 1)
  const down = Math.floor(now / 220) % 2 === 1
  bird(150 + 18 * Math.sin(t * 0.5), 58 + 10 * Math.sin(t * 1.6) + (down ? 3 : 0), 4, down)
  badge(frame.badge)
}

// ---------------------------------------------------------------- cards

function card () {
  rect(0, 0, W, H, BG)
  const accent = COLORS[frame.color] || FG
  rect(0, 0, 6, H, accent)
  bird(W - 46, 8, 2, false)
  text(frame.title, 18, 12, 2, DIM)
  const big = String(frame.big || '')
  const bigSize = big.length <= 12 ? 4 : 3
  text(big, 18, 40, bigSize, accent)
  let y = bigSize === 4 ? 84 : 76
  const bars = Array.isArray(frame.bars) ? frame.bars : []
  for (const [i, line] of (Array.isArray(frame.lines) ? frame.lines : []).slice(0, 4).entries()) {
    text(line, 18, y, 2, FG)
    const k = bars[i]
    if (typeof k === 'number' && k >= 0) {
      ctx.strokeStyle = DIM
      ctx.strokeRect(214.5, y + 2.5, 89, 9)
      const fill = Math.round(86 * Math.min(1, k))
      if (fill > 0) rect(216, y + 4, fill, 6, accent)
    }
    y += 20
  }
  if (typeof frame.bar === 'number' && frame.bar >= 0) {
    ctx.strokeStyle = DIM
    ctx.strokeRect(18.5, H - 15.5, W - 37, 9)
    const fill = Math.round((W - 40) * Math.min(1, frame.bar))
    if (fill > 0) rect(20, H - 14, fill, 6, accent)
  }
}

function clock (now) {
  rect(0, 0, W, H, BG)
  bird(W - 46, 8, 2, Math.floor(now / 400) % 2 === 1)
  const time = String(frame.time || '')
  const ampm = String(frame.ampm || '')
  const tw = textWidth(time, 7)
  const aw = ampm ? textWidth(ampm, 3) + 8 : 0
  const x = (W - tw - aw) / 2
  text(time, x, 40, 7, FG)
  if (ampm) text(ampm, x + tw + 8, 70, 3, DIM)
  text(frame.date, W / 2, 118, 2, COLORS.blue, 'center')
}

// ---------------------------------------------------------------- music

let coverImage = null // { id, image: ImageBitmap }
let spin = 0

function minutes (s) {
  s = Math.max(0, Math.floor(s))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function wrap (value, max) {
  const words = String(value || '').split(' ')
  const lines = []
  let line = ''
  for (const word of words) {
    if ((line + ' ' + word).trim().length > max) {
      if (line) lines.push(line)
      line = word.slice(0, max)
    } else line = (line + ' ' + word).trim()
  }
  if (line) lines.push(line)
  return lines
}

// A pixel note on a dark sleeve, for a song with no cover.
function sleeve (x, y) {
  rect(x, y, COVER, COVER, '#1a2a44')
  rect(x + 50, y + 22, 6, 40, '#34acff')
  rect(x + 56, y + 22, 14, 6, '#34acff')
  rect(x + 64, y + 28, 6, 8, '#34acff')
  circle(x + 44, y + 64, 9, '#34acff')
}

function vinyl (cx, cy, r, angle) {
  circle(cx, cy, r, '#121216')
  for (const gr of [r - 4, r - 10, r - 16, r - 22]) ring(cx, cy, gr, '#2a2a32')
  // The light on the grooves turns with the record.
  for (const a of [angle, angle + Math.PI]) {
    for (let d = 22; d < r - 2; d += 2) rect(cx + d * Math.cos(a), cy + d * Math.sin(a), 2, 2, '#5a5a66')
  }
  circle(cx, cy, 16, '#34acff')
  circle(cx, cy, 3, BG)
}

function music (now, dt) {
  rect(0, 0, W, H, BG)
  bird(W - 46, 8, 2, frame.playing && Math.floor(now / 300) % 2 === 1)
  text(frame.playing ? 'Now playing' : frame.title === 'Nothing playing' ? 'Music' : 'Paused', 12, 12, 2, DIM)
  if (frame.playing) spin += dt * Math.PI * 1.2
  vinyl(122, 88, 46, spin)
  if (coverImage && coverImage.id === frame.cover) {
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(coverImage.image, 12, 40, COVER, COVER)
  } else sleeve(12, 40)
  // The title and the artist share three lines; the title has two at most.
  let y = 40
  const title = wrap(frame.title, 12).slice(0, 2)
  for (const line of title) {
    text(line, 174, y, 2, FG)
    y += 20
  }
  for (const line of wrap(frame.artist, 12).slice(0, 3 - title.length)) {
    text(line, 174, y + 4, 2, COLORS.blue)
    y += 20
  }
  if (frame.dur > 0) {
    const pos = Math.min(frame.dur, frame.pos + (frame.playing ? (now - frameAt) / 1000 : 0))
    ctx.strokeStyle = DIM
    ctx.strokeRect(174.5, 112.5, 133, 7)
    const fill = Math.round(130 * pos / frame.dur)
    if (fill > 0) rect(176, 114, fill, 4, COLORS.blue)
    text(`${minutes(pos)} / ${minutes(frame.dur)}`, 174, 126, 1, DIM)
  }
}

// ---------------------------------------------------------------- the loop

let last = performance.now()

function draw (now) {
  requestAnimationFrame(draw)
  if (now - last < FRAME_MS - 1) return
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  const dpr = window.devicePixelRatio || 1
  const cw = Math.round(canvas.clientWidth * dpr)
  const ch = Math.round(canvas.clientHeight * dpr)
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw
    canvas.height = ch
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, cw, ch)
  // Whole pixels where it fits, so the birds stay sharp.
  const fitScale = Math.min(cw / W, ch / H)
  const k = fitScale >= 1 ? Math.floor(fitScale) : fitScale
  ctx.setTransform(k, 0, 0, k, Math.round((cw - W * k) / 2), Math.round((ch - H * k) / 2))
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, W, H)
  ctx.clip()
  if (frame.screen === 'card') card()
  else if (frame.screen === 'clock') clock(now)
  else if (frame.screen === 'music') music(now, dt)
  else flock(now, dt)
  ctx.restore()
}

peerStat.onFrame((value) => {
  if (!value || typeof value !== 'object') return
  frame = value
  frameAt = performance.now()
})

peerStat.onCover(async ({ id, pixels } = {}) => {
  if (typeof id !== 'string' || typeof pixels !== 'string' || pixels.length !== COVER_BASE64) return
  let image
  try {
    const raw = atob(pixels)
    const bytes = new Uint8ClampedArray(COVER * COVER * 4)
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i)
    image = await createImageBitmap(new ImageData(bytes, COVER, COVER))
  } catch {
    return
  }
  coverImage?.image.close()
  coverImage = { id, image }
})

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') peerStat.close()
  else if (event.key === ' ' || event.key === 'Enter' || event.key === 'ArrowRight') peerStat.next()
})
window.addEventListener('click', () => peerStat.next())
requestAnimationFrame(draw)
