import path from 'path'
import { pathToFileURL } from 'url'

// The file:// address of a download in the history, by its id, or null.
//
// The Downloads page used to build the address itself, by putting file://
// before the saved path. A name with # in it lost everything after the #, a
// stray % stopped the file from opening, and a%20b.txt opened a b.txt. Node
// writes the address, with each of those characters escaped.
//
// The page sends only the id, so it can open what it downloaded and nothing
// else: the path comes from the history the main process keeps.
export function downloadFileUrl (downloads, id, { windows = process.platform === 'win32' } = {}) {
  if (typeof id !== 'string' || !id || !Array.isArray(downloads)) return null
  const item = downloads.find((download) => download && download.id === id)
  const savePath = item?.savePath
  if (typeof savePath !== 'string') return null
  const absolute = windows ? path.win32.isAbsolute(savePath) : path.posix.isAbsolute(savePath)
  if (!absolute) return null
  return pathToFileURL(savePath, { windows }).href
}
