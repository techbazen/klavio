/**
 * Small helpers shared by the importers (MIDI, MusicXML, ABC) and the analyzer.
 */
import type { NoteEvent } from '../core/types';
import { MIDI_MAX, MIDI_MIN } from '../core/music';

/** A parsed note before finalizeSong assigns ids. */
export type DraftNote = Omit<NoteEvent, 'id'>;

/** Shortest note we keep: a 1/32 beat (a 128th note). */
export const MIN_NOTE_BEATS = 1 / 32;
/** Default velocity when a file has no dynamics. */
export const DEFAULT_VELOCITY = 0.7;
/** Tolerance for comparing beat positions. */
export const BEAT_EPS = 1e-6;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Rounds beat values to 1e-7 to remove floating point noise (e.g. 0.30000000000000004). */
export function roundBeat(x: number): number {
  return Math.round(x * 1e7) / 1e7;
}

/**
 * Moves a pitch into the piano range 21..108 by whole octaves, so out-of-range notes keep
 * their pitch class (a plain clamp would turn them into wrong notes). Returns null for NaN/Infinity.
 */
export function foldMidi(midi: number): number | null {
  if (!Number.isFinite(midi)) return null;
  let m = Math.round(midi);
  if (m < MIDI_MIN) m += Math.ceil((MIDI_MIN - m) / 12) * 12;
  if (m > MIDI_MAX) m -= Math.ceil((m - MIDI_MAX) / 12) * 12;
  return m;
}

function cleanFinger(f: unknown): number | undefined {
  return typeof f === 'number' && Number.isInteger(f) && f >= 1 && f <= 5 ? f : undefined;
}

/** Sort comparator: start ascending, then pitch ascending. */
export function byStartThenMidi(a: { start: number; midi: number }, b: { start: number; midi: number }): number {
  return a.start - b.start || a.midi - b.midi;
}

/**
 * Sanitises draft notes:
 *  - drops notes with non-finite values, folds pitches into 21..108,
 *  - enforces a minimum duration of 1/32 beat, clamps velocity to 0..1,
 *  - merges duplicates (same pitch, (almost) same start: the longer note wins),
 *  - fixes overlapping notes of the same pitch by truncating the earlier note
 *    (a piano key cannot be struck again while it is still held).
 * Returns new objects sorted by (start, midi); the input is not modified.
 */
export function normalizeNotes(notes: readonly DraftNote[]): DraftNote[] {
  const clean: DraftNote[] = [];
  for (const n of notes) {
    if (!n || !Number.isFinite(n.start) || !Number.isFinite(n.dur)) continue;
    const midi = foldMidi(n.midi);
    if (midi === null) continue;
    const note: DraftNote = {
      midi,
      start: roundBeat(Math.max(0, n.start)),
      dur: roundBeat(Math.max(MIN_NOTE_BEATS, n.dur)),
      vel: Number.isFinite(n.vel) ? clamp(n.vel, 0, 1) : DEFAULT_VELOCITY,
      hand: n.hand === 'L' ? 'L' : 'R',
    };
    const finger = cleanFinger(n.finger);
    if (finger !== undefined) note.finger = finger;
    clean.push(note);
  }
  // Group by pitch, in time order; longer notes first for identical starts.
  clean.sort((a, b) => a.midi - b.midi || a.start - b.start || b.dur - a.dur);
  const out: DraftNote[] = [];
  let prev: DraftNote | null = null;
  for (const n of clean) {
    if (prev && prev.midi === n.midi) {
      const gap = n.start - prev.start;
      if (gap < MIN_NOTE_BEATS - BEAT_EPS) {
        // Duplicate or near-duplicate onset: keep one note that lasts as long as the longest.
        const end = Math.max(prev.start + prev.dur, n.start + n.dur);
        prev.dur = roundBeat(end - prev.start);
        prev.vel = Math.max(prev.vel, n.vel);
        if (prev.finger === undefined && n.finger !== undefined) prev.finger = n.finger;
        continue;
      }
      if (prev.start + prev.dur > n.start + BEAT_EPS) prev.dur = roundBeat(gap);
    }
    out.push(n);
    prev = n;
  }
  out.sort(byStartThenMidi);
  return out;
}

/**
 * Merges tied notes: a note that starts exactly where an earlier note of the same pitch
 * (and same group key) with `tieStart` ends is absorbed into that earlier note.
 * Notes must carry `tieStart`; the result keeps the earliest note's other fields.
 */
export function mergeTies<T extends { start: number; dur: number; midi: number; tieStart: boolean }>(
  notes: readonly T[],
  keyOf: (n: T) => string = (n) => String(n.midi),
): T[] {
  const sorted = notes.map((n) => ({ ...n })).sort(byStartThenMidi);
  const pending = new Map<string, T>();
  const out: T[] = [];
  for (const n of sorted) {
    const key = keyOf(n);
    const p = pending.get(key);
    if (p && p.midi === n.midi && Math.abs(p.start + p.dur - n.start) < 1e-4) {
      p.dur = roundBeat(n.start + n.dur - p.start);
      if (!n.tieStart) pending.delete(key);
      continue;
    }
    if (p && p.start + p.dur < n.start - 1e-4) pending.delete(key);
    out.push(n);
    if (n.tieStart) pending.set(key, n);
  }
  return out;
}

/**
 * Turns a measure length (in beats) into a time signature, preferring the given denominator.
 * Used for pickup bars and other irregular bars so bar lines stay aligned with the score.
 */
export function timeSigForLength(beats: number, preferDen = 4): { num: number; den: number } | null {
  if (!(beats > BEAT_EPS)) return null;
  const dens = [preferDen, 4, 8, 16, 32].filter((d, i, a) => a.indexOf(d) === i && d >= 1 && d <= 64);
  for (const den of dens) {
    const num = (beats * den) / 4;
    const r = Math.round(num);
    if (r >= 1 && r <= 64 && Math.abs(num - r) < 1e-6) return { num: r, den };
  }
  return null;
}

/** Velocity for a dynamic marking (pp, mf, ...). Accent-type marks (sfz, fz) return null. */
export function dynamicToVelocity(mark: string): number | null {
  const m = mark.trim().toLowerCase();
  const table: Record<string, number> = {
    pppppp: 0.1,
    ppppp: 0.13,
    pppp: 0.17,
    ppp: 0.23,
    pp: 0.32,
    p: 0.43,
    mp: 0.55,
    mf: 0.66,
    f: 0.78,
    ff: 0.88,
    fff: 0.95,
    ffff: 1,
    fffff: 1,
    ffffff: 1,
    fp: 0.43,
    sfp: 0.43,
    sfpp: 0.32,
    pf: 0.78,
    n: 0.1,
  };
  return m in table ? table[m] : null;
}

/** File name -> title (and optionally "Artist - Title" split). */
export function titleFromFileName(fileName: string | undefined, splitArtist = false): { title: string; artist?: string } {
  let base = (fileName ?? '').split(/[\\/]/).pop() ?? '';
  base = base.replace(/\.(mid|midi|kar|smf|rmi|xml|musicxml|mxl|abc|txt)$/i, '');
  base = base.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  if (splitArtist) {
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
    if (m) return { artist: m[1].trim(), title: m[2].trim() };
  }
  return { title: base };
}

/**
 * Decodes text files robustly: honours UTF-8/UTF-16 byte order marks, detects BOM-less
 * UTF-16 XML, and falls back to Windows-1252 for legacy (Latin-1) files that are not valid UTF-8.
 */
export function decodeText(bytes: Uint8Array): string {
  const b = bytes;
  let text: string;
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) text = new TextDecoder('utf-16le').decode(b.subarray(2));
  else if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) text = new TextDecoder('utf-16be').decode(b.subarray(2));
  else if (b.length >= 2 && b[0] === 0x3c && b[1] === 0x00) text = new TextDecoder('utf-16le').decode(b);
  else if (b.length >= 2 && b[0] === 0x00 && b[1] === 0x3c) text = new TextDecoder('utf-16be').decode(b);
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch {
      try {
        text = new TextDecoder('windows-1252').decode(b);
      } catch {
        let s = '';
        for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
        text = s;
      }
    }
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Re-decodes a "byte string" (one character per byte, as MIDI parsers return meta-event text).
 * Modern software writes UTF-8 ("FÃ¼r Elise" -> "Für Elise"); older files use Windows-1252
 * (0x92 -> ’). Strings that are plain ASCII or already contain wider characters are returned as is.
 */
export function decodeByteString(s: string): string {
  if (!s || !/[\u0080-\u00ff]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: legacy single-byte text.
  }
  try {
    return new TextDecoder('windows-1252').decode(bytes);
  } catch {
    return s;
  }
}

/** Default titles that notation software fills in when the user gave none ("Untitled score"). */
export function isPlaceholderTitle(title: string | null | undefined): boolean {
  return /^\s*(untitled|unnamed|no title|naamloos|zonder titel|ohne titel|unbenannt|sans titre|senza titolo|sin t[ií]tulo)(\s+(score|song|piece|document|composition|partituur|\d+))?\s*$/i.test(
    title ?? '',
  );
}

/** Wraps a key signature into -7..7 (enharmonic equivalent). */
export function wrapFifths(f: number): number {
  let x = Math.round(f);
  while (x > 7) x -= 12;
  while (x < -7) x += 12;
  return x;
}

/** Number of fifths a key moves when transposed by `semitones` (result in -6..6, 6 -> -6 unless preferSharps). */
export function fifthsShiftForSemitones(semitones: number): number {
  let s = (((Math.round(semitones) * 7) % 12) + 12) % 12;
  if (s > 6) s -= 12;
  return s;
}

/** Median of a non-empty numeric array. */
export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let t = 0;
  for (const v of values) t += v;
  return t / values.length;
}
