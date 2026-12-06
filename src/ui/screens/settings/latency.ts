/**
 * Latency calibration maths. Two methods:
 *  - "listen" (microphone): the app plays clicks and finds their onsets in the microphone signal;
 *    the delay between the scheduled click and the detected onset is the round trip the
 *    practice engine must compensate for microphone input.
 *  - "tap" (MIDI / touch): the user plays along with the clicks; the median offset of their
 *    key presses is the delay they experience (audio output + input + habit).
 * Both report a value for AppSettings.latencyMs (subtracted from input timestamps).
 */

export const LATENCY_MIN = -60;
export const LATENCY_MAX = 200;

export interface CalibrationResult {
  /** Suggested latency compensation in ms (rounded, clamped). */
  ms: number;
  /** Median absolute deviation of the measurements in ms (lower = more consistent). */
  spreadMs: number;
  count: number;
  reliable: boolean;
}

export function clampLatency(ms: number): number {
  return Math.max(LATENCY_MIN, Math.min(LATENCY_MAX, Math.round(ms / 5) * 5));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Robust summary of measured offsets; null when there are too few. */
export function summarize(deltas: number[], minCount: number, maxSpreadMs: number): CalibrationResult | null {
  const finite = deltas.filter((d) => Number.isFinite(d));
  if (finite.length < Math.max(2, Math.ceil(minCount / 2))) return null;
  const med = median(finite);
  const spread = median(finite.map((d) => Math.abs(d - med)));
  // Drop outliers (> 3 MAD, at least 40 ms) and summarise again.
  const keep = finite.filter((d) => Math.abs(d - med) <= Math.max(40, 3 * spread));
  const med2 = median(keep);
  const spread2 = median(keep.map((d) => Math.abs(d - med2)));
  return {
    ms: clampLatency(med2),
    spreadMs: Math.round(spread2),
    count: keep.length,
    reliable: keep.length >= minCount && spread2 <= maxSpreadMs,
  };
}

/** Pair taps with the nearest click (each click at most once); offsets are tap - click in ms. */
export function matchTaps(tapsMs: number[], clicksMs: number[], maxDevMs = 320): { index: number; delta: number }[] {
  const used = new Set<number>();
  const out: { index: number; delta: number }[] = [];
  for (const t of tapsMs) {
    let best = -1;
    let bestD = Infinity;
    clicksMs.forEach((c, i) => {
      const d = Math.abs(t - c);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0 && bestD <= maxDevMs && !used.has(best)) {
      used.add(best);
      out.push({ index: best, delta: t - clicksMs[best] });
    }
  }
  return out;
}

/**
 * High-resolution energy envelope of the microphone signal on the performance.now() clock,
 * used to find click onsets.
 */
export class OnsetCollector {
  private times: number[] = [];
  private energy: number[] = [];
  private readonly bin: number;

  constructor(binSamples = 64) {
    this.bin = binSamples;
  }

  push(samples: Float32Array, endTimeMs: number, sampleRate: number): void {
    const n = samples.length;
    const msPerSample = 1000 / sampleRate;
    for (let start = 0; start < n; start += this.bin) {
      const end = Math.min(n, start + this.bin);
      let sum = 0;
      for (let i = start; i < end; i++) sum += samples[i] * samples[i];
      this.energy.push(sum / Math.max(1, end - start));
      // time of the first sample in this bin
      this.times.push(endTimeMs - (n - start) * msPerSample);
    }
    // keep ~20 s
    if (this.times.length > 20000) {
      this.times.splice(0, 5000);
      this.energy.splice(0, 5000);
    }
  }

  /** Onset time (ms) of a sound expected around `expectedMs`, or null when nothing clear was heard. */
  findOnset(expectedMs: number, beforeMs = 60, afterMs = 450): number | null {
    const floorVals: number[] = [];
    let i0 = -1;
    for (let i = 0; i < this.times.length; i++) {
      const t = this.times[i];
      if (t >= expectedMs - 380 && t < expectedMs - beforeMs - 20) floorVals.push(this.energy[i]);
      if (i0 < 0 && t >= expectedMs - beforeMs) i0 = i;
    }
    if (i0 < 0 || floorVals.length < 4) return null;
    const floor = median(floorVals);
    const threshold = Math.max(floor * 16, 2e-6);
    let peak = 0;
    for (let i = i0; i < this.times.length && this.times[i] <= expectedMs + afterMs; i++) peak = Math.max(peak, this.energy[i]);
    if (peak < threshold) return null;
    // onset: first bin above 20% of the local peak (and above the noise threshold)
    const level = Math.max(threshold, peak * 0.2);
    for (let i = i0; i < this.times.length && this.times[i] <= expectedMs + afterMs; i++) {
      if (this.energy[i] >= level) return this.times[i];
    }
    return null;
  }
}
