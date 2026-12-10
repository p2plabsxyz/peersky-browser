// The Peer Stat Display's page on a monitor (stat-display.html) hears its
// screens from PeerSky (src/stat-display/index.js) and says when to go to
// the next screen or close. Nothing else.
const { contextBridge, ipcRenderer } = require('electron')

const listen = (channel) => (fn) => {
  ipcRenderer.on(channel, (_event, value) => fn(value))
}

contextBridge.exposeInMainWorld('peerStat', {
  onFrame: listen('stat-display:frame'),
  onCover: listen('stat-display:cover'),
  next: () => ipcRenderer.send('stat-display:event', 'next'),
  close: () => ipcRenderer.send('stat-display:event', 'close')
})
