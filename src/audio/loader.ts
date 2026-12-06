/**
 * Generic progressive loader: loads a priority group first, then the rest, with bounded
 * concurrency and a retry per item. Failures never reject the returned promises: callers
 * get `onFailed` and are expected to degrade gracefully.
 */

export interface ProgressiveLoadOptions<I, R> {
  /** Loaded first; `priorityDone` resolves when every one of these has settled. */
  priority: readonly I[];
  /** Loaded after the priority group. */
  rest: readonly I[];
  /** Load one item. `attempt` is 0 for the first try. */
  load: (item: I, attempt: number) => Promise<R>;
  /** Parallel loads per phase. Default 4. */
  concurrency?: number;
  /** Extra attempts after a failure. Default 1. */
  retries?: number;
  /** Delay before a retry (multiplied by the attempt number). Default 500 ms. */
  retryDelayMs?: number;
  onLoaded?: (item: I, result: R) => void;
  onFailed?: (item: I, error: unknown) => void;
  /** Called after every settled item with the overall progress 0..1. */
  onProgress?: (progress: number) => void;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface ProgressiveLoad {
  readonly priorityDone: Promise<void>;
  readonly done: Promise<void>;
  readonly total: number;
  readonly settled: number;
  readonly loaded: number;
  readonly failed: number;
  /** settled / total (1 when there is nothing to load). */
  readonly progress: number;
  /** Stop starting new loads; in-flight ones finish but are not retried. */
  cancel(): void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function safeCall<A extends unknown[]>(fn: ((...args: A) => void) | undefined, ...args: A): void {
  if (!fn) return;
  try {
    fn(...args);
  } catch (e) {
    console.error('[audio] loader callback failed', e);
  }
}

export function loadProgressively<I, R>(opts: ProgressiveLoadOptions<I, R>): ProgressiveLoad {
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 4));
  const retries = Math.max(0, Math.floor(opts.retries ?? 1));
  const retryDelayMs = Math.max(0, opts.retryDelayMs ?? 500);
  const sleep = opts.sleep ?? defaultSleep;
  const total = opts.priority.length + opts.rest.length;
  let settled = 0;
  let loaded = 0;
  let failed = 0;
  let cancelled = false;

  const settle = (ok: boolean) => {
    settled++;
    if (ok) loaded++;
    else failed++;
    safeCall(opts.onProgress, total === 0 ? 1 : settled / total);
  };

  const loadOne = async (item: I): Promise<void> => {
    let lastError: unknown = new Error('cancelled');
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (cancelled) break;
      try {
        const result = await opts.load(item, attempt);
        if (cancelled) return;
        safeCall(opts.onLoaded, item, result);
        settle(true);
        return;
      } catch (e) {
        lastError = e;
        if (attempt < retries && !cancelled) await sleep(retryDelayMs * (attempt + 1));
      }
    }
    if (cancelled) return;
    safeCall(opts.onFailed, item, lastError);
    settle(false);
  };

  const runPool = async (items: readonly I[]): Promise<void> => {
    let next = 0;
    const worker = async () => {
      while (!cancelled && next < items.length) {
        const item = items[next++];
        await loadOne(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  };

  const priorityDone = runPool(opts.priority);
  const done = priorityDone.then(() => runPool(opts.rest));

  return {
    priorityDone,
    done,
    total,
    get settled() {
      return settled;
    },
    get loaded() {
      return loaded;
    },
    get failed() {
      return failed;
    },
    get progress() {
      return total === 0 ? 1 : settled / total;
    },
    cancel() {
      cancelled = true;
    },
  };
}
