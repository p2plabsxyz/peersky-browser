import { autoDetect } from '@serialport/bindings-cpp'
import { SerialPortStream } from '@serialport/stream'
import { BOARD_ID } from './settings.js'

// A PeerSky board for the Peer Stat Display: an ESP32 with a small screen,
// plugged in over USB, that draws the screens it is sent, a JSON object a
// line, and says when its BOOT button is pressed. Its firmware is in
// PeerSky's display repository.
//
// The serial module loads native code, so index.js imports this file only
// once a board is picked in Settings. Boards are found by Espressif's USB
// vendor id in the system's serial list (IOKit, udev, SetupAPI), which opens
// no port: a hub, a phone or a modem that also shows up there is never
// opened, and only the board the person picked is. Never the browser's Web
// Serial, which on a Mac also looks for Bluetooth ports and asks for
// Bluetooth.

export const ESPRESSIF = '303a'
// What the board sends is a short JSON line: anything longer is not its.
const MAX_LINE = 8192
// The board reads a line into 4 KB, its end included. A longer line, or any
// line while 64 KB still wait to go out, is dropped, not queued.
export const MAX_SEND = 4095
const MAX_WAITING = 64 * 1024
// The serial module can miss the moment the port has room again, when the
// board sends something while a line waits for room, and that line then
// never goes out. A line still out after this long closes the link, and
// index.js opens it again at its next look, as after an unplug.
const WRITE_WAIT_MS = 5000

export function isBoardPort (port) {
  const id = String(port?.vendorId ?? '').toLowerCase().replace(/^0x/, '')
  return id === ESPRESSIF
}

// The call-out device on a Mac: the tty one can wait for a carrier that
// never comes.
function devicePath (path) {
  return String(path).replace(/^\/dev\/tty\./, '/dev/cu.')
}

/**
 * The boards plugged in now, each by its USB serial number (the same on any
 * USB port), or by its port where it has none.
 */
export async function findBoards ({ binding = autoDetect() } = {}) {
  const boards = new Map()
  for (const port of await binding.list()) {
    if (!isBoardPort(port)) continue
    const path = devicePath(port.path)
    const serial = String(port.serialNumber ?? '')
    const id = /^[\w:.-]{1,64}$/.test(serial) ? serial : path
    if (BOARD_ID.test(id) && !boards.has(id)) boards.set(id, { id, path })
  }
  return [...boards.values()]
}

/**
 * Opens the board at path, a path findBoards gave. onEvent gets each JSON
 * object it sends; onClose once, with why, when it is unplugged, fails, is
 * stuck or is closed.
 */
export function openBoard (path, { onEvent = () => {}, onClose = () => {}, binding = autoDetect() } = {}) {
  return new Promise((resolve, reject) => {
    const port = new SerialPortStream({ binding, path, baudRate: 115200, autoOpen: false })
    let closed = false
    let text = ''
    // Writes not gone out yet when the port closes count as not sent: the
    // stream calls them back only when a write fails.
    const waiting = new Set()
    const finish = (why) => {
      if (closed) return
      closed = true
      for (const done of waiting) done(false)
      onClose(String(why?.message || why || 'closed'))
    }
    const stuck = () => {
      finish(`a line did not go out in ${WRITE_WAIT_MS / 1000} seconds`)
      if (port.isOpen) port.close()
    }
    port.on('data', (chunk) => {
      text += chunk.toString('utf8')
      let at
      while ((at = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, at).trim()
        text = text.slice(at + 1)
        try {
          const event = JSON.parse(line)
          if (event && typeof event === 'object') onEvent(event)
        } catch {} // The chip's own start-up text.
      }
      if (text.length > MAX_LINE) text = ''
    })
    port.on('close', finish)
    port.on('error', finish)
    port.open((error) => {
      if (error) {
        closed = true
        reject(error)
        return
      }
      resolve({
        path,
        write (value) {
          const line = JSON.stringify(value)
          if (closed || !port.isOpen || Buffer.byteLength(line) > MAX_SEND || port.writableLength > MAX_WAITING) {
            return Promise.resolve(false)
          }
          return new Promise((resolve) => {
            const timer = setTimeout(stuck, WRITE_WAIT_MS)
            const done = (sent) => {
              clearTimeout(timer)
              waiting.delete(done)
              resolve(sent)
            }
            waiting.add(done)
            port.write(line + '\n', (error) => done(!error))
          })
        },
        close () {
          return new Promise((resolve) => {
            if (closed || !port.isOpen) return resolve()
            port.close(() => resolve())
          })
        }
      })
    })
  })
}
