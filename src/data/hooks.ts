/**
 * React hooks over the repository: each hook runs a query and re-runs it whenever a relevant
 * table changes (see events.ts), similar to Dexie's useLiveQuery but built on our own change
 * feed (which also covers cloud-sync updates and other tabs).
 *
 * Convention: `undefined` = still loading; `null` = not found.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_SETTINGS, type AppSettings, type PracticeSessionLog, type Song, type SongProgress } from '../core/types';
import { subscribe, type DataChange, type DataTable } from './events';
import * as repo from './repo';
import { msUntilNextLocalMidnight, type Stats } from './stats';
import { getSyncStatus, onSyncStatus, type SyncStatus } from './syncStatus';

export type { Stats } from './stats';
export type { SyncStatus, SyncState, AuthUser } from './syncStatus';

type ChangeFilter = (c: DataChange) => boolean;

const tables =
  (...names: DataTable[]): ChangeFilter =>
  (c) =>
    names.includes(c.table);

/** Coalesce bursts of changes (e.g. a cloud sync applying many records) into one re-query. */
const REQUERY_DELAY_MS = 30;
/** ...but during a long burst still re-query at least this often, so screens fill progressively. */
const REQUERY_MAX_WAIT_MS = 250;

/**
 * Run `query` now and again whenever a change passes `filter`. `key` identifies the query
 * (when it changes the previous result is discarded and `undefined` is returned until the new
 * one arrives). Errors are logged and keep the last value.
 */
export function useLiveQuery<T>(query: () => Promise<T>, key: string, filter: ChangeFilter): T | undefined {
  const [state, setState] = useState<{ key: string; value: T } | null>(null);
  const queryRef = useRef(query);
  const filterRef = useRef(filter);
  // Keep the latest callbacks without re-subscribing (runs before the effect below).
  useEffect(() => {
    queryRef.current = query;
    filterRef.current = filter;
  });

  useEffect(() => {
    let alive = true;
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** When the oldest change not yet reflected by a query arrived (0 = none pending). */
    let pendingSince = 0;
    const run = () => {
      pendingSince = 0;
      const my = ++seq;
      queryRef
        .current()
        .then((value) => {
          if (alive && my === seq) setState({ key, value });
        })
        .catch((e: unknown) => console.error(`data query "${key}" failed`, e));
    };
    run();
    const unsub = subscribe((c) => {
      if (!filterRef.current(c)) return;
      const t = Date.now();
      if (!pendingSince) pendingSince = t;
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => {
          timer = null;
          if (alive) run();
        },
        Math.max(0, Math.min(REQUERY_DELAY_MS, pendingSince + REQUERY_MAX_WAIT_MS - t)),
      );
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [key]);

  return state && state.key === key ? state.value : undefined;
}

/** All songs (not deleted), most recently updated first. */
export function useSongs(): Song[] | undefined {
  return useLiveQuery(repo.listSongs, 'songs', tables('songs'));
}

/** One song; null when it does not exist (or was deleted). */
export function useSong(id: string | null | undefined): Song | null | undefined {
  return useLiveQuery(
    async () => (id ? repo.getSong(id) : null),
    `song:${id ?? ''}`,
    (c) => c.table === 'songs' && (c.id === id || c.id === '*'),
  );
}

/** Progress of one song (an empty progress object when never played). */
export function useProgress(songId: string | null | undefined): SongProgress | undefined {
  return useLiveQuery(
    async () => (songId ? ((await repo.getProgress(songId)) ?? repo.emptyProgress(songId)) : repo.emptyProgress('')),
    `progress:${songId ?? ''}`,
    (c) => c.table === 'progress' && (c.id === songId || c.id === '*'),
  );
}

/** Progress of all songs keyed by song id. */
export function useProgressMap(): Map<string, SongProgress> | undefined {
  return useLiveQuery(
    async () => new Map((await repo.listProgress()).map((p) => [p.songId, p] as const)),
    'progress:*',
    tables('progress'),
  );
}

/** Practice sessions (optionally since a timestamp), oldest first. */
export function usePracticeSessions(sinceMs?: number): PracticeSessionLog[] | undefined {
  return useLiveQuery(() => repo.listSessions(sinceMs), `sessions:${sinceMs ?? ''}`, tables('sessions'));
}

/** Current settings (DEFAULT_SETTINGS until loaded). */
export function useSettings(): AppSettings {
  return useLiveQuery(repo.getSettings, 'settings', tables('settings')) ?? DEFAULT_SETTINGS;
}

/** Practice statistics; refreshes on data changes and at local midnight. */
export function useStats(): Stats | undefined {
  const [day, setDay] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDay((d) => d + 1), msUntilNextLocalMidnight(Date.now()) + 1000);
    return () => clearTimeout(t);
  }, [day]);
  const value = useLiveQuery(() => repo.stats(), `stats:${day}`, tables('sessions', 'progress', 'songs'));
  // Keep showing yesterday's numbers for the moment it takes to recompute after midnight.
  const last = useRef<Stats | undefined>(undefined);
  useEffect(() => {
    if (value !== undefined) last.current = value;
  }, [value]);
  return value ?? last.current;
}

/** Cloud sync status (local-only / signed-out / syncing / synced / error). */
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(onSyncStatus, getSyncStatus, getSyncStatus);
}
