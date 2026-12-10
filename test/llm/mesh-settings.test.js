import { expect } from 'chai'
import esmock from 'esmock'
import { AI_MESH_DEFAULTS, mergeAiMesh, validateAiMesh } from '../../src/llm/mesh-settings.js'

// The aiMesh settings come from the Settings page on every change and from
// settings.json on every start. Both go through these checks, so a bad value
// never reaches the worker that runs the mesh.

const OLD_LLM = { enabled: false, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: false }

describe('the aiMesh settings', function () {
  it('start with the mesh on, lending on, on battery too, the public mesh off and the local API on', function () {
    expect(AI_MESH_DEFAULTS).to.deep.equal({
      enabled: true,
      name: '',
      share: true,
      shareStage: true,
      memoryLimitGB: 0,
      pluggedInOnly: false,
      publicUse: false,
      publicServe: false,
      publicTopic: '',
      mode: 'auto',
      contextLength: 8192,
      lambda: 1,
      alpha: 0.5,
      beta: 0.5,
      maxLatencyMs: 250,
      maxStageLatencyMs: 25,
      minTrust: 0,
      api: true,
      apiPort: 11435
    })
    expect(Object.isFrozen(AI_MESH_DEFAULTS)).to.equal(true)
    expect(validateAiMesh({ ...AI_MESH_DEFAULTS })).to.equal(true)
  })

  // [field, accepted, refused]
  const FIELDS = [
    ['enabled', [true, false], ['true', 1, null]],
    ['name', ['', 'Studio', 'Living room PC’s GPU', 'x'.repeat(64)], ['x'.repeat(65), 'two\nlines', 'tab\there', 'nul\u0000', 'del\u007f', 42, null]],
    ['share', [true, false], ['false', 0]],
    ['shareStage', [true, false], ['yes', undefined]],
    ['memoryLimitGB', [0, 4, 128, 4096], [-1, 4097, 1.5, '8', NaN, null]],
    ['pluggedInOnly', [true, false], [1, 'no']],
    ['publicUse', [true, false], ['true']],
    ['publicServe', [true, false], [0]],
    ['publicTopic', ['', 'peersky', 'my.mesh_1 two-3', 'x'.repeat(64)], ['x'.repeat(65), 'a/b', '<b>', 'emoji 🙂', 'a\nb', 7]],
    ['mode', ['auto', 'delegate', 'pipeline'], ['split', 'Auto', '', null]],
    ['contextLength', [512, 8192, 1048576], [511, 1048577, 8192.5, '8192', Infinity]],
    ['lambda', [0, 1, 2.5, 100], [-0.1, 100.1, NaN, Infinity, '1']],
    ['alpha', [0, 0.5, 100], [-1, 101, NaN, '0.5']],
    ['beta', [0, 0.5, 100], [-1, 101, Infinity, null]],
    ['maxLatencyMs', [1, 250, 60000], [0, 60001, -5, NaN, '250']],
    ['maxStageLatencyMs', [1, 25, 60000], [0, 60001, Infinity, '25']],
    ['minTrust', [0, 0.5, 1], [-0.01, 1.01, NaN, '0']],
    ['api', [true, false], ['on', 1]],
    ['apiPort', [1024, 11435, 65535], [1023, 65536, 0, 11435.5, '11435', -1]]
  ]

  it('has a check for every field it has a default for, and no others', function () {
    expect(FIELDS.map(([field]) => field).sort()).to.deep.equal(Object.keys(AI_MESH_DEFAULTS).sort())
  })

  describe('validateAiMesh', function () {
    for (const [field, accepted, refused] of FIELDS) {
      it(`checks ${field} and its bounds`, function () {
        for (const value of accepted) {
          expect(validateAiMesh({ ...AI_MESH_DEFAULTS, [field]: value }), `${field} = ${JSON.stringify(value)}`).to.equal(true)
        }
        for (const value of refused) {
          expect(validateAiMesh({ ...AI_MESH_DEFAULTS, [field]: value }), `${field} = ${String(value)}`).to.equal(false)
        }
      })
    }

    it('refuses a field it does not know, even one every object has', function () {
      expect(validateAiMesh({ ...AI_MESH_DEFAULTS, routeChat: true })).to.equal(false)
      expect(validateAiMesh({ ...AI_MESH_DEFAULTS, secret: 'x' })).to.equal(false)
      for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
        // JSON.parse makes "__proto__" an own key, as a page's message would.
        expect(validateAiMesh(JSON.parse(`{"${key}": true}`)), key).to.equal(false)
      }
    })

    it('refuses anything that is not a plain object', function () {
      for (const value of [null, undefined, [], [AI_MESH_DEFAULTS], 'aiMesh', 1, true]) {
        expect(validateAiMesh(value), String(value)).to.equal(false)
      }
    })
  })

  describe('mergeAiMesh', function () {
    it('gives the defaults for a profile with no aiMesh, as a copy that can change', function () {
      for (const saved of [undefined, null, 'on', 3, ['enabled']]) {
        expect(mergeAiMesh(saved), String(saved)).to.deep.equal(AI_MESH_DEFAULTS)
      }
      const merged = mergeAiMesh(null)
      merged.enabled = false
      expect(AI_MESH_DEFAULTS.enabled).to.equal(true)
      expect(mergeAiMesh(null)).to.not.equal(mergeAiMesh(null))
    })

    it('keeps saved values that pass, and falls back field by field', function () {
      const merged = mergeAiMesh({ enabled: true, name: 'Studio', memoryLimitGB: -3, mode: 'split', apiPort: 12000, lambda: '2', minTrust: 0.4 })
      expect(merged).to.deep.equal({
        ...AI_MESH_DEFAULTS,
        enabled: true,
        name: 'Studio',
        apiPort: 12000,
        minTrust: 0.4
      })
    })

    it('drops fields it does not know', function () {
      const merged = mergeAiMesh({ ...AI_MESH_DEFAULTS, routeChat: true, secret: 'x' })
      expect(merged).to.not.have.property('routeChat')
      expect(merged).to.not.have.property('secret')
      expect(Object.keys(merged).sort()).to.deep.equal(Object.keys(AI_MESH_DEFAULTS).sort())
    })
  })
})

// settings-manager.js with settings.json in memory. A pre-v1 profile has its
// whole settings object written down, so the llm block of someone who never
// set up AI is still exactly the old default: only that one moves to the
// built-in engine with AI and memory on.
describe('loading settings with the built-in engine', function () {
  async function loadManager (saved) {
    const written = []
    const electron = {
      app: { getPath: () => '/tmp/peersky-ai-mesh-settings-test', on () {}, whenReady: () => new Promise(() => {}) },
      ipcMain: { handle () {}, on () {}, removeHandler () {} },
      BrowserWindow: { getAllWindows: () => [] },
      session: { defaultSession: {} },
      safeStorage: { isEncryptionAvailable: () => false },
      dialog: {},
      webContents: { getAllWebContents: () => [] },
      // Settings sets the window's light or dark scheme from the theme.
      nativeTheme: { themeSource: 'system' }
    }
    // The file as it is on disk: what was last written, else what was saved.
    // The manager loads once on its own and again when a test asks.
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

  // Saved by PeerSky 1.0: the v1 tab move is done, so only the AI move saves.
  const v1 = (rest) => ({ theme: 'dark', onboardingCompleted: true, tabLayoutV1: true, ...rest })

  it('a new profile starts with AI on, the built-in engine, memory on and the mesh on, its sharing off', async function () {
    const { manager, written } = await loadManager(undefined)
    const settings = await manager.loadSettings()
    expect(settings.llm).to.include({ enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: false })
    expect(settings.llmBuiltinV2).to.equal(true)
    expect(settings.aiMesh).to.deep.equal(AI_MESH_DEFAULTS)
    expect(settings.aiMesh).to.include({ enabled: true, pluggedInOnly: false, publicUse: false, publicServe: false })
    expect(written.at(-1)).to.include({ llmBuiltinV2: true })
    expect(written.at(-1).llm).to.include({ provider: 'builtin', enabled: true })
    expect(written.at(-1).aiMesh).to.include({ enabled: true })
  })

  // Every profile has its whole aiMesh written down, so a saved off cannot
  // be told from the old default: it stays as it is. One from PeerSky 1.0,
  // which had no AI mesh, gets the mesh on as a new profile does.
  it('keeps the mesh switch a profile saved, and turns it on for one from before the mesh', async function () {
    for (const enabled of [false, true]) {
      const { manager } = await loadManager(v1({ llmBuiltinV2: true, aiMesh: { ...AI_MESH_DEFAULTS, enabled } }))
      expect((await manager.loadSettings()).aiMesh.enabled, String(enabled)).to.equal(enabled)
    }
    const { manager } = await loadManager(v1({ llm: { ...OLD_LLM } }))
    expect((await manager.loadSettings()).aiMesh).to.deep.equal(AI_MESH_DEFAULTS)
  })

  it('a profile that never set up AI moves to the built-in engine with AI and memory on, once', async function () {
    const { manager, written } = await loadManager(v1({ llm: { ...OLD_LLM } }))
    const settings = await manager.loadSettings()
    expect(settings.llm).to.deep.equal({ ...OLD_LLM, enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: false })
    expect(settings.theme).to.equal('dark')
    expect(written).to.have.length(1)
    expect(written[0]).to.include({ llmBuiltinV2: true, theme: 'dark' })
    expect(written[0].llm).to.include({ enabled: true, provider: 'builtin', memoryEnabled: true })
  })

  it('Share memory with my meshes is off unless it was turned on, and only true turns it on', async function () {
    for (const [value, kept] of [[true, true], [false, false], ['yes', false], [1, false], [undefined, false]]) {
      const saved = { ...OLD_LLM, enabled: true, memoryEnabled: true, provider: 'builtin', builtinModel: '', meshMemory: value }
      const { manager } = await loadManager(v1({ llmBuiltinV2: true, llm: saved }))
      const settings = await manager.loadSettings()
      expect(settings.llm.meshMemory, String(value)).to.equal(kept)
    }
    const { manager } = await loadManager(v1({ llmBuiltinV2: true }))
    await manager.loadSettings()
    expect(manager.validateSetting('llm', { ...OLD_LLM, meshMemory: true })).to.equal(true)
    expect(manager.validateSetting('llm', { ...OLD_LLM, meshMemory: 'on' })).to.equal(false)
  })

  it('a profile with no llm block at all moves too', async function () {
    const { manager } = await loadManager(v1({}))
    const settings = await manager.loadSettings()
    expect(settings.llm).to.include({ enabled: true, provider: 'builtin', memoryEnabled: true })
  })

  it('someone who chose Ollama keeps it, on the custom engine', async function () {
    const chosen = { enabled: true, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'llama3.2:3b', memoryEnabled: false }
    const { manager, written } = await loadManager(v1({ llm: chosen }))
    const settings = await manager.loadSettings()
    expect(settings.llm).to.deep.equal({ ...chosen, provider: 'custom', builtinModel: '', meshMemory: false })
    expect(written.at(-1)).to.include({ llmBuiltinV2: true })
    expect(written.at(-1).llm).to.include({ provider: 'custom', model: 'llama3.2:3b' })
  })

  it('a profile with AI off moves to the built-in engine with AI on, its server kept for Another server', async function () {
    const chosen = { enabled: false, baseURL: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-v1-abc', model: 'openai/gpt-oss-20b', memoryEnabled: false }
    const { manager, written } = await loadManager(v1({ llm: chosen }))
    const settings = await manager.loadSettings()
    expect(settings.llm).to.deep.equal({ ...chosen, enabled: true, provider: 'builtin', builtinModel: '', memoryEnabled: true, meshMemory: false })
    expect(written).to.have.length(1)
  })

  it('a profile from the first built-in move, with AI off, moves once more and drops the old mark', async function () {
    const saved = { ...OLD_LLM, model: 'medgemma:4b', provider: 'custom', builtinModel: '' }
    const { manager, written } = await loadManager(v1({ llmBuiltinV1: true, llm: saved }))
    const settings = await manager.loadSettings()
    expect(settings.llm).to.include({ enabled: true, provider: 'builtin', model: 'medgemma:4b', memoryEnabled: true })
    expect(settings).to.not.have.property('llmBuiltinV1')
    expect(written).to.have.length(1)
    expect(written[0]).to.include({ llmBuiltinV2: true })
    expect(written[0]).to.not.have.property('llmBuiltinV1')
  })

  it('after the move, AI turned off on the built-in engine stays off and nothing is rewritten', async function () {
    const saved = { ...OLD_LLM, provider: 'builtin', builtinModel: 'qwen3.5-0.8b' }
    const { manager, written } = await loadManager(v1({ llmBuiltinV2: true, llm: saved }))
    const settings = await manager.loadSettings()
    // Mesh memory is off for a profile that never chose it.
    expect(settings.llm).to.deep.equal({ ...saved, meshMemory: false })
    expect(written).to.deep.equal([])
  })

  it('keeps the saved aiMesh values that pass and the defaults for the rest', async function () {
    const { manager, written } = await loadManager(v1({
      llmBuiltinV2: true,
      aiMesh: { enabled: true, mode: 'pipeline', apiPort: 12000, memoryLimitGB: -3, routeChat: true }
    }))
    const settings = await manager.loadSettings()
    expect(settings.aiMesh).to.deep.equal({ ...AI_MESH_DEFAULTS, enabled: true, mode: 'pipeline', apiPort: 12000 })
    expect(written).to.deep.equal([])
  })

  it('gives a profile saved before the AI mesh the default aiMesh settings', async function () {
    const { manager } = await loadManager(v1({ llmBuiltinV2: true, llm: { ...OLD_LLM, provider: 'custom' } }))
    const settings = await manager.loadSettings()
    expect(settings.aiMesh).to.deep.equal(AI_MESH_DEFAULTS)
  })

  it('checks what the Settings page sends for llm, llmBuiltinV2 and aiMesh', async function () {
    const { manager } = await loadManager(undefined)
    const llm = { enabled: true, baseURL: 'http://127.0.0.1:11434/', apiKey: 'ollama', model: 'qwen2.5-coder:3b', memoryEnabled: true }
    // An older Settings page sends the five fields it knows.
    expect(manager.validateSetting('llm', llm)).to.equal(true)
    expect(manager.validateSetting('llm', { ...llm, provider: 'builtin', builtinModel: 'qwen3.5-0.8b' })).to.equal(true)
    expect(manager.validateSetting('llm', { ...llm, provider: 'custom', builtinModel: '' })).to.equal(true)
    expect(manager.validateSetting('llm', { ...llm, provider: 'cloud' })).to.equal(false)
    expect(manager.validateSetting('llm', { ...llm, builtinModel: 'x'.repeat(201) })).to.equal(false)
    expect(manager.validateSetting('llm', { ...llm, builtinModel: 7 })).to.equal(false)
    expect(manager.validateSetting('llmBuiltinV2', true)).to.equal(true)
    expect(manager.validateSetting('llmBuiltinV2', 'yes')).to.equal(false)
    expect(manager.validateSetting('aiMesh', { ...AI_MESH_DEFAULTS, enabled: true })).to.equal(true)
    expect(manager.validateSetting('aiMesh', { ...AI_MESH_DEFAULTS, enabled: 'yes' })).to.equal(false)
    expect(manager.validateSetting('aiMesh', { ...AI_MESH_DEFAULTS, routeChat: true })).to.equal(false)
  })
})
