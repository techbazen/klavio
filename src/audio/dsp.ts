/**
 * Small pure DSP helpers used to render UI sounds, metronome clicks and the reverb impulse
 * response into plain Float32Arrays (no Web Audio needed, deterministic, unit-testable).
 */

/** Deterministic PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** RBJ audio-EQ-cookbook biquad coefficients (normalised by a0). */
export function biquad(
  type: 'lowpass' | 'highpass' | 'bandpass',
  freq: number,
  q: number,
  sampleRate: number,
): BiquadCoeffs {
  const f = Math.min(Math.max(freq, 1), sampleRate * 0.49);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(q, 1e-4));
  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'lowpass') {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
  } else {
    // constant 0 dB peak gain band-pass
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  const a0 = 1 + alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

/** Filter `data` in place (direct form I). Returns `data`. */
export function applyBiquad(data: Float32Array, c: BiquadCoeffs): Float32Array {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    data[i] = y;
  }
  return data;
}

export function peakAbs(data: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > p) p = a;
  }
  return p;
}

/** Scale all channels by one common factor so the loudest sample equals `target`. */
export function scaleToPeak(channels: readonly Float32Array[], target: number): void {
  let p = 0;
  for (const ch of channels) p = Math.max(p, peakAbs(ch));
  if (!(p > 0)) return;
  const k = target / p;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= k;
}

/** Linear fade-in / fade-out at the edges (avoids clicks from abrupt starts/ends). */
export function applyEdgeFades(data: Float32Array, sampleRate: number, fadeInSec: number, fadeOutSec: number): void {
  const nIn = Math.min(data.length, Math.round(fadeInSec * sampleRate));
  for (let i = 0; i < nIn; i++) data[i] *= i / nIn;
  const nOut = Math.min(data.length, Math.round(fadeOutSec * sampleRate));
  for (let i = 0; i < nOut; i++) data[data.length - 1 - i] *= i / nOut;
}

export interface ToneSpec {
  /** Start offset in seconds within the output buffer. */
  start: number;
  freq: number;
  amp: number;
  /** Linear attack (s). */
  attack: number;
  /** Exponential decay time constant (s) of the fundamental; overtones decay faster. */
  decay: number;
  /** Total length (s); a 6 ms fade at the end prevents clicks. */
  length: number;
  /** [frequency multiple, relative amplitude] pairs. Default: pure sine. */
  partials?: ReadonlyArray<readonly [number, number]>;
  /** Pitch glide over the tone's length, in cents (negative = falling). */
  glideCents?: number;
}

/** Additively mix a decaying (multi-partial) tone into `out`. */
export function addTone(out: Float32Array, sampleRate: number, s: ToneSpec): void {
  const i0 = Math.max(0, Math.round(s.start * sampleRate));
  const n = Math.min(out.length - i0, Math.round(s.length * sampleRate));
  if (n <= 0) return;
  const fadeN = Math.max(1, Math.round(0.006 * sampleRate));
  const nyquist = sampleRate / 2;
  for (const [mult, pAmp] of s.partials ?? [[1, 1] as const]) {
    const tau = s.decay / Math.sqrt(mult);
    let phase = 0;
    for (let k = 0; k < n; k++) {
      const t = k / sampleRate;
      const glide = s.glideCents ? Math.pow(2, (s.glideCents * (k / n)) / 1200) : 1;
      const f = s.freq * mult * glide;
      if (f >= nyquist) break;
      phase += (2 * Math.PI * f) / sampleRate;
      const att = t < s.attack ? t / s.attack : 1;
      const env = att * Math.exp(-Math.max(0, t - s.attack) / tau) * Math.min(1, (n - k) / fadeN);
      out[i0 + k] += s.amp * pAmp * env * Math.sin(phase);
    }
  }
}

/** White noise burst with an exponential decay, mixed into `out` (pre-filter it yourself). */
export function noiseBurst(n: number, sampleRate: number, decaySec: number, rng: () => number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rng() * 2 - 1) * Math.exp(-i / sampleRate / decaySec);
  return out;
}
