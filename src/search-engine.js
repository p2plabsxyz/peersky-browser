export const BUILTIN_SEARCH_ENGINES = {
  duckduckgo_noai: 'https://noai.duckduckgo.com/?ia=web&q=%s',
  duckduckgo: 'https://duckduckgo.com/?q=%s',
  brave: 'https://search.brave.com/search?q=%s',
  ecosia: 'https://www.ecosia.org/search?q=%s',
  kagi: 'https://kagi.com/search?q=%s',
  startpage: 'https://www.startpage.com/sp/search?q=%s'
}

export function isBuiltInSearchEngine (tpl) {
  if (typeof tpl !== 'string') return false

  // Try parsing the URL safely, adding https:// if m520issing
  let parsed
  try {
    parsed = new URL(tpl)
  } catch {
    try {
      parsed = new URL('https://' + tpl)
    } catch {
      return false // Not a valid URL at all
    }
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()

  // Normalize for comparison (so "www.duckduckgo.com" → "duckduckgo.com")
  return Object.values(BUILTIN_SEARCH_ENGINES).some((engineUrl) => {
    try {
      const engineHost = new URL(engineUrl).hostname.replace(/^www\./i, '').toLowerCase()
      return host === engineHost
    } catch {
      return false
    }
  })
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
