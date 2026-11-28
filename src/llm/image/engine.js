// Making one picture: stable-diffusion.cpp's sd-cli, run once per picture as
// a child process. Its own web server would keep the model loaded between
// pictures, but it answers any page on this computer with no password, so
// PeerSky runs the command instead and pays a model load each time (a fraction
// of a second for a small model).
//
// The prompt goes in a file, never on the command line: it cannot turn into
// an option, other programs on the computer cannot read it from the process
// list, and Windows keeps every character of it. Each picture gets a private
// temporary folder, which is deleted when the picture has been read. One a
// crash left behind is deleted when PeerSky starts and before the next
// picture (sweepImageTmp).

import { spawn as nodeSpawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ROLE_FLAGS, imageModel } from './catalog.js'

const MiB = 1024 * 1024
const GiB = 1024 * MiB

export const MAX_PROMPT = 2000
export const MAX_NEGATIVE = 1000
export const MAX_PNG = 32 * MiB
export const DEFAULT_TIMEOUT = 10 * 60_000
export const MAX_TIMEOUT = 30 * 60_000
export const MAX_SEED = 2 ** 31 - 1
// Pictures waiting behind the one being made; more are refused.
export const MAX_WAITING = 2
const KILL_GRACE = 3000
// A picture's own folder in the temporary folder, and the file in it that
// says which PeerSky made it.
const TMP_PREFIX = 'peersky-image-'
const TMP_NAME = /^peersky-image-[A-Za-z0-9]{6}$/
const OWNER_FILE = 'owner'

function isRunning (pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Deletes the folders earlier pictures left in the temporary folder. A
 * picture's folder holds what was asked for and then the picture, as plain
 * files, and goes when the picture has been read; a PeerSky that crashed or
 * was killed while it made one never got that far. A folder goes when the
 * PeerSky that made it no longer runs, or when it is older than any picture
 * may take. Only this user's own folders, never a link.
 * @returns {Promise<number>} How many it deleted.
 */
export async function sweepImageTmp (dir, { now = () => Date.now(), running = isRunning, self = process.pid } = {}) {
  let names = []
  try {
    names = await fs.readdir(dir)
  } catch {
    return 0
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  let removed = 0
  for (const name of names) {
    if (!TMP_NAME.test(name)) continue
    const folder = path.join(dir, name)
    try {
      const st = await fs.lstat(folder)
      if (!st.isDirectory() || (uid !== null && st.uid !== uid)) continue
      const owner = Number.parseInt(await fs.readFile(path.join(folder, OWNER_FILE), 'utf8').catch(() => ''), 10)
      if (owner === self) continue
      const old = now() - st.mtimeMs > MAX_TIMEOUT + 60_000
      if (!old && Number.isSafeInteger(owner) && owner > 0 && running(owner)) continue
      // No owner written yet, and young: another PeerSky may be making it.
      if (!old && !(Number.isSafeInteger(owner) && owner > 0)) continue
      await fs.rm(folder, { recursive: true, force: true })
      removed++
    } catch {}
  }
  return removed
}
const LOG_LINES = 80
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export class ImageError extends Error {
  constructor (message, code, extra = {}) {
    super(message)
    this.name = code === 'ERR_ABORTED' ? 'AbortError' : 'ImageError'
    this.code = code
    Object.assign(this, extra)
  }
}

// Text as a person typed it: no control characters but new lines and tabs,
// at most `max` characters.
export function cleanText (value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function int (value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null
}

// Width and height the model can make: a multiple of its step, between its
// smallest and largest side, and no more pixels than it allows, keeping the
// shape asked for as near as it can.
export function fitSize (width, height, run) {
  let w = int(width) || run.size
  let h = int(height) || run.size
  w = Math.min(Math.max(w, run.minSide), run.maxSide)
  h = Math.min(Math.max(h, run.minSide), run.maxSide)
  if (w * h > run.maxPixels) {
    const scale = Math.sqrt(run.maxPixels / (w * h))
    w *= scale
    h *= scale
  }
  const snap = (n) => Math.min(run.maxSide, Math.max(run.minSide, Math.floor(n / run.multiple) * run.multiple))
  return { width: snap(w), height: snap(h) }
}

/**
 * A request as the engine runs it, from what a page sent: { prompt,
 * negativePrompt, width, height, steps, seed } checked and brought within the
 * model's limits. Throws ERR_BAD_PROMPT for an empty prompt.
 */
export function checkRequest (input, model, { random = () => randomInt(0, MAX_SEED + 1) } = {}) {
  const req = input && typeof input === 'object' ? input : {}
  const prompt = cleanText(req.prompt, MAX_PROMPT)
  if (!prompt) throw new ImageError('Say what the picture should show', 'ERR_BAD_PROMPT')
  const negativePrompt = cleanText(req.negativePrompt, MAX_NEGATIVE)
  const { width, height } = fitSize(req.width, req.height, model.run)
  const asked = int(req.steps)
  const steps = asked && asked > 0 ? Math.min(asked, model.run.maxSteps) : model.run.steps
  const seedIn = int(req.seed)
  const seed = seedIn !== null && seedIn >= 0 && seedIn <= MAX_SEED ? seedIn : random()
  return { prompt, negativePrompt, width, height, steps, seed }
}

// sd-cli's arguments: an array for spawn, no shell. Every value is either
// ours (paths in folders PeerSky made, numbers) or from the model catalog.
export function sdArgs ({ files, promptFile, negativeFile = null, out, width, height, steps, seed, run }) {
  const args = []
  for (const f of files) {
    const flag = ROLE_FLAGS[f.role]
    if (!flag) throw new ImageError(`Unknown model file role: ${f.role}`, 'ERR_BAD_MODEL')
    args.push(flag, f.path)
  }
  args.push('--prompt-file', promptFile)
  if (negativeFile) args.push('--negative-prompt-file', negativeFile)
  args.push(
    '-W', String(width),
    '-H', String(height),
    '--steps', String(steps),
    '--cfg-scale', String(run.cfg),
    '-s', String(seed),
    '-b', '1',
    '-o', out,
    // The PNG would otherwise carry the prompt and settings.
    '--disable-image-metadata'
  )
  if (run.sampler) args.push('--sampling-method', run.sampler)
  return args
}

// '/Users/me/x/model.gguf' -> 'model.gguf', and C:\ paths the same.
export function hidePaths (text) {
  return String(text)
    .replace(/(['"])(?:[A-Za-z]:)?[\\/][^'"]*[\\/]([^'"\\/]*)\1/g, '$1$2$1')
    .replace(/(^|[\s(=,])(?:[A-Za-z]:)?[\\/](?:[^\s'"\\/]+[\\/])+/g, '$1')
}

/**
 * Reads sd-cli's output as it comes. Progress bars end in a carriage
 * return: '|####| 196/196' while weights load, '|===>  | 3/20' for the steps
 * and, after "decoding", for the decoder. Weights load as each part is first
 * used, so only the loads before the first step count as loading the model.
 * push(text) returns the changes as { phase, step, steps } in order.
 */
export class ProgressParser {
  constructor () {
    this.partial = ''
    this.phase = 'load'
    this.stepped = false
    this.lines = []
  }

  push (text) {
    const out = []
    // eslint-disable-next-line no-control-regex
    const parts = (this.partial + text).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').split(/\r|\n/)
    this.partial = parts.pop()
    if (this.partial.length > 4096) this.partial = this.partial.slice(-4096)
    for (const part of parts) {
      const event = this._line(part)
      if (event) out.push(event)
    }
    return out
  }

  _line (raw) {
    const line = raw.trim()
    if (!line) return null
    const bar = /\|([=#> ]{1,200})\|\s*(\d{1,6})\/(\d{1,6})\b/.exec(line)
    if (bar) {
      const step = Number(bar[2])
      const steps = Number(bar[3])
      if (!(steps > 0) || step > steps) return null
      if (bar[1].includes('#')) return this.stepped ? null : { phase: 'load', step, steps }
      if (this.phase === 'decode') return { phase: 'decode', step, steps }
      this.stepped = true
      return { phase: 'steps', step, steps }
    }
    this.lines.push(line.slice(0, 500))
    if (this.lines.length > LOG_LINES) this.lines.shift()
    if (/\bgenerating image\b|\bsampling using\b/i.test(line)) { this.phase = 'steps'; return null }
    if (/\bdecoding\b.*latent|\bdecode_first_stage\b/i.test(line)) return this._phase('decode')
    if (/\bsave result image\b/i.test(line)) return this._phase('save')
    return null
  }

  _phase (phase) {
    if (this.phase === phase) return null
    this.phase = phase
    return { phase }
  }

  // The lines that say what went wrong, without folder names.
  reason () {
    const tail = this.lines.slice(-LOG_LINES)
    const errors = tail.filter((l) => /^\[E\]|error|fail|abort|unable|cannot|out of memory|invalid/i.test(l))
    return hidePaths((errors.length ? errors.slice(-3) : tail.slice(-2)).join(' | ')).slice(0, 600)
  }
}

function memoryError (text) {
  return /out of memory|failed to allocate|insufficient memory|OutOfMemory|cudaMalloc failed|ErrorOutOfDeviceMemory|bad_alloc/i.test(text)
}

// What dyld, the Windows loader or ld.so say when the program cannot start.
function loaderError (text) {
  return /built for (macOS|mac os)|Library not loaded|Symbol not found|image not found|error while loading shared libraries|GLIBC_|STATUS_DLL_NOT_FOUND|0xc0000135/i.test(text)
}

// Electron's own settings mean nothing to sd-cli.
export function childEnv (base = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || /^ELECTRON_/i.test(key) || /^NODE_OPTIONS$/i.test(key)) continue
    env[key] = value
  }
  return env
}

function pngSize (buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE) || buf.toString('latin1', 12, 16) !== 'IHDR') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/**
 * The engine: one picture at a time, the rest wait their turn.
 *
 *   models    ImageModels (models.js), for the model's files
 *   findCli   async () => path of sd-cli, or null
 *   spawn     child_process.spawn, or a fake in tests
 *   memory    the computer's memory in bytes
 */
export function createImageEngine ({ models, findCli, spawn = nodeSpawn, tmpDir = () => os.tmpdir(), memory = () => os.totalmem(), now = () => Date.now() } = {}) {
  let running = false
  const waiting = []
  const live = new Set()

  function stopAll () {
    for (const child of live) {
      try { child.kill('SIGKILL') } catch {}
    }
  }

  // The turn to run sd-cli: at once when nothing runs, else after the
  // pictures asked for before, at most MAX_WAITING of them.
  function acquire (signal) {
    if (!running) {
      running = true
      return Promise.resolve()
    }
    if (waiting.length >= MAX_WAITING) return Promise.reject(new ImageError('Busy making other pictures. Try again in a moment.', 'ERR_BUSY'))
    return new Promise((resolve, reject) => {
      const onabort = () => {
        const i = waiting.indexOf(entry)
        if (i !== -1) waiting.splice(i, 1)
        reject(new ImageError('Stopped', 'ERR_ABORTED'))
      }
      const entry = {
        resolve: () => { signal?.removeEventListener('abort', onabort); resolve() }
      }
      waiting.push(entry)
      signal?.addEventListener('abort', onabort, { once: true })
    })
  }

  // The next picture's turn, or none running.
  function release () {
    const entry = waiting.shift()
    if (entry) entry.resolve()
    else running = false
  }

  /**
   * generate({ model, prompt, negativePrompt, width, height, steps, seed },
   * { signal, onProgress, timeout }) -> PNG bytes as a Buffer. onProgress
   * hears { phase: 'start', seed, width, height, steps } first, then
   * { phase, step, steps } as sd-cli reports.
   */
  async function generate (input, { signal, onProgress, timeout = DEFAULT_TIMEOUT } = {}) {
    if (signal?.aborted) throw new ImageError('Stopped', 'ERR_ABORTED')
    const model = imageModel(input?.model)
    if (!model) throw new ImageError('Choose a picture model in Settings first', 'ERR_NO_MODEL')
    const request = checkRequest(input, model)
    if (memory() < model.need) {
      throw new ImageError(`${model.name} needs about ${Math.ceil(model.need / GiB)} GB of memory, more than this computer has`, 'ERR_TOO_BIG')
    }
    await acquire(signal)
    let tmp = null
    try {
      const files = await models.paths(model.id)
      if (!files) throw new ImageError(`${model.name} is not on this computer. Get it in Settings.`, 'ERR_NO_MODEL')
      const cli = await findCli()
      if (!cli) throw new ImageError('Making pictures is not available on this computer', 'ERR_NO_ENGINE')
      if (signal?.aborted) throw new ImageError('Stopped', 'ERR_ABORTED')
      // What a PeerSky that crashed left behind goes first.
      await sweepImageTmp(tmpDir(), { now }).catch(() => {})
      tmp = await fs.mkdtemp(path.join(tmpDir(), TMP_PREFIX))
      await fs.chmod(tmp, 0o700).catch(() => {})
      await fs.writeFile(path.join(tmp, OWNER_FILE), String(process.pid), { mode: 0o600 })
      const promptFile = path.join(tmp, 'prompt.txt')
      await fs.writeFile(promptFile, request.prompt, { mode: 0o600 })
      let negativeFile = null
      if (request.negativePrompt) {
        negativeFile = path.join(tmp, 'negative.txt')
        await fs.writeFile(negativeFile, request.negativePrompt, { mode: 0o600 })
      }
      const out = path.join(tmp, 'picture.png')
      const args = sdArgs({ files, promptFile, negativeFile, out, ...request, run: model.run })
      const tell = (event) => { try { onProgress?.(event) } catch {} }
      tell({ phase: 'start', seed: request.seed, width: request.width, height: request.height, steps: request.steps })
      const started = now()
      await runCli({ cli, args, cwd: tmp, signal, timeout: Math.min(Math.max(Number(timeout) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT), tell })
      let st
      try { st = await fs.stat(out) } catch { throw new ImageError('The picture was not made', 'ERR_ENGINE_FAILED') }
      if (!st.isFile() || st.size > MAX_PNG) throw new ImageError('The picture is not one PeerSky can show', 'ERR_BAD_OUTPUT')
      const png = await fs.readFile(out)
      const size = pngSize(png)
      if (!size || size.width !== request.width || size.height !== request.height) throw new ImageError('The picture is not one PeerSky can show', 'ERR_BAD_OUTPUT')
      tell({ phase: 'done', ms: now() - started })
      return png
    } finally {
      if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
      release()
    }
  }

  function runCli ({ cli, args, cwd, signal, timeout, tell }) {
    return new Promise((resolve, reject) => {
      const parser = new ProgressParser()
      let child
      try {
        child = spawn(cli, args, { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false })
      } catch (err) {
        return reject(new ImageError('Making pictures is not available on this computer', 'ERR_NO_ENGINE', { cause: err }))
      }
      live.add(child)
      let stderr = ''
      let ended = null
      let killTimer = null
      const stop = (reason) => {
        if (ended) return
        ended = reason
        try { child.kill('SIGTERM') } catch {}
        killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, KILL_GRACE)
      }
      const onabort = () => stop(new ImageError('Stopped', 'ERR_ABORTED'))
      signal?.addEventListener('abort', onabort, { once: true })
      const timer = setTimeout(() => stop(new ImageError('Making the picture took too long', 'ERR_TIMEOUT')), timeout)
      const read = (text) => { for (const event of parser.push(text)) tell(event) }
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', read)
      child.stderr?.on('data', (text) => {
        stderr = (stderr + text).slice(-16 * 1024)
        read(text)
      })
      let settled = false
      const finish = (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(killTimer)
        signal?.removeEventListener('abort', onabort)
        live.delete(child)
        if (err) reject(err)
        else resolve()
      }
      child.on('error', (err) => {
        finish(err.code === 'ENOENT' || err.code === 'EACCES'
          ? new ImageError('Making pictures is not available on this computer', 'ERR_NO_ENGINE', { cause: err })
          : new ImageError(`Could not start making the picture: ${err.message}`, 'ERR_ENGINE_FAILED'))
      })
      // 'close' comes after the output is all read, so the reason is whole.
      child.on('close', (code, sig) => {
        if (ended) return finish(ended)
        if (code === 0) return finish(null)
        const text = `${parser.lines.join('\n')}\n${stderr}`
        if (memoryError(text)) return finish(new ImageError('Not enough memory to make this picture. Try a smaller size or a smaller model.', 'ERR_MEMORY'))
        if (loaderError(text)) return finish(new ImageError('The picture engine does not run on this computer', 'ERR_ENGINE_BROKEN', { reason: hidePaths(stderr.slice(-600)) }))
        finish(new ImageError('The picture could not be made', 'ERR_ENGINE_FAILED', { exitCode: code, signal: sig, reason: parser.reason() }))
      })
    })
  }

  return {
    generate,
    busy: () => !!running,
    waiting: () => waiting.length,
    stopAll
  }
}
