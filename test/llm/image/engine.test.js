// Making a picture (src/llm/image/engine.js) with sd-cli as a stand-in:
// test/llm/image/fake-sd-cli.mjs, run by node as a real child process, so
// the arguments, the prompt file, progress, stopping and clean-up all go
// through a process as they do with stable-diffusion.cpp.

import { expect } from 'chai'
import { spawn as nodeSpawn } from 'child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { imageModel } from '../../../src/llm/image/catalog.js'
import {
  ProgressParser, checkRequest, childEnv, cleanText, createImageEngine, fitSize, hidePaths, sdArgs, sweepImageTmp, MAX_PROMPT, MAX_SEED, MAX_TIMEOUT
} from '../../../src/llm/image/engine.js'

const FAKE = fileURLToPath(new URL('./fake-sd-cli.mjs', import.meta.url))
const GiB = 1024 ** 3
const SDXS = imageModel('sdxs-512')
const KLEIN = imageModel('flux2-klein-4b')

// sd-cli's output for one 4-step picture, as the pinned build printed it
// (paths shortened). Bars end in a carriage return and an erase sequence.
const REAL_OUTPUT = [
  "[I] loading model from '/models/sdxs.safetensors' --- diffusion_engine.cpp:685\n",
  '[I] Version: SDXS (512-DS)  --- diffusion_engine.cpp:975\n',
  '[I] generate_image 512x512 --- image.cpp:869\n',
  '[I] sampling using Euler A method --- request.cpp:477\n',
  '\r  |##################################################| 196/196 -   1.14GB/s\u001b[K\n',
  '[I] loading tensors completed, taking 0.20s --- model_loader.cpp:1431\n',
  '[I] generating image: 1/1 - seed 7 --- image.cpp:920\n',
  '\r  |##################################################| 280/280 -   2.87GB/s\u001b[K\n',
  '\r  |============>                                     | 1/4 -   2.36it/s\u001b[K',
  '\r  |=========================>                        | 2/4 -   4.79it/s\u001b[K',
  '\r  |=====================================>            | 3/4 -   4.51it/s\u001b[K',
  '\r  |==================================================| 4/4 -   4.69it/s\u001b[K\n',
  '[I] sampling completed, taking 0.75s --- image.cpp:953\n',
  '[I] decoding 1 latents --- image.cpp:605\n',
  '\r  |##################################################| 67/67 -  11.32MB/s\u001b[K\n',
  '[I] decode_first_stage completed, taking 0.67s --- image.cpp:675\n',
  "[I] save result image 0 to 'picture.png' (success) --- main.cpp:495\n"
].join('')

// A store with the model's files "here" at made-up paths.
function fakeModels (installed = true) {
  return {
    async paths (id) {
      const model = imageModel(id)
      return installed && model ? model.files.map((f) => ({ role: f.role, path: `/models/${f.sha256}/${path.basename(f.path)}` })) : null
    }
  }
}

describe('AI pictures: the engine', function () {
  this.timeout(20000)
  let tmp
  let log

  beforeEach(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'peersky-image-test-'))
    log = path.join(tmp, 'fake-sd.json')
    process.env.FAKE_SD_LOG = log
  })

  afterEach(async () => {
    await stopFakes()
    delete process.env.FAKE_SD_LOG
    await rm(tmp, { recursive: true, force: true })
  })

  // The fake sd-cli as a real process: node runs the script with the
  // arguments the engine passes to sd-cli.
  const spawns = []
  // Every fake still running. A "hang" fake never ends by itself, so a test
  // that times out or fails before it stops one would leave it running.
  const fakes = new Set()
  function engine (opts = {}) {
    return createImageEngine({
      models: fakeModels(),
      findCli: async () => '/opt/sd/sd-cli',
      tmpDir: () => tmp,
      memory: () => 32 * GiB,
      spawn: (cli, args, options) => {
        spawns.push({ cli, args, options })
        const child = nodeSpawn(process.execPath, [FAKE, ...args], options)
        fakes.add(child)
        child.once('exit', () => fakes.delete(child))
        return child
      },
      ...opts
    })
  }

  // After each test, whatever it left running.
  async function stopFakes () {
    await Promise.all([...fakes].map((child) => new Promise((resolve) => {
      child.once('exit', resolve)
      child.kill('SIGKILL')
    })))
  }

  async function leftovers () {
    return (await readdir(tmp)).filter((name) => name.startsWith('peersky-image-'))
  }

  describe('requests', () => {
    it('keeps a prompt as text, however it looks, and cleans control characters out', () => {
      expect(cleanText('  -o /etc/passwd --help \u0000\u0007 ', 100)).to.equal('-o /etc/passwd --help')
      expect(cleanText('line one\r\nline two', 100)).to.equal('line one\nline two')
      expect(cleanText({ toString: () => 'x' }, 100)).to.equal('')
      expect(cleanText('a'.repeat(5000), MAX_PROMPT)).to.have.length(MAX_PROMPT)
    })

    it('refuses an empty prompt', () => {
      expect(() => checkRequest({ prompt: '  \n ' }, SDXS)).to.throw().with.property('code', 'ERR_BAD_PROMPT')
      expect(() => checkRequest(null, SDXS)).to.throw().with.property('code', 'ERR_BAD_PROMPT')
    })

    it('brings sizes within the model and to its multiple', () => {
      expect(fitSize(undefined, undefined, SDXS.run)).to.deep.equal({ width: 512, height: 512 })
      expect(fitSize(100, 5000, SDXS.run)).to.deep.equal({ width: 256, height: 768 })
      expect(fitSize(700, 700, SDXS.run)).to.deep.equal({ width: 640, height: 640 })
      // Too many pixels: smaller, the same shape.
      const big = fitSize(1536, 1536, KLEIN.run)
      expect(big.width * big.height).to.be.at.most(KLEIN.run.maxPixels)
      expect(big.width).to.equal(big.height)
      expect(big.width % 16).to.equal(0)
      expect(fitSize(NaN, Infinity, KLEIN.run)).to.deep.equal({ width: 1024, height: 1024 })
    })

    it('keeps steps and seeds in range', () => {
      const req = checkRequest({ prompt: 'a cat', steps: 99, seed: 5 }, SDXS)
      expect(req.steps).to.equal(SDXS.run.maxSteps)
      expect(req.seed).to.equal(5)
      expect(checkRequest({ prompt: 'a cat', steps: 0 }, SDXS).steps).to.equal(SDXS.run.steps)
      expect(checkRequest({ prompt: 'a cat', steps: -3 }, KLEIN).steps).to.equal(KLEIN.run.steps)
      expect(checkRequest({ prompt: 'a cat', seed: -1 }, SDXS, { random: () => 42 }).seed).to.equal(42)
      expect(checkRequest({ prompt: 'a cat', seed: MAX_SEED + 1 }, SDXS, { random: () => 43 }).seed).to.equal(43)
    })
  })

  describe('arguments', () => {
    it('passes the prompt as a file, never on the command line, and keeps it out of the PNG', () => {
      const args = sdArgs({
        files: [{ role: 'diffusion', path: '/m/d.gguf' }, { role: 'llm', path: '/m/l.gguf' }, { role: 'vae', path: '/m/v.safetensors' }],
        promptFile: '/t/prompt.txt',
        out: '/t/picture.png',
        width: 1024,
        height: 768,
        steps: 4,
        seed: 9,
        run: KLEIN.run
      })
      expect(args).to.deep.equal([
        '--diffusion-model', '/m/d.gguf', '--llm', '/m/l.gguf', '--vae', '/m/v.safetensors',
        '--prompt-file', '/t/prompt.txt',
        '-W', '1024', '-H', '768', '--steps', '4', '--cfg-scale', '1', '-s', '9', '-b', '1', '-o', '/t/picture.png',
        '--disable-image-metadata', '--sampling-method', 'euler'
      ])
      expect(() => sdArgs({ files: [{ role: 'lora', path: '/x' }], promptFile: 'p', out: 'o', width: 1, height: 1, steps: 1, seed: 1, run: SDXS.run })).to.throw()
    })

    it("leaves Electron's settings and every secret out of sd-cli's environment", async () => {
      const env = await childEnv({
        PATH: '/bin',
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--require x',
        HOME: '/h',
        DRI_PRIME: '1',
        AWS_SECRET_ACCESS_KEY: 'scratch-secret',
        GITHUB_TOKEN: 'scratch-secret',
        HF_TOKEN: 'scratch-secret',
        MY_API_KEY: 'scratch-secret',
        HTTPS_PROXY: 'http://me:scratch-secret@proxy.example.com:8080',
        DATABASE_URL: 'postgres://me:scratch-secret@db.example.com/x'
      })
      expect(env).to.deep.equal({ PATH: '/bin', HOME: '/h', DRI_PRIME: '1' })
      expect(JSON.stringify(env)).to.not.include('scratch-secret')
    })
  })

  describe('progress', () => {
    it("reads sd-cli's real output in any chunks", () => {
      for (const size of [1, 7, 64, REAL_OUTPUT.length]) {
        const parser = new ProgressParser()
        const events = []
        for (let i = 0; i < REAL_OUTPUT.length; i += size) events.push(...parser.push(REAL_OUTPUT.slice(i, i + size)))
        expect(events, `chunks of ${size}`).to.deep.equal([
          { phase: 'load', step: 196, steps: 196 },
          { phase: 'load', step: 280, steps: 280 },
          { phase: 'steps', step: 1, steps: 4 },
          { phase: 'steps', step: 2, steps: 4 },
          { phase: 'steps', step: 3, steps: 4 },
          { phase: 'steps', step: 4, steps: 4 },
          { phase: 'decode' },
          { phase: 'save' }
        ])
      }
    })

    it('says what went wrong without folder names', () => {
      const parser = new ProgressParser()
      parser.push("[I] loading model from '/Users/someone/Library/models/x.gguf'\n[E] failed to load /Users/someone/Library/models/x.gguf\n")
      expect(parser.reason()).to.not.include('/Users/someone')
      expect(parser.reason()).to.include('x.gguf')
      expect(hidePaths('C:\\Users\\me\\models\\m.gguf failed')).to.equal('m.gguf failed')
    })
  })

  describe('generate', () => {
    it('makes a picture and hands back its PNG bytes, with progress, and leaves no files behind', async () => {
      const events = []
      const png = await engine().generate({ model: 'sdxs-512', prompt: '-o /tmp/evil.png "quoted" ünïcödé', width: 384, height: 640, steps: 2, seed: 7 }, { onProgress: (e) => events.push(e) })
      expect(png.subarray(1, 4).toString()).to.equal('PNG')
      expect(png.readUInt32BE(16)).to.equal(384)
      expect(png.readUInt32BE(20)).to.equal(640)
      const seen = JSON.parse(await readFile(log, 'utf8'))
      // The prompt reached sd-cli whole, through the file.
      expect(seen.prompt).to.equal('-o /tmp/evil.png "quoted" ünïcödé')
      expect(seen.args).to.not.include(seen.prompt)
      expect(seen.args.filter((a) => a === '-o')).to.have.length(1)
      expect(seen.args).to.include('--disable-image-metadata')
      expect(spawns.at(-1).options.shell).to.equal(false)
      expect(events[0]).to.deep.equal({ phase: 'start', seed: 7, width: 384, height: 640, steps: 2 })
      expect(events.filter((e) => e.phase === 'steps').map((e) => e.step)).to.deep.equal([1, 2])
      expect(events.at(-1).phase).to.equal('done')
      expect(await leftovers()).to.deep.equal([])
    })

    // A picture's folder as a PeerSky that crashed left it: what was asked
    // for, the picture, and which PeerSky made it.
    async function left (name, owner) {
      const folder = path.join(tmp, name)
      await mkdir(folder)
      await writeFile(path.join(folder, 'prompt.txt'), 'a private thing to draw')
      await writeFile(path.join(folder, 'picture.png'), 'PNG')
      if (owner !== undefined) await writeFile(path.join(folder, 'owner'), String(owner))
      return folder
    }

    it('deletes what a picture left behind when PeerSky crashed, and nothing else', async () => {
      const DEAD = 4001
      const OTHER = 4002
      const running = (pid) => pid === OTHER
      await left('peersky-image-dead01', DEAD)
      await left('peersky-image-live01', OTHER)
      await left('peersky-image-mine01', process.pid)
      await left('peersky-image-young1')
      await left('peersky-image-odd001', 'not a number')
      // Not a picture's folder: another name, a file, a link to a folder.
      await left('peersky-image-test-abc', DEAD)
      await left('peersky-images', DEAD)
      await writeFile(path.join(tmp, 'peersky-image-file01'), 'x')
      const outside = await left('elsewhere', DEAD)
      await symlink(outside, path.join(tmp, 'peersky-image-link01'))

      expect(await sweepImageTmp(tmp, { running })).to.equal(1)
      const names = (await readdir(tmp)).sort()
      expect(names).to.not.include('peersky-image-dead01')
      for (const kept of ['peersky-image-live01', 'peersky-image-mine01', 'peersky-image-young1', 'peersky-image-odd001', 'peersky-image-test-abc', 'peersky-images', 'peersky-image-file01', 'peersky-image-link01', 'elsewhere']) {
        expect(names, kept).to.include(kept)
      }
      expect(await readFile(path.join(outside, 'prompt.txt'), 'utf8')).to.equal('a private thing to draw')

      // Older than any picture may take: gone whoever made it, but never
      // this PeerSky's own, nor what is not a picture's folder.
      const later = () => Date.now() + MAX_TIMEOUT + 2 * 60_000
      expect(await sweepImageTmp(tmp, { running, now: later })).to.equal(3)
      const after = (await readdir(tmp)).sort()
      expect(after).to.deep.equal(['elsewhere', 'peersky-image-file01', 'peersky-image-link01', 'peersky-image-mine01', 'peersky-image-test-abc', 'peersky-images'])
      expect(await sweepImageTmp(path.join(tmp, 'no such folder'))).to.equal(0)
    })

    it('clears what a crash left before it makes the next picture', async () => {
      // No PeerSky has this process id: one above any a system hands out.
      await left('peersky-image-crash1', 2 ** 30)
      const png = await engine().generate({ model: 'sdxs-512', prompt: 'a lighthouse', width: 384, height: 384, steps: 1, seed: 1 })
      expect(png.subarray(1, 4).toString()).to.equal('PNG')
      expect(await leftovers()).to.deep.equal([])
      // The picture's own folder said which PeerSky made it.
      const seen = JSON.parse(await readFile(log, 'utf8'))
      expect(seen.prompt).to.equal('a lighthouse')
    })

    it('stops sd-cli when asked, and cleans up', async () => {
      const controller = new AbortController()
      const run = engine().generate({ model: 'sdxs-512', prompt: 'hang' }, { signal: controller.signal })
      await new Promise((resolve) => setTimeout(resolve, 300))
      controller.abort()
      const err = await run.then(() => null, (e) => e)
      expect(err).to.have.property('code', 'ERR_ABORTED')
      expect(await leftovers()).to.deep.equal([])
    })

    it('stops sd-cli after the time limit', async () => {
      const err = await engine().generate({ model: 'sdxs-512', prompt: 'hang' }, { timeout: 1000 }).then(() => null, (e) => e)
      expect(err).to.have.property('code', 'ERR_TIMEOUT')
      expect(await leftovers()).to.deep.equal([])
    })

    it('tells a lack of memory from other failures, without paths', async () => {
      const oom = await engine().generate({ model: 'sdxs-512', prompt: 'oom' }).then(() => null, (e) => e)
      expect(oom).to.have.property('code', 'ERR_MEMORY')
      const crash = await engine().generate({ model: 'sdxs-512', prompt: 'crash' }).then(() => null, (e) => e)
      expect(crash).to.have.property('code', 'ERR_ENGINE_FAILED')
      expect(crash.exitCode).to.equal(3)
      expect(crash.reason).to.include('model.gguf').and.not.include('/home/someone')
    })

    it('refuses a picture of another size than asked', async () => {
      const err = await engine().generate({ model: 'sdxs-512', prompt: 'wrong size' }).then(() => null, (e) => e)
      expect(err).to.have.property('code', 'ERR_BAD_OUTPUT')
    })

    it('needs the model here, the engine, and memory enough', async () => {
      const missing = await engine({ models: fakeModels(false) }).generate({ model: 'sdxs-512', prompt: 'a cat' }).then(() => null, (e) => e)
      expect(missing).to.have.property('code', 'ERR_NO_MODEL')
      const unknown = await engine().generate({ model: 'sd-turbo', prompt: 'a cat' }).then(() => null, (e) => e)
      expect(unknown).to.have.property('code', 'ERR_NO_MODEL')
      const noEngine = await engine({ findCli: async () => null }).generate({ model: 'sdxs-512', prompt: 'a cat' }).then(() => null, (e) => e)
      expect(noEngine).to.have.property('code', 'ERR_NO_ENGINE')
      const small = await engine({ memory: () => 4 * GiB }).generate({ model: 'z-image-turbo', prompt: 'a cat' }).then(() => null, (e) => e)
      expect(small).to.have.property('code', 'ERR_TOO_BIG')
      const gone = await engine({ spawn: (cli, args, options) => nodeSpawn(path.join(tmp, 'no-such-program'), args, options) })
        .generate({ model: 'sdxs-512', prompt: 'a cat' }).then(() => null, (e) => e)
      expect(gone).to.have.property('code', 'ERR_NO_ENGINE')
      expect(await leftovers()).to.deep.equal([])
    })

    it('makes one picture at a time, lets two wait, and refuses more', async () => {
      const e = engine()
      let running = 0
      let most = 0
      const order = []
      const one = (i) => e.generate({ model: 'sdxs-512', prompt: `picture ${i}`, seed: i }, {
        onProgress: (ev) => {
          if (ev.phase === 'start') { running++; most = Math.max(most, running); order.push(i) }
          if (ev.phase === 'done') running--
        }
      }).then(() => 'ok', (err) => err.code)
      const results = await Promise.all([one(0), one(1), one(2), one(3)])
      expect(results).to.deep.equal(['ok', 'ok', 'ok', 'ERR_BUSY'])
      expect(most).to.equal(1)
      expect(order).to.deep.equal([0, 1, 2])
      expect(e.busy()).to.equal(false)
    })

    it('lets a waiting picture be stopped before its turn', async () => {
      const e = engine()
      const first = new AbortController()
      const second = new AbortController()
      const a = e.generate({ model: 'sdxs-512', prompt: 'hang' }, { signal: first.signal }).then(() => 'ok', (err) => err.code)
      const b = e.generate({ model: 'sdxs-512', prompt: 'a cat' }, { signal: second.signal }).then(() => 'ok', (err) => err.code)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(e.waiting()).to.equal(1)
      second.abort()
      expect(await b).to.equal('ERR_ABORTED')
      expect(e.waiting()).to.equal(0)
      first.abort()
      expect(await a).to.equal('ERR_ABORTED')
      // The turn passed on: the next one runs.
      expect(await e.generate({ model: 'sdxs-512', prompt: 'a dog' }).then((png) => png.length)).to.be.above(0)
    })
  })

  // As a test that times out leaves it: a fake that never ends, still running
  // when its test is over. The next test finds it gone.
  describe('clean-up', () => {
    let left = null

    it('leaves a picture running when the test ends', async () => {
      engine().generate({ model: 'sdxs-512', prompt: 'hang' }).catch(() => {})
      for (let i = 0; i < 100 && fakes.size === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(fakes.size).to.equal(1)
      left = [...fakes][0]
    })

    it('finds that fake stopped by the next test', () => {
      expect(left).to.not.equal(null)
      expect(left.exitCode !== null || left.signalCode !== null).to.equal(true)
      expect(fakes.size).to.equal(0)
    })
  })
})
