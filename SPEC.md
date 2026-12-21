# bandAssemble — Project Description & Roadmap

_Last updated: 2026-12-21 · Status: working prototype — Svelte web app in
[`webapp-approach/app/`](webapp-approach/app/). Phases 0–3 are largely built; see §8._

## 1. Vision

A cross-platform app that helps **amateur bands arrange and perform covers** of songs.

Amateur bands have no arranger or conductor. They learn songs by ear and imitation,
so they can roughly reproduce a track but struggle with the **structural and
coordination** side of playing together:

- **Timing** — staying in tempo and knowing where they are in the song.
- **Chords** — remembering the progression.
- **Lyrics** — following along in real time while playing.
- **Sync** — everyone being at the same place at the same moment.

Today each player uses a personal device (iPhone, iPad, Android, laptop) as a
**passive** notes/sheet viewer. Nothing is interactive or coordinated.

bandAssemble turns those devices into a **synchronized, role-aware performance aid**,
and the editor doubles as the band's **arrangement documentation** — revisitable
months later.

## Terminology (glossary)

_The vocabulary the app and code use. This supersedes looser "master / role / mode"
wording elsewhere in this doc._

- **Session** — one live shared performance everyone joins (by code / QR).
- **Maestro** — the single device that holds and plays the master **audio**, drives the
  shared clock, authors the **Base**, and **distributes** Charts to the band.
  Transferable at runtime — anyone can take the seat (no security; all friends).
- **Player** — any other device. Performs a **Role** and can edit locally.
- **Role** — the musical part a device shows: vocal1, vocal2, bass, guitar-strum,
  guitar-solo, drum… Anyone can switch to any Role freely.
- **Chart** — the notation for one Role: a flat array of timed objects (line / label /
  tab / chorddef). **One Chart per Role.** Every device holds a full copy of **every**
  Chart (they're tiny text); only the Maestro holds the audio file.
- **Base** — the Maestro-authored skeleton: lyrics + timestamps (+ the audio reference).
  A Role's Chart starts by **cloning** the Base, then gets its own chords / strum / solo.
- **Edit** — a toggle on any device; changes are a **local draft** (work-in-progress)
  that affects nobody until…
- **Hand off** — …the Player hands the draft up to the Maestro, who distributes it so
  everyone's copy of that Role's Chart updates. **Last hand-off wins** (no locking).

## 2. Core principles / decisions

These are settled design decisions, not open questions:

1. **The app never listens to what is being played.** Audio detection is out of
   scope (voice control is a possible future, separate topic). The app *drives* the
   timeline; the band follows the app, not the other way around.
2. **Single audio master.** During a live cover, **one device** plays the original
   audio (volume adjustable). All other devices follow **silently**, scrolling each
   player's notes to match. Sound is shared physically in the room, so per-device
   audio clock sync is unnecessary.
3. **Loose latency tolerance.** No sub-50ms precision goal. Players naturally adjust
   to each other; follower devices lagging ~100–200ms is acceptable.
4. **The timeline is anchored to the master audio** (seconds into the file), used
   **as-is** in V1 (no cutting / inserting sections yet). Markers, lyrics, chords,
   and notes all hang off this one timeline.
5. **Any device can edit, but device class guides the work.** Editing is a **toggle**
   available to any Player on their current Role's Chart (local draft → Hand off), not
   a locked-down mode. In practice the **laptop (Maestro)** does the heavy authoring and
   audio; **handhelds** mostly consume and make light edits.
6. **Transport:** start with **local Wi-Fi** (one host broadcasts, others follow).
   **Bluetooth / no-infrastructure** is a later goal (harder cross-platform).
7. **Tech stack:** a **web app** (Svelte 5 + Vite + TypeScript) plus a small stateless
   Node relay (`ws`). Every device just opens a browser, so there's nothing to install.
   (Flutter was the original plan, dropped on 2026-11-11 after the web spike proved out;
   see [`webapp-approach/`](webapp-approach/).)
8. **Notation is staged** (see §5): V1 uses cheap, high-value note types
   (chords, strumming patterns, lyrics, free text, images). Structured
   tab/sheet/drum editors come later.

## 3. The three modes

- **Edit / Arrange (laptop):** create project, upload master audio, import timed
  lyrics (LRC), lay out markers, place per-role notes along the timeline.
- **Play / Assist (live):** each player sees only their role's layer, auto-scrolling
  to the shared playhead. One device plays audio and broadcasts position; others
  follow.
- **Practice:** select a region between two markers, loop it, optional slow-down.
  (Practice is just "play the region between two markers," so it reuses the same
  machinery.)

## 4. Data model

The realized TypeScript types live in
[`webapp-approach/03-data-model.md`](webapp-approach/03-data-model.md); this is the
shape in words. A **Project** (the band's reusable arrangement / documentation) holds:

- **Base** — the shared skeleton, authored by the **Maestro**:
  - **Master audio** reference — the original recording, used as-is in V1. The file
    itself lives **only on the Maestro** and never crosses the wire.
  - **Lyrics + timestamps** — the timed skeleton (LRC import or tap-to-time), in audio
    seconds.
- **Roles** — the musical parts (vocal1, bass, guitar-strum, guitar-solo, drum…).
- **Charts** — **one per Role**, each a flat, ordered array of **timed objects**:
  - **line** — a lyric line with inline `[chords]`, an optional **strum** row, and an
    optional note. Rendered on one monospace grid so strokes align to the words. A
    `kind` tags non-lyric flow (`solo`, `instrumental`, …).
  - **label** — a section / jump point (Intro, Chorus…); doubles as a marker.
  - **tab** — a GuitarPro/TuxGuitar-style block for solos.
  - **chorddef** — a custom chord fingering (`Am7` → `x02010`) feeding the chord
    diagrams; an annotation, not part of the timed flow.
  - Flow objects carry `startSec` / `endSec` into the master audio (`chorddef` is untimed).

Position is always "seconds into the (as-is) audio," so imported timestamps stay valid
forever (the audio isn't edited in V1). **Charts are small text and are replicated to
every device; the audio is large and stays on the Maestro.** A Role's Chart begins as a
**clone of the Base**, then diverges with that part's own annotations.

## 5. Notation staging

| Stage | Note / notation types | Difficulty |
|-------|------------------------|------------|
| **V1** | chord symbols, strumming patterns, lyrics (LRC import), free text, **image uploads** (photo of existing tab/sheet) | low |
| **V2** | structured **guitar/bass tab editor** | medium |
| **Later / maybe external** | piano standard notation, drum notation — likely via importing MusicXML rather than an in-house editor | high |

The **image-pinned-to-position** trick gives every instrument *some* notation on day
one with zero notation engine, and directly serves the "documentation" goal.

## 6. Sync protocol (concept)

- One device is the **audio master**; it owns the authoritative playhead.
- Followers **do not** stream continuous audio position frame-by-frame. Instead:
  - Agree on a shared clock (rough is fine given loose tolerance).
  - Master broadcasts transport events: **start / pause / stop / seek**, each as
    "at clock-time T, be at position P, state = playing/paused."
  - Each follower runs its **own local timeline** from there and auto-scrolls.
  - Periodic lightweight position updates correct drift.
- Works over local Wi-Fi now; the low-bandwidth, event-based design is also friendly
  to Bluetooth later.

## 7. Known constraints / honest caveats

- The app **imposes the original recording's timing**; the band conforms to it
  (same mental model as a studio click track). Rubato / tempo drift in the original
  is simply followed by playing along with the audio.
- Browsers gate some features behind a **secure context** (HTTPS or `localhost`):
  screen wake-lock, camera, installing as an app (PWA), `crypto.randomUUID`, the async
  clipboard. Phones reaching the app over plain-http LAN don't get them, so the app
  must degrade gracefully, and keeping a phone's screen awake mid-song needs HTTPS on
  the LAN.
- Cross-platform **Bluetooth** ad-hoc networking (iOS ↔ Android ↔ desktop) is a
  genuine research problem, deferred on purpose.

---

## 8. Roadmap / TODOs

_Status as of 2026-12-21. `[x]` = built, `[~]` = partly built (the note says what's
missing), `[ ]` = not started._

### Phase 0 — Validation & setup
- [x] Pick the stack: web app (Svelte 5 + Vite + TS) + Node `ws` relay. Media is played
      by the browser's native media element; no waveform or time-stretch library.
- [x] Spike: play audio on one device, broadcast playhead over local Wi-Fi, scroll a
      second device in rough sync. Followers measured 30–40 ms behind the Maestro.
- [x] Project **file format**: `.band.json` (text only, schema v4) and `.bandpack`
      (project + media, for moving to another device). Media is linked by filename and
      kept in the device's IndexedDB.
- [ ] **Behavior test:** one real rehearsal with the band (§11). Not done yet, and still
      the most important open item.

### Phase 1 — Editor (laptop) MVP
- [~] New project: upload master audio or video. Timing uses the native media player;
      there's **no waveform** view.
- [x] Import timed lyrics: LRC, merged with a pasted chord sheet (Ultimate Guitar /
      ChordPro) through the timing and chord helper, with an offset stepper.
- [x] Markers: `label` objects (sections / jump points).
- [x] Define, switch and delete **roles**.
- [~] Place notes per role: inline `[chords]`, free-text notes, `@solo` /
      `@instrumental` lines, custom chord fingerings, tab blocks, and tap-to-time
      (S / E / N / P keys) while the audio plays. **Image upload is not built.**
- [~] Strumming: a free-text `strum` row (↓ ↑ ×) aligned under the lyric. No per-bar
      beat-grid widget.
- [x] Chord transpose, with chord diagrams (barre-shape fallback).
- [x] Save / load: multiple projects on the device (localStorage for text, IndexedDB
      for media), import / export, storage meter.

### Phase 2 — Handheld consume (play)
- [x] Open project, pick role (a fresh player follows the Maestro's current role).
- [x] Auto-scrolling view of that role's Chart: "Pages" spread or "Scroll"
      teleprompter for portrait phones. Long lines wrap on mobile.
- [x] Lyrics view for vocalist; chords + strum + chord diagrams for guitarist; etc.
- [ ] Image notes render cleanly on small screens (blocked on image upload).
- [x] Optional play-along **reference video** per player, aligned by an offset that's
      shared with the band (keyed by filename; the video itself stays on the device).

### Phase 3 — Sync (local Wi-Fi)
- [x] Discovery + join: live-session list on the Home page, join by session code, QR
      code or invite link.
- [x] Single audio master: the Maestro plays audio and broadcasts transport events.
- [x] Followers run a local clock (NTP-style sync), auto-scroll, drift-correct.
- [x] Start / pause / seek; a player's seek or "jump to section" goes to the Maestro as
      a request. Scrub bar on every seat.
- [x] Edit → **Hand off**: a player edits a local draft and hands it to the Maestro,
      who distributes it. Joiners get the authoritative project.
- [x] Resilience: reconnect on resume, resume cache, iOS cold-start watchdog.

### Phase 4 — Practice
- [x] Loop the current section.
- [x] Slow-down: playback-rate control through the browser's media element, which keeps
      pitch by default. A dedicated time-stretcher (SoundTouch) is only worth adding if
      the native quality turns out to be too poor.
- [~] Loop an arbitrary region between any two markers (A–B loop exists only in the
      drum-tab helper).

### Phase 5 — Polish & documentation value
- [x] Export / share project (`.band.json`, `.bandpack`).
- [ ] Enforce the sharing stance (§10): exports currently include lyrics; there's no
      "shareable arrangement" export that strips lyrics, audio and images.
- [ ] Revisit-months-later UX: readable overview of the whole arrangement.
- [~] HTTPS, so phones get screen wake-lock (and PWA install, camera): a public VPS
      deploy behind Cloudflare is ready ([`webapp-approach/DEPLOY.md`](webapp-approach/DEPLOY.md));
      HTTPS on a LAN-only setup is still open, and the app doesn't request wake-lock yet.

### Drum tab helper (prototype, `app/public/drum-tab-helper/`)
- [x] Detect kick / snare / hi-hat onsets from a mixed track in the browser (no ML).
- [x] Hand-edit hits, A–B loop, pattern repeat, LRC overlay.
- [x] Export an ASCII drum tab and a bandAssemble JSON chart; served inside the app
      from the top bar.

### Future / deferred (explicitly out of V1)
- [ ] Audio editing: cut, insert solo/improv sections (EDL over the audio).
- [ ] Bluetooth / no-infrastructure transport (WebRTC behind the `Transport` interface).
- [~] Guitar/bass tab: tab blocks exist as timed plain text; no structured editor (V2).
- [~] Drum notation: the drum tab helper covers a first pass. Piano notation still
      not started (likely via MusicXML import).
- [x] In-app lyric timing (tap-to-time) as an alternative to LRC import.
- [ ] Voice control.

---

## 10. Licensing / sharing stance

Pragmatic position (amateur-focused, low-risk by design):

- **Master audio stays user-supplied and local.** The app never distributes
  recordings — the user brings their own file, so the app is a tool, not a
  distributor (same model as Moises / Chordify / Capo).
- **Arrangements are shareable / sellable privately** between bands: markers,
  section structure, strumming patterns, chord symbols, fingering/capo/tuning,
  and the band's own text notes — i.e. the band's own work.
- **Strictly excluded from any sharing: audio and lyrics.** Lyrics are the
  copyrighted part that chord/tab sites have been hit over; importing LRC for
  personal use is fine, redistributing it is not.
- **Flag user-uploaded images** (photos of published tab/sheet) with the same
  caution as audio/lyrics — they're a backdoor for copyrighted material to flow
  through sharing. Exclude or warn when arrangements become shareable.
- **Revisit when selling scales.** Private, small-scale amateur sharing is
  negligible risk; a money-making *marketplace* of song-specific charts draws more
  scrutiny (composition rights, historical tab-site takedowns). Not a V1 concern.

Rule of thumb: **ship the structure and the band's own annotations, never the
source audio or lyrics.**

## 11. Viability / validation

Honest read: **worth building as a passion/learning project that solves your own
band's problem; worth building as a business only after validating behavior, not
just tech.**

**For:**
- Real, specific pain, and you've lived it (best reason to build).
- Genuine whitespace: amateur + upload-your-own-master + per-role synced views +
  infra-light sync is unserved by any single product.
- Already well de-scoped (single audio master, loose latency, LRC import,
  photos-as-notation, Wi-Fi-first) — buildable by a solo/small team as a web app.

**Against (the risks that actually decide it):**
- **Amateur musicians monetize poorly** — price-sensitive, churn-prone; the buyer is
  a *band*, not an individual. Adjacent successes (BandHelper, Playback) serve
  gigging/worship teams *with budgets*.
- **Authoring burden is the silent killer.** Value depends entirely on arrangement
  entry being fast and pleasant. Slow authoring = bands do two songs and quit. This
  UX matters more than the sync.
- **Cold-start / adoption:** useful only when the *whole band* adopts and someone
  authors the chart. One holdout = back to paper.
- **Moat is UX ease, not tech.** Competitors (BandHelper has sync; Moises has audio
  practice) could add the amateur angle. Defensibility is fragile.

**Cheapest validation (before writing much code) — test *behavior*, not tech:**
1. Hand-make ONE arrangement for a song your band already plays (even a spreadsheet
   + shared timer).
2. Run one rehearsal: one device plays audio, everyone follows.
3. Decide by reaction: if the band says "I wish this were an app," build it. If it's
   a shrug, you've saved months.

(The Phase 0 spike proves the tech; this proves the people will use it. Do this
first.)

## 9. Open questions (to revisit)

**Resolved**
- ~~Simple global slow-down in V1?~~ Yes: the Maestro's playback-rate control, using
  the browser's pitch-preserving media playback.
- ~~Embed audio or link it?~~ Both: projects link media by filename and keep it in
  IndexedDB on the device; a `.bandpack` export embeds it for moving to another device.
- ~~Shared clock: host-as-reference or NTP-style?~~ NTP-style exchange (4 timestamps,
  keep the lowest-RTT sample, re-sync periodically); see
  [`04-sync-and-signaling.md`](webapp-approach/04-sync-and-signaling.md).

**Still open**
- **Bar grid:** add a tempo / bar grid (`%` repeats, time signatures, tight strum
  alignment), or stay seconds-only? Decide once real songs show the need.
- **HTTPS without internet:** the hosted relay (VPS behind Cloudflare,
  [`DEPLOY.md`](webapp-approach/DEPLOY.md)) gives HTTPS but needs internet at the
  rehearsal. For a room with no signal: self-signed certificate or a local CA (mkcert)
  on the LAN relay?
- **Shareable exports:** what exactly a "share with another band" export strips
  (lyrics, audio, images, reference-video names), per §10.
