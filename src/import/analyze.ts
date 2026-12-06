/**
 * Turns a parsed SongDraft into a complete Song: sorted notes with ids, sane tempo/time/key
 * maps (key detected when missing), length rounded to the bar, learning sections and a
 * difficulty estimate. Also offers arrangement simplification, transposition and statistics.
 */
import type { SongDraft } from '../core/contracts';
import { isBlack, pitchClass } from '../core/music';
import { computeBars, TempoMap, type Bar } from '../core/tempo';
import type { Hand, KeySigPoint, NoteEvent, Section, Song, TempoPoint, TimeSigPoint } from '../core/types';
import { CLUSTER_WINDOW, clusterIndices } from './handSplit';
import {
  type DraftNote,
  BEAT_EPS,
  MIN_NOTE_BEATS,
  byStartThenMidi,
  clamp,
  fifthsShiftForSemitones,
  median,
  normalizeNotes,
  roundBeat,
  titleFromFileName,
  wrapFifths,
} from './util';

export interface FinalizeOptions {
  id?: string;
  /** Timestamp (ms) for createdAt/updatedAt; defaults to Date.now(). */
  now?: number;
}

// ------------------------------------------------------------------ maps

/** Valid, sorted tempo map with the first point at beat 0 (default 120 bpm). */
export function sanitizeTempos(tempos: readonly TempoPoint[] | undefined): TempoPoint[] {
  const pts = (tempos ?? [])
    .filter((t) => t && Number.isFinite(t.beat) && Number.isFinite(t.bpm) && t.bpm > 0)
    .map((t) => ({ beat: roundBeat(Math.max(0, t.beat)), bpm: Math.round(clamp(t.bpm, 10, 600) * 1000) / 1000 }))
    .sort((a, b) => a.beat - b.beat);
  const out: TempoPoint[] = [];
  for (const t of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - t.beat) < BEAT_EPS) {
      last.bpm = t.bpm;
      continue;
    }
    if (last && last.bpm === t.bpm) continue;
    out.push(t);
  }
  // Collapse duplicates created by the same-beat replacement above.
  const dedup = out.filter((t, i) => i === 0 || t.bpm !== out[i - 1].bpm);
  if (dedup.length === 0) return [{ beat: 0, bpm: 120 }];
  // The first tempo also applies before its position (e.g. a mark placed after a pickup).
  dedup[0].beat = 0;
  return dedup;
}

/** Valid, sorted time signatures with the first at beat 0 (default 4/4). */
export function sanitizeTimeSigs(sigs: readonly TimeSigPoint[] | undefined): TimeSigPoint[] {
  const pts = (sigs ?? [])
    .filter(
      (s) =>
        s &&
        Number.isFinite(s.beat) &&
        Number.isInteger(s.num) &&
        s.num >= 1 &&
        s.num <= 64 &&
        Number.isInteger(s.den) &&
        s.den >= 1 &&
        s.den <= 64 &&
        (s.den & (s.den - 1)) === 0,
    )
    .map((s) => ({ beat: roundBeat(Math.max(0, s.beat)), num: s.num, den: s.den }))
    .sort((a, b) => a.beat - b.beat);
  const out: TimeSigPoint[] = [];
  for (const s of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - s.beat) < BEAT_EPS) {
      out[out.length - 1] = s;
      continue;
    }
    out.push(s);
  }
  const dedup = out.filter((s, i) => i === 0 || s.num !== out[i - 1].num || s.den !== out[i - 1].den);
  if (dedup.length === 0) return [{ beat: 0, num: 4, den: 4 }];
  if (dedup[0].beat < 1e-3) dedup[0].beat = 0;
  else dedup.unshift({ beat: 0, num: 4, den: 4 });
  return dedup;
}

/** Valid, sorted key signatures; empty when none are usable. The first is moved to beat 0. */
export function sanitizeKeySigs(keys: readonly KeySigPoint[] | undefined): KeySigPoint[] {
  const pts = (keys ?? [])
    .filter((k) => k && Number.isFinite(k.beat) && Number.isFinite(k.fifths))
    .map((k) => {
      const p: KeySigPoint = { beat: roundBeat(Math.max(0, k.beat)), fifths: wrapFifths(k.fifths) };
      if (k.mode === 'major' || k.mode === 'minor') p.mode = k.mode;
      return p;
    })
    .sort((a, b) => a.beat - b.beat);
  const out: KeySigPoint[] = [];
  for (const k of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - k.beat) < BEAT_EPS) {
      out[out.length - 1] = k;
      continue;
    }
    if (last && last.fifths === k.fifths && last.mode === k.mode) continue;
    out.push(k);
  }
  if (out.length) out[0].beat = 0;
  return out;
}

// ------------------------------------------------------------------ key detection

// Krumhansl-Kessler key profiles.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** Fifths for a major key by tonic pitch class (common spellings: Db, Eb, F#, Ab, Bb). */
const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
/** Fifths for a minor key by tonic pitch class (c#, eb, f#, g#, bb). */
const MINOR_FIFTHS = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];

function correlation(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/**
 * Krumhansl-Schmuckler key finding: correlates the duration-weighted pitch-class histogram with
 * the 24 rotated major/minor profiles. Long notes are capped so a single held note cannot
 * dominate. Returns C major for empty input.
 */
export function detectKey(notes: readonly { midi: number; dur: number }[]): {
  fifths: number;
  mode: 'major' | 'minor';
  tonic: number;
  confidence: number;
} {
  const hist = new Array<number>(12).fill(0);
  for (const n of notes) hist[pitchClass(n.midi)] += Math.min(Math.max(n.dur, 0.25), 4);
  if (hist.every((h) => h === 0)) return { fifths: 0, mode: 'major', tonic: 0, confidence: 0 };
  let best = { fifths: 0, mode: 'major' as 'major' | 'minor', tonic: 0, confidence: -Infinity };
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ['major', 'minor'] as const) {
      const prof = mode === 'major' ? KK_MAJOR : KK_MINOR;
      const rotated = hist.map((_, pc) => prof[(pc - tonic + 12) % 12]);
      const r = correlation(hist, rotated);
      if (r > best.confidence + 1e-9) {
        best = { fifths: mode === 'major' ? MAJOR_FIFTHS[tonic] : MINOR_FIFTHS[tonic], mode, tonic, confidence: r };
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------ sections

/**
 * Musical phrases aligned to bars: 4-bar phrases by default, 2 (or 1) bars when bars are long
 * or the song is short, longer phrases for very long songs, aiming at 4..16 sections. A short
 * pickup bar joins the first section, a short tail joins the last one.
 */
export function computeSections(bars: readonly Bar[], tempo: TempoMap, lengthBeats: number): Section[] {
  const make = (i: number, start: number, end: number): Section => ({
    id: `s${i + 1}`,
    name: `Deel ${i + 1}`,
    startBeat: roundBeat(start),
    endBeat: roundBeat(end),
  });
  if (bars.length === 0 || lengthBeats <= 0) return [make(0, 0, Math.max(lengthBeats, 4))];

  const barLen = (b: Bar) => b.endBeat - b.startBeat;
  const pickup = bars.length >= 3 && barLen(bars[0]) < barLen(bars[1]) - BEAT_EPS;
  const first = pickup ? 1 : 0;
  const regular = bars.length - first;
  const barSec = median(bars.slice(first).map((b) => tempo.beatToSec(b.endBeat) - tempo.beatToSec(b.startBeat)));

  let P = 4;
  if (barSec * 4 > 24) P = 2;
  if (barSec * 2 > 24) P = 1;
  while (P > 1 && regular / P < 4) P /= 2;
  while (regular / P > 16 && P < 16 && barSec * P * 2 <= 30) P *= 2;
  // Very short bars (fast 2/4, 3/8): avoid sections of only a few seconds when there is room.
  while (barSec * P < 6 && regular / (P * 2) >= 4 && P < 16) P *= 2;

  const groups: number[][] = [];
  for (let i = first; i < bars.length; i += P) {
    const g: number[] = [];
    for (let k = i; k < Math.min(bars.length, i + P); k++) g.push(k);
    groups.push(g);
  }
  if (pickup) {
    if (groups.length) groups[0].unshift(0);
    else groups.push([0]);
  }
  if (groups.length >= 2) {
    const tail = groups[groups.length - 1];
    const lastBar = bars[tail[tail.length - 1]];
    const shortLast = tail.length === 1 && bars.length >= 2 && barLen(lastBar) < barLen(bars[bars.length - 2]) - BEAT_EPS;
    if (tail.length < P / 2 || shortLast) {
      groups.pop();
      groups[groups.length - 1].push(...tail);
    }
  }
  return groups.map((g, i) =>
    make(i, i === 0 ? 0 : bars[g[0]].startBeat, i === groups.length - 1 ? lengthBeats : bars[g[g.length - 1]].endBeat),
  );
}

// ------------------------------------------------------------------ difficulty

/** Components of the difficulty estimate (exported for tests and the UI). */
export interface DifficultyFeatures {
  /** Effective notes per second (chords weighted) at the original tempo. */
  notesPerSec: number;
  /** Largest number of simultaneous notes in one hand. */
  maxChord: number;
  meanChord: number;
  bothHands: boolean;
  /** Fraction of sounding time where both hands sound. */
  overlap: number;
  /** Fraction of active beats where the hands move with different rhythms. */
  rhythmIndependence: number;
  rangeSpan: number;
  /** Fraction of notes outside the key's scale. */
  accidentalRatio: number;
  blackKeyRatio: number;
  meanLeap: number;
  bigLeapRatio: number;
  /** 10th percentile of time between onsets within a hand, in seconds. */
  fastestIoiSec: number;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = clamp(Math.round((s.length - 1) * p), 0, s.length - 1);
  return s[idx];
}

/** Total length of the union of intervals. */
function unionIntervals(iv: [number, number][]): [number, number][] {
  const s = [...iv].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function intervalLength(iv: [number, number][]): number {
  return iv.reduce((t, [a, b]) => t + (b - a), 0);
}

function intersectLength(a: [number, number][], b: [number, number][]): number {
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) total += hi - lo;
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return total;
}

/** Diatonic pitch classes of a key; minor keys also accept the raised 7th (harmonic minor). */
function scalePcs(fifths: number, mode: 'major' | 'minor' | undefined): Set<number> {
  const majorTonic = (((fifths * 7) % 12) + 12) % 12;
  const set = new Set([0, 2, 4, 5, 7, 9, 11].map((x) => (x + majorTonic) % 12));
  if (mode === 'minor') set.add((majorTonic + 8) % 12); // leading tone of the relative minor
  return set;
}

export function difficultyFeatures(song: Pick<Song, 'notes' | 'tempos' | 'timeSigs' | 'keySigs' | 'lengthBeats'>): DifficultyFeatures {
  const notes = song.notes;
  const tm = new TempoMap(song.tempos);
  const empty: DifficultyFeatures = {
    notesPerSec: 0,
    maxChord: 0,
    meanChord: 0,
    bothHands: false,
    overlap: 0,
    rhythmIndependence: 0,
    rangeSpan: 0,
    accidentalRatio: 0,
    blackKeyRatio: 0,
    meanLeap: 0,
    bigLeapRatio: 0,
    fastestIoiSec: 10,
  };
  if (notes.length === 0) return empty;

  const byHand: Record<Hand, NoteEvent[]> = { L: [], R: [] };
  for (const n of notes) byHand[n.hand].push(n);

  // Clusters per hand: chord weight 1 + 0.4 per extra note.
  const clusters: { hand: Hand; start: number; size: number; top: number; bottom: number }[] = [];
  for (const h of ['L', 'R'] as Hand[]) {
    const hn = byHand[h];
    for (const c of clusterIndices(hn)) {
      clusters.push({ hand: h, start: hn[c[0]].start, size: c.length, top: hn[c[c.length - 1]].midi, bottom: hn[c[0]].midi });
    }
  }

  // Notes per second, per bar with notes (mean and 85th percentile).
  let end = song.lengthBeats;
  for (const n of notes) end = Math.max(end, n.start + n.dur);
  const bars = computeBars(song.timeSigs, end);
  const weight = new Array<number>(bars.length).fill(0);
  let bi = 0;
  const sortedClusters = [...clusters].sort((a, b) => a.start - b.start);
  for (const c of sortedClusters) {
    while (bi + 1 < bars.length && bars[bi].endBeat <= c.start + BEAT_EPS) bi++;
    weight[bi] += 1 + 0.4 * (c.size - 1);
  }
  const perBar: number[] = [];
  let totalW = 0;
  let totalSec = 0;
  bars.forEach((b, i) => {
    if (weight[i] <= 0) return;
    const sec = Math.max(0.05, tm.beatToSec(b.endBeat) - tm.beatToSec(b.startBeat));
    perBar.push(weight[i] / sec);
    totalW += weight[i];
    totalSec += sec;
  });
  const meanNps = totalSec > 0 ? totalW / totalSec : 0;
  const notesPerSec = 0.5 * meanNps + 0.5 * percentile(perBar, 0.85);

  let maxChord = 0;
  let sizeSum = 0;
  for (const c of clusters) {
    maxChord = Math.max(maxChord, c.size);
    sizeSum += c.size;
  }
  const meanChord = clusters.length ? sizeSum / clusters.length : 0;

  // Hands.
  const nL = byHand.L.length;
  const nR = byHand.R.length;
  const bothHands = Math.min(nL, nR) >= Math.max(2, 0.05 * notes.length);
  let overlap = 0;
  let rhythmIndependence = 0;
  if (bothHands) {
    const ivL = unionIntervals(byHand.L.map((n) => [n.start, n.start + n.dur]));
    const ivR = unionIntervals(byHand.R.map((n) => [n.start, n.start + n.dur]));
    const any = intervalLength(unionIntervals([...ivL, ...ivR]));
    overlap = any > 0 ? intersectLength(ivL, ivR) / any : 0;
    // Per beat: do both hands play, and with different onset times?
    const onsets: Record<Hand, Map<number, number[]>> = { L: new Map(), R: new Map() };
    for (const c of clusters) {
      const beat = Math.floor(c.start + BEAT_EPS);
      const m = onsets[c.hand];
      if (!m.has(beat)) m.set(beat, []);
      m.get(beat)!.push(c.start);
    }
    const beats = new Set([...onsets.L.keys(), ...onsets.R.keys()]);
    let indep = 0;
    for (const b of beats) {
      const l = onsets.L.get(b);
      const r = onsets.R.get(b);
      if (!l || !r) continue;
      const differs =
        l.some((t) => !r.some((u) => Math.abs(u - t) <= CLUSTER_WINDOW)) ||
        r.some((t) => !l.some((u) => Math.abs(u - t) <= CLUSTER_WINDOW));
      if (differs) indep++;
    }
    rhythmIndependence = beats.size ? indep / beats.size : 0;
  }

  // Range and accidentals.
  let lo = Infinity;
  let hi = -Infinity;
  let black = 0;
  let outside = 0;
  const keyAt = (beat: number) => {
    let k = song.keySigs[0];
    for (const ks of song.keySigs) if (ks.beat <= beat + BEAT_EPS) k = ks;
    return k;
  };
  const scaleCache = new Map<string, Set<number>>();
  for (const n of notes) {
    lo = Math.min(lo, n.midi);
    hi = Math.max(hi, n.midi);
    if (isBlack(n.midi)) black++;
    const k = keyAt(n.start);
    if (k) {
      const ck = `${k.fifths}:${k.mode ?? ''}`;
      let sc = scaleCache.get(ck);
      if (!sc) scaleCache.set(ck, (sc = scalePcs(k.fifths, k.mode)));
      if (!sc.has(pitchClass(n.midi))) outside++;
    }
  }

  // Leaps along each hand's outer voice (top for RH, bottom for LH), and inter-onset times.
  const leaps: number[] = [];
  const iois: number[] = [];
  for (const h of ['L', 'R'] as Hand[]) {
    const line = clusters.filter((c) => c.hand === h).sort((a, b) => a.start - b.start);
    for (let i = 1; i < line.length; i++) {
      const gap = line[i].start - line[i - 1].start;
      if (gap > 2) continue;
      const a = h === 'R' ? line[i - 1].top : line[i - 1].bottom;
      const b = h === 'R' ? line[i].top : line[i].bottom;
      leaps.push(Math.abs(b - a));
      iois.push(tm.beatToSec(line[i].start) - tm.beatToSec(line[i - 1].start));
    }
  }
  const meanLeap = leaps.length ? leaps.reduce((a, b) => a + b, 0) / leaps.length : 0;
  const bigLeapRatio = leaps.length ? leaps.filter((x) => x > 7).length / leaps.length : 0;

  return {
    notesPerSec,
    maxChord,
    meanChord,
    bothHands,
    overlap,
    rhythmIndependence,
    rangeSpan: hi - lo,
    accidentalRatio: outside / notes.length,
    blackKeyRatio: black / notes.length,
    meanLeap,
    bigLeapRatio,
    fastestIoiSec: iois.length ? percentile(iois, 0.1) : 10,
  };
}

/** Difficulty points from features (1 = very easy .. 10 = very hard), unrounded. */
export function difficultyScore(f: DifficultyFeatures): number {
  const speed = 0.5 * Math.max(0, f.notesPerSec - 1.5);
  const hands = f.bothHands ? 0.4 + 0.3 * f.overlap + 0.6 * f.rhythmIndependence : 0;
  const chords = Math.min(0.8, 0.2 * Math.max(0, f.maxChord - 2)) + Math.min(1, 0.8 * Math.max(0, f.meanChord - 1));
  const range = clamp((f.rangeSpan - 12) / 40, 0, 1) * 0.6;
  const accidentals = Math.min(1.2, 1.6 * f.accidentalRatio + 0.6 * f.blackKeyRatio);
  const leaps = clamp((f.meanLeap - 3) / 6, 0, 1) * 0.6 + clamp(f.bigLeapRatio - 0.05, 0, 0.5);
  const fast = clamp((0.25 - f.fastestIoiSec) / 0.15, 0, 1) * 0.8;
  return 1 + speed + hands + chords + range + accidentals + leaps + fast;
}

export function estimateDifficulty(song: Pick<Song, 'notes' | 'tempos' | 'timeSigs' | 'keySigs' | 'lengthBeats'>): number {
  if (song.notes.length === 0) return 1;
  return clamp(Math.round(difficultyScore(difficultyFeatures(song))), 1, 10);
}

// ------------------------------------------------------------------ finalize

/** Stable 32-bit FNV-1a hash. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Cover hue 0..359 derived from the title (same title -> same colour). */
export function coverHueFor(title: string): number {
  return hashString(title.trim().toLowerCase()) % 360;
}

function newId(now: number): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `song-${now.toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

function withIds(notes: readonly DraftNote[]): NoteEvent[] {
  return [...notes].sort(byStartThenMidi).map((n, id) => {
    const e: NoteEvent = { id, midi: n.midi, start: n.start, dur: n.dur, vel: n.vel, hand: n.hand };
    if (n.finger !== undefined) e.finger = n.finger;
    return e;
  });
}

/** Song length: end of the last note rounded up to the end of its bar (at least one bar). */
export function songLengthBeats(notes: readonly { start: number; dur: number }[], timeSigs: readonly TimeSigPoint[]): number {
  let end = 0;
  for (const n of notes) end = Math.max(end, n.start + n.dur);
  end = roundBeat(end);
  const bars = computeBars([...timeSigs], Math.max(end - 1e-6, 1e-6));
  const last = bars[bars.length - 1];
  return roundBeat(last ? Math.max(last.endBeat, end) : Math.max(end, 4));
}

export function finalizeSong(draft: SongDraft, opts: FinalizeOptions = {}): Song {
  const now = opts.now ?? Date.now();
  const normalized = normalizeNotes(draft.notes ?? []);
  const notes = withIds(normalized);
  const tempos = sanitizeTempos(draft.tempos);
  const timeSigs = sanitizeTimeSigs(draft.timeSigs);
  let keySigs = sanitizeKeySigs(draft.keySigs);
  if (keySigs.length === 0) {
    const k = detectKey(notes);
    keySigs = [{ beat: 0, fifths: k.fifths, mode: k.mode }];
  }
  const lengthBeats = songLengthBeats(notes, timeSigs);
  const bars = computeBars(timeSigs, lengthBeats);
  const sections = computeSections(bars, new TempoMap(tempos), lengthBeats);
  const title = (draft.title ?? '').replace(/\s+/g, ' ').trim() || titleFromFileName(draft.originalFileName).title || 'Naamloos';

  const song: Song = {
    id: opts.id ?? newId(now),
    title,
    artist: (draft.artist ?? '').replace(/\s+/g, ' ').trim(),
    source: draft.source,
    notes,
    tempos,
    timeSigs,
    keySigs,
    sections,
    lengthBeats,
    difficulty: 1,
    tags: [],
    coverHue: coverHueFor(title),
    createdAt: now,
    updatedAt: now,
  };
  song.difficulty = estimateDifficulty(song);
  if (draft.originalFileName) song.originalFileName = draft.originalFileName;
  if (draft.notesText) song.notesText = draft.notesText;
  return song;
}

// ------------------------------------------------------------------ arrangements

export type ArrangementLevel = 'easy' | 'medium' | 'full';

/**
 * Share of a lower note that a still-held melody note must cover for the lower note to count as
 * an inner voice. Legato playing (performed MIDI, recordings) releases a melody note only just
 * after the next one starts; such a small overlap must not hide the next melody note.
 */
const INNER_VOICE_COVERAGE = 0.75;

/**
 * Outer line of a hand, made monophonic (each note ends before the next starts):
 *  - 'top': the melody (skyline): the top note of every cluster, skipping notes that sound
 *    below a melody note that is still held for (almost) their whole duration (inner voices
 *    under a sustained melody note);
 *  - 'bottom': the lowest note of every cluster.
 */
function skyline(notes: readonly NoteEvent[], pick: 'top' | 'bottom'): DraftNote[] {
  const line: NoteEvent[] = [];
  for (const c of clusterIndices(notes)) {
    const n = notes[pick === 'top' ? c[c.length - 1] : c[0]];
    const last = line[line.length - 1];
    let innerVoice = false;
    if (pick === 'top' && last && n.midi < last.midi) {
      const covered = Math.min(last.start + last.dur, n.start + n.dur) - n.start;
      innerVoice = covered > BEAT_EPS && covered >= INNER_VOICE_COVERAGE * n.dur - BEAT_EPS;
    }
    if (!innerVoice) line.push(n);
  }
  return monophonic(line);
}

function monophonic(line: readonly NoteEvent[] | readonly DraftNote[]): DraftNote[] {
  const sorted = [...line].sort((a, b) => a.start - b.start);
  return sorted.map((n, i) => {
    const next = sorted[i + 1];
    let dur = n.dur;
    if (next && n.start + dur > next.start) dur = Math.max(MIN_NOTE_BEATS, next.start - n.start);
    const d: DraftNote = { midi: n.midi, start: n.start, dur: roundBeat(dur), vel: n.vel, hand: n.hand };
    if (n.finger !== undefined) d.finger = n.finger;
    return d;
  });
}

/** Lowest left-hand note at (or else first in) every bar, held until the next one or the bar end. */
function barBass(notes: readonly NoteEvent[], bars: readonly Bar[]): DraftNote[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi);
  const picks: NoteEvent[] = [];
  let k = 0;
  for (const bar of bars) {
    while (k < sorted.length && sorted[k].start < bar.startBeat - CLUSTER_WINDOW) k++;
    const inBar: NoteEvent[] = [];
    for (let j = k; j < sorted.length && sorted[j].start < bar.endBeat - CLUSTER_WINDOW; j++) inBar.push(sorted[j]);
    if (inBar.length === 0) continue;
    const t0 = inBar[0].start;
    const firstCluster = inBar.filter((n) => n.start - t0 <= CLUSTER_WINDOW + 1e-9);
    const atDownbeat = inBar.filter((n) => Math.abs(n.start - bar.startBeat) <= CLUSTER_WINDOW + 1e-9);
    const group = atDownbeat.length ? atDownbeat : firstCluster;
    picks.push(group.reduce((a, b) => (b.midi < a.midi ? b : a)));
  }
  return picks.map((n, i) => {
    const next = picks[i + 1];
    const bar = bars.find((b) => n.start >= b.startBeat - CLUSTER_WINDOW && n.start < b.endBeat - CLUSTER_WINDOW);
    let end = Math.max(n.start + n.dur, bar ? bar.endBeat : n.start + n.dur);
    if (next) end = Math.min(end, next.start);
    const d: DraftNote = { midi: n.midi, start: n.start, dur: roundBeat(Math.max(MIN_NOTE_BEATS, end - n.start)), vel: n.vel, hand: n.hand };
    if (n.finger !== undefined) d.finger = n.finger;
    return d;
  });
}

function rebuild(song: Song, notes: DraftNote[]): Song {
  const out: Song = { ...song, notes: withIds(normalizeNotes(notes)) };
  out.difficulty = estimateDifficulty(out);
  return out;
}

/**
 * Simplified arrangements for learners:
 *  - easy: right hand plays the melody (top note of each chord, one note at a time), left hand
 *    only the lowest note at the start of every bar;
 *  - medium: right-hand melody plus the lowest left-hand note of every chord;
 *  - full: the song unchanged.
 * Sections, tempo and length stay the same so progress and loops keep working.
 */
export function simplifyArrangement(song: Song, level: ArrangementLevel): Song {
  if (level === 'full' || song.notes.length === 0) return song;
  const rh = song.notes.filter((n) => n.hand === 'R');
  const lh = song.notes.filter((n) => n.hand === 'L');
  let right: DraftNote[] = rh.length ? skyline(rh, 'top') : [];
  let left: DraftNote[];
  if (rh.length === 0) {
    // Left-hand-only song: its top line is the melody.
    left = skyline(lh, level === 'easy' ? 'top' : 'bottom');
    right = [];
  } else if (level === 'easy') {
    left = barBass(lh, computeBars(song.timeSigs, song.lengthBeats));
  } else {
    left = skyline(lh, 'bottom');
  }
  return rebuild(song, [...right, ...left]);
}

/**
 * Transposes all notes by `semitones`. Notes that would leave the piano range (21..108) are
 * moved by whole octaves back into it (keeping the pitch class); key signatures move along.
 */
export function transposeSong(song: Song, semitones: number): Song {
  const s = Math.round(semitones);
  if (!Number.isFinite(s) || s === 0) return song;
  const notes: DraftNote[] = song.notes.map((n) => {
    const d: DraftNote = { midi: n.midi + s, start: n.start, dur: n.dur, vel: n.vel, hand: n.hand };
    if (n.finger !== undefined) d.finger = n.finger;
    return d;
  });
  const shift = fifthsShiftForSemitones(s);
  const keySigs = song.keySigs.map((k) => {
    let f = wrapFifths(k.fifths + shift);
    if (f > 6) f -= 12; // prefer the simpler enharmonic spelling (C# -> Db, ...)
    if (f < -6) f += 12;
    return { ...k, fifths: f };
  });
  return rebuild({ ...song, keySigs }, notes);
}

export interface SongStats {
  noteCount: { L: number; R: number; total: number };
  /** Lowest/highest midi note, null for an empty song. */
  range: { min: number; max: number } | null;
  durationSec: number;
  notesPerSec: number;
}

export function songStats(song: Song): SongStats {
  let L = 0;
  let R = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const n of song.notes) {
    if (n.hand === 'L') L++;
    else R++;
    if (n.midi < min) min = n.midi;
    if (n.midi > max) max = n.midi;
  }
  const durationSec = new TempoMap(song.tempos).beatToSec(song.lengthBeats);
  const total = L + R;
  return {
    noteCount: { L, R, total },
    range: total ? { min, max } : null,
    durationSec,
    notesPerSec: durationSec > 0 ? total / durationSec : 0,
  };
}
