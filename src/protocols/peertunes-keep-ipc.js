import { ipcMain } from 'electron'
import { isPeerskyAppPage } from '../backup/ipc-caller.js'
import { keptFolders, openDriveToKeep } from './hyper-handler.js'
import { createPeerTunesKeeper } from './peertunes-keep.js'

// Only PeerTunes asks. The preload hands these to the P2P app pages' host,
// which they share, so the folder is checked here as well.
function assertPeerTunes (event) {
  if (!isPeerskyAppPage(event?.senderFrame?.url, 'p2p', 'peertunes')) throw new Error('Forbidden')
}

export function setupPeerTunesKeepIpc ({ keeper = createPeerTunesKeeper({ openDrive: openDriveToKeep }), folders = keptFolders } = {}) {
  // A hyper:// folder PeerTunes adds, or Keep On This Device on a playlist
  // from a drive: the folder is kept here and listed in Settings.
  ipcMain.handle('peertunes-keep-folder', (event, url) => {
    assertPeerTunes(event)
    return folders.keep(url)
  })

  // Which of its folders are kept here, and which were removed in Settings.
  ipcMain.handle('peertunes-kept-folders', (event, urls) => {
    assertPeerTunes(event)
    return folders.state(urls)
  })

  // Which of a kept playlist's songs are here, the rest fetched.
  ipcMain.handle('peertunes-keep-songs', (event, urls) => {
    assertPeerTunes(event)
    return keeper.keepSongs(urls)
  })
}
