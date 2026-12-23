// Link Device (peersky://backup), laid out as the phone's: my devices, sync
// with another device, and backup files.

const api = window.electronAPI && window.electronAPI.backup
const $ = (id) => document.getElementById(id)

// A pairing code works for an hour (pairing-sessions.js). A new one is shown
// a little before, so one scanned at the last moment still lands.
const PAIRING_LIFE_MS = 55 * 60 * 1000

function formatBytes (bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(1)} ${units[i]}`
}

function plural (count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function minutesLeft (ms) {
  return Math.max(1, Math.ceil(ms / 60000))
}

// Page messages

function showStatus (message, kind = 'info') {
  $('ld-status-text').textContent = message
  $('ld-status').className = `ld-status ${kind}`
  $('ld-status').hidden = false
  $('ld-status').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function hideStatus () {
  $('ld-status').hidden = true
}

$('ld-status-close').addEventListener('click', hideStatus)

function showProgress (label) {
  $('ld-progress-label').textContent = label
  $('ld-progress-bar').removeAttribute('value')
  $('ld-progress').hidden = false
  $('ld-progress').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function hideProgress () {
  $('ld-progress').hidden = true
}

// Copying used to swallow every failure, so a click that copied nothing
// looked the same as one that did. Fall back to a selection copy.
async function copyText (text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch (_) {}
  }
  const scratch = document.createElement('textarea')
  scratch.value = text
  scratch.setAttribute('readonly', '')
  scratch.style.position = 'fixed'
  scratch.style.opacity = '0'
  document.body.appendChild(scratch)
  try {
    scratch.select()
    return document.execCommand('copy')
  } catch (_) {
    return false
  } finally {
    scratch.remove()
  }
}

// True once it is copied.
async function copyFrom (button, text, done) {
  if (!text) return false
  const before = button.textContent
  if (await copyText(text)) {
    button.textContent = done
    setTimeout(() => { button.textContent = before }, 1500)
    return true
  }
  setSyncError('Could not copy it. Select the text and copy it yourself.')
  return false
}

// This computer

function thisComputerName () {
  const platform = String(navigator.userAgentData?.platform || navigator.platform || '')
  if (/mac/i.test(platform)) return 'Mac'
  if (/win/i.test(platform)) return 'Windows PC'
  return 'Linux computer'
}

$('ld-this-device').textContent = thisComputerName()

// My devices: the person's other devices this one has met, as the phone lists
// them. A device is never named, only numbered when there are two of a kind.

let pairedMobile = null
let shownDevice = null

function labelDevices (devices) {
  const byType = new Map()
  for (const device of [...devices].sort((a, b) => (a.firstSeen || 0) - (b.firstSeen || 0))) {
    if (!byType.has(device.type)) byType.set(device.type, [])
    byType.get(device.type).push(device)
  }
  const labels = new Map()
  for (const [type, list] of byType) {
    const name = type === 'phone' ? 'Phone' : 'Desktop'
    list.forEach((device, index) => labels.set(device.id, list.length > 1 ? `${name} ${index + 1}` : name))
  }
  return labels
}

function describeDevice (device, now = Date.now()) {
  if (device.online) return 'Online now'
  if (!device.lastSeen) return 'Not connected yet'
  const minutes = Math.floor((now - device.lastSeen) / 60000)
  if (minutes < 1) return 'Seen just now'
  if (minutes < 60) return `Seen ${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Seen ${plural(hours, 'hour')} ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `Seen ${plural(days, 'day')} ago`
  return `Seen on ${new Date(device.lastSeen).toLocaleDateString()}`
}

function deviceRow ({ icon, title, description, online, onClick }) {
  const row = document.createElement(onClick ? 'button' : 'div')
  row.className = 'ld-row'
  if (onClick) {
    row.type = 'button'
    row.addEventListener('click', onClick)
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'ld-row-icon')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', icon)
  svg.appendChild(use)
  const text = document.createElement('div')
  text.className = 'ld-row-text'
  const titleNode = document.createElement('div')
  titleNode.className = 'ld-row-title'
  titleNode.textContent = title
  text.appendChild(titleNode)
  if (description) {
    const desc = document.createElement('div')
    desc.className = 'ld-row-desc'
    if (online) {
      const dot = document.createElement('span')
      dot.className = 'ld-dot'
      desc.appendChild(dot)
    }
    desc.append(description)
    text.appendChild(desc)
  }
  row.append(svg, text)
  return row
}

async function loadDevices () {
  if (!api) return
  const [listed, paired] = await Promise.all([
    api.listDevices().catch(() => null),
    api.getPairedMobile().catch(() => null)
  ])
  pairedMobile = paired?.success ? paired.paired : null
  const devices = listed?.success && Array.isArray(listed.devices) ? listed.devices : []
  const labels = labelDevices(devices)
  const sorted = [...devices].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    return (b.lastSeen || 0) - (a.lastSeen || 0)
  })
  const list = $('ld-device-list')
  list.replaceChildren()
  for (const device of sorted) {
    const label = labels.get(device.id) || 'Device'
    list.appendChild(deviceRow({
      icon: device.type === 'phone' ? '#i-phone' : '#i-display',
      title: label,
      description: describeDevice(device),
      online: device.online,
      onClick: () => showDevice({ ...device, label })
    }))
  }
  // The phone this computer sent its identity to, before the two have met.
  if (pairedMobile && !devices.some((device) => device.type === 'phone')) {
    const since = pairedMobile.pairedAt ? new Date(pairedMobile.pairedAt).toLocaleDateString() : ''
    list.appendChild(deviceRow({
      icon: '#i-phone',
      title: 'Phone',
      description: since ? `Linked on ${since}. Not connected yet.` : 'Not connected yet.',
      onClick: () => showDevice({ type: 'phone', label: 'Phone', pairedOnly: true, description: since ? `Linked on ${since}. Not connected yet` : 'Not connected yet' })
    }))
  }
  if (list.childElementCount === 0) {
    list.appendChild(deviceRow({
      icon: '#i-display',
      title: 'No other device yet',
      description: 'Your phone and other computers show here once linked and online. To link one, use Sync with another device on either of them.'
    }))
  }
}

function showDevice (device) {
  shownDevice = device
  $('ld-device-title').textContent = device.label
  const status = device.pairedOnly ? device.description : describeDevice(device)
  $('ld-device-details').textContent = device.pairedOnly
    ? `${status}. It has this computer's identity.`
    : device.files === false
      ? `${status}. Linked without private files, so none are shared between the two.`
      : `${status}. Its private files show in Hyperdrive here, and this computer's show there.`
  const isPhone = device.type === 'phone' && Boolean(pairedMobile)
  $('ld-device-move').hidden = !isPhone
  $('ld-device-phone-note').hidden = !isPhone
  $('ld-device-forget').hidden = Boolean(device.pairedOnly)
  $('ld-device').showModal()
}

$('ld-device-ok').addEventListener('click', () => $('ld-device').close())

$('ld-device-forget').addEventListener('click', async () => {
  const device = shownDevice
  $('ld-device').close()
  if (!device?.id) return
  const result = await api.forgetDevice(device.id).catch((error) => ({ success: false, error: error.message }))
  if (!result?.success) showStatus(`Could not remove it: ${result?.error || 'unknown error'}`, 'error')
  await loadDevices()
})

// The old phone is not asked to confirm. It is usually broken, sold or
// already wiped by the time someone moves, so waiting on it would fail
// exactly when it is needed.
$('ld-device-move').addEventListener('click', async () => {
  $('ld-device').close()
  try {
    const result = await api.forgetPairedMobile()
    if (!result?.success) throw new Error(result?.error || 'Could not release the phone')
    await loadDevices()
    showStatus('This computer can send to a new phone now. Open Sync with another device and choose Send from here.', 'success')
  } catch (error) {
    showStatus(error.message, 'error')
  }
})

// Private files, which a transfer and a backup may leave out

let privateCount = null
let privateError = null
// A phone is always sent the private files key (identity-transfer.js).
let privateKeyHeld = false

function updatePrivateSummaries () {
  for (const [checkbox, details] of [[$('ld-send-private'), $('ld-send-private-list')], [$('ld-backup-private'), $('ld-backup-private-list')]]) {
    const relevant = privateError !== null || privateCount > 0
    details.hidden = !relevant
    if (!relevant) continue
    details.dataset.excluded = String(!checkbox.checked)
    const noun = privateCount === 1 ? 'private file' : 'private files'
    details.querySelector('summary').textContent = privateError ||
      (checkbox.checked ? `${privateCount} ${noun} included.` : `${privateCount} ${noun} left out.`)
  }
}

async function loadPrivateFiles () {
  if (!api) return
  let items = []
  try {
    const response = await api.listPrivateHyperdrives()
    if (!response.success) throw new Error(response.error)
    items = Array.isArray(response.items) ? response.items : []
    privateCount = items.length
    privateKeyHeld = response.hasKey === true
    privateError = null
  } catch (error) {
    privateCount = null
    privateError = `Could not list private files: ${error.message}`
  }
  for (const list of document.querySelectorAll('[data-private-list]')) {
    list.replaceChildren()
    for (const item of items) {
      const row = document.createElement('li')
      const link = document.createElement('a')
      link.href = item.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.textContent = item.name
      row.appendChild(link)
      list.appendChild(row)
    }
  }
  updatePrivateSummaries()
  renderSync()
}

$('ld-send-private').addEventListener('change', updatePrivateSummaries)
$('ld-backup-private').addEventListener('change', updatePrivateSummaries)

// Sync with another device. Each way is four steps, the same as on the
// phone: a step that is done turns green with a check, the one to do now is
// marked and shows what to do, and the rest wait.

const sync = {
  direction: 'receive',
  pairing: null, // { code, expiresAt }
  pairingRenewed: false,
  // Receive here moves to its second step once the person copies the code or
  // goes to scan or paste what the other device shows: this computer cannot
  // see the other device take its code.
  receiveStep: 1,
  // That code, so its step stays done while it works, the window closed and
  // opened again.
  pairingTaken: '',
  target: '', // the other device's pairing code, to send to
  packing: false,
  sending: null, // { address, code, expiresAt, toPhone, saysTook, included, sent }
  done: null, // { title, text }
  incoming: null, // what came in, checked, waiting for a yes
  working: false,
  receiveEnded: false,
  sendEnded: false
}

function setSyncError (message) {
  $('ld-sync-error').textContent = message || ''
}

// Said right under the field the code or link goes in.
function setCodeError (message) {
  const receiving = sync.direction === 'receive'
  $('ld-receive-input-error').textContent = receiving ? message || '' : ''
  $('ld-send-input-error').textContent = receiving ? '' : message || ''
}

function invalidCodeText () {
  return sync.direction === 'receive' ? 'This link is not valid.' : 'This code is not valid.'
}

function show (id, visible) {
  $(id).hidden = !visible
}

function receiveStep () {
  if (sync.incoming) return 4
  if (sync.working) return 3
  return sync.receiveStep
}

function sendStep () {
  if (sync.sending) return sync.sending.sent >= 1 ? 4 : 3
  if (sync.target || sync.packing) return 2
  return 1
}

function checkIcon () {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', '#i-check')
  svg.appendChild(use)
  return svg
}

const STEP_STATES = { done: 'Done', current: 'Now', waiting: 'Next' }

function markSteps (list, current) {
  for (const item of list.children) {
    const step = Number(item.dataset.step)
    const state = step < current ? 'done' : step === current ? 'current' : 'waiting'
    if (item.dataset.state === state) continue
    item.dataset.state = state
    if (state === 'current') item.setAttribute('aria-current', 'step')
    else item.removeAttribute('aria-current')
    const mark = item.querySelector('.ld-steps-mark')
    mark.replaceChildren(state === 'done' ? checkIcon() : document.createTextNode(String(step)))
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', `Step ${step}, ${STEP_STATES[state].toLowerCase()}`)
  }
}

function renderSync () {
  const receiving = sync.direction === 'receive'
  const finished = Boolean(sync.done)
  // Part way through one way, the other is not offered.
  const midway = sync.working || Boolean(sync.incoming) || sync.packing || Boolean(sync.sending)
  show('ld-sync-done', finished)
  show('ld-sync-tabs', !finished && !midway)
  show('ld-receive', !finished && receiving)
  show('ld-send', !finished && !receiving)
  $('ld-sync-close').disabled = sync.working || sync.packing

  $('ld-tab-receive').setAttribute('aria-selected', String(receiving))
  $('ld-tab-send').setAttribute('aria-selected', String(!receiving))
  show('ld-receive-ended', receiving && sync.receiveEnded)
  show('ld-send-ended', !receiving && sync.sendEnded)

  const toReceive = receiveStep()
  const toSend = sendStep()
  markSteps($('ld-receive-steps'), toReceive)
  markSteps($('ld-send-steps'), toSend)

  // The field and Scan code and Paste, while a code or link is wanted.
  show('ld-code-buttons', !finished && (receiving ? toReceive <= 2 : toSend === 1))
  show('ld-receive-input', toReceive <= 2)
  show('ld-send-input', toSend === 1)
  $('ld-paste').textContent = receiving ? 'Paste link' : 'Paste code'

  const toPhone = deviceTypeOf(sync.target || '') === 'mobile'
  show('ld-send-target', toSend === 2 && !sync.packing)
  $('ld-send-target-text').textContent = toPhone ? 'A phone\'s code' : 'Another computer\'s code'
  $('ld-send-what').textContent = toPhone
    ? privateKeyHeld || privateCount > 0
      ? 'The phone gets your open pages, bookmarks, PeerChat rooms, recent notes and the key to your private files. Nothing private downloads now. Each file comes when you open it on the phone.'
      : 'The phone gets your open pages, bookmarks, PeerChat rooms and recent notes.'
    : 'The other computer gets everything on this one.'
  // A phone takes no choice here: it always gets the key, never the files.
  show('ld-send-private-choice', !toPhone)
  show('ld-send-choose', !sync.packing)
  // A phone takes a send, never a saved file: it refuses a desktop's zip.
  show('ld-send-file-note', !toPhone)
  show('ld-send-working', sync.packing)
  renderSending()
  renderLives()
  renderCodeStep()
}

// The code stays while it works: its step, done, opens again with a click to
// copy it or show it to scan, until the other device's link is in.
const codeStep = $('ld-receive-steps').querySelector('[data-step="1"]')
const codeStepHead = codeStep.querySelector('.ld-steps-head')

function renderCodeStep () {
  const reopens = sync.direction === 'receive' && receiveStep() === 2
  if (!reopens) codeStep.removeAttribute('data-open')
  if (reopens) {
    codeStepHead.setAttribute('role', 'button')
    codeStepHead.setAttribute('tabindex', '0')
    codeStepHead.setAttribute('aria-expanded', String(codeStep.hasAttribute('data-open')))
  } else {
    for (const name of ['role', 'tabindex', 'aria-expanded']) codeStepHead.removeAttribute(name)
  }
}

function toggleCodeStep () {
  if (codeStepHead.getAttribute('role') !== 'button') return
  codeStep.toggleAttribute('data-open')
  renderCodeStep()
}

codeStepHead.addEventListener('click', toggleCodeStep)
codeStepHead.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  toggleCodeStep()
})

function renderSending () {
  const current = sync.sending
  if (!current) return
  const device = current.toPhone ? 'The phone' : 'The other computer'
  const share = Math.min(1, Math.max(0, current.sent))
  $('ld-sending-progress').textContent = share > 0 && share < 1
    ? `${device} has ${Math.floor(share * 100)}% of it so far.`
    : ''
  $('ld-sending-check').textContent = current.saysTook
    ? 'On the phone, tap It matches. It then asks to be opened again, and this moves on by itself once the phone is linked.'
    : `${device} has all of it. On it, choose It matches, then Done here.`
}

function renderLives () {
  const now = Date.now()
  if (sync.pairing) {
    $('ld-pairing-life').textContent = `This code works for ${plural(minutesLeft(sync.pairing.expiresAt - now), 'more minute')}.`
  }
  show('ld-pairing-renewed', sync.pairingRenewed)
  if (sync.sending) {
    $('ld-sending-life').textContent = `The link works for ${plural(minutesLeft(sync.sending.expiresAt - now), 'more minute')}.`
  }
}

async function loadPairing (renewed = false) {
  if (!api) return
  $('ld-pairing-copy').disabled = true
  try {
    const res = await api.getDeviceInfo()
    if (!res.success) throw new Error(res.error)
    sync.pairing = { code: res.pairingPayload, expiresAt: Date.now() + PAIRING_LIFE_MS }
    sync.pairingRenewed = renewed
    $('ld-pairing-qr').setAttribute('src', res.pairingPayload)
    $('ld-pairing-qr').hidden = false
    $('ld-pairing-loading').hidden = true
    $('ld-pairing-copy').disabled = false
  } catch (error) {
    sync.pairing = null
    $('ld-pairing-loading').textContent = `Could not make a code: ${error.message}`
  }
  renderLives()
}

function deviceTypeOf (code) {
  try {
    return new URLSearchParams(String(code).split('?')[1] || '').get('deviceType') || ''
  } catch {
    return ''
  }
}

function setDirection (direction) {
  if (sync.direction !== direction) {
    setSyncError('')
    setCodeError('')
  }
  sync.direction = direction
  renderSync()
}

$('ld-tab-receive').addEventListener('click', () => setDirection('receive'))
$('ld-tab-send').addEventListener('click', () => setDirection('send'))

// Copying this code, or going to scan or paste the other device's link, means
// this code was taken.
function toReceiveStepTwo () {
  if (sync.direction !== 'receive' || sync.receiveStep !== 1) return
  sync.receiveStep = 2
  sync.pairingTaken = sync.pairing?.code || ''
  renderSync()
}

function codeStillTaken () {
  return Boolean(sync.pairing) && sync.pairingTaken === sync.pairing.code && Date.now() <= sync.pairing.expiresAt
}

$('ld-receive-input').addEventListener('focus', toReceiveStepTwo)

function clearCodeFields () {
  $('ld-receive-input').value = ''
  $('ld-send-input').value = ''
}

// A code or link meant for the other way is asked about, as on the phone, and
// the switch happens only on a yes.
function askSwitch (to) {
  const dialog = $('ld-switch')
  $('ld-switch-title').textContent = to === 'send'
    ? 'Looks like you want to send from this device'
    : 'Looks like you want to receive on this device'
  $('ld-switch-text').textContent = to === 'send'
    ? 'That is the other device\'s code for receiving. Switch to Send from here to send to it?'
    : 'That is a link the other device is sending. Switch to Receive here to get it?'
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'switch'), { once: true })
  })
}

// A code or link from Paste, the camera or the fields: a pairing code is
// something to send to, a link something to get. What it is comes from the
// main process, which holds the parsers.
async function takeCode (text) {
  const value = String(text || '').trim()
  setSyncError('')
  setCodeError('')
  if (!value || !api) return
  const res = await api.checkCode(value).catch(() => null)
  if (res?.kind === 'pairing') {
    if (sync.pairing && value === sync.pairing.code) {
      setCodeError('That is this computer\'s own code. Scan it with the other device instead.')
      return
    }
    if (sync.direction !== 'send' && !await askSwitch('send')) return
    sync.target = value
    sync.sendEnded = false
    clearCodeFields()
    setDirection('send')
    return
  }
  if (res?.kind === 'transfer') {
    if (sync.direction !== 'receive' && !await askSwitch('receive')) return
    clearCodeFields()
    sync.receiveStep = 2
    sync.pairingTaken = sync.pairing?.code || ''
    setDirection('receive')
    receive(value)
    return
  }
  setCodeError(invalidCodeText())
}

// As it is typed: text that can no longer become a code or link says so at
// once, and the rest waits for Enter.
async function checkTyped (input) {
  const value = input.value
  const res = await api?.checkCode(value).catch(() => null)
  if (input.value !== value) return
  setCodeError(res?.kind === 'invalid' ? invalidCodeText() : '')
}

for (const input of [$('ld-receive-input'), $('ld-send-input')]) {
  input.addEventListener('input', () => checkTyped(input))
  input.addEventListener('paste', () => setTimeout(() => takeCode(input.value), 0))
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') takeCode(input.value)
  })
}

$('ld-paste').addEventListener('click', async () => {
  toReceiveStepTwo()
  const res = await api.readCode().catch(() => null)
  if (!res?.text) {
    setSyncError(sync.direction === 'receive'
      ? 'There is no PeerSky link on the clipboard. Copy the link the other device shows, then try again.'
      : 'There is no PeerSky code on the clipboard. Copy the code the other device shows, then try again.')
    return
  }
  takeCode(res.text)
})

$('ld-send-target-clear').addEventListener('click', () => {
  sync.target = ''
  renderSync()
})

// Copying the code is giving it to the other device: that step is done.
$('ld-pairing-copy').addEventListener('click', async () => {
  if (await copyFrom($('ld-pairing-copy'), sync.pairing?.code, 'Code copied')) toReceiveStepTwo()
})
$('ld-sending-copy').addEventListener('click', () => copyFrom($('ld-sending-copy'), sync.sending?.address, 'Link copied'))

// The camera. A desktop's webcam is fiddly, so pasting is offered beside it.
let scannerStream = null
let scannerFrame = null

function stopScanner () {
  if (scannerFrame) cancelAnimationFrame(scannerFrame)
  scannerFrame = null
  if (scannerStream) scannerStream.getTracks().forEach((track) => track.stop())
  scannerStream = null
  $('ld-scanner').hidden = true
}

$('ld-scanner-cancel').addEventListener('click', stopScanner)

$('ld-scan').addEventListener('click', async () => {
  setSyncError('')
  toReceiveStepTwo()
  if (!navigator.mediaDevices?.getUserMedia) {
    setSyncError('This computer has no camera PeerSky can use. Paste the code instead.')
    return
  }
  stopScanner()
  const video = $('ld-scanner-video')
  try {
    scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    video.srcObject = scannerStream
    await video.play()
    $('ld-scanner').hidden = false
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const tick = () => {
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        const image = context.getImageData(0, 0, canvas.width, canvas.height)
        const found = window.jsQR?.(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })
        const text = found?.data?.trim() || ''
        if (/^(peersky-identity:|hyper:\/\/)/i.test(text)) {
          stopScanner()
          takeCode(text)
          return
        }
      }
      scannerFrame = requestAnimationFrame(tick)
    }
    scannerFrame = requestAnimationFrame(tick)
  } catch (error) {
    stopScanner()
    setSyncError(`The camera did not open: ${error.message}`)
  }
})

// Receive here: get the link, show its code, and apply it on a yes.

function startWorking (title) {
  sync.working = true
  $('ld-sync-working-title').textContent = title
  $('ld-sync-working-detail').textContent = ''
  $('ld-sync-working-bar').removeAttribute('value')
  renderSync()
}

function stopWorking () {
  sync.working = false
  renderSync()
}

function joinList (parts) {
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
}

function listPhoneSync ({ tabs, bookmarks, privateDrives, chatRooms, notes }) {
  const parts = []
  if (tabs) parts.push(plural(tabs, 'tab'))
  if (bookmarks) parts.push(plural(bookmarks, 'bookmark'))
  if (privateDrives) parts.push('access to its private files')
  if (chatRooms) parts.push(plural(chatRooms, 'PeerChat room'))
  if (notes) parts.push(plural(notes, 'P2PMD note'))
  if (parts.length === 0) return null
  return joinList(parts)
}

function describePhoneSync (res) {
  const list = listPhoneSync(res)
  if (!list && !res.chatName) return 'The phone sent no tabs or bookmarks.'
  let text = list ? `${list} from your phone will be added here, skipping any already here.` : ''
  text = text.charAt(0).toUpperCase() + text.slice(1)
  // PeerChat takes the phone's name. Everything else here is kept.
  text += res.chatName ? ` PeerChat here takes your phone's name, ${res.chatName}.` : ' Nothing here is replaced.'
  if (res.tabs) text += ' The tabs open asleep in a group called Phone.'
  return text.trim()
}

async function receive (address) {
  if (!api) return
  if (sync.incoming) api.discardRestore(sync.incoming.stageId).catch(() => {})
  sync.incoming = null
  sync.receiveEnded = false
  startWorking('Getting your data')
  try {
    const res = await api.fetchRestore(address)
    if (!res.success) throw new Error(res.error)
    sync.incoming = res
    showIncoming(res)
  } catch (error) {
    setSyncError(`It did not come through: ${error.message}`)
  } finally {
    stopWorking()
  }
}

function showIncoming (res) {
  const code = res.verificationCode || ''
  $('ld-confirm-code').textContent = code
  show('ld-confirm-code-box', Boolean(code))
  $('ld-confirm-passphrase').value = ''
  show('ld-confirm-passphrase-field', res.kind === 'backup' && Boolean(res.encrypted))
  if (res.kind === 'phone') {
    $('ld-confirm-title').textContent = 'Does your phone show this code?'
    $('ld-confirm-details').textContent = describePhoneSync(res)
    $('ld-confirm-apply').textContent = 'It matches'
  } else if (res.kind === 'transfer') {
    $('ld-confirm-title').textContent = 'Does the other device show this code?'
    $('ld-confirm-details').textContent = 'Everything from the other computer will replace what is on this one: tabs, identity, PeerChat and P2P data. PeerSky restarts to finish.'
    $('ld-confirm-apply').textContent = 'It matches'
  } else {
    $('ld-confirm-title').textContent = 'Restore this backup?'
    $('ld-confirm-details').textContent = 'Everything from the backup will replace what is on this computer: tabs, identity, PeerChat and P2P data. PeerSky restarts to finish.'
    $('ld-confirm-apply').textContent = 'Restore'
  }
}

$('ld-confirm-cancel').addEventListener('click', () => {
  if (sync.incoming) api.discardRestore(sync.incoming.stageId).catch(() => {})
  sync.incoming = null
  renderSync()
})

$('ld-confirm-apply').addEventListener('click', async () => {
  const current = sync.incoming
  if (!api || !current) return
  let passphrase
  if (current.kind === 'backup' && current.encrypted) {
    passphrase = $('ld-confirm-passphrase').value
    if (!passphrase) {
      $('ld-confirm-passphrase').focus()
      return
    }
  }
  sync.incoming = null
  startWorking(current.kind === 'phone' ? 'Adding to this computer' : 'Restoring')
  try {
    const res = await api.applyRestore(current.stageId, passphrase)
    if (!res.success) throw new Error(res.error)
    // The code that was shown is used up. The next visit shows a new one.
    sync.pairing = null
    if (res.requiresRestart) {
      $('ld-sync').close()
      askRestart()
      return
    }
    const list = listPhoneSync(res.added || {})
    const added = list ? `Added ${list} from your phone.` : 'Everything the phone sent was already here.'
    sync.done = res.linked
      ? { title: 'Your phone is linked', text: `${added} This computer can open your phone's private files, and the phone can open the ones added here.` }
      : { title: 'Added to this computer', text: res.keyKept ? `${added} This computer already uses its own key for private files, so the phone is not linked. To link them, send from this computer to the phone.` : added }
    showDone()
    loadDevices().catch(() => {})
  } catch (error) {
    setSyncError(`The restore did not go through: ${error.message}`)
  } finally {
    stopWorking()
  }
})

// Send from here: pack this computer up for the other device's code.

async function send ({ toFile = false } = {}) {
  if (!api || !sync.target) return
  const includePrivate = deviceTypeOf(sync.target) === 'mobile' || $('ld-send-private').checked
  setSyncError('')
  if (toFile) {
    if (deviceTypeOf(sync.target) === 'mobile') return
    try {
      const res = await api.createIdentityTransfer(sync.target, includePrivate)
      if (res.canceled) return
      if (!res.success) throw new Error(res.error)
      $('ld-sync').close()
      showStatus(`Saved for the other device (${formatBytes(res.bytes)}): ${res.filePath}\n\nOpen it there with Restore from a backup file. It works for 10 minutes.`, 'success')
      await loadDevices()
    } catch (error) {
      setSyncError(`Could not save it: ${error.message}`)
    }
    return
  }
  sync.packing = true
  $('ld-send-working-detail').textContent = ''
  $('ld-send-working-bar').removeAttribute('value')
  renderSync()
  try {
    const res = await api.uploadIdentityTransferHyper(sync.target, includePrivate)
    if (!res.success) throw new Error(res.error)
    sync.sending = {
      address: res.address,
      code: res.verificationCode,
      expiresAt: res.manifest?.identityTransfer?.expiresAt || Date.now() + 10 * 60 * 1000,
      toPhone: deviceTypeOf(sync.target) === 'mobile',
      saysTook: res.included?.saysTook === true,
      included: res.included || {},
      sent: 0
    }
    sync.target = ''
    $('ld-sending-qr').setAttribute('src', res.address)
    // On both steps: the phone shows the code as soon as it has the send.
    $('ld-sending-code').textContent = res.verificationCode || ''
    $('ld-sending-code-early').textContent = res.verificationCode || ''
    $('ld-sending-text').textContent = sync.sending.toPhone
      ? 'On the phone, under Receive here, tap Scan code and point it here.'
      : 'On the other computer, under Receive here, paste this link or scan it.'
    loadDevices().catch(() => {})
    watchSending()
  } catch (error) {
    setSyncError(`Could not send: ${error.message}`)
  } finally {
    sync.packing = false
    renderSync()
  }
}

$('ld-send-go').addEventListener('click', () => send())
$('ld-send-file').addEventListener('click', () => send({ toFile: true }))

// What the done screen says went to the phone.
function describeSent ({ included = {} }) {
  const parts = ['your open pages', 'bookmarks']
  if (included.chat) parts.push('PeerChat rooms')
  if (included.notes) parts.push('recent notes')
  return `It has ${joinList(parts)}. ` + (included.privateFiles
    ? 'It can open your private files, and this computer can open the ones it adds.'
    : 'Your private files stay on this computer.')
}

function showDone () {
  $('ld-done-title').textContent = sync.done.title
  $('ld-done-text').textContent = sync.done.text
  renderSync()
}

// While a send is out: how much the other device has, and once a phone says
// it took the send, the done screen. Nothing more goes out then.
let sendingWatch = null

function watchSending () {
  clearInterval(sendingWatch)
  sendingWatch = setInterval(async () => {
    const current = sync.sending
    if (!current) {
      clearInterval(sendingWatch)
      sendingWatch = null
      return
    }
    const res = await api.sendStatus(current.address).catch(() => null)
    if (sync.sending !== current || !res?.success) return
    if (typeof res.sent === 'number' && res.sent > current.sent) current.sent = res.sent
    if (res.took) {
      sync.sending = null
      sync.done = { title: 'Your phone is linked', text: describeSent(current) }
      api.stopSending(current.address).catch(() => {})
      loadDevices().catch(() => {})
      showDone()
      return
    }
    renderSync()
  }, 1500)
}

function finishSending () {
  const current = sync.sending
  sync.sending = null
  renderSync()
  if (current) api.stopSending(current.address).catch(() => {})
}

$('ld-sending-stop').addEventListener('click', finishSending)
$('ld-sending-done').addEventListener('click', () => {
  finishSending()
  closeSync()
})
$('ld-done-close').addEventListener('click', closeSync)

// Opening and closing

$('ld-sync-open').addEventListener('click', () => {
  hideStatus()
  setSyncError('')
  // A finished sync starts over.
  if (sync.done) {
    sync.done = null
    sync.direction = 'receive'
  }
  if (!sync.sending && !sync.working && !sync.incoming) sync.receiveStep = codeStillTaken() ? 2 : 1
  if (!sync.pairing || Date.now() > sync.pairing.expiresAt) {
    $('ld-pairing-qr').hidden = true
    $('ld-pairing-loading').hidden = false
    $('ld-pairing-loading').textContent = 'Loading...'
    loadPairing().catch(() => {})
  }
  renderSync()
  $('ld-sync').showModal()
})

function closeSync () {
  if (sync.working || sync.packing) return
  stopScanner()
  // What came in and was not taken is dropped, so it is not kept decrypted.
  if (sync.incoming) api.discardRestore(sync.incoming.stageId).catch(() => {})
  sync.incoming = null
  sync.done = null
  $('ld-sync').close()
}

$('ld-sync-close').addEventListener('click', closeSync)
$('ld-sync').addEventListener('cancel', (event) => {
  event.preventDefault()
  closeSync()
})

// Codes and links run out. A pairing code is replaced; a link that ran out
// before the other device had all of it is said to have, as on the phone. One
// the other device has all of is waited on for its code check.
setInterval(() => {
  const now = Date.now()
  // The new code shows under the first step again, for the other device.
  if ($('ld-sync').open && sync.pairing && now > sync.pairing.expiresAt) {
    sync.receiveStep = 1
    loadPairing(true).catch(() => {})
  }
  if (sync.sending && now > sync.sending.expiresAt && sync.sending.sent < 1) {
    sync.sending = null
    sync.sendEnded = true
    sync.direction = 'send'
    renderSync()
  }
  renderLives()
}, 15 * 1000)

if (api && typeof api.onProgress === 'function') {
  api.onProgress((data) => {
    const bar = sync.working ? $('ld-sync-working-bar') : sync.packing ? $('ld-send-working-bar') : $('ld-progress-bar')
    const label = sync.working ? $('ld-sync-working-detail') : sync.packing ? $('ld-send-working-detail') : $('ld-progress-label')
    if ((data.phase === 'create' || data.phase === 'restore') && data.totalBytes) {
      const pct = Math.min(100, Math.round((data.processedBytes / data.totalBytes) * 100))
      bar.value = pct
      label.textContent = data.phase === 'create' ? `Packing up... ${pct}%` : `Unpacking... ${pct}%`
    } else if (data.phase === 'fetch' && data.message) {
      bar.removeAttribute('value')
      label.textContent = data.message
    }
  })
}

// Save a backup file

$('ld-backup-open').addEventListener('click', () => {
  hideStatus()
  $('ld-backup-passphrase').value = ''
  $('ld-backup-confirm').value = ''
  $('ld-backup-show').checked = false
  $('ld-backup-passphrase').type = 'password'
  $('ld-backup-confirm').type = 'password'
  $('ld-backup-error').textContent = ''
  updatePrivateSummaries()
  $('ld-backup').showModal()
  $('ld-backup-passphrase').focus()
})

$('ld-backup-close').addEventListener('click', () => $('ld-backup').close())

$('ld-backup-show').addEventListener('change', () => {
  const type = $('ld-backup-show').checked ? 'text' : 'password'
  $('ld-backup-passphrase').type = type
  $('ld-backup-confirm').type = type
})

$('ld-backup-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const passphrase = $('ld-backup-passphrase').value
  if (passphrase.length < 12) {
    $('ld-backup-error').textContent = 'Use at least 12 characters.'
    return
  }
  if (passphrase !== $('ld-backup-confirm').value) {
    $('ld-backup-error').textContent = 'The two passphrases are not the same.'
    return
  }
  const includePrivate = $('ld-backup-private').checked
  $('ld-backup').close()
  $('ld-backup-passphrase').value = ''
  $('ld-backup-confirm').value = ''
  for (const id of ['ld-backup-open', 'ld-restore-open']) $(id).disabled = true
  showProgress('Packing up your data')
  try {
    const res = await api.create(passphrase, includePrivate)
    if (res.canceled) return
    if (!res.success) throw new Error(res.error)
    showStatus(`Your backup is ready (${formatBytes(res.bytes)}): ${res.filePath}\n\nKeep it somewhere that is not this computer, and keep the passphrase with it. PeerSky cannot open the file without it.`, 'success')
  } catch (error) {
    showStatus(`Could not make the backup: ${error.message}`, 'error')
  } finally {
    hideProgress()
    for (const id of ['ld-backup-open', 'ld-restore-open']) $(id).disabled = false
  }
})

// Restore from a backup file

let chosenBackup = null

$('ld-restore-open').addEventListener('click', async () => {
  if (!api) return
  hideStatus()
  const res = await api.validate().catch((error) => ({ success: false, error: error.message }))
  if (res.canceled) return
  if (!res.success) {
    showStatus(`That file is not a PeerSky backup: ${res.error}`, 'error')
    return
  }
  chosenBackup = res
  const manifest = res.manifest || {}
  const made = manifest.createdAt ? new Date(manifest.createdAt).toLocaleString() : ''
  const encrypted = manifest.kind === 'peersky-encrypted-backup'
  $('ld-restore-details').textContent =
    (made ? `Made ${made}${manifest.peerskyVersion ? ` with PeerSky ${manifest.peerskyVersion}` : ''}. ` : '') +
    'Everything from the backup will replace what is on this computer: tabs, identity, PeerChat and P2P data. PeerSky restarts to finish.'
  $('ld-restore-passphrase').value = ''
  show('ld-restore-passphrase-field', encrypted)
  $('ld-restore-error').textContent = ''
  $('ld-restore').showModal()
  if (encrypted) $('ld-restore-passphrase').focus()
})

$('ld-restore-cancel').addEventListener('click', () => {
  chosenBackup = null
  $('ld-restore').close()
})

$('ld-restore-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!chosenBackup) return
  const encrypted = chosenBackup.manifest?.kind === 'peersky-encrypted-backup'
  const passphrase = encrypted ? $('ld-restore-passphrase').value : undefined
  if (encrypted && !passphrase) {
    $('ld-restore-error').textContent = 'Enter the passphrase for this backup.'
    return
  }
  $('ld-restore-go').disabled = true
  $('ld-restore-cancel').disabled = true
  $('ld-restore-error').textContent = ''
  showProgress('Unpacking your backup')
  try {
    const res = await api.restore(chosenBackup.zipPath, passphrase)
    if (!res.success) throw new Error(res.error)
    chosenBackup = null
    $('ld-restore').close()
    askRestart()
  } catch (error) {
    $('ld-restore-error').textContent = `Could not open the backup: ${error.message}`
  } finally {
    hideProgress()
    $('ld-restore-go').disabled = false
    $('ld-restore-cancel').disabled = false
  }
})

// After a restore the data on disk is new, and what runs is not: PeerSky
// starts again before anything else happens.
function askRestart () {
  $('ld-restart').showModal()
}

$('ld-restart').addEventListener('cancel', (event) => event.preventDefault())
$('ld-restart-go').addEventListener('click', () => api.relaunch())

// Leaving the page drops anything still waiting, so it is not kept decrypted.
window.addEventListener('pagehide', () => {
  if (sync.incoming) api?.discardRestore(sync.incoming.stageId).catch(() => {})
})

loadDevices().catch(() => {})
loadPrivateFiles().catch(() => {})
// Online and last seen change while the page is open.
setInterval(() => {
  if (!document.hidden) loadDevices().catch(() => {})
}, 15 * 1000)
