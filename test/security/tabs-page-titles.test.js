// A page sets its own title, and the tabs page and Settings list titles with
// PeerSky's own preload, so a title must only ever be text there.

import { expect } from 'chai'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const TABS = readFileSync(path.join(ROOT, 'src', 'pages', 'static', 'js', 'tabs.js'), 'utf8')

describe('the tabs page', function () {
  const row = TABS.slice(TABS.indexOf('group.tabs.forEach'), TABS.indexOf('groupEl.appendChild(tabsWrap)'))

  it('shows a page title as text', function () {
    expect(row).to.contain('title.textContent = tab.title || tab.url')
    expect(row).to.not.contain('innerHTML')
  })
})
