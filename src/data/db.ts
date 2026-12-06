/**
 * IndexedDB storage (Dexie) for Klavio.
 *
 * Tables
 *   songs    'id, updatedAt, dirty'                       Song metadata + packed notes
 *   progress 'songId, updatedAt, dirty'                   SongProgress per song
 *   sessions 'id, songId, startedAt, updatedAt, dirty'    PracticeSessionLog
 *   kv       'key'                                        settings + sync/meta values
 *
 * Soft-deleted songs keep `deleted: true` (tombstones for sync). Booleans are not valid
 * IndexedDB keys, so `deleted` is filtered in memory rather than indexed.
 *
 * Notes are stored "packed" (columnar typed arrays) instead of as an array of objects: a
 * structured clone of a typed array is a single memcpy and takes ~3x less disk than thousands
 * of small objects with repeated property names. Packing is lossless (Float64 for times and
 * velocity). Notes that don't fit the packed shape (unknown extra fields, ids that differ from
 * the array index, ...) are stored as-is so nothing is ever lost.
 *
 * Hydrated Song objects are cached per record revision, so repeated reads return the same
 * object (cheap re-renders, stable WeakMap keys in the UI). Treat returned songs as immutable.
 */
import Dexie, { type Table } from 'dexie';
import type { NoteEvent, PracticeSessionLog, Song, SongProgress } from '../core/types';

/** 0 = in sync, 1 = needs upload, 2 = rejected by the server (retried after the next local edit). */
export type Dirty = 0 | 1 | 2;

export interface PackedNotes {
  n: number;
  /** [start, dur, vel] per note. */
  f: Float64Array;
  /** [midi, hand (0 = L, 1 = R), finger (0 = none)] per note. */
  b: Uint8Array;
}

export interface StoredSong extends Omit<Song, 'notes'> {
  notesPacked?: PackedNotes;
  notesRaw?: NoteEvent[];
  /** Unique per written version; used to validate the hydration cache. */
  rev: string;
  dirty: Dirty;
  /** Built-in songs: content hash of the shipped version this record was created from. */
  builtinHash?: string;
  /** Built-in songs: time of the last user change of favorite/deleted (sync clock for flags). */
  flagsAt?: number;
}

export interface StoredProgress extends SongProgress {
  dirty: Dirty;
}

export interface StoredSession extends PracticeSessionLog {
  dirty: Dirty;
}

export interface KvRow {
  key: string;
  value: unknown;
  updatedAt?: number;
  dirty?: Dirty;
}

export class KlavioDB extends Dexie {
  songs!: Table<StoredSong, string>;
  progress!: Table<StoredProgress, string>;
  sessions!: Table<StoredSession, string>;
  kv!: Table<KvRow, string>;

  constructor(name = 'klavio', opts?: DexieBackendOptions) {
    super(name, opts);
    this.version(1).stores({
      songs: 'id, updatedAt, dirty',
      progress: 'songId, updatedAt, dirty',
      sessions: 'id, songId, startedAt, updatedAt, dirty',
      kv: 'key',
    });
  }
}

let instance: KlavioDB | null = null;

type DexieBackendOptions = { indexedDB: IDBFactory; IDBKeyRange: typeof IDBKeyRange };
let backend: DexieBackendOptions | undefined;
export let storageMode: 'persistent' | 'memory' = 'persistent';

/** True when the browser offers a working IndexedDB (sandboxed frames and some private modes don't). */
async function probeIndexedDb(timeoutMs = 2500): Promise<boolean> {
  try {
    if (typeof indexedDB === 'undefined' || !indexedDB) return false;
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open('klavio-probe', 1);
      } catch {
        clearTimeout(timer);
        resolve(false);
        return;
      }
      req.onsuccess = () => {
        clearTimeout(timer);
        try {
          req.result.close();
        } catch {
          /* ignore */
        }
        resolve(true);
      };
      req.onerror = () => {
        clearTimeout(timer);
        resolve(false);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
  } catch {
    return false;
  }
}

/**
 * Call once at start-up before the first query. Falls back to an in-memory IndexedDB
 * (fake-indexeddb) so the app still works where persistent storage is unavailable.
 */
export async function prepareStorage(): Promise<'persistent' | 'memory'> {
  if (instance) return storageMode;
  if (!(await probeIndexedDb())) {
    const m = await import('fake-indexeddb');
    backend = { indexedDB: m.indexedDB as unknown as IDBFactory, IDBKeyRange: m.IDBKeyRange as unknown as typeof IDBKeyRange };
    storageMode = 'memory';
  }
  return storageMode;
}

/** The shared database (opened lazily on first query). */
export function getDb(): KlavioDB {
  if (!instance) instance = new KlavioDB('klavio', backend);
  return instance;
}

// ------------------------------------------------------------------ revisions

let revCounter = 0;
/** A process-unique revision id for a newly written record version. */
export function newRev(): string {
  revCounter = (revCounter + 1) % 0x7fffffff;
  return `${Date.now().toString(36)}.${revCounter.toString(36)}.${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
}

// ------------------------------------------------------------------ note packing

const NOTE_KEYS = new Set(['id', 'midi', 'start', 'dur', 'vel', 'hand', 'finger']);

function canPack(notes: readonly NoteEvent[]): boolean {
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i] as unknown as Record<string, unknown>;
    if (!n || typeof n !== 'object') return false;
    for (const k in n) if (!NOTE_KEYS.has(k)) return false;
    if (n.id !== i) return false;
    const midi = n.midi;
    if (typeof midi !== 'number' || !Number.isInteger(midi) || midi < 0 || midi > 255) return false;
    if (typeof n.start !== 'number' || typeof n.dur !== 'number' || typeof n.vel !== 'number') return false;
    if (n.hand !== 'L' && n.hand !== 'R') return false;
    const f = n.finger;
    if (f !== undefined && (typeof f !== 'number' || !Number.isInteger(f) || f < 1 || f > 255)) return false;
    if ('finger' in n && f === undefined) return false; // explicit undefined key: keep exact shape
  }
  return true;
}

export function packNotes(notes: readonly NoteEvent[]): PackedNotes {
  const n = notes.length;
  const f = new Float64Array(n * 3);
  const b = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const note = notes[i];
    f[i * 3] = note.start;
    f[i * 3 + 1] = note.dur;
    f[i * 3 + 2] = note.vel;
    b[i * 3] = note.midi;
    b[i * 3 + 1] = note.hand === 'L' ? 0 : 1;
    b[i * 3 + 2] = note.finger ?? 0;
  }
  return { n, f, b };
}

export function unpackNotes(p: PackedNotes): NoteEvent[] {
  const { n, f, b } = p;
  const out: NoteEvent[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const note: NoteEvent = {
      id: i,
      midi: b[i * 3],
      start: f[i * 3],
      dur: f[i * 3 + 1],
      vel: f[i * 3 + 2],
      hand: b[i * 3 + 1] === 0 ? 'L' : 'R',
    };
    const finger = b[i * 3 + 2];
    if (finger > 0) note.finger = finger;
    out[i] = note;
  }
  return out;
}

const INTERNAL_KEYS = ['notesPacked', 'notesRaw', 'rev', 'dirty', 'builtinHash', 'flagsAt'] as const;

/** Build a storage record for a song (does not touch the database). */
export function toStoredSong(
  song: Song,
  extra: { dirty: Dirty; builtinHash?: string; flagsAt?: number },
): StoredSong {
  const { notes, ...meta } = song;
  const base = { ...meta } as Record<string, unknown>;
  // Never persist stray internal keys a caller may have copied over.
  for (const k of INTERNAL_KEYS) delete base[k];
  const rec = base as unknown as StoredSong;
  rec.rev = newRev();
  rec.dirty = extra.dirty;
  if (extra.builtinHash !== undefined) rec.builtinHash = extra.builtinHash;
  if (extra.flagsAt !== undefined) rec.flagsAt = extra.flagsAt;
  const list = Array.isArray(notes) ? notes : [];
  if (canPack(list)) rec.notesPacked = packNotes(list);
  else rec.notesRaw = list.map((n) => ({ ...n }));
  return rec;
}

// ------------------------------------------------------------------ hydration cache

const songCache = new Map<string, { rev: string; song: Song }>();

/** Convert a stored record to a Song (cached per revision). */
export function hydrateSong(rec: StoredSong): Song {
  const hit = songCache.get(rec.id);
  if (hit && hit.rev === rec.rev) return hit.song;
  const { notesPacked, notesRaw, ...rest } = rec;
  const meta = { ...rest } as Record<string, unknown>;
  for (const k of INTERNAL_KEYS) delete meta[k];
  const notes = notesPacked ? unpackNotes(notesPacked) : Array.isArray(notesRaw) ? notesRaw : [];
  const song = { ...(meta as Omit<Song, 'notes'>), notes } as Song;
  songCache.set(rec.id, { rev: rec.rev, song });
  return song;
}

export function dropCachedSong(id: string): void {
  songCache.delete(id);
}

export function clearSongCache(): void {
  songCache.clear();
}

/** Number of notes in a stored record without hydrating it. */
export function storedNoteCount(rec: StoredSong): number {
  return rec.notesPacked ? rec.notesPacked.n : Array.isArray(rec.notesRaw) ? rec.notesRaw.length : 0;
}

// ------------------------------------------------------------------ kv keys

/** kv row holding the user's settings: value = Partial<AppSettings>, updatedAt = synced-keys clock. */
export const KV_SETTINGS = 'settings';
/** kv row: remote flags of built-in songs that are not installed locally yet (Record<id, BuiltinFlags>). */
export const KV_BUILTIN_FLAGS = 'builtinFlags';
/** kv row: uid whose cloud copy the local data was last merged into. */
export const KV_SYNC_UID = 'sync:uid';
/** kv row: true after an explicit sign-out (suppresses automatic anonymous sign-in). */
export const KV_SIGNED_OUT = 'sync:signedOut';
