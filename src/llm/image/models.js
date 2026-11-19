// The picture models on this computer, in a folder of their own beside the
// AI mesh's text models (<userData>/ai-mesh/images). Only the models in
// catalog.js are offered, so the catalog is the index: a model is there when
// each of its files is, at <dir>/<sha256>/<name>, at its pinned size. A file
// only gets that name after its checksum matched, and models that share a
// file share the copy.

import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { IMAGE_MODELS, baseName, fileUrl, modelBytes, recommendedImageModels } from './catalog.js'
import { DownloadError, SPACE_MARGIN, downloadFile } from './download.js'

const KEY = /^[0-9a-f]{64}$/
const DAY = 24 * 60 * 60 * 1000
// Parts of downloads nobody came back for within a week are dropped.
const STALE = 7 * DAY

async function sizeOf (file) {
  try {
    const st = await fs.stat(file)
    return st.isFile() ? st.size : -1
  } catch {
    return -1
  }
}

export class ImageModels extends EventEmitter {
  constructor ({ dir, get, statfs = (p) => fs.statfs(p), download = downloadFile, catalog = IMAGE_MODELS } = {}) {
    super()
    this.catalog = catalog
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('The picture models need a folder')
    this.dir = dir
    this.get = get
    this.statfs = statfs
    this.downloadFile = download
    this.jobs = new Map() // model id -> { controller, promise, received, total }
    this.swept = null
  }

  model (id) {
    return this.catalog.find((m) => m.id === id) || null
  }

  filePath (file) {
    return path.join(this.dir, file.sha256, baseName(file))
  }

  async _has (file) {
    return (await sizeOf(this.filePath(file))) === file.bytes
  }

  async installed (id) {
    const model = this.model(id)
    if (!model) return false
    for (const f of model.files) if (!(await this._has(f))) return false
    return true
  }

  // [{ role, path }] for the engine, or null when a file is missing.
  async paths (id) {
    const model = this.model(id)
    if (!model || !(await this.installed(id))) return null
    return model.files.map((f) => ({ role: f.role, path: this.filePath(f) }))
  }

  // The catalog with what is on this computer: installed, and a download's
  // progress while one runs.
  async list ({ memory = Infinity } = {}) {
    await this.sweep()
    const out = []
    for (const m of recommendedImageModels({ memory, catalog: this.catalog })) {
      const job = this.jobs.get(m.id)
      out.push({ ...m, installed: await this.installed(m.id), downloading: job ? { received: job.received, total: job.total } : null })
    }
    return out
  }

  downloads () {
    return [...this.jobs.entries()].map(([id, job]) => ({ id, received: job.received, total: job.total }))
  }

  /**
   * Download every file of a model that is not here yet. Progress goes out
   * as 'progress' events { id, received, total }. A second call for the
   * same model joins the first.
   */
  download (id) {
    const model = this.model(id)
    if (!model) return Promise.reject(new DownloadError('Not a picture model PeerSky offers', 'ERR_UNKNOWN_MODEL'))
    const running = this.jobs.get(id)
    if (running) return running.promise
    const job = { controller: new AbortController(), received: 0, total: modelBytes(model), promise: null }
    this.jobs.set(id, job)
    job.promise = this._download(model, job).finally(() => {
      if (this.jobs.get(id) === job) this.jobs.delete(id)
    })
    return job.promise
  }

  async _download (model, job) {
    const signal = job.controller.signal
    const missing = []
    let done = 0
    for (const f of model.files) {
      if (await this._has(f)) done += f.bytes
      else missing.push(f)
    }
    // Room for all of it, not just the next file.
    const need = missing.reduce((sum, f) => sum + f.bytes, 0)
    await fs.mkdir(this.dir, { recursive: true })
    const stat = await this.statfs(this.dir).catch(() => null)
    if (need > 0 && stat && Number(stat.bavail) * Number(stat.bsize) < need + SPACE_MARGIN) {
      throw new DownloadError(`Not enough free disk space: this model needs ${((need + SPACE_MARGIN) / 1024 ** 3).toFixed(1)} GB`, 'ERR_NO_SPACE')
    }
    const emit = () => this.emit('progress', { id: model.id, received: job.received, total: job.total })
    job.received = done
    emit()
    for (const f of missing) {
      await this.downloadFile({
        url: fileUrl(f),
        file: this.filePath(f),
        bytes: f.bytes,
        sha256: f.sha256,
        get: this.get,
        signal,
        statfs: this.statfs,
        onprogress: ({ received }) => { job.received = done + received; emit() }
      })
      done += f.bytes
      job.received = done
      emit()
    }
    return { id: model.id, installed: true }
  }

  cancel (id) {
    const job = this.jobs.get(id)
    if (!job) return false
    job.controller.abort()
    return true
  }

  // Remove a model's files, except those another model on this computer, or
  // one coming in, still uses.
  async remove (id) {
    const model = this.model(id)
    if (!model) throw new DownloadError('Not a picture model PeerSky offers', 'ERR_UNKNOWN_MODEL')
    if (this.jobs.has(id)) {
      this.cancel(id)
      await this.jobs.get(id)?.promise.catch(() => {})
    }
    await this._removeFiles(model)
    return { id, installed: false }
  }

  // Cancel from Settings: the download stops and what it left goes, its
  // finished files too, unless another model uses them. A download that
  // ended first keeps its model. Resolves with whether one was stopped.
  async discard (id) {
    const model = this.model(id)
    const job = this.jobs.get(id)
    if (!model || !job) return false
    job.controller.abort()
    await job.promise.catch(() => {})
    if (await this.installed(id)) return false
    await this._removeFiles(model)
    return true
  }

  async _removeFiles (model) {
    const kept = new Set()
    for (const other of this.catalog) {
      if (other.id === model.id) continue
      if (this.jobs.has(other.id) || await this.installed(other.id)) for (const f of other.files) kept.add(f.sha256)
    }
    for (const f of model.files) {
      if (kept.has(f.sha256)) continue
      await fs.rm(path.join(this.dir, f.sha256), { recursive: true, force: true })
    }
  }

  // Once per run: folders no model in the catalog names (left by an older
  // catalog) go, and parts of downloads untouched for a week.
  sweep () {
    if (!this.swept) this.swept = this._sweep().catch(() => {})
    return this.swept
  }

  async _sweep () {
    const known = new Set(this.catalog.flatMap((m) => m.files.map((f) => f.sha256)))
    let names = []
    try { names = await fs.readdir(this.dir) } catch { return }
    const now = Date.now()
    for (const name of names) {
      if (!KEY.test(name)) continue
      const folder = path.join(this.dir, name)
      if (!known.has(name)) {
        await fs.rm(folder, { recursive: true, force: true })
        continue
      }
      let files = []
      try { files = await fs.readdir(folder) } catch { continue }
      for (const file of files) {
        if (!file.endsWith('.part')) continue
        try {
          const st = await fs.stat(path.join(folder, file))
          if (now - st.mtimeMs > STALE) await fs.rm(path.join(folder, file), { force: true })
        } catch {}
      }
    }
  }

  async close () {
    for (const job of this.jobs.values()) job.controller.abort()
    await Promise.allSettled([...this.jobs.values()].map((j) => j.promise))
  }
}
