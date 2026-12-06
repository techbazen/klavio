/**
 * Shared helpers for the data-module tests (not used by the app).
 */
import type { NoteEvent, Song } from '../core/types';

export function makeNotes(count: number, seed = 1): NoteEvent[] {
  const notes: NoteEvent[] = [];
  let s = seed;
  for (let i = 0; i < count; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    notes.push({
      id: i,
      midi: 48 + (s % 30),
      start: i * 0.5,
      dur: 0.5,
      vel: (s % 128) / 127,
      hand: i % 3 === 0 ? 'L' : 'R',
      ...(i % 4 === 0 ? { finger: 1 + (i % 5) } : {}),
    });
  }
  return notes;
}

export function makeSong(id: string, over: Partial<Song> = {}): Song {
  const notes = over.notes ?? makeNotes(16, id.length);
  return {
    id,
    title: `Song ${id}`,
    artist: 'Tester',
    source: 'midi',
    notes,
    tempos: [{ beat: 0, bpm: 100 }],
    timeSigs: [{ beat: 0, num: 4, den: 4 }],
    keySigs: [{ beat: 0, fifths: 0 }],
    sections: [{ id: 'sec1', name: 'A', startBeat: 0, endBeat: 8 }],
    lengthBeats: 8,
    difficulty: 2,
    tags: ['test'],
    coverHue: 200,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

/** Wait for timers/microtasks to run (real timers). */
export function sleep(ms = 0): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Poorly compressible random notes (mulberry32), on the codec's tick grid. */
export function randomNotes(count: number, seed = 1): NoteEvent[] {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const notes: NoteEvent[] = [];
  let tick = 0;
  for (let i = 0; i < count; i++) {
    tick += Math.floor(r() * 500);
    notes.push({
      id: i,
      midi: 21 + Math.floor(r() * 88),
      start: tick / 960,
      dur: (1 + Math.floor(r() * 4000)) / 960,
      vel: Math.floor(r() * 128) / 127,
      hand: r() < 0.5 ? 'L' : 'R',
    });
  }
  return notes;
}
