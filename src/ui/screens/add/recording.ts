/**
 * Recording model: collects note on/off events into a "take" (milliseconds on the
 * performance.now() clock) and turns it into song notes in beats.
 */
import type { SongDraft } from '../../../core/contracts';
import { barLengthBeats } from '../../../core/tempo';
import type { NoteEvent } from '../../../core/types';
import { splitHands } from '../../../import/handSplit';
import { quantizeNotes } from './songTools';

export interface RawNote {
  midi: number;
  startMs: number;
  endMs: number;
  vel: number;
}

export interface TakeSettings {
  bpm: number;
  num: number;
  den: number;
}

export interface Take extends TakeSettings {
  /** performance.now() of beat 0. */
  t0: number;
  notes: RawNote[];
}

export type QuantizeGrid = 'off' | '8' | '16';

/** Max recording length. */
export const MAX_RECORD_MS = 10 * 60 * 1000;

/** Collects note events; `open` notes are still held. */
export class TakeRecorder {
  readonly notes: RawNote[] = [];
  private open = new Map<number, { startMs: number; vel: number }>();

  noteOn(midi: number, vel: number, t: number) {
    if (this.open.has(midi)) this.noteOff(midi, t);
    this.open.set(midi, { startMs: t, vel });
  }

  noteOff(midi: number, t: number) {
    const o = this.open.get(midi);
    if (!o) return;
    this.open.delete(midi);
    this.notes.push({ midi, startMs: o.startMs, endMs: Math.max(t, o.startMs + 1), vel: o.vel });
  }

  closeAll(t: number) {
    for (const midi of [...this.open.keys()]) this.noteOff(midi, t);
  }

  /** Finished notes plus held notes up to `now` (for the live view). */
  snapshot(now: number): RawNote[] {
    const out = this.notes.slice();
    for (const [midi, o] of this.open) out.push({ midi, startMs: o.startMs, endMs: Math.max(now, o.startMs + 1), vel: o.vel });
    return out;
  }

  get count(): number {
    return this.notes.length + this.open.size;
  }
}

const gridBeats = (g: QuantizeGrid) => (g === '8' ? 0.5 : g === '16' ? 0.25 : 0);

/** Raw notes -> beats, before quantisation/hands (used for the live view as well). */
export function rawToBeats(raw: readonly RawNote[], t0: number, bpm: number): { midi: number; start: number; dur: number; vel: number }[] {
  const msPerBeat = 60000 / bpm;
  const out: { midi: number; start: number; dur: number; vel: number }[] = [];
  for (const n of raw) {
    const start = (n.startMs - t0) / msPerBeat;
    // A note struck just before the downbeat belongs to it; anything earlier is count-in noise.
    if (start < -0.5) continue;
    const s = Math.max(0, start);
    const end = (n.endMs - t0) / msPerBeat;
    out.push({ midi: n.midi, start: s, dur: Math.max(1 / 16, end - s), vel: n.vel });
  }
  out.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return out;
}

/** Take -> draft notes: trims leading empty bars, quantises and assigns hands. */
export function takeToNotes(take: Take, grid: QuantizeGrid, split: number): Omit<NoteEvent, 'id'>[] {
  let notes = rawToBeats(take.notes, take.t0, take.bpm);
  if (!notes.length) return [];
  const bar = barLengthBeats(take.num, take.den);
  const shift = Math.floor((notes[0].start + 0.125) / bar) * bar;
  if (shift > 0) notes = notes.map((n) => ({ ...n, start: Math.max(0, n.start - shift) }));
  const g = gridBeats(grid);
  if (g) notes = quantizeNotes(notes, g);
  return splitHands(notes, split).map((n) => ({ midi: n.midi, start: n.start, dur: n.dur, vel: n.vel, hand: n.hand }));
}

export function takeToDraft(take: Take, grid: QuantizeGrid, split: number, title: string, artist: string): SongDraft {
  return {
    title,
    artist: artist || undefined,
    source: 'recording',
    notes: takeToNotes(take, grid, split),
    tempos: [{ beat: 0, bpm: take.bpm }],
    timeSigs: [{ beat: 0, num: take.num, den: take.den }],
  };
}
