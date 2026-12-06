/**
 * Synthetic test signals for the microphone pipeline (used by the unit tests; not used by the app).
 * Deterministic (seeded PRNG) so tests are reproducible.
 */
import { midiToFreq } from '../core/music';
import { inharmonicityFor, partialFrequency } from './pitchDetect';

/** Mulberry32 PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SynthNoteOptions {
  midi: number;
  sampleRate: number;
  /** Total buffer length (s). */
  lengthSec: number;
  /** Note start (s). Default 0. */
  startSec?: number;
  /** Peak amplitude of the fundamental region (linear). Default 0.2. */
  amplitude?: number;
  /** Duration until the key is released (fast damper decay afterwards). Default: whole buffer. */
  holdSec?: number;
  /** Inharmonicity; default from the piano model. */
  B?: number;
  /** Number of partials. Default 12 (limited by Nyquist). */
  partials?: number;
  /** Seed for partial phases / amplitude jitter / hammer noise. */
  seed?: number;
  /** Detuning in cents. */
  cents?: number;
  /** Hammer transient level relative to amplitude. Default 0.5. */
  hammer?: number;
}

/**
 * Piano-like tone: partial amplitudes ~ 1/k^1.1 with a hammer-position comb notch and random
 * +-3 dB jitter, two-stage decay (fast "prompt" + slow "aftersound", faster for higher partials
 * and higher notes), 2 ms attack, short filtered-noise hammer transient, damper release.
 */
export function synthPianoNote(o: SynthNoteOptions): Float32Array {
  const sr = o.sampleRate;
  const len = Math.round(o.lengthSec * sr);
  const out = new Float32Array(len);
  addPianoNote(out, o);
  return out;
}

export function addPianoNote(out: Float32Array, o: SynthNoteOptions): void {
  const sr = o.sampleRate;
  const rand = rng(o.seed ?? o.midi * 7919 + 13);
  const f0 = midiToFreq(o.midi) * Math.pow(2, (o.cents ?? 0) / 1200);
  const B = o.B ?? inharmonicityFor(o.midi);
  const amp = o.amplitude ?? 0.2;
  const start = Math.round((o.startSec ?? 0) * sr);
  const hold = o.holdSec !== undefined ? Math.round(o.holdSec * sr) : Infinity;
  const nPart = o.partials ?? 12;
  // Hammer strikes at ~1/8 of the string: partials near multiples of 8 are weak.
  const strike = 1 / 8;
  const register = Math.pow(2, (o.midi - 60) / 12);
  for (let k = 1; k <= nPart; k++) {
    const f = partialFrequency(f0, k, B);
    if (f > 0.45 * sr) break;
    const comb = Math.abs(Math.sin(Math.PI * k * strike)) + 0.08;
    const jitter = Math.pow(10, ((rand() * 2 - 1) * 3) / 20);
    const a = (amp * comb * jitter) / Math.pow(k, 1.1);
    const phase = rand() * 2 * Math.PI;
    // Decay rates (1/s): prompt + aftersound; higher partials and higher notes decay faster.
    const fast = (3 + 1.5 * k) * Math.sqrt(register);
    const slow = (0.4 + 0.15 * k) * Math.sqrt(register);
    const w = (2 * Math.PI * f) / sr;
    for (let i = start; i < out.length; i++) {
      const t = (i - start) / sr;
      let env = 0.6 * Math.exp(-fast * t) + 0.4 * Math.exp(-slow * t);
      const attack = Math.min(1, t / 0.002);
      env *= attack;
      const rel = i - start - hold;
      if (rel > 0) env *= Math.exp((-rel / sr) * 25);
      if (env < 1e-6 && t > 0.01) break;
      out[i] += a * env * Math.sin(w * (i - start) + phase);
    }
  }
  // Hammer transient: 4 ms of high-passed noise.
  const hammer = (o.hammer ?? 0.5) * amp;
  const hn = Math.round(0.004 * sr);
  let prev = 0;
  for (let i = 0; i < hn && start + i < out.length; i++) {
    const r = rand() * 2 - 1;
    const hp = r - prev;
    prev = r;
    out[start + i] += hammer * hp * Math.exp(-i / (0.0012 * sr));
  }
}

/** Add white noise at a given RMS level (dBFS). */
export function addNoise(buf: Float32Array, dbfs: number, seed = 1): Float32Array {
  const rand = rng(seed);
  const rms = Math.pow(10, dbfs / 20);
  // Uniform noise in [-a, a] has RMS a/sqrt(3).
  const a = rms * Math.sqrt(3);
  for (let i = 0; i < buf.length; i++) buf[i] += (rand() * 2 - 1) * a;
  return buf;
}

/** Second-order Butterworth high-pass (simulates a tablet microphone's weak bass response). */
export function highPass(buf: Float32Array, sr: number, fc: number): Float32Array {
  const w0 = (2 * Math.PI * fc) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const b0 = (1 + cos) / 2;
  const b1 = -(1 + cos);
  const b2 = b0;
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    buf[i] = y;
  }
  return buf;
}

/** Linear-interpolation resampling / pitch shift: output[i] = input[i * ratio]. */
export function resampleLinear(input: Float32Array, ratio: number, outLength?: number): Float32Array {
  const n = outLength ?? Math.floor((input.length - 1) / ratio);
  const out = new Float32Array(Math.max(0, n));
  for (let i = 0; i < out.length; i++) {
    const p = i * ratio;
    const j = Math.floor(p);
    if (j + 1 >= input.length) break;
    const f = p - j;
    out[i] = input[j] * (1 - f) + input[j + 1] * f;
  }
  return out;
}

/** Mix b into a starting at sample offset (in place on a copy of a sized to fit both). */
export function mixInto(a: Float32Array, b: Float32Array, offset = 0, gain = 1): Float32Array {
  const len = Math.max(a.length, offset + b.length);
  const out = new Float32Array(len);
  out.set(a);
  for (let i = 0; i < b.length; i++) out[offset + i] += b[i] * gain;
  return out;
}

export interface RunResult<E> {
  events: E[];
}

/** Feed a buffer through a push(samples, endTimeMs) consumer in blocks, as the worklet would. */
export function feed<E>(
  push: (block: Float32Array, endTimeMs: number) => E[],
  signal: Float32Array,
  sampleRate: number,
  block = 512,
  startTimeMs = 0,
): E[] {
  const events: E[] = [];
  for (let i = 0; i < signal.length; i += block) {
    const b = signal.subarray(i, Math.min(signal.length, i + block));
    const end = startTimeMs + ((i + b.length) * 1000) / sampleRate;
    events.push(...push(b, end));
  }
  return events;
}
