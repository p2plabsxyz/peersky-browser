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
  const themes = source('theme/themes.css')
  const block = (text, selector) => {
    const start = text.indexOf(`\n${selector} {`)
    expect(start, selector).to.be.greaterThan(-1)
    return text.slice(start, text.indexOf('\n}', start))
  }
  const rule = (selector) => block(css, selector)

  // The bar's colours as its CSS works them out in one theme: the theme's
  // colours, the bar's own, and the light themes' over the dark ones.
  const LIGHT = ['light', 'cyan', 'green', 'yellow', 'violet']
  // No more specific than the bar's own rule, so less transparency and more
  // contrast reach the light themes too.
  const LIGHT_BAR = `:where(${LIGHT.map((theme) => `[data-theme="${theme}"]`).join(', ')}) .ai-home-bar`
  const WHITE = [255, 255, 255, 1]
  const BLACK = [0, 0, 0, 1]
  const props = (text) => Object.fromEntries([...text.matchAll(/^\s*(--[\w-]+): ([^;]+);/gm)].map((m) => [m[1], m[2]]))
  function palette (theme, more = '') {
    const vars = {
      ...props(block(themes, ':root')),
      ...(theme === 'dark' ? {} : props(block(themes, `[data-theme="${theme}"]`))),
      ...props(rule('.ai-home-bar')),
      ...(LIGHT.includes(theme) ? props(rule(LIGHT_BAR)) : {}),
      ...props(more)
    }
    return (name) => colour(vars[name], vars)
  }
  function colour (value, vars) {
    while (value.includes('var(')) value = value.replace(/var\((--[\w-]+)(?:, ([^()]+))?\)/g, (_, name, fallback) => vars[name] ?? fallback)
    const mix = value.match(/^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/)
    if (mix) {
      const [a, b, p] = [colour(mix[1], vars), colour(mix[3], vars), mix[2] / 100]
      return a.map((c, i) => c * p + b[i] * (1 - p))
    }
    if (/^#[0-9a-f]{6}$/i.test(value)) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).concat(1)
    const rgba = value.match(/^rgba\((.+)\)$/)
    expect(rgba, value).to.not.equal(null)
    return rgba[1].split(',').map(Number)
  }
  const over = ([r, g, b, a], back) => [r, g, b].map((c, i) => c * a + back[i] * (1 - a)).concat(1)
  const luminance = (rgb) => rgb.slice(0, 3)
    .map((c) => c / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }

  it('keeps its words 4.5:1 or more over any wallpaper, in every theme', function () {
    for (const theme of ['dark', 'transparent', ...LIGHT]) {
      const bar = palette(theme)
      // The glass over the brightest and the darkest picture there can be,
      // and the solid bar of less transparency and more contrast.
      const fills = [over(bar('--ai-bar-fill'), WHITE), over(bar('--ai-bar-fill'), BLACK), bar('--ai-bar-solid')]
      for (const fill of fills) {
        expect(contrast(bar('--ai-bar-text'), fill), `${theme} text`).to.be.at.least(4.5)
        expect(contrast(bar('--ai-bar-muted'), fill), `${theme} placeholder and robot`).to.be.at.least(4.5)
        expect(contrast(bar('--ai-bar-focus'), fill), `${theme} focus ring`).to.be.at.least(3)
      }
      expect(contrast(WHITE, bar('--ai-bar-accent')), `${theme} send arrow`).to.be.at.least(3)
      const more = palette(theme, block(css, '@media (prefers-contrast: more)'))
      expect(contrast(more('--ai-bar-muted'), more('--ai-bar-solid')), `${theme} placeholder with more contrast`).to.be.at.least(7)
    }
  })

  it('is frosted glass, solid when the system asks for less transparency or more contrast', function () {
    expect(rule('.ai-home-bar')).to.match(/background: var\(--ai-bar-fill\);\s+backdrop-filter: blur\(24px\) saturate\(140%\);/)
    for (const media of ['@media (prefers-reduced-transparency: reduce)', '@media (prefers-contrast: more)']) {
      expect(block(css, media), media).to.match(/background: var\(--ai-bar-solid\);\s+backdrop-filter: none;/)
    }
    expect(block(css, '@media (prefers-contrast: more)')).to.include('border: 2px solid var(--ai-bar-text);')
  })

  it('shows its edge on any picture, and a ring on its own glass while typing', function () {
    // A light line just inside the edge and a dark one just outside it.
    expect(rule('.ai-home-bar')).to.include('border: 1px solid var(--ai-bar-rim);')
    expect(rule('.ai-home-bar')).to.include('box-shadow: 0 0 0 1px var(--ai-bar-ring), var(--ai-bar-shadow);')
    expect(rule('.ai-home-bar:has(.ai-home-bar__input:focus)')).to.match(/outline: 2px solid var\(--ai-bar-focus\);\s+outline-offset: -2px;/)
    // High contrast would paint the robot and the arrow, both masks over a
    // background colour, in the background's own colour.
    expect(block(css, '@media (forced-colors: active)')).to.match(/forced-color-adjust: none;\s+background-color: CanvasText;/)
  })

  it('is the one thing in the middle of the page, so it is centred to the pixel', function () {
    expect(rule('.home-background')).to.match(/display: flex;\s+align-items: center;\s+justify-content: center;/)
    expect(rule('ai-home-bar')).not.to.match(/margin|left:|right:|transform|position/)
    // As wide as a long question, never the whole window.
    expect(rule('ai-home-bar')).to.include('width: min(600px, calc(100vw - 48px));')
    // Everything else on the page sits on top, out of the bar's row.
    expect(rule('.peerbar')).to.match(/position: absolute;[\s\S]*left: 50%;\s+transform: translateX\(-50%\);/)
    expect(rule('.top-right-controls')).to.include('position: absolute;')
  })
})
