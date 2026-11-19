/**
 * electron-builder beforePack hook
 *
 * node-datachannel ships its binary as per-arch optionalDependencies
 * (@node-datachannel/darwin-x64 and friends) and npm installs only the host
 * variant, so a cross-arch build packs an app that cannot load it. This must
 * be fixed before packing: require() inside the app resolves through the asar
 * index, which is sealed when the archive is written, so files dropped into
 * app.asar.unpacked afterwards are unreachable. beta.28 shipped exactly that.
 *
 * Installing the variants into the project tree here lets electron-builder
 * pack them like anything else. Extra variants are harmless, the loader picks
 * by process.arch.
 *
 * The voice engines (sherpa-onnx-node and @fugood/whisper.node) ship their
 * native code the same way, as per-arch packages, so a Mac build gets both
 * arches of each here too.
 *
 * llama.cpp, which runs the built-in AI, is fetched here too: the target's
 * build goes in vendor/llama/<platform>-<arch>, which extraResources copies
 * into Resources/llama. A packaged app cannot download it later, its own
 * Resources folder is read-only and signed. stable-diffusion.cpp, which
 * makes pictures, goes the same way: vendor/sd/<platform>-<arch> into
 * Resources/sd.
 */
import { execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fetchLlama, llamaPlatform } from './fetch-llama.js'
import { fetchSd, sdPlatform } from '../src/llm/image/binaries.js'
import { nativePackages } from '../src/llm/voice/catalog.js'

export const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64' }

export function scopedVariant (platform, arch) {
  if (platform === 'darwin') return `darwin-${arch}`
  if (platform === 'win32') return `win32-${arch}-msvc`
  if (platform === 'linux') return `linux-${arch}-gnu`
  return null
}

export function findDataChannelCopies (dir, depth = 0, found = []) {
  if (depth > 6 || !fs.existsSync(dir)) return found
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue
    const child = path.join(dir, name)
    if (!fs.statSync(child).isDirectory()) continue
    if (name === 'node-datachannel' && fs.existsSync(path.join(child, 'package.json'))) {
      found.push(child)
    } else if (name === 'node_modules' || fs.existsSync(path.join(child, 'node_modules'))) {
      findDataChannelCopies(name === 'node_modules' ? child : path.join(child, 'node_modules'), depth + 1, found)
    }
  }
  return found
}

export function hasLocalBinary (modPath) {
  const buildDir = path.join(modPath, 'build', 'Release')
  return fs.existsSync(buildDir) && fs.readdirSync(buildDir).some(f => f.endsWith('.node'))
}

export function installScopedVariant (modPath, variant) {
  const version = JSON.parse(fs.readFileSync(path.join(modPath, 'package.json'), 'utf8')).version
  const pkgName = `@node-datachannel/${variant}`
  const destDir = path.join(path.dirname(modPath), '@node-datachannel', variant)
  const destPkg = path.join(destDir, 'package.json')
  if (fs.existsSync(destPkg) && JSON.parse(fs.readFileSync(destPkg, 'utf8')).version === version) {
    return 'already present'
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peersky-prebuild-'))
  try {
    execSync(`npm pack ${pkgName}@${version} --pack-destination "${tmp}"`, { stdio: 'pipe', timeout: 120000 })
    const tarball = fs.readdirSync(tmp).find(f => f.endsWith('.tgz'))
    if (!tarball) throw new Error('npm pack produced no tarball')
    fs.rmSync(destDir, { recursive: true, force: true })
    fs.mkdirSync(destDir, { recursive: true })
    execSync(`tar -xzf "${path.join(tmp, tarball)}" -C "${destDir}" --strip-components=1`, { stdio: 'pipe', timeout: 60000 })
    return `installed ${version}`
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// An npm package put straight into node_modules/<name>, as npm would for a
// matching computer. A copy of that version already there is kept.
export function installPackage (projectDir, name, version, run = execSync) {
  const destDir = path.join(projectDir, 'node_modules', ...name.split('/'))
  const destPkg = path.join(destDir, 'package.json')
  if (fs.existsSync(destPkg) && JSON.parse(fs.readFileSync(destPkg, 'utf8')).version === version) {
    return 'already present'
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peersky-prebuild-'))
  try {
    run(`npm pack ${name}@${version} --pack-destination "${tmp}"`, { stdio: 'pipe', timeout: 120000 })
    const tarball = fs.readdirSync(tmp).find(f => f.endsWith('.tgz'))
    if (!tarball) throw new Error('npm pack produced no tarball')
    fs.rmSync(destDir, { recursive: true, force: true })
    fs.mkdirSync(destDir, { recursive: true })
    run(`tar -xzf "${path.join(tmp, tarball)}" -C "${destDir}" --strip-components=1`, { stdio: 'pipe', timeout: 60000 })
    return `installed ${version}`
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// The voice engines' native packages for each arch, at the versions their
// main packages pin. Only a Mac build packs an arch it was not installed on.
export function installVoiceNatives (projectDir, platform, arches, install = installPackage) {
  const pins = {}
  for (const main of ['sherpa-onnx-node', '@fugood/whisper.node']) {
    const file = path.join(projectDir, 'node_modules', ...main.split('/'), 'package.json')
    if (!fs.existsSync(file)) throw new Error(`[beforePack] ${main} is not installed, voice would not run`)
    Object.assign(pins, JSON.parse(fs.readFileSync(file, 'utf8')).optionalDependencies || {})
  }
  for (const arch of arches) {
    for (const name of nativePackages(platform, arch)) {
      if (!pins[name]) throw new Error(`[beforePack] no version of ${name} is pinned, voice would not run on ${platform}-${arch}`)
      try {
        console.log(`[beforePack] ${name} ${install(projectDir, name, pins[name])}`)
      } catch (err) {
        throw new Error(`[beforePack] ${name} could not be installed, voice would not run on ${platform}-${arch}: ${err.message}`)
      }
    }
  }
}

export default async function beforePack (context) {
  const platform = context.electronPlatformName
  const arch = ARCH_NAMES[context.arch] || 'x64'
  const projectDir = context.packager.info.projectDir || process.cwd()
  // Both mac arches at once so nothing depends on which arch packs first.
  const arches = platform === 'darwin' ? ['x64', 'arm64'] : [arch]

  for (const modPath of findDataChannelCopies(path.join(projectDir, 'node_modules'))) {
    if (hasLocalBinary(modPath)) continue // old prebuild layout, afterPack refreshes its bytes in place
    for (const a of arches) {
      const variant = scopedVariant(platform, a)
      if (!variant) continue
      try {
        const result = installScopedVariant(modPath, variant)
        console.log(`[beforePack] @node-datachannel/${variant} ${result} for ${path.relative(projectDir, modPath)}`)
      } catch (err) {
        throw new Error(`[beforePack] @node-datachannel/${variant} could not be installed, the ${arch} app would crash on startup: ${err.message}`)
      }
    }
  }

  if (platform === 'darwin' || platform === 'mas') installVoiceNatives(projectDir, 'darwin', ['x64', 'arm64'])

  await fetchLlamaFor(platform, ARCH_NAMES[context.arch], projectDir)
  await fetchSdFor(platform, ARCH_NAMES[context.arch], projectDir)
}

// As fetchLlamaFor, for stable-diffusion.cpp. A target with no build gets an
// empty vendor/sd folder, so extraResources finds one, and the app says
// there that pictures cannot be made.
export async function fetchSdFor (platform, arch, projectDir, fetch = fetchSd) {
  if (!arch) return
  const target = `${sdPlatform(platform)}-${arch}`
  try {
    await fetch({ platform, arch, root: projectDir, log: (line) => console.log(`[beforePack] ${line}`) })
  } catch (err) {
    throw new Error(`[beforePack] stable-diffusion.cpp for ${target} could not be fetched, pictures would not be made: ${err.message}`)
  }
}

// Only the arch being packed: each arch has a folder of its own, and
// extraResources picks the one named by the packed arch. A universal Mac
// build has none: it packs x64 and arm64 first, each with its own beforePack.
export async function fetchLlamaFor (platform, arch, projectDir, fetch = fetchLlama) {
  if (!arch) return
  const target = `${llamaPlatform(platform)}-${arch}`
  try {
    await fetch({ platform, arch, root: projectDir, log: (line) => console.log(`[beforePack] ${line}`) })
  } catch (err) {
    if (err.code === 'ERR_NO_LLAMA_BUILD') {
      console.log(`[beforePack] llama.cpp has no build for ${target}, the built-in AI will not run there`)
      return
    }
    throw new Error(`[beforePack] llama.cpp for ${target} could not be fetched, the built-in AI would not run: ${err.message}`)
  }
}
