import { Readable } from 'stream'
import path from 'path'
import os from 'os'
import { promises as fs } from 'fs'
import { app, safeStorage } from 'electron'
import { create as createSDK } from 'hyper-sdk'
import HyperDHTmDNS from '@p2plabs/hyperdht-mdns'
import makeHyperFetch from 'hypercore-fetch'
import Corestore from 'corestore'
import hypercoreCrypto from 'hypercore-crypto'
import z32 from 'z32'
import {
  initChat,
  handleChatRequest as handleChatRequestP2P,
  CHAT_STORAGE
} from '../pages/p2p/peerchat/p2p.js'
// PeerChat is a submodule that installs move to its newest commit, which can
// be one without the transfer functions yet. Read through the namespace they
// are only missing, and transfers go without PeerChat; a named import of a
// missing export stops this whole module from loading.
import * as peerchat from '../pages/p2p/peerchat/p2p.js'
import { readNetworkKeys, withNetworkKey } from '../backup/network-keys.js'
import { createLogger } from '../logger.js'
import { hyperCache, saveHyperCache } from './config.js'
import { enforceExtensionWritePolicy } from '../extensions/request-policy.js'
import { resolveHyperdriveUploadTarget } from './hyper-drive-visibility.js'
import { listPrivateHyperdrives, rememberPrivateHyperdrive } from './private-hyperdrive-registry.js'
import { makePrivateDriveFetcher, decodesWithKey, catchUpWithPeers, encryptLegacyPrivateDrives } from './private-hyperdrive.js'
import { countUpload } from './hyper-uploads.js'
import { isOwnedPrivateDrive, setPrivateDriveOwnership } from './private-drive-ownership.js'
import { getPrivateDriveKey } from '../backup/private-drive-key.js'
import { decodeDriveId } from '../backup/private-drive-export.js'
import { shareDriveOpens } from './shared-drive-opens.js'
import { STORE_FAILED, prepareStore, storeFailureText } from './hyper-store.js'
import { isUnreadableDriveError, LINKED_PRIVATE_DRIVE_NAME, PRIVATE_DRIVE_ERROR } from './private-drive-errors.js'
import { mayUsePrivateDrive, takeListingProof, takeNavigationStamp } from './request-gate.js'
import { toHyperFetchUrl } from './hyper-fetch-url.js'
import { deviceSyncSnapshot, startDesktopDeviceSync } from './desktop-device-sync.js'
import { listOwnPrivateDrives, listOwnPrivateFiles } from './own-private-files.js'
import { driveFolderOf, hasViewer, hyperFileUrl, knownDriveName, listDriveFiles, listError, listFailure, viewerRedirect } from './hyperdrive-views.js'
import { clearDownloadedCores, deleteDrivePath, reclaimStoreSpace } from './hyper-space.js'
import { createKeptFolders } from './kept-folders.js'

import { _suspendHyper, _hyperPublishFile, _hyperFetchToFile } from '../backup/hyper-backup.js'
import { noteTook } from '../backup/link-progress.js'

const log = createLogger('protocols:hyper')

// Single SDK and swarm for the app lifecycle (hyper:// browsing + chat share the same swarm).
let sdk, fetch, privateSdk, privateFetch, privateKeyedFetch, savedSdkOptions
// The private sync with the person's other devices, on the private store.
let privateDeviceSync = null
let privateDeviceSyncStarting = null
const privateDriveHostnames = new Set()
const ephemeralPublishers = new Set()

let privateDeviceOnly = process.env.PEERSKY_PRIVATE_DEVICE_ONLY === '1'

export function setPrivateHyperdriveDeviceOnly (value) {
  privateDeviceOnly = Boolean(value)
}

// keep chunks smaller to avoid oversized blocks.
const MAX_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
const MAX_HYPERDRIVE_NAME_LENGTH = 255

// bonjour-service defaults a published service's host to os.hostname(), which
// on macOS is the machine's own <name>.local. Announcing an authoritative A
// record for that name makes macOS believe another device has claimed its
// hostname, so it renames itself and shows the "already in use on this network"
// warning. The service name is already unique per peer key, so advertise that
// as the host instead. Peers resolve each other from the packet's source
// address, so discovery is unaffected.
export function withPeerLocalHost (adapter) {
  const advertise = adapter.advertise.bind(adapter)
  adapter.advertise = (record, handlers) => advertise(
    record?.name ? { ...record, host: `${record.name}.local` } : record,
    handlers
  )
  return adapter
}

// hyperdht-mdns 2 has an adapter of its own that publishes only a made-up
// name, the port and the LAN address. The older Bonjour one needs the host
// fixed as above.
function createLANAdapter () {
  if (typeof HyperDHTmDNS.MDNSAdapter === 'function') return new HyperDHTmDNS.MDNSAdapter()
  const Adapter = HyperDHTmDNS.BonjourAdapter
  if (typeof Adapter !== 'function') return null
  return withPeerLocalHost(new Adapter())
}

// With hyperdht-mdns 2, the LAN instance makes up a key of its own for each
// network, and devices prove who they are inside the channel (identityGate):
// the store's network key, which is also PeerChat's id, never goes on the
// local network. An older version is given that key, as before.
export function lanKeyOptions (activeSdk) {
  return typeof HyperDHTmDNS.identityGate === 'function' ? {} : { keyPair: activeSdk.swarm.keyPair }
}

const DEFAULT_LAN_PORT = HyperDHTmDNS.DEFAULT_PORT || 49799

function lanPort (value) {
  const port = Number.parseInt(value || '', 10)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
}

// The private store has a network key of its own, so it gets a LAN swarm of
// its own, on the port after the public one's.
function getLANOptions ({ privateStore = false } = {}) {
  const publicPort = lanPort(process.env.PEERSKY_LAN_PORT)
  const port = privateStore
    ? lanPort(process.env.PEERSKY_PRIVATE_LAN_PORT) || (publicPort || DEFAULT_LAN_PORT) + 1
    : publicPort
  const options = port ? { port } : {}
  const adapter = createLANAdapter()
  return adapter ? { ...options, adapter } : options
}

function wireLANEvents (instance) {
  instance.on('warning', (error) => log.warn(`[LAN] ${error.message}`))
  instance.on('error', (error) => log.error(`[LAN] ${error.message}`))
  return instance
}

// The LAN swarm binds its port before it is joined to the SDK. attachHyperSDK
// patches sdk.join first and binds after, so with the port already taken (a
// second PeerSky on this computer) every later join went to a LAN swarm that
// never started, and creating a drive failed with "address already in use".
async function attachLANDiscovery (activeSdk, lanOptions = {}) {
  const lan = new HyperDHTmDNS({ ...getLANOptions(lanOptions), ...lanKeyOptions(activeSdk) })
  try {
    await lan.ready()
  } catch (err) {
    await Promise.resolve().then(() => lan.destroy()).catch(() => {})
    throw err
  }
  const instance = await HyperDHTmDNS.attachHyperSDK(activeSdk, { lan })
  return wireLANEvents(instance)
}

// Local discovery for one store's swarm, started again on the new address
// when this computer moves to another network, until that store is closed.
// One that could not start is tried again on the same check: a PeerSky
// started with Wi-Fi off, or while another PeerSky on this computer held the
// port, had no local network at all until it was restarted, so a note made
// once the Wi-Fi was back still waited on the internet.
async function keepLANDiscovery (activeSdk, { label = 'LAN', lanOptions = {} } = {}) {
  let lan = null
  let lastKnownIP = null
  let lastError = null
  const start = async () => {
    try {
      lan = await attachLANDiscovery(activeSdk, lanOptions)
      lastKnownIP = lan.host
      lastError = null
      log.info(`[${label}] Listening on ${lan.host || '0.0.0.0'}:${lan.port}`)
    } catch (err) {
      lan = null
      // Said once for each reason, not every ten seconds.
      if (err.message !== lastError) log.warn(`[${label}] Local discovery unavailable, trying again: ${err.message}`)
      lastError = err.message
    }
  }
  await start()

  let cycling = false
  const NETWORK_CHECK_MS = 10_000
  const timer = setInterval(async () => {
    if (activeSdk.swarm.destroyed) {
      clearInterval(timer)
      return
    }
    if (cycling) return
    try {
      const currentIP = HyperDHTmDNS.selectLocalIPv4()
      if (!currentIP) return
      if (lan && currentIP === lastKnownIP) return
      cycling = true
      try {
        if (lan) {
          log.info(`[${label}] Network change detected: ${lastKnownIP} -> ${currentIP}`)
          const previous = lan
          lan = null
          if (!previous.destroyed) await previous.destroy()
        }
        await start()
      } finally {
        cycling = false
      }
    } catch {
      // No usable interface, ignore
    }
  }, NETWORK_CHECK_MS)
  timer.unref()
  return lan
}

function isWebReadableStream (body) {
  return body && typeof body.getReader === 'function'
}

function isAsyncIterable (body) {
  return body && typeof body[Symbol.asyncIterator] === 'function'
}

async function * readWebStream (stream) {
  const reader = stream.getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) yield value
    }
  } finally {
    if (reader.releaseLock) reader.releaseLock()
  }
}

async function * chunkAsyncIterable (iterable, chunkSize) {
  for await (const chunk of iterable) {
    if (chunk == null) continue
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : chunk instanceof Uint8Array
        ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.from(chunk)
    for (let offset = 0; offset < buf.length; offset += chunkSize) {
      yield buf.subarray(offset, offset + chunkSize)
    }
  }
}

function getChunkedBody (req) {
  const body = req.body
  if (!body) return body

  const contentType = req.headers?.get?.('content-type') || ''
  if (contentType.includes('multipart/form-data')) {
    return body
  }

  const iterable = isWebReadableStream(body)
    ? readWebStream(body)
    : isAsyncIterable(body)
      ? body
      : null

  if (!iterable) {
    if (Buffer.isBuffer(body)) {
      return Readable.from(chunkAsyncIterable([body], MAX_UPLOAD_CHUNK_BYTES))
    }
    if (body instanceof Uint8Array) {
      const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
      return Readable.from(chunkAsyncIterable([buf], MAX_UPLOAD_CHUNK_BYTES))
    }
    if (body instanceof ArrayBuffer) {
      return Readable.from(
        chunkAsyncIterable([Buffer.from(body)], MAX_UPLOAD_CHUNK_BYTES)
      )
    }
    if (typeof body === 'string') {
      return Readable.from(
        chunkAsyncIterable([Buffer.from(body)], MAX_UPLOAD_CHUNK_BYTES)
      )
    }
    return body
  }
  return Readable.from(chunkAsyncIterable(iterable, MAX_UPLOAD_CHUNK_BYTES))
}

// Memoised boot. Without it a burst of hyper:// requests arriving while the SDK
// is still coming up would each start their own corestore.
let sdkStarting = null
let privateSdkStarting = null

// True while a backup has closed the corestore to freeze it on disk. The SDK
// now boots on demand, so requests arriving mid-backup have to be refused
// rather than allowed to reopen the store underneath the copy.
let isSuspended = false

function initializeHyperSDK (options) {
  if (sdk != null && fetch != null) return Promise.resolve(fetch)
  if (options) savedSdkOptions = options
  if (!sdkStarting) {
    sdkStarting = startHyperSDK(savedSdkOptions).catch((err) => {
      sdkStarting = null
      throw err
    })
  }
  return sdkStarting
}

/**
 * Boot the Hyper SDK if it is not up yet. Exported so startup can warm it in
 * the background once the first window is on screen.
 *
 * @returns {Promise<void>}
 */
// The local network discovery Hyperdrive and PeerChat find each other on over
// Wi-Fi, so P2PMD notes are found there too, with no internet (p2pmd-lan.js).
// Null when Hyper is not running or has no local network.
export async function getHyperLAN () {
  try {
    if (!isSuspended && (sdk || savedSdkOptions)) await initializeHyperSDK()
  } catch {}
  const lan = sdk?.localSwarm
  return lan && !lan.destroyed ? lan : null
}

export async function warmupHyper () {
  if (isSuspended) return
  if (!savedSdkOptions && sdk == null) return
  await initializeHyperSDK()
  keptFolders.resumeAll().catch(() => {})
  // A profile with private files meets its other devices as soon as it is up,
  // so a phone's new private files arrive without anything being opened here.
  // A key locked with safe storage that will not open (sealed-file.js) is
  // no key here: the private store waits rather than failing the start.
  if (!privateDeviceOnly && await getPrivateDriveKey(app.getPath('userData')).catch(() => null)) {
    await initializePrivateHyperSDK()
  }
}

async function openStore (options) {
  const corestoreOpts = options?.storage ? await prepareStore(options.storage) : {}
  return shareDriveOpens(await createSDK({ ...options, corestoreOpts }))
}

async function startHyperSDK (options) {
  log.info('Initializing Hyper SDK...')

  // A desktop restored from another one connects with keys of its own.
  const networkKeys = await readNetworkKeys(app.getPath('userData'))
  sdk = await openStore(withNetworkKey(options, networkKeys?.main))
  await keepLANDiscovery(sdk)

  fetch = await makeHyperFetch({ sdk, writable: true })

  initChat(sdk, {
    safeStorage,
    // How a device on the local network proves who it is. Missing from older
    // hyperdht-mdns, whose LAN connections carry the network key itself.
    identityGate: HyperDHTmDNS.identityGate,
    storagePath: path.join(app.getPath('userData'), CHAT_STORAGE),
    // The pair it connects with, which signs what this desktop writes in
    // PeerChat. A restored desktop's is its own and not in its stores, so
    // without it nothing it wrote could be checked by anyone else.
    keyPair: networkKeys?.main
  })

  log.info('Hyper SDK initialized.')
  return fetch
}

// Whether this PeerChat can go in a transfer and take one.
export function chatTakesTransfers () {
  return typeof peerchat.exportChatTransfer === 'function' &&
    typeof peerchat.importChatTransfer === 'function'
}

// What a send that asked for PeerChat says when PeerChat cannot go with it.
// Nothing is sent then: a phone given the rest without it asked for a new
// name and looked as if PeerChat had never been used.
export const CHAT_NOT_STARTED = 'PeerChat on this computer did not start, so nothing was sent. Restart PeerSky, then send again.'
export const CHAT_LOCKED = 'PeerChat on this computer is locked and did not open, so nothing was sent. Restart PeerSky, then send again.'
export const CHAT_NOT_PACKED = 'PeerChat on this computer could not be packed, so nothing was sent. Restart PeerSky, then send again.'
export const CHAT_NAME_NOT_SENT = 'Your PeerChat name cannot be sent as it is, so nothing was sent. In PeerChat, use only letters, numbers and spaces in your name, then send again.'

// How long a send waits for PeerChat to load, and how many more times it
// tries a PeerChat file that did not open.
const CHAT_START_WAIT_MS = 20_000
const CHAT_LOCKED_TRIES = 3
const CHAT_LOCKED_RETRY_MS = 1000

function chatLocked (options) {
  return peerchat.chatDataLocked?.(options) === true
}

// Run before the stores close for a send whose code asks for PeerChat.
// PeerChat loads as Hyper starts, so a send made before that, or after a
// start that failed, used to go without it. This waits for it, for a while,
// and tries a locked PeerChat file a few more times. Throws when PeerChat
// still cannot go.
export async function prepareChatForTransfer ({ waitMs = CHAT_START_WAIT_MS, tries = CHAT_LOCKED_TRIES, retryMs = CHAT_LOCKED_RETRY_MS } = {}) {
  if (!chatTakesTransfers()) return
  let timer = null
  try {
    if (isSuspended || (!sdk && !savedSdkOptions)) throw new Error('Hyper is not running')
    await Promise.race([
      initializeHyperSDK(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`not up after ${waitMs} ms`)), waitMs)
      })
    ])
  } catch (error) {
    log.warn(`PeerChat did not start for a transfer: ${error.message}`)
    throw new Error(CHAT_NOT_STARTED)
  } finally {
    clearTimeout(timer)
  }
  for (let tried = 0; chatLocked() && tried < tries; tried++) {
    await new Promise((resolve) => setTimeout(resolve, retryMs))
    if (!chatLocked({ retry: true })) break
  }
  if (chatLocked()) {
    log.warn('PeerChat could not be packed for a transfer: its file is locked and did not open')
    throw new Error(CHAT_LOCKED)
  }
}

// A person's PeerChat goes with their identity to their other devices: the
// profile, every room with its key, and the label the other device takes.
// Null when PeerChat has no name yet, or this PeerChat takes no transfers.
// Throws when it has one and it cannot be packed: the send then stops rather
// than go without it.
export function exportChatForTransfer (targetDeviceType) {
  if (!chatTakesTransfers()) return null
  if (chatLocked()) {
    log.warn('PeerChat could not be packed for a transfer: its file is locked and did not open')
    throw new Error(CHAT_LOCKED)
  }
  let chat
  try {
    chat = peerchat.exportChatTransfer({ targetType: targetDeviceType })
  } catch (error) {
    log.warn(`PeerChat could not be packed for a transfer: ${error.message}`)
    throw new Error(CHAT_NOT_PACKED)
  }
  // A name the other device would not take goes as none, and that device
  // then asks for a new one.
  if (chat && !chat.profile) {
    log.warn('PeerChat could not be packed for a transfer: its name is not one a transfer takes')
    throw new Error(CHAT_NAME_NOT_SENT)
  }
  return chat
}

// What a phone sends: its PeerChat name and rooms, taken while PeerChat runs.
// A desktop still in its first-run screen may not have started it yet.
export async function importChatFromPhone (transfer) {
  if (!chatTakesTransfers()) return { ok: false, added: 0 }
  try {
    await warmupHyper()
    return await peerchat.importChatTransfer(transfer)
  } catch (error) {
    log.warn(`PeerChat from a phone was not taken: ${error.message}`)
    return { ok: false, added: 0 }
  }
}

function getPrivateSDKOptions (options, deviceOnly) {
  const { corestore, dnsCache, swarm, ...isolatedOptions } = options || {}
  const storage = isolatedOptions.storage || path.join(app.getPath('userData'), 'hyper')
  const privateStorage = path.join(path.dirname(storage), `${path.basename(storage)}-private`)
  if (deviceOnly) {
    return {
      ...isolatedOptions,
      storage: privateStorage,
      autoJoin: false,
      doReplicate: false
    }
  }
  return {
    ...isolatedOptions,
    storage: privateStorage,
    autoJoin: true,
    doReplicate: true
  }
}

function rememberPrivateDrive (drive) {
  try {
    privateDriveHostnames.add(new URL(drive.url).hostname)
  } catch {}
}

// A private drive this desktop did not create, such as the one a phone sends
// the address of, is not in the private store until it is first opened. Its
// address is routed to the private store anyway, where it opens with the
// profile key; the public store would only ever see ciphertext.
export function trustPrivateDriveHostname (hostname) {
  if (typeof hostname === 'string' && hostname) privateDriveHostnames.add(hostname)
}

async function trustRegisteredPrivateDrives () {
  const entries = await listPrivateHyperdrives(app.getPath('userData')).catch(() => [])
  for (const entry of entries) {
    try {
      privateDriveHostnames.add(new URL(entry.url).hostname)
    } catch {}
  }
}

function decodeHyperdriveKey (hostname) {
  try {
    if (hostname.length === 52) return z32.decode(hostname)
    if (/^[0-9a-f]{64}$/i.test(hostname)) return Buffer.from(hostname, 'hex')
  } catch {}
  return null
}

async function isStoredPrivateDrive (hostname) {
  if (privateDriveHostnames.has(hostname)) return true
  const key = decodeHyperdriveKey(hostname)
  if (!key) return false
  await initializePrivateHyperSDK()
  if (privateDriveHostnames.has(hostname)) return true
  const discoveryKey = hypercoreCrypto.discoveryKey(key)
  if (!await privateSdk.corestore.storage.hasCore(discoveryKey)) return false
  privateDriveHostnames.add(hostname)
  return true
}

function formatHyperUrlForLog (value) {
  try {
    const parsed = new URL(value)
    if (privateDriveHostnames.has(parsed.hostname)) {
      return `hyper://[private]${parsed.pathname}`
    }
  } catch {}
  return value
}

function isValidHyperdriveName (value) {
  if (typeof value !== 'string') return false
  const characters = Array.from(value)
  return characters.length <= MAX_HYPERDRIVE_NAME_LENGTH &&
    !characters.some((character) => {
      const code = character.codePointAt(0)
      return code <= 31 || (code >= 127 && code <= 159)
    })
}

function initializePrivateHyperSDK (options) {
  if (privateSdk != null && privateFetch != null) return privateFetch

  if (!privateSdkStarting) {
    privateSdkStarting = startPrivateHyperSDK(options).catch((error) => {
      privateSdkStarting = null
      throw error
    })
  }
  return privateSdkStarting
}

// Meets the person's other devices on the private store, once this profile has
// a private drive key. Never on a store kept on this device alone.
async function ensurePrivateDeviceSync () {
  if (privateDeviceSync || privateDeviceOnly || !privateSdk || !privateKeyedFetch) return privateDeviceSync
  if (!privateDeviceSyncStarting) {
    const startedOn = privateSdk
    privateDeviceSyncStarting = startDesktopDeviceSync(startedOn, {
      userDataDir: app.getPath('userData'),
      // Through the private store's own opens, so a phone's drive is opened
      // once, whether the sync or a page asked for it first.
      openPrivateDrive: (url) => privateSdk === startedOn ? privateKeyedFetch.openDrive(url) : null,
      trustHostname: trustPrivateDriveHostname,
      // A phone that took a Link Device send from here says so.
      onTook: (mark, device) => noteTook(mark, device),
      onPruned: () => { if (privateSdk === startedOn) reclaimSpaceOf(startedOn.corestore) },
      logger: log
    }).then((sync) => {
      if (privateSdk !== startedOn) {
        sync?.close().catch(() => {})
        return null
      }
      privateDeviceSync = sync
      return sync
    }).catch((error) => {
      log.warn(`Private sync with linked devices did not start: ${error.message}`)
      return null
    }).finally(() => {
      privateDeviceSyncStarting = null
    })
  }
  return privateDeviceSyncStarting
}

async function stopPrivateDeviceSync () {
  const sync = privateDeviceSync
  privateDeviceSync = null
  await sync?.close().catch(() => {})
}

/**
 * Brings up the private store and the sync with linked devices, when this
 * profile has a private drive key: after a phone's send, which adds its drive
 * here, there is a phone to meet.
 */
export async function startPrivateSync () {
  if (isSuspended || privateDeviceOnly) return null
  if (!await getPrivateDriveKey(app.getPath('userData')).catch(() => null)) return null
  await initializePrivateHyperSDK()
  return ensurePrivateDeviceSync()
}

/**
 * The sync again, under the key this profile has now: a phone's send just gave
 * this desktop the key the person's other devices share.
 */
export async function restartPrivateSync () {
  if (privateDeviceSyncStarting) await privateDeviceSyncStarting.catch(() => null)
  await stopPrivateDeviceSync()
  return startPrivateSync()
}

/**
 * The devices this desktop has met under its private drive key and the files
 * at the top of their private drives, for the Hyperdrive app.
 */
export function getDeviceSyncSnapshot () {
  return deviceSyncSnapshot(app.getPath('userData'), privateDeviceSync ? privateDeviceSync.online : new Set())
}

/**
 * PeerChat's rooms with their unread counts, as its own page reads them, for
 * the count on the home page. Nothing while Hyper is not up: the home page
 * does not start it.
 */
export async function getPeerChatRooms () {
  if (!sdk || isSuspended) return []
  const response = await handleChatRequestP2P(new Request('hyper://chat/?action=get-rooms'), sdk)
  if (!response?.ok) return []
  const body = await response.json().catch(() => null)
  return Array.isArray(body?.rooms) ? body.rooms : []
}

/**
 * The private files this desktop shared, newest first, for the Hyperdrive app.
 * Listed from the drives themselves, so they are there after a restart.
 */
export async function getOwnPrivateFiles () {
  if (isSuspended) throw new Error('Hyper is unavailable while a backup is in progress')
  const userDataDir = app.getPath('userData')
  if ((await listOwnPrivateDrives(userDataDir)).length === 0) return []
  await initializePrivateHyperSDK()
  const openedSdk = privateSdk
  const openedFetch = privateKeyedFetch
  // Opened the way a read of the same drive opens it, so the two share one
  // open: a store kept on this device alone reads through the SDK's drives.
  const openDrive = (url) => privateDeviceOnly ? openedSdk.getDrive(url) : openedFetch.openDrive(url)
  return listOwnPrivateFiles(userDataDir, { openDrive, logger: log })
}

async function startPrivateHyperSDK (options) {
  const privateOptions = getPrivateSDKOptions(options || savedSdkOptions, privateDeviceOnly)
  const networkKeys = await readNetworkKeys(app.getPath('userData'))
  const openedSdk = await openStore(withNetworkKey(privateOptions, networkKeys?.private))
  // Found over Wi-Fi as well as the internet, as the public store is. Without
  // it a private file could not be fetched with the internet down, though
  // messages went through, and opening a private drive waited on the public
  // DHT. A store kept on this device alone goes on no network at all.
  if (!privateDeviceOnly) await keepLANDiscovery(openedSdk, { label: 'LAN private', lanOptions: { privateStore: true } })
  // Drives from before private uploads were encrypted are copied into
  // encrypted ones before anything opens them (private-hyperdrive.js).
  if (!privateDeviceOnly) {
    const moved = await encryptLegacyPrivateDrives(openedSdk, {
      userDataDir: app.getPath('userData'),
      onError: (entry, error) => log.warn('[hyper] could not encrypt an old private drive:', error?.message || error)
    }).catch(() => [])
    if (moved.length) log.info(`[hyper] encrypted ${moved.length} private drive(s) from before encryption`)
  }
  try {
    const openedFetch = await makeHyperFetch({ sdk: openedSdk, writable: true })
    privateSdk = openedSdk
    privateFetch = openedFetch
    privateKeyedFetch = makePrivateDriveFetcher(openedSdk, app.getPath('userData'))
    await trustRegisteredPrivateDrives()
    await ensurePrivateDeviceSync()
    return privateFetch
  } catch (error) {
    await openedSdk.close().catch(() => {})
    throw error
  }
}

async function getHyperRequestContext (url) {
  const hostname = new URL(url).hostname
  if (await isStoredPrivateDrive(hostname)) {
    return {
      sdk: privateSdk,
      fetch: privateDeviceOnly ? privateFetch : privateKeyedFetch,
      private: true
    }
  }
  const publicFetch = await initializeHyperSDK()
  return { sdk, fetch: publicFetch, private: false }
}

// Close the corestore entirely so its RocksDB state is strictly frozen on disk.
// A backup needs the store reopened if closing fails, but a quit does not:
// reopening RocksDB moments before the process exits is how a clean shutdown
// turns back into a torn one, so shutdown passes recover: false.
export async function suspendHyper ({ recover = true } = {}) {
  isSuspended = true
  await stopPrivateDeviceSync()
  const results = await Promise.allSettled([
    _suspendHyper(privateSdk, () => {
      privateSdk = null
      privateFetch = null
      privateSdkStarting = null
      privateDriveHostnames.clear()
    }),
    _suspendHyper(sdk, () => {
      sdk = null
      fetch = null
      sdkStarting = null
    })
  ])
  const failure = results.find((result) => result.status === 'rejected')
  if (!failure) return
  if (!recover) throw failure.reason

  isSuspended = false
  await Promise.allSettled([
    initializeHyperSDK(),
    initializePrivateHyperSDK()
  ])
  throw failure.reason
}

// Reopen the corestore after a backup copy completes.
export async function resumeHyper ({ privateStore = true } = {}) {
  isSuspended = false
  if (!savedSdkOptions) return
  log.info('Re-initializing Hyper SDK after backup...')
  await initializeHyperSDK()
  if (privateStore) await initializePrivateHyperSDK()
  keptFolders.resumeAll().catch(() => {})
}

// Publish a file into a fresh writable Hyperdrive and return its shareable
// hyper:// address. Used by the backup feature to share via a content address.
export async function hyperPublishFile (filePath, fileName = 'backup.zip', options = {}) {
  if (options.ephemeral) {
    const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'peersky-transfer-hyper-'))
    let publisher
    try {
      const publisherSdk = await createSDK({ ...(savedSdkOptions || {}), storage })
      const publisherFetch = await makeHyperFetch({ sdk: publisherSdk, writable: true })
      const result = await _hyperPublishFile(publisherFetch, publisherSdk, filePath, fileName)
      const cleanup = async () => {
        if (!publisher || !ephemeralPublishers.delete(publisher)) return
        clearTimeout(publisher.timer)
        await publisherSdk.close().catch(() => {})
        await fs.rm(storage, { recursive: true, force: true }).catch(() => {})
      }
      const ttlMs = Math.max(1000, Number(options.ttlMs) || 10 * 60 * 1000)
      publisher = { sdk: publisherSdk, storage, cleanup, key: String(result.key || '').toLowerCase(), timer: setTimeout(cleanup, ttlMs), blocks: 0, uploaded: new Set() }
      publisher.timer.unref()
      ephemeralPublishers.add(publisher)
      await countUploads(publisher, publisherSdk, result.key)
      return result
    } catch (error) {
      if (publisher) await publisher.cleanup()
      else await fs.rm(storage, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }
  const f = await initializeHyperSDK()
  return _hyperPublishFile(f, sdk, filePath, fileName)
}

// How much of a transfer the other device has taken: the blocks of its file
// sent from here, each counted once, as the phone counts its own sends.
async function countUploads (publisher, publisherSdk, key) {
  try {
    const drive = await publisherSdk.getDrive(`hyper://${key}/`)
    const blobs = await drive.getBlobs()
    if (!blobs?.core) return
    publisher.blocks = blobs.core.length
    blobs.core.on('upload', (index) => publisher.uploaded.add(index))
  } catch (error) {
    log.warn(`Could not count what a transfer sent: ${error.message}`)
  }
}

/**
 * How much of a Link Device send the other device has, 0 to 1, or null when
 * nothing here is sending it (stopped, run out, or never sent from here).
 */
export function hyperPublishProgress (address) {
  let key = ''
  try { key = new URL(String(address || '').trim()).hostname.toLowerCase() } catch {}
  if (!key) return null
  for (const publisher of ephemeralPublishers) {
    if (publisher.key !== key) continue
    return publisher.blocks > 0 ? Math.min(1, publisher.uploaded.size / publisher.blocks) : 0
  }
  return null
}

// Stop Sending on Link Device: the transfer stops being served now rather
// than when its time runs out. False when nothing was serving it.
export async function stopHyperPublish (address) {
  let key = ''
  try { key = new URL(String(address || '').trim()).hostname.toLowerCase() } catch {}
  if (!key) return false
  for (const publisher of ephemeralPublishers) {
    if (publisher.key !== key) continue
    await publisher.cleanup()
    return true
  }
  return false
}

// A drive nobody is seeding must not hold a tab open forever, so the wait is
// bounded and the caller serves whatever the drive has once it expires.
const PEER_WAIT_MS = 15000
// A drive published a moment ago is often not announced yet when the first
// lookup runs, and the swarm looks again only every ten minutes: a link opened
// on another device right after it was published said "Peers Not Found", and
// said it at once on every reload for minutes. The lookup runs again this
// often until a peer answers or the wait runs out.
const LOOK_AGAIN_MS = 2000

export async function waitForDriveReady (url, timeoutMs = PEER_WAIT_MS) {
  if (!sdk) return
  try {
    const { hostname } = new URL(url)
    if (!hostname || hostname === 'localhost') return
    const drive = await sdk.getDrive(`hyper://${hostname}/`)
    if (drive.writable || drive.core.length > 0) return

    log.info(`Waiting for peers for ${hostname}...`)
    const deadline = Date.now() + timeoutMs
    for (let attempt = 0; Date.now() < deadline; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(LOOK_AGAIN_MS, Math.max(0, deadline - Date.now()))))
        if (Date.now() >= deadline) break
      }
      // findingPeers() hands back the release callback, and holding it open is
      // the only thing that makes update() wait for a peer rather than return
      // straight away against a core that has replicated nothing yet. Awaiting
      // the callback instead of calling it, as this did before, both skipped the
      // wait and leaked the counter. Releasing twice is safe: it is once-guarded.
      const done = typeof drive.core.findingPeers === 'function'
        ? drive.core.findingPeers()
        : null

      let timer = null
      let updated = false
      try {
        // Inside the try: if the SDK is torn down by a backup between here and
        // the race, the throw must still reach the finally that releases the
        // counter, or this drive waits the full timeout on every later request.
        const lookup = attempt > 0 && typeof drive.core.discovery?.refresh === 'function'
          ? drive.core.discovery.refresh()
          : sdk.swarm.flush()
        if (done) Promise.resolve(lookup).then(done, done)
        updated = await Promise.race([
          drive.core.update({ wait: true }),
          new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())) })
        ])
      } finally {
        if (timer) clearTimeout(timer)
        if (done) done()
      }
      // Answered: by a peer with the drive, even an empty one.
      if (updated || drive.core.length > 0 || drive.core.peers?.length > 0) break
    }
    log.info(`Finished waiting for peers for ${hostname}, core length is now ${drive.core.length}`)
  } catch (err) {
    log.error(`Error waiting for peers for ${url}:`, err)
  }
}

// Stream a hyper:// file address to destPath on disk.
export async function hyperFetchToFile (address, destPath, onStatus) {
  const context = await getHyperRequestContext(address)
  const prepare = context.private ? async () => {} : waitForDriveReady
  return _hyperFetchToFile(context.fetch, prepare, toHyperFetchUrl(address), destPath, onStatus, {
    lookAgain: context.private ? undefined : () => lookForDrivePeers(address)
  })
}

// Runs a drive's peer lookup again, for a download that went quiet because
// the device sending it dropped off for a while and came back.
async function lookForDrivePeers (address) {
  if (!sdk) return
  const { hostname } = new URL(address)
  const drive = await sdk.getDrive(`hyper://${hostname}/`)
  if (typeof drive.core.discovery?.refresh === 'function') await drive.core.discovery.refresh()
  else if (typeof sdk.swarm?.flush === 'function') await sdk.swarm.flush()
}

// Without an answer the page only sees "Failed to fetch". PeerChat, which only
// PeerSky's own apps can ask (request-gate.js), shows the error in the JSON, and
// a tab shows the text. Any website can read the rest, so they give no reason.
function storeFailed (err, { isChat, navigation }) {
  log.error('Hyper storage did not open:', err)
  if (isChat) return Response.json({ error: storeFailureText(err) }, { status: 503 })
  return new Response(navigation ? storeFailureText(err) : STORE_FAILED, {
    status: 503,
    headers: { 'Content-Type': 'text/plain' }
  })
}

/**
 * Build the hyper:// protocol handler.
 *
 * @param {object} options - hyper-sdk options.
 * @param {object} [securityOptions]
 * @param {Function} [securityOptions.isExtensionWriteAllowed]
 * @param {boolean} [securityOptions.lazy] - Start the SDK on the first hyper://
 *   request instead of before this resolves. The browser passes this so the
 *   first window paints without waiting on the swarm.
 */
export async function createHandler (options, securityOptions = {}) {
  const { isExtensionWriteAllowed, lazy = false } = securityOptions
  if (options) savedSdkOptions = options
  if (!lazy) {
    await Promise.all([
      initializeHyperSDK(options),
      initializePrivateHyperSDK(options)
    ])
  }

  return async function protocolHandler (req) {
    const navigation = takeNavigationStamp(req)
    // A folder listing publishing its folder, which may make a private drive.
    const listing = takeListingProof(req)
    if (isSuspended) {
      return new Response('Hyper is unavailable while a backup is in progress', {
        status: 503,
        headers: { 'Content-Type': 'text/plain' }
      })
    }
    const { url, method } = req
    const urlObj = new URL(url)
    const protocol = urlObj.protocol.replace(':', '')
    const isChat = protocol === 'hyper' && urlObj.hostname === 'chat'

    // Intercept Hyperdrive key generation/retrieval
    const isKeyRequest = method === 'POST' && urlObj.searchParams.has('key')
    const keyName = isKeyRequest ? urlObj.searchParams.get('key') : null
    if (isKeyRequest && !isValidHyperdriveName(keyName)) {
      return new Response('Hyperdrive name is invalid or too long.', {
        status: 400,
        headers: { 'Content-Type': 'text/plain' }
      })
    }

    try {
      await initializeHyperSDK()
      if (!isKeyRequest) await isStoredPrivateDrive(urlObj.hostname)
    } catch (err) {
      return storeFailed(err, { isChat, navigation })
    }
    log.info(`Handling request: ${method} ${formatHyperUrlForLog(url)}`)

    if (isKeyRequest) {
      try {
        let resp
        const visibility = urlObj.searchParams.get('visibility')
        if (visibility !== null) {
          const target = resolveHyperdriveUploadTarget(visibility, keyName)
          if (!target) {
            return new Response('Visibility must be public or private.', {
              status: 400,
              headers: { 'Content-Type': 'text/plain' }
            })
          }
          let drive
          if (visibility === 'private') {
            // A private drive is opened by its name, so a page that may not
            // use private drives must not open one by the name P2PMD or the
            // Hyperdrive app gave it.
            if (!mayUsePrivateDrive({ url, initiatorOrigin: req.initiatorOrigin, navigation, listing })) {
              return new Response(PRIVATE_DRIVE_ERROR, {
                status: 403,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' }
              })
            }
            await initializePrivateHyperSDK()
            drive = privateDeviceOnly
              ? await privateSdk.getDrive(target.driveName, { autoJoin: target.autoJoin })
              : await privateKeyedFetch.openByName(target.driveName)
            rememberPrivateDrive(drive)
            await rememberPrivateHyperdrive(app.getPath('userData'), {
              name: keyName,
              url: drive.url,
              timestamp: Date.now(),
              encrypted: !privateDeviceOnly
            })
            // The first private drive makes this profile's key, which is what
            // the sync meets under; the other devices hear of every new drive.
            if (!privateDeviceOnly) {
              const sync = await ensurePrivateDeviceSync()
              await sync?.drivesChanged().catch(() => {})
            }
          } else {
            drive = await sdk.getDrive(target.driveName, { autoJoin: target.autoJoin })
          }
          resp = new Response(drive.url, {
            status: 200,
            headers: { 'Content-Type': 'text/plain' }
          })
        } else {
          const fetchFn = await initializeHyperSDK()
          resp = await fetchFn(url, {
            method,
            headers: req.headers,
            body: getChunkedBody(req),
            duplex: 'half'
          })
        }
        if (resp.status === 200) {
          const buffer = await resp.arrayBuffer()
          const driveKeyStr = Buffer.from(buffer).toString()
          log.info('Extracted raw key response:', formatHyperUrlForLog(driveKeyStr))

          const match = driveKeyStr.match(/([0-9a-zA-Z]{52,64})/)
          if (match && visibility !== 'private') {
            const driveKey = match[1]
            const timestamp = Date.now()
            const existingEntry = hyperCache.find(entry => entry.key === driveKey)
            if (!existingEntry) {
              hyperCache.push({
                name: keyName || 'Drive',
                key: driveKey,
                timestamp,
                type: 'drive'
              })
              saveHyperCache()
              log.info(`Logged Hyperdrive to cache: ${keyName} (${visibility === 'private' ? 'private' : driveKey})`)
            } else {
              existingEntry.timestamp = timestamp
              if (keyName && (existingEntry.name === 'Drive' || !existingEntry.name)) {
                existingEntry.name = keyName
              }
              saveHyperCache()
              log.info(`Updated Hyperdrive in cache: ${keyName} (${visibility === 'private' ? 'private' : driveKey})`)
            }
          }
          return new Response(buffer, {
            status: resp.status,
            headers: Object.fromEntries(resp.headers)
          })
        }
        return resp
      } catch (err) {
        log.error('Error handling Hyperdrive key request:', err)
        return new Response(`Error handling Hyperdrive key request: ${err.message}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        })
      }
    }

    try {
      const denied = await enforceExtensionWritePolicy({
        request: req,
        scheme: 'hyper',
        isExtensionWriteAllowed
      })
      if (denied) return denied

      if (isChat) {
        return await handleChatRequestP2P(req, sdk)
      } else {
        return await handleHyperRequest(req, { navigation, listing })
      }
    } catch (err) {
      log.error('Failed to handle Hyper request:', err)
      return new Response(`Error handling Hyper request: ${err.message}`, {
        status: 500,
        headers: { 'Content-Type': 'text/plain' }
      })
    }
  }
}

// How long a drive found unreadable is given to answer under the profile key.
const LINKED_DRIVE_PROBE_MS = 15000
const adoptingLinkedDrives = new Map()

/**
 * A drive the public store could only read as ciphertext. A linked phone, or
 * another desktop on the same identity, encrypts its private drives with the
 * profile key, but this desktop only learns their addresses from a sync, so
 * one made since read as a decoding error. If its first block decodes under
 * that key, it is kept as a linked device's, read-only here, and its address
 * routes to the private store.
 */
function adoptLinkedPrivateDrive (hostname) {
  // A page asks for several files at once, and they share one try.
  if (!adoptingLinkedDrives.has(hostname)) {
    const adopting = tryLinkedPrivateDrive(hostname).catch(() => false)
    adoptingLinkedDrives.set(hostname, adopting)
    adopting.finally(() => adoptingLinkedDrives.delete(hostname))
  }
  return adoptingLinkedDrives.get(hostname)
}

async function tryLinkedPrivateDrive (hostname) {
  if (privateDeviceOnly) return false
  if (privateDriveHostnames.has(hostname)) return true
  const key = decodeHyperdriveKey(hostname)
  if (!key || !sdk) return false
  const userDataDir = app.getPath('userData')
  const profileKey = await getPrivateDriveKey(userDataDir)
  if (!profileKey) return false
  // Tried on the public copy, which holds the first block already. Opened in
  // the private store to try, a drive that is not ours would stay there, and
  // every later read of it would go to the private store.
  if (!await decodesWithKey(sdk.corestore, key, profileKey, LINKED_DRIVE_PROBE_MS)) return false
  await initializePrivateHyperSDK()
  // Read-only before it is listed, so it never reads as this desktop's own.
  await setPrivateDriveOwnership(userDataDir, key.toString('hex'), false)
  await rememberPrivateHyperdrive(userDataDir, {
    name: LINKED_PRIVATE_DRIVE_NAME,
    url: `hyper://${hostname}/`,
    timestamp: Date.now(),
    encrypted: true
  })
  privateDriveHostnames.add(hostname)
  return true
}

// hypercore-fetch answers a Range request with status 200 and a Content-Range
// header. A page that reads the status takes that as the whole file: PeerTunes
// kept only the first 128 KB of a song and cut its cover art short. The phone's
// media proxy already answers 206, so this does the same here.
function asPartialContent (resp) {
  if (resp.status !== 200 || !resp.headers.get('Content-Range')) return resp
  return new Response(resp.body, { status: 206, statusText: 'Partial Content', headers: resp.headers })
}

// Handle general hyper:// requests (not chat API).
async function handleHyperRequest (req, { navigation = false, listing = false } = {}) {
  const { url, method = 'GET', headers } = req
  const context = await getHyperRequestContext(url)
  const fetchFn = context.fetch
  const upperMethod = method.toUpperCase()
  const hasBody = upperMethod !== 'GET' && upperMethod !== 'HEAD'

  if (context.private && !mayUsePrivateDrive({ url, initiatorOrigin: req.initiatorOrigin, navigation, listing })) {
    return new Response(PRIVATE_DRIVE_ERROR, {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    })
  }

  // Without this the first read of a drive races replication and hypercore-fetch
  // answers "Peers Not Found" against a core of length zero, which is why a page
  // only appeared after two or three refreshes. A private drive is local, and a
  // write creates content rather than reading it, so neither needs to wait.
  if (!context.private && !hasBody) {
    await waitForDriveReady(url)
  }

  try {
    log.info(`[handleHyperRequest] Fetching: ${method} ${formatHyperUrlForLog(url)}`)
    const resp = await fetchFn(toHyperFetchUrl(url), {
      method,
      headers,
      // A file's bytes are counted as they go, for the Peer Stat Display,
      // but for a private window's request.
      body: hasBody ? countUpload(getChunkedBody(req), upperMethod === 'PUT' ? url : null, req) : undefined,
      ...(hasBody ? { duplex: 'half' } : {})
    })

    log.info('Response received:', resp.status)
    // A private drive a linked device made since it last synced: tried with the
    // profile key, read again from the private store if that opens it, and
    // otherwise said to be private rather than shown as a decoding error.
    if (!context.private && !hasBody && resp.status === 500) {
      const text = await resp.clone().text().catch(() => '')
      if (isUnreadableDriveError(text)) {
        if (await adoptLinkedPrivateDrive(new URL(url).hostname)) return handleHyperRequest(req, { navigation })
        return new Response(PRIVATE_DRIVE_ERROR, {
          status: 403,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        })
      }
    }
    // A tab opening a folder that holds no website gets the Hyperdrive app's
    // views of it instead of the plain list. A page's own fetch never does.
    const toViews = viewerRedirect({ url, method: upperMethod, navigation, response: resp })
    if (toViews && await hasViewer()) {
      resp.body?.cancel().catch(() => {})
      return toViews
    }
    return asPartialContent(resp)
  } catch (err) {
    log.error('Failed to fetch from Hyper SDK:', err)
    return new Response(`Error fetching data: ${err.message}`, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' }
    })
  }
}

// How long the Hyperdrive app's views wait for someone who has a drive, and
// for each next file while listing one, before saying so.
const LIST_WAIT_MS = 30000

// The drives this computer made, by the names it made them under: uploads
// and backups in the Hyper cache, private drives in their registry.
async function driveRecords (isPrivate) {
  if (isPrivate) {
    const entries = await listPrivateHyperdrives(app.getPath('userData')).catch(() => [])
    return entries.map((entry) => ({ name: entry.name, id: decodeDriveId(entry.url) }))
  }
  return hyperCache.map((entry) => ({ name: entry?.name, id: decodeDriveId(`hyper://${entry?.key}/`) }))
}

// The names PeerSky's own apps keep their drives under (the P2P data page's
// "P2P app drives"): what they hold is theirs, never a drive a person picks.
const APP_DRIVE_NAMES = new Set(['p2p-editor-drafts', 'p2pmd-drafts', 'peerchat-rooms', 'p2p-editor', 'p2pmd', 'peerchat'])

/**
 * The drives this computer made, for the person to pick from when they say
 * what one of AI Chat's agents knows (src/llm/agents/drives.js): uploads
 * and named drives, private ones included, newest first. Not the drives
 * PeerSky's own apps keep.
 * @returns {Promise<{ name: string, host: string, private: boolean }[]>}
 */
export async function listOwnDrives () {
  const out = []
  const seen = new Set()
  const add = (name, host, isPrivate, at) => {
    if (typeof host !== 'string' || !/^[a-z0-9]{52,64}$/i.test(host) || seen.has(host.toLowerCase())) return
    seen.add(host.toLowerCase())
    const label = typeof name === 'string' && name.trim() && name !== 'Drive' ? name.trim().slice(0, 120) : ''
    if (APP_DRIVE_NAMES.has(label)) return
    out.push({ name: label, host: host.toLowerCase(), private: isPrivate, at: Number.isFinite(at) ? at : 0 })
  }
  for (const entry of hyperCache) add(entry?.name, entry?.key, false, entry?.timestamp)
  const mine = await listPrivateHyperdrives(app.getPath('userData')).catch(() => [])
  for (const entry of mine) {
    let host = ''
    try { host = new URL(entry.url).hostname } catch {}
    add(entry.name, host, true, entry.timestamp)
  }
  return out.sort((a, b) => b.at - a.at).map(({ at, ...drive }) => drive)
}

/**
 * One file of a drive, read whole for one of AI Chat's agents: its bytes,
 * or null when it is not there. A drive opens as a tab's read of it does;
 * the person picked it for the agent, so their own private drives open.
 * Never more than maxBytes: a bigger file is refused, not cut.
 * @param {string} url hyper://<drive>/<path>, each name encoded
 * @param {{ maxBytes?: number }} [options]
 * @returns {Promise<{ bytes: Buffer, type: string } | null>}
 */
export async function readHyperdriveFile (url, { maxBytes = 1024 * 1024 } = {}) {
  const target = hyperFileUrl(url)
  if (!target) throw listError('not-found', 'This is not a file in a hyper:// drive')
  if (isSuspended) throw listError('unknown', 'Hyper is unavailable while a backup is in progress')
  await initializeHyperSDK()
  const context = await getHyperRequestContext(target)
  if (context.private) await initializePrivateHyperSDK()
  else await waitForDriveReady(target, LIST_WAIT_MS)
  const resp = await context.fetch(toHyperFetchUrl(target), { method: 'GET' })
  if (resp.status === 404) {
    resp.body?.cancel().catch(() => {})
    return null
  }
  if (!resp.ok) {
    resp.body?.cancel().catch(() => {})
    throw listError('unknown', `The drive answered ${resp.status}`)
  }
  if (Number(resp.headers.get('Content-Length')) > maxBytes) {
    resp.body?.cancel().catch(() => {})
    throw listError('too-large', 'The file is too big to read')
  }
  const chunks = []
  let size = 0
  for await (const chunk of resp.body) {
    size += chunk.byteLength
    if (size > maxBytes) throw listError('too-large', 'The file is too big to read')
    chunks.push(Buffer.from(chunk))
  }
  return { bytes: Buffer.concat(chunks), type: resp.headers.get('Content-Type') || '' }
}

/**
 * A drive for PeerTunes' Keep On This Device, opened as a tab's read of it
 * is: one of this person's own from the private store, any other from the
 * public one, where what it downloads stays. Nothing is waited for: a
 * download looks for peers itself.
 * @param {string} host a drive key or name
 */
export async function openDriveToKeep (host) {
  if (isSuspended) throw new Error('Hyper is unavailable while a backup is in progress')
  await initializeHyperSDK()
  const driveUrl = `hyper://${host}/`
  const context = await getHyperRequestContext(driveUrl)
  if (!context.private) return sdk.getDrive(driveUrl)
  await initializePrivateHyperSDK()
  return privateDeviceOnly ? privateSdk.getDrive(driveUrl) : privateKeyedFetch.openDrive(driveUrl)
}

/**
 * Every file under a folder of a drive, for the Hyperdrive app's views. The
 * drive opens as a tab's read of it does: from the public store once peers
 * were looked for, or from the private store, a linked device's private
 * drive included. The views are PeerSky's own pages, so private drives open.
 * At the top of a drive this computer made, `name` is what it was made as.
 *
 * @param {string} url - hyper://<host>/<folder>/, each name encoded
 * @param {{ recursive?: boolean }} [options]
 * @returns {Promise<{ entries: { path: string, size: number, mtime: number | null }[],
 *   truncated: boolean, private: boolean, writable: boolean, name?: string } | { code: string, message: string }>}
 */
export async function listHyperdrive (url, { recursive = true } = {}) {
  try {
    return await listDriveFolder(url, recursive, false)
  } catch (error) {
    const failure = listFailure(error)
    log.warn(`[hyperdrive-list] ${formatHyperUrlForLog(String(url))}: ${failure.code}: ${failure.message}`)
    return failure
  }
}

async function listDriveFolder (url, recursive, retried) {
  if (isSuspended) throw listError('unknown', 'Hyper is unavailable while a backup is in progress')
  const target = driveFolderOf(url)
  if (!target) throw listError('not-found', 'This is not a folder in a hyper:// drive')
  await initializeHyperSDK()
  const driveUrl = `hyper://${target.host}/`
  const context = await getHyperRequestContext(driveUrl)
  try {
    let drive
    let writable
    if (context.private) {
      await initializePrivateHyperSDK()
      drive = privateDeviceOnly ? await privateSdk.getDrive(driveUrl) : await privateKeyedFetch.openDrive(driveUrl)
      // A linked device's drive with nothing here yet is asked for, as a read
      // of it is.
      if (!privateDeviceOnly && !drive.writable && drive.core.length === 0) await catchUpWithPeers(privateSdk, drive)
      writable = drive.writable && await isOwnedPrivateDrive(app.getPath('userData'), decodeDriveId(driveUrl))
    } else {
      await waitForDriveReady(driveUrl, LIST_WAIT_MS)
      drive = await sdk.getDrive(driveUrl)
      writable = drive.writable
    }
    if (!drive.writable && drive.core.length === 0) {
      throw listError('no-peers', 'Nobody who has this drive could be found')
    }
    const listed = await listDriveFiles(drive, target.folder, { recursive, idleMs: LIST_WAIT_MS })
    if (listed.empty && target.folder !== '/') throw listError('not-found', 'This folder is not in the drive')
    const result = { entries: listed.entries, truncated: listed.truncated, private: context.private, writable }
    // At the top of a drive this computer made, the name it made it under,
    // which the views show in place of the key.
    if (target.folder === '/') {
      const id = decodeDriveId(driveUrl) || (Buffer.isBuffer(drive.key) ? drive.key.toString('hex') : null)
      const name = knownDriveName(await driveRecords(context.private), id)
      if (name) result.name = name
    }
    return result
  } catch (error) {
    // Ciphertext on the public store: a linked device's private drive is
    // tried with the profile key and listed from the private store, as a
    // read of it is. Anyone else's stays private.
    if (!context.private && isUnreadableDriveError(error)) {
      if (!retried && await adoptLinkedPrivateDrive(target.host)) return listDriveFolder(url, recursive, true)
      throw listError('private', PRIVATE_DRIVE_ERROR)
    }
    throw error
  }
}

function hyperStoragePath () {
  return savedSdkOptions?.storage || path.join(app.getPath('userData'), 'hyper')
}

function privateStoragePath () {
  return getPrivateSDKOptions(savedSdkOptions || { storage: hyperStoragePath() }, privateDeviceOnly).storage
}

// The space of what a store's drives deleted, given back in the background.
function reclaimSpaceOf (store) {
  const storage = store?.storage
  if (!storage) return null
  if (storage === sdk?.corestore?.storage) return reclaimStoreSpace(sdk.corestore, hyperStoragePath(), { logger: log })
  if (storage === privateSdk?.corestore?.storage) return reclaimStoreSpace(privateSdk.corestore, privateStoragePath(), { logger: log })
  return null
}

/** Folders of other people's drives that PeerTunes keeps on this computer. */
export const keptFolders = createKeptFolders({
  userDataDir: () => app.getPath('userData'),
  openDrive: openDriveToKeep,
  reclaim: (drive) => reclaimSpaceOf(drive?.corestore),
  logger: log
})

// Clear P2P cache: other people's drives leave the public store. Drives this
// computer writes, PeerChat's logs and kept folders stay.
export async function clearHyperCache () {
  if (isSuspended) throw new Error('Hyper is busy, try again in a moment')
  const keep = await keptFolders.coreKeys().catch(() => new Set())
  await keptFolders.clearOutside().catch(() => 0)
  keptFolders.stop()
  const storage = hyperStoragePath()
  const privateStore = privateSdk != null
  await suspendHyper()
  try {
    const store = new Corestore(storage, await prepareStore(storage))
    try {
      const result = await clearDownloadedCores(store, { keep })
      await reclaimStoreSpace(store, storage, { logger: log })
      return result
    } finally {
      await store.close()
    }
  } finally {
    await resumeHyper({ privateStore })
  }
}

function openOwnPrivateDrive (url) {
  return privateDeviceOnly ? privateSdk.getDrive(url) : privateKeyedFetch.openDrive(url)
}

// Delete private uploads: empties the private drives this computer made, so the
// files go on linked devices too. A phone's drives are not this computer's to delete.
export async function deleteOwnPrivateUploads () {
  if (isSuspended) throw new Error('Hyper is busy, try again in a moment')
  const drives = await listOwnPrivateDrives(app.getPath('userData'))
  const deleted = { files: 0, bytes: 0 }
  if (!drives.length) return deleted
  await initializePrivateHyperSDK()
  const opened = privateSdk
  for (const entry of drives) {
    const drive = await openOwnPrivateDrive(entry.url)
    if (!drive?.writable) continue
    const result = await deleteDrivePath(drive, '/')
    deleted.files += result.files
    deleted.bytes += result.bytes
  }
  if (deleted.files) await reclaimStoreSpace(opened.corestore, privateStoragePath(), { logger: log })
  return deleted
}

// A drive, or a file or folder in it, from its address: the drive's own
// address, its key in hex and the path.
function uploadTarget (url) {
  const target = typeof url === 'string' ? driveFolderOf(url) : null
  const id = target && decodeDriveId(`hyper://${target.host}/`)
  if (!id) throw new Error('This is not an address in a drive')
  const folder = target.folder === '/' || new URL(url).pathname.endsWith('/')
  return { driveUrl: `hyper://${target.host}/`, id, path: folder ? target.folder : target.folder.slice(0, -1) }
}

// The drives apps keep their own data in, which Delete leaves alone: PeerChat
// names the drive of each room's files from the room.
function isAppDrive (name) {
  return APP_DRIVE_NAMES.has(name) || /^peerchat-[0-9a-f]{32}$/.test(String(name))
}

async function ownPrivateDriveOf (target) {
  const own = await listOwnPrivateDrives(app.getPath('userData'))
  return own.find((drive) => decodeDriveId(drive.url) === target.id) || null
}

/** Whether an address is in one of the private drives this computer made. */
export async function isOwnPrivateUpload (url) {
  try {
    return Boolean(await ownPrivateDriveOf(uploadTarget(url)))
  } catch {
    return false
  }
}

// Deletes a private upload in its drive, so on linked devices too. Only from
// a drive this computer made.
export async function deleteOwnPrivateFile (url) {
  if (isSuspended) throw new Error('Hyper is busy, try again in a moment')
  const target = uploadTarget(url)
  const entry = await ownPrivateDriveOf(target)
  if (!entry) throw new Error('This is not one of your private uploads')
  await initializePrivateHyperSDK()
  const drive = await openOwnPrivateDrive(entry.url)
  const deleted = await deleteDrivePath(drive, target.path)
  reclaimSpaceOf(drive.corestore)
  return deleted
}

// Deletes a public upload, or a file or folder in it, here. Copies others took
// stay with them, and an emptied drive leaves the P2P data list.
export async function deletePublicUpload (url) {
  if (isSuspended) throw new Error('Hyper is busy, try again in a moment')
  const target = uploadTarget(url)
  const listed = hyperCache.find((entry) => decodeDriveId(`hyper://${entry?.key}/`) === target.id)
  if (!listed || isAppDrive(listed.name)) throw new Error('This is not one of your uploads')
  await initializeHyperSDK()
  const drive = await sdk.getDrive(target.driveUrl)
  const deleted = await deleteDrivePath(drive, target.path)
  if (!await hasEntries(drive)) {
    hyperCache.splice(hyperCache.indexOf(listed), 1)
    saveHyperCache()
  }
  reclaimSpaceOf(drive.corestore)
  return deleted
}

async function hasEntries (drive) {
  const entries = drive.list('/', { wait: false })[Symbol.asyncIterator]()
  try {
    return !(await entries.next()).done
  } finally {
    await entries.return?.()
  }
}
