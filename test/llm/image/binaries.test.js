// stable-diffusion.cpp's build (src/llm/image/binaries.js): where it runs,
// how it is found, and what of the release is kept. The download and the
// unpacking are fakes; nothing here touches the network.

import { expect } from 'chai'
import { createHash } from 'crypto'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { SD_ASSETS, SD_BASE, SD_RELEASE } from '../../../src/llm/image/catalog.js'
import { ensureSd, fetchSd, findSd, prune, sdSupport, sdVendorDir } from '../../../src/llm/image/binaries.js'

describe('AI pictures: the stable-diffusion.cpp build', function () {
  let dir
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'peersky-sd-test-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('runs on macOS 26 and later, on Linux and Windows x64, and nowhere else', () => {
    expect(sdSupport({ platform: 'darwin', arch: 'arm64', release: '25.6.0' })).to.deep.equal({ ok: true, key: 'darwin-arm64' })
    expect(sdSupport({ platform: 'darwin', arch: 'x64', release: '25.0.0' }).ok).to.equal(true)
    expect(sdSupport({ platform: 'darwin', arch: 'arm64', release: '24.6.0' })).to.include({ ok: false, reason: 'os-too-old' })
    expect(sdSupport({ platform: 'mas', arch: 'arm64', release: '25.1.0' }).ok).to.equal(true)
    expect(sdSupport({ platform: 'linux', arch: 'x64' }).ok).to.equal(true)
    expect(sdSupport({ platform: 'win32', arch: 'x64', variant: 'cpu' }).ok).to.equal(true)
    expect(sdSupport({ platform: 'linux', arch: 'arm64' })).to.include({ ok: false, reason: 'no-build' })
    expect(sdSupport({ platform: 'win32', arch: 'arm64' })).to.include({ ok: false, reason: 'no-build' })
  })

  it('finds sd-cli in a release folder, at most two levels down', async () => {
    expect(await findSd(dir)).to.equal(null)
    expect(await findSd(null)).to.equal(null)
    await mkdir(path.join(dir, SD_RELEASE, 'bin'), { recursive: true })
    await writeFile(path.join(dir, SD_RELEASE, 'bin', 'sd-cli'), '')
    const found = await findSd(dir, { platform: 'darwin' })
    expect(found).to.deep.equal({ dir: path.join(dir, SD_RELEASE, 'bin'), cli: path.join(dir, SD_RELEASE, 'bin', 'sd-cli'), release: SD_RELEASE })
    await writeFile(path.join(dir, SD_RELEASE, 'bin', 'sd-cli.exe'), '')
    expect((await findSd(dir, { platform: 'win32' })).cli).to.match(/sd-cli\.exe$/)
  })

  it('keeps sd-cli, its libraries and licenses, and drops the web server', async () => {
    for (const name of ['sd-cli', 'sd-server', 'sd-server.exe', 'libstable-diffusion.dylib', 'ggml-vulkan.dll', 'libggml-cpu-haswell.so', 'libvulkan.so.1', 'ggml.txt', 'stable-diffusion.cpp.txt', 'start-server.sh', 'start-server.bat']) {
      await writeFile(path.join(dir, name), '')
    }
    await prune(dir)
    expect((await readdir(dir)).sort()).to.deep.equal(['ggml-vulkan.dll', 'ggml.txt', 'libggml-cpu-haswell.so', 'libstable-diffusion.dylib', 'libvulkan.so.1', 'sd-cli', 'stable-diffusion.cpp.txt'])
  })

  // A download that "fetches" bytes whose checksum we make the pin say, and
  // an unpacker that lays out a release as the real archives hold it.
  function fakes ({ layout = ['sd-cli', 'sd-server', 'libstable-diffusion.dylib', 'ggml.txt'], link = null } = {}) {
    const bytes = Buffer.from('archive')
    const asked = []
    const get = async (url) => {
      asked.push(url)
      return { status: 200, url, headers: {}, abort () {}, body: [bytes] }
    }
    const unpacker = async (archive, out) => {
      for (const name of layout) await writeFile(path.join(out, name), name)
      if (link) await symlink(link, path.join(out, 'escape'))
    }
    return { get, unpacker, asked, sha: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
  }

  const KEY = 'darwin-arm64'
  const pinFor = (f) => ({ [KEY]: { ...SD_ASSETS[KEY], size: f.size, sha256: f.sha } })
  const ensure = (f, assets = pinFor(f)) => ensureSd({ dir, platform: 'darwin', arch: 'arm64', get: f.get, unpacker: f.unpacker, assets })

  it('downloads, checks, unpacks and prunes the build, once', async () => {
    const f = fakes()
    const found = await ensure(f)
    expect(f.asked).to.deep.equal([SD_BASE + SD_ASSETS[KEY].name])
    expect(found.cli).to.equal(path.join(dir, SD_RELEASE, 'sd-cli'))
    expect((await readdir(found.dir)).sort()).to.deep.equal(['ggml.txt', 'libstable-diffusion.dylib', 'sd-cli'])
    // There already: no second download.
    await ensure(f)
    expect(f.asked).to.have.length(1)
  })

  it('refuses a release with a link out of its folder, or without sd-cli', async () => {
    // Windows lets only administrators make links.
    if (process.platform !== 'win32') {
      const outside = fakes({ link: os.tmpdir() })
      expect(await ensure(outside).then(() => null, (e) => e.code)).to.equal('ERR_BAD_ARCHIVE')
    }
    const empty = fakes({ layout: ['README.md'] })
    expect(await ensure(empty).then(() => null, (e) => e.code)).to.equal('ERR_BAD_ARCHIVE')
    expect(await readdir(dir)).to.deep.equal([])
  })

  it('never unpacks a download that does not match its checksum', async () => {
    const f = fakes()
    let unpacked = false
    const err = await ensure({ ...f, unpacker: async () => { unpacked = true } }, { [KEY]: { ...SD_ASSETS[KEY], size: f.size, sha256: '0'.repeat(64) } }).then(() => null, (e) => e)
    expect(err).to.have.property('code', 'ERR_CHECKSUM')
    expect(unpacked).to.equal(false)
    expect(await readdir(dir)).to.deep.equal([])
  })

  it('says there is no build for a platform without one', async () => {
    const err = await ensureSd({ dir, platform: 'linux', arch: 'arm64' }).then(() => null, (e) => e)
    expect(err).to.have.property('code', 'ERR_NO_SD_BUILD')
    const lines = []
    expect(await fetchSd({ platform: 'win32', arch: 'arm64', root: dir, log: (l) => lines.push(l) })).to.equal(null)
    expect(lines[0]).to.include('no build for win32-arm64')
    expect(await readdir(sdVendorDir('win32', 'arm64', dir))).to.deep.equal([])
    expect(sdVendorDir('mas', 'x64', dir)).to.equal(path.join(dir, 'vendor', 'sd', 'darwin-x64'))
  })
})
