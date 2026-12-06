/**
 * Measure-based intermediate representation shared by the notation importers (MusicXML, ABC).
 *
 * Parsers describe every voice/part as a list of measures with events at offsets relative to
 * the measure start. `linearizeScore` then:
 *  - aligns voices measure by measure (a measure lasts as long as its longest voice),
 *  - expands repeats and 1st/2nd endings into linear playback order,
 *  - merges tied notes (also across bar lines and repeat jumps),
 *  - resolves velocities from dynamics markings,
 *  - and produces tempo, time signature and key signature maps in beats.
 */
import type { Hand, KeySigPoint, TempoPoint, TimeSigPoint } from '../core/types';
import { assignEndings, expandRepeats, type RepeatMeasure } from './repeats';
import { barLengthBeats } from '../core/tempo';
import { BEAT_EPS, DEFAULT_VELOCITY, mergeTies, roundBeat, timeSigForLength } from './util';

export interface ScoreNote {
  /** Offset from the start of the measure, in beats (quarter notes). */
  offset: number;
  /** Duration in beats. */
  dur: number;
  midi: number;
  /** Explicit velocity 0..1; when absent the dynamics in effect (or 0.7) is used. */
  vel?: number;
  /** Fingering 1..5. */
  finger?: number;
  /** Tied to the next note of the same pitch in the same voice. */
  tieStart: boolean;
  /** Staff number within the part (MusicXML), used for dynamics lookup. */
  staff?: number;
  /** Hand when the notation decides it; undefined = to be decided by splitHands. */
  hand?: Hand;
}

export interface ScoreMeasure {
  /**
   * Actual length of the measure content in beats (0 = empty). May be unrounded (e.g. the exact
   * float sum of tuplet durations); linearizeScore rounds positions, never the running sum.
   */
  length: number;
  /** Time signature in effect for this measure (null = free meter / unknown). */
  timeSig: { num: number; den: number } | null;
  notes: ScoreNote[];
  tempos: { offset: number; bpm: number }[];
  keys: { offset: number; fifths: number; mode?: 'major' | 'minor' }[];
  /** Dynamics changes (velocity from this point on); staff undefined = whole voice/part. */
  dynamics: { offset: number; vel: number; staff?: number }[];
  /** Starts with a forward repeat barline. */
  forward: boolean;
  /** Ends with a backward repeat: total number of passes (2 = play twice), 0 = none. */
  backwardTimes: number;
  /** A volta bracket (1st/2nd ending) starts at this measure, with these pass numbers. */
  endingStart: number[] | null;
  /** A volta bracket ends at the end of this measure. */
  endingStop: boolean;
}

export interface ScoreVoice {
  id: string;
  measures: ScoreMeasure[];
}

export interface LinearNote {
  midi: number;
  start: number;
  dur: number;
  vel: number;
  finger?: number;
  hand?: Hand;
  /** Index of the voice/part the note came from. */
  voice: number;
  staff?: number;
}

export interface LinearScore {
  notes: LinearNote[];
  tempos: TempoPoint[];
  timeSigs: TimeSigPoint[];
  keySigs: KeySigPoint[];
  /** Total length in beats after repeat expansion. */
  lengthBeats: number;
}

export function emptyMeasure(timeSig: { num: number; den: number } | null = null): ScoreMeasure {
  return {
    length: 0,
    timeSig,
    notes: [],
    tempos: [],
    keys: [],
    dynamics: [],
    forward: false,
    backwardTimes: 0,
    endingStart: null,
    endingStop: false,
  };
}

/** Upper bound on the expanded score length, protects against pathological repeat structures. */
const MAX_PLAYED_MEASURES = 20000;

export function linearizeScore(voices: readonly ScoreVoice[]): LinearScore {
  const nMeasures = voices.reduce((m, v) => Math.max(m, v.measures.length), 0);

  // Combined per-measure structure: repeats/endings from any voice, length = longest voice.
  const rep: RepeatMeasure[] = [];
  const starts: (number[] | null)[] = [];
  const stops: boolean[] = [];
  const lengths: number[] = [];
  const sigs: ({ num: number; den: number } | null)[] = [];
  for (let i = 0; i < nMeasures; i++) {
    let forward = false;
    let backward = 0;
    let start: number[] | null = null;
    let stop = false;
    let len = 0;
    let sig: { num: number; den: number } | null = null;
    for (const v of voices) {
      const m = v.measures[i];
      if (!m) continue;
      forward ||= m.forward;
      backward = Math.max(backward, m.backwardTimes);
      if (!start && m.endingStart && m.endingStart.length) start = m.endingStart;
      stop ||= m.endingStop;
      len = Math.max(len, m.length);
      if (!sig && m.timeSig) sig = m.timeSig;
    }
    rep.push({ forward, backwardTimes: backward, ending: null, endingId: null });
    starts.push(start);
    stops.push(stop);
    lengths.push(len);
    sigs.push(sig);
  }
  assignEndings(rep, starts, stops);
  const order = expandRepeats(rep, MAX_PLAYED_MEASURES);

  // Linear start position of every played measure. The running sum is kept at full precision and
  // only the positions are rounded, so rounding errors cannot accumulate over many measures.
  const positions: number[] = [];
  let cursor = 0;
  for (const mi of order) {
    positions.push(roundBeat(cursor));
    cursor += lengths[mi];
  }
  const lengthBeats = roundBeat(cursor);

  // ---- notes (ties merged per voice) and velocities
  const notes: LinearNote[] = [];
  voices.forEach((voice, vi) => {
    type Tmp = LinearNote & { tieStart: boolean; explicitVel: boolean };
    const raw: Tmp[] = [];
    const dyn: { pos: number; vel: number; staff?: number }[] = [];
    order.forEach((mi, k) => {
      const m = voice.measures[mi];
      if (!m) return;
      const base = positions[k];
      for (const n of m.notes) {
        const t: Tmp = {
          midi: n.midi,
          start: roundBeat(base + n.offset),
          dur: n.dur,
          vel: n.vel ?? DEFAULT_VELOCITY,
          explicitVel: n.vel !== undefined,
          voice: vi,
          tieStart: n.tieStart,
        };
        if (n.finger !== undefined) t.finger = n.finger;
        if (n.hand !== undefined) t.hand = n.hand;
        if (n.staff !== undefined) t.staff = n.staff;
        raw.push(t);
      }
      for (const d of m.dynamics) dyn.push({ pos: roundBeat(base + d.offset), vel: d.vel, staff: d.staff });
    });
    // Ties connect notes of the same pitch within one staff of one voice.
    const merged = mergeTies(raw, (n) => `${n.staff ?? 0}:${n.midi}`);
    if (dyn.length) applyDynamics(merged, dyn);
    for (const n of merged) {
      const out: LinearNote = { midi: n.midi, start: n.start, dur: roundBeat(n.dur), vel: n.vel, voice: vi };
      if (n.finger !== undefined) out.finger = n.finger;
      if (n.hand !== undefined) out.hand = n.hand;
      if (n.staff !== undefined) out.staff = n.staff;
      notes.push(out);
    }
  });

  // ---- tempos: all voices, first voice wins on equal positions
  const tempoEvents: { pos: number; bpm: number; voice: number }[] = [];
  voices.forEach((voice, vi) => {
    order.forEach((mi, k) => {
      const m = voice.measures[mi];
      if (!m) return;
      for (const t of m.tempos) {
        if (Number.isFinite(t.bpm) && t.bpm > 0) tempoEvents.push({ pos: roundBeat(positions[k] + t.offset), bpm: t.bpm, voice: vi });
      }
    });
  });
  tempoEvents.sort((a, b) => a.pos - b.pos || a.voice - b.voice);
  const tempos: TempoPoint[] = [];
  for (const e of tempoEvents) {
    const last = tempos[tempos.length - 1];
    if (last && Math.abs(last.beat - e.pos) < BEAT_EPS) continue; // same position: keep the first voice
    if (last && Math.abs(last.bpm - e.bpm) < 1e-6) continue; // no change
    tempos.push({ beat: e.pos, bpm: e.bpm });
  }

  // ---- time signatures: nominal signature per bar, irregular bars (pickups) get their own
  const timeSigs: TimeSigPoint[] = [];
  order.forEach((mi, k) => {
    const len = lengths[mi];
    if (len <= BEAT_EPS) return;
    const sig = sigs[mi];
    let ts: { num: number; den: number } | null = sig;
    if (!sig || Math.abs(barLengthBeats(sig.num, sig.den) - len) > 1e-6) ts = timeSigForLength(len, sig?.den ?? 4) ?? sig;
    if (!ts) return;
    const last = timeSigs[timeSigs.length - 1];
    if (last && last.num === ts.num && last.den === ts.den) return;
    timeSigs.push({ beat: positions[k], num: ts.num, den: ts.den });
  });

  // ---- key signatures: from the first voice that has any
  const keySigs: KeySigPoint[] = [];
  const keyVoice = voices.find((v) => v.measures.some((m) => m.keys.length > 0));
  if (keyVoice) {
    order.forEach((mi, k) => {
      const m = keyVoice.measures[mi];
      if (!m) return;
      for (const key of m.keys) {
        const pos = roundBeat(positions[k] + key.offset);
        const last = keySigs[keySigs.length - 1];
        if (last && Math.abs(last.beat - pos) < BEAT_EPS) keySigs.pop();
        const prev = keySigs[keySigs.length - 1];
        if (prev && prev.fifths === key.fifths && prev.mode === key.mode) continue;
        const ks: KeySigPoint = { beat: pos, fifths: key.fifths };
        if (key.mode) ks.mode = key.mode;
        keySigs.push(ks);
      }
    });
  }

  return { notes, tempos, timeSigs, keySigs, lengthBeats };
}

/**
 * Sets the velocity of notes without an explicit velocity from the latest dynamics marking at or
 * before the note start. Staff-specific markings only affect notes on that staff.
 */
function applyDynamics(
  notes: { start: number; vel: number; staff?: number; explicitVel: boolean }[],
  events: { pos: number; vel: number; staff?: number }[],
): void {
  const ev = [...events].sort((a, b) => a.pos - b.pos);
  const byStart = [...notes].sort((a, b) => a.start - b.start);
  let all: { pos: number; vel: number } | null = null;
  const perStaff = new Map<number, { pos: number; vel: number }>();
  let k = 0;
  for (const n of byStart) {
    while (k < ev.length && ev[k].pos <= n.start + BEAT_EPS) {
      const e = ev[k++];
      if (e.staff === undefined) all = e;
      else perStaff.set(e.staff, e);
    }
    if (n.explicitVel) continue;
    const s = n.staff !== undefined ? perStaff.get(n.staff) : undefined;
    const pick = s && (!all || s.pos >= all.pos) ? s : all;
    if (pick) n.vel = pick.vel;
  }
}
