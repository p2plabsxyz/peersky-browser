// The AI mesh on the local network (src/llm/mesh-lan.js). It follows this
// computer from network to network: it once stayed on the address it started
// with, so on a phone's hotspot no device showed up until PeerSky was
// restarted.

import { expect } from 'chai'
import { EventEmitter } from 'events'
import HyperDHTmDNS from '@p2plabs/hyperdht-mdns'
import { Mesh } from '@p2plabs/peer-llm'
import { MeshLAN } from '../../src/llm/mesh-lan.js'

const HOME = '10.0.0.40'
const HOTSPOT = '10.97.26.156'
const NO_NETWORK = 'No non-loopback IPv4 LAN interface is available'
const IN_USE = 'LAN DHT port 49801 is already in use.'
const family = Buffer.alloc(32, 1)
const work = Buffer.alloc(32, 2)
const hex = (...topics) => topics.map((topic) => topic.toString('hex'))
// Ports of this run's own, for the real ones.
const PORT = 21000 + (process.pid % 4000) * 2
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until (check, what, timeout = 2000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await sleep(2)
  }
}

// What hyperdht-mdns gives a computer: one instance per address and port.
class FakeLAN extends EventEmitter {
  constructor (computer, { port }) {
    super()
    this.computer = computer
    this.host = computer.localHost()
    this.port = port
    this.topics = []
    this.open = false
    this.watching = true
    this.dht = { io: { networkInterfaces: { destroy: async () => { this.watching = false } } } }
    computer.made.push(this)
  }

  async ready () {
    await sleep(2)
    if (this.computer.portTaken || this.computer.open.length > 0) throw new Error(IN_USE)
    this.open = true
  }

  join (topic, opts) {
    expect(opts).to.deep.equal({ server: true, client: true })
    this.topics.push(...hex(topic))
  }

  async leave (topic) {
    this.topics = this.topics.filter((id) => id !== hex(topic)[0])
  }

  async destroy () {
    await sleep(2)
    this.open = false
  }
}

class Computer {
  constructor () {
    this.address = HOME
    this.portTaken = false
    this.made = []
    this.log = []
    this.lan = new MeshLAN({
      port: 49801,
      checkEvery: 5,
      log: (level, message) => this.log.push(`${level}: ${message}`),
      localHost: () => this.localHost(),
      createLAN: (options) => new FakeLAN(this, options)
    })
  }

  get open () {
    return this.made.filter((lan) => lan.open)
  }

  localHost () {
    if (!this.address) throw new Error(NO_NETWORK)
    return this.address
  }

  join (topic) {
    this.lan.join(topic, { server: true, client: true })
  }

  async leaveAll () {
    for (const { topic } of [...this.lan.topics.values()]) await this.lan.leave(topic)
  }
}

describe('the AI mesh on the local network', function () {
  let pc
  beforeEach(function () { pc = new Computer() })
  afterEach(async function () { await pc.leaveAll() })

  it('starts with the first mesh and closes with the last one', async function () {
    await sleep(20)
    expect(pc.made).to.have.length(0)

    pc.join(family)
    pc.join(work)
    await until(() => pc.open[0]?.topics.length === 2, 'both meshes')
    expect(pc.made).to.have.length(1)
    expect(pc.open[0].port).to.equal(49801)
    expect(pc.open[0].topics).to.deep.equal(hex(family, work))

    await pc.lan.leave(family)
    expect(pc.open[0].topics).to.deep.equal(hex(work))
    await pc.lan.leave(work)
    expect(pc.open).to.have.length(0)
    // Nor does it start again with no mesh to look for.
    await sleep(20)
    expect(pc.made).to.have.length(1)
  })

  it('moves to the new network with every mesh, and back', async function () {
    pc.join(family)
    pc.join(work)
    await until(() => pc.open.length === 1, 'the home network')
    pc.address = HOTSPOT
    await until(() => pc.open[0]?.host === HOTSPOT, 'the hotspot')
    expect(pc.open).to.have.length(1)
    expect(pc.open[0].topics).to.deep.equal(hex(family, work))
    pc.address = HOME
    await until(() => pc.open[0]?.host === HOME, 'the home network again')
    expect(pc.open[0].topics).to.deep.equal(hex(family, work))
    expect(pc.log).to.deep.equal([
      `info: [LAN] Listening on ${HOME}:49801`,
      `info: [LAN] Network change detected: ${HOME} -> ${HOTSPOT}`,
      `info: [LAN] Listening on ${HOTSPOT}:49801`,
      `info: [LAN] Network change detected: ${HOTSPOT} -> ${HOME}`,
      `info: [LAN] Listening on ${HOME}:49801`
    ])
  })

  it('stays as it is on the same address, and while there is none', async function () {
    pc.join(family)
    await until(() => pc.open.length === 1, 'the home network')
    pc.address = null
    await sleep(30)
    pc.address = HOME
    await sleep(30)
    expect(pc.made).to.have.length(1)
    expect(pc.open).to.have.length(1)
  })

  it('tries again until it starts, and says each reason once', async function () {
    pc.address = null
    pc.join(family)
    await until(() => pc.log.length === 1, 'the first reason')
    await sleep(30)
    pc.portTaken = true
    pc.address = HOME
    await until(() => pc.made.length > 3, 'a few tries')
    // Each failed one is closed, its network watcher too.
    pc.portTaken = false
    await until(() => pc.open.length === 1, 'the port to be free')
    expect(pc.open[0].topics).to.deep.equal(hex(family))
    expect(pc.made.filter((lan) => lan.watching)).to.deep.equal(pc.open)
    expect(pc.log).to.deep.equal([
      `warn: [LAN] Local discovery unavailable, trying again: ${NO_NETWORK}`,
      `warn: [LAN] Local discovery unavailable, trying again: ${IN_USE}`,
      `info: [LAN] Listening on ${HOME}:49801`
    ])
  })

  it('closes when it is switched off, on again at once or while it starts', async function () {
    pc.join(family)
    await until(() => pc.open.length === 1, 'the first start')
    const left = pc.lan.leave(family)
    pc.join(family)
    await left
    expect(pc.made[0].open).to.equal(false)
    await until(() => pc.open.length === 1, 'the second start')
    expect(pc.made).to.have.length(2)
    expect(pc.open[0].topics).to.deep.equal(hex(family))
    // The new one waited for the port.
    expect(pc.log.filter((line) => line.startsWith('warn'))).to.deep.equal([])

    await pc.lan.leave(family)
    pc.join(work)
    await until(() => pc.made.length === 3, 'the third start')
    await pc.lan.leave(work)
    expect(pc.open).to.have.length(0)
    expect(pc.lan.lan).to.equal(null)
  })

  it('passes on connections and warnings, and an error as a warning', async function () {
    const heard = []
    pc.lan.on('connection', (socket) => heard.push(socket))
    pc.lan.on('warning', (err) => heard.push(err.message))
    pc.join(family)
    await until(() => pc.open.length === 1, 'the network')
    pc.open[0].emit('connection', 'a socket', {})
    pc.open[0].emit('warning', new Error('slow'))
    pc.open[0].emit('error', new Error('lost'))
    expect(heard).to.deep.equal(['a socket', 'slow', 'lost'])
  })

  // The real SDK and hyperdht-mdns on 127.0.0.1, with mDNS in memory: what
  // the mesh asks of a LAN it is given, and that the port is free again.
  it('brings two real devices together again after a move, with no internet', async function () {
    this.timeout(60_000)
    const ads = new Set()
    const devices = []
    const device = async (name, port) => {
      const at = { address: '127.0.0.1', moves: 0 }
      const lan = new MeshLAN({
        port,
        checkEvery: 20,
        log: (level, message) => { if (message.includes('Network change')) at.moves++ },
        localHost: () => at.address,
        createLAN: (options) => new HyperDHTmDNS({ ...options, host: '127.0.0.1', allowLoopback: true, adapter: memoryMDNS(ads), limits: { sweepInterval: 50 } })
      })
      const kept = new Map()
      const storage = { get: async (key) => kept.get(key) ?? null, put: async (key, value) => { kept.set(key, value) } }
      const mesh = new Mesh({ name, lan, storage, bootstrap: [], share: { enabled: false } })
      devices.push(mesh)
      await mesh.ready()
      return { mesh, lan, at, sees: () => mesh.peers().filter((peer) => peer.lan).map((peer) => peer.name) }
    }
    try {
      const a = await device('Laptop', PORT)
      const b = await device('Desktop', PORT + 1)
      const { code } = await a.mesh.create('home')
      await b.mesh.join(code)
      const together = () => a.sees().includes('Desktop') && b.sees().includes('Laptop')
      await until(together, 'the two to meet', 25_000)

      const before = b.lan.lan
      b.at.address = 'another network'
      await until(() => b.at.moves > 0, 'the move')
      b.at.address = '127.0.0.1'
      await until(() => b.lan.lan && b.lan.lan !== before && b.lan.lan.host === b.at.address && together(), 'the two to meet again', 25_000)
      expect(before.destroyed).to.equal(true)
      expect(b.lan.lan.port).to.equal(PORT + 1)

      // Off in Settings: nothing is left on the local network.
      await b.mesh.setNetwork(false)
      expect(b.lan.lan).to.equal(null)
    } finally {
      for (const mesh of devices) await mesh.close()
    }
  })
})

// mDNS in memory: every adapter hears what the others on the same set say.
function memoryMDNS (ads) {
  const mine = {}
  const tell = (ad, handlers) => setImmediate(() => handlers?.onService({ ...ad.record, referer: { address: '127.0.0.1', port: ad.record.port }, addresses: ['127.0.0.1'] }))
  const ask = () => { for (const ad of ads) if (ad.mine !== mine) tell(ad, mine.handlers) }
  return {
    browse (query, handlers) {
      mine.handlers = handlers
      ask()
      return { query: ask, stop: () => { mine.handlers = null } }
    },
    advertise (record) {
      const ad = { mine, record }
      for (const other of ads) if (other.mine !== mine) tell(ad, other.mine.handlers)
      ads.add(ad)
      return { stop: () => { ads.delete(ad) } }
    }
  }
}
