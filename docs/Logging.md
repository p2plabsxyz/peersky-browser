# Logging

Peersky uses `electron-log` with scoped loggers for structured output.

## Console Output

Two independent filters apply: a **level** and a **scope**.

### Level — `PEERSKY_LOG_LEVEL`

Defaults to `info`. Console writes are synchronous, so a line on a hot path
(one per session save, per badge update, per protocol request) costs real time
in the main process; those are logged at `debug` and are off by default.

```bash
PEERSKY_LOG_LEVEL=debug npm start   # include hot-path detail
```

Use `log.debug()` for anything that fires proportionally to user activity, and
`log.info()` for one-off lifecycle events.

### Scope — `PEERSKY_LOGS`

Defaults to `*` — every scope.

| Example | Effect |
|---|---|
| `PEERSKY_LOGS="*"` | Log all scopes (default) |
| `PEERSKY_LOGS="main,extensions"` | Log only `main` and `extensions` |
| `PEERSKY_LOGS="protocols:*"` | Log all protocol handlers |
| `PEERSKY_LOGS="*,-protocols:hyper"` | Log everything except `protocols:hyper` |

## Scopes

Each module creates its own scoped logger:

```js
import { createLogger } from '../logger.js';
const log = createLogger('my-scope');

log.debug('Detail'); // → [ (my-scope) ] [debug]  (hidden unless PEERSKY_LOG_LEVEL=debug)
log.info('Hello');   // → [ (my-scope) ] [info]
log.warn('Careful'); // → [ (my-scope) ] [warn]
log.error('Oh no');  // → [ (my-scope) ] [error]
```

| Scope | Module |
|---|---|
| `main` | `src/main.js` |
| `session` | `src/session.js` |
| `extensions` | `src/extensions/` |
| `protocols:ipfs` | IPFS / Helia |
| `protocols:hyper` | Hypercore |
| `protocols:bt` | BitTorrent |
| `protocols:config` | Config / caches |
| `window-manager` | Window lifecycle |
| `ai-mesh` | `src/llm/mesh.js`, with the AI mesh worker and llama.cpp |
| `stat-display` | `src/stat-display/`, the Peer Stat Display |

## The AI mesh worker

The AI mesh worker (`src/llm/mesh-worker.js`) runs in a process of its own
and sends its lines to the main process, which writes them under `ai-mesh`
at the level the worker gave:

- `info` for llama.cpp and the model store: a model starting and how long
  it took to load, memory lent to another device's split, a llama.cpp
  process that stopped or that an earlier run left behind, a download that
  broke off and goes on.
- `warn` for the mesh's warnings, such as LAN discovery that could not
  start, and for a local API that did not start, such as on a port another
  program holds.
- `error` for a crash in the worker, with its stack.

The main process adds its own at `warn`: a worker that did not start, and
one that exited with an error or was killed. What the worker prints to
stdout and stderr is logged at `debug`. Prompts and replies are never
logged. In a packaged app, lines at `info` and above also go to
electron-log's file (`main.log`), as every scope's do.

```bash
PEERSKY_LOGS="ai-mesh" PEERSKY_LOG_LEVEL=debug npm start
```
