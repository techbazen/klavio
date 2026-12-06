import type { NoteEvent, Song } from '../core/types';
import { songBars, type Bar } from '../core/tempo';

/**
 * Proportional-time grand staff: notes are placed by beat (no engraving/beaming), which
 * keeps any imported file readable while still teaching real notation.
 */

const LETTER_STEPS = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B
const SHARP_SPELL: [number, number][] = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]];
const FLAT_SPELL: [number, number][] = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]];
/** Order in which sharps / flats are added to key signatures (letter indices). */
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F

export interface SpelledNote {
  /** Diatonic index: octave*7 + letter (C4 = 28). */
  d: number;
  /** -1 flat, 0 natural, 1 sharp — the actual alteration. */
  alter: number;
  /** Accidental glyph to draw, or null if implied by key/bar context. */
  acc: '♯' | '♭' | '♮' | null;
  staff: 'treble' | 'bass';
  /** Fill style: hollow for half/whole notes. */
  hollow: boolean;
  stem: boolean;
  flags: number;
  dotted: boolean;
}

export function keyAlterations(fifths: number): number[] {
  const alt = [0, 0, 0, 0, 0, 0, 0];
  if (fifths > 0) for (let i = 0; i < Math.min(7, fifths); i++) alt[SHARP_ORDER[i]] = 1;
  if (fifths < 0) for (let i = 0; i < Math.min(7, -fifths); i++) alt[FLAT_ORDER[i]] = -1;
  return alt;
}

export function spellMidi(midi: number, fifths: number): { d: number; alter: number } {
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  const keyAlt = keyAlterations(fifths);
  // Prefer the spelling that matches the key signature
  const sharp = SHARP_SPELL[pc];
  const flat = FLAT_SPELL[pc];
  let pick = fifths < 0 ? flat : sharp;
  if (keyAlt[sharp[0]] === sharp[1] && sharp[1] !== 0) pick = sharp;
  else if (keyAlt[flat[0]] === flat[1] && flat[1] !== 0) pick = flat;
  // E#/B# / Cb/Fb are never produced by the tables above; adjust octave for B# style not needed.
  void LETTER_STEPS;
  return { d: oct * 7 + pick[0], alter: pick[1] };
}

export interface StaffModel {
  notes: (SpelledNote & { note: NoteEvent })[];
  bars: Bar[];
  fifths: number;
  timeSig: { num: number; den: number };
  pxPerBeatHint: number;
}

function durationShape(dur: number): { hollow: boolean; stem: boolean; flags: number; dotted: boolean } {
  // nearest common value
  const vals: [number, boolean, boolean, number, boolean][] = [
    [4, true, false, 0, false], [3, true, true, 0, true], [2, true, true, 0, false], [1.5, false, true, 0, true],
    [1, false, true, 0, false], [0.75, false, true, 1, true], [0.5, false, true, 1, false], [0.375, false, true, 2, true],
    [0.25, false, true, 2, false], [0.125, false, true, 3, false],
  ];
  let best = vals[0];
  let bestErr = Infinity;
  for (const v of vals) {
    const err = Math.abs(Math.log2(dur / v[0]));
    if (err < bestErr) {
      bestErr = err;
      best = v;
    }
  }
  if (dur > 5) return { hollow: true, stem: false, flags: 0, dotted: false };
  return { hollow: best[1], stem: best[2], flags: best[3], dotted: best[4] };
}

export function buildStaffModel(song: Song): StaffModel {
  const bars = songBars(song);
  const fifths = song.keySigs[0]?.fifths ?? 0;
  const keyAlt = keyAlterations(fifths);
  const out: StaffModel['notes'] = [];
  let barIdx = 0;
  // accidental memory per bar: key `${staff}:${d}` -> alter
  let mem = new Map<string, number>();
  for (const n of song.notes) {
    while (barIdx + 1 < bars.length && bars[barIdx + 1].startBeat <= n.start + 1e-6) {
      barIdx++;
      mem = new Map();
    }
    const ks = song.keySigs.length > 1 ? [...song.keySigs].reverse().find((k) => k.beat <= n.start + 1e-6)?.fifths ?? fifths : fifths;
    const { d, alter } = spellMidi(n.midi, ks);
    const staff: 'treble' | 'bass' = n.hand === 'R' ? (n.midi < 53 ? 'bass' : 'treble') : n.midi >= 67 ? 'treble' : 'bass';
    const memKey = `${staff}:${d}`;
    const letter = ((d % 7) + 7) % 7;
    const current = mem.has(memKey) ? mem.get(memKey)! : (ks === fifths ? keyAlt : keyAlterations(ks))[letter];
    let acc: SpelledNote['acc'] = null;
    if (alter !== current) {
      acc = alter === 1 ? '♯' : alter === -1 ? '♭' : '♮';
      mem.set(memKey, alter);
    }
    out.push({ note: n, d, alter, acc, staff, ...durationShape(n.dur) });
  }
  // density -> spacing hint: median inter-onset interval
  const starts = [...new Set(song.notes.map((n) => Math.round(n.start * 1000) / 1000))].sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < starts.length; i++) gaps.push(starts[i] - starts[i - 1]);
  gaps.sort((a, b) => a - b);
  const med = gaps.length ? gaps[Math.floor(gaps.length * 0.3)] : 1;
  const pxPerBeatHint = Math.max(48, Math.min(170, 34 / Math.max(0.125, med)));
  const ts = song.timeSigs[0] ?? { num: 4, den: 4 };
  return { notes: out, bars, fifths, timeSig: { num: ts.num, den: ts.den }, pxPerBeatHint };
}

// Diatonic reference lines
export const TREBLE_BOTTOM = 30; // E4
export const BASS_TOP = 26; // A3
export const BASS_BOTTOM = 18; // G2
export const TREBLE_TOP = 38; // F5
export const MIDDLE_C = 28;

/** Key signature glyph positions (diatonic index) for treble and bass. */
export function keySigPositions(fifths: number, staff: 'treble' | 'bass'): { d: number; glyph: '♯' | '♭' }[] {
  const trebleSharps = [38, 35, 39, 36, 33, 37, 34]; // F5 C5 G5 D5 A4 E5 B4
  const trebleFlats = [34, 37, 33, 36, 32, 35, 31]; // B4 E5 A4 D5 G4 C5 F4
  const shift = staff === 'bass' ? -14 : 0;
  if (fifths > 0) return trebleSharps.slice(0, fifths).map((d) => ({ d: d + shift, glyph: '♯' as const }));
  if (fifths < 0) return trebleFlats.slice(0, -fifths).map((d) => ({ d: d + shift, glyph: '♭' as const }));
  return [];
}
