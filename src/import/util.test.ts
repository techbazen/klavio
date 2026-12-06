import { describe, expect, it } from 'vitest';
import { handHintFromName, nameTokens } from './hints';
import {
  decodeText,
  dynamicToVelocity,
  fifthsShiftForSemitones,
  foldMidi,
  mergeTies,
  normalizeNotes,
  timeSigForLength,
  titleFromFileName,
  wrapFifths,
} from './util';

describe('normalizeNotes', () => {
  it('folds out-of-range pitches by octaves, enforces minimum duration and clamps velocity', () => {
    const out = normalizeNotes([
      { midi: 10, start: 0, dur: 0, vel: 2, hand: 'L' },
      { midi: 120, start: 1, dur: 1, vel: -1, hand: 'R' },
      { midi: Number.NaN, start: 1, dur: 1, vel: 0.5, hand: 'R' },
    ]);
    expect(out.map((n) => [n.midi, n.dur, n.vel])).toEqual([
      [22, 1 / 32, 1],
      [108, 1, 0],
    ]);
  });
  it('merges duplicates (longest wins) and truncates overlaps of the same pitch', () => {
    const out = normalizeNotes([
      { midi: 60, start: 0, dur: 1, vel: 0.5, hand: 'R' },
      { midi: 60, start: 0, dur: 3, vel: 0.9, hand: 'R', finger: 1 },
      { midi: 60, start: 2, dur: 1, vel: 0.5, hand: 'R' },
    ]);
    expect(out.map((n) => [n.start, n.dur, n.vel, n.finger])).toEqual([
      [0, 2, 0.9, 1],
      [2, 1, 0.5, undefined],
    ]);
  });
  it('drops invalid fingers', () => {
    expect(normalizeNotes([{ midi: 60, start: 0, dur: 1, vel: 0.5, hand: 'R', finger: 7 }])[0].finger).toBeUndefined();
  });
});

describe('helpers', () => {
  it('foldMidi', () => {
    expect(foldMidi(20)).toBe(32);
    expect(foldMidi(109)).toBe(97);
    expect(foldMidi(60)).toBe(60);
    expect(foldMidi(Infinity)).toBeNull();
  });
  it('mergeTies joins chains and leaves unrelated notes', () => {
    const out = mergeTies([
      { midi: 60, start: 0, dur: 1, tieStart: true },
      { midi: 60, start: 1, dur: 1, tieStart: true },
      { midi: 60, start: 2, dur: 1, tieStart: false },
      { midi: 60, start: 3, dur: 1, tieStart: false },
      { midi: 62, start: 0, dur: 1, tieStart: true },
      { midi: 62, start: 2, dur: 1, tieStart: false },
    ]);
    expect(out.map((n) => [n.midi, n.start, n.dur])).toEqual([
      [60, 0, 3],
      [62, 0, 1],
      [62, 2, 1],
      [60, 3, 1],
    ]);
  });
  it('timeSigForLength', () => {
    expect(timeSigForLength(1)).toEqual({ num: 1, den: 4 });
    expect(timeSigForLength(0.5, 8)).toEqual({ num: 1, den: 8 });
    expect(timeSigForLength(2.5)).toEqual({ num: 5, den: 8 });
    expect(timeSigForLength(0)).toBeNull();
  });
  it('dynamics', () => {
    expect(dynamicToVelocity('mf')).toBeCloseTo(0.66);
    expect(dynamicToVelocity('PP')).toBeCloseTo(0.32);
    expect(dynamicToVelocity('sfz')).toBeNull();
  });
  it('titles from file names', () => {
    expect(titleFromFileName('C:\\music\\My_Song.MID')).toEqual({ title: 'My Song' });
    expect(titleFromFileName('Queen - Bohemian Rhapsody.mid', true)).toEqual({ artist: 'Queen', title: 'Bohemian Rhapsody' });
    expect(titleFromFileName(undefined)).toEqual({ title: '' });
  });
  it('decodeText handles BOMs, UTF-16 and Latin-1', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('A');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('A');
    expect(decodeText(new Uint8Array([0x3c, 0x00, 0x61, 0x00]))).toBe('<a');
    expect(decodeText(new Uint8Array([0x46, 0xfc, 0x72]))).toBe('Für');
  });
  it('key arithmetic', () => {
    expect(wrapFifths(8)).toBe(-4);
    expect(wrapFifths(-9)).toBe(3);
    expect(fifthsShiftForSemitones(2)).toBe(2);
    expect(fifthsShiftForSemitones(-2)).toBe(-2);
    expect(fifthsShiftForSemitones(1)).toBe(-5);
    expect(fifthsShiftForSemitones(12)).toBe(0);
  });
});

describe('hand hints from names', () => {
  it('tokenises camelCase and separators', () => {
    expect(nameTokens('PianoRH')).toEqual(['piano', 'rh']);
    expect(nameTokens('Left-Hand_part 2')).toEqual(['left', 'hand', 'part', '2']);
  });
  it('recognises right and left hand names in several languages', () => {
    for (const r of ['Right Hand', 'RH', 'Piano R', 'treble', 'Rechterhand', 'rechts', 'Melody', 'Melodie']) expect(handHintFromName(r), r).toBe('R');
    for (const l of ['Left Hand', 'LH', 'Piano L', 'Bass', 'linkerhand', 'links', 'Begeleiding']) expect(handHintFromName(l), l).toBe('L');
    for (const x of ['Piano', 'Track 1', 'Rhythm', 'Bassoon', '', 'Left/Right']) expect(handHintFromName(x), x).toBeNull();
  });
});
