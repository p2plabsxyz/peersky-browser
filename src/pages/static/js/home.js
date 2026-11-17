/**
 * Home Page Wallpaper Management
 * Handles dynamic wallpaper loading and updates
 *
 * The wallpaper and its shading are drawn into one canvas the size of the
 * window, in device pixels. As a CSS background it was cut into GPU tiles,
 * and on an HDR MacBook screen thin lines showed where the tiles meet. A
 * canvas reaches the screen in one piece. It draws in standard range, so a
 * photo's HDR gain map (the default wallpaper has one) is not applied.
 * Without a 2D context the CSS background is used, as before.
 */

const DEFAULT_WALLPAPER = 'peersky://static/assets/wallpapers/defaults/ten_lakes.jpg'
// Display P3, as the default wallpapers are: an sRGB canvas would dull them.
const CONTEXT = { alpha: false, colorSpace: 'display-p3' }

let canvas = null
let image = null
let request = 0
let frame = 0
let dprQuery = null

// The shading CSS had on body::before: dark in the top corners and at the
// bottom, so the clock and the bar read over any wallpaper.
function shade (ctx, w, h) {
  const corner = Math.hypot(w, h)
  const bottom = Math.hypot(w / 2, h)
  for (const [x, y, radius, alpha, stop] of [
    [0, 0, corner, 0.4, 0.5],
    [w, 0, corner, 0.4, 0.5],
    [w / 2, h, bottom, 0.5, 0.55]
  ]) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
    gradient.addColorStop(0, `rgba(0, 0, 0, ${alpha})`)
    gradient.addColorStop(stop, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, w, h)
  }
}

function draw () {
  frame = 0
  if (!canvas || !image) return
  const dpr = window.devicePixelRatio || 1
  const w = Math.max(1, Math.round(window.innerWidth * dpr))
  const h = Math.max(1, Math.round(window.innerHeight * dpr))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  const ctx = canvas.getContext('2d', CONTEXT)
  if (!ctx) return
  // As background-size: cover, centered.
  const iw = image.naturalWidth
  const ih = image.naturalHeight
  const scale = Math.max(w / iw, h / ih)
  const sw = w / scale
  const sh = h / scale
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, w, h)
  shade(ctx, w, h)
  document.body.classList.add('wallpaper-drawn')
  watchDpr()
}

function schedule () {
  if (!frame) frame = window.requestAnimationFrame(draw)
}

// Moving the window to a display with another pixel ratio draws again at
// the new size.
function watchDpr () {
  const dpr = window.devicePixelRatio || 1
  if (dprQuery?.dpr === dpr) return
  dprQuery?.query.removeEventListener('change', schedule)
  const query = window.matchMedia(`(resolution: ${dpr}dppx)`)
  query.addEventListener('change', schedule)
  dprQuery = { dpr, query }
}

function useCss (url) {
  document.body.classList.remove('wallpaper-drawn')
  document.body.style.backgroundImage = `url("${url}")`
}

async function load (url) {
  const next = new Image()
  next.decoding = 'async'
  next.src = url
  await next.decode()
  if (!next.naturalWidth || !next.naturalHeight) throw new Error('The wallpaper has no size')
  return next
}

// Apply wallpaper from settings
async function applyWallpaper () {
  const id = ++request
  let url = DEFAULT_WALLPAPER
  try {
    url = await window.electronAPI?.getWallpaperUrl?.() || DEFAULT_WALLPAPER
  } catch (error) {
    console.error('Failed to read the wallpaper setting:', error)
  }
  if (!canvas) {
    useCss(url)
    return
  }
  let next
  try {
    next = await load(url)
  } catch (error) {
    console.error('Failed to apply wallpaper:', error)
    if (id !== request) return
    if (url === DEFAULT_WALLPAPER) {
      useCss(url)
      return
    }
    try {
      next = await load(DEFAULT_WALLPAPER)
    } catch (_) {
      if (id === request) useCss(DEFAULT_WALLPAPER)
      return
    }
  }
  // A newer wallpaper came in while this one loaded.
  if (id !== request) return
  image = next
  document.body.style.backgroundImage = ''
  draw()
}

// Initialize wallpaper system
function initializeWallpaper () {
  const node = document.createElement('canvas')
  node.className = 'home-wallpaper'
  node.setAttribute('aria-hidden', 'true')
  if (node.getContext('2d', CONTEXT)) {
    canvas = node
    document.body.prepend(canvas)
    window.addEventListener('resize', schedule)
    // A restarted GPU process hands the canvas back blank.
    canvas.addEventListener('contextrestored', schedule)
  }

  // Listen for wallpaper changes
  window.electronAPI?.onWallpaperChanged?.(() => {
    applyWallpaper()
  })

  applyWallpaper()
}

// Start wallpaper system
initializeWallpaper()
