// Device-local view state + the live arrangement (meta + roles + charts) for the
// ACTIVE project, kept reactive so edits, clones, distribution and Open all
// re-render. The project is chosen at load from ?project=<id> (else the last
// opened, else the seeded sample) and auto-saved to localStorage through the
// registry (lib/projects). Big media lives in IndexedDB (lib/media), not here.

import { cloneObjects } from './lib/model';
import type { Role, SongObject, Base, Chart, Project, ImportSource } from './lib/model';
import {
  removePristineSample,
  listProjects,
  loadProject,
  saveProject,
  importProjectFromText,
  importBundle,
  looksLikeBundle,
  getLastOpened,
  setLastOpened,
} from './lib/projects';
import { putMedia, requestPersist } from './lib/media';
import type { MediaMeta } from './lib/media';
import { slug, r2, download, uuid } from './lib/util';

const params = new URLSearchParams(location.search);

// No bundled demo any more: clear the pristine sample if it's still lying around.
removePristineSample();

const sessionCode = params.get('session');

// Joined-session RESUME cache. A player that joined a live session keeps nothing
// in the project list (ephemeral), but we stash the last-adopted project here,
// tagged with its session code, so a RELOAD (iOS screen-lock, pull-to-refresh)
// re-hydrates the chart instantly instead of showing a blank screen; the live
// sync then refreshes it once the socket reconnects. Not in the registry index,
// so it never clutters the project list.
const JOINED_KEY = 'bandassemble:joined';
interface JoinedCache {
  session: string;
  project: Project;
}
function readJoined(): JoinedCache | null {
  try {
    const v = localStorage.getItem(JOINED_KEY);
    return v ? (JSON.parse(v) as JoinedCache) : null;
  } catch {
    return null;
  }
}
function writeJoined(project: Project): void {
  if (!sessionCode) return;
  try {
    localStorage.setItem(JOINED_KEY, JSON.stringify({ session: sessionCode, project }));
  } catch {
    /* storage blocked — resume just won't be available */
  }
}

/** A transient, UNSAVED placeholder project for when nothing is stored yet (the
 *  Home list is empty). It never hits storage; creating/opening a real project
 *  reloads onto that one instead. */
function blankProject(): Project {
  return {
    schemaVersion: 4,
    id: uuid(),
    title: 'Untitled',
    base: { lengthSec: 0, lyrics: [] },
    roles: [],
    charts: {},
  };
}

let resumedJoin = false;

/** Which project to open: ?project=, else last opened, else the most recent one,
 *  else (for a joined session being reloaded) the resume cache, else a blank
 *  in-memory placeholder (nothing is stored yet). */
function resolveActive(): Project {
  const wanted = params.get('project');
  if (wanted) {
    const p = loadProject(wanted);
    if (p) return p;
  }
  const last = getLastOpened();
  if (last) {
    const p = loadProject(last);
    if (p) return p;
  }
  const first = listProjects()[0];
  if (first) {
    const p = loadProject(first.id);
    if (p) return p;
  }
  // Reloading INTO a joined session (seat=player&session=…): show the cached
  // chart right away rather than a blank screen while we reconnect.
  if (sessionCode) {
    const r = readJoined();
    if (r && r.session === sessionCode && r.project) {
      resumedJoin = true;
      return r.project;
    }
  }
  return blankProject();
}

const active: Project = resolveActive();
export const activeId = active.id;
if (!resumedJoin && loadProject(active.id)) setLastOpened(active.id); // don't persist blank/resume

function chartsToObjects(p: Project): Record<string, SongObject[]> {
  const ch: Record<string, SongObject[]> = {};
  for (const id of Object.keys(p.charts)) ch[id] = p.charts[id].objects;
  return ch;
}

export const meta = $state<{ id: string; title: string; base: Base }>({
  id: active.id,
  title: active.title,
  base: active.base,
});
/** How the chart is laid out: the two-page horizontal pager, or a single
 *  full-width column that scrolls down (teleprompter) — better on a phone held
 *  in portrait. Device-local; persisted so a phone stays in 'scroll'. */
export type ChartMode = 'pages' | 'scroll';
const CHART_MODE_KEY = 'bandassemble:chartMode';
function initialChartMode(): ChartMode {
  try {
    const v = localStorage.getItem(CHART_MODE_KEY);
    if (v === 'pages' || v === 'scroll') return v;
  } catch {
    /* blocked storage — fall through to the width default */
  }
  // No stored choice: default phones to the vertical scroll, wider screens to pages.
  return typeof window !== 'undefined' && window.innerWidth < 700 ? 'scroll' : 'pages';
}

export const view = $state<{
  roleId: string;
  editing: boolean;
  autoScroll: boolean;
  chartMode: ChartMode;
  ephemeral: boolean;
}>({
  roleId: active.roles[0]?.id ?? '',
  editing: false,
  autoScroll: true, // auto-turn pages while playing; off = flip by hand (seeks still scroll)
  chartMode: initialChartMode(),
  // A joined (discovered) session is live-only: we hold the host's project in
  // memory and persist NOTHING in the project list, so a device never accumulates
  // copies of songs it merely visited. (A reload is restored from the resume cache,
  // not the list.) "Save a copy" (saveJoinedCopy) turns it into a real project.
  ephemeral: resumedJoin,
});

/** Switch the chart layout and remember it on this device. */
export function setChartMode(m: ChartMode): void {
  view.chartMode = m;
  try {
    localStorage.setItem(CHART_MODE_KEY, m);
  } catch {
    /* ignore */
  }
}
export const roles = $state<Role[]>(active.roles.map((r) => ({ ...r })));
export const charts = $state<Record<string, SongObject[]>>(chartsToObjects(active));

/** The live arrangement as a Project — the storage AND save/open file format. */
export function currentProject(): Project {
  const c: Record<string, Chart> = {};
  for (const id of Object.keys(charts)) c[id] = { roleId: id, objects: charts[id] };
  return {
    schemaVersion: 4,
    id: meta.id,
    title: meta.title,
    base: meta.base,
    roles: [...roles],
    charts: c,
  };
}

function save(): void {
  if (view.ephemeral) return; // joined session — live-only, never touches storage
  saveProject(currentProject());
}

export function currentObjects(): SongObject[] {
  return charts[view.roleId] ?? [];
}

/** Add a new, empty Role locally; returns its id. */
export function addRole(label: string): string {
  const base = slug(label);
  let id = base;
  let k = 2;
  while (roles.some((r) => r.id === id)) id = `${base}-${k++}`;
  roles.push({ id, kind: 'other', label: label.trim() || id });
  charts[id] = [];
  save();
  return id;
}

/** Remove a Role and its chart. Keeps at least one Role (a project needs one), so
 *  this is a no-op on the last. If the removed Role was being viewed, switch to
 *  another. Returns whether it was removed (false = unknown id, or it's the last). */
export function removeRole(roleId: string): boolean {
  const i = roles.findIndex((r) => r.id === roleId);
  if (i < 0 || roles.length <= 1) return false;
  roles.splice(i, 1);
  delete charts[roleId];
  if (view.roleId === roleId) view.roleId = roles[0]?.id ?? '';
  save();
  return true;
}

/** Sources a Role's chart can be cloned from: the Base, plus any other Role that
 *  already has content (future: pick between variants). Excludes the target. */
export function cloneSources(targetRoleId: string): Array<{ key: string; label: string }> {
  const out = [{ key: 'base', label: 'Base lyrics' }];
  for (const r of roles) {
    if (r.id !== targetRoleId && (charts[r.id]?.length ?? 0) > 0)
      out.push({ key: r.id, label: r.label });
  }
  return out;
}

/** Clone ALL objects (chords, strum, tab, notes — everything but the audio, which
 *  charts never hold) from a source into a Role's chart. Source is 'base' or a Role id. */
export function cloneInto(targetRoleId: string, sourceKey: string): void {
  const src = sourceKey === 'base' ? meta.base.lyrics : (charts[sourceKey] ?? []);
  charts[targetRoleId] = cloneObjects(src);
  save();
}

/** Write the Base lyric/timing skeleton (what the sync step edits). Roles clone
 *  from this; it is NOT a Role, so it never appears in the Role list. */
export function setBase(objects: SongObject[]): void {
  meta.base.lyrics = objects;
  save();
}

/** Remember the original chords+LRC paste on the project, so reopening the
 *  import helper later shows exactly what it was built from. */
export function setImportSource(src: ImportSource): void {
  meta.base.import = src;
  save();
}

/** Set the song's display transpose (semitones). Clamped to ±11; non-destructive
 *  — the canonical [X] text is untouched, this is applied at render. */
export function setTranspose(semitones: number): void {
  meta.base.transpose = Math.max(-11, Math.min(11, Math.round(semitones))) || 0;
  save();
}

/** Record the Base's media reference (filename + duration). The bytes live in
 *  IndexedDB; this just notes what's attached and sets the song length. */
export function setBaseAudio(fileName: string, durationSec: number): void {
  meta.base.audio = { fileName, durationSec };
  if (durationSec) meta.base.lengthSec = r2(durationSec);
  save();
}

/** Attach a file as the active project's media: store the bytes in IndexedDB,
 *  note the reference + song length on the Base, and ask to keep it from eviction.
 *  Shared by the Editor and the Maestro's media panel. */
export async function storeProjectMedia(file: File): Promise<MediaMeta> {
  const m = await putMedia(activeId, file);
  setBaseAudio(file.name, m.durationSec);
  void requestPersist();
  return m;
}

/** Store a personal "play-along" reference video for the active project, in its own
 *  slot. Unlike storeProjectMedia this is device-local: it does NOT touch the shared
 *  Base (song/length), is never broadcast, and is never bundled into exports. */
export async function storeReferenceMedia(file: File): Promise<MediaMeta> {
  const m = await putMedia(activeId, file, 'ref');
  void requestPersist();
  return m;
}

// A reference video's alignment offset (seconds) — how far its timeline leads the
// song/clock, so a found video with a count-in lines up. Stored on the SHARED Base
// keyed by the video's filename, so it persists with the project AND syncs to anyone
// who later loads a video with the same name (see Base.refOffsets). The session layer
// (setReferenceOffset there) applies this locally and propagates it to the band.
export function getReferenceOffset(fileName: string): number {
  const n = meta.base.refOffsets?.[fileName];
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** Apply a reference-video offset to the shared Base (local + persisted). The
 *  broadcast to other devices is done by the session wrapper of the same name. */
export function setReferenceOffset(fileName: string, sec: number): void {
  if (!fileName) return;
  if (!meta.base.refOffsets) meta.base.refOffsets = {};
  meta.base.refOffsets[fileName] = r2(sec);
  save();
}

// Remembered size of the resizable video area, per project AND seat (the Maestro's
// main video and a Player's reference video each keep their own). Device-local.
const VID_SIZE_KEY = (id: string, seat: string) => `bandassemble:vidSize:${id}:${seat}`;

export function getVideoSize(seat: string): { w: number; h: number } | null {
  try {
    const v = localStorage.getItem(VID_SIZE_KEY(activeId, seat));
    if (!v) return null;
    const o = JSON.parse(v) as { w?: unknown; h?: unknown };
    const w = Number(o.w);
    const h = Number(o.h);
    return w > 0 && h > 0 ? { w, h } : null;
  } catch {
    return null;
  }
}

export function setVideoSize(seat: string, w: number, h: number): void {
  try {
    localStorage.setItem(VID_SIZE_KEY(activeId, seat), JSON.stringify({ w: Math.round(w), h: Math.round(h) }));
  } catch {
    /* storage blocked — the size just won't persist across reloads */
  }
}

/** Adopt a joined session's AUTHORITATIVE project (id + title + Base + the full
 *  role & chart set) so a device that joined a discovered session mirrors the
 *  Maestro exactly. It REPLACES the whole role/chart set — any role the Maestro
 *  doesn't send is dropped — so a stale local chart (a leftover role, or diverged
 *  timings) can never linger and put the cursor on the wrong line. Lands as a
 *  SEPARATE local project keyed by the Maestro's id, so it never clobbers whatever
 *  template the device had open (e.g. the seeded sample). */
export function adoptProject(
  id: string,
  title: string,
  base: Base,
  incomingRoles: Role[],
  incomingCharts: Record<string, SongObject[]>,
  focusRole?: string,
): void {
  // A join is EPHEMERAL: mirror the host's live project in memory but persist
  // nothing — the device's own stored projects stay untouched, and it never
  // piles up copies of songs it only visited. (saveJoinedCopy keeps one on demand.)
  view.ephemeral = true;
  if (id) meta.id = id;
  meta.title = title;
  meta.base = base;
  // Replace roles wholesale (drop any the Maestro didn't send).
  roles.length = 0;
  for (const r of incomingRoles) roles.push({ ...r });
  // Replace charts wholesale.
  for (const k of Object.keys(charts)) delete charts[k];
  for (const k of Object.keys(incomingCharts)) charts[k] = incomingCharts[k];
  // Pick the role to view. If the player is already on a valid role (they chose
  // it), keep it — don't yank them when the Maestro re-syncs on someone else's
  // join. Otherwise (a fresh join) follow the Maestro's focus role so this device
  // shows the SAME part/line as the Maestro, not a default first role.
  if (!roles.some((r) => r.id === view.roleId)) {
    const focus = focusRole && roles.some((r) => r.id === focusRole) ? focusRole : undefined;
    view.roleId = focus ?? roles[0]?.id ?? '';
  }
  // Not in the project list / no setLastOpened, but DO stash it in the resume
  // cache so a reload (iOS lock, pull-to-refresh) re-hydrates this chart instantly
  // instead of a blank screen while the socket reconnects.
  writeJoined(currentProject());
}

/** Persist the currently-joined (ephemeral) session as a real local project under
 *  a fresh id, so the user can keep practising it offline. Leaves ephemeral mode,
 *  so further host updates then save to this copy too. Returns the new id. */
export function saveJoinedCopy(): string {
  const id = uuid();
  meta.id = id;
  view.ephemeral = false;
  saveProject(currentProject());
  setLastOpened(id);
  return id;
}

/** Apply a chart (local edit or distributed). Auto-registers an unknown Role so
 *  a handed-off part shows up in everyone's Role list. */
export function setChart(roleId: string, objects: SongObject[]): void {
  if (!roles.some((r) => r.id === roleId)) {
    roles.push({ id: roleId, kind: 'other', label: roleId });
  }
  charts[roleId] = objects;
  // If the current selection is gone (e.g. right after adopting a joined song
  // cleared the old roles), land on the first role we receive so the chart shows.
  if (!roles.some((r) => r.id === view.roleId)) view.roleId = roleId;
  save();
}

/** Reload the active project from storage (discards unsaved in-memory state). */
export function resetProject(): void {
  location.reload();
}

/** Download the active arrangement as a .band.json project file. */
export function saveProjectFile(): void {
  const blob = new Blob([JSON.stringify(currentProject(), null, 2)], { type: 'application/json' });
  download(blob, slug(meta.title) + '.band.json');
}

/** Open a project or bundle file: import as a NEW project (never clobbering an
 *  existing one), then reload into it. A .band.json is text-only — any media must
 *  be re-attached on the device that needs it; a .bandpack carries its media. */
export async function openProjectFile(file: File): Promise<void> {
  const text = await file.text();
  const id = looksLikeBundle(text) ? await importBundle(text) : importProjectFromText(text);
  setLastOpened(id);
  const sp = new URLSearchParams(location.search);
  sp.set('project', id);
  location.search = sp.toString();
}
