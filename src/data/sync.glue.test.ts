// @vitest-environment jsdom
/**
 * App glue of the sync engine (startSync/stopSync): start-up failures must be non-fatal, must
 * not leave half-started engines behind, and must be retried (here: when the network returns).
 * The Firebase SDK wrapper and the Firestore backend are mocked.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigResolution } from './firebase';
import * as repo from './repo';
import type { RemoteBackend } from './sync';
import { getSyncStatus, resetSyncStatus, type AuthUser } from './syncStatus';

const fb = vi.hoisted(() => ({
  resolutions: [] as ConfigResolution[],
  initFailures: 0,
  authReadyFailures: 0,
  anonFailures: [] as string[],
  user: null as AuthUser | null,
  listeners: new Set<(u: AuthUser | null) => void>(),
}));

const ANON: AuthUser = { uid: 'anon1', isAnonymous: true, displayName: null, email: null, photoURL: null };

vi.mock('./firebase', () => {
  const emit = () => {
    for (const l of [...fb.listeners]) l(fb.user);
  };
  const resolution = async (): Promise<ConfigResolution> => fb.resolutions.shift() ?? { config: { apiKey: 'k', projectId: 'p' }, final: true };
  return {
    getFirebaseConfigResolution: vi.fn(resolution),
    getFirebaseConfig: vi.fn(async () => (await resolution()).config),
    initFirebase: vi.fn(async () => {
      if (fb.initFailures > 0) {
        fb.initFailures--;
        throw new Error('Failed to fetch dynamically imported module');
      }
      return {};
    }),
    onAuth: vi.fn((cb: (u: AuthUser | null) => void) => {
      fb.listeners.add(cb);
      cb(fb.user);
      return () => fb.listeners.delete(cb);
    }),
    authReady: vi.fn(async () => {
      if (fb.authReadyFailures > 0) {
        fb.authReadyFailures--;
        throw new Error('auth init failed');
      }
    }),
    currentUser: () => fb.user,
    signInAnonymouslyIfNeeded: vi.fn(async () => {
      const failure = fb.anonFailures.shift();
      if (failure) throw Object.assign(new Error(failure), { code: failure });
      fb.user = ANON;
      emit();
      return ANON;
    }),
    signInWithGoogle: vi.fn(async () => null),
    signOut: vi.fn(async () => {
      fb.user = null;
      emit();
    }),
  };
});

const idleBackend: RemoteBackend = {
  listenCollection: () => () => undefined,
  listenUser: () => () => undefined,
  getDoc: async () => null,
  getChunks: async () => [],
  commit: async () => undefined,
};
vi.mock('./firestoreBackend', () => ({ createFirestoreBackend: () => idleBackend }));

// Imported after the mocks are registered (vi.mock is hoisted anyway).
const sync = await import('./sync');

const goOnline = () => window.dispatchEvent(new Event('online'));

beforeEach(async () => {
  await repo.resetLocalData();
  resetSyncStatus();
  Object.assign(fb, { resolutions: [], initFailures: 0, authReadyFailures: 0, anonFailures: [], user: null });
  fb.listeners.clear();
});

afterEach(() => {
  sync.stopSync();
});

describe('startSync / stopSync', () => {
  it('starts once, signs in anonymously and never creates a second engine', async () => {
    await Promise.all([sync.startSync(), sync.startSync()]);
    await vi.waitFor(() => expect(getSyncStatus().user?.uid).toBe('anon1'));
    expect(fb.listeners.size).toBe(1);
  });

  it('cleans up a start that failed halfway and retries it when the network returns', async () => {
    fb.authReadyFailures = 1;
    await sync.startSync();
    expect(getSyncStatus().state).toBe('error');
    // the half-started engine must not keep listening to auth changes
    expect(fb.listeners.size).toBe(0);

    goOnline();
    await vi.waitFor(() => expect(getSyncStatus().user?.uid).toBe('anon1'));
    expect(fb.listeners.size).toBe(1);
    expect(getSyncStatus().state).not.toBe('error');
  });

  it('retries when the SDK could not be loaded (offline start)', async () => {
    fb.initFailures = 1;
    await sync.startSync();
    expect(getSyncStatus().state).toBe('error');
    goOnline();
    await vi.waitFor(() => expect(getSyncStatus().user?.uid).toBe('anon1'));
  });

  it('treats an unreachable config as temporary and starts once it is available', async () => {
    fb.resolutions.push({ config: null, final: false });
    await sync.startSync();
    expect(getSyncStatus().state).toBe('local-only');
    expect(fb.listeners.size).toBe(0);
    goOnline();
    await vi.waitFor(() => expect(getSyncStatus().user?.uid).toBe('anon1'));
  });

  it('stays local-only (no retries) when Firebase is definitely not configured', async () => {
    fb.resolutions.push({ config: null, final: true });
    await sync.startSync();
    expect(getSyncStatus().state).toBe('local-only');
    goOnline();
    await new Promise((r) => setTimeout(r, 30));
    expect(fb.listeners.size).toBe(0);
  });

  it('retries a failed anonymous sign-in when the network returns', async () => {
    fb.anonFailures.push('auth/network-request-failed');
    await sync.startSync();
    expect(getSyncStatus()).toMatchObject({ state: 'signed-out', user: null });
    goOnline();
    await vi.waitFor(() => expect(getSyncStatus().user?.uid).toBe('anon1'));
  });

  it('stopSync during start-up leaves nothing running', async () => {
    const p = sync.startSync();
    sync.stopSync();
    await p;
    await new Promise((r) => setTimeout(r, 20));
    expect(fb.listeners.size).toBe(0);
  });
});
