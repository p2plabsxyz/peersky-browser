// The aiMesh settings: defaults and the check every saved or sent value goes
// through. Kept apart from settings-manager.js so tests can load it without
// Electron.

export const AI_MESH_DEFAULTS = Object.freeze({
  // Join the private mesh this device is in, and the public one if asked.
  enabled: false,
  // How this device shows to the other devices in its mesh.
  name: '',
  // Run requests from the other devices of the mesh.
  share: true,
  // Lend memory for models split across devices.
  shareStage: true,
  // Most memory to lend, in GB. 0 lets PeerSky decide.
  memoryLimitGB: 0,
  // Stop lending while a laptop runs on battery.
  pluggedInOnly: true,
  // Send requests to strangers' devices when this mesh cannot run them.
  publicUse: false,
  // Run requests from strangers' devices.
  publicServe: false,
  // A different public mesh by name; empty for the default one.
  publicTopic: '',
  // auto, delegate (one device) or pipeline (split across devices).
  mode: 'auto',
  contextLength: 8192,
  // Scheduler weights (paper Section 4.5): communication, reliability, trust.
  lambda: 1,
  alpha: 0.5,
  beta: 0.5,
  // Constraints: slowest link for a request, slowest link inside a split,
  // least trusted device allowed.
  maxLatencyMs: 250,
  maxStageLatencyMs: 25,
  minTrust: 0,
  // The local API, like Ollama's: http://127.0.0.1:<apiPort>
  api: true,
  apiPort: 11435
})

const CHECKS = {
  enabled: (v) => typeof v === 'boolean',
  name: (v) => typeof v === 'string' && v.length <= 64 && !/[\u0000-\u001f\u007f]/.test(v), // eslint-disable-line no-control-regex
  share: (v) => typeof v === 'boolean',
  shareStage: (v) => typeof v === 'boolean',
  memoryLimitGB: (v) => Number.isInteger(v) && v >= 0 && v <= 4096,
  pluggedInOnly: (v) => typeof v === 'boolean',
  publicUse: (v) => typeof v === 'boolean',
  publicServe: (v) => typeof v === 'boolean',
  publicTopic: (v) => typeof v === 'string' && v.length <= 64 && /^[A-Za-z0-9 ._-]*$/.test(v),
  mode: (v) => v === 'auto' || v === 'delegate' || v === 'pipeline',
  contextLength: (v) => Number.isInteger(v) && v >= 512 && v <= 1048576,
  lambda: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100,
  alpha: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100,
  beta: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100,
  maxLatencyMs: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 60000,
  maxStageLatencyMs: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 60000,
  minTrust: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1,
  api: (v) => typeof v === 'boolean',
  apiPort: (v) => Number.isInteger(v) && v >= 1024 && v <= 65535
}

// A whole aiMesh object, as Settings sends it: every field known and valid.
export function validateAiMesh (value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  for (const key of Object.keys(value)) {
    // Own keys only: 'constructor' or 'toString' would find Object's.
    if (!Object.hasOwn(CHECKS, key) || !CHECKS[key](value[key])) return false
  }
  return true
}

// What a saved aiMesh becomes on load: defaults for anything missing or
// invalid, unknown fields dropped.
export function mergeAiMesh (saved) {
  const out = { ...AI_MESH_DEFAULTS }
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const key of Object.keys(AI_MESH_DEFAULTS)) {
      if (key in saved && CHECKS[key](saved[key])) out[key] = saved[key]
    }
  }
  return out
}

// The llm settings PeerSky shipped before the built-in engine. A profile that
// still has exactly these never chose anything, because the whole settings
// object is saved on any change.
const OLD_LLM_DEFAULTS = { enabled: false, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: false }

export function isUntouchedOldLLM (llm) {
  if (!llm || typeof llm !== 'object') return false
  return Object.entries(OLD_LLM_DEFAULTS).every(([k, v]) => llm[k] === v)
}
