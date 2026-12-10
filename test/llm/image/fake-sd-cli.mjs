// A stand-in for stable-diffusion.cpp's sd-cli, run with node by the tests in
// this folder. It reads the options the real one reads, prints progress the
// way it does, and writes a PNG header of the size asked for. What the prompt
// says picks what goes wrong: "hang", "oom", "crash", "wrong size".
import fs from 'node:fs'

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  return i === -1 ? null : args[i + 1]
}
const prompt = fs.readFileSync(opt('--prompt-file'), 'utf8')
const out = opt('-o')
const width = Number(opt('-W'))
const height = Number(opt('-H'))
const steps = Number(opt('--steps'))

// What the test can check afterwards: the arguments and the prompt as read.
if (process.env.FAKE_SD_LOG) fs.writeFileSync(process.env.FAKE_SD_LOG, JSON.stringify({ args, prompt, cwd: process.cwd() }))

const bar = (step, total, ch) => `\r  |${ch.repeat(Math.round(step / total * 50)).padEnd(50, ' ')}| ${step}/${total} - 1.00it/s\u001b[K`

function png (w, h) {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}

if (prompt.includes('oom')) {
  process.stdout.write('[I] loading model from \'/home/someone/models/model.gguf\'\n')
  process.stderr.write('ggml_metal: error: out of memory allocating buffer\n')
  process.stdout.write('[E] failed to allocate compute buffer\n')
  process.exit(1)
}
if (prompt.includes('crash')) {
  process.stdout.write('[E] new_sd_ctx_t failed at /home/someone/models/model.gguf\n')
  process.exit(3)
}
if (prompt.includes('hang')) {
  process.stdout.write('[I] sampling using Euler A method\n')
  setInterval(() => {}, 1000)
} else {
  process.stdout.write('[I] loading model from \'/home/someone/models/model.gguf\'\n')
  process.stdout.write('[I] sampling using Euler A method\n')
  process.stdout.write(bar(196, 196, '#') + '\n[I] loading tensors completed\n')
  process.stdout.write('[I] generating image: 1/1 - seed 7\n')
  for (let s = 1; s <= steps; s++) process.stdout.write(bar(s, steps, '='))
  process.stdout.write('\n[I] sampling completed\n[I] decoding 1 latents\n')
  process.stdout.write(bar(67, 67, '#') + '\n')
  const size = prompt.includes('wrong size') ? [width + 8, height] : [width, height]
  fs.writeFileSync(out, png(...size))
  process.stdout.write(`[I] save result image 0 to '${out}' (success)\n`)
}
