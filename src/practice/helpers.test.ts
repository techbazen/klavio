import { describe, expect, it } from 'vitest';
import { DEFAULT_PRACTICE_OPTIONS } from '../core/contracts';
import { computeBars } from '../core/tempo';
import type { NoteEvent } from '../core/types';
import { sanitizeLoop, sanitizeOptions } from './options';
import { accuracyFor, comboMultiplier, hitPoints, starsFor } from './scoring';
import { barAt, buildClicks, buildCountIn, groupIntoSteps, lowerBound, metronomePulseBeats } from './timeline';

const note = (id: number, midi: number, start: number): NoteEvent => ({ id, midi, start, dur: 0.5, vel: 0.8, hand: 'R' });

describe('scoring', () => {
  it('combo multiplier grows linearly to x1.5 at 40', () => {
    expect(comboMultiplier(0)).toBe(1);
    expect(comboMultiplier(20)).toBeCloseTo(1.25, 12);
    expect(comboMultiplier(40)).toBeCloseTo(1.5, 12);
    expect(comboMultiplier(400)).toBeCloseTo(1.5, 12);
    expect(comboMultiplier(-3)).toBe(1);
    expect(hitPoints(true, 0)).toBe(100);
    expect(hitPoints(false, 40)).toBeCloseTo(90, 12);
  });

  it('accuracy formulas per mode', () => {
    const c = { total: 10, hits: 8, perfect: 6, good: 2, wrong: 4 };
    expect(accuracyFor('learn', c)).toBeCloseTo(8 / 12, 12);
    expect(accuracyFor('play', c)).toBeCloseTo(7.5 / 11, 12);
    expect(accuracyFor('listen', c)).toBe(0);
    expect(accuracyFor('play', { total: 0, hits: 0, perfect: 0, good: 0, wrong: 0 })).toBe(0);
    expect(accuracyFor('learn', { total: 2, hits: 2, perfect: 2, good: 0, wrong: 0 })).toBe(1);
  });

  it('stars thresholds', () => {
    expect(starsFor(1)).toBe(3);
    expect(starsFor(0.95)).toBe(3);
    expect(starsFor(0.9499)).toBe(2);
    expect(starsFor(0.8)).toBe(2);
    expect(starsFor(0.6)).toBe(1);
    expect(starsFor(0.59)).toBe(0);
    expect(starsFor(NaN)).toBe(0);
  });
});

describe('timeline helpers', () => {
  it('groups notes into chord steps anchored on the first note', () => {
    const notes = [note(0, 60, 0), note(1, 64, 0.03), note(2, 67, 0.06), note(3, 69, 0.1), note(4, 60, 1), note(5, 60, 1.02)];
    const steps = groupIntoSteps(notes, [0, 1, 2, 3, 4, 5], (b) => b * 0.5);
    expect(steps.map((s) => s.notes)).toEqual([[0, 1, 2], [3], [4, 5]]);
    expect(steps.map((s) => s.start)).toEqual([0, 0.1, 1]);
    expect(steps[2].sec).toBe(0.5);
    expect([...steps[2].midis]).toEqual([60]); // same pitch twice: one key to press
    expect(groupIntoSteps(notes, [], (b) => b)).toEqual([]);
  });

  it('metronome pulse per meter', () => {
    expect(metronomePulseBeats(4, 4)).toBe(1);
    expect(metronomePulseBeats(3, 4)).toBe(1);
    expect(metronomePulseBeats(2, 2)).toBe(1);
    expect(metronomePulseBeats(6, 8)).toBe(1.5);
    expect(metronomePulseBeats(12, 8)).toBe(1.5);
    expect(metronomePulseBeats(3, 8)).toBe(0.5);
    expect(metronomePulseBeats(7, 8)).toBe(0.5);
    expect(metronomePulseBeats(NaN, 0)).toBe(1);
  });

  it('builds clicks with accents and count-ins', () => {
    const bars = computeBars([{ beat: 0, num: 3, den: 4 }, { beat: 3, num: 6, den: 8 }], 6);
    expect(buildClicks(bars)).toEqual([
      { beat: 0, accent: true },
      { beat: 1, accent: false },
      { beat: 2, accent: false },
      { beat: 3, accent: true },
      { beat: 4.5, accent: false },
    ]);
    const ci = buildCountIn(8, 2, 3, 4);
    expect(ci.beats).toBe(6);
    expect(ci.clicks.map((c) => c.beat)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(ci.clicks.map((c) => c.accent)).toEqual([true, false, false, true, false, false]);
    expect(buildCountIn(0, 0, 4, 4)).toEqual({ clicks: [], beats: 0 });
    // into the middle of a bar: clicks on the bar's grid, accent on the real bar line
    const mid = buildCountIn(2.6, 1, 4, 4, 0);
    expect(mid.beats).toBe(4);
    expect(mid.clicks).toEqual([
      { beat: -1, accent: false },
      { beat: 0, accent: true },
      { beat: 1, accent: false },
      { beat: 2, accent: false },
    ]);
    expect(barAt(bars, 4)?.startBeat).toBe(3);
    expect(barAt(bars, -2)?.startBeat).toBe(0);
    expect(barAt([], 1)).toBeUndefined();
  });

  it('lowerBound finds the first true index', () => {
    const a = [1, 3, 5, 7];
    expect(lowerBound(a.length, (i) => a[i] >= 4)).toBe(2);
    expect(lowerBound(a.length, (i) => a[i] >= 0)).toBe(0);
    expect(lowerBound(a.length, (i) => a[i] >= 9)).toBe(4);
  });
});

describe('options', () => {
  it('sanitises loops', () => {
    expect(sanitizeLoop({ startBeat: 8, endBeat: 4 }, 16)).toEqual({ startBeat: 4, endBeat: 8 });
    expect(sanitizeLoop({ startBeat: -2, endBeat: 40 }, 16)).toEqual({ startBeat: 0, endBeat: 16 });
    expect(sanitizeLoop({ startBeat: 2, endBeat: 2.1 }, 16)).toBeNull();
    expect(sanitizeLoop(null, 16)).toBeNull();
  });

  it('clamps and validates options', () => {
    const o = sanitizeOptions(
      { mode: 'nope' as never, speed: 10, countInBars: 7.6, perfectMs: 200, goodMs: 100, latencyMs: Infinity, loopPasses: 2.7 },
      DEFAULT_PRACTICE_OPTIONS,
      32,
    );
    expect(o).toMatchObject({ mode: 'learn', speed: 3, countInBars: 4, perfectMs: 200, goodMs: 200, latencyMs: 0, loopPasses: 2 });
    const kept = sanitizeOptions({}, { ...DEFAULT_PRACTICE_OPTIONS, loopPasses: 1, metronome: true }, 32);
    expect(kept).toMatchObject({ loopPasses: 1, metronome: true });
  });
});
