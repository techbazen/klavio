/**
 * Observable cloud-sync status (tiny store with no Firebase dependency, so the UI can show it
 * without loading the sync code).
 */
export type SyncState = 'local-only' | 'signed-out' | 'syncing' | 'synced' | 'error';

export interface AuthUser {
  uid: string;
  isAnonymous: boolean;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}

export interface SyncStatus {
  state: SyncState;
  /** Human-readable detail (error text, "offline", ...). */
  message?: string;
  user: AuthUser | null;
  /** Local changes waiting for upload. */
  pending: number;
  /** Browser reports no network; changes are kept locally and uploaded later. */
  offline: boolean;
  /** Last time everything was in sync (ms epoch), 0 = never. */
  lastSyncedAt: number;
}

const INITIAL: SyncStatus = { state: 'local-only', user: null, pending: 0, offline: false, lastSyncedAt: 0 };

let status: SyncStatus = INITIAL;
const listeners = new Set<(s: SyncStatus) => void>();

export function getSyncStatus(): SyncStatus {
  return status;
}

/** Merge a partial update into the status and notify listeners (no-op when nothing changed). */
export function setSyncStatus(patch: Partial<SyncStatus>): void {
  const next: SyncStatus = { ...status, ...patch };
  if ('message' in patch && patch.message === undefined) delete next.message;
  const keys = Object.keys(next) as (keyof SyncStatus)[];
  const same =
    keys.length === Object.keys(status).length &&
    keys.every((k) => (k === 'user' ? sameUser(next.user, status.user) : next[k] === status[k]));
  if (same) return;
  status = next;
  for (const l of [...listeners]) {
    try {
      l(status);
    } catch (e) {
      console.error('sync status listener failed', e);
    }
  }
}

function sameUser(a: AuthUser | null, b: AuthUser | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.uid === b.uid &&
    a.isAnonymous === b.isAnonymous &&
    a.displayName === b.displayName &&
    a.email === b.email &&
    a.photoURL === b.photoURL
  );
}

/** Subscribe to status changes; returns an unsubscribe function. */
export function onSyncStatus(cb: (s: SyncStatus) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Reset to the initial state (tests). */
export function resetSyncStatus(): void {
  status = INITIAL;
}
