// stable-diffusion.cpp and the voice engines in the packaged app: beforePack
// fetches stable-diffusion.cpp into vendor/sd/<platform>-<arch> (Resources/sd
// through extraResources) and gives a Mac build both arches of the voice
// engines' native packages; afterPack checks both are there for the arch it
// packed. Nothing here downloads.

import { expect } from 'chai'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchSdFor, installVoiceNatives } from '../../scripts/beforePack.js'
import { checkSd, checkVoiceDetection, checkVoiceNatives } from '../../scripts/afterPack.js'
import { SD_RELEASE } from '../../src/llm/image/catalog.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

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
  }
}

describe('Pictures and voice in the packaged app', function () {
  let tmp
  let logged
  const log = console.log
  beforeEach(function () {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peersky-media-pack-'))
    logged = []
    console.log = (...args) => logged.push(args.join(' '))
  })
  afterEach(function () {
    console.log = log
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const write = (file, content, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    if (mode) fs.chmodSync(file, mode)
  }

  describe('package.json', function () {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

    it('pins the voice engines exactly, and fetches stable-diffusion.cpp with npm run fetch:sd', function () {
      expect(pkg.dependencies['sherpa-onnx-node']).to.equal('2.0.1')
      expect(pkg.dependencies['@fugood/whisper.node']).to.equal('1.1.3')
      expect(pkg.scripts['fetch:sd']).to.equal('node src/llm/image/binaries.js')
    })

    it('puts vendor/sd in Resources/sd on every platform', function () {
      for (const [key, platform] of [['mac', 'darwin'], ['win', 'win32'], ['linux', 'linux']]) {
        expect(pkg.build[key].extraResources, key).to.deep.include({ from: `vendor/sd/${platform}-\${arch}`, to: 'sd' })
      }
      expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).to.match(/^vendor\/sd\/$/m)
    })

    it('ships voice detection in Resources/voice on every platform, outside the asar archive', function () {
      for (const key of ['mac', 'win', 'linux']) expect(pkg.build[key].extraResources, key).to.deep.include({ from: 'assets/voice', to: 'voice' })
      expect(fs.existsSync(path.join(ROOT, 'assets', 'voice', 'silero_vad.onnx'))).to.equal(true)
    })

    it('leaves out the whisper builds PeerSky never loads', function () {
      for (const pattern of ['!node_modules/@fugood/node-whisper-*-cuda/**', '!node_modules/@fugood/node-whisper-*-vulkan/**', '!node_modules/@fugood/node-whisper-wasm/**']) {
        expect(pkg.build.files).to.include(pattern)
      }
      // The native modules are read from outside the asar archive.
      expect(pkg.build.asarUnpack).to.include('node_modules/**')
    })
  })

  describe('beforePack', function () {
    it('fetches stable-diffusion.cpp for the arch being packed', async function () {
      const asked = []
      await fetchSdFor('darwin', 'arm64', tmp, async (options) => { asked.push(options); options.log('ready') })
      expect(asked.map(({ platform, arch, root }) => ({ platform, arch, root }))).to.deep.equal([{ platform: 'darwin', arch: 'arm64', root: tmp }])
      expect(logged).to.deep.equal(['[beforePack] ready'])
      // A universal Mac build leaves it to its x64 and arm64 packs.
      await fetchSdFor('darwin', undefined, tmp, () => { throw new Error('not for a universal build') })
    })

    it('fails the build when the fetch fails', async function () {
      const err = await fetchSdFor('win32', 'x64', tmp, async () => { throw new Error('The download does not match its checksum') }).then(() => null, (e) => e)
      expect(err?.message).to.equal('[beforePack] stable-diffusion.cpp for win32-x64 could not be fetched, pictures would not be made: The download does not match its checksum')
    })

    it('gives a Mac build both arches of each voice engine, at the versions their packages pin', function () {
      write(path.join(tmp, 'node_modules', 'sherpa-onnx-node', 'package.json'), JSON.stringify({ optionalDependencies: { 'sherpa-onnx-darwin-x64': '2.0.1', 'sherpa-onnx-darwin-arm64': '2.0.1' } }))
      write(path.join(tmp, 'node_modules', '@fugood', 'whisper.node', 'package.json'), JSON.stringify({ optionalDependencies: { '@fugood/node-whisper-darwin-x64': '1.1.3', '@fugood/node-whisper-darwin-arm64': '1.1.3' } }))
      const installed = []
      installVoiceNatives(tmp, 'darwin', ['x64', 'arm64'], (dir, name, version) => { installed.push([dir, name, version]); return 'installed' })
      expect(installed).to.deep.equal([
        [tmp, 'sherpa-onnx-darwin-x64', '2.0.1'],
        [tmp, '@fugood/node-whisper-darwin-x64', '1.1.3'],
        [tmp, 'sherpa-onnx-darwin-arm64', '2.0.1'],
        [tmp, '@fugood/node-whisper-darwin-arm64', '1.1.3']
      ])
      expect(() => installVoiceNatives(tmp, 'darwin', ['x64'], () => { throw new Error('offline') })).to.throw('[beforePack] sherpa-onnx-darwin-x64 could not be installed, voice would not run on darwin-x64: offline')
      fs.rmSync(path.join(tmp, 'node_modules', 'sherpa-onnx-node'), { recursive: true })
      expect(() => installVoiceNatives(tmp, 'darwin', ['x64'], () => 'installed')).to.throw(/sherpa-onnx-node is not installed/)
    })
  })

  describe('afterPack', function () {
    it('passes a Mac app with stable-diffusion.cpp for its arch in Resources/sd', async function () {
      const dir = path.join(tmp, 'sd', SD_RELEASE)
      write(path.join(dir, 'sd-cli'), HEADERS.fat('x64', 'arm64'), 0o755)
      write(path.join(dir, 'libstable-diffusion.dylib'), HEADERS.fat('x64', 'arm64'))
      write(path.join(dir, 'ggml.txt'), 'MIT License\n')
      await checkSd(tmp, 'darwin', 'arm64')
      await checkSd(tmp, 'mas', 'x64')
      expect(logged.at(-1)).to.equal('[afterPack] ✓ Resources/sd carries stable-diffusion.cpp for darwin-x64 (2 programs and libraries)')
    })

    it('fails an app without it, with another arch\'s build, or with a program that cannot run', async function () {
      const failure = (...args) => checkSd(...args).then(() => null, (e) => e.message)
      expect(await failure(tmp, 'linux', 'x64')).to.match(/stable-diffusion\.cpp is not in the packed app/)
      write(path.join(tmp, 'sd', SD_RELEASE, 'sd-cli'), HEADERS.elf('arm64'), 0o755)
      expect(await failure(tmp, 'linux', 'x64')).to.match(/sd-cli is "arm64" instead of x64/)
      if (process.platform !== 'win32') {
        write(path.join(tmp, 'sd', SD_RELEASE, 'sd-cli'), HEADERS.elf('x64'), 0o644)
        expect(await failure(tmp, 'linux', 'x64')).to.match(/is not executable/)
      }
    })

    it('lets a target with no build go without one, and says so', async function () {
      await checkSd(tmp, 'linux', 'arm64')
      expect(logged.at(-1)).to.equal('[afterPack] no stable-diffusion.cpp for linux-arm64, pictures will not be made there')
    })

    it('checks voice detection is packed, byte for byte', function () {
      expect(() => checkVoiceDetection(tmp)).to.throw(/silero_vad\.onnx is not in Resources\/voice/)
      write(path.join(tmp, 'voice', 'silero_vad.onnx'), Buffer.alloc(643854))
      expect(() => checkVoiceDetection(tmp)).to.throw(/is not the file the voice catalog pins/)
      fs.copyFileSync(path.join(ROOT, 'assets', 'voice', 'silero_vad.onnx'), path.join(tmp, 'voice', 'silero_vad.onnx'))
      checkVoiceDetection(tmp)
      expect(logged.at(-1)).to.equal('[afterPack] ✓ Resources/voice carries silero_vad.onnx')
    })

    it('checks each voice engine is packed for the arch', function () {
      const root = path.join(tmp, 'app.asar.unpacked')
      write(path.join(root, 'node_modules', 'sherpa-onnx-darwin-arm64', 'sherpa-onnx.node'), HEADERS.macho('arm64'))
      expect(() => checkVoiceNatives(root, 'darwin', 'arm64')).to.throw(/@fugood\/node-whisper-darwin-arm64 is not in the packed app/)
      write(path.join(root, 'node_modules', '@fugood', 'node-whisper-darwin-arm64', 'index.node'), HEADERS.macho('x64'))
      expect(() => checkVoiceNatives(root, 'darwin', 'arm64')).to.throw(/is "x64" instead of arm64/)
      write(path.join(root, 'node_modules', '@fugood', 'node-whisper-darwin-arm64', 'index.node'), HEADERS.macho('arm64'))
      checkVoiceNatives(root, 'darwin', 'arm64')
      expect(logged.slice(-2)).to.deep.equal([
        '[afterPack] ✓ sherpa-onnx-darwin-arm64 carries the darwin-arm64 voice engine',
        '[afterPack] ✓ @fugood/node-whisper-darwin-arm64 carries the darwin-arm64 voice engine'
      ])
      checkVoiceNatives(root, 'win32', 'ia32')
      expect(logged.at(-1)).to.equal('[afterPack] no voice engines for win32-ia32, voice will not run there')
    })
  })
})
