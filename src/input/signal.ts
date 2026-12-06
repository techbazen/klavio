/**
 * Small, allocation-free DSP building blocks for the microphone pipeline. Pure TypeScript, no DOM.
 */

/** Fixed-capacity ring buffer of float samples that keeps the most recent `capacity` samples. */
export class RingBuffer {
  readonly capacity: number;
  private readonly data: Float32Array;
  private writePos = 0;
  /** Total number of samples ever written. */
  private written = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new RangeError('RingBuffer: capacity must be a positive integer');
    this.capacity = capacity;
    this.data = new Float32Array(capacity);
  }

  get totalWritten(): number {
    return this.written;
  }

  /** Number of valid samples currently stored (<= capacity). */
  get length(): number {
    return Math.min(this.written, this.capacity);
  }

  push(samples: ArrayLike<number>, start = 0, end = samples.length): void {
    const cap = this.capacity;
    let n = end - start;
    if (n <= 0) return;
    if (n > cap) {
      // Only the newest `cap` samples can survive.
      start = end - cap;
      this.written += n - cap;
      n = cap;
    }
    let w = this.writePos;
    const d = this.data;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      d[w] = Number.isFinite(v) ? v : 0;
      w++;
      if (w === cap) w = 0;
    }
    this.writePos = w;
    this.written += n;
  }

  pushOne(v: number): void {
    this.data[this.writePos] = Number.isFinite(v) ? v : 0;
    this.writePos = this.writePos + 1 === this.capacity ? 0 : this.writePos + 1;
    this.written++;
  }

  /**
   * Copy the newest `len` samples, ending `delay` samples before the newest one, into dst[0..len).
   * Samples older than the buffer content (or never written) read as 0.
   */
  readLatest(dst: Float32Array | Float64Array, len: number, delay = 0): void {
    const cap = this.capacity;
    const avail = this.length;
    // Index (relative to newest = avail-1) of the first sample to copy.
    let missing = 0;
    let first = avail - delay - len;
    if (first < 0) {
      missing = Math.min(len, -first);
      first = 0;
    }
    for (let i = 0; i < missing; i++) dst[i] = 0;
    const count = len - missing;
    if (count <= 0) return;
    // Physical index of the oldest stored sample.
    const oldest = this.written >= cap ? this.writePos : 0;
    let r = (oldest + first) % cap;
    const d = this.data;
    for (let i = 0; i < count; i++) {
      dst[missing + i] = d[r];
      r++;
      if (r === cap) r = 0;
    }
  }

  clear(): void {
    this.data.fill(0);
    this.writePos = 0;
    this.written = 0;
  }
}

/** Zeroth-order modified Bessel function of the first kind (for the Kaiser window). */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 50; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/**
 * Design a half-band low-pass FIR (cutoff fs/4) with a Kaiser window. Returns the full symmetric
 * impulse response of length 2*half+1 (half must be odd so the outermost taps are non-zero).
 * Every even-offset tap except the centre is exactly zero.
 */
export function designHalfband(half = 19, beta = 5.65): Float64Array {
  const len = 2 * half + 1;
  const h = new Float64Array(len);
  const i0b = besselI0(beta);
  for (let i = 0; i < len; i++) {
    const k = i - half;
    let ideal: number;
    if (k === 0) ideal = 0.5;
    else if (k % 2 === 0) ideal = 0;
    else ideal = Math.sin((Math.PI * k) / 2) / (Math.PI * k);
    const r = k / half;
    const w = besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0b;
    h[i] = ideal * w;
  }
  // Normalise DC gain to exactly 1.
  let sum = 0;
  for (let i = 0; i < len; i++) sum += h[i];
  for (let i = 0; i < len; i++) h[i] /= sum;
  return h;
}

/**
 * Streaming decimate-by-2 with a half-band FIR. Output sample j corresponds to input sample 2j
 * delayed by `half` input samples (linear phase): group delay = half input samples.
 */
export class HalfbandDecimator {
  readonly half: number;
  private readonly centre: number;
  /** Non-zero odd-offset taps: coeff[i] applies to x[n-half+(2i+1)] and x[n+half-(2i+1)]... */
  private readonly pairCoeffs: Float64Array;
  private readonly hist: Float64Array;
  private histPos = 0;
  private phase = 0;

  constructor(half = 19, beta = 5.65) {
    if (half % 2 === 0) throw new RangeError('HalfbandDecimator: half must be odd');
    const h = designHalfband(half, beta);
    this.half = half;
    this.centre = h[half];
    const pairs: number[] = [];
    for (let k = 1; k <= half; k += 2) pairs.push(h[half + k]);
    this.pairCoeffs = Float64Array.from(pairs);
    // Circular history of 2*half+1 samples, doubled to avoid modulo in the inner loop.
    this.hist = new Float64Array(2 * (2 * half + 1));
  }

  /** Group delay in input samples. */
  get delay(): number {
    return this.half;
  }

  /**
   * Process input samples, writing decimated samples into `out` (must hold ceil(n/2)+1 values).
   * Returns the number of output samples written.
   */
  process(input: ArrayLike<number>, out: Float32Array | Float64Array, start = 0, end = input.length): number {
    const N = 2 * this.half + 1;
    const hist = this.hist;
    const pc = this.pairCoeffs;
    const half = this.half;
    let pos = this.histPos;
    let produced = 0;
    for (let i = start; i < end; i++) {
      const v = input[i];
      const x = Number.isFinite(v) ? v : 0;
      hist[pos] = x;
      hist[pos + N] = x;
      pos++;
      if (pos === N) pos = 0;
      this.phase ^= 1;
      if (this.phase === 1) {
        // Newest sample is at pos-1; window spans hist[pos .. pos+N-1] (oldest..newest).
        const base = pos;
        let acc = this.centre * hist[base + half];
        for (let p = 0; p < pc.length; p++) {
          const k = 2 * p + 1;
          acc += pc[p] * (hist[base + half - k] + hist[base + half + k]);
        }
        out[produced++] = acc;
      }
    }
    this.histPos = pos;
    return produced;
  }

  reset(): void {
    this.hist.fill(0);
    this.histPos = 0;
    this.phase = 0;
  }
}

const hannCache = new Map<number, Float64Array>();

/** Periodic-symmetric Hann window of length n (cached; do not mutate). */
export function hannWindow(n: number): Float64Array {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
    hannCache.set(n, w);
  }
  return w;
}

/**
 * Normalised magnitude response of a Hann window at an offset of `bins` DFT bins from the centre
 * (1 at 0, -6 dB at 1 bin, 0 from 2 bins on apart from small side lobes).
 */
export function hannResponse(bins: number): number {
  const x = Math.abs(bins);
  if (x < 1e-9) return 1;
  if (Math.abs(x - 1) < 1e-9) return 0.5;
  const px = Math.PI * x;
  return Math.abs(Math.sin(px) / (px * (1 - x * x)));
}

/**
 * Goertzel power at normalised angular frequency `omega` (radians/sample) of x[0..len).
 * Returns |X(omega)|^2 (unnormalised).
 */
export function goertzelPower(x: Float64Array | Float32Array, len: number, omega: number): number {
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < len; i++) {
    const s = x[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/** Median of the first n values (does not modify `values`; uses scratch when large enough). */
export function median(values: ArrayLike<number>, n = values.length, scratch?: Float64Array): number {
  return percentile(values, 0.5, n, scratch);
}

/**
 * Linear-interpolated percentile (q in 0..1) of the first n values. Does not modify `values`.
 */
export function percentile(values: ArrayLike<number>, q: number, n = values.length, scratch?: Float64Array): number {
  if (n <= 0) return 0;
  const a = scratch && scratch.length >= n ? scratch : new Float64Array(n);
  for (let i = 0; i < n; i++) a[i] = values[i];
  const sub = a.subarray(0, n);
  sub.sort();
  const pos = Math.min(1, Math.max(0, q)) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  return sub[lo] + (sub[hi] - sub[lo]) * (pos - lo);
}

export function toDb(amplitude: number, floor = 1e-12): number {
  return 20 * Math.log10(Math.max(amplitude, floor));
}

export function fromDb(db: number): number {
  return Math.pow(10, db / 20);
}
