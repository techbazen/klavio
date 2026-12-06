import type { PracticeOptions } from '../core/contracts';
import type { HandsSel, PracticeMode } from '../core/types';

/** Shortest loop the engine accepts (beats); shorter loops are treated as "no loop". */
export const MIN_LOOP_BEATS = 0.25;

const MODES: readonly PracticeMode[] = ['learn', 'play', 'listen'];
const HANDS: readonly HandsSel[] = ['L', 'R', 'both'];

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * Validate a loop region against the song length. Returns a fresh object (so later mutation
 * by the caller cannot affect the engine) or null when the loop is missing or degenerate.
 */
export function sanitizeLoop(
  loop: { startBeat: number; endBeat: number } | null | undefined,
  maxBeat: number,
): { startBeat: number; endBeat: number } | null {
  if (!loop || !finite(loop.startBeat) || !finite(loop.endBeat)) return null;
  const hi = Math.max(0, finite(maxBeat) ? maxBeat : 0);
  const startBeat = clamp(Math.min(loop.startBeat, loop.endBeat), 0, hi);
  const endBeat = clamp(Math.max(loop.startBeat, loop.endBeat), 0, hi);
  if (endBeat - startBeat < MIN_LOOP_BEATS) return null;
  return { startBeat, endBeat };
}

/**
 * Merge and validate practice options. Invalid values fall back to `fallback`; numbers are
 * clamped to safe ranges (speed 0.1..3, count-in 0..4 bars, windows > 0 with good >= perfect).
 */
export function sanitizeOptions(
  o: Partial<PracticeOptions>,
  fallback: PracticeOptions,
  maxBeat: number,
): PracticeOptions {
  const mode = MODES.includes(o.mode as PracticeMode) ? (o.mode as PracticeMode) : fallback.mode;
  const hands = HANDS.includes(o.hands as HandsSel) ? (o.hands as HandsSel) : fallback.hands;
  const speed = finite(o.speed) && o.speed > 0 ? clamp(o.speed, 0.1, 3) : fallback.speed;
  const countInBars = finite(o.countInBars) ? clamp(Math.round(o.countInBars), 0, 4) : fallback.countInBars;
  const perfectMs = finite(o.perfectMs) && o.perfectMs > 0 ? Math.min(o.perfectMs, 2000) : fallback.perfectMs;
  const goodRaw = finite(o.goodMs) && o.goodMs > 0 ? Math.min(o.goodMs, 3000) : fallback.goodMs;
  const latencyMs = finite(o.latencyMs) ? clamp(o.latencyMs, -500, 2000) : fallback.latencyMs;
  const passes = o.loopPasses === undefined ? fallback.loopPasses : o.loopPasses;
  const loopPasses = finite(passes) && passes > 0 ? Math.floor(passes) : 0;
  return {
    mode,
    hands,
    speed,
    loop: o.loop === undefined ? fallback.loop : sanitizeLoop(o.loop, maxBeat),
    autoplayOtherHand: o.autoplayOtherHand === undefined ? fallback.autoplayOtherHand : !!o.autoplayOtherHand,
    metronome: o.metronome === undefined ? fallback.metronome : !!o.metronome,
    countInBars,
    perfectMs,
    goodMs: Math.max(goodRaw, perfectMs),
    latencyMs,
    loopPasses,
  };
}
