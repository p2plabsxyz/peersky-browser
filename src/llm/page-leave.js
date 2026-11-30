// What AI Chat and the other AI pages hold open in the main process (an
// answer, a picture, a listening session) ends with the page: when it
// closes, reloads or goes to another page. A link to a place in the same
// page keeps it.

/**
 * Calls fn once when the page in `owner` (a webContents) leaves. Returns a
 * function that stops watching, for when what it holds ends first.
 */
export function onPageLeave (owner, fn) {
  if (!owner || typeof owner.once !== 'function') return () => {}
  const off = () => {
    owner.removeListener?.('destroyed', leave)
    owner.removeListener?.('did-start-navigation', onnavigate)
  }
  const leave = () => {
    off()
    fn()
  }
  // Electron passes one details object, or (event, url, isInPlace,
  // isMainFrame) in older versions.
  const onnavigate = (details, url, isInPlace, isMainFrame) => {
    const d = details && typeof details === 'object' && 'isMainFrame' in details ? details : { isMainFrame, isSameDocument: isInPlace }
    if (d.isMainFrame && !d.isSameDocument) leave()
  }
  owner.once('destroyed', leave)
  owner.on?.('did-start-navigation', onnavigate)
  return off
}
