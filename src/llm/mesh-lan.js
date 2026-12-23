import { EventEmitter } from 'node:events'
import HyperDHTmDNS from '@p2plabs/hyperdht-mdns'

// The AI mesh's discovery on the local network: mDNS, and a DHT that listens
// on this computer's address there.
//
// The SDK can start one itself, but only once. After a move to another Wi-Fi
// or a phone's hotspot it still listened on the old address, so the devices
// there never showed up until PeerSky was restarted, and one that could not
// start (Wi-Fi off, the port taken) was never tried again. So the mesh gets
// this object instead, and keeps it while it runs. The instance under it
// starts with the first mesh joined, is made again on a new address, as the
// stores' are (keepLANDiscovery in src/protocols/hyper-handler.js), and goes
// with the last mesh left.
const NETWORK_CHECK_MS = 10_000

export class MeshLAN extends EventEmitter {
  constructor ({
    port,
    log = () => {},
    checkEvery = NETWORK_CHECK_MS,
    createLAN = (options) => new HyperDHTmDNS(options),
    localHost = () => HyperDHTmDNS.selectLocalIPv4()
  }) {
    super()
    this.port = port
    // Its sockets carry nothing but the mesh, which closes each one when the
    // connection ends, as it does on a LAN of its own.
    this.closeSockets = true
    this.topics = new Map()
    this.lan = null
    this._log = log
    this._checkEvery = checkEvery
    this._createLAN = createLAN
    this._localHost = localHost
    this._lastError = null
    this._timer = null
    this._work = Promise.resolve()
  }

  join (topic, opts) {
    this.topics.set(topic.toString('hex'), { topic, opts })
    if (!this._timer) {
      this._timer = setInterval(() => this._check(), this._checkEvery)
      this._timer.unref()
    }
    if (this.lan) this._join(topic, opts)
    else this._check()
  }

  async leave (topic) {
    this.topics.delete(topic.toString('hex'))
    if (this.topics.size > 0) {
      await this.lan?.leave(topic)
      return
    }
    clearInterval(this._timer)
    this._timer = null
    const last = this.lan
    this.lan = null
    await this._next(() => last && close(last))
  }

  // One thing at a time: an instance still closing holds the port the next
  // one needs.
  _next (step) {
    this._work = this._work.then(step).catch((err) => this.emit('warning', err))
    return this._work
  }

  _check () {
    return this._next(async () => {
      if (this.lan) {
        const host = this._host()
        // With no address at all it waits for one to come back.
        if (!host || host === this.lan.host) return
        this._log('info', `[LAN] Network change detected: ${this.lan.host} -> ${host}`)
        const previous = this.lan
        this.lan = null
        await close(previous)
      }
      if (this.topics.size > 0) await this._open()
    })
  }

  async _open () {
    let lan = null
    try {
      lan = this._createLAN({ port: this.port })
      lan.on('connection', (socket, info) => this.emit('connection', socket, info))
      lan.on('warning', (err) => this.emit('warning', err))
      // As a warning: an 'error' that nobody listens for would end the worker.
      lan.on('error', (err) => this.emit('warning', err))
      await lan.ready()
    } catch (err) {
      if (lan) await close(lan)
      // Said once for each reason, not every ten seconds.
      if (err.message !== this._lastError) this._log('warn', `[LAN] Local discovery unavailable, trying again: ${err.message}`)
      this._lastError = err.message
      return
    }
    this._lastError = null
    // The last mesh was left meanwhile.
    if (this.topics.size === 0) return close(lan)
    this.lan = lan
    this._log('info', `[LAN] Listening on ${lan.host}:${lan.port}`)
    for (const { topic, opts } of this.topics.values()) this._join(topic, opts)
  }

  _join (topic, opts) {
    try {
      this.lan.join(topic, opts)
    } catch (err) {
      this.emit('warning', err)
    }
  }

  _host () {
    try {
      return this._localHost()
    } catch {
      return null
    }
  }
}

async function close (lan) {
  try {
    await lan.destroy()
  } catch {}
  // With the port taken, the DHT stops before it closes its network watcher,
  // and each new try would leave one more behind. Closing it twice is fine.
  try {
    await lan.dht?.io?.networkInterfaces?.destroy()
  } catch {}
}
