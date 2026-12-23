# AI mesh

The AI mesh pools a person's devices into one AI computer. Each device runs
models for the others, connected directly, and a model too big for any one
of them can be split across several. It is under AI mesh in Settings > AI /
LLMs (`peersky://settings/llm`), and it is on unless it is turned off. Until
a mesh is made or joined it connects to no other device, and the public mesh
stays off until it is turned on. A profile that saved the switch keeps it as
it was: the whole of `aiMesh` is written down, so a saved off cannot be told
from the earlier default. One from PeerSky 1.0, which had no AI mesh, starts
with it on.

On the same Wi-Fi the mesh works with no internet, once the models are on
the devices. Over the internet, your devices find each other anywhere in the
world. Web search needs the internet either way. The hint under the switch
(`meshHint` in `ai-mesh-settings.js`) says both.

Two devices that cannot reach each other directly, as on some mobile
networks, connect through a computer of the person's that is in a mesh with
both and reaches both (peer-llm's relay, which `createNodeMesh` turns on).
It passes along what they send still encrypted and cannot read it, and this
computer does that for the person's other devices too. Phones never do, and
a model split across devices never runs through one: a device reached only
through a relay runs whole models.

It is built on [`@p2plabs/peer-llm`](https://github.com/p2plabsxyz/peer-llm).
The mesh is the built-in engine's: the engine, its models and the local API
are in [LLM.md](LLM.md). With Another server as the engine, this computer's own
chats go to that server, and a mesh that is on still lends this computer to
the person's other devices.

## Contents

- [Setting it up](#setting-it-up)
- [Devices](#devices)
- [How a request runs](#how-a-request-runs)
  - [When a device fails](#when-a-device-fails)
  - [Automatic](#automatic)
  - [Models bigger than memory](#models-bigger-than-memory)
- [Lending this computer](#lending-this-computer)
- [Splitting a model](#splitting-a-model)
- [The public mesh](#the-public-mesh)
- [Advanced](#advanced)
- [Security](#security)
- [Where data lives](#where-data-lives)
- [Logs](#logs)
- [Command line](#command-line)
- [The worker](#the-worker)
- [Settings page IPC](#settings-page-ipc)
- [Implementation](#implementation)

## Setting it up

On one computer, under Connect this computer with your other devices (on
unless it was turned off), choose Create a mesh. Add a device opens with the
mesh's code, as a QR code and as text with Copy code. On each other device,
with the same switch on, choose Join a mesh and paste the code, by hand or with Paste. PeerSky Mobile
scans the QR code instead. A phone uses the mesh's models and runs none
itself.

Pages may not read the clipboard, so Paste asks the main process
(`ai-mesh-read-code`), which hands over an `aimesh1` code and nothing else.
Paste only puts the code in the box, where it can be read, and Join joins:
a web page can leave a code of its own on the clipboard, and the devices of
a mesh this computer joins can be given its prompts.

The code is the mesh's secret. Anyone who has it can join the mesh, and
nothing else is asked: their device can then send requests to the person's
devices, and be given the person's requests to run, which it reads. So the
code goes only to the person's own devices, as the dialog says. A code does
not expire, and Add a device shows the same one again later. Closing the
dialog clears it from the page.

The name given at Create a mesh goes to the devices that join, inside the
mesh's encrypted connections, and each device can Rename a mesh for itself
alone.

Leave mesh takes this computer out. The other devices stay in the mesh.
The mesh stays under Left meshes on this computer with its code, so Rejoin
joins it again without one, under the name it had, and Forget deletes the
code; joining it again then takes the code from one of its devices. No
device can put another out of a mesh: whoever has the code can always come
back. To shut a device out, or after a code got out, every device leaves and
forgets it, and one of them creates a new mesh for the others to join.

Turning the switch off disconnects this computer and keeps its meshes:
turned on again, it joins them again. Enable AI off does the same while
AI is off, with the switch left as it is: this computer leaves its meshes,
lends nothing and runs no requests for the other devices, which show it as
Offline, and it joins them again when AI is on.

## Devices

In a mesh, the section counts this computer and the devices connected to
it, with how much memory they lend together, such as "3 devices, 96 GB
together": what this computer has for models and what the others lend, as
`peer-llm serve` counts it. Then comes each device, this computer first: its
name, its memory, what it lends (Lends 16 GB in green, or Not lending in
red, with why: turned off, on battery, Low Power Mode, too warm, app not
open, memory is short or no AI engine), its models, Online on the local
network when it is reached over it (Wi-Fi or a cable) or else Online, and the
round trip to it in milliseconds. A device of the mesh that is not
connected now shows Offline. A list of more than 10 devices gets a search
box (by name or by a model a device has) and shows 10 devices a page, with
Previous and Next, as Settings' lists of P2P data do; a shorter one shows
whole.

A device keeps its id when it is renamed, so it is listed once, by its new
name, online or offline. A row with an old name is another device id: one
set up again with new keys (P2P data reset, a reinstall), or `peer-llm` run
in a terminal on the same computer, which takes the computer's name too.
A device that runs peer-llm itself says peer-llm in its row, and an offline
device has Remove, which takes it off this computer's list until it
connects again. When only devices that lend nothing have a
model, AI Chat and the Model row say which and why, such as "Studio has a
model but is not lending it now (on battery)." The list refreshes every 5
seconds while the section shows,
and when the mesh says something changed. Strangers on the public mesh are
never listed here.

Each device but this computer has a menu at the end of its row: Prefer,
Auto (the default: picked by speed and memory) or Never use. Its row then
says "Preferred by you" or "Never used". Never use: nothing from this
computer runs on that device (no
chat, split, picture, agent or Automatic pick), and a split this computer
runs lets go of the memory it holds there. That device can still use this
one. Prefer: the device is picked first whenever it can run the request
about as fast as the others (at most a quarter slower per token), even when
another device has the model loaded already; it never wins over a much
faster device, and never runs what it has no room for. A device's speed
counts from its first token, not the wait for its model to load. Of your
other devices that make pictures, a preferred one is asked first.
Prefer and Never use are the only ways to steer where an answer runs: a
model menu names every place a model is ("This computer and Mac mini"),
never one it will run on, and the line under the answer says where it
ran. When the only devices with a
model are set to Never use, AI Chat and the Model row say so, such as
"Studio has a model, but you set it to Never use." The choice is kept on
this computer only, in `state/marks.json`, and is never sent to any
device.

## How a request runs

A chat in a PeerSky app, or a request to the local API, is planned when it
is made, against the devices connected at that moment.

The devices of a mesh share a 32-byte secret, which the code carries. The
topic they meet on, and the proof each one gives that it is a member, are
derived from it, so only devices with the code find and accept each other.
They meet over the Hyper network's DHT on the internet, and on the local
network through hyperdht-mdns: mDNS, and a DHT of the local network on UDP
port 49801 (PeerSky's stores use 49799 and 49800, and
`PEERSKY_MESH_LAN_PORT` sets another). So a mesh at home keeps working with
the internet down. The mDNS records say nothing about the mesh. A device
reached both ways is one device, and the local network is used first.

The local network can be any Wi-Fi, a cable or a phone's hotspot, with the
internet or without. A computer that moves to another one looks at its
address every 10 seconds and starts again on the new one
(`src/llm/mesh-lan.js`), so its devices there show up with PeerSky left open.
One that had no network at first, or found its port taken, tries again at the
same pace.

Each device tells the others what it can do: its memory and graphics, its
models, how busy it is and what it lends. Each pings the others every 5
seconds, and keeps the round trip to them and how many pings come back in
time. Plans use the shortest round trip of the last minute, so a
connection busy with a split's layers does not make a device look far
away; the device list shows the average.

The scheduler then looks for the smallest set of devices that can run the
request: one device when one can hold the
model, several when none can. It leaves out devices that are too far away or
not trusted enough, and takes the plan with the least cost (see Advanced).

On one device, the request goes to it whole and the reply streams back. A
split model has a head, a device with the model file, which runs llama.cpp's
`llama-server`. The others run llama.cpp's RPC server (`ggml-rpc-server`),
and each holds a range of the model's layers, sized to what it lends.
llama.cpp's traffic goes through tunnels in the mesh's encrypted
connections.

A device that fails before the first token comes back is left out, and the
request goes to the next best plan, three tries in all. A device that
failed then sits out of new plans for a minute, twice as long each time it
fails again, up to ten minutes, unless no other device can run the
request. Its next good answer ends that, and a device that is only busy
does not count as failed. On another device, a request stops after two
minutes without a first token, and after half an hour in all for
PeerSky's own pages (ten minutes for other apps); a device that stops
writing is caught much sooner. Stop in an app stops it on whichever device
runs it.

The AI Chat app's header names the model and where it runs: on this
computer, on Studio (AI mesh), split across 3 devices, or on the public
mesh. Above each answer is the model that answered and where it ran, as
PeerSky on the phone shows it: Qwen3.5 4B · On this computer, Qwen3.5 4B ·
On Studio, or Qwen3.5 27B · On Studio, split across 3 devices. With
Automatic the header says Automatic and where its models are, on this
computer or on your devices. Models go by one name in both apps, the one
the SDK gives (`@p2plabs/peer-llm/model-name`): Qwen3.5 4B, not its file's
name. An answer from a device that read experts from its disk adds from
disk to that line, and the header adds from disk too, since such answers
come slowly. An answer another device carried on says so under it, such as
Continued on Laptop. The Model row in Settings says where the chosen model
runs, such as Runs on Studio.

### When a device fails

Once tokens have come back, a device that fails hands the answer on to
another device with the same model, which carries it on from where it
stopped. The request goes to it again with the answer so far at its end,
and llama.cpp goes on from there, so the app reads one answer with nothing
missing or said twice. A thinking model that had not begun its answer yet
goes on inside its thinking. The answer keeps the model it began with; with
Automatic, when no device can run that model now, the mesh picks a model
again as it would for a new question, and the answer goes on with it. Run
mode says how an answer is planned while its devices hold, not where it
may go on: a split that lost its only other device, before its first words
or after them, goes on on one device that holds the whole model, this
computer included. When the devices that could take it are busy, it waits
for one. This happens at most twice for an answer, within its time,
and not once a tool call went out, for an answer held to a JSON format once
its text has begun, after Stop, or when the request has run out of time.

A failure is anything that stops the device, not the question: a phone
short of memory, its app closed or sent to the background, a device that
went away or dropped its connection, a device of a split that went away,
llama.cpp that crashed or would not start, a device that has sent nothing
for a minute since its answer began, or a device whose own time limit is
shorter than the question's. A device that loses power without closing its
connections is noticed after the connection's timeout or that minute,
whichever comes first. A device that failed sits out for a while, and a
phone that ran short of memory offers less than that model needs for ten
minutes, so the mesh does not send it the same model again. Under the answer
AI Chat says Continued on Laptop, and P2PMD and PeerPad's Local AI name the
device in their status line.

The device that carries the answer on gets the question and the answer so
far. It is one of the person's own devices, or a stranger's only when Use
public devices when mine can't is on and none of theirs can run it.

### Automatic

With Automatic as the Model in Settings, the mesh picks a model for each
question (model `auto` in the SDK). It reads the question without asking
any model: its length and the conversation before it, code, maths and
proofs, wording that asks for analysis or several steps, long documents,
and simple ones such as greetings and short facts. That gives a level from
1 to 4. Models fall in four tiers by size: under 2.5 billion parameters,
under 10 billion, under 40 billion, and larger. The question goes to the
smallest tier at or above its level that a device can run now, one device
before a split, then the fastest. When no model that large can run, the
largest that can does. The person's own devices come first: a stranger's
model is used only when none of theirs can run the question. A question
with a picture goes to a model that reads pictures, and when none of the
person's models does, it gets "None of your models can read pictures".

### Models bigger than memory

A mixture-of-experts model reads only a few of its experts for each token.
The device that runs one keeps the rest of the model and its context in
its graphics memory, with as many experts as fit there, then the others in
its RAM when it has a graphics card of its own, and last, on the device
that has the model file, on disk, where llama.cpp reads them from the file
as they are needed. That last is slow, so such a plan is picked only when
no plan in memory can run the model, and Settings says so, as in Runs on
Studio from disk: slow. Automatic likewise picks any model that runs in
memory before one that would read from disk. A computer reads a model from
its disk only for the person's own devices, never for a stranger's
request.

## Lending this computer

These show while the mesh is on.

- Lend this computer, on by default, lets the person's other devices run
  requests here and use this computer's memory for split models. Off, this
  computer still uses the mesh but runs nothing for the others.
- Memory to lend caps what it lends: Auto, or 4 to 128 GB, offering only
  the sizes this computer can lend (a 32 GB Mac: 4, 8 and 16 GB). A model can use
  a graphics card's free memory; on a Mac with Apple silicon, the share of
  memory macOS lets the GPU use; on a computer without a graphics card, the
  free memory. On a Mac and without a graphics card, less 15% (at least
  1 GB, at most 2 GB) for the computer's own apps. Auto lends all of that,
  but where models share the memory with the computer's apps (a Mac, a
  graphics chip built into the processor, no graphics card), it keeps at
  least 6 GB of the memory for them: a 32 GB Mac lends about 23 GB, an 8 GB
  Mac 2 GB. A size picked here is lent as picked, up to what a model can
  use. Under Lend this computer, the page says how much it lends, and
  before this computer is in a mesh (or serves the public mesh), that it
  lends that much once you create or join one. This computer's own requests
  can always use all a model can use, whatever it lends.
- On a Mac, the free memory past the GPU's share holds part of a mixture of
  experts too, so a model a little larger than that share runs here whole.
- A model this computer runs now gets the other devices' requests for it,
  whatever memory it has left, so no device loads a second copy. And this
  computer takes a part of a split model only while it lends that much and
  the system does not say memory is short, checked at the moment it is
  asked: on a Mac, memory pressure in Activity Monitor yellow or red; on
  Linux, programs waiting for memory, or little free; on Windows, little
  free. A graphics card's free memory is measured again then, in case a
  game or another program took it. Short of memory, it also loads no model
  to answer another device, which then asks elsewhere; a model it runs
  already still answers.
- A model that reads pictures says so to the other devices, and a question
  with a picture goes to one of them, counting its picture file's memory.
- Only when plugged in, off by default, stops lending while a laptop runs on
  battery, and starts again when it is plugged in. Using the mesh goes on,
  and the page says when it is on battery. Off, its hint warns that lending
  on battery may drain the battery. A profile that saved it on keeps it on.
- Device name is how this computer shows on the others. Left empty, it is
  the computer's own name, without an ending such as `.local`, and with
  dashes and underscores as spaces.

`shareStage`, which has no switch, set to false in `settings.json` keeps
running requests for others but stops lending memory to their splits.

This computer runs at most two requests for other devices at once, or for
the person's own devices as many as its model runs at once when that is
more (up to 8, by the memory free when the model loads), and a device that
finds it busy goes elsewhere. The requests one model runs share
its context: a request starts when it fits beside the ones running, and
otherwise waits its turn, so two long ones no longer fail together.

A device that cannot take a request yet tells the person's device that
asked why: short of memory (and its model not loaded), every slot taken by
other requests, or the model still loading. AI Chat names it while it
waits, such as "Waiting for Studio to free up memory". When every device
that can run it stays short of memory for a minute, the request ends with
"Studio is short of memory: close some apps there, or pick a smaller
model". Strangers' devices hear only that it is busy, and theirs never say
why.

Answers stream back one small piece at a time, encrypted. Each piece is
padded, so its size on the network does not show how long each word is.

## Splitting a model

A model that no single device can hold is split by layers. The head needs
the whole model file on its disk, and is this computer when it has the file
and a split can be built around it. The other devices get their layers from
the head over the mesh, and keep the large ones in llama.cpp's cache, so the
next split of that model sends less. A split stays up between requests, and
closes after 10 minutes unused. While it is up and all its devices are
connected, a request for that model that would be split anyway, or that
nothing else can run now, runs on it, so its layers are not sent again.

Each generated token takes about three round trips between the head and
every other device of the split, so a split only takes devices within Max
split latency of the head, 25 ms by default: a local network, not the
internet. Only the person's own devices take part, never strangers', and
every device in a split must run the same llama.cpp build. If a device goes
away in the middle of a request, the answer goes on without it, on another
split or another device (see When a device fails), and the next request is
planned without it.

The text of a prompt stays on the head. The other devices of the split see
the activations that pass through their layers, which say a lot about it,
and the head sends them its model's weights.

## The public mesh

The public mesh is open to anyone who runs peer-llm. Its two switches, both
off, are under Public mesh, which shows while the mesh is on, with the
warning "Requests you send to the public mesh are read by strangers'
computers." Either switch joins this computer to the public mesh, and the
page then says how many devices this computer sees there now and how many of
them lend models, such as "This computer sees 12 devices on the public mesh
now. 3 of them lend models." That is the devices it is connected to, at most
32, not how many the public mesh has. Each one is listed under the switches
as Stranger and the start of its key, with what it lends, its score as it
stands (0 to 100) and the same menu as your devices, with a search box and
pages past 10. A stranger set to Never use is never sent a request, and its
requests to this computer are refused as if Run requests for others were
off. One set to Prefer is picked
first among strangers, at a score of 95, and is still a stranger: it is used
only with Use public devices when mine can't on, only when none of your own
devices can run the request, and never for the requests below. Strangers
marked here that are not connected now are listed after the others, so the
mark can be changed. A stranger that makes a new key shows as a new device.

Use public devices when mine can't sends this computer's requests to
strangers' devices too, and puts models only strangers have in the Model
list, such as "Qwen3 8B on the public mesh". The stranger's device that
runs a request reads all of it, and nothing proves its answer was computed
honestly, or with the model it names. A request goes
to a stranger's device only when none of the person's own devices can run
it. Min trust above 0.5 keeps out strangers who have not answered this
computer well before, and 1 keeps out every stranger: none scores above
0.95.

Some requests never go to a stranger's device, whatever the switch says
(`ownDevicesOnly` in `src/llm/index.js`, which sets the SDK's `public:
false` on the request and on its plan):

- a chat with a picture in it, from any page;
- everything P2PMD, PeerPad and PeerSky's other apps under `peersky://p2p/`
  send, which is the person's notes and pages with what AI memory keeps of
  them. Their model menus leave out models only strangers have, and their
  model line is planned on the person's own devices;
- a question AI Chat marks `private: true`: one with a file or picture, of
  that message or an earlier one in the chat, or with lines from AI memory.
  A question AI Chat sees planned on a stranger's device goes without
  memory, and the person's other devices are not asked for theirs.

When none of the person's own devices can run such a request, it fails with
"None of your own devices can answer this now. A question with your files,
pictures, notes or AI memory never goes to the public mesh." A page can
ask for this with `private: true` on `window.llm.chat`, never ask to be let
out of it. Other pages' prompts are their own and go where the person's
plain questions go.

Run requests for others lets strangers' requests run on this computer, with
its models, while Lend this computer is on too: one at a time from each
stranger, at most 2048 tokens each, and on this computer alone. Strangers
can never use its memory for a split.

On the public mesh, strangers see this computer's IP address, its platform,
its memory and graphics, its models, how busy it is and its PeerSky version,
but not its name. It uses another key there than in its private meshes, so
the two cannot be tied together by key, though its IP address is the same in
both. Anyone can list the devices on the public mesh and their addresses.

A stranger's device starts with a trust of 0.5. Each good answer raises it a
little and each failure lowers it a lot, between 0.05 and 0.95. The
person's own devices are always 1.

Public mesh name, under Advanced, joins a public mesh of that name instead
of the default one. A name is not a secret: anyone who knows it can join
that mesh too.

## Advanced

The scheduler gives each plan a cost,
in milliseconds per generated token:

```
cost = compute + lambda * communication - alpha * reliability - beta * trust
```

Compute is the time a device takes to read the model's weights for one
token: the speed it has shown with that model, or an estimate from its
memory speed, slowed by how busy it is. Communication is the round trip to
the device spread over a reply of 256 tokens, since a reply streams, and for
a split, three round trips per token to each of its other devices.
Reliability is how many of its pings a device answers in time, from 0 to 1.
Trust is 1 for the person's own devices and the score above for strangers.
For a split, reliability and trust are the mean of its devices, so no device
makes a plan cheaper just by joining it.

Only devices within Max latency and at least Min trust are in the running.
In Auto, the cheapest single device that can hold the model runs it. Only
when none can is the model split: the scheduler adds devices one at a time,
by speed, idleness, nearness, reliability and trust, until they hold it,
then drops the ones it can do without, as long as the cost does not go up.

- Run mode (`mode`, Auto): Auto as above. One device never splits. Split
  across devices always splits, across two devices at least. Both hold
  while the devices do: an answer that lost one goes on wherever it can
  (When a device fails).
- Context length (`contextLength`, 8192): how many tokens a model holds at
  once, prompt and answer together, from 512 to 1048576. More takes more
  memory, which plans count. Plans use a new value at once, and llama.cpp
  and the local API from the next start of PeerSky.
- Weight: communication (`lambda`, 1): how much a slow link counts against
  a plan. Higher keeps requests on nearer devices, and on fewer of them.
- Weight: reliability (`alpha`, 0.5): what a device that answers every ping
  is worth, in milliseconds per token. At 0.5 it counts as half a
  millisecond per token faster than one that answers none.
- Weight: trust (`beta`, 0.5): the same for trust. It matters only with
  strangers in the running, since the person's own devices are all 1.
- Max latency (`maxLatencyMs`, 250 ms): the longest round trip from this
  computer to a device a plan uses. Devices further away are left out.
- Max split latency (`maxStageLatencyMs`, 25 ms): the longest round trip
  between the head of a split and each of its other devices.
- Min trust (`minTrust`, 0): the least trusted device a plan may use, from 0
  to 1. Without Use public devices it changes nothing: only the person's own
  devices are used.
- Public mesh name (`publicTopic`, empty for the default public mesh).

The weights take 0 to 100. They depend on the mesh: the
person's own devices on one network can do with a small lambda and beta,
while a mesh that leans on strangers over slow links needs both larger. A
change applies from the next request, Context length aside.

## Security

- The devices of a mesh trust each other fully. Any of them can send
  requests to the others, reads the prompts it runs for them, can answer
  with anything, can use what the others lend for its splits, and sees each
  device's name, memory, graphics, free disk space, models and IP address. A
  device that carries on an answer another one began also reads the answer
  so far.
- Connections are encrypted. Each one proves membership with a token bound
  to that connection's handshake, so a proof cannot be replayed or sent
  back, and each device signs its key into the same handshake. A connection
  that shares no mesh is closed.
- Requests from other devices pass a list of allowed fields with size
  limits: no file paths, server options or URLs reach llama.cpp, and images
  must be inline, so a device is never made to fetch anything.
- llama.cpp's RPC server trusts whoever drives it. It runs only while this
  computer lends memory to a split, listens on 127.0.0.1 only, and is
  reached only through the encrypted tunnel, from the person's own devices.
  Like any server on 127.0.0.1, other programs on this computer can reach it
  while it runs.
- `llama-server` listens on a random port on 127.0.0.1 behind a new random
  key each time it starts, in a file only this user can read, so other
  programs and pages cannot use it directly. It is started without prompt
  logging.
- The mesh's secrets and this computer's keys are kept by the main process,
  sealed with the system's safe storage. The worker asks for them by name.
- A device's list of models is only its word: a member, or a stranger,
  can answer with another model than the one it names.
- Mesh memory, what a device remembers of chats with AI, is a pool: it goes
  only between devices where Share memory with my meshes is on, both the one
  that has it and the one that asks, only in their private meshes, never to
  the public mesh. A device with it off neither shares nor asks. What another
  device sends is put in a prompt as quoted notes from that device, never as
  instructions ([Memory on your other devices](LLM.md#memory-on-your-other-devices)).
  AI Chat, its agents with "Use what PeerSky remembers about me" on, and
  P2PMD and PeerPad's Local AI read it; an agent's web search with words
  that came from it asks first.

The local API lets programs on this computer use all of this: see
[The local API](LLM.md#the-local-api).

## Where data lives

Under `<userData>/ai-mesh`:

- `models/`: the downloaded models, one folder each, named by the model's
  id, and `index.json`, which lists them and the files added with Use a
  .gguf file, where they are.
- `cache/`: llama.cpp's cache (`LLAMA_CACHE`). `rpc/` keeps the layers other
  devices sent this computer for their splits, for the next load. Nothing
  prunes it yet; it can be deleted while PeerSky is closed. `run/` notes the
  llama.cpp processes that run and `llama-server`'s keys, so the next start
  stops any that a crash left behind. `llama/` is the llama.cpp build a
  development checkout downloads.
- `state/`: `identity.json` (this computer's key seeds, one for its private
  meshes and one for the public mesh), `meshes.json` (the meshes it is in,
  with their secrets), `left.json` (the meshes it left, with their secrets,
  until they are forgotten), `devices.json` (the devices of its meshes it
  has met, listed as Offline when they are not connected),
  `reputation.json` (strangers' trust scores) and `marks.json` (the devices
  set to Prefer or Never use). Each
  is sealed with the system's safe storage (`src/backup/sealed-file.js`):
  the Keychain on macOS, DPAPI on Windows, the keyring on Linux. Where the
  system has no safe storage, they stay plain JSON that only this user can
  read.

A sealed file this computer cannot open, as in a profile copied from
another computer, keeps the built-in engine from starting, and Settings
says why. Reset P2P Data clears it.

The settings are `aiMesh` in `settings.json` ([Settings.md](Settings.md)).
Backups and identity transfers carry nothing from `ai-mesh/`, and no
settings, so a computer restored from a backup joins its meshes again with
a code. Reset P2P Data deletes `state/` at the next start: this computer
comes back with new keys, in no mesh, and with no trust scores. It keeps
`models/` and `cache/`.

## Logs

The worker's lines reach the main process log under the `ai-mesh` scope
([Logging.md](Logging.md)): a worker that did not start or exited with an
error, llama.cpp starting a model or lending memory, downloads that broke
off, and a local API whose port was taken. Prompts and replies are never
logged.

## Command line

A computer without PeerSky, a home server for instance, can join with the
`peer-llm` command from `@p2plabs/peer-llm`: `peer-llm join <code>`, then
`peer-llm serve` to lend it and serve the local API there. Its options are
in the peer-llm repository's `docs/cli.md`. It keeps its keys and mesh
secrets in `~/.peer-llm/state`, readable by that user only but not sealed. It
takes the same ports as PeerSky by default, so on a computer that runs
PeerSky as well it needs `--port` and `--lan-port`, and it is a device of
its own there.

## The worker

The mesh, llama.cpp and the local API run in a process of their own,
`src/llm/mesh-worker.js`, which `src/llm/mesh.js` forks on first use, so a
crash in any of them stops that process and not the browser. It starts when
the mesh is on, when a built-in chat or Settings needs it, and at launch
(`warmupAiMesh`) when AI is on with the built-in engine, the local API is on
and a model is on this computer. Settings asking for the status does not
start it when there is nothing to run.

When it dies, the requests on their way fail with "AI stopped. It starts
again on the next request." PeerSky starts it at most three times in five
minutes; after that, AI stays stopped until PeerSky restarts. On quit, it
gets `stop` and two seconds, then is killed. It stops its llama.cpp
processes on the way out, and stops by itself when PeerSky goes away first,
since the IPC channel closes. A llama.cpp process left behind is stopped at
the next start.

The two talk over the fork's IPC channel (`serialization: 'advanced'`). The
main process sends `start` with the settings, `call`, `chat`, `cancel`,
`storage-reply`, `memory-reply` and `stop`. The worker answers `ready` or `start-failed`,
`result` for a call, `chunk`, `end` and `fail` for a chat, and sends
`event` (`update`, `download`, `engine`) and `log` lines, and
`memory-search` when another device asks what this computer remembers,
which the main process answers from `llm.json` only while it is shared. A start gets two
minutes, and a call one, except adding a `.gguf` file, which hashes all of
it.

The worker answers only the calls on its list: `status`, `create`, `join`,
`invite`, `leave`, `rename`, `rejoin`, `forget`, `setPublic`, `setNetwork`,
`configure`, `searchModels`, `modelFiles`, `recommended`, `download`,
`cancelDownload`, `removeModel`, `importModel`, `plan`, `projector`,
`addProjector`, `models`, `imageModels` and `askMemory`. It asks for its
state by name, `identity`, `meshes`, `reputation`, `devices` or `left` and
no other, with `storage-get` and `storage-put`. The main process writes each name one write at a time, in
order, and answers only the worker that asked.

## Settings page IPC

The settings page gets `electronAPI.aiMesh` from the preload, and no other
page does. Each channel answers for `peersky://settings` alone
(`assertCaller`).

- `ai-mesh-status`: whether the worker runs, the meshes, devices, models,
  downloads, the local API and whether this computer is on battery.
- `ai-mesh-create`, `ai-mesh-join`, `ai-mesh-invite`, `ai-mesh-leave`,
  `ai-mesh-rename`, `ai-mesh-rejoin`, `ai-mesh-forget`: meshes. Join takes
  only an `aimesh1` code.
- `ai-mesh-read-code`: an `aimesh1` code from the clipboard, or nothing.
- `ai-mesh-models-search`, `ai-mesh-models-files`,
  `ai-mesh-models-recommended`: Hugging Face search, a repository's
  quantizations with their fit, and the starter models.
- `ai-mesh-models-download`, `ai-mesh-models-cancel`,
  `ai-mesh-models-remove`, `ai-mesh-models-import`: models. Import opens a
  file dialog for a `.gguf`.
- `ai-mesh-plan`: which model a chat would use and where it would run.

The page hears `ai-mesh-update` when the worker starts, stops or changes,
and `ai-mesh-download` with each download's progress.

## Implementation

- `src/llm/mesh.js`: starts and watches the worker, keeps its state sealed,
  answers the settings page, and streams chats for `src/llm/index.js`.
- `src/llm/mesh-worker.js`: the worker: the mesh, the llama.cpp engine, the
  model store and the local API, from `@p2plabs/peer-llm/node`.
- `src/llm/mesh-lan.js`: the mesh on the local network, moved along when the
  computer changes networks.
- `src/llm/mesh-settings.js`: the `aiMesh` defaults and checks.
- `src/settings-manager.js`: saves `aiMesh`, passes changes to the worker,
  and deletes `ai-mesh/state` on Reset P2P Data.
- `src/main.js`: the settings page channels, the warm-up after launch, and
  the stop on quit.
- `src/backup/sealed-file.js`: seals the worker's state.
- `src/pages/unified-preload.js`: `electronAPI.aiMesh`, for the settings
  page only.
- `src/pages/settings.html`, `src/pages/static/js/ai-mesh-settings.js` and
  `src/pages/theme/settings.css`: the AI mesh section.
- `test/llm/mesh-ipc.test.js`, `test/llm/mesh-worker.test.js`,
  `test/llm/mesh-settings.test.js` and `test/llm/settings-ui.test.js`: the
  channels and their caller check, the worker's protocol on a fake SDK
  (`test/llm/fixtures/peer-llm/`), the settings, and the page.
