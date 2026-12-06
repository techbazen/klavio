import type { Song, TempoPoint, TimeSigPoint } from './types';

/**
 * Converts between beats (quarter notes) and seconds using a piecewise-constant tempo map.
 * All conversions are at speed 1.0; callers scale wall-clock time by the practice speed.
 */
export class TempoMap {
  private readonly pts: { beat: number; bpm: number; sec: number }[];

  constructor(tempos: TempoPoint[]) {
    const sorted = [...tempos].filter((t) => t.bpm > 0).sort((a, b) => a.beat - b.beat);
    if (sorted.length === 0 || sorted[0].beat > 0) sorted.unshift({ beat: 0, bpm: sorted[0]?.bpm ?? 120 });
    const pts: { beat: number; bpm: number; sec: number }[] = [];
    let sec = 0;
    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i];
      if (i > 0) {
        const prev = pts[pts.length - 1];
        sec = prev.sec + ((t.beat - prev.beat) * 60) / prev.bpm;
        if (t.beat === prev.beat) {
          pts[pts.length - 1] = { beat: t.beat, bpm: t.bpm, sec: prev.sec };
          continue;
        }
      }
      pts.push({ beat: t.beat, bpm: t.bpm, sec });
    }
    this.pts = pts;
  }

  private idxForBeat(beat: number): number {
    const p = this.pts;
    let lo = 0;
    let hi = p.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (p[mid].beat <= beat) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private idxForSec(sec: number): number {
    const p = this.pts;
    let lo = 0;
    let hi = p.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (p[mid].sec <= sec) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  beatToSec(beat: number): number {
    const p = this.pts[this.idxForBeat(beat)];
    return p.sec + ((beat - p.beat) * 60) / p.bpm;
  }

  secToBeat(sec: number): number {
    const p = this.pts[this.idxForSec(sec)];
    return p.beat + ((sec - p.sec) * p.bpm) / 60;
  }

  bpmAt(beat: number): number {
    return this.pts[this.idxForBeat(beat)].bpm;
  }

  get initialBpm(): number {
    return this.pts[0].bpm;
  }
}

export interface Bar {
  index: number;
  startBeat: number;
  endBeat: number;
  num: number;
  den: number;
}

/** Length of one bar in beats (quarter notes) for a time signature. */
export function barLengthBeats(num: number, den: number): number {
  return (num * 4) / den;
}

/** Enumerate bars from beat 0 up to (and including the bar containing) endBeat. */
export function computeBars(timeSigs: TimeSigPoint[], endBeat: number): Bar[] {
  const sigs = [...timeSigs].sort((a, b) => a.beat - b.beat);
  if (sigs.length === 0 || sigs[0].beat > 0) sigs.unshift({ beat: 0, num: 4, den: 4 });
  const bars: Bar[] = [];
  let beat = 0;
  let si = 0;
  const end = Math.max(endBeat, 0.0001);
  while (beat < end - 1e-6 && bars.length < 100000) {
    while (si + 1 < sigs.length && sigs[si + 1].beat <= beat + 1e-6) si++;
    const s = sigs[si];
    let len = barLengthBeats(s.num, s.den);
    // A time signature change in the middle of a bar truncates that bar.
    if (si + 1 < sigs.length && sigs[si + 1].beat < beat + len - 1e-6) len = sigs[si + 1].beat - beat;
    bars.push({ index: bars.length, startBeat: beat, endBeat: beat + len, num: s.num, den: s.den });
    beat += len;
  }
  return bars;
}

export function songBars(song: Pick<Song, 'timeSigs' | 'lengthBeats'>): Bar[] {
  return computeBars(song.timeSigs, song.lengthBeats);
}

export function tempoMapOf(song: Pick<Song, 'tempos'>): TempoMap {
  return new TempoMap(song.tempos);
}
