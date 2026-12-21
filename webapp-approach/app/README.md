# bandAssemble — the app

The bandAssemble web app: one device (the **Maestro**) plays the song and drives a
shared clock; every other device (a **Player**) follows silently and auto-scrolls its
own part's chart. Product spec and roadmap: [`../../SPEC.md`](../../SPEC.md).
Design docs: [`../02-architecture.md`](../02-architecture.md),
[`../03-data-model.md`](../03-data-model.md),
[`../04-sync-and-signaling.md`](../04-sync-and-signaling.md).

## Stack

| | Version |
|---|---|
| Svelte | 5.57 |
| Vite | 8.3 |
| @sveltejs/vite-plugin-svelte | 7.3 |
| TypeScript | 6.0 |
| ws (relay) | 8.22 |
| chordsheetjs (chord-sheet import) | 12.3 |
| qrcode-generator (join QR) | 2.0 |
| Node | 24 LTS |

## Run it

```bash
npm install          # first time
```

**On one computer (dev, hot reload):** two processes.
```bash
npm run relay        # terminal 1: stateless relay, WebSocket on :8080
npm run dev          # terminal 2: Vite dev server on :5173
```
Open `http://localhost:5173/`. Without the relay the app still opens, but shows
"no sync" and a WebSocket error in the console.

**With phones on the same Wi-Fi:** build once and serve everything from the relay.
```bash
npm run serve        # vite build, then the relay serves ./dist + WebSocket on :8080
```
Open `http://<this computer's LAN IP>:8080/` on every device. (The Vite dev server only
listens on `localhost`, so phones can't reach it.) Plain-http LAN has no secure
context: screen wake-lock, camera and PWA install don't work there.

**Check types:**
```bash
npm run check        # svelte-check + tsc
```

## Using it

1. **Home** (`/`) lists the projects stored on this device and the live sessions on
   the network. **＋ New project** asks for a name and (optionally) the song's audio or
   video, then opens the Editor, where you paste a chord sheet and an `.lrc` into the
   timing and chord helper to build the timed chart.
2. Opening a project shows the **seat chooser**: Maestro, Player, or Editor. The seat
   is in the URL (`?project=<id>&seat=maestro|player|editor`).
3. The **Maestro** plays the song (rate control, section loop, metronome) and shows an
   **Invite** QR code / link. Players join by QR, link, session code, or from the
   live-session list.
4. A **Player** picks a role, follows along, and can ask the Maestro to seek or jump to
   a section. **✎ Edit** opens a local draft of that role's chart; **Hand off** sends
   it to the Maestro, who distributes it to everyone (last hand-off wins).
5. The **Editor** seat is the full authoring page: chord-sheet markup, tap-to-time
   (S / E / N / P keys), tab blocks, chord fingerings, transpose.
6. Players can load a personal **reference video** (e.g. a play-along) that follows the
   song. Its alignment offset is shared with the band, keyed by the video's filename.

Projects are stored per device: text in `localStorage`, audio/video in IndexedDB.
Export a `.band.json` (text only) or a `.bandpack` (with media) to move a project.

The **🥁 Drum-tab helper** in the top bar (`/drum-tab-helper/index.html`) is a
standalone prototype that detects kick / snare / hi-hat hits from a track and
exports a chart you can paste into the Editor. See
[`public/drum-tab-helper/README.md`](public/drum-tab-helper/README.md).

## Code map

| Concern | File |
|---|---|
| App shell, routing by `?new` / `?project` / `?seat` | `src/App.svelte` |
| Session controller: Maestro authority, follower math, render loop | `src/session.svelte.ts` |
| UI view state, joined-project handling | `src/view.svelte.ts` |
| Wire protocol / message types | `src/lib/protocol.ts` |
| Pluggable transport (WebSocket now, WebRTC later) + reconnect | `src/lib/transport.ts` |
| NTP-style clock sync | `src/lib/clockSync.ts` |
| Live-session discovery (lobby beacons) | `src/lib/lobby.svelte.ts` |
| Join codes / resume cache | `src/lib/join.ts` |
| Maestro audio engine (media element + metronome) | `src/lib/audio.ts` |
| Arrangement model (Project / Base / Role / Chart, schema v4) | `src/lib/model.ts` |
| Chart markup parse / serialize | `src/lib/parseSheet.ts`, `src/lib/serialize.ts` |
| Chord-sheet + LRC import and alignment | `src/lib/import/` |
| Chords, transpose, chord diagrams | `src/lib/chords.ts`, `src/lib/chordDiagram.ts` |
| Project storage, `.bandpack` bundles | `src/lib/projects.ts` |
| Media store (IndexedDB) | `src/lib/media.ts` |
| Screens: Home, NewProject, RoleChooser, Editor, Chart, … | `src/components/` |
| Stateless relay + LAN static server (limits, keepalive, per-network lobby) | `relay.js` |
| Drum-tab helper (plain JS) | `public/drum-tab-helper/` |

## Notes

- **Sync quality** (measured 2026-11-11, two windows): best clock-sync RTT ~1 ms;
  Player 30–40 ms behind the Maestro, sustained, no drift.
- **Render loop** is hybrid: `requestAnimationFrame` at 60 fps when focused, plus a
  watchdog `setInterval` so a follower keeps scrolling when its window isn't focused.
  A fully hidden tab is clamped to ~1 fps by the browser but stays correct.
- The **build stamp** in the header shows which bundle a device has. If two devices
  differ, hard-reload the stale one.
- `window.__session` (end of `src/session.svelte.ts`) is a **debug handle** for
  cross-tab checks. It only exists under the dev server; production builds drop it.
- No auth, by design: everyone in a session is a friend (see the spec).

## Public deploy

To run it on a VPS behind Cloudflare (HTTPS, no LAN needed), see
[`../DEPLOY.md`](../DEPLOY.md). There Caddy serves the files and the relay runs with
`HOST=127.0.0.1 TRUST_PROXY=1 ALLOWED_ORIGIN=…`; the relay also caps message size,
devices per session and sessions, and pings sockets every 30 s. With `TRUST_PROXY=1`
the Home page's live-session list only shows sessions from the viewer's own network.
