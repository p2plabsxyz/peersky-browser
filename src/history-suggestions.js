// Address bar suggestions from the PeerSky History extension.
//
// Typing "youtube" offered the last video watched there, a whole address,
// where other browsers offer youtube.com. A site whose name starts with what
// was typed now comes first, as its home page, the most visited site before
// the others. Pages on those sites follow, then anything else that matches,
// newest first. Shared in spirit with the phone (app/history/browser-history.mjs).

export const MAX_HISTORY_SUGGESTIONS = 8
// Pages to read before sorting, so pages on a matching site can go ahead of
// newer pages that only mention it.
const PAGE_LOOKUP = 24
const SITE_LOOKUP = 30

// What was typed, as the start of a site's name: "https://www.you" is "you".
// Anything with a path or a space in it is not a site name.
export function historySitePrefix (query) {
  const value = String(query || '').trim().toLowerCase()
    .replace(/^(?:https?|hyper):\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '')
  return value && !/[\s/?#]/.test(value) ? value : null
}

// www.youtube.com, m.youtube.com and youtube.com are one site. mobile.de
// keeps its name: what is left has to be a name too.
function siteName (host) {
  const name = String(host || '').toLowerCase()
  const rest = name.replace(/^(?:www|m|mobile)\./, '')
  return rest !== name && rest.includes('.') ? rest : name
}

function hostOf (url) {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function rankHistorySuggestions (query, pages = [], sites = [], limit = MAX_HISTORY_SUGGESTIONS) {
  const prefix = historySitePrefix(query)
  const byName = new Map()

  for (const site of prefix ? sites : []) {
    const name = siteName(site?.host)
    if (!name || !name.startsWith(prefix) || !/^(?:https?|hyper):$/.test(site.protocol)) continue
    const variant = {
      url: `${site.protocol}//${site.host}/`,
      host: site.host,
      visits: Number(site.visits) || 0,
      latest: Number(site.latest) || 0,
      title: site.title || ''
    }
    if (byName.has(name)) byName.get(name).push(variant)
    else byName.set(name, [variant])
  }

  const homes = [...byName].map(([name, variants]) => {
    // One site under www, m or neither, over http or https: the address used
    // most is the one offered.
    const [home] = [...variants].sort((a, b) => b.visits - a.visits || b.latest - a.latest)
    const latest = Math.max(...variants.map((variant) => variant.latest))
    return {
      visits: variants.reduce((sum, variant) => sum + variant.visits, 0),
      latest,
      suggestion: {
        url: home.url,
        title: home.title || variants.find((variant) => variant.title)?.title || name,
        host: home.host,
        timestamp: latest
      }
    }
  })
    .sort((a, b) => b.visits - a.visits || b.latest - a.latest)
    .map((site) => site.suggestion)

  // A home page under any of its addresses is already offered as the site.
  const seen = new Set([...byName.values()].flat().map((variant) => variant.url))
  const sitePages = []
  const otherPages = []
  for (const page of pages) {
    if (!page?.url || seen.has(page.url)) continue
    seen.add(page.url)
    const onSite = byName.has(siteName(page.host || hostOf(page.url)))
    ;(onSite ? sitePages : otherPages).push(page)
  }

  return [...homes, ...sitePages, ...otherPages].slice(0, limit)
}

// The script run in the History extension's own page, where its database is.
// Kept as a function so it is real code, and sent as text. An empty query
// only gets the page ready, and checks for visits deleted since.
export function historyLookupScript (query, { check = false } = {}) {
  const options = {
    query,
    prefix: historySitePrefix(query),
    pageLimit: PAGE_LOOKUP,
    siteLimit: SITE_LOOKUP,
    check
  }
  return `(${lookupHistory.toString()})(${JSON.stringify(options)})`
}

// Runs inside the extension, so it uses nothing from this file. Visits are
// read into memory once, one entry per address, and each search reads only
// the visits added since. Deleted visits show as a smaller count.
export async function lookupHistory ({ query, prefix, pageLimit, siteLimit, check }, scope = globalThis) {
  const CHUNK = 5000
  try {
    // view.js opens the database as the page loads.
    for (let waited = 0; !scope.db && waited < 5000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const db = scope.db
    if (!db) return { error: 'History is not open' }

    const index = scope.peerskyHistoryIndex || (scope.peerskyHistoryIndex = { queue: Promise.resolve() })
    const reset = () => Object.assign(index, { lastId: 0, rows: 0, pages: new Map(), hosts: new Map(), order: null })
    if (!index.pages) reset()
    const serial = (task) => {
      const run = index.queue.then(task)
      index.queue = run.catch(() => {})
      return run
    }
    const readNew = async () => {
      for (;;) {
        const rows = await db.getAll('navigated', scope.IDBKeyRange.lowerBound(index.lastId, true), CHUNK)
        for (const row of rows) {
          if (typeof row.url !== 'string') continue
          const timestamp = Number(row.timestamp) || 0
          const title = row.title || ''
          const page = index.pages.get(row.url)
          if (!page) {
            index.pages.set(row.url, { url: row.url, title, host: row.host || '', timestamp, text: `${row.url} ${title}`.toLowerCase() })
          } else if (timestamp >= page.timestamp) {
            page.timestamp = timestamp
            if (title && title !== page.title) Object.assign(page, { title, text: `${row.url} ${title}`.toLowerCase() })
          }
          if (row.host) {
            const site = index.hosts.get(row.host) || { host: row.host, visits: 0 }
            Object.assign(site, { protocol: row.protocol, visits: site.visits + 1, latest: timestamp })
            index.hosts.set(row.host, site)
          }
        }
        if (rows.length) {
          index.lastId = rows[rows.length - 1].id
          index.rows += rows.length
          index.order = null
        }
        if (rows.length < CHUNK) return
      }
    }

    await serial(readNew)
    if (check) {
      const { lastId, rows } = index
      db.count('navigated', scope.IDBKeyRange.upperBound(lastId)).then((total) => {
        if (total !== rows) serial(() => { reset(); return readNew() })
      }).catch(() => {})
    }
    if (!query) return { pages: [], sites: [] }

    // Every word typed, in the order typed, as the extension's own search does.
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (text) => {
      let at = 0
      for (const word of words) {
        const found = text.indexOf(word, at)
        if (found === -1) return false
        at = found + word.length
      }
      return true
    }
    if (!index.order) index.order = [...index.pages.values()].sort((a, b) => b.timestamp - a.timestamp)
    const pages = []
    for (const page of index.order) {
      if (!matches(page.text)) continue
      pages.push({ url: page.url, title: page.title, host: page.host, timestamp: page.timestamp })
      if (pages.length >= pageLimit) break
    }

    const sites = []
    if (prefix) {
      const starts = [prefix, `www.${prefix}`, `m.${prefix}`, `mobile.${prefix}`]
      for (const site of index.hosts.values()) {
        if (starts.some((start) => site.host.startsWith(start))) sites.push(site)
      }
      sites.sort((a, b) => b.visits - a.visits || b.latest - a.latest).splice(siteLimit)
    }
    return {
      pages,
      sites: sites.map(({ host, protocol, visits, latest }) => ({
        host, protocol, visits, latest, title: index.pages.get(`${protocol}//${host}/`)?.title || ''
      }))
    }
  } catch (error) {
    console.error('[peersky-history] Search error:', error)
    return { error: error.message || 'Search failed' }
  }
}
