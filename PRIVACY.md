# PeerSky Privacy Policy

Last updated: November 30, 2026

PeerSky is a web and peer-to-peer browser for macOS, Windows and Linux. There
are no accounts, no analytics and no servers of ours, so there is nowhere for us
to collect anything even if we wanted to. Nobody at P2P Labs can see what you
browse, who you talk to, or that you use PeerSky at all.

This policy explains what PeerSky handles, where it goes, and the parts that are
not perfect.

## Contents

- [What We Do See](#what-we-do-see)
- [Data Stored on Your Computer](#data-stored-on-your-computer)
- [Updates](#updates)
- [Websites and Searches](#websites-and-searches)
- [Peer-to-Peer Networks](#peer-to-peer-networks)
- [PeerChat](#peerchat)
- [Backups and Moving to Another Device](#backups-and-moving-to-another-device)
- [AI](#ai)
- [Preinstalled Extensions](#preinstalled-extensions)
- [Reports](#reports)
- [Deleting Your Data](#deleting-your-data)
- [Children](#children)
- [Changes](#changes)
- [Contact](#contact)

## What We Do See

GitHub shows us how many times each release was downloaded, updates included.
It does not tell us who downloaded it.

## Data Stored on Your Computer

PeerSky stores settings, open tabs, history, bookmarks, extension data, PeerChat
chats and keys, the AI models you download, your chats with AI (AI memory), the
AI mesh's keys and the meshes you are in, and peer-to-peer data on your
computer. None of it is sent to us.

Your chats with AI, both what AI remembers and AI Chat's chats with their
drafts, pictures and audio, are locked with your system's keychain (the
Keychain on macOS, the user's protected storage on Windows, the keyring on
Linux), so a copy of those files taken off your disk shows nothing. On Linux
with no keyring running they are kept as files only your user account can
read.

PeerSky also keeps a log file on your computer to help find problems. It can
include addresses you opened over IPFS, Hyper, ENS and BitTorrent, and the AI
models PeerSky ran, but not what you asked them or what they answered. It stays
on your computer unless you send it to someone yourself.

Settings has two buttons for clearing data. Clear Cache, under Search, removes
the browser cache, cookies and site storage. Reset P2P Data, under P2P data,
removes PeerChat rooms, P2P app data, the ENS cache, torrent state, AI memory
and AI Chat's chats, the AI mesh's keys and the meshes your computer is in, and
the IPFS and public Hyper data on your computer, and with them the key PeerChat
and Hyper use on the network, so other people see a new device. It can also
reset your IPFS peer identity. It keeps your private drives, the AI models you
downloaded, and the files torrents saved in your Downloads folder.
History is kept by the PeerSky History extension, and Delete All on its page
removes it.

## Updates

PeerSky checks for a new version 10 seconds after it starts and once a day
after that. On macOS it asks update.electronjs.org, a free service run by the
Electron project. On Windows and with the Linux AppImage it asks GitHub. Each
check sends PeerSky's version and your system and processor type, and, like
any request, your IP address. Updates download from GitHub. The Linux deb, rpm,
pacman and apk packages never check.

You can turn off Automatic updates in Settings, General, and still check by hand
with Check for Updates.

## Websites and Searches

Websites you visit can receive standard network information, including your IP
address, and may collect data under their own privacy policies. Searches typed
into the address bar go to the engine chosen in Settings, DuckDuckGo unless you
change it, and that engine's policy applies rather than this one. Suggestions in
the address bar come from your own history, on your computer.

## Peer-to-Peer Networks

When PeerSky starts, it joins the IPFS, Hyper and BitTorrent networks in the
background, so addresses open quickly. From then on, the public nodes that help computers find each other can
see your IP address, even before you open anything peer-to-peer, and so can the
peers you connect to. There is no onion routing to hide it. A VPN or proxy
extension covers websites only; peer-to-peer connections go around it. A VPN
for your whole computer covers them.

**Hyper.** Opening a `hyper://` address or using PeerChat connects your computer
directly to other computers, and those peers see your IP address the same way a
website does. Finding peers happens over a distributed hash table, starting from
public bootstrap nodes, and over your local network. The nodes that help see a
hashed topic, never a drive or room key and never the content.

**IPFS.** PeerSky finds IPFS peers through the public IPFS bootstrap nodes, a
distributed hash table, your local network, and delegated-ipfs.dev, a public
routing service. When it cannot find a peer that has what you asked for, it
asks the public gateways trustless-gateway.link and 4everland.io. These services
see the addresses you open. PeerSky tells other IPFS nodes that it is PeerSky
and which version, asks your router to open a port for it, and gets a
certificate for its address from libp2p.direct and Let's Encrypt so that other
browsers can reach it. What you upload to IPFS is announced to the network, and
other people can fetch it from your computer.

**BitTorrent.** When you open a torrent, PeerSky finds peers through the
trackers in it, a built-in list of public trackers, and BitTorrent's
distributed hash table. The trackers and the other people downloading it see
your IP address and what you are downloading. While it downloads, the pieces
you have are shared with others. When it finishes it stops, unless you choose
Start Seeding.

**ENS and web3.** PeerSky looks up `.eth` names through ethereum.publicnode.com,
a public Ethereum server. `web3://` addresses go to the same server, with
cloudflare-eth.com as a backup, or to public servers of another chain when the
address names one. These servers see the name or address you open and your IP
address.

## PeerChat

PeerChat rooms and direct messages are encrypted with keys only the people in
them hold. In those made since PeerChat began rotating keys (PeerSky Mobile
0.1.2, and the desktop release that ships with it), the key changes every hour
and each file has a key of its own, so somebody who gets hold of a room's key
later cannot read what was said before. Those made earlier keep one key for
good, so anybody who has it can read that room, past messages included. Either
way, somebody removed from a room still holds its key. Every message is signed
by its sender, and a message can reach you through another computer in the
room, still encrypted and checked against that signature. What is encrypted is
the content, not the fact that two computers are talking.

Your PeerChat name, bio and photo are seen by everyone in the rooms you join. A
new PeerChat profile starts in P2P Republic, a public room anyone can join, so
people you do not know will see them there, along with your IP address while you
are both online. You can leave it from the chat list at any time.

When you send a link, your computer opens the page once to make a preview, so
that website sees your IP address as it would on a visit. The people you send
it to get the preview inside the message, and their computers do not open the
page. You can turn off Link previews in PeerChat's settings.

## Backups and Moving to Another Device

A backup holds your tabs, bookmarks, PeerChat rooms, Hyper drives, and the keys
that make them yours. Your chats with AI are not in it, and do not move to
another device. It is always encrypted with a passphrase you choose, and
goes wherever you save it. Anyone who has both the file and the passphrase can
open it, so keep the passphrase to yourself. Nobody, including us, can recover
a forgotten one.

Moving your identity to another device goes over a temporary Hyper drive that
is deleted after 15 minutes at the most. It is encrypted so that only the
receiving device can open it.

Your private Hyperdrive uploads also go to your own devices that hold your
identity's key, such as your phone: they find each other directly, list each
other's private files, and this computer keeps a copy of your phone's. They
stay encrypted, and nobody else can open them.

## AI

AI is on from the start. PeerSky's built-in engine runs the model on your
computer, and while the AI mesh is off, what you ask and what it answers stay
on your computer. Finding and downloading a model in Settings, AI / LLMs goes
to Hugging Face, which sees what you search for, look at and download, and
your IP address, also with a VPN or proxy extension on, since these requests
come from PeerSky's AI engine and not from a tab. Settings also asks Hugging
Face once, for each model you downloaded from it, whether that model has a
file to read pictures.

The AI mesh is on unless you turn it off, and it connects to no other device
until you make or join a mesh. With it on, your prompts can run on
your other devices in the mesh instead of this computer, and their prompts can
run on yours: the device that runs a prompt reads it. If that device stops
partway through an answer, the prompt and the answer so far go to another
device with the same model, which finishes it. When a model is split across
your devices, each of them also sees what the model makes of your prompt along
the way. The devices in a mesh see each other's names, memory and graphics,
free disk space and how fast the disk reads, AI models and IP addresses. Anyone who has your mesh's code
can join it, and then their device can be given your prompts too, so share the
code only with your own devices. Your devices find each other over the Hyper
network and your local network, as described under Peer-to-Peer Networks. The
nodes that help them meet see your IP address and a hashed topic, never the
code. When two of your devices cannot reach each other directly, as on some
mobile networks, they connect through a computer of yours in the same mesh
that reaches both, and this computer does that for your devices too. It
passes along what they send still encrypted and cannot read it, though it can
tell when they talk and how much. Phones and strangers' devices never do
this, and a model split across devices never runs this way.

The public mesh is off too. With Use public devices when mine can't on, your
prompts can run on strangers' computers, which read them, and nothing proves
their answers are honest. A stranger's computer is used only when none of your
own devices can run the prompt. A question that carries your files, pictures,
notes or AI memory never goes to a stranger's computer: with a file or picture
attached in AI Chat, with something AI memory kept, or asked in P2PMD or
PeerPad, it runs on your own devices or not at all, and so does the rest of
that chat in AI Chat, and PeerSky says so. With
Run requests for others on, strangers'
prompts run on your computer. You can set any device, yours or a stranger's,
to Prefer or Never use; that choice stays on your computer and is never
sent. On the public mesh, strangers see your IP
address, the kind of computer you have, its memory and graphics, the AI models
on it and your version of PeerSky, but not its name or anything about its
disk. A stranger's prompt never makes your computer read a model from its
disk.

The local API lets other programs on your computer, such as a code editor, use
PeerSky's AI, and what they ask goes where your prompts go. It answers only
programs on your computer, and websites cannot use it. It asks for no key, so
any program on your computer can use it, other accounts on a shared computer
included. You can turn it off in Settings, AI / LLMs.

Web search in AI Chat is on until you turn it off with the globe button. Your
model first decides whether a question needs the web. Greetings and chats that
need none stay on your computer. When one does, PeerSky sends DuckDuckGo the
question and a few search words your model writes, and DuckDuckGo sees them
and your IP address. PeerSky then opens the pages it finds from your computer,
as a visit would, without your cookies, so those sites see your IP address
too. A VPN or proxy extension covers the search and those pages the way it
covers your tabs, so they see the VPN's address instead. Turn one on if you
don't want DuckDuckGo and those sites to see your IP address. The rest of the
chat and the answer stay with your model. With no model to answer, nothing is
sent.

With the globe off, a question that clearly needs the web, such as news,
weather or prices, one about a place (where it is, the way there, what to do
there), or one where you ask to search, turns web search on and is searched
as above. AI Chat says so above the answer, and the globe stays on
until you turn it off. Small talk, writing, translation, math and code never
leave your computer.

A link in your question, up to three, is opened from your computer the same
way, without your cookies, and the answer comes from that page; nothing goes
to DuckDuckGo for it. Only public web pages are opened, never this computer
or your local network. A GitHub issue or pull request is read through
GitHub's public API, with no account. When the answer runs on another of your
devices, only the page's text goes along with your question.

While web search is on, each source shows its site's icon, which PeerSky gets
from DuckDuckGo's icon service. It asks only for sites DuckDuckGo already gave
as results. A question about a place, such as "where is the Eiffel Tower?",
gets a small map from OpenStreetMap: PeerSky sends the place's name to
OpenStreetMap's Nominatim to find it, and fetches map pictures of the area
around it, so OpenStreetMap sees the place, the area and your IP address, or
the VPN's address when a VPN or proxy extension is on. These go without your
cookies and name PeerSky as the app asking. Clicking the map opens DuckDuckGo
Maps in a new tab. The map's pictures are kept with the chat on this computer,
so opening the chat again asks OpenStreetMap for nothing.

If you choose Another server, what you ask goes to that server: to Ollama on
your computer, or to a cloud service such as OpenRouter under its own policy.
An API key you enter is stored on your computer, encrypted with your system's
keychain when one is available.

Once AI is on, PeerSky's own apps can use it. Pages on `hyper://`, `ipfs://`,
`ipns://` and `hs://`, local files, apps you added, and pages on localhost and
agregore.mauve.moe have to ask you first, and you can change your answer in the
site panel by the address bar.

AI memory is on from the start: PeerSky's AI apps keep your chats with AI on
your computer, so you can come back to them. Turned off in Settings, AI /
LLMs, it keeps no more, and Reset P2P Data deletes what it kept. Incognito
windows keep none and see none of it.

Share memory with my meshes is off until you turn it on, under AI memory.
It works both ways. With it on and the AI mesh on, the devices in your
meshes that have it on too can ask this computer what it remembers about a
question, and get the few past prompts and answers that bear on it, and AI
Chat here sends your question to them, so they can look, and uses what they
send for the answer, saying which device it came from. Settings says which
meshes and devices. Anyone you give one of those meshes' codes can join and
ask too, and a stranger on the public mesh never can. Turned off, this
computer shares nothing and asks no one, at once. What the other devices
send is not kept; your question and the answer are kept as any chat is. An
incognito window asks none of them.

AI Chat makes pictures, writes down what you say and reads answers out loud on
your computer, with models on your computer. With the AI mesh on, a picture
this computer cannot make can be made on another of your own devices in the
mesh, which reads what you asked for, never on a stranger's. Your voice is
turned into text on your computer, and that text then goes where your prompts
go. The microphone is used only while you use voice in AI Chat, after you
allow it. The picture and voice models download only when you choose them in
Settings, AI / LLMs: from Hugging Face, which sees which model you download
and your IP address. These downloads go the way your tabs go, without cookies,
so a VPN or proxy extension covers them. The pictures and audio AI Chat makes
stay with the chat in AI Chat's own storage on this computer, never in AI
memory or on your other devices; AI memory keeps only a line saying what was
made. A chat started with the ghost button keeps none.

## Preinstalled Extensions

PeerSky comes with five extensions. They are run by other people, and some of
them talk to their own services:

- **Linguist**, the translator, sends its developer a note when it is installed
  or updated, when its popup opens, when its settings change, and when a
  translation fails, with a random ID it makes for itself, your browser's
  language and its user agent. When you translate a page, its text goes to
  Google, unless you pick the offline translator under Translation module in
  Linguist's settings. Text you have it read aloud goes to Google too.
- **Wayback Machine** asks archive.org whether it has a saved copy when a
  website answers with an error page, such as Page not found, which sends
  archive.org that page's address. You can turn this off in the extension's
  settings.
- **uBlock Origin** and **Consent Autodeny** download their filter lists and
  rules. Consent Autodeny sends a page's address to the Consent-O-Matic team at
  Aarhus University only if you report that page from it.
- **PeerSky History** keeps your history on your computer and sends nothing.

You can turn any of them off in Settings, Extensions. Extensions you add
yourself work under their own privacy policies.

## Reports

Reporting someone in PeerChat opens an email to us, which you can read before
you send it. It holds their name and peer ID, the room's name and a hash of its
key (never the key itself), and the time. We use it only to act on the report,
and we read every one. Nothing is sent unless you send that email. The email
does not let us into your chats, and we cannot delete anything. We can remove
someone only from P2P Republic, the public room we run. In any other group, only
whoever made it can.

If you sent us a report, ask at contact@p2plabs.xyz and we delete it, unless
the law requires us to keep it.

## Deleting Your Data

There is no account on a server to delete. Reset P2P Data and Clear Cache in
Settings remove what is described above, and uninstalling
PeerSky and deleting its data folder removes the rest. Messages you already
sent stay on the computers of the people you sent them to, and we have no way
to reach them.

## Children

PeerSky provides unrestricted browser access and is not directed to children,
and we collect nothing from anyone.

The peer-to-peer web has no moderator. In PeerChat groups, pictures are screened
on the computer before they are sent, text is filtered for abuse and slurs, and
adult domains are blocked in links. Each group's creator chooses which of these
checks it keeps, and P2P Republic, the room everyone joins first, keeps every
one of them on. In every chat, pictures that look explicit, violent or graphic
arrive hidden behind a warning. These checks run on the computer, and nothing
about them is sent to us. None of that replaces judgement about who you share a
room key with.

We do not tolerate child sexual abuse or exploitation in any form. Report it
from inside PeerChat or to contact@p2plabs.xyz, and we report what we learn to
the authorities, including the National Center for Missing and Exploited
Children. Our rules are in the [Terms of Use](TERMS.md).

## Changes

This policy may be updated as PeerSky changes. The latest version is published
in this repository.

## Contact

For privacy questions or content-removal requests, email contact@p2plabs.xyz.
Copyright notices go to the same address; what to include is in the
[Terms of Use](TERMS.md#copyright).
