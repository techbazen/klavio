/**
 * Synthesized sounds:
 *  - metronome click (woodblock-like) and UI sound effects, pre-rendered into Float32Arrays
 *    (rendered once per sample rate, then played as AudioBuffers: cheap and sample-accurate);
 *  - the parameters of the fallback piano voice used where no sample is (yet) available.
 * Everything here is pure and deterministic.
 */
import { addTone, applyBiquad, applyEdgeFades, biquad, mulberry32, noiseBurst, scaleToPeak } from './dsp';
import { clamp } from './curves';

export type SfxKind = 'success' | 'star' | 'fail' | 'tap';
export const SFX_KINDS: readonly SfxKind[] = ['success', 'star', 'fail', 'tap'];

/** Peak level of rendered clicks (accent / normal). */
export const CLICK_PEAK = { accent: 0.9, normal: 0.6 } as const;
/** Peak level of rendered UI sounds before the (quiet) sfx bus gain. */
export const SFX_PEAK: Readonly<Record<SfxKind, number>> = { success: 0.6, star: 0.55, fail: 0.5, tap: 0.4 };

/**
 * Woodblock-like metronome click: a fast-decaying sine "ping" with an inharmonic overtone
 * plus a very short band-passed noise transient. The accent is higher and louder.
 */
export function renderClick(sampleRate: number, accent: boolean): Float32Array {
  const n = Math.max(1, Math.round(0.07 * sampleRate));
  const f = accent ? 1850 : 1350;
  const out = new Float32Array(n);
  const noise = applyBiquad(noiseBurst(n, sampleRate, 0.0025, mulberry32(accent ? 11 : 7)), biquad('bandpass', f * 1.6, 1.2, sampleRate));
  const w1 = (2 * Math.PI * f) / sampleRate;
  const w2 = (2 * Math.PI * f * 2.76) / sampleRate; // woodblock-ish inharmonic mode
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const ping = Math.sin(w1 * i) * Math.exp(-t / 0.016) + 0.3 * Math.sin(w2 * i) * Math.exp(-t / 0.006);
    out[i] = 0.8 * ping + 1.2 * noise[i];
  }
  applyEdgeFades(out, sampleRate, 0.0005, 0.01);
  scaleToPeak([out], accent ? CLICK_PEAK.accent : CLICK_PEAK.normal);
  return out;
}

const BELL: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [2, 0.18],
  [3, 0.05],
];
const SOFT: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [2, 0.3],
  [3, 0.1],
];

/** Short, soft UI sounds. All are under one second and fade cleanly. */
export function renderSfx(kind: SfxKind, sampleRate: number): Float32Array {
  const sr = sampleRate;
  let out: Float32Array;
  switch (kind) {
    case 'success': {
      // C6 E6 G6 C7 quick rising arpeggio
      const freqs = [1046.5, 1318.51, 1567.98, 2093.0];
      out = new Float32Array(Math.round(0.85 * sr));
      freqs.forEach((freq, i) => {
        const last = i === freqs.length - 1;
        addTone(out, sr, {
          start: i * 0.065,
          freq,
          amp: last ? 0.34 : 0.28,
          attack: 0.004,
          decay: last ? 0.28 : 0.14,
          length: last ? 0.62 : 0.42,
          partials: BELL,
        });
      });
      break;
    }
    case 'star': {
      // bright E7 ping followed by a few tiny sparkles
      out = new Float32Array(Math.round(0.8 * sr));
      addTone(out, sr, { start: 0, freq: 2637.02, amp: 0.5, attack: 0.002, decay: 0.22, length: 0.75, partials: BELL });
      const sparkles: Array<[number, number, number]> = [
        [0.05, 3135.96, 0.3],
        [0.11, 3951.07, 0.24],
        [0.18, 3520.0, 0.18],
        [0.26, 4186.01, 0.13],
      ];
      for (const [start, freq, amp] of sparkles) {
        addTone(out, sr, { start, freq, amp, attack: 0.002, decay: 0.07, length: 0.28 });
      }
      break;
    }
    case 'fail': {
      // gentle falling major third D4 -> Bb3 with a soft attack and a slight droop
      out = new Float32Array(Math.round(0.62 * sr));
      addTone(out, sr, { start: 0, freq: 293.66, amp: 0.45, attack: 0.02, decay: 0.22, length: 0.22, partials: SOFT });
      addTone(out, sr, {
        start: 0.17,
        freq: 233.08,
        amp: 0.45,
        attack: 0.02,
        decay: 0.3,
        length: 0.42,
        partials: SOFT,
        glideCents: -35,
      });
      break;
    }
    case 'tap': {
      const n = Math.round(0.035 * sr);
      out = new Float32Array(n);
      addTone(out, sr, { start: 0, freq: 1600, amp: 0.6, attack: 0.0008, decay: 0.006, length: 0.035 });
      const click = applyBiquad(noiseBurst(n, sr, 0.0012, mulberry32(3)), biquad('highpass', 2500, 0.7, sr));
      for (let i = 0; i < n; i++) out[i] += 0.5 * click[i];
      break;
    }
    default: {
      const never: never = kind;
      throw new Error(`Unknown sfx kind ${String(never)}`);
    }
  }
  applyEdgeFades(out, sr, 0.0005, 0.008);
  scaleToPeak([out], SFX_PEAK[kind]);
  return out;
}

// ------------------------------------------------------------------ fallback piano voice

/**
 * Harmonic amplitudes for the fallback piano wavetable (PeriodicWave): a ~1/n^1.3 spectrum
 * with the comb-filter dip produced by a hammer striking at ~1/8 of the string length.
 * Index 0 (DC) is 0. Sine phase (imag) for every harmonic.
 */
export function pianoWaveHarmonics(count = 24): { real: Float32Array; imag: Float32Array } {
  const n = Math.max(2, Math.floor(count) + 1);
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let k = 1; k < n; k++) {
    const hammerComb = 0.3 + 0.7 * Math.abs(Math.sin((Math.PI * k) / 8));
    imag[k] = hammerComb / Math.pow(k, 1.3);
  }
  return { real, imag };
}

export interface SynthVoiceShape {
  /** Duration of the fast "prompt sound" decay right after the attack. */
  fastDecaySec: number;
  /** Level (relative to peak) at the end of the fast decay. */
  sustainLevel: number;
  /** Time from note start until the natural decay reaches silence. */
  lengthSec: number;
  /** Detune (cents) of the second oscillator: string-unison beating that makes it "piano". */
  detuneCents: number;
  /** The low-pass cutoff falls to this fraction of its start value... */
  brightnessEnd: number;
  /** ...over this many seconds (tone gets darker as it rings, like a real string). */
  brightDecaySec: number;
  /** Gain trim matching the loudness of the sampled piano. */
  level: number;
}

/** Pitch-dependent envelope of the fallback piano voice (bass rings long, treble short). */
export function synthVoiceShape(midi: number): SynthVoiceShape {
  const p = clamp((midi - 21) / 87, 0, 1); // 0 = A0 .. 1 = C8
  const logLerp = (a: number, b: number) => a * Math.pow(b / a, p);
  return {
    fastDecaySec: logLerp(0.5, 0.12),
    sustainLevel: 0.35,
    lengthSec: logLerp(9, 1.6),
    detuneCents: logLerp(1.6, 0.8),
    brightnessEnd: 0.35,
    brightDecaySec: logLerp(2.5, 0.5),
    level: 0.16,
  };
}
