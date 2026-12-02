// PeerSky's robot, the mark of Local AI: drawn for PeerSky, kept in one file,
// and used for every Local AI button. The robot of an icon set it replaced
// must not come back anywhere, a P2P app's copy included.

import { expect } from 'chai'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PAGES = fileURLToPath(new URL('../../src/pages/', import.meta.url))
const ROBOT = path.join(PAGES, 'static/assets/svg/robot.svg')
const SHARED = 'url("peersky://static/assets/svg/robot.svg")'
const source = (file) => readFileSync(path.join(PAGES, file), 'utf8')

// Pieces of the old robot's drawing, in any file that could draw it.
const OLD_ROBOT = ['M8.5 1.866a1 1 0 1 0-1 0V3h-2', '5.53 5.886a26.6 26.6 0 0 0 4.94 0', 'bi-robot']

function * pageFiles (dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'vendor', '.git'].includes(entry.name)) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) yield * pageFiles(file)
    else if (/\.(svg|css|html|m?js)$/.test(entry.name) && statSync(file).size < 1024 * 1024) yield file
  }
}

describe("PeerSky's robot", function () {
  it('is one colour that follows the text, on a 16 by 16 grid', function () {
    const svg = readFileSync(ROBOT, 'utf8')
    expect(svg).to.match(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">/)
    expect(svg.match(/<path /g)).to.have.length(1)
    expect(svg).not.to.match(/fill="#|stroke|class=|<style|<image/)
  })

  it('has taken the old robot\'s place everywhere, the P2P apps included', function () {
    const found = []
    for (const file of pageFiles(PAGES)) {
      const text = readFileSync(file, 'utf8')
      if (OLD_ROBOT.some((piece) => text.includes(piece))) found.push(path.relative(PAGES, file))
    }
    expect(found).to.deep.equal([])
  })

  it('is the one file every Local AI button draws', function () {
    expect(source('settings.html')).to.include('<img src="peersky://static/assets/svg/robot.svg" class="nav-icon"')
    expect(source('theme/home.css')).to.include('mask: url("peersky://static/assets/svg/robot.svg") no-repeat center / 22px 22px;')
    // P2PMD and PeerPad draw PeerSky's file rather than a copy of their own.
    expect(source('p2p/p2pmd/styles.css')).to.include(`mask: ${SHARED} center / contain no-repeat;`)
    expect(existsSync(path.join(PAGES, 'p2p/p2pmd/assets/svg/robot.svg'))).to.equal(false)
    expect(source('p2p/peerpad/styles.css')).to.include(`--icon-robot: ${SHARED};`)
  })
})

describe('the Local AI bar on the home page', function () {
  const css = source('theme/home.css')
  const rule = (selector) => {
    const start = css.indexOf(`\n${selector} {`)
    expect(start, selector).to.be.greaterThan(-1)
    return css.slice(start, css.indexOf('\n}', start))
  }

  it('sits on a soft shadow all round it, in every theme', function () {
    expect(rule('.ai-home-bar')).to.include('box-shadow: var(--ai-bar-shadow);')
    expect(rule('.ai-home-bar')).to.include('--ai-bar-shadow: 0 2px 6px rgba(0, 0, 0, 0.35), 0 4px 36px rgba(0, 0, 0, 0.6);')
    expect(css).to.include('--ai-bar-shadow: 0 2px 6px rgba(31, 42, 68, 0.2), 0 4px 36px rgba(31, 42, 68, 0.4);')
  })

  it('is the one thing in the middle of the page, so it is centred to the pixel', function () {
    expect(rule('.home-background')).to.match(/display: flex;\s+align-items: center;\s+justify-content: center;/)
    expect(rule('ai-home-bar')).not.to.match(/margin|left:|right:|transform|position/)
    // Everything else on the page sits on top, out of the bar's row.
    expect(rule('.peerbar')).to.match(/position: absolute;[\s\S]*left: 50%;\s+transform: translateX\(-50%\);/)
    expect(rule('.top-right-controls')).to.include('position: absolute;')
  })
})
