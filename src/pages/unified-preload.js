/**
 * Unified Preload Script - Context-Aware API Exposure with Enhanced Security
 *
 * Detects page context and exposes appropriate APIs based on security levels:
 * - Settings pages: Full electronAPI access (getAll, set, reset, clearBrowserCache, resetP2PData, uploadWallpaper)
 * - Home pages: Limited access (showClock, wallpaper only)
 * - Internal pages: Minimal access (theme only)
 * - External pages: No settings access
 *
 * Security Model: Principle of least privilege with granular access control.
 */

const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron')

// Context detection using window.location for immediate synchronous access
const url = window.location.href

// Scheme and host only: a page picks its own query string and fragment, so a
// substring of the href proves nothing about which page it is.
function parseLocation (href) {
  try {
    const { protocol, hostname, pathname } = new URL(href)
    return { protocol, hostname, pathname }
  } catch (_) {
    return { protocol: '', hostname: '', pathname: '' }
  }
}

const { protocol: pageProtocol, hostname: pageHost, pathname: pagePath } = parseLocation(url)

const isPeerskyPage = (name) => pageProtocol === 'peersky:' && pageHost === name

const isSettings = isPeerskyPage('settings')
const isExtensions = isPeerskyPage('extensions')
const isSiteSettings = isPeerskyPage('site-settings')
const isHome = isPeerskyPage('home')
const isOnboarding = isPeerskyPage('onboarding')
const isBookmarks = isPeerskyPage('bookmarks')
const isDownloads = isPeerskyPage('downloads')
const isBackup = isPeerskyPage('backup')
const isTabsPage = isPeerskyPage('tabs')
const isP2PPage = isPeerskyPage('p2p')
const isUserP2PApp = isPeerskyPage('myapps')
const isVersionPage = isPeerskyPage('version')
const isTrustedExternalHost = pageProtocol === 'https:' && pageHost === 'agregore.mauve.moe'
// A local file is whatever someone downloaded or saved, so it is an outside
// page: it gets the AI after asking, like a P2P page, and nothing else.
const isLocalFile = pageProtocol === 'file:'
const isInternal = (pageProtocol === 'peersky:' && !isUserP2PApp) || isTrustedExternalHost
const isExternal = !isInternal

const isP2P = ['hyper:', 'ipfs:', 'ipns:', 'hs:'].includes(pageProtocol)

const isBitTorrent = ['bt:', 'bittorrent:', 'magnet:', 'webtorrent:'].includes(pageProtocol)
// The torrent pages and the manager get the torrent controls. A file a torrent
// holds, served at bt://<infohash>/<path>, runs sandboxed without them.
const isTorrentFile = ['bt:', 'bittorrent:'].includes(pageProtocol) && pagePath !== '' && pagePath !== '/'
const isTorrentUi = (isBitTorrent && !isTorrentFile) || isPeerskyPage('bt-manager')

// The Hyperdrive app's Files, Photos and Videos views, which allow no inline
// scripts: the window.llm script below would only be refused there.
function pathOf (href) {
  try {
    return new URL(href).pathname
  } catch (_) {
    return ''
  }
}
const isHyperdriveViews = pageProtocol === 'peersky:' && pageHost === 'p2p' &&
  /^\/hyperdrive\/(files|photos|videos|viewer)(\/|$)/.test(pathOf(url))
const isAiChatApp = pageProtocol === 'peersky:' && pageHost === 'p2p' && /^\/ai-chat(\/|$)/.test(pagePath)
// The pages that keep and read what AI remembers (src/llm/memory.js).
const isMemoryPage = isSettings || (pageProtocol === 'peersky:' && pageHost === 'p2p' && /^\/(ai-chat|p2pmd|peerpad)(\/|$)/.test(pagePath))

// PeerSky's own P2P apps hear when their tab goes behind another one and comes
// back (the tab bar's tellTabShown): a tab's page reads its window's
// visibility, "visible" behind another tab too. The page is marked
// data-peersky-tab="hidden" or "shown", with a peersky-tab-visibility event,
// which PeerChat reads as a chat not on screen.
if (isP2PPage) {
  ipcRenderer.on('peersky-tab-shown', (_event, shown) => {
    const value = shown === false ? 'hidden' : 'shown'
    const mark = () => {
      const root = document.documentElement
      if (!root) return false
      if (root.dataset.peerskyTab !== value) {
        root.dataset.peerskyTab = value
        document.dispatchEvent(new Event('peersky-tab-visibility'))
      }
      return true
    }
    if (!mark()) window.addEventListener('DOMContentLoaded', mark, { once: true })
  })
}

// AI Chat taken up again: its answers are seen, and the home page's bar stops
// counting them. A tab switch focuses the page, and the main process checks
// that its tab is the one in front.
if (isAiChatApp) {
  const seen = () => {
    if (document.visibilityState === 'visible' && document.documentElement?.dataset.peerskyTab !== 'hidden') {
      ipcRenderer.send('ai-chat-seen')
    }
  }
  window.addEventListener('focus', seen)
  window.addEventListener('pointerdown', seen, { capture: true, passive: true })
  document.addEventListener('visibilitychange', seen)
  document.addEventListener('peersky-tab-visibility', seen)
  window.addEventListener('DOMContentLoaded', seen, { once: true })
}

// Whether AI is on in Settings, for PeerSky's own pages: <html
// data-peersky-ai="on"> or "off", set before the page draws, with a
// peersky-ai-change event on the document when the switch moves. While it is
// off, P2PMD and PeerPad hide Local AI, AI Chat shows only a note, and
// the home page and the P2P apps page leave AI Chat out. Apps under
// peersky://myapps came from somewhere else and are not told.
if (pageProtocol === 'peersky:' && !isUserP2PApp) {
  let aiOn = true
  try { aiOn = ipcRenderer.sendSync('ai-enabled-sync') !== false } catch (_) {}
  const markAi = (tell) => {
    const root = document.documentElement
    if (!root) return false
    const value = aiOn ? 'on' : 'off'
    if (root.dataset.peerskyAi !== value) {
      root.dataset.peerskyAi = value
      if (tell) document.dispatchEvent(new Event('peersky-ai-change'))
    }
    return true
  }
  if (!markAi(false)) {
    const watch = new MutationObserver(() => { if (markAi(false)) watch.disconnect() })
    watch.observe(document, { childList: true })
  }
  ipcRenderer.on('ai-enabled-changed', (_event, on) => {
    aiOn = on === true
    if (!markAi(true)) window.addEventListener('DOMContentLoaded', () => markAi(true), { once: true })
  })
}

console.log('Unified-preload: URL detection', { url, isInternal, isExternal })

// A trackpad pinch on a Mac comes to the page as Ctrl with the wheel, and
// Electron's own pinch zoom does nothing for a page in a tab, so it is handed
// to PeerSky, which zooms the tab (trackpad-zoom.js). A page that uses the
// pinch itself, as a map does, cancels the event and keeps it. Elsewhere
// Chromium turns Ctrl with the wheel into zoom itself.
if (process.platform === 'darwin') {
  window.addEventListener('wheel', (event) => {
    if (!event.isTrusted || !event.ctrlKey || !event.deltaY) return
    // Looked at once every listener has had it, so the page's own can still
    // cancel it wherever it listens.
    setTimeout(() => {
      if (event.defaultPrevented) return
      // In CSS pixels, which grow as the page is zoomed: back to the
      // fingers' own movement, so a pinch zooms as much at any size.
      ipcRenderer.send('peersky-pinch-zoom', event.deltaY * webFrame.getZoomFactor())
    }, 0)
  }, { passive: true })
}

// The back and forward buttons on a mouse step through the tab's history, as
// in Chrome, unless the page used the press itself. Electron gives them to the
// window as app commands on Windows and Linux (window-manager.js), where this
// would go twice; on a Mac only the page sees them, and nothing went back.
if (process.platform === 'darwin') {
  window.addEventListener('mouseup', (event) => {
    if (!event.isTrusted || (event.button !== 3 && event.button !== 4)) return
    // Looked at once every listener has had it, as for the pinch above.
    setTimeout(() => {
      if (event.defaultPrevented) return
      ipcRenderer.send('peersky-mouse-history', event.button === 3 ? 'back' : 'forward')
    }, 0)
  })
}

// Escape with nothing else held stops the page while it loads, unless the page
// used the key itself, as one closing its own dialog does (main.js).
window.addEventListener('keydown', (event) => {
  if (!event.isTrusted || event.key !== 'Escape' || event.isComposing) return
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
  // Looked at once every listener has had it, as for the mouse buttons above.
  setTimeout(() => {
    if (event.defaultPrevented) return
    ipcRenderer.send('peersky-stop-loading')
  }, 0)
})

// A page's alert(), confirm() and prompt() come up over its tab, naming its
// origin, and the page waits for the answer, as in Chrome (src/page-dialogs.js).
// Electron showed nothing for prompt() and answered null. A page that is not
// a tab's is answered native, and keeps Electron's own.
try {
  contextBridge.executeInMainWorld({
    func: (ask) => {
      const native = { alert: window.alert, confirm: window.confirm, prompt: window.prompt }
      const later = window.setTimeout.bind(window)
      const now = Date.now
      const { error, warn } = console
      // As in Chrome, none while the page is going away.
      let leaving = null
      for (const type of ['beforeunload', 'pagehide']) {
        window.addEventListener(type, () => {
          leaving = type
          later(() => { leaving = null }, 0)
        }, true)
      }
      // Once the person stopped this page's dialogs, and for a moment after a
      // tab not on screen was answered at once, the page has its answer
      // without asking, so a loop cannot keep the browser busy.
      let stopped = false
      let quietUntil = 0
      // Cut to what a dialog shows (MESSAGE_LIMIT and VALUE_LIMIT in
      // src/page-dialogs.js) before it is sent, so a page cannot push a huge
      // string through to the browser.
      const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…` : text)
      const call = (kind, message, value) => {
        if (leaving) {
          error(`Blocked ${kind}('${message}') during ${leaving}.`)
          return { ok: false }
        }
        if (stopped || now() < quietUntil) return { ok: false }
        const answer = ask(kind, clip(message, 3000), value === undefined ? undefined : clip(value, 2000)) || { ok: false }
        if (answer.stopped) stopped = true
        if (answer.background || answer.later) quietUntil = now() + 500
        if (answer.background) warn(`A window.${kind}() dialog was not shown because this page is not in the tab on screen.`)
        return answer
      }
      const dialogs = {
        alert (...args) {
          if (call('alert', args.length ? `${args[0]}` : '').native) native.alert.apply(window, args)
        },
        confirm (message = '') {
          const shown = `${message}`
          const answer = call('confirm', shown)
          return answer.native ? native.confirm.call(window, shown) : answer.ok === true
        },
        prompt (message = '', value = '') {
          const shown = `${message}`
          const initial = `${value}`
          const answer = call('prompt', shown, initial)
          if (answer.native) return native.prompt.call(window, shown, initial)
          return answer.ok === true ? `${answer.value ?? ''}` : null
        }
      }
      for (const name of Object.keys(dialogs)) {
        Object.defineProperty(window, name, { value: dialogs[name], writable: true, enumerable: true, configurable: true })
      }
    },
    args: [(kind, message, value) => {
      try {
        return ipcRenderer.sendSync('page-dialog', { type: kind, message, value })
      } catch {
        return { native: true }
      }
    }]
  })
} catch (error) {
  console.warn('Unified-preload: page dialogs stay Electron\'s own:', error)
}

// A site looks at what it would get before it asks, with
// navigator.permissions.query() and Notification.permission. Electron reads
// both from the permission check (src/permissions.js), which can only say yes
// or no, so a site nobody had answered yet read "denied", and a site that
// checks first never asked. Where Chromium says denied, the page reads the
// answer PeerSky has saved for the site: "prompt" ("default" for
// Notification.permission) when there is none, "granted" once allowed, which a
// status the page held from before the answer did not show, and "denied" once
// blocked. A page that could not have the permission anyway keeps "denied": one
// that is not secure, or one whose Permissions-Policy turns the feature off.
try {
  contextBridge.executeInMainWorld({
    func: (savedAnswer) => {
      // The policy feature each one is under. Notifications have none. A status
      // for the camera or microphone names itself video_capture or audio_capture.
      const ASKED_FOR = {
        geolocation: 'geolocation',
        notifications: null,
        midi: 'midi',
        camera: 'camera',
        microphone: 'microphone',
        video_capture: 'camera',
        audio_capture: 'microphone'
      }
      const answerFor = (name) => {
        if (!globalThis.isSecureContext || !Object.hasOwn(ASKED_FOR, name)) return null
        const feature = ASKED_FOR[name]
        const policy = globalThis.document?.featurePolicy
        if (feature && policy?.allowsFeature && !policy.allowsFeature(feature)) return null
        return savedAnswer(name)
      }
      // A Proxy over the browser's own getter keeps its name and length.
      const wrapGetter = (target, key, read) => {
        const descriptor = target && Object.getOwnPropertyDescriptor(target, key)
        if (!descriptor?.get || !descriptor.configurable) return
        const get = new Proxy(descriptor.get, {
          apply: (getter, self, args) => read(Reflect.apply(getter, self, args), self)
        })
        Object.defineProperty(target, key, { ...descriptor, get })
      }
      const status = typeof PermissionStatus === 'function' ? PermissionStatus.prototype : null
      const nameOf = status && Object.getOwnPropertyDescriptor(status, 'name')?.get
      wrapGetter(status, 'state', (state, self) => {
        if (state !== 'denied' || !nameOf) return state
        const answer = answerFor(Reflect.apply(nameOf, self, []))
        return answer === 'ask' ? 'prompt' : answer === 'allow' ? 'granted' : state
      })
      wrapGetter(typeof Notification === 'function' ? Notification : null, 'permission', (state) => {
        if (state !== 'denied') return state
        const answer = answerFor('notifications')
        return answer === 'ask' ? 'default' : answer === 'allow' ? 'granted' : state
      })
    },
    args: [(name) => {
      try {
        return ipcRenderer.sendSync('page-permission-answer', name)
      } catch {
        return null
      }
    }]
  })
} catch (error) {
  console.warn('Unified-preload: permission states stay Electron\'s own:', error)
}

if (isTorrentUi) {
  contextBridge.exposeInMainWorld('peerskyBT', {
    apiToken: () => ipcRenderer.invoke('bt-api-token')
  })
}

// Expose LLM API for internal pages, P2P apps, local files and trusted
// domains. Whether a call goes through is decided in the main process
// (src/llm/access.js): PeerSky's own pages freely, every other page after
// asking. Keep these lists in step with llmAccessFor in src/permissions.js.
if (isInternal || isP2P || isUserP2PApp || isLocalFile) {
  console.log('Unified-preload: Exposing LLM API for page:', url)
  // Iterator management for streaming
  const iteratorMaps = new Map()
  let iteratorId = 1

  // AI Chat's own answers, which finish while the person may be elsewhere.
  const chatStreams = new Set()

  async function chatStream (args) {
    const { id } = await ipcRenderer.invoke('llm-chat-stream', args)
    const localId = iteratorId++
    iteratorMaps.set(localId, id)
    if (isAiChatApp) chatStreams.add(localId)
    return localId
  }

  async function completeStream (prompt, args = {}) {
    const { id } = await ipcRenderer.invoke('llm-complete-stream', { prompt, ...args })
    const localId = iteratorId++
    iteratorMaps.set(localId, id)
    return localId
  }

  // AI Chat's web search: the main process refuses it for every other page.
  // Its answers count on the home page's bar like the others.
  async function searchStream (args) {
    const { id } = await ipcRenderer.invoke('llm-search-stream', args)
    const localId = iteratorId++
    iteratorMaps.set(localId, id)
    if (isAiChatApp) chatStreams.add(localId)
    return localId
  }

  // AI Chat's picture made on another of the person's devices, read like a
  // chat stream. The main process refuses it for every other page.
  async function meshImage (args) {
    const { id } = await ipcRenderer.invoke('llm-mesh-image', args && typeof args.prompt === 'string' ? { prompt: args.prompt.slice(0, 2000), ...(typeof args.model === 'string' && { model: args.model.slice(0, 64) }) } : {})
    const localId = iteratorId++
    iteratorMaps.set(localId, id)
    return localId
  }

  async function iteratorNext (localId) {
    const id = iteratorMaps.get(localId)
    if (!id) throw new Error('Unknown iterator ID')
    const result = await ipcRenderer.invoke('llm-iterate-next', { id })
    // Stopped, which PeerSky says without an error in its log: the page
    // hears it as it always did.
    if (result?.stopped) {
      chatStreams.delete(localId)
      throw new Error('Stopped')
    }
    // An answer AI Chat finished while it was out of view is counted on its
    // icon in the home page's bar. The main process tells whether it was.
    if (result?.done && chatStreams.delete(localId)) {
      ipcRenderer.send('ai-chat-reply-finished')
    }
    return result
  }

  async function iteratorReturn (localId) {
    const id = iteratorMaps.get(localId)
    if (!id) throw new Error('Unknown iterator ID')
    iteratorMaps.delete(localId)
    // Stopped before it was done: nothing to count.
    chatStreams.delete(localId)
    return ipcRenderer.invoke('llm-iterate-return', { id })
  }

  // Expose LLM API using contextBridge with simpler structure
  // We need to inject a script to create the complex object structure
  contextBridge.exposeInMainWorld('_llmBridge', {
    isSupported: () => ipcRenderer.invoke('llm-supported'),
    modelInfo: (args) => ipcRenderer.invoke('llm-model-info', args && typeof args.model === 'string' ? { model: args.model } : undefined),
    models: () => ipcRenderer.invoke('llm-models'),
    searchStream,
    chat: (args) => ipcRenderer.invoke('llm-chat', args),
    complete: (args) => ipcRenderer.invoke('llm-complete', args),
    chatStream,
    completeStream,
    iteratorNext,
    iteratorReturn,
    // AI Chat's own: whether a message asks for a picture or audio, its
    // sources' site icons, a map for a place, the links in a question read
    // here, pictures made here
    // (src/llm/image) and voice (src/llm/voice). No other page has these,
    // and the main process checks the caller for each.
    ...(isAiChatApp && {
      // The question typed in the home page's Local AI bar before this tab
      // came here, once, or null (src/llm/home-ask.js).
      homeQuestion: () => ipcRenderer.invoke('ai-chat-home-question'),
      intent: (text) => ipcRenderer.invoke('llm-intent', typeof text === 'string' ? text.slice(0, 4000) : ''),
      webIcons: (hosts) => ipcRenderer.invoke('llm-web-icons', Array.isArray(hosts) ? hosts.filter((h) => typeof h === 'string').slice(0, 12) : []),
      webMap: (question, options) => ipcRenderer.invoke('llm-web-map', typeof question === 'string' ? question.slice(0, 400) : '', { reply: options?.reply === true }),
      // The links in a question, read on this computer: each page's text, a
      // PDF's bytes, or why it could not be read.
      readLinks: (text) => ipcRenderer.invoke('llm-read-links', typeof text === 'string' ? text.slice(0, 8000) : ''),
      imageStatus: () => ipcRenderer.invoke('ai-image-status'),
      makeImage: (args) => ipcRenderer.invoke('ai-image-generate', args),
      stopImage: (job) => ipcRenderer.invoke('ai-image-cancel', job),
      onImageProgress: (callback) => createEventListener('ai-image-progress', callback),
      meshImage,
      // A site from an answer, served on this computer in a window of its
      // own (src/llm/site-server.js), which checks it again.
      openSite: (site) => ipcRenderer.invoke('ai-chat-site-open', site && typeof site === 'object' ? { entry: site.entry, files: Array.isArray(site.files) ? site.files.slice(0, 20).map((f) => ({ path: f?.path, text: f?.text })) : [] } : null),
      voice: {
        status: () => ipcRenderer.invoke('voice-status'),
        voices: () => ipcRenderer.invoke('voice-voices'),
        transcribe: (args) => ipcRenderer.invoke('voice-transcribe', args),
        speak: (args) => ipcRenderer.invoke('voice-speak', args),
        speakNext: (id) => ipcRenderer.invoke('voice-speak-next', { id }),
        speakStop: (id) => ipcRenderer.invoke('voice-speak-stop', { id }),
        render: (args) => ipcRenderer.invoke('voice-render', args),
        listenStart: (options) => ipcRenderer.invoke('voice-listen-start', options),
        listenFeed: (id, pcm) => ipcRenderer.invoke('voice-listen-feed', { id, pcm }),
        listenStop: (id) => ipcRenderer.invoke('voice-listen-stop', { id }),
        // Voice mode gets what it needs right there: a pack from PeerSky's
        // own list by its id (the main process checks it), its progress,
        // and Cancel. Removing packs stays in Settings.
        download: (pack) => ipcRenderer.invoke('voice-download', typeof pack === 'string' ? pack.slice(0, 64) : ''),
        cancelDownload: (pack) => ipcRenderer.invoke('voice-download-cancel', typeof pack === 'string' ? pack.slice(0, 64) : ''),
        onDownload: (callback) => createEventListener('voice-download-progress', callback)
      }
    })
  })

  // LLM Memory: the pages of PeerSky's own that use it, AI Chat, P2PMD,
  // PeerPad and Settings. No other page reads the whole history: not a
  // website, a P2P page or an app added under peersky://myapps, nor one of
  // PeerSky's own that shows what strangers wrote, such as PeerChat.
  if (isMemoryPage) {
    contextBridge.exposeInMainWorld('llmMemory', {
      add: (entry) => ipcRenderer.invoke('llm-memory-add', entry),
      list: (opts) => ipcRenderer.invoke('llm-memory-list', opts || {}),
      listSessions: (opts) => ipcRenderer.invoke('llm-memory-list-sessions', opts || {}),
      clear: (opts) => ipcRenderer.invoke('llm-memory-clear', opts || {}),
      // When memory was last cleared, for all apps or this one: P2PMD and
      // PeerPad drop what Local AI kept in their own storage before then.
      clearedAt: (appId) => ipcRenderer.invoke('llm-memory-cleared-at', { appId: typeof appId === 'string' ? appId.slice(0, 64) : '' }),
      isEnabled: () => ipcRenderer.invoke('llm-memory-enabled'),
      // What the person's other devices remember about a question, from
      // those that share their memory with this computer.
      fromDevices: (opts) => ipcRenderer.invoke('llm-memory-devices', { question: typeof opts?.question === 'string' ? opts.question.slice(0, 4000) : '' }),
      // Whether fromDevices asks them now, for AI Chat to say so meanwhile.
      devicesOn: () => ipcRenderer.invoke('llm-memory-devices-on')
    })
  }

  // AI Chat's chats, drafts, names, pins, pictures and audio, kept by PeerSky
  // and locked with the system's safe storage (src/llm/chat-store.js), never
  // in the page's own storage, which is plain files on disk. AI Chat's alone:
  // the main process checks the caller for each call too.
  if (isAiChatApp) {
    const chatId = (id) => typeof id === 'string' ? id.slice(0, 64) : ''
    contextBridge.exposeInMainWorld('aiChatStore', {
      open: () => ipcRenderer.invoke('ai-chat-store-open'),
      chat: (id) => ipcRenderer.invoke('ai-chat-store-chat', chatId(id)),
      save: (id, messages) => ipcRenderer.invoke('ai-chat-store-save', { id: chatId(id), messages: Array.isArray(messages) ? messages : [] }),
      remove: (id) => ipcRenderer.invoke('ai-chat-store-delete', chatId(id)),
      update: (change) => ipcRenderer.invoke('ai-chat-store-update', change && typeof change === 'object' ? change : {}),
      putMedia: (args) => ipcRenderer.invoke('ai-chat-media-put', args && typeof args === 'object' ? args : {}),
      getMedia: (id) => ipcRenderer.invoke('ai-chat-media-get', typeof id === 'string' ? id.slice(0, 40) : ''),
      // Messages a chat no longer has (edited, or replaced by Retry) leave
      // LLM memory too (src/llm/memory.js llm-memory-drop).
      dropFromMemory: (args) => ipcRenderer.invoke('llm-memory-drop', { sessionId: chatId(args?.sessionId), entries: Array.isArray(args?.entries) ? args.entries.slice(0, 400) : [] })
    })
  }

  // AI Chat's agents (src/llm/agents/ipc.js): AI Chat's alone, and the main
  // process checks the caller for each call too. Allow goes out only while
  // the person is clicking or pressing a key, never from a script alone.
  if (isAiChatApp) {
    const id = (value) => typeof value === 'string' ? value.slice(0, 64) : ''
    const pair = (agent, chat) => ({ agent: id(agent), chat: id(chat) })
    contextBridge.exposeInMainWorld('aiAgents', {
      list: () => ipcRenderer.invoke('ai-agents-list'),
      save: (agent, files) => ipcRenderer.invoke('ai-agents-save', { agent: agent && typeof agent === 'object' ? agent : {}, files: Array.isArray(files) ? files : [] }),
      remove: (agent) => ipcRenderer.invoke('ai-agents-delete', id(agent)),
      forget: (agent) => ipcRenderer.invoke('ai-agents-forget', id(agent)),
      chat: (agent, chat) => ipcRenderer.invoke('ai-agents-chat', pair(agent, chat)),
      removeChat: (agent, chat) => ipcRenderer.invoke('ai-agents-chat-delete', pair(agent, chat)),
      renameChat: (agent, chat, title) => ipcRenderer.invoke('ai-agents-chat-rename', { ...pair(agent, chat), title: typeof title === 'string' ? title.slice(0, 200) : '' }),
      // The links a site in the answer at `at` was published to.
      saveSite: (agent, chat, at, site) => ipcRenderer.invoke('ai-agents-chat-site', { ...pair(agent, chat), at: Number.isSafeInteger(at) ? at : -1, site: { links: Array.isArray(site?.links) ? site.links.slice(-6).map((l) => ({ url: l?.url, title: l?.title })) : [] } }),
      // { id, run }: id is read with next and ended with stop.
      run: async (args) => {
        const { id: stream, run } = await ipcRenderer.invoke('ai-agents-run', {
          ...pair(args?.agent, args?.chat),
          ...(args?.resume === true
            ? { resume: true }
            : args?.again && typeof args.again === 'object'
              ? { again: { at: args.again.at, ...(typeof args.again.text === 'string' ? { text: args.again.text.slice(0, 16000) } : {}) } }
              : { text: typeof args?.text === 'string' ? args.text.slice(0, 16000) : '' }),
          ...(args?.voice === true ? { voice: true } : {})
        })
        const localId = iteratorId++
        iteratorMaps.set(localId, stream)
        chatStreams.add(localId)
        return { id: localId, run }
      },
      next: (stream) => iteratorNext(stream),
      stop: (stream) => iteratorReturn(stream),
      answer: (run, ask, allow) => {
        const yes = allow === true && navigator.userActivation?.isActive === true
        return ipcRenderer.invoke('ai-agents-answer', { run, ask: typeof ask === 'string' ? ask.slice(0, 128) : '', allow: yes })
      },
      // The text this page read from a PDF a run handed it, or null.
      pdf: (run, pdf, text) => ipcRenderer.invoke('ai-agents-pdf', { run, id: typeof pdf === 'string' ? pdf.slice(0, 16) : '', text: typeof text === 'string' ? text : null }),
      model: (agent) => ipcRenderer.invoke('ai-agents-model', agent && typeof agent === 'object' ? agent : {}),
      invite: (agent) => ipcRenderer.invoke('ai-agents-invite', id(agent)),
      readInvite: (text) => ipcRenderer.invoke('ai-agents-invite-read', typeof text === 'string' ? text.slice(0, 100000) : ''),
      addInvite: (text) => ipcRenderer.invoke('ai-agents-invite-add', typeof text === 'string' ? text.slice(0, 100000) : ''),
      draft: (chat, agent) => ipcRenderer.invoke('ai-agents-draft', { chat: id(chat), ...(agent ? { agent: id(agent) } : {}) }),
      sources: () => ipcRenderer.invoke('ai-agents-sources'),
      driveList: (drive, path) => ipcRenderer.invoke('ai-agents-drive-list', { drive: typeof drive === 'string' ? drive.slice(0, 64) : '', path: typeof path === 'string' ? path.slice(0, 1024) : '/' })
    })

    // A folder for one of AI Chat's chats (src/llm/folder/ipc.js). Asking
    // for one, and Allow on a change, go out only while the person is
    // clicking or typing.
    const active = () => navigator.userActivation?.isActive === true
    const chat = (value) => typeof value === 'string' ? value.slice(0, 80) : ''
    contextBridge.exposeInMainWorld('aiFolder', {
      get: (sid) => ipcRenderer.invoke('ai-folder-get', { chat: chat(sid) }),
      allow: (sid, path) => ipcRenderer.invoke('ai-folder-allow', { chat: chat(sid), path: typeof path === 'string' ? path.slice(0, 1024) : '', gesture: active() }),
      pick: (sid) => ipcRenderer.invoke('ai-folder-allow', { chat: chat(sid), pick: true, gesture: active() }),
      remove: (sid) => ipcRenderer.invoke('ai-folder-remove', { chat: chat(sid) }),
      // { id, run }: id is read with _llmBridge.iteratorNext and ended with
      // iteratorReturn, as a chat stream is.
      run: async (args) => {
        const { id: stream, run } = await ipcRenderer.invoke('ai-folder-run', {
          chat: chat(args?.chat),
          messages: Array.isArray(args?.messages) ? args.messages : [],
          model: typeof args?.model === 'string' ? args.model.slice(0, 200) : ''
        })
        const localId = iteratorId++
        iteratorMaps.set(localId, stream)
        chatStreams.add(localId)
        return { id: localId, run }
      },
      answer: (run, ask, allow) => ipcRenderer.invoke('ai-folder-answer', { run, ask: typeof ask === 'string' ? ask.slice(0, 128) : '', allow: allow === true && active() })
    })
  }

  const script = document.createElement('script')
  script.textContent = `
    (function() {
      window.llm = {
        isSupported: () => window._llmBridge.isSupported(),
        
        chat: function(args) {
          // Return an object that acts as both a Promise and an async iterator.
          // The answer is asked for once, at the first then, catch or finally,
          // and each returns a promise, as a Promise's do.
          let answer = null;
          const asked = () => answer || (answer = window._llmBridge.chat(args));
          const obj = {
            then(onResolve, onReject) {
              return asked().then(onResolve, onReject);
            },
            catch(onReject) {
              return asked().catch(onReject);
            },
            finally(onFinally) {
              return asked().finally(onFinally);
            },
            async *[Symbol.asyncIterator]() {
              const id = await window._llmBridge.chatStream(args);
              try {
                while (true) {
                  const { done, value } = await window._llmBridge.iteratorNext(id);
                  if (done) break;
                  yield value;
                }
              } finally {
                await window._llmBridge.iteratorReturn(id);
              }
            }
          };
          return obj;
        },
        
        complete: function(prompt, args = {}) {
          // The answer is asked for once, at the first then, catch or finally,
          // and each returns a promise, as a Promise's do.
          let answer = null;
          const asked = () => answer || (answer = window._llmBridge.complete({ prompt, ...args }));
          const obj = {
            then(onResolve, onReject) {
              return asked().then(onResolve, onReject);
            },
            catch(onReject) {
              return asked().catch(onReject);
            },
            finally(onFinally) {
              return asked().finally(onFinally);
            },
            async *[Symbol.asyncIterator]() {
              const id = await window._llmBridge.completeStream(prompt, args);
              try {
                while (true) {
                  const { done, value } = await window._llmBridge.iteratorNext(id);
                  if (done) break;
                  yield value;
                }
              } finally {
                await window._llmBridge.iteratorReturn(id);
              }
            }
          };
          return obj;
        }
      };
      console.log('LLM API created via script injection');
    })();
  `

  // window.llm is there before the page's own scripts run, so an app can
  // check for it as it loads. executeJavaScript adds no script element, so
  // the page's Content-Security-Policy does not refuse it. The Hyperdrive
  // views still get none.
  if (!isHyperdriveViews) {
    webFrame.executeJavaScript(script.textContent).catch((error) => {
      console.warn('Unified-preload: could not add window.llm:', error?.message || error)
    })
  }

  console.log('Unified-preload: LLM API exposed via contextBridge for P2P apps')
} else {
  // Even for external pages, check if they might need LLM API (for testing)
  console.log('Unified-preload: External page, checking if LLM should be exposed:', url)

  // These pages are asked before they use AI. Keep in step with LLM_ASK_HOSTS
  // in src/permissions.js.
  const trustedDomains = ['agregore.mauve.moe', 'localhost']

  let shouldExposeLLM = false
  try {
    const parsed = new URL(url)
    shouldExposeLLM = trustedDomains.includes(parsed.hostname)
  } catch (e) {
    console.warn('Unified-preload: failed to parse URL for trusted LLM exposure check:', e)
    shouldExposeLLM = false
  }

  if (shouldExposeLLM) {
    console.log('Unified-preload: Exposing LLM API for trusted external page:', url)

    // Iterator management for streaming
    const iteratorMaps = new Map()
    let iteratorId = 1

    async function chatStream (args) {
      const { id } = await ipcRenderer.invoke('llm-chat-stream', args)
      const localId = iteratorId++
      iteratorMaps.set(localId, id)
      return localId
    }

    async function completeStream (prompt, args = {}) {
      const { id } = await ipcRenderer.invoke('llm-complete-stream', { prompt, ...args })
      const localId = iteratorId++
      iteratorMaps.set(localId, id)
      return localId
    }

    async function iteratorNext (localId) {
      const id = iteratorMaps.get(localId)
      if (!id) throw new Error('Unknown iterator ID')
      const result = await ipcRenderer.invoke('llm-iterate-next', { id })
      // Stopped, which PeerSky says without an error in its log.
      if (result?.stopped) throw new Error('Stopped')
      return result
    }

    async function iteratorReturn (localId) {
      const id = iteratorMaps.get(localId)
      if (!id) throw new Error('Unknown iterator ID')
      iteratorMaps.delete(localId)
      return ipcRenderer.invoke('llm-iterate-return', { id })
    }

    // Expose LLM API using contextBridge with simpler structure
    contextBridge.exposeInMainWorld('_llmBridge', {
      isSupported: () => ipcRenderer.invoke('llm-supported'),
      chat: (args) => ipcRenderer.invoke('llm-chat', args),
      complete: (args) => ipcRenderer.invoke('llm-complete', args),
      chatStream,
      completeStream,
      iteratorNext,
      iteratorReturn
    })

    const script = document.createElement('script')
    script.textContent = `
      (function() {
        window.llm = {
          isSupported: () => window._llmBridge.isSupported(),
          
          chat: function(args) {
            // Return an object that acts as both a Promise and an async iterator.
            // The answer is asked for once, at the first then, catch or finally,
            // and each returns a promise, as a Promise's do.
            let answer = null;
            const asked = () => answer || (answer = window._llmBridge.chat(args));
            const obj = {
              then(onResolve, onReject) {
                return asked().then(onResolve, onReject);
              },
              catch(onReject) {
                return asked().catch(onReject);
              },
              finally(onFinally) {
                return asked().finally(onFinally);
              },
              async *[Symbol.asyncIterator]() {
                const id = await window._llmBridge.chatStream(args);
                try {
                  while (true) {
                    const { done, value } = await window._llmBridge.iteratorNext(id);
                    if (done) break;
                    yield value;
                  }
                } finally {
                  await window._llmBridge.iteratorReturn(id);
                }
              }
            };
            return obj;
          },
          
          complete: function(prompt, args = {}) {
            // The answer is asked for once, at the first then, catch or finally,
            // and each returns a promise, as a Promise's do.
            let answer = null;
            const asked = () => answer || (answer = window._llmBridge.complete({ prompt, ...args }));
            const obj = {
              then(onResolve, onReject) {
                return asked().then(onResolve, onReject);
              },
              catch(onReject) {
                return asked().catch(onReject);
              },
              finally(onFinally) {
                return asked().finally(onFinally);
              },
              async *[Symbol.asyncIterator]() {
                const id = await window._llmBridge.completeStream(prompt, args);
                try {
                  while (true) {
                    const { done, value } = await window._llmBridge.iteratorNext(id);
                    if (done) break;
                    yield value;
                  }
                } finally {
                  await window._llmBridge.iteratorReturn(id);
                }
              }
            };
            return obj;
          }
        };
        console.log('LLM API created via script injection for trusted external page');
      })();
    `

    // There before the page's own scripts run, as above.
    webFrame.executeJavaScript(script.textContent).catch((error) => {
      console.warn('Unified-preload: could not add window.llm:', error?.message || error)
    })

    console.log('Unified-preload: LLM API exposed for trusted external page')
  }
}

const context = { url, isSettings, isExtensions, isSiteSettings, isHome, isBookmarks, isDownloads, isBackup, isTabsPage, isP2PPage, isInternal, isExternal }

console.log(`Unified-preload: Context detection - URL: ${url}`)
console.log(`Unified-preload: isSettings: ${isSettings}, isExtensions: ${isExtensions}, isSiteSettings: ${isSiteSettings}, isHome: ${isHome}, isBookmarks: ${isBookmarks}, isDownloads: ${isDownloads}, isP2PPage: ${isP2PPage}, isInternal: ${isInternal}, isExternal: ${isExternal}`)

// Factory function to create context-appropriate settings API with access control
function createSettingsAPI (pageContext) {
  const baseAPI = {
    get: (key) => {
      if (!key || typeof key !== 'string') {
        throw new Error('Setting key must be a non-empty string')
      }
      return ipcRenderer.invoke('settings-get', key)
    }
  }

  if (pageContext.isSettings) {
    // Full settings API only for settings pages
    return {
      ...baseAPI,
      getAll: () => ipcRenderer.invoke('settings-get-all'),
      set: (key, value) => {
        if (!key || typeof key !== 'string') {
          throw new Error('Setting key must be a non-empty string')
        }
        return ipcRenderer.invoke('settings-set', key, value)
      },
      reset: () => ipcRenderer.invoke('settings-reset'),
      // NEW: browser-only cache
      clearBrowserCache: () => ipcRenderer.invoke('settings-clear-cache'),
      // P2P reset. The IPFS identity is kept unless asked.
      resetP2P: (opts = {}) => ipcRenderer.invoke('settings-reset-p2p', opts),
      // How much space P2P data takes, for the P2P data section
      getP2PStorage: () => ipcRenderer.invoke('settings-get-p2p-storage'),
      clearP2PCache: () => ipcRenderer.invoke('settings-clear-p2p-cache'),
      deletePrivateUploads: () => ipcRenderer.invoke('settings-delete-private-uploads'),
      deleteUpload: (url) => ipcRenderer.invoke('settings-delete-upload', url),
      getKeptFolders: () => ipcRenderer.invoke('settings-kept-folders'),
      removeKeptFolder: (folder) => ipcRenderer.invoke('settings-remove-kept-folder', folder),
      uploadWallpaper: (fileData) => {
        if (!fileData || !fileData.name || !fileData.content) {
          throw new Error('File data must include name and content')
        }
        return ipcRenderer.invoke('settings-upload-wallpaper', fileData)
      },
      getDefaultWallpapers: () => ipcRenderer.invoke('settings-get-default-wallpapers'),
      getVersion: () => ipcRenderer.invoke('settings-get-version'),
      checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
      getDefaultBrowserStatus: () => ipcRenderer.invoke('get-default-browser-status'),
      setAsDefaultBrowser: () => ipcRenderer.invoke('set-as-default-browser'),
      // The monitors and USB boards the Peer Stat Display can show on.
      statDisplayTargets: () => ipcRenderer.invoke('stat-display-targets'),
      getArchiveData: () => ipcRenderer.invoke('settings-get-archive-data'),
      exportArchive: (jsonContent) => ipcRenderer.invoke('settings-export-archive', jsonContent),
      clearArchive: (cutoff) => ipcRenderer.invoke('settings-clear-archive', cutoff),
      removeArchiveEntries: (list, ids) => ipcRenderer.invoke('settings-remove-archive-entries', { list, ids })
    }
  } else if (pageContext.isExtensions || pageContext.isSiteSettings) {
    // Extensions / site-settings pages get limited settings API - only theme access
    return {
      get: (key) => {
        const allowedKeys = ['theme']
        if (!allowedKeys.includes(key)) {
          throw new Error(`Access denied: This page can only access: ${allowedKeys.join(', ')}`)
        }
        return baseAPI.get(key)
      }
    }
  } else if (pageContext.isHome) {
    // Limited API for home pages - clock, wallpaper, and pinned P2P apps
    return {
      get: (key) => {
        const allowedKeys = ['showClock', 'showAiBar', 'wallpaper', 'clockFormat', 'pinnedP2PApps']
        if (!allowedKeys.includes(key)) {
          throw new Error(`Access denied: Home pages can only access: ${allowedKeys.join(', ')}`)
        }
        return baseAPI.get(key)
      }
    }
  } else if (pageContext.isP2PPage) {
    // P2P pages can read/write pinnedP2PApps setting
    return {
      get: (key) => {
        const allowedKeys = ['theme', 'verticalTabs', 'pinnedP2PApps']
        if (!allowedKeys.includes(key)) {
          throw new Error(`Access denied: P2P pages can only access: ${allowedKeys.join(', ')}`)
        }
        return baseAPI.get(key)
      },
      set: (key, value) => {
        const allowedKeys = ['pinnedP2PApps']
        if (!allowedKeys.includes(key)) {
          throw new Error(`Access denied: P2P pages can only set: ${allowedKeys.join(', ')}`)
        }
        return ipcRenderer.invoke('settings-set', key, value)
      }
    }
  } else if (pageContext.isInternal) {
    // Minimal API for other internal pages - only theme
    return {
      get: (key) => {
        const allowedKeys = ['theme', 'verticalTabs']
        if (!allowedKeys.includes(key)) {
          throw new Error(`Access denied: Internal pages can only access: ${allowedKeys.join(', ')}`)
        }
        return baseAPI.get(key)
      }
    }
  } else {
    // No settings API for external pages
    return null
  }
}

// Create safe event listeners with error handling
function createEventListener (eventName, callback) {
  if (typeof callback !== 'function') {
    throw new Error('Callback must be a function')
  }

  const wrappedCallback = (event, ...args) => {
    try {
      callback(...args) // eslint-disable-line n/no-callback-literal
    } catch (error) {
      console.error(`${eventName} callback error:`, error)
    }
  }

  ipcRenderer.on(eventName, wrappedCallback)
  return () => ipcRenderer.removeListener(eventName, wrappedCallback)
}

// peersky://version reads its System Information from here, and no other page.
if (isVersionPage) {
  contextBridge.exposeInMainWorld('peerskyVersion', {
    systemInfo: () => ipcRenderer.invoke('version-system-info')
  })
}

// Static APIs for different contexts
const cssAPI = {
  readCSS: (type) => ipcRenderer.invoke('peersky-read-css', type)
}

const environmentAPI = {
  version: process.versions.electron,
  platform: process.platform,
  userAgent: navigator.userAgent
}

const bookmarkAPI = {
  getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
  deleteBookmark: (url) => ipcRenderer.invoke('delete-bookmark', { url })
}

const downloadsAPI = {
  getHistory: () => ipcRenderer.invoke('get-downloads'),
  getActive: () => ipcRenderer.invoke('get-active-downloads'),
  remove: (savePath) => ipcRenderer.invoke('remove-download', savePath),
  open: (id) => ipcRenderer.send('open-download', id),
  onProgress: (callback) => {
    const wrappedCallback = (_, data) => callback(data)
    ipcRenderer.on('download-progress', wrappedCallback)
    return () => ipcRenderer.removeListener('download-progress', wrappedCallback)
  },
  pause: (id) => ipcRenderer.send('download-pause', id),
  resume: (id) => ipcRenderer.send('download-resume', id),
  cancel: (id) => ipcRenderer.send('download-cancel', id)
}

// Backup API - Available only to the dedicated backup page
const backupAPI = {
  create: (passphrase, includePrivate = false) => ipcRenderer.invoke('backup-create', { passphrase, includePrivate }),
  validate: () => ipcRenderer.invoke('backup-validate'),
  restore: (zipPath, passphrase) => ipcRenderer.invoke('backup-restore', { zipPath, passphrase }),
  fetchRestore: (address) => ipcRenderer.invoke('backup-fetch-restore', { address }),
  applyRestore: (stageId, passphrase) => ipcRenderer.invoke('backup-apply-restore', { stageId, passphrase }),
  discardRestore: (stageId) => ipcRenderer.invoke('backup-discard-restore', { stageId }),
  getDeviceInfo: () => ipcRenderer.invoke('backup-device-info'),
  listPrivateHyperdrives: () => ipcRenderer.invoke('backup-private-hyperdrives'),
  createIdentityTransfer: (targetPairingPayload, includePrivate = true) => ipcRenderer.invoke('backup-identity-create', { targetPairingPayload, includePrivate }),
  getPairedMobile: () => ipcRenderer.invoke('backup-paired-mobile'),
  forgetPairedMobile: () => ipcRenderer.invoke('backup-forget-mobile'),
  uploadIdentityTransferHyper: (targetPairingPayload, includePrivate = true) => ipcRenderer.invoke('backup-identity-upload-hyper', { targetPairingPayload, includePrivate }),
  stopSending: (address) => ipcRenderer.invoke('backup-identity-stop', { address }),
  sendStatus: (address) => ipcRenderer.invoke('backup-identity-send-status', { address }),
  listDevices: () => ipcRenderer.invoke('backup-linked-devices'),
  forgetDevice: (id) => ipcRenderer.invoke('backup-forget-device', { id }),
  readCode: () => ipcRenderer.invoke('backup-read-code'),
  checkCode: (text) => ipcRenderer.invoke('backup-check-code', { text }),
  relaunch: () => ipcRenderer.invoke('backup-relaunch'),
  onProgress: (callback) => createEventListener('backup-progress', callback)
}

// Extension API - Available only to settings pages for security
const extensionAPI = {
  listExtensions: () => ipcRenderer.invoke('extensions-list'),
  toggleExtension: (id, enabled) => ipcRenderer.invoke('extensions-toggle', id, enabled),
  installExtension: (source) => ipcRenderer.invoke('extensions-install', source),
  openInstallFileDialog: () => ipcRenderer.invoke('extensions-show-open-dialog'),
  installFromBlob: (name, arrayBuffer) => {
    if (!name || typeof name !== 'string' || !arrayBuffer) {
      throw new Error('Invalid upload arguments')
    }
    const lower = name.toLowerCase()
    const allowed = lower.endsWith('.zip') || lower.endsWith('.crx') || lower.endsWith('.crx3')
    if (!allowed) {
      throw new Error('Unsupported file type')
    }
    const size = typeof arrayBuffer === 'object' && arrayBuffer !== null && typeof arrayBuffer.byteLength === 'number'
      ? arrayBuffer.byteLength
      : 0
    const MAX_UPLOAD_BYTES = 60 * 1024 * 1024 // 60MB
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error('Invalid file content')
    }
    if (size > MAX_UPLOAD_BYTES) {
      throw new Error(`File too large (max ${MAX_UPLOAD_BYTES} bytes)`)
    }
    return ipcRenderer.invoke('extensions-install-upload', { name, data: arrayBuffer })
  },
  uninstallExtension: (id) => ipcRenderer.invoke('extensions-uninstall', id),
  unpinExtension: (id) => {
    ipcRenderer.invoke('extensions-unpin', id)
    ipcRenderer.send('refresh-browser-actions')
  },
  // Chrome Web Store APIs
  installFromWebStore: (urlOrId) => ipcRenderer.invoke('extensions-install-webstore', urlOrId),
  updateAll: () => ipcRenderer.invoke('extensions-update-all'),
  // Session 1 implemented APIs
  getExtensionInfo: (id) => ipcRenderer.invoke('extensions-get-info', id),
  getStatus: () => ipcRenderer.invoke('extensions-status'),
  // Icon API
  getIconUrl: (id, size) => ipcRenderer.invoke('extensions-get-icon-url', id, size),
  // Registry cleanup API
  cleanupRegistry: () => ipcRenderer.invoke('extensions-cleanup-registry'),

  // Browser action APIs for extension toolbar integration
  getBrowserActions: () => ipcRenderer.invoke('extensions-list-browser-actions'),
  clickBrowserAction: (actionId) => ipcRenderer.invoke('extensions-click-browser-action', actionId),
  openBrowserActionPopup: (actionId, anchorRect) => ipcRenderer.invoke('extensions-open-browser-action-popup', { actionId, anchorRect }),

  // Webview registration APIs for tab context
  registerWebview: (webContentsId) => ipcRenderer.invoke('extensions-register-webview', webContentsId),
  unregisterWebview: (webContentsId) => ipcRenderer.invoke('extensions-unregister-webview', webContentsId),

  onExtensionChanged: (callback) => createEventListener('extension-changed', callback),
  onExtensionInstalled: (callback) => createEventListener('extension-installed', callback),
  onExtensionUninstalled: (callback) => createEventListener('extension-uninstalled', callback),

  // Browser action event listeners
  onBrowserActionChanged: (callback) => createEventListener('browser-action-changed', callback),
  onExtensionError: (callback) => createEventListener('extension-error', callback)
}

const p2pAppsAPI = {
  list: () => ipcRenderer.invoke('p2p-user-apps-list'),
  uploadIcon: (appId, name, data) => ipcRenderer.invoke('p2p-user-apps-upload-icon', { appId, name, data }),
  importFolder: (name, files) => ipcRenderer.invoke('p2p-user-apps-import-folder', { name, files }),
  selectAndImportFolder: () => ipcRenderer.invoke('p2p-user-apps-select-folder'),
  removeApp: (appId) => ipcRenderer.invoke('p2p-user-apps-remove', appId),
  importFromDrop: (folderPath) => ipcRenderer.invoke('p2p-user-apps-import-drop', folderPath),
  updateSubmodules: () => ipcRenderer.invoke('p2p-apps-update-submodules')
}

// Create context-appropriate APIs
const settingsAPI = createSettingsAPI(context)

// Expose APIs based on context with enhanced granularity
try {
  if (isOnboarding) {
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI,
      importOnboardingData: (data) => ipcRenderer.invoke('onboarding-import-data', data),
      skipOnboarding: () => ipcRenderer.invoke('onboarding-skip'),
      restoreBackup: (backupContent) => ipcRenderer.invoke('onboarding-restore-backup', backupContent),
      restoreZip: (zipPath, passphrase) => ipcRenderer.invoke('onboarding-restore-zip', { zipPath, passphrase }),
      restoreCid: (address, passphrase) => ipcRenderer.invoke('onboarding-restore-cid', { address, passphrase }),
      applyRestore: (stageId) => ipcRenderer.invoke('onboarding-apply-restore', { stageId }),
      discardRestore: (stageId) => ipcRenderer.invoke('onboarding-discard-restore', { stageId }),
      getPathForFile: (file) => webUtils.getPathForFile(file),
      openExternalLink: (url) => ipcRenderer.invoke('open-external-link', url),
      getDeviceInfo: () => ipcRenderer.invoke('backup-device-info'),
      readCode: () => ipcRenderer.invoke('backup-read-code'),
      checkCode: (text) => ipcRenderer.invoke('backup-check-code', { text }),
      onProgress: (callback) => createEventListener('backup-progress', callback)
    })
    console.log('Unified-preload: Onboarding electronAPI exposed')
  } else if (isBackup) {
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI,
      onThemeChanged: (callback) => createEventListener('theme-changed', callback),
      readCSS: cssAPI.readCSS,
      backup: backupAPI
    })
    console.log('Unified-preload: Backup electronAPI exposed')
  } else if (isSettings) {
    // Settings pages get full electronAPI access (exactly what settings.js expects)
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI,
      getTabs: () => ipcRenderer.invoke('get-tabs'),
      closeTab: (id) => ipcRenderer.invoke('close-tab', id),
      activateTab: (id) => ipcRenderer.invoke('activate-tab', id),
      groupAction: (action, groupId) => ipcRenderer.invoke('group-action', { action, groupId }),
      updateGroupProperties: (groupId, properties) => ipcRenderer.send('update-group-properties', groupId, properties),
      onGroupPropertiesUpdated: (callback) => {
        ipcRenderer.on('group-properties-updated', (_, groupId, properties) => {
          callback(groupId, properties)
        })
      },
      onVerticalTabsChanged: (callback) => createEventListener('vertical-tabs-changed', callback),
      hideTabComponents: () => ipcRenderer.send('hide-tab-components'),
      loadTabComponents: () => ipcRenderer.send('load-tab-components'),
      onThemeChanged: (callback) => createEventListener('theme-changed', callback),
      onSearchEngineChanged: (callback) => createEventListener('search-engine-changed', callback),
      onShowClockChanged: (callback) => createEventListener('show-clock-changed', callback),
      onShowAiBarChanged: (callback) => createEventListener('show-ai-bar-changed', callback),
      onStatDisplayChanged: (callback) => createEventListener('stat-display-changed', callback),
      onClockFormatChanged: (callback) => createEventListener('clock-format-changed', callback),
      onWallpaperChanged: (callback) => createEventListener('wallpaper-changed', callback),
      readCSS: cssAPI.readCSS,
      extensions: extensionAPI,
      llm: {
        isSupported: () => ipcRenderer.invoke('llm-supported'),
        chat: (messages, options) => ipcRenderer.invoke('llm-chat', messages, options),
        complete: (prompt, options) => ipcRenderer.invoke('llm-complete', prompt, options),
        updateSettings: (settings) => ipcRenderer.invoke('llm-update-settings', settings),
        testConnection: () => ipcRenderer.invoke('llm-test-connection')
      },
      onLLMDownloadProgress: (callback) => {
        ipcRenderer.on('llm-download-progress', (_, progress) => callback(progress))
      },
      onLLMModelsUpdated: (callback) => {
        ipcRenderer.on('llm-models-updated', (_, data) => callback(data))
      },
      // The built-in engine, its models and the AI mesh (src/llm/mesh.js).
      aiMesh: {
        status: () => ipcRenderer.invoke('ai-mesh-status'),
        create: (name) => ipcRenderer.invoke('ai-mesh-create', name),
        join: (code) => ipcRenderer.invoke('ai-mesh-join', code),
        invite: (id) => ipcRenderer.invoke('ai-mesh-invite', id),
        leave: (id) => ipcRenderer.invoke('ai-mesh-leave', id),
        rename: (id, name) => ipcRenderer.invoke('ai-mesh-rename', id, name),
        rejoin: (id) => ipcRenderer.invoke('ai-mesh-rejoin', id),
        forget: (id) => ipcRenderer.invoke('ai-mesh-forget', id),
        mark: (id, mark) => ipcRenderer.invoke('ai-mesh-mark', id, mark),
        forgetDevice: (id) => ipcRenderer.invoke('ai-mesh-forget-device', id),
        readCode: () => ipcRenderer.invoke('ai-mesh-read-code'),
        searchModels: (query) => ipcRenderer.invoke('ai-mesh-models-search', query),
        modelFiles: (repo) => ipcRenderer.invoke('ai-mesh-models-files', repo),
        recommended: () => ipcRenderer.invoke('ai-mesh-models-recommended'),
        download: (spec) => ipcRenderer.invoke('ai-mesh-models-download', spec),
        cancel: (spec) => ipcRenderer.invoke('ai-mesh-models-cancel', spec),
        remove: (id) => ipcRenderer.invoke('ai-mesh-models-remove', id),
        unfinished: () => ipcRenderer.invoke('ai-mesh-models-unfinished'),
        discard: (id) => ipcRenderer.invoke('ai-mesh-models-discard', id),
        projector: (id) => ipcRenderer.invoke('ai-mesh-models-projector', id),
        addProjector: (id) => ipcRenderer.invoke('ai-mesh-models-add-projector', id),
        importModel: () => ipcRenderer.invoke('ai-mesh-models-import'),
        plan: (spec) => ipcRenderer.invoke('ai-mesh-plan', spec),
        onUpdate: (callback) => createEventListener('ai-mesh-update', callback),
        onDownload: (callback) => createEventListener('ai-mesh-download', callback)
      },
      // Picture models (src/llm/image/ipc.js) and voice models
      // (src/llm/voice/ipc.js), made and run on this computer.
      aiImages: {
        status: () => ipcRenderer.invoke('ai-image-status'),
        download: (id) => ipcRenderer.invoke('ai-image-models-download', id),
        cancel: (id) => ipcRenderer.invoke('ai-image-models-cancel', id),
        remove: (id) => ipcRenderer.invoke('ai-image-models-remove', id),
        onDownload: (callback) => createEventListener('ai-image-download', callback)
      },
      voice: {
        status: () => ipcRenderer.invoke('voice-status'),
        voices: () => ipcRenderer.invoke('voice-voices'),
        download: (pack) => ipcRenderer.invoke('voice-download', pack),
        cancel: (pack) => ipcRenderer.invoke('voice-download-cancel', pack),
        remove: (pack) => ipcRenderer.invoke('voice-remove', pack),
        sample: (voice) => ipcRenderer.invoke('voice-sample', { voice }),
        onDownload: (callback) => createEventListener('voice-download-progress', callback)
      },
      onCheckBuiltInEngine: (template) => ipcRenderer.invoke('check-built-in-engine', template),
      on: (channel, listener) => {
        const validChannels = ['reload-ui-after-cache'] // whitelist
        if (validChannels.includes(channel)) {
          const wrapped = (_, ...args) => listener(...args)
          ipcRenderer.on(channel, wrapped)
          return () => ipcRenderer.removeListener(channel, wrapped)
        }
      }
    })

    console.log('Unified-preload: Full Settings electronAPI exposed with extension and LLM APIs')
  } else if (isExtensions) {
    // Extensions pages get full extension API + limited settings API (theme only)
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI, // Limited to theme access only
      onThemeChanged: (callback) => createEventListener('theme-changed', callback),
      readCSS: cssAPI.readCSS,
      extensions: extensionAPI
    })

    console.log('Unified-preload: Extensions electronAPI and full extensionAPI exposed')
  } else if (isSiteSettings) {
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI,
      onThemeChanged: (callback) => createEventListener('theme-changed', callback),
      readCSS: cssAPI.readCSS,
      siteInfo: {
        get: (pageUrl) => ipcRenderer.invoke('site-info-get', pageUrl),
        setPermission: (payload) => ipcRenderer.invoke('site-info-set-permission', payload),
        resetPermissions: (origin) => ipcRenderer.invoke('site-info-reset-permissions', origin),
        clearData: (origin) => ipcRenderer.invoke('site-info-clear-data', origin)
      }
    })
    console.log('Unified-preload: Site settings electronAPI exposed')
  } else if (isHome) {
    // Home pages need browser action APIs for extension toolbar integration

    // Zero-flicker wallpaper injection for home pages
    // Get wallpaper URL synchronously but inject when DOM is ready
    let wallpaperURL = null
    try {
      wallpaperURL = ipcRenderer.sendSync('settings-get-wallpaper-url-sync')
      console.log('Unified-preload: Wallpaper URL retrieved:', wallpaperURL)
    } catch (error) {
      console.warn('Unified-preload: Failed to get wallpaper URL:', error.message)
    }

    let clockFormat = '24h'
    try {
      clockFormat = ipcRenderer.sendSync('settings-get-clock-format-sync')
      console.log('Unified-preload: Clock format retrieved:', clockFormat)
    } catch (error) {
      console.warn('Unified-preload: Failed to get clock format:', error.message)
    }

    // Function to inject wallpaper style
    const injectWallpaper = () => {
      if (wallpaperURL && typeof wallpaperURL === 'string') {
        const wallpaperStyle = document.createElement('style')
        wallpaperStyle.id = 'zero-flicker-wallpaper'
        wallpaperStyle.textContent = `
          body {
            background-image: url("${wallpaperURL.replace(/"/g, '\\"')}");
            background-size: cover;
            background-position: center;
            background-repeat: no-repeat;
            background-attachment: fixed;
          }
        `

        // Inject at the very beginning of head to load before CSS imports
        const head = document.head || document.getElementsByTagName('head')[0]
        if (head) {
          head.insertBefore(wallpaperStyle, head.firstChild)
          console.log('Unified-preload: Zero-flicker wallpaper injected:', wallpaperURL)
        } else {
          console.warn('Unified-preload: No head element found for wallpaper injection')
        }
      } else {
        console.log('Unified-preload: No wallpaper URL available, using CSS fallback')
      }
    }

    // Inject wallpaper immediately if DOM is ready, otherwise wait
    if (document.head || document.readyState !== 'loading') {
      injectWallpaper()
    } else {
      document.addEventListener('DOMContentLoaded', injectWallpaper)
    }

    // Home pages get basic environment + CSS + limited settings
    contextBridge.exposeInMainWorld('peersky', {
      environment: environmentAPI,
      css: cssAPI
    })

    // Home electronAPI with browser action support for extension toolbar
    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI, // Uses limited home API automatically
      getClockFormatSync: () => clockFormat,
      getWallpaperUrl: () => ipcRenderer.invoke('settings-get-wallpaper-url'),
      onShowClockChanged: (callback) => createEventListener('show-clock-changed', callback),
      onShowAiBarChanged: (callback) => createEventListener('show-ai-bar-changed', callback),
      // The Local AI bar's question, for AI Chat in this tab to ask
      // (src/llm/home-ask.js). 32000 characters, as on the phone.
      askAI: (question) => ipcRenderer.invoke('home-ask-ai', typeof question === 'string' ? question.slice(0, 32000) : ''),
      onPinnedAppsChanged: (callback) => createEventListener('pinned-apps-changed', callback),
      onClockFormatChanged: (callback) => createEventListener('clock-format-changed', callback),
      onWallpaperChanged: (callback) => createEventListener('wallpaper-changed', callback),
      p2pApps: {
        list: p2pAppsAPI.list,
        // The counts on the apps in the bar: unread messages, new files from
        // the person's other devices, answers not seen yet.
        badges: () => ipcRenderer.invoke('p2p-app-badges')
      },
      // Extension browser action APIs for home page toolbar
      extensions: {
        getBrowserActions: () => ipcRenderer.invoke('extensions-list-browser-actions'),
        clickBrowserAction: (actionId) => ipcRenderer.invoke('extensions-click-browser-action', actionId),
        openBrowserActionPopup: (actionId, anchorRect) => ipcRenderer.invoke('extensions-open-browser-action-popup', { actionId, anchorRect }),
        onBrowserActionChanged: (callback) => createEventListener('browser-action-changed', callback),
        // Webview registration APIs for tab context
        registerWebview: (webContentsId) => ipcRenderer.invoke('extensions-register-webview', webContentsId),
        unregisterWebview: (webContentsId) => ipcRenderer.invoke('extensions-unregister-webview', webContentsId)
      }
    })

    console.log('Unified-preload: Home APIs exposed (showClock, wallpaper, browser actions)')
  } else if (isBookmarks) {
    // Bookmark pages get bookmark API + minimal environment
    contextBridge.exposeInMainWorld('peersky', {
      environment: environmentAPI,
      css: cssAPI
    })

    contextBridge.exposeInMainWorld('electronAPI', {
      getBookmarks: bookmarkAPI.getBookmarks,
      deleteBookmark: bookmarkAPI.deleteBookmark
    })

    console.log('Unified-preload: Bookmark APIs exposed (getBookmarks, deleteBookmark)')
  } else if (isDownloads) {
    contextBridge.exposeInMainWorld('peersky', {
      environment: environmentAPI,
      css: cssAPI
    })

    contextBridge.exposeInMainWorld('electronAPI', {
      downloads: downloadsAPI
    })

    console.log('Unified-preload: Downloads APIs exposed (getHistory, remove, open)')
  } else if (isTabsPage) {
    contextBridge.exposeInMainWorld('electronAPI', {
      getTabs: () => ipcRenderer.invoke('get-tabs'),
      closeTab: (id) => ipcRenderer.invoke('close-tab', id),
      activateTab: (id) => ipcRenderer.invoke('activate-tab', id),
      groupAction: (action, groupId) => ipcRenderer.invoke('group-action', { action, groupId }),
      updateGroupProperties: (groupId, properties) => ipcRenderer.send('update-group-properties', groupId, properties),
      onGroupPropertiesUpdated: (callback) => {
        ipcRenderer.on('group-properties-updated', (_, groupId, properties) => {
          callback(groupId, properties)
        })
      },
      hideTabComponents: () => ipcRenderer.send('hide-tab-components'),
      loadTabComponents: () => ipcRenderer.send('load-tab-components'),
      onVerticalTabsChanged: (callback) => createEventListener('vertical-tabs-changed', callback)
    })
  } else if (isP2PPage) {
    // P2P management pages get environment + pinned apps settings access
    contextBridge.exposeInMainWorld('peersky', {
      environment: {
        platform: process.platform,
        version: process.versions.electron
      },
      llm: {
        isSupported: () => ipcRenderer.invoke('llm-supported'),
        chat: (messages, options) => ipcRenderer.invoke('llm-chat', messages, options),
        complete: (prompt, options) => ipcRenderer.invoke('llm-complete', prompt, options)
      },
      // Export PDF, which shows a Save dialog and writes the file: P2PMD and
      // AI Chat use it. PeerSky's own P2P apps alone get it, and the main
      // process checks the caller too (p2p/p2pmd/pdf-export-ipc.js).
      printToPdf: (html, fileName) => ipcRenderer.invoke('p2pmd-print-to-pdf', { html, fileName })
    })

    contextBridge.exposeInMainWorld('electronAPI', {
      settings: settingsAPI,
      onPinnedAppsChanged: (callback) => createEventListener('pinned-apps-changed', callback),
      p2pApps: p2pAppsAPI,
      // The person's other devices and their private files, for the Hyperdrive
      // app. The main process answers that page alone.
      devices: {
        list: () => ipcRenderer.invoke('device-sync-list'),
        markSeen: () => ipcRenderer.invoke('device-sync-seen')
      },
      // The private files this computer shared, for the same page alone, and
      // a Delete for any upload it lists.
      privateFiles: {
        list: () => ipcRenderer.invoke('private-files-list')
      },
      uploads: {
        delete: (url) => ipcRenderer.invoke('hyperdrive-delete-upload', url)
      },
      // A drive's files for its Files, Photos and Videos views, the number
      // their stored pictures go with, and a download. Those pages alone.
      hyperdrive: {
        list: (url, options) => ipcRenderer.invoke('hyperdrive-list', url, options),
        cacheEpoch: () => ipcRenderer.invoke('hyperdrive-cache-epoch'),
        download: (url) => ipcRenderer.invoke('hyperdrive-download', url)
      }
    })

    // Keep On This Device, for PeerTunes alone, which looks for these by name
    // as it does in PeerSky on a phone. The main process answers it alone.
    if (pagePath === '/peertunes' || pagePath.startsWith('/peertunes/')) {
      contextBridge.exposeInMainWorld('peerskyKeepOffline', (url) => ipcRenderer.invoke('peertunes-keep-folder', url))
      contextBridge.exposeInMainWorld('peerskyKeptFolders', (urls) => ipcRenderer.invoke('peertunes-kept-folders', urls))
      contextBridge.exposeInMainWorld('peerskyKeepSongs', (urls) => ipcRenderer.invoke('peertunes-keep-songs', urls))
    }

    console.log('Unified-preload: P2P page API exposed (pinnedP2PApps settings)')
  } else if (isInternal || isP2P) {
    // Other internal pages get minimal environment + very limited settings
    contextBridge.exposeInMainWorld('peersky', {
      environment: {
        platform: process.platform,
        version: process.versions.electron
      },
      // LLM API for P2P apps
      llm: {
        isSupported: () => ipcRenderer.invoke('llm-supported'),
        chat: (messages, options) => ipcRenderer.invoke('llm-chat', messages, options),
        complete: (prompt, options) => ipcRenderer.invoke('llm-complete', prompt, options)
      }
    })

    // Very minimal electronAPI for theme and tabs settings
    if (settingsAPI) {
      contextBridge.exposeInMainWorld('electronAPI', {
        settings: settingsAPI // Uses minimal internal API (theme, verticalTabs)
      })
    }

    console.log('Unified-preload: Internal minimal API exposed (theme only)')
  } else {
    // External pages get almost nothing - no settings API at all
    contextBridge.exposeInMainWorld('peersky', {
      environment: {
        platform: process.platform
      }
    })

    console.log('Unified-preload: External minimal API exposed (no settings access)')
  }
} catch (error) {
  console.error('Unified-preload: Failed to expose APIs via contextBridge:', error)

  // Fallback only for settings pages in development
  if (isSettings && process?.env?.NODE_ENV === 'development') {
    try {
      window.electronIPC = ipcRenderer
      console.log('Unified-preload: Fallback IPC exposed for settings (development mode)')
    } catch (fallbackError) {
      console.error('Unified-preload: Fallback failed:', fallbackError)
    }
  }
}

// CSS injection logic (for pages that need it)
async function injectPageStyles () {
  try {
    // Initialize theme on page load for internal pages
    if (isInternal) {
      ipcRenderer.on('theme-changed', (_event, theme) => {
        if (theme) document.documentElement.setAttribute('data-theme', theme)
      })

      // Disable transitions temporarily for non-settings internal pages
      if (!isSettings) {
        document.body.classList.add('transition-disabled')
      }

      // Always initialize theme for all internal pages FIRST
      let currentTheme = 'dark' // default fallback
      try {
        const themeFromSettings = await ipcRenderer.invoke('settings-get', 'theme')
        if (themeFromSettings) {
          currentTheme = themeFromSettings
          document.documentElement.setAttribute('data-theme', currentTheme)
        }
      } catch (error) {
        console.warn('Failed to initialize theme:', error)
      }

      // Only show loader on settings page where theme switching occurs
      if (isSettings) {
        // Create and show loader with theme-appropriate background
        const loader = document.createElement('div')
        loader.id = 'theme-loader'
        const loaderBg = currentTheme === 'light' ? '#ffffff' : '#18181b'
        const loaderTextColor = currentTheme === 'light' ? '#374151' : '#9ca3af'
        loader.style.cssText = `
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background: ${loaderBg};
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 9999;
          font-family: sans-serif;
          font-size: 14px;
          color: ${loaderTextColor};
        `
        loader.textContent = 'Loading...'
        document.body.appendChild(loader)

        // Hide main content initially (after theme is applied)
        document.body.style.visibility = 'hidden'
      }

      // Re-enable transitions after theme is applied (only for non-settings pages)
      if (!isSettings) {
        setTimeout(() => {
          document.body.classList.remove('transition-disabled')
        }, 50)
      }

      // Show content and remove loader (only if settings page)
      if (isSettings) {
        document.body.style.visibility = 'visible'
        const loader = document.getElementById('theme-loader')
        if (loader) {
          loader.style.opacity = '0'
          setTimeout(() => loader.remove(), 200)
        }
      }
    }

    // Inject syntax highlighting font for internal pages only (peersky://, browser://)
    const isInternalPage = window.location.protocol === 'peersky:' || window.location.protocol === 'browser:'
    if (isInternalPage) {
      const fontStyle = document.createElement('style')
      fontStyle.textContent = `
        @font-face {
          font-family: 'FontWithASyntaxHighlighter';
          src: url('browser://theme/fonts/FontWithASyntaxHighlighter-Regular.woff2') format('woff2');
        }
        pre, code {
          font-family: 'FontWithASyntaxHighlighter', monospace;
        }
      `
      document.head.appendChild(fontStyle)
      console.log('Unified-preload: Syntax highlighting font injected for internal page')
    }

    // A page made in HTML is left as its author made it, styled or not, as in
    // Chrome: an RFC served as HTML, with no stylesheet and its text in a
    // <pre>, came out white on black in a coloured code font. Only what
    // Chromium shows as it is, such as a .txt, .json or raw code file, gets
    // the base styles and the dark page.
    const isMarkupPage = document.contentType === 'text/html' || document.contentType === 'application/xhtml+xml'

    // Check if page already has stylesheets
    const hasStylesheets = [...document.styleSheets].some(s => {
      try { return !!s.cssRules } catch { return false }
    }) || !!document.querySelector('style,link[rel="stylesheet"]')

    if (!hasStylesheets && !isMarkupPage) {
      // Inject base styles for pages without CSS
      const [varsCss, baseCss] = await Promise.all([
        ipcRenderer.invoke('peersky-read-css', 'vars'),
        ipcRenderer.invoke('peersky-read-css', 'base')
      ])

      const style = document.createElement('style')
      style.textContent = varsCss + '\n' + baseCss
      document.head.appendChild(style)

      console.log('Unified-preload: Default CSS injected')
    }

    // Special handling for XML content
    if (!isMarkupPage && (window.location.pathname.endsWith('.xml') ||
        document.querySelector('rss, feed, body > pre') !== null)) {
      const sheet = document.styleSheets[document.styleSheets.length - 1]
      if (sheet) {
        sheet.insertRule('body { background: #000; color: #fff }', sheet.cssRules.length)
        console.log('Unified-preload: XML styling applied')
      }
    }
  } catch (error) {
    console.error('Unified-preload: Error injecting default styles:', error)
  }
}

// A page with no scripts of its own, like a raw code or text file, can be
// parsed before this preload runs, and its DOMContentLoaded has gone by then.
// Waiting for it left raw code on the browser's white page in the dark theme.
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', injectPageStyles)
} else {
  injectPageStyles()
}
