/**
 * Pure voice bookkeeping: which voices exist, what state they are in, when they end and
 * which ones to steal when the polyphony limit is reached. Knows nothing about Web Audio;
 * the engine attaches its node graph as `payload`.
 */
import { MAX_POLYPHONY } from './curves';

/**
 * held      key is down (live input)
 * sustained key is up but the sustain pedal keeps the voice sounding
 * released  a release has been scheduled at `releaseAt` (may still be in the future, e.g. playNote)
 * stopping  being faded out quickly (re-strike, stolen, panic); no longer counts as a voice
 */
export type VoiceState = 'held' | 'sustained' | 'released' | 'stopping';

export interface Voice<T> {
  readonly id: number;
  readonly midi: number;
  /** AudioContext time the voice starts. */
  readonly start: number;
  state: VoiceState;
  /** AudioContext time the release begins (state 'released'), else null. */
  releaseAt: number | null;
  /** AudioContext time from which the voice is guaranteed silent. */
  end: number;
  readonly payload: T;
}

/**
 * Steal priority of a voice for a new note starting at time t (lower = steal first):
 *   0  already in its release phase at t (fading anyway; least audible)
 *   1  only kept alive by the sustain pedal
 *   2  held key, or a scheduled note still before its release at t
 *   3  starts after t (a future note: dropping it is the most noticeable)
 * Within a class the oldest voice is stolen first.
 */
export function stealPriority(v: Voice<unknown>, t: number): number {
  if (v.start > t) return 3;
  if (v.state === 'released' && v.releaseAt !== null && v.releaseAt <= t) return 0;
  if (v.state === 'sustained') return 1;
  return 2;
}

export class VoiceTracker<T> {
  private voices: Voice<T>[] = [];
  private nextId = 1;

  constructor(readonly limit: number = MAX_POLYPHONY) {
    if (!(limit >= 1)) throw new RangeError(`Polyphony limit must be >= 1, got ${limit}`);
  }

  /** Number of tracked voices (including ones that are stopping). */
  get size(): number {
    return this.voices.length;
  }

  all(): readonly Voice<T>[] {
    return this.voices;
  }

  add(midi: number, start: number, end: number, payload: T): Voice<T> {
    const v: Voice<T> = { id: this.nextId++, midi, start, state: 'held', releaseAt: null, end, payload };
    this.voices.push(v);
    return v;
  }

  remove(v: Voice<T>): boolean {
    const i = this.voices.indexOf(v);
    if (i < 0) return false;
    this.voices.splice(i, 1);
    return true;
  }

  /** Remove and return every voice that is silent at `now`. */
  prune(now: number): Voice<T>[] {
    const dead: Voice<T>[] = [];
    const alive: Voice<T>[] = [];
    for (const v of this.voices) (v.end <= now ? dead : alive).push(v);
    if (dead.length) this.voices = alive;
    return dead;
  }

  /** The most recently started voice whose key is held down for this pitch. */
  heldFor(midi: number): Voice<T> | undefined {
    let best: Voice<T> | undefined;
    for (const v of this.voices) {
      if (v.midi === midi && v.state === 'held' && (!best || v.start >= best.start)) best = v;
    }
    return best;
  }

  sustained(): Voice<T>[] {
    return this.voices.filter((v) => v.state === 'sustained');
  }

  /** Voices of this pitch that are (still) sounding at time t and have started by then. */
  soundingAt(midi: number, t: number): Voice<T>[] {
    return this.voices.filter((v) => v.midi === midi && v.state !== 'stopping' && v.start <= t && v.end > t);
  }

  /** Voices that count against the polyphony limit at time t. */
  activeAt(t: number): number {
    let n = 0;
    for (const v of this.voices) if (v.state !== 'stopping' && v.end > t) n++;
    return n;
  }

  /** Voices to steal so that one more voice starting at t fits within the limit. */
  victimsFor(t: number): Voice<T>[] {
    const candidates = this.voices.filter((v) => v.state !== 'stopping' && v.end > t);
    const need = candidates.length + 1 - this.limit;
    if (need <= 0) return [];
    return candidates
      .map((v) => ({ v, p: stealPriority(v, t) }))
      .sort((a, b) => a.p - b.p || a.v.start - b.v.start || a.v.id - b.v.id)
      .slice(0, need)
      .map((x) => x.v);
  }

  markSustained(v: Voice<T>): void {
    if (v.state === 'held') v.state = 'sustained';
  }

  markReleased(v: Voice<T>, releaseAt: number, end: number): void {
    if (v.state === 'stopping') return;
    v.state = 'released';
    v.releaseAt = releaseAt;
    v.end = Math.min(v.end, end);
  }

  markStopping(v: Voice<T>, end: number): void {
    v.state = 'stopping';
    v.end = Math.min(v.end, end);
  }
}
