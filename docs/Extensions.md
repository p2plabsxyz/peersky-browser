# Peersky Extensions (`peersky://extensions`)

## Contents

- [1. Overview](#1-overview)
- [2. User Guide](#2-user-guide)
  - [PeerSky History Extension](#peersky-history-extension)
- [3. Electron Integration: Why Preload + IPC](#3-electron-integration-why-preload--ipc)
- [4. Extensions API: Preload + IPC](#4-extensions-api-preload--ipc)
- [5. Developer Guide](#5-developer-guide)
- [6. MV3 & Permissions](#6-mv3--permissions)
  - [Side panel](#side-panel)
- [7. File Reference](#7-file-reference)

## 1. Overview

PeerSky’s `peersky://extensions` page is the control center for managing browser extensions. You can install from the Chrome Web Store or local files, enable/disable, update, uninstall, and see toolbar actions for supported extensions.

> **Note:** Not all Chrome extension APIs are supported yet (for example `chrome.debugger`, `chrome.identity`, `chrome.proxy`, `chrome.storage.sync`, and some `chrome.webRequest` behaviors). For an up‑to‑date list and roadmap, see [⚠️ Chrome Extension API Limitations in Peersky](https://github.com/p2plabsxyz/peersky-browser/issues/125).

![Extensions Management](./images/peersky-extensions-management.png)

Highlights
- Five MV3 extensions ship preinstalled (Linguist, PeerSky History, Consent Autodeny, uBlock Origin, Wayback Machine) on first launch; they stay installed but can be disabled any time.
- When a content blocker such as uBlock Origin blocks a page's own fetch, XHR or beacon, PeerSky answers it on the device with an empty response instead of a network error (`src/extensions/blocked-requests.js`). A page that waits on a blocked analytics call still works, and nothing is sent. Scripts, frames, images and the rest stay blocked.
- **PeerSky History** (`peersky://history`) provides local-first browsing history with full-text search, accessible via the extension or directly at `peersky://history`.
- Context-isolated preload exposes only what this page needs, keeping privileged APIs out of `peersky://extensions`.
- Browser actions integrate with the toolbar/puzzle menu, support pinning up to six entries.

## 2. User Guide

Quick start
- Preinstalled: five trusted extensions ship enabled and can be disabled but not removed: https://github.com/p2plabsxyz/essential-chromium-extensions
- Install from Web Store: paste a Chrome Web Store URL, a `?id=` link, or the raw 32-character ID → Install.
- Install from file: drag/drop a `.zip`, `.crx`, `.crx3` or use Choose File.

Common actions
- Enable/Disable: use the toggle on each card.
- Update: click Update All (Web Store installs only).
- Uninstall (non-preinstalled only): click Remove and confirm.
- Toolbar actions: appear under the puzzle menu; up to 6 can be pinned for quick access.

Pinning rules
- Cap stays at six to keep the puzzle menu within 320 px and avoid cramped hover targets.
- Limit is not yet configurable; trying to pin a seventh shows a toast and responds with `E_PIN_LIMIT`.
- Overflow does not evict automatically—unpin something first.

Icons
- Served via `peersky://extension-icon/<id>/<size>` from the latest installed version.
- A default SVG is used when no icon is found.

### PeerSky History Extension

**PeerSky History** is a custom-built extension that provides local-first browsing history with full-text search capabilities.

![Peersky History Extension](./images/peersky-history-extension.png)

**Key Features:**
- **Local-first storage** - All history data stored locally using IndexedDB
- **Full-text search** - Search through page titles, URLs, and content
- **Privacy-focused** - No cloud sync, no tracking, data never leaves your device
- **Direct access** - Available at `peersky://history` or via extension popup
- **Integration** - Exposes `globalThis.search()` API for address bar autocomplete

**Technical Details:**
- **Repository:** https://github.com/p2plabsxyz/extension-peersky-history
- **Storage:** IndexedDB via extension's background service worker
- **Search API:** Async generator function `globalThis.search(query, maxResults, signal)`
- **Address bar integration:** Nav-box queries history via `history-search` IPC channel
- **Version:** 1.1.0 (preinstalled)

**Usage:**
1. Browse normally - history is automatically recorded
2. Access via `peersky://history` to view and search full history
3. Use address bar autocomplete (powered by PeerSky History search)
4. Click extension icon for quick access to recent history

**Privacy Note:** All history data is stored locally in your browser's user data directory and is never transmitted to external servers.

## 3. Electron Integration: Why Preload + IPC

We use Electron’s `contextBridge` + `ipcRenderer` pattern to give this page only the tools it needs.

Why not inject scripts?
- ✖ Harder to audit and secure; leaks privileges.
- ✖ Timing/race issues on page load.

Why preload + IPC is better
- ✅ APIs exposed at preload, scoped to `peersky://extensions` only.
- ✅ Main process stays isolated; every operation is validated.
- ✅ Clear mapping from renderer to IPC handlers for auditing.

Security highlights
- Installs are rate-limited to five attempts per renderer per minute; hitting the limit returns `E_RATE_LIMIT` until the window expires.
- 60 MB hard cap on uploads and blobs; oversized payloads reject before disk writes with `E_INVALID_PATH`.
- ZIP/CRX extraction with zip-slip prevention (rejects on normalized path escape).
- Manifest V3 required by default; permission and host-permission checks.
- Icons streamed read-only via a custom protocol handler.
- An install never replaces an installed extension: a package whose ID, `manifest.key` ID or folder belongs to one is refused before anything is written.
- Web Store installs flow through `electron-chrome-web-store`, which downloads the CRX from Google over HTTPS and checks that its key matches the extension ID. It does not verify the CRX signature itself.


## 4. Extensions API: Preload + IPC

The preload (`src/pages/unified-preload.js`) exposes `window.electronAPI.extensions` for this page.

Management & install (all IPC channels follow the `extensions-<action>` pattern)

| Method | IPC Channel | Returns | Errors | Notes |
|---|---|---|---|---|
| `listExtensions()` | `extensions-list` | `{ success: boolean; extensions: ExtensionSummary[] }` | `E_UNKNOWN` (unexpected) | Idempotent read. |
| `getExtensionInfo(id)` | `extensions-get-info` | `{ success: boolean; extension?: ExtensionSummary }` | `E_INVALID_ID` | Idempotent read. |
| `getStatus()` | `extensions-status` | `{ success: boolean; status: { installed: number; enabled: number; queue: string[] } }` | `E_UNKNOWN` | Idempotent read. |
| `toggleExtension(id, enabled)` | `extensions-toggle` | `{ success: boolean; result: true }` | `E_INVALID_ID`, `E_LOAD_FAILED`, `E_REMOVE_FAILED` | Not idempotent when re-applying `true` (reloads). |
| `uninstallExtension(id)` | `extensions-uninstall` | `{ success: boolean; result: true }` | `E_INVALID_ID`, `E_REMOVE_FAILED` | Not idempotent; second call fails. |
| `openInstallFileDialog()` | `extensions-show-open-dialog` | `{ success: boolean; path?: string; canceled?: boolean }` | `E_UNKNOWN` | Safe to call repeatedly. |
| `installExtension(path)` | `extensions-install` | `{ success: boolean; extension: ExtensionSummary }` | `E_INVALID_PATH`, `E_ALREADY_EXISTS`, `E_INSTALL_FAILED`, `E_RATE_LIMIT` | Not idempotent; duplicate paths return `E_ALREADY_EXISTS`. |
| `installFromBlob(name, arrayBuffer)` | `extensions-install-upload` | `{ success: boolean; extension: ExtensionSummary }` | `E_INVALID_PATH`, `E_RATE_LIMIT` | Validates extension suffix and size. |
| `installFromWebStore(urlOrId)` | `extensions-install-webstore` | `{ success: boolean; id: string; extension: ExtensionSummary }` | `E_INVALID_URL`, `E_ALREADY_EXISTS`, `E_INSTALL_FAILED`, `E_RATE_LIMIT` | Accepts full URL, `?id=`, or raw 32-char ID. |
| `updateAll()` | `extensions-update-all` | `{ success: boolean; updated: string[]; skipped: string[]; errors: { id: string; message: string }[] }` | `E_UPDATE_FAILED` | Re-entrant; reruns check. |
| `unpinExtension(id)` | `extensions-unpin` | `{ success: boolean; unpinned?: boolean }` | `E_UNKNOWN` | Idempotent; returns true if already unpinned. |
| `cleanupRegistry()` | `extensions-cleanup-registry` | `{ success: boolean; initialCount: number; finalCount: number; removedCount: number; removedExtensions: RemovedEntry[] }` | `E_UNKNOWN` | Idempotent scan/repair. |
| `getIconUrl(id, size)` | `extensions-get-icon-url` | `{ success: boolean; iconUrl: string|null }` | `E_INVALID_ID` | Sizes: 16/32/48/64/128; defaults to 64. |

Toolbar & browser surface

| Method | IPC Channel | Returns | Errors | Notes |
|---|---|---|---|---|
| `getBrowserActions()` | `extensions-list-browser-actions` | `{ success: boolean; actions: BrowserActionSummary[] }` | `E_UNKNOWN` | Idempotent per window. |
| `clickBrowserAction(actionId)` | `extensions-click-browser-action` | `{ success: boolean }` | `E_INVALID_ID`, `E_INVALID_STATE` | No-op if action missing. |
| `openBrowserActionPopup(actionId, anchorRect)` | `extensions-open-browser-action-popup` | `{ success: boolean }` | `E_INVALID_ID`, `E_INVALID_STATE` | Normalizes `anchorRect`. |
| `registerWebview(webContentsId)` | `extensions-register-webview` | `{ success: boolean }` | `E_INVALID_ID` | Requires same host `webContents`. |
| `unregisterWebview(webContentsId)` | `extensions-unregister-webview` | `{ success: boolean }` | `E_INVALID_ID` | Idempotent; destroyed views ignored. |

Canonical error codes
- `E_INVALID_ID`, `E_INVALID_URL`, `E_INVALID_PATH`
- `E_ALREADY_EXISTS`, `E_RATE_LIMIT`, `E_PIN_LIMIT`
- `E_INSTALL_FAILED`, `E_LOAD_FAILED`, `E_REMOVE_FAILED`, `E_UPDATE_FAILED`
- `E_INVALID_STATE`, `E_UNKNOWN`

Events (each call returns an unsubscribe function; invoking the unsubscribe twice is safe)
- `onExtensionInstalled(cb: (payload: { extension: ExtensionSummary }) => void)`
- `onExtensionChanged(cb: (payload: { extension: ExtensionSummary }) => void)`
- `onExtensionUninstalled(cb: (payload: { id: string }) => void)`
- `onBrowserActionChanged(cb: (payload: { actions: BrowserActionSummary[] }) => void)`
- `onExtensionError(cb: (payload: { id?: string; code: string; message: string; meta?: Record<string, unknown> }) => void)`

Notes
- In this page, Settings API access is limited to theme queries.
- Install attempts are rate-limited per renderer (5 per minute) and uploads are capped at 60 MB.
- Rate-limit overflow replies with `{ success: false, code: 'E_RATE_LIMIT' }`; retry after the 60s window clears.

## 5. Developer Guide

Architecture
- `src/extensions/index.js`: ExtensionManager orchestrates lifecycle, validation, and session wiring.
- `src/extensions/services/loader.js`: shared install helpers used by directory/archive installers.
- `src/extensions/services/installers/`: per-source installers (`archive.js`, `directory.js`).
- `src/extensions/services/registry.js`: registry I/O, manifest string resolution, pin persistence.
- `src/extensions/services/browser-actions.js`: toolbar integration and popup window lifecycle.
- `src/extensions/services/webstore.js`: Chrome Web Store download/update/publish logic.
- `src/extensions/mutex.js`: keyed install/update locks used to prevent concurrent writes.
- `src/extensions/extensions-ipc.js`: IPC surface used by the preload API.
- `src/extensions/chrome-web-store.js`: thin wrapper around `electron-chrome-web-store`.
- `src/pages/unified-preload.js`: context detection and `window.electronAPI.extensions` exposure.

User data layout
- Base: `<userData>/extensions/`
- Registry: `extensions.json`
- Pinned: `pinned.json` (max 6 pinned for toolbar)
- Staging/Uploads: `_staging/`, `_uploads/`
- Installation root: `<id>/<version>_0/`

Lifecycle
- Install (Web Store): parse/validate ID → download → load → write registry.
- Install (local/blob): validate path/blob → extract → load if enabled → write registry.
- Toggle: load/remove via Electron Session; persist state to registry.
- Update all: Web Store check → pick latest version dir → reload if enabled → update registry.
- Uninstall: unload → remove files → update registry (and Web Store uninstall if applicable).

Preinstalled extensions
Preinstalled packages are imported on first launch, marked `isSystem: true` and `removable: false`, and ride the normal update track. Disablement is still allowed so users can opt out.
1. Drop the MV3 package in `src/extensions/preinstalled-extensions/` as a `.zip` archive and ensure its `manifest.json` lives at the top level (not nested in a subdirectory).
2. Run `node scripts/postinstall.js` to download extensions from Chrome Web Store or GitHub releases and update `preinstalled.json` with archive filenames.
3. Add or update entries in `preinstalled.json` with `archive`, `name`, `version`, and optionally `id` (for Web Store extensions) or `url` (for custom releases).
4. Launch the browser once to verify the package is imported and marked `isSystem`/`removable: false`.

Validation & security
- `policy.js`: MV3 default, file allow/deny lists, size caps, behavior.
- `manifest-validator.js`: required fields, semantic versioning, permission/host risk checks, Web Store URL allowlist.
- `zip.js`/`crx.js`: safe extraction and CRX parsing. Preinstalled extensions use `.zip` only; `.crx` is supported for manual installs via drag-and-drop or file picker.
- Session hardening: `contextIsolation=true`, `sandbox=true`, no Node integration in webviews.

## 6. MV3 & Permissions

- MV3 service workers ride on [`@p2plabs/peersky-chrome-extensions`](https://www.npmjs.com/package/@p2plabs/peersky-chrome-extensions) (PCE); they go idle after Chromium's ~30 s timer and wake on events, alarms, or network listeners. We do not pin them alive.
- Browser-action popups run in dedicated windows; `popup-guards` redirect `window.open`/`will-navigate` to real tabs so OAuth flows stay in trusted chrome.
- Manifest `permissions` and `host_permissions` are validated at install. Risky hosts (`*://*/*`, LAN ranges, etc.) surface warnings in `extension.warnings` for UI review.
- Optional permission prompts (`chrome.permissions.request`) are currently blocked; calls reject with `E_INVALID_STATE` so extensions must declare needed hosts up front.
- Runtime host-permission reviews are manual today—disable the extension or uninstall if the warning set looks unsafe.
- Writing to `hyper://`, `ipfs://` or `ipns://` needs `p2pWrite`, `p2pWriteAll`, or a scoped `p2pWrite:<scheme>` (for example `p2pWrite:ipfs`) in the manifest `permissions`. Writes from extension pages are checked against it. Writes from background service workers are refused, because the browser cannot tell which extension sent them.

### Side panel

`chrome.sidePanel` docks a panel beside the page (options, behavior, open/close, per-tab enablement). Toolbar click opens the panel when `openPanelOnActionClick` is true; when false (e.g. WebBrain), the extension can still call `setOptions` then `open` from its action handler. Agent / `chrome.debugger` flows are not supported.

## 7. File Reference

| File | Purpose |
|---|---|
| `src/pages/extensions.html` | Page layout & hooks |
| `src/pages/static/js/extensions-page.js` | Renderer logic (list/install/toggle/uninstall/update) |
| `src/pages/theme/extensions-page.css` | Styling for extensions page |
| `src/pages/unified-preload.js` | Scoped API exposure |
| `src/extensions/index.js` | ExtensionManager entry point |
| `src/extensions/extensions-ipc.js` | IPC handlers for renderer ↔ main |
| `src/extensions/mutex.js` | Install/update locks |
| `src/extensions/util.js` | Shared helpers, error codes, atomic writes |
| `src/extensions/manifest-validator.js` | Manifest + permissions validation |
| `src/extensions/policy.js` | Default policy and overrides |
| `src/extensions/services/loader.js` | Shared loader for installers |
| `src/extensions/services/installers/archive.js` | Archive install pipeline |
| `src/extensions/services/installers/directory.js` | Directory install pipeline |
| `src/extensions/services/registry.js` | Registry and pin persistence |
| `src/extensions/services/browser-actions.js` | Toolbar/popup integration |
| `src/extensions/services/webstore.js` | Web Store orchestration |
| `src/extensions/services/popup-guards.js` | Navigation guards for action popups |
| `src/extensions/zip.js` | ZIP extraction with zip-slip prevention |
| `src/extensions/crx.js` | CRX parsing and extraction |
| `src/extensions/chrome-web-store.js` | Web Store wrapper |
| `src/extensions/utils/ids.js` | Deterministic ID generator |
| `src/extensions/utils/strings.js` | Manifest i18n helpers |
| `src/protocols/peersky-protocol.js` | `peersky://extension-icon` route and page serving |
| `src/main.js` | Initialization & session setup |
