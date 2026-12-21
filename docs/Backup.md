# Backup and Restore

Peersky creates passphrase-encrypted local backups and device-sealed identity
transfers. Both flows are on Link Device (`peersky://backup`, Settings > Link
Device).

## Contents

- [The Link Device page](#the-link-device-page)
- [Local backups](#local-backups)
- [Consistent archives](#consistent-archives)
- [Restore safety](#restore-safety)
- [Restoring from the network](#restoring-from-the-network)
- [Identity transfer](#identity-transfer)
- [Receiving from a phone](#receiving-from-a-phone)
- [PeerChat on several devices](#peerchat-on-several-devices)
- [P2PMD notes on several devices](#p2pmd-notes-on-several-devices)
- [P2P publishing](#p2p-publishing)
- [Implementation](#implementation)

## The Link Device page

It is laid out as Link Device on the phone, so the two read the same:

- **My devices**: this computer, then the person's other devices it has met
  (`backup-linked-devices`, the same list the Hyperdrive app uses), each with
  Online now or when it was last seen. A device opens to Remove from list, and
  the phone this computer sent its identity to also offers Move to a new
  phone. A phone that has the identity but has not connected yet shows too.
- **Sync with another device** opens a dialog with two tabs. *Receive here*
  shows this computer's pairing code as a QR code, with Copy code instead and
  how long it works, then takes the link the other device shows: pasted into
  the field, with Paste link, or scanned with the camera. *Send from here*
  takes the other device's code the same ways, says whether it is a phone or
  a computer, and sends, or saves the transfer as a file. Sending shows the
  link as a QR code, Copy link, the six characters both screens show, how long
  the link works, and Stop sending, which stops serving it at once
  (`backup-identity-stop`). Copy code instead marks the first step done, as
  scanning does, and it stays done while that code works (an hour), the
  dialog closed and opened again; clicking it shows the code again. A code or link given in the wrong tab asks first ("Looks like
  you want to send from this device") and switches only on Switch. One that
  is neither, `hyper://abcd` say, is turned down at its field with "This link
  is not valid." (or "This code is not valid."), as it is typed and on Enter,
  before anything is fetched or sent.
- **Backup**: Save a backup file (passphrase twice, private files in or out)
  and Restore from a backup file (the passphrase is asked only when the file
  has one).

Pages may not read the clipboard, so Paste asks the main process
(`backup-read-code`), which hands over a `peersky-identity:` code or a
`hyper://` link and nothing else. What a code or link is comes from the main
process too (`backup-check-code`, `src/backup/link-device-code.js`): a pairing
code is one `decodePairingString` reads, a link is `hyper://` and a drive key
`decodeDriveId` reads (52 characters of z-base-32 or 64 of hex), and the fetch
refuses any other `hyper://` link as well. Onboarding's restore screen is *Receive here*
with a backup file below it.

## Local backups

A local backup contains:

```
manifest.json
backup-payload.bin
```

`backup-payload.bin` is an AES-256-GCM encrypted zip. Its key is derived from
the user passphrase with scrypt. The encrypted inner zip can contain:

```
lastOpened.json
tabs.json
bookmarks.json
ensCache.json
ipfsCache.json
hyperCache.json
hyper/
privateHyperdrives.json
hyper-private/
private-drive-key.json
peersky-chat-rooms.json
peersky-ports.json
peersky-identity.json
```

`privateHyperdrives.json`, `hyper-private/`, and `private-drive-key.json`
are included only when private uploads are included (`includePrivate`). The
private corestore is encrypted with the per-profile key carried in
`private-drive-key.json`, so the extracted archive can only be read back
with that key file.

The `hyper/` corestore contains secret keys for writable Hypercores, so every
local backup is encrypted. The `ipfs/` repository is not backed up. It contains
the libp2p private key and a refetchable blockstore; excluding it avoids copying
private key material and large cache data.

The passphrase is not stored by Peersky and cannot be recovered. A passphrase
must contain at least 12 characters.

## Consistent archives

Hyper and IPFS services are suspended during creation. Each file is hashed
while its bytes are streamed into the inner archive. The manifest therefore
describes the bytes that were actually archived rather than an earlier read of
the live file.

Lock and transient database files named `LOCK`, `repo.lock`, `*.lock`, `LOG`,
and `LOG.old` are excluded.

## Restore safety

Peersky extracts and verifies the complete payload before changing live data.
Every target is then copied to a staging directory on the same filesystem. The
live targets are renamed into a rollback directory and staged targets are
renamed into place. If a swap fails, already swapped targets are rolled back.
Old data is removed only after every target has been swapped successfully.

A restart is required after a successful restore so Hyper and IPFS reopen from
a clean process.

## Restoring from the network

*Receive here* takes a `hyper://` link and works in two steps.
The download is read first: a backup waits for the person to say restore, and
an identity transfer is checked, decrypted and verified into
`.peersky-incoming-*` inside the profile folder, then its six character code
is shown. Nothing in the profile changes until the person confirms. Cancelling,
or leaving the page, drops what was fetched, and anything a crash leaves behind
is cleared at the next start.

A transfer fetched this way must have been made for a pairing code this
desktop showed in the last hour (`src/backup/pairing-sessions.js`). A code
answers one transfer; once it is used, the page shows a fresh one.

The download says how much has come. The device sending it can go quiet part
way, as a phone does when its screen locks or PeerSky goes to the background,
and the connection it had is gone when it comes back. After 15 seconds without
a byte the page says it is waiting for the other device and looks for it again
(the drive's peer lookup runs again), so the download carries on within
seconds of the phone coming back, instead of after hyperswarm's next refresh
about ten minutes later. After two minutes it stops with a message saying to
open PeerSky on the other device and paste the link again. A device that was
found but never answers is watched the same way, and a link nobody shares any
more says so in plain words (`src/backup/hyper-backup.js`). A few bytes now and
then do not count as sending: less than 64 KB in two minutes stops it too.

A link pasted here can lead anywhere, and the download is written to disk
before anything reads it. So it takes no more than the size it said it would
send, and is refused at once when that would leave less than 512 MB free. One
that says no size, and an `ipfs://` address, stop before they leave less than
512 MB free. Whatever came of a download that stopped is deleted
(`src/backup/download-limit.js`).

## Identity transfer

Identity transfer is intended for moving the identity to a specific receiving
device:

1. The receiver displays a `peersky-identity:` device pairing code containing its
   encryption public key, nonce, and device type.
2. Desktop scans or pastes that complete code. The sender cannot choose the
   receiver type in the UI.
3. Desktop creates an identity payload and encrypts a random content key to the
   receiver with a Sodium sealed box. The payload uses AES-256-GCM.
4. Desktop signs the transfer metadata and publishes the sealed zip to a
   temporary Hyperdrive.
5. Both devices show the first six uppercase hexadecimal characters of:

   `sha256(sourceSigningPublicKey || targetEncryptionPublicKey || nonce)`

6. The user compares this code before confirming the restore.

The transfer signature is self-signed because its public key travels in the
same transfer. The matching verification code is the authentication step that
binds the displayed desktop key to the receiver session.

A phone takes up to 2 GB in one transfer (`MAX_BACKUP_SIZE_BYTES` in PeerSky
Mobile). A desktop sets no limit of its own. Available memory, storage, and the
underlying ZIP format still determine the largest transfer it can process.

A phone gets only what it keeps: `tabs.json`, `bookmarks.json`,
`peersky-identity.json`, and, with private uploads included,
`private-drive-key.json`. The phone merges the tabs and bookmarks into its
own. It does not get `hyper/`, this desktop's own corestore, which nothing on
the phone opens and which can run to gigabytes. It does not get the private
drives either, and the key file lists none: the phone opens them from this
desktop through private sync, with the key. Packed, they ran past the 2 GB a
phone takes. The key goes to a phone even when there are no private drives
yet, because the phone encrypts its own private uploads with it, and that is
what lets this desktop open them.
A phone whose code says it takes PeerChat also gets `peerchat-incoming.json`
(see [PeerChat on several devices](#peerchat-on-several-devices)), and one
whose code says `notes=1` gets `p2pmd-incoming.json` (see
[P2PMD notes on several devices](#p2pmd-notes-on-several-devices)).

## Receiving from a phone

PeerSky Mobile can send to this desktop. The phone scans the pairing code on
Link Device and puts a transfer up for it, in the same format
as an identity transfer: sealed to this desktop, signed by the phone, and
encrypted with AES-256-GCM. The decrypted payload says `"source": "mobile"`
and holds only:

```
phone-tabs.json
phone-bookmarks.json
phone-private-drives.json
phone-peerchat.json
phone-p2pmd.json
```

Paste or scan the phone's link under *Receive here*. After the code
is confirmed (`src/backup/phone-sync.js`):

- the phone's bookmarks and favourites are added after this desktop's own,
  and one already here is left as it is,
- the phone's tabs open asleep, in a collapsed group called Phone, in the
  window the page is in. A page already open in any window is left out: it is
  often one this desktop sent to the phone, coming back,
- the phone's private drive is added to the private drives as
  `Private files from your phone`, read-only here,
- a desktop whose private key nothing uses yet (no private drive of its own,
  no device met under it, no phone sent this identity) takes the key the
  phone's devices share
  (`sharedKey`: the one a desktop sent the phone, or on a phone no desktop has
  linked, the phone's own; from a phone before 1.0 its drive's key) and the
  phone's profile id, and starts the private sync again under it, so it meets
  the person's other devices, lists them under My devices and opens their
  private drives. The phone, which looks for its devices under that key, is
  then linked too, and this desktop records it as the phone that holds this
  identity, the same as after a send from here. Before 1.0 it made a key of
  its own here and stayed alone; sending from the phone again puts that right,
- PeerChat takes the phone's name, bio and picture, with this desktop's
  label after the name, and joins the phone's rooms,
- P2PMD adds the phone's recent notes to its own, and takes the phone's name
  only if it has none.

Nothing else is replaced and nothing restarts. The page then says what was added,
or that everything the phone sent was already here, and that the phone is linked,
or, when this desktop kept a key of its own that something here uses, that it is
not. Each entry is read into
memory with a size cap and checked against the manifest, since anyone who can
see this desktop's code could send it something.

The phone sends its private drive with the drive's own key. This desktop keeps
that key in the `entries` of `private-drive-key.json`, beside its own key
(`getPrivateDriveKeyFor` in `src/backup/private-drive-key.js`), and opens the
drive with it. So it does not matter which key the phone made the drive with:
one from before the phone was linked opens here, and so does the drive of a
phone that was linked to another desktop. Backups and transfers carry the
per-drive keys in the same entries, so a desktop or phone this profile goes to
next opens the drive too. A drive's key never changes, so the first one kept
for a drive stays. A drive this desktop made is left alone whatever a phone
lists: it is never renamed, made read-only, or given another key.

The phone's drive lives on the phone, so a file in it is not on this desktop
until it is first read, unless both run a version with the private sync, which
copies the phone's files here as they arrive (Private files from your other
devices in [P2P.md](P2P.md)). When a private drive this desktop cannot write does
not have a file, its peers are asked for the latest before the answer is
File not found, for up to 15 seconds, as for a public drive, and at most once
every 30 seconds per drive (`src/protocols/private-hyperdrive.js`).

A desktop still in its first-run screen takes the phone's link there too,
under "Restore a backup, or bring tabs from your phone", which also shows this
desktop's pairing code. Once the codes match, onboarding closes and the first
window opens with the phone's tabs asleep beside Home.

Identity transfer creates an independent copy of the identity, and there is no
cryptographic revocation: removing a phone could not take back keys already
copied to it. What this desktop does keep is a guard against the accidental
second phone (`src/backup/mobile-pairing.js`): an identity goes to one phone
at a time, the one this desktop sent it to or the one whose send linked it,
and Move to a new phone, on the phone in My devices, releases it.

## PeerChat on several devices

A person's PeerChat goes with their identity. Each device stays its own member
of a room, and everyone sees which device a message came from by a label after
the name: the device the name was made on shows the name alone, the phone
shows `ada@mobile`, and desktops `ada@desktop1`, `ada@desktop2`. When the name
was made on the phone, the first desktop is `ada@desktop`. There is one phone,
and moving to a new phone is Move to a new phone on the desktop the old one
was linked to. The label is
fixed: it cannot be edited and does not change with the name.

A device takes PeerChat only when its pairing code says `chat=1`. An older app
refuses files it does not know, so it is sent none. A desktop says so only when
its PeerChat has the transfer functions: installs move the PeerChat submodule to
its newest commit, and `hyper-handler.js` reads those functions through the
module namespace, so a PeerChat without them loads and transfers go without it. A transfer to a newer one
carries `peerchat-incoming.json` (a phone sends `phone-peerchat.json`) with
the profile, every room with its key, the label the other device takes, and a
link: a random secret the person's devices share. Room keys travel in the
clear inside the sealed transfer, because the copy in the chat file is locked
to the sending desktop's keychain.

A name, bio or picture changed on one device reaches the others the next time
they share a room. Each profile a device sends carries a proof made with the
link and that device's network key, and a device takes a newer profile only
with a proof it can check on that same connection, so nobody else can rename a
person's devices or pass a proof on as theirs. Devices that have proved this to
each other also send each other the rooms they are in, with their keys: a room
joined on one device appears on the others that are online, or the next time
they connect. A room left on a device stays left there, and a direct
conversation goes along once the other person has accepted it.

PeerChat's chat channel is `peersky-chat/2`. A peer gets into a room only by
proving, on its own connection, that it holds the room's key, and frames name a
room by its topic, so the key never crosses the wire (see PeerChat's README,
Proving a room). A device on version 1 does not open a channel with one on
version 2, so a desktop and a phone chat with each other once both run it.

A desktop restored from another desktop starts with a copy of its stores, and
the keys its network connections are made with come from those stores. Two
desktops on one key are one peer: they push each other off the network, and in
PeerChat they are one member. So a desktop restored from a transfer makes keys
of its own once (`peersky-network-keys.json`, `src/backup/network-keys.js`),
which no backup or transfer carries. A room the other desktop made stays that
desktop's to run, and PeerChat keeps its room feeds under the new key, starting
from the copy: two desktops appending to one feed would fork it, and a forked
feed is frozen for good. A backup restored on the same desktop keeps its keys.

The temporary Hyper publisher uses storage outside the normal `hyper/`
corestore and is closed and deleted when the transfer expires. Transfer drives
therefore do not accumulate in later backups.

## P2PMD notes on several devices

A person's five most recent P2PMD notes and their P2PMD name go with a
transfer between this desktop and their phone, both ways. A private note they
host goes with its text; any other goes as one to join. Only a private note
(`hs://s000...`: Private is ticked for every new note on the desktop, and the
phone makes no other kind) can be hosted from a copy: its key is what the
host's keys are made from. A note
that is not private has the host's public key in its address, so only the
device that made it can ever host it. P2PMD keeps its notes in
its own page's storage, so P2PMD's own page reads and writes them
(`notes-transfer.html` in the P2PMD submodule), loaded out of sight in the
session its tabs use (`src/backup/p2pmd-notes.js`). It is read before the
stores are suspended for a send, and handed the phone's notes once the person
confirms the code.

A device takes notes only when its pairing code says `notes=1`, and this
desktop says so only when its P2PMD has that page: installs move the P2PMD
submodule to its newest commit, which may not have it yet.

Only a note's key, its name and its text travel. A drive address, a port or a
hosting seed belongs to the machine that made it: a copied profile that kept a
drive address sent every P2PMD write to a drive the new machine could not
write to (P2PMD #18), so none of them go, and the receiving side drops any
field it does not know. Nothing already there is replaced: a note already on
the receiving device keeps its own text, and a name already chosen stays.

A note that went with its text is on both devices, and both open it the same
way. P2PMD joins it first, asking the join not to host it from a saved seed
(`joinOnly` on `hs://p2pmd?action=join`), and checks that the room answers. If
the other device has it open, both edit the same note live. If nobody answers
within a few seconds, it hosts its own copy. With no copy, because the text of
the notes together did not fit in 3 MB, it says so rather than putting up an
empty note.

## P2P publishing

The general "Share via P2P" action is not available. `uploadBackup` requires a
valid encrypted wrapper, rejects unexpected files, and verifies the encrypted
payload checksum before publishing. The remaining UI upload path is the
device-sealed identity transfer described above.

## Implementation

- `src/backup/backup-core.js`: archive streaming, checksums, extraction, and
  zip path validation.
- `src/backup/encrypted-backup.js`: passphrase-encrypted local backup wrapper.
- `src/backup/identity-transfer.js`: receiver-sealed identity transfer and
  verification code derivation.
- `src/backup/phone-sync.js`: reading and adding what a phone sends.
- `src/backup/network-keys.js`: the network keys of a desktop restored from
  another desktop.
- `src/backup/pairing-sessions.js`: the pairing codes this desktop has shown.
- `src/backup/backup-manager.js`: service suspension, transactional restore,
  and the two-step restore from the network.
- `src/backup/p2p-backup.js`: encrypted-wrapper upload gate and P2P download.
- `src/backup/ipc.js`: backup page IPC handlers.
- `src/backup/ipc-caller.js`: refuses a backup or onboarding channel called
  from any page but Link Device or onboarding, as `bt-api-token` does.
