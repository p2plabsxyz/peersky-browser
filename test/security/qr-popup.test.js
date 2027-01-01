// The address bar's QR popup interpolated the page URL into innerHTML and
// left <qr-code> clickable, so quotes or markup broke/injected into the shell
// and clicking the QR code navigated the entire browser window away from its UI.

import { expect } from 'chai'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = (await readFile(new URL('../../src/pages/static/js/qr-popup.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const qrCss = (await readFile(new URL('../../src/pages/theme/qr.css', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

function makeElement (tagName) {
  const attrs = new Map()
  const listeners = new Map()
  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children: [],
    dataset: {},
    className: '',
    textContent: '',
    inert: false,
    onclick: null,
    setAttribute (name, value) { attrs.set(name, String(value)) },
    getAttribute (name) { return attrs.has(name) ? attrs.get(name) : null },
    hasAttribute (name) { return attrs.has(name) },
    contains (node) {
      if (node === el) return true
      return el.children.some((child) => child.contains(node))
    },
    append (...nodes) {
      for (const node of nodes) node.parentNode = el
      el.children.push(...nodes)
    },
    replaceChildren (...nodes) {
      for (const old of el.children) old.parentNode = null
      for (const node of nodes) node.parentNode = el
      el.children = [...nodes]
    },
    addEventListener (type, fn, capture = false) {
      const list = listeners.get(type) || []
      list.push({ fn, capture: Boolean(capture) })
      listeners.set(type, list)
    },
    _getListeners (type) {
      return listeners.get(type) || []
    },
    dispatchEvent (event) {
      if (!event.target) event.target = el
      const path = []
      for (let cur = el; cur; cur = cur.parentNode) path.unshift(cur)

      for (const node of path) {
        for (const { fn, capture } of node._getListeners(event.type)) {
          if (node !== el && !capture) continue
          fn(event)
          if (event.immediateStopped) return !event.defaultPrevented
        }
      }
      if (event.type === 'click' && typeof el.onclick === 'function') {
        el.onclick(event)
      }
      return !event.defaultPrevented
    },
    querySelector (selector) {
      for (const child of el.children) {
        if (selector.startsWith('.') && child.className.split(/\s+/).includes(selector.slice(1))) return child
        if (!selector.startsWith('.') && child.tagName === selector.toUpperCase()) return child
        const nested = child.querySelector(selector)
        if (nested) return nested
      }
      return null
    }
  }
  return el
}

function makeClickEvent () {
  return {
    type: 'click',
    target: null,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault () { this.defaultPrevented = true },
    stopImmediatePropagation () { this.immediateStopped = true }
  }
}

function loadQRPopupClass () {
  let defined = null
  const context = {
    document: { createElement: (tag) => makeElement(tag) },
    HTMLElement: class {
      constructor () {
        Object.assign(this, makeElement('qr-popup'))
      }
    },
    Event: class {
      constructor (type) { this.type = type }
    },
    customElements: {
      define (name, ctor) { if (name === 'qr-popup') defined = ctor }
    }
  }
  const body = source.replace(/^import\s+['"][^'"]+['"]\s*\n+/, '')
  vm.runInNewContext(body, context)
  return defined
}

describe('QR popup security and navigation guard', function () {
  const QRPopup = loadQRPopupClass()

  it('never writes the page URL through innerHTML', function () {
    expect(source).to.not.contain('innerHTML')
  })

  it('preserves quotes, ampersands, and angle brackets as literal text and src attribute', function () {
    const evilUrl = 'https://example.com/?a=1&b="hello"\'world\'<img src=x onerror=alert(1)>'
    const popup = new QRPopup()
    popup.setAttribute('url', evilUrl)
    popup.setAttribute('visible', '')
    popup.connectedCallback()

    const qrCode = popup.querySelector('qr-code')
    const qrUrl = popup.querySelector('.qr-url')
    expect(qrCode.getAttribute('src')).to.equal(evilUrl)
    expect(qrUrl.textContent).to.equal(evilUrl)
    expect(qrUrl.children).to.have.length(0)
  })

  it('marks qr-code inert and stops clicks on qr-code or its .portal child from navigating', function () {
    const popup = new QRPopup()
    popup.setAttribute('url', 'https://example.com/')
    popup.connectedCallback()

    const qrCode = popup.querySelector('qr-code')
    expect(qrCode.inert).to.equal(true)

    let elfHandlerCalled = false
    qrCode.addEventListener('click', () => { elfHandlerCalled = true }, true)

    const portalBtn = makeElement('button')
    portalBtn.className = 'portal'
    qrCode.append(portalBtn)

    const childClick = makeClickEvent()
    portalBtn.dispatchEvent(childClick)
    expect(childClick.defaultPrevented).to.equal(true)
    expect(childClick.immediateStopped).to.equal(true)
    expect(elfHandlerCalled).to.equal(false)

    const directClick = makeClickEvent()
    qrCode.dispatchEvent(directClick)
    expect(directClick.defaultPrevented).to.equal(true)
    expect(directClick.immediateStopped).to.equal(true)
    expect(elfHandlerCalled).to.equal(false)
  })

  it('keeps close and download buttons working', function () {
    const popup = new QRPopup()
    popup.setAttribute('url', 'https://example.com/')
    popup.connectedCallback()

    let closed = false
    let downloaded = false
    popup.addEventListener('close', () => { closed = true })
    popup.addEventListener('download', () => { downloaded = true })

    popup.querySelector('.close-btn').dispatchEvent(makeClickEvent())
    popup.querySelector('.download-btn').dispatchEvent(makeClickEvent())

    expect(closed).to.equal(true)
    expect(downloaded).to.equal(true)
  })

  it('disables pointer events on .qr-popup qr-code in CSS, as in Link Device and AI mesh', function () {
    expect(qrCss).to.match(/\.qr-popup qr-code \{[^}]*pointer-events: none;/)
  })
})
