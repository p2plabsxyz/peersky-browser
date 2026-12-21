# Testing Guide

Peersky Browser's test suites cover protocol handlers, P2P networking and file sync, backup and identity transfer, extension lifecycle, security policies, LLM streaming, the auto-updater, and performance regressions.

## Contents

- [Running Tests](#running-tests)
- [Test Architecture](#test-architecture)
  - [Files](#files)
  - [Key Components](#key-components)
- [Test Coverage](#test-coverage)
  - [Protocol Unit Tests: `test:p2p`](#protocol-unit-tests-testp2p)
  - [E2E Tests: `test:p2p:e2e`](#e2e-tests-testp2pe2e)
  - [Extension Tests: `test:extensions`](#extension-tests-testextensions)
  - [Security Tests: `test:security`](#security-tests-testsecurity)
  - [Backup Tests: `test:backup`](#backup-tests-testbackup)
  - [LLM Tests: `test:llm`](#llm-tests-testllm)
  - [Updater Tests: `test:updater`](#updater-tests-testupdater)
  - [Performance Tests: `test:perf`](#performance-tests-testperf)
  - [Integration Tests: `test:integration`](#integration-tests-testintegration)
- [Debugging](#debugging)
  - [DHT Test Flakiness](#dht-test-flakiness)
  - [Test Data](#test-data)
  - [Verbose Logging](#verbose-logging)
  - [Extension Test Issues](#extension-test-issues)
  - [Coverage Report (nyc)](#coverage-report-nyc)
- [Adding New Tests](#adding-new-tests)
  - [Adding a whole new suite](#adding-a-whole-new-suite)

## Running Tests

```bash
npm test                    # Every suite + combined tally (~5 min)
npm run test:ci             # The suites CI runs: every test file but the integration tests (~4 min)
npm run test:p2p            # Protocol handler units (~1 min)
npm run test:p2p:e2e        # E2E sync (~1-3 min)
npm run test:backup         # Backup / restore / identity transfer (~15s)
npm run test:extensions     # Extension lifecycle (~2s)
npm run test:security       # Security policies (~2s)
npm run test:llm            # window.llm, built-in engine, AI mesh and its settings, llama.cpp packaging (~25s)
npm run test:updater        # Auto-updater (~1s)
npm run test:perf           # Performance regressions (~10s)
npm run test:launch-url     # Addresses and files PeerSky is opened with (~1s)
npm run test:url-input      # The address bar (~1s)
npm run test:zoom           # Zoom (~1s)
npm run test:tabs           # Tabs, tab groups and picking tabs (~1s)
npm run test:about          # peersky://about, the About links and the docs' indexes (~1s)
npm run test:presence       # PeerChat presence (~1s)
npm run test:badges         # Counts on the home bar's apps, and tabs on screen (~1s)
npm run test:settings       # Settings every window hears, the default tab layout, P2P data lists (~1s)
npm run test:browsing       # Pages in tabs: sign-in and page dialogs, popups, Leave site?, error and text pages, keys, mouse buttons, history suggestions, user agent, DevTools dock, downloads of unknown size, media notes, Linux keyring (~1s)
npm run test:integration    # Real app restarts (~1 min)
npm run coverage            # Coverage report
```

`npm test` and `npm run test:ci` go through `test/run-tests.mjs`, which runs
each suite as its own mocha process and prints one table at the end:

```
SUITE        PASS   FAIL   SKIP   RESULT
-----------------------------------------------
p2p          58     0      0      ok
backup       42     0      0      ok
...
-----------------------------------------------
TOTAL        186    0      0
```

It does not stop at the first failure, so one run shows the whole picture. A
suite that dies before mocha prints its epilogue is reported as `CRASH` rather
than counted as zero, and the run exits non-zero naming what failed.

Pass suite names to run a subset: `node test/run-tests.mjs backup llm`.

`test:ci` runs only the suites it names, so a new test file goes in one of
those suites' scripts in `package.json`. The integration tests are the
exception: CI runs `test:integration` as a step of its own on Windows and
macOS. `test:about` fails when a test file is in no suite `test:ci` runs.

A doc of 200 lines or more with four or more sections starts with an index,
Contents. `test:about` fails when one is missing or no longer matches the
doc's headings; `node scripts/docs-index.mjs` writes them.

Run single test:
```bash
npx mocha test/p2p/ipfs-handler.test.js --timeout 20000
npx mocha test/p2p/ipfs-handler.test.js --grep "CID norm" --timeout 20000
```

## Test Architecture

### Files
- `test/run-tests.mjs` — Suite runner and combined tally (not a spec)
- `test/setup.js` — Polyfill `Promise.withResolvers` for Node.js <22
- `test/p2p/*.test.js` — Unit & E2E tests with mocked/real nodes
- `test/backup/` — Archive, encryption, restore, identity transfer
- `test/extensions/` — Extension lifecycle, browser-action broadcast, CRX parsing
- `test/security/` — Write policy & manifest validation
- `test/llm/`: `window.llm` on both engines, the AI mesh worker, its IPC and settings, llama.cpp packaging
- `test/updater/` — Auto-updater states
- `test/perf/` — Performance regressions (see `test/perf/README.md`)
- `test/integration/` — Real Electron app restart
- `test/*.test.js`: tabs, the address bar, zoom, settings and pages in tabs, in the suites `package.json` names for them
- `test/fixtures/` — Shared fixtures (no specs)

### Key Components
- **esmock** — Isolates handlers with mocked dependencies (no filesystem, network, or libp2p calls)
- **Promise wrapper** — Converts Electron callback style to async/await
- **PEERSKY_TEST_USERDATA** env var — Isolates test data per run

## Test Coverage

### Protocol Unit Tests: `test:p2p`
- **CID**: v0→v1 normalization
- **PeerId**: `Qm...` (base58) → peerIdFromString, `bafz...` (base32 CID) → peerIdFromCID
- **ENS**: `ipfs-ns` codec (serve CID), `ipns-ns` codec (route via IPNS), fallback (strip prefix)
- **Upload naming**: Single file → filename, directory → folder name, multiple → parent dir
- **MIME detection**: By extension + HTML sniffing (first 512 bytes)
- **Upload cache**: Metadata tracking with timestamp/URL/name
- **p2pmd rooms**: an encrypted holesail seed survives a restart, an
  undecryptable one falls back to the room key rather than failing, and a failed
  request answers with its reason instead of dropping the connection

### E2E Tests: `test:p2p:e2e`
- Protocol initialization (IPFS & Hyper)
- File upload & DHT discovery (local + delegated routing)
- Directory serving & index.html auto-serve
- File content round-trip verification
- libdatachannel error suppression (non-fatal WebRTC teardown errors)

### Extension Tests: `test:extensions`
- Install/update/uninstall lifecycle
- Service worker reload & state persistence

### Security Tests: `test:security`
- GET always allowed, POST/PUT/PATCH require `p2pWrite` permission
- Dangerous permissions blocked (nativeMessaging, debugger, desktopCapture)
- Path traversal protection (`../` rejected)
- Extension detection via `chrome-extension://` in referrer

### Backup Tests: `test:backup`
- Archive streaming, SHA-256 manifests, zip-slip path validation
- Passphrase-encrypted wrapper (scrypt + AES-256-GCM)
- Transactional restore: staging, swap, rollback on failure
- Receiver-sealed identity transfer and verification-code derivation

### LLM Tests: `test:llm`
- Which pages may use `window.llm`, and the main process calls behind it
- `window.llm` on the built-in engine (the AI mesh, thinking only when asked, the route for PeerSky's own pages, Stop) and on another server
- Who may read and write the AI memory
- Streaming response parsing, including malformed chunks
- undici dispatcher contract: the Agent must not reach global fetch
- Spotting an Ollama model that takes images
- The AI mesh in the main process: the Settings page channels and their caller check, starting the worker, calls and chats, the sealed keys and meshes, settings, quitting and events
- The AI mesh worker, forked as the main process forks it, on a fake SDK (`test/llm/fixtures/peer-llm/`)
- The `aiMesh` settings, their checks, and the move to the built-in engine
- Settings > AI / LLMs: what the page saves and shows
- llama.cpp in the packaged app: `npm run fetch:llama`, `beforePack`, `afterPack` and the build config

### Updater Tests: `test:updater`
- Manual check, pending update, and already-latest states
- Squirrel error handling and install restart

### Performance Tests: `test:perf`

These pin the *work* the browser does on its hot paths — renderer round-trips,
disk stats, node boots, state writes — rather than wall-clock times, which vary
too much across machines to assert on. Each one guards a shape that was slow
once, so re-introducing it fails the build.

- p2p backends (Helia, hyper-sdk, the WebTorrent worker) do not start before the
  first window can paint, and a burst of requests starts exactly one of each
- Extensions load into the session together, and a tab that attaches while the
  extension host is still booting is queued rather than lost
- A drag-sized burst of window/tab events writes the session once, not once per
  event, and the last request in a burst is never dropped
- Internal assets resolve once and revalidate (304) instead of being re-read,
  and `browser://theme` no longer stamps a fresh ETag per request
- Opening an extension popup costs no renderer round-trip and no directory scan

### Integration Tests: `test:integration`
- Real Electron app restart with extension persistence
- Service worker survives restart
- Export PDF: what its print window loads, a note bigger than an address, a picture that never arrives

## Debugging

### DHT Test Flakiness
DHT test passes if **any** of these:
1. Local DHT finds provider (<10s, happens if test ran before)
2. Delegated routing finds provider (2+ min, needs internet)
3. 0 providers after 2 min — test skips (expected)

If failing: `curl https://delegated-ipfs.dev/health` (check delegated routing)

### Test Data
```bash
cross-env PEERSKY_TEST_USERDATA=.my-test npm run test:p2p:e2e
ls -la .test-e2e-data/  # View test data after run
```

### Verbose Logging
```bash
DEBUG_P2P=1 npm run test:p2p:e2e
```

The app's own console transport is set to `info`. Hot-path lines (per session
save, per badge update) are logged at `debug`, so raise the level to see them:

```bash
PEERSKY_LOG_LEVEL=debug npm start
```

### Extension Test Issues
```bash
rm -rf .test-e2e-data-*   # Delete stale test data
npx mocha test/extensions/*.test.js --reporter spec
```

### Coverage Report (nyc)
```bash
npm run coverage          # Generate NYC coverage report
# Opens coverage/index.html with line/branch/function/statement coverage
# Config: .nycrc.json or package.json nyc field
# Includes: src/protocols/*.js, test/p2p/*.js
# Excludes: node_modules, test fixtures, preload.js
```

## Adding New Tests

1. **Choose a suite**: mocked handler → `test/p2p/*-handler.test.js`, real nodes →
   `test/p2p/p2p-e2e.test.js`, backup → `test/backup/`, extensions →
   `test/extensions/`, security → `test/security/`, integration → `test/integration/`
2. **Write the test** using the `callHandler(handler, request)` wrapper and `expect()`
3. **Run it**: `npx mocha test/p2p/ipfs-handler.test.js --grep "name" --timeout 20000`
4. **Update this guide** if it demonstrates new behaviour

### Adding a whole new suite

Adding a file to an existing directory needs no wiring — the suite's glob picks
it up and the count rolls into the total.

A **new directory** also runs with no wiring. `test/run-tests.mjs` runs any spec
no `test:*` script claims, grouped per directory, with default flags
(`--timeout 20000 --exit`). It appears in the table marked `*`:

```
settings *   2      0      0      ok

* auto-discovered (settings) — add a test:<name> script to control its flags.
```

Add a `test:<name>` script when the defaults are not right — a longer timeout,
env vars, or a pre-step like `rimraf`. Once the script exists it takes over, and
the `*` disappears.

Two rules the runner applies so this stays predictable:

- **Explicit scripts win.** Only specs nothing else claims are auto-discovered,
  so `test/p2p/p2p-e2e.test.js` keeps running through `test:p2p:e2e` with its
  env and clean data dir rather than being picked up bare.
- **Subsumed suites are skipped.** A script whose specs are a subset of another's
  (`test:p2p:bt` inside `test:p2p`) is not run twice. It still works on its own.

Auto-discovery only applies to a full run. Naming suites
(`node test/run-tests.mjs backup llm`) runs exactly those.


