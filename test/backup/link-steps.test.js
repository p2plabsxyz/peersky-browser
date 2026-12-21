import { expect } from 'chai'
import { promises as fs } from 'fs'

const read = (path) => fs.readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8')

function titles (html, listId) {
  const start = html.indexOf(`id="${listId}"`)
  const list = html.slice(start, html.indexOf('</ol>', start))
  return [...list.matchAll(/<span class="ld-steps-title">([^<]+)<\/span>/g)].map((match) => match[1].replace(/&#39;|&apos;/g, "'"))
}

// He asked for the Link Device steps to show what is done and what is next.
// Each way has four, with the same words as on PeerSky Mobile
// (test/platform/link-device-screen.test.mjs there pins the same list).
describe('Link Device steps', function () {
  it('lists the same four steps each way as the phone', async function () {
    const html = await read('pages/backup.html')
    expect(titles(html, 'ld-receive-steps')).to.deep.equal([
      'Scan this code with the other device',
      'Scan the code it shows back',
      'Get your data',
      'Check that both show the same code'
    ])
    expect(titles(html, 'ld-send-steps')).to.deep.equal([
      "Scan the other device's code",
      'Send',
      'Let the other device scan this',
      'Check that both show the same code'
    ])
  })

  it('turns a finished step green with a check, marks the one to do now, and shows only its body', async function () {
    const html = await read('pages/backup.html')
    expect(html).to.contain('.ld-steps-item[data-state="done"] .ld-steps-mark { border-color: var(--ld-done); background: var(--ld-done); color: #fff; }')
    expect(html).to.contain('.ld-steps-item[data-state="current"] .ld-steps-mark { border: 2px solid var(--ld-accent);')
    expect(html).to.contain('.ld-steps-item:not([data-state="current"]) .ld-steps-body { display: none; }')
    expect(html).to.contain('<symbol id="i-check"')

    const page = await read('pages/static/js/backup.js')
    const mark = page.slice(page.indexOf('function markSteps'), page.indexOf('function renderSync'))
    expect(mark).to.contain("const state = step < current ? 'done' : step === current ? 'current' : 'waiting'")
    expect(mark).to.contain("mark.replaceChildren(state === 'done' ? checkIcon() : document.createTextNode(String(step)))")
    expect(mark).to.contain("item.setAttribute('aria-current', 'step')")
  })

  it('moves on by itself: the code check once the other device has all of it, done once the phone says it took it', async function () {
    const page = await read('pages/static/js/backup.js')
    const step = page.slice(page.indexOf('function sendStep'), page.indexOf('function checkIcon'))
    expect(step).to.contain('if (sync.sending) return sync.sending.sent >= 1 ? 4 : 3')
    const watch = page.slice(page.indexOf('function watchSending'), page.indexOf('function finishSending'))
    expect(watch).to.contain('api.sendStatus(current.address)')
    expect(watch).to.contain('if (res.took) {')
    expect(watch).to.contain("sync.done = { title: 'Your phone is linked', text: describeSent(current) }")
    expect(watch).to.contain('api.stopSending(current.address)')
    // A link the other device has all of is waited on, not said to have run out.
    expect(page).to.contain('if (sync.sending && now > sync.sending.expiresAt && sync.sending.sent < 1) {')
    // The done screen says what went.
    const sent = page.slice(page.indexOf('function describeSent'), page.indexOf('function showDone'))
    expect(sent).to.contain("const parts = ['your open pages', 'bookmarks']")
    expect(sent).to.contain("'Your private files stay on this computer.'")
  })

  // He copied the code instead of letting the other device scan it, and the
  // first step stayed undone until the second was done too.
  it('marks the first step done once its code is copied, and shows a new code under it again', async function () {
    const page = await read('pages/static/js/backup.js')
    const copy = page.slice(page.indexOf("$('ld-pairing-copy').addEventListener"), page.indexOf("$('ld-sending-copy')"))
    expect(copy).to.contain("if (await copyFrom($('ld-pairing-copy'), sync.pairing?.code, 'Code copied')) toReceiveStepTwo()")
    const copyFrom = page.slice(page.indexOf('async function copyFrom'), page.indexOf('// This computer'))
    expect(copyFrom).to.contain('return true')
    // A code that ran out is replaced, and the new one is shown again.
    expect(page).to.contain('sync.receiveStep = 1\n    loadPairing(true)')
  })

  // He copied the code, went back and came again, and the first step was to
  // do once more though the code was the same.
  it('keeps the first step done while its code works, and opens it again with a click', async function () {
    const page = await read('pages/static/js/backup.js')
    const step = page.slice(page.indexOf('function toReceiveStepTwo'), page.indexOf("$('ld-receive-input').addEventListener('focus'"))
    expect(step).to.contain("sync.receiveStep = 2\n  sync.pairingTaken = sync.pairing?.code || ''")
    expect(step).to.contain('return Boolean(sync.pairing) && sync.pairingTaken === sync.pairing.code && Date.now() <= sync.pairing.expiresAt')
    const open = page.slice(page.indexOf("$('ld-sync-open').addEventListener"), page.indexOf('function closeSync'))
    expect(open).to.contain('if (!sync.sending && !sync.working && !sync.incoming) sync.receiveStep = codeStillTaken() ? 2 : 1')
    // A link pasted or scanned is the code having gone too.
    const take = page.slice(page.indexOf('async function takeCode'), page.indexOf('async function checkTyped'))
    expect(take).to.contain("sync.receiveStep = 2\n    sync.pairingTaken = sync.pairing?.code || ''")

    // Done and waiting for the other device's link, the first step is a
    // button that shows its code again, and hides it.
    const code = page.slice(page.indexOf('function renderCodeStep'), page.indexOf('function renderSending'))
    expect(code).to.contain("const reopens = sync.direction === 'receive' && receiveStep() === 2")
    expect(code).to.contain("if (!reopens) codeStep.removeAttribute('data-open')")
    expect(code).to.contain("codeStepHead.setAttribute('aria-expanded', String(codeStep.hasAttribute('data-open')))")
    expect(code).to.contain("codeStep.toggleAttribute('data-open')")
    expect(code).to.contain("if (event.key !== 'Enter' && event.key !== ' ') return")
    expect(page).to.contain('  renderLives()\n  renderCodeStep()\n}')
    const html = await read('pages/backup.html')
    expect(html).to.contain('.ld-steps-item[data-state="done"][data-open] .ld-steps-body { display: block; }')
  })

  // The old phone's data goes once a new phone is linked, in the words the
  // phone uses for its Remove my data row.
  it('says linking a new phone where it says what happens to the old one', async function () {
    const html = await read('pages/backup.html')
    expect(html).to.contain('<p class="ld-note" id="ld-device-phone-note" hidden>Linking a new phone? Remove your data from the old one first,')
    const about = await read('pages/p2p/peerchat/about.html')
    expect(about).to.contain('Linking a new phone is a deliberate step:')
    expect(html + about).not.to.match(/Moving to a new phone/)
  })

  // A phone that sent here before linking came with no key, so waiting for
  // it never helps: the empty list says how to link one.
  it('says how to link a device when none is linked', async function () {
    const page = await read('pages/static/js/backup.js')
    const load = page.slice(page.indexOf('async function loadDevices'), page.indexOf('function showDevice'))
    expect(load).to.contain("title: 'No other device yet'")
    expect(load).to.contain("'Your phone and other computers show here once linked and online. To link one, use Sync with another device on either of them.'")
  })

  // A pairing code in Receive here switched to Send from here without a word.
  it('asks before switching when a code or link is for the other way', async function () {
    const html = await read('pages/backup.html')
    expect(html).to.contain('<dialog id="ld-switch" class="ld-dialog"')
    expect(html).to.contain('<button type="submit" class="ld-btn primary" value="switch">Switch</button>')
    const page = await read('pages/static/js/backup.js')
    const take = page.slice(page.indexOf('async function takeCode'), page.indexOf('async function checkTyped'))
    expect(take).to.contain('const res = await api.checkCode(value)')
    expect(take).to.contain("if (sync.direction !== 'send' && !await askSwitch('send')) return")
    expect(take).to.contain("if (sync.direction !== 'receive' && !await askSwitch('receive')) return")
    const ask = page.slice(page.indexOf('function askSwitch'), page.indexOf('async function takeCode'))
    expect(ask).to.contain("'Looks like you want to send from this device'")
    expect(ask).to.contain("'Looks like you want to receive on this device'")
    expect(ask).to.contain("resolve(dialog.returnValue === 'switch')")
  })

  // He typed hyper://abcd and it was sent off, to fail a minute later.
  it('says right at the field when a link or code is not valid, as it is typed and on Enter', async function () {
    const html = await read('pages/backup.html')
    expect(html).to.contain('<p class="ld-error" id="ld-receive-input-error" role="alert"></p>')
    expect(html).to.contain('<p class="ld-error" id="ld-send-input-error" role="alert"></p>')
    const page = await read('pages/static/js/backup.js')
    expect(page).to.contain("return sync.direction === 'receive' ? 'This link is not valid.' : 'This code is not valid.'")
    const take = page.slice(page.indexOf('async function takeCode'), page.indexOf('async function checkTyped'))
    expect(take).to.contain('  setCodeError(invalidCodeText())\n}')
    const typed = page.slice(page.indexOf('async function checkTyped'), page.indexOf("$('ld-paste').addEventListener"))
    expect(typed).to.contain("setCodeError(res?.kind === 'invalid' ? invalidCodeText() : '')")
    expect(typed).to.contain("input.addEventListener('input', () => checkTyped(input))")
  })

  // A phone refuses a desktop's zip, so a file saved for one could never be
  // opened there.
  it('offers no saved file for a phone, and refuses one if asked', async function () {
    const page = await read('pages/static/js/backup.js')
    const render = page.slice(page.indexOf('function renderSync'), page.indexOf('function renderSending'))
    expect(render).to.contain("show('ld-send-file-note', !toPhone)")
    const send = page.slice(page.indexOf('async function send'), page.indexOf('function describeSent'))
    expect(send).to.contain("if (toFile) {\n    if (deviceTypeOf(sync.target) === 'mobile') return\n")

    const ipc = await read('backup/ipc.js')
    expect(ipc).to.contain("export const PHONE_TAKES_NO_FILE = 'A phone cannot open a saved file. Choose Send instead, and scan it with the phone.'")
    const create = ipc.slice(ipc.indexOf("handle('backup-identity-create'"))
    const refused = create.indexOf("if (deviceTypeOfCode(targetPairingPayload) === 'mobile') {\n        return { success: false, error: PHONE_TAKES_NO_FILE }")
    expect(refused).to.be.above(-1)
    expect(refused).to.be.below(create.indexOf('showSaveDialog'))
  })

  // His decision: a phone always gets the private files key, so there is no
  // box for it, and the line says nothing private downloads until opened.
  // Another computer keeps the box: it gets the files themselves.
  it('offers a phone no private files box, and says what it gets', async function () {
    const html = await read('pages/backup.html')
    const choice = html.slice(html.indexOf('id="ld-send-private-choice"'), html.indexOf('id="ld-send-go"'))
    expect(choice).to.contain('id="ld-send-private"')
    expect(choice).to.contain('id="ld-send-private-list"')

    const page = await read('pages/static/js/backup.js')
    const render = page.slice(page.indexOf('function renderSync'), page.indexOf('function renderSending'))
    expect(render).to.contain("show('ld-send-private-choice', !toPhone)")
    expect(render).to.contain("? privateKeyHeld || privateCount > 0\n      ? 'The phone gets your open pages, bookmarks, PeerChat rooms, recent notes and the key to your private files. Nothing private downloads now. Each file comes when you open it on the phone.'\n      : 'The phone gets your open pages, bookmarks, PeerChat rooms and recent notes.'")
    const send = page.slice(page.indexOf('async function send'), page.indexOf('function describeSent'))
    expect(send).to.contain("const includePrivate = deviceTypeOf(sync.target) === 'mobile' || $('ld-send-private').checked")
    expect(page).to.contain('privateKeyHeld = response.hasKey === true')

    const ipc = await read('backup/ipc.js')
    const list = ipc.slice(ipc.indexOf("handle('backup-private-hyperdrives'"), ipc.indexOf("handle('backup-identity-create'"))
    expect(list).to.contain('return { success: true, items, hasKey }')
  })
})
