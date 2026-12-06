/**
 * Two-way sync between the local IndexedDB store and Firestore.
 *
 * Model
 *  - Every local write marks the record dirty (repo.ts). The engine uploads dirty records in
 *    batches (debounced) and clears the flag only if the record was not changed meanwhile.
 *  - Live onSnapshot listeners on users/{uid}/songs|progress|sessions and users/{uid} deliver
 *    remote changes, which are merged into the local store (merge.ts: last-writer-wins on
 *    updatedAt; progress is joined so no best result is ever lost).
 *  - The first server snapshot of each collection doubles as the initial full sync: anything
 *    the cloud lacks is marked for upload. When local data is merged into an account for the
 *    first time (first sign-in, or a different account) every local record is re-uploaded
 *    through the same last-writer-wins rules.
 *  - Built-in songs are never uploaded; only their favorite/deleted flags (and their progress).
 *  - Nothing here ever throws into the UI: failures are reported via syncStatus and retried with
 *    exponential backoff.
 *
 * The engine talks to a small RemoteBackend interface (Firestore implementation in
 * firestoreBackend.ts), so it is fully testable with an in-memory backend.
 */
import { now } from './clock';
import { KV_SIGNED_OUT, KV_SYNC_UID, hydrateSong, type StoredSong } from './db';
import { subscribe, type DataChange } from './events';
import {
  applyRemoteBuiltinFlags,
  applyRemoteProgress,
  applyRemoteSession,
  applyRemoteSettings,
  applyRemoteSong,
  countDirty,
  deleteKv,
  getDirtyProgress,
  getDirtySessions,
  getDirtySettings,
  getDirtySongs,
  getKv,
  getSongVersion,
  markAllDirty,
  markMissingDirty,
  markParkedDirty,
  setKv,
  settleDirty,
  type ApplyResult,
  type SyncTable,
} from './local';
import { getSyncStatus, setSyncStatus, type AuthUser, type SyncStatus } from './syncStatus';
import {
  builtinFlagsToWire,
  docIdFor,
  joinChunks,
  peekSongDoc,
  progressToWire,
  sessionToWire,
  settingsToWire,
  songToWire,
  wireToProgress,
  wireToSession,
  wireToSettings,
  wireToSong,
  type WireChunkDoc,
} from './wire';

export type { AuthUser, SyncState, SyncStatus } from './syncStatus';
export { getSyncStatus, onSyncStatus } from './syncStatus';

// ------------------------------------------------------------------ backend interface

export type RemoteCollection = SyncTable;

export interface RemoteDocChange {
  /** Firestore document id. */
  docId: string;
  /** Document data (binary fields as Uint8Array); null when the document was removed. */
  data: unknown | null;
  /** Local, not yet acknowledged write (an echo of our own upload). */
  pendingWrite: boolean;
}

export interface RemoteSnapshot {
  changes: RemoteDocChange[];
  fromCache: boolean;
  /** Record ids (data.id / data.songId) of every document currently in the collection. */
  allIds: () => string[];
}

export type WriteOp =
  | { type: 'set'; col: RemoteCollection; docId: string; data: Record<string, unknown> }
  | { type: 'setChunk'; songDocId: string; n: number; data: WireChunkDoc }
  | { type: 'deleteChunk'; songDocId: string; n: number }
  | { type: 'mergeUser'; data: Record<string, unknown> };

export interface RemoteBackend {
  listenCollection(
    uid: string,
    col: RemoteCollection,
    onSnapshot: (s: RemoteSnapshot) => void,
    onError: (e: unknown) => void,
  ): () => void;
  listenUser(
    uid: string,
    onSnapshot: (data: unknown | null, meta: { fromCache: boolean; pendingWrite: boolean }) => void,
    onError: (e: unknown) => void,
  ): () => void;
  getDoc(uid: string, col: RemoteCollection, docId: string): Promise<unknown | null>;
  getChunks(uid: string, songDocId: string): Promise<WireChunkDoc[]>;
  /** Atomically apply the operations (one Firestore batch). */
  commit(uid: string, ops: WriteOp[]): Promise<void>;
}

// ------------------------------------------------------------------ engine

export interface SyncEngineOptions {
  backend: RemoteBackend;
  /** Delay after the last local change before uploading. */
  debounceMs?: number;
  /** Upper bound for postponing an upload while changes keep coming. */
  maxWaitMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  isOnline?: () => boolean;
  /** Song document size limits (tests use small values to exercise chunking). */
  songLimits?: { maxDocBytes: number; chunkBytes: number };
}

/** Firestore batch limits (500 writes, 10 MiB request) with a safety margin. */
const MAX_BATCH_OPS = 450;
const MAX_BATCH_BYTES = 7_000_000;
const MAX_CHUNK_RETRIES = 5;

type Col = RemoteCollection | 'user';
const COLLECTIONS: RemoteCollection[] = ['songs', 'progress', 'sessions'];

interface Unit {
  table: SyncTable | 'settings';
  id: string;
  version: string | number;
  ops: { op: WriteOp; bytes: number }[];
  /** Remote version to remember after a successful upload. */
  remote?: { col: RemoteCollection; updatedAt: number; chunks?: number };
}

/** Error code of a Firebase error (or '' when unknown). */
export function errorCode(e: unknown): string {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c.replace(/^firestore\//, '') : '';
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Errors that will not go away by retrying the same write. */
const PERMANENT_WRITE_ERRORS = new Set(['permission-denied', 'invalid-argument', 'failed-precondition', 'out-of-range', 'not-found', 'already-exists']);

function estimateBytes(data: unknown): number {
  let n = 64;
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      n += k.length + 8;
      if (v instanceof Uint8Array) n += v.length;
      else if (typeof v === 'string') n += v.length * 3;
      else if (v && typeof v === 'object') n += estimateBytes(v);
      else n += 16;
    }
  }
  return n;
}

export class SyncEngine {
  private readonly backend: RemoteBackend;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly isOnline: () => boolean;
  private readonly songLimits: { maxDocBytes: number; chunkBytes: number } | undefined;

  private uid: string | null = null;
  private user: AuthUser | null = null;
  private generation = 0;
  private listeners: Partial<Record<Col, () => void>> = {};
  private listenerRetry: Partial<Record<Col, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>> = {};
  private ready: Record<Col, boolean> = { songs: false, progress: false, sessions: false, user: false };
  private remoteVersions: Record<RemoteCollection, Map<string, { updatedAt: number; chunks: number }>> = {
    songs: new Map(),
    progress: new Map(),
    sessions: new Map(),
  };
  private applyQueue: Promise<void> = Promise.resolve();
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAt = 0;
  private pushing: Promise<void> | null = null;
  private pushAgain = false;
  private retryAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private chunkRetries = new Map<string, number>();
  /** Active problems by source ('songs', 'user', 'push', 'apply-songs', ...); any => state 'error'. */
  private errors: Record<string, string> = {};
  private statusTimer: Promise<void> | null = null;
  /** A status refresh was requested while one was computing: run once more afterwards. */
  private statusAgain = false;
  private stopped = false;
  private unsubscribeLocal: (() => void) | null = null;

  constructor(opts: SyncEngineOptions) {
    this.backend = opts.backend;
    this.debounceMs = opts.debounceMs ?? 1500;
    this.maxWaitMs = opts.maxWaitMs ?? 10_000;
    this.retryBaseMs = opts.retryBaseMs ?? 2000;
    this.retryMaxMs = opts.retryMaxMs ?? 5 * 60_000;
    this.isOnline = opts.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.songLimits = opts.songLimits;
    this.unsubscribeLocal = subscribe((c) => this.onLocalChange(c));
  }

  get currentUid(): string | null {
    return this.uid;
  }

  /** Switch the signed-in user (null = signed out). Safe to call repeatedly with the same user. */
  async setUser(user: AuthUser | null): Promise<void> {
    if (this.stopped) return;
    if ((user?.uid ?? null) === this.uid) {
      this.user = user;
      setSyncStatus({ user });
      return;
    }
    this.teardown();
    const gen = ++this.generation;
    this.uid = user?.uid ?? null;
    this.user = user;
    if (!user) {
      setSyncStatus({ state: 'signed-out', user: null, message: undefined });
      const pending = await this.safeCountDirty();
      // A sign-in may have happened meanwhile: never overwrite its newer status.
      if (gen === this.generation) setSyncStatus({ pending });
      return;
    }
    setSyncStatus({ state: 'syncing', user, message: undefined });
    try {
      const lastUid = await getKv<string>(KV_SYNC_UID);
      if (gen !== this.generation) return; // superseded by another sign-in/out meanwhile
      if (lastUid !== user.uid) {
        // Local data meets this account for the first time: offer everything for upload (LWW).
        await markAllDirty();
        // Only record the merge for the account that is still current (a stale write here
        // would make the next start re-upload everything to the actual account).
        if (gen !== this.generation) return;
        await setKv(KV_SYNC_UID, user.uid);
      }
    } catch (e) {
      this.errors.prepare = `Lokale gegevens konden niet worden voorbereid: ${errorText(e)}`;
    }
    if (gen !== this.generation) return;
    for (const col of COLLECTIONS) this.listenCollection(gen, col);
    this.listenUser(gen);
    this.refreshStatus();
  }

  /** Upload pending changes now (e.g. when the app goes to the background). */
  async flush(): Promise<void> {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
      this.firstPendingAt = 0;
    }
    await this.push();
  }

  /** Network came back: retry everything immediately. */
  kick(): void {
    if (!this.uid || this.stopped) return;
    this.retryAttempt = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const gen = this.generation;
    for (const col of [...COLLECTIONS, 'user'] as Col[]) {
      const r = this.listenerRetry[col];
      if (r?.timer) {
        clearTimeout(r.timer);
        r.timer = null;
        if (col === 'user') this.listenUser(gen);
        else this.listenCollection(gen, col);
      }
    }
    this.schedulePush(0);
    this.refreshStatus();
  }

  /** Resolves when queued remote changes are applied and no upload is running (tests). */
  async idle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const q = this.applyQueue;
      await q;
      if (this.pushing) await this.pushing;
      if (this.statusTimer) await this.statusTimer;
      if (q === this.applyQueue && !this.pushing && !this.statusTimer) return;
    }
  }

  stop(): void {
    this.stopped = true;
    this.teardown();
    this.generation++;
    this.uid = null;
    this.unsubscribeLocal?.();
    this.unsubscribeLocal = null;
  }

  // ---------------------------------------------------------------- listeners

  private teardown(): void {
    for (const unsub of Object.values(this.listeners)) {
      try {
        unsub?.();
      } catch {
        /* ignore */
      }
    }
    this.listeners = {};
    for (const r of Object.values(this.listenerRetry)) if (r?.timer) clearTimeout(r.timer);
    this.listenerRetry = {};
    if (this.pushTimer) clearTimeout(this.pushTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pushTimer = null;
    this.retryTimer = null;
    this.firstPendingAt = 0;
    this.retryAttempt = 0;
    this.ready = { songs: false, progress: false, sessions: false, user: false };
    for (const m of Object.values(this.remoteVersions)) m.clear();
    this.chunkRetries.clear();
    this.errors = {};
  }

  private listenCollection(gen: number, col: RemoteCollection): void {
    const uid = this.uid;
    if (!uid || gen !== this.generation) return;
    this.listeners[col]?.();
    try {
      this.listeners[col] = this.backend.listenCollection(
        uid,
        col,
        (snap) => this.enqueue(gen, () => this.handleSnapshot(gen, col, snap)),
        (err) => this.onListenerError(gen, col, err),
      );
    } catch (e) {
      this.onListenerError(gen, col, e);
    }
  }

  private listenUser(gen: number): void {
    const uid = this.uid;
    if (!uid || gen !== this.generation) return;
    this.listeners.user?.();
    try {
      this.listeners.user = this.backend.listenUser(
        uid,
        (data, meta) => this.enqueue(gen, () => this.handleUserSnapshot(gen, data, meta)),
        (err) => this.onListenerError(gen, 'user', err),
      );
    } catch (e) {
      this.onListenerError(gen, 'user', e);
    }
  }

  private onListenerError(gen: number, col: Col, err: unknown): void {
    if (gen !== this.generation) return;
    console.warn(`sync listener ${col} failed`, err);
    this.listeners[col] = undefined;
    this.ready[col] = false;
    const code = errorCode(err);
    this.errors[col] =
      code === 'permission-denied'
        ? 'Geen toegang tot de cloudopslag (controleer de Firestore-regels).'
        : `Synchronisatie onderbroken: ${errorText(err)}`;
    const r = (this.listenerRetry[col] ??= { attempt: 0, timer: null });
    if (r.timer) clearTimeout(r.timer);
    const delay = this.backoff(r.attempt++);
    r.timer = setTimeout(() => {
      r.timer = null;
      if (gen !== this.generation) return;
      if (col === 'user') this.listenUser(gen);
      else this.listenCollection(gen, col);
    }, delay);
    this.refreshStatus();
  }

  private enqueue(gen: number, fn: () => Promise<void>): void {
    this.applyQueue = this.applyQueue
      .then(async () => {
        if (gen !== this.generation) return;
        await fn();
      })
      .catch((e) => {
        console.error('sync apply failed', e);
        this.errors.apply = `Wijziging uit de cloud kon niet worden verwerkt: ${errorText(e)}`;
        this.refreshStatus();
      });
  }

  private async handleSnapshot(gen: number, col: RemoteCollection, snap: RemoteSnapshot): Promise<void> {
    let needsPush = false;
    let applyError: string | null = null;
    for (const ch of snap.changes) {
      if (gen !== this.generation) return;
      if (ch.data === null) {
        // Hard-deleted in the cloud (we only use tombstones): forget the remote version.
        for (const id of this.remoteVersions[col].keys()) if (docIdFor(id) === ch.docId) this.remoteVersions[col].delete(id);
        continue;
      }
      if (ch.pendingWrite) continue; // echo of our own, not yet acknowledged upload
      try {
        const res = await this.applyDoc(gen, col, ch.docId, ch.data);
        if (res.needsPush) needsPush = true;
      } catch (e) {
        console.error(`sync: could not apply ${col}/${ch.docId}`, e);
        applyError = `Kon ${col}/${ch.docId} niet verwerken: ${errorText(e)}`;
      }
    }
    if (gen !== this.generation) return;
    delete this.errors.apply;
    if (snap.changes.length) {
      if (applyError) this.errors[`apply-${col}`] = applyError;
      else delete this.errors[`apply-${col}`];
    }
    if (!snap.fromCache) {
      if (this.errors[col]) delete this.errors[col];
      const r = this.listenerRetry[col];
      if (r) r.attempt = 0;
      if (!this.ready[col]) {
        this.ready[col] = true;
        // Initial full sync: whatever the cloud does not have yet gets uploaded, and records the
        // server refused in an earlier session get one more attempt.
        const ids = new Set(snap.allIds());
        await markMissingDirty(col, ids);
        await markParkedDirty(col);
        needsPush = true; // upload anything that was waiting for this collection
      }
    }
    if (needsPush) this.schedulePush(0);
    this.refreshStatus();
  }

  private async applyDoc(gen: number, col: RemoteCollection, docId: string, data: unknown): Promise<ApplyResult> {
    if (col === 'progress') {
      const p = wireToProgress(data);
      if (!p) return { changed: false, needsPush: false };
      this.remoteVersions.progress.set(p.songId, { updatedAt: p.updatedAt, chunks: 0 });
      delete this.errors[rejectedKey(col, p.songId)];
      return applyRemoteProgress(p);
    }
    if (col === 'sessions') {
      const s = wireToSession(data);
      if (!s) return { changed: false, needsPush: false };
      this.remoteVersions.sessions.set(s.id, { updatedAt: s.updatedAt, chunks: 0 });
      const res = await applyRemoteSession(s);
      if (res.changed) delete this.errors[rejectedKey(col, s.id)]; // our refused version was replaced
      return res;
    }
    // songs
    const peek = peekSongDoc(data);
    if (!peek) return { changed: false, needsPush: false };
    this.remoteVersions.songs.set(peek.id, { updatedAt: peek.updatedAt, chunks: peek.chunks });
    if (peek.updatedAt > 0) delete this.errors[rejectedKey(col, peek.id)];
    if (peek.builtin) {
      const decoded = wireToSong(data);
      return decoded?.kind === 'builtin' ? applyRemoteBuiltinFlags(decoded.id, decoded.flags) : { changed: false, needsPush: false };
    }
    const local = await getSongVersion(peek.id);
    if (local?.builtin) return { changed: false, needsPush: false };
    if (local && local.updatedAt >= peek.updatedAt) {
      // Local copy is as new or newer: only make sure a newer local copy gets uploaded.
      if (local.updatedAt > peek.updatedAt) return applyRemoteSong({ kind: 'tombstone', id: peek.id, updatedAt: peek.updatedAt });
      return { changed: false, needsPush: false };
    }
    let chunkBytes: Uint8Array | null = null;
    if (!peek.deleted && peek.chunks > 0) {
      const uid = this.uid;
      if (!uid) return { changed: false, needsPush: false };
      const chunks = await this.backend.getChunks(uid, docId);
      if (gen !== this.generation) return { changed: false, needsPush: false };
      chunkBytes = joinChunks(chunks, peek.chunks, peek.notesRev);
      if (!chunkBytes) {
        this.retryChunkedSong(gen, docId, peek.id);
        return { changed: false, needsPush: false };
      }
      this.chunkRetries.delete(peek.id);
      delete this.errors[`chunks-${peek.id}`];
    }
    const decoded = wireToSong(data, chunkBytes);
    if (!decoded || decoded.kind === 'builtin') return { changed: false, needsPush: false };
    return applyRemoteSong(decoded);
  }

  /** Chunks of a large song were not (yet) consistent: fetch the song again a bit later. */
  private retryChunkedSong(gen: number, docId: string, id: string): void {
    const n = this.chunkRetries.get(id) ?? 0;
    if (n >= MAX_CHUNK_RETRIES) {
      this.errors[`chunks-${id}`] = `Nummer ${id} kon niet volledig worden gedownload.`;
      return;
    }
    this.chunkRetries.set(id, n + 1);
    setTimeout(() => {
      this.enqueue(gen, async () => {
        const uid = this.uid;
        if (!uid) return;
        const data = await this.backend.getDoc(uid, 'songs', docId);
        if (data && gen === this.generation) await this.applyDoc(gen, 'songs', docId, data);
        this.refreshStatus();
      });
    }, this.backoff(n));
  }

  private async handleUserSnapshot(gen: number, data: unknown | null, meta: { fromCache: boolean; pendingWrite: boolean }): Promise<void> {
    if (!meta.pendingWrite && data) {
      const remote = wireToSettings(data);
      if (remote) {
        const res = await applyRemoteSettings(remote);
        if (res.needsPush) this.schedulePush(0);
      }
    }
    if (gen !== this.generation) return;
    if (!meta.fromCache) {
      delete this.errors.user;
      const r = this.listenerRetry.user;
      if (r) r.attempt = 0;
      if (!this.ready.user) {
        this.ready.user = true;
        if (!data || !wireToSettings(data)) {
          // Cloud has no settings yet: upload ours if the user ever changed any.
          await applyRemoteSettings(null);
        }
        await markParkedDirty('settings');
        this.schedulePush(0);
      }
    }
    this.refreshStatus();
  }

  // ---------------------------------------------------------------- uploads

  private onLocalChange(c: DataChange): void {
    if (c.origin === 'remote' || this.stopped) return;
    // Signed out: nothing to upload, but keep the "pending changes" count current.
    if (this.uid) this.schedulePush(this.debounceMs);
    this.refreshStatus();
  }

  private schedulePush(delay: number): void {
    if (!this.uid || this.stopped) return;
    if (this.pushing) {
      this.pushAgain = true;
      return;
    }
    const t = Date.now();
    if (!this.firstPendingAt) this.firstPendingAt = t;
    const wait = Math.max(0, Math.min(delay, this.firstPendingAt + this.maxWaitMs - t));
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.firstPendingAt = 0;
      void this.push();
    }, wait);
  }

  private backoff(attempt: number): number {
    const base = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** Math.min(attempt, 20));
    return Math.round(base * (0.75 + Math.random() * 0.5));
  }

  private scheduleRetry(): void {
    if (this.retryTimer || !this.uid) return;
    const delay = this.backoff(this.retryAttempt++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.push();
    }, delay);
  }

  /** Upload all dirty records (single flight; concurrent calls coalesce). */
  push(): Promise<void> {
    if (this.pushing) {
      this.pushAgain = true;
      return this.pushing;
    }
    if (!this.uid || this.stopped) return Promise.resolve();
    const run = (async () => {
      try {
        do {
          this.pushAgain = false;
          await this.pushOnce(this.generation);
        } while (this.pushAgain && this.uid && !this.stopped);
      } finally {
        this.pushing = null;
        this.refreshStatus();
      }
    })();
    this.pushing = run;
    this.refreshStatus();
    return run;
  }

  private async pushOnce(gen: number): Promise<void> {
    const uid = this.uid;
    if (!uid) return;
    let units: Unit[];
    try {
      units = await this.collectUnits();
    } catch (e) {
      this.errors.push = `Lokale wijzigingen konden niet worden gelezen: ${errorText(e)}`;
      this.scheduleRetry();
      return;
    }
    if (gen !== this.generation || units.length === 0) {
      if (units?.length === 0) delete this.errors.push;
      return;
    }
    try {
      for (const batch of this.packBatches(units)) {
        if (gen !== this.generation) return;
        await this.commitUnits(gen, uid, batch);
      }
      delete this.errors.push;
      this.retryAttempt = 0;
    } catch (e) {
      const code = errorCode(e);
      console.warn('sync upload failed', code || e);
      this.errors.push =
        code === 'unauthenticated'
          ? 'Je sessie is verlopen; log opnieuw in om te synchroniseren.'
          : `Uploaden mislukt (${code || errorText(e)}); nieuwe poging volgt.`;
      this.scheduleRetry();
    }
  }

  private async collectUnits(): Promise<Unit[]> {
    const units: Unit[] = [];
    if (this.ready.songs) {
      for (const rec of await getDirtySongs()) {
        const u = await this.songUnit(rec);
        if (u) units.push(u);
      }
    }
    if (this.ready.progress) {
      for (const rec of await getDirtyProgress()) {
        const remote = this.remoteVersions.progress.get(rec.songId);
        if (remote && remote.updatedAt > rec.updatedAt) continue; // newer cloud copy will be merged first
        const { dirty: _d, ...p } = rec;
        const data = progressToWire(p) as unknown as Record<string, unknown>;
        units.push({
          table: 'progress',
          id: rec.songId,
          version: rec.updatedAt,
          ops: [{ op: { type: 'set', col: 'progress', docId: docIdFor(rec.songId), data }, bytes: estimateBytes(data) }],
          remote: { col: 'progress', updatedAt: rec.updatedAt },
        });
      }
    }
    if (this.ready.sessions) {
      for (const rec of await getDirtySessions()) {
        const remote = this.remoteVersions.sessions.get(rec.id);
        if (remote && remote.updatedAt > rec.updatedAt) continue;
        const { dirty: _d, ...s } = rec;
        const data = sessionToWire(s) as unknown as Record<string, unknown>;
        units.push({
          table: 'sessions',
          id: rec.id,
          version: rec.updatedAt,
          ops: [{ op: { type: 'set', col: 'sessions', docId: docIdFor(rec.id), data }, bytes: estimateBytes(data) }],
          remote: { col: 'sessions', updatedAt: rec.updatedAt },
        });
      }
    }
    if (this.ready.user) {
      const s = await getDirtySettings();
      if (s) {
        const data = settingsToWire(s) as unknown as Record<string, unknown>;
        units.push({ table: 'settings', id: 'settings', version: s.updatedAt, ops: [{ op: { type: 'mergeUser', data }, bytes: estimateBytes(data) }] });
      }
    }
    return units;
  }

  /**
   * Upload unit for a dirty song, or null when there is nothing to upload (records with nothing
   * to send are settled here, awaited, so the status computed after this push is accurate).
   */
  private async songUnit(rec: StoredSong): Promise<Unit | null> {
    const remote = this.remoteVersions.songs.get(rec.id);
    const docId = docIdFor(rec.id);
    if (rec.source === 'builtin') {
      const flagsAt = rec.flagsAt ?? 0;
      if (remote && remote.updatedAt > flagsAt) return null;
      if (flagsAt <= 0) {
        // Never changed by the user: nothing to upload.
        await settleDirty('songs', rec.id, rec.rev, 0);
        return null;
      }
      const data = builtinFlagsToWire(rec.id, { favorite: !!rec.favorite, deleted: !!rec.deleted, updatedAt: flagsAt }) as unknown as Record<string, unknown>;
      return {
        table: 'songs',
        id: rec.id,
        version: rec.rev,
        ops: [{ op: { type: 'set', col: 'songs', docId, data }, bytes: estimateBytes(data) }],
        remote: { col: 'songs', updatedAt: flagsAt, chunks: 0 },
      };
    }
    if (remote && remote.updatedAt > rec.updatedAt) return null;
    let wire;
    try {
      wire = songToWire(hydrateSong(rec), rec.rev, this.songLimits);
    } catch (e) {
      console.error(`song ${rec.id} cannot be uploaded`, e);
      this.errors[`song-${rec.id}`] = `Nummer "${rec.title}" kan niet worden gesynchroniseerd: ${errorText(e)}`;
      await settleDirty('songs', rec.id, rec.rev, 2);
      return null;
    }
    const ops: Unit['ops'] = [];
    for (const c of wire.chunks) {
      ops.push({ op: { type: 'setChunk', songDocId: docId, n: c.n, data: c }, bytes: c.data.length + 128 });
    }
    const data = wire.doc as unknown as Record<string, unknown>;
    ops.push({ op: { type: 'set', col: 'songs', docId, data }, bytes: estimateBytes(data) });
    // Remove chunk docs a previous (larger) version left behind.
    for (let n = wire.chunks.length; n < (remote?.chunks ?? 0); n++) {
      ops.push({ op: { type: 'deleteChunk', songDocId: docId, n }, bytes: 64 });
    }
    return {
      table: 'songs',
      id: rec.id,
      version: rec.rev,
      ops,
      remote: { col: 'songs', updatedAt: rec.updatedAt, chunks: wire.chunks.length },
    };
  }

  /** Group units into batches within Firestore limits (a unit is never split across batches unless it alone is too big). */
  private packBatches(units: Unit[]): Unit[][] {
    const batches: Unit[][] = [];
    let cur: Unit[] = [];
    let ops = 0;
    let bytes = 0;
    for (const u of units) {
      const uOps = u.ops.length;
      const uBytes = u.ops.reduce((s, o) => s + o.bytes, 0);
      if (cur.length && (ops + uOps > MAX_BATCH_OPS || bytes + uBytes > MAX_BATCH_BYTES)) {
        batches.push(cur);
        cur = [];
        ops = 0;
        bytes = 0;
      }
      cur.push(u);
      ops += uOps;
      bytes += uBytes;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  /** Split a unit's operations into Firestore-sized commits; the last one holds the main doc. */
  private splitOps(units: Unit[]): WriteOp[][] {
    const all = units.flatMap((u) => u.ops);
    const total = all.reduce((s, o) => s + o.bytes, 0);
    if (all.length <= MAX_BATCH_OPS && total <= MAX_BATCH_BYTES) return [all.map((o) => o.op)];
    // Only a single very large song gets here: chunks first (in order), main doc + cleanup last.
    const commits: WriteOp[][] = [];
    let cur: WriteOp[] = [];
    let bytes = 0;
    for (const o of all) {
      if (cur.length && (cur.length + 1 > MAX_BATCH_OPS || bytes + o.bytes > MAX_BATCH_BYTES)) {
        commits.push(cur);
        cur = [];
        bytes = 0;
      }
      cur.push(o.op);
      bytes += o.bytes;
    }
    if (cur.length) commits.push(cur);
    return commits;
  }

  private async commitUnits(gen: number, uid: string, units: Unit[]): Promise<void> {
    try {
      for (const ops of this.splitOps(units)) await this.backend.commit(uid, ops);
    } catch (e) {
      const code = errorCode(e);
      if (!PERMANENT_WRITE_ERRORS.has(code)) throw e;
      if (units.length > 1) {
        // Find the offending record(s): retry one by one.
        for (const u of units) {
          if (gen !== this.generation) return;
          await this.commitUnits(gen, uid, [u]);
        }
        return;
      }
      const u = units[0];
      console.warn(`sync: ${u.table}/${u.id} rejected by the server (${code})`);
      // Park it (no retry loop); afterRejection decides whether it was a version conflict.
      await settleDirty(u.table, u.id, u.version, 2);
      await this.afterRejection(gen, uid, u, code);
      return;
    }
    if (gen !== this.generation) return;
    for (const u of units) {
      if (u.table === 'songs') delete this.errors[`song-${u.id}`];
      delete this.errors[rejectedKey(u.table, u.id)];
      await settleDirty(u.table, u.id, u.version, 0);
      if (u.remote) this.remoteVersions[u.remote.col].set(u.id, { updatedAt: u.remote.updatedAt, chunks: u.remote.chunks ?? 0 });
    }
  }

  /**
   * A single record was refused by the server. Usually the cloud holds a newer version (the rules
   * only accept newer versions) that the listener has not delivered yet: fetch and merge it now.
   * Otherwise the record itself was refused (validation, rules): report it. It stays parked until
   * it is edited again or the next session starts (markParkedDirty).
   */
  private async afterRejection(gen: number, uid: string, u: Unit, code: string): Promise<void> {
    const key = rejectedKey(u.table, u.id);
    // Settings: the only versioned field of the user doc; a refusal means a newer cloud copy,
    // which the user-doc listener applies.
    if (u.table === 'settings' || !u.remote) return;
    const col = u.remote.col;
    let data: unknown = null;
    try {
      data = await this.backend.getDoc(uid, col, docIdFor(u.id));
    } catch {
      return; // connection lost again; the listener will deliver the newer copy if there is one
    }
    if (gen !== this.generation) return;
    const remoteAt = data ? remoteUpdatedAt(col, data) : null;
    if (remoteAt !== null && remoteAt > u.remote.updatedAt) {
      this.enqueue(gen, async () => {
        const res = await this.applyDoc(gen, col, docIdFor(u.id), data);
        if (res.needsPush) this.schedulePush(0);
      });
      return;
    }
    const what = u.table === 'songs' ? 'nummer' : u.table === 'progress' ? 'voortgang' : 'oefensessie';
    this.errors[key] = `De server weigerde een wijziging (${what} ${u.id}, ${code || 'onbekend'}).`;
  }

  // ---------------------------------------------------------------- status

  private async safeCountDirty(): Promise<number> {
    try {
      return await countDirty();
    } catch {
      return 0;
    }
  }

  /**
   * Recompute the public status (coalesced; never throws). A request that arrives while a
   * computation is running triggers one more run afterwards: the running one may already have
   * read a pending count or flags that are out of date by now.
   */
  refreshStatus(): void {
    if (this.statusTimer) {
      this.statusAgain = true;
      return;
    }
    this.statusAgain = false;
    this.statusTimer = Promise.resolve()
      .then(async () => {
        const pending = await this.safeCountDirty();
        const offline = !this.isOnline();
        if (!this.uid || this.stopped) {
          setSyncStatus({ pending, offline });
          return;
        }
        const err = Object.values(this.errors).find(Boolean);
        const allReady = COLLECTIONS.every((c) => this.ready[c]) && this.ready.user;
        let patch: Partial<SyncStatus>;
        if (err) patch = { state: 'error', message: err };
        else if (!allReady || this.pushing || pending > 0)
          patch = { state: 'syncing', message: offline ? 'Offline: wijzigingen worden later gesynchroniseerd.' : undefined };
        else patch = { state: 'synced', message: undefined, lastSyncedAt: now() };
        setSyncStatus({ ...patch, pending, offline, user: this.user });
      })
      .finally(() => {
        this.statusTimer = null;
        if (this.statusAgain) this.refreshStatus();
      });
  }
}

/** errors-map key for a record the server refused. */
function rejectedKey(table: SyncTable | 'settings', id: string): string {
  return `rejected-${table}:${id}`;
}

/** Version (updatedAt) of a cloud document, or null when it is malformed. */
function remoteUpdatedAt(col: RemoteCollection, data: unknown): number | null {
  if (col === 'songs') return peekSongDoc(data)?.updatedAt ?? null;
  if (col === 'progress') return wireToProgress(data)?.updatedAt ?? null;
  return wireToSession(data)?.updatedAt ?? null;
}

// ------------------------------------------------------------------ app glue (Firebase)

let engine: SyncEngine | null = null;
let starting: Promise<void> | null = null;
let authUnsub: (() => void) | null = null;
const domCleanups: (() => void)[] = [];
/**
 * Identifies the current start-up attempt. stopSync() and every new attempt increment it; an
 * attempt that is no longer current stops at its next step and creates nothing.
 */
let startToken = 0;

/** Retry of a failed start-up or anonymous sign-in: on a backoff timer and when back online. */
interface Retry {
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
  onOnline: (() => void) | null;
}
const startRetry: Retry = { attempt: 0, timer: null, onOnline: null };
const signInRetry: Retry = { attempt: 0, timer: null, onOnline: null };
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

function cancelRetry(r: Retry): void {
  if (r.timer) clearTimeout(r.timer);
  r.timer = null;
  if (r.onOnline && typeof window !== 'undefined') window.removeEventListener('online', r.onOnline);
  r.onOnline = null;
}

function scheduleRetry(r: Retry, run: () => void): void {
  cancelRetry(r);
  const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(r.attempt++, 10));
  const fire = () => {
    cancelRetry(r);
    run();
  };
  r.timer = setTimeout(fire, Math.round(base * (0.75 + Math.random() * 0.5)));
  if (typeof window !== 'undefined') {
    r.onOnline = fire;
    window.addEventListener('online', fire);
  }
}

/** Undo everything a (partial) start created: engine, auth listener, DOM hooks, retries. */
function releaseGlue(): void {
  cancelRetry(signInRetry);
  signInRetry.attempt = 0;
  authUnsub?.();
  authUnsub = null;
  engine?.stop();
  engine = null;
  for (const c of domCleanups.splice(0)) c();
}

/** Start-up must be attempted again later (failure, or config temporarily unreachable). */
function scheduleRestart(): void {
  starting = null; // an explicit startSync()/syncNow() retries right away
  scheduleRetry(startRetry, () => void startSync());
}

/**
 * Start cloud sync if Firebase is configured (env or Firebase Hosting). Signs in anonymously
 * on first use unless the user explicitly signed out. Never throws; the outcome is reported via
 * getSyncStatus()/onSyncStatus(). Failures are retried with backoff and when the network returns.
 */
export function startSync(): Promise<void> {
  if (!starting) {
    cancelRetry(startRetry);
    const token = ++startToken;
    starting = doStart(token).catch((e: unknown) => {
      if (token !== startToken) return;
      console.warn('cloud sync unavailable', e);
      releaseGlue();
      setSyncStatus({ state: 'error', message: `Cloud niet beschikbaar: ${errorText(e)}` });
      scheduleRestart();
    });
  }
  return starting;
}

async function doStart(token: number): Promise<void> {
  const fb = await import('./firebase');
  const { config, final } = await fb.getFirebaseConfigResolution();
  if (token !== startToken) return;
  if (!config) {
    if (final) {
      setSyncStatus({ state: 'local-only', user: null, message: undefined });
      return;
    }
    // Firebase Hosting could not be reached (offline start, timeout): try again later.
    setSyncStatus({ state: 'local-only', user: null, message: 'Cloud nog niet bereikbaar; nieuwe poging volgt.' });
    scheduleRestart();
    return;
  }
  const handles = await fb.initFirebase();
  if (token !== startToken) return;
  if (!handles) {
    // Config vanished between the two calls (only when it was not final): retry later.
    setSyncStatus({ state: 'local-only', user: null });
    scheduleRestart();
    return;
  }
  const { createFirestoreBackend } = await import('./firestoreBackend');
  if (token !== startToken) return;

  const eng = new SyncEngine({ backend: createFirestoreBackend(handles) });
  engine = eng;
  authUnsub = fb.onAuth((user) => {
    void eng.setUser(user);
  });
  installDomHooks(eng);

  await fb.authReady();
  if (token !== startToken) return;
  startRetry.attempt = 0;
  await ensureSignedIn(fb, token);
}

/**
 * Sign in anonymously when nobody is signed in, unless the user explicitly signed out. A
 * transient failure (network) is retried; a disabled provider is reported and left alone.
 */
async function ensureSignedIn(fb: typeof import('./firebase'), token: number): Promise<void> {
  if (token !== startToken || fb.currentUser()) return;
  const signedOut = await getKv<boolean>(KV_SIGNED_OUT).catch(() => false);
  if (token !== startToken) return;
  if (signedOut) {
    setSyncStatus({ state: 'signed-out', user: null });
    return;
  }
  try {
    await fb.signInAnonymouslyIfNeeded();
    signInRetry.attempt = 0;
  } catch (e) {
    if (token !== startToken) return;
    const code = errorCode(e).replace(/^auth\//, '');
    const disabled = code === 'operation-not-allowed' || code === 'admin-restricted-operation';
    setSyncStatus({
      state: 'signed-out',
      user: null,
      message: disabled ? 'Log in met Google om je nummers en voortgang te synchroniseren.' : `Inloggen mislukt: ${errorText(e)}`,
    });
    if (!disabled) scheduleRetry(signInRetry, () => void ensureSignedIn(fb, token));
  }
}

function installDomHooks(eng: SyncEngine): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const onOnline = () => eng.kick();
  const onOffline = () => eng.refreshStatus();
  const onVisibility = () => {
    // Leaving: upload what is pending. Coming back (tablet woke up): retry right away instead
    // of waiting for a long backoff timer that was frozen in the background.
    if (document.visibilityState === 'hidden') void eng.flush();
    else eng.kick();
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisibility);
  domCleanups.push(
    () => window.removeEventListener('online', onOnline),
    () => window.removeEventListener('offline', onOffline),
    () => document.removeEventListener('visibilitychange', onVisibility),
  );
}

/** Stop syncing in this tab (listeners detached; local data untouched; no further retries). */
export function stopSync(): void {
  startToken++;
  cancelRetry(startRetry);
  startRetry.attempt = 0;
  releaseGlue();
  starting = null;
}

/** Resolve after `p` settles or `ms` elapsed, whichever comes first (never rejects). */
function settleWithin(p: Promise<unknown> | undefined, ms: number): Promise<void> {
  if (!p) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    p.then(
      () => {
        clearTimeout(t);
        resolve();
      },
      () => {
        clearTimeout(t);
        resolve();
      },
    );
  });
}

/**
 * Upload pending changes now (no-op when sync is not running). Resolves after the upload or at
 * most ~15 s (uploads continue in the background, e.g. while offline).
 */
export async function syncNow(): Promise<void> {
  if (!engine) await startSync();
  engine?.kick();
  await settleWithin(engine?.flush(), 15_000);
}

/**
 * Sign in with Google (popup, falling back to redirect). An anonymous account is upgraded in
 * place so its data is kept; if the Google account already exists, the app switches to it and
 * the local data is merged into it. Returns the user, or null when the user cancelled
 * (or a redirect is in progress).
 */
export async function signInWithGoogle(): Promise<AuthUser | null> {
  await startSync();
  const fb = await import('./firebase');
  await deleteKv(KV_SIGNED_OUT).catch(() => undefined);
  cancelRetry(signInRetry); // an explicit sign-in replaces a pending anonymous retry
  const user = await fb.signInWithGoogle();
  if (user && engine) await engine.setUser(user);
  return user;
}

/** Sign out of the cloud account. Local data stays on this device. */
export async function signOut(): Promise<void> {
  const fb = await import('./firebase');
  // Give pending uploads a moment to reach the account (bounded: may be offline).
  await settleWithin(engine?.flush(), 4000);
  await setKv(KV_SIGNED_OUT, true).catch(() => undefined);
  cancelRetry(signInRetry);
  await fb.signOut();
  await engine?.setUser(null);
}

/** Re-enable automatic (anonymous) cloud backup after an explicit sign-out. */
export async function enableCloudBackup(): Promise<SyncStatus> {
  await deleteKv(KV_SIGNED_OUT).catch(() => undefined);
  await startSync();
  const fb = await import('./firebase');
  if (!fb.currentUser()) {
    try {
      await fb.signInAnonymouslyIfNeeded();
    } catch (e) {
      setSyncStatus({ state: 'signed-out', message: `Inloggen mislukt: ${errorText(e)}` });
    }
  }
  return getSyncStatus();
}
