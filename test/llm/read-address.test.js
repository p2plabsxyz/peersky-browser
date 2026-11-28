// Where an AI web read really connected (src/llm/read-address.js): a read
// is marked with a header, the browser session's webRequest hooks take the
// mark off before anything is sent and say which address answered, and the
// read asks before it uses the answer.

import { expect } from 'chai'
import fs from 'fs'
import { READ_MARK, createReadAddresses } from '../../src/llm/read-address.js'

function fakeRequest () {
  const headers = {}
  return { headers, setHeader: (name, value) => { headers[name] = value } }
}

describe('AI web reads: the address an answer came from', function () {
  it('marks a read only on a session whose hooks take the mark off again', function () {
    const track = createReadAddresses()
    const session = {}
    const request = fakeRequest()
    expect(track.mark(request, session)).to.equal(null)
    expect(track.mark(request, null)).to.equal(null)
    expect(request.headers).to.deep.equal({})
    track.arm(session)
    const mark = track.mark(request, session)
    expect(mark).to.match(/^[0-9a-f]{32}$/)
    expect(request.headers).to.deep.equal({ [READ_MARK]: mark })
    // Another session stays unmarked.
    expect(track.mark(fakeRequest(), {})).to.equal(null)
  })

  it('takes the mark off before the request is sent, whoever set it and however it is spelled', function () {
    const track = createReadAddresses()
    const session = {}
    track.arm(session)
    const mark = track.mark(fakeRequest(), session)
    const details = { id: 7, requestHeaders: { Accept: 'text/html', 'X-PeerSky-Read': mark, 'User-Agent': 'x' } }
    expect(track.take(details)).to.equal(true)
    expect(details.requestHeaders).to.deep.equal({ Accept: 'text/html', 'User-Agent': 'x' })
    // One a page forged goes too, and is matched to nothing.
    const forged = { id: 8, requestHeaders: { 'x-peersky-read': 'f'.repeat(32), 'X-PEERSKY-READ': ['not a mark'] } }
    expect(track.take(forged)).to.equal(true)
    expect(forged.requestHeaders).to.deep.equal({})
    track.note({ id: 8, ip: '127.0.0.1' })
    // A request without one is left alone.
    const plain = { id: 9, requestHeaders: { Accept: '*/*' } }
    expect(track.take(plain)).to.equal(false)
    expect(plain.requestHeaders).to.deep.equal({ Accept: '*/*' })
    for (const none of [null, undefined, {}, { requestHeaders: null }]) expect(track.take(none)).to.equal(false)
  })

  it('says where the answer came from, once, to the read that was marked', async function () {
    const track = createReadAddresses()
    const session = {}
    track.arm(session)
    const one = track.mark(fakeRequest(), session)
    const two = track.mark(fakeRequest(), session)
    track.take({ id: 1, requestHeaders: { [READ_MARK]: one } })
    track.take({ id: 2, requestHeaders: { [READ_MARK]: two } })
    track.note({ id: 2, ip: '192.168.1.1', fromCache: false })
    track.note({ id: 1, ip: '93.184.215.14', fromCache: false })
    // A later word about the same request changes nothing.
    track.note({ id: 1, ip: '10.0.0.1' })
    expect(await track.addressOf(one)).to.deep.equal({ ip: '93.184.215.14', fromCache: false, sent: true })
    expect(await track.addressOf(two)).to.deep.equal({ ip: '192.168.1.1', fromCache: false, sent: true })
    expect(await track.addressOf(one)).to.equal(null)
    expect(await track.addressOf('0'.repeat(32))).to.equal(null)
    // From the browser's cache: no address, and it says so.
    const cached = track.mark(fakeRequest(), session)
    track.take({ id: 3, requestHeaders: { [READ_MARK]: cached } })
    track.note({ id: 3, fromCache: true })
    expect(await track.addressOf(cached)).to.deep.equal({ ip: '', fromCache: true, sent: true })
  })

  it('waits for the address when the read asks first, and gives up when the browser never says', async function () {
    const track = createReadAddresses({ wait: 40 })
    const session = {}
    track.arm(session)
    const mark = track.mark(fakeRequest(), session)
    track.take({ id: 1, requestHeaders: { [READ_MARK]: mark } })
    const asked = track.addressOf(mark)
    setTimeout(() => track.note({ id: 1, ip: '93.184.215.14' }), 5)
    expect(await asked).to.deep.equal({ ip: '93.184.215.14', fromCache: false, sent: true })
    const silent = track.mark(fakeRequest(), session)
    track.take({ id: 2, requestHeaders: { [READ_MARK]: silent } })
    expect(await track.addressOf(silent)).to.equal(null)
    // Over, or forgotten: what comes later is for no one.
    const gone = track.mark(fakeRequest(), session)
    track.take({ id: 3, requestHeaders: { [READ_MARK]: gone } })
    track.done({ id: 3 })
    track.note({ id: 3, ip: '93.184.215.14' })
    expect(await track.addressOf(gone)).to.equal(null)
    const dropped = track.mark(fakeRequest(), session)
    track.forget(dropped)
    expect(await track.addressOf(dropped)).to.equal(null)
  })

  it('knows a request the browser answered itself: its headers never went out', async function () {
    const track = createReadAddresses()
    const session = {}
    track.arm(session)
    const mark = track.mark(fakeRequest(), session)
    // http to a site the browser knows to be https only: a redirect with no
    // request sent, so no address.
    expect(await track.addressOf(mark)).to.deep.equal({ ip: '', fromCache: false, sent: false })
  })

  it('holds a bounded number of reads', async function () {
    const track = createReadAddresses()
    const session = {}
    track.arm(session)
    const first = track.mark(fakeRequest(), session)
    for (let i = 0; i < 300; i++) track.mark(fakeRequest(), session)
    expect(await track.addressOf(first)).to.equal(null)
  })

  it('is fed by the browser session\'s request hooks, and handed to the search', function () {
    const main = fs.readFileSync(new URL('../../src/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const bridge = main.slice(main.indexOf('function installExtensionWebRequestBridge (session) {'), main.indexOf("app.on('window-all-closed'"))
    // The mark comes off in every way the headers go back.
    expect(bridge).to.include('const read = readAddresses.take(details)')
    expect(bridge.indexOf('const read = readAddresses.take(details)')).to.be.below(bridge.indexOf('const stamped = stampVetted(details)'))
    expect(bridge).to.include('callback(read ? { requestHeaders: details.requestHeaders } : {})')
    expect(bridge).to.include('callback(read && !result?.requestHeaders ? { ...result, requestHeaders: details.requestHeaders } : result)')
    // The address is noted for an answer and for a redirect, before anything else can return.
    expect(bridge).to.match(/onBeforeRedirect\(\{ urls: \['<all_urls>'\] \}, async \(details\) => \{\n(\s+\/\/.*\n)*\s+readAddresses\.note\(details\)/)
    expect(bridge).to.match(/onResponseStarted\(\{ urls: \['<all_urls>'\] \}, async \(details\) => \{\n(\s+\/\/.*\n)*\s+readAddresses\.note\(details\)/)
    expect(bridge).to.match(/onCompleted\(\{ urls: \['<all_urls>'\] \}, async \(details\) => \{\n\s+readAddresses\.done\(details\)/)
    expect(bridge).to.match(/onErrorOccurred\(\{ urls: \['<all_urls>'\] \}, async \(details\) => \{\n\s+readAddresses\.done\(details\)/)
    // Reads are marked only once those hooks are in place.
    expect(bridge.trimEnd().endsWith('readAddresses.arm(session)\n}')).to.equal(true)
    expect(main).to.include('configureWebSearch({ session: userSession, logIn: logInToVpnProxy, track: readAddresses })')
    const llm = fs.readFileSync(new URL('../../src/llm/index.js', import.meta.url), 'utf8')
    expect(llm).to.include('searchFetch = searchModule.makeSearchFetch({ ...(session ? { getSession: () => session } : {}), logIn, ...(track ? { track } : {}) })')
  })
})
