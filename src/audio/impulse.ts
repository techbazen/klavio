/**
 * Procedural small-room impulse response for the ConvolverNode: a few discrete early
 * reflections followed by a diffuse, exponentially decaying tail whose high frequencies die
 * out faster than the lows (air + wall absorption). Deterministic for a given seed.
 */
import { mulberry32 } from './dsp';

export interface ImpulseOptions {
  /** IR length in seconds. Default 0.9. */
  duration?: number;
  /** Time for the tail to decay by 60 dB. Default 0.5 s (small, furnished room). */
  rt60?: number;
  /** Gap before the first reflection. Default 4 ms. */
  preDelay?: number;
  /** Low-pass cutoff at the start of the tail. Default 8 kHz. */
  brightHz?: number;
  /** Low-pass cutoff the tail settles to. Default 1.6 kHz. */
  darkHz?: number;
  /** Number of early reflections per channel. Default 7. */
  reflections?: number;
  seed?: number;
}

const LN_1000 = Math.log(1000); // -60 dB

export function renderImpulseResponse(sampleRate: number, opts: ImpulseOptions = {}): [Float32Array, Float32Array] {
  if (!(sampleRate > 0)) throw new RangeError(`Invalid sample rate ${sampleRate}`);
  const duration = Math.max(0.05, opts.duration ?? 0.9);
  const rt60 = Math.max(0.05, opts.rt60 ?? 0.5);
  const preDelay = Math.max(0, opts.preDelay ?? 0.004);
  const brightHz = opts.brightHz ?? 8000;
  const darkHz = opts.darkHz ?? 1600;
  const reflections = Math.max(0, Math.floor(opts.reflections ?? 7));
  const seed = opts.seed ?? 0x5eed;

  const len = Math.max(1, Math.round(duration * sampleRate));
  const pre = Math.min(len - 1, Math.round(preDelay * sampleRate));
  const fadeOutN = Math.min(len, Math.round(0.04 * sampleRate));
  const channels: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];

  for (let ch = 0; ch < 2; ch++) {
    // Different seeds per channel decorrelate left/right -> natural stereo width.
    const rng = mulberry32(seed + ch * 7919);
    const data = channels[ch];
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sampleRate;
      const env = Math.exp((-LN_1000 * t) / rt60);
      const buildUp = Math.min(1, t / 0.012); // diffuse field takes a moment to build up
      const cutoff = darkHz + (brightHz - darkHz) * Math.exp(-t / (rt60 * 0.4));
      const a = Math.exp((-2 * Math.PI * cutoff) / sampleRate);
      lp = (1 - a) * (rng() * 2 - 1) + a * lp;
      data[i] = lp * env * buildUp;
    }
    for (let k = 0; k < reflections; k++) {
      const tSec = preDelay + 0.002 + rng() * 0.026;
      const idx = Math.min(len - 1, Math.round(tSec * sampleRate));
      const amp = (0.55 - (0.4 * k) / Math.max(1, reflections)) * (rng() < 0.5 ? -1 : 1);
      data[idx] += amp * Math.exp((-LN_1000 * (tSec - preDelay)) / rt60);
    }
    for (let i = 0; i < fadeOutN; i++) data[len - 1 - i] *= i / fadeOutN;
  }

  // Common peak normalisation (the ConvolverNode additionally normalises by energy).
  let peak = 0;
  for (const d of channels) for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  if (peak > 0) for (const d of channels) for (let i = 0; i < d.length; i++) d[i] *= 0.9 / peak;
  return channels;
}
