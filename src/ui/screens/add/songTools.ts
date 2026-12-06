/**
 * Pure helpers for the add/edit screens: titles, musical facts, hand assignment, tempo,
 * quantisation and section editing. No React, no storage.
 */
import { KEY_NAMES_MAJOR, noteLabel, octaveOf } from '../../../core/music';
import { computeBars, tempoMapOf, type Bar } from '../../../core/tempo';
import type { Hand, NoteEvent, Section, Song, TempoPoint } from '../../../core/types';
import { splitHands } from '../../../import/handSplit';
import type { AddKey, Tr } from './strings';

// ------------------------------------------------------------------ ids & titles

export function newId(prefix = 's'): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const EXT_RE = /\.(mid|midi|kar|smf|rmi|xml|musicxml|mxl|abc|txt)$/i;

/** "my_song-final.MID" -> "My song-final": strips extension, underscores and extra spaces. */
export function cleanTitle(raw: string): string {
  let s = (raw ?? '').split(/[\\/]/).pop() ?? '';
  s = s.replace(EXT_RE, '');
  s = s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // A file name in all lower case looks unfinished as a title; capitalise the first letter.
  if (s && s === s.toLowerCase()) s = s.charAt(0).toUpperCase() + s.slice(1);
  return s.slice(0, 120);
}

/** Title + artist from a file name ("Artist - Title.mid" is split). */
export function titleFromFile(fileName: string): { title: string; artist: string } {
  const base = cleanTitle(fileName);
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { title: base, artist: '' };
}

// ------------------------------------------------------------------ musical facts

/** Display name with octave, e.g. 61 -> "C♯4". */
export function prettyNote(midi: number): string {
  return `${noteLabel(midi, 'letters')}${octaveOf(midi)}`;
}

const MINOR_NAMES: Record<number, string> = {
  [-7]: 'A♭', [-6]: 'E♭', [-5]: 'B♭', [-4]: 'F', [-3]: 'C', [-2]: 'G', [-1]: 'D',
  0: 'A', 1: 'E', 2: 'B', 3: 'F♯', 4: 'C♯', 5: 'G♯', 6: 'D♯', 7: 'A♯',
};

export function keyName(song: Pick<Song, 'keySigs'>, t: Tr): string {
  const ks = song.keySigs?.[0];
  const fifths = Math.max(-7, Math.min(7, Math.round(ks?.fifths ?? 0)));
  return ks?.mode === 'minor' ? t('minor', { k: MINOR_NAMES[fifths] }) : t('major', { k: KEY_NAMES_MAJOR[fifths] });
}

export function initialBpm(song: Pick<Song, 'tempos'>): number {
  return Math.round(song.tempos?.[0]?.bpm ?? 120);
}

export function timeSigText(song: Pick<Song, 'timeSigs'>): string {
  const ts = song.timeSigs?.[0];
  return ts ? `${ts.num}/${ts.den}` : '4/4';
}

export function songSeconds(song: Song): number {
  try {
    return tempoMapOf(song).beatToSec(song.lengthBeats);
  } catch {
    return 0;
  }
}

export function levelKey(difficulty: number): AddKey {
  const d = Math.max(1, Math.min(10, Math.round(difficulty || 1)));
  return (['lvl1', 'lvl2', 'lvl3', 'lvl4', 'lvl5'] as const)[Math.min(4, Math.floor((d - 1) / 2))];
}

export function noteRange(notes: readonly { midi: number }[]): { lo: number; hi: number } | null {
  if (!notes.length) return null;
  let lo = 127;
  let hi = 0;
  for (const n of notes) {
    if (n.midi < lo) lo = n.midi;
    if (n.midi > hi) hi = n.midi;
  }
  return { lo, hi };
}

export function handCounts(notes: readonly { hand: Hand }[]): { L: number; R: number } {
  let L = 0;
  let R = 0;
  for (const n of notes) {
    if (n.hand === 'L') L++;
    else R++;
  }
  return { L, R };
}

// ------------------------------------------------------------------ hands

export type HandMode = 'keep' | 'split' | 'swap';

/** Re-assign hands. Keeps note order (and therefore note ids). */
export function applyHandMode<T extends { midi: number; start: number; dur: number; hand: Hand }>(
  notes: readonly T[],
  mode: HandMode,
  splitMidi: number,
): T[] {
  if (mode === 'swap') return notes.map((n) => ({ ...n, hand: n.hand === 'L' ? 'R' : 'L' }));
  if (mode === 'split') return splitHands(notes, splitMidi) as T[];
  return notes as T[];
}

/** A sensible split point for a set of notes: middle C unless the music clearly sits elsewhere. */
export function suggestSplit(notes: readonly { midi: number; hand: Hand }[]): number {
  const l = notes.filter((n) => n.hand === 'L');
  const r = notes.filter((n) => n.hand === 'R');
  if (!l.length || !r.length) return 60;
  const maxL = Math.max(...l.map((n) => n.midi));
  const minR = Math.min(...r.map((n) => n.midi));
  if (maxL < minR) return Math.max(48, Math.min(72, Math.round((maxL + minR + 1) / 2)));
  return 60;
}

// ------------------------------------------------------------------ tempo

export const MIN_BPM = 30;
export const MAX_BPM = 240;

export function clampBpm(v: number): number {
  if (!Number.isFinite(v)) return 120;
  return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(v)));
}

/** Scale every tempo point so the first one becomes `bpm` (keeps relative tempo changes). */
export function scaleTempos(tempos: readonly TempoPoint[], bpm: number): TempoPoint[] {
  const first = tempos[0]?.bpm || 120;
  const f = bpm / first;
  if (!tempos.length) return [{ beat: 0, bpm }];
  return tempos.map((p, i) => ({ beat: p.beat, bpm: i === 0 ? bpm : Math.max(10, Math.round(p.bpm * f * 100) / 100) }));
}

// ------------------------------------------------------------------ quantisation

/** Snap starts and ends to a grid (in beats). Notes keep at least one grid step. */
export function quantizeNotes<T extends { start: number; dur: number }>(notes: readonly T[], grid: number): T[] {
  if (!(grid > 0)) return notes.map((n) => ({ ...n }));
  return notes.map((n) => {
    const s = Math.max(0, Math.round(n.start / grid) * grid);
    const e = Math.round((n.start + n.dur) / grid) * grid;
    return { ...n, start: s, dur: Math.max(grid, e - s) };
  });
}

// ------------------------------------------------------------------ bars & sections

export function barsOf(song: Pick<Song, 'timeSigs' | 'lengthBeats'>): Bar[] {
  return computeBars(song.timeSigs, song.lengthBeats);
}

/** Index of the bar that contains `beat` (bars must be non-empty). */
export function barIndexAt(bars: readonly Bar[], beat: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].startBeat <= beat + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** First and last bar number (1-based) a section spans. */
export function sectionBarRange(bars: readonly Bar[], s: Section): { first: number; last: number } {
  if (!bars.length) return { first: 1, last: 1 };
  const first = barIndexAt(bars, s.startBeat) + 1;
  const last = Math.max(first, barIndexAt(bars, Math.max(s.startBeat, s.endBeat - 1e-3)) + 1);
  return { first, last };
}

/** Section name not used by another section: "Couplet", "Couplet 2", ... */
export function uniqueSectionName(sections: readonly Section[], base: string, exceptId?: string): string {
  const taken = new Set(sections.filter((s) => s.id !== exceptId).map((s) => s.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i++) {
    const name = `${base} ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  return base;
}

/** Split a section at a beat strictly inside it. The first half keeps the id (and its progress). */
export function splitSectionAt(sections: readonly Section[], id: string, beat: number, newName: string): Section[] {
  const out: Section[] = [];
  for (const s of sections) {
    if (s.id === id && beat > s.startBeat + 1e-6 && beat < s.endBeat - 1e-6) {
      out.push({ ...s, endBeat: beat });
      out.push({ id: newId('sec'), name: newName, startBeat: beat, endBeat: s.endBeat });
    } else out.push(s);
  }
  return out;
}

/** Merge section `id` with its neighbour; the earlier section keeps its id and name. */
export function mergeSection(sections: readonly Section[], id: string, dir: 'prev' | 'next'): Section[] {
  const i = sections.findIndex((s) => s.id === id);
  const j = dir === 'prev' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= sections.length) return [...sections];
  const a = sections[Math.min(i, j)];
  const b = sections[Math.max(i, j)];
  const merged: Section = { ...a, endBeat: b.endBeat };
  return [...sections.slice(0, Math.min(i, j)), merged, ...sections.slice(Math.max(i, j) + 1)];
}

/**
 * Keep automatic names ("Deel 3", "Part 3") in step with the position of each section after a
 * split or merge. Names the user typed or picked are left alone.
 */
export function renumberAutoNames(sections: readonly Section[], base: string): Section[] {
  const auto = /^(deel|part|section|sectie)\s+\d+$/i;
  return sections.map((s, i) => (auto.test(s.name.trim()) ? { ...s, name: `${base} ${i + 1}` } : s));
}

export function renameSection(sections: readonly Section[], id: string, name: string): Section[] {
  return sections.map((s) => (s.id === id ? { ...s, name } : s));
}

/** Make sure sections are contiguous and cover the whole song (after a tempo/length change). */
export function normalizeSections(sections: readonly Section[], lengthBeats: number, fallbackName: string): Section[] {
  const sorted = [...sections].filter((s) => s.endBeat > s.startBeat).sort((a, b) => a.startBeat - b.startBeat);
  if (!sorted.length) return [{ id: newId('sec'), name: fallbackName, startBeat: 0, endBeat: lengthBeats }];
  const out: Section[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const start = i === 0 ? 0 : out[i - 1].endBeat;
    const end = i === sorted.length - 1 ? Math.max(lengthBeats, start) : sorted[i + 1].startBeat;
    out.push({ ...s, startBeat: start, endBeat: end });
  }
  return out;
}

/** Notes with the given ids order preserved; used to build a song from edited notes. */
export function withNotes(song: Song, notes: readonly NoteEvent[]): Song {
  return { ...song, notes: notes.map((n, i) => ({ ...n, id: i })) };
}

export function sameSections(a: readonly Section[], b: readonly Section[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((s, i) => s.id === b[i].id && s.name === b[i].name && s.startBeat === b[i].startBeat && s.endBeat === b[i].endBeat);
}

/** Short localized date/time for default recording titles. */
export function shortDateTime(ms: number, lang: 'nl' | 'en'): string {
  try {
    return new Intl.DateTimeFormat(lang === 'nl' ? 'nl-NL' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms);
  } catch {
    return new Date(ms).toLocaleString();
  }
}
