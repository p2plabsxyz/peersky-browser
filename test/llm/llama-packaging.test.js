// llama.cpp ships inside the app: scripts/fetch-llama.js puts the build the AI
// mesh SDK pins in vendor/llama/<platform>-<arch>, beforePack fetches it for
// each target, extraResources copies it to Resources/llama, and afterPack
// checks that it is there, once, and built for the target. A packaged app
// cannot fetch it later, so a miss must fail the build.

import { expect } from 'chai'
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { fetchLlama, llamaPlatform, llamaVendorDir } from '../../scripts/fetch-llama.js'
import { fetchLlamaFor } from '../../scripts/beforePack.js'
import { binaryArch, checkLlama } from '../../scripts/afterPack.js'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SCRIPT = path.join(ROOT, 'scripts', 'fetch-llama.js')
// Puts the fake SDK in test/llm/fixtures/peer-llm/node.mjs in its place.
const FAKE_SDK = new URL('./fixtures/peer-llm/register.mjs', import.meta.url).href
const PROGRAMS = ['llama-server', 'ggml-rpc-server']
// The SDK's own lookup, which the engine makes in the app: the fake SDK below
// downloads nothing, but finds a build the way the app will.
let findLlama = null

// Executable headers, as far as binaryArch reads them.
const HEADERS = {
  macho (arch) {
    const b = Buffer.alloc(0x100)
    b.writeUInt32LE(0xfeedfacf, 0)
    b.writeUInt32LE({ x64: 0x01000007, arm64: 0x0100000c }[arch], 4)
    return b
  },
  fat (...arches) {
    const b = Buffer.alloc(0x100)
    b.writeUInt32BE(0xcafebabe, 0)
    b.writeUInt32BE(arches.length, 4)
    arches.forEach((arch, i) => b.writeUInt32BE({ x64: 0x01000007, arm64: 0x0100000c }[arch], 8 + i * 20))
    return b
  },
  elf (arch) {
    const b = Buffer.alloc(0x100)
    b.writeUInt32BE(0x7f454c46, 0)
    b.writeUInt16LE({ x64: 0x3e, arm64: 0xb7 }[arch], 0x12)
    return b
  },
  pe (arch) {
    const b = Buffer.alloc(0x100)
    b.writeUInt16BE(0x4d5a, 0)
    b.writeUInt32LE(0x80, 0x3c)
    b.writeUInt32BE(0x50450000, 0x80)
    b.writeUInt16LE({ x64: 0x8664, arm64: 0xaa64 }[arch], 0x84)
    return b
  }
}

let tmp
const made = []

function tempDir () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peersky-llama-'))
  made.push(dir)
  return dir
}

function write (file, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  fs.chmodSync(file, mode)
}

// An unpacked llama.cpp release as the SDK leaves it, for one target.
function release (dir, { platform = 'darwin', arch = 'arm64', header = null } = {}) {
  const kind = { darwin: 'macho', linux: 'elf', win32: 'pe' }[platform]
  const bin = header || HEADERS[kind](arch)
  const exe = (name) => platform === 'win32' ? `${name}.exe` : name
  for (const name of PROGRAMS) write(path.join(dir, exe(name)), bin, 0o755)
  const lib = { darwin: 'libllama.0.8.0.dylib', linux: 'libllama.so.0.8.0', win32: 'llama.dll' }[platform]
  write(path.join(dir, lib), bin, 0o755)
  write(path.join(dir, 'LICENSE'), 'MIT License\n')
  if (platform === 'darwin') write(path.join(dir, 'ggml-metal.metal'), '#include <metal_stdlib>\n')
  // Symlinks point at the versioned library beside them; Windows has none.
  if (platform !== 'win32' && process.platform !== 'win32') fs.symlinkSync(lib, path.join(dir, platform === 'darwin' ? 'libllama.dylib' : 'libllama.so'))
}

// The parts of '@p2plabs/peer-llm/node' the scripts use, with a download that
// writes a release instead of fetching one.
function fakeSdk () {
  const sdk = {
    LLAMA_BUILD: 12063,
    ASSETS: {
      'darwin-arm64': {},
      'darwin-x64': {},
      'linux-x64': {},
      'linux-x64-cpu': {},
      'linux-arm64': {},
      'win32-x64': {},
      'win32-x64-cpu': {}
    },
    downloads: [],
    findLlama: (...args) => findLlama(...args),
    async ensureLlama ({ dir, platform, arch, onprogress }) {
      sdk.downloads.push({ dir, platform, arch })
      for (const received of [10, 30, 60, 100]) onprogress?.({ received, total: 100 })
      release(path.join(dir, 'b12063'), { platform, arch })
      return sdk.findLlama(path.join(dir, 'b12063'), { platform })
    }
  }
  return sdk
}

// Runs scripts/fetch-llama.js as `npm run fetch:llama` does, from a copy in
// `root` so that vendor/llama lands there, with the fake SDK unless told not to.
// The package is looked up from where the script is, whatever the working
// folder; this one keeps a loader in NODE_OPTIONS (npm run coverage) working.
// Only the script's own lines are kept: Node may warn about such a loader.
function runScript (root, args, { sdk = true } = {}) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true })
  fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'fetch-llama.js'))
  const argv = [...(sdk ? ['--import', FAKE_SDK] : []), path.join(root, 'scripts', 'fetch-llama.js'), ...args]
  const own = (text) => text.split(/\r?\n/).filter((line) => line.startsWith('[fetch-llama]'))
  return new Promise((resolve) => {
    execFile(process.execPath, argv, { cwd: ROOT, timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? err.signal) : 0, stdout: own(stdout), stderr: own(stderr), output: stdout + stderr })
    })
  })
}

describe('llama.cpp in the packaged app', function () {
  let logged
  const log = console.log

  before(async function () {
    ({ findLlama } = await import('@p2plabs/peer-llm/node'))
  })

  beforeEach(function () {
    tmp = tempDir()
    logged = []
    console.log = (...args) => logged.push(args.join(' '))
  })

  afterEach(function () {
    console.log = log
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  describe('npm run fetch:llama', function () {
    it('puts the pinned build in vendor/llama/<platform>-<arch>', async function () {
      const sdk = fakeSdk()
      const lines = []
      const found = await fetchLlama({ platform: 'linux', arch: 'arm64', root: tmp, sdk, log: (line) => lines.push(line) })
      const dir = path.join(tmp, 'vendor', 'llama', 'linux-arm64')
      expect(sdk.downloads).to.have.length(1)
      expect(sdk.downloads[0]).to.include({ platform: 'linux', arch: 'arm64' })
      expect(found.server).to.equal(path.join(dir, 'b12063', 'llama-server'))
      expect(fs.readdirSync(dir)).to.deep.equal(['b12063'])
      expect(lines).to.deep.equal([
        'downloading llama.cpp b12063 for linux-arm64',
        '25% of 0.0 MB',
        '50% of 0.0 MB',
        '100% of 0.0 MB',
        `llama.cpp b12063 for linux-arm64 is in ${path.join('vendor', 'llama', 'linux-arm64', 'b12063')}`
      ])
    })

    it('downloads on the temporary folder\'s drive and copies the build over, links and all', async function () {
      const sdk = fakeSdk()
      await fetchLlama({ platform: 'darwin', arch: 'arm64', root: tmp, sdk, log () {} })
      // The SDK moves its download in with a rename, which fails across drives.
      const [{ dir: staging }] = sdk.downloads
      expect(path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(path.dirname(staging)))).to.equal('')
      expect(fs.existsSync(staging)).to.equal(false)
      const build = path.join(tmp, 'vendor', 'llama', 'darwin-arm64', 'b12063')
      expect(fs.existsSync(path.join(build, 'llama-server'))).to.equal(true)
      if (process.platform === 'win32') return
      expect(fs.statSync(path.join(build, 'llama-server')).mode & 0o111).to.not.equal(0)
      expect(fs.readlinkSync(path.join(build, 'libllama.dylib'))).to.equal('libllama.0.8.0.dylib')
    })

    it('never takes a copy cut short for the build', async function () {
      // A file nobody may read stops the copy part way, as a full disk would.
      // Windows has no such file, and root reads anything.
      if (process.platform === 'win32' || process.getuid?.() === 0) this.skip()
      const sdk = fakeSdk()
      const ensure = sdk.ensureLlama
      sdk.ensureLlama = async (options) => {
        const found = await ensure(options)
        write(path.join(options.dir, 'b12063', 'zz-unreadable.dylib'), 'x', 0o000)
        return found
      }
      let error = null
      try {
        await fetchLlama({ platform: 'darwin', arch: 'arm64', root: tmp, sdk, log () {} })
      } catch (caught) {
        error = caught
      }
      expect(error?.code).to.equal('EACCES')
      // Not even the folder: a development checkout would run what it holds.
      const dir = path.join(tmp, 'vendor', 'llama', 'darwin-arm64')
      expect(fs.existsSync(dir)).to.equal(false)

      // The next run downloads it again.
      const again = fakeSdk()
      await fetchLlama({ platform: 'darwin', arch: 'arm64', root: tmp, sdk: again, log () {} })
      expect(again.downloads).to.have.length(1)
      expect(fs.readdirSync(dir)).to.deep.equal(['b12063'])
    })

    it('leaves nothing behind when the download fails', async function () {
      const sdk = fakeSdk()
      const dir = path.join(tmp, 'vendor', 'llama', 'linux-x64')
      // An older build goes before the download, which then fails its checksum.
      release(path.join(dir, 'b11000'), { platform: 'linux', arch: 'x64' })
      let staging = null
      sdk.ensureLlama = async (options) => {
        staging = options.dir
        throw new Error('The llama.cpp download does not match its checksum (abc)')
      }
      let error = null
      try {
        await fetchLlama({ platform: 'linux', arch: 'x64', root: tmp, sdk, log () {} })
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.equal('The llama.cpp download does not match its checksum (abc)')
      expect(fs.existsSync(dir)).to.equal(false)
      expect(fs.existsSync(staging)).to.equal(false)
    })

    it('fails, and keeps nothing, when the build is not where the app looks', async function () {
      // The engine looks in Resources/llama and two folders down, no further.
      const sdk = fakeSdk()
      sdk.ensureLlama = async ({ dir, platform, arch }) => {
        release(path.join(dir, 'b12063', 'build', 'bin'), { platform, arch })
        return findLlama(path.join(dir, 'b12063'), { platform })
      }
      let error = null
      try {
        await fetchLlama({ platform: 'darwin', arch: 'x64', root: tmp, sdk, log () {} })
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.equal(`llama.cpp b12063 for darwin-x64 is not where the app looks for it in ${path.join('vendor', 'llama', 'darwin-x64')} after the download`)
      expect(fs.existsSync(path.join(tmp, 'vendor', 'llama', 'darwin-x64'))).to.equal(false)
    })

    it('keeps a build that is there, and clears out older builds and cut-short downloads', async function () {
      const sdk = fakeSdk()
      const dir = path.join(tmp, 'vendor', 'llama', 'darwin-arm64')
      release(path.join(dir, 'b12063'))
      release(path.join(dir, 'b11000'))
      fs.mkdirSync(path.join(dir, '.b12063-4242'))
      const lines = []
      await fetchLlama({ platform: 'darwin', arch: 'arm64', root: tmp, sdk, log: (line) => lines.push(line) })
      expect(sdk.downloads).to.deep.equal([])
      expect(fs.readdirSync(dir)).to.deep.equal(['b12063'])
      expect(lines).to.deep.equal([`llama.cpp b12063 for darwin-arm64 is already in ${path.join('vendor', 'llama', 'darwin-arm64')}`])
    })

    it('replaces a folder that holds another build only', async function () {
      const sdk = fakeSdk()
      const dir = path.join(tmp, 'vendor', 'llama', 'win32-x64')
      release(path.join(dir, 'b11000'), { platform: 'win32', arch: 'x64' })
      await fetchLlama({ platform: 'win32', arch: 'x64', root: tmp, sdk, log () {} })
      expect(sdk.downloads).to.have.length(1)
      expect(fs.readdirSync(dir)).to.deep.equal(['b12063'])
      expect(fs.existsSync(path.join(dir, 'b12063', 'llama-server.exe'))).to.equal(true)
    })

    it('fetches the Mac build for a Mac App Store build', async function () {
      expect(llamaPlatform('mas')).to.equal('darwin')
      expect(llamaVendorDir('mas', 'arm64', tmp)).to.equal(path.join(tmp, 'vendor', 'llama', 'darwin-arm64'))
      const sdk = fakeSdk()
      await fetchLlama({ platform: 'mas', arch: 'x64', root: tmp, sdk, log () {} })
      expect(sdk.downloads[0]).to.include({ platform: 'darwin', arch: 'x64' })
    })

    it('says which targets have a build when asked for one that has none', async function () {
      let error = null
      try {
        await fetchLlama({ platform: 'linux', arch: 'armv7l', root: tmp, sdk: fakeSdk(), log () {} })
      } catch (caught) {
        error = caught
      }
      expect(error?.code).to.equal('ERR_NO_LLAMA_BUILD')
      expect(error.message).to.equal('llama.cpp has no build for linux-armv7l. There are builds for darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64.')
      expect(fs.existsSync(path.join(tmp, 'vendor'))).to.equal(false)
    })

    it('is where a development checkout looks for it', function () {
      expect(llamaVendorDir(process.platform, process.arch)).to.equal(path.join(ROOT, 'vendor', 'llama', `${process.platform}-${process.arch}`))
    })

    it('runs from the command line, for this computer or the target it is given', async function () {
      // A target other than this computer, so the run for this computer
      // downloads its own (a Linux arm64 runner already had it from the first).
      const [system, arch] = `${process.platform}-${process.arch}` === 'linux-arm64' ? ['linux', 'x64'] : ['linux', 'arm64']
      const other = `${system}-${arch}`
      const target = await runScript(tmp, [system, arch])
      expect(target.code, target.output).to.equal(0)
      expect(target.stdout).to.deep.equal([
        `[fetch-llama] downloading llama.cpp b12063 for ${other}`,
        '[fetch-llama] 100% of 1.0 MB',
        `[fetch-llama] llama.cpp b12063 for ${other} is in ${path.join('vendor', 'llama', other, 'b12063')}`
      ])
      expect(fs.existsSync(path.join(tmp, 'vendor', 'llama', other, 'b12063', 'ggml-rpc-server'))).to.equal(true)

      const here = await runScript(tmp, [])
      expect(here.code, here.output).to.equal(0)
      expect(here.stdout.at(-1)).to.equal(`[fetch-llama] llama.cpp b12063 for ${process.platform}-${process.arch} is in ${path.join('vendor', 'llama', `${process.platform}-${process.arch}`, 'b12063')}`)
      expect(fs.readdirSync(path.join(tmp, 'vendor', 'llama')).sort()).to.deep.equal([other, `${process.platform}-${process.arch}`].sort())

      // Asked again, it is there already and nothing is downloaded.
      const again = await runScript(tmp, [system, arch])
      expect(again.code, again.output).to.equal(0)
      expect(again.stdout).to.deep.equal([`[fetch-llama] llama.cpp b12063 for ${other} is already in ${path.join('vendor', 'llama', other)}`])

      const none = await runScript(tmp, ['linux', 'armv7l'])
      expect(none.code).to.equal(1)
      expect(none.stderr).to.deep.equal(['[fetch-llama] llama.cpp has no build for linux-armv7l. There are builds for darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64, win32-arm64.'])
    })

    it('says what to do when @p2plabs/peer-llm is not installed', async function () {
      // The copy runs where Node cannot find the package.
      const result = await runScript(tmp, [], { sdk: false })
      expect(result.code).to.equal(1)
      expect(result.stderr).to.deep.equal(['[fetch-llama] @p2plabs/peer-llm is not installed. It names the llama.cpp build to fetch, so run npm install first.'])
      expect(fs.existsSync(path.join(tmp, 'vendor'))).to.equal(false)
    })
  })

  describe('beforePack', function () {
    it('fetches the build for the arch being packed', async function () {
      const asked = []
      await fetchLlamaFor('linux', 'x64', tmp, async (options) => { asked.push(options) })
      expect(asked).to.have.length(1)
      expect(asked[0]).to.include({ platform: 'linux', arch: 'x64', root: tmp })
      asked[0].log('downloading')
      expect(logged).to.deep.equal(['[beforePack] downloading'])
    })

    it('goes on without llama.cpp where it has no build, and says so', async function () {
      const none = async () => { throw Object.assign(new Error('llama.cpp has no build for linux-armv7l'), { code: 'ERR_NO_LLAMA_BUILD' }) }
      await fetchLlamaFor('linux', 'armv7l', tmp, none)
      expect(logged).to.deep.equal([
        '[beforePack] llama.cpp has no build for linux-armv7l, the built-in AI will not run there'
      ])
    })

    it('leaves a universal Mac build to the x64 and arm64 packs it is made of', async function () {
      // electron-builder packs each of them first, each with a beforePack of
      // its own, and calls none for the universal app.
      await fetchLlamaFor('darwin', undefined, tmp, () => { throw new Error('not for a universal build') })
      expect(logged).to.deep.equal([])
    })

    it('fails the build when the fetch fails', async function () {
      let error = null
      try {
        await fetchLlamaFor('win32', 'x64', tmp, async () => { throw new Error('The llama.cpp download does not match its checksum (abc)') })
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.equal('[beforePack] llama.cpp for win32-x64 could not be fetched, the built-in AI would not run: The llama.cpp download does not match its checksum (abc)')
    })
  })

  describe('afterPack', function () {
    it('reads the arch of Mac, Linux and Windows programs', function () {
      const file = path.join(tmp, 'bin')
      const cases = [
        [HEADERS.macho('arm64'), 'arm64'],
        [HEADERS.macho('x64'), 'x64'],
        [HEADERS.fat('x64', 'arm64'), ['x64', 'arm64']],
        [HEADERS.elf('arm64'), 'arm64'],
        [HEADERS.elf('x64'), 'x64'],
        [HEADERS.pe('x64'), 'x64'],
        [HEADERS.pe('arm64'), 'arm64'],
        [Buffer.from('MIT License\n'), null],
        [Buffer.alloc(0x100, 0x20), null]
      ]
      for (const [content, arch] of cases) {
        write(file, content)
        expect(binaryArch(file), String(arch)).to.deep.equal(arch)
      }
    })

    for (const [platform, arch] of [['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64'], ['linux', 'arm64'], ['win32', 'x64']]) {
      it(`passes a ${platform}-${arch} app that carries its own build`, async function () {
        release(path.join(tmp, 'llama', 'b12063'), { platform, arch })
        await checkLlama(tmp, platform, arch, fakeSdk())
        expect(logged.at(-1)).to.equal(`[afterPack] ✓ Resources/llama carries llama.cpp for ${platform}-${arch} (3 programs and libraries)`)
      })
    }

    it('passes universal Mac programs for either arch', async function () {
      release(path.join(tmp, 'llama', 'b12063'), { header: HEADERS.fat('x64', 'arm64') })
      await checkLlama(tmp, 'darwin', 'arm64', fakeSdk())
      await checkLlama(tmp, 'darwin', 'x64', fakeSdk())
    })

    async function failure (...args) {
      try {
        await checkLlama(...args)
      } catch (err) {
        return err.message
      }
      throw new Error('expected the check to fail the build')
    }

    it('fails a build that carries another arch\'s programs or libraries', async function () {
      release(path.join(tmp, 'llama', 'b12063'), { arch: 'x64' })
      expect(await failure(tmp, 'darwin', 'arm64', fakeSdk())).to.match(/^\[afterPack\] llama\.cpp .+ is "x64" instead of arm64: /)

      const other = tempDir()
      release(path.join(other, 'llama', 'b12063'), { platform: 'linux', arch: 'x64' })
      write(path.join(other, 'llama', 'b12063', 'libggml-vulkan.so'), HEADERS.elf('arm64'))
      expect(await failure(other, 'linux', 'x64', fakeSdk())).to.contain('libggml-vulkan.so')

      // A Mac build in a Windows app has no llama-server.exe at all.
      const mixed = tempDir()
      release(path.join(mixed, 'llama', 'b12063'))
      expect(await failure(mixed, 'win32', 'x64', fakeSdk())).to.match(/holds 0 copies of llama-server\.exe/)
    })

    it('fails a build with no llama-server, or two', async function () {
      release(path.join(tmp, 'llama', 'b12063'))
      fs.rmSync(path.join(tmp, 'llama', 'b12063', 'llama-server'))
      expect(await failure(tmp, 'darwin', 'arm64', fakeSdk())).to.match(/holds 0 copies of llama-server instead of one/)

      const two = tempDir()
      release(path.join(two, 'llama', 'b12063'))
      release(path.join(two, 'llama', 'b11000'))
      expect(await failure(two, 'darwin', 'arm64', fakeSdk())).to.match(/holds 2 copies of llama-server instead of one/)
    })

    it('fails a build whose programs cannot run', async function () {
      if (process.platform === 'win32') this.skip()
      release(path.join(tmp, 'llama', 'b12063'))
      fs.chmodSync(path.join(tmp, 'llama', 'b12063', 'ggml-rpc-server'), 0o644)
      expect(await failure(tmp, 'darwin', 'arm64', fakeSdk())).to.match(/ggml-rpc-server is not executable$/)
    })

    it('fails a build the app would not find: its programs apart, or too deep', async function () {
      const build = path.join(tmp, 'llama', 'b12063')
      release(build)
      fs.mkdirSync(path.join(build, 'rpc'))
      fs.renameSync(path.join(build, 'ggml-rpc-server'), path.join(build, 'rpc', 'ggml-rpc-server'))
      expect(await failure(tmp, 'darwin', 'arm64', fakeSdk())).to.equal(`[afterPack] the app would not find llama-server and ggml-rpc-server side by side in ${path.join(tmp, 'llama')}`)

      // Resources/llama and two folders down is as far as the engine looks.
      const deep = tempDir()
      release(path.join(deep, 'llama', 'b12063', 'build', 'bin'))
      expect(await failure(deep, 'darwin', 'arm64', fakeSdk())).to.match(/the app would not find llama-server and ggml-rpc-server side by side/)
    })

    it('fails a build that left llama.cpp out where it has a build', async function () {
      expect(await failure(tmp, 'linux', 'x64', fakeSdk())).to.equal('[afterPack] llama.cpp is not in the packed app, the built-in AI would not run on linux-x64. Check the vendor/llama extraResources entry for this platform in package.json, and that the beforePack hook is wired up.')
    })

    it('passes a build for a target llama.cpp has no build for', async function () {
      await checkLlama(tmp, 'linux', 'armv7l', fakeSdk())
      expect(logged).to.deep.equal([
        '[afterPack] no llama.cpp for linux-armv7l, the built-in AI will not run there'
      ])
    })

    it('wants both arches in every program of a universal Mac app', async function () {
      release(path.join(tmp, 'llama', 'b12063'), { header: HEADERS.fat('x64', 'arm64') })
      await checkLlama(tmp, 'darwin', undefined, fakeSdk())
      expect(logged.at(-1)).to.equal('[afterPack] ✓ Resources/llama carries llama.cpp for darwin-universal (3 programs and libraries)')

      // An x64 library left out of the merge would not load on Apple silicon.
      write(path.join(tmp, 'llama', 'b12063', 'libggml-metal.dylib'), HEADERS.macho('x64'), 0o755)
      expect(await failure(tmp, 'darwin', undefined, fakeSdk())).to.match(/libggml-metal\.dylib is "x64" instead of arm64: /)

      // Both arches have a build, so the merged app must carry one.
      expect(await failure(tempDir(), 'darwin', undefined, fakeSdk())).to.match(/would not run on darwin-universal/)
    })
  })

  describe('the build config', function () {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

    it('copies vendor/llama for the packed platform and arch into Resources/llama', function () {
      // Per platform, by name: electron-builder's ${platform} is the platform
      // that builds, not the one built for, and ${os} says mac and win.
      for (const [key, platform] of [['mac', 'darwin'], ['win', 'win32'], ['linux', 'linux']]) {
        const entries = (pkg.build[key].extraResources || []).filter((entry) => entry.to === 'llama')
        expect(entries, key).to.deep.equal([{ from: `vendor/llama/${platform}-\${arch}`, to: 'llama' }])
      }
      expect(pkg.build.extraResources || []).to.deep.equal([])
      // The Mac App Store build takes the Mac one.
      expect(pkg.build.mas.extraResources).to.equal(undefined)
      expect(pkg.build.beforePack).to.equal('./scripts/beforePack.js')
      expect(pkg.build.afterPack).to.equal('./scripts/afterPack.js')
    })

    it('can fetch it by hand, and keeps it out of git', function () {
      expect(pkg.scripts['fetch:llama']).to.equal('node scripts/fetch-llama.js')
      const ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/)
      expect(ignored).to.include('vendor/llama/')
    })
  })
})
