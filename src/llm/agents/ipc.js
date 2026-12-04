import { BrowserWindow, ipcMain } from 'electron'
import {
  AgentError, AGENT_FIELDS, AGENT_ICONS, AGENT_INVITE_MAX, agentDraftRequest, decodeAgentInvite, encodeAgentInvite, normalizeAgent, parseAgentDraft
} from '@p2plabs/peer-llm/agent'
import { readLink } from '@p2plabs/peer-llm/web'
import settingsManager from '../../settings-manager.js'
import { getIncognitoSession } from '../../session.js'
import { isPeerskyAppPage } from '../../backup/ipc-caller.js'
import { isChatId } from '../chat-store.js'
import { agentMemory, dropAgentExchanges, dropAgentMemory, keepAgentExchange } from '../memory.js'
import { splitSources } from '../../pages/p2p/ai-chat/web.js'
import { siteRecord } from '../../pages/p2p/ai-chat/site.js'
import { agentStore } from './home.js'
import { LIMITS, isAgentId } from './store.js'
import { RUN_LIMITS, canGoOn, createAgentRunner, pickedName } from './run.js'
import { createAgentNotes } from './notes.js'
import { createAgentDrives, isDriveKey } from './drives.js'

// AI Chat's agents, for AI Chat only (the page's window.aiAgents).
//
// Every channel here answers one page: peersky://p2p/ai-chat, by the parsed
// address of the frame that sent the call, as AI Chat's chat store does
// (chat-store-ipc.js). No other page, not even another of PeerSky's, can
// list, read, run, change or share an agent, or answer what one asks. With
// AI off nothing runs and nothing is read; only deleting still works. An
// incognito window keeps nothing and reads nothing of what is kept, so it
// has no agents. Every argument is checked here, whatever the page sent.

export const NOT_BUILTIN = 'Agents run on PeerSky\'s built-in engine. Choose it in Settings > AI / LLMs.'
export const AI_OFF = 'AI is off. Turn it on in Settings > AI / LLMs.'

function assertAiChat (event) {
  if (!isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')) throw new Error('Forbidden')
}

function incognito (event) {
  return event.sender?.session === getIncognitoSession()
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

// Why an agent cannot be used from this page now, or null.
function closed (event) {
  if (incognito(event)) return 'incognito'
  if (!aiOn()) return 'ai_off'
  return null
}

let parts = null
let making = null
// The things a run reaches, made on first use: none of them loads while
// agents are not used. Made once, however many ask at the same time, so a
// run is never answered through another runner.
function runtime () {
  if (parts) return Promise.resolve(parts)
  making ||= makeRuntime().then((made) => (parts = made), (err) => {
    making = null
    throw err
  })
  return making
}

async function makeRuntime () {
  const [mesh, llm, hs, hyper, notesPage] = await Promise.all([
    import('../mesh.js'), import('../index.js'), import('../../protocols/hs-handler.js'), import('../../protocols/hyper-handler.js'), import('./notes-page.js')
  ])
  const store = agentStore()
  // The notes agents made are kept with the agents, by a hash of each key.
  const madeNotes = { add: (hash) => store.noteMade(hash), has: (hash) => store.isNoteMade(hash) }
  const notes = createAgentNotes({ onPage: notesPage.onAgentNotesPage, openNote: hs.openNote, madeNotes })
  const drives = createAgentDrives({ listOwnDrives: hyper.listOwnDrives, listHyperdrive: hyper.listHyperdrive, readHyperdriveFile: hyper.readHyperdriveFile })
  const runner = createAgentRunner({
    store,
    chat: mesh.aiMeshAgentChat,
    pickModel: mesh.aiMeshAgentModel,
    web: llm.agentWeb,
    notes,
    drives,
    readLink,
    friendly: llm.friendlyMeshError,
    contextLength: () => {
      const length = settingsManager.settings?.aiMesh?.contextLength
      return Number.isInteger(length) && length >= 512 ? length : 8192
    },
    timeout: llm.REQUEST_TIMEOUT,
    // The person's own memory, for an agent that may use it (memory.js).
    memory: {
      recall: ({ question, chatId }) => agentMemory({ question, chatId, ask: mesh.aiMeshAskMemory }),
      keep: (exchange) => keepAgentExchange(exchange),
      drop: (exchanges) => dropAgentExchanges(exchanges)
    }
  })
  // AI turned off: every run stops, and what waits for the person is a no.
  settingsManager.onAiChange?.((on) => {
    if (on) return
    runner.stopAll()
    notesPage.closeAgentNotesPage()
  })
  return { mesh, llm, notes, drives, runner }
}

// The runs each page started: only that page answers what its run asks.
const owners = new Map()

// A tab in the window that asked, behind the chat, as Open Link in New Tab
// leaves it. The address was checked by the tool (public http and https,
// hyper, ipfs, ipns), and it goes as data, never as code.
async function openTab (sender, url) {
  const host = sender.hostWebContents || sender
  const win = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null
  if (!win || win.isDestroyed()) throw new AgentError('The window that asked is gone, so no tab was opened', 'ERR_NO_WINDOW')
  const added = await host.executeJavaScript(`(function () {
    const url = ${JSON.stringify(String(url))};
    const tabBar = document.querySelector('#tabbar') || document.querySelector('tab-bar');
    if (tabBar && typeof tabBar.addTabFromLink === 'function') { tabBar.addTabFromLink(url, ${JSON.stringify(sender.id)}, { background: true }); return true; }
    if (tabBar && typeof tabBar.addTab === 'function') { tabBar.addTab(url); return true; }
    return false;
  })()`)
  if (added !== true) throw new AgentError('The tab could not be opened', 'ERR_NO_WINDOW')
}

// An agent the page sent, for saving: checked by the SDK, and never with
// the notes it "made itself", which only a run adds to. A page that leaves
// out "Use what PeerSky remembers about me" keeps what the agent had, so an
// agent from an invite is never given the person's memory by an omission.
async function forSaving (input) {
  if (!plain(input)) throw new AgentError('An agent must be an object', 'ERR_BAD_AGENT', { field: 'agent', reason: 'type' })
  const existing = isAgentId(input.id) ? await agentStore().get(input.id) : null
  const aboutMe = typeof input.aboutMe === 'boolean' ? input.aboutMe : existing ? existing.aboutMe : undefined
  return normalizeAgent({ ...input, aboutMe, id: existing ? input.id : undefined, ownNotes: existing ? existing.ownNotes : [] })
}

// What an agent added to the person's memory goes with it. Failing to
// read llm.json does not stop the agent's own delete.
async function dropMemory (agentId, chatId = null) {
  await dropAgentMemory({ agentId, chatId }).catch((error) => console.error('ai-agents: could not take an agent\'s chats out of memory:', error?.message))
}

function badAgent (error) {
  if (error?.code === 'ERR_BAD_AGENT') return { ok: false, reason: 'bad', field: String(error.field || ''), why: String(error.reason || ''), ...(Number.isFinite(error.max) && { max: error.max }) }
  if (error?.code === 'ERR_TOO_MANY') return { ok: false, reason: 'too-many' }
  if (error?.code === 'AI_AGENTS_LOCKED') return { ok: false, reason: 'locked' }
  throw error
}

function cleanFiles (files) {
  const out = []
  for (const file of Array.isArray(files) ? files.slice(0, LIMITS.files) : []) {
    if (!plain(file) || typeof file.name !== 'string' || typeof file.text !== 'string') continue
    out.push({ name: file.name.slice(0, LIMITS.fileName), text: file.text.slice(0, LIMITS.fileChars) })
  }
  return out
}

// Retry on an answer ({ at }) or an edited question ({ at, text }): where
// in the chat, and the new words, checked. null for anything else.
function againOf (value) {
  if (!plain(value) || !Number.isSafeInteger(value.at) || value.at < 0 || value.at >= LIMITS.messages) return null
  if (value.text === undefined) return { at: value.at }
  if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > RUN_LIMITS.text) return null
  return { at: value.at, text: value.text }
}

function invite (text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'not' }
  // Before anything is read, as the SDK does: an invite of any agent fits.
  if (text.length > 2 * AGENT_INVITE_MAX) return { ok: false, reason: 'cut' }
  try {
    return { ok: true, agent: decodeAgentInvite(text) }
  } catch (error) {
    return { ok: false, reason: /not an agent invite/i.test(error?.message || '') ? 'not' : 'cut' }
  }
}

// The tools a chat used, by name, for "Make an agent from this chat": an
// agent's own steps, or for one of AI Chat's own chats the web it read.
function toolsUsed (messages) {
  const used = new Set()
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.role !== 'assistant') continue
    for (const step of Array.isArray(m.steps) ? m.steps : []) {
      const tool = { search: 'web_search', page: 'read_page', notes: 'list_notes', note: 'read_note', write: 'write_note', append: 'append_note', tab: 'open_tab' }[step?.kind]
      if (tool && step.status === 'done') used.add(tool)
    }
    if (typeof m.content === 'string' && splitSources(m.content).sources.length) {
      used.add('web_search')
      used.add('read_page')
    }
  }
  return [...used]
}

let ipcSet = false
export function setupAgentsIpc () {
  if (ipcSet) return
  ipcSet = true

  // Every agent with its chats, and what the editor needs to know.
  ipcMain.handle('ai-agents-list', async (event) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { agents: [], closed: why }
    try {
      return { agents: await agentStore().list(), builtin: builtin(), fields: AGENT_FIELDS, icons: AGENT_ICONS, limits: { files: LIMITS.files, fileChars: LIMITS.fileChars } }
    } catch (error) {
      if (error?.code === 'AI_AGENTS_LOCKED') return { agents: [], closed: 'locked' }
      throw error
    }
  })

  ipcMain.handle('ai-agents-save', async (event, args) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    try {
      const agent = await forSaving(args?.agent)
      return { ok: true, agent: await agentStore().save(agent, { files: cleanFiles(args?.files) }) }
    } catch (error) {
      return badAgent(error)
    }
  })

  // Deleting only removes, so it works with AI off too.
  ipcMain.handle('ai-agents-delete', async (event, id) => {
    assertAiChat(event)
    if (incognito(event)) return { ok: false, reason: 'incognito' }
    if (!isAgentId(id)) return { ok: false, reason: 'invalid' }
    parts?.runner.stop(id)
    const ok = await agentStore().remove(id)
    await dropMemory(id)
    return { ok }
  })

  ipcMain.handle('ai-agents-forget', async (event, id) => {
    assertAiChat(event)
    if (incognito(event)) return { ok: false, reason: 'incognito' }
    if (!isAgentId(id)) return { ok: false, reason: 'invalid' }
    const ok = await agentStore().forget(id)
    await dropMemory(id)
    return { ok }
  })

  // A chat with an agent as the page draws it. pending: it can go on (a run
  // that did not end, or a question cut off before its run was kept).
  ipcMain.handle('ai-agents-chat', async (event, args) => {
    assertAiChat(event)
    if (closed(event) || !isAgentId(args?.agent) || !isChatId(args?.chat)) return null
    const chat = await agentStore().chat(args.agent, args.chat)
    if (!chat) return null
    return { messages: chat.messages, title: chat.title, pending: canGoOn(chat), running: parts?.runner.running(args.agent, args.chat) === true }
  })

  ipcMain.handle('ai-agents-chat-delete', async (event, args) => {
    assertAiChat(event)
    if (incognito(event)) return { ok: false, reason: 'incognito' }
    if (!isAgentId(args?.agent) || !isChatId(args?.chat)) return { ok: false, reason: 'invalid' }
    parts?.runner.stop(args.agent, args.chat)
    const ok = await agentStore().deleteChat(args.agent, args.chat)
    await dropMemory(args.agent, args.chat)
    return { ok }
  })

  ipcMain.handle('ai-agents-chat-rename', async (event, args) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    if (!isAgentId(args?.agent) || !isChatId(args?.chat) || typeof args.title !== 'string') return { ok: false, reason: 'invalid' }
    return { ok: await agentStore().renameChat(args.agent, args.chat, args.title.slice(0, LIMITS.title)) }
  })

  // The links a site in an answer was published to (site-card.js), kept
  // with that answer, as AI Chat keeps them with its own chats.
  ipcMain.handle('ai-agents-chat-site', async (event, args) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    const site = siteRecord(args?.site)
    if (!isAgentId(args?.agent) || !isChatId(args?.chat) || !Number.isSafeInteger(args.at) || args.at < 0 || args.at >= LIMITS.messages || !site) return { ok: false, reason: 'invalid' }
    return { ok: await agentStore().saveSite(args.agent, args.chat, args.at, site) }
  })

  // A message to an agent, going on with a run that stopped short, or one
  // asked again (Retry, an edit). The
  // events are read like any of AI Chat's streams (llm-iterate-next), so
  // the run stops when its page goes away, reloads, or AI is turned off.
  ipcMain.handle('ai-agents-run', async (event, args) => {
    assertAiChat(event)
    if (incognito(event)) throw new Error('Agents are not kept in an incognito window')
    if (!aiOn()) throw new Error(AI_OFF)
    if (!builtin()) throw new Error(NOT_BUILTIN)
    if (!plain(args) || !isAgentId(args.agent) || !isChatId(args.chat)) throw new Error('Bad request')
    const resume = args.resume === true
    const again = args.again === undefined ? null : againOf(args.again)
    if (args.again !== undefined && (!again || resume)) throw new Error('Bad request')
    if (!resume && !again && (typeof args.text !== 'string' || !args.text.trim() || args.text.length > RUN_LIMITS.text)) throw new Error('Bad request')
    const { runner, llm } = await runtime()
    const controller = new AbortController()
    const sender = event.sender
    const run = runner.start({
      agentId: args.agent,
      chatId: args.chat,
      text: resume || again ? '' : args.text,
      resume,
      again,
      voice: args.voice === true,
      openTab: (url) => openTab(sender, url),
      // AI Chat reads a link's PDF with its own reader (its files.js).
      pagePdf: true,
      signal: controller.signal
    })
    owners.set(run.id, sender)
    const events = (async function * () {
      try {
        return yield * run.events
      } finally {
        owners.delete(run.id)
      }
    })()
    return { ...llm.track(event, events, controller), run: run.id }
  })

  // Allow or Don't allow, for what a run of this very page asks right now.
  ipcMain.handle('ai-agents-answer', async (event, args) => {
    assertAiChat(event)
    if (!aiOn() || !plain(args) || !Number.isSafeInteger(args.run) || typeof args.ask !== 'string' || args.ask.length > 128) return false
    if (owners.get(args.run) !== event.sender || !parts) return false
    return parts.runner.answer(args.run, args.ask, args.allow === true)
  })

  // The text of a PDF a run handed this page to read (run.js readPdf), from
  // the page that started the run. null when it could not be read.
  ipcMain.handle('ai-agents-pdf', async (event, args) => {
    assertAiChat(event)
    if (!aiOn() || !plain(args) || !Number.isSafeInteger(args.run) || typeof args.id !== 'string' || args.id.length > 16) return false
    if (owners.get(args.run) !== event.sender || !parts) return false
    return parts.runner.pdfText(args.run, args.id, typeof args.text === 'string' ? args.text.slice(0, RUN_LIMITS.pdfChars) : '')
  })

  // The model an agent would run on now, for the notes the editor and an
  // empty chat show: { ok, name, weak, local } or { ok: false, reason }.
  ipcMain.handle('ai-agents-model', async (event, input) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    if (!builtin()) return { ok: false, reason: 'not-builtin' }
    let agent
    try {
      agent = normalizeAgent(plain(input) ? input : {})
    } catch {
      return { ok: false, reason: 'bad' }
    }
    try {
      const { mesh } = await runtime()
      const picked = await mesh.aiMeshAgentModel(agent)
      if (!picked?.ok) return { ok: false, reason: picked?.reason === 'unknown-model' ? 'unknown-model' : 'no-model', device: agent.model.kind === 'device', ...(picked?.none === true && { none: true }) }
      return { ok: true, name: pickedName(picked), weak: picked.weak === true, local: picked.local === true }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  ipcMain.handle('ai-agents-invite', async (event, id) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    const agent = isAgentId(id) ? await agentStore().get(id) : null
    if (!agent) return { ok: false, reason: 'invalid' }
    try {
      return { ok: true, invite: encodeAgentInvite(agent) }
    } catch {
      return { ok: false, reason: 'too-large' }
    }
  })

  // What an invite holds, to show before it is added.
  ipcMain.handle('ai-agents-invite-read', async (event, text) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    return invite(text)
  })

  // Adds the agent in an invite. Read again here, from the invite itself:
  // every write on "Ask me first", whatever the sender had and whatever the
  // page shows.
  ipcMain.handle('ai-agents-invite-add', async (event, text) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    const read = invite(text)
    if (!read.ok) return read
    try {
      return { ok: true, agent: await agentStore().save(read.agent) }
    } catch (error) {
      return badAgent(error)
    }
  })

  // "Make an agent from this chat": a draft for the editor, from what the
  // person wrote in that chat and nothing else, written by a model on their
  // own devices. Nothing is saved here. The chat is read from PeerSky's own
  // copy of it, never from what the page sends.
  ipcMain.handle('ai-agents-draft', async (event, args) => {
    assertAiChat(event)
    const why = closed(event)
    if (why) return { ok: false, reason: why }
    if (!plain(args) || !isChatId(args.chat) || (args.agent !== undefined && !isAgentId(args.agent))) return { ok: false, reason: 'invalid' }
    let messages = null
    if (args.agent) messages = (await agentStore().chat(args.agent, args.chat))?.messages
    else {
      const { aiChatStore } = await import('../chat-store-ipc.js')
      messages = await aiChatStore().chat(args.chat)
    }
    if (!Array.isArray(messages) || !messages.some((m) => m?.role === 'user')) return { ok: false, reason: 'empty' }
    const steps = toolsUsed(messages)
    let reply = ''
    if (builtin()) {
      try {
        const { mesh } = await runtime()
        const picked = await mesh.aiMeshAgentModel(normalizeAgent({ name: 'Draft' }))
        if (picked?.ok) {
          const request = agentDraftRequest({ messages: messages.filter((m) => m?.role === 'user').map((m) => ({ role: 'user', content: String(m.content || '') })) })
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 120_000)
          try {
            for await (const value of mesh.aiMeshAgentChat({ ...request, model: picked.model }, { signal: controller.signal })) {
              if (typeof value?.delta?.content === 'string' && reply.length < 64 * 1024) reply += value.delta.content
            }
          } finally {
            clearTimeout(timer)
          }
        }
      } catch {}
    }
    return { ok: true, agent: parseAgentDraft(reply, { steps, name: 'New agent' }), drafted: !!reply.trim() }
  })

  // What the editor's pickers offer: the person's notes by name, and the
  // drives this computer made.
  ipcMain.handle('ai-agents-sources', async (event) => {
    assertAiChat(event)
    if (closed(event)) return { notes: [], drives: [] }
    const { notes, drives } = await runtime()
    const [n, d] = await Promise.all([notes.list().catch(() => []), drives.list().catch(() => [])])
    return { notes: n.slice(0, 500).map((note) => ({ name: note.name })), drives: d }
  })

  ipcMain.handle('ai-agents-drive-list', async (event, args) => {
    assertAiChat(event)
    if (closed(event)) return { entries: [] }
    const path = typeof args?.path === 'string' ? args.path : '/'
    if (!isDriveKey(args?.drive) || !path.startsWith('/') || path.length > AGENT_FIELDS.path || path.split('/').includes('..')) return { entries: [] }
    const { drives } = await runtime()
    return drives.browse(args.drive, path).catch(() => ({ failed: 'unknown' }))
  })
}
