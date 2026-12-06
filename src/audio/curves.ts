/**
 * Pure tuning curves for the piano voice: loudness, brightness, envelope timings.
 * Kept free of any Web Audio dependency so they can be unit-tested in node.
 */
import { midiToFreq } from '../core/music';

/** Linear attack time of every piano voice (seconds). */
export const ATTACK_SEC = 0.003;
/** Fade applied to a voice when the same key is struck again while it still sounds. */
export const RESTRIKE_FADE_SEC = 0.04;
/** Fade applied to a voice that is stolen because the polyphony limit was reached. */
export const STEAL_FADE_SEC = 0.03;
/** Fade used by allNotesOff (panic / stop / seek). */
export const PANIC_FADE_SEC = 0.05;
/** Maximum number of simultaneously sounding piano voices. */
export const MAX_POLYPHONY = 64;
/**
 * On a real grand the dampers stop around E6/F6: strings above have no damper and keep
 * ringing after the key is released. MIDI 88 = E6 (first undamped key in this model).
 */
export const FIRST_UNDAMPED_MIDI = 88;
/** Target of the exponential release ramp (exponential ramps cannot reach 0). ~ -80 dB. */
export const RELEASE_FLOOR = 0.0001;

/** Release times (seconds) for damped strings: bass end .. treble end. */
const RELEASE_BASS_SEC = 0.6;
const RELEASE_TREBLE_SEC = 0.18;
const RELEASE_BASS_MIDI = 33; // A1 and below get the full bass release
const RELEASE_TREBLE_MIDI = FIRST_UNDAMPED_MIDI - 1; // D#6, the highest damped key
/** Undamped strings: the key-up only removes the (tiny) damping of the key mechanism. */
const RELEASE_UNDAMPED_SEC = 1.0;

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Clamp to 0..1; NaN maps to 0. */
export function clamp01(x: number): number {
  return Number.isNaN(x) ? 0 : clamp(x, 0, 1);
}

/**
 * Velocity (0..1) to linear voice gain. A gentle power curve keeps soft notes audible
 * (floor 0.12) while leaving headroom for fortissimo.
 */
export function velocityToGain(velocity: number): number {
  const v = clamp01(velocity);
  return 0.12 + 0.88 * Math.pow(v, 1.7);
}

/**
 * Low-pass cutoff (Hz) that models how a harder hammer blow produces a brighter tone.
 * Rises with velocity and (one octave per two octaves) with pitch. Never cuts below the
 * 4th harmonic of the note so the pitch always stays clear.
 */
export function brightnessCutoff(midi: number, velocity: number, nyquist = 24000): number {
  const v = clamp01(velocity);
  const atMiddleC = 900 + 11000 * Math.pow(v, 1.4);
  const pitchFactor = Math.pow(2, (midi - 60) / 24);
  const f0 = midiToFreq(midi);
  const hi = Math.min(18000, nyquist * 0.95);
  return clamp(atMiddleC * pitchFactor, Math.min(f0 * 4, hi), hi);
}

/** True when a real piano has a damper for this key. */
export function hasDamper(midi: number): boolean {
  return midi < FIRST_UNDAMPED_MIDI;
}

/**
 * Release time (seconds of the exponential fade to RELEASE_FLOOR) after the key is let go:
 * ~0.6 s in the bass down to ~0.18 s just below E6; the undamped top strings ring ~1 s.
 */
export function releaseTime(midi: number): number {
  if (!hasDamper(midi)) return RELEASE_UNDAMPED_SEC;
  const p = clamp((midi - RELEASE_BASS_MIDI) / (RELEASE_TREBLE_MIDI - RELEASE_BASS_MIDI), 0, 1);
  return RELEASE_BASS_SEC + (RELEASE_TREBLE_SEC - RELEASE_BASS_SEC) * p;
}

/**
 * User volume slider (0..1) to linear gain. A square law tracks perceived loudness far
 * better than a linear mapping (half-way on the slider sounds roughly half as loud).
 */
export function volumeToGain(volume: number): number {
  const v = clamp01(volume);
  return v * v;
}
