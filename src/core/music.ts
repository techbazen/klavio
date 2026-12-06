import type { NoteNameStyle } from './types';

export const MIDI_MIN = 21; // A0
export const MIDI_MAX = 108; // C8

const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const SOLFEGE_SHARP = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const SOLFEGE_FLAT = ['Do', 'Re♭', 'Re', 'Mi♭', 'Mi', 'Fa', 'Sol♭', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];

const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

export function isBlack(midi: number): boolean {
  return BLACK[((midi % 12) + 12) % 12];
}

export function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

export function octaveOf(midi: number): number {
  return Math.floor(midi / 12) - 1;
}

/** Name without octave, e.g. "C♯" / "Do♯"; preferFlats chooses ♭ spelling for black keys. */
export function noteLabel(midi: number, style: NoteNameStyle, preferFlats = false): string {
  if (style === 'none') return '';
  const pc = pitchClass(midi);
  if (style === 'solfege') return (preferFlats ? SOLFEGE_FLAT : SOLFEGE_SHARP)[pc];
  return (preferFlats ? FLAT_NAMES : SHARP_NAMES)[pc];
}

/** Scientific pitch name, e.g. 60 -> "C4". ASCII accidentals for parsing round-trips. */
export function midiToName(midi: number): string {
  const n = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][pitchClass(midi)];
  return `${n}${octaveOf(midi)}`;
}

/** Parse "C4", "c#5", "Eb3", "F♯2" -> midi. Returns null when invalid. */
export function nameToMidi(name: string): number | null {
  const m = /^([A-Ga-g])([#♯b♭]*)(-?\d)$/.exec(name.trim());
  if (!m) return null;
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase() as 'C'];
  let acc = 0;
  for (const ch of m[2]) acc += ch === '#' || ch === '♯' ? 1 : -1;
  return (parseInt(m[3], 10) + 1) * 12 + base + acc;
}

export function midiToFreq(midi: number, a4 = 440): number {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number, a4 = 440): number {
  return 69 + 12 * Math.log2(freq / a4);
}

/** Number of white keys strictly below this midi note, counted from MIDI 0. */
export function whiteIndex(midi: number): number {
  const oct = Math.floor(midi / 12);
  const pc = pitchClass(midi);
  const whitesBefore = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][pc];
  return oct * 7 + whitesBefore;
}

/** Choose a keyboard range (inclusive, starting on a white key C or A/F) that fits the given notes. */
export function fitKeyboardRange(
  minMidi: number,
  maxMidi: number,
  minWhiteKeys = 15,
): { low: number; high: number } {
  if (!isFinite(minMidi) || !isFinite(maxMidi) || minMidi > maxMidi) return { low: 48, high: 84 };
  let low = minMidi - 2;
  let high = maxMidi + 2;
  // snap low down to a C, high up to a B/C
  while (pitchClass(low) !== 0 && low > MIDI_MIN) low--;
  while (pitchClass(high) !== 0 && high < MIDI_MAX) high++;
  while (whiteIndex(high) - whiteIndex(low) + 1 < minWhiteKeys) {
    if (low - 12 >= MIDI_MIN && (high + 12 > MIDI_MAX || (60 - low) < (high - 60))) low -= 12;
    else if (high + 12 <= MIDI_MAX) high += 12;
    else break;
  }
  return { low: Math.max(MIDI_MIN, low), high: Math.min(MIDI_MAX, high) };
}

/** Prefer flat spellings for keys with flats in the signature. */
export function prefersFlats(fifths: number): boolean {
  return fifths < 0;
}

export const KEY_NAMES_MAJOR: Record<number, string> = {
  [-7]: 'C♭', [-6]: 'G♭', [-5]: 'D♭', [-4]: 'A♭', [-3]: 'E♭', [-2]: 'B♭', [-1]: 'F',
  0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F♯', 7: 'C♯',
};
