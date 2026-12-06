import { describe, expect, it } from 'vitest';
import {
  FIRST_UNDAMPED_MIDI,
  brightnessCutoff,
  clamp,
  clamp01,
  hasDamper,
  releaseTime,
  velocityToGain,
  volumeToGain,
} from './curves';
import { midiToFreq } from '../core/music';

describe('velocityToGain', () => {
  it('follows 0.12 + 0.88 * v^1.7', () => {
    expect(velocityToGain(0)).toBeCloseTo(0.12, 10);
    expect(velocityToGain(1)).toBeCloseTo(1, 10);
    expect(velocityToGain(0.5)).toBeCloseTo(0.12 + 0.88 * Math.pow(0.5, 1.7), 10);
  });
  it('is monotonic and clamps out-of-range / NaN input', () => {
    let prev = -Infinity;
    for (let v = 0; v <= 1.0001; v += 0.05) {
      const g = velocityToGain(v);
      expect(g).toBeGreaterThan(prev);
      prev = g;
    }
    expect(velocityToGain(-3)).toBe(velocityToGain(0));
    expect(velocityToGain(7)).toBe(velocityToGain(1));
    expect(velocityToGain(Number.NaN)).toBe(velocityToGain(0));
  });
});

describe('brightnessCutoff', () => {
  it('rises with velocity', () => {
    for (const midi of [30, 60, 90]) {
      expect(brightnessCutoff(midi, 0.2)).toBeLessThan(brightnessCutoff(midi, 0.6));
      expect(brightnessCutoff(midi, 0.6)).toBeLessThan(brightnessCutoff(midi, 1));
    }
  });
  it('rises with pitch', () => {
    expect(brightnessCutoff(40, 0.5)).toBeLessThan(brightnessCutoff(60, 0.5));
    expect(brightnessCutoff(60, 0.5)).toBeLessThan(brightnessCutoff(80, 0.5));
  });
  it('stays below Nyquist and never cuts below the 4th harmonic', () => {
    for (let midi = 21; midi <= 108; midi++) {
      for (const v of [0, 0.3, 1]) {
        const c = brightnessCutoff(midi, v, 22050);
        expect(c).toBeLessThanOrEqual(22050 * 0.95);
        expect(c).toBeGreaterThanOrEqual(Math.min(midiToFreq(midi) * 4, 22050 * 0.95) - 1e-6);
        expect(Number.isFinite(c)).toBe(true);
      }
    }
  });
});

describe('releaseTime / dampers', () => {
  it('is ~0.6 s in the bass and ~0.18 s just below the undamped range', () => {
    expect(releaseTime(21)).toBeCloseTo(0.6, 5);
    expect(releaseTime(33)).toBeCloseTo(0.6, 5);
    expect(releaseTime(FIRST_UNDAMPED_MIDI - 1)).toBeCloseTo(0.18, 5);
  });
  it('gets shorter with pitch across the damped range', () => {
    for (let m = 34; m < FIRST_UNDAMPED_MIDI - 1; m++) expect(releaseTime(m + 1)).toBeLessThan(releaseTime(m));
  });
  it('lets undamped top keys (midi 88+) ring longer', () => {
    expect(FIRST_UNDAMPED_MIDI).toBe(88);
    expect(hasDamper(87)).toBe(true);
    expect(hasDamper(88)).toBe(false);
    expect(hasDamper(108)).toBe(false);
    expect(releaseTime(88)).toBeGreaterThan(releaseTime(87) * 3);
    expect(releaseTime(100)).toBeGreaterThan(0.6);
  });
});

describe('volume + clamps', () => {
  it('maps the slider with a square law', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(0.5)).toBeCloseTo(0.25, 10);
    expect(volumeToGain(2)).toBe(1);
    expect(volumeToGain(Number.NaN)).toBe(0);
  });
  it('clamps', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp01(0.25)).toBe(0.25);
  });
});
