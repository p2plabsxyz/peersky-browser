import { app, ipcMain } from 'electron'
import path from 'path'
import settingsManager from '../settings-manager.js'
import { getIncognitoSession } from '../session.js'
import { isPeerskyAppPage } from '../backup/ipc-caller.js'
import { STORE_DIR, createChatStore, isChatId, isMediaId } from './chat-store.js'

// AI Chat's own store (chat-store.js), for AI Chat only: no other page, not
// even another of PeerSky's, reads or changes a chat through these. The
// preload hands them to AI Chat alone (unified-preload.js), and each call
// checks the frame that sent it here too.

let store = null

export function aiChatStore () {
  if (!store) store = createChatStore(path.join(app.getPath('userData'), STORE_DIR))
  return store
}

/** For Reset P2P Data, which removes the folder: nothing read before stays. */
export function resetAiChatStore () {
  store?.reset()
}

function assertAiChat (event) {
  if (!isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'ai-chat')) throw new Error('Forbidden')
}

// An incognito window keeps nothing and reads nothing of what is kept.
function incognito (event) {
  return event.sender?.session === getIncognitoSession()
}

// Nothing new is kept while AI is off; what is kept stays, and can go.
function aiOn () {
  return settingsManager.settings?.llm?.enabled === true
}

async function safely (task, fallback) {
  try {
    return await task()
  } catch (error) {
    if (error?.code === 'AI_CHAT_STORE_LOCKED') return fallback
    throw error
  }
}

const EMPTY = Object.freeze({ current: null, titles: {}, pinned: [], drafts: {} })

ipcMain.handle('ai-chat-store-open', async (event) => {
  assertAiChat(event)
  if (incognito(event)) return { ...EMPTY, incognito: true }
  return safely(() => aiChatStore().open(), { ...EMPTY, locked: true })
})

ipcMain.handle('ai-chat-store-chat', async (event, id) => {
  assertAiChat(event)
  if (incognito(event) || !isChatId(id)) return null
  return safely(() => aiChatStore().chat(id), null)
})

ipcMain.handle('ai-chat-store-save', async (event, args) => {
  assertAiChat(event)
  if (incognito(event)) return { ok: false, reason: 'incognito' }
  if (!aiOn()) return { ok: false, reason: 'ai_off' }
  if (!args || typeof args !== 'object' || !isChatId(args.id)) return { ok: false, reason: 'invalid' }
  const ok = await safely(() => aiChatStore().saveChat(args.id, args.messages), false)
  return { ok }
})

ipcMain.handle('ai-chat-store-delete', async (event, id) => {
  assertAiChat(event)
  if (incognito(event)) return { ok: false, reason: 'incognito' }
  if (!isChatId(id)) return { ok: false, reason: 'invalid' }
  return { ok: await safely(() => aiChatStore().deleteChat(id), false) }
})

ipcMain.handle('ai-chat-store-update', async (event, change) => {
  assertAiChat(event)
  if (incognito(event)) return { ok: false, reason: 'incognito' }
  // With AI off only what removes something goes through.
  const removes = change && typeof change === 'object' &&
    ((Array.isArray(change.draft) && !change.draft[1]) || (Array.isArray(change.title) && !change.title[1]))
  if (!aiOn() && !removes) return { ok: false, reason: 'ai_off' }
  return { ok: await safely(() => aiChatStore().update(change), false) }
})

ipcMain.handle('ai-chat-media-put', async (event, args) => {
  assertAiChat(event)
  if (incognito(event)) return { ok: false, reason: 'incognito' }
  if (!aiOn()) return { ok: false, reason: 'ai_off' }
  if (!args || typeof args !== 'object') return { ok: false, reason: 'invalid' }
  const { record, type, bytes, at } = args
  return { ok: await safely(() => aiChatStore().putMedia({ record, type, bytes, at }), false) }
})

ipcMain.handle('ai-chat-media-get', async (event, id) => {
  assertAiChat(event)
  if (incognito(event) || !isMediaId(id)) return null
  return safely(() => aiChatStore().getMedia(id), null)
})

// Drafts typed just before quitting are kept.
app.on?.('will-quit', () => {
  try { store?.flushSync() } catch {}
})
