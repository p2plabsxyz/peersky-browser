export const BUILTIN_SEARCH_ENGINES = {
  duckduckgo_noai: 'https://noai.duckduckgo.com/?ia=web&q=%s',
  duckduckgo: 'https://duckduckgo.com/?q=%s',
  brave: 'https://search.brave.com/search?q=%s',
  ecosia: 'https://www.ecosia.org/search?q=%s',
  kagi: 'https://kagi.com/search?q=%s',
  startpage: 'https://www.startpage.com/sp/search?q=%s'
}

// A search template reduced to what makes it the same engine: the host (and a
// port that is not the default) without www., the path without a trailing
// slash and the query in any order. http:// and https:// are the same engine.
function searchTemplateKey (tpl) {
  // Try parsing the URL safely, adding https:// if missing
  let parsed
  try {
    parsed = new URL(tpl)
  } catch {
    try {
      parsed = new URL('https://' + tpl)
    } catch {
      return null // Not a valid URL at all
    }
  }

  const scheme = ['http:', 'https:'].includes(parsed.protocol) ? 'web:' : parsed.protocol
  const host = parsed.host.replace(/^www\./i, '').toLowerCase()
  const path = parsed.pathname.replace(/\/+$/, '')
  const query = [...parsed.searchParams]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .sort()
    .join('&')
  return `${scheme}//${host}${path}?${query}`
}

// The built-in engines never change, so their keys are worked out once
// instead of on every key press in the custom search field.
const BUILTIN_SEARCH_KEYS = new Set(Object.values(BUILTIN_SEARCH_ENGINES).map(searchTemplateKey))

// Only an exact copy of a built-in engine is one: a Kagi private link or
// DuckDuckGo with a region is on the same site but is a different engine.
export function isBuiltInSearchEngine (tpl) {
  if (typeof tpl !== 'string') return false

  const key = searchTemplateKey(tpl)
  if (!key) return false

  return BUILTIN_SEARCH_KEYS.has(key)
}

// With AI off, DuckDuckGo's AI answers go too: DuckDuckGo moves to its No AI
// search, and back when AI is on again, if it was AI off that moved it. An
// engine the person picks is left as it is: picking one sets searchEngineAI
// to whether AI is on then. searchEngineAI says what the engine was last set
// for: '' never (the same as 'on'), 'on', 'off', or 'moved' (off, and moved
// from DuckDuckGo). Returns the settings to change, {} for none.
export const AI_SEARCH_STATES = ['', 'on', 'off', 'moved']

export function searchEngineForAI ({ searchEngine, searchEngineAI } = {}, on) {
  const state = AI_SEARCH_STATES.includes(searchEngineAI) ? searchEngineAI : ''
  if (on) {
    if (state === 'on') return {}
    if (state === 'moved' && searchEngine === 'duckduckgo_noai') return { searchEngine: 'duckduckgo', searchEngineAI: 'on' }
    return { searchEngineAI: 'on' }
  }
  if (state === 'off' || state === 'moved') return {}
  if (searchEngine === 'duckduckgo') return { searchEngine: 'duckduckgo_noai', searchEngineAI: 'moved' }
  return { searchEngineAI: 'off' }
}
