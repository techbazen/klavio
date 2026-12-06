/**
 * Computer keyboard as a piano, for testing on a desktop or a tablet with a keyboard cover.
 *
 * Layout (KeyboardEvent.code = physical position, so it works on QWERTY/AZERTY/QWERTZ alike):
 *
 *     W E   T Y U   O P          black keys
 *    A S D F G H J K L ;         white keys   (A = C4 ... ; = E5 at octave shift 0)
 *    Z = octave down, X = octave up
 *
 * Auto-repeat is ignored, as are keys pressed while typing in a form field or with Ctrl/Alt/Meta
 * (so browser shortcuts keep working). Notes are released on blur / when the page is hidden,
 * so no note stays stuck when the user switches apps.
 */
import type { InputHub } from '../core/contracts';
import { MIDI_MAX, MIDI_MIN } from '../core/music';

/** Physical key codes in semitone order, starting at C (index 0 = C of the current octave). */
export const KEY_ROW: readonly string[] = Object.freeze([
  'KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ',
  'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon',
]);

export const OCTAVE_DOWN_CODE = 'KeyZ';
export const OCTAVE_UP_CODE = 'KeyX';
export const BASE_MIDI = 60; // C4

/** Allowed octave shifts so that every mapped note stays on the 88-key piano. */
export const MIN_OCTAVE_SHIFT = Math.ceil((MIDI_MIN - BASE_MIDI) / 12); // -3 -> C1..E2
export const MAX_OCTAVE_SHIFT = Math.floor((MIDI_MAX - (BASE_MIDI + KEY_ROW.length - 1)) / 12); // +2 -> C6..E7

/** MIDI note for a physical key at an octave shift, or null when the key is not a note key. */
export function computerKeyToMidi(code: string, octaveShift = 0): number | null {
  const idx = KEY_ROW.indexOf(code);
  if (idx < 0) return null;
  const midi = BASE_MIDI + octaveShift * 12 + idx;
  return midi >= MIDI_MIN && midi <= MIDI_MAX ? midi : null;
}

export function clampOctaveShift(shift: number): number {
  if (!Number.isFinite(shift)) return 0;
  return Math.max(MIN_OCTAVE_SHIFT, Math.min(MAX_OCTAVE_SHIFT, Math.round(shift)));
}

/** True when keyboard input should go to a form control instead of the piano. */
export function isTypingTarget(target: EventTarget | null | undefined): boolean {
  const el = target as (Partial<HTMLElement> & { tagName?: string; type?: string }) | null | undefined;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    // Buttons/checkboxes/ranges do not consume letters; text-like inputs do.
    const type = String(el.type ?? 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'range', 'reset', 'submit', 'color', 'file', 'image'].includes(type);
  }
  return el.isContentEditable === true;
}

export interface ComputerKeyboardOptions {
  /** Where to listen for key events. Default: window. */
  target?: EventTarget;
  /** Velocity for every note (0..1). Default 0.8. */
  velocity?: number;
  /** Initial octave shift (-3..2). Default 0 (A = C4). */
  octaveShift?: number;
  /** Called when Z/X changes the octave. */
  onOctaveChange?: (shift: number) => void;
  /** preventDefault() on handled keys (avoids scrolling / find-as-you-type). Default true. */
  preventDefault?: boolean;
  /** Clock (ms, performance.now() base). */
  now?: () => number;
}

/** detach() function with extra controls attached. */
export interface ComputerKeyboardHandle {
  (): void;
  readonly octaveShift: number;
  setOctaveShift(shift: number): void;
  /** Notes currently held through the computer keyboard. */
  readonly heldNotes: number[];
}

function eventTime(e: Event, now: () => number): number {
  // Event.timeStamp is a DOMHighResTimeStamp on the performance.now() base in all modern browsers.
  const t = e.timeStamp;
  const n = now();
  return typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= n + 50 && t >= n - 2000 ? t : n;
}

export function attachComputerKeyboard(hub: InputHub, opts: ComputerKeyboardOptions = {}): ComputerKeyboardHandle {
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const target: EventTarget | undefined =
    opts.target ?? (typeof window !== 'undefined' ? (window as unknown as EventTarget) : undefined);
  const velocity = Math.min(1, Math.max(0.01, Number.isFinite(opts.velocity) ? (opts.velocity as number) : 0.8));
  const prevent = opts.preventDefault !== false;
  let shift = clampOctaveShift(opts.octaveShift ?? 0);
  /** code -> midi that was started by it (the octave may change while the key is down). */
  const down = new Map<string, number>();
  let detached = false;

  const release = (code: string, timeMs: number) => {
    const midi = down.get(code);
    if (midi === undefined) return;
    down.delete(code);
    // Another physical key may still hold the same note after an octave change.
    for (const m of down.values()) if (m === midi) return;
    hub.emit({ type: 'off', midi, velocity: 0, timeMs, source: 'keyboard' });
  };

  const releaseAll = () => {
    const t = now();
    for (const code of [...down.keys()]) release(code, t);
  };

  const setShift = (s: number) => {
    const next = clampOctaveShift(s);
    if (next === shift) return;
    shift = next;
    try {
      opts.onOctaveChange?.(shift);
    } catch (err) {
      console.error('[keyboard] onOctaveChange failed', err);
    }
  };

  const onKeyDown = (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    const code = e.code;
    if (code === OCTAVE_DOWN_CODE || code === OCTAVE_UP_CODE) {
      if (prevent) e.preventDefault();
      if (!e.repeat) setShift(shift + (code === OCTAVE_UP_CODE ? 1 : -1));
      return;
    }
    const midi = computerKeyToMidi(code, shift);
    if (midi === null) return;
    if (prevent) e.preventDefault();
    // Auto-repeat, or a repeated keydown without keyup (some IMEs): not a new strike.
    if (e.repeat || down.has(code)) return;
    down.set(code, midi);
    hub.emit({ type: 'on', midi, velocity, timeMs: eventTime(e, now), source: 'keyboard' });
  };

  const onKeyUp = (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (!down.has(e.code)) return;
    if (prevent) e.preventDefault();
    release(e.code, eventTime(e, now));
  };

  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') releaseAll();
  };

  if (target) {
    target.addEventListener('keydown', onKeyDown);
    target.addEventListener('keyup', onKeyUp);
    target.addEventListener('blur', releaseAll);
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

  const detach = (() => {
    if (detached) return;
    detached = true;
    if (target) {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', releaseAll);
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    releaseAll();
  }) as ComputerKeyboardHandle;

  Object.defineProperties(detach, {
    octaveShift: { get: () => shift, enumerable: true },
    setOctaveShift: { value: setShift, enumerable: true },
    heldNotes: { get: () => [...new Set(down.values())].sort((a, b) => a - b), enumerable: true },
  });
  return detach;
}
