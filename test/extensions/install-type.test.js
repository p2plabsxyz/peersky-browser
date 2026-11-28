// The extensions PeerSky comes with say they were installed as a browser's own
// policy installs are ('admin'), and the rest keep the extension host's
// default. uBlock Origin reads it as it starts: as an admin install it holds a
// page's requests until its filters have loaded, where otherwise it stopped
// them (styles, scripts, pictures) and never loaded them again, so a page open
// as PeerSky started came up as plain text until it was reloaded.
import { describe, it } from 'mocha'
import { expect } from 'chai'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import unzipper from 'unzipper'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8').then(text => text.replace(/\r\n/g, '\n'))
const manager = await read('src/extensions/index.js')
const hostBuild = await read('node_modules/@p2plabs/peersky-chrome-extensions/dist/esm/index.mjs')

function method (name, next) {
  const start = manager.indexOf(`  ${name} (`)
  const end = manager.indexOf(next, start)
  expect(start, name).to.be.above(-1)
  expect(end, next).to.be.above(start)
  return manager.slice(start, end)
}

function makeManager (installed) {
  const context = {}
  vm.runInNewContext(`class Manager {\n${method('installTypeOf', '  /**')}\n${method('_findBySessionId', '  /**')}\n}; this.Manager = Manager`, context)
  const extensions = new context.Manager()
  extensions.loadedExtensions = new Map(installed.map(ext => [ext.id, ext]))
  return extensions
}

describe('how an extension says it was installed', function () {
  const installed = [
    { id: 'ublock', electronId: 'gogcekahigilapfkclfnpkofpeeimigc', source: 'preinstalled', isSystem: true },
    { id: 'history', electronId: 'mdhicdgmpimgnnkffipfejdjjkgjpbpd', isSystem: true },
    { id: 'store', electronId: 'abcdefghijklmnopabcdefghijklmnop', source: 'webstore' },
    { id: 'unpacked', electronId: 'ponmlkjihgfedcbaponmlkjihgfedcba' }
  ]

  it('is admin for the ones PeerSky comes with', function () {
    const extensions = makeManager(installed)
    expect(extensions.installTypeOf('gogcekahigilapfkclfnpkofpeeimigc')).to.equal('admin')
    expect(extensions.installTypeOf('mdhicdgmpimgnnkffipfejdjjkgjpbpd')).to.equal('admin')
  })

  it("is the extension host's default for one the person added, and for anything unknown", function () {
    const extensions = makeManager(installed)
    expect(extensions.installTypeOf('abcdefghijklmnopabcdefghijklmnop')).to.equal(undefined)
    expect(extensions.installTypeOf('ponmlkjihgfedcbaponmlkjihgfedcba')).to.equal(undefined)
    expect(extensions.installTypeOf('cccccccccccccccccccccccccccccccc')).to.equal(undefined)
    expect(extensions.installTypeOf(undefined)).to.equal(undefined)
    expect(extensions.installTypeOf({ id: 'gogcekahigilapfkclfnpkofpeeimigc' })).to.equal(undefined)
  })

  it('is what the extension host asks for', function () {
    expect(manager).to.contain('getExtensionInstallType: (extension) => this.installTypeOf(extension?.id)')
    expect(hostBuild).to.contain('getExtensionInstallType')
  })

  it('is what the bundled uBlock Origin holds requests on while it starts', async function () {
    const list = JSON.parse(await read('src/extensions/preinstalled-extensions/preinstalled.json'))
    const ublock = list.extensions.find(ext => /uBlock Origin/i.test(ext.name))
    expect(ublock, 'uBlock Origin in preinstalled.json').to.be.an('object')
    const zip = await unzipper.Open.file(fileURLToPath(new URL(`../../src/extensions/preinstalled-extensions/${ublock.archive}`, import.meta.url)))
    const file = async (suffix) => {
      const entry = zip.files.find(f => f.path.endsWith(suffix))
      expect(entry, suffix).to.be.an('object')
      return (await entry.buffer()).toString('utf8')
    }
    // It may answer later only as an admin install; otherwise it cancels.
    expect(await file('js/patches.js')).to.match(/__ubo_canAsyncBlock\s*=\s*info\.installType\s*===\s*["']admin["']/)
    const suspend = await file('js/vapi-background-ext.js')
    expect(suspend).to.match(/if\s*\(\s*globalThis\.__ubo_canAsyncBlock\s*===\s*true\s*\)/)
    expect(suspend).to.contain('return { cancel: true };')
  })
})
