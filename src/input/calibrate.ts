/**
 * Latency calibration through the microphone: the app plays a series of metronome clicks and
 * finds their onsets in the microphone signal. The median delay between the moment a click is
 * scheduled to be heard and the timestamp the microphone pipeline gives its onset is the delay
 * the practice engine must subtract from microphone note timestamps (AppSettings.latencyMs).
 *
 * Everything is decoupled through small interfaces so it can be tested with fakes:
 *  - CalibrationAudio: anything that can play a click (the AudioEngine satisfies it);
 *  - OnsetStream: anything that reports broadband onsets with performance.now() timestamps;
 *    createMicOnsetStream() builds one from the microphone (MicVerifierImpl) with OnsetDetector.
 */
import type { SampleTap } from './mic';

// ------------------------------------------------------------------ onset detection

export interface Onset {
  /** performance.now() time of the onset (ms). */
  timeMs: number;
  /** Rise above the background in dB. */
  strengthDb: number;
}

export interface OnsetDetectorOptions {
  /** Rise above the background needed for an onset (dB). Default 15. */
  thresholdDb?: number;
  /** Absolute minimum level of the onset bin (dBFS, after pre-emphasis). Default -70. */
  minLevelDb?: number;
  /** Dead time after an onset (ms). Default 150. */
  refractoryMs?: number;
}

/**
 * Broadband onset detector for clicks and other percussive sounds. Pure: feed blocks with
 * push(samples, endTimeMs, sampleRate) and receive onsets.
 *
 * The signal is pre-emphasised (first difference: favours the click's 1-5 kHz content over room
 * rumble and piano bass), its energy is measured in ~1 ms bins and compared to a background
 * level that follows decreases quickly and increases slowly. The onset time is refined to the
 * first sample whose magnitude clearly exceeds the background.
 */
export class OnsetDetector {
  private readonly thresholdDb: number;
  private readonly minLevelDb: number;
  private readonly refractoryMs: number;
  private sampleRate = 0;
  private binSize = 48;
  private prev = 0;
  private binEnergy = 0;
  private binFill = 0;
  private bgDb = Number.NaN;
  private lastOnsetMs = -Infinity;
  /** Pre-emphasised samples of the current and the previous bin (for onset refinement). */
  private hist = new Float32Array(96);
  private histFill = 0;

  constructor(opts: OnsetDetectorOptions = {}) {
    this.thresholdDb = opts.thresholdDb ?? 15;
    this.minLevelDb = opts.minLevelDb ?? -70;
    this.refractoryMs = opts.refractoryMs ?? 150;
  }

  reset(): void {
    this.prev = 0;
    this.binEnergy = 0;
    this.binFill = 0;
    this.bgDb = Number.NaN;
    this.lastOnsetMs = -Infinity;
    this.histFill = 0;
  }

  push(samples: ArrayLike<number>, endTimeMs: number, sampleRate: number): Onset[] {
    const out: Onset[] = [];
    if (!(sampleRate > 0) || !Number.isFinite(endTimeMs)) return out;
    if (sampleRate !== this.sampleRate) {
      this.sampleRate = sampleRate;
      this.binSize = Math.max(8, Math.round(sampleRate / 1000));
      this.hist = new Float32Array(this.binSize * 2);
      this.reset();
    }
    const B = this.binSize;
    const msPerSample = 1000 / sampleRate;
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const raw = samples[i];
      const x = Number.isFinite(raw) ? raw : 0;
      const y = x - this.prev;
      this.prev = x;
      this.binEnergy += y * y;
      this.hist[B + this.binFill] = y;
      this.binFill++;
      if (this.binFill < B) continue;
      // Bin complete.
      const e = this.binEnergy / B;
      const db = 10 * Math.log10(e + 1e-20);
      const binEndMs = endTimeMs - (n - 1 - i) * msPerSample;
      if (Number.isNaN(this.bgDb)) this.bgDb = db;
      const rise = db - this.bgDb;
      if (rise >= this.thresholdDb && db >= this.minLevelDb && binEndMs - this.lastOnsetMs >= this.refractoryMs) {
        const timeMs = this.refine(binEndMs, msPerSample);
        this.lastOnsetMs = timeMs;
        out.push({ timeMs, strengthDb: rise });
      }
      // Background: falls quickly (tau ~10 ms), rises slowly (~3 dB/s at most).
      if (db < this.bgDb) this.bgDb += (db - this.bgDb) * 0.1;
      else this.bgDb += Math.min(db - this.bgDb, (3 * B) / sampleRate);
      // Shift the current bin into the "previous bin" half of the history.
      this.hist.copyWithin(0, B, 2 * B);
      this.histFill = Math.min(2, this.histFill + 1);
      this.binEnergy = 0;
      this.binFill = 0;
    }
    return out;
  }

  /** First sample of the last two bins whose magnitude exceeds the background by half the threshold. */
  private refine(binEndMs: number, msPerSample: number): number {
    const B = this.binSize;
    // After the copyWithin below has NOT yet run, hist[0..B) = previous bin, hist[B..2B) = current.
    const bgAmp = Math.sqrt(Math.pow(10, this.bgDb / 10));
    const thr = bgAmp * Math.pow(10, this.thresholdDb / 2 / 20);
    const start = this.histFill >= 1 ? 0 : B;
    for (let j = start; j < 2 * B; j++) {
      if (Math.abs(this.hist[j]) > thr) {
        // hist[2B-1] is the last sample of the bin, at binEndMs.
        return binEndMs - (2 * B - 1 - j) * msPerSample;
      }
    }
    return binEndMs - (B - 1) * msPerSample;
  }
}

// ------------------------------------------------------------------ onset streams

export interface OnsetStream {
  start(): Promise<void>;
  stop(): void;
  onOnset(cb: (onset: Onset) => void): () => void;
}

/** A capture source with a sample tap (MicVerifierImpl satisfies this). */
export interface TappableSource {
  start(): Promise<void>;
  stop(): void;
  tap(cb: SampleTap): () => void;
  readonly running: boolean;
}

/**
 * Onset stream on top of a microphone capture. If the source was not running before start(),
 * stop() stops it again; a source that was already running is left running.
 */
export function createMicOnsetStream(source: TappableSource, opts: OnsetDetectorOptions = {}): OnsetStream {
  const detector = new OnsetDetector(opts);
  const listeners = new Set<(o: Onset) => void>();
  let untap: (() => void) | null = null;
  let startedSource = false;

  const stream: OnsetStream = {
    async start() {
      if (untap) return;
      detector.reset();
      untap = source.tap((samples, endTimeMs, sampleRate) => {
        for (const o of detector.push(samples, endTimeMs, sampleRate)) {
          for (const l of [...listeners]) {
            try {
              l(o);
            } catch (err) {
              console.error('[calibrate] onset listener failed', err);
            }
          }
        }
      });
      if (!source.running) {
        startedSource = true;
        await source.start();
      }
      if (!source.running) {
        stream.stop();
        throw new CalibrationError('mic-unavailable', 'The microphone could not be started.');
      }
    },
    stop() {
      untap?.();
      untap = null;
      if (startedSource) source.stop();
      startedSource = false;
    },
    onOnset(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
  return stream;
}

// ------------------------------------------------------------------ measurement

/** What the calibration needs from the audio engine (the AudioEngine satisfies it). */
export interface CalibrationAudio {
  readonly ctx: { readonly currentTime: number };
  /** Click at an AudioContext time (it reaches the speaker `outputLatency` later). */
  click(accent: boolean, when?: number): void;
  /** Click heard at a performance-time instant (seconds); preferred when available. */
  clickPerf?(accent: boolean, perfSec: number): void;
  /** Output latency in seconds (AudioEngine.outputLatency); used with click(when). */
  readonly outputLatency?: number;
  resume?(): Promise<void>;
}

export type CalibrationErrorCode = 'no-signal' | 'mic-unavailable' | 'aborted';

export class CalibrationError extends Error {
  readonly code: CalibrationErrorCode;
  constructor(code: CalibrationErrorCode, message: string) {
    super(message);
    this.name = 'CalibrationError';
    this.code = code;
  }
}

export interface MeasureLatencyOptions {
  audio: CalibrationAudio;
  /** Creates the onset stream (e.g. () => createMicOnsetStream(mic)). */
  micAnalyzerFactory: () => OnsetStream;
  /** Number of clicks. Default 8. */
  clicks?: number;
  /** Mean interval between clicks (ms). Default 550; varied by +-15% to avoid echo locking. */
  intervalMs?: number;
  /** Delay before the first click (ms), lets the background estimate settle. Default 700. */
  leadInMs?: number;
  /** Listening time after the last click (ms). Default 600. */
  tailMs?: number;
  /** Largest plausible latency (ms). Default 450. */
  maxLatencyMs?: number;
  /** Earliest plausible latency (ms; negative when output latency is over-compensated). Default -40. */
  minLatencyMs?: number;
  /** Minimum number of clicks that must be heard. Default ceil(clicks / 2), at least 2. */
  minMatches?: number;
  /** Spread (MAD, ms) above which the result is flagged unreliable. Default 25. */
  maxSpreadMs?: number;
  /** Clock (ms, performance.now() base). */
  now?: () => number;
  /** Wait helper (tests inject a fake clock). */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Called after each click time has passed (index, total). */
  onClick?: (index: number, total: number) => void;
  /**
   * Longest wait for audio.resume() (ms). Chrome keeps resume() pending until a user gesture;
   * the measurement then goes on (and fails with 'no-signal' if no click can be played). Default 1500.
   */
  resumeTimeoutMs?: number;
}

export interface LatencyResult {
  /** Median delay (ms) after outlier removal: subtract from microphone timestamps. */
  latencyMs: number;
  /** Median absolute deviation of the kept measurements (ms). */
  spreadMs: number;
  /** All matched delays (ms), in click order. */
  deltas: number[];
  /** Clicks played / heard / kept after outlier removal. */
  clicks: number;
  matched: number;
  kept: number;
  /** Enough clicks heard and consistent timing. */
  reliable: boolean;
}

function medianOf(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Robust summary of measured delays: median, MAD, outliers (> max(40 ms, 3 MAD)) removed. */
export function summarizeLatency(deltas: readonly number[]): { latencyMs: number; spreadMs: number; kept: number } | null {
  const finite = deltas.filter((d) => Number.isFinite(d));
  if (!finite.length) return null;
  const med = medianOf(finite);
  const mad = medianOf(finite.map((d) => Math.abs(d - med)));
  const keep = finite.filter((d) => Math.abs(d - med) <= Math.max(40, 3 * mad));
  const med2 = medianOf(keep);
  const mad2 = medianOf(keep.map((d) => Math.abs(d - med2)));
  return { latencyMs: med2, spreadMs: mad2, kept: keep.length };
}

/**
 * Pair every click with the strongest onset in [click + minLatency, click + maxLatency]
 * (each onset used once). Returns delays (onset - click) for the clicks that were heard.
 */
export function matchClicks(clicksMs: readonly number[], onsets: readonly Onset[], minLatencyMs = -40, maxLatencyMs = 450): (number | null)[] {
  const used = new Set<Onset>();
  return clicksMs.map((c) => {
    let best: Onset | null = null;
    for (const o of onsets) {
      if (used.has(o)) continue;
      const d = o.timeMs - c;
      if (d < minLatencyMs || d > maxLatencyMs) continue;
      if (!best || o.strengthDb > best.strengthDb) best = o;
    }
    if (!best) return null;
    used.add(best);
    return best.timeMs - c;
  });
}

const defaultNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Settle with `p`, or reject with `abortError()` as soon as `signal` aborts. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined, abortError: () => Error): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Resolve when `p` settles or after `ms`, whichever comes first (never rejects). */
function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    p.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

/** Deterministic +-15% jitter pattern for click intervals. */
const JITTER = [0, 0.12, -0.09, 0.15, -0.14, 0.05, -0.04, 0.1, -0.12, 0.08, -0.06, 0.13];

/**
 * Play clicks and measure their delay through the microphone pipeline. Resolves with the
 * detailed result; rejects with CalibrationError ('no-signal' when too few clicks were heard,
 * 'mic-unavailable', 'aborted').
 */
export async function measureLatencyDetailed(o: MeasureLatencyOptions): Promise<LatencyResult> {
  const now = o.now ?? defaultNow;
  const rawSleep = o.sleep ?? defaultSleep;
  const total = Math.max(2, Math.min(32, Math.round(o.clicks ?? 8)));
  const interval = Math.max(200, o.intervalMs ?? 550);
  const leadIn = Math.max(100, o.leadInMs ?? 700);
  const tail = Math.max(100, o.tailMs ?? 600);
  const minLat = o.minLatencyMs ?? -40;
  const maxLat = o.maxLatencyMs ?? 450;
  const minMatches = Math.max(2, Math.min(total, o.minMatches ?? Math.ceil(total / 2)));
  const maxSpread = o.maxSpreadMs ?? 25;
  const aborted = () => o.signal?.aborted === true;
  const abortError = () => new CalibrationError('aborted', 'Calibration was cancelled.');
  if (aborted()) throw abortError();
  // Every wait ends as soon as the caller aborts (the user closes the dialog).
  const sleep = (ms: number) => abortable(rawSleep(ms), o.signal, abortError);

  const onsets: Onset[] = [];
  let stream: OnsetStream;
  try {
    stream = o.micAnalyzerFactory();
  } catch (e) {
    throw new CalibrationError('mic-unavailable', `The microphone could not be started: ${(e as Error)?.message ?? e}`);
  }
  const off = stream.onOnset((x) => onsets.push(x));
  try {
    try {
      await abortable(stream.start(), o.signal, abortError);
    } catch (e) {
      if (e instanceof CalibrationError) throw e;
      throw new CalibrationError('mic-unavailable', `The microphone could not be started: ${(e as Error)?.message ?? e}`);
    }
    if (o.audio.resume) {
      let resumed: Promise<void>;
      try {
        resumed = Promise.resolve(o.audio.resume());
      } catch (e) {
        resumed = Promise.reject(e);
      }
      await abortable(settleWithin(resumed, o.resumeTimeoutMs ?? 1500), o.signal, abortError);
    }
    if (aborted()) throw abortError();

    // Schedule all clicks up front (sample-accurate in the audio engine).
    const clicks: number[] = [];
    let t = now() + leadIn;
    for (let i = 0; i < total; i++) {
      clicks.push(t);
      t += interval * (1 + JITTER[i % JITTER.length]);
    }
    // Both paths make the click *heard* at time c: clickPerf compensates the output latency
    // itself; with click(when) the context time is moved earlier by the output latency.
    const outLatSec = Number.isFinite(o.audio.outputLatency) ? Math.max(0, Math.min(1, o.audio.outputLatency as number)) : 0;
    clicks.forEach((c, i) => {
      const accent = i === 0;
      if (typeof o.audio.clickPerf === 'function') o.audio.clickPerf(accent, c / 1000);
      else o.audio.click(accent, o.audio.ctx.currentTime + (c - now()) / 1000 - outLatSec);
    });

    for (let i = 0; i < total; i++) {
      const wait = clicks[i] - now();
      if (wait > 0) await sleep(wait);
      if (aborted()) throw abortError();
      try {
        o.onClick?.(i, total);
      } catch (err) {
        console.error('[calibrate] onClick failed', err);
      }
    }
    const end = clicks[total - 1] + Math.max(tail, maxLat + 50);
    while (now() < end) {
      await sleep(end - now());
      if (aborted()) throw abortError();
    }

    const deltas = matchClicks(clicks, onsets, minLat, maxLat).filter((d): d is number => d !== null);
    if (deltas.length < minMatches) {
      throw new CalibrationError(
        'no-signal',
        deltas.length === 0
          ? 'No clicks were heard. Turn the volume up and make sure the microphone is not blocked.'
          : `Only ${deltas.length} of ${total} clicks were heard. Turn the volume up or reduce background noise.`,
      );
    }
    const s = summarizeLatency(deltas)!;
    return {
      latencyMs: s.latencyMs,
      spreadMs: s.spreadMs,
      deltas,
      clicks: total,
      matched: deltas.length,
      kept: s.kept,
      reliable: s.kept >= minMatches && s.spreadMs <= maxSpread,
    };
  } finally {
    off();
    try {
      stream.stop();
    } catch (err) {
      console.error('[calibrate] stopping the onset stream failed', err);
    }
  }
}

/** Median click-to-microphone delay in ms (see measureLatencyDetailed). */
export async function measureLatency(o: MeasureLatencyOptions): Promise<number> {
  return (await measureLatencyDetailed(o)).latencyMs;
}
