// IndexedDB-backed media store. Big audio/video blobs live here — NOT localStorage,
// which caps at ~5MB of strings. A 100MB file is a single `put` (the Blob is stored
// by reference, no base64), and reading it back yields a Blob we wrap in an object
// URL so the <audio>/<video> element streams it from disk.
//
// Records are keyed by project id + a SLOT. The 'song' slot is the project's shared
// recording (keyed by the bare project id, so every pre-slot record keeps working);
// the 'ref' slot is a device-local personal "play-along" reference video that sits
// beside the song without replacing it. Only the Maestro device needs the song;
// players follow the clock + text (and may keep their own 'ref' to practise along).

const DB_NAME = 'bandassemble';
const STORE = 'media';
const VERSION = 1;

/** Which media a record holds: the shared song, or a device-local reference video. */
export type MediaSlot = 'song' | 'ref';

/** The IndexedDB key for a (project, slot). 'song' keeps the bare project id for
 *  backward compatibility with records written before slots existed. */
function mediaKey(projectId: string, slot: MediaSlot): string {
  return slot === 'song' ? projectId : `${projectId}::${slot}`;
}

export interface MediaMeta {
  name: string;
  type: string; // MIME, e.g. "audio/mpeg" or "video/mp4"
  durationSec: number;
  size: number;
}
interface MediaRecord extends MediaMeta {
  blob: Blob;
}

let dbp: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
  return dbp;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

/** Probe duration (and confirm it decodes) off a throwaway media element. */
function probeDuration(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement(blob.type.startsWith('video/') ? 'video' : 'audio');
    const url = URL.createObjectURL(blob);
    const done = (d: number) => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(d) && d > 0 ? d : 0);
    };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    el.src = url;
  });
}

/** Store a project's media in a slot (overwriting any existing); returns metadata. */
export async function putMedia(projectId: string, file: File, slot: MediaSlot = 'song'): Promise<MediaMeta> {
  const durationSec = await probeDuration(file);
  const rec: MediaRecord = {
    blob: file,
    name: file.name,
    type: file.type || 'application/octet-stream',
    durationSec,
    size: file.size,
  };
  await tx('readwrite', (s) => s.put(rec, mediaKey(projectId, slot)));
  return { name: rec.name, type: rec.type, durationSec, size: rec.size };
}

async function getRecord(projectId: string, slot: MediaSlot): Promise<MediaRecord | null> {
  try {
    const rec = await tx<MediaRecord | undefined>('readonly', (s) => s.get(mediaKey(projectId, slot)));
    return rec ?? null;
  } catch {
    return null;
  }
}

/** Store a media blob with already-known metadata (no duration probe). Used when
 *  importing a .bandpack, where the duration travelled with the bundle. */
export async function putMediaBlob(
  projectId: string,
  blob: Blob,
  meta: MediaMeta,
  slot: MediaSlot = 'song',
): Promise<void> {
  const rec: MediaRecord = { blob, ...meta };
  await tx('readwrite', (s) => s.put(rec, mediaKey(projectId, slot)));
}

/** The raw blob + metadata for a project's media, or null. For export/bundling. */
export async function getMediaBlob(
  projectId: string,
  slot: MediaSlot = 'song',
): Promise<{ blob: Blob; meta: MediaMeta } | null> {
  const rec = await getRecord(projectId, slot);
  if (!rec) return null;
  const { blob, ...meta } = rec;
  return { blob, meta };
}

/** Object URL for a project's media (the CALLER must revokeObjectURL), or null. */
export async function getMediaUrl(
  projectId: string,
  slot: MediaSlot = 'song',
): Promise<{ url: string; meta: MediaMeta } | null> {
  const rec = await getRecord(projectId, slot);
  if (!rec) return null;
  const { blob, ...meta } = rec;
  return { url: URL.createObjectURL(blob), meta };
}

export async function hasMedia(projectId: string, slot: MediaSlot = 'song'): Promise<boolean> {
  try {
    const n = await tx<number>('readonly', (s) => s.count(mediaKey(projectId, slot)));
    return n > 0;
  } catch {
    return false;
  }
}

export async function deleteMedia(projectId: string, slot: MediaSlot = 'song'): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(mediaKey(projectId, slot)));
  } catch {
    /* ignore */
  }
}

/** Ask the browser to keep our storage (don't evict under disk pressure). */
export async function requestPersist(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch {
    /* ignore */
  }
  return false;
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
    }
  } catch {
    /* ignore */
  }
  return null;
}
