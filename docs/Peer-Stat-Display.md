# Peer Stat Display

The Peer Stat Display shows what PeerSky is doing on a screen beside the
computer: a monitor, or a small PeerSky board plugged in over USB. It goes
through PeerSky's birds, your PeerChat messages, the AI mesh, the song
playing, transfers and the time. It is in Settings > General
(`peersky://settings/general`). It is off until it is turned on there, and
nothing shows until a display is picked.

## Setting it up

Turn on Peer Stat Display, then pick a Display: a monitor, or a board. Screens
says which screens take turns: All screens, one of them, or Custom to choose
several. Music and transfers show only while something plays or moves,
unless they are all that was chosen. With nothing to show of what was
chosen, it shows the time. Show message text is there while PeerChat is one
of the screens.

On a monitor the display fills the screen picked. On the monitor PeerSky is
on (marked "where PeerSky is" in the list), it shows in a window instead, in
a corner away from the pointer, so PeerSky and Settings stay in reach: move
it, resize it or make it full screen. Space, Enter, the right arrow or a
click goes to the next screen, and Esc closes it, which turns it off in
Settings too. On a board, its BOOT button goes to the next screen.

## What it shows

A display sits where other people can see it, so it shows little by
default:

- PeerChat: how many messages are unread, counted as the home page's badge
  counts them (a muted room only where you were mentioned), and the rooms
  they are in. A new message shows who sent it and in which room. Its text
  shows only with Show message text on, which is off until turned on.
- AI mesh: this computer and the person's own devices, and their models.
  Strangers on the public mesh and their models never show. The mesh is
  never started for the display. With AI off there is no AI mesh screen:
  it is not a choice in Settings, it is skipped where it was chosen, and the
  AI mesh is asked nothing.
- Music: the song in the tab playing now, or in the one that played last,
  from what the page told the browser (`navigator.mediaSession`) or the
  tab's title. Never a private window's tab.
- Transfers: downloads, torrents downloading and files going into a
  Hyperdrive, by name. A private window's downloads and the files it puts
  into a Hyperdrive never show. Torrents are PeerSky's own, as in the
  torrent manager, whichever window started them.

Text is plain: control characters and the ones that turn text around are
taken out, and everything is cut to what the screen has room for.

## On a monitor

The display's window loads PeerSky's own page (`src/pages/stat-display.html`),
sandboxed, with context isolation and no Node. It runs in an in-memory
session of its own, `peer-stat-display`, that loads that page and its script
and nothing else: any other request, to a network or to a file on the
computer, is cancelled, and every permission is refused. It cannot navigate
or open a window. Its preload (`src/pages/stat-display-preload.js`) gives it
four things: hear a screen, hear a cover, go to the next screen, close.
Screens are drawn on a canvas, as text and pixels, never as markup, and the
page draws at most 30 frames a second.

The window fills the monitor, full screen, when none of PeerSky's windows is
on it. On a monitor one of them is on, it is a window with a frame, twice the
board's size where that takes at most half the screen, shown without taking
the keyboard from the window in front. Settings lists such a monitor as
"where PeerSky is".

Windows and Linux quit PeerSky when its last window closes. The display's
window closes with the last browser window, so it never keeps PeerSky
running.

## On a board

A PeerSky board is an ESP32 with a small screen. Its firmware is in
PeerSky's display repository. PeerSky finds boards in the system's serial
list by Espressif's USB vendor id, which opens no port, and names each by
its USB serial number (the same on any USB port), or by its port where it
has none. Only the board picked in Settings is opened, and nothing is opened
before one is picked: no other serial device ever is. It does not use the
browser's Web Serial, which on a Mac also looks for Bluetooth ports and asks
for Bluetooth.

Each screen goes as one JSON line at 115200 baud. A line longer than the
board's 4 KB line, or any line while 64 KB still wait to go out, is dropped,
not queued. A cover goes in twelve parts of eight rows in RGB565, and from
firmware 4 each part waits for the board to say it came. A press of the
board's button counts once in 250 ms, and a board that says hello has
everything sent again at most once a second. What the board sends is read a
line at a time, and a line over 8 KB is dropped.

A board unplugged is noticed within 5 seconds, at the latest when the next
line goes to it. A line that has not gone out in 5 seconds closes the link
the same way: the serial module can miss the moment the port has room again,
when the board sends something while a line waits for room. Either way
PeerSky looks for the board again every 3 seconds and opens it when it is
there. Turning the display off waits at most a second for the board's light
to go off and its port to close, so a board that stopped reading holds
nothing up.

## What runs, and when

While the display is off, or on with no display picked, nothing runs for
it: no timer, no window, no listener, and the serial module
(`@serialport/bindings-cpp`, which loads native code) is not loaded. That
module loads when a board is picked, or when Settings lists the displays
with the display on. Where it cannot load, PeerSky runs on without boards,
and Settings says USB boards cannot be used on this computer.

While a board is picked but not plugged in, PeerSky looks for it every 3
seconds, opening nothing. While a screen shows, PeerSky looks every 2
seconds at what the chosen screens need, and moves the screens on every
second. Hyperdrive uploads are counted only then. Turning it off, closing
the monitor's window, unplugging the board or quitting stops all of it.

A song's cover is made in the tab that plays it, a square of 96 pixels as
raw RGBA, once per picture. A picture the page cannot read, such as one
from another site, is fetched once through the tab's own session, without
cookies, up to 4 MB in 5 seconds, one at a time, and made a cover in that
tab too. No picture is decoded in PeerSky's main process. Such a picture
is fetched only over https, hyper or ipfs, and never from this computer
or the local network: not from localhost or a .local, .lan, .internal or
.home.arpa name, nor from a loopback, private or link-local address, IPv4
inside IPv6 included. A redirect is not followed, as it could lead there.

## Building

`@serialport/bindings-cpp` comes with builds for each system, and
`npm start` loads those. Release builds compile it for the Electron they
ship, as they already compile classic-level, bufferutil and utf-8-validate,
so they need no new tools. It goes outside the app's archive with the rest
of `node_modules`.

## Files

- `src/stat-display/settings.js`: the `statDisplay` setting, its defaults and
  checks. Settings > General in [Settings.md](Settings.md#peer-stat-display).
- `src/stat-display/screens.js`: what PeerSky knows, cut down to what a
  screen shows, and the screens. Pure, with no Electron.
- `src/stat-display/index.js`: on and off, the looks every 2 seconds, the
  screens going round, the monitor's window and the board link.
- `src/stat-display/board.js`: finding a board and talking to it.
- `src/stat-display/music.js`: the song and its cover, from the tab.
- `src/protocols/hyper-uploads.js`: files going into a Hyperdrive.
- `src/pages/stat-display.html`, `src/pages/stat-display-preload.js` and
  `src/pages/static/js/stat-display.js`: the monitor's page.
- `test/stat-display.test.js`, in `npm run test:badges`.

Its log lines are under the `stat-display` scope ([Logging.md](Logging.md)).
