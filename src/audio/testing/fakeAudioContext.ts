/**
 * Minimal in-memory stand-in for the Web Audio API, used only by unit tests (node has no
 * AudioContext). It records the node graph, parameter automation and start/stop calls so
 * tests can assert on scheduling without producing sound. Not bundled: nothing in the app
 * imports it.
 */

export interface ParamEvent {
  type: 'set' | 'linear' | 'exp' | 'target' | 'cancel';
  value: number;
  time: number;
  tau?: number;
}

export class FakeParam {
  value: number;
  events: ParamEvent[] = [];
  constructor(value = 0) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number): this {
    this.check(value, time);
    this.events.push({ type: 'set', value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.check(value, time);
    this.events.push({ type: 'linear', value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number): this {
    this.check(value, time);
    if (value === 0) throw new RangeError('exponential ramp to 0');
    this.events.push({ type: 'exp', value, time });
    return this;
  }
  setTargetAtTime(value: number, time: number, tau: number): this {
    this.check(value, time);
    this.events.push({ type: 'target', value, time, tau });
    return this;
  }
  cancelScheduledValues(time: number): this {
    this.events.push({ type: 'cancel', value: NaN, time });
    return this;
  }
  /** Events that are still scheduled (after applying cancellations in call order). */
  get scheduled(): ParamEvent[] {
    let out: ParamEvent[] = [];
    for (const e of this.events) {
      if (e.type === 'cancel') out = out.filter((x) => x.time < e.time);
      else out.push(e);
    }
    return out;
  }
  private check(value: number, time: number): void {
    if (!Number.isFinite(value) || !Number.isFinite(time)) throw new TypeError(`non-finite automation ${value}@${time}`);
  }
}

export class FakeNode {
  /** Current connections. */
  readonly outputs: FakeNode[] = [];
  /** Every connection ever made (kept after disconnect, for assertions). */
  readonly history: FakeNode[] = [];
  disconnected = false;
  constructor(readonly ctx: FakeAudioContext, readonly kind: string) {
    ctx.nodes.push(this);
  }
  connect<T>(dest: T): T {
    this.outputs.push(dest as unknown as FakeNode);
    this.history.push(dest as unknown as FakeNode);
    this.disconnected = false;
    return dest;
  }
  disconnect(): void {
    this.outputs.length = 0;
    this.disconnected = true;
  }
}

export class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1);
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'gain');
  }
}

export class FakeBiquad extends FakeNode {
  type = 'lowpass';
  readonly frequency = new FakeParam(350);
  readonly Q = new FakeParam(1);
  readonly gain = new FakeParam(0);
  readonly detune = new FakeParam(0);
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'biquad');
  }
}

export class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam(-24);
  readonly knee = new FakeParam(30);
  readonly ratio = new FakeParam(12);
  readonly attack = new FakeParam(0.003);
  readonly release = new FakeParam(0.25);
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'compressor');
  }
}

export class FakeConvolver extends FakeNode {
  buffer: FakeAudioBuffer | null = null;
  normalize = true;
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'convolver');
  }
}

export class FakeAudioBuffer {
  private readonly data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    if (!(numberOfChannels >= 1) || !(length >= 1)) throw new RangeError('NotSupportedError: empty buffer');
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData(c: number): Float32Array {
    const d = this.data[c];
    if (!d) throw new RangeError(`no channel ${c}`);
    return d;
  }
  copyToChannel(src: Float32Array, c: number, offset = 0): void {
    this.getChannelData(c).set(src, offset);
  }
}

abstract class FakeScheduled extends FakeNode {
  startedAt: number | null = null;
  stopCalls: number[] = [];
  ended = false;
  onended: (() => void) | null = null;
  start(when = 0): void {
    if (this.startedAt !== null) throw new Error('InvalidStateError: start called twice');
    this.startedAt = when;
  }
  stop(when = 0): void {
    if (this.startedAt === null) throw new Error('InvalidStateError: stop before start');
    this.stopCalls.push(when);
  }
  /** Effective stop time (last stop() call wins), or Infinity. */
  get stopTime(): number {
    return this.stopCalls.length ? this.stopCalls[this.stopCalls.length - 1] : Infinity;
  }
  abstract naturalEnd(): number;
  endTime(): number {
    if (this.startedAt === null) return Infinity;
    return Math.min(this.stopTime, this.naturalEnd());
  }
}

export class FakeBufferSource extends FakeScheduled {
  buffer: FakeAudioBuffer | null = null;
  readonly playbackRate = new FakeParam(1);
  readonly detune = new FakeParam(0);
  loop = false;
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'bufferSource');
  }
  naturalEnd(): number {
    if (this.startedAt === null || !this.buffer) return Infinity;
    return this.startedAt + this.buffer.duration / (this.playbackRate.value || 1);
  }
}

export class FakeOscillator extends FakeScheduled {
  type = 'sine';
  readonly frequency = new FakeParam(440);
  readonly detune = new FakeParam(0);
  wave: unknown = null;
  constructor(ctx: FakeAudioContext) {
    super(ctx, 'oscillator');
  }
  setPeriodicWave(w: unknown): void {
    this.wave = w;
    this.type = 'custom';
  }
  naturalEnd(): number {
    return Infinity;
  }
}

export class FakeAudioContext {
  currentTime = 0;
  sampleRate: number;
  state: AudioContextState;
  baseLatency = 0.005;
  outputLatency = 0.02;
  readonly nodes: FakeNode[] = [];
  readonly destination: FakeNode;
  resumeCalls = 0;
  closed = false;
  /** Set to make resume() hang (simulates a browser refusing without a gesture). */
  resumeHangs = false;
  /**
   * Emulate Chromium's autoplay policy: while `requireActivation` is set and `userActivation`
   * is false, resume() returns a promise that stays pending (the context stays suspended) and
   * the browser never retries by itself. A later resume() made with activation starts the
   * context and settles every pending call.
   */
  requireActivation = false;
  userActivation = false;
  private readonly pendingResumes: Array<() => void> = [];
  /** Override to customize decoding (default: a synthetic 2 s stereo piano-ish tone). */
  decodeImpl: (data: ArrayBuffer) => FakeAudioBuffer;
  /** Assign to emulate AudioContext.getOutputTimestamp(). */
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };

  constructor(opts: { sampleRate?: number; state?: AudioContextState } = {}) {
    this.sampleRate = opts.sampleRate ?? 48000;
    this.state = opts.state ?? 'suspended';
    this.destination = new FakeNode(this, 'destination');
    // Decoding never mutates its result in the engine, so one synthetic buffer can be shared.
    let cached: FakeAudioBuffer | null = null;
    this.decodeImpl = () => (cached ??= syntheticSample(this.sampleRate, 2, 0.01));
  }

  createGain(): FakeGain {
    return new FakeGain(this);
  }
  createBiquadFilter(): FakeBiquad {
    return new FakeBiquad(this);
  }
  createDynamicsCompressor(): FakeCompressor {
    return new FakeCompressor(this);
  }
  createConvolver(): FakeConvolver {
    return new FakeConvolver(this);
  }
  createBufferSource(): FakeBufferSource {
    return new FakeBufferSource(this);
  }
  createOscillator(): FakeOscillator {
    return new FakeOscillator(this);
  }
  createPeriodicWave(real: ArrayLike<number>, imag: ArrayLike<number>): { real: number[]; imag: number[] } {
    if (real.length !== imag.length || real.length < 2) throw new Error('IndexSizeError');
    return { real: Array.from(real), imag: Array.from(imag) };
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate);
  }
  decodeAudioData(
    data: ArrayBuffer,
    ok?: (b: FakeAudioBuffer) => void,
    fail?: (e: unknown) => void,
  ): Promise<FakeAudioBuffer> {
    try {
      const b = this.decodeImpl(data);
      ok?.(b);
      return Promise.resolve(b);
    } catch (e) {
      fail?.(e);
      return Promise.reject(e);
    }
  }
  resume(): Promise<void> {
    this.resumeCalls++;
    if (this.state === 'closed') return Promise.reject(new Error('InvalidStateError: closed'));
    if (this.resumeHangs) return new Promise<void>(() => undefined);
    if (this.requireActivation && !this.userActivation) {
      return new Promise<void>((resolve) => this.pendingResumes.push(resolve));
    }
    this.state = 'running';
    for (const r of this.pendingResumes.splice(0)) r();
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    this.closed = true;
    return Promise.resolve();
  }
  addEventListener(): void {}
  removeEventListener(): void {}

  /** Advance the clock and fire `onended` of every source that finished by then. */
  advance(sec: number): void {
    this.currentTime += sec;
    for (const n of this.nodes) {
      if (n instanceof FakeScheduled && !n.ended && n.endTime() <= this.currentTime) {
        n.ended = true;
        n.onended?.();
      }
    }
  }

  ofKind<T extends FakeNode>(ctor: new (...args: never[]) => T): T[] {
    return this.nodes.filter((n): n is T => n instanceof ctor);
  }

  /** Cast for APIs typed with the real AudioContext. */
  asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

/** A decaying stereo tone with `silenceSec` of leading silence (like a real sample file). */
export function syntheticSample(sampleRate: number, seconds: number, silenceSec: number, freq = 261.63): FakeAudioBuffer {
  const len = Math.max(1, Math.round(seconds * sampleRate));
  const b = new FakeAudioBuffer(2, len, sampleRate);
  const start = Math.round(silenceSec * sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = start; i < len; i++) {
      const t = (i - start) / sampleRate;
      d[i] = 0.4 * Math.sin(2 * Math.PI * freq * t) * Math.exp(-t / 0.8);
    }
  }
  return b;
}
