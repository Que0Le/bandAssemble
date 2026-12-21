// Reactive session controller (Svelte 5 runes). Wires transport + clock sync +
// the Maestro's audio, runs the per-frame playhead update, and exposes $state for
// the UI. Fine-grained reactivity: the rAF loop writes `playhead` each frame and
// only the bound DOM updates — no VDOM diff (the reason we chose Svelte over React).
//
// Terminology (see ../SPEC.md §Terminology):
//   Maestro = the one device with the audio + clock authority (was "master")
//   Player  = any following device (was "client")
// "Role" now means the musical part and lives in the data model, not here.

import { WsTransport } from './lib/transport';
import type { StatusDetail } from './lib/transport';
import { ClockSync } from './lib/clockSync';
import { MasterAudio } from './lib/audio';
import { labels } from './lib/model';
import type { SongObject } from './lib/model';
import {
  charts,
  roles,
  view,
  setChart,
  removeRole as applyRemoveRole,
  setTranspose as applySetTranspose,
  setReferenceOffset as applySetReferenceOffset,
  meta,
  activeId,
  adoptProject,
} from './view.svelte';
import { Lobby } from './lib/lobby.svelte';
import type {
  Seat,
  TransportMsg,
  PingMsg,
  PongMsg,
  LoopRange,
  ChartMsg,
  ProjectSyncMsg,
  TransposeMsg,
  RefOffsetMsg,
} from './lib/protocol';

const params = new URLSearchParams(location.search);
const seatParam = params.get('seat');
export type Mode = 'maestro' | 'player' | 'editor';
export const SEAT: Mode | null =
  seatParam === 'maestro' || seatParam === 'player' || seatParam === 'editor' ? seatParam : null;
// The relay session is scoped to the PROJECT: everyone on the same song shares a
// session and syncs; different projects never cross-talk. Without this, every
// client defaulted to one shared id, so a window open on project A broadcast its
// charts (via distributeCharts on hello) into project B — silently overwriting
// B's stored chart with A's. An explicit ?session= still overrides, for a
// deliberate cross-device band where the project ids differ.
const SESSION_ID = params.get('session') || activeId;
const DEVICE_ID = Math.random().toString(36).slice(2, 8);

/** Turn a socket close/error into a one-line, human explanation for the UI. */
function describeClose(d?: StatusDetail): string {
  if (!d) return 'no connection';
  const hint =
    d.code === 1006
      ? 'network blocked or unreachable — check Wi-Fi / iCloud Private Relay'
      : d.code === 1015
        ? 'TLS failure'
        : d.code === 1000 || d.code === 1001
          ? 'closed normally'
          : (d.reason ?? '');
  if (d.code != null) return `closed ${d.code}${hint ? ' · ' + hint : ''}`;
  return d.reason ? d.reason : 'no connection (socket error before it opened)';
}

interface Follow {
  state: 'playing' | 'paused';
  atSec: number;
  localStart: number;
  rate: number;
  loop: LoopRange | null;
}

export class Session {
  readonly seat: Seat;
  readonly deviceId = DEVICE_ID;
  readonly sessionId = SESSION_ID;

  // reactive UI state
  conn = $state<'connecting' | 'connected' | 'disconnected'>('connecting');
  playhead = $state(0);
  uiState = $state<'playing' | 'paused'>('paused');
  rate = $state(1);
  loopOn = $state(false);
  metronome = $state(true);
  offset = $state(0);
  rtt = $state(Infinity);
  lastSync = $state(0);
  // Connection diagnostics (surfaced in the UI when conn !== 'connected'), so a
  // device that loads the page but can't open the socket shows what/why.
  wsUrl = $state('');
  connInfo = $state(''); // human close/error summary, e.g. "closed 1006 · network blocked or unreachable"
  connAttempts = $state(0);

  private transport: WsTransport;
  private clock: ClockSync;
  private audio?: MasterAudio;
  private lobby?: Lobby; // Maestro only: advertises this live session for discovery

  // Maestro authoritative state
  private tState: 'playing' | 'paused' = 'paused';
  private loop: LoopRange | null = null;

  // Player follow state
  private follow: Follow | null = null;

  constructor(seat: Seat) {
    this.seat = seat;
    this.transport = new WsTransport(SESSION_ID, DEVICE_ID, seat);
    this.clock = new ClockSync((k, p) => this.transport.send(k, p));
    if (seat === 'maestro') this.audio = new MasterAudio(meta.base.bpm ?? 100);
    this.wire();
  }

  private now() {
    return performance.now();
  }

  private wire() {
    if (this.seat === 'maestro') {
      this.transport.on('clock/ping', (p: PingMsg, env) =>
        this.transport.send('clock/pong', { t1: p.t1, t2: this.now(), t3: this.now(), to: env.from }),
      );
      this.transport.on('intent/play', () => this.maestroPlay());
      this.transport.on('intent/pause', () => this.maestroPause());
      this.transport.on('intent/seek', (p: { atSec: number }) => this.seek(p.atSec));
      this.transport.on('intent/jumpMarker', (p: { label: string }) => {
        const m = labels(meta.base.lyrics).find((x) => x.label === p.label);
        if (m) this.seek(m.atSec);
      });
      this.transport.on('session/hello', () => {
        this.broadcast();
        // Give a joiner the WHOLE project in one authoritative message — skeleton
        // plus every role and chart — so it REPLACES any stale local set rather
        // than merging onto it (a leftover role would otherwise keep a stale chart
        // and mis-highlight). One message also means no empty intermediate state.
        this.transport.send('project/sync', {
          id: activeId,
          title: meta.title,
          base: meta.base,
          roles: [...roles],
          charts: { ...charts },
          focusRole: view.roleId, // so a joiner lands on the part the Maestro is on
        });
      });
      this.transport.on('chart/handoff', (p: ChartMsg) => {
        setChart(p.roleId, p.objects); // apply, then distribute to everyone
        this.transport.send('chart/update', p);
      });
      // A player aligned a named reference video: adopt it onto the shared Base (the
      // Maestro persists the project, so later joiners get it via project/sync) and
      // relay it to everyone who's already here.
      this.transport.on('intent/refOffset', (p: RefOffsetMsg) => {
        applySetReferenceOffset(p.fileName, p.offsetSec);
        this.transport.send('base/refOffset', p);
      });
    } else {
      this.transport.on('state/transport', (p: TransportMsg) => {
        // A Maestro is clearly present now. If we joined an empty room first, our
        // initial clock burst went unanswered (offset still 0) and this timestamp
        // would convert against the Maestro's unrelated clock origin — so re-sync.
        this.clock.resyncIfUnsynced();
        this.follow = {
          state: p.state,
          atSec: p.atSec,
          localStart: p.startAtMasterTs - this.clock.offset,
          rate: p.rate,
          loop: p.loop,
        };
        this.rate = p.rate;
        this.loopOn = !!p.loop;
      });
      this.transport.on('clock/pong', (p: PongMsg) => {
        if (p.to !== DEVICE_ID) return;
        this.clock.handlePong(p);
        this.offset = this.clock.offset;
        this.rtt = this.clock.bestRtt;
        this.lastSync = this.clock.lastSync;
      });
      this.transport.on('project/sync', (p: ProjectSyncMsg) =>
        adoptProject(p.id, p.title, p.base, p.roles, p.charts, p.focusRole),
      );
      this.transport.on('chart/update', (p: ChartMsg) => setChart(p.roleId, p.objects));
      this.transport.on('role/remove', (p: { roleId: string }) => applyRemoveRole(p.roleId));
      this.transport.on('base/transpose', (p: TransposeMsg) => applySetTranspose(p.semitones));
      this.transport.on('base/refOffset', (p: RefOffsetMsg) => applySetReferenceOffset(p.fileName, p.offsetSec));
    }
  }

  /** Set the song's display transpose. Applies locally; a Maestro also broadcasts
   *  it so everyone follows (a Player's change stays on their own device). */
  setTranspose(semitones: number) {
    applySetTranspose(semitones);
    if (this.seat === 'maestro') this.transport.send('base/transpose', { semitones: meta.base.transpose ?? 0 });
  }

  /** Align a named reference video and share the offset so every device — now or
   *  on a later join — reuses it for that filename. Applies locally, then the
   *  Maestro broadcasts it; a Player sends it up for the Maestro to persist + relay. */
  setReferenceOffset(fileName: string, offsetSec: number) {
    applySetReferenceOffset(fileName, offsetSec);
    const msg: RefOffsetMsg = { fileName, offsetSec };
    if (this.seat === 'maestro') this.transport.send('base/refOffset', msg);
    else this.transport.send('intent/refOffset', msg);
  }

  // Apply an edited chart locally, then share it: the Maestro distributes it to
  // everyone; a Player sends it up to the Maestro to distribute. Last one wins.
  handOff(roleId: string, objects: SongObject[]) {
    setChart(roleId, objects);
    if (this.seat === 'maestro') this.transport.send('chart/update', { roleId, objects });
    else this.transport.send('chart/handoff', { roleId, objects });
  }

  /** Maestro: delete a Role everywhere. Applies locally, then tells joined players
   *  to drop it too (new joiners already get the trimmed set via project/sync). */
  removeRole(roleId: string) {
    if (this.seat !== 'maestro') return;
    if (applyRemoveRole(roleId)) this.transport.send('role/remove', { roleId });
  }

  start() {
    this.transport.onStatus((s, d) => {
      this.conn = s;
      if (d?.url) this.wsUrl = d.url;
      if (d?.attempts) this.connAttempts = d.attempts;
      if (s === 'connected') {
        this.connInfo = '';
        this.transport.send('session/hello', { seat: this.seat });
        if (this.seat === 'player') this.clock.start();
        if (this.seat === 'maestro') this.broadcast();
      } else if (s === 'disconnected') {
        this.connInfo = describeClose(d);
      }
    });
    this.transport.connect();

    if (this.seat === 'maestro') {
      // Advertise this live session on the lobby so other devices can discover it.
      this.lobby = new Lobby(DEVICE_ID);
      this.lobby.connect(() => ({ code: this.sessionId, projectId: activeId, title: meta.title }));
      setInterval(() => {
        if (this.tState === 'playing') this.broadcast();
      }, 1500);
      setInterval(() => this.audio!.tick(), 25);
      setInterval(() => {
        if (this.tState === 'playing' && this.loop && this.audio!.playheadSec() >= this.loop.toSec) {
          this.seek(this.loop.fromSec);
        }
        if (this.audio!.playheadSec() >= meta.base.lengthSec) this.maestroPause();
      }, 50);
    }

    // Hybrid render driver. requestAnimationFrame gives a smooth 60fps update
    // while the window is focused/visible, but browsers pause rAF in any window
    // that loses focus or is backgrounded — which froze the follower's auto-scroll
    // the moment the Maestro window was clicked. A watchdog interval takes over
    // whenever rAF has stalled. It detects the *actual* stall (no frame in >50ms)
    // rather than trusting document.hidden, so it also covers the unfocused-but-
    // visible case (two windows on one screen). The playhead is derived from the
    // clock, so even a coarser tick lands at the correct position.
    // (A fully-hidden background tab still clamps timers to ~1s — a hard browser
    // limit — so it degrades to ~1fps but stays correct, not frozen.)
    let lastFrameAt = this.now();
    const frame = () => {
      this.renderFrame();
      lastFrameAt = this.now();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    setInterval(() => {
      if (this.now() - lastFrameAt > 50) this.renderFrame();
    }, 25);
  }

  private renderFrame() {
    if (this.seat === 'maestro') {
      this.playhead = this.audio!.playheadSec();
      this.uiState = this.tState;
      this.rate = this.audio!.rate;
    } else {
      this.playhead = this.followPlayhead();
      this.uiState = this.follow?.state ?? 'paused';
    }
  }

  private followPlayhead(): number {
    const f = this.follow;
    if (!f) return 0;
    if (f.state !== 'playing') return f.atSec;
    return f.atSec + ((this.now() - f.localStart) / 1000) * f.rate;
  }

  private broadcast() {
    if (this.seat !== 'maestro') return;
    const msg: TransportMsg = {
      state: this.tState,
      atSec: this.audio!.playheadSec(),
      startAtMasterTs: this.now(),
      rate: this.audio!.rate,
      loop: this.loop,
    };
    this.transport.send('state/transport', msg);
  }

  // ---- Maestro actions ----
  maestroPlay() {
    if (this.seat !== 'maestro') return;
    this.audio!.start(this.audio!.playheadSec());
    this.tState = 'playing';
    this.broadcast();
  }
  maestroPause() {
    if (this.seat !== 'maestro') return;
    this.audio!.stop();
    this.tState = 'paused';
    this.broadcast();
  }
  seek(atSec: number) {
    if (this.seat !== 'maestro') return;
    this.audio!.seek(Math.max(0, Math.min(atSec, meta.base.lengthSec)));
    this.broadcast();
  }
  restart() {
    this.seek(0);
  }
  setRate(rate: number) {
    if (this.seat !== 'maestro') return;
    this.audio!.setRate(rate);
    this.rate = rate;
    this.broadcast();
  }
  toggleLoop(on: boolean) {
    if (this.seat !== 'maestro') return;
    this.loop = on ? this.currentSection() : null;
    this.loopOn = on;
    this.broadcast();
  }

  // The section around the current playhead: [this label, next label or end].
  private currentSection(): LoopRange {
    const ls = labels(meta.base.lyrics);
    const head = this.audio!.playheadSec();
    let from = 0;
    let to = meta.base.lengthSec;
    for (let i = 0; i < ls.length; i++) {
      if (ls[i].atSec <= head) {
        from = ls[i].atSec;
        to = i < ls.length - 1 ? ls[i + 1].atSec : meta.base.lengthSec;
      } else break;
    }
    return { fromSec: from, toSec: to };
  }
  toggleMetronome(on: boolean) {
    if (this.audio) this.audio.metronome = on;
    this.metronome = on;
  }
  /** Maestro only: attach (or detach) the project's media element — the real
   *  <video>/<audio> the Maestro watches and plays. While attached it IS the clock
   *  and the sound source; the metronome steps aside so the recording keeps time. */
  attachMedia(el?: HTMLMediaElement) {
    if (!this.audio) return;
    this.audio.attach(el);
    if (el) this.toggleMetronome(false); // the real track replaces the click
  }

  // ---- live compute (debug/testing; independent of the rAF loop) ----
  livePlayhead(): number {
    return this.seat === 'maestro' ? this.audio!.playheadSec() : this.followPlayhead();
  }
  liveState(): 'playing' | 'paused' {
    return this.seat === 'maestro' ? this.tState : (this.follow?.state ?? 'paused');
  }

  // ---- Player actions (intents to the Maestro) ----
  askPlay() {
    this.transport.send('intent/play', {});
  }
  askPause() {
    this.transport.send('intent/pause', {});
  }
  askSeek(atSec: number) {
    this.transport.send('intent/seek', { atSec });
  }
  jump(label: string) {
    this.transport.send('intent/jumpMarker', { label });
  }

  /** Play/pause toggle, seat-aware: the Maestro acts, a Player sends an intent. */
  togglePlay() {
    const playing = this.uiState === 'playing';
    if (this.seat === 'maestro') playing ? this.maestroPause() : this.maestroPlay();
    else playing ? this.askPause() : this.askPlay();
  }
}

export const session =
  SEAT === 'maestro' || SEAT === 'player' ? new Session(SEAT) : null;

// Debug handle for cross-tab verification. Dev server only: Vite drops this
// branch from production builds, so a deployed page doesn't expose it.
if (import.meta.env.DEV) {
  (globalThis as unknown as { __session?: Session | null }).__session = session;
}
