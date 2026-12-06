/**
 * Pure helpers that turn a song into the timelines the practice engine walks through:
 * chord "steps" for wait mode and metronome clicks. Everything here is deterministic and
 * free of engine state so it can be unit tested in isolation.
 */
import { barLengthBeats, type Bar } from '../core/tempo';
import type { NoteEvent } from '../core/types';

/** Notes of the practised hands whose starts lie within this many beats form one chord step. */
export const CHORD_TOL_BEATS = 0.06;

/** Small tolerance for beat comparisons (floating point noise from tempo conversions). */
export const BEAT_EPS = 1e-6;

/** Integer MIDI key 0..127 for a (possibly non-integer or out of range) note pitch. */
export function normalizeMidi(midi: number): number {
  return Math.min(127, Math.max(0, Math.round(midi)));
}

/** One "wait mode" step: a chord (or single note) the user has to play before the song moves on. */
export interface PracticeStep {
  /** Beat of the earliest note in the step. */
  start: number;
  /** Song seconds (at speed 1) of `start`. */
  sec: number;
  /** Indices into song.notes, in time order. */
  notes: number[];
  /** Distinct pitches the user has to press (a pitch occurring twice in a step is pressed once). */
  midis: ReadonlySet<number>;
}

/**
 * Group note indices into chord steps. A new step begins when a note starts more than
 * `tolBeats` after the FIRST note of the current step (anchoring on the first note keeps a
 * fast run of grace notes from chaining into one giant step).
 * Pitches are normalised with `normalizeMidi`, the same way input keys are compared.
 *
 * @param notes   all song notes
 * @param indices indices of the notes to group, sorted by start
 * @param secOf   beat -> song seconds conversion (tempo map)
 */
export function groupIntoSteps(
  notes: readonly NoteEvent[],
  indices: readonly number[],
  secOf: (beat: number) => number,
  tolBeats: number = CHORD_TOL_BEATS,
): PracticeStep[] {
  const steps: PracticeStep[] = [];
  let cur: { start: number; notes: number[]; midis: Set<number> } | null = null;
  for (const idx of indices) {
    const n = notes[idx];
    if (!cur || n.start - cur.start > tolBeats + BEAT_EPS) {
      if (cur) steps.push({ start: cur.start, sec: secOf(cur.start), notes: cur.notes, midis: cur.midis });
      cur = { start: n.start, notes: [], midis: new Set<number>() };
    }
    cur.notes.push(idx);
    cur.midis.add(normalizeMidi(n.midi));
  }
  if (cur) steps.push({ start: cur.start, sec: secOf(cur.start), notes: cur.notes, midis: cur.midis });
  return steps;
}

/**
 * Metronome pulse (in beats = quarter notes) for a time signature:
 *  - compound meters (6/8, 9/8, 12/8, ...) click on dotted quarters, as they are felt;
 *  - other x/8 (3/8, 5/8, 7/8) click on eighths;
 *  - x/4 and x/2 click on quarter notes (the app's "beat").
 */
export function metronomePulseBeats(num: number, den: number): number {
  const n = Number.isFinite(num) && num > 0 ? Math.round(num) : 4;
  const d = Number.isFinite(den) && den > 0 ? den : 4;
  if (d >= 8) {
    const unit = 4 / d;
    return n > 3 && n % 3 === 0 ? unit * 3 : unit;
  }
  return 1;
}

export interface Click {
  beat: number;
  /** First click of a bar. */
  accent: boolean;
}

/** All metronome clicks of the given bars, in time order. */
export function buildClicks(bars: readonly Bar[]): Click[] {
  const out: Click[] = [];
  for (const bar of bars) {
    const pulse = metronomePulseBeats(bar.num, bar.den);
    for (let k = 0; ; k++) {
      const beat = bar.startBeat + k * pulse;
      if (beat >= bar.endBeat - BEAT_EPS) break;
      out.push({ beat, accent: k === 0 });
    }
  }
  return out;
}

/**
 * Count-in clicks for `bars` bars of the given meter, ending right before `startBeat`.
 * Clicks sit on the song's pulse grid, which is anchored at `gridAnchor` (the start of the
 * bar containing `startBeat`), so a count-in into the middle of a bar still clicks on the
 * real beats with accents on the real bar lines. Returns the clicks (beats may be negative)
 * and the count-in length in beats.
 */
export function buildCountIn(
  startBeat: number,
  bars: number,
  num: number,
  den: number,
  gridAnchor: number = startBeat,
): { clicks: Click[]; beats: number } {
  const barLen = validBarLength(num, den);
  const total = Math.max(0, Math.floor(bars)) * barLen;
  const pulse = metronomePulseBeats(num, den);
  const clicks: Click[] = [];
  if (total <= 0) return { clicks, beats: 0 };
  const from = startBeat - total;
  const anchor = Number.isFinite(gridAnchor) ? gridAnchor : startBeat;
  // first grid index at or after the count-in start
  for (let k = Math.ceil((from - anchor) / pulse - 1e-9); ; k++) {
    const beat = anchor + k * pulse;
    if (beat >= startBeat - BEAT_EPS) break;
    const inBar = (beat - anchor) / barLen;
    clicks.push({ beat, accent: Math.abs(inBar - Math.round(inBar)) < 1e-6 });
  }
  return { clicks, beats: total };
}

/** Bar length in beats, falling back to 4/4 for corrupt time signatures. */
export function validBarLength(num: number, den: number): number {
  const len = barLengthBeats(num, den);
  return Number.isFinite(len) && len > 0 ? len : 4;
}

/** Bar containing `beat` (first bar for beats before 0, last bar beyond the end). */
export function barAt(bars: readonly Bar[], beat: number): Bar | undefined {
  if (bars.length === 0) return undefined;
  const i = lowerBound(bars.length, (k) => bars[k].startBeat > beat + BEAT_EPS) - 1;
  return bars[Math.max(0, i)];
}

/**
 * Smallest index i in [0, n) for which pred(i) is true, assuming pred is monotonic
 * (false...false true...true). Returns n when pred is false everywhere.
 */
export function lowerBound(n: number, pred: (i: number) => boolean): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pred(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
