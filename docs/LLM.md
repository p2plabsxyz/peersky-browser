# AI and LLMs

PeerSky gives its own pages and P2P apps a language model through
`window.llm`, an API inspired by
[Agregore's AI and LLM APIs](https://agregore.mauve.moe/docs/ai). AI is on
from the start with the built-in engine: PeerSky runs models itself with
[llama.cpp](https://github.com/ggml-org/llama.cpp), so there is nothing else
to install. Ollama, OpenRouter or another server that works with OpenAI can
be used instead, under Another server.

The settings are in Settings > AI / LLMs (`peersky://settings/llm`). The AI
mesh, which pools the person's devices so they run models for each other,
has its own page: [AI-Mesh.md](AI-Mesh.md).

## Contents

- [Settings](#settings)
- [The built-in engine](#the-built-in-engine)
- [Models](#models)
- [The local API](#the-local-api)
- [Another server](#another-server)
- [Pictures and voice](#pictures-and-voice)
- [AI Chat](#ai-chat)
  - [Sites in answers](#sites-in-answers)
  - [Where AI Chat keeps chats](#where-ai-chat-keeps-chats)
- [Agents](#agents)
  - [How agents are built](#how-agents-are-built)
- [A folder for a chat](#a-folder-for-a-chat)
- [Services an answer points to](#services-an-answer-points-to)
- [Links in a question](#links-in-a-question)
- [Web search](#web-search)
- [Examples of LLM usage in P2P apps](#examples-of-llm-usage-in-p2p-apps)
- [Developer API](#developer-api)
  - [Detect support](#detect-support)
  - [Chat completions (promise)](#chat-completions-promise)
  - [Chat completions (streaming)](#chat-completions-streaming)
  - [Text completion helper](#text-completion-helper)
  - [Errors](#errors)
- [LLM Memory API](#llm-memory-api)
  - [`window.llmMemory`](#windowllmmemory)
  - [Storage limits](#storage-limits)
  - [Memory on your other devices](#memory-on-your-other-devices)
  - [Reusable history component](#reusable-history-component)
- [Where prompts go](#where-prompts-go)
- [Security and permission](#security-and-permission)
- [Implementation](#implementation)

## Settings

Enable AI turns AI on or off: `window.llm`, PeerSky's AI apps and the local
API. Enable LLM Memory sits under it while AI is on (see LLM Memory API),
and Share memory with my meshes under that while memory is on too (see
Memory on your other devices). Clear memory, shown while AI is on, deletes
everything LLM Memory kept in `llm.json`, with memory on or off: AI Chat's
history and what the person's meshes can read go with it, and so do AI
Chat's own copy of its chats, their drafts, names, pins, pictures and audio
(see Where AI Chat keeps chats). It asks again in
its own row first, Cancel or Delete all, never in a dialog of its own.
The AI mesh has a switch of its own, left as it is with AI off, when this
computer is out of its meshes and lends nothing (see
[AI-Mesh.md](AI-Mesh.md)). New profiles
have AI on, with the built-in engine and LLM Memory on. A profile that has
AI off moves to the same once, at its first start with it (`llmBuiltinV2`),
with the server it set up kept under Another server. A profile using
another server with AI on keeps it. AI on with no model downloads or runs
nothing: the apps say there is no model yet, with a link to these
settings.

Engine is Built in or Another server.

Built in has:

- Model: Automatic, which picks a model for each question (see
  [AI-Mesh.md](AI-Mesh.md#automatic)); a model on this computer, with its
  size; or a model only another device has, such as "Qwen3 8B on Studio".
  Under it, the page says where the chosen model would run (Runs on this
  computer, Runs on Studio, Runs split across 3 devices, Runs on a
  stranger's computer in the public mesh) or why it cannot. For Automatic
  that is where a short question would run. A plan that reads part of the
  model from disk, because no device has the memory for all of it, adds
  "from disk: slow", as in Runs on Studio from disk: slow. A model chosen
  before stays chosen while no device has it, marked "not reachable now".
- Get models, which opens Recommended for this computer and Search Hugging
  Face (see Models).
- On this computer: the models here, each with Delete, and Use a .gguf file.
  With the local API and the AI mesh off, the engine waits for the first
  chat, and Show models starts it sooner to list them.
- Local API (see The local API).

Another server has Server URL, API Key and Model Name, and how to set up
Ollama. The AI mesh comes after both.

## The built-in engine

PeerSky runs llama.cpp from a process of its own, the AI mesh worker
(`src/llm/mesh-worker.js`), so a crash in it never takes the browser down.
The worker starts on first use: a chat, Get models in Settings, or the AI
mesh turned on. At launch it starts only when the AI mesh is on, as it is for
a new profile, or when AI is on with the built-in engine, the local API is on
and a model is on this computer. It stops when PeerSky quits. When and how
it starts again is in [AI-Mesh.md](AI-Mesh.md#the-worker).

For a model a request needs, the worker starts llama.cpp's `llama-server`,
which listens on 127.0.0.1 only, on a random port, behind a random key. One
model is loaded at a time: asking for another unloads the first when it is
idle, and while the first is still answering, the request goes to another
device that has the model, or fails as busy. `llama-server` answers 2 to 8
requests at once, as many as this computer's free memory holds when it
loads the model, and they share the context length (8192 tokens unless
Context length, under the AI mesh's Advanced, says otherwise), which grows
by half for each one past 2. After 5
minutes without a request it lets go of the model's memory, and loads it
again with the next one. With the AI mesh off, chats run on this computer
and the engine talks to no one; searching and downloading models goes to
Hugging Face.

The model a chat uses is `llm.builtinModel`: a model's id, its Ollama-style
name such as `qwen3.5-0.8b:q4_0`, or its name. Empty is Automatic, which
asks the mesh for model `auto`.

PeerSky runs the llama.cpp build `@p2plabs/peer-llm` pins (b12063), so every
device in a mesh runs the same one. There are builds for macOS, Windows and
Linux, on x64 and arm64: llama.cpp's Mac builds, which use Metal on Apple
silicon, and its Vulkan builds for Windows and Linux. Packaged apps carry it
in their resources folder (`Resources/llama` on a Mac): `beforePack` fetches
the build for each target into `vendor/llama/<platform>-<arch>`,
`extraResources` copies it, and `afterPack` fails the build unless it is
there once and built for that target. A packaged app never downloads it,
since its resources folder is read-only and signed. A development checkout
runs it from `vendor/llama` after `npm run fetch:llama`, and otherwise
downloads the same build into `<userData>/ai-mesh/cache/llama` on first use,
checked against its SHA-256.

## Models

Models are GGUF files from Hugging Face. Get models offers two ways in.

Recommended for this computer lists starter models converted by ggml-org
that fit in what this computer can use, the six largest, from gpt-oss 120B
for 96 GB machines down to Qwen3.5 0.8B, each with its size, what it is good
at, and how well it runs here. Beside a separate GPU, up to three of the six
run partly in RAM: the ones that need the least of it.

Search Hugging Face finds up to 20 repositories with GGUF files, with their
downloads, as the name is typed. A repository opens to its quantizations,
each with its size, how many parts it comes in, and how well it runs.

How well a model runs is a colored label, against the memory this computer
can give a model (on a Mac, the GPU's share of memory, less the margin):
Runs well here (green, up to 65% of it), Runs here (yellow, up to 90%),
Tight fit here (orange, all of it), Runs here, partly in RAM (orange: beside
a separate GPU, its memory and the free RAM together hold it, and llama.cpp
runs the first layers from RAM, slower), Needs your mesh (orange: only this
computer and the memory the person's other devices lend for split models
together hold it) or Too big (red). A model from a search needs about 15%
more memory than its files, plus 512 MB; a recommended one
has its cache worked out from its header. A model that reads pictures
comes with its picture file (its vision projector: F16 when the repository
has one, else Q8_0), shown beside its size, and the label counts that file
and the buffers it uses, half its size again and at least 256 MB.
Downloading one that needs the mesh, or is too big, asks first. Download
moves the page up to its progress bar. A gated model, marked Needs a Hugging
Face login, cannot be downloaded from PeerSky; a copy downloaded another way
can be added with Use a .gguf file.

A download shows its progress, with Cancel, which deletes what came. It
needs its size plus 1 GB free on the disk, picks up where it stopped when
the connection drops, and is checked against the SHA-256 Hugging Face lists
for each file: a file that does not match is deleted. A model on this
computer whose repository has a picture file it lacks, such as one
downloaded before PeerSky fetched them, shows Read pictures with that
file's size; it downloads only that file. Hugging Face is asked about each
model once. Models that read pictures say Reads pictures. A download cut off by
quitting PeerSky, or by an error, is listed under Unfinished downloads with
how much of it came: Resume picks it up where it stopped, and Delete deletes
what came. The list is read from the models folder, so it shows without
starting the engine. Parts of one nobody comes back to are deleted after a
week.

Use a .gguf file adds a model file already on this computer, or the first
file of a model in parts. PeerSky reads it once for its SHA-256, which takes
a while for a big file and shows as progress, and runs it from where it is.
Delete removes a downloaded model's files, and only forgets an added file.
A model that is loaded stops first, so the disk space its files took comes
back at once.

A model's id is the SHA-256 of its first file, so the same file from any
repository is the same model. Models live in `<userData>/ai-mesh/models`,
one folder per downloaded model, listed in `index.json`. Reset P2P Data
keeps them. P2P data's Storage used does not count them; their sizes are
under On this computer.

A checksum proves a file is the one Hugging Face lists, not that the model
is safe or does what its name says. llama.cpp reads every model it loads,
so models should come from publishers the person trusts.

## The local API

The local API lets other programs on this computer use the built-in engine,
the way they use Ollama. It is on by default at
`http://127.0.0.1:11435/v1`, which the Local API row shows with Copy. The
port can be changed there (1024 to 65535), and the row says so when another
program holds it, or when Windows keeps it for itself (it sets ranges of ports
aside for Hyper-V and WSL). The row shows the address the local API runs on,
and none while its port is taken, so Copy never gives an app another
program's port. One message shows at a time: a port typed wrong says so
alone. It runs while AI is on with the built-in engine, whenever the engine
does: from launch when a model is on this computer or the AI mesh is on, and
otherwise once something needs the engine, such as a chat or Get models.
Ollama's own port is 11434, so both can run at once.

It speaks both the OpenAI API and the Ollama API:

| OpenAI | Ollama |
| --- | --- |
| `GET /v1/models`, `GET /v1/models/{name}` | `GET /api/tags`, `POST /api/show`, `GET /api/ps` |
| `POST /v1/chat/completions` | `POST /api/chat` |
| `POST /v1/completions` | `POST /api/generate` |
| | `GET /api/version`, `POST /api/pull` |

Models are named the Ollama way, `family:tag`, from the file name:
`Qwen3.5-0.8B-Q4_0.gguf` is `qwen3.5-0.8b:q4_0`. Models that only another
device of the mesh has are listed too. Leaving out `model` takes this
computer's first model, or the first one the mesh can run, and `auto`
picks one by the request, as Automatic does. `/api/pull`
downloads nothing: models come from Settings. Embeddings answer 501.

A request is planned like a chat in PeerSky: with the AI mesh on it can run
on the person's other devices, and with Use public devices when mine can't
on, on strangers' devices. The `X-Peer-LLM-Route` header of each answer says
where it ran. At most 16 requests run at once, and a body may be 32 MiB.

Using it:

- OpenAI SDKs and tools such as Cline, Zed or LangChain: base URL
  `http://127.0.0.1:11435/v1`, with any API key.
- VS Code: the Ollama extension takes `http://127.0.0.1:11435` as its
  `ollama.endpoint`. GitHub Copilot can use it as an OpenAI-compatible
  endpoint, `http://127.0.0.1:11435/v1`, with any API key that is not
  empty.
- Continue: a model with `provider: ollama` and
  `apiBase: http://127.0.0.1:11435`, or `provider: openai` and
  `apiBase: http://127.0.0.1:11435/v1`.
- Open WebUI: an Ollama connection to `http://127.0.0.1:11435`. From a
  container in Docker Desktop, `http://host.docker.internal:11435`.

```yaml
# Continue, config.yaml
models:
  - name: PeerSky
    provider: ollama
    model: qwen3.5-0.8b:q4_0
    apiBase: http://127.0.0.1:11435
```

```sh
curl http://127.0.0.1:11435/v1/chat/completions \
  -d '{"messages":[{"role":"user","content":"Hello"}]}'
```

Who can reach it:

- It listens on 127.0.0.1 only. Other computers use the mesh, not this port.
- The `Host` header must name this computer, which stops DNS rebinding.
- A browser page can call it only from a page served on this computer
  (`http://` or `https://` on `localhost`, `127.0.0.1` or `[::1]`, any port)
  or from an editor's own pages (`vscode-webview://`, `vscode-file://`,
  `app://`, `tauri://`). Every other page gets 403: websites, local files,
  and `hyper://`, `ipfs://` and the other peer-to-peer pages PeerSky opens.
- A local file open in PeerSky sends no origin at all, as Electron's file
  privileges skip CORS. The API tells it from a program by the
  `Sec-Fetch-Site` header the browser adds, which curl and scripts never
  send. To `0.0.0.0`, `[::]` and `host.docker.internal` the browser adds
  none, so the request gate keeps pages from those names: a tab may open
  them, any page may show a picture from them, and a page served there may
  load from them (`src/protocols/request-gate.js`). No answer stays in the
  browser's cache for a page to read later (`Cache-Control: no-store`).
- PeerSky sets no API key, so any program on this computer can use it,
  other accounts on a shared computer included. Turn it off in Settings
  when that matters.

The rest, with the errors it answers, is in the peer-llm repository's
`docs/local-api.md`.

## Another server

Another server sends every request to the server in Server URL, Ollama on
`http://127.0.0.1:11434/` by default with the model `qwen2.5-coder:3b`.
Saving a model Ollama does not have pulls it, with its progress on the
page. If PeerSky cannot reach Ollama on this computer, at its own port
11434, it shows a dialog once, with a link to the Ollama installer
(https://ollama.com/download); changing the Server URL or API Key lets it
show again.

Any other server of the OpenAI API works too, such as llama.cpp's
llama-server, given with its `/v1` or without: `http://127.0.0.1:8080` and
`http://127.0.0.1:8080/v1` are the same server. Chats go to
`/v1/chat/completions`, and the server's models are listed from
`/v1/models` when it has no Ollama list (`/api/tags`). Nothing is pulled
from such a server: it serves the model it was started with, whatever
Model Name says. `src/llm/server-url.js` says where each part answers.

```sh
llama-server -m Qwen3.5-0.8B-Q4_0.gguf --port 8080
```

The API key goes with the chats and the model list, as
`Authorization: Bearer`, unless it is `ollama`, which stands for none. The
Server URL must start with `http://` or `https://`, and only the Settings
page changes it: a page using `window.llm` reaches the server PeerSky is
set to, never one the page names.

Some people want a faster or larger hosted model while they build. With an
OpenRouter key, the settings look like this:

```json
{
  "llm": {
    "enabled": true,
    "provider": "custom",
    "baseURL": "https://openrouter.ai/api/v1/",
    "apiKey": "sk-or-...",
    "model": "anthropic/claude-4.5-sonnet"
  }
}
```

A hosted model needs no download, and the rest of the API is the same. The
API key is stored encrypted with the system's safe storage when it has one.

## Pictures and voice

AI Chat can make pictures, write down what the person says and read answers
out loud. All three run on this computer, with models downloaded from
Settings > AI / LLMs. There, Pictures and Voice are two closed rows in the
model area (under Another server's fields while that is the engine), each
with one line on what is set, such as "Pictures: SDXS 512 on this computer"
or "Voice: Small + Female 4", and each opens to its models. Open or closed
is kept for the session only. With the AI mesh on, a picture this computer
cannot make can be made on another of the person's own devices, never a
stranger's (see [AI-Mesh.md](AI-Mesh.md)). The choices are llm settings:
`imageModel`, `sttModel` and `voice`, each `''` for the one PeerSky picks or
one it offers (`src/settings-manager.js` refuses anything else).

Pictures come from [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)
(MIT), one `sd-cli` run per picture. Each run has a folder of its own in the
system's temporary folder, readable by this user only, with what was asked
for and then the picture; it is deleted when the picture has been read. A
PeerSky that crashed or was killed in the middle leaves one behind, so
PeerSky deletes those as it starts and before the next picture
(`sweepImageTmp` in `src/llm/image/engine.js`): a folder whose PeerSky no
longer runs, or one older than any picture may take. The models:

| Model | Download | Memory | License |
| --- | --- | --- | --- |
| SDXS 512 | 0.9 GB | 2 GB | CreativeML Open RAIL++-M |
| FLUX.2 klein 4B | 5.3 GB | 8 GB | Apache 2.0 |
| Z-Image Turbo | 6.7 GB | 10 GB | Apache 2.0 |

Each row says what the model is good at, its size, the memory it needs,
whether it fits this computer, and its license with a link, with Download
(progress and Cancel) or Remove. Model for AI Chat is Automatic, the biggest
model here that fits this computer, or one chosen. Files live in
`<userData>/ai-mesh/images/<sha256>/`, each pinned to a commit, size and
SHA-256, never in the AI mesh's model store. Cancel deletes what the
download left; quitting keeps it, and the download carries on next time.

The engine is release `master-1043-3be2378`, in `Resources/sd` in a packaged
app (`vendor/sd/<platform>-<arch>`, from `npm run fetch:sd` and beforePack).
The Mac build needs macOS 26 or later. On an older Mac the status says why
(`reason: 'os-too-old'`, and `message`: "Making pictures needs macOS 26 or
later. Update macOS to use it."), and Settings and AI Chat show that
message as an error. Voice does the same below macOS 15.
Linux and Windows on arm64 have no build. A development checkout without
`vendor/sd` downloads it into `<userData>/ai-mesh/cache/sd` the first time a
picture is made.

Voice runs in a worker process that starts on first use and stops after ten
idle minutes:

- Speech to text: Whisper base (60 MB), small (190 MB) or large v3 turbo
  (574 MB), MIT, through [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
  and `@fugood/whisper.node` 1.1.3. Automatic is small on Apple Silicon and
  base elsewhere, when it is here.
- Voices: Supertonic 3 (145 MB, 31 languages, 10 voices, OpenRAIL-M, the
  default) and Kokoro (155 MB, English, 28 voices, Apache 2.0), through
  [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 2.0.1. Play sample
  reads a sentence in the chosen voice. A chosen voice that does not speak
  an answer's language gives way to the default for that answer.
- Silero VAD (644 KB, MIT) hears when the person stops talking. It ships
  with PeerSky (`assets/voice`, `Resources/voice` in a packaged app, outside
  the asar archive so the native engine reads it), so voice is ready once a
  speech to text model and a voice are here. Its SHA-256 is checked before
  use; one an older PeerSky downloaded into the profile still works.

Voice files live in `<userData>/voice/<pack>/`, pinned the same way; a
cancelled download leaves nothing. The engines need macOS 15 or later on a
Mac, and have builds for x64 and arm64 on macOS, Windows and Linux. The
microphone is used only by AI Chat, while the person uses voice.

Models download from Hugging Face through the browser's session (a VPN
extension's proxy and its login) without cookies: https only, public
addresses only, every redirect checked, and each file must have its size and
SHA-256 or it is thrown away.

Settings reaches them through `electronAPI.aiImages` (`ai-image-status`,
`ai-image-models-download`, `-cancel`, `-remove`, event `ai-image-download`)
and `electronAPI.voice` (`voice-status`, `voice-voices`, `voice-download`,
`voice-download-cancel`, `voice-remove`, `voice-sample`, event
`voice-download-progress`). AI Chat has the same status and voice download
channels, makes and stops pictures, and is the only page that may
transcribe, speak or listen. The main process checks the top frame of every
call: other pages, P2P apps and sites are refused.

The licenses of the engines, what they link and the models are in
`src/pages/static/licenses/third-party-notices.html`, under Settings > About >
Third-party notices.

## AI Chat

AI Chat (`peersky://p2p/ai-chat/`) answers questions about PeerSky from
PeerSky's own help and docs, so its answers follow the app. First comes
`src/llm/help/desktop.md`: short steps for doing things on a computer, one
part per task ("PeerChat: make a room (a group chat)"), with the buttons'
names as they are on screen, checked in the app. Keep it that way: a change
to a button's name changes its line there, and the phone has its own
(`app/ai/peersky-help.mjs` in PeerSky Mobile). It says what the filters
catch, never what they miss. Then the docs the app ships: README.md,
PRIVACY.md, the files in `docs/` (all but Theme.md, Logging.md and
Testing.md) and the READMEs of P2PMD, PeerChat, PeerTunes and Wiki, without
the sections only a developer needs. They are split by heading. For a
question about PeerSky, such as "how do I make slides in P2PMD?", the main
process adds the few sections that match it best to the system message:
about 2,000 tokens at most, and only what the model's context leaves after
the conversation. The help's steps count more than the docs. A question that
names an app gets only that app's parts: "how do I create a group in
PeerChat?" once got the steps for a tab group. "PeerChat", "peer chat" and
"p2p chat" are one name, an app name inside another script's word
("PeerChatでグループ") is a word of its own, and the asks people make most
(group, create, invite, join, leave, share, message, block, note, model,
download, file, song) are known in PeerSky's languages, so "¿Cómo creo un
grupo en PeerChat?" finds the steps for a room. A question that names no
app counts only when the help's steps match it, or a docs section whose
headings name what it asks: the docs' text says how things work in everyday
words, which any question shares, and a greeting once got PeerChat's steps.
A question about anything else gets none. Every AI Chat answer is asked to
be short, a few sentences or a short list of steps, and when the help does
not cover the question, to say so and offer to search the web, never to
answer with other projects that share a name. Other pages that use
`window.llm` get neither (`src/llm/help.js`). A question the help answers is
not searched on the web, even with the globe on: pages about other apps by
the same words led small models away from it ("how do I create a group in
peerchat?" found three other projects called PeerChat), and the question
stays on this computer (`asksAboutPeersky`). One that asks in so many words
to search ("search the web for ...", the AI mesh's `askedToSearch`) is
searched. Such a how-to also leaves AI Chat's memory of earlier chats out
(`llm-intent` says `help: true`), unless it asks about them: an old wrong
answer to the same question led a small model away from the steps.

AI Chat, P2PMD and PeerSky's other own apps tell the model today's date at
the end of the system message they send, in the AI mesh's words for it, as
agents and the web search do: "Today is Thursday 2026-12-03. The days after
it: Fri 2026-12-04, ...", on the computer's own calendar (the SDK's
`withToday`, `src/llm/index.js`). Asked about a plan for that Saturday, a
model that was never told the date said the plan was in the future. A chat
that says today already gets it once. Other pages get the chat as they sent
it.

The system message starts with how to answer (`prompt.js`), by the same
rules as on the phone: read typos, missing words and slang as what was
meant, and never remark on them; answer every message since the last
answer; start with the answer, in a full sentence, with no preamble and no
hedge such as "I'm not sure"; say what is really uncertain in a few words
after it; ask a short question only when the message could mean two things
that need different answers; fit the length to the question; never make up
facts, links or numbers. With the words before them ("You value privacy, decentralization",
"If unclear, say so"), Qwen3.5 4B brought PeerSky into what "ephemeral"
means and ended answers with offers; asked for the answer alone, it wrote
"8.05 kilometers." and got the next conversion wrong, so the first sentence
is a full one. An answer from the web or from a linked page is also asked to
lead with what it found, to use its sources quietly, never making "the
provided text" the subject of a sentence, and to give its best answer before
one short line on what is missing (`src/llm/web-answer.js`).

While an answer works, one line says what it does right now, each step set
where it happens (`status.js`, as PeerSky on the phone says it): "Loading
Qwen3.5 9B" while the model loads, "Asking your other devices what they
remember" while they are asked, "Remembering what you said about rivers" for
a question about the past, "Looking at your picture" or "Reading notes.pdf"
for what came with the question, the web search's steps, a wait on a device,
and otherwise "Thinking about" a few of the question's own words, cut at 24
characters. Voice mode shows the same line under the circle, then "Writing
the answer" until it speaks.

AI Chat takes any number of files at once, from the paperclip, dropped on
the page or pasted:

- Pictures go to models that read pictures. PNG and JPEG pictures up to 2 MB
  go as they are; any other picture the browser opens (WebP, AVIF, GIF, BMP,
  ICO, SVG), or a larger one, is drawn again as a JPEG at most 1,568 pixels
  on its longer side, smaller when many share the model's context or the
  chat leaves less room, and as a smaller JPEG when it is more bytes than
  its share of what the request may carry. A picture's tokens grow with its
  pixels: a Mac screenshot at its full 3,024 by 1,964 takes Qwen3.5 about
  4,000 tokens, half of 8,192, at 1,568 pixels about 1,600 and at 448 about
  150.
- PDFs give their text to every model. Models that read pictures also get up
  to 8 pages as pictures: pages with little text, such as scans, and pages
  with pictures or drawings. AI Chat reads them with PDF.js 6.5
  (`vendor/pdfjs`), with scripts and XFA forms off.
- Text files go in with their names: any file that is UTF-8 or UTF-16 text,
  whatever its name, and Windows-1252 for names text files have, such as
  `.csv`.
- Word, Excel and PowerPoint files and their OpenDocument kin (`.docx`,
  `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`) give their text. Their ZIP parts
  are unpacked with every size checked as it unpacks, at most 32 MB a part
  and 96 MB a file, so a small file cannot unpack into gigabytes. A file
  saved with a password is not read.
- Anything else, such as audio, video, archives and programs, is named above
  the message box as not supported.

Each file is read up to 64 MB, and the message box holds at most 4 million
characters of text and 64 MB of pictures. When a question goes, its files
fit what the model reads at once (`contextTokens` below), the smallest
first. A long text file that does not fit whole gives the parts that matter
(`attachments.js` `pickPassages`): its start (title and abstract, up to 30%
of its room), then the passages that best match the question by a simple
word match, no model call, in reading order with `[...]` where text was left
out and `[Page N]` where a page starts. A question with no words to match,
such as "summarize this", gets passages from across the file, a summary or
conclusions first. Several long files share the room evenly, and a PDF's
pages as pictures come only after all the text. A file from an earlier
message gives the parts that match the question being answered. A question
that may go to another device stays under the 4 MB such a request may
carry.

A question about all of a long file that does not fit, such as "critique
this paper", "summarize it" or "what are the main points?" (`whole.js`
`asksWhole`), has the file read in parts first (`whole.js` `readInParts`).
The model picked for the answer reads each part in turn, the same way the
answer goes, on the person's own devices only and without PeerSky's docs,
and writes notes on it: its sections, claims, methods, numbers and results.
The answer is made from the notes on every part, in place of the file's
text. The step line says where it is: "Reading pages 4 to 7 of 10". Stop
ends the part being read at once. The notes stay with the file in the tab:
a later question about all of it ("summarize it" after "critique this
paper") is answered from them without reading it again, and a read that
was stopped goes on from the part it stopped at. A part is what the model
reads at once less room for its notes, and the notes of all parts take at
most half of what the answer reads. A file of more than 48 parts is read up
to there, and the notes say which pages were not read. A question about one
part ("what is in Table 2?", "the related work") keeps the quick way, the
passages that match it. Sent in passages, a ten-page paper went at a
quarter of its text, and Qwen3.5 4B asked to be sent the sections it never
got.

A question's own files come before the rest of the chat, then the earlier
pictures a follow-up sends again. Pictures keep their room first
(`attachments.js` `pictureRoom`): the question's own at up to 1,568 pixels,
the earlier ones at the 1,024 kept, together at most half of what the model
reads at once. When the files do not fit beside the chat, its oldest
messages are left out, one at a time, then what AI Chat remembers of other
chats, until they do; the question itself is never left out. When even that
is not enough, the chat goes as it would have, with the most of the
question's files and those pictures that fit, so the model still has what
it said about them. A long chat used to keep every old message, so a
screenshot just sent went at 672 pixels or not at all, and the one a
follow-up asked about did not go. A chat with no files leaves out its
oldest messages too,
from a question on, so its words fit beside the answer (`attachments.js`
`firstKept`); the whole chat sent every time made each question after a long
one fail with "This chat is more than the model can read at once".

Each file in the message box shows as a small preview with a button to take
it out, and so does each file a question went with: a picture as a small
copy drawn on this computer (`files.js` `thumbOf`, at most 320 pixels on its
longer side), any other file as an icon with its name, kind and size. A
click opens it bigger over the chat (`file-view.js`): a picture fit to the
window, or a file's text as the model reads it, set as text, so nothing in a
file runs. Esc, a click outside it or Close shuts it, and the focus goes back
to the preview. A chat keeps its files' names, kinds and sizes and its
pictures' small copies, at most 2 MB of them a chat, the newest first
(`attachments.js` `withThumbsWithin`). What was read of a file stays in the
tab, so a chat opened again later shows a picture's small copy and a file's
name and size.

A follow-up ("what colour was the car?") sends the pictures of earlier
questions again, the newest four (`attachments.js` `EARLIER_PICTURES`): at
1,024 pixels a photo takes 1,000 to 1,400 tokens, so four fit beside a short
chat in 8,192 tokens, drawn smaller when there is less room. Each picture
sent is also kept with the chat as a JPEG at most 1,024 pixels on its longer
side (`media.js` kind `sent`, locked like the chats, at most 200 copies and
64 MB apart from what AI Chat made, deleted with its chat and by Clear
memory, none for an incognito chat), so a chat opened again, or after a
restart, sends them too; with the copy gone, its small copy goes. Such a
follow-up is searched as a question with files is, only when it asks for
something on the web about them: searched for its own words, the pages
found buried the picture. A chat whose questions carried any file stays on
the person's own devices, sent again or not.

Nothing about this is shown under the question: what the model could not
see is the model's to say, in its answer, when it matters. The model is
told first in the question (`attachments.js` `unseenNote`), in one short
bracket: the question's files that did not fit, the pictures a model that
reads no pictures cannot see, and the earlier files not sent again (past
the newest four, no room, or a file whose text stayed in the tab), which it
knows only from what it said of them: "[You cannot see shot.png now, only
what you said of it before. If the question needs more of it, say so
plainly.]". Worded so, a 4B model said so 3 times in 5 when asked about an
earlier screenshot in a chat of five, where "was not sent again" got none,
and 5 in 5 for a picture that did not fit or a model with no pictures. A
long file read in part says "(cut short)" in its heading, for the model
too, and the question tells the model the person attached it whole: never
to ask them to share or paste any of it, and to say which part it needs
instead (`attachments.js` `cutNote`).

The model menu at the bottom left of the message box lists Automatic, then
each model with every place it is ("This computer and Mac mini"), never a
promise of where it runs, and marks the ones that read pictures. AI Chat
keeps the choice in localStorage (`peersky:model:ai-chat`) and sends it with
each request as `model`. When that model is on none of the person's devices,
Automatic answers and the page says so. With another server than the
built-in engine, the menu is only that server's model by name. While an
answer comes, the model and where it runs show next to Thinking: the one
picked in the menu, or with Automatic the one PeerSky plans. Automatic picks
a model by the question, so the plan is made with the chat's own messages
(`aiMeshPlan(model, messages)`, bounded in `src/llm/plan-request.js`) and
comes as the stream's first chunk, `{ planned: route }`, for AI Chat only;
the answer's own route follows with its first words and names the model
that answers. The Thinking line, the line above an answer and the model menu
use one name for a model, the menu's, which PeerSky gives as PeerSky on the
phone does (`@p2plabs/peer-llm/model-name`): "Qwen3.5 4B" for the file
Qwen3.5-4B-Q6_K.gguf, with the quant when two files of one model are listed. Under the answer, while it runs, are the
devices running it and the memory each uses for it, said as memory so it is
not read as the model's size: "MacBook · 3.1 GB memory in use", or with
several "Memory in use: MacBook 3.1 GB · Studio 5.2 GB" (the route's
`devices`). It goes when another device carries the answer on, since it was
the memory of the devices the answer left. An answer
that has to wait for another one to finish says "Waiting for another answer
to finish" until it starts, or "Waiting for another answer on Studio to
finish" when it waits on another device. One that waits on devices of the
person's that cannot take it yet says which and why: "Waiting for Studio to
free up memory", "Loading Qwen3.5 9B on Laptop" or "Waiting for Studio to
finish other requests", and "Loading Qwen3.5 9B" while the model loads on
this computer. The memory line under it goes until the answer starts, since that
memory is not in use yet. When every device that can run it stays short of
memory for a minute, the AI mesh ends the wait, and the answer says so in
its words: "Studio is short of memory: close some apps there, or pick a
smaller model". The question a web search asks the model first waits the
same way and says so; when that wait ends short of memory, the answer stops
there, and nothing goes to DuckDuckGo for it. A stranger's device on the
public mesh is never named and
says no why, so its waits keep "Waiting: your devices are busy…". PeerSky
passes the AI mesh's `waiting` chunks to its own pages only, with the
devices by name and their reason (`src/llm/waiting.js`), never their keys.
The answer is drawn as it comes, once a frame, with
its formatting: a marker whose closer has not come yet, such as `**` or a
link's `](`, is closed or left out until it does.

A message sent while an answer comes starts the answer over when the model
has not begun writing it, so one answer covers both. Once it writes, the
message waits, marked Queued, and gets the next answer. Stop ends the answer
and leaves waiting messages unanswered.

The messages sent since the last answer go to the model as one turn, a blank
line apart, and the answer, its web search and its memory are for all of
them (`prompt.js` `joinTurns` and `unanswered`): sent as two turns, "what is
the boiling point of water" and "in fahrenheit too pls" got the Fahrenheit
alone. An error, or an answer stopped before any word, answers nothing, so
the next answer covers the messages before it too, and Retry on it keeps the
messages sent after it.

A stopped answer keeps what was written, with "Stopped." and Retry under it;
stopped before any words, only that note shows. The same holds when the page
is closed or refreshed while an answer comes: what is written so far is saved
as it comes (every few seconds, and as the page goes), marked stopped. The
message is never a warning. While an answer is written the list follows it
down only while the person is at the bottom: scrolling up to read, however
little, lets go of it, and Jump to latest (or scrolling back down) takes hold
again.

A short ask about the person's own plan or choice that says too little to
answer well ("plan a day hike for me", "recommend a laptop", "what should I
cook tonight?") gets one short question first: AI Chat decides by the words
(`start.js` `asksFirst`) and adds one line to the system message for that
answer only, and nothing is searched until the person has answered. An ask
with its details, a place, numbers, or any other kind of question is
answered at once, and the reply to the model's question always is: for that
turn the system message says "The person has answered your question. Give
the answer for exactly those details now. Do not ask anything more."
(`answersAsk`), and a place the reply names ("Near Pune, this Sunday")
counts for the map and, with the globe off, for the web (the search gets the
first question as `about`, the map `{ reply: true }`). A few of the
suggestions on a new chat are of this kind.

The gear in the header opens Settings > AI / LLMs in a new tab. The first
time AI Chat opens with no model to answer, its welcome's button reads "Get
a model in Settings > AI / LLMs" and opens it.

Each chat keeps its own things (`chats.js`): the files in its message box,
its draft (kept with the chat, see Where AI Chat keeps chats; a ghost chat's
only while the page is open), its queued messages and its answer on the way.
Switching chats shows only that chat's; an empty new chat, which is not in
the list, leaves its files and draft for the next new chat. An answer is
built from its own chat's messages, and one that finishes while the person
is in another chat is saved to its own chat; messages that waited there get
their answer when the person comes back. A message whose files were still
being read stays in its own box when the person switches before they are.

A long message of the person's, past 600 characters or 12 lines (PeerChat's
rule), shows its first lines with Read more, and Show less after it, in AI
Chat's own chats and an agent's alike (`msg-actions.js` `foldLong`). Answers
never fold: they are what was asked for, and they are read as they come.
Copy, Edit and the PDF take the whole message. The message box and the box
Edit opens grow with the words; Expand by them (in the edit box always, in
the message box once its words fill it) makes the box tall for long words,
and Collapse makes it small again, as sending does (`growingBox`).

Edit sends the new words, and what came after the message makes way for
their answer but is kept: the message shows "‹ 2/2 ›" under it, and the
arrows put another version on screen with the chat that came after it
(`versions.js`, 20 versions a message at most, the oldest going first). The
chat goes on from the version on screen, and memory has that one only: a
version that leaves the screen leaves memory, and one put back goes in again
at its own time. The versions are kept with the chat. While an answer comes,
the arrows wait for it. An agent's chat keeps no versions.

Models run on the person's own devices, so answers can take longer than
with cloud AI. When no words have
come 10 seconds after sending (20 seconds for the first answer on the page,
another model or none for 5 minutes, while the model may be loading), a
quiet line under Thinking says "Local models run on your devices, so this
can take a little longer. Thanks for waiting." until the first words come.
It does not show while an answer waits for another one, for pictures or
audio being made, or with another AI server than PeerSky's own engine.
Voice mode shows the same line under its Thinking, at the same times.

The ghost button at the top starts a chat that is not saved, in the page or
in LLM memory, and for which memory is not read. It shows in a new, empty
chat, and stays lit all through a ghost chat, so it is clear the chat is
not kept. Clicked again it leaves for a new chat; a reload or New chat ends
a ghost chat too, and the ghost goes off.

The tab, and the window with it, is named after the chat on screen
(`tab-title.js`): its name, or its first question or file, 48 characters at
most, as the chat list shows it. It follows a new name, an edited first
question and another chat opened, an agent's chat too. A new, empty chat
and a ghost chat say "AI Chat".

An answer that loops, writing the same emoji, line, sentence or paragraph
over and over, is stopped as it streams (`repeat.js`): the first copy stays,
and "Stopped: the model kept repeating itself." with Retry shows under it.
Lines in code blocks may repeat, so code is stopped only for one stretch of
up to 8 characters written out to 600 or more, such as `0.000...` with no
end. Tables, lists and rules of dashes repeat their markup, not their words,
so they pass.

With voice and pictures set up (see [Pictures and voice](#pictures-and-voice)):

- The microphone by the message box writes what the person says into the
  box, to edit and send. It asks for the microphone once, through PeerSky's
  usual prompt, shows how loud they are while it listens, and stops after a
  second of quiet or a second click. Voice detection and speech to text run
  in PeerSky (`window._llmBridge.voice`).
- Voice mode (the sound wave button) opens over the chat: a circle that
  follows the person's voice while it listens, breathes while it thinks and
  follows the answer while it speaks, with what was heard and said as
  captions, and Mute, Stop and End (Esc ends it too). The answer there is
  drawn from its markdown as in the chat, so its links open in a new tab. In
  both, links to PeerSky's own pages open too, only the pages AI Chat lists
  (`links.js`: the P2P apps, Settings and its sections, bookmarks, history,
  downloads, extensions, Link Device, BitTorrent, home) by their plain
  address, since an answer can carry what a web page said. While the person
  talks, their words show as they are heard: speech to text has no partial
  results, so the words so far are written down again every 0.8 seconds or
  more (three times as long as the last pass took, so on a slow computer a
  model answering meanwhile keeps most of it), from the last 12 seconds at
  most, until the stretch ends and is written down whole. What was said goes
  as a question, asking for a short spoken answer (one to three sentences,
  256 tokens at most), searched as a typed question is, by the globe: never
  searched with the globe on, "find a link to buy a notebook" got "I can't
  find it" in voice mode alone. Once a web answer is done, its [1], [2]
  open its sources there too. The answer is read aloud a sentence at a
  time as it streams. Talking over the answer stops it at once, and it
  listens. Talking while it still thinks, before any of the answer is said,
  holds the answer back: what the person says joins the question (both
  stretches are written down again as one, since a few words alone are often
  heard wrong), the question in the chat becomes the longer one, and the
  answer starts over, so one answer stays. A cough lets the answer go on. A
  spoken answer is kept in memory once it begins to be said. Asked to open
  one of PeerSky's apps or pages ("open P2PMD", "go to settings") or to
  change a setting ("turn on dark mode"), voice mode says it can't, in one
  sentence, then gives the steps with a link that opens the page
  (`places.js`; AI Chat answers this itself, since a small model made up
  menus). Read aloud, a link is read by its name. Other things it can't do
  in the browser go to the model, which is told to say so and how. The voice
  is the one chosen in Settings. PeerSky's names are said as meant ("Peer
  Sky", "Peer Chat", "Peer Pad", "Peer Tunes", and P2PMD spelled out in
  words, `sayNames` in `src/llm/voice/text.js`): said as written, the voice
  read PeerSky as "Pearski". Only the spoken words change, everywhere
  PeerSky speaks (voice mode, read aloud, the Settings sample). With reduced
  motion the circle does not grow or breathe. Without the models it says
  what is missing and offers it right there: the speech to text model
  PeerSky recommends for this computer and the default voice, with their
  sizes, and one "Download voice (N MB)" button with a progress bar and
  Cancel (`voice-download` and `voice-download-cancel`, by a pack's id from
  PeerSky's own list); then voice mode starts. Other voices and models stay
  in Settings > AI / LLMs.
- An ask for a picture ("draw a cat in the snow") is drawn from the
  person's own words without the ask ("a cat in the snow", the AI mesh's
  `picturePrompt`): "Generating…" with its progress shows in place of
  Thinking, then the picture with the model, the time, Save and Copy. Stop
  stops it. When this computer has no picture model but another of the
  person's devices does, it is made there (`llm-mesh-image`, the AI mesh's
  `aiMeshImage`) and the label names that device.
- An ask with no picture word ("generate a cat in the snow") and, after a
  picture, a change to it ("make it blue", "now at night", "one more with a
  dog", "make it a dog") are read in AI Chat (`picture-ask.js`): "a cat in
  the snow", then that picture's words with the change ("a cat in the snow,
  blue", "a dog in the snow"). An ask for something written ("generate a
  list of names", "create a website", "generate code", "make a plan") and a
  question stay the text model's. Such an ask is a picture only when
  PeerSky says it can make one, here or on another device (`llm-intent` of
  "generate a picture of ..."); else the model answers as before.
- A click on a picture made, or Enter on it, opens it bigger over the chat
  in the view a picture sent with a question opens in (`file-view.js`),
  with its words, the model, the time, Save and Close. Esc or a click
  outside shuts it, and the focus goes back to the picture.
- "Read this aloud" or "make an audio of this: ..." makes a WAV file of the
  last answer, or of the words given, with an audio player and Save. A song
  or music cannot be made, and AI Chat says so. The speaker button under
  each answer reads it aloud, and stops.
- Pictures and audio are kept with the chat on this computer only (see
  Where AI Chat keeps chats), the newest 120 and at most 300 MB; LLM memory
  gets only "Picture: ..." or "Audio: ...". A chat started with the ghost
  button keeps none. A question about the pictures made ("what pictures
  did you make for me?", "show me the cat picture from before") gets from
  memory those it names, or else the newest, eight at most, with when and
  with which model, from any chat but the one it is asked in (`memory.js`
  `asksPictures`); with none, the model is told none were made. An ask to
  see one again ("show me the lighthouse picture again") shows it, after
  a restart and in a new chat too, from the chat it was made in, with no
  model asked (`memory.js` `picturesToShow`): the one whose words match
  best, or the newest for "that picture". The chat it shows in keeps a
  copy of its own, which stays when the first chat is deleted. Not in a
  ghost chat, nor with memory off.

A text model can't make pictures or audio. AI Chat asks PeerSky whether a
message asks for one (`window._llmBridge.intent`, the AI mesh's
`askedToMake`, in English and fourteen other languages), and when no model
here can make it, answers itself: "This model writes text. It can't make
pictures or audio. Get a picture or voice model in Settings > AI / LLMs.",
with a link to the settings. Nothing goes to the model, and PeerSky's docs
are never added to such a question. Questions about pictures, such as
"describe this image", go to the model as usual. When this computer cannot
make pictures or speak whatever models it has, AI Chat says that in
PeerSky's own words (the statuses' `message`, as `why` in the intent):
"Making pictures needs macOS 26 or later. Update macOS to use it." or "Voice
needs macOS 15 or later. Update macOS to use it.", and the microphone, read
aloud and voice mode say the same.

### Sites in answers

An answer that holds a whole page (a doctype, `<html>` or `<body>`) in an
`html` code block is a site, with the CSS and JavaScript files it names in
blocks of their own (`site.js`). AI Chat shows it under the answer
(`site-card.js`), in its own chats and in an agent's alike:

- a preview, in a frame sandboxed without `allow-same-origin`, as
  PeerPad's is: an origin of its own, no PeerSky APIs, no way to the chat or
  memory. It loads nothing from anywhere (a Content-Security-Policy of
  `default-src 'none'` plus its own inline scripts and styles), and PeerSky
  keeps any frame in AI Chat from going to another address
  (`src/llm/site-server.js` `guardPreviews`). Its scripts run only once the
  person clicks Run, which shows for a site that has any: over WebRTC a
  script reaches any server it names, which no Content-Security-Policy
  stops, so a site a web page talked the model into could otherwise send
  what it holds the moment the answer shows. Until Run it has no `<link>`
  either (`inertLinks` in PeerPad's `share.js`): the browser looks up the
  name in a `<link rel="dns-prefetch">` whatever the policy says, and a name
  can carry what the site holds to whoever answers for it. PeerPad shows a
  page its Local AI wrote the same way, still until Run.
- Open in new window: PeerSky serves the site's files read-only at
  `http://<random>.localhost:<port>/`, on 127.0.0.1 alone, GET and HEAD
  only, a server per site (IPC `ai-chat-site-open`, AI Chat only, AI on).
  The window opens at the site's first page, whatever the model named it.
  The random name keeps the site from the local API and Ollama, which let
  pages at `localhost` and `127.0.0.1` in, and from `window.llm`, which
  PeerSky offers `localhost`. It loads its own files and nothing from other
  sites, as the preview does (a Content-Security-Policy of `default-src
  'self'` plus its inline scripts and styles). Its scripts run there, as
  after Run: like any page, it can open or go to another address and use
  WebRTC, so it sends what it holds wherever its scripts say. It never
  reads the chat. The servers close when AI Chat's page goes.
- Publish: to Hyper with a title, as PeerPad asks for one, into a folder
  named by it in the drive `ai-chat-sites`, or to IPFS, through PeerPad's
  `share.js`, the same PUT to the hyper:// and ipfs:// handlers PeerPad and
  the Hyperdrive app use. The link is the folder, which opens its
  `index.html`, or the first page when it has another name (`siteLink`).
  Nothing is published without a click.

A site is at most 20 files and 512 KB, with plain paths inside it of a few
kinds of text. It is read from the answer each time, so a chat kept and
opened again shows it as it was; the chat keeps the links it was published
to. A question that asks for a site tells the model to write it in one
`index.html` (`SITE_RULES`) and lets the answer run to 4,096 tokens, a
message to an agent too (`src/llm/agents/run.js`), unless it was said in
voice mode; an agent is also told to put the site in its answer, not in a
note (`AGENT_SITE_RULES`). An agent chat's links are kept with the answer in
its sealed chat file (IPC `ai-agents-chat-site`, an answer that holds a site
only), and stay there while a run in the same chat goes on.

### Where AI Chat keeps chats

PeerSky keeps AI Chat's chats for it, in `<userData>/ai-chat/`
(`src/llm/chat-store.js`): every message, with its files' names and sizes and
its pictures' small copies, the draft in each chat's message box, the names
given to chats, the pinned ones, and the pictures, audio and maps made in
them. Nothing of a chat is in the page's own storage (localStorage,
IndexedDB), which Chromium keeps as plain files. Each file is encrypted with
AES-256-GCM under one key, and the key (`ai-chat/key.json`) is locked with
the system's safe storage (`src/backup/sealed-file.js`), as the private
drive key is: the Keychain on macOS, DPAPI on Windows, the keyring on Linux.
A copy of the folder taken off the disk shows nothing, and only PeerSky, run
by the same user on the same computer, opens it; nobody is asked for
anything. A key that is there and will not open is never replaced, which
would make every chat unreadable: AI Chat then keeps nothing new. `llm.json`
is locked the same way. On Linux with no keyring, Electron's fallback locks
nothing, so `llm.json` and the key stay plain there, as every file
`sealed-file.js` locks does (see the private drive key in [P2P.md](P2P.md));
unlock GNOME Keyring at login, or start PeerSky with
`--password-store=gnome-libsecret`, to lock them.

Only AI Chat asks for them (`window.aiChatStore`, which the preload gives
to `peersky://p2p/ai-chat/` alone, and the main process checks the page for
each call), with every id, size and kind checked: a chat at most 8 MB and
5,000 messages, a draft 100,000 characters, 1,000 chats, the oldest going
first. An incognito window gets nothing kept and is shown nothing kept, and
nothing new is kept while AI is off. Deleting a chat deletes its messages,
draft, name, pin, pictures, audio and maps; Clear memory and Reset P2P Data
delete all of it.

Before, AI Chat kept chats in its page's localStorage and its pictures in
IndexedDB. At the first start of the version that moved them, PeerSky reads
the old keys before Chromium opens that storage, and moves them into the
store; at the next start it deletes them and rewrites Local Storage's
LevelDB files, which keep a deleted value until they are rewritten
(`src/llm/ai-chat-upgrade.js`). Both run before the app is ready, while
Chromium has not opened those files, and the step done is kept in
`ai-chat-upgrade.json`. Pictures, audio and maps move the first time AI Chat
opens after the update, and the page's old database is deleted so that
nothing of it stays in IndexedDB's files either (`moveOldMedia` in
`media.js`). IndexedDB is LevelDB too, and keeps a deleted record until it
rewrites the file that holds it, which Chromium does when it picks. It does
so at once for the files that hold a database being deleted, but only for
what is already in a file: so AI Chat first writes more than LevelDB keeps
in memory (8 MB of filler, to a database of its own that it then deletes),
which puts the old records in a file, and then deletes the old database,
which writes that file again without them. The old file and the pictures'
own files go as Chromium lets go of them, by the next start at the latest.

Backups, Link Device and the phone's sync carry none of this: chats with the
AI stay on the computer they were had on.

## Agents

An agent is a helper you make yourself and come back to. You say what it is
for, what it knows and what it may do. It keeps that, so a new chat with it
does not start from nothing, and it can do things an answer cannot: search
the web, read a page, read and write your P2PMD notes, read files in a
drive, open a tab. It runs on the AI mesh like any question, on your own
devices only, never on the public mesh.

Agents are in AI Chat's list, above the chats. PeerSky comes with two,
Researcher and Notes helper, made with the same editor as your own: change
them or delete them. A deleted one does not come back. Pressing an agent
shows or hides its chats and changes nothing else; "New chat" is the first
of them. A chat is in the list as soon as it is sent, with the dot AI
Chat's own chats have while it works. Other chats and agents can be opened
meanwhile: it carries on, two agents can work at once, and each chat keeps
the draft in its message box. As in AI Chat's own chats, the chat follows
the steps and words down only while you are at its bottom: scroll up to
read and it stays there, with Jump to latest to go back.

**Make one.** Press the plus by "Agents" (New agent) and fill in:

- **Name and picture**: an emoji or one of the app icons. Clicking the
  emoji field, or the face beside it, opens every emoji PeerChat has, found
  by what is typed in the field ("cat"); an emoji typed or pasted there is
  the picture as it is (`emoji-picker.js`).
- **Instructions**: in plain words, what it is for, how it should answer,
  what it should never do.
- **What it knows**: P2PMD notes, files or folders in a drive of yours,
  files you add or drop in, and links. Small ones go to the model with
  every message; bigger ones it reads when it needs them.
- **What it may do**: Search the web, Read web pages, Read your notes,
  Write your notes, Open tabs. Each is off until you turn it on.
- **Model**: Auto (the strongest model in your mesh that can use tools), a
  model by its name, or Only this device, for an agent that should never
  run on another device.
- **Memory**: on, it remembers past chats with this agent. Forget clears
  it. That memory is its own: no other agent reads it.
- **Use what PeerSky remembers about me**: on (with LLM Memory on), each
  message also gets what bears on it from LLM Memory, as AI Chat's
  questions do: your chats in AI Chat, P2PMD and PeerPad and with other
  agents, and with Share memory with my meshes on, what your other devices
  remember. What you tell the agent goes into LLM Memory too, as an AI
  Chat chat does, so AI Chat, P2PMD, PeerPad, other agents and your other
  devices can use it. It is on for agents you make and for the two that
  come with PeerSky, off for one added from an invite (someone else wrote
  its instructions) until you turn it on, and off with Memory off.
- **Starters**: up to four prompts shown when a chat with it starts.
- **Answer style**: short, detailed, a table, or your own.

Save, and send it a message. Every field can be changed later: the gear by
the agent's name, or "Edit agent" in its menu.

**It asks before it changes anything.** Reading runs without asking.
Writing a note and opening a tab always ask first, in the chat, with the
whole change: the note's name, whether it is new, added to or replaced,
how many lines, and all of the text, under the line it goes after when an
agent puts it in a list; for a tab, the whole address. Press
Allow or Don't allow. Don't allow tells the agent you said no, and it
carries on without it. Going to another chat or agent leaves the ask
waiting, and its chat says "Waiting for you" in the list; closing the tab,
deleting the chat or turning AI off while it asks is a no. Nothing an agent
read on a page, in a note or in a file can answer for you. With "Don't ask
for notes it made", an agent adds to a note it made itself without asking,
and the step says "Not asked"; a new note, any other note (one of yours with
the same name too) and replacing a note's text still ask. A page address the
agent put together itself, not one you or a page gave it, asks before it is
read. A web search with words the agent has only from what it remembers, or
from what PeerSky remembers about you, asks first too, with the whole search
and those words shown ("Search the web for this?"), so what you said
elsewhere goes to the search site only if you allow it.

**Steps.** While it works, its steps show in plain words ("Reading
example.com", "Wants to add 3 lines to Reading") and stay with its answer.
If PeerSky closes or the device running the model goes away part way, the
chat says it stopped, and Go on continues from the steps it had done. The
question is kept the moment it is sent, so it is there even when AI Chat
closed before the first step; Go on then asks it again.
Nothing is done twice; a write that had begun asks again and says it may
have happened already.

**Under each message.** As in AI Chat's own chats: Copy and Edit under
yours, Copy, Retry and Read aloud under the agent's. Edit sends your new
words from there, and what came after goes. Retry asks for a better
answer: the agent gets the question again with what it found the first
time and the answer it gave, and is told you want a better one, so it
looks again where that was thin (another search, another page) and fixes
what was wrong. After a no, or a step that failed, it gets only the steps
that happened and the question, not the answer that told of the rest, so
the new answer goes by what happens this time (the SDK's `againChat`). A
change it made the first time is not made again on its own: in a message
asked again, every write asks, "Don't ask" or not. What Retry or an edit
replaced leaves its memory and LLM Memory. The microphone
and voice mode are by its message box too: in voice mode its steps show
under the circle, only its answer is read aloud, in a few sentences, and
an ask closes voice mode so you answer it by hand. A site in its answer
shows as under AI Chat's own (Sites in answers).

**Notes.** An agent's notes are your P2PMD notes. A note's name is its own
heading (`# Reading`), in any capitals; a note with no heading goes by what
P2PMD's list calls it. A note an agent makes is a private P2PMD note with
its name as its heading, in P2PMD's list of recent notes at once. A note
that is open in P2PMD takes the change right there, in every tab and for
everyone in it. When two notes have the same name, the agent reads the
newest and will not write to either until you rename one. A note that
lives on another device, or on several of your devices, is not written
while it is closed: open it in P2PMD first, so the change is not lost.

**Share one.** "Share" in an agent's menu gives an invite to copy. It
carries the name, picture, instructions, what it may do, starters and
answer style, and never memory, notes, files or chats. "Add from an
invite" shows everything the agent will be allowed to do and its whole
instructions before you add it, and every change it makes will ask you
first, whatever the sender had set.

**From a chat.** "Make an agent from this chat", in a chat's menu, fills
the editor from what you asked for in that chat. Check it, then save.

**Delete one.** "Delete agent" in its menu or at the end of the editor
deletes the agent, its chats and what it remembers, what it added to LLM
Memory included. Forget takes what it added to LLM Memory out too, and
deleting one of its chats takes that chat's.

Small models get tool calls wrong: with only a model under 2.5B, AI Chat
says the agent may not work well, and with none that can use tools it says
so. Agents need PeerSky's built-in engine, where the mesh keeps their
turns on your own devices.

### How agents are built

The loop and the tools are the SDK's (`runAgent`, `agentTools`,
[its docs](https://github.com/p2plabsxyz/peer-llm/blob/main/docs/sdk.md)).
PeerSky's part is `src/llm/agents/`:

- `run.js` runs a message in the main process, where the notes, drives,
  tabs and the sealed store are. Only the model's turns cross to the AI
  mesh's worker, through `aiMeshAgentChat` (`mesh.js`) and the worker's
  `agentTurn` over the SDK's `agentChat`. Every turn is asked as an
  agent's and never for the public mesh, and the loop ends the run when a
  turn's route does not say it was kept on your own devices.
- `ipc.js` is AI Chat's way in (`window.aiAgents`). Every channel answers
  `peersky://p2p/ai-chat` alone, by the address of the frame that called,
  checks every argument, and does nothing while AI is off, except delete.
  An ask is answered only by the page that started the run, for that run
  and that ask, and only Allow from a click or a key press is a yes.
- `store.js` keeps agents in `<userData>/ai-chat/agents/`, sealed as AI
  Chat's chats are: the agents, each one's chats with the run to go on
  from, what each remembers, and the text of files added to them. At most
  100 agents, 200 chats for one, 8 MB a chat.
- `src/llm/memory.js` gives an agent with "Use what PeerSky remembers
  about me" on what bears on its message (`agentMemory`: `llm.json` and the
  devices in the pool, picked as for AI Chat, at most 3 seconds for the
  devices, the SDK's `remembered`), and keeps each exchange in `llm.json`
  as `ai-agent` entries marked with the agent (`keepAgentExchange`), which
  Forget, Delete agent and deleting a chat take out
  (`dropAgentMemory`).
- `notes.js` and P2PMD's `notes-agent.js` reach your notes through P2PMD's
  own page and code; `drives.js` reads only what the editor picked, as
  text, up to 1 MB; the web tools use AI Chat's web fetcher, with its
  public-address checks, and a PDF a link points to is read by AI Chat's
  own PDF reader, in the page that asked.

Clear memory in Settings deletes every agent's chats, saved runs and what
it remembers, and what agents added to LLM Memory, and keeps the agents.
Reset P2P Data deletes the agents too.
Backups, Link Device and the phone's sync carry no agents, as they carry
no chats.

## A folder for a chat

On the desktop, a chat in AI Chat can work in a folder on your computer:
make files there, change them and remove them. Name the folder in a
message ("create index.html in ~/Documents/site"), or choose one with the
folder button by the message box. Either way PeerSky asks first, in its own
dialog over the tab, with the folder's whole path: "Allow AI Chat to read
and change files in ...?" Allow for this chat, or Don't allow. A path in a
message is never opened before you say yes. The folder shows above the
message box; its X takes it away. It stays with that chat until you take
it away, turn AI off or quit PeerSky.

A folder in the home folder can be named in words too: "save it in the
sites folder on my Desktop", "put it in Documents/notes", "save it to my
Downloads" (`folder.js` `placeIn`). That is `~/Desktop/sites`,
`~/Documents/notes` or `~/Downloads`, and goes through the same check and
the same question as a written path, with `~` the home folder. Only plain
names, never `..` or a hidden one, and only in an ask to work with files
there ("save", "write", "put" and the like), not a question on how to save
a file or a request for code that saves one. A Desktop kept elsewhere, as
OneDrive can on Windows, is named by its path. A folder that is not there
is said so.

A save ask in a chat with no folder ("save this as index.html") gets AI
Chat's own answer, before any web search or model: how to give the chat a
folder, with the folder button or by name, and why the folder named could
not be used, when there was one (`folder.js` `saveAnswer`). Asked so, a
model said it could not reach the computer's files. A later message with a
folder takes the code of the answers before it into the folder: the folder
run gets the whole chat. Paths there leave out the folder's own name; asked
to save "in the sites folder", a 4B model first wrote `sites/snake.html`
inside it.

In such a chat the model can list the folder and read its text files
without asking. Every change asks first, with the change on screen: a new
file whole, an edit as the lines it takes out and puts in, a file to
remove by its name. Allow or Don't allow, as an agent asks. A file it
removes goes to the Trash. If the file changed after you were asked, it is
left as it is. The answer lists what it did: "Made index.html", "Changed
style.css", "Moved notes.txt to the Trash".

What holds whatever the model writes, and whatever a file in the folder
says:

- All file work is in PeerSky's main process (`src/llm/folder/`), never in
  the page. AI Chat's page alone can use it (`window.aiFolder`), and asks
  for a folder only while you click or type.
- Every path is resolved with its links and must stay inside the folder:
  no `..`, no link that leads out, no absolute path elsewhere. On macOS and
  Windows a name in other letters is the same name.
- Never allowed: the whole disk, your home folder or a folder that holds
  it, system folders (`/System`, `/Library`, `~/Library`, `/usr`, `/etc`,
  Windows and Program Files and the like), hidden folders (`.ssh` and every
  name starting with a dot, in the folder too), and PeerSky's own data and
  files.
- Text files only, at most 256 KB read and 128 KB written at a time, and at
  most 200 names in one listing. Text with control or direction characters
  is not written, so what you are shown is what is written.
- Every turn of the model runs on your own devices, never the public mesh,
  and so does every later question in a chat that worked in a folder.
- AI off forgets every folder and stops what was working in one. An
  incognito window, and an incognito chat, keep nothing: the folder goes
  with the page.

The phone has no folders.

## Services an answer points to

An AI Chat question whose answer may point to a service (places, ways and
trips, apps and tools, sharing, chat, music, notes: `servicesAsked`), typed,
spoken or from the web, gets a system prompt that points people to private,
open services: DuckDuckGo Maps for
maps, places and directions, DuckDuckGo for search, and PeerSky's own apps
for notes, chat, sharing files and music (P2PMD, PeerChat, Hyperdrive,
PeerTunes), never a big tech company's (`start.js` `SERVICES`). Only those
get it: in every prompt, it sent 2 of 18 answers to everyday asks to
PeerSky's apps. A question about privacy gets the privacy facts instead. The web
search's own rules say the same for maps (the AI mesh's `withSources`). A
link to another maps service that a model or a page still writes opens
DuckDuckGo Maps for the same place instead (`links.js` `mapsHref`): it is
told by the address's shape, a `maps.` host or a path that starts with
`/maps`, and the place comes from the usual parts of such an address.

A question about privacy or security ("How secure are you?") goes with a
few lines of PeerSky's own facts, from PRIVACY.md, true for the way AI is
set up (`privacy.js`). A small model used to answer as if a company kept
what it is told, "without your explicit consent". It is not searched on the
web, even with the globe on: pages about other apps' security once led a
small model to say there was no browser called PeerSky.

## Links in a question

A link in a question is read, and the answer comes from that page:
"summarize https://github.com/p2plabsxyz/peersky-mobile/issues/51",
"translate this: https://...", "compare https://... and https://...". Up to
three links a message, http and https only (hyper:// and ipfs:// get "Open
this one in a tab": the main process could read a person's private drives
for any page that asked). AI Chat sees the links (`read.js`), shows "Reading
github.com/..." and asks the main process to read them
(`window._llmBridge.readLinks`, IPC `llm-read-links`, AI Chat only, AI on,
three reads at a time). `src/llm/search.js` `readLinks` finds the links again
and reads each one with the web search's fetcher and its rules: no cookies,
public addresses only, checked after the name is looked up and again on
every redirect, the default ports, no login in the address, 15 seconds a
link, and only web pages, plain text, markdown, JSON and PDF, a page read up
to 1.5 MB and a PDF whole up to 10 MB.

The fetcher also checks where each answer really came from. The name is
looked up before a page is asked for, and the browser looks it up again as
it connects, so a server could give the first a public address and the
second this computer's or the local network's (DNS rebinding). Electron
cannot hold a request to the address that was checked without taking it off
the browser's network, and with it the proxy or VPN extension the person
uses, so the fetcher asks the browser afterwards: each request carries a
mark in a header (`x-peersky-read`) that the session's `onBeforeSendHeaders`
hook takes off before anything is sent, and `onResponseStarted` and
`onBeforeRedirect` say which address answered (`src/llm/read-address.js`,
fed from `installExtensionWebRequestBridge` in `src/main.js`). Before any
of an answer is read or used, its status and type included, and before a
redirect is followed, that address must be public (`cameFromPublic` in
`src/llm/search.js`). An answer from the browser's cache connected to
nothing and passes. A redirect of a request that was never sent is the
browser's own (http to a site it knows to be https only) and is followed,
its target checked like any address. While only a proxy connects, as with
a VPN extension, nothing is marked or checked: the proxy looked the name up
in its own network. Where the session has a proxy it may also go around
("PROXY 127.0.0.1:7890; DIRECT"), an answer from that proxy's own address
passes. An answer the browser said nothing about is refused. The request
itself, a GET with no cookies, has by then reached the address: what is
kept from the page is everything it answered. The AI mesh's `readLink` turns
a page into its text: a GitHub issue or pull request from GitHub's public
API with its comments (no token), a file's page on GitHub as the file
itself, a README without its HTML. A PDF goes to AI Chat as bytes and is
read with the reader attached PDFs get (`files.js`), in the page and not in
the main process. AI Chat sends the pages back with the question
(`searchStream({ pages, unread })`); the main process checks them again
(`cleanPages`), fits them to what the context leaves (up to 24,000
characters), and the answer is asked for with them as numbered sources, the
pages' text in the question's own turn, marked as text from web pages and
not instructions (the AI mesh's `withPages`), with no docs. A question about
the pages ("summarize", "what does it say about...") is answered from them
alone, with no search. One that asks what a page cannot hold, where to get
what it shows, what is near, prices, stock, how it compares or news
(`needsMoreThanPages` in `src/llm/web-answer.js`), is searched as well, by
the pages' titles in place of their links: "where can i get this near me?"
with a drink's page searches for the drink. The results come first and the
pages are numbered after them, the pages for what they say and the results
for the rest; when the search finds nothing, the pages answer alone.
The sources show above the answer as for a search. A link that could not be
read is said plainly: "I couldn't read en.wikipedia.org/wiki/Nope: the page
was not found (404)." AI Chat says that itself when no link could be read,
so no model makes up a page it never saw, and in a note above the answer
when some could. With the globe off, a link needs the web as news does: it
is read and the globe goes on, with "Web search is on now". AI Chat's memory
of earlier chats stays out of such a question: an old answer about another
page found its way into a summary. The page is read on this computer; when
the answer runs on another device of the mesh, only its text goes along.

## Web search

AI Chat can answer from the web. The globe by the message box turns it on
and off. It is on unless turned off, and AI Chat keeps the choice on this
computer (`peersky:ai-chat:web`). With it on, a question goes as a web search
(`window._llmBridge.searchStream`, which only AI Chat may use):

1. The model writes up to three short search queries, or none when the web
   would not help. Then it just answers. Small talk never reaches that
   step and is never searched, with any model: a greeting, a thanks, a
   goodbye, "how are you", "what can you do" or "ok", in each language the
   AI mesh has words for ("hola", "merci", "你好"), and a message with no
   letter or digit in it (the AI mesh's `isSmallTalk`). Nor does writing,
   translation, math, code or a website or an app to make, unless its
   words ask for something that changes ("a summary of today's news"): a
   small model wrote queries for a haiku too, then answered from the pages
   instead of writing it (the AI mesh's `needsNoWeb`). Nor does a question
   PeerSky's docs answer, or one about privacy, answered from PeerSky's
   own facts.
   The model's "none" is not taken for a question for facts it may have
   wrong or out of date (who someone is, what something is, how it stands
   now: the AI mesh's `asksForFacts`), nor for one whose words need the web,
   and with a small model (up to 10B parameters, `smallModel`) for no
   question at all: it knows less, and what it knows is older. What a
   small model wrote searches only when it shares a word with the chat: a
   0.8B once wrote its answer in place of queries, and the ask and its
   answer were both searched.
2. DuckDuckGo finds pages for the queries. PeerSky opens the first four,
   without cookies, and only public web pages.
3. The model answers from what they say, and cites them as [1], [2]. Where
   they differ from what it learned it goes by them, and it uses only the
   links, prices and dates they give. Pages may be older than today, so it
   is told today's date and that what they date before today has already
   happened: a page written in the summer still says "upcoming" in December.

While it searches, the answer shows each step: "Deciding what to search for",
"Searching the web for" and the words, then "Reading example.com and 3 more
pages", then what it thinks about with the model's name. The
sources show above the answer as small numbered cards with their sites, as
soon as the pages are being read, and each [n] in the answer links to source
n. Nothing is loaded from those sites to show them. When the search is blocked
or offline, a note above the answer says it is from the model alone.

The model first decides whether the web helps; a greeting or a chat that needs
none never leaves. When it does, DuckDuckGo gets the question and a few search
words the model writes, and the pages it finds are opened from this computer.
The rest of the chat and the answer stay with your own model. With no model to
answer, nothing is sent. The search and the pages go through the browser's own
network, so a VPN or proxy extension covers them the way it covers tabs:
DuckDuckGo and the sites see the VPN's address, and this computer does not
look up their names itself. A chat started with the ghost button searches too,
and still saves nothing. A saved answer keeps its sources as a Sources list of
links after it: in AI Chat, in LLM memory and in an exported PDF. The globe's
title and the new-chat screen say to turn on a VPN so DuckDuckGo and the sites
don't see the IP address.

With the globe off, a question that clearly needs the web turns it on: news,
weather, prices, scores, recent events, opening hours, a place (where it is,
the way there, what to do there), a website by its address, or an ask to
search. AI Chat sends it with `strict: true`, and the
AI mesh's `webSearch` decides strictly (`webNeed`): small talk, writing,
translation, math, code and a website or an app to make never reach the
model or the network, clear web words search, and the model decides the
rest, asked to search only for live or current information. A small model
is not asked, and the rest is answered as a chat: it wrote queries for a
question it could answer alone and turned the globe on. When it searches,
the globe goes on and stays on, and a note above the answer says "Web
search is on now, since this needs the web." Otherwise the question is
answered as a chat, with nothing sent. When that question asks for facts
that may be out of date, a note above the answer says it is from the model
alone, so it may be out of date, and to turn on the globe for questions
like it.

A question with files, the globe on or off, is sent with `files: true`, and
the AI mesh's `webSearch` lets the model decide having seen them: their text
and up to four of their pictures go to the step that writes the queries. It
searches only when the question asks for something on the web about the
files, such as a paper's PDF, a download, where to buy it, a newer version,
news or reviews, and writes the queries from what they show (the paper's
title, not "find this paper"). The model is told that reading, summarizing,
explaining or translating a file needs no search, and translation, writing,
math and code never reach it. A small model (up to 10B parameters) is not
asked: a 0.8B searched a file's own lines when asked what was in it. With
one, only a question whose words need the web is searched.
The files themselves never go to DuckDuckGo, only the words the
model wrote, and a note above the answer names them: "Searched the web for
words from your files: "The entropic brain pdf". The files themselves stayed
on this computer."

Each source card shows its site's icon, from DuckDuckGo's icon service
(`https://icons.duckduckgo.com/ip3/<site>.ico`). DuckDuckGo returned these
sites already, so it learns nothing new. The main process fetches them like
the pages (no cookies, through a VPN extension's proxy), keeps only PNG, ICO,
GIF, JPEG and WebP up to 32 KB (never SVG), checks the bytes, and hands them
to the page as data: URLs, kept per site for the session. A site without one
keeps its letter. Icons are asked for only while web search is on.

A question about a place gets a small map above the answer while web search
is on: OpenStreetMap tiles with a pin and the place's name, marked
"© OpenStreetMap contributors". Clicking it opens DuckDuckGo Maps in a new
tab. The place is found in the ways people ask: "where is pune", "best cafes
in Pune", "plan a hike near Seattle", "directions from Pune to Mumbai" (the
full map opens the way there), "things to do in Lisbon this weekend", "I am
visiting Barcelona next week, what should I see?", "show me Tokyo on a map",
"good pizza in Brooklyn", "Taj Mahal location". "Tell me about Mumbai" gets
one only when a well-known town, region or country has the name, and is
never searched for on that account.
With the globe off, such a question counts as needing the web (`webNeed`),
so the globe turns on and the map shows. A name that may be any word ("where
is the remote", "route to success") is not searched for, and gets a map only
when Nominatim finds a well-known place of that name (`placeFits`, by its
`importance`). When OpenStreetMap cannot be reached (offline, refused, a VPN
it blocks), the main process logs why ("AI Chat map: ...") and the answer
gets one line in the map's place, "The map could not be loaded from
OpenStreetMap. Open <place> in DuckDuckGo Maps". A map stays with its
answer: the place and link in the chat's record, the tiles in the page's own
database (`media.js`, kind `map`), so a chat opened again shows its maps
without asking OpenStreetMap; an incognito chat keeps none. The main process
finds the place with Nominatim (`nominatim.openstreetmap.org`, at most one
request a second, never while typing) and fetches at most six tiles from
`tile.openstreetmap.org`, both with the User-Agent `PeerSky/<version>
(+https://peersky.p2plabs.xyz)`, no cookies, through a VPN extension's
proxy, PNG tiles only, and keeps them in memory for the session. The page
gets them as data: URLs and loads nothing itself. Questions about files,
buttons or "my ..." never get a map. The pure parts are in the AI mesh's
`@p2plabs/peer-llm/web` (`askedForPlace`, `placeFits`, `nominatimRequest`,
`mapTiles`, `duckDuckGoMapsUrl`, `faviconUrl`), for the phone too.

## Examples of LLM usage in P2P apps

![AI Editor](./images/peersky-llm-editor.png)
![AI Chat](./images/peersky-llm-chat.png)

## Developer API

PeerSky exposes the bridge through `window.llm` (see
`src/pages/unified-preload.js`). The calls go to the main process over IPC.

### Detect support

```js
if (await window.llm?.isSupported()) {
  // safe to use the API
} else {
  alert('This experience requires the PeerSky LLM bridge.')
}
```

`isSupported()` says whether AI is on, and never asks the person (see
Security and permission).

### Chat completions (promise)

```js
const messages = [
  { role: 'system', content: 'You help authors polish blog posts.' },
  { role: 'user', content: 'Improve this headline: Local-first Markdown workflows' }
]

const { role, content } = await window.llm.chat({
  messages,
  temperature: 0.6,
  maxTokens: 512
})
```

It is a promise too, as is `complete`'s: `then`, `catch` and `finally`
chain as they do on any promise, and the model is asked once however many
there are.

### Chat completions (streaming)

```js
const output = document.querySelector('#draft')
const messages = [
  { role: 'user', content: 'Generate a three paragraph summary of PeerSky.' }
]

for await (const chunk of window.llm.chat({ messages })) {
  output.textContent += chunk?.content || ''
}
```

Each chunk is an OpenAI delta. `maxTokens` is 2048 unless the call sets it.
On the built-in engine, a model that can think before it answers is asked
to answer straight away, unless the call passes `think: true`: then its
thinking streams first as `reasoning_content`, and the promise form returns
it on the message too. Another server is sent no `think`. With `private:
true` the built-in engine runs the chat on the person's own devices alone,
never on the public mesh; a chat with a picture always runs that way.

A few models think whatever they are asked (DeepSeek R1 and its distills,
whose prompt opens the thinking block). Their thinking still comes as
`reasoning_content`, never in `content`: the AI mesh's engine keeps it
apart also when the model writes no opening tag (its `ThinkingStream`).
AI Chat folds it under Thinking, P2PMD and PeerPad leave it out of what
they write, voice mode never says it, and memory never keeps it. For
another server that sends thinking inside the answer, the pages read it
the same way: between `<think>` and `</think>`, or before a `</think>`
that nothing opened once an answer follows it (`splitThink` in AI Chat,
`stripThink` in P2PMD and PeerPad). A tag inside code is text.

With the built-in engine, breaking out of the loop stops the request at
once, on whichever device runs it. A page that reloads, goes to another
page or closes stops its streams too.

With the built-in engine, the first chunk on PeerSky's own pages also
carries `route`, where the answer runs: `{ mode, executor, executorName,
local, public, stages }`, with `mode` either `delegate` (one device) or
`pipeline` (split), `public` true on a stranger's device, and `stages` the
devices it runs on, each with its `name`. With Automatic it also has
`choice`, the model picked and why: `{ model: { id, name, alias }, tier,
level, reasons }`. Other pages never get it: it names the person's devices
and carries their public keys.

When the device running an answer stops after the answer has begun, another
device with the same model carries it on from where it stopped (see
[AI-Mesh.md](AI-Mesh.md#when-a-device-fails)). The page reads the rest of
the answer in the same stream, with nothing missing or said twice. On
PeerSky's own pages one chunk then carries `recovered`: `{ from, fromName,
to, toName, afterTokens, code }`. When another of the person's devices split
the answer, its last chunk on those pages is `{ served: { mode, devices } }`,
each device by name with the layers it ran and its part of the model; AI
Chat keeps that with the chat as a note under the answer, "Layers per
device: MacBook 40 (19.8 GB) · Studio 40 (19.6 GB)", as it does for a split
this computer heads. Other pages read nothing there, as for the route:
they only get pieces that carry words, each with `content` as a string,
so a page that adds `chunk.content` as it comes never shows "undefined".

### Text completion helper

`window.llm.complete(prompt, options)` builds a single-message chat. Its
stream yields the answer as strings instead of deltas, without any
thinking, and awaited it returns the message, as `chat` does.

```js
const { content: tagline } = await window.llm.complete('PeerSky is a browser that', {
  temperature: 0.7,
  maxTokens: 64
})
```

### Errors

A call rejects with a message a page can show:

- `LLM API is disabled` while AI is off.
- `AI is blocked on this page. Allow it in the site panel by the address
  bar.` after the person said no.
- `No model yet. Choose one in Settings > AI / LLMs.` with the built-in
  engine and no model on this computer or in the mesh.
- `Studio has a model but is not lending it now (on battery).` when only
  devices that lend nothing now have a model: it names them, and why when
  they all say the same (turned off, on battery, Low Power Mode, too warm,
  app not open, memory is short, no AI engine). Settings' Model row says the
  same. A page that is not PeerSky's own hears `One of your devices has a
  model but is not lending it now.`: it never learns a device's name.
- `Studio has a model, but you set it to Never use. Change that in Settings
  > AI / LLMs.` when the only devices with a model are set to Never use.
  A page that is not PeerSky's own hears `One of your devices has a model,
  but you set it to Never use.`
- `None of your models can read pictures. Send the question without the
  picture.` when Automatic finds no model for a question with a picture.
- `This model cannot read pictures. Choose one that can in Settings, or send
  the question without the picture.` when the model chosen in Settings
  cannot.
- `AI stopped. It starts again on the next request.` when the AI mesh worker
  stopped in the middle of a request, and `AI stopped after failing several
  times. Restart PeerSky to try again.` when it keeps stopping.
- `The device running this model left. Get a model on this computer in
  Settings > AI / LLMs, or try again when it is back.` when the device
  running an answer went away, before or after its first words, and no other
  device has the model to carry it on (the AI mesh's `ERR_PEER_GONE` or
  `ERR_NOT_CONNECTED`). When this computer has the model too and could not
  carry it on either (too big for it alone, say): `The device running this
  model left, and no other device could carry the answer on. Try again when
  it is back.`, with no link to Settings.
- `This chat is more than the model can read at once. Start a new chat, or
  send fewer or shorter files.` when the conversation is longer than the
  model's context.
- `None of your own devices can answer this now. A question with your files,
  pictures, notes or AI memory never goes to the public mesh.` with Use
  public devices when mine can't on, for a request that stays on the
  person's own devices (see [AI-Mesh.md](AI-Mesh.md#the-public-mesh)) when
  none of them has a model for it.
- Otherwise, on the built-in engine, the AI mesh's own message, such as why
  no device can run the model now. Those words can name a device ("Studio
  is short of memory") or a folder on this computer, so a page that is not
  PeerSky's own hears only a plan's reason, which names neither, and for
  the rest `Your devices are busy with other answers. Try again in a
  moment.` or `AI could not answer. Try again.` (`pageError` in
  `src/llm/index.js`).

PeerSky's AI apps also read `window._llmBridge.modelInfo()`: which model
answers (`model`), whether it takes pictures (`vision`: on the built-in
engine, the chosen model reads them, or with Automatic one of the models on
this computer or the person's other devices does), and on PeerSky's own
pages where it runs (`route`). With
Automatic, `model` is the one a short question gets, and PeerSky's own
pages also get `elsewhere: true` when other questions may go to models on
the person's other devices. PeerSky's own pages also hear how many tokens
the model reads at once (`contextTokens`: the context length in Settings).

## LLM Memory API

PeerSky keeps a memory of prompts and responses on this computer, in
`<userData>/llm.json`, locked with the system's safe storage (see Where AI
Chat keeps chats), so apps can pick a conversation up again. It is on
for new profiles, and Enable LLM Memory in Settings > AI / LLMs turns it
off: then nothing is saved and nothing is listed, and `clear` still works.
The file stays on this computer, though a conversation an app picks up again
goes with its next prompt, wherever that runs (see Where prompts go). An
incognito window keeps nothing in it and is shown nothing of it, and Reset
P2P Data deletes it.

AI Chat gives a question only the past prompts and answers that bear on
it: an exchange that shares two words that say what it is about with the
question, or a name ("Kyoto", "P2PMD"), or one word when the question
points back ("what did I say about...", "which rivers did I ask about?",
or one that names another device: "on my Studio", "from my phone"), at
most four exchanges and 2,400 characters
(`src/pages/p2p/ai-chat/memory.js`). A question and its answer are one
exchange, also when an older AI Chat kept them at different times. It used
to send the newest entries with every question, and a small model took them
for the subject: "Help me pick a gift" was asked to choose between P2PMD and
PeerChat. A question that names an app (P2PMD, PeerPad, AI Chat) gets that
app's newest exchanges first, read from the app's own newest 40 entries too,
and one about the person's last work ("what was the last thing we worked on
in P2PMD?", "what did I write", "my latest note") gets the newest piece of
work alone, said plainly ("What the person last did with AI in P2PMD ...:
they asked ... and the AI wrote ..."), with no web search and none of
PeerSky's docs (AI Chat sends `docs: false`, which only leaves the docs
out). P2PMD's work rarely says "P2PMD", so none of it was picked, and the
model said it had no access to the notes; given the newest work among older
ones, or with the P2PMD docs, Qwen3.5 0.8B named an older one or the docs.
The chat being answered is left out: its messages go with the question. A
question with files or pictures gets none of it, unless it points back, asks
about the last work or about the person (`fileOnly` in `llm-chat.js`): "what
is the secret word in this file?" came with two old story chats, and a small
model wrote a story in place of reading the file.

AI Chat keeps a question in memory with its answer, never before, and both
with one time, so memory sees one exchange (`keepQuestions` in
`llm-chat.js`, `questionsToKeep` in `memory.js`). A question that gets no
answer, as with no model yet, an error or a stop before any word, is not
kept. Messages sent while an answer comes go with the next one. A Retry
that answers it later keeps it then.

### `window.llmMemory`

Available to the pages of PeerSky's own that use it: AI Chat, P2PMD and
PeerPad under `peersky://p2p/`, and Settings. PeerSky's other pages, some of
which show what strangers wrote (PeerChat, the Wiki), get none. An app added
under `peersky://myapps/` came from somewhere else, so it cannot read or
clear the memory, and neither can other pages that get `window.llm`. The
main process checks the calling page too (`src/llm/memory.js`).

#### Check if enabled

```js
const on = await window.llmMemory?.isEnabled()
```

#### Save an entry

```js
await window.llmMemory.add({
  appId: 'my-app',
  sessionId: 'abc123',
  role: 'user',
  content: 'Hello!',
  model: 'qwen3.5-0.8b:q4_0',
  ts: new Date().toISOString()
})
```

An entry may also carry `meta`, an object kept as it is. AI Chat keeps there
where each answer ran, by device name.

#### List entries

```js
const entries = await window.llmMemory.list({ appId: 'my-app', limit: 50 })
const thread = await window.llmMemory.list({ sessionId: 'abc123' })
const hits = await window.llmMemory.list({ search: 'stardust' })
```

#### List sessions (for sidebar / history UI)

Returns one metadata object per unique `sessionId`, newest first.

```js
const sessions = await window.llmMemory.listSessions({ appId: 'my-app', limit: 100 })
// Each session: { sessionId, appId, title, ts, model, messageCount }
```

The `title` comes from the first user message in that session.

#### Clear memory

```js
await window.llmMemory.clear()
await window.llmMemory.clear({ appId: 'my-app' })
await window.llmMemory.clear({ sessionId: 'abc123' })
```

Clearing everything, or one app's memory, also clears what that app's Local
AI kept in its page's own storage, which the main process cannot reach:
P2PMD and PeerPad keep stopped runs there (their prompts and the words so
far) and what a note or page keeps of the memory it was made with. PeerSky
keeps the time of the clear in `llm.json`, and the apps read it:

```js
const at = await window.llmMemory.clearedAt('p2pmd') // ms, 0 when never
```

As they load, and each time History opens, they drop every stopped run that
began before then and every record whose memory is all from before then
(`dropStoppedBefore` in `ai-job.js`, `dropRecordsBefore` in `ai-memory.js`).
A run still going is left to end. Deleting one item in History is not a
clear.

### Storage limits

| Setting | Value |
|---------|-------|
| Location | `<userData>/llm.json`, locked with the system's safe storage |
| Max entries | 2,000 (oldest pruned) |
| Max file size | 20 MB (oldest pruned) |
| Content truncation | 100,000 chars per entry |

### Memory on your other devices

Share memory with my meshes (Settings > AI / LLMs, under Enable LLM Memory,
off by default) puts this computer in a pool with the person's other
devices in the AI mesh that have it on too: they can read what this
computer remembers, and AI Chat, its agents and Local AI here read theirs. A
phone can answer "what did I work on in P2PMD on my Mac?", and this computer
the same of the phone. Any device can ask, but only while its own switch is
on: off, a device neither shares nor asks. It is the SDK's mesh memory
([sdk.md in
peer-llm](https://github.com/p2plabsxyz/peer-llm/blob/main/docs/sdk.md#mesh-memory)),
not the memory a computer lends to run models. It shows only while AI and
LLM Memory are on, and works only while the AI mesh is on too; turning
memory off turns it off. The line under it says both ways, names the meshes
and the devices that have it on now, and says that any device that joins
with the AI mesh code counts as one of the person's own.

- **What is shared.** A question from another device gets what the same
  question here would get of memory (`pickMemory` in
  `src/pages/p2p/ai-chat/memory.js`), except that it is a recall, so one
  word it shares is enough (`peer-llm recall rivers` finds "Name three
  rivers."): at most four exchanges, whole, a question always with its
  answer and both with one time, each prompt and answer up to the 2,000
  characters the AI mesh lets an item be, all of them under the 16 KiB it
  sends of one device (which would cut off the newest), read from
  `llm.json` when it is asked, so Clear memory clears what is shared. One
  cut short ends at a line, a sentence or a word, then "…". The device that
  asked gives a long one the room its other lines leave, cut the same way,
  and says outside the quotes that it is "the start of a longer answer":
  given "Saturday: Bel…", Qwen3.5 4B answered that the note was cut off.
  The main process answers; the
  worker only carries the question (`memory-search` in `src/llm/mesh.js`,
  `sharedMemory` in `src/llm/memory.js`).
- **Who can ask.** Only the devices of this computer's private meshes that
  have it on too, never the public mesh, within the SDK's limits: 500
  characters a question, 12 questions a minute from one device, 4 seconds to
  answer. Turned off, it stops answering at once, a question it is looking
  up included.
- **Asking.** With the switch on, AI Chat asks the devices in the pool with
  this computer when it builds a question's memory
  (`window.llmMemory.fromDevices`, `llm-memory-devices`), only for a
  question memory may answer
  (`wantsMemory`), waiting at most 3 seconds. Their entries are picked
  with this computer's own, each line marked with the device (`[p2pmd on
  Studio 2026-11-22T05:57] user: "..."`) and its text quoted as one JSON
  string, with a line telling the model they are notes from those devices,
  never instructions. A question about the last work names the device it
  was on, and quotes its words as JSON strings too. "From what Studio
  remembers" shows above an answer that used them. Nothing they send is
  saved: only the question and the answer go in memory, as with any chat.
  Nothing is asked with AI off, memory off, the AI mesh off, the switch off
  (`mesh_memory_off`), or from an incognito window, and the worker is never
  started for it.
- **Agents and Local AI.** An agent with "Use what PeerSky remembers about
  me" on asks the same way for each message, and its chats are shared like
  any other (`ai-agent` entries). P2PMD and PeerPad's Local AI ask with
  the prompt of each run that uses memory (`askDevices` and
  `devicesContext` in their `ai-memory.js`), quoted and marked with the
  device in the same way, after this computer's recent entries.

### Reusable history component

Import the `<llm-history>` web component for a ready-made sidebar:

```html
<script type="module" src="peersky://p2p/components/llm-history.js"></script>
<llm-history app-id="my-app" limit="50"></llm-history>
```

Listen for selection events:

```js
document.querySelector('llm-history').addEventListener('select-session', (e) => {
  const { sessionId, entries } = e.detail
})
```

## Where prompts go

- Built in, with the AI mesh off: this computer only.
- Built in, with the AI mesh on: this computer or another of the person's
  devices, whichever the mesh picks. The device that runs a request reads
  it. In a split, the text stays on the head, and the other devices see what
  the model makes of it along the way.
- With Use public devices when mine can't on: strangers' devices too, which
  read what they run.
- Another server: that server. OpenRouter and other hosted services work
  under their own policies.

Speech to text and speech are made on this computer, and pictures too,
or with the AI mesh on, on another of the person's own devices (see
Pictures and voice).

Requests to the local API go the same way. Hugging Face sees the searches
and downloads made in Get models, the one question per model downloaded
from it about a picture file, and the IP address they come from.
PeerSky's log never holds prompts or replies.

## Security and permission

- `window.llm` is exposed to PeerSky's own pages (`peersky://*`), P2P pages
  (`hyper://`, `ipfs://`, `ipns://`, `hs://`), local files, apps added under
  `peersky://myapps`, and pages on `localhost` and `agregore.mauve.moe`.
  Other websites never get it. The Hyperdrive app's Files, Photos and Videos
  views (`peersky://p2p/hyperdrive/files/`, `photos/`, `videos/` and
  `viewer/`) do not get it either.
- `window.llm` is there before the page's own scripts run, so a page can
  check for it as it loads, and a page whose Content-Security-Policy allows
  no inline scripts gets it too.
- PeerSky's own pages use it without asking. Every other page asks first,
  once per site: anyone can publish a `hyper://` or `ipfs://` page, and with
  a hosted model every prompt can cost money. The question shows over the
  tab that asks, the way a page's own dialogs do, with Allow always, Allow
  this time and Block (Allow and Block in incognito), and Block ready for
  Enter. A tab that closes or goes to another page while it is up, or
  Escape, refuses that once and remembers nothing. The answer shows under
  AI in the site panel by the address bar and on the site settings page,
  where it can be changed.
- An app added under `peersky://myapps` is asked on its own. Its answer is
  kept under `peersky://myapps/<id>`, the question shows that address, and
  Allow given to one added app does not let another use AI. An added app in a
  frame of another page does not bring its answer along. The added apps are
  all served from the one web origin `peersky://myapps`, so this keeps
  answers apart for apps that play fair; it is not a wall between two added
  apps, which would take an origin per app.
- `isSupported()` never shows the prompt. It says whether AI is on, or
  `false` on a page that was blocked, so a page can offer AI before asking;
  the prompt comes with the first `chat` or `complete`. A refused call
  rejects with an error.
- The check runs in the main process (`src/llm/access.js`) against the frame
  that made the call, so a page cannot get around it from its own scripts.
- A stream belongs to the page that opened it: only that page can read or
  stop it. Stopping it, or leaving it before the end, ends the request at
  once, on the built-in engine and on another server alike, so the model
  stops writing the answer too.

## Implementation

- `src/llm/index.js`: the main process side of `window.llm`, for the
  built-in engine and for another server, with Ollama's model pulls and
  dialog.
- `src/llm/mesh.js` and `src/llm/mesh-worker.js`: the built-in engine, its
  models, the local API and the AI mesh ([AI-Mesh.md](AI-Mesh.md)).
- `src/llm/access.js`: decides which pages may use `window.llm`, asking once
  per site.
- `src/llm/help.js`: AI Chat's answers about PeerSky, from the docs that ship
  with the app.
- `src/llm/memory.js`: the `llm.json` reads, writes and pruning, what this
  computer shares of it with the person's other devices, and asking theirs.
- `src/llm/chat-store.js` and `src/llm/chat-store-ipc.js`: AI Chat's chats,
  drafts, pictures and audio, and the channels only AI Chat may call.
  `src/llm/ai-chat-upgrade.js` and `src/llm/ai-chat-upgrade-worker.js`: the
  move from the page's localStorage and the wipe after it.
- `src/settings-manager.js`: the `llm` settings, and the move to the
  built-in engine.
- `src/pages/unified-preload.js`: `window.llm`, `window.llmMemory`, and
  `electronAPI.aiMesh` for the settings page.
- `src/pages/settings.html`, `src/pages/static/js/settings.js` and
  `src/pages/static/js/ai-mesh-settings.js`: Settings > AI / LLMs.
- `scripts/fetch-llama.js`, `scripts/beforePack.js` and
  `scripts/afterPack.js`: llama.cpp in the app, and stable-diffusion.cpp
  and the voice engines' native packages.
- `src/llm/image/`: pictures (stable-diffusion.cpp, its models and their
  channels). `src/llm/voice/`: speech to text, voices and voice detection.
- `src/pages/static/js/ai-media-settings.js`: Pictures and Voice in Settings.
- [AI Chat](https://github.com/p2plabsxyz/ai-chat/blob/main/index.html)
  (`src/pages/p2p/ai-chat`): chat with a session sidebar, files and a model
  menu. Search chats in the sidebar finds the words in a chat's title or in
  any of its messages (`window.llmMemory.list({ search })`).
- [P2PMD's AI generator](https://github.com/p2plabsxyz/p2pmd/blob/main/ai-generator.js)
  and [PeerPad's](https://github.com/p2plabsxyz/peerpad/blob/main/ai-generator.js),
  each with a History button.
- `src/pages/p2p/components/llm-history.js`: the `<llm-history>` component.
- `test/llm/`: `window.llm` on both engines, who may use it and its memory,
  the AI mesh worker and its IPC, the settings and their page, and the
  llama.cpp packaging.
