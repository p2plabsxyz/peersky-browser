import { app, BrowserWindow, ipcMain, screen, session } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import settingsManager from '../settings-manager.js'
import { createLogger } from '../logger.js'
import { aiIsOn } from '../ai-on.js'
import { assertCaller } from '../backup/ipc-caller.js'
import { getPeerChatRooms } from '../protocols/hyper-handler.js'
import { activeTorrents } from '../protocols/bittorrent-handler.js'
import { activeUploads, watchUploads } from '../protocols/hyper-uploads.js'
import { aiMeshStatusIfRunning } from '../llm/mesh.js'
import { forgetMusic, nowPlaying } from './music.js'
import { boardOf, chosenScreens, mergeStatDisplay, screenOf } from './settings.js'
import {
  aiFeed, buildScreens, coverId, coverLines, messageCard, newMessages, peerChatFeed, phaseFor, transfersFeed
} from './screens.js'

// The Peer Stat Display, on while Settings has it on and a display is
// picked. It shows on a monitor, in a window whose page
// (pages/stat-display.html) reaches nothing but its own two files: full
// screen on a monitor of its own, a window beside PeerSky on the monitor
// PeerSky is on. Or on a PeerSky board plugged in over USB (board.js). Both
// get the same screens (screens.js) from here. While it is off nothing here
// runs: no timer, no window, no listener, and the serial module is not
// loaded.

const log = createLogger('stat-display')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PAGES = path.join(__dirname, '..', 'pages')
const PAGE = path.join(PAGES, 'stat-display.html')
const PAGE_SCRIPT = path.join(PAGES, 'static', 'js', 'stat-display.js')
const PRELOAD = path.join(PAGES, 'stat-display-preload.js')
// In memory: nothing it does is kept.
const PARTITION = 'peer-stat-display'

const GATHER_MS = 2000
const TICK_MS = 1000
// The board shows its night sky when it has heard nothing for 20 seconds.
const RESEND_MS = 5000
const MESSAGE_MS = 10000
const RETRY_MS = 3000
// Turning off waits this long at most for the board's light to go off, and
// again for its port to close: a board that stopped reading is not waited on.
const CLOSE_WAIT_MS = 500
// A press goes to the next screen once in this long, and a board saying
// hello has everything sent again once in this long.
const PRESS_MS = 250
const HELLO_MS = 1000
// A cover goes to the board a part at a time. The board's USB drops what its
// 4 KB buffer has no room for, so from firmware 4 each part waits for the
// board to say it came (and is sent again if not); before that, they go
// spaced out.
const COVER_PART_MS = 40
const PART_WAIT_MS = 1000
const PART_TRIES = 3
const ACKED_PARTS_FW = 4
// The board's screen, which the monitor's page draws scaled up, and how far
// from the edge of the screen a window of it opens.
const GRID_W = 320
const GRID_H = 172
const EDGE = 16

// Where it shows while on: { mode: 'board', id, board } or
// { mode: 'screen', id, win }. Null while off.
let output = null
const ourPages = new Set() // webContents ids
let queue = Promise.resolve()
let showTimers = []
let retryTimer = null
let stopListening = null
let peerchat = null
let ai = null
let music = null
let transfers = null
let screens = []
let index = 0
let shownAt = 0
let popup = null
let pressedAt = 0
let lastSent = ''
let lastSentAt = 0
let lastLed = ''
let coverSent = ''
let gathering = false
let downloadsSource = () => []
let boardLink = null
let ipcReady = false

function setting () {
  return mergeStatDisplay(settingsManager.settings?.statDisplay)
}

// The screens chosen, the AI mesh's only while AI is on.
function chosen () {
  return chosenScreens(setting(), { ai: aiIsOn() })
}

/** The browser's downloads now, from main.js: never a private window's. */
export function setStatDownloads (fn) {
  downloadsSource = typeof fn === 'function' ? fn : () => []
}

// The serial module loads native code, so it is imported only when a board
// is picked or Settings lists the boards. Where it cannot load, there are
// no boards, and Settings says so.
function loadBoardLink () {
  boardLink ??= import('./board.js').catch((error) => {
    log.warn(`USB boards are off: ${error?.message || error}`)
    return null
  })
  return boardLink
}

// ------------------------------------------------------------ its page

let displaySession = null
function ownSession () {
  if (displaySession) return displaySession
  const ses = session.fromPartition(PARTITION)
  // Its own page and script, and nothing else on the computer or any network.
  const own = [PAGE, PAGE_SCRIPT].map((file) => process.platform === 'win32' ? file.toLowerCase() : file)
  ses.webRequest.onBeforeRequest((details, respond) => {
    let file = ''
    try {
      file = details.url.startsWith('file:') ? path.normalize(fileURLToPath(details.url)) : ''
    } catch {}
    if (process.platform === 'win32') file = file.toLowerCase()
    respond({ cancel: !file || !own.includes(file) })
  })
  ses.setPermissionRequestHandler((_wc, _permission, allow) => allow(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  displaySession = ses
  return ses
}

// inWindow: a window with a frame, its size the page's, to move, resize or
// close. Otherwise one without, the size of the monitor, for full screen.
function makePage (bounds, inWindow) {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: inWindow,
    useContentSize: inWindow,
    autoHideMenuBar: true,
    title: 'Peer Stat Display',
    backgroundColor: '#080a10',
    webPreferences: {
      session: ownSession(),
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  const id = win.webContents.id
  ourPages.add(id)
  win.webContents.once('destroyed', () => ourPages.delete(id))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // In a window the page keeps the pointer, which full screen hides.
  win.loadFile(PAGE, inWindow ? { search: 'window' } : {}).catch(() => {})
  return win
}

// ------------------------------------------------------------ the data

async function gather () {
  const current = output
  if (gathering || !current || !showTimers.length) return
  gathering = true
  try {
    const wanted = chosen()
    const [rooms, status, song] = await Promise.all([
      wanted.includes('peerchat') ? getPeerChatRooms().catch(() => null) : null,
      wanted.includes('ai') ? aiMeshStatusIfRunning().catch(() => null) : null,
      wanted.includes('music') ? nowPlaying().catch(() => null) : null
    ])
    if (output !== current || !showTimers.length) return
    // As Settings and AI are now, not as they were when it started to look.
    const s = setting()
    const names = chosen()
    const before = peerchat
    peerchat = names.includes('peerchat') && rooms ? peerChatFeed(rooms, { previews: s.previews }) : null
    ai = names.includes('ai') ? aiFeed(status) : null
    music = names.includes('music') ? song : null
    transfers = names.includes('transfers')
      ? transfersFeed({ downloads: safely(downloadsSource), torrents: safely(activeTorrents), uploads: safely(activeUploads) })
      : null
    const fresh = newMessages(before, peerchat)
    if (fresh.length) {
      const room = fresh.sort((a, b) => b.at - a.at)[0]
      popup = { frame: messageCard(room), until: Date.now() + MESSAGE_MS }
    }
    rebuild(names)
    tick()
  } catch (error) {
    log.warn(`could not gather: ${error?.message || error}`)
  } finally {
    gathering = false
  }
}

function safely (fn) {
  try {
    return fn() || []
  } catch {
    return []
  }
}

// The clock as the home page's: Settings, Appearance, Clock format.
function hour12 () {
  return settingsManager.settings?.clockFormat === '12h'
}

const keyOf = (s) => s?.key || ''

// New screens with fresh numbers, staying on the one shown.
function rebuild (names) {
  const shown = keyOf(screens[index])
  screens = buildScreens({ chosen: names, peerchat, ai, music, transfers, now: new Date(), hour12: hour12() })
  const at = screens.findIndex((s) => keyOf(s) === shown)
  if (at >= 0) {
    index = at
  } else {
    index = 0
    shownAt = Date.now()
  }
}

// AI went off or on: the AI mesh screen goes or comes now.
function aiChanged () {
  ai = null
  if (!showTimers.length) return
  rebuild(chosen())
  lastSent = ''
  tick()
  gather()
}

// ------------------------------------------------------------ the screen

function strip ({ seconds, key, ...frame }) {
  return frame
}

function currentFrame (now) {
  if (popup && now < popup.until) return popup.frame
  popup = null
  if (!screens.length) return { screen: 'sky', phase: phaseFor(new Date()), badge: 0 }
  if (index >= screens.length) index = 0
  if (screens.length > 1 && now - shownAt >= screens[index].seconds * 1000) {
    index = (index + 1) % screens.length
    shownAt = now
  }
  return strip(screens[index])
}

function sendToPage (channel, value) {
  const wc = output?.win?.webContents
  if (!wc || wc.isDestroyed()) return
  wc.send(channel, value)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The promise, or nothing once ms have gone by.
function atMost (promise, ms) {
  let timer
  return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms) })])
    .finally(() => clearTimeout(timer))
}

// The parts of a cover the board has said it has, waited on by "id:y".
const partWaiters = new Map()

function partCame (id, y) {
  const key = `${id}:${y}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(false), PART_WAIT_MS)
    function done (came) {
      clearTimeout(timer)
      partWaiters.delete(key)
      resolve(came)
    }
    partWaiters.set(key, done)
  })
}

// The cover's pixels to the board, a part at a time. False if the board
// never said it had them all, so the next look tries again.
async function sendCover (current, board, id, pixels) {
  for (const line of coverLines(id, Buffer.from(pixels, 'base64'))) {
    if (output !== current || current.board !== board) return false
    if (current.fw < ACKED_PARTS_FW) {
      await board.write(line)
      await wait(COVER_PART_MS)
      continue
    }
    let came = false
    for (let tries = 0; tries < PART_TRIES && !came && current.board === board; tries++) {
      const answer = partCame(id, line.y)
      await board.write(line)
      came = await answer
    }
    if (!came) return false
  }
  return true
}

function tick () {
  const current = output
  if (!current || !showTimers.length) return
  const board = current.board || null
  if (current.mode === 'board' && !board) return
  const now = Date.now()
  const frame = currentFrame(now)
  // A cover goes to the screen once, before the screen that shows it; to a
  // board one at a time.
  if (frame.screen === 'music' && frame.cover && frame.cover !== coverSent && music?.cover && coverId(music.cover) === frame.cover) {
    const id = frame.cover
    if (!board) {
      coverSent = id
      sendToPage('stat-display:cover', { id, pixels: music.cover })
    } else if (!current.coverBusy) {
      coverSent = id
      current.coverBusy = true
      sendCover(current, board, id, music.cover).then((ok) => {
        if (!ok && coverSent === id) coverSent = ''
      }).finally(() => { current.coverBusy = false })
    }
  }
  if (board) {
    const led = (peerchat?.unread ?? 0) > 0 ? 'blue' : 'off'
    if (led !== lastLed) {
      board.write({ led })
      lastLed = led
    }
  }
  const text = JSON.stringify(frame)
  if (text === lastSent && now - lastSentAt < RESEND_MS) return
  if (board) board.write(frame)
  else sendToPage('stat-display:frame', frame)
  lastSent = text
  lastSentAt = now
}

// The board's button, or Space, Enter or a click on the monitor.
function press () {
  const now = Date.now()
  if (now - pressedAt < PRESS_MS) return
  pressedAt = now
  if (popup) {
    popup = null
  } else if (screens.length > 1) {
    index = (index + 1) % screens.length
  }
  shownAt = now
  lastSent = ''
  tick()
}

// Everything goes to the screen again: a board that started over, or a page
// just loaded.
function resendAll () {
  lastSent = ''
  lastLed = ''
  coverSent = ''
  tick()
}

// The screens go round while there is somewhere to show them: a board
// plugged in, or the monitor's window open.
function startShow () {
  if (showTimers.length) return
  watchUploads(true)
  showTimers = [setInterval(gather, GATHER_MS), setInterval(tick, TICK_MS)]
  gather()
}

function stopShow () {
  for (const timer of showTimers) clearInterval(timer)
  showTimers = []
  watchUploads(false)
  forgetMusic()
  for (const done of [...partWaiters.values()]) done(false)
  peerchat = null
  ai = null
  music = null
  transfers = null
  screens = []
  index = 0
  popup = null
  lastSent = ''
  lastLed = ''
  coverSent = ''
}

// ------------------------------------------------------------ the board

function boardEvent (current, event) {
  if (output !== current) return
  if (event.ev === 'button') press()
  else if (event.ev === 'part') partWaiters.get(`${event.cover}:${event.y}`)?.(true)
  else if (event.ev === 'hello') {
    current.fw = Number.isSafeInteger(event.fw) && event.fw > 0 ? event.fw : 0
    const now = Date.now()
    if (now - current.helloAt < HELLO_MS) return
    current.helloAt = now
    resendAll()
  }
}

// Opens the board picked in Settings when it is plugged in, looked for again
// every few seconds. Only that board: another one, or any other serial
// device, is never opened.
async function connectBoard (current) {
  if (output !== current || current.board || current.busy) return
  current.busy = true
  try {
    const link = await loadBoardLink()
    if (!link || output !== current) return
    const found = (await link.findBoards()).find((b) => b.id === current.id)
    if (!found || output !== current) return
    const board = await link.openBoard(found.path, {
      onEvent: (event) => boardEvent(current, event),
      // Unplugged or stuck: looked for again, and opened, at the next look.
      onClose: (why) => {
        if (current.board !== board) return
        current.board = null
        stopShow()
        log.info(`board closed: ${why}`)
      }
    })
    if (output !== current) {
      board.close()
      return
    }
    current.board = board
    current.error = ''
    log.info(`board connected on ${found.path}`)
    board.write({ cmd: 'hello' })
    board.write({ bright: 200 })
    startShow()
  } catch (error) {
    // Once, not every few seconds, while another program has the port.
    const text = String(error?.message || error)
    if (text !== current.error) log.warn(`board not opened: ${text}`)
    current.error = text
  } finally {
    current.busy = false
  }
}

// ------------------------------------------------------------ monitors

function displayFor (id) {
  return screen.getAllDisplays().find((d) => String(d.id) === id) || null
}

// The monitors PeerSky's own windows are on, the display's left out.
function peerSkyMonitors () {
  const ids = new Set()
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || ourPages.has(win.webContents.id) || !win.isVisible() || win.isMinimized()) continue
    ids.add(screen.getDisplayMatching(win.getBounds()).id)
  }
  return ids
}

// The display's window on the monitor PeerSky is on: twice the board's size
// where that takes at most half the screen, else the board's size.
function windowSize ({ workArea }) {
  const scale = workArea.width >= GRID_W * 4 && workArea.height >= GRID_H * 4 ? 2 : 1
  return { width: GRID_W * scale, height: GRID_H * scale }
}

// In the corner away from the pointer, so the window does not land on the
// row just used in Settings.
function placeWindow (win, display) {
  const area = display.workArea
  const [width, height] = win.getSize()
  const pointer = screen.getCursorScreenPoint()
  const x = pointer.x < area.x + area.width / 2 ? area.x + area.width - width - EDGE : area.x + EDGE
  const y = pointer.y < area.y + area.height / 2 ? area.y + area.height - height - EDGE : area.y + EDGE
  win.setPosition(Math.max(area.x, Math.round(x)), Math.max(area.y, Math.round(y)))
}

function openWindow (current) {
  const display = displayFor(current.id)
  if (!display) return // It opens when the monitor is back (display-added).
  // Full screen on the monitor PeerSky is on would hide PeerSky, and Settings
  // with it, until Esc turned the display off: there it is a window instead.
  const inWindow = peerSkyMonitors().has(display.id)
  const win = makePage(inWindow ? windowSize(display) : display.bounds, inWindow)
  if (inWindow) placeWindow(win, display)
  current.win = win
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    if (inWindow) {
      // Without taking the keyboard from Settings.
      win.showInactive()
      return
    }
    win.show()
    win.setFullScreen(true)
  })
  win.webContents.on('did-finish-load', () => resendAll())
  // Closed by the person: the display goes off in Settings too.
  win.once('closed', () => {
    if (current.win !== win) return
    current.win = null
    closeWindow(current)
    if (output === current) turnOff()
  })
  watchBrowserWindows(current)
  startShow()
}

function closeWindow (current) {
  stopShow()
  current.unwatch?.()
  current.unwatch = null
  const win = current.win
  current.win = null
  if (win && !win.isDestroyed()) win.destroy()
}

// A monitor connected or gone.
function monitorsChanged () {
  const current = output
  if (current?.mode !== 'screen') return
  const there = displayFor(current.id)
  if (current.win && !there) closeWindow(current)
  else if (!current.win && there) openWindow(current)
}

// Windows and Linux quit when their last window closes, which the monitor's
// window would stop: it closes with the last browser window.
function watchBrowserWindows (current) {
  if (process.platform === 'darwin' || current.unwatch) return
  const watched = new Set()
  const closed = () => {
    if (output !== current || !current.win) return
    const others = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !ourPages.has(w.webContents.id))
    if (others.length === 0) closeWindow(current)
  }
  const watch = (win) => {
    if (win === current.win || watched.has(win)) return
    watched.add(win)
    win.once('closed', closed)
  }
  const created = (_event, win) => watch(win)
  BrowserWindow.getAllWindows().forEach(watch)
  app.on('browser-window-created', created)
  current.unwatch = () => {
    app.removeListener('browser-window-created', created)
    for (const win of watched) if (!win.isDestroyed()) win.removeListener('closed', closed)
  }
}

function displayLabel (display, i) {
  if (display.label) return display.label
  return display.internal ? 'Built-in display' : `Display ${i + 1}`
}

/**
 * The monitors and the boards there are now, for Settings, with a note when
 * boards cannot be used. A monitor PeerSky is on is marked: the display
 * shows there in a window.
 */
export async function listStatTargets () {
  const s = setting()
  const here = peerSkyMonitors()
  const targets = screen.getAllDisplays().map((d, i) => ({
    value: `screen:${d.id}`,
    label: `${displayLabel(d, i)} (${d.size.width} x ${d.size.height})${here.has(d.id) ? ', where PeerSky is' : ''}`,
    connected: true,
    inWindow: here.has(d.id)
  }))
  let note = ''
  const link = s.enabled ? await loadBoardLink() : null
  if (link) {
    const boards = await link.findBoards().catch(() => [])
    targets.unshift(...boards.map((b) => ({ value: `board:${b.id}`, label: `USB board (${b.path.split(/[\\/]/).pop()})`, connected: true })))
  } else if (s.enabled && (!s.target || boardOf(s.target))) {
    note = 'USB boards cannot be used on this computer.'
  }
  if (s.target && !targets.some((t) => t.value === s.target)) {
    targets.push({ value: s.target, label: boardOf(s.target) ? 'USB board, not plugged in' : 'Monitor, not connected', connected: false })
  }
  if (output?.mode === 'board' && output.target === s.target && output.error) {
    note = 'PeerSky could not open the board. Another program may be using it.'
  }
  return { targets, target: s.target, note }
}

// ------------------------------------------------------------ on and off

function openOutput (target) {
  const id = boardOf(target)
  if (id) {
    const current = { mode: 'board', target, id, board: null, fw: 0, busy: false, error: '', helloAt: 0, coverBusy: false }
    output = current
    connectBoard(current)
    retryTimer = setInterval(() => connectBoard(current), RETRY_MS)
    stopListening = settingsManager.onAiChange?.(aiChanged) || null
    return
  }
  const current = { mode: 'screen', target, id: screenOf(target), win: null, unwatch: null }
  output = current
  screen.on('display-added', monitorsChanged)
  screen.on('display-removed', monitorsChanged)
  const stopAi = settingsManager.onAiChange?.(aiChanged)
  stopListening = () => {
    screen.removeListener('display-added', monitorsChanged)
    screen.removeListener('display-removed', monitorsChanged)
    stopAi?.()
  }
  openWindow(current)
}

async function closeOutput () {
  const current = output
  output = null
  clearInterval(retryTimer)
  retryTimer = null
  stopListening?.()
  stopListening = null
  stopShow()
  if (!current) return
  if (current.mode === 'screen') {
    closeWindow(current)
  } else if (current.board) {
    // The board's light goes off; its screen goes back to the night sky.
    const board = current.board
    current.board = null
    await atMost(board.write({ led: 'off' }), CLOSE_WAIT_MS)
    await atMost(board.close(), CLOSE_WAIT_MS)
  }
}

// Closed on the monitor (Esc, or its window closed): off in Settings too,
// and every Settings page open hears it.
function turnOff () {
  const s = setting()
  if (!s.enabled) return applyStatDisplaySettings()
  const value = { ...s, enabled: false }
  settingsManager.settings.statDisplay = value
  settingsManager.saveSettings().catch((error) => log.warn(`not saved: ${error?.message || error}`))
  settingsManager.applySettingChange('statDisplay', value)
}

/** The display's IPC: its page on a monitor, and Settings listing displays. */
export function setupStatDisplayIpc () {
  if (ipcReady) return
  ipcReady = true
  ipcMain.on('stat-display:event', (event, what) => {
    const win = output?.win
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    if (what === 'next') press()
    else if (what === 'close') turnOff()
  })
  ipcMain.handle('stat-display-targets', async (event) => {
    assertCaller(event, 'settings')
    return listStatTargets()
  })
}

/** Starts, changes or stops the display to match Settings. */
export function applyStatDisplaySettings () {
  queue = queue.then(async () => {
    const s = setting()
    const target = s.enabled ? s.target : ''
    if (output && output.target !== target) await closeOutput()
    if (!target) return
    if (!output) {
      openOutput(target)
    } else if (showTimers.length) {
      // Other screens or message text: a fresh look now, and no message
      // left up with text that is now off.
      popup = null
      screens = []
      index = 0
      lastSent = ''
      gather()
    }
  }).catch((error) => log.warn(`not applied: ${error?.message || error}`))
  return queue
}

export function stopStatDisplay () {
  queue = queue.then(() => closeOutput()).catch(() => {})
  return queue
}
