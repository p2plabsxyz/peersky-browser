/**
 * stable-diffusion.cpp, the program that makes pictures, as llama.cpp is for
 * text (scripts/fetch-llama.js): the pinned release from catalog.js, checked
 * against its SHA-256 and unpacked into a folder of its own.
 *
 *   node src/llm/image/binaries.js               this computer, into vendor/sd
 *   node src/llm/image/binaries.js linux x64     another target
 *
 * A packaged app carries it as Resources/sd (extraResources from
 * vendor/sd/<platform>-<arch>). A development checkout runs it from vendor/sd
 * when it is there, and otherwise downloads it into the profile on first use.
 * Only sd-cli and its libraries are kept: the release's web server answers
 * any page on this computer without a password, so it never ships.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SD_ASSETS, SD_BASE, SD_RELEASE } from './catalog.js'
import { downloadFile, nodeGet } from './download.js'
import { engineEnv } from '../child-env.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

export class EngineError extends Error {
  constructor (message, code) {
    super(message)
    this.name = 'EngineError'
    this.code = code
  }
}

const exe = (name, platform = process.platform) => (platform === 'win32' ? `${name}.exe` : name)

// electron-builder calls the Mac App Store build 'mas'.
export function sdPlatform (platform) {
  return platform === 'mas' ? 'darwin' : platform
}

export function sdVendorDir (platform, arch, root = ROOT) {
  return path.join(root, 'vendor', 'sd', `${sdPlatform(platform)}-${arch}`)
}

/**
 * Whether the pinned build runs here: { ok, key, reason }. The Mac build
 * needs macOS 26 (Darwin 25); Linux and Windows on arm64 have no build.
 */
export function sdSupport ({ platform = process.platform, arch = process.arch, release = os.release(), variant = '' } = {}) {
  const system = sdPlatform(platform)
  const key = `${system}-${arch}${variant ? '-' + variant : ''}`
  const asset = SD_ASSETS[key]
  if (!asset) return { ok: false, key, reason: 'no-build' }
  if (asset.minDarwin && Number(String(release).split('.')[0]) < asset.minDarwin) return { ok: false, key, reason: 'os-too-old' }
  return { ok: true, key }
}

// The program in a folder that holds an unpacked release, at most two
// levels down: { dir, cli, release }.
export async function findSd (dir, { platform = process.platform } = {}) {
  if (!dir) return null
  const candidates = [dir]
  for (let depth = 0, level = [dir]; depth < 2; depth++) {
    const next = []
    for (const folder of level) {
      let entries = []
      try { entries = await fs.readdir(folder, { withFileTypes: true }) } catch {}
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) next.push(path.join(folder, entry.name))
      }
    }
    candidates.push(...next)
    level = next
  }
  for (const folder of candidates) {
    const cli = path.join(folder, exe('sd-cli', platform))
    try {
      const st = await fs.stat(cli)
      if (st.isFile()) return { dir: folder, cli, release: SD_RELEASE }
    } catch {}
  }
  return null
}

async function run (cmd, args) {
  // tar and unzip need no secret either (child-env.js).
  const env = await engineEnv()
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let err = ''
    child.stderr.on('data', (d) => { err += d })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed: ${err.trim().slice(0, 400)}`))))
  })
}

// Zip archives: bsdtar reads them on macOS and Windows 10 and later; Linux
// has unzip instead (GNU tar cannot read a zip).
export async function unpack (archive, out, { platform = process.platform, runner = run } = {}) {
  if (sdPlatform(platform) === 'linux') await runner('unzip', ['-q', '-o', archive, '-d', out])
  else await runner('tar', ['-xf', archive, '-C', out])
}

// Everything left must be a plain file or folder inside `out`: a link that
// points elsewhere, or a name that climbed out, fails the whole build.
async function checkInside (out) {
  const real = await fs.realpath(out)
  for (const entry of await fs.readdir(out, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath ?? entry.path, entry.name)
    if (entry.isSymbolicLink()) {
      const target = await fs.realpath(full).catch(() => null)
      if (!target || !(target === real || target.startsWith(real + path.sep))) throw new EngineError('The stable-diffusion.cpp archive holds a link out of its folder', 'ERR_BAD_ARCHIVE')
    }
  }
}

// What the app runs: sd-cli and the libraries next to it, and the licenses.
const KEEP_EXE = new Set(['sd-cli', 'sd-cli.exe'])

export async function prune (dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue
    const name = entry.name
    const full = path.join(entry.parentPath ?? entry.path, name)
    const isLib = /\.(dylib|dll)$/i.test(name) || /\.so(\.\d+)*$/.test(name)
    const isText = /^(LICENSE|.*\.(md|txt))$/i.test(name)
    const isMetal = /\.metal$/.test(name)
    if (KEEP_EXE.has(name) || isLib || isText || isMetal) continue
    await fs.rm(full, { force: true })
  }
}

/**
 * Download, check and unpack the pinned build into `dir` unless it is
 * there: { dir, platform, arch, variant, get, onprogress, signal }. Tests
 * hand it their own unpacker and asset table.
 * Resolves with findSd's answer.
 */
export async function ensureSd ({ dir, platform = process.platform, arch = process.arch, variant = '', get = nodeGet(), onprogress, signal, unpacker = unpack, assets = SD_ASSETS } = {}) {
  const system = sdPlatform(platform)
  const found = await findSd(path.join(dir, SD_RELEASE), { platform: system })
  if (found) return found
  const key = `${system}-${arch}${variant ? '-' + variant : ''}`
  const asset = assets[key]
  if (!asset) {
    const targets = Object.keys(assets).filter((k) => k.split('-').length === 2).join(', ')
    throw new EngineError(`stable-diffusion.cpp has no build for ${key}. There are builds for ${targets}.`, 'ERR_NO_SD_BUILD')
  }
  await fs.mkdir(dir, { recursive: true })
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'peersky-sd-'))
  try {
    const archive = path.join(tmp, asset.name)
    await downloadFile({ url: SD_BASE + asset.name, file: archive, bytes: asset.size, sha256: asset.sha256, get, onprogress, signal })
    const out = path.join(tmp, 'out')
    await fs.mkdir(out)
    await unpacker(archive, out, { platform: system })
    await checkInside(out)
    await prune(out)
    const top = await fs.readdir(out, { withFileTypes: true })
    const root = top.length === 1 && top[0].isDirectory() ? path.join(out, top[0].name) : out
    if (!(await findSd(root, { platform: system }))) throw new EngineError('The stable-diffusion.cpp archive has no sd-cli', 'ERR_BAD_ARCHIVE')
    // Copied over under another name and renamed once whole: the archive's
    // folder may be on another drive, where a rename would fail.
    const staging = path.join(dir, `.${SD_RELEASE}-${process.pid}`)
    await fs.rm(staging, { recursive: true, force: true })
    await fs.cp(root, staging, { recursive: true, verbatimSymlinks: true })
    if (system !== 'win32') await fs.chmod((await findSd(staging, { platform: system })).cli, 0o755)
    const target = path.join(dir, SD_RELEASE)
    await fs.rm(target, { recursive: true, force: true })
    await fs.rename(staging, target)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
  const ready = await findSd(path.join(dir, SD_RELEASE), { platform: system })
  if (!ready) throw new EngineError('stable-diffusion.cpp is not where it should be after the download', 'ERR_BAD_ARCHIVE')
  return ready
}

/**
 * vendor/sd/<platform>-<arch> holds the pinned build and nothing else, for
 * a build of the app. Platforms without one get an empty folder and a note.
 */
export async function fetchSd ({ platform = process.platform, arch = process.arch, root = ROOT, log = (line) => console.log(`[fetch-sd] ${line}`), get } = {}) {
  const system = sdPlatform(platform)
  const target = `${system}-${arch}`
  const dir = sdVendorDir(system, arch, root)
  if (!SD_ASSETS[target]) {
    // An empty folder, so the build's extraResources entry finds one.
    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true })
    log(`stable-diffusion.cpp has no build for ${target}; pictures will not be made there`)
    return null
  }
  const present = await findSd(path.join(dir, SD_RELEASE), { platform: system })
  if (present) {
    for (const name of await fs.readdir(dir)) {
      if (name !== SD_RELEASE) await fs.rm(path.join(dir, name), { recursive: true, force: true })
    }
    log(`stable-diffusion.cpp ${SD_RELEASE} for ${target} is already in ${path.relative(root, dir)}`)
    return present
  }
  await fs.rm(dir, { recursive: true, force: true })
  let shown = 0
  const onprogress = ({ received, total }) => {
    const percent = Math.floor((received / total) * 4) * 25
    if (percent > shown) { shown = percent; log(`${percent}% of ${(total / 1024 / 1024).toFixed(1)} MB`) }
  }
  log(`downloading stable-diffusion.cpp ${SD_RELEASE} for ${target}`)
  try {
    const found = await ensureSd({ dir, platform: system, arch, onprogress, ...(get ? { get } : {}) })
    log(`stable-diffusion.cpp ${SD_RELEASE} for ${target} is in ${path.relative(root, found.dir)}`)
    return found
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true })
    throw err
  }
}

function invokedDirectly () {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  const [platform, arch] = process.argv.slice(2)
  fetchSd({ platform: platform || undefined, arch: arch || undefined }).catch((err) => {
    console.error(`[fetch-sd] ${err.message}`)
    process.exitCode = 1
  })
}
