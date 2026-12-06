/**
 * Repository API used by the UI. All persistence goes through here (IndexedDB via Dexie);
 * cloud sync (sync.ts) picks up the records marked dirty by these functions.
 *
 * Returned Song objects are shared, cached instances: treat them as immutable.
 */
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type NoteEvent,
  type PracticeSessionLog,
  type Song,
  type SongProgress,
  type StepResult,
  type StepKey,
} from '../core/types';
import { bumpTime, now } from './clock';
import {
  KV_BUILTIN_FLAGS,
  KV_SETTINGS,
  clearSongCache,
  dropCachedSong,
  getDb,
  hydrateSong,
  newRev,
  toStoredSong,
  type StoredProgress,
  type StoredSession,
  type StoredSong,
} from './db';
import { emitChange } from './events';
import { isBetterResult, SYNCED_SETTING_KEYS, type BuiltinFlags } from './merge';
import { computeStats, isSongMastered, type Stats } from './stats';

export { subscribe } from './events';
export type { DataChange, DataTable, ChangeOrigin } from './events';
export type { Stats } from './stats';
export { setClock } from './clock';

const MAX_ID_LENGTH = 300;

function assertId(id: unknown, what: string): asserts id is string {
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH) {
    throw new TypeError(`Invalid ${what} id`);
  }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function emptyProgress(songId: string): SongProgress {
  return { songId, best: {}, lastPlayedAt: 0, totalPracticeSec: 0, playCount: 0, updatedAt: 0 };
}

function stripProgress(p: StoredProgress): SongProgress {
  const { dirty: _d, ...rest } = p;
  return rest;
}

function stripSession(s: StoredSession): PracticeSessionLog {
  const { dirty: _d, ...rest } = s;
  return rest;
}

// ------------------------------------------------------------------ songs

/** All songs that are not deleted, most recently updated first. */
export async function listSongs(): Promise<Song[]> {
  const recs = await getDb().songs.toArray();
  const songs = recs.filter((r) => !r.deleted).map(hydrateSong);
  songs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.title.localeCompare(b.title));
  return songs;
}

/** A song by id, or null when it does not exist or was deleted. */
export async function getSong(id: string): Promise<Song | null> {
  if (typeof id !== 'string' || !id) return null;
  const rec = await getDb().songs.get(id);
  return rec && !rec.deleted ? hydrateSong(rec) : null;
}

function validateSong(song: Song): void {
  if (!song || typeof song !== 'object') throw new TypeError('Song must be an object');
  assertId(song.id, 'song');
  if (typeof song.title !== 'string') throw new TypeError('Song title must be a string');
  if (!Array.isArray(song.notes)) throw new TypeError('Song notes must be an array');
}

/**
 * Create or update a song. Sets updatedAt (and createdAt for new songs) and marks it for upload.
 * Saving a song clears a previous soft delete. Returns the stored song.
 */
export async function saveSong(song: Song): Promise<Song> {
  validateSong(song);
  const db = getDb();
  const saved = await db.transaction('rw', db.songs, async () => {
    const prev = await db.songs.get(song.id);
    const t = bumpTime(Math.max(prev?.updatedAt ?? 0, finite(song.updatedAt) ? song.updatedAt : 0));
    const favorite = song.favorite ?? prev?.favorite ?? false;
    const deleted = song.deleted ?? false;
    const createdAt = prev?.createdAt || (finite(song.createdAt) && song.createdAt > 0 ? song.createdAt : t);
    const next: Song = { ...song, createdAt, updatedAt: t, favorite, deleted };
    let rec: StoredSong;
    if (song.source === 'builtin' && prev?.source === 'builtin') {
      // Built-in songs are not uploaded; only their user flags sync (with their own clock).
      const flagsChanged = !!prev.favorite !== favorite || !!prev.deleted !== deleted;
      rec = toStoredSong(next, {
        dirty: flagsChanged ? 1 : prev.dirty,
        builtinHash: prev.builtinHash,
        flagsAt: flagsChanged ? bumpTime(prev.flagsAt) : prev.flagsAt,
      });
    } else {
      rec = toStoredSong(next, { dirty: 1 });
    }
    await db.songs.put(rec);
    return rec;
  });
  dropCachedSong(saved.id);
  emitChange('songs', saved.id);
  return hydrateSong(saved);
}

/** Soft-delete a song (keeps a tombstone so the delete reaches other devices). */
export async function deleteSong(id: string): Promise<void> {
  assertId(id, 'song');
  const db = getDb();
  const changed = await db.transaction('rw', db.songs, async () => {
    const prev = await db.songs.get(id);
    if (!prev || prev.deleted) return false;
    const t = bumpTime(prev.updatedAt);
    if (prev.source === 'builtin') {
      await db.songs.put({ ...prev, deleted: true, updatedAt: t, flagsAt: bumpTime(prev.flagsAt), dirty: 1, rev: newRev() });
    } else {
      // User songs: drop the notes to reclaim space; the tombstone only needs identity + time.
      const song = hydrateSong(prev);
      const tomb = toStoredSong({ ...song, notes: [], deleted: true, updatedAt: t }, { dirty: 1 });
      await db.songs.put(tomb);
    }
    return true;
  });
  if (changed) {
    dropCachedSong(id);
    emitChange('songs', id);
  }
}

/**
 * Read-modify-write of the favorite flag in ONE transaction, so rapid repeated taps (or two
 * tabs) never act on a stale value. Returns the resulting flag.
 */
async function updateFavorite(id: string, decide: (current: boolean) => boolean): Promise<boolean> {
  assertId(id, 'song');
  const db = getDb();
  const res = await db.transaction('rw', db.songs, async () => {
    const prev = await db.songs.get(id);
    if (!prev || prev.deleted) throw new Error(`Song ${id} not found`);
    const favorite = decide(!!prev.favorite);
    if (!!prev.favorite === favorite) return { favorite, changed: false };
    const rec: StoredSong = { ...prev, favorite, updatedAt: bumpTime(prev.updatedAt), dirty: 1, rev: newRev() };
    if (prev.source === 'builtin') rec.flagsAt = bumpTime(prev.flagsAt);
    await db.songs.put(rec);
    return { favorite, changed: true };
  });
  if (res.changed) {
    dropCachedSong(id);
    emitChange('songs', id);
  }
  return res.favorite;
}

/** Set the favorite flag explicitly. */
export async function setFavorite(id: string, favorite: boolean): Promise<void> {
  await updateFavorite(id, () => !!favorite);
}

/** Flip the favorite flag; returns the new value. */
export async function toggleFavorite(id: string): Promise<boolean> {
  return updateFavorite(id, (current) => !current);
}

// ------------------------------------------------------------------ progress

export async function getProgress(songId: string): Promise<SongProgress | null> {
  if (typeof songId !== 'string' || !songId) return null;
  const rec = await getDb().progress.get(songId);
  return rec ? stripProgress(rec) : null;
}

/** Progress of every song (including songs that were deleted). */
export async function listProgress(): Promise<SongProgress[]> {
  const recs = await getDb().progress.toArray();
  return recs.map(stripProgress);
}

async function updateProgress(songId: string, fn: (p: SongProgress) => SongProgress | null): Promise<SongProgress> {
  assertId(songId, 'song');
  const db = getDb();
  const out = await db.transaction('rw', db.progress, async () => {
    const prev = await db.progress.get(songId);
    const base = prev ? stripProgress(prev) : emptyProgress(songId);
    const next = fn({ ...base, best: { ...base.best } });
    if (!next) return { p: base, changed: false };
    const rec: StoredProgress = { ...next, songId, updatedAt: bumpTime(prev?.updatedAt), dirty: 1 };
    await db.progress.put(rec);
    return { p: stripProgress(rec), changed: true };
  });
  if (out.changed) emitChange('progress', songId);
  return out.p;
}

function sanitizeResult(r: StepResult): StepResult {
  if (!r || typeof r !== 'object') throw new TypeError('Step result must be an object');
  const stars = Math.max(0, Math.min(3, Math.round(finite(r.stars) ? r.stars : 0))) as StepResult['stars'];
  return {
    stars,
    accuracy: finite(r.accuracy) ? Math.max(0, Math.min(1, r.accuracy)) : 0,
    score: finite(r.score) ? r.score : 0,
    at: finite(r.at) && r.at > 0 ? r.at : now(),
  };
}

/**
 * Record the outcome of one practice step: keeps the best result per step (by score), bumps
 * playCount and lastPlayedAt.
 */
export async function recordStepResult(songId: string, stepKey: StepKey, result: StepResult): Promise<SongProgress> {
  if (typeof stepKey !== 'string' || !stepKey || stepKey.length > 500) throw new TypeError('Invalid step key');
  const r = sanitizeResult(result);
  return updateProgress(songId, (p) => {
    if (isBetterResult(r, p.best[stepKey])) p.best[stepKey] = r;
    p.playCount = (p.playCount || 0) + 1;
    p.lastPlayedAt = Math.max(p.lastPlayedAt || 0, r.at);
    return p;
  });
}

/** Max practice time accepted in one call (guards against bogus timer values). */
const MAX_PRACTICE_SEC_PER_CALL = 12 * 3600;

/** Add practised seconds to a song's total; also updates lastPlayedAt. */
export async function addPracticeTime(songId: string, sec: number): Promise<SongProgress> {
  if (!finite(sec) || sec <= 0) {
    assertId(songId, 'song');
    return (await getProgress(songId)) ?? emptyProgress(songId);
  }
  const add = Math.min(sec, MAX_PRACTICE_SEC_PER_CALL);
  return updateProgress(songId, (p) => {
    p.totalPracticeSec = Math.round(((p.totalPracticeSec || 0) + add) * 100) / 100;
    p.lastPlayedAt = Math.max(p.lastPlayedAt || 0, now());
    return p;
  });
}

// ------------------------------------------------------------------ sessions

/** Insert or update a practice session log (same id = same session). */
export async function logSession(log: PracticeSessionLog): Promise<PracticeSessionLog> {
  if (!log || typeof log !== 'object') throw new TypeError('Session must be an object');
  assertId(log.id, 'session');
  assertId(log.songId, 'song');
  if (!finite(log.startedAt)) throw new TypeError('Session startedAt must be a number');
  const db = getDb();
  const saved = await db.transaction('rw', db.sessions, async () => {
    const prev = await db.sessions.get(log.id);
    const rec: StoredSession = {
      ...log,
      durationSec: finite(log.durationSec) ? Math.max(0, Math.min(log.durationSec, MAX_PRACTICE_SEC_PER_CALL)) : 0,
      accuracy: finite(log.accuracy) ? Math.max(0, Math.min(1, log.accuracy)) : 0,
      speed: finite(log.speed) ? log.speed : 1,
      notesHit: finite(log.notesHit) ? log.notesHit : 0,
      notesTotal: finite(log.notesTotal) ? log.notesTotal : 0,
      updatedAt: bumpTime(prev?.updatedAt),
      dirty: 1,
    };
    await db.sessions.put(rec);
    return rec;
  });
  emitChange('sessions', saved.id);
  return stripSession(saved);
}

/** Practice sessions (optionally only those started at/after sinceMs), oldest first. */
export async function listSessions(sinceMs?: number): Promise<PracticeSessionLog[]> {
  const table = getDb().sessions;
  const recs = finite(sinceMs)
    ? await table.where('startedAt').aboveOrEqual(sinceMs).toArray()
    : await table.orderBy('startedAt').toArray();
  return recs.map(stripSession);
}

// ------------------------------------------------------------------ settings

const ENUMS: Partial<Record<keyof AppSettings, readonly string[]>> = {
  language: ['nl', 'en'],
  noteNames: ['none', 'letters', 'solfege'],
  defaultView: ['waterfall', 'staff', 'split'],
  inputMode: ['auto', 'midi', 'mic', 'touch', 'free'],
};

/** Keys that must never be copied with plain assignment (prototype pollution). */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isSettingsKey = (k: string): boolean => Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k);

/** Keep only well-typed values for known settings keys (unknown keys pass through untouched). */
export function sanitizeSettings(input: unknown): Partial<AppSettings> {
  if (!input || typeof input !== 'object') return {};
  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || UNSAFE_KEYS.has(k)) continue;
    if (!isSettingsKey(k)) {
      out[k] = v;
      continue;
    }
    const key = k as keyof AppSettings;
    const def = DEFAULT_SETTINGS[key];
    if (key === 'midiInputId') {
      if (v === null || typeof v === 'string') out[k] = v;
      continue;
    }
    if (typeof v !== typeof def) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    const allowed = ENUMS[key];
    if (allowed && !allowed.includes(v as string)) continue;
    out[k] = v;
  }
  return out as Partial<AppSettings>;
}

interface SettingsRow {
  values: Partial<AppSettings>;
  updatedAt: number;
}

async function readSettingsRow(): Promise<SettingsRow> {
  const row = await getDb().kv.get(KV_SETTINGS);
  return { values: sanitizeSettings(row?.value), updatedAt: finite(row?.updatedAt) ? row.updatedAt : 0 };
}

/** The user's settings merged over DEFAULT_SETTINGS. */
export async function getSettings(): Promise<AppSettings> {
  const row = await readSettingsRow();
  return { ...DEFAULT_SETTINGS, ...row.values };
}

/** Merge and persist a partial settings update; returns the full settings. */
export async function saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const patch = sanitizeSettings(partial);
  const db = getDb();
  const result = await db.transaction('rw', db.kv, async () => {
    const prevRow = await db.kv.get(KV_SETTINGS);
    const prevValues = sanitizeSettings(prevRow?.value);
    const prevAt = finite(prevRow?.updatedAt) ? prevRow!.updatedAt! : 0;
    const values = { ...prevValues, ...patch };
    const prevFull = { ...DEFAULT_SETTINGS, ...prevValues };
    const nextFull = { ...DEFAULT_SETTINGS, ...values };
    const syncedChanged = SYNCED_SETTING_KEYS.some((k) => prevFull[k] !== nextFull[k]);
    const anyChanged = Object.keys(patch).some((k) => (prevValues as Record<string, unknown>)[k] !== (patch as Record<string, unknown>)[k]);
    if (anyChanged) {
      await db.kv.put({
        key: KV_SETTINGS,
        value: values,
        updatedAt: syncedChanged ? bumpTime(prevAt) : prevAt,
        dirty: syncedChanged ? 1 : (prevRow?.dirty ?? 0),
      });
    }
    return { full: nextFull, anyChanged };
  });
  if (result.anyChanged) emitChange('settings', 'settings');
  return result.full;
}

// ------------------------------------------------------------------ stats

export interface StatsOptions {
  /** Override "now" (defaults to the injectable clock). */
  now?: number;
  /** Custom mastery rule (default: 3 stars on a whole-song, both-hands play step). */
  isMastered?: (p: SongProgress) => boolean;
}

export async function stats(opts: StatsOptions = {}): Promise<Stats> {
  const db = getDb();
  const [sessions, progress] = await Promise.all([db.sessions.toArray(), db.progress.toArray()]);
  // Only mastered songs need an existence check: fetch just those records instead of the whole
  // library (song records carry all notes, and stats are recomputed after every practice run).
  const isMastered = opts.isMastered ?? isSongMastered;
  const candidates = progress.filter((p) => isMastered(p)).map((p) => p.songId);
  const recs = candidates.length ? await db.songs.bulkGet(candidates) : [];
  const live = new Set<string>();
  for (const r of recs) if (r && !r.deleted) live.add(r.id);
  return computeStats({
    sessions,
    progress,
    liveSongIds: live,
    now: opts.now ?? now(),
    isMastered,
  });
}

// ------------------------------------------------------------------ built-in songs

/** Fast 53-bit content hash of a song's musical content and metadata (not user flags/times). */
export function songContentHash(song: Song): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
  };
  const mixNum = (x: number) => {
    const v = Number.isFinite(x) ? Math.round(x * 1e6) : 0x7ff;
    const lo = v | 0;
    const hi = Math.floor(v / 4294967296) | 0;
    h1 = Math.imul(h1 ^ lo, 2654435761);
    h2 = Math.imul(h2 ^ lo, 1597334677);
    h1 = Math.imul(h1 ^ hi, 2246822507);
    h2 = Math.imul(h2 ^ hi, 3266489909);
  };
  const { notes, createdAt: _c, updatedAt: _u, favorite: _f, deleted: _d, ...meta } = song;
  mixStr(JSON.stringify(meta));
  const list: readonly NoteEvent[] = Array.isArray(notes) ? notes : [];
  mixNum(list.length);
  for (const n of list) {
    mixNum(n.midi);
    mixNum(n.start);
    mixNum(n.dur);
    mixNum(n.vel);
    mixStr(n.hand);
    mixNum(n.finger ?? 0);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export interface BuiltinSyncResult {
  added: number;
  updated: number;
  removed: number;
}

/**
 * Install/upgrade the built-in song library. New songs are added; songs whose shipped content
 * changed are replaced while keeping the user's favorite/deleted flags; built-in songs that are
 * no longer shipped are removed (their progress is kept). User songs are never touched.
 */
export async function ensureBuiltinSongs(loader: () => Song[] | Promise<Song[]>): Promise<BuiltinSyncResult> {
  const shippedRaw = await loader();
  if (!Array.isArray(shippedRaw)) throw new TypeError('Built-in song loader must return an array');
  const shipped: { song: Song; hash: string }[] = [];
  const seen = new Set<string>();
  for (const s of shippedRaw) {
    try {
      validateSong(s);
    } catch (e) {
      console.warn('skipping invalid built-in song', s?.id, e);
      continue;
    }
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const song: Song = { ...s, source: 'builtin' };
    shipped.push({ song, hash: songContentHash(song) });
  }

  const db = getDb();
  const changedIds: string[] = [];
  const result = await db.transaction('rw', db.songs, db.kv, async () => {
    const res: BuiltinSyncResult = { added: 0, updated: 0, removed: 0 };
    const existing = await db.songs.bulkGet(shipped.map((x) => x.song.id));
    const stashRow = await db.kv.get(KV_BUILTIN_FLAGS);
    const stash = { ...((stashRow?.value as Record<string, BuiltinFlags> | undefined) ?? {}) };
    let stashChanged = false;
    const puts: StoredSong[] = [];

    shipped.forEach(({ song, hash }, i) => {
      const ex = existing[i];
      if (!ex) {
        const flags = stash[song.id];
        if (flags) {
          delete stash[song.id];
          stashChanged = true;
        }
        const t = now();
        puts.push(
          toStoredSong(
            {
              ...song,
              favorite: flags ? flags.favorite : !!song.favorite,
              deleted: flags ? flags.deleted : false,
              createdAt: finite(song.createdAt) && song.createdAt > 0 ? song.createdAt : t,
              updatedAt: finite(song.updatedAt) && song.updatedAt > 0 ? song.updatedAt : 0,
            },
            { dirty: 0, builtinHash: hash, flagsAt: flags ? flags.updatedAt : 0 },
          ),
        );
        res.added++;
      } else if (ex.source !== 'builtin') {
        console.warn(`built-in song id ${song.id} collides with a user song; keeping the user song`);
      } else if (ex.builtinHash !== hash) {
        puts.push(
          toStoredSong(
            {
              ...song,
              favorite: !!ex.favorite,
              deleted: !!ex.deleted,
              createdAt: ex.createdAt,
              updatedAt: ex.updatedAt,
            },
            { dirty: ex.dirty, builtinHash: hash, flagsAt: ex.flagsAt ?? 0 },
          ),
        );
        res.updated++;
      }
    });
    if (puts.length) await db.songs.bulkPut(puts);
    for (const p of puts) changedIds.push(p.id);

    // Remove built-ins that are no longer shipped (only when the loader actually returned songs,
    // so a failing loader can never wipe the library).
    if (shipped.length > 0) {
      const stale = await db.songs.filter((r) => r.source === 'builtin' && !seen.has(r.id)).primaryKeys();
      if (stale.length) {
        await db.songs.bulkDelete(stale);
        res.removed = stale.length;
        changedIds.push(...stale);
      }
    }
    if (stashChanged) await db.kv.put({ key: KV_BUILTIN_FLAGS, value: stash });
    return res;
  });
  for (const id of changedIds) dropCachedSong(id);
  if (changedIds.length) emitChange('songs', changedIds.length === 1 ? changedIds[0] : '*');
  return result;
}

// ------------------------------------------------------------------ maintenance

/** Erase all local data (songs, progress, sessions, settings, sync state). */
export async function resetLocalData(): Promise<void> {
  const db = getDb();
  await db.transaction('rw', [db.songs, db.progress, db.sessions, db.kv], async () => {
    await Promise.all([db.songs.clear(), db.progress.clear(), db.sessions.clear(), db.kv.clear()]);
  });
  clearSongCache();
  emitChange('songs', '*');
  emitChange('progress', '*');
  emitChange('sessions', '*');
  emitChange('settings', 'settings');
}
