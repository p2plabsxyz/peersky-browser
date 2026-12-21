// A tab group stays together in the strip: its header, then all its tabs,
// where the group's first tab is. The rules live in tab-group-layout.js so
// they can be checked here without a DOM; tab-bar.js applies them.
import { describe, it } from 'mocha'
import { expect } from 'chai'
import { readFile } from 'fs/promises'
import vm from 'node:vm'

await import('../src/pages/tab-group-layout.js')
await import('../src/pages/tab-group-colors.js')
const { arrangeStrip, groupForDrop } = globalThis.TabGroupLayout
const colors = globalThis.TabGroupColors
// Windows checks the repo out with CRLF line endings, and some checks below
// span a line break.
const source = async (file) => (await readFile(new URL(file, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const tabBar = await source('../src/pages/tab-bar.js')
const page = await source('../src/pages/index.html')

const shown = (entries) => entries.map(e => e.type === 'header' ? `[${e.groupId}]` : e.id).join(' ')

describe('keeping a tab group together', function () {
  it('puts a tab added to a group under it, wherever the tab was', function () {
    const tabs = [{ id: 'a', groupId: 'g' }, { id: 'b', groupId: 'g' }, { id: 'c' }, { id: 'd' }, { id: 'e', groupId: 'g' }]
    expect(shown(arrangeStrip(tabs, ['g']))).to.equal('[g] a b e c d')
  })

  it('moves a tab taken out of a group past it', function () {
    const tabs = [{ id: 'a', groupId: 'g' }, { id: 'x' }, { id: 'b', groupId: 'g' }]
    expect(shown(arrangeStrip(tabs, ['g']))).to.equal('[g] a b x')
  })

  it('keeps each group where its first tab is and other tabs in their order', function () {
    const tabs = [{ id: 'x' }, { id: 'h1', groupId: 'h' }, { id: 'a', groupId: 'g' }, { id: 'y' }, { id: 'b', groupId: 'g' }, { id: 'h2', groupId: 'h' }]
    expect(shown(arrangeStrip(tabs, new Set(['g', 'h'])))).to.equal('x [h] h1 h2 [g] a b y')
  })

  it('ignores a group that no longer exists', function () {
    expect(shown(arrangeStrip([{ id: 'a', groupId: 'gone' }, { id: 'b' }], []))).to.equal('a b')
  })

  it('keeps a split pair side by side', function () {
    const tabs = [{ id: 'l', groupId: 'g', pairWith: 'r' }, { id: 'x' }, { id: 'r' }]
    expect(shown(arrangeStrip(tabs, ['g']))).to.equal('[g] l r x')
  })
})

describe('dropping a tab near a group', function () {
  const header = { type: 'header', groupId: 'g' }
  const inGroup = { type: 'tab', groupId: 'g' }
  const loose = { type: 'tab', groupId: null }

  it('joins the group when dropped under its header', function () {
    expect(groupForDrop(header, inGroup, null)).to.equal('g')
  })

  it('joins the group when dropped between two of its tabs', function () {
    expect(groupForDrop(inGroup, inGroup, null)).to.equal('g')
  })

  it('stays out when dropped straight after a group it was not in', function () {
    expect(groupForDrop(inGroup, loose, null)).to.equal(null)
    expect(groupForDrop(inGroup, null, null)).to.equal(null)
  })

  it('stays in when moved to the end of its own group', function () {
    expect(groupForDrop(inGroup, loose, 'g')).to.equal('g')
  })

  it('leaves its group when dropped among loose tabs or above a header', function () {
    expect(groupForDrop(loose, loose, 'g')).to.equal(null)
    expect(groupForDrop(loose, header, 'g')).to.equal(null)
    expect(groupForDrop(null, header, 'g')).to.equal(null)
  })
})

describe('the strip uses those rules', function () {
  it('loads them before the tab bar', function () {
    expect(page.indexOf('./tab-group-layout.js')).to.be.greaterThan(-1)
    expect(page.indexOf('./tab-group-layout.js')).to.be.lessThan(page.indexOf('./tab-bar.js'))
  })

  it('puts groups back together after a drop, an add, a removal and a restore', function () {
    const settle = tabBar.slice(tabBar.indexOf('  settleDrag () {'), tabBar.indexOf('  // Split View Divider Drag Handlers'))
    expect(settle).to.contain('TabGroupLayout.groupForDrop(prev, next, from)')
    expect(settle).to.contain('this.normalizeGroupLayout()')
    const add = tabBar.slice(tabBar.indexOf('  addTabsToGroupAcrossWindows ('), tabBar.indexOf('  animateTabReorder ('))
    expect(add.match(/this\.normalizeGroupLayout\(\)/g)).to.have.length(2)
    expect(add).to.contain('this.saveTabsState()')
    expect(tabBar).to.match(/case 'remove-from-group':\s*for \(const id of this\.tabsToActOn\(tabId\)\) this\.removeTabFromGroup\(id\)\s*\/\/[^\n]*\n\s*this\.normalizeGroupLayout\(\)/)
    expect(tabBar).to.contain("// Older versions could save a group's tabs apart; this puts them back.\n    this.normalizeGroupLayout()")
  })

  it('drags a group by its header, not from its buttons, and never off the strip', function () {
    const down = tabBar.slice(tabBar.indexOf('  handlePointerDown (e) {'), tabBar.indexOf('  handlePointerMove (e) {'))
    expect(down).to.contain("e.target.closest('.tab-group-toggle, .tab-group-edit, .tab-group-close')")
    expect(down).to.contain('this.dragGroupId = groupId')
    const move = tabBar.slice(tabBar.indexOf('  handlePointerMove (e) {'), tabBar.indexOf('  handlePointerUp (e) {'))
    // rects[lead] is the tab in the hand: the first, unless picked tabs travel together.
    expect(move).to.contain('if (!this.dragGroupId) this.startDragPreview(rects[lead])')
    expect(move).to.match(/if \(this\.dragGroupId\) \{\s*this\.isOutsideContainer = false/)
    expect(move).to.contain('this.dragGroupId ? this.groupDropTargets() : this.tabDropTargets()')
  })
})

describe('dragging in the strip', function () {
  it('never lets the browser start its own drag, which cancelled a slow one', function () {
    expect(tabBar).to.contain('tab.draggable = false')
    expect(tabBar).to.not.contain('tab.draggable = true')
    expect(tabBar).to.contain("this.tabContainer.addEventListener('dragstart', (e) => e.preventDefault())")
  })
})

// The list of groups beside a tab's menu closed only when a group was picked,
// so after Add to new group or a click anywhere else it stayed on screen.
describe('the Add to group list', function () {
  const start = tabBar.indexOf('  showAddToGroupSubmenu (tabIds, anchor, groups, closeMenu) {')
  const show = tabBar.slice(start, tabBar.indexOf('\n  }\n', start))

  it('closes on a press outside it, Escape, or leaving the window', function () {
    expect(show).to.contain("document.addEventListener('pointerdown', closeOnPointerOutside, true)")
    expect(show).to.contain('if (!submenu.contains(e.target)) close()')
    expect(show).to.contain("if (e.key === 'Escape') close()")
    expect(show).to.contain("window.addEventListener('blur', close)")
  })

  it('takes its listeners away when it closes, and closes after a group is picked', function () {
    const close = show.slice(show.indexOf('const close = () => {'), show.indexOf('\n    }\n', show.indexOf('const close = () => {')))
    expect(close).to.contain('submenu.remove()')
    expect(close).to.contain("document.removeEventListener('pointerdown', closeOnPointerOutside, true)")
    expect(close).to.contain("document.removeEventListener('keydown', closeOnEscape, true)")
    expect(close).to.contain("window.removeEventListener('blur', close)")
    expect(show).to.match(/this\.addTabsToGroupAcrossWindows\(tabIds, groupId\)\s+close\(\)\s+closeMenu\(\)/)
  })

  it('goes away when it opens again or another tab or group menu opens', function () {
    expect(show).to.contain('this.closeAddToGroupSubmenu()')
    for (const menu of ['  async showTabContextMenu (event, tabId) {', '  showGroupContextMenu (event, groupId) {']) {
      const at = tabBar.indexOf(menu)
      expect(tabBar.slice(at, tabBar.indexOf('\n  }\n', at))).to.contain('this.closeAddToGroupSubmenu()')
    }
  })
})

// Five shades per theme, and the same five in every group made: a group can
// have any colour now, and the list of groups shows each group's own.
describe('a tab group colour', function () {
  it('is one of the theme shades or #rrggbb, and nothing else', function () {
    for (const shade of colors.THEME_COLORS) expect(colors.groupColor(shade)).to.equal(shade)
    expect(colors.groupColor('#3366CC')).to.equal('#3366cc')
    // Older versions kept colours like this one.
    expect(colors.groupColor('#FF5733')).to.equal('#ff5733')
    for (const other of ['red', '#fff', '#12345', '#1234567', 'var(--anything)', 'rgb(1, 2, 3)', '#ff0000; background: url(https://example.com/x)', 'url(x)', '', null, undefined, 7, {}]) {
      expect(colors.groupColor(other), String(other)).to.equal(null)
    }
  })

  it('keeps its hue, made only as light or dark as the theme needs', function () {
    expect(colors.shownColor('#3366cc')).to.equal('oklch(from #3366cc clamp(var(--tab-group-min-l, 0), l, var(--tab-group-max-l, 1)) c h)')
    expect(colors.shownColor(colors.THEME_COLORS[2])).to.equal(colors.THEME_COLORS[2])
    expect(colors.shownColor('url(x)')).to.equal(colors.THEME_COLORS[0])
  })

  it('starts as a shade no group has yet', function () {
    expect(colors.nextColor([])).to.equal(colors.THEME_COLORS[0])
    expect(colors.nextColor([colors.THEME_COLORS[0], '#123456', colors.THEME_COLORS[1]])).to.equal(colors.THEME_COLORS[2])
    expect(colors.THEME_COLORS).to.include(colors.nextColor(colors.THEME_COLORS))
  })

  it('reads a computed colour back as #rrggbb for the picker', function () {
    expect(colors.toHex('rgb(59, 130, 246)')).to.equal('#3b82f6')
    expect(colors.toHex('rgba(255, 255, 255, 0.5)')).to.equal('#ffffff')
    expect(colors.toHex('oklch(0.5 0.1 200)')).to.equal(null)
    expect(colors.toHex('')).to.equal(null)
  })

  it('is loaded before the tab bar, which paints every group colour through it', function () {
    expect(page.indexOf('./tab-group-colors.js')).to.be.greaterThan(-1)
    expect(page.indexOf('./tab-group-colors.js')).to.be.lessThan(page.indexOf('./tab-bar.js'))
    expect(tabBar.match(/setProperty\('--group-color'/g)).to.have.length(1)
    expect(tabBar).to.not.contain('this.groupColors')
    for (const entry of [
      'color: groupColorOf(groupData.color)',
      'group.color = groupColorOf(properties.color)',
      'color: groupColorOf(properties.color)',
      'color: groupColorOf(targetGroup.color)'
    ]) expect(tabBar).to.contain(entry)
  })

  it('stays on a closed group\'s tabs, which came back grey when it was opened', function () {
    const refresh = tabBar.slice(tabBar.indexOf('  refreshGroupStyles () {'), tabBar.indexOf('  // Show dialog to edit group name and color'))
    expect(refresh).to.not.contain("removeProperty('--group-color')")
    expect(refresh).to.contain('paintGroupColor(tabElement, group.color)')
  })

  it('shows as a dot of its own in the Add to group list, never a tinted menu icon', function () {
    const show = tabBar.slice(tabBar.indexOf('  showAddToGroupSubmenu ('), tabBar.indexOf('  // Add tabs to a group that might be in another window'))
    expect(show).to.contain("dot.className = 'group-color-dot'")
    expect(show).to.contain('paintGroupColor(dot, group.color)')
    expect(show).to.contain('name.textContent = group.name')
    expect(show).to.not.contain('innerHTML')
  })

  it('can be any colour from the group editor', function () {
    const dialog = tabBar.slice(tabBar.indexOf('  showGroupEditDialog (groupId'), tabBar.indexOf('  // Show context menu for a group header'))
    expect(dialog).to.contain('<input type="color" aria-label="Custom color">')
    expect(dialog).to.match(/picker\.addEventListener\('input', \(\) => \{\s+useOwnColor\(picker\.value\.toLowerCase\(\)\)\s+pick\(custom\)/)
  })
})

describe('the groups a tab can be added to', function () {
  const method = tabBar.slice(tabBar.indexOf('  getAllTabGroups (openWindowIds = null) {'), tabBar.indexOf('  // Serialize in-memory state'))
  const run = (stored, local, open) => {
    const context = { stored, groupColorOf: (color) => colors.groupColor(color) || colors.THEME_COLORS[0] }
    vm.runInNewContext(`class Bar {\n${method}\n}; this.Bar = Bar`, context)
    const bar = new context.Bar()
    Object.assign(bar, { windowId: 'w1', tabGroups: new Map(local.map(group => [group.id, group])), loadAllPersistedTabs: () => stored })
    return [...bar.getAllTabGroups(open).values()].map(group => `${group.id}:${group.name}:${group.color}`)
  }
  const stored = {
    w1: { tabGroups: [{ id: 'a', name: 'Old name', color: colors.THEME_COLORS[0] }] },
    w2: { tabGroups: [{ id: 'b', name: 'Work', color: '#ABCDEF' }, { id: 'a', name: 'Copy', color: '#000000' }] },
    closed: { tabGroups: [{ id: 'c', name: 'Gone', color: 'url(x)' }] }
  }

  it('are this window\'s as they are now, then the other open windows\' groups', function () {
    expect(run(stored, [{ id: 'a', name: 'Reading', color: '#112233' }], ['w1', 'w2'])).to.deep.equal([
      'a:Reading:#112233',
      'b:Work:#abcdef'
    ])
  })

  it('include every stored window when it is not known which are open, and survive nothing stored', function () {
    expect(run(stored, [], null)).to.deep.equal(['b:Work:#abcdef', 'a:Copy:#000000', `c:Gone:${colors.THEME_COLORS[0]}`])
    expect(run(null, [], ['w1'])).to.deep.equal([])
  })
})

describe('the group editor', function () {
  it('treats only a group just made as new, so Cancel never deletes an unnamed one', function () {
    const dialog = tabBar.slice(tabBar.indexOf('  showGroupEditDialog (groupId'), tabBar.indexOf('  // Show context menu for a group header'))
    expect(dialog).to.contain('showGroupEditDialog (groupId, isNewGroup = false) {')
    expect(dialog).to.not.contain('!group.name')
    const calls = [...tabBar.matchAll(/this\.showGroupEditDialog\(([^)]*)\)/g)].map(m => m[1])
    expect(calls.filter(args => args.endsWith(', true'))).to.deep.equal(['groupId, true'])
    const create = tabBar.slice(tabBar.indexOf('  createTabGroup (tabIds'), tabBar.indexOf('    return groupId', tabBar.indexOf('  createTabGroup (tabIds')))
    expect(create).to.contain('this.showGroupEditDialog(groupId, true)')
  })
})
