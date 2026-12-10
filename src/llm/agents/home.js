import { app } from 'electron'
import path from 'path'
import { STORE_DIR } from '../chat-store.js'
import { AGENTS_DIR, createAgentStore } from './store.js'

// The one store of AI Chat's agents (store.js), next to AI Chat's chats:
// <userData>/ai-chat/agents. Kept apart from the IPC that serves it, so
// Clear memory and Reset P2P Data reach it without loading the rest.

let store = null

export function agentStore () {
  if (!store) store = createAgentStore(path.join(app.getPath('userData'), STORE_DIR, AGENTS_DIR))
  return store
}

/** For Reset P2P Data, which removes the folder: nothing read before stays. */
export function resetAgentStore () {
  store?.reset()
}
