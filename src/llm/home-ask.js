import { ipcMain } from 'electron'
import settingsManager from '../settings-manager.js'
import { isPeerskyAppPage, isPeerskyPage } from '../backup/ipc-caller.js'

// The home page's Local AI bar, as on the phone: a question typed there opens
// AI Chat in the same tab, which asks it with web search on. The question
// waits here for that tab's AI Chat and no other page, for a short while,
// and is taken once. Nothing is kept on disk.

// As much as the phone's bar takes (AI_MAX_PROMPT_CHARS).
export const HOME_ASK_MAX_CHARS = 32000
// From Enter on the home page to AI Chat asking for it.
export const HOME_ASK_WAIT_MS = 30 * 1000

// Shown with AI on and the bar on in Settings > Appearance.
export function homeAskOn (all = settingsManager.settings) {
  return all?.llm?.enabled === true && all.showAiBar !== false
}

function topFrame (event, check) {
  return !event?.senderFrame?.parent && check(event?.senderFrame?.url)
}

/**
 * The two ends: ask, from peersky://home, and take, from AI Chat in the
 * same tab. Both answer only the top frame of those pages.
 */
export function createHomeAsk ({ settings = () => settingsManager.settings, now = Date.now } = {}) {
  const waiting = new Map()

  function ask (event, text) {
    if (!topFrame(event, (url) => isPeerskyPage(url, 'home'))) throw new Error('Forbidden')
    if (!homeAskOn(settings())) return false
    const question = typeof text === 'string' ? text.trim().slice(0, HOME_ASK_MAX_CHARS) : ''
    if (!question) return false
    // Ones never taken, as from a tab closed first, go with the next ask.
    const at = now()
    for (const [tab, entry] of waiting) if (at - entry.at > HOME_ASK_WAIT_MS) waiting.delete(tab)
    waiting.set(event.sender.id, { question, at })
    return true
  }

  function take (event) {
    if (!topFrame(event, (url) => isPeerskyAppPage(url, 'p2p', 'ai-chat'))) throw new Error('Forbidden')
    const entry = waiting.get(event.sender.id)
    waiting.delete(event.sender.id)
    if (!entry || now() - entry.at > HOME_ASK_WAIT_MS || settings()?.llm?.enabled !== true) return null
    return entry.question
  }

  return { ask, take }
}

export function setupHomeAskIpc () {
  const { ask, take } = createHomeAsk()
  ipcMain.handle('home-ask-ai', ask)
  ipcMain.handle('ai-chat-home-question', take)
}
