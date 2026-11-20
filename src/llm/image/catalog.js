// What PeerSky makes pictures with: the stable-diffusion.cpp build it runs and
// the picture models it offers. Everything here is pinned: a release by its
// tag and SHA-256, a model file by its repo, commit, size and SHA-256, so a
// download is the same bytes on every computer or it is thrown away.
//
// Picture models are not text models. They live in their own folder (see
// models.js), never in the AI mesh's model store, so the mesh never lists or
// plans them as models to chat with.

const GiB = 1024 ** 3

// stable-diffusion.cpp (MIT), the build checked on 2026-11-18. Its last
// release built on Ubuntu 24.04 (later ones need a newer glibc). The Mac
// archive holds both arm64 and x64 programs, built for macOS 26 and later.
export const SD_RELEASE = 'master-1043-3be2378'
export const SD_COMMIT = '3be23788fc0c9f35a2c24b1211caae11d4a54dbc'
export const SD_BASE = `https://github.com/leejet/stable-diffusion.cpp/releases/download/${SD_RELEASE}/`

const MAC = { name: 'sd-master-3be2378-bin-Darwin-macOS-26.6.2-arm64.zip', size: 37650853, sha256: 'ec40c7b84d86333ea89a9a52745fce25c3081122f6207a4370f35b504df99252', minDarwin: 25 }

// <platform>-<arch>[-variant]. Vulkan builds use the graphics card and fall
// back to the processor; -cpu is the processor only. There is no build for
// Linux or Windows on arm64.
export const SD_ASSETS = Object.freeze({
  'darwin-arm64': Object.freeze({ ...MAC }),
  'darwin-x64': Object.freeze({ ...MAC }),
  'linux-x64': Object.freeze({ name: 'sd-master-3be2378-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip', size: 37675781, sha256: '7608901016fb4a348bc5b75c46fc971085dadadf44e6f30daa97301844b1ce2e' }),
  'linux-x64-cpu': Object.freeze({ name: 'sd-master-3be2378-bin-Linux-Ubuntu-24.04-x86_64.zip', size: 27322680, sha256: '01e1c773c1bc2a6276952f6dbd13294e58b7255c659b4a770086934c4e8fad3a' }),
  'win32-x64': Object.freeze({ name: 'sd-master-3be2378-bin-win-vulkan-x64.zip', size: 29796631, sha256: 'a5e1fa679561a3bb99b114a8f4a41e67239da29173ff725391ecfa5772e869ee' }),
  'win32-x64-cpu': Object.freeze({ name: 'sd-master-3be2378-bin-win-cpu-x64.zip', size: 18067084, sha256: '10ef877a334c97d014e3e23b4bf6c9077f6b78ff9da3bb157664d2103cb1ae0f' })
})

// The option each kind of file goes in with.
export const ROLE_FLAGS = Object.freeze({
  model: '-m',
  diffusion: '--diffusion-model',
  llm: '--llm',
  vae: '--vae',
  t5xxl: '--t5xxl',
  clip_l: '--clip_l'
})

const APACHE = 'https://www.apache.org/licenses/LICENSE-2.0'

const hf = (repo, revision, path, bytes, sha256, role) => Object.freeze({ role, repo, revision, path, bytes, sha256 })

// The smallest first. Each license here lets anyone download and run the
// model, at home or at work; the RAIL ones add a list of uses they forbid.
// Left out on purpose: SD-Turbo and SDXL-Turbo (Stability AI Community
// License, with a revenue limit), FLUX.1 dev, FLUX.2 dev and klein 9B (FLUX
// non-commercial license), and FLUX.3 klein (a custom license behind a
// login). need: memory to run one picture at the default size, rounded up.
export const IMAGE_MODELS = Object.freeze([
  {
    id: 'sdxs-512',
    name: 'SDXS 512',
    tier: 'small',
    why: 'Tiny and fast: a simple picture in a few seconds. Rough details, and it can miss parts of a longer description.',
    source: 'https://huggingface.co/IDKiro/sdxs-512-dreamshaper',
    license: { name: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/akleine/sdxs-512' },
    files: [
      hf('akleine/sdxs-512', '17ef024d73ebee1db9b0643f9c90454dae6c5772', 'sdxs.safetensors', 882587118, '6cca5bfd11b588cdfb4602018c7e623d24c95fdfdc5ab2d4b9e6978b3186980f', 'model')
    ],
    // One step with guidance off, as the model was trained: more steps do not help it.
    run: { steps: 1, maxSteps: 4, cfg: 1, sampler: null, size: 512, multiple: 64, minSide: 256, maxSide: 768, maxPixels: 768 * 768 },
    need: 2 * GiB
  },
  {
    id: 'flux2-klein-4b',
    name: 'FLUX.2 klein 4B',
    tier: 'medium',
    why: 'Good pictures in four steps, and it understands longer descriptions.',
    source: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4B',
    license: { name: 'Apache 2.0', url: APACHE },
    files: [
      hf('leejet/FLUX.2-klein-4B-GGUF', '3b1f5a9dc3abb32238b053aeb3d823c30afdacbd', 'flux-2-klein-4b-Q4_0.gguf', 2460378560, 'd1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4', 'diffusion'),
      hf('Qwen/Qwen3-4B-GGUF', 'bc640142c66e1fdd12af0bd68f40445458f3869b', 'Qwen3-4B-Q4_K_M.gguf', 2497280256, '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5', 'llm'),
      hf('Comfy-Org/Flux-2-Klein-4B', '5b3abca5c0dc1ecd4eaf3340868d09063fc1c965', 'split_files/vae/flux2-vae.safetensors', 336211292, '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3', 'vae')
    ],
    run: { steps: 4, maxSteps: 16, cfg: 1, sampler: 'euler', size: 1024, multiple: 16, minSide: 256, maxSide: 1536, maxPixels: 1024 * 1024 * 1.5 },
    need: 8 * GiB
  },
  {
    id: 'z-image-turbo',
    name: 'Z-Image Turbo',
    tier: 'best',
    why: 'The best pictures here, photos included. Slower.',
    source: 'https://huggingface.co/Tongyi-MAI/Z-Image-Turbo',
    license: { name: 'Apache 2.0', url: APACHE },
    files: [
      hf('leejet/Z-Image-Turbo-GGUF', 'c61c0e422dc8b541b7548cf33a4ef8302b0f8085', 'z_image_turbo-Q4_K.gguf', 3864250304, '14b375ab4f226bc5378f68f37e899ef3c2242b8541e61e2bc1aff40976086fbd', 'diffusion'),
      hf('unsloth/Qwen3-4B-Instruct-2507-GGUF', 'a06e946bb6b655725eafa393f4a9745d460374c9', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', 2497281120, '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597', 'llm'),
      hf('Comfy-Org/Z-Image-Turbo', '6fc90a3b1b653e935a0d175e260736de25b84df5', 'split_files/vae/ae.safetensors', 335304388, 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38', 'vae')
    ],
    run: { steps: 9, maxSteps: 16, cfg: 1, sampler: 'euler', size: 1024, multiple: 16, minSide: 256, maxSide: 1536, maxPixels: 1024 * 1024 * 1.5 },
    need: 10 * GiB
  }
].map((m) => Object.freeze({ ...m, files: Object.freeze(m.files), run: Object.freeze(m.run), license: Object.freeze(m.license) })))

// Why pictures cannot be made on this computer, as Settings and AI Chat say
// it, or null: both show the status's `message`, so they say the same.
export function imageReasonText (reason) {
  if (reason === 'os-too-old') return 'Making pictures needs macOS 26 or later. Update macOS to use it.'
  if (reason === 'no-build') return 'Pictures cannot be made on this kind of computer yet.'
  return null
}

export function imageModel (id) {
  return IMAGE_MODELS.find((m) => m.id === id) || null
}

// What Settings may save as the picture model: one of these, or '' for the
// one PeerSky picks.
export function isImageChoice (value) {
  return value === '' || (typeof value === 'string' && !!imageModel(value))
}

export function modelBytes (model) {
  return model.files.reduce((sum, f) => sum + f.bytes, 0)
}

// The address a pinned file is downloaded from: a commit, never a branch, so
// what it holds cannot change under the checksum.
export function fileUrl (file) {
  const path = file.path.split('/').map(encodeURIComponent).join('/')
  return `https://huggingface.co/${file.repo}/resolve/${file.revision}/${path}`
}

// A file's last name, which the engine sees on disk.
export function baseName (file) {
  return file.path.slice(file.path.lastIndexOf('/') + 1)
}

// Picture models for a computer with `memory` bytes, the smallest first,
// each with whether it fits.
export function recommendedImageModels ({ memory = Infinity, catalog = IMAGE_MODELS } = {}) {
  return catalog.map((m) => ({
    id: m.id,
    name: m.name,
    tier: m.tier,
    why: m.why,
    source: m.source,
    license: { ...m.license },
    bytes: modelBytes(m),
    need: m.need,
    fits: m.need <= memory
  }))
}
