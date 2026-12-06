import { describe, expect, it } from 'vitest';
import {
  CLICK_MAX_LATE_SEC,
  MIN_LATE_NOTE_SEC,
  NOTE_MAX_LATE_SEC,
  perfToAudioTime,
  planScheduledClick,
  planScheduledNote,
} from './timebase';

describe('perfToAudioTime', () => {
  it('falls back to currentTime - (now - perfSec) without getOutputTimestamp', () => {
    const ctx = { currentTime: 10 };
    expect(perfToAudioTime(ctx, 100.5, 100)).toBeCloseTo(10.5, 12);
    expect(perfToAudioTime(ctx, 99.75, 100)).toBeCloseTo(9.75, 12);
  });

  it('uses the output timestamp (compensating output latency) when available', () => {
    // Device is playing context time 9.95 at performance time 100 s (=100000 ms): 50 ms latency.
    const ctx = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 9.95, performanceTime: 100000 }) };
    expect(perfToAudioTime(ctx, 100.5, 100)).toBeCloseTo(10.45, 12);
  });

  it('ignores an invalid / not yet started / stale output timestamp', () => {
    const zero = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }) };
    expect(perfToAudioTime(zero, 100.5, 100)).toBeCloseTo(10.5, 12);
    const missing = { currentTime: 10, getOutputTimestamp: () => ({}) };
    expect(perfToAudioTime(missing, 100.5, 100)).toBeCloseTo(10.5, 12);
    const stale = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 2, performanceTime: 100000 }) };
    expect(perfToAudioTime(stale, 100.5, 100)).toBeCloseTo(10.5, 12);
    const throwing = {
      currentTime: 10,
      getOutputTimestamp: () => {
        throw new Error('nope');
      },
    };
    expect(perfToAudioTime(throwing, 100.5, 100)).toBeCloseTo(10.5, 12);
  });

  it('defaults "now" to performance.now()', () => {
    const now = performance.now() / 1000;
    const t = perfToAudioTime({ currentTime: 5 }, now + 1);
    expect(t).toBeGreaterThan(5.9);
    expect(t).toBeLessThanOrEqual(6.0001);
  });
});

describe('planScheduledNote', () => {
  it('keeps notes in the future unchanged', () => {
    expect(planScheduledNote(5, 4, 1)).toEqual({ when: 5, durationSec: 1 });
  });
  it('plays slightly late notes now, keeping the release on time', () => {
    const p = planScheduledNote(4.9, 5, 1);
    expect(p?.when).toBe(5);
    expect(p?.durationSec).toBeCloseTo(0.9, 12);
  });
  it('keeps late short notes audible', () => {
    const p = planScheduledNote(4.7, 5, 0.2);
    expect(p?.durationSec).toBe(MIN_LATE_NOTE_SEC);
    expect(planScheduledNote(4.95, 5, 0.05)?.durationSec).toBe(0.05);
  });
  it('drops notes that are far too late or invalid', () => {
    expect(planScheduledNote(5 - NOTE_MAX_LATE_SEC - 0.01, 5, 3)).toBeNull();
    expect(planScheduledNote(Number.NaN, 5, 1)).toBeNull();
    expect(planScheduledNote(5, 5, Infinity)).toBeNull();
  });
});

describe('planScheduledClick', () => {
  it('schedules, clamps or drops clicks', () => {
    expect(planScheduledClick(6, 5)).toBe(6);
    expect(planScheduledClick(4.9, 5)).toBe(5);
    expect(planScheduledClick(5 - CLICK_MAX_LATE_SEC - 0.01, 5)).toBeNull();
    expect(planScheduledClick(Number.NaN, 5)).toBeNull();
  });
});
