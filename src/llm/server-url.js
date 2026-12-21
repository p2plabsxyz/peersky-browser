// Another server: Ollama, llama-server or any OpenAI API server, given as
// http://host:port or with its API path (http://127.0.0.1:8080/v1). `root`
// answers Ollama's /api/*, `api` the OpenAI API's /models and /chat/completions.

export const DEFAULT_SERVER = 'http://127.0.0.1:11434'
export const OLLAMA_PORT = '11434'

export function isOpenRouterURL (url) {
  return typeof url === 'string' && url.includes('openrouter.ai')
}

export function serverURLs (raw) {
  const url = (typeof raw === 'string' ? raw.trim() : '').replace(/\/+$/, '') || DEFAULT_SERVER
  if (isOpenRouterURL(url)) return { root: url, api: url.includes('/api/v1') ? url : `${url}/api/v1` }
  if (/\/v1$/i.test(url)) return { root: url.slice(0, -3), api: `${url.slice(0, -3)}/v1` }
  return { root: url, api: `${url}/v1` }
}

// An address PeerSky can send requests to: http or https, with a host.
export function isServerURL (raw) {
  try {
    const url = new URL(typeof raw === 'string' ? raw.trim() : '')
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

// Ollama on this computer, at its own port: the one server PeerSky offers to
// install when it cannot be reached.
export function isLocalOllama (raw) {
  try {
    const url = new URL(serverURLs(raw).root)
    const port = url.port || (url.protocol === 'https:' ? '443' : '80')
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && port === OLLAMA_PORT
  } catch {
    return false
  }
}
