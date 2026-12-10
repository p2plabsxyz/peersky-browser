/**
 * Web Serial, as in Chrome. A page asks for a serial port, which it can only
 * do on a click (navigator.serial.requestPort()), and a chooser comes up over
 * its tab: it names the site, lists the ports that match what the page asked
 * for as they come and go, and has Cancel and Connect. The page gets the one
 * port picked, and nothing about the others. Electron showed nothing and the
 * page got "No port selected by the user", so a site could not flash an
 * e-reader or talk to a board.
 *
 * Who may ask is decided in permissions.js (serialPortsAllowed). A port picked
 * stays the site's until PeerSky quits, kept by Electron in memory, so
 * navigator.serial.getPorts() finds it again on the site's next page. The
 * chooser goes, picking nothing, when its tab goes to another page or closes,
 * and a tab has one at a time.
 *
 * The window draws the chooser (pages/tab-dialogs.js); only a port listed in
 * it is ever handed to the page.
 */
import { askInTab, closeTabDialogs, tabHost, updateTabDialog } from './tab-dialogs.js'

export const SERIAL_DIALOG = 'serial-port'

// More than any computer has, so a list that keeps growing stays usable.
export const PORT_LIMIT = 100
export const LABEL_LIMIT = 200

// By the webContents id of a tab's page: its chooser while it is up.
const choosers = new Map()
const navigationWatched = new Set() // webContents ids
const withChooser = new WeakSet() // sessions

/**
 * Chrome's title: "example.com wants to connect to a serial port" for a web
 * page, the scheme too for any other address with a host.
 */
export function chooserTitle (pageUrl) {
  let parsed = null
  try {
    parsed = new URL(pageUrl)
  } catch {}
  let who = 'This page'
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) who = parsed.host
  else if (parsed?.host) who = `${parsed.protocol}//${parsed.host}`
  return `${who} wants to connect to a serial port`
}

/**
 * What a port is called in the list, as in Chrome: its name and its path, as
 * "USB JTAG/serial debug unit (cu.usbmodem101)", or the path alone. The name
 * comes from the device, so control and direction characters are dropped and
 * a long one is cut short.
 */
export function portLabel (port) {
  const clean = (text) => (typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '')
  const path = clean(port?.portName)
  const name = clean(port?.displayName)
  const label = name && path && name !== path ? `${name} (${path})` : (name || path || 'Serial port')
  return label.length > LABEL_LIMIT ? `${label.slice(0, LABEL_LIMIT)}…` : label
}

function addPort (chooser, port) {
  const portId = port?.portId
  if (typeof portId !== 'string' || !portId || chooser.ports.has(portId)) return false
  if (chooser.ports.size >= PORT_LIMIT) return false
  chooser.ports.set(portId, { portId, label: portLabel(port) })
  return true
}

function listed (chooser) {
  return [...chooser.ports.values()]
}

function idOf (contents) {
  try {
    return contents && !contents.isDestroyed() ? contents.id : null
  } catch {
    return null
  }
}

function urlOf (contents) {
  try {
    return contents.getURL()
  } catch {
    return ''
  }
}

// Another page in the tab ends the chooser, as in Chrome.
function closeOnNavigation (guest) {
  const id = guest.id
  if (navigationWatched.has(id)) return
  navigationWatched.add(id)
  guest.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details.isSameDocument) closeTabDialogs(id, [SERIAL_DIALOG])
  })
  guest.once('destroyed', () => navigationWatched.delete(id))
}

/**
 * Shows the chooser over guest's tab with the ports Electron found for the
 * page's request. Resolves with the id of the port picked, or '' for Cancel,
 * a chooser taken down, a page that is not a tab's, or a tab that already has
 * a chooser up.
 */
export async function choosePort (guest, portList) {
  const id = idOf(guest)
  if (id == null || !tabHost(guest) || choosers.has(id)) return ''
  const chooser = { dialogId: null, ports: new Map() }
  for (const port of Array.isArray(portList) ? portList : []) addPort(chooser, port)
  choosers.set(id, chooser)
  closeOnNavigation(guest)
  try {
    const answer = await askInTab(guest, {
      kind: SERIAL_DIALOG,
      title: chooserTitle(urlOf(guest)),
      ports: listed(chooser)
    }, { onOpen: (dialogId) => { chooser.dialogId = dialogId } })
    const portId = answer?.portId
    // Only a port still listed: one unplugged as Connect was pressed is not.
    return typeof portId === 'string' && chooser.ports.has(portId) ? portId : ''
  } catch {
    return ''
  } finally {
    choosers.delete(id)
  }
}

/** A port plugged in or unplugged while guest's chooser is up. */
export function portsChanged (guest, port, added) {
  const chooser = choosers.get(idOf(guest))
  if (!chooser) return
  const changed = added ? addPort(chooser, port) : chooser.ports.delete(port?.portId)
  if (changed && chooser.dialogId != null) updateTabDialog(chooser.dialogId, { ports: listed(chooser) })
}

export function setupSerialPorts (session) {
  if (!session || withChooser.has(session)) return
  withChooser.add(session)
  session.on('select-serial-port', (event, portList, guest, callback) => {
    event.preventDefault()
    let answered = false
    const answer = (portId) => {
      if (answered) return
      answered = true
      try {
        callback(portId)
      } catch {}
    }
    choosePort(guest, portList).then(answer, () => answer(''))
  })
  // Electron sends only the ports that match what the page asked for.
  session.on('serial-port-added', (_event, port, guest) => portsChanged(guest, port, true))
  session.on('serial-port-removed', (_event, port, guest) => portsChanged(guest, port, false))
}
