/**
 * Polyphonic piano note verification from microphone audio. Pure TypeScript, no DOM: feed PCM
 * with push() and receive note on/off events.
 *
 * Design (tuned for "is the note the app expects being played right now?"):
 *
 * 1. Spectral measurement. For every piano key (A0..C8) the amplitudes of its partials
 *    f_k = k * f0 * sqrt((1 + B k^2) / (1 + B)) (stiff-string inharmonicity B) are measured with
 *    the Goertzel algorithm on a Hann-windowed frame whose length adapts to the pitch (~14 periods,
 *    clamped to 1024..8192 input samples): bass notes get the frequency resolution they need,
 *    treble notes react fast. To keep this cheap on a tablet, low notes are analysed on
 *    decimated copies of the signal (half-band FIR cascade, /2 /4 /8 /16).
 *    Salience S(n) = sum_{h=1..6} w_h * a_h(n).
 *
 * 2. Noise floor. Per note: max(slow-rising background tracker, 20th percentile of the
 *    window-normalised saliences of all keys, absolute floor).
 *
 * 3. Explain-away note selection (iterative estimation + spectral smoothness):
 *    candidates are added greedily (largest residual salience first) and every selected note
 *    "explains" the energy its partials put on other notes' partial frequencies (Hann window
 *    leakage included, so semitone neighbours are handled too). A note's partial amplitude is
 *    capped by its neighbouring partials (spectral smoothness) so energy that belongs to a
 *    second note sharing that partial (e.g. an octave) is not stolen. A backward pruning pass then
 *    removes notes that turn out to be explainable by the other selected notes (fixes order
 *    effects, e.g. a bass note with a weak fundamental picked after its own octave phantom).
 *    This rejects octave errors in both directions (C3 played while C4 is expected, C4 played
 *    while C3 is expected) and phantom notes at n+12 / n+19 / n+24.
 *
 * 4. Decision thresholds: expected notes (we know what to look for) need much less evidence than
 *    unexpected ("wrong") notes, which need high SNR, multiple strong partials, fundamental-region
 *    evidence and dominance over their neighbours. Every report also needs a harmonic spectrum
 *    (deep valleys between the partials; stricter for unexpected bass notes), which rejects key
 *    thumps, knocks and room resonances. An expected note whose partials coincide with those of a
 *    freshly struck lower note (n-12/-19/-24) needs energy beyond that note's smoothed spectrum;
 *    if the lower note was not expected, the unexpected-note rules apply (wrong octave).
 *
 * 5. Temporal tracking per note: 'on' needs a salience jump (onset) and two consecutive report
 *    frames, so ringing notes are not reported again when the expectation changes. Onsets of
 *    notes that might be harmonics of lower notes whose (longer) windows are still filling wait
 *    up to MAX_PENDING_MS for those to settle. A re-strike of a ringing note needs a renewed jump
 *    with a broadband attack (or a very large jump) and must keep its level and its low partials
 *    above the pre-attack level once the analysis window lies after the attack. 'off' when the
 *    note decays 12 dB below its peak or below the floor. Onset times are refined with a
 *    high-resolution broadband attack envelope. Fresh treble onsets (short windows) must also
 *    last: pitched bursts that die away within ~100 ms (metronome clicks, UI taps, knocks) are
 *    dropped (see shortSoundVerdict).
 *
 * 6. Guards: notes the app itself plays (auto-play) are not reported unless a clearly stronger new
 *    onset appears; an ignore window suppresses everything (count-in clicks, UI sounds).
 */
import { midiToFreq } from '../core/music';
import { HalfbandDecimator, RingBuffer, fromDb, goertzelPower, hannResponse, hannWindow, percentile, toDb } from './signal';

export const PIANO_LOW = 21;
export const PIANO_HIGH = 108;
const NOTE_COUNT = PIANO_HIGH - PIANO_LOW + 1;
/** Maximum partials modelled per note (more than the 6 used for salience, for explaining others). */
const KMAX = 12;
/** Partials used for salience / evidence (deep bass notes use more, see NoteModel.ks). */
const KSAL = 6;
/** Salience weights for partials 1..12 (1..6 normally; 7..12 only for the deep bass). */
const SAL_WEIGHTS = [1, 1, 0.9, 0.8, 0.7, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6];
/**
 * Deep bass notes have weak, unresolvable low partials (a semitone at 33 Hz is a third of a DFT
 * bin even with the longest window), so their salience extends up to this frequency.
 */
const DEEP_BASS_SALIENCE_HZ = 300;
/** Percentile of normalised saliences used as the global noise estimate. */
const FLOOR_PERCENTILE = 0.2;
/** Weights for ordering candidates in the forward pass (~1/h^0.7, favours low partials). */
const ORDER_WEIGHTS = Array.from({ length: 12 }, (_, k) => Math.pow(k + 1, -0.7));
/** Leakage partners are computed as if the explaining partial may be detuned by this much. */
const PARTNER_DETUNE_CENTS = 20;
/** Higher notes explain a lower note's shared partials with this tolerance (window mismatch). */
const HIGHER_EXPLAIN_GAIN = 1.25;
/**
 * Spectral smoothness cap: a partial may exceed its neighbours by this factor (+1.6 dB) before
 * the excess is left for other notes. Absorbs the slowly changing spectral shape of a decaying
 * note (partials decay at different rates) so its octave does not "creep" into existence.
 */
const SMOOTH_TOLERANCE = 1.2;
/** Decimation factors available for analysis bands. */
const BAND_FACTORS = [1, 2, 4, 8, 16];
/** Highest partial frequency modelled for low notes (keeps them in a decimated band). */
const MODEL_MAX_HZ = 2400;
/** Usable fraction of a band's sample rate (half-band transition starts at 0.4 * rate). */
const BAND_USABLE = 0.4;
/** History length (frames) kept per note for onset detection. */
const HIST = 12;
const MAX_CANDIDATES = 32;
/** Broadband attack envelope resolution (samples per envelope bin at the input rate). */
const ENV_BIN = 64;

export interface PitchDetectorOptions {
  sampleRate: number;
  /** Lowest/highest note that may be reported (analysis always covers the whole piano). */
  minMidi?: number;
  maxMidi?: number;
  /** Reference pitch (Hz). Default 440. */
  a4?: number;
  /** 0 (strict) .. 1 (sensitive). Default 0.5. */
  sensitivity?: number;
  /** Analysis hop in ms. Default 23. */
  hopMs?: number;
  /** Window length in periods of the fundamental. Default 14. */
  periods?: number;
  /** Window length clamp in input samples. Defaults 1024 / 8192. */
  minWindow?: number;
  maxWindow?: number;
  /** Inharmonicity coefficient around middle C. Default 0.0004. */
  inharmonicity?: number;
  /** Max simultaneous notes considered. Default 10. */
  maxPolyphony?: number;
}

export interface DetectorEvent {
  type: 'on' | 'off';
  midi: number;
  /** 0..1, estimated from the level at the onset. */
  velocity: number;
  /** Estimated onset (or decay) time, ms on the clock passed to push(). */
  timeMs: number;
  /** Whether the note was expected when it was detected. */
  expected: boolean;
  /** Evidence: residual salience above the noise floor in dB. */
  snrDb: number;
}

/** Per-note analysis snapshot of the most recent frame (diagnostics, tests, UI meters). */
export interface FrameNoteInfo {
  midi: number;
  salienceDb: number;
  residualDb: number;
  floorDb: number;
  verdict: 'report' | 'background';
}

interface NoteModel {
  midi: number;
  f0: number;
  band: number;
  /** Window length in band samples. */
  len: number;
  /** Window length in input samples. */
  lenIn: number;
  K: number;
  /** Partials used for salience (6, more for the deep bass). */
  ks: number;
  /** Sum of the salience weights of the first ks partials. */
  wsum: number;
  freqs: Float64Array;
  omegas: Float64Array;
  /** Frequency resolution of the window (Hz per DFT bin). */
  binHz: number;
  win: Float64Array;
  /** Inter-harmonic probe frequencies (radians/sample at band rate) for the harmonicity test. */
  probeOmegas: Float64Array;
  /** Converts Goertzel magnitude to sinusoid amplitude. */
  norm: number;
  /** Relative white-noise salience for this window (for the median floor). */
  nu: number;
  /** Group delay of the band in input samples. */
  delayIn: number;
}

/** One sound the app itself plays on a key: attack at `from`, sounding until `until` (ms). */
interface Guard {
  from: number;
  until: number;
}

/** Inharmonicity model: wound bass strings ~2e-4, rising steeply in the treble. */
export function inharmonicityFor(midi: number, bRef = 0.0004): number {
  if (midi <= 60) return bRef * Math.pow(2, (midi - 60) / 24);
  return bRef * Math.pow(2, ((midi - 60) * 1.1) / 12);
}

/** Frequency of partial k (1-based) of a stiff string whose fundamental sounds at f0. */
export function partialFrequency(f0: number, k: number, B: number): number {
  return k * f0 * Math.sqrt((1 + B * k * k) / (1 + B));
}

export class PitchDetector {
  readonly sampleRate: number;
  readonly hopSize: number;
  private readonly minMidi: number;
  private readonly maxMidi: number;
  private readonly maxPolyphony: number;
  private sensitivity: number;
  private readonly models: NoteModel[] = [];
  private readonly bandUsed: boolean[] = [];
  private readonly rings: RingBuffer[] = [];
  private readonly decimators: (HalfbandDecimator | null)[] = [];
  private readonly bandScratch: Float64Array[] = [];
  private readonly seg: Float64Array;

  // Partner table: partial (n,k) -> list of (m*KMAX+j, attenuation) for other notes m.
  private readonly partnerStart: Int32Array;
  private readonly partnerTarget: Int32Array;
  private readonly partnerAtt: Float32Array;

  // Per-frame data.
  private readonly amp = new Float64Array(NOTE_COUNT * KMAX);
  private readonly smooth = new Float64Array(NOTE_COUNT * KMAX);
  private readonly sal = new Float64Array(NOTE_COUNT);
  private readonly floor = new Float64Array(NOTE_COUNT);
  private readonly bgDb = new Float64Array(NOTE_COUNT);
  private readonly residualSal = new Float64Array(NOTE_COUNT);
  private readonly tmpN = new Float64Array(NOTE_COUNT);
  private readonly medScratch = new Float64Array(NOTE_COUNT);
  private bgInitialised = false;

  // Candidate bookkeeping.
  private readonly cand = new Int32Array(MAX_CANDIDATES);
  private readonly candIndexOf = new Int32Array(NOTE_COUNT);
  private readonly contrib = new Float64Array(MAX_CANDIDATES * MAX_CANDIDATES * KMAX);
  private readonly explAll = new Float64Array(KMAX);
  private readonly explLow = new Float64Array(KMAX);
  private readonly explHigh = new Float64Array(KMAX);
  private readonly resLowScratch = new Float64Array(KMAX);
  private candCount = 0;
  private readonly harmFrame = new Float64Array(NOTE_COUNT).fill(-1);
  private readonly harmDb = new Float64Array(NOTE_COUNT);
  private readonly seqContrib = new Float64Array(MAX_CANDIDATES * MAX_CANDIDATES * KMAX);
  private readonly bannedScratch = new Uint8Array(MAX_CANDIDATES);
  private readonly resAllScratch = new Float64Array(KMAX);
  private readonly candState = new Int8Array(MAX_CANDIDATES);
  private readonly verdict = new Int8Array(NOTE_COUNT); // 0 none, 1 background, 2 report

  // Temporal state.
  private readonly hist = new Float64Array(NOTE_COUNT * HIST);
  private histPos = 0;
  private framesAnalysed = 0;
  private readonly active = new Uint8Array(NOTE_COUNT); // 0 idle, 1 reported, 2 suppressed
  private readonly peakDb = new Float64Array(NOTE_COUNT);
  private readonly lastOnsetMs = new Float64Array(NOTE_COUNT).fill(-1e12);
  /** Frame time at which the last onset was emitted (refractory reference). */
  private readonly lastEmitMs = new Float64Array(NOTE_COUNT).fill(-1e12);
  private readonly salHist = new Float64Array(NOTE_COUNT * HIST);
  /** Level of partials 1 + 2 per note and frame (dB). */
  private readonly lowHist = new Float64Array(NOTE_COUNT * HIST);
  private readonly prevAmp = new Float64Array(NOTE_COUNT * KMAX);
  private readonly pendingOnsetMs = new Float64Array(NOTE_COUNT).fill(-1e15);
  private readonly pendingJump = new Float64Array(NOTE_COUNT);
  private readonly pendingMiss = new Uint8Array(NOTE_COUNT);
  private readonly pendingRestrike = new Uint8Array(NOTE_COUNT);
  private readonly pendingBaseDb = new Float64Array(NOTE_COUNT);
  private readonly pendingLowBaseDb = new Float64Array(NOTE_COUNT);
  /** Whether the short-sound check of the pending onset has been done. */
  private readonly pendingShortChecked = new Uint8Array(NOTE_COUNT);
  /** Onset time of the last sound rejected as too short to be a piano note (click, tap). */
  private readonly shortRejectMs = new Float64Array(NOTE_COUNT).fill(-1e12);
  /** shareLow required by the last freshLowerShadow() call that returned SHADOW_EXPECTED. */
  private shadowNeed = 0;
  /** Consecutive frames with a 'report' verdict. */
  private readonly reportStreak = new Uint8Array(NOTE_COUNT);
  /** History (dB) of each note's partial sums excluding multiples of 2, 3, 4 (EXPLAINER_RATIOS). */
  private readonly uniqHist = new Float64Array(NOTE_COUNT * 3 * HIST);
  private readonly lowFrames = new Uint8Array(NOTE_COUNT);
  private readonly onsetExpected = new Uint8Array(NOTE_COUNT);

  // Broadband attack envelope (pre-emphasised energy per ENV_BIN samples).
  private readonly env: RingBuffer;
  private envAcc = 0;
  private envCount = 0;
  private prevSample = 0;
  private readonly envScratch: Float64Array;

  private expected = new Set<number>();
  /** Per key: the app's own strikes (one window per attack, oldest first). */
  private guards = new Map<number, Guard[]>();
  private ignoreUntilMs = -Infinity;

  private samplesTotal = 0;
  private samplesSinceHop = 0;
  private anchorSample = 0;
  private anchorTimeMs = 0;
  private hopEnergy = 0;
  private hopCount = 0;
  private _levelDb = -120;
  private lastFrameInfo: FrameNoteInfo[] = [];

  constructor(options: PitchDetectorOptions) {
    const sr = options.sampleRate;
    if (!Number.isFinite(sr) || sr < 8000 || sr > 384000) throw new RangeError('PitchDetector: invalid sample rate');
    this.sampleRate = sr;
    this.minMidi = Math.max(PIANO_LOW, Math.round(options.minMidi ?? PIANO_LOW));
    this.maxMidi = Math.min(PIANO_HIGH, Math.round(options.maxMidi ?? PIANO_HIGH));
    this.maxPolyphony = Math.max(1, Math.min(MAX_CANDIDATES, Math.round(options.maxPolyphony ?? 10)));
    this.sensitivity = clamp01(options.sensitivity ?? 0.5);
    this.hopSize = Math.max(128, Math.round((sr * (options.hopMs ?? 23)) / 1000));
    const a4 = options.a4 ?? 440;
    const periods = options.periods ?? 14;
    const minWin = Math.max(256, Math.round(options.minWindow ?? 1024));
    const maxWin = Math.max(minWin, Math.round(options.maxWindow ?? 8192));
    const bRef = options.inharmonicity ?? 0.0004;

    // ---- note models
    let maxLenIn = minWin;
    for (let midi = PIANO_LOW; midi <= PIANO_HIGH; midi++) {
      const f0 = midiToFreq(midi, a4);
      const B = inharmonicityFor(midi, bRef);
      const nyq = 0.45 * sr;
      let K = Math.max(KSAL, Math.min(KMAX, Math.floor(MODEL_MAX_HZ / f0)));
      while (K > 1 && partialFrequency(f0, K, B) > nyq) K--;
      const fTop = partialFrequency(f0, K, B);
      const lenIn = Math.round(Math.min(maxWin, Math.max(minWin, (periods * sr) / f0)));
      maxLenIn = Math.max(maxLenIn, lenIn);
      let band = 0;
      for (let b = BAND_FACTORS.length - 1; b >= 0; b--) {
        const rate = sr / BAND_FACTORS[b];
        if (fTop <= BAND_USABLE * rate && lenIn / BAND_FACTORS[b] >= 128) {
          band = b;
          break;
        }
      }
      const D = BAND_FACTORS[band];
      const len = Math.max(64, Math.round(lenIn / D));
      const rate = sr / D;
      const freqs = new Float64Array(K);
      const omegas = new Float64Array(K);
      for (let k = 0; k < K; k++) {
        freqs[k] = partialFrequency(f0, k + 1, B);
        omegas[k] = (2 * Math.PI * freqs[k]) / rate;
      }
      const nProbe = Math.min(4, K - 1);
      const probeOmegas = new Float64Array(nProbe);
      for (let k = 0; k < nProbe; k++) probeOmegas[k] = (Math.PI * (freqs[k] + freqs[k + 1])) / rate;
      const win = hannWindow(len);
      let sumW = 0;
      for (let i = 0; i < len; i++) sumW += win[i];
      // Group delay: each half-band stage s (input rate sr/2^(s-1)) delays by `half` of its samples.
      let delayIn = 0;
      for (let s = 1; s <= band; s++) delayIn += 19 * Math.pow(2, s - 1);
      const ks = Math.min(K, Math.max(KSAL, Math.round(DEEP_BASS_SALIENCE_HZ / f0)));
      let wsum = 0;
      for (let k = 0; k < ks; k++) wsum += SAL_WEIGHTS[k];
      this.models.push({
        midi,
        f0,
        band,
        len,
        lenIn: len * D,
        K,
        ks,
        wsum,
        freqs,
        omegas,
        probeOmegas,
        binHz: rate / len,
        win,
        norm: 2 / sumW,
        nu: Math.sqrt(6 / (len * D)),
        delayIn,
      });
      this.bandUsed[band] = true;
    }
    this.seg = new Float64Array(maxLenIn);

    // ---- bands: ring buffers and decimators
    let deepest = 0;
    for (let b = 0; b < BAND_FACTORS.length; b++) if (this.bandUsed[b]) deepest = b;
    for (let b = 0; b <= deepest; b++) {
      const D = BAND_FACTORS[b];
      this.rings.push(new RingBuffer(Math.ceil(Math.max(maxWin, 8192) / D) + 256));
      this.decimators.push(b === 0 ? null : new HalfbandDecimator(19));
      this.bandScratch.push(new Float64Array(0));
    }

    // ---- partner table
    const starts = new Int32Array(NOTE_COUNT * KMAX + 1);
    const targets: number[] = [];
    const atts: number[] = [];
    for (let n = 0; n < NOTE_COUNT; n++) {
      const mn = this.models[n];
      for (let k = 0; k < KMAX; k++) {
        starts[n * KMAX + k] = targets.length;
        if (k >= mn.K) continue;
        const f = mn.freqs[k];
        for (let m = 0; m < NOTE_COUNT; m++) {
          if (m === n) continue;
          const mm = this.models[m];
          // Quick reject: partial j of m near f means f/j near f0(m) -> j near f/f0(m).
          const jc = f / mm.f0;
          if (jc < 0.5 || jc > mm.K + 1) continue;
          for (let j = Math.max(0, Math.floor(jc) - 2); j < Math.min(mm.K, Math.ceil(jc) + 1); j++) {
            // Real pianos are stretch-tuned and home pianos drift: treat the explaining partial as
            // possibly detuned by PARTNER_DETUNE_CENTS (errs towards explaining leakage away).
            const tol = f * (Math.pow(2, PARTNER_DETUNE_CENTS / 1200) - 1);
            const d = Math.max(0, Math.abs(mm.freqs[j] - f) - tol) / mm.binHz;
            if (d >= 2) continue;
            const att = hannResponse(d);
            if (att < 0.02) continue;
            targets.push(m * KMAX + j);
            atts.push(att);
          }
        }
      }
    }
    starts[NOTE_COUNT * KMAX] = targets.length;
    this.partnerStart = starts;
    this.partnerTarget = Int32Array.from(targets);
    this.partnerAtt = Float32Array.from(atts);

    this.env = new RingBuffer(Math.ceil((sr * 2) / ENV_BIN));
    this.envScratch = new Float64Array(this.env.capacity);
    this.candIndexOf.fill(-1);
  }

  // ---------------------------------------------------------------- configuration

  setSensitivity(s: number): void {
    this.sensitivity = clamp01(s);
  }

  getSensitivity(): number {
    return this.sensitivity;
  }

  /** Notes the practice engine expects now (or within the next moments). */
  setExpected(midis: Iterable<number>): void {
    const next = new Set<number>();
    for (const m of midis) if (Number.isInteger(m) && m >= PIANO_LOW && m <= PIANO_HIGH) next.add(m);
    this.expected = next;
  }

  /** Suppress every report while the onset lies before `perfMs` (count-in clicks, UI sounds). */
  setIgnoreUntil(timeMs: number): void {
    this.ignoreUntilMs = Number.isFinite(timeMs) ? timeMs : -Infinity;
  }

  /**
   * The app itself plays `midis` from `fromMs` (default: now) until `untilMs`. Their sound is not
   * reported as user input; a user strike of the same key is only reported when it is a clearly
   * stronger new onset after the app's own attack.
   *
   * Every call describes one attack: repeated app notes on the same key each get their own attack
   * window (a later attack is never merged into an earlier window, which would leave it
   * unprotected). Calls with (almost) the same `fromMs` describe the same attack and only extend it.
   */
  setPlaybackGuard(midis: Iterable<number>, untilMs: number, fromMs?: number): void {
    const now = this.currentTimeMs();
    const from = Number.isFinite(fromMs) ? (fromMs as number) : now;
    if (!Number.isFinite(untilMs)) return;
    for (const m of midis) {
      if (!Number.isInteger(m) || m < PIANO_LOW || m > PIANO_HIGH) continue;
      const list = this.pruneGuards(m, now) ?? [];
      const same = list.find((g) => Math.abs(g.from - from) <= GUARD_SAME_ATTACK_MS);
      if (same) {
        same.until = Math.max(same.until, untilMs);
      } else {
        list.push({ from, until: Math.max(from, untilMs) });
        list.sort((a, b) => a.from - b.from);
        if (list.length > GUARD_MAX_PER_KEY) list.splice(0, list.length - GUARD_MAX_PER_KEY);
      }
      this.guards.set(m, list);
    }
  }

  /** Drop guard windows of `midi` that can no longer matter; returns the remaining list. */
  private pruneGuards(midi: number, now: number): Guard[] | undefined {
    const list = this.guards.get(midi);
    if (!list) return undefined;
    // Onsets are confirmed up to ~MAX_PENDING_MS (+ grace) after they happen: keep a margin.
    const keep = list.filter((g) => g.until + GUARD_TAIL_MS + GUARD_KEEP_MS >= now);
    if (keep.length === 0) {
      this.guards.delete(midi);
      return undefined;
    }
    if (keep.length !== list.length) this.guards.set(midi, keep);
    return keep;
  }

  clearPlaybackGuard(): void {
    this.guards.clear();
  }

  /** RMS level of the most recent hop in dBFS. */
  get levelDb(): number {
    return this._levelDb;
  }

  /** Notes currently reported as sounding. */
  get activeNotes(): number[] {
    const out: number[] = [];
    for (let n = 0; n < NOTE_COUNT; n++) if (this.active[n] === 1) out.push(n + PIANO_LOW);
    return out;
  }

  /** Notes selected in the most recent analysis frame. */
  get lastFrame(): readonly FrameNoteInfo[] {
    return this.lastFrameInfo;
  }

  /**
   * Diagnostics: the evidence for `midi` in the most recent frame, evaluated against the other
   * notes selected in that frame. Null when the note was not a candidate (far below its floor).
   */
  inspect(midi: number): {
    salienceDb: number;
    residualDb: number;
    floorDb: number;
    snrDb: number;
    shareLow: number;
    shareHigh: number;
    harmonicityDb: number;
    verdict: 'report' | 'background' | 'none';
  } | null {
    const n = midi - PIANO_LOW;
    if (n < 0 || n >= NOTE_COUNT) return null;
    const ci = this.candIndexOf[n];
    if (ci < 0) return null;
    this.gatherExpl(ci, -1);
    const S = this.sal[n];
    const R = this.residual(n, this.explAll, null);
    const fl = this.floor[n];
    return {
      salienceDb: toDb(S),
      residualDb: toDb(R),
      floorDb: toDb(fl),
      snrDb: toDb(R / fl),
      shareLow: S > 0 ? this.residual(n, this.explLow, null) / S : 0,
      shareHigh: S > 0 ? this.residual(n, this.explHigh, null) / S : 0,
      harmonicityDb: this.harmonicityDb(n),
      verdict: this.verdict[n] === 2 ? 'report' : this.verdict[n] === 1 ? 'background' : 'none',
    };
  }

  /** Time (ms) of the newest sample pushed. */
  currentTimeMs(): number {
    return this.timeOfSample(this.samplesTotal);
  }

  reset(): void {
    for (const r of this.rings) r.clear();
    for (const d of this.decimators) d?.reset();
    this.env.clear();
    this.envAcc = 0;
    this.envCount = 0;
    this.prevSample = 0;
    this.hist.fill(0);
    this.histPos = 0;
    this.framesAnalysed = 0;
    this.active.fill(0);
    this.peakDb.fill(0);
    this.lastOnsetMs.fill(-1e12);
    this.lastEmitMs.fill(-1e12);
    this.salHist.fill(0);
    this.lowHist.fill(0);
    this.prevAmp.fill(0);
    this.pendingOnsetMs.fill(PENDING_NONE);
    this.pendingMiss.fill(0);
    this.pendingRestrike.fill(0);
    this.reportStreak.fill(0);
    this.uniqHist.fill(0);
    this.lowFrames.fill(0);
    this.pendingJump.fill(0);
    this.pendingShortChecked.fill(0);
    this.shortRejectMs.fill(-1e12);
    this.pendingBaseDb.fill(0);
    this.pendingLowBaseDb.fill(0);
    this.onsetExpected.fill(0);
    // Per-frame caches keyed by the frame counter (which restarts at 0) and candidate state.
    this.harmFrame.fill(-1);
    this.candIndexOf.fill(-1);
    this.candCount = 0;
    this.candState.fill(0);
    this.verdict.fill(0);
    this.residualSal.fill(0);
    this.amp.fill(0);
    this.bgInitialised = false;
    this.samplesSinceHop = 0;
    this.hopEnergy = 0;
    this.hopCount = 0;
    this._levelDb = -120;
    this.lastFrameInfo = [];
  }

  // ---------------------------------------------------------------- streaming

  /**
   * Feed mono PCM. `endTimeMs` is the time of the last sample on the caller's clock
   * (performance.now() based); when omitted, time is derived from the sample count.
   * Returns the note events detected while processing these samples.
   */
  push(samples: ArrayLike<number>, endTimeMs?: number): DetectorEvent[] {
    const out: DetectorEvent[] = [];
    const n = samples.length;
    if (n === 0) return out;
    if (typeof endTimeMs === 'number' && Number.isFinite(endTimeMs)) {
      this.anchorSample = this.samplesTotal + n;
      this.anchorTimeMs = endTimeMs;
    }
    let pos = 0;
    while (pos < n) {
      const take = Math.min(n - pos, this.hopSize - this.samplesSinceHop);
      this.ingest(samples, pos, pos + take);
      pos += take;
      this.samplesSinceHop += take;
      if (this.samplesSinceHop >= this.hopSize) {
        this.samplesSinceHop = 0;
        this._levelDb = this.hopCount > 0 ? 10 * Math.log10(Math.max(1e-12, this.hopEnergy / this.hopCount)) : -120;
        this.hopEnergy = 0;
        this.hopCount = 0;
        this.analyze(out);
      }
    }
    return out;
  }

  private timeOfSample(sampleIndex: number): number {
    return this.anchorTimeMs + ((sampleIndex - this.anchorSample) * 1000) / this.sampleRate;
  }

  private ingest(x: ArrayLike<number>, start: number, end: number): void {
    const count = end - start;
    this.rings[0].push(x, start, end);
    // Decimation cascade.
    let src: ArrayLike<number> = x;
    let s0 = start;
    let s1 = end;
    for (let b = 1; b < this.rings.length; b++) {
      const need = ((s1 - s0) >> 1) + 2;
      if (this.bandScratch[b].length < need) this.bandScratch[b] = new Float64Array(Math.max(need, 1024));
      const out = this.bandScratch[b];
      const produced = (this.decimators[b] as HalfbandDecimator).process(src, out, s0, s1);
      this.rings[b].push(out, 0, produced);
      src = out;
      s0 = 0;
      s1 = produced;
    }
    // Level + broadband attack envelope (pre-emphasis emphasises the hammer transient).
    let prev = this.prevSample;
    for (let i = start; i < end; i++) {
      const v = Number.isFinite(x[i]) ? (x[i] as number) : 0;
      this.hopEnergy += v * v;
      const d = v - 0.95 * prev;
      prev = v;
      this.envAcc += d * d;
      if (++this.envCount === ENV_BIN) {
        this.env.pushOne(this.envAcc / ENV_BIN);
        this.envAcc = 0;
        this.envCount = 0;
      }
    }
    this.hopCount += count;
    this.prevSample = prev;
    this.samplesTotal += count;
  }

  // ---------------------------------------------------------------- analysis

  private thresholds() {
    const s = this.sensitivity;
    const exp = 13 - 9 * s; // dB above floor for expected notes (s=0.5 -> 8.5 dB)
    return {
      expDb: exp,
      unexpDb: exp + 12,
      bgDb: Math.max(3, exp - 4),
      minLevelDb: -58 - 20 * s, // absolute residual salience level (dBFS); s=0.5 -> -68
      shareLowExp: 0.35,
      shareLowUnexp: 0.6,
      shareLowBg: 0.3,
      shareHighExp: 0.2,
      shareHighUnexp: 0.35,
      shareHighBg: 0.15,
      harmExpDb: 10,
      harmUnexpDb: 16,
      harmUnexpBassDb: 24,
      harmBgDb: 6,
    };
  }

  private analyze(out: DetectorEvent[]): void {
    const frameTime = this.timeOfSample(this.samplesTotal);
    const models = this.models;
    const amp = this.amp;
    const sal = this.sal;

    // 1. Partial amplitudes and salience.
    for (let n = 0; n < NOTE_COUNT; n++) {
      const m = models[n];
      const seg = this.seg;
      this.rings[m.band].readLatest(seg, m.len);
      const w = m.win;
      for (let i = 0; i < m.len; i++) seg[i] *= w[i];
      let s = 0;
      const base = n * KMAX;
      for (let k = 0; k < m.K; k++) {
        const a = Math.sqrt(Math.max(0, goertzelPower(seg, m.len, m.omegas[k]))) * m.norm;
        amp[base + k] = a;
        if (k < m.ks) s += a * SAL_WEIGHTS[k];
      }
      for (let k = m.K; k < KMAX; k++) amp[base + k] = 0;
      sal[n] = s;
    }

    // 2. Noise floor per note.
    const hopSec = this.hopSize / this.sampleRate;
    const riseDb = 1.5 * hopSec;
    for (let n = 0; n < NOTE_COUNT; n++) this.tmpN[n] = sal[n] / models[n].nu;
    // Global noise estimate: a low percentile of the window-normalised saliences. Broadband
    // bursts (speech, knocks) raise every key and therefore this value; harmonic-rich chords
    // raise many keys too (their partials are everywhere), which is why the median is not used.
    const sigma = percentile(this.tmpN, FLOOR_PERCENTILE, NOTE_COUNT, this.medScratch);
    const absFloor = fromDb(-90) * 6;
    for (let n = 0; n < NOTE_COUNT; n++) {
      const sDb = toDb(sal[n]);
      if (!this.bgInitialised) this.bgDb[n] = sDb;
      else if (sDb < this.bgDb[n]) this.bgDb[n] = sDb;
      else this.bgDb[n] += Math.min(sDb - this.bgDb[n], riseDb);
      this.floor[n] = Math.max(fromDb(this.bgDb[n]), sigma * models[n].nu, absFloor);
    }
    this.bgInitialised = true;

    // 3. Note selection.
    this.selectNotes(frameTime);

    // 4. Temporal tracking and events.
    this.track(frameTime, out);
    this.framesAnalysed++;
  }

  private isGuarded(midi: number, t: number): boolean {
    const list = this.guards.get(midi);
    if (!list) return false;
    for (const g of list) if (t >= g.from - GUARD_EARLY_MS && t <= g.until + GUARD_TAIL_MS) return true;
    return false;
  }

  /**
   * Is an onset of `midi` at `onsetMs` (with salience jump `jumpDb`) the app's own sound? True
   * when it lies at the attack of any app strike of that key, or inside one of its windows
   * without being a clearly stronger new strike.
   */
  private isAppSound(midi: number, onsetMs: number, jumpDb: number): boolean {
    const list = this.guards.get(midi);
    if (!list) return false;
    for (const g of list) {
      if (onsetMs < g.from - GUARD_EARLY_MS || onsetMs > g.until + GUARD_TAIL_MS) continue;
      // The app's own attack (incl. output + input latency) is never user input; afterwards only
      // a much stronger new onset counts.
      if (onsetMs <= g.from + GUARD_ATTACK_MS || jumpDb < GUARD_STRONG_JUMP_DB) return true;
    }
    return false;
  }

  /** Spectral-smoothness capped partial amplitude estimates for note n. */
  private computeSmooth(n: number): void {
    const base = n * KMAX;
    const K = this.models[n].K;
    const amp = this.amp;
    for (let k = 0; k < K; k++) {
      const a = amp[base + k];
      if (k === 0) {
        this.smooth[base] = a;
        continue;
      }
      const nb = Math.max(amp[base + k - 1], k + 1 < K ? amp[base + k + 1] : 0);
      this.smooth[base + k] = Math.min(a, nb * SMOOTH_TOLERANCE);
    }
  }

  /**
   * Relation between explainer e and target c (note indices):
   *  LOWER: e < c-2  -> e's harmonics may cover c (c could be e's superharmonic phantom); e explains
   *         c with spectral-smoothness capped amplitudes, c must show excess energy.
   *  HIGHER: e > c+2 -> c could be e's subharmonic phantom; e explains c's shared partials fully,
   *         c must keep enough energy in its own (unshared) partials.
   *  NEAR: |e-c| <= 2 -> window leakage between neighbours; smoothed, counts for both tests.
   */
  private relation(e: number, c: number): number {
    return e < c - 2 ? REL_LOWER : e > c + 2 ? REL_HIGHER : REL_NEAR;
  }

  private selectNotes(frameTime: number): void {
    const th = this.thresholds();
    const sal = this.sal;
    const floor = this.floor;

    // Candidate set: notes clearly above their floor plus every expected/guarded/active note.
    const order: number[] = [];
    for (let n = 0; n < NOTE_COUNT; n++) {
      const midi = n + PIANO_LOW;
      const forced = this.expected.has(midi) || this.active[n] !== 0 || this.isGuarded(midi, frameTime);
      if (sal[n] >= floor[n] * 1.41 || (forced && sal[n] > floor[n] * 0.7)) order.push(n);
    }
    order.sort((a, b) => sal[b] - sal[a]);
    const C = Math.min(order.length, MAX_CANDIDATES);
    this.candCount = C;
    this.candIndexOf.fill(-1);
    for (let i = 0; i < C; i++) {
      this.cand[i] = order[i];
      this.candIndexOf[order[i]] = i;
      this.computeSmooth(order[i]);
    }

    // contrib[e][c][j]: energy candidate e puts on partial j of candidate c.
    const contrib = this.contrib;
    contrib.fill(0, 0, C * C * KMAX);
    for (let ei = 0; ei < C; ei++) {
      const e = this.cand[ei];
      const K = this.models[e].K;
      for (let k = 0; k < K; k++) {
        const sm = this.smooth[e * KMAX + k];
        const raw = this.amp[e * KMAX + k];
        if (raw <= 0) continue;
        const p = e * KMAX + k;
        for (let q = this.partnerStart[p]; q < this.partnerStart[p + 1]; q++) {
          const tgt = this.partnerTarget[q];
          const m = (tgt / KMAX) | 0;
          const ci = this.candIndexOf[m];
          if (ci < 0) continue;
          const a = this.relation(e, m) === REL_HIGHER ? raw * HIGHER_EXPLAIN_GAIN : sm;
          contrib[(ei * C + ci) * KMAX + (tgt - m * KMAX)] += a * this.partnerAtt[q];
        }
      }
    }

    // Iterative estimation: forward selection with sequential explanation, then leave-one-out
    // pruning; pruned notes are banned and the forward pass re-run so that energy they claimed is
    // available to the real notes again.
    const banned = this.bannedScratch;
    banned.fill(0, 0, C);
    for (let round = 0; round < 3; round++) {
      this.forwardPass(frameTime, th, banned);
      if (this.prunePass(frameTime, th, banned) === 0) break;
    }

    // Final verdicts and residual levels for every note.
    this.verdict.fill(0);
    const info: FrameNoteInfo[] = [];
    for (let n = 0; n < NOTE_COUNT; n++) {
      const ci = this.candIndexOf[n];
      if (ci < 0) {
        this.residualSal[n] = sal[n];
        continue;
      }
      this.gatherExpl(ci, -1);
      const R = this.residual(n, this.explAll, null);
      this.residualSal[n] = R;
      if (this.candState[ci] === 1) {
        const v = this.classify(n, frameTime, th);
        this.verdict[n] = v.verdict === 0 ? 1 : v.verdict;
        info.push({
          midi: n + PIANO_LOW,
          salienceDb: toDb(sal[n]),
          residualDb: toDb(R),
          floorDb: toDb(floor[n]),
          verdict: this.verdict[n] === 2 ? 'report' : 'background',
        });
      }
    }
    this.lastFrameInfo = info;
  }

  /**
   * Forward greedy selection. Candidates are taken in order of residual salience weighted towards
   * low partials (so real chord notes come before the "missing fundamental" root they suggest);
   * each selected note explains others only with its own residual partials (smoothed), so energy
   * already claimed by an earlier note cannot be claimed twice.
   */
  private forwardPass(frameTime: number, th: ReturnType<PitchDetector['thresholds']>, banned: Uint8Array): void {
    const C = this.candCount;
    const state = this.candState;
    for (let ci = 0; ci < C; ci++) state[ci] = banned[ci] ? 2 : 0;
    const seq = this.seqContrib;
    seq.fill(0, 0, C * C * KMAX);
    const res = this.resAllScratch;
    let selected = 0;
    while (selected < this.maxPolyphony + 4) {
      let best = -1;
      let bestR = 0;
      for (let ci = 0; ci < C; ci++) {
        if (state[ci] !== 0) continue;
        const c = this.cand[ci];
        this.gatherExpl(ci, -1, seq);
        const base = c * KMAX;
        const ks = this.models[c].ks;
        let R = 0;
        for (let k = 0; k < ks; k++) R += ORDER_WEIGHTS[k] * Math.max(0, this.amp[base + k] - this.explAll[k]);
        // Expected notes go first on near-ties (e.g. right after an attack, when a neighbour's
        // shorter window briefly shows more leakage than the played note's own window).
        if (this.expected.has(c + PIANO_LOW)) R *= 1.25;
        if (R > bestR) {
          bestR = R;
          best = ci;
        }
      }
      if (best < 0) break;
      const e = this.cand[best];
      this.gatherExpl(best, -1, seq);
      const v = this.classify(e, frameTime, th);
      if (v.verdict === 0) {
        state[best] = 2;
        continue;
      }
      state[best] = 1;
      selected++;
      // Explanation vector: e's residual partials, spectral-smoothness capped.
      const K = this.models[e].K;
      const base = e * KMAX;
      for (let k = 0; k < K; k++) res[k] = Math.max(0, this.amp[base + k] - this.explAll[k]);
      for (let k = 0; k < K; k++) {
        let v2 = res[k];
        if (k > 0) v2 = Math.min(v2, Math.max(res[k - 1], k + 1 < K ? res[k + 1] : 0) * SMOOTH_TOLERANCE);
        if (v2 <= 0) continue;
        const p = base + k;
        for (let q = this.partnerStart[p]; q < this.partnerStart[p + 1]; q++) {
          const tgt = this.partnerTarget[q];
          const m = (tgt / KMAX) | 0;
          const ci = this.candIndexOf[m];
          if (ci < 0 || ci === best) continue;
          const gain = this.relation(e, m) === REL_HIGHER ? HIGHER_EXPLAIN_GAIN : 1;
          seq[(best * C + ci) * KMAX + (tgt - m * KMAX)] += v2 * gain * this.partnerAtt[q];
        }
      }
    }
  }

  /**
   * Backward pruning: repeatedly drop the selected note that fails worst when explained by all
   * other selected notes (leave-one-out, using their full smoothed spectra). Returns how many
   * notes were dropped; they are marked in `banned`.
   */
  private prunePass(frameTime: number, th: ReturnType<PitchDetector['thresholds']>, banned: Uint8Array): number {
    const C = this.candCount;
    const state = this.candState;
    let removed = 0;
    for (let iter = 0; iter < C; iter++) {
      let worst = -1;
      let worstMargin = Infinity;
      for (let ci = 0; ci < C; ci++) {
        if (state[ci] !== 1) continue;
        this.gatherExpl(ci, -1);
        const v = this.classify(this.cand[ci], frameTime, th);
        if (v.verdict === 0 && v.margin < worstMargin) {
          worstMargin = v.margin;
          worst = ci;
        }
      }
      if (worst < 0) break;
      state[worst] = 2;
      banned[worst] = 1;
      removed++;
    }
    return removed;
  }

  /**
   * Sum the contributions of all selected candidates (except `skip`) onto candidate ci, split into
   * explAll / explLow (lower + near explainers) / explHigh (higher + near explainers).
   */
  private gatherExpl(ci: number, skip: number, matrix: Float64Array = this.contrib): void {
    const C = this.candCount;
    const all = this.explAll;
    const low = this.explLow;
    const high = this.explHigh;
    all.fill(0);
    low.fill(0);
    high.fill(0);
    const c = this.cand[ci];
    for (let ei = 0; ei < C; ei++) {
      if (ei === ci || ei === skip || this.candState[ei] !== 1) continue;
      const rel = this.relation(this.cand[ei], c);
      const src = (ei * C + ci) * KMAX;
      for (let j = 0; j < KMAX; j++) {
        const v = matrix[src + j];
        if (v === 0) continue;
        all[j] += v;
        if (rel !== REL_HIGHER) low[j] += v;
        if (rel !== REL_LOWER) high[j] += v;
      }
    }
  }

  /** Residual salience of note n given explained energy expl[0..KMAX). Fills out if given. */
  private residual(n: number, expl: Float64Array, out: Float64Array | null): number {
    const base = n * KMAX;
    const K = this.models[n].ks;
    let R = 0;
    for (let k = 0; k < K; k++) {
      const r = Math.max(0, this.amp[base + k] - expl[k]);
      if (out) out[k] = r;
      R += SAL_WEIGHTS[k] * r;
    }
    if (out) for (let k = K; k < KMAX; k++) out[k] = 0;
    return R;
  }

  /**
   * Decide whether note n (explained energy in explAll/explLow/explHigh) is a reportable note (2),
   * a sound that is present but not confidently reportable (1, kept to explain other notes), or
   * nothing (0). `margin` (negative when failing) ranks how badly a note fails, for pruning.
   */
  private classify(
    n: number,
    frameTime: number,
    th: ReturnType<PitchDetector['thresholds']>,
  ): { verdict: 0 | 1 | 2; margin: number } {
    const S = this.sal[n];
    const fl = this.floor[n];
    const R = this.residual(n, this.explAll, null);
    if (R <= 0 || S <= 0) return { verdict: 0, margin: -100 };
    const resLow = this.resLowScratch;
    const Rlow = this.residual(n, this.explLow, resLow);
    const Rhigh = this.residual(n, this.explHigh, null);
    const snr = toDb(R / fl);
    // Excess over what lower notes' harmonics explain (superharmonic phantom test).
    const shareLow = Rlow / S;
    // Energy in partials not shared with higher notes (subharmonic phantom test).
    const shareHigh = Rhigh / S;
    const levelDb = toDb(R);
    const midi = n + PIANO_LOW;
    const known = this.expected.has(midi) || this.isGuarded(midi, frameTime);
    const pf = fl / this.models[n].wsum; // noise amplitude per partial
    const K = this.models[n].ks;
    let strong = 0;
    for (let k = 0; k < K; k++) if (resLow[k] >= 2.5 * pf) strong++;
    const lowEvidence = resLow[0] >= 2 * pf || (K > 1 && resLow[1] >= 2 * pf);

    if (known) {
      // An expected note whose partials are mostly covered by a lower note that was struck just
      // now (n-12, n-19, n-24) cannot be told apart from that note's harmonics by the spectrum
      // alone (octave partials coincide and interfere). If that lower note is expected too (a
      // written octave), trust the score; if it is not, the user most likely played the wrong
      // octave, so demand the much stronger evidence required for unexpected notes.
      const shadow = this.freshLowerShadow(n, S);
      const ok =
        shadow === SHADOW_EXPECTED
          ? toDb(S / fl) >= th.expDb && toDb(S) >= th.minLevelDb && shareLow >= this.shadowNeed
          : levelDb >= th.minLevelDb &&
            lowEvidence &&
            snr >= th.expDb &&
            shareLow >= (shadow === SHADOW_UNEXPECTED ? th.shareLowUnexp : th.shareLowExp) &&
            shareHigh >= th.shareHighExp &&
            strong >= 1;
      if (ok && this.harmonicityDb(n) >= th.harmExpDb) return { verdict: 2, margin: 1 };
    } else if (
      levelDb >= th.minLevelDb &&
      lowEvidence &&
      snr >= th.unexpDb &&
      shareLow >= th.shareLowUnexp &&
      shareHigh >= th.shareHighUnexp &&
      strong >= (midi < 84 ? 2 : 1) &&
      this.dominatesNeighbours(n, 1.25) &&
      // Low unexpected notes need a clearly harmonic spectrum: hammer thumps and soundboard /
      // room resonances put plenty of energy below 150 Hz without the deep valleys between
      // partials that a sounding bass string has.
      this.harmonicityDb(n) >= (midi < 48 ? th.harmUnexpBassDb : th.harmUnexpDb)
    ) {
      return { verdict: 2, margin: 1 };
    }
    if (
      snr >= th.bgDb &&
      shareLow >= th.shareLowBg &&
      shareHigh >= th.shareHighBg &&
      lowEvidence &&
      this.harmonicityDb(n) >= th.harmBgDb
    ) {
      return { verdict: 1, margin: 0.5 };
    }
    const margin = Math.min(
      (snr - th.bgDb) / 6,
      (shareLow - th.shareLowBg) / 0.2,
      (shareHigh - th.shareHighBg) / 0.1,
    );
    return { verdict: 0, margin };
  }

  /**
   * Harmonicity of note n in dB: strongest of its first 3 partials over the quietest of 4
   * inter-harmonic probes (midway between partials 1-2 .. 4-5). A piano tone has deep valleys
   * between its partials; broadband sounds (key thumps, knocks, speech fricatives, noise) do not.
   * Taking the quietest probe keeps the test valid inside chords, where some valleys hold other
   * notes' partials. Computed lazily, at most once per note per frame.
   */
  private harmonicityDb(n: number): number {
    if (this.harmFrame[n] === this.framesAnalysed) return this.harmDb[n];
    const m = this.models[n];
    const seg = this.seg;
    this.rings[m.band].readLatest(seg, m.len);
    const w = m.win;
    for (let i = 0; i < m.len; i++) seg[i] *= w[i];
    let minProbe = Infinity;
    for (let i = 0; i < m.probeOmegas.length; i++) {
      const a = Math.sqrt(Math.max(0, goertzelPower(seg, m.len, m.probeOmegas[i]))) * m.norm;
      if (a < minProbe) minProbe = a;
    }
    const base = n * KMAX;
    let peak = 0;
    for (let k = 0; k < Math.min(3, m.K); k++) peak = Math.max(peak, this.amp[base + k]);
    const db = m.probeOmegas.length === 0 ? 40 : toDb(peak / Math.max(minProbe, 1e-12));
    this.harmFrame[n] = this.framesAnalysed;
    this.harmDb[n] = db;
    return db;
  }

  /**
   * Is note n mostly covered by the harmonics of a lower selected note (n-12/-19/-24) that was
   * struck just now? Returns SHADOW_NONE, SHADOW_EXPECTED (that lower note is expected too) or
   * SHADOW_UNEXPECTED.
   */
  private freshLowerShadow(n: number, S: number): number {
    const C = this.candCount;
    const ci = this.candIndexOf[n];
    if (ci < 0 || S <= 0) return SHADOW_NONE;
    let result = SHADOW_NONE;
    this.shadowNeed = 0;
    for (let i = 0; i < EXPLAINER_INTERVALS.length; i++) {
      const e = n - EXPLAINER_INTERVALS[i];
      if (e < 0) break;
      const ei = this.candIndexOf[e];
      if (ei < 0 || this.candState[ei] !== 1) continue;
      let cover = 0;
      const src = (ei * C + ci) * KMAX;
      const ks = this.models[n].ks;
      for (let j = 0; j < ks; j++) cover += SAL_WEIGHTS[j] * Math.min(this.amp[n * KMAX + j], this.contrib[src + j]);
      if (cover < 0.3 * S) continue;
      if (!this.isFresh(e, i)) continue;
      if (this.expected.has(e + PIANO_LOW)) {
        result = SHADOW_EXPECTED;
        // Even a written octave adds energy on top of the lower note's own partials (judged
        // against its smoothed spectral envelope): a little for a double octave, more for an
        // octave, where a lone lower note leaves almost nothing.
        this.shadowNeed = Math.max(this.shadowNeed, SHADOW_SHARE_NEED[i]);
      } else {
        return SHADOW_UNEXPECTED;
      }
    }
    return result;
  }

  /** Has note e (judged by its partials that are not multiples of ratio index ri) just started? */
  private isFresh(e: number, ri: number): boolean {
    if (this.pendingOnsetMs[e] > PENDING_NONE) return true;
    const nowDb = toDb(this.uniqueAmp(e, EXPLAINER_RATIOS[ri], this.amp), 1e-9);
    const avail = Math.min(this.framesAnalysed, HIST);
    const base = (e * 3 + ri) * HIST;
    let min = Infinity;
    for (let a = 1; a <= Math.min(avail, FRESH_FRAMES); a++) min = Math.min(min, this.uniqHist[base + ((this.histPos - a + HIST) % HIST)]);
    return avail > 0 && nowDb - min >= 6;
  }

  private dominatesNeighbours(n: number, ratio: number): boolean {
    const s = this.sal[n];
    for (const d of [-1, 1]) {
      const m = n + d;
      if (m < 0 || m >= NOTE_COUNT) continue;
      const ci = this.candIndexOf[m];
      // A neighbour that is itself a selected note is accounted for by the explanation step.
      if (ci >= 0 && this.candState[ci] === 1) continue;
      if (s < ratio * this.sal[m]) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- temporal tracking

  /** Sum of the amplitudes of m's partials (1..6) that are NOT multiples of r. */
  private uniqueAmp(m: number, r: number, src: Float64Array): number {
    const base = m * KMAX;
    const K = Math.min(KSAL, this.models[m].K);
    let u = 0;
    for (let k = 0; k < K; k++) if ((k + 1) % r !== 0) u += src[base + k];
    return u;
  }

  /**
   * A higher note's short window fills faster after an attack than the longer window of a lower
   * note whose harmonics coincide with it (n-12, n-19, n-24). Until such a lower note - judged by
   * its *own* partials, the ones it does not share with n - has stopped rising, n's evidence may
   * be its phantom. Returns true when no such explainer is still building up.
   */
  private explainersSettled(n: number, onsetMs: number, frameTime: number): boolean {
    const hopMs = (this.hopSize * 1000) / this.sampleRate;
    for (let i = 0; i < EXPLAINER_INTERVALS.length; i++) {
      const m = n - EXPLAINER_INTERVALS[i];
      if (m < 0) break;
      const r = EXPLAINER_RATIOS[i];
      const winMs = (this.models[m].lenIn * 1000) / this.sampleRate;
      if (frameTime - onsetMs >= winMs + hopMs) continue;
      const K = Math.min(KSAL, this.models[m].K);
      let nUnique = 0;
      for (let k = 0; k < K; k++) if ((k + 1) % r !== 0) nUnique++;
      const u = this.uniqueAmp(m, r, this.amp);
      // Significant = clearly above the (pre-attack) background AND not negligible next to n.
      // The background tracker is used instead of the full floor because the median floor
      // spikes during the hammer transient, exactly when this check matters.
      const uFloor = (fromDb(this.bgDb[m]) / this.models[m].wsum) * nUnique;
      if (u < 2 * uFloor || u < 0.1 * this.sal[n]) continue;
      const uPrev = this.uniqueAmp(m, r, this.prevAmp);
      if (u > uPrev * 1.06) return false;
    }
    // The semitone below has a ~6% longer window: while its (leakage-heavy) salience is still
    // rising strongly, n may be its leakage phantom.
    const nb = n - 1;
    if (nb >= 0 && this.sal[nb] >= 0.5 * this.sal[n]) {
      const winMs = (this.models[nb].lenIn * 1000) / this.sampleRate;
      if (frameTime - onsetMs < winMs + hopMs) {
        const prev = this.salHist[nb * HIST + ((this.histPos - 1 + HIST) % HIST)];
        // salHist at histPos already holds the current frame for nb (< n): compare with previous.
        const now = toDb(this.sal[nb], 1e-9);
        if (now - prev > 0.5) return false;
      }
    }
    return true;
  }

  private track(frameTime: number, out: DetectorEvent[]): void {
    const th = this.thresholds();
    const hopMs = (this.hopSize * 1000) / this.sampleRate;
    const pos = this.histPos;
    const avail = Math.min(this.framesAnalysed, HIST);
    for (let n = 0; n < NOTE_COUNT; n++) {
      const midi = n + PIANO_LOW;
      const levelDb = toDb(this.residualSal[n], 1e-9);
      const salDb = toDb(this.sal[n], 1e-9);
      const hb = n * HIST;
      let minResShort = Infinity;
      let minSalShort = Infinity;
      // Onset evidence: residual AND raw salience must both have risen since the same earlier
      // frame, within about one analysis window (+2 hops). A residual that crept up slowly (a
      // lower note's spectrum changing shape as it decays) does not count.
      const model = this.models[n];
      const winMs = (model.lenIn * 1000) / this.sampleRate;
      // Expected notes look 4 frames further back: their verdict may flicker for a few frames
      // after a chord attack, so the two-frame report streak can complete well after the jump.
      // Unexpected notes must be clear from the start.
      const look = Math.min(HIST - 1, Math.ceil((winMs + 2 * hopMs) / hopMs) + (this.expected.has(midi) ? 4 : 0));
      let jointJump = -Infinity;
      let jointSalJump = -Infinity;
      let bestRise = -Infinity;
      let bestRiseAge = 0;
      let newerSal = salDb;
      for (let a = 1; a <= avail; a++) {
        const idx = hb + ((pos - a + HIST) % HIST);
        const v = this.hist[idx];
        const sv = this.salHist[idx];
        if (a <= 3) {
          minResShort = Math.min(minResShort, v);
          minSalShort = Math.min(minSalShort, sv);
        }
        if (a <= look) {
          const rj = levelDb - v;
          const sj = salDb - sv;
          if (sj >= ONSET_SAL_JUMP_DB && rj > jointJump) {
            jointJump = rj;
            jointSalJump = sj;
          }
          // The onset frame is where the raw salience rose most (the residual can drift).
          const rise = newerSal - sv;
          if (rise > bestRise) {
            bestRise = rise;
            bestRiseAge = a - 1;
          }
          newerSal = sv;
        }
      }
      this.hist[hb + pos] = levelDb;
      this.salHist[hb + pos] = salDb;
      // Low partials (1 + 2): a genuine re-strike lifts them; another note that merely shares
      // an upper partial (C4 ringing, F4 struck: C4's 4th = F4's 3rd partial) does not.
      this.lowHist[hb + pos] = toDb(this.amp[n * KMAX] + this.amp[n * KMAX + 1], 1e-9);
      for (let ri = 0; ri < EXPLAINER_RATIOS.length; ri++) {
        this.uniqHist[(n * 3 + ri) * HIST + pos] = toDb(this.uniqueAmp(n, EXPLAINER_RATIOS[ri], this.amp), 1e-9);
      }
      const streak = this.verdict[n] === 2 ? Math.min(255, this.reportStreak[n] + 1) : 0;
      this.reportStreak[n] = streak;
      if (avail < 2) continue; // warm-up: no decisions without history

      // A new onset needs the note in two consecutive frames: single-frame flukes (window
      // mismatches during fast decays, noise bursts) are not notes.
      const report = streak >= 2 || (this.verdict[n] === 2 && this.active[n] !== 0);
      const present = this.verdict[n] !== 0;
      const st = this.active[n];
      const snr = levelDb - toDb(this.floor[n]);

      // ---- pending onset waiting for confirmation
      if (this.pendingOnsetMs[n] > PENDING_NONE) {
        const onset = this.pendingOnsetMs[n];
        // The onset stays a candidate until its deadline: the verdict may flicker while longer
        // windows of other notes catch up after a chord attack.
        if (frameTime - onset > MAX_PENDING_MS + PENDING_GRACE_FRAMES * hopMs) {
          this.pendingOnsetMs[n] = PENDING_NONE;
          continue;
        }
        const restrike = this.pendingRestrike[n] === 1;
        if (!restrike && this.pendingShortChecked[n] === 0) {
          const verdict = this.shortSoundVerdict(n, onset, frameTime);
          if (verdict === 'wait') continue;
          if (verdict === 'short') {
            this.pendingOnsetMs[n] = PENDING_NONE;
            this.shortRejectMs[n] = onset;
            continue;
          }
          this.pendingShortChecked[n] = 1;
        }
        // (Deep bass windows are longer than the pending deadline allows: judge them earlier.)
        const settleMs = Math.min(winMs + hopMs, 0.75 * MAX_PENDING_MS);
        if (restrike && frameTime - onset >= settleMs) {
          // A re-strike of a note that is (or was just) sounding must lift the level clearly
          // above where it was right before the attack, measured with a window that lies
          // entirely after the attack, in total and in its low partials: another note's hammer
          // transient only lifts it while the window contains the transient, and a note that
          // merely shares an upper partial does not lift partials 1-2.
          const lowDb = this.lowHist[hb + pos];
          if (levelDb < this.pendingBaseDb[n] + RESTRIKE_HOLD_DB || lowDb < this.pendingLowBaseDb[n] + RESTRIKE_HOLD_DB) {
            this.pendingOnsetMs[n] = PENDING_NONE;
            continue;
          }
        }
        if (!report) {
          // Re-strikes must hold up; fresh onsets may flicker while the chord's longer windows
          // settle.
          if (restrike && ++this.pendingMiss[n] >= 2) this.pendingOnsetMs[n] = PENDING_NONE;
          continue;
        }
        if (restrike && frameTime - onset < settleMs) continue;
        if (frameTime - onset < MAX_PENDING_MS && !this.explainersSettled(n, onset, frameTime)) continue;
        this.pendingOnsetMs[n] = PENDING_NONE;
        if (st === 1) {
          out.push({ type: 'off', midi, velocity: 0, timeMs: onset, expected: this.onsetExpected[n] === 1, snrDb: snr });
        }
        this.startNote(n, onset, frameTime, levelDb, snr, this.pendingJump[n], out);
        continue;
      }

      if (st === 0) {
        if (!report) continue;
        const jump = jointJump;
        if (jump < ONSET_JUMP_DB) continue;
        const onset = this.estimateOnset(frameTime - bestRiseAge * hopMs, model);
        // The decaying tail of a sound already rejected as a click must not start a note again.
        if (Math.abs(onset - this.shortRejectMs[n]) < SHORT_SOUND_SAME_MS) continue;
        // A note that sounded moments ago and dipped (string beating, damping wobble) must show a
        // genuinely new strike, exactly like a re-strike of a ringing note.
        const recent = frameTime - this.lastOnsetMs[n] < RECENT_NOTE_MS;
        if (recent && !this.isNewStrike(n, onset, frameTime, levelDb, jump, jointSalJump, pos, avail, snr)) {
          continue;
        }
        const pre = this.preAttackLevels(n, pos, bestRiseAge);
        this.beginPending(n, onset, jump, frameTime, levelDb, snr, out, recent ? pre.res : NaN, pre.low);
        continue;
      }

      // ---- active (reported or suppressed): offset and re-strike
      if (levelDb > this.peakDb[n]) this.peakDb[n] = levelDb;
      const decayed = levelDb < this.peakDb[n] - OFF_DROP_DB || snr < th.expDb - 4 || !present;
      if (decayed) {
        // While the raw salience is still near its peak, a collapsed residual is usually the
        // hammer transient of a new strike letting a neighbour/octave explain the note away for
        // a frame or two (pedal re-strikes): demand a longer drop before calling the note off.
        const glitch = present && salDb >= this.peakDb[n] - OFF_SAL_HOLD_DB;
        if (++this.lowFrames[n] >= (glitch ? 4 : 2)) {
          if (st === 1) {
            out.push({ type: 'off', midi, velocity: 0, timeMs: frameTime - hopMs, expected: this.onsetExpected[n] === 1, snrDb: snr });
          }
          this.active[n] = 0;
          this.lowFrames[n] = 0;
        }
        continue;
      }
      this.lowFrames[n] = 0;
      if (!report) continue;
      if (frameTime - this.lastEmitMs[n] < Math.max(90, 0.9 * winMs)) continue;
      const resJump = levelDb - minResShort;
      const salJump = salDb - minSalShort;
      if (resJump < RESTRIKE_ATTACK_JUMP_DB || salJump < RESTRIKE_ATTACK_JUMP_DB) continue;
      const riseAge = Math.min(bestRiseAge, 2);
      const onset = this.estimateOnset(frameTime - riseAge * hopMs, model);
      if (!this.isNewStrike(n, onset, frameTime, levelDb, resJump, salJump, pos, avail, snr)) continue;
      const pre = this.preAttackLevels(n, pos, riseAge);
      this.beginPending(n, onset, resJump, frameTime, levelDb, snr, out, pre.res, pre.low);
    }
    this.prevAmp.set(this.amp);
    this.histPos = (pos + 1) % HIST;
  }

  /**
   * Is the rise of a note that sounded recently a genuine new hammer strike? It needs a *new*
   * broadband attack (well after the previous onset) and must lift the level back to at least
   * where it was before. Level fluctuations without one (beating of the 2-3 strings of a treble
   * note, explanation changes) are not strikes; only a very large jump above the earlier level is
   * accepted without a detectable attack (attack masked by loud sound).
   */
  private isNewStrike(
    n: number,
    onsetMs: number,
    frameTime: number,
    levelDb: number,
    resJump: number,
    salJump: number,
    pos: number,
    avail: number,
    snrDb: number,
  ): boolean {
    const hopMs = (this.hopSize * 1000) / this.sampleRate;
    const winMs = (this.models[n].lenIn * 1000) / this.sampleRate;
    const minGap = Math.max(60, 0.5 * winMs);
    // A clearly audible note (high SNR) has steady level estimates, so a re-strike can be judged
    // more leniently: a re-strike over a ringing note (pedal) adds only a few dB of broadband
    // attack, and players vary their touch, so a repeated strike may be somewhat softer than the
    // previous one. Near the noise floor, level estimates fluctuate by several dB from frame to
    // frame and the strict criteria apply.
    const clear = snrDb >= RESTRIKE_CLEAR_SNR_DB;
    const atk = this.findAttack(frameTime - hopMs * 2.5 - winMs * 0.5, frameTime);
    const attack =
      !!atk && atk.riseDb >= (clear ? RESTRIKE_ATTACK_CLEAR_DB : RESTRIKE_ATTACK_DB) && atk.timeMs > this.lastOnsetMs[n] + minGap;
    if (onsetMs <= this.lastOnsetMs[n] + minGap) return false;
    const before = this.olderMax(n, pos, avail);
    const margin = clear ? RESTRIKE_BELOW_BEFORE_DB : 1;
    if (attack && resJump >= RESTRIKE_ATTACK_JUMP_DB && salJump >= RESTRIKE_ATTACK_JUMP_DB && levelDb >= before - margin) {
      return true;
    }
    return resJump >= RESTRIKE_JUMP_DB && salJump >= RESTRIKE_JUMP_DB && levelDb >= before + 3;
  }

  /**
   * Max residual level 3..HIST-1 frames ago (the level before a possible recent dip). The slot at
   * `pos` already holds the current frame, so at most HIST-1 frames back are history.
   */
  private olderMax(n: number, pos: number, avail: number): number {
    let m = -Infinity;
    const last = Math.min(avail, HIST - 1);
    for (let a = 3; a <= last; a++) m = Math.max(m, this.hist[n * HIST + ((pos - a + HIST) % HIST)]);
    return m;
  }

  /**
   * Residual and low-partial level of note n in the frame right before a rise that happened
   * `riseAge` frames before the current one. That frame can show a collapsed residual (its window
   * may already hold the hammer transient, which briefly lets another candidate explain the note
   * away); a collapsed value would make any later level look like a big rise, so the raw salience
   * of that frame (an upper bound of the residual) is used instead.
   */
  private preAttackLevels(n: number, pos: number, riseAge: number): { res: number; low: number } {
    const i = n * HIST + ((pos - (riseAge + 1) + HIST) % HIST);
    const res = this.hist[i] < this.salHist[i] - PRE_ATTACK_COLLAPSE_DB ? this.salHist[i] : this.hist[i];
    return { res, low: this.lowHist[i] };
  }

  private beginPending(
    n: number,
    onsetMs: number,
    jumpDb: number,
    frameTime: number,
    levelDb: number,
    snrDb: number,
    out: DetectorEvent[],
    /** Level right before the attack for re-strikes of a (recently) sounding note; NaN otherwise. */
    restrikeBaseDb = Number.NaN,
    restrikeLowBaseDb = 0,
  ): void {
    const restrike = Number.isFinite(restrikeBaseDb);
    // Treble onsets are confirmed only once the sound has proven to last (see shortSoundVerdict).
    let shortChecked = restrike;
    if (!restrike) {
      const verdict = this.shortSoundVerdict(n, onsetMs, frameTime);
      if (verdict === 'short') {
        this.shortRejectMs[n] = onsetMs;
        return;
      }
      shortChecked = verdict === 'ok';
    }
    if (!restrike && shortChecked && this.explainersSettled(n, onsetMs, frameTime)) {
      if (this.active[n] === 1) {
        out.push({ type: 'off', midi: n + PIANO_LOW, velocity: 0, timeMs: onsetMs, expected: this.onsetExpected[n] === 1, snrDb });
      }
      this.startNote(n, onsetMs, frameTime, levelDb, snrDb, jumpDb, out);
      return;
    }
    this.pendingOnsetMs[n] = onsetMs;
    this.pendingJump[n] = jumpDb;
    this.pendingMiss[n] = 0;
    this.pendingRestrike[n] = restrike ? 1 : 0;
    this.pendingShortChecked[n] = shortChecked ? 1 : 0;
    this.pendingBaseDb[n] = restrike ? restrikeBaseDb : 0;
    this.pendingLowBaseDb[n] = restrike ? restrikeLowBaseDb : 0;
  }

  /**
   * Time after the onset (ms) at which note n is checked for being a short non-piano sound, or 0
   * when the note is not checked. Only notes with short analysis windows (about A4 and up) are
   * checked: metronome clicks, UI taps and knocks on wood or glass are pitched bursts in that
   * range that die away within a few tens of milliseconds, while even a staccato piano note keeps
   * most of its level for that long (the damper needs time). For most notes the check costs
   * little or no extra latency, because two report frames are needed anyway; only sounds that
   * already fell steeply wait SHORT_SOUND_LATE_MS longer (see shortSoundVerdict).
   */
  private shortSoundCheckMs(n: number): number {
    const winMs = (this.models[n].lenIn * 1000) / this.sampleRate;
    return winMs <= SHORT_SOUND_MAX_WIN_MS ? winMs + SHORT_SOUND_HOLD_MS : 0;
  }

  /**
   * Is the fresh onset of note n at onsetMs a piano note ('ok'), a short pitched burst that died
   * away ('short': metronome click, UI tap, knock), or not decidable yet ('wait')? Notes without
   * the check are always 'ok'. Uses the saliences track() stored in the history ring (the current
   * frame at histPos).
   *
   * From shortSoundCheckMs on, a sound still within SHORT_SOUND_DROP_DB of its peak since the
   * onset is accepted at once. A sound that fell further is either a click or a weak treble note
   * whose strings beat (dips of 15-25 dB are normal there), so it is judged SHORT_SOUND_LATE_MS
   * later on the mean of the last two frames (robust against a single beating dip): a click has
   * then lost SHORT_SOUND_DEAD_DB or nearly all of its height above the level before the onset,
   * a piano note has not.
   */
  private shortSoundVerdict(n: number, onsetMs: number, frameTime: number): 'ok' | 'short' | 'wait' {
    const checkMs = this.shortSoundCheckMs(n);
    if (checkMs === 0) return 'ok';
    const age = frameTime - onsetMs;
    if (age < checkMs) return 'wait';
    const hopMs = (this.hopSize * 1000) / this.sampleRate;
    const hb = n * HIST;
    const pos = this.histPos;
    const now = this.salHist[hb + pos];
    let peak = now;
    let pre = Number.NaN;
    const last = Math.min(this.framesAnalysed, HIST - 1);
    for (let a = 1; a <= last; a++) {
      const v = this.salHist[hb + ((pos - a + HIST) % HIST)];
      // Frames whose window ended before the onset cannot contain the sound.
      if (frameTime - a * hopMs < onsetMs) {
        pre = v;
        break;
      }
      peak = Math.max(peak, v);
    }
    if (peak - now < SHORT_SOUND_DROP_DB) return 'ok';
    if (age < checkMs + SHORT_SOUND_LATE_MS) return 'wait';
    const lost = peak - (now + this.salHist[hb + ((pos - 1 + HIST) % HIST)]) / 2;
    if (lost >= SHORT_SOUND_DEAD_DB) return 'short';
    const height = peak - pre;
    return lost >= SHORT_SOUND_DROP_DB && height > 0 && lost >= SHORT_SOUND_DEAD_SHARE * height ? 'short' : 'ok';
  }

  private startNote(
    n: number,
    onsetMs: number,
    frameTime: number,
    levelDb: number,
    snrDb: number,
    jumpDb: number,
    out: DetectorEvent[],
  ): void {
    const midi = n + PIANO_LOW;
    const inRange = midi >= this.minMidi && midi <= this.maxMidi;
    this.peakDb[n] = levelDb;
    this.lastOnsetMs[n] = onsetMs;
    this.lastEmitMs[n] = frameTime;
    this.lowFrames[n] = 0;
    const expected = this.expected.has(midi);
    this.onsetExpected[n] = expected ? 1 : 0;
    const suppress =
      !inRange ||
      onsetMs < this.ignoreUntilMs ||
      this.currentTimeMs() < this.ignoreUntilMs ||
      this.isAppSound(midi, onsetMs, jumpDb);
    if (suppress) {
      this.active[n] = 2;
      return;
    }
    this.active[n] = 1;
    out.push({ type: 'on', midi, velocity: velocityFromDb(levelDb), timeMs: onsetMs, expected, snrDb });
  }

  /**
   * Find the strongest broadband attack between t0 and t1 (ms). The attack envelope has a
   * resolution of ENV_BIN samples (1.3 ms at 48 kHz).
   */
  private findAttack(t0: number, t1: number): { timeMs: number; riseDb: number } | null {
    const env = this.env;
    const total = env.length;
    if (total < 16) return null;
    const binMs = (ENV_BIN * 1000) / this.sampleRate;
    // Time of the end of the newest envelope bin.
    const tNewest = this.timeOfSample(this.samplesTotal - this.envCount);
    const iFrom = Math.max(8, Math.floor(total - 1 - (tNewest - t0) / binMs));
    const iTo = Math.min(total - 4, Math.ceil(total - 1 - (tNewest - t1) / binMs));
    if (iTo <= iFrom) return null;
    const e = this.envScratch;
    env.readLatest(e, total);
    let best = -Infinity;
    let bestI = -1;
    for (let i = iFrom; i <= iTo; i++) {
      // ~5 ms after vs ~10 ms before.
      const after = (e[i] + e[i + 1] + e[i + 2] + e[i + 3]) / 4;
      let before = 0;
      for (let b = 1; b <= 8; b++) before += e[i - b];
      before /= 8;
      const rise = 10 * Math.log10((after + 1e-14) / (before + 1e-14));
      if (rise > best) {
        best = rise;
        bestI = i;
      }
    }
    if (bestI < 0) return null;
    const timeMs = tNewest - (total - bestI) * binMs;
    return { timeMs, riseDb: best };
  }

  /** Onset time: broadband attack near the salience rise if found, else a window-based estimate. */
  private estimateOnset(riseFrameTime: number, model: NoteModel): number {
    const winMs = (model.lenIn * 1000) / this.sampleRate;
    const delayMs = (model.delayIn * 1000) / this.sampleRate;
    const hopMs = (this.hopSize * 1000) / this.sampleRate;
    const attack = this.findAttack(riseFrameTime - winMs - hopMs - delayMs, riseFrameTime);
    if (attack && attack.riseDb >= 4) return attack.timeMs;
    return riseFrameTime - 0.45 * winMs - delayMs;
  }
}

const SHADOW_NONE = 0;
const SHADOW_EXPECTED = 1;
const SHADOW_UNEXPECTED = 2;
/** Frames (~140 ms) within which a salience rise of >= 6 dB marks a note as freshly struck. */
const FRESH_FRAMES = 6;
const REL_LOWER = 0;
const REL_HIGHER = 1;
const REL_NEAR = 2;
const ONSET_JUMP_DB = 6;
const ONSET_SAL_JUMP_DB = 4;
const RESTRIKE_JUMP_DB = 10;
const RESTRIKE_ATTACK_DB = 4;
/** Attack rise that suffices for a re-strike of a clearly audible note (over its own ringing). */
const RESTRIKE_ATTACK_CLEAR_DB = 2.5;
/** SNR (dB) from which a note counts as clearly audible for re-strike decisions. */
const RESTRIKE_CLEAR_SNR_DB = 28;
/** A residual this far below the raw salience counts as collapsed (see preAttackLevels). */
const PRE_ATTACK_COLLAPSE_DB = 10;
/** With an attack, a clearly audible re-strike may stay this far below the level before the recent dip. */
const RESTRIKE_BELOW_BEFORE_DB = 6;
const RESTRIKE_ATTACK_JUMP_DB = 3;
/** A confirmed re-strike lifts the level this much above the level right before its attack. */
const RESTRIKE_HOLD_DB = 3;
/** Frames after MAX_PENDING_MS during which a pending onset may still be confirmed. */
const PENDING_GRACE_FRAMES = 4;
const OFF_DROP_DB = 12;
/** A note whose raw salience is within this of its peak is not switched off quickly (see track). */
const OFF_SAL_HOLD_DB = 8;
const MAX_PENDING_MS = 220;
/** A note whose last onset is more recent than this needs a new strike to be reported again. */
const RECENT_NOTE_MS = 1500;
const PENDING_NONE = -1e15;
/** Lower notes whose partials include n's partials: n-12 (x2), n-19 (x3), n-24 (x4). */
const EXPLAINER_INTERVALS = [12, 19, 24];
const EXPLAINER_RATIOS = [2, 3, 4];
/** Minimum shareLow of an expected note shadowed by an expected, freshly struck n-12/-19/-24. */
const SHADOW_SHARE_NEED = [0.18, 0.12, 0.06];
/** Notes with analysis windows up to this length (ms) get the short-sound check. */
const SHORT_SOUND_MAX_WIN_MS = 32;
/** The short-sound check looks this long (ms) after the end of the first window holding the onset. */
const SHORT_SOUND_HOLD_MS = 40;
/** A sound still within this (dB) of its peak by then is accepted as a piano note. */
const SHORT_SOUND_DROP_DB = 12;
/** Sounds that fell further are judged again this much later (ms). */
const SHORT_SOUND_LATE_MS = 50;
/** ... and rejected when they lost this much (dB) below their peak, */
const SHORT_SOUND_DEAD_DB = 30;
/** ... or this share of their height above the level before the onset. */
const SHORT_SOUND_DEAD_SHARE = 0.8;
/** Onsets this close (ms) to a rejected short sound belong to it. */
const SHORT_SOUND_SAME_MS = 40;
const GUARD_TAIL_MS = 300;
const GUARD_ATTACK_MS = 350;
const GUARD_STRONG_JUMP_DB = 10;
/** A guard window starts this much before its `from` (timing jitter between the two clocks). */
const GUARD_EARLY_MS = 30;
/** setPlaybackGuard calls whose `from` differs less than this describe the same app attack. */
const GUARD_SAME_ATTACK_MS = 20;
/** Expired guard windows are kept this long (pending onsets are confirmed late). */
const GUARD_KEEP_MS = 1000;
/** At most this many app attacks are remembered per key (a fast repeated note). */
const GUARD_MAX_PER_KEY = 16;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;
}

/** Map a residual salience level (dBFS) to a 0..1 velocity. */
export function velocityFromDb(db: number): number {
  return Math.min(1, Math.max(0.05, (db + 60) / 50));
}
