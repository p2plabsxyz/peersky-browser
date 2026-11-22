/**
 * Puts llama.cpp, the engine behind PeerSky's built-in AI, in
 * vendor/llama/<platform>-<arch>:
 *
 *   npm run fetch:llama                        this computer
 *   node scripts/fetch-llama.js linux arm64    another target
 *
 * The build is the one @p2plabs/peer-llm pins, checked against the SHA-256 it
 * records, so every device in a mesh runs the same llama.cpp. Packaged apps
 * carry the folder as Resources/llama (extraResources in package.json, and
 * beforePack fetches it for each target). A development checkout runs it from
 * here when it is there, and otherwise downloads it into the profile on first
 * use (src/llm/mesh.js).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SDK = '@p2plabs/peer-llm/node'

// electron-builder calls the Mac App Store build 'mas'; it runs the Mac build.
export function llamaPlatform (platform) {
  return platform === 'mas' ? 'darwin' : platform
}

export function llamaVendorDir (platform, arch, root = ROOT) {
  return path.join(root, 'vendor', 'llama', `${llamaPlatform(platform)}-${arch}`)
}

export async function loadLlamaSdk () {
  try {
    return await import(SDK)
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && /Cannot find package '@p2plabs\/peer-llm'/.test(err.message)) {
      throw Object.assign(new Error('@p2plabs/peer-llm is not installed. It names the llama.cpp build to fetch, so run npm install first.'), { code: 'ERR_NO_PEER_LLM' })
    }
    throw Object.assign(new Error(`${SDK} did not load: ${err?.message || err}`), { code: 'ERR_NO_PEER_LLM', cause: err })
  }
}

function progress (log) {
  let shown = 0
  return ({ received, total }) => {
    if (!total) return
    const percent = Math.floor((received / total) * 4) * 25
    if (percent <= shown) return
    shown = percent
    log(`${percent}% of ${(total / 1024 / 1024).toFixed(1)} MB`)
  }
}

/**
 * Makes vendor/llama/<platform>-<arch> hold the pinned build and nothing else,
 * and returns what the SDK's findLlama says about it. `sdk` stands in for
 * @p2plabs/peer-llm/node in tests.
 */
export async function fetchLlama ({ platform = process.platform, arch = process.arch, root = ROOT, sdk = null, log = (line) => console.log(`[fetch-llama] ${line}`) } = {}) {
  const system = llamaPlatform(platform)
  const target = `${system}-${arch}`
  const { ensureLlama, findLlama, ASSETS, LLAMA_BUILD } = sdk || await loadLlamaSdk()
  if (!ASSETS[target]) {
    const targets = Object.keys(ASSETS).filter((key) => key.split('-').length === 2).join(', ')
    throw Object.assign(new Error(`llama.cpp has no build for ${target}. There are builds for ${targets}.`), { code: 'ERR_NO_LLAMA_BUILD' })
  }
  const dir = llamaVendorDir(system, arch, root)
  const build = `b${LLAMA_BUILD}`
  // Anything else in here is an older build or a download cut short. The
  // whole folder ships, and the app runs the first llama-server it finds.
  const present = await findLlama(path.join(dir, build), { platform: system })
  if (present) {
    for (const name of fs.readdirSync(dir)) {
      if (name !== build) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
    }
    log(`llama.cpp ${build} for ${target} is already in ${path.relative(root, dir)}`)
    return present
  }
  fs.rmSync(dir, { recursive: true, force: true })
  log(`downloading llama.cpp ${build} for ${target}`)
  // The SDK unpacks in the system's temporary folder and moves the result in
  // with a rename, which fails across drives: a checkout on D: with TEMP on
  // C:, as on GitHub's Windows runners, or a tmpfs /tmp. So it gets a folder
  // there too, and the build is copied over from it: under another name,
  // renamed once whole, so a copy cut short never passes for the build.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'peersky-llama-'))
  let found = null
  try {
    await ensureLlama({ dir: staging, platform: system, arch, onprogress: progress(log) })
    const partial = path.join(dir, `.${build}-${process.pid}`)
    fs.cpSync(path.join(staging, build), partial, { recursive: true, verbatimSymlinks: true })
    fs.renameSync(partial, path.join(dir, build))
    // The lookup the app makes: Resources/llama is a copy of this folder.
    found = await findLlama(dir, { platform: system })
    if (!found) throw new Error(`llama.cpp ${build} for ${target} is not where the app looks for it in ${path.relative(root, dir)} after the download`)
  } catch (err) {
    // Nothing half done stays: a development checkout runs llama.cpp from
    // this folder whenever it is there, and fetches its own only when not.
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  log(`llama.cpp ${build} for ${target} is in ${path.relative(root, found.dir)}`)
  return found
}

function invokedDirectly () {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  const [platform, arch] = process.argv.slice(2)
  fetchLlama({ platform: platform || undefined, arch: arch || undefined }).catch((err) => {
    console.error(`[fetch-llama] ${err.message}`)
    process.exitCode = 1
  })
}
