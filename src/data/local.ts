/**
 * Local-store operations used by the sync engine (not by the UI): reading records that need
 * upload, clearing/setting dirty flags, and applying remote versions with the merge rules.
 */
import type { PracticeSessionLog, Song, SongProgress } from '../core/types';
import { bumpTime } from './clock';
import {
  KV_BUILTIN_FLAGS,
  KV_SETTINGS,
  dropCachedSong,
  getDb,
  hydrateSong,
  newRev,
  toStoredSong,
  type Dirty,
  type StoredProgress,
  type StoredSession,
  type StoredSong,
} from './db';
import { emitChange } from './events';
import {
  mergeBuiltinFlags,
  mergeProgress,
  mergeRecords,
  mergeSettings,
  pickSyncedSettings,
  type BuiltinFlags,
  type SettingsVersion,
} from './merge';
import { getSettings, sanitizeSettings } from './repo';

export type SyncTable = 'songs' | 'progress' | 'sessions';

/** Result of applying one remote record locally. */
export interface ApplyResult {
  /** Local data changed (UI was notified). */
  changed: boolean;
  /** The local version is newer/merged and must be uploaded (already marked dirty). */
  needsPush: boolean;
}

const NONE: ApplyResult = { changed: false, needsPush: false };

// ------------------------------------------------------------------ kv

export async function getKv<T>(key: string): Promise<T | undefined> {
  const row = await getDb().kv.get(key);
  return row?.value as T | undefined;
}

export async function setKv(key: string, value: unknown): Promise<void> {
  await getDb().kv.put({ key, value });
}

export async function deleteKv(key: string): Promise<void> {
  await getDb().kv.delete(key);
}

// ------------------------------------------------------------------ dirty records

export async function getDirtySongs(): Promise<StoredSong[]> {
  return getDb().songs.where('dirty').equals(1).toArray();
}

export async function getDirtyProgress(): Promise<StoredProgress[]> {
  return getDb().progress.where('dirty').equals(1).toArray();
}

export async function getDirtySessions(): Promise<StoredSession[]> {
  return getDb().sessions.where('dirty').equals(1).toArray();
}

/** The synced part of the settings if it needs upload, else null. */
export async function getDirtySettings(): Promise<SettingsVersion | null> {
  const row = await getDb().kv.get(KV_SETTINGS);
  if (!row || row.dirty !== 1) return null;
  const full = await getSettings();
  return { values: pickSyncedSettings(full), updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0 };
}

export async function countDirty(): Promise<number> {
  const db = getDb();
  const [a, b, c, s] = await Promise.all([
    db.songs.where('dirty').equals(1).count(),
    db.progress.where('dirty').equals(1).count(),
    db.sessions.where('dirty').equals(1).count(),
    db.kv.get(KV_SETTINGS),
  ]);
  return a + b + c + (s?.dirty === 1 ? 1 : 0);
}

/**
 * After an upload: set the dirty flag of a record to `to` (0 = synced, 2 = rejected) but only if
 * it still is the version that was uploaded (songs: same rev; others: same updatedAt).
 */
export async function settleDirty(table: SyncTable | 'settings', id: string, version: string | number, to: Dirty): Promise<void> {
  const db = getDb();
  if (table === 'settings') {
    await db.transaction('rw', db.kv, async () => {
      const row = await db.kv.get(KV_SETTINGS);
      if (row && row.updatedAt === version && row.dirty === 1) await db.kv.put({ ...row, dirty: to });
    });
    return;
  }
  if (table === 'songs') {
    await db.transaction('rw', db.songs, async () => {
      const rec = await db.songs.get(id);
      if (rec && rec.rev === version && rec.dirty === 1) await db.songs.update(id, { dirty: to });
    });
    return;
  }
  const t = table === 'progress' ? db.progress : db.sessions;
  await db.transaction('rw', t, async () => {
    const rec = await t.get(id);
    if (rec && rec.updatedAt === version && rec.dirty === 1) await t.update(id, { dirty: to });
  });
}

function songNeedsUpload(r: StoredSong): boolean {
  return r.source === 'builtin' ? (r.flagsAt ?? 0) > 0 : true;
}

/**
 * Mark every local record for upload (used when the local data is merged into an account for
 * the first time). Upload still goes through last-writer-wins, so newer cloud data is kept.
 */
export async function markAllDirty(): Promise<void> {
  const db = getDb();
  await db.transaction('rw', [db.songs, db.progress, db.sessions, db.kv], async () => {
    await db.songs.filter((r) => r.dirty !== 1 && songNeedsUpload(r)).modify({ dirty: 1 });
    await db.progress.filter((r) => r.dirty !== 1).modify({ dirty: 1 });
    await db.sessions.filter((r) => r.dirty !== 1).modify({ dirty: 1 });
    const row = await db.kv.get(KV_SETTINGS);
    if (row && row.dirty !== 1) await db.kv.put({ ...row, dirty: 1 });
  });
}

/**
 * Give records the server refused earlier (dirty = 2) another upload attempt. Called once per
 * collection when a session's initial sync completes, so a cause that has since been fixed
 * (e.g. security rules deployed or corrected) does not leave them unsynced forever.
 */
export async function markParkedDirty(table: SyncTable | 'settings'): Promise<number> {
  const db = getDb();
  if (table === 'settings') {
    return db.transaction('rw', db.kv, async () => {
      const row = await db.kv.get(KV_SETTINGS);
      if (!row || row.dirty !== 2) return 0;
      await db.kv.put({ ...row, dirty: 1 });
      return 1;
    });
  }
  const t = table === 'songs' ? db.songs : table === 'progress' ? db.progress : db.sessions;
  return (t as typeof db.sessions).where('dirty').equals(2).modify({ dirty: 1 });
}

/**
 * Mark local records that the cloud does not have (ids missing from a complete remote listing)
 * for upload. Returns how many were marked.
 */
export async function markMissingDirty(table: SyncTable, remoteIds: ReadonlySet<string>): Promise<number> {
  const db = getDb();
  return db.transaction('rw', db.songs, db.progress, db.sessions, async () => {
    if (table === 'songs') {
      return db.songs.filter((r) => r.dirty === 0 && !remoteIds.has(r.id) && songNeedsUpload(r)).modify({ dirty: 1 });
    }
    if (table === 'progress') {
      return db.progress.filter((r) => r.dirty === 0 && !remoteIds.has(r.songId)).modify({ dirty: 1 });
    }
    return db.sessions.filter((r) => r.dirty === 0 && !remoteIds.has(r.id)).modify({ dirty: 1 });
  });
}

// ------------------------------------------------------------------ songs

export interface LocalSongVersion {
  builtin: boolean;
  updatedAt: number;
  flagsAt: number;
  deleted: boolean;
}

/** Cheap version info for deciding whether a remote song must be downloaded/decoded. */
export async function getSongVersion(id: string): Promise<LocalSongVersion | null> {
  const r = await getDb().songs.get(id);
  if (!r) return null;
  return { builtin: r.source === 'builtin', updatedAt: r.updatedAt || 0, flagsAt: r.flagsAt ?? 0, deleted: !!r.deleted };
}

export type RemoteSongPayload =
  | { kind: 'song'; song: Song }
  | { kind: 'tombstone'; id: string; updatedAt: number };

/** Apply a remote user song or tombstone (last-writer-wins on updatedAt). */
export async function applyRemoteSong(remote: RemoteSongPayload): Promise<ApplyResult> {
  const db = getDb();
  const id = remote.kind === 'song' ? remote.song.id : remote.id;
  const remoteAt = remote.kind === 'song' ? remote.song.updatedAt : remote.updatedAt;
  const res = await db.transaction('rw', db.songs, async (): Promise<ApplyResult> => {
    const local = await db.songs.get(id);
    if (local && local.source === 'builtin') return NONE; // id collision with a built-in: ignore
    const m = mergeRecords(local ? { updatedAt: local.updatedAt || 0 } : null, { updatedAt: remoteAt });
    if (m.writeLocal) {
      if (remote.kind === 'song') {
        await db.songs.put(toStoredSong({ ...remote.song, deleted: !!remote.song.deleted }, { dirty: 0 }));
        return { changed: true, needsPush: false };
      }
      if (!local) return NONE; // tombstone for a song we never had
      const song = hydrateSong(local);
      await db.songs.put(toStoredSong({ ...song, notes: [], deleted: true, updatedAt: remote.updatedAt }, { dirty: 0 }));
      return { changed: true, needsPush: false };
    }
    if (m.pushLocal && local) {
      if (local.dirty !== 1) await db.songs.update(id, { dirty: 1 });
      return { changed: false, needsPush: true };
    }
    return NONE;
  });
  if (res.changed) {
    dropCachedSong(id);
    emitChange('songs', id, 'remote');
  }
  return res;
}

/** Apply remote favorite/deleted flags of a built-in song. */
export async function applyRemoteBuiltinFlags(id: string, flags: BuiltinFlags): Promise<ApplyResult> {
  const db = getDb();
  const res = await db.transaction('rw', db.songs, db.kv, async (): Promise<ApplyResult> => {
    const local = await db.songs.get(id);
    if (!local) {
      // Not installed (yet): remember the flags for ensureBuiltinSongs.
      const row = await db.kv.get(KV_BUILTIN_FLAGS);
      const stash = { ...((row?.value as Record<string, BuiltinFlags> | undefined) ?? {}) };
      const prev = stash[id];
      if (!prev || flags.updatedAt > prev.updatedAt) {
        stash[id] = { favorite: !!flags.favorite, deleted: !!flags.deleted, updatedAt: flags.updatedAt };
        await db.kv.put({ key: KV_BUILTIN_FLAGS, value: stash });
      }
      return NONE;
    }
    if (local.source !== 'builtin') return NONE;
    const localFlags: BuiltinFlags = { favorite: !!local.favorite, deleted: !!local.deleted, updatedAt: local.flagsAt ?? 0 };
    const m = mergeBuiltinFlags(localFlags, flags);
    if (m.writeLocal) {
      const changedVisible = localFlags.favorite !== !!flags.favorite || localFlags.deleted !== !!flags.deleted;
      await db.songs.put({
        ...local,
        favorite: !!flags.favorite,
        deleted: !!flags.deleted,
        flagsAt: flags.updatedAt,
        dirty: 0,
        rev: newRev(),
      });
      return { changed: changedVisible, needsPush: false };
    }
    if (m.pushLocal) {
      if (local.dirty !== 1) await db.songs.update(id, { dirty: 1 });
      return { changed: false, needsPush: true };
    }
    return NONE;
  });
  if (res.changed) {
    dropCachedSong(id);
    emitChange('songs', id, 'remote');
  }
  return res;
}

// ------------------------------------------------------------------ progress

/** Merge a remote progress record (join semantics, see merge.ts). */
export async function applyRemoteProgress(remote: SongProgress): Promise<ApplyResult> {
  const db = getDb();
  const res = await db.transaction('rw', db.progress, async (): Promise<ApplyResult> => {
    const local = await db.progress.get(remote.songId);
    if (!local) {
      await db.progress.put({ ...remote, dirty: 0 });
      return { changed: true, needsPush: false };
    }
    const { dirty: _d, ...localP } = local;
    const m = mergeProgress(localP, remote);
    const value = m.value!;
    if (m.pushLocal) {
      // Merged result differs from the cloud: it must be uploaded as a version newer than the
      // cloud's (the server only accepts newer versions).
      if (m.writeLocal || local.updatedAt <= remote.updatedAt) {
        await db.progress.put({ ...value, updatedAt: bumpTime(Math.max(local.updatedAt, remote.updatedAt)), dirty: 1 });
      } else if (local.dirty !== 1) {
        await db.progress.update(remote.songId, { dirty: 1 });
      }
      return { changed: m.writeLocal, needsPush: true };
    }
    // Cloud already has everything we have.
    if (m.writeLocal || local.dirty !== 0 || local.updatedAt !== remote.updatedAt) {
      await db.progress.put({ ...value, updatedAt: remote.updatedAt, dirty: 0 });
    }
    return { changed: m.writeLocal, needsPush: false };
  });
  if (res.changed) emitChange('progress', remote.songId, 'remote');
  return res;
}

// ------------------------------------------------------------------ sessions

export async function applyRemoteSession(remote: PracticeSessionLog): Promise<ApplyResult> {
  const db = getDb();
  const res = await db.transaction('rw', db.sessions, async (): Promise<ApplyResult> => {
    const local = await db.sessions.get(remote.id);
    const m = mergeRecords(local, remote);
    if (m.writeLocal) {
      await db.sessions.put({ ...remote, dirty: 0 });
      return { changed: true, needsPush: false };
    }
    if (m.pushLocal && local) {
      if (local.dirty !== 1) await db.sessions.update(remote.id, { dirty: 1 });
      return { changed: false, needsPush: true };
    }
    return NONE;
  });
  if (res.changed) emitChange('sessions', remote.id, 'remote');
  return res;
}

// ------------------------------------------------------------------ settings

/** Apply the synced settings from the cloud (last-writer-wins on the whole synced set). */
export async function applyRemoteSettings(remote: SettingsVersion | null): Promise<ApplyResult> {
  const db = getDb();
  const res = await db.transaction('rw', db.kv, async (): Promise<ApplyResult> => {
    const row = await db.kv.get(KV_SETTINGS);
    const localValues = sanitizeSettings(row?.value);
    const localAt = typeof row?.updatedAt === 'number' ? row.updatedAt : 0;
    const local: SettingsVersion | null = row ? { values: pickSyncedSettings(localValues), updatedAt: localAt } : null;
    const m = mergeSettings(local, remote);
    if (m.writeLocal && remote) {
      const incoming = pickSyncedSettings(sanitizeSettings(remote.values));
      await db.kv.put({ key: KV_SETTINGS, value: { ...localValues, ...incoming }, updatedAt: remote.updatedAt, dirty: 0 });
      return { changed: true, needsPush: false };
    }
    if (m.pushLocal && row && localAt > 0) {
      if (row.dirty !== 1) await db.kv.put({ ...row, dirty: 1 });
      return { changed: false, needsPush: true };
    }
    return NONE;
  });
  if (res.changed) emitChange('settings', 'settings', 'remote');
  return res;
}

/** Hydrated song (including tombstones) for upload. */
export function songOf(rec: StoredSong): Song {
  return hydrateSong(rec);
}
