/**
 * peersky://about is the only index of the browser's own pages, so it goes stale
 * the moment someone adds a page and forgets it. It had drifted to six entries
 * while nine more were reachable, including peersky://plan1, which nothing in
 * the tree links to at all.
 *
 * The peersky: handler serves any <name>.html or <name>/index.html under
 * src/pages, plus a few special routes, so that directory listing is the source
 * of truth for what has to appear on the page.
 */

import { expect } from 'chai'
import { readFileSync, readdirSync, existsSync, statSync } from 'fs'
import { glob } from 'fs/promises'
import path from 'path'

const PAGES = path.resolve('src/pages')
const about = readFileSync(path.join(PAGES, 'about.html'), 'utf8')

// Routes the handler answers without a file of their own.
const SPECIAL_ROUTES = ['history']

/**
 * Pages that must stay off the list, with the reason each one is unusable as a
 * destination. Anything else new has to be added to about.html.
 */
const NOT_A_DESTINATION = {
  index: 'the browser shell itself, so it would nest the whole UI inside a tab',
  error: 'reads its title and message from the query string, so it is stuck on "Loading Error Details..." when opened bare',
  'stat-display': 'the Peer Stat Display draws in a window of its own, with its own preload, so a tab opened on it stays blank'
}

const CHECK_PATHS = [p => p, p => p + '/index.html', p => p + '.html']

function servablePages () {
  const names = [...SPECIAL_ROUTES]
  for (const entry of readdirSync(PAGES, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.html')) {
      names.push(entry.name.replace(/\.html$/, ''))
    } else if (entry.isDirectory() && existsSync(path.join(PAGES, entry.name, 'index.html'))) {
      names.push(entry.name)
    }
  }
  return names.sort()
}

function listedPages () {
  return [...about.matchAll(/href="peersky:\/\/([^"/]+)"/g)].map(m => m[1])
}

describe('peersky://about lists the browser pages', function () {
  it('links every page the protocol serves', function () {
    const listed = new Set(listedPages())
    const missing = servablePages().filter(
      name => !listed.has(name) && !(name in NOT_A_DESTINATION)
    )
    expect(missing, `add these to src/pages/about.html: ${missing.join(', ')}`).to.deep.equal([])
  })

  it('leaves out the pages that are not destinations', function () {
    const listed = new Set(listedPages())
    for (const [name, why] of Object.entries(NOT_A_DESTINATION)) {
      expect(listed.has(name), `peersky://${name} is ${why}`).to.equal(false)
    }
  })

  it('only links pages that actually resolve', function () {
    for (const name of listedPages()) {
      if (SPECIAL_ROUTES.includes(name)) continue
      const resolved = CHECK_PATHS
        .map(c => path.join(PAGES, c(name)))
        .find(p => existsSync(p) && statSync(p).isFile())
      expect(resolved, `peersky://${name} resolves to no file under src/pages`).to.be.a('string')
    }
  })

  it('keeps the list alphabetical so it stays scannable', function () {
    const listed = listedPages()
    expect(listed).to.deep.equal([...listed].sort())
  })

  it('points at the peerchat status check', function () {
    expect(about).to.contain('hyper://chat/?action=net-status')
  })
})

// Settings, About links the privacy policy and terms on GitHub, so a renamed or
// missing file would only show up as a 404 in someone's browser.
describe('Settings, About links the privacy policy and terms', function () {
  const settings = readFileSync(path.join(PAGES, 'settings.html'), 'utf8')
  const aboutSection = settings.slice(settings.indexOf('id="about-section"'))
  const anchors = [...aboutSection.matchAll(/<a [^>]*>/g)].map(m => m[0])
  const DOCS = ['PRIVACY.md', 'TERMS.md']

  for (const file of DOCS) {
    it(`links ${file}, which exists`, function () {
      const href = `href="https://github.com/p2plabsxyz/peersky-browser/blob/main/${file}"`
      const link = anchors.find(a => a.includes(href))
      expect(link, `add a ${file} link to the About section of settings.html`).to.be.a('string')
      expect(link).to.contain('target="_blank"').and.to.contain('rel="noreferrer"')
      expect(existsSync(path.resolve(file)), `${file} is missing from the repository root`).to.equal(true)
    })
  }

  it('promises to read every report, with no deadline a small team could not keep', function () {
    for (const file of DOCS) {
      const text = readFileSync(path.resolve(file), 'utf8')
      expect(text, file).to.match(/we read every one\./)
      expect(text, file).to.not.match(/24 hours/)
    }
  })

  it('keeps the links between the documents pointing at files that exist', function () {
    for (const file of DOCS) {
      const text = readFileSync(path.resolve(file), 'utf8')
      for (const [, target] of text.matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g)) {
        expect(existsSync(path.resolve(target)), `${file} links to ${target}, which does not exist`).to.equal(true)
      }
    }
  })
})

// peersky://version's System Information was a list of empty fields: the page
// had no script and nothing to ask.
describe('peersky://version', function () {
  const version = readFileSync(path.join(PAGES, 'version.html'), 'utf8')
  const script = readFileSync(path.join(PAGES, 'static', 'js', 'version.js'), 'utf8')
  const preload = readFileSync(path.join(PAGES, 'unified-preload.js'), 'utf8')
  const main = readFileSync(path.resolve('src/main.js'), 'utf8')

  it('fills in every field from its script', function () {
    expect(version).to.contain('<script src="peersky://static/js/version.js" defer></script>')
    for (const [, id] of version.matchAll(/<span id="([^"]+)"><\/span>/g)) {
      expect(script, id).to.contain(`show('${id}', `)
    }
    expect(version).to.not.contain('TODO')
  })

  it('gets the paths on this computer, and no other page does', function () {
    expect(preload).to.contain("const isVersionPage = isPeerskyPage('version')")
    expect(preload).to.match(/if \(isVersionPage\) \{\s*contextBridge\.exposeInMainWorld\('peerskyVersion', \{\s*systemInfo: \(\) => ipcRenderer\.invoke\('version-system-info'\)/)
    expect(main).to.match(/ipcMain\.handle\('version-system-info', \(event\) => \{\s*assertCaller\(event, 'version'\)/)
  })
})

// docs/Testing.md went stale the same way: it said 291 tests across 9 suites,
// and test:llm 225 tests in about a second, when it ran 788 in about 25, and
// it named only some of the suites CI runs.
describe('docs/Testing.md', function () {
  const doc = readFileSync(path.resolve('docs/Testing.md'), 'utf8')
  const scripts = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')).scripts

  it('gives no count of tests, which every new test would make wrong', function () {
    expect(doc).to.not.match(/\b\d[\d,]* tests\b/)
  })

  it('names every suite CI runs', function () {
    const suites = scripts['test:ci'].split(/\s+/).filter((word) => !/^(node|test\/run-tests\.mjs)$/.test(word))
    expect(suites).to.include('llm')
    for (const suite of suites) expect(doc, suite).to.contain(`npm run test:${suite} `)
  })
})

// Sixteen test files ran in no CI job: test:ci runs only the suites it names,
// and a file no suite claimed ran only when every suite was asked for. The
// integration tests have a CI step of their own.
describe('the test files CI runs', function () {
  const scripts = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')).scripts
  // As test/run-tests.mjs reads a suite's files from its script.
  const SPEC_ARGS = /"([^"]+\.test\.js)"|'([^']+\.test\.js)'|(\S+\.test\.js)/g
  // Paths as glob gives them, with \ on Windows, compared with /.
  const posix = (file) => path.relative(process.cwd(), path.resolve(file)).split(path.sep).join('/')

  it('includes every test file, in a suite test:ci runs', async function () {
    const suites = scripts['test:ci'].split(/\s+/).filter((word) => !/^(node|test\/run-tests\.mjs)$/.test(word))
    const claimed = new Set()
    for (const suite of suites) {
      expect(scripts, `test:${suite}`).to.have.property(`test:${suite}`)
      for (const match of scripts[`test:${suite}`].matchAll(SPEC_ARGS)) {
        for await (const file of glob(match[1] || match[2] || match[3])) claimed.add(posix(file))
      }
    }
    const left = []
    for await (const file of glob('test/**/*.test.js')) {
      const rel = posix(file)
      if (!rel.startsWith('test/integration/') && !claimed.has(rel)) left.push(rel)
    }
    expect(claimed.size).to.be.above(100)
    expect(left.sort(), 'test files no suite in test:ci runs').to.deep.equal([])
  })
})
