import { expect } from 'chai'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import {
  historyLookupScript,
  historySitePrefix,
  lookupHistory,
  rankHistorySuggestions
} from '../src/history-suggestions.js'

// Typing "youtube" offered the last video watched there, not youtube.com.
describe('Address bar history suggestions', function () {
  const page = (url, title, timestamp) => ({ url, title, host: new URL(url).host, timestamp })

  it('reads what was typed as the start of a site name', function () {
    for (const typed of ['you', 'YouTube', 'www.you', 'https://www.you', 'you/']) {
      expect(historySitePrefix(typed), typed).to.equal(typed.toLowerCase().replace(/^https:\/\//, '').replace(/^www\./, '').replace(/\/$/, ''))
    }
    expect(historySitePrefix('youtube.com/watch')).to.equal(null)
    expect(historySitePrefix('two words')).to.equal(null)
    expect(historySitePrefix('  ')).to.equal(null)
  })

  it('puts the site first, as its home page, then its pages, then other matches', function () {
    const pages = [
      page('https://www.youtube.com/watch?v=b', 'Second video', 9),
      page('https://duckduckgo.com/?q=youtube+music', 'youtube music at DuckDuckGo', 8),
      page('https://www.youtube.com/watch?v=a', 'First video', 7),
      page('https://www.youtube.com/', 'YouTube', 6)
    ]
    const sites = [{ host: 'www.youtube.com', protocol: 'https:', visits: 40, latest: 9, title: 'YouTube' }]
    expect(rankHistorySuggestions('youtube', pages, sites).map((item) => item.url)).to.deep.equal([
      'https://www.youtube.com/',
      'https://www.youtube.com/watch?v=b',
      'https://www.youtube.com/watch?v=a',
      'https://duckduckgo.com/?q=youtube+music'
    ])
    expect(rankHistorySuggestions('youtube', pages, sites)[0]).to.deep.equal({
      url: 'https://www.youtube.com/', title: 'YouTube', host: 'www.youtube.com', timestamp: 9
    })
    // A path is past the site's name, so the pages stay as they came.
    expect(rankHistorySuggestions('youtube.com/watch', pages, sites)[0].url).to.equal('https://www.youtube.com/watch?v=b')

    // YouTube from a phone's address, and a site whose name only looks like one.
    const other = [
      { host: 'm.youtube.com', protocol: 'https:', visits: 3, latest: 5, title: '' },
      { host: 'mobile.de', protocol: 'https:', visits: 1, latest: 4, title: '' }
    ]
    expect(rankHistorySuggestions('youtube', [], other).map((item) => [item.url, item.title])).to.deep.equal([['https://m.youtube.com/', 'youtube.com']])
    expect(rankHistorySuggestions('mob', [], other).map((item) => item.url)).to.deep.equal(['https://mobile.de/'])

    // Opened last on a phone's address, but mostly at www: www is offered,
    // and its home page is not listed again further down.
    const both = [...sites, { host: 'm.youtube.com', protocol: 'https:', visits: 2, latest: 10, title: '' }]
    const found = rankHistorySuggestions('youtube', [page('https://m.youtube.com/', 'YouTube', 10), ...pages], both)
    expect(found.map((item) => item.url)).to.deep.equal([
      'https://www.youtube.com/',
      'https://www.youtube.com/watch?v=b',
      'https://www.youtube.com/watch?v=a',
      'https://duckduckgo.com/?q=youtube+music'
    ])
    expect(found[0].timestamp).to.equal(10)
  })

  it('puts the most visited site first, joins www with the bare name, and stops at eight', function () {
    const sites = [
      { host: 'google.com', protocol: 'https:', visits: 12, latest: 50, title: '' },
      { host: 'github.com', protocol: 'https:', visits: 9, latest: 40, title: 'GitHub' },
      { host: 'www.github.com', protocol: 'http:', visits: 9, latest: 30, title: '' },
      { host: 'gardens.example', protocol: 'hyper:', visits: 2, latest: 60, title: 'Gardens' },
      { host: 'gist.example', protocol: 'ftp:', visits: 99, latest: 70, title: '' }
    ]
    const pages = Array.from({ length: 12 }, (_, index) => page(`https://news.example/g-${index}`, `g ${index}`, index))
    const found = rankHistorySuggestions('g', pages, sites)
    expect(found.slice(0, 3).map((item) => [item.url, item.title])).to.deep.equal([
      ['https://github.com/', 'GitHub'],
      ['https://google.com/', 'google.com'],
      ['hyper://gardens.example/', 'Gardens']
    ])
    expect(found).to.have.length(8)
  })

  describe('in the History extension', function () {
    const entries = [
      { url: 'https://www.youtube.com/', title: 'YouTube', host: 'www.youtube.com', protocol: 'https:', timestamp: 1 },
      { url: 'https://www.youtube.com/watch?v=a', title: 'First video', host: 'www.youtube.com', protocol: 'https:', timestamp: 2 },
      { url: 'https://youtube.com/watch?v=b', title: 'Second video', host: 'youtube.com', protocol: 'https:', timestamp: 3 },
      { url: 'https://www.youtube.com/watch?v=a', title: 'First video', host: 'www.youtube.com', protocol: 'https:', timestamp: 4 },
      { url: 'https://yoga.example/', title: 'Yoga', host: 'yoga.example', protocol: 'https:', timestamp: 5 },
      { url: 'https://duckduckgo.com/?q=you', title: 'you at DuckDuckGo', host: 'duckduckgo.com', protocol: 'https:', timestamp: 6 }
    ].map((entry, index) => ({ ...entry, id: index + 1, search: `${entry.url} ${entry.title}` }))
    const ask = (query, scope, options) => lookupHistory({ query, prefix: historySitePrefix(query), pageLimit: 24, siteLimit: 30, ...options }, scope)

    it('counts the visits to each matching site and finds its home page title', async function () {
      const scope = fakeExtension(entries)
      const result = await ask('you', scope)
      // Newest first, and video a was watched again last.
      expect(result.pages.map((item) => item.url)).to.deep.equal([
        'https://duckduckgo.com/?q=you',
        'https://www.youtube.com/watch?v=a',
        'https://youtube.com/watch?v=b',
        'https://www.youtube.com/'
      ])
      expect(result.sites).to.deep.equal([
        { host: 'www.youtube.com', protocol: 'https:', visits: 3, latest: 4, title: 'YouTube' },
        { host: 'youtube.com', protocol: 'https:', visits: 1, latest: 3, title: '' }
      ])
      expect(rankHistorySuggestions('you', result.pages, result.sites).map((item) => item.url)).to.deep.equal([
        'https://www.youtube.com/',
        'https://www.youtube.com/watch?v=a',
        'https://youtube.com/watch?v=b',
        'https://duckduckgo.com/?q=you'
      ])
    })

    it('matches every word typed, in order and in any case, and a word found nowhere finds nothing', async function () {
      const scope = fakeExtension(entries)
      expect((await ask('YOUTUBE video', scope)).pages.map((item) => item.url)).to.deep.equal([
        'https://www.youtube.com/watch?v=a',
        'https://youtube.com/watch?v=b'
      ])
      expect((await ask('video youtube', scope)).pages).to.deep.equal([])
      expect(await ask('ghis', scope)).to.deep.equal({ pages: [], sites: [] })
      expect((await ask('c++ (you', scope)).pages).to.deep.equal([])
    })

    it('reads the database once, then only the visits added since', async function () {
      const scope = fakeExtension(entries.slice(0, 4))
      await ask('you', scope)
      expect(scope.reads).to.deep.equal([0])
      scope.add(entries.slice(4))
      const result = await ask('yo', scope)
      expect(scope.reads).to.deep.equal([0, 4])
      expect(result.pages[0].url).to.equal('https://duckduckgo.com/?q=you')
      expect(result.sites.map((site) => site.host)).to.deep.equal(['www.youtube.com', 'yoga.example', 'youtube.com'])
      expect(scope.counts).to.equal(0)
    })

    it('starts again when visits were deleted, seen when the address bar is focused', async function () {
      const scope = fakeExtension(entries)
      await ask('you', scope)
      scope.remove(1)
      expect(await ask('', scope, { check: true })).to.deep.equal({ pages: [], sites: [] })
      await scope.settled()
      expect(scope.counts).to.equal(1)
      const result = await ask('youtube', scope)
      expect(result.pages.map((item) => item.url)).to.not.include('https://www.youtube.com/')
      expect(result.sites[0]).to.include({ host: 'www.youtube.com', visits: 2, title: '' })

      const unchanged = fakeExtension(entries)
      await ask('you', unchanged, { check: true })
      await unchanged.settled()
      expect(unchanged.reads).to.deep.equal([0])
    })

    it('waits for the page to open its database', async function () {
      const scope = fakeExtension(entries)
      const { db } = scope
      delete scope.db
      setTimeout(() => { scope.db = db }, 120)
      expect((await ask('yoga', scope)).pages.map((item) => item.url)).to.deep.equal(['https://yoga.example/'])
    })

    it('runs as text, with nothing from this file', async function () {
      const scope = fakeExtension(entries)
      Object.assign(globalThis, { db: scope.db, IDBKeyRange: scope.IDBKeyRange })
      try {
        const result = await vm.runInThisContext(historyLookupScript('yo'))
        expect(result.error).to.equal(undefined)
        expect(result.sites.map((site) => site.host)).to.deep.equal(['www.youtube.com', 'yoga.example', 'youtube.com'])
        expect(await vm.runInThisContext(historyLookupScript('', { check: true }))).to.deep.equal({ pages: [], sites: [] })
      } finally {
        delete globalThis.db
        delete globalThis.IDBKeyRange
        delete globalThis.peerskyHistoryIndex
      }
    })
  })
})

describe('the history page the address bar searches in', function () {
  let ipc
  before(async function () {
    ipc = (await readFile(new URL('../src/extensions/extensions-ipc.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
  })

  // What is typed went to any extension with "history" in its name.
  it('is only the history that comes with PeerSky', function () {
    expect(ipc).to.contain("ext.enabled && ext.electronId && ext.name === 'peersky-history' &&")
    expect(ipc).to.contain("(ext.source === 'preinstalled' || ext.isSystem === true)")
    expect(ipc).to.not.match(/includes\('history'\)/)
  })

  it('is opened once, not slowed down while hidden, and closes with the last window that searched', function () {
    expect(ipc.match(/new BrowserWindow\(\{\s+width: 1,/g)).to.have.length(1)
    expect(ipc).to.contain('backgroundThrottling: false')
    expect(ipc).to.match(/if \(historyWindowOpening\) return historyWindowOpening/)
    expect(ipc).to.match(/sender\.once\('destroyed', \(\) => \{[\s\S]*?if \(!historyClients\.size\) closeHistoryPage\(\)/)
    expect(ipc).to.contain("win.webContents.on('render-process-gone', () => win.destroy())")
  })
})

// Just enough of the extension's page: its database as the idb library wraps
// it, over a plain array, noting where each read started and each count.
function fakeExtension (entries) {
  let rows = [...entries]
  const pending = []
  const IDBKeyRange = {
    lowerBound: (value, open) => ({ includes: (key) => (open ? key > value : key >= value), lower: value }),
    upperBound: (value, open) => ({ includes: (key) => (open ? key < value : key <= value) })
  }
  const scope = {
    IDBKeyRange,
    reads: [],
    counts: 0,
    db: {
      getAll: async (store, range, limit = Infinity) => {
        scope.reads.push(range.lower)
        return rows.filter((row) => range.includes(row.id)).slice(0, limit)
      },
      count: (store, range) => {
        scope.counts++
        const counted = Promise.resolve(rows.filter((row) => range.includes(row.id)).length)
        pending.push(counted)
        return counted
      }
    },
    add: (more) => { rows = [...rows, ...more] },
    remove: (id) => { rows = rows.filter((row) => row.id !== id) },
    settled: async () => {
      await Promise.all(pending)
      await scope.peerskyHistoryIndex.queue
    }
  }
  return scope
}
