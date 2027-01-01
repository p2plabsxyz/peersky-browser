import '../elves/qr-code.js'

class QRPopup extends HTMLElement {
  connectedCallback () {
    this.render()
    this.querySelector('.close-btn').onclick = () => this.dispatchEvent(new Event('close'))
    this.querySelector('.download-btn').onclick = () => this.dispatchEvent(new Event('download'))
  }

  render () {
    const url = this.getAttribute('url') || ''

    const popup = document.createElement('div')
    popup.className = `qr-popup ${this.hasAttribute('visible') ? 'open' : 'close'}`

    const header = document.createElement('div')
    header.className = 'qr-popup-header'

    const title = document.createElement('p')
    title.textContent = 'Scan QR Code'

    const closeBtn = document.createElement('button')
    closeBtn.className = 'close-btn'
    closeBtn.textContent = '✕'

    header.append(title, closeBtn)

    const qrCode = document.createElement('qr-code')
    qrCode.setAttribute('src', url)
    qrCode.dataset.bg = 'white'
    qrCode.dataset.fg = 'black'
    qrCode.inert = true
    // The qr-code elf turns clicks on .portal into window.location.href = code,
    // which would navigate the privileged browser shell window away from its UI.
    const blockQrNavigation = (event) => {
      if (!event.target || event.target === qrCode || qrCode.contains?.(event.target)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    qrCode.addEventListener('click', blockQrNavigation, true)
    popup.addEventListener('click', blockQrNavigation, true)

    const qrUrl = document.createElement('span')
    qrUrl.className = 'qr-url'
    qrUrl.textContent = url

    const downloadBtn = document.createElement('button')
    downloadBtn.className = 'download-btn disabled'
    downloadBtn.textContent = 'Download'

    popup.append(header, qrCode, qrUrl, downloadBtn)
    this.replaceChildren(popup)
  }
}

customElements.define('qr-popup', QRPopup)
