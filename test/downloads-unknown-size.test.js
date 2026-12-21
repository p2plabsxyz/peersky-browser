// A download whose server sends no size showed "x MB / 0 B" over an empty bar,
// and the popup opened again a moment after it was closed, because such a
// download stays at 0% to the end (#262).

import { expect } from 'chai'
import { readFile } from 'fs/promises'
import vm from 'vm'
import { DownloadsPopup } from '../src/pages/static/js/downloads-popup.js'

const MB = 1024 * 1024

const progress = (fields) => ({ id: 'a', filename: 'file.zip', state: 'progressing', isPaused: false, isOrigin: true, received: 0, total: 0, percent: 0, ...fields })

// The popup with its DOM stubbed: show() counts, and the nav bar has a button.
function popup () {
  const p = Object.create(DownloadsPopup.prototype)
  p.activeDownloads = new Map()
  p.isVisible = false
  p.shown = 0
  p.show = () => { p.shown++; p.isVisible = true }
  p.hide = () => { p.isVisible = false }
  return p
}

// A row already on screen, whose parts record what they are set to.
function row (selectors) {
  const parts = Object.fromEntries(selectors.map((s) => [s, { style: {}, textContent: '', className: '' }]))
  return { parts, el: { querySelector: (s) => parts[s] } }
}

describe('downloads with no known size', function () {
  before(function () {
    globalThis.document = { querySelector: () => ({ shadowRoot: { querySelector: () => ({}) } }) }
  })
  after(function () {
    delete globalThis.document
  })

  describe('the downloads popup', function () {
    it('opens once, and stays closed after the user closes it', function () {
      const p = popup()
      p.handleProgress(progress({}))
      expect(p.shown).to.equal(1)
      p.hide()
      p.handleProgress(progress({ received: 1 * MB }))
      p.handleProgress(progress({ received: 2 * MB }))
      expect(p.shown).to.equal(1)
    })

    it('opens again for the next download', function () {
      const p = popup()
      p.handleProgress(progress({}))
      p.hide()
      p.handleProgress(progress({ id: 'b' }))
      expect(p.shown).to.equal(2)
    })

    it('still opens only in the window that started the download', function () {
      const p = popup()
      p.handleProgress(progress({ isOrigin: false }))
      expect(p.shown).to.equal(0)
    })

    it('shows only what has arrived', function () {
      const p = popup()
      const { parts, el } = row(['.dl-progress-fill', '.status-text', '.toggle-pause', '.ctrl-buttons'])
      p.popup = { querySelector: () => ({ querySelector: () => el }) }
      p.updateSingleDownloadUI(progress({ received: 11.7 * MB }))
      expect(parts['.status-text'].textContent).to.equal('11.7 MB')
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill unknown')
      expect(parts['.dl-progress-fill'].style.width).to.equal('100%')
    })

    it('still shows the total when it is known', function () {
      const p = popup()
      const { parts, el } = row(['.dl-progress-fill', '.status-text', '.toggle-pause', '.ctrl-buttons'])
      p.popup = { querySelector: () => ({ querySelector: () => el }) }
      p.updateSingleDownloadUI(progress({ received: 1 * MB, total: 4 * MB, percent: 25 }))
      expect(parts['.status-text'].textContent).to.equal('1 MB / 4 MB')
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill progressing')
      expect(parts['.dl-progress-fill'].style.width).to.equal('25%')
    })

    it('stops the moving bar when paused', function () {
      const p = popup()
      const { parts, el } = row(['.dl-progress-fill', '.status-text', '.toggle-pause', '.ctrl-buttons'])
      p.popup = { querySelector: () => ({ querySelector: () => el }) }
      p.updateSingleDownloadUI(progress({ received: 1 * MB, isPaused: true }))
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill paused')
    })

    it('fills the bar when it finishes', function () {
      const p = popup()
      const { parts, el } = row(['.dl-progress-fill', '.status-text', '.toggle-pause', '.ctrl-buttons'])
      p.popup = { querySelector: () => ({ querySelector: () => el }) }
      p.updateSingleDownloadUI(progress({ received: 11.7 * MB, state: 'completed' }))
      expect(parts['.status-text'].textContent).to.equal('Completed')
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill completed')
      expect(parts['.dl-progress-fill'].style.width).to.equal('100%')
    })
  })

  describe('the downloads page', function () {
    let DownloadBox
    before(async function () {
      const source = await readFile(new URL('../src/pages/static/js/downloads.js', import.meta.url), 'utf8')
      vm.runInNewContext(source, {
        HTMLElement: class {},
        customElements: { define: (name, cls) => { DownloadBox = cls } },
        window: {}
      })
    })

    function show (dl) {
      const box = Object.create(DownloadBox.prototype)
      box.escapeHtml = (text) => text
      const { parts, el } = row(['.dl-percent', '.dl-progress-fill', '.dl-status-text', '.toggle-pause', '.dl-controls'])
      box.shadowRoot = { querySelector: () => ({ querySelector: () => el }) }
      box.updateSingleActiveDownload(dl)
      return parts
    }

    it('shows what has arrived and no percent', function () {
      const parts = show(progress({ received: 11.7 * MB }))
      expect(parts['.dl-status-text'].textContent).to.equal('11.7 MB')
      expect(parts['.dl-percent'].textContent).to.equal('')
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill unknown')
      expect(parts['.dl-progress-fill'].style.width).to.equal('100%')
    })

    it('still shows the total and percent when the size is known', function () {
      const parts = show(progress({ received: 1 * MB, total: 4 * MB, percent: 25 }))
      expect(parts['.dl-status-text'].textContent).to.equal('1 MB / 4 MB')
      expect(parts['.dl-percent'].textContent).to.equal('25%')
      expect(parts['.dl-progress-fill'].style.width).to.equal('25%')
    })

    it('fills the bar when it finishes', function () {
      const parts = show(progress({ received: 11.7 * MB, state: 'completed' }))
      expect(parts['.dl-status-text'].textContent).to.equal('Done')
      expect(parts['.dl-progress-fill'].className).to.equal('dl-progress-fill completed')
      expect(parts['.dl-progress-fill'].style.width).to.equal('100%')
    })
  })
})
