import { expect } from 'chai'
import esmock from 'esmock'
import { isImageChoice } from '../../src/llm/image/catalog.js'
import { isSttChoice, isVoiceChoice, nativePackages, voiceSupport } from '../../src/llm/voice/catalog.js'

// The picture model, speech to text model and voice chosen in Settings >
// AI / LLMs (llm.imageModel, llm.sttModel, llm.voice), as settings-manager.js
// loads and checks them, and where the voice engines run.

const LLM = { enabled: true, provider: 'builtin', baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', builtinModel: '', memoryEnabled: true, meshMemory: false }

async function loadManager (saved) {
  const written = []
  const electron = {
    app: { getPath: () => '/tmp/peersky-media-settings-test', on () {}, whenReady: () => new Promise(() => {}) },
    ipcMain: { handle () {}, on () {}, removeHandler () {} },
    BrowserWindow: { getAllWindows: () => [] },
    session: { defaultSession: {} },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
    webContents: { getAllWebContents: () => [] },
    nativeTheme: { themeSource: 'system' }
  }
  const readFile = async () => {
    if (written.length) return JSON.stringify(written.at(-1))
    if (saved === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return JSON.stringify(saved)
  }
  const { default: manager } = await esmock.strict('../../src/settings-manager.js', {
    '../../src/protocols/config.js': { ensCache: new Map(), ipfsCache: new Map(), hyperCache: new Map(), saveEnsCache () {}, saveIpfsCache () {}, saveHyperCache () {} },
    '../../src/ens-utils.js': { normalizeEnsHash: (v) => v },
    '../../src/permissions.js': { clearPersistedPermissions () {} },
    '../../src/p2p-app-registry.js': { default: {} }
  }, {
    electron,
    fs: {
      promises: {
        readFile,
        writeFile: async (file, text) => { written.push(JSON.parse(text)) },
        rename: async () => {},
        mkdir: async () => {},
        access: async () => {},
        appendFile: async () => {}
      }
    }
  })
  return { manager, written }
}

const v1 = (rest) => ({ theme: 'dark', onboardingCompleted: true, tabLayoutV1: true, llmBuiltinV2: true, ...rest })

describe('Settings: the picture model, speech to text model and voice', function () {
  it('takes only what PeerSky offers, or empty for its own pick', function () {
    for (const ok of ['', 'sdxs-512', 'flux2-klein-4b', 'z-image-turbo']) expect(isImageChoice(ok), ok).to.equal(true)
    for (const bad of ['sdxs', 'SDXS-512', '../x', 'constructor', '__proto__', 5, null, undefined, {}]) expect(isImageChoice(bad), String(bad)).to.equal(false)
    for (const ok of ['', 'whisper-base', 'whisper-small', 'whisper-turbo']) expect(isSttChoice(ok), ok).to.equal(true)
    for (const bad of ['silero-vad', 'supertonic-3', 'whisper-large', 'constructor', '__proto__', 1]) expect(isSttChoice(bad), String(bad)).to.equal(false)
    for (const ok of ['', 'supertonic-3:F1', 'supertonic-3:M5', 'kokoro-en:af_heart', 'kokoro-en:bm_lewis']) expect(isVoiceChoice(ok), ok).to.equal(true)
    for (const bad of ['supertonic-3', 'supertonic-3:F9', 'whisper-base:x', '__proto__:x', 'constructor:x', 'x'.repeat(65), 3]) expect(isVoiceChoice(bad), String(bad)).to.equal(false)
  })

  it('keeps the saved choices that pass, drops the rest, and adds none to a profile without them', async function () {
    const kept = { ...LLM, imageModel: 'sdxs-512', sttModel: 'whisper-turbo', voice: 'kokoro-en:bf_emma' }
    let { manager, written } = await loadManager(v1({ llm: kept }))
    expect((await manager.loadSettings()).llm).to.deep.equal(kept)
    expect(written).to.deep.equal([])

    ;({ manager } = await loadManager(v1({ llm: { ...LLM, imageModel: 'nope', sttModel: 'supertonic-3', voice: 'kokoro-en:nobody' } })))
    expect((await manager.loadSettings()).llm).to.deep.equal(LLM)

    ;({ manager } = await loadManager(v1({ llm: LLM })))
    expect((await manager.loadSettings()).llm).to.deep.equal(LLM)
  })

  it('checks what Settings sends', async function () {
    const { manager } = await loadManager(undefined)
    expect(manager.validateSetting('llm', { ...LLM, imageModel: '', sttModel: '', voice: '' })).to.equal(true)
    expect(manager.validateSetting('llm', { ...LLM, imageModel: 'z-image-turbo', sttModel: 'whisper-small', voice: 'supertonic-3:F3' })).to.equal(true)
    expect(manager.validateSetting('llm', { ...LLM, imageModel: 'other' })).to.equal(false)
    expect(manager.validateSetting('llm', { ...LLM, sttModel: 'silero-vad' })).to.equal(false)
    expect(manager.validateSetting('llm', { ...LLM, voice: 'supertonic-3' })).to.equal(false)
    expect(manager.validateSetting('llm', { ...LLM, voice: null })).to.equal(false)
  })
})

describe('Voice: where the engines run', function () {
  it('runs on macOS 15 and later, and on Windows and Linux, on x64 and arm64', function () {
    expect(voiceSupport({ platform: 'darwin', arch: 'arm64', release: '24.0.0' })).to.deep.equal({ ok: true, reason: null })
    expect(voiceSupport({ platform: 'darwin', arch: 'x64', release: '25.6.0' }).ok).to.equal(true)
    // whisper.node and sherpa-onnx's Mac builds need macOS 15 (Darwin 24).
    expect(voiceSupport({ platform: 'darwin', arch: 'arm64', release: '23.6.0' })).to.deep.equal({ ok: false, reason: 'os-too-old' })
    expect(voiceSupport({ platform: 'darwin', arch: 'arm64', release: '' }).reason).to.equal('os-too-old')
    expect(voiceSupport({ platform: 'win32', arch: 'x64', release: '10.0.22631' }).ok).to.equal(true)
    expect(voiceSupport({ platform: 'linux', arch: 'arm64', release: '6.8.0' }).ok).to.equal(true)
    expect(voiceSupport({ platform: 'win32', arch: 'ia32' }).reason).to.equal('no-build')
    expect(voiceSupport({ platform: 'freebsd', arch: 'x64' }).reason).to.equal('no-build')
  })

  it('names the native packages each computer loads', function () {
    expect(nativePackages('darwin', 'arm64')).to.deep.equal(['sherpa-onnx-darwin-arm64', '@fugood/node-whisper-darwin-arm64'])
    expect(nativePackages('win32', 'x64')).to.deep.equal(['sherpa-onnx-win-x64', '@fugood/node-whisper-win32-x64'])
    expect(nativePackages('linux', 'arm64')).to.deep.equal(['sherpa-onnx-linux-arm64', '@fugood/node-whisper-linux-arm64'])
  })
})
