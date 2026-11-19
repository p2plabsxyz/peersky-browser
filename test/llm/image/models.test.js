// The picture models PeerSky offers (src/llm/image/catalog.js) and the
// folder they live in (src/llm/image/models.js), with downloads faked.

import { expect } from 'chai'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { IMAGE_MODELS, SD_ASSETS, fileUrl, imageModel, modelBytes, recommendedImageModels } from '../../../src/llm/image/catalog.js'
import { ImageModels } from '../../../src/llm/image/models.js'

const GiB = 1024 ** 3
const COMMIT = /^[0-9a-f]{40}$/
const SHA = /^[0-9a-f]{64}$/

describe('AI pictures: models', function () {
  describe('the catalog', () => {
    it('pins every file by commit, size and checksum', () => {
      for (const m of IMAGE_MODELS) {
        expect(m.files.length, m.id).to.be.at.least(1)
        for (const f of m.files) {
          expect(f.revision, `${m.id} ${f.path}`).to.match(COMMIT)
          expect(f.sha256).to.match(SHA)
          expect(f.bytes).to.be.a('number').above(1e6)
          expect(fileUrl(f)).to.equal(`https://huggingface.co/${f.repo}/resolve/${f.revision}/${f.path}`)
        }
        expect(m.run.steps).to.be.at.most(m.run.maxSteps)
        expect(m.run.size % m.run.multiple).to.equal(0)
      }
      for (const [key, asset] of Object.entries(SD_ASSETS)) {
        expect(asset.sha256, key).to.match(SHA)
        expect(asset.size).to.be.above(1e6)
      }
    })

    it('offers only models whose licenses let anyone run them', () => {
      for (const m of IMAGE_MODELS) {
        expect(m.license.name, m.id).to.match(/^(Apache 2\.0|MIT|CreativeML Open RAIL\+\+-M|CreativeML Open RAIL-M)$/)
        expect(m.license.url).to.match(/^https:\/\//)
      }
      expect(IMAGE_MODELS.map((m) => m.id)).to.not.include.members(['sd-turbo', 'sdxl-turbo', 'flux1-dev', 'flux2-dev'])
    })

    it('recommends by memory, the smallest first', () => {
      const list = recommendedImageModels({ memory: 8 * GiB })
      expect(list.map((m) => m.id)).to.deep.equal(IMAGE_MODELS.map((m) => m.id))
      expect(list.map((m) => m.fits)).to.deep.equal([true, true, false])
      expect(list[0].bytes).to.equal(modelBytes(imageModel('sdxs-512')))
    })
  })

  describe('the folder', () => {
    let dir
    beforeEach(async () => { dir = path.join(await mkdtemp(path.join(os.tmpdir(), 'peersky-image-models-')), 'images') })
    afterEach(async () => { await rm(path.dirname(dir), { recursive: true, force: true }) })

    // A catalog of small files, so nothing big is written. b and c share a
    // file, as two models with the same decoder would.
    const file = (n, role, name) => ({ role, repo: 'org/repo', revision: 'a'.repeat(40), path: `sub/${name}`, bytes: 1000 + n, sha256: String(n).repeat(64).slice(0, 64) })
    const shared = file(4, 'vae', 'vae.safetensors')
    const model = (id, files, need) => ({ id, name: id.toUpperCase(), tier: 'small', why: '', source: 'https://example.com/', license: { name: 'MIT', url: 'https://example.com/' }, files, need })
    const CATALOG = [
      model('a', [file(1, 'model', 'a.safetensors')], 2 * GiB),
      model('b', [file(2, 'diffusion', 'b.gguf'), file(3, 'llm', 'llm.gguf'), shared], 8 * GiB),
      model('c', [file(5, 'diffusion', 'c.gguf'), shared], 10 * GiB)
    ]

    // A download that writes the pinned number of bytes, and remembers what it was asked.
    function fakeDownload () {
      const asked = []
      async function download ({ url, file, bytes, onprogress, signal }) {
        asked.push({ url, file })
        if (signal?.aborted) throw Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' })
        onprogress?.({ received: Math.floor(bytes / 2), total: bytes })
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, Buffer.alloc(bytes))
        return file
      }
      download.asked = asked
      return download
    }

    const roomy = async () => ({ bavail: 1e12, bsize: 1 })
    const store = (opts = {}) => new ImageModels({ dir, download: fakeDownload(), statfs: roomy, catalog: CATALOG, ...opts })

    it('downloads each file of a model into a folder named by its checksum', async () => {
      const download = fakeDownload()
      const s = store({ download })
      const progress = []
      s.on('progress', (p) => progress.push(p))
      expect(await s.installed('b')).to.equal(false)
      expect(await s.paths('b')).to.equal(null)
      await s.download('b')
      const b = CATALOG[1]
      expect(download.asked.map((a) => a.url)).to.deep.equal(b.files.map(fileUrl))
      expect(await s.installed('b')).to.equal(true)
      const paths = await s.paths('b')
      expect(paths.map((p) => p.role)).to.deep.equal(['diffusion', 'llm', 'vae'])
      expect(paths[2].path).to.equal(path.join(dir, shared.sha256, 'vae.safetensors'))
      expect(progress.at(-1)).to.deep.equal({ id: 'b', received: modelBytes(b), total: modelBytes(b) })
      // A file of another size is not the model's.
      await writeFile(paths[0].path, 'short')
      expect(await s.installed('b')).to.equal(false)
    })

    it('fetches only what a model lacks', async () => {
      const download = fakeDownload()
      const s = store({ download })
      await s.download('b')
      await s.download('c')
      expect(download.asked.map((a) => path.basename(a.file))).to.deep.equal(['b.gguf', 'llm.gguf', 'vae.safetensors', 'c.gguf'])
    })

    it('joins a download already running, and can stop it', async () => {
      let release
      const gate = new Promise((resolve) => { release = resolve })
      const inner = fakeDownload()
      const slow = async (opts) => { await gate; return inner(opts) }
      const s = store({ download: slow })
      const a = s.download('a')
      const b = s.download('a')
      expect(a).to.equal(b)
      expect(s.downloads()).to.have.length(1)
      expect(s.cancel('a')).to.equal(true)
      release()
      expect(await a.then(() => 'done', (e) => e.code)).to.equal('ERR_ABORTED')
      expect(s.downloads()).to.have.length(0)
      expect(s.cancel('a')).to.equal(false)
    })

    it('leaves nothing of a download cancelled from Settings, but keeps what another model here uses', async () => {
      // Files come in until `name`, which waits, half written, until stopped.
      const blocking = (name, inner = fakeDownload()) => {
        const download = async (opts) => {
          inner.asked.push({ url: opts.url, file: opts.file })
          if (path.basename(opts.file) === name) {
            await mkdir(path.dirname(opts.file), { recursive: true })
            await writeFile(`${opts.file}.part`, 'half')
            download.waiting = true
            await new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Stopped'), { code: 'ERR_ABORTED' }))))
          }
          return inner(opts)
        }
        return download
      }
      const until = async (fn) => { while (!fn()) await new Promise((resolve) => setImmediate(resolve)) }

      // b gets two of its three files, then is cancelled while the third comes.
      const first = blocking('vae.safetensors')
      const s = store({ download: first })
      const going = s.download('b')
      await until(() => first.waiting)
      expect(await s.discard('b')).to.equal(true)
      expect(await going.then(() => 'done', (e) => e.code)).to.equal('ERR_ABORTED')
      expect(await readdir(dir)).to.deep.equal([])
      expect(await s.discard('b')).to.equal(false)

      // With c here, the file b shares with it stays.
      await store().download('c')
      const second = blocking('llm.gguf')
      const t = store({ download: second })
      const again = t.download('b')
      await until(() => second.waiting)
      expect(await t.discard('b')).to.equal(true)
      await again.catch(() => {})
      expect(await t.installed('c')).to.equal(true)
      expect((await readdir(dir)).sort()).to.deep.equal(CATALOG[2].files.map((f) => f.sha256).sort())

      // One that finished first keeps its model.
      const u = store()
      await u.download('a')
      expect(await u.discard('a')).to.equal(false)
      expect(await u.installed('a')).to.equal(true)
    })

    it('needs room for the whole model before it starts', async () => {
      const s = store({ statfs: async () => ({ bavail: GiB + 3000, bsize: 1 }) })
      expect(await s.download('b').then(() => null, (e) => e.code)).to.equal('ERR_NO_SPACE')
      expect(await s.download('nope').then(() => null, (e) => e.code)).to.equal('ERR_UNKNOWN_MODEL')
    })

    it('removes a model but keeps files another model here uses', async () => {
      const s = store()
      await s.download('b')
      await s.download('c')
      await s.remove('c')
      expect(await s.installed('c')).to.equal(false)
      expect(await s.installed('b')).to.equal(true)
      await s.remove('b')
      expect(await readdir(dir)).to.deep.equal([])
    })

    it('lists the models with what is here, and clears folders no model names and week-old parts', async () => {
      const a = CATALOG[0].files[0]
      await mkdir(path.join(dir, 'f'.repeat(64)), { recursive: true })
      await mkdir(path.join(dir, a.sha256), { recursive: true })
      const old = path.join(dir, a.sha256, 'a.safetensors.part')
      await writeFile(old, 'x')
      const week = new Date(Date.now() - 8 * 24 * 3600 * 1000)
      await utimes(old, week, week)
      await mkdir(path.join(dir, 'notes'), { recursive: true })
      const s = store()
      await s.download('b')
      const list = await s.list({ memory: 9 * GiB })
      expect(list.map((m) => [m.id, m.installed, m.fits])).to.deep.equal([['a', false, true], ['b', true, true], ['c', false, false]])
      expect((await readdir(dir)).sort()).to.deep.equal(['notes', a.sha256, ...CATALOG[1].files.map((f) => f.sha256)].sort())
      expect(await readdir(path.join(dir, a.sha256))).to.deep.equal([])
    })
  })
})
