import { expect } from 'chai'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { createHandler } from '../../src/protocols/file-handler.js'
import { downloadFileUrl } from '../../src/download-file-url.js'

// Issue 249: the Downloads page and a file dropped on the address bar put
// file:// before the path by hand. "Invoice #12.txt" lost "#12.txt", "100%
// done.txt" made the file handler throw, and "a%20b.txt" opened "a b.txt".
const source = async (file) => (await fs.readFile(new URL(`../../src/${file}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

// Windows allows no ? in a file name.
const NAMES = ['Invoice #12.txt', '100% done.txt', 'a%20b.txt', 'a b.txt', ...(process.platform === 'win32' ? [] : ['what?.txt']), 'plain.txt']

describe('file:// addresses for names with #, % and %20 (issue 249)', () => {
  let dir
  let handle
  let downloads

  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peersky-file-urls-'))
    for (const name of NAMES) await fs.writeFile(path.join(dir, name), `this is ${name}`)
    downloads = NAMES.map((name, i) => ({ id: `id-${i}`, filename: name, savePath: path.join(dir, name) }))
    handle = await createHandler()
  })

  after(() => fs.rm(dir, { recursive: true, force: true }))

  async function opened (url) {
    const res = await handle(new Request(url))
    return { status: res.status, text: await res.text() }
  }

  describe('the Downloads page', () => {
    it('opens each download as the file it saved, whatever its name', async () => {
      for (const { id, filename } of downloads) {
        const { status, text } = await opened(downloadFileUrl(downloads, id))
        expect(status, filename).to.equal(200)
        expect(text, filename).to.equal(`this is ${filename}`)
      }
    })

    it('opens nothing for an id that is not in the history, or for anything else sent', () => {
      expect(downloadFileUrl(downloads, 'id-99')).to.equal(null)
      for (const id of [undefined, null, '', 0, 1, {}, ['id-0'], { id: 'id-0' }]) {
        expect(downloadFileUrl(downloads, id), JSON.stringify(id)).to.equal(null)
      }
      expect(downloadFileUrl(undefined, 'id-0')).to.equal(null)
      expect(downloadFileUrl({ 'id-0': downloads[0] }, 'id-0')).to.equal(null)
    })

    it('opens nothing for a history entry without a full saved path', () => {
      const odd = [
        { id: 'a', savePath: 'relative/file.txt' },
        { id: 'b', savePath: 42 },
        { id: 'c' },
        null
      ]
      for (const id of ['a', 'b', 'c']) expect(downloadFileUrl(odd, id), id).to.equal(null)
    })

    it('writes a Windows path as file:///C:/ with each character escaped', () => {
      const win = [{ id: 'w', savePath: 'C:\\Users\\me\\Downloads\\Invoice #12 100%.txt' }]
      expect(downloadFileUrl(win, 'w', { windows: true }))
        .to.equal('file:///C:/Users/me/Downloads/Invoice%20%2312%20100%25.txt')
      expect(downloadFileUrl([{ id: 'r', savePath: 'Downloads\\a.txt' }], 'r', { windows: true })).to.equal(null)
    })

    it('sends only the id, and the main process alone makes the address, for the downloads page', async () => {
      const page = await source('pages/static/js/downloads.js')
      expect(page).to.contain('window.electronAPI.downloads.open(item.id)')
      expect(page).to.not.match(/`file:\/\//)

      const preload = await source('pages/unified-preload.js')
      expect(preload).to.contain("open: (id) => ipcRenderer.send('open-download', id)")
      expect(preload).to.not.contain('open-url-in-tab')

      const main = await source('main.js')
      expect(main).to.not.contain('open-url-in-tab')
      const start = main.indexOf("ipcMain.on('open-download'")
      expect(start).to.be.greaterThan(-1)
      const handler = main.slice(start, main.indexOf('\n})\n', start))
      // The downloads page alone, checked before anything else is read.
      expect(handler.indexOf("sender.hostname !== 'downloads'")).to.be.greaterThan(-1)
      expect(handler.indexOf("sender.hostname !== 'downloads'")).to.be.lessThan(handler.indexOf('downloadFileUrl('))
      expect(handler).to.contain('const fileUrl = downloadFileUrl(downloads, id)')
      expect(handler).to.match(/if \(!fileUrl\) \{[\s\S]*?return\n/)
    })
  })

  describe('a file dropped on the address bar', () => {
    let toUrl

    before(async () => {
      const navBox = await source('pages/nav-box.js')
      const start = navBox.indexOf('const normalizeFilePathToUrl = ')
      expect(start).to.be.greaterThan(-1)
      const body = navBox.slice(navBox.indexOf('(filePath) =>', start), navBox.indexOf('\n      }\n', start) + 8)
      expect(body).to.not.match(/`file:\/\//)
      // The shell's own function, with Node's require as the shell has it.
      // eslint-disable-next-line no-new-func
      toUrl = new Function('require', `return ${body}`)(createRequire(import.meta.url))
    })

    it('opens the file that was dropped, whatever its name', async () => {
      for (const name of NAMES) {
        const { status, text } = await opened(toUrl(path.join(dir, name)))
        expect(status, name).to.equal(200)
        expect(text, name).to.equal(`this is ${name}`)
      }
      expect(toUrl('')).to.equal(null)
    })
  })

  describe("the tab's name for such a file", () => {
    it('is the file\'s own name, not the escaped one Chromium gives it', async () => {
      const tabBar = await source('pages/tab-bar.js')
      const fn = (name) => {
        const start = tabBar.indexOf(`function ${name} (`)
        expect(start, name).to.be.greaterThan(-1)
        return tabBar.slice(start, tabBar.indexOf('\n}\n', start) + 2)
      }
      // eslint-disable-next-line no-new-func
      const titleWithoutOwn = new Function(`${fn('titleFromAddress')}\n${fn('titleWithoutOwn')}; return titleWithoutOwn`)()
      // What Chromium named each of these tabs in PeerSky.
      expect(titleWithoutOwn('file:///d/Invoice%20%2312.txt', 'Invoice %2312.txt')).to.equal('Invoice #12.txt')
      expect(titleWithoutOwn('file:///d/100%25%20done.txt', '100%25 done.txt')).to.equal('100% done.txt')
      expect(titleWithoutOwn('file:///d/a%2520b.txt', 'a%2520b.txt')).to.equal('a%20b.txt')
      expect(titleWithoutOwn('file:///d/a.png', 'a.png (40×30)')).to.equal('a.png (40×30)')
      expect(titleWithoutOwn('file:///d/x.txt', 'bad %E0%A4%A')).to.equal('bad %E0%A4%A')
      // Other pages keep the name Chromium made, as before.
      expect(titleWithoutOwn('https://example.com/100%25.txt', 'example.com/100%25.txt')).to.equal('example.com/100%25.txt')
    })
  })

  describe('the file:// handler', () => {
    it('answers a stray % with an error page instead of throwing', async () => {
      const { status, text } = await opened(`file://${dir}/100% done.txt`)
      expect(status).to.equal(400)
      expect(text).to.contain('Error Loading File')
    })

    it('escapes what it shows of the address on that page', async () => {
      const { text } = await opened(`file://${dir}/%<img src=x onerror=alert(1)>.txt`)
      expect(text).to.not.contain('<img')
    })
  })
})
