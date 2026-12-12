// A custom search engine on the same site as a built-in one was refused as
// "already exists", whatever the rest of its address: a Kagi private link
// (kagi.com/search?token=...&q=%s) or DuckDuckGo with a region (&kl=in-en)
// could not be saved, as only the hostname was compared.

import { expect } from 'chai'
import { BUILTIN_SEARCH_ENGINES, isBuiltInSearchEngine } from '../src/search-engine.js'

describe('a custom search engine that copies a built-in one', function () {
  it('is refused for every built-in engine', function () {
    for (const template of Object.values(BUILTIN_SEARCH_ENGINES)) {
      expect(isBuiltInSearchEngine(template), template).to.equal(true)
    }
  })

  it('is refused when it only differs in www, letter case, http, the default port or a slash', function () {
    expect(isBuiltInSearchEngine('https://www.duckduckgo.com/?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('https://ecosia.org/search?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('https://KAGI.com/search?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('http://search.brave.com/search?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('https://duckduckgo.com?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('https://kagi.com/search/?q=%s')).to.equal(true)
    expect(isBuiltInSearchEngine('https://kagi.com:443/search?q=%s')).to.equal(true)
  })

  it('is refused with its query in another order, or without https://', function () {
    expect(isBuiltInSearchEngine('https://noai.duckduckgo.com/?q=%s&ia=web')).to.equal(true)
    expect(isBuiltInSearchEngine('kagi.com/search?q=%s')).to.equal(true)
  })
})

describe('a custom search engine on the same site as a built-in one', function () {
  it('is allowed when its address is not the built-in one', function () {
    expect(isBuiltInSearchEngine('https://kagi.com/search?token=abc123&q=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('https://duckduckgo.com/?q=%s&kl=in-en')).to.equal(false)
    expect(isBuiltInSearchEngine('https://search.brave.com/search?q=%s&source=web')).to.equal(false)
    expect(isBuiltInSearchEngine('https://www.startpage.com/do/search?q=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('https://www.ecosia.org/search?method=index&q=%s')).to.equal(false)
  })

  it('is allowed when it puts the query in another parameter', function () {
    expect(isBuiltInSearchEngine('https://duckduckgo.com/?query=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('https://kagi.com/search?q=%s&q=%s')).to.equal(false)
  })

  it('is allowed on another port or a P2P scheme', function () {
    expect(isBuiltInSearchEngine('https://kagi.com:8443/search?q=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('hyper://kagi.com/search?q=%s')).to.equal(false)
  })
})

describe('anything else typed as a custom search engine', function () {
  it('is not a built-in engine', function () {
    expect(isBuiltInSearchEngine('https://www.bing.com/search?q=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('https://duckduckgo.com.example.org/?q=%s')).to.equal(false)
    expect(isBuiltInSearchEngine('')).to.equal(false)
    expect(isBuiltInSearchEngine('http://')).to.equal(false)
    expect(isBuiltInSearchEngine(null)).to.equal(false)
    expect(isBuiltInSearchEngine(42)).to.equal(false)
  })
})
