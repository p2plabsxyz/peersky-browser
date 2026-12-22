import { expect } from 'chai'
import esmock from 'esmock'
import sinon from 'sinon'
import { ExtensionsPopup } from '../../src/pages/static/js/extensions-popup.js'

describe('extension popup management actions', function () {
  let listBrowserActions
  let originalGlobals

  before(async function () {
    const actions = await esmock.strict('../../src/extensions/services/browser-actions.js', {
      electron: { app: {}, BrowserWindow: {}, Menu: {}, webContents: {} },
      '../../src/extensions/services/popup-guards.js': {
        registerPopupForStabilization () {},
        consumeRecentFocusClose () {}
      },
      '../../src/logger.js': { createLogger: () => ({ debug () {} }) }
    })
    listBrowserActions = actions.listBrowserActions
  })

  beforeEach(function () {
    originalGlobals = ['document', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  })

  afterEach(function () {
    sinon.restore()
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })

  // Drive the popup's delegated click handler with a single extension row.
  async function openMenu (metadata) {
    const ext = { id: 'registry-id', electronId: 'runtime-id', enabled: true, manifest: {}, ...metadata }
    const loadedExtensions = new Map([[ext.id, ext]])
    const popup = Object.create(ExtensionsPopup.prototype)
    popup.extensions = await listBrowserActions({ loadedExtensions })
    popup.ipc = { invoke: sinon.stub().resolves({ success: true }) }
    const refreshExtensionList = sinon.stub(popup, 'refreshExtensionList').resolves()
    const row = {
      dataset: { extensionId: ext.id },
      querySelector: () => ({ classList: { contains: () => false } })
    }
    const button = {
      classList: { contains: name => name === 'kebab-button' },
      closest: selector => ({ '.kebab-button': button, '.extension-item': row })[selector],
      getBoundingClientRect: () => ({ left: 0, bottom: 0 })
    }
    const clicks = {}
    const menu = {
      style: {},
      getBoundingClientRect: () => ({ width: 100, height: 100 }),
      remove () {},
      querySelectorAll (selector) {
        if (selector !== '.menu-item') return []
        return ['disable', 'uninstall'].filter(action => this.innerHTML.includes(`data-action="${action}"`)).map(action => ({
          dataset: { action },
          addEventListener (type, handler) {
            if (type === 'click') clicks[action] = handler
          }
        }))
      }
    }
    const document = {
      body: { appendChild () {} },
      createElement: () => menu,
      querySelector: selector => selector === 'nav-box' ? { renderBrowserActions () {} } : null,
      addEventListener () {}
    }
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: { innerHeight: 600, innerWidth: 800 } },
      document: { configurable: true, value: document }
    })
    // Let the kebab handler stop propagation before the row and close handlers.
    popup.popup = new EventTarget()
    popup.setupEventListeners()
    const event = new Event('click')
    Object.defineProperty(event, 'target', { value: button })
    popup.popup.dispatchEvent(event)
    return { clicks, html: menu.innerHTML, invoke: popup.ipc.invoke, refreshExtensionList }
  }

  for (const flag of [{ isSystem: true }, { removable: false }, { source: 'preinstalled' }]) {
    it('offers only Disable for ' + JSON.stringify(flag), async function () {
      const { clicks, html, invoke } = await openMenu(flag)
      expect(html).to.include('Disable').and.not.include('Uninstall Extension')
      expect(clicks).not.to.have.property('uninstall')
      await clicks.disable(new Event('click'))
      sinon.assert.calledOnceWithExactly(invoke, 'extensions-toggle', 'registry-id', false)
    })
  }

  it('keeps uninstall and unpin for a user-installed extension', async function () {
    const { clicks, html, invoke, refreshExtensionList } = await openMenu({ source: 'webstore' })
    expect(html).to.include('Uninstall Extension').and.not.include('Disable')
    expect(clicks).not.to.have.property('disable')
    await clicks.uninstall(new Event('click'))
    expect(invoke.args).to.deep.equal([
      ['extensions-uninstall', 'registry-id'],
      ['extensions-unpin', 'registry-id']
    ])
    sinon.assert.calledOnce(refreshExtensionList)
  })

  it('does not uninstall or unpin when disabling fails', async function () {
    const { clicks, invoke } = await openMenu({ isSystem: true })
    invoke.resolves({ success: false, error: 'Failed to disable' })
    const error = sinon.stub(console, 'error')
    await clicks.disable(new Event('click'))
    sinon.assert.calledOnceWithExactly(invoke, 'extensions-toggle', 'registry-id', false)
    sinon.assert.calledOnce(error)
  })
})
