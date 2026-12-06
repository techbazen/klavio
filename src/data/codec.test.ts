import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../core/types';
import { CodecError, TICKS_PER_BEAT, decodeNotes, encodeNotes, quantizeNote } from './codec';

/** Deterministic PRNG (mulberry32) so failures are reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random notes whose times/velocities lie exactly on the codec grid. */
function gridNotes(count: number, seed = 1): NoteEvent[] {
  const r = rng(seed);
  const notes: NoteEvent[] = [];
  let tick = 0;
  for (let i = 0; i < count; i++) {
    tick += Math.floor(r() * 4) * 120; // chords + 8th/16th steps
    const n: NoteEvent = {
      id: i,
      midi: 21 + Math.floor(r() * 88),
      start: tick / TICKS_PER_BEAT,
      dur: (1 + Math.floor(r() * 1920)) / TICKS_PER_BEAT,
      vel: Math.floor(r() * 128) / 127,
      hand: r() < 0.5 ? 'L' : 'R',
    };
    if (r() < 0.3) n.finger = 1 + Math.floor(r() * 5);
    notes.push(n);
  }
  return notes;
}

describe('codec', () => {
  it('round-trips exactly on the tick grid', () => {
    const notes = gridNotes(2000, 7);
    const back = decodeNotes(encodeNotes(notes));
    expect(back).toEqual(notes);
    // finger key only present when set
    for (let i = 0; i < notes.length; i++) expect('finger' in back[i]).toBe('finger' in notes[i]);
  });

  it('encodes 50k random notes compactly and fast', () => {
    const notes = gridNotes(50_000, 42);
    const t0 = performance.now();
    const bytes = encodeNotes(notes);
    const t1 = performance.now();
    const back = decodeNotes(bytes);
    const t2 = performance.now();
    expect(back).toEqual(notes);
    // random data is the worst case for compression; real music compresses far better
    expect(bytes.length / notes.length).toBeLessThan(6);
    expect(bytes.length).toBeLessThan(300_000);
    expect(t1 - t0).toBeLessThan(1500);
    expect(t2 - t1).toBeLessThan(1500);
  });

  it('compresses realistic repetitive music very well', () => {
    const notes: NoteEvent[] = [];
    for (let bar = 0; bar < 500; bar++) {
      for (let k = 0; k < 8; k++) {
        notes.push({ id: notes.length, midi: 60 + [0, 4, 7, 12][k % 4], start: bar * 4 + k * 0.5, dur: 0.5, vel: 0.7, hand: 'R' });
      }
      notes.push({ id: notes.length, midi: 36 + (bar % 4), start: bar * 4, dur: 4, vel: 0.6, hand: 'L', finger: 5 });
    }
    const bytes = encodeNotes(notes);
    expect(bytes.length).toBeLessThan(notes.length * 0.5);
    expect(decodeNotes(bytes)).toEqual(notes.map((n) => quantizeNote(n)));
  });

  it('handles the empty list', () => {
    const bytes = encodeNotes([]);
    expect(decodeNotes(bytes)).toEqual([]);
    expect(bytes.length).toBeLessThan(16);
  });

  it('preserves order of unsorted notes and re-assigns ids as indices', () => {
    const notes: NoteEvent[] = [
      { id: 5, midi: 60, start: 8, dur: 1, vel: 1, hand: 'R' },
      { id: 9, midi: 50, start: 0, dur: 1, vel: 0, hand: 'L' },
      { id: 2, midi: 70, start: 4, dur: 2, vel: 0.5, hand: 'R', finger: 3 },
    ];
    const back = decodeNotes(encodeNotes(notes));
    expect(back.map((n) => [n.id, n.midi, n.start])).toEqual([
      [0, 60, 8],
      [1, 50, 0],
      [2, 70, 4],
    ]);
    expect(back[2].finger).toBe(3);
    expect(back[1].vel).toBe(0);
    expect(back[0].vel).toBe(1);
  });

  it('quantises off-grid values to the nearest tick and keeps short notes audible', () => {
    const n: NoteEvent = { id: 0, midi: 64, start: 1 / 3, dur: 0.0001, vel: 0.333, hand: 'R' };
    const [back] = decodeNotes(encodeNotes([n]));
    expect(Math.abs(back.start - 1 / 3)).toBeLessThanOrEqual(0.5 / TICKS_PER_BEAT);
    expect(back.dur).toBe(1 / TICKS_PER_BEAT);
    expect(back.vel).toBe(Math.round(0.333 * 127) / 127);
    expect(back).toEqual(quantizeNote(n));
  });

  it('clamps out-of-range values and drops invalid fingers', () => {
    const notes: NoteEvent[] = [
      { id: 0, midi: 200, start: 0, dur: 1, vel: 3, hand: 'L', finger: 0 },
      { id: 1, midi: -4, start: 0, dur: 0, vel: -1, hand: 'R', finger: 2.5 },
      { id: 2, midi: 60, start: 0, dur: 1, vel: Number.NaN, hand: 'R', finger: 7 },
    ];
    const back = decodeNotes(encodeNotes(notes));
    expect(back[0]).toMatchObject({ midi: 127, vel: 1, hand: 'L' });
    expect(back[0].finger).toBeUndefined();
    expect(back[1]).toMatchObject({ midi: 0, vel: 0, dur: 0, hand: 'R' });
    expect(back[1].finger).toBeUndefined();
    expect(back[2]).toMatchObject({ vel: 0, finger: 7 });
  });

  it('supports very long songs (large tick values) and negative starts', () => {
    const notes: NoteEvent[] = [
      { id: 0, midi: 60, start: -2, dur: 1, vel: 64 / 127, hand: 'R' },
      { id: 1, midi: 61, start: 3_000_000, dur: 100_000, vel: 1, hand: 'R' },
      { id: 2, midi: 62, start: 3_000_000.5, dur: 0.25, vel: 0, hand: 'L' },
    ];
    expect(decodeNotes(encodeNotes(notes))).toEqual(notes);
  });

  it('rejects non-finite times', () => {
    expect(() => encodeNotes([{ id: 0, midi: 60, start: Number.NaN, dur: 1, vel: 1, hand: 'R' }])).toThrow(CodecError);
    expect(() => encodeNotes([{ id: 0, midi: 60, start: 0, dur: Infinity, vel: 1, hand: 'R' }])).toThrow(CodecError);
  });

  it('rejects corrupt input with CodecError', () => {
    const good = encodeNotes(gridNotes(100, 3));
    expect(() => decodeNotes(new Uint8Array([1, 2, 3]))).toThrow(CodecError);
    expect(() => decodeNotes(new Uint8Array(0))).toThrow(CodecError);
    const wrongVersion = good.slice();
    wrongVersion[2] = 99;
    expect(() => decodeNotes(wrongVersion)).toThrow(/version/);
    expect(() => decodeNotes(good.subarray(0, good.length - 10))).toThrow(CodecError);
    const flipped = good.slice();
    for (let i = 8; i < flipped.length; i += 7) flipped[i] ^= 0xff;
    expect(() => decodeNotes(flipped)).toThrow(CodecError);
    expect(() => decodeNotes('nope' as unknown as Uint8Array)).toThrow(CodecError);
  });

  it('produces identical bytes for identical input (deterministic)', () => {
    const notes = gridNotes(500, 11);
    expect(encodeNotes(notes)).toEqual(encodeNotes(notes.map((n) => ({ ...n }))));
  });
});
