// Cmd-click (Ctrl-click off macOS) picked one tab, so dragging tabs into a
// new window only ever took one. Tabs can be picked together now, and travel
// together: within the strip, into a window of their own, or onto another.
import { describe, it } from 'mocha'
import { expect } from 'chai'
import { readFile } from 'fs/promises'
import vm from 'node:vm'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const tabBar = await read('src/pages/tab-bar.js')
const windows = await read('src/window-manager.js')
const renderer = await read('src/renderer.js')
const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

describe('picking several tabs', function () {
  const click = between(tabBar, '  handleTabClick (tabId, e) {', '  toggleTabSelection (tabId) {')

  it('adds with Cmd on macOS and Ctrl elsewhere, ranges with Shift, and starts over on a plain click', function () {
    expect(tabBar).to.contain("tab.addEventListener('click', (e) => this.handleTabClick(tabId, e))")
    expect(click).to.contain("const adds = process.platform === 'darwin' ? e.metaKey : e.ctrlKey")
    expect(click).to.contain('if (adds) return this.toggleTabSelection(tabId)')
    expect(click).to.contain('if (e.shiftKey) return this.selectTabRange(tabId)')
    // Not straight after a drag, whose closing click would drop the picks.
    expect(click).to.contain('if (Date.now() - (this.dragEndedAt || 0) > 300) this.clearTabSelection()')
  })

  it('always includes the tab on screen, and lets go of closed or moved tabs', function () {
    expect(between(tabBar, '  toggleTabSelection (tabId) {', '  selectTabRange (tabId) {')).to.contain('else if (tabId !== this.activeTabId) this.selectedTabIds.delete(tabId)')
    expect(between(tabBar, '  selectTab (tabId, isNewTab = false) {', 'const currentActive')).to.contain('if (this.selectedTabIds?.size && !this.selectedTabIds.has(tabId)) this.clearTabSelection()')
    expect(between(tabBar, '  detachTab (tabId', '  moveTabToNewWindow (tabId) {')).to.contain('this.selectedTabIds.delete(tabId)')
    expect(between(tabBar, '  closeTab (tabId) {', '    // If we closed the active tab')).to.contain('this.selectedTabIds.delete(tabId)')
  })
})

// Dragged while its first page was still loading, a tab arrived in the other
// window blank: its history held only an empty entry, and that is what the
// other window restored, over the address it was opening.
describe('moving a tab that has not loaded yet', function () {
  it('sends its address rather than a history with no page in it', function () {
    const detach = between(tabBar, '  detachTab (tabId', '  moveTabToNewWindow (tabId) {')
    const check = "if (navigation && !navigation.entries?.some(entry => entry.url && entry.url !== 'about:blank')) navigation = null"
    expect(detach).to.contain(check)
    expect(detach.indexOf(check)).to.be.above(detach.indexOf("navigation = ipcRenderer.sendSync('get-tab-navigation'"))
    expect(detach).to.contain('return { url: tab.url, title: tab.title, navigation, ...(favicon && { favicon }) }')
  })
})

describe('dragging picked tabs', function () {
  const down = between(tabBar, '  handlePointerDown (e) {', '  handlePointerMove (e) {')
  const move = between(tabBar, '  handlePointerMove (e) {', '  handlePointerUp (e) {')
  const up = between(tabBar, '  handlePointerUp (e) {', '  discardDraggedElements () {')

  it('takes all of them, in strip order, when one of them is in the hand', function () {
    expect(down).to.contain('const picked = this.selectionToDrag(tab)')
    expect(down).to.match(/if \(picked\) \{\s+this\.draggedElements = picked\s+this\.dragSelection = true/)
  })

  it('carries them as one block, with the tab in the hand under the pointer', function () {
    expect(move).to.contain('if (this.dragSelection) {')
    expect(move).to.contain('lead = Math.max(0, this.draggedElements.indexOf(this.primaryDragTarget))')
    expect(move).to.contain('el.dataset.dragOffsetX = isVert ? 0 : stacked[index]')
    expect(move).to.contain('this.startDragPreview(rects[lead])')
  })

  it('moves them out together when dropped outside the strip', function () {
    expect(up).to.match(/if \(selection\) \{\s+this\.moveTabsOut\(idsToMove, e\.screenX, e\.screenY\)/)
    const out = between(tabBar, '  async moveTabsOut (tabIds, screenX, screenY) {', '  // Takes a tab out of this window')
    expect(out).to.contain('if (this.getSplitForTab(id)) this.breakSplitView(id)')
    expect(out).to.contain("ipcRenderer.send('new-window-with-tabs', { tabs: moved })")
    expect(out).to.contain("ipcRenderer.send('move-tabs-to-window', { targetId, tabs: moved, x: screenX, y: screenY })")
  })
})

describe('a window taking several tabs', function () {
  it('opens a new one with all of them, in their order', function () {
    expect(windows).to.contain("ipcMain.on('new-window-with-tabs', (event, data) => {")
    expect(windows).to.contain('...(tabs.length === 1 ? { singleTab: tabs[0] } : { movedTabs: tabs })')
    expect(windows).to.match(/const \{ url, isMainWindow = false, newWindow = false, windowId, savedTabs, isolate, singleTab, movedTabs, incognito, \.\.\.windowOptions \} = options/)
    expect(windows).to.contain('...(movedTabs?.length && { movedTabs: JSON.stringify(movedTabs) }),')
    expect(between(tabBar, '  restoreOrCreateInitialTabs () {', '  loadPersistedTabs () {')).to.contain("JSON.parse(searchParams.get('movedTabs') || '[]')")
  })

  it('or puts them where they were dropped in another, side by side', function () {
    expect(windows).to.contain("target.window.webContents.send('add-tabs-at-point', { tabs: list, x, y })")
    expect(renderer).to.contain('tabBar?.insertTabsAtPoint?.(batch)')
    expect(tabBar).to.contain('  insertTabsAtPoint ({ tabs, x, y }) {')
  })

  it('shows which tabs are picked, in both tab layouts', async function () {
    expect(await read('src/pages/theme/index.css')).to.contain('.tab.multi-selected:not(.active) {')
    expect(await read('src/pages/theme/vertical-tabs.css')).to.contain('.tabbar.vertical-tabs .tab.multi-selected:not(.active) {')
  })
})

// Picked with Cmd and put in a new group from a tab's menu, only the tab
// right-clicked went in.
describe('a tab menu with several tabs picked', function () {
  const method = between(tabBar, '  tabsToActOn (tabId) {', '  // A menu opened low or far right')
  const bar = (picked, strip) => {
    const context = {}
    vm.runInNewContext(`class Bar {\n${method}\n}; this.Bar = Bar`, context)
    return Object.assign(new context.Bar(), {
      selectedTabIds: new Set(picked),
      tabContainer: { querySelectorAll: () => strip.map(id => ({ id })) }
    })
  }

  it('acts on all of them, in strip order, when the tab is one of them', function () {
    expect(bar(['tab-4', 'tab-1', 'tab-2'], ['tab-0', 'tab-1', 'tab-2', 'tab-3', 'tab-4']).tabsToActOn('tab-2')).to.deep.equal(['tab-1', 'tab-2', 'tab-4'])
  })

  it('acts on the tab alone when it is not picked or nothing else is', function () {
    expect(bar(['tab-1', 'tab-2'], ['tab-0', 'tab-1', 'tab-2', 'tab-3']).tabsToActOn('tab-3')).to.deep.equal(['tab-3'])
    expect(bar([], ['tab-0', 'tab-1']).tabsToActOn('tab-1')).to.deep.equal(['tab-1'])
  })

  it('puts them all in a new group, in a group from the list, or takes them all out', function () {
    const actions = between(tabBar, '  handleTabContextMenuAction (action, tabId) {', '  // Duplicate a tab')
    expect(actions).to.contain('this.createTabGroup(this.tabsToActOn(tabId), {}, true)')
    expect(actions).to.contain('for (const id of this.tabsToActOn(tabId)) this.removeTabFromGroup(id)')
    const menu = between(tabBar, '  async showTabContextMenu (event, tabId) {', '  tabsToActOn (tabId) {')
    expect(menu).to.contain('this.showAddToGroupSubmenu(this.tabsToActOn(tabId), entry, groups, cleanup)')
    const add = between(tabBar, '  addTabsToGroupAcrossWindows (tabIds, groupId) {', '  animateTabReorder () {')
    expect(add.match(/for \(const tabId of tabIds\) this\.addTabToGroup\(tabId, groupId\)/g)).to.have.length(2)
  })
})

// The tab menu: two lines between Move to new window and the group items,
// lines that could not be seen, and a list of groups left floating on its own.
describe('the tab menu', function () {
  const menu = between(tabBar, '  async showTabContextMenu (event, tabId) {', '  tabsToActOn (tabId) {')

  it('keeps every action, in the same order, with one line between sections', function () {
    const order = ['reload', 'duplicate', 'split-view', 'mute', 'new-tab-right', 'move-to-new-window', 'add-to-new-group', 'add-to-existing-group', 'pin', 'close-others', 'close']
    const at = order.map(action => menu.indexOf(`item('${action}'`))
    expect(at.every(index => index > -1), JSON.stringify(at)).to.equal(true)
    expect([...at].sort((a, b) => a - b)).to.deep.equal(at)
    expect(menu).to.contain(".join('<div class=\"context-menu-separator\" role=\"separator\"></div>')")
    expect(menu).to.not.contain('substring(')
  })

  it('leaves the menu open beside the list of groups, until a group is picked', function () {
    expect(menu).to.match(/if \(action === 'add-to-existing-group'\) \{\s+this\.showAddToGroupSubmenu\(.*\)\s+return\s+\}/)
    expect(menu).to.contain("if (!menu.contains(e.target) && !e.target.closest?.('.tab-context-submenu')) {")
  })

  // Right-clicked twice, the first menu still listened for clicks, and its
  // closing took away the list of groups the second one had just opened.
  it('closes the menu before it with its listeners, and only ever its own list of groups', function () {
    expect(menu.indexOf('this.closeTabMenu?.()')).to.be.below(menu.indexOf("menu.className = 'tab-context-menu'"))
    expect(menu).to.contain("if (menu.querySelector('.context-menu-item.open')) this.closeAddToGroupSubmenu()")
    expect(menu).to.contain('this.closeTabMenu = cleanup')
  })

  it('draws its lines and highlights in every theme', async function () {
    const css = await read('src/pages/theme/index.css')
    const rules = css.slice(css.indexOf('.tab-context-menu,\n.tab-context-submenu {'), css.indexOf('@keyframes menuIn'))
    expect(rules).to.not.contain('--peersky-nav-border-color')
    expect(rules).to.match(/\.context-menu-separator \{[^}]*background: var\(--settings-border\)/)
    expect(rules).to.match(/\.context-menu-item:hover,\n\.context-menu-item\.open \{/)
  })
})
