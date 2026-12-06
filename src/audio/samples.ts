/**
 * Piano sample bank layout (Salamander Grand Piano, one velocity layer, every minor third)
 * and the pure logic that maps a MIDI note onto the best available sample.
 */

export interface SampleSlot {
  /** File base name, e.g. "Ds3" (file is `${name}.mp3`). */
  readonly name: string;
  /** MIDI note number the sample was recorded at. */
  readonly midi: number;
}

const NOTE_OFFSETS: Readonly<Record<string, number>> = { C: 0, Ds: 3, Fs: 6, A: 9 };

/** "Ds3" -> 51, "A0" -> 21, "C8" -> 108. Returns null for names outside the sample scheme. */
export function sampleNameToMidi(name: string): number | null {
  const m = /^(C|Ds|Fs|A)(\d)$/.exec(name);
  if (!m) return null;
  return (parseInt(m[2], 10) + 1) * 12 + NOTE_OFFSETS[m[1]];
}

function buildSlots(): SampleSlot[] {
  const names = ['A0'];
  for (let o = 1; o <= 7; o++) names.push(`C${o}`, `Ds${o}`, `Fs${o}`, `A${o}`);
  names.push('C8');
  return names.map((name) => ({ name, midi: sampleNameToMidi(name) as number }));
}

/** All 30 sample slots, ascending by pitch (A0 .. C8, every 3 semitones). */
export const SAMPLE_SLOTS: readonly SampleSlot[] = Object.freeze(buildSlots());
export const SAMPLE_SLOT_MIDIS: readonly number[] = Object.freeze(SAMPLE_SLOTS.map((s) => s.midi));

/** The register most songs live in; loaded first so the app is playable quickly. C3..C6. */
export const MIDDLE_REGISTER = Object.freeze({ low: 48, high: 84 });

/**
 * Loading order: the middle register (C3..C6) first, nearest to `center` first; then the
 * remaining slots outward from the middle register (at equal distance the bass goes first,
 * because left-hand parts reach down far more often than melodies reach the top octave).
 */
export function sampleLoadOrder(
  slots: readonly SampleSlot[] = SAMPLE_SLOTS,
  center = 60,
): { priority: SampleSlot[]; rest: SampleSlot[] } {
  const { low, high } = MIDDLE_REGISTER;
  const inMiddle = (s: SampleSlot) => s.midi >= low && s.midi <= high;
  const priority = slots
    .filter(inMiddle)
    .sort((a, b) => Math.abs(a.midi - center) - Math.abs(b.midi - center) || a.midi - b.midi);
  const distOut = (s: SampleSlot) => (s.midi < low ? low - s.midi : s.midi - high);
  const rest = slots.filter((s) => !inMiddle(s)).sort((a, b) => distOut(a) - distOut(b) || a.midi - b.midi);
  return { priority, rest };
}

export function playbackRateFor(midi: number, sampleMidi: number): number {
  return Math.pow(2, (midi - sampleMidi) / 12);
}

export interface SampleChoice {
  sampleMidi: number;
  /** midi - sampleMidi: positive = sample is played faster (shifted up). */
  semitones: number;
  playbackRate: number;
}

export interface SelectSampleOptions {
  /** Max semitones a sample may be shifted UP (sample below target). Default 4. */
  maxUp?: number;
  /** Max semitones a sample may be shifted DOWN (sample above target). Default 6. */
  maxDown?: number;
  /**
   * Cost multiplier for up-shifts. Up-shifting shortens the sample and pushes its formants
   * up ("chipmunk"), so a sample at or slightly above the target is preferred. Default 1.6.
   */
  upPenalty?: number;
}

/**
 * Pick the best sample for `midi` from the pitches in `available` (any order).
 * Returns null when no sample lies within the allowed shift range (caller falls back
 * to a synthesized tone).
 */
export function selectSample(
  midi: number,
  available: readonly number[],
  opts: SelectSampleOptions = {},
): SampleChoice | null {
  const maxUp = opts.maxUp ?? 4;
  const maxDown = opts.maxDown ?? 6;
  const upPenalty = opts.upPenalty ?? 1.6;
  let best: number | null = null;
  let bestCost = Infinity;
  for (const s of available) {
    const d = midi - s;
    if (d > maxUp || -d > maxDown) continue;
    const cost = d > 0 ? d * upPenalty : -d;
    // Ties: prefer the sample above (smaller up-shift).
    if (cost < bestCost || (cost === bestCost && best !== null && s > best)) {
      bestCost = cost;
      best = s;
    }
  }
  if (best === null) return null;
  return { sampleMidi: best, semitones: midi - best, playbackRate: playbackRateFor(midi, best) };
}

export interface OnsetOptions {
  /** Only this many seconds from the start are scanned. Default 0.1. */
  scanSec?: number;
  /** Onset threshold relative to the peak found in the scan window. Default 0.02 (-34 dB). */
  relThreshold?: number;
  /** Keep this much silence before the detected onset (seconds). Default 0.0015. */
  preRollSec?: number;
}

/**
 * Seconds of leading near-silence in a decoded sample (recording gap + codec padding).
 * Starting playback at this offset removes ~5 ms of latency from every note.
 * Returns 0 when nothing above the threshold is found in the scan window.
 */
export function findOnset(channels: readonly Float32Array[], sampleRate: number, opts: OnsetOptions = {}): number {
  if (channels.length === 0 || !(sampleRate > 0)) return 0;
  const scan = Math.min(
    Math.floor((opts.scanSec ?? 0.1) * sampleRate),
    ...channels.map((c) => c.length),
  );
  if (scan <= 0) return 0;
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < scan; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }
  if (!(peak > 0)) return 0;
  const thr = Math.max(1e-5, peak * (opts.relThreshold ?? 0.02));
  let onset = scan;
  for (const ch of channels) {
    for (let i = 0; i < onset; i++) {
      if (Math.abs(ch[i]) >= thr) {
        onset = i;
        break;
      }
    }
  }
  const pre = Math.floor((opts.preRollSec ?? 0.0015) * sampleRate);
  return Math.max(0, onset - pre) / sampleRate;
}

// ------------------------------------------------------------------ source choice

/** Shift limits used when no sample is within the normal range (still loading / failed). */
export const RELAXED_SELECT: Readonly<SelectSampleOptions> = Object.freeze({ maxUp: 7, maxDown: 12, upPenalty: 1.6 });

export type VoiceSource =
  | { kind: 'sample'; choice: SampleChoice; /** true when only a relaxed (wider) shift fits. */ relaxed: boolean }
  | { kind: 'synth' };

/**
 * Decide how to sound `midi` given the sample pitches decoded so far:
 *   1. the best sample within the normal shift range;
 *   2. else a sample within the relaxed range (a far-shifted piano still sounds like the same
 *      instrument, much better than switching timbre while outer samples are loading);
 *   3. else the synthesized fallback voice.
 */
export function chooseVoiceSource(midi: number, available: readonly number[]): VoiceSource {
  const strict = selectSample(midi, available);
  if (strict) return { kind: 'sample', choice: strict, relaxed: false };
  const relaxed = selectSample(midi, available, RELAXED_SELECT);
  if (relaxed) return { kind: 'sample', choice: relaxed, relaxed: true };
  return { kind: 'synth' };
}

// ------------------------------------------------------------------ trimming

/**
 * Seconds of each decoded sample we keep in memory. The Salamander bass samples are ~25 s
 * long; decoded as stereo float32 at 48 kHz that is ~10 MB each (~140 MB for the full set),
 * too much for a tablet. Nobody holds a note that long while practising, and the tail is
 * faded out smoothly. Bass strings ring longest, so they keep the most.
 */
export function maxSampleSeconds(midi: number): number {
  const p = Math.min(1, Math.max(0, (midi - 45) / (84 - 45)));
  return 10 - 3 * p; // 10 s up to A2 .. 7 s from C6 up
}

export interface TrimPlan {
  /** First frame copied (the detected onset). */
  startFrame: number;
  /** Number of frames kept. */
  frameCount: number;
  /** Length of the fade-out at the end of the kept region (frames). */
  fadeFrames: number;
}

/** Shortest fade at the end of a kept sample (removes the click of a truncated tail). */
const MIN_TAIL_FADE_SEC = 0.02;

/**
 * Which part of a decoded sample to keep: from the onset (leading silence removed, saving
 * latency on every note) for at most `maxSec` seconds. A truncated sample gets a long fade
 * (last quarter, at least 0.5 s) so the cut is inaudible; an untruncated one a short fade.
 */
export function planSampleTrim(totalFrames: number, sampleRate: number, onsetSec: number, maxSec: number): TrimPlan {
  const total = Math.max(0, Math.floor(totalFrames));
  const startFrame = Math.min(Math.max(0, Math.round(onsetSec * sampleRate)), Math.max(0, total - 1));
  const available = Math.max(0, total - startFrame);
  const maxFrames = Math.max(1, Math.round(maxSec * sampleRate));
  const truncated = available > maxFrames;
  const frameCount = Math.max(truncated ? maxFrames : available, Math.min(1, total));
  const fadeSec = truncated ? Math.max(0.5, (frameCount / sampleRate) * 0.25) : MIN_TAIL_FADE_SEC;
  const fadeFrames = Math.min(frameCount, Math.round(fadeSec * sampleRate));
  return { startFrame, frameCount, fadeFrames };
}

/**
 * Copy the region described by `plan` from `src` into `dst` (length >= plan.frameCount),
 * applying a raised-cosine fade-out over the last `plan.fadeFrames` frames.
 */
export function copyTrimmed(src: Float32Array, dst: Float32Array, plan: TrimPlan): void {
  const n = Math.min(plan.frameCount, dst.length, Math.max(0, src.length - plan.startFrame));
  dst.set(src.subarray(plan.startFrame, plan.startFrame + n));
  const fade = Math.min(plan.fadeFrames, n);
  for (let i = 0; i < fade; i++) {
    // i = 0 is the very last frame (gain 0); i = fade - 1 is nearly unity.
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    dst[n - 1 - i] *= g;
  }
}
