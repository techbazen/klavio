import { describe, expect, it } from 'vitest';
import { TempoMap, computeBars } from './tempo';
import { fitKeyboardRange, isBlack, midiToName, nameToMidi, whiteIndex } from './music';

describe('TempoMap', () => {
  it('converts with a single tempo', () => {
    const t = new TempoMap([{ beat: 0, bpm: 120 }]);
    expect(t.beatToSec(4)).toBeCloseTo(2);
    expect(t.secToBeat(2)).toBeCloseTo(4);
  });
  it('handles tempo changes both ways', () => {
    const t = new TempoMap([{ beat: 0, bpm: 60 }, { beat: 4, bpm: 120 }]);
    expect(t.beatToSec(4)).toBeCloseTo(4);
    expect(t.beatToSec(6)).toBeCloseTo(5);
    expect(t.secToBeat(5)).toBeCloseTo(6);
    expect(t.secToBeat(t.beatToSec(9.3))).toBeCloseTo(9.3);
  });
  it('inserts default tempo at 0', () => {
    const t = new TempoMap([{ beat: 2, bpm: 60 }]);
    expect(t.beatToSec(2)).toBeCloseTo(2);
  });
});

describe('bars', () => {
  it('computes 3/4 then 4/4', () => {
    const bars = computeBars([{ beat: 0, num: 3, den: 4 }, { beat: 6, num: 4, den: 4 }], 14);
    expect(bars.map((b) => b.startBeat)).toEqual([0, 3, 6, 10]);
  });
  it('6/8 bar is 3 beats', () => {
    expect(computeBars([{ beat: 0, num: 6, den: 8 }], 6).length).toBe(2);
  });
});

describe('music', () => {
  it('names', () => {
    expect(midiToName(60)).toBe('C4');
    expect(nameToMidi('C4')).toBe(60);
    expect(nameToMidi('Bb3')).toBe(58);
    expect(nameToMidi('F♯2')).toBe(42);
    expect(nameToMidi('A0')).toBe(21);
  });
  it('keys', () => {
    expect(isBlack(61)).toBe(true);
    expect(isBlack(64)).toBe(false);
    expect(whiteIndex(62) - whiteIndex(60)).toBe(1);
    expect(whiteIndex(72) - whiteIndex(60)).toBe(7);
  });
  it('fits range', () => {
    const r = fitKeyboardRange(60, 67);
    expect(r.low % 12).toBe(0);
    expect(whiteIndex(r.high) - whiteIndex(r.low) + 1).toBeGreaterThanOrEqual(15);
  });
});
