// The check in front of every window.llm call that reaches the main process.
// It runs here and not in the preload, and judges the frame that sent the
// call, so a page cannot talk its way past it.
import {
  getPermissionsForOrigin,
  isAddedAppOrigin,
  llmAccessFor,
  permissionOriginFromUrl,
  requestSitePermission
} from '../permissions.js'
import { getIncognitoSession } from '../session.js'

// The address of the tab's own page, above the frame that called, or '' when
// that frame is gone.
function tabPageOf (frame) {
  try {
    return frame.top?.url || ''
  } catch {
    return ''
  }
}

/**
 * Whether the page behind an IPC event may use AI. PeerSky's own pages may.
 * Any other page that has the bridge asks once per site, over its tab
 * (permissions.js), and the answer shows in the site panel by the address
 * bar. An app added under peersky://myapps is a site of its own here. With
 * `ask: false` nothing pops up and only a Block refuses, so isSupported()
 * can tell a page AI is there before it has asked.
 */
export async function mayUseLLM (event, { ask = true } = {}) {
  const frame = event?.senderFrame
  const url = frame?.url || ''
  const access = llmAccessFor(url)
  if (access === 'own') return true
  if (access !== 'ask') return false
  const origin = permissionOriginFromUrl(url)
  if (!origin) return false
  // The added apps share one web origin, so the frame alone does not say
  // whose tab this is. An added app uses its own answer as the tab's page, or
  // in a frame under its own page: framed by another app or site, it does not
  // bring its answer along.
  if (isAddedAppOrigin(origin) && permissionOriginFromUrl(tabPageOf(frame)) !== origin) return false
  const incognito = !!event.sender && event.sender.session === getIncognitoSession()
  if (!ask) return getPermissionsForOrigin(origin, { incognito }).llm !== 'block'
  return requestSitePermission(event.sender, origin, 'llm', { incognito })
}
