import os from 'os'
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron'
import { normalizeAgent } from '@p2plabs/peer-llm/agent'
import settingsManager from '../../settings-manager.js'
import { getIncognitoSession } from '../../session.js'
import { isPeerskyAppPage } from '../../backup/ipc-caller.js'
import { askInTab, closeTabDialogs } from '../../tab-dialogs.js'
import { onPageLeave } from '../page-leave.js'
import { isChatId } from '../chat-store.js'
import { MAX_LOCAL_BYTES } from '../../pages/p2p/ai-chat/attachments.js'
import { AI_OFF } from '../agents/ipc.js'
import { WORDS } from '../agents/run.js'
import { FOLDER_LIMITS, closedPlaces, folderAt, realPlaces, within } from './places.js'
import { startFolderRun } from './run.js'

// A folder on this computer for one of AI Chat's chats, for AI Chat only
// (the page's window.aiFolder).
//
// - Every channel answers peersky://p2p/ai-chat alone, by the parsed address
//   of the frame that called, and checks every argument.
// - A folder is used only after the person said yes to it in PeerSky's own
//   dialog over the tab, which names its real path. The page cannot answer
//   that dialog, and a folder it names is never opened before it.
// - A folder is allowed for one chat, until the person takes it away,
//   AI goes off or PeerSky quits. An incognito window's chats, and AI
//   Chat's incognito chats, lose theirs when the page goes.
// - All file work is here (tools.js), in the folder and nowhere else
//   (places.js), and every change waits for the person's yes to that change.

const FOLDER_DIALOG = 'site-permission'
const NOT_BUILTIN = 'Folders work on PeerSky\'s built-in engine. Choose it in Settings > AI / LLMs.'
const ALLOW = 'Allow for this chat'
const DENY = 'Don\'t allow'
const NO_FOLDER = 'This chat has no folder now. Choose it again with the folder button.'
const CHAT_RUN = Object.freeze({ messages: 512, bytes: MAX_LOCAL_BYTES + 1024 * 1024 })

function assertAiChat (event) {
  if (!isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')) throw new Error('Forbidden')
}

function aiOn () {
  return settingsManager.settings?.llm?.enabled === true
}

function builtin () {
  return (settingsManager.settings?.llm?.provider || 'custom') === 'builtin'
}

function plain (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// AI Chat's chats, its incognito ones (incognito-<id>) included.
function chatOf (value) {
  if (typeof value !== 'string') return null
  return isChatId(value) || (value.startsWith('incognito-') && isChatId(value.slice(10))) ? value : null
}

function incognito (event, chat) {
  return event.sender?.session === getIncognitoSession() || chat.startsWith('incognito-')
}

// A window's chats and an incognito window's are kept apart.
function keyOf (event, chat) {
  return `${event.sender?.session === getIncognitoSession() ? 'i' : 'n'}:${chat}`
}

// The person's home folder, and the places no folder may be (places.js),
// with PeerSky's own data and files among them.
let home = null
let places = null
function placesNow () {
  places ||= realPlaces(closedPlaces({
    home,
    own: [app.getPath('userData'), app.getPath('appData'), ...(app.isPackaged ? [app.getAppPath(), process.resourcesPath] : [])]
  })).catch((error) => {
    places = null
    throw error
  })
  return places
}

// By chat: { root, typed, name, home, release }. release: stops watching
// the page whose leaving takes it away, for a chat kept nowhere.
const grants = new Map()
// Answers on their way: run id -> { key, owner, run, controller }.
const runs = new Map()
let nextRun = 1
// Pages with one of PeerSky's folder dialogs open: one at a time.
const asking = new Set()

function shown (grant) {
  return grant ? { name: grant.name, path: grant.root } : null
}

function stopRuns (key = null) {
  for (const entry of runs.values()) if (key === null || entry.key === key) entry.controller.abort()
}

function drop (key) {
  grants.get(key)?.release?.()
  grants.delete(key)
  stopRuns(key)
}

let parts = null
async function runtime () {
  parts ||= Promise.all([import('../mesh.js'), import('../index.js')]).then(([mesh, llm]) => ({ mesh, llm }), (error) => {
    parts = null
    throw error
  })
  return parts
}

// The person's yes or no, in PeerSky's own dialog over AI Chat's tab.
async function askPerson (sender, folder) {
  // Another page in the tab takes the question down: it was the last one's.
  const off = onPageLeave(sender, () => closeTabDialogs(sender.id, [FOLDER_DIALOG]))
  try {
    const answer = await askInTab(sender, {
      kind: FOLDER_DIALOG,
      title: `Allow AI Chat to read and change files in ${folder.root}?`,
      origin: 'AI Chat',
      detail: 'It asks you before it makes, changes or removes a file, and a file it removes goes to the Trash. For this chat only, until you take the folder away or quit PeerSky.',
      buttons: [ALLOW, DENY]
    })
    return answer?.choice === 0
  } finally {
    off()
  }
}

// The folder the native chooser gave, or null.
async function chosen (sender) {
  const host = sender.hostWebContents || sender
  const win = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null
  const options = { title: 'Choose a folder for AI Chat', buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'] }
  const { canceled, filePaths } = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
  return !canceled && typeof filePaths?.[0] === 'string' ? filePaths[0] : null
}

// The model a folder's answer runs on: the one picked in AI Chat's menu,
// or the biggest of the person's own that can use tools.
function modelOf (asked) {
  const name = typeof asked === 'string' ? asked.trim().slice(0, 120) : ''
  return normalizeAgent({ name: 'AI Chat', model: name && name !== 'auto' ? { kind: 'name', name } : { kind: 'auto' } })
}

function wordsFor (error, friendly) {
  const code = error?.code
  if (code === 'ERR_ABORTED' || error?.message === 'Stopped') return new Error('Stopped')
  if (code === 'ERR_NOT_AGENT_ROUTE' || code === 'ERR_PUBLIC_ROUTE') return new Error('This answer stopped: it was not kept on your own devices.')
  if (code === 'ERR_NO_ROUTE' && /No model to run|That model is not on this device/.test(error.message || '')) return new Error(WORDS.noModel)
  const said = friendly(error)
  return new Error(said?.message || 'AI could not answer. Try again.')
}

let ipcSet = false
/** where: { home, places } in place of this computer's, for tests. */
export function setupFolderIpc (where = {}) {
  if (ipcSet) return
  ipcSet = true
  home = where.home || os.homedir()
  if (where.places) places = Promise.resolve(where.places)

  // AI off: no folder stays allowed, and every answer in one stops.
  settingsManager.onAiChange?.((on) => {
    if (on) return
    for (const key of [...grants.keys()]) drop(key)
    stopRuns()
  })

  ipcMain.handle('ai-folder-get', async (event, args) => {
    assertAiChat(event)
    const chat = chatOf(args?.chat)
    if (!chat || !aiOn()) return { folder: null }
    return { folder: shown(grants.get(keyOf(event, chat))) }
  })

  // A folder for a chat: the one the person named in a message (path), or
  // one they choose now (pick). PeerSky's dialog asks before it is used.
  ipcMain.handle('ai-folder-allow', async (event, args) => {
    assertAiChat(event)
    const chat = chatOf(args?.chat)
    if (!plain(args) || !chat) return { ok: false, why: 'bad' }
    if (!aiOn()) return { ok: false, why: 'ai_off' }
    if (!builtin()) return { ok: false, why: 'not-builtin' }
    // Only while the person is clicking or typing, never from a script.
    if (args.gesture !== true) return { ok: false, why: 'gesture' }
    const sender = event.sender
    if (asking.has(sender.id)) return { ok: false, why: 'busy' }
    asking.add(sender.id)
    try {
      const typed = args.pick === true ? await chosen(sender) : typeof args.path === 'string' && args.path.length <= FOLDER_LIMITS.pathChars ? args.path : null
      if (typed === null) return { ok: false, why: args.pick === true ? 'canceled' : 'bad' }
      const folder = await folderAt(typed, { home, places: await placesNow() })
      if (!folder.ok) return { ok: false, why: folder.why }
      const key = keyOf(event, chat)
      // A path in the folder the chat has: that folder, as it is. A folder
      // chosen with the button replaces it.
      const had = grants.get(key)
      if (had && (had.root === folder.root || (args.pick !== true && within(had.root, folder.root)))) return { ok: true, folder: shown(had) }
      if (!(await askPerson(sender, folder))) return { ok: false, why: 'denied' }
      // AI went off, or the page went, while the dialog was up.
      if (!aiOn() || sender.isDestroyed?.()) return { ok: false, why: 'denied' }
      drop(key)
      const grant = { root: folder.root, typed: folder.typed, name: folder.name, home }
      if (incognito(event, chat)) grant.release = onPageLeave(sender, () => { if (grants.get(key) === grant) drop(key) })
      grants.set(key, grant)
      return { ok: true, folder: shown(grant) }
    } finally {
      asking.delete(sender.id)
    }
  })

  // Taking a folder away works with AI off too.
  ipcMain.handle('ai-folder-remove', async (event, args) => {
    assertAiChat(event)
    const chat = chatOf(args?.chat)
    if (!chat) return { ok: false }
    drop(keyOf(event, chat))
    return { ok: true }
  })

  // An answer in a chat that has a folder. The events are read like any of
  // AI Chat's streams (llm-iterate-next), so it stops when its page goes
  // away, reloads, or AI is turned off.
  ipcMain.handle('ai-folder-run', async (event, args) => {
    assertAiChat(event)
    if (!aiOn()) throw new Error(AI_OFF)
    if (!builtin()) throw new Error(NOT_BUILTIN)
    const chat = chatOf(args?.chat)
    const messages = args?.messages
    if (!plain(args) || !chat || !Array.isArray(messages) || !messages.length || messages.length > CHAT_RUN.messages || !messages.every(plain)) throw new Error('Bad request')
    if (JSON.stringify(messages).length > CHAT_RUN.bytes) throw new Error('Bad request')
    const key = keyOf(event, chat)
    const grant = grants.get(key)
    if (!grant) throw new Error(NO_FOLDER)
    if ([...runs.values()].some((entry) => entry.key === key)) throw new Error(WORDS.busy)
    const { mesh, llm } = await runtime()
    const picked = await mesh.aiMeshAgentModel(modelOf(args.model))
    if (!picked?.ok) throw new Error(picked?.reason === 'unknown-model' ? 'That model is not on your devices now. Choose another one in the menu.' : WORDS.noModel)
    const controller = new AbortController()
    const length = settingsManager.settings?.aiMesh?.contextLength
    const run = startFolderRun(mesh.aiMeshAgentChat, {
      folder: grant,
      messages,
      model: picked.model,
      modelName: picked.alias || picked.name || '',
      local: picked.local === true,
      contextLength: Number.isInteger(length) && length >= 512 ? length : 8192,
      timeout: llm.REQUEST_TIMEOUT,
      trash: (real) => shell.trashItem(real),
      signal: controller.signal
    })
    const id = nextRun++
    runs.set(id, { key, owner: event.sender, run, controller })
    const events = (async function * () {
      try {
        yield * run.events
      } catch (error) {
        throw wordsFor(error, llm.friendlyMeshError)
      } finally {
        runs.delete(id)
      }
    })()
    return { ...llm.track(event, events, controller), run: id }
  })

  // Allow or Don't allow, for what an answer of this very page asks now.
  ipcMain.handle('ai-folder-answer', async (event, args) => {
    assertAiChat(event)
    if (!aiOn() || !plain(args) || !Number.isSafeInteger(args.run) || typeof args.ask !== 'string' || args.ask.length > 128) return false
    const entry = runs.get(args.run)
    if (!entry || entry.owner !== event.sender) return false
    return entry.run.answer(args.ask, args.allow === true)
  })
}
