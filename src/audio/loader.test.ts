import { describe, expect, it, vi } from 'vitest';
import { loadProgressively } from './loader';

const noSleep = () => Promise.resolve();

describe('loadProgressively', () => {
  it('loads the priority group before the rest and reports progress', async () => {
    const order: string[] = [];
    const progress: number[] = [];
    const load = loadProgressively<string, string>({
      priority: ['a', 'b'],
      rest: ['c', 'd', 'e'],
      concurrency: 2,
      load: async (i) => {
        order.push(i);
        await Promise.resolve();
        return i.toUpperCase();
      },
      onProgress: (p) => progress.push(p),
      sleep: noSleep,
    });
    expect(load.total).toBe(5);
    await load.priorityDone;
    expect(load.settled).toBe(2);
    expect(order.slice(0, 2).sort()).toEqual(['a', 'b']);
    await load.done;
    expect(order.slice(2).sort()).toEqual(['c', 'd', 'e']);
    expect(progress).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
    expect(load.loaded).toBe(5);
    expect(load.progress).toBe(1);
  });

  it('retries a failed item once, then reports failure without rejecting', async () => {
    const attempts = new Map<string, number>();
    const loaded: string[] = [];
    const failed: string[] = [];
    const sleep = vi.fn(noSleep);
    const load = loadProgressively<string, string>({
      priority: ['ok', 'flaky', 'broken'],
      rest: [],
      load: async (i, attempt) => {
        attempts.set(i, (attempts.get(i) ?? 0) + 1);
        if (i === 'broken' || (i === 'flaky' && attempt === 0)) throw new Error(`fail ${i}`);
        return i;
      },
      onLoaded: (i) => loaded.push(i),
      onFailed: (i, e) => {
        failed.push(i);
        expect((e as Error).message).toBe('fail broken');
      },
      sleep,
    });
    await expect(load.done).resolves.toBeUndefined();
    expect(attempts.get('ok')).toBe(1);
    expect(attempts.get('flaky')).toBe(2);
    expect(attempts.get('broken')).toBe(2);
    expect(loaded.sort()).toEqual(['flaky', 'ok']);
    expect(failed).toEqual(['broken']);
    expect(load.failed).toBe(1);
    expect(load.progress).toBe(1);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('respects the concurrency bound', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const load = loadProgressively<number, number>({
      priority: [1, 2, 3, 4, 5, 6, 7],
      rest: [],
      concurrency: 3,
      load: async (i) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        return i;
      },
    });
    await load.done;
    expect(maxInFlight).toBe(3);
  });

  it('survives throwing callbacks', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = loadProgressively<number, number>({
      priority: [1],
      rest: [2],
      load: async (i) => i,
      onLoaded: () => {
        throw new Error('boom');
      },
      onProgress: () => {
        throw new Error('boom');
      },
    });
    await load.done;
    expect(load.loaded).toBe(2);
    err.mockRestore();
  });

  it('stops starting new loads after cancel()', async () => {
    const started: number[] = [];
    const load = loadProgressively<number, number>({
      priority: [1],
      rest: [2, 3, 4],
      concurrency: 1,
      load: async (i) => {
        started.push(i);
        return i;
      },
    });
    load.cancel();
    await load.done;
    expect(started.length).toBeLessThanOrEqual(1);
  });

  it('handles empty input', async () => {
    const load = loadProgressively<number, number>({ priority: [], rest: [], load: async (i) => i });
    await load.done;
    expect(load.progress).toBe(1);
  });
});
