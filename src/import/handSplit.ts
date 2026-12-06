/**
 * Assigns left/right hand to the notes of a single (piano) track.
 *
 * Not a naive "below middle C = left hand" split. The algorithm walks through the music in
 * time order, one chord cluster at a time (notes starting within 0.06 beat), and keeps a
 * running estimate of where each hand is (its "centre"). For every cluster it tries all ways
 * to cut the (pitch-sorted) cluster into a lower part for the left hand and an upper part for
 * the right hand, and picks the cheapest according to:
 *  - distance of each note to the hand's current centre (hand-position tracking),
 *  - the split point as a weak prior (notes below it lean left, above it lean right),
 *  - melodic continuity: a note close to the hand's previous note is cheap for that hand,
 *    which gives hysteresis (a melody dipping just below C4 stays in the right hand),
 *  - physical limits: one hand spans at most 14 semitones within a cluster and together with
 *    the notes it still holds, has at most five fingers, and hands should not cross.
 */
import type { Hand } from '../core/types';
import { clamp, median } from './util';

export interface SplitInput {
  midi: number;
  start: number;
  dur: number;
}

/** Onsets closer than this (in beats) form one chord cluster. */
export const CLUSTER_WINDOW = 0.06;
/** Maximum comfortable span of one hand in semitones (a ninth). */
export const MAX_HAND_SPAN = 14;

const W_DIST = 1;
const W_PRIOR = 0.6;
/** Bonus for continuing a hand's melodic line by a small step (gives hysteresis). */
const W_CONT = 5;
const RECENT_WINDOW = 1; // beats
/**
 * Most recent notes remembered per hand for the reach/crossing checks. A hand has five fingers,
 * so older notes that still sound are held by the pedal, not the hand. The cap also keeps the
 * algorithm linear when a file holds notes for a very long time (baked-in pedal, stuck notes).
 */
const MAX_RECENT = 12;
const CENTRE_ALPHA = 0.35;

/**
 * Groups note indices into clusters of (nearly) simultaneous onsets.
 * Each cluster is sorted by pitch; clusters are in time order.
 */
export function clusterIndices(notes: readonly { start: number; midi: number }[], window = CLUSTER_WINDOW): number[][] {
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start || notes[a].midi - notes[b].midi);
  const clusters: number[][] = [];
  let cur: number[] = [];
  let curStart = 0;
  for (const idx of order) {
    if (cur.length && notes[idx].start - curStart <= window + 1e-9) cur.push(idx);
    else {
      if (cur.length) clusters.push(cur);
      cur = [idx];
      curStart = notes[idx].start;
    }
  }
  if (cur.length) clusters.push(cur);
  for (const c of clusters) c.sort((a, b) => notes[a].midi - notes[b].midi);
  return clusters;
}

interface HandState {
  centre: number;
  home: number;
  /** Most recent melodic reference pitch (top note for RH, bottom note for LH). */
  lastPitch: number | null;
  lastEnd: number;
  /** Recently played notes of this hand (for reach/crossing checks). */
  recent: { midi: number; start: number; end: number }[];
}

function spanPenalty(lo: number, hi: number, hard: boolean): number {
  const span = hi - lo;
  if (span <= MAX_HAND_SPAN) return 0;
  const excess = span - MAX_HAND_SPAN;
  // Convex in the excess, so an unplayable chord is shared fairly between the hands instead of
  // dumping all the stretch on one of them.
  return hard ? 60 * excess + 3 * excess * excess : 3 + 1.5 * excess;
}

/**
 * Returns copies of `notes` (same order as the input) with `hand` assigned.
 * @param splitMidi split point prior: notes below lean to the left hand (default 60 = C4).
 */
export function splitHands<T extends SplitInput>(notes: readonly T[], splitMidi = 60): Array<T & { hand: Hand }> {
  const n = notes.length;
  if (n === 0) return [];
  const split = Number.isFinite(splitMidi) ? Math.round(splitMidi) : 60;
  const hands: Hand[] = new Array<Hand>(n).fill('R');

  // Home positions: informed by notes clearly on one side of the split (notes close to the split
  // may belong to either hand and would drag a home position into the other hand's territory).
  const high = notes.filter((x) => x.midi >= split + 3).map((x) => x.midi);
  const low = notes.filter((x) => x.midi <= split - 5).map((x) => x.midi);
  const homeR = high.length ? clamp(median(high), split + 3, split + 19) : split + 7;
  const homeL = low.length >= Math.max(2, 0.05 * n) ? clamp(median(low), split - 24, split - 7) : split - 12;
  const st: Record<Hand, HandState> = {
    R: { centre: homeR, home: homeR, lastPitch: null, lastEnd: -Infinity, recent: [] },
    L: { centre: homeL, home: homeL, lastPitch: null, lastEnd: -Infinity, recent: [] },
  };

  const clusters = clusterIndices(notes);
  for (const cluster of clusters) {
    const t = notes[cluster[0]].start;
    const pitches = cluster.map((i) => notes[i].midi);

    for (const h of ['L', 'R'] as Hand[]) {
      const s = st[h];
      // Drift back to the home position after a long rest in this hand.
      const idle = t - s.lastEnd;
      if (idle > 2) s.centre += Math.min(1, (idle - 2) / 8) * 0.5 * (s.home - s.centre);
      s.recent = s.recent.filter((r) => r.end > t + 1e-6 || r.start >= t - RECENT_WINDOW);
    }

    const groupCost = (h: Hand, ps: number[]): number => {
      if (ps.length === 0) return 0;
      const s = st[h];
      const other = st[h === 'L' ? 'R' : 'L'];
      let c = 0;
      const lo = ps[0];
      const hi = ps[ps.length - 1];
      c += spanPenalty(lo, hi, true);
      if (ps.length > 5) c += 100 * (ps.length - 5);
      let bestCont = 0;
      for (const p of ps) {
        c += W_DIST * Math.abs(p - s.centre);
        c += W_PRIOR * (h === 'R' ? Math.max(0, split - p) : Math.max(0, p - split + 1));
        if (s.lastPitch !== null && t - s.lastEnd <= 1.0) bestCont = Math.max(bestCont, W_CONT - Math.abs(p - s.lastPitch));
      }
      c -= bestCont;
      // Reach: notes still held by this hand must fit in one hand span with the new notes.
      const sounding = s.recent.filter((r) => r.end > t + 1e-6);
      if (sounding.length) {
        const sl = Math.min(lo, ...sounding.map((r) => r.midi));
        const sh = Math.max(hi, ...sounding.map((r) => r.midi));
        const held = spanPenalty(sl, sh, false);
        c += held > 0 ? held + 27 : 0;
        if (sounding.length + ps.length > 5) c += 10 * (sounding.length + ps.length - 5);
      }
      // Soft reach: the hand cannot leap around endlessly within a beat.
      if (s.recent.length) {
        const rl = Math.min(lo, ...s.recent.map((r) => r.midi));
        const rh = Math.max(hi, ...s.recent.map((r) => r.midi));
        c += spanPenalty(rl, rh, false);
      }
      // Crossing: the right hand playing below notes the left hand holds (or vice versa).
      const otherSounding = other.recent.filter((r) => r.end > t + 1e-6).map((r) => r.midi);
      if (otherSounding.length) {
        if (h === 'R') {
          const maxL = Math.max(...otherSounding);
          for (const p of ps) if (p < maxL) c += 8 + (maxL - p);
        } else {
          const minR = Math.min(...otherSounding);
          for (const p of ps) if (p > minR) c += 8 + (p - minR);
        }
      }
      return c;
    };

    let bestK = 0;
    let bestCost = Infinity;
    for (let k = 0; k <= pitches.length; k++) {
      const cost = groupCost('L', pitches.slice(0, k)) + groupCost('R', pitches.slice(k));
      // Exact ties keep the earlier candidate, i.e. the cut with more notes in the right hand
      // (the split-point prior already makes true ties rare).
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        bestK = k;
      }
    }

    const groups: Record<Hand, number[]> = { L: cluster.slice(0, bestK), R: cluster.slice(bestK) };
    for (const h of ['L', 'R'] as Hand[]) {
      const idxs = groups[h];
      if (!idxs.length) continue;
      const s = st[h];
      let sum = 0;
      let end = -Infinity;
      for (const i of idxs) {
        hands[i] = h;
        sum += notes[i].midi;
        end = Math.max(end, notes[i].start + notes[i].dur);
        s.recent.push({ midi: notes[i].midi, start: notes[i].start, end: notes[i].start + notes[i].dur });
      }
      if (s.recent.length > MAX_RECENT) s.recent.splice(0, s.recent.length - MAX_RECENT);
      const m = sum / idxs.length;
      s.centre += CENTRE_ALPHA * (m - s.centre);
      s.lastPitch = h === 'R' ? notes[idxs[idxs.length - 1]].midi : notes[idxs[0]].midi;
      s.lastEnd = Math.max(t, end);
    }
  }

  return notes.map((x, i) => ({ ...x, hand: hands[i] }));
}
