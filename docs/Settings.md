# Peersky Settings (`peersky://settings`)

## Contents

- [1. Overview](#1-overview)
- [2. Electron Integration: Why We Use `contextBridge`](#2-electron-integration-why-we-use-contextbridge)
  - [Why not using`webFrame`?](#why-not-usingwebframe)
  - [Why `contextBridge` is better](#why-contextbridge-is-better)
- [3. Settings API: Preload + IPC](#3-settings-api-preload--ipc)
  - [API Overview](#api-overview)
  - [Event Listeners](#event-listeners)
- [4. UI Layout & Structure](#4-ui-layout--structure)
  - [Files](#files)
- [5. Settings Functionality](#5-settings-functionality)
  - [Wallpaper](#wallpaper)
  - [Clock](#clock)
  - [Local AI bar](#local-ai-bar)
  - [Search Engine](#search-engine)
  - [Cache & P2P Data](#cache--p2p-data)
  - [AI / LLMs](#ai--llms)
  - [Peer Stat Display](#peer-stat-display)
  - [Extensions Management](#extensions-management)
- [6. Adding a New Setting (Example: `autoSave`)](#6-adding-a-new-setting-example-autosave)
  - [Define Default & Validation](#define-default--validation)
  - [Apply & Broadcast Updates](#apply--broadcast-updates)
  - [Preload Exposure](#preload-exposure)
  - [UI: Add Toggle in HTML + Hook Up Logic](#ui-add-toggle-in-html--hook-up-logic)
  - [✅ Done](#-done)
- [7. File Reference:](#7-file-reference)

## 1. Overview

PeerSky’s `peersky://settings` page provides a modular, isolated interface for configuring browser behavior, UI appearance, and local preferences. Each section (Appearance, Search, Bookmarks, Extensions) is routed through a single Electron context-aware page and powered by preload APIs that expose only what’s needed based on page origin.

![Appearance Settings](./images/peersky-settings.png)

The settings system is built on top of:

- Electron's `contextBridge` + `ipcRenderer` for secure sandboxed messaging
- JSON-based persistent config saved to the user’s data directory
- Unified preload script (`unified-preload.js`) with page-level scoping


## 2. Electron Integration: Why We Use `contextBridge`

We chose **Electron’s `contextBridge` + `ipcRenderer` pattern** over `webFrame.executeJavaScript()` for one reason: **security and reliability**.

### Why not using`webFrame`?

- ✖ **Async-only**: can’t guarantee synchronous availability on page load
- ✖ **Security risks**: running injected JavaScript defeats context isolation
- ✖ **Hard to audit**: API exposure logic becomes opaque and error-prone

### Why `contextBridge` is better

- ✅ APIs exposed at preload time, scoped to page context (e.g. `peersky://settings`)
- ✅ Keeps Electron’s main process isolated from renderer
- ✅ Only whitelisted functions are exposed (`electronAPI.*`), no leakage
- ✅ Easy to test and trace — all preload logic is in one place:  
  `src/pages/unified-preload.js`

> 📚 [Electron contextBridge documentation](https://www.electronjs.org/docs/latest/api/context-bridge)  
> 📚 [Electron ipcRenderer documentation](https://www.electronjs.org/docs/latest/api/ipc-renderer)


## 3. Settings API: Preload + IPC

All settings-related functionality in Peersky flows through a unified preload and IPC system:

- The preload script (`unified-preload.js`) exposes safe APIs to the renderer via `contextBridge.exposeInMainWorld`.
- The main process (`settings-manager.js`) handles the logic via `ipcMain.handle(...)`.
- Settings are stored in memory and persisted to `settings.json` under Electron’s `userData` path.

### API Overview

| API Method                          | IPC Channel                       | Description                              |
|-------------------------------------|-----------------------------------|------------------------------------------|
| `settings.get(key)`                 | `settings-get`                    | Get a single setting                     |
| `settings.getAll()`                 | `settings-get-all`                | Retrieve all settings                    |
| `settings.set(key, value)`          | `settings-set`                    | Update setting → persist → broadcast     |
| `settings.reset()`                  | `settings-reset`                  | Reset all settings to defaults           |
| `settings.clearBrowserCache()`      | `settings-clear-cache`            | Clears browser cache                     |
| `settings.resetP2PData()`           | `settings-reset-p2p`              | Clears P2P caches                        |
| `settings.getP2PStorage()`          | `settings-get-p2p-storage`        | Space P2P data takes, by part            |
| `settings.uploadWallpaper(data)`    | `settings-upload-wallpaper`       | Save + set custom wallpaper              |
| `getWallpaperUrl()`                 | `settings-get-wallpaper-url`      | Get wallpaper path (async)               |
| `getWallpaperUrlSync()`             | `settings-get-wallpaper-url-sync` | Preload sync load for zero-flicker       |
| `getClockFormatSync()`              | `settings-get-clock-format-sync`  | Preload sync load for clock format       |
| `settings.statDisplayTargets()`     | `stat-display-targets`            | Monitors and boards for the Peer Stat Display |

### Event Listeners

- `onThemeChanged(cb)`
- `onWallpaperChanged(cb)`
- `onSearchEngineChanged(cb)`
- `onShowClockChanged(cb)`
- `onShowAiBarChanged(cb)`
- `onStatDisplayChanged(cb)`
- `onClockFormatChanged(cb)`

---

## 4. UI Layout & Structure

The settings page is a single HTML document routed via `peersky://settings`, organized into tabs: Appearance, Search, Bookmarks, and Extensions (✅ Complete).

Each section is built using simple HTML blocks styled with internal and theme-provided CSS variables. Navigation is handled client-side.

### Files

| File                  | Role                         |
|-----------------------|------------------------------|
| `settings.html`       | Main layout + content        |
| `settings.css`        | Custom styling per section   |
| `settings.js`         | DOM logic + preload bridge   |
| `unified-preload.js`  | API access                   |


## 5. Settings Functionality

### Wallpaper

![Wallpaper](./images/peersky-home-mountains.png)

- Built-in or uploaded image via `uploadWallpaper(data)`
- Live updated via `wallpaper-changed` event

### Clock

- Toggle visibility via `settings.set('showClock', boolean)`
- Switch between 12-hour and 24-hour formats via `settings.set('clockFormat', '12h' | '24h')`

### Local AI bar

The home page's search bar for AI Chat, as on the phone's home screen: a question typed there opens AI Chat in the same tab, which asks it in a new chat with web search on, or, with no model yet, leaves it in the message box. The robot at its start opens AI Chat with nothing asked. The bar sits in the middle of the page, 600 px wide at most, as frosted glass: dark in the dark and transparent themes, light in the others. The glass is thick enough that its text and placeholder keep 4.5:1 or more over any wallpaper, white or black included, and a light line inside its edge with a dark one outside shows where it ends on any picture. With less transparency or more contrast asked for in the system it turns solid.

The robot is PeerSky's own, drawn for it in one colour that follows the text: `src/pages/static/assets/svg/robot.svg`. Settings > AI / LLMs and the Local AI buttons of P2PMD and PeerPad draw that one file.

- Keys: `/` anywhere on the home page puts the cursor in the bar, Enter asks, Esc clears the question and a second Esc leaves the bar.
- Shown while AI is on and `settings.set('showAiBar', boolean)` is on (on by default), live via `show-ai-bar-changed` and the page's `peersky-ai-change` event.
- With AI off the bar is gone, and Show Local AI bar on home page stays off: a click says it cannot turn on while AI is off, and the choice is kept for when AI is on again.
- The question goes through the main process (`src/llm/home-ask.js`): only `peersky://home` can leave one (`home-ask-ai`), only AI Chat in the same tab can take it (`ai-chat-home-question`), once, within 30 seconds, while AI is on. It is never written to disk.

### Search Engine

- `settings.set('searchEngine', 'DuckDuckGo')`
- Allows user to switch search engines between DuckDuckGo, Brave Search, Ecosia, Kagi, Startpage

### Cache & P2P Data

#### Clear Browser Cache
- **API/IPC:** `settings.clearBrowserCache()` → invokes `ipcMain.handle('settings-clear-cache')`
- **Wipes, for websites only (Chromium session only):**
  - Cookies
  - LocalStorage
  - IndexedDB
  - Service Workers
  - Cache Storage
  - HTTP cache (`session.clearCache()`)
- **Keeps PeerSky's own storage** (`ownStorageOrigins` in `src/settings-manager.js`): the window (`file://`, its open tabs), every `peersky://` page (the P2P apps share `peersky://p2p`, where P2PMD keeps its notes and their keys), and every extension (`chrome-extension://`, History's records among them).
- **Does NOT touch:** `ipfs/`, `hyper/`, `ensCache.json`, identity files

#### Storage used
- **Where:** Settings → P2P data (`peersky://settings/p2p-data`). The section was called Archive, and links to `peersky://settings/archive` or `#archive` still open it.
- **API/IPC:** `settings.getP2PStorage()` → `ipcMain.handle('settings-get-p2p-storage')`, answered for `peersky://settings` alone
- Shows the total and one line per part (`src/p2p-storage.js`): `hyper/` (public drives, Hyper sites opened here, PeerChat rooms and their files), `hyper-private/` (private drives), `ipfs/`, and the P2P apps in `myapps/` with PeerChat's room list and the lists in this section. The main process adds them up each time the section opens, and again after a reset. Each file counts the blocks it takes, as `du` does.
- Torrent downloads are saved in `Downloads/PeerskyTorrents`, outside the profile, so they are not counted and Reset P2P Data does not delete them.

#### Reset P2P Data
- **Where:** Settings → P2P data, under Storage used
- **API/IPC:** `settings.resetP2P({ resetIdentities?: boolean })` → `ipcMain.handle('settings-reset-p2p')`
- **When:** at the next start. The handler writes `p2p-reset-pending.json` and restarts PeerSky, and `runPendingP2PReset` deletes the files below before anything opens the stores. Deleted while PeerSky ran, PeerChat wrote its profile and rooms back with the next message.
- **Default behavior (`resetIdentities: false`):**
  - Clears P2P caches: `ipfs/` (except `libp2p-key`) and everything in `hyper/`
  - Removes `ensCache.json`, `bt-state.json`, `peersky-ports.json`, `peersky-chat-rooms.json`, `llm.json`, AI Chat's chats in `ai-chat/`, the P2P apps in `myapps/`, and `ai-mesh/state/`: the AI mesh's keys, the meshes this computer is in and strangers' trust scores, so it comes back with new keys and in no mesh
  - Keeps the IPFS peer identity, `ipfs/libp2p-key`
  - The Hyper network key goes with `hyper/`: hyper-sdk derives it from the store in `hyper/db` (there has been no `hyper/swarm-keypair.json` for a while), so PeerChat and Hyper start fresh and other people see a new device. A desktop restored from another keeps the key in `peersky-network-keys.json`, which the reset leaves alone. The dialog says so.
- **Full wipe (`resetIdentities: true`):**
  - Deletes `ipfs/` and `hyper/` whole, the IPFS peer identity included
  - A new IPFS identity is made on next launch
- **Either way, keeps:** `hyper-private/` with the private drive records and key, so private drives stay, torrent downloads, and the AI models in `ai-mesh/models/` with llama.cpp's cache in `ai-mesh/cache/`
- **Either way, also:** raises the number in `hyperdrive-views.json`, so the Hyperdrive app's Files, Photos and Videos views drop the pictures and details of drives they keep in their page's storage

### AI / LLMs

Settings > AI / LLMs (`peersky://settings/llm`) holds two settings, `llm` and
`aiMesh`. What each control does is in [LLM.md](LLM.md) and, for the AI mesh,
[AI-Mesh.md](AI-Mesh.md).

`llm` has `enabled`, `provider` (`builtin` for PeerSky's own engine, `custom`
for another server), `baseURL`, `apiKey`, `model` (the other server's),
`builtinModel` (the built-in engine's: a model id or name, empty for
Automatic) and `memoryEnabled`. A new profile has AI on, built in, with
memory on. The API key is saved encrypted with safe storage, except
`ollama`. On load only these fields are kept, and an `llm` saved with no
`provider` is from before the built-in engine, so it reads as `custom`.

`llmBuiltinV2` is set once a profile has been through the move to the
built-in engine, whatever came of it, and new profiles start with it. A
profile with AI off, or with no `llm`, moves to AI on, built in, memory on,
and keeps the server it set up for Another server. A profile with AI on
keeps its values, on `custom` when it has no provider. The move drops the
`llmBuiltinV1` mark of the first move, so a profile that went through that
one moves again once. It is saved in the same write as the tab layout's.

`aiMesh` is flat, and every field is checked on its own (`validateAiMesh` in
`src/llm/mesh-settings.js`). Settings sends the whole object, and one with an
unknown or invalid field is refused. On load, a missing or invalid field
takes its default and an unknown one is dropped (`mergeAiMesh`). The
defaults:

```js
{
  enabled: false, name: '', share: true, shareStage: true, memoryLimitGB: 0,
  pluggedInOnly: false, publicUse: false, publicServe: false, publicTopic: '',
  mode: 'auto', contextLength: 8192, lambda: 1, alpha: 0.5, beta: 0.5,
  maxLatencyMs: 250, maxStageLatencyMs: 25, minTrust: 0,
  api: true, apiPort: 11435
}
```

A change to either reaches the AI mesh worker through `applyAiMeshSettings`
in `src/llm/mesh.js`, a dynamic import, since that file imports
`settings-manager.js`. With no worker running, it starts one if one should
run now; otherwise it passes the change to the running worker.

`settings.js` saves `llm` through `llm-update-settings` and then as any
setting, and `ai-mesh-settings.js` saves `aiMesh` with `settings.set`. The
latter draws the built-in engine's models, the local API and the AI mesh
from `electronAPI.aiMesh`, which the preload gives the settings page alone.
Its `ai-mesh-*` channels are listed in
[AI-Mesh.md](AI-Mesh.md#settings-page-ipc).


### Peer Stat Display

Settings > General holds `statDisplay`, the Peer Stat Display
([Peer-Stat-Display.md](Peer-Stat-Display.md)). It is checked whole
(`validateStatDisplay` in `src/stat-display/settings.js`), and one with an
unknown or invalid field is refused. On load, a missing or invalid field
takes its default (`mergeStatDisplay`). The defaults:

```js
{
  enabled: false, target: '', screens: 'all',
  custom: ['birds', 'peerchat', 'ai', 'music', 'transfers', 'clock'],
  previews: false
}
```

`target` is `board:<id>`, a board by its USB serial number or its port, or
`screen:<id>`, a monitor, and stays empty until one is picked in Settings.
`screens` is `all`, one screen (`birds`, `messages` for PeerChat, `ai`,
`music`, `transfers` or `clock`), or `custom` for the screens in `custom`.
`previews` is Show message text. A change reaches the display through
`applyStatDisplaySettings` in `src/stat-display/index.js`, a dynamic import,
since that file imports `settings-manager.js`, and every PeerSky page open
hears it as `stat-display-changed`, so Settings shows the display off when
its window on a monitor is closed. `stat-display-targets` answers the
settings page alone.

### Extensions Management

- **Extension Installation**: Install from Chrome Web Store URLs or local directories
- **Extension Lifecycle**: Enable, disable, update, and uninstall extensions
- **Security Validation**: Comprehensive manifest validation and permission assessment
- **Settings Integration**: Complete extension management interface in settings tab

**Extension APIs**:
- `extensionAPI.listExtensions()` - Get all installed extensions
- `extensionAPI.installFromWebStore(urlOrId)` - Install from Chrome Web Store
- `extensionAPI.toggleExtension(id, enabled)` - Enable/disable extension
- `extensionAPI.uninstallExtension(id)` - Remove extension
- `extensionAPI.updateAll()` - Update all extensions

## 6. Adding a New Setting (Example: `autoSave`)

To add a new setting (e.g. `autoSave: true`), follow these five steps across the relevant files.

###  Define Default & Validation

📄 `settings-manager.js`

```js
// 1. Add to default settings
const defaultSettings = {
  theme: 'system',
  searchEngine: 'startpage',
  showClock: true,
  autoSave: true, // ← new
};

// 2. Extend validation
function validateSetting(key, value) {
  switch (key) {
    case 'theme': return ['light', 'dark', 'system'].includes(value);
    case 'autoSave': return typeof value === 'boolean'; // ← new
    ...
  }
}
```

###  Apply & Broadcast Updates

📄 `settings-manager.js`

```js
function applySettingChange(key, value) {
  settings[key] = value;

  if (key === 'autoSave') {
    mainWindow.webContents.send('auto-save-changed', value); // ← new
  }

  persistSettings();
}
```

###  Preload Exposure

📄 `unified-preload.js`

```js
contextBridge.exposeInMainWorld('electronAPI', {
  ...
  onAutoSaveChanged: (cb) => ipcRenderer.on('auto-save-changed', (_, v) => cb(v)), // ← new
});
```

###  UI: Add Toggle in HTML + Hook Up Logic

📄 `settings.html`

```html
<section id="behavior">
  <label>
    <input type="checkbox" id="autoSaveToggle" />
    Enable Auto-Save
  </label>
</section>
```

📄 `settings.js`

```js
const autoSaveToggle = document.getElementById('autoSaveToggle');

electronAPI.settings.get('autoSave').then((v) => {
  autoSaveToggle.checked = v;
});

autoSaveToggle.addEventListener('change', () => {
  electronAPI.settings.set('autoSave', autoSaveToggle.checked);
});
```

### ✅ Done

This fully wires up `autoSave`:
- default value
- validation
- sync to `settings.json`
- live reactivity via IPC + event listener
- UI toggle



## 7. File Reference:

| File                    | Purpose                          |
|-------------------------|----------------------------------|
| [settings.html](src/pages/settings.html)         | Settings layout & anchors        |
| [settings.css](src/pages/theme/settings.css)          | Styling for settings tabs        |
| [settings.js](src/pages/settings.js)           | DOM glue + preload calls         |
| [unified-preload.js](src/pages/unified-preload.js)    | Scoped API exposure              |
| [settings-manager.js](src/settings-manager.js)   | IPC handlers & persistence       |
| [Theme.css](src/pages/theme/Theme.css)             | Theme variables                  |
| [home.js](src/pages/home.js)               | Applies wallpaper + clock        |
| [peersky-protocol.js](src/protocols/peersky-protocol.js)   | Serves custom wallpaper files    |
