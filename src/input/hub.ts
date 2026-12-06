/**
 * InputHub: the single place where note input from every source (MIDI keyboard, microphone,
 * on-screen touch keyboard, computer keyboard) is merged and fanned out to listeners
 * (practice engine, audio engine, renderer).
 *
 * Guarantees:
 *  - Listener isolation: a listener that throws never prevents other listeners from receiving
 *    the event, and never propagates into the emitting input driver.
 *  - Ordered delivery: events emitted from inside a listener are queued and delivered after the
 *    current event has reached every listener, so all listeners see the same order.
 *  - Consistent held state: `held` is updated *before* listeners run. A note stays held while any
 *    source holds it (e.g. touch + MIDI on the same key).
 *  - Sanitised events: invalid MIDI numbers are dropped, velocity is clamped to 0..1 and a missing
 *    or non-finite timestamp is replaced by performance.now().
 */
import type { InputListener, InputHub } from '../core/contracts';
import type { InputNoteEvent } from '../core/types';

export type InputSource = InputNoteEvent['source'];
export type SustainListener = (on: boolean, timeMs: number) => void;

/** Error reporter used for exceptions thrown by listeners. */
export type ListenerErrorHandler = (error: unknown, context: string) => void;

export interface InputHubOptions {
  /** Called when a listener throws. Default: console.error. */
  onListenerError?: ListenerErrorHandler;
  /** Clock used for missing timestamps (ms, performance.now() base). */
  now?: () => number;
}

/** The contract InputHub plus sustain handling and source-aware housekeeping. */
export interface InputHubExt extends InputHub {
  /** Current sustain pedal state (MIDI CC64 >= 64). */
  readonly sustain: boolean;
  /** Set the sustain pedal state (MIDI CC64). Listeners are only notified on change. */
  setSustain(on: boolean, timeMs?: number): void;
  /** Subscribe to sustain changes. Returns an unsubscribe function. */
  onSustain(listener: SustainListener): () => void;
  /** True when the note is held by any source. */
  isHeld(midi: number): boolean;
  /** Notes currently held by one specific source. */
  heldBy(source: InputSource): number[];
  /**
   * Release every note held by `source` (or by all sources), emitting a regular 'off' event for
   * each. Use when a device disappears, the window loses focus or the microphone stops, so no
   * key stays stuck. Returns the number of notes released.
   */
  releaseAll(source?: InputSource, timeMs?: number): number;
  /** Number of registered note listeners (diagnostics/tests). */
  readonly listenerCount: number;
}

const ALL_SOURCES: readonly InputSource[] = ['midi', 'mic', 'touch', 'keyboard'];
const SOURCE_BIT: Record<InputSource, number> = { midi: 1, mic: 2, touch: 4, keyboard: 8 };

function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function defaultErrorHandler(error: unknown, context: string): void {
  console.error(`[input] ${context}:`, error);
}

/**
 * Tiny synchronous event emitter with listener isolation. Exported for reuse by input drivers
 * (MIDI device/status callbacks etc.).
 */
export class SafeEmitter<Args extends unknown[]> {
  private listeners: ((...args: Args) => void)[] = [];

  constructor(
    private readonly context: string,
    private readonly onError: ListenerErrorHandler = defaultErrorHandler,
  ) {}

  on(listener: (...args: Args) => void): () => void {
    this.listeners = [...this.listeners, listener];
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners = [...this.listeners.slice(0, i), ...this.listeners.slice(i + 1)];
    };
  }

  /** Calls every listener registered at the time of the call; exceptions are reported, not thrown. */
  emit(...args: Args): void {
    // Copy-on-write array: (un)subscribing during dispatch does not affect this dispatch.
    const snapshot = this.listeners;
    for (let i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](...args);
      } catch (err) {
        try {
          this.onError(err, this.context);
        } catch {
          // An error handler that throws must not break dispatch either.
        }
      }
    }
  }

  get size(): number {
    return this.listeners.length;
  }

  clear(): void {
    this.listeners = [];
  }
}

/** Normalise an incoming event; returns null when it cannot be used. */
export function sanitizeInputEvent(e: InputNoteEvent, now: () => number = defaultNow): InputNoteEvent | null {
  if (!e || (e.type !== 'on' && e.type !== 'off')) return null;
  const midi = e.midi;
  if (typeof midi !== 'number' || !Number.isInteger(midi) || midi < 0 || midi > 127) return null;
  if (!ALL_SOURCES.includes(e.source)) return null;
  const vRaw = typeof e.velocity === 'number' && Number.isFinite(e.velocity) ? e.velocity : e.type === 'on' ? 0.7 : 0;
  const velocity = Math.min(1, Math.max(0, vRaw));
  const timeMs = typeof e.timeMs === 'number' && Number.isFinite(e.timeMs) ? e.timeMs : now();
  return { type: e.type, midi, velocity, timeMs, source: e.source };
}

export function createInputHub(options: InputHubOptions = {}): InputHubExt {
  const now = options.now ?? defaultNow;
  const onError = options.onListenerError ?? defaultErrorHandler;
  const noteEmitter = new SafeEmitter<[InputNoteEvent]>('note listener', onError);
  const sustainEmitter = new SafeEmitter<[boolean, number]>('sustain listener', onError);

  /** midi -> bitmask of sources currently holding it. */
  const holders = new Map<number, number>();
  const held = new Set<number>();
  let sustain = false;

  const queue: InputNoteEvent[] = [];
  let dispatching = false;

  /** Updates held state; returns false when the event is redundant and must be dropped. */
  function applyHeld(e: InputNoteEvent): boolean {
    const bit = SOURCE_BIT[e.source];
    const mask = holders.get(e.midi) ?? 0;
    if (e.type === 'on') {
      // Re-triggering an already held note is legitimate (e.g. microphone re-strike); keep it.
      holders.set(e.midi, mask | bit);
      held.add(e.midi);
      return true;
    }
    // 'off' for a note this source does not hold (e.g. key pressed before the device was
    // connected) carries no information for listeners.
    if ((mask & bit) === 0) return false;
    const next = mask & ~bit;
    if (next === 0) {
      holders.delete(e.midi);
      held.delete(e.midi);
    } else {
      holders.set(e.midi, next);
    }
    return true;
  }

  function drain(): void {
    if (dispatching) return;
    dispatching = true;
    try {
      while (queue.length > 0) {
        const e = queue.shift() as InputNoteEvent;
        if (!applyHeld(e)) continue;
        noteEmitter.emit(e);
      }
    } finally {
      dispatching = false;
    }
  }

  const hub: InputHubExt = {
    on(listener: InputListener): () => void {
      if (typeof listener !== 'function') throw new TypeError('InputHub.on: listener must be a function');
      return noteEmitter.on(listener);
    },
    emit(e: InputNoteEvent): void {
      const clean = sanitizeInputEvent(e, now);
      if (!clean) return;
      queue.push(clean);
      drain();
    },
    get held(): ReadonlySet<number> {
      return held;
    },
    get sustain(): boolean {
      return sustain;
    },
    setSustain(on: boolean, timeMs?: number): void {
      const next = !!on;
      if (next === sustain) return;
      sustain = next;
      sustainEmitter.emit(next, typeof timeMs === 'number' && Number.isFinite(timeMs) ? timeMs : now());
    },
    onSustain(listener: SustainListener): () => void {
      if (typeof listener !== 'function') throw new TypeError('InputHub.onSustain: listener must be a function');
      return sustainEmitter.on(listener);
    },
    isHeld(midi: number): boolean {
      return held.has(midi);
    },
    heldBy(source: InputSource): number[] {
      const bit = SOURCE_BIT[source];
      const out: number[] = [];
      for (const [midi, mask] of holders) if (mask & bit) out.push(midi);
      return out.sort((a, b) => a - b);
    },
    releaseAll(source?: InputSource, timeMs?: number): number {
      const t = typeof timeMs === 'number' && Number.isFinite(timeMs) ? timeMs : now();
      const sources = source ? [source] : ALL_SOURCES;
      let count = 0;
      for (const src of sources) {
        for (const midi of hub.heldBy(src)) {
          hub.emit({ type: 'off', midi, velocity: 0, timeMs: t, source: src });
          count++;
        }
      }
      return count;
    },
    get listenerCount(): number {
      return noteEmitter.size;
    },
  };
  return hub;
}
