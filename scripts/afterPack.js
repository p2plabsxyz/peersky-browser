/**
 * electron-builder afterPack hook
 *
 * Two jobs once the app is packed:
 * 1. The nested webrtc-polyfill copy of node-datachannel still uses the old
 *    build/Release layout, so it holds whatever binary npm fetched for the
 *    build host. Its path is already in the asar index, so replacing the
 *    unpacked bytes with the target-arch prebuild works at this stage.
 * 2. Verify the result. Every packed node-datachannel copy must resolve a
 *    binary of the target architecture, scoped variants through the asar
 *    index. A miss is a guaranteed startup crash on the target machine, so
 *    fail the build instead of shipping it. The same goes for llama.cpp in
 *    Resources/llama: without it, or built for another arch, the built-in AI
 *    cannot run, and the app cannot fetch it into its own Resources later.
 *    stable-diffusion.cpp in Resources/sd and the voice engines' native
 *    packages are checked the same way.
 */
import { execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import {
  ARCH_NAMES, scopedVariant, findDataChannelCopies, hasLocalBinary
} from './beforePack.js'
import { llamaPlatform, loadLlamaSdk } from './fetch-llama.js'
import { SD_ASSETS } from '../src/llm/image/catalog.js'
import { findSd, sdPlatform } from '../src/llm/image/binaries.js'
import { PACKS, nativePackages, voiceSupport } from '../src/llm/voice/catalog.js'
import { createHash } from 'node:crypto'

// The first bytes of a file, enough for any of the headers below.
function head (file, size = 64 * 1024) {
  const fd = fs.openSync(file, 'r')
  try {
    const b = Buffer.alloc(size)
    return b.subarray(0, fs.readSync(fd, b, 0, size, 0))
  } finally {
    fs.closeSync(fd)
  }
}

// Reads the executable header. Signing and prebuild-install exit codes can
// both lie about what is actually in the file.
export function binaryArch (file) {
  const b = head(file)
  if (b.length < 0x40) return null
  const cpu = (t) => ({ 7: 'x64', 12: 'arm64' })[t & 0xff] || null
  if (b.readUInt32LE(0) === 0xfeedfacf) return cpu(b.readUInt32LE(4))
  const beMagic = b.readUInt32BE(0)
  if (beMagic === 0xcafebabe || beMagic === 0xcafebabf) {
    const slices = []
    for (let i = 0; i < b.readUInt32BE(4) && 12 + i * 20 <= b.length; i++) slices.push(cpu(b.readUInt32BE(8 + i * 20)))
    return slices
  }
  if (b.readUInt32BE(0) === 0x7f454c46) {
    return { 0x3e: 'x64', 0xb7: 'arm64', 0x03: 'ia32' }[b.readUInt16LE(0x12)] || null
  }
  if (b.readUInt16BE(0) === 0x4d5a) {
    const pe = b.readUInt32LE(0x3c)
    if (b.length > pe + 6 && b.readUInt32BE(pe) === 0x50450000) {
      return { 0x8664: 'x64', 0xaa64: 'arm64', 0x014c: 'ia32' }[b.readUInt16LE(pe + 4)] || null
    }
  }
  return null
}

function assertArch (file, arch, what) {
  const found = binaryArch(file)
  const ok = Array.isArray(found) ? found.includes(arch) : found === arch
  if (!ok) throw new Error(`[afterPack] ${what} is ${JSON.stringify(found)} instead of ${arch}: ${file}`)
}

async function asarEntries (asarPath) {
  if (!fs.existsSync(asarPath)) return null
  const asar = await import('@electron/asar')
  const list = (asar.listPackage || asar.default.listPackage)
  try {
    return list(asarPath, { isPack: false })
  } catch {
    return list(asarPath)
  }
}

export default async function afterPack (context) {
  const arch = ARCH_NAMES[context.arch] || 'x64'
  const platform = context.electronPlatformName
  const variant = scopedVariant(platform, arch)

  const resources = platform === 'darwin'
    ? path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources')
  const root = ['app.asar.unpacked', 'app'].map(d => path.join(resources, d)).find(fs.existsSync)
  if (!root) throw new Error(`[afterPack] no packed app found under ${resources}`)
  const entries = await asarEntries(path.join(resources, 'app.asar'))

  const copies = findDataChannelCopies(path.join(root, 'node_modules'))
  if (copies.length === 0) throw new Error('[afterPack] no node-datachannel in the packed app, layout changed?')

  for (const modPath of copies) {
    const rel = path.relative(root, modPath)
    if (hasLocalBinary(modPath)) {
      const buildDir = path.join(modPath, 'build', 'Release')
      for (const f of fs.readdirSync(buildDir).filter(f => f.endsWith('.node'))) {
        fs.rmSync(path.join(buildDir, f))
      }
      try {
        execSync(`npx prebuild-install -r napi --platform ${platform} --arch ${arch}`,
          { cwd: modPath, stdio: 'pipe', timeout: 120000 })
      } catch (err) {
        throw new Error(`[afterPack] prebuild-install ${platform}-${arch} failed for ${rel}: ${err.message}`)
      }
      for (const f of fs.readdirSync(buildDir).filter(f => f.endsWith('.node'))) {
        assertArch(path.join(buildDir, f), arch, `${rel} prebuild`)
      }
      console.log(`[afterPack] ✓ ${rel} carries the ${platform}-${arch} prebuild`)
    } else {
      // Scoped layout: the loader requires @node-datachannel/<variant>, which
      // resolution finds next to this copy or at the tree root.
      const variantDir = [path.dirname(modPath), path.join(root, 'node_modules')]
        .map(d => path.join(d, '@node-datachannel', variant))
        .find(d => fs.existsSync(path.join(d, 'package.json')))
      if (!variantDir) {
        throw new Error(`[afterPack] @node-datachannel/${variant} is not in the packed app, ${rel} would crash on ${arch}. Is the beforePack hook wired up?`)
      }
      const nodeFile = fs.readdirSync(variantDir).find(f => f.endsWith('.node'))
      if (!nodeFile) throw new Error(`[afterPack] no .node binary inside ${variantDir}`)
      assertArch(path.join(variantDir, nodeFile), arch, `@node-datachannel/${variant}`)
      if (entries) {
        const indexPath = '/' + path.relative(root, path.join(variantDir, 'package.json')).split(path.sep).join('/')
        if (!entries.some(e => e.split(path.sep).join('/').replace(/^\/?/, '/') === indexPath)) {
          throw new Error(`[afterPack] ${indexPath} is missing from the asar index, require() cannot reach it. It must be installed before packing, not after.`)
        }
      }
      console.log(`[afterPack] ✓ ${rel} resolves @node-datachannel/${variant} through the asar index`)
    }
  }

  await checkLlama(resources, platform, ARCH_NAMES[context.arch])
  await checkSd(resources, platform, ARCH_NAMES[context.arch])
  checkVoiceNatives(root, platform, ARCH_NAMES[context.arch])
  checkVoiceDetection(resources)
}

// Voice detection ships in Resources/voice (extraResources from
// assets/voice), outside the asar archive, where the native engine reads it
// and src/llm/voice/index.js looks: the file the catalog pins, byte for byte.
export function checkVoiceDetection (resources) {
  const pin = PACKS['silero-vad'].files[0]
  const file = path.join(resources, 'voice', pin.name)
  if (!fs.existsSync(file)) throw new Error(`[afterPack] ${pin.name} is not in Resources/voice, voice mode would not hear when someone stops talking. Check the assets/voice extraResources entry for this platform in package.json.`)
  const data = fs.readFileSync(file)
  if (data.length !== pin.size || createHash('sha256').update(data).digest('hex') !== pin.sha256) {
    throw new Error(`[afterPack] Resources/voice/${pin.name} is not the file the voice catalog pins`)
  }
  console.log(`[afterPack] ✓ Resources/voice carries ${pin.name}`)
}

// stable-diffusion.cpp for pictures, from extraResources: sd-cli where the
// app looks for it (src/llm/image/ipc.js sdDir), built for this arch. A
// target with no build has an empty folder.
export async function checkSd (resources, platform, arch) {
  const system = sdPlatform(platform)
  const target = `${system}-${arch || 'universal'}`
  const dir = path.join(resources, 'sd')
  const arches = arch ? [arch] : system === 'darwin' ? ['x64', 'arm64'] : []
  if (!arches.length || !arches.every((a) => SD_ASSETS[`${system}-${a}`])) {
    console.log(`[afterPack] no stable-diffusion.cpp for ${target}, pictures will not be made there`)
    return
  }
  const found = fs.existsSync(dir) ? await findSd(dir, { platform: system }) : null
  if (!found) {
    throw new Error(`[afterPack] stable-diffusion.cpp is not in the packed app, pictures would not be made on ${target}. Check the vendor/sd extraResources entry for this platform in package.json, and that the beforePack hook is wired up.`)
  }
  if (system !== 'win32' && process.platform !== 'win32' && !(fs.statSync(found.cli).mode & 0o111)) {
    throw new Error(`[afterPack] ${found.cli} is not executable`)
  }
  let checked = 0
  for (const file of filesIn(dir)) {
    if (path.basename(file) !== path.basename(found.cli) && binaryArch(file) === null) continue
    for (const a of arches) assertArch(file, a, `stable-diffusion.cpp ${path.basename(file)}`)
    checked++
  }
  console.log(`[afterPack] ✓ Resources/sd carries stable-diffusion.cpp for ${target} (${checked} programs and libraries)`)
}

// The voice engines load <package>/*.node for this computer: each must be in
// the packed app, built for this arch.
export function checkVoiceNatives (root, platform, arch) {
  const system = platform === 'mas' ? 'darwin' : platform
  if (!arch || !voiceSupport({ platform: system, arch, release: '99' }).ok) {
    console.log(`[afterPack] no voice engines for ${system}-${arch || 'universal'}, voice will not run there`)
    return
  }
  for (const name of nativePackages(system, arch)) {
    const dir = path.join(root, 'node_modules', ...name.split('/'))
    const natives = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.node')) : []
    if (natives.length === 0) throw new Error(`[afterPack] ${name} is not in the packed app, voice would not run on ${system}-${arch}. Is the beforePack hook wired up?`)
    for (const f of natives) assertArch(path.join(dir, f), arch, name)
    console.log(`[afterPack] ✓ ${name} carries the ${system}-${arch} voice engine`)
  }
}

const LLAMA_PROGRAMS = ['llama-server', 'ggml-rpc-server']

// Symlinks are left out: they point at files of the same folder.
function filesIn (dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) filesIn(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

// llama.cpp for the built-in AI, from extraResources: its two programs there
// once, where the app looks for them, and every program and library beside
// them built for this arch. `sdk` stands in for @p2plabs/peer-llm/node in tests.
export async function checkLlama (resources, platform, arch, sdk = null) {
  const system = llamaPlatform(platform)
  // A universal Mac app is the x64 and arm64 apps merged: each of its
  // programs must hold both.
  const arches = arch ? [arch] : system === 'darwin' ? ['x64', 'arm64'] : []
  const target = `${system}-${arch || 'universal'}`
  const dir = path.join(resources, 'llama')
  const { ASSETS, findLlama } = sdk || await loadLlamaSdk()
  if (!fs.existsSync(dir)) {
    if (!arches.length || !arches.every((a) => ASSETS[`${system}-${a}`])) {
      console.log(`[afterPack] no llama.cpp for ${target}, the built-in AI will not run there`)
      return
    }
    throw new Error(`[afterPack] llama.cpp is not in the packed app, the built-in AI would not run on ${target}. Check the vendor/llama extraResources entry for this platform in package.json, and that the beforePack hook is wired up.`)
  }
  const files = filesIn(dir)
  const programs = LLAMA_PROGRAMS.map(name => platform === 'win32' ? `${name}.exe` : name)
  for (const name of programs) {
    const found = files.filter(f => path.basename(f) === name)
    if (found.length !== 1) {
      throw new Error(`[afterPack] Resources/llama holds ${found.length} copies of ${name} instead of one: ${found.join(', ') || dir}`)
    }
    if (platform !== 'win32' && process.platform !== 'win32' && !(fs.statSync(found[0]).mode & 0o111)) {
      throw new Error(`[afterPack] ${found[0]} is not executable`)
    }
  }
  // The same lookup the engine makes when the app runs (src/llm/mesh.js
  // hands it Resources/llama): both programs in one folder, not too deep.
  if (!(await findLlama(dir, { platform: system }))) {
    throw new Error(`[afterPack] the app would not find llama-server and ggml-rpc-server side by side in ${dir}`)
  }
  let checked = 0
  for (const file of files) {
    // Licenses and Metal sources have no executable header.
    if (!programs.includes(path.basename(file)) && binaryArch(file) === null) continue
    for (const a of arches) assertArch(file, a, `llama.cpp ${path.basename(file)}`)
    checked++
  }
  console.log(`[afterPack] ✓ Resources/llama carries llama.cpp for ${target} (${checked} programs and libraries)`)
}
