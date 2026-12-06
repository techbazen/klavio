// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/types';
import { emitChange } from './events';
import { useLiveQuery, useProgress, useSettings, useSong, useSongs, useStats, useSyncStatus } from './hooks';
import * as repo from './repo';
import { resetSyncStatus, setSyncStatus } from './syncStatus';
import { makeSong, sleep } from './testUtils';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

/** Render a hook and expose its latest value. */
function renderHook<T>(hook: () => T): { readonly value: T } {
  const box = { value: undefined as T };
  function Probe() {
    box.value = hook();
    return null;
  }
  act(() => root.render(createElement(Probe)));
  return box;
}

/** Let queries resolve and re-render (repo calls are real IndexedDB round-trips). */
async function flush(ms = 60) {
  await act(async () => {
    await sleep(ms);
  });
}

beforeEach(async () => {
  await repo.resetLocalData();
  resetSyncStatus();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
});

describe('data hooks', () => {
  it('useSongs loads and live-updates', async () => {
    const h = renderHook(() => useSongs());
    expect(h.value).toBeUndefined();
    await flush();
    expect(h.value).toEqual([]);
    await act(async () => {
      await repo.saveSong(makeSong('a'));
    });
    await flush();
    expect(h.value!.map((s) => s.id)).toEqual(['a']);
    await act(async () => {
      await repo.deleteSong('a');
    });
    await flush();
    expect(h.value).toEqual([]);
  });

  it('useSong distinguishes loading (undefined) from missing (null)', async () => {
    const h = renderHook(() => useSong('x'));
    expect(h.value).toBeUndefined();
    await flush();
    expect(h.value).toBeNull();
    await act(async () => {
      await repo.saveSong(makeSong('x', { title: 'Hello' }));
    });
    await flush();
    expect(h.value?.title).toBe('Hello');
  });

  it('useProgress returns an empty record before the first play', async () => {
    const h = renderHook(() => useProgress('p'));
    await flush();
    expect(h.value).toMatchObject({ songId: 'p', playCount: 0, best: {} });
    await act(async () => {
      await repo.recordStepResult('p', 'all:both:learn', { stars: 2, accuracy: 0.8, score: 80, at: 1 });
    });
    await flush();
    expect(h.value!.playCount).toBe(1);
  });

  it('useSettings starts with defaults and follows saves', async () => {
    const h = renderHook(() => useSettings());
    expect(h.value).toEqual(DEFAULT_SETTINGS);
    await act(async () => {
      await repo.saveSettings({ language: 'en' });
    });
    await flush();
    expect(h.value.language).toBe('en');
  });

  it('useStats recomputes when sessions are logged', async () => {
    const h = renderHook(() => useStats());
    await flush();
    expect(h.value?.totalMinutes).toBe(0);
    await act(async () => {
      await repo.logSession({
        id: 's',
        songId: 'a',
        startedAt: Date.now(),
        durationSec: 120,
        mode: 'learn',
        hands: 'both',
        speed: 1,
        accuracy: 1,
        notesHit: 1,
        notesTotal: 1,
        updatedAt: 0,
      });
    });
    await flush();
    expect(h.value).toMatchObject({ totalMinutes: 2, minutesToday: 2, streakDays: 1 });
  });

  it('useSyncStatus follows the status store', async () => {
    const h = renderHook(() => useSyncStatus());
    expect(h.value.state).toBe('local-only');
    act(() => setSyncStatus({ state: 'syncing', pending: 3 }));
    expect(h.value).toMatchObject({ state: 'syncing', pending: 3 });
  });

  it('keeps refreshing during a long burst of changes (e.g. the first cloud sync)', async () => {
    let runs = 0;
    const box = renderHook(() =>
      useLiveQuery(
        async () => {
          runs++;
          return runs;
        },
        'burst',
        (c) => c.table === 'sessions',
      ),
    );
    await flush(40);
    const before = runs;
    // a change every 10 ms for ~600 ms: shorter than the coalescing delay each time
    await act(async () => {
      for (let i = 0; i < 60; i++) {
        emitChange('sessions', `s${i}`, 'remote');
        await sleep(10);
      }
    });
    const during = runs - before;
    await flush(80);
    expect(during).toBeGreaterThanOrEqual(2);
    expect(box.value).toBe(runs);
  });
});
