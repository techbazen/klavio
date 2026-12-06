/**
 * Scoring rules shared by the practice engine and the results screen.
 *
 *  - play mode: perfect 100, good 60; learn mode: immediate hit 100, hit after waiting 60;
 *  - each hit is multiplied by a combo bonus that grows to x1.5 at a streak of 40;
 *  - accuracy (learn) = hits / (total + 0.5 * wrong);
 *  - accuracy (play)  = (perfect + 0.75 * good) / (total + 0.25 * wrong);
 *  - stars: >= 95% three, >= 80% two, >= 60% one.
 */
import type { PracticeMode } from '../core/types';

export const POINTS_PERFECT = 100;
export const POINTS_GOOD = 60;
/** Streak length at which the combo bonus is maxed out. */
export const COMBO_CAP = 40;
/** Extra multiplier at a full combo (0.5 => x1.5). */
export const COMBO_MAX_BONUS = 0.5;

/** Score multiplier for a hit made while `combo` consecutive hits precede it. */
export function comboMultiplier(combo: number): number {
  const c = Number.isFinite(combo) ? Math.min(Math.max(combo, 0), COMBO_CAP) : 0;
  return 1 + (c / COMBO_CAP) * COMBO_MAX_BONUS;
}

/** Points for one hit: base points (100 perfect / 60 good) times the combo bonus. */
export function hitPoints(perfect: boolean, comboBefore: number): number {
  return (perfect ? POINTS_PERFECT : POINTS_GOOD) * comboMultiplier(comboBefore);
}

export interface AccuracyCounts {
  /** User notes in the scored range. */
  total: number;
  /** Notes hit (perfect + good). */
  hits: number;
  perfect: number;
  good: number;
  wrong: number;
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Accuracy 0..1 for a mode. Listen mode is never scored (0). */
export function accuracyFor(mode: PracticeMode, c: AccuracyCounts): number {
  if (mode === 'listen') return 0;
  if (mode === 'learn') {
    const denom = c.total + 0.5 * c.wrong;
    return denom > 0 ? clamp01(c.hits / denom) : 0;
  }
  const denom = c.total + 0.25 * c.wrong;
  return denom > 0 ? clamp01((c.perfect + 0.75 * c.good) / denom) : 0;
}

/** Stars for an accuracy: >= 0.95 -> 3, >= 0.80 -> 2, >= 0.60 -> 1, else 0. */
export function starsFor(accuracy: number): 0 | 1 | 2 | 3 {
  // A hair of tolerance so 0.95 computed as 0.9499999999 still earns its star.
  const a = Number.isFinite(accuracy) ? accuracy + 1e-9 : 0;
  if (a >= 0.95) return 3;
  if (a >= 0.8) return 2;
  if (a >= 0.6) return 1;
  return 0;
}
