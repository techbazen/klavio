/**
 * Status bookkeeping of the sync engine with a controllable countDirty (module mock), so races
 * between an in-flight status computation and later changes are reproducible.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from './db';
import { countDirty } from './local';
import * as repo from './repo';
import { SyncEngine, type RemoteBackend } from './sync';
import { getSyncStatus, resetSyncStatus } from './syncStatus';
import { makeSong } from './testUtils';

vi.mock('./local', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./local')>();
  return { ...mod, countDirty: vi.fn(mod.countDirty) };
});

const idleBackend: RemoteBackend = {
  listenCollection: () => () => undefined,
  listenUser: () => () => undefined,
  getDoc: async () => null,
  getChunks: async () => [],
  commit: async () => undefined,
};

let engine: SyncEngine | null = null;

beforeEach(async () => {
  await repo.resetLocalData();
  resetSyncStatus();
});
afterEach(() => {
  engine?.stop();
  engine = null;
  vi.mocked(countDirty).mockClear();
});

describe('sync status refresh', () => {
  it('does not drop a refresh requested while another one is still computing', async () => {
    engine = new SyncEngine({ backend: idleBackend, isOnline: () => true });
    await repo.saveSong(makeSong('p'));
    await engine.idle();
    expect(getSyncStatus().pending).toBe(1);

    // A refresh starts and reads a pending count...
    let release: ((n: number) => void) | null = null;
    vi.mocked(countDirty).mockImplementationOnce(() => new Promise<number>((r) => (release = r)));
    engine.refreshStatus();
    await vi.waitFor(() => expect(release).not.toBeNull());
    // ...meanwhile the record gets uploaded and another refresh is requested.
    await getDb().songs.update('p', { dirty: 0 });
    engine.refreshStatus();
    release!(1); // the first computation finishes with its stale count
    await engine.idle();
    expect(getSyncStatus().pending).toBe(0);
  });

  it('a slow sign-out never overwrites the status of a sign-in that happened meanwhile', async () => {
    const userA = { uid: 'uA', isAnonymous: true, displayName: null, email: null, photoURL: null };
    engine = new SyncEngine({ backend: idleBackend, isOnline: () => true });
    await engine.setUser(userA);
    await engine.idle();

    let release: ((n: number) => void) | null = null;
    vi.mocked(countDirty).mockImplementationOnce(() => new Promise<number>((r) => (release = r)));
    const out = engine.setUser(null); // its pending count is still being read ...
    await vi.waitFor(() => expect(release).not.toBeNull());
    await engine.setUser(userA); // ... when the user signs in again
    await engine.idle();
    expect(getSyncStatus()).toMatchObject({ state: 'syncing', user: userA });
    release!(3);
    await out;
    await engine.idle();
    expect(getSyncStatus()).toMatchObject({ state: 'syncing', user: userA });
  });
});
