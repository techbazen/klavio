import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PracticeSessionLog, SongProgress } from '../core/types';
import { quantizeNote } from './codec';
import { KV_BUILTIN_FLAGS, KV_SYNC_UID, getDb } from './db';
import { subscribe, type DataChange } from './events';
import { getKv, setKv } from './local';
import * as repo from './repo';
import { SyncEngine, type RemoteBackend, type RemoteCollection, type RemoteSnapshot, type WriteOp } from './sync';
import { getSyncStatus, resetSyncStatus, type AuthUser } from './syncStatus';
import { makeSong, randomNotes, sleep } from './testUtils';
import { builtinFlagsToWire, docIdFor, joinChunks, progressToWire, sessionToWire, songToWire, wireToSong, type WireChunkDoc } from './wire';

// ------------------------------------------------------------------ in-memory Firestore stand-in

type Doc = Record<string, unknown>;

class FakeCloud implements RemoteBackend {
  docs = new Map<string, Doc>();
  commits = 0;
  /** Enforce the firestore.rules last-writer-wins guard. */
  enforceMonotonic = true;
  /** Error codes thrown by the next commits (one per commit). */
  failures: string[] = [];
  /** Emulates a security-rule validation failure for matching writes. */
  rejectIf: ((op: WriteOp) => boolean) | null = null;
  private colListeners = new Set<{ uid: string; col: RemoteCollection; cb: (s: RemoteSnapshot) => void }>();
  private userListeners = new Set<{ uid: string; cb: (d: unknown, m: { fromCache: boolean; pendingWrite: boolean }) => void }>();

  path(uid: string, col: string, docId: string) {
    return `users/${uid}/${col}/${docId}`;
  }

  private listDocs(uid: string, col: RemoteCollection): [string, Doc][] {
    const prefix = `users/${uid}/${col}/`;
    return [...this.docs].filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')).map(([p, d]) => [p.slice(prefix.length), d]);
  }

  private snapshot(uid: string, col: RemoteCollection, changed: { docId: string; data: Doc | null; pending: boolean }[]): RemoteSnapshot {
    const idField = col === 'progress' ? 'songId' : 'id';
    const all = this.listDocs(uid, col).map(([, d]) => d[idField] as string);
    return {
      changes: changed.map((c) => ({ docId: c.docId, data: c.data ? structuredClone(c.data) : null, pendingWrite: c.pending })),
      fromCache: false,
      allIds: () => all,
    };
  }

  listenCollection(uid: string, col: RemoteCollection, cb: (s: RemoteSnapshot) => void): () => void {
    const l = { uid, col, cb };
    this.colListeners.add(l);
    setTimeout(() => {
      if (!this.colListeners.has(l)) return;
      cb(this.snapshot(uid, col, this.listDocs(uid, col).map(([docId, data]) => ({ docId, data, pending: false }))));
    }, 1);
    return () => this.colListeners.delete(l);
  }

  listenUser(uid: string, cb: (d: unknown, m: { fromCache: boolean; pendingWrite: boolean }) => void): () => void {
    const l = { uid, cb };
    this.userListeners.add(l);
    setTimeout(() => {
      if (this.userListeners.has(l)) cb(structuredClone(this.docs.get(`users/${uid}`) ?? null), { fromCache: false, pendingWrite: false });
    }, 1);
    return () => this.userListeners.delete(l);
  }

  async getDoc(uid: string, col: RemoteCollection, docId: string) {
    const d = this.docs.get(this.path(uid, col, docId));
    return d ? structuredClone(d) : null;
  }

  async getChunks(uid: string, songDocId: string): Promise<WireChunkDoc[]> {
    const prefix = `users/${uid}/songs/${songDocId}/chunks/`;
    return [...this.docs].filter(([p]) => p.startsWith(prefix)).map(([, d]) => structuredClone(d) as unknown as WireChunkDoc);
  }

  async commit(uid: string, ops: WriteOp[]): Promise<void> {
    await sleep(1);
    const failure = this.failures.shift();
    if (failure) throw Object.assign(new Error(failure), { code: failure });
    const writes: [string, Doc | null, RemoteCollection | 'user' | null][] = [];
    for (const op of ops) {
      if (this.rejectIf?.(op)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      if (op.type === 'set') {
        const p = this.path(uid, op.col, op.docId);
        const prev = this.docs.get(p);
        if (this.enforceMonotonic && prev && (prev.updatedAt as number) > (op.data.updatedAt as number)) {
          throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
        }
        writes.push([p, structuredClone(op.data), op.col]);
      } else if (op.type === 'setChunk') {
        writes.push([`users/${uid}/songs/${op.songDocId}/chunks/${op.n}`, structuredClone({ ...op.data }) as unknown as Doc, null]);
      } else if (op.type === 'deleteChunk') {
        writes.push([`users/${uid}/songs/${op.songDocId}/chunks/${op.n}`, null, null]);
      } else {
        const p = `users/${uid}`;
        const prev = this.docs.get(p) ?? {};
        if (this.enforceMonotonic && (prev.settingsUpdatedAt as number) > (op.data.settingsUpdatedAt as number)) {
          throw Object.assign(new Error('denied'), { code: 'permission-denied' });
        }
        writes.push([p, { ...prev, ...structuredClone(op.data) }, 'user']);
      }
    }
    // atomic: apply only after all checks passed
    for (const [p, d] of writes) {
      if (d) this.docs.set(p, d);
      else this.docs.delete(p);
    }
    this.commits++;
    // echo our own writes as acknowledged pending writes (the engine must ignore them)
    for (const [p, d, col] of writes) if (col) this.notify(uid, col, p, d, true);
  }

  /** Another device writes a document. */
  remoteSet(uid: string, col: RemoteCollection, docId: string, data: Doc, notify = true) {
    const p = this.path(uid, col, docId);
    this.docs.set(p, structuredClone(data));
    if (notify) this.notify(uid, col, p, data, false);
  }

  remoteSetChunk(uid: string, songDocId: string, c: WireChunkDoc) {
    this.docs.set(`users/${uid}/songs/${songDocId}/chunks/${c.n}`, structuredClone(c) as unknown as Doc);
  }

  remoteSetUser(uid: string, data: Doc) {
    this.docs.set(`users/${uid}`, structuredClone(data));
    for (const l of this.userListeners) if (l.uid === uid) setTimeout(() => l.cb(structuredClone(data), { fromCache: false, pendingWrite: false }), 1);
  }

  private notify(uid: string, col: RemoteCollection | 'user', path: string, data: Doc | null, pending: boolean) {
    if (col === 'user') {
      for (const l of this.userListeners) if (l.uid === uid) setTimeout(() => l.cb(structuredClone(data), { fromCache: false, pendingWrite: pending }), 1);
      return;
    }
    const docId = path.split('/').pop()!;
    for (const l of this.colListeners) {
      if (l.uid === uid && l.col === col) setTimeout(() => l.cb(this.snapshot(uid, col, [{ docId, data, pending }])), 1);
    }
  }

  get(uid: string, col: string, id: string): Doc | undefined {
    return this.docs.get(this.path(uid, col, docIdFor(id)));
  }
}

// ------------------------------------------------------------------ helpers

const userA: AuthUser = { uid: 'uA', isAnonymous: true, displayName: null, email: null, photoURL: null };
const userB: AuthUser = { uid: 'uB', isAnonymous: false, displayName: 'B', email: 'b@example.com', photoURL: null };

let cloud: FakeCloud;
let engine: SyncEngine;

function newEngine(extra: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {}) {
  engine = new SyncEngine({ backend: cloud, debounceMs: 5, maxWaitMs: 40, retryBaseMs: 10, retryMaxMs: 40, isOnline: () => true, ...extra });
  return engine;
}

async function until(cond: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await engine.idle();
    if (await cond()) return;
    await sleep(5);
  }
  throw new Error('condition not reached');
}

async function synced() {
  await until(async () => getSyncStatus().state === 'synced' && (await dirtyCount()) === 0);
}

async function dirtyCount() {
  const db = getDb();
  return (
    (await db.songs.where('dirty').equals(1).count()) +
    (await db.progress.where('dirty').equals(1).count()) +
    (await db.sessions.where('dirty').equals(1).count())
  );
}

const session = (id: string, songId: string, startedAt: number): PracticeSessionLog => ({
  id,
  songId,
  startedAt,
  durationSec: 120,
  mode: 'learn',
  hands: 'both',
  speed: 1,
  accuracy: 0.8,
  notesHit: 8,
  notesTotal: 10,
  updatedAt: 0,
});

beforeEach(async () => {
  await repo.resetLocalData();
  resetSyncStatus();
  cloud = new FakeCloud();
});

afterEach(() => {
  engine?.stop();
});

// ------------------------------------------------------------------ tests

describe('SyncEngine', () => {
  it('uploads all local data on first sign-in (built-ins only when flagged)', async () => {
    await repo.saveSong(makeSong('u1', { notes: randomNotes(300, 2) }));
    await repo.ensureBuiltinSongs(() => [makeSong('b1', { source: 'builtin' }), makeSong('b2', { source: 'builtin' })]);
    await repo.toggleFavorite('b1');
    await repo.recordStepResult('b2', 'all:both:play', { stars: 2, accuracy: 0.8, score: 800, at: 5 });
    await repo.logSession(session('s1', 'u1', 100));
    await repo.saveSettings({ language: 'en', latencyMs: 40 });

    newEngine();
    await engine.setUser(userA);
    await synced();

    const songDoc = cloud.get('uA', 'songs', 'u1')!;
    const decoded = wireToSong(songDoc);
    expect(decoded?.kind === 'song' && decoded.song.notes).toEqual(randomNotes(300, 2).map((n) => quantizeNote(n)));
    expect(cloud.get('uA', 'songs', 'b1')).toMatchObject({ builtin: true, favorite: true });
    expect(cloud.get('uA', 'songs', 'b1')!.notes).toBeUndefined();
    expect(cloud.get('uA', 'songs', 'b2')).toBeUndefined();
    expect(cloud.get('uA', 'progress', 'b2')).toMatchObject({ songId: 'b2', playCount: 1 });
    expect(cloud.get('uA', 'sessions', 's1')).toMatchObject({ songId: 'u1', durationSec: 120 });
    expect(cloud.docs.get('users/uA')).toMatchObject({ settings: { language: 'en' } });
    expect((cloud.docs.get('users/uA')!.settings as Record<string, unknown>).latencyMs).toBeUndefined();
    expect(await getKv(KV_SYNC_UID)).toBe('uA');
    expect(getSyncStatus()).toMatchObject({ state: 'synced', pending: 0, user: userA });
  });

  it('pushes later local edits (debounced) and deletes as tombstones', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    await repo.saveSong(makeSong('x', { title: 'First' }));
    await synced();
    expect(cloud.get('uA', 'songs', 'x')).toMatchObject({ title: 'First' });
    await repo.deleteSong('x');
    await synced();
    const doc = cloud.get('uA', 'songs', 'x')!;
    expect(doc).toMatchObject({ deleted: true });
    expect(doc.notes).toBeUndefined();
    expect(doc.meta).toBeUndefined();
  });

  it('applies newer remote songs, ignores older ones and re-uploads the newer local copy', async () => {
    await repo.saveSong(makeSong('s', { title: 'Local' }));
    const local = (await repo.getSong('s'))!;
    newEngine();
    await engine.setUser(userA);
    await synced();

    const changes: DataChange[] = [];
    const unsub = subscribe((c) => changes.push(c));
    const remote = makeSong('s', { title: 'From tablet', updatedAt: local.updatedAt + 1000, notes: randomNotes(50, 5) });
    cloud.remoteSet('uA', 'songs', 's', songToWire(remote, 'r2').doc as unknown as Doc);
    await until(async () => (await repo.getSong('s'))?.title === 'From tablet');
    expect((await repo.getSong('s'))!.notes).toEqual(remote.notes.map((n) => quantizeNote(n)));
    expect(changes.some((c) => c.table === 'songs' && c.id === 's' && c.origin === 'remote')).toBe(true);
    unsub();

    // an older remote version does not win; the newer local copy is uploaded again
    const stale = makeSong('s', { title: 'Old', updatedAt: 5 });
    cloud.enforceMonotonic = false;
    cloud.remoteSet('uA', 'songs', 's', songToWire(stale, 'r0').doc as unknown as Doc);
    await until(() => cloud.get('uA', 'songs', 's')?.title === 'From tablet');
    expect((await repo.getSong('s'))!.title).toBe('From tablet');
  });

  it('propagates remote deletes', async () => {
    await repo.saveSong(makeSong('d'));
    newEngine();
    await engine.setUser(userA);
    await synced();
    const upd = (await repo.getSong('d'))!.updatedAt;
    cloud.remoteSet('uA', 'songs', 'd', { id: 'd', v: 1, updatedAt: upd + 1, source: 'midi', deleted: true, favorite: false });
    await until(async () => (await repo.getSong('d')) === null);
    expect((await repo.listSongs()).length).toBe(0);
  });

  it('merges progress from two devices without losing best results', async () => {
    await repo.recordStepResult('s', 'all:both:learn', { stars: 3, accuracy: 0.95, score: 950, at: 10 });
    newEngine();
    await engine.setUser(userA);
    await synced();
    const mine = (await repo.getProgress('s'))!;

    const theirs: SongProgress = {
      songId: 's',
      best: { 'all:both:learn': { stars: 1, accuracy: 0.6, score: 600, at: 20 }, 'all:both:play': { stars: 2, accuracy: 0.8, score: 800, at: 30 } },
      lastPlayedAt: 30,
      totalPracticeSec: 500,
      playCount: 3,
      updatedAt: mine.updatedAt + 10,
    };
    cloud.remoteSet('uA', 'progress', 's', progressToWire(theirs) as unknown as Doc);
    await until(async () => {
      const p = await repo.getProgress('s');
      return !!p?.best['all:both:play'];
    });
    await synced();
    const merged = (await repo.getProgress('s'))!;
    expect(merged.best['all:both:learn'].score).toBe(950);
    expect(merged.best['all:both:play'].score).toBe(800);
    expect(merged.playCount).toBe(3);
    expect(merged.totalPracticeSec).toBe(500);
    // and the cloud now holds the merged record
    const doc = cloud.get('uA', 'progress', 's')!;
    expect((doc.best as { k: string; score: number }[]).find((b) => b.k === 'all:both:learn')!.score).toBe(950);
    expect(doc.updatedAt).toBe(merged.updatedAt);
  });

  it('syncs sessions both ways', async () => {
    await repo.logSession(session('mine', 'x', 1));
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.remoteSet('uA', 'sessions', 'theirs', sessionToWire({ ...session('theirs', 'x', 2), updatedAt: 99 }) as unknown as Doc);
    await until(async () => (await repo.listSessions()).length === 2);
    expect(cloud.get('uA', 'sessions', 'mine')).toBeDefined();
  });

  it('syncs built-in favorites and stashes flags for songs not installed yet', async () => {
    await repo.ensureBuiltinSongs(() => [makeSong('b1', { source: 'builtin' })]);
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.remoteSet('uA', 'songs', 'b1', builtinFlagsToWire('b1', { favorite: true, deleted: false, updatedAt: 50 }) as unknown as Doc);
    cloud.remoteSet('uA', 'songs', 'b9', builtinFlagsToWire('b9', { favorite: true, deleted: false, updatedAt: 60 }) as unknown as Doc);
    await until(async () => (await repo.getSong('b1'))?.favorite === true);
    await until(async () => !!(await getKv<Record<string, unknown>>(KV_BUILTIN_FLAGS))?.b9);
    // a remote built-in flag doc never creates a song
    expect(await repo.getSong('b9')).toBeNull();
  });

  it('applies newer remote settings but keeps device-specific ones', async () => {
    await repo.saveSettings({ latencyMs: 35, language: 'nl' });
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.remoteSetUser('uA', { settings: { language: 'en', dailyGoalMin: 20 }, settingsUpdatedAt: Date.now() + 60_000 });
    await until(async () => (await repo.getSettings()).language === 'en');
    expect(await repo.getSettings()).toMatchObject({ language: 'en', dailyGoalMin: 20, latencyMs: 35 });
  });

  it('uploads and downloads very large songs as chunks', async () => {
    const big = makeSong('big', { notes: randomNotes(4000, 3) });
    await repo.saveSong(big);
    newEngine({ songLimits: { maxDocBytes: 6000, chunkBytes: 1500 } });
    await engine.setUser(userA);
    await synced();
    const doc = cloud.get('uA', 'songs', 'big')!;
    expect(doc.chunks).toBeGreaterThan(1);
    const chunks = await cloud.getChunks('uA', 'big');
    expect(chunks.length).toBe(doc.chunks);
    const bytes = joinChunks(chunks, doc.chunks as number, doc.notesRev as string);
    const back = wireToSong(doc, bytes);
    expect(back?.kind === 'song' && back.song.notes).toEqual(big.notes);

    // another device uploads a new chunked version
    const v2 = makeSong('big', { title: 'v2', notes: randomNotes(3000, 4), updatedAt: Date.now() + 5000 });
    const wire = songToWire(v2, 'rev-v2', { maxDocBytes: 6000, chunkBytes: 1500 });
    for (const c of wire.chunks) cloud.remoteSetChunk('uA', 'big', c);
    // (that device's engine also removes the chunk docs its new version no longer uses)
    for (let n = wire.chunks.length; n < (doc.chunks as number); n++) cloud.docs.delete(`users/uA/songs/big/chunks/${n}`);
    cloud.remoteSet('uA', 'songs', 'big', wire.doc as unknown as Doc);
    await until(async () => (await repo.getSong('big'))?.title === 'v2');
    expect((await repo.getSong('big'))!.notes).toEqual(v2.notes);

    // shrinking back to an inline song removes the stale chunk docs
    await repo.saveSong(makeSong('big', { title: 'small', notes: randomNotes(10, 1) }));
    await synced();
    expect(cloud.get('uA', 'songs', 'big')).toMatchObject({ title: 'small', chunks: 0 });
    expect((await cloud.getChunks('uA', 'big')).length).toBe(0);
  });

  it('recovers a record rejected by the server via the newer cloud version (late snapshot is harmless)', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    // another device wrote a newer version that our listener has not seen yet
    const far = Date.now() + 100_000;
    cloud.remoteSet(
      'uA',
      'progress',
      's',
      progressToWire({ songId: 's', best: { k: { stars: 3, accuracy: 1, score: 999, at: 1 } }, lastPlayedAt: 1, totalPracticeSec: 1, playCount: 9, updatedAt: far }) as unknown as Doc,
      false,
    );
    await repo.recordStepResult('s', 'other', { stars: 1, accuracy: 0.5, score: 100, at: 2 });
    // the refused upload makes the engine fetch + merge the newer copy and upload the result
    await until(async () => !!(await repo.getProgress('s'))?.best.k);
    // the listener's (late) delivery of the cloud copy changes nothing
    cloud.remoteSet('uA', 'progress', 's', cloud.get('uA', 'progress', 's')!);
    await until(async () => !!(await repo.getProgress('s'))?.best.k);
    await synced();
    const p = (await repo.getProgress('s'))!;
    expect(p.best.k.score).toBe(999);
    expect(p.best.other.score).toBe(100);
    expect(p.updatedAt).toBeGreaterThan(far);
    expect(cloud.get('uA', 'progress', 's')!.updatedAt).toBe(p.updatedAt);
  });

  it('retries transient failures with backoff and reports errors meanwhile', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.failures.push('unavailable', 'unavailable');
    await repo.saveSong(makeSong('r'));
    await until(() => getSyncStatus().state === 'error');
    expect(getSyncStatus().message).toMatch(/unavailable/);
    await synced();
    expect(cloud.get('uA', 'songs', 'r')).toBeDefined();
  });

  it('merges local data into a different account and stops on sign-out', async () => {
    await repo.saveSong(makeSong('m'));
    newEngine();
    await engine.setUser(userA);
    await synced();
    await engine.setUser(userB);
    await synced();
    expect(cloud.get('uB', 'songs', 'm')).toBeDefined();
    expect(await getKv(KV_SYNC_UID)).toBe('uB');

    await engine.setUser(null);
    await until(() => getSyncStatus().state === 'signed-out');
    await repo.saveSong(makeSong('offline-edit'));
    await sleep(30);
    expect(cloud.get('uB', 'songs', 'offline-edit')).toBeUndefined();
    // signing in again (same account) uploads what changed meanwhile, without re-uploading everything
    const commitsBefore = cloud.commits;
    await engine.setUser(userB);
    await synced();
    expect(cloud.get('uB', 'songs', 'offline-edit')).toBeDefined();
    expect(cloud.commits - commitsBefore).toBe(1);
  });

  it('re-uploads records the cloud lost (reconciliation on the first server snapshot)', async () => {
    await repo.saveSong(makeSong('keep'));
    await setKv(KV_SYNC_UID, 'uA');
    await getDb().songs.update('keep', { dirty: 0 });
    newEngine();
    await engine.setUser(userA);
    await synced();
    expect(cloud.get('uA', 'songs', 'keep')).toBeDefined();
  });

  it('never uploads before the initial snapshot and ignores its own echoes', async () => {
    await repo.saveSong(makeSong('e'));
    newEngine();
    await engine.setUser(userA);
    await synced();
    const before = (await getDb().songs.get('e'))!.rev;
    await sleep(20);
    // the echo of our own upload must not rewrite the local record
    expect((await getDb().songs.get('e'))!.rev).toBe(before);
  });
});

describe('SyncEngine (review fixes)', () => {
  it('a superseded sign-in does not record its uid as merged', async () => {
    await repo.saveSong(makeSong('g'));
    newEngine();
    const a = engine.setUser(userA);
    const out = engine.setUser(null); // signed out before A was established
    await Promise.all([a, out]);
    expect(await getKv(KV_SYNC_UID)).toBeUndefined();

    const a2 = engine.setUser(userA);
    const b = engine.setUser(userB);
    await Promise.all([a2, b]);
    await synced();
    expect(await getKv(KV_SYNC_UID)).toBe('uB');
    expect(cloud.get('uB', 'songs', 'g')).toBeDefined();
  });

  it('settles built-ins without user flags before reporting the status', async () => {
    // A built-in record that is dirty but has nothing to upload (no flag changes).
    await repo.saveSong(makeSong('bi', { source: 'builtin' }));
    expect((await getDb().songs.get('bi'))!.dirty).toBe(1);
    newEngine();
    await engine.setUser(userA);
    await until(() => getSyncStatus().state === 'synced');
    expect((await getDb().songs.get('bi'))!.dirty).toBe(0);
    expect(getSyncStatus().pending).toBe(0);
    expect(cloud.get('uA', 'songs', 'bi')).toBeUndefined();
  });

  it('keeps the pending count current while signed out', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    await engine.setUser(null);
    await until(() => getSyncStatus().state === 'signed-out');
    await repo.saveSong(makeSong('o1'));
    await repo.saveSong(makeSong('o2'));
    await until(() => getSyncStatus().pending === 2);
    expect(getSyncStatus().state).toBe('signed-out');
  });

  it('reports records the server refuses for reasons other than a newer cloud copy', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.rejectIf = (op) => op.type === 'set' && op.col === 'sessions' && op.data.id === 'bad';
    await repo.logSession(session('good', 'x', 1));
    await repo.logSession(session('bad', 'x', 2));
    await until(() => getSyncStatus().state === 'error');
    expect(getSyncStatus().message).toMatch(/bad/);
    expect(cloud.get('uA', 'sessions', 'good')).toBeDefined();
    expect(cloud.get('uA', 'sessions', 'bad')).toBeUndefined();
    expect((await getDb().sessions.get('bad'))!.dirty).toBe(2);
  });

  it('retries refused records once per start, e.g. after the rules were fixed', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    cloud.rejectIf = (op) => op.type === 'set' && op.col === 'songs';
    await repo.saveSong(makeSong('later'));
    await until(async () => (await getDb().songs.get('later'))?.dirty === 2);
    engine.stop();

    cloud.rejectIf = null; // rules deployed / fixed
    newEngine(); // next app start
    await engine.setUser(userA);
    await synced();
    expect(cloud.get('uA', 'songs', 'later')).toBeDefined();
    expect((await getDb().songs.get('later'))!.dirty).toBe(0);
  });

  it('recovers from a version conflict even before the listener delivers the newer copy', async () => {
    newEngine();
    await engine.setUser(userA);
    await synced();
    const far = Date.now() + 100_000;
    // another device wrote a newer version; our listener is never told about it
    cloud.remoteSet(
      'uA',
      'progress',
      'q',
      progressToWire({ songId: 'q', best: { k: { stars: 3, accuracy: 1, score: 999, at: 1 } }, lastPlayedAt: 1, totalPracticeSec: 1, playCount: 9, updatedAt: far }) as unknown as Doc,
      false,
    );
    await repo.recordStepResult('q', 'mine', { stars: 1, accuracy: 0.5, score: 100, at: 2 });
    await until(async () => {
      const doc = cloud.get('uA', 'progress', 'q');
      return !!doc && (doc.best as { k: string }[]).some((b) => b.k === 'mine');
    });
    await synced();
    const p = (await repo.getProgress('q'))!;
    expect(p.best.k.score).toBe(999);
    expect(p.best.mine.score).toBe(100);
    expect(getSyncStatus().state).toBe('synced');
  });
});
