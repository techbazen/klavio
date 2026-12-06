/**
 * Microphone input: captures the microphone without voice processing, feeds the PCM to the
 * polyphonic PitchDetector (pitchDetect.ts) and emits the notes it hears into an InputHub with
 * source 'mic'.
 *
 * Capture runs in an AudioWorklet (code shipped inline as a Blob URL, so no separate file has to
 * be served) that posts blocks of 512 samples together with their AudioContext frame position.
 * Where AudioWorklet is unavailable or blocked (old WebView, strict CSP) a ScriptProcessorNode is
 * used instead. The analysis itself runs on the main thread in PitchDetector.push(): one ~23 ms
 * hop costs about 1-2 ms on a desktop CPU.
 *
 * Timestamps: every block's AudioContext frame position is mapped to performance.now() time with a
 * minimum-delay filter over (arrival time - frame time), so main-thread jitter does not leak into
 * note timestamps. The capture latency the track reports (MediaTrackSettings.latency) is
 * subtracted; what remains (microphone path, acoustic distance) is what the latency calibration
 * (calibrate.ts) measures.
 *
 * Use the AudioEngine's AudioContext (option `audioContext`) so microphone timestamps and click
 * scheduling share one clock.
 */
import type { InputHub, MicVerifier } from '../core/contracts';
import { MIDI_MAX, MIDI_MIN } from '../core/music';
import { PitchDetector, type DetectorEvent, type PitchDetectorOptions } from './pitchDetect';

export type MicState = 'idle' | 'starting' | 'running' | 'denied' | 'no-device' | 'unsupported' | 'insecure' | 'error';

/** Receives every captured block. The array may be reused afterwards: copy what you keep. */
export type SampleTap = (samples: Float32Array, endTimeMs: number, sampleRate: number) => void;

/** Detector events with their evidence, for diagnostics UIs. */
export type MicEventListener = (e: DetectorEvent) => void;

/** Block size posted by the capture worklet (samples). */
export const MIC_BLOCK = 512;
/** ScriptProcessor fallback buffer size (samples). */
export const SCRIPT_PROCESSOR_BLOCK = 1024;
const WORKLET_NAME = 'klavio-mic-tap';

export function describeMicState(state: MicState): string {
  switch (state) {
    case 'idle':
      return 'The microphone is off.';
    case 'starting':
      return 'Starting the microphone...';
    case 'running':
      return 'Listening.';
    case 'denied':
      return 'Microphone access was blocked. Allow the microphone for this site in the browser settings and try again.';
    case 'no-device':
      return 'No microphone found, or it was disconnected. Check that a microphone is available and try again.';
    case 'unsupported':
      return 'This browser cannot record audio. Use a recent version of Chrome, Edge, Safari or Firefox.';
    case 'insecure':
      return 'The microphone only works on a secure (https) connection.';
    case 'error':
      return 'The microphone could not be started. It may be in use by another app; close that app and try again.';
  }
}

/** Map a getUserMedia / Web Audio error to a MicState. */
export function micErrorState(e: unknown): MicState {
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'no-device';
  if (name === 'NotSupportedError') return 'unsupported';
  return 'error';
}

/** Input level 0..1 for a VU meter from a block RMS in dBFS (-60 dBFS -> 0, -6 dBFS -> 1). */
export function levelFromDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db + 60) / 54));
}

/**
 * Maps AudioContext frame positions to performance.now() milliseconds.
 *
 * Each block arrives on the main thread some (variable) time after its last sample was captured.
 * The smallest observed (arrival - frame time) is the best estimate of the clock offset; it may
 * rise slowly (clock drift) and is re-anchored after a discontinuity (context suspended/resumed,
 * long main-thread stall), detected as an offset jump of more than `resetMs`.
 */
export class BlockClock {
  readonly sampleRate: number;
  private offset = Number.NaN;
  private lastArrival = Number.NaN;
  private readonly risePerMs: number;
  private readonly resetMs: number;

  constructor(sampleRate: number, opts: { driftMsPerSec?: number; resetMs?: number } = {}) {
    if (!(sampleRate > 0)) throw new RangeError('BlockClock: sampleRate must be positive');
    this.sampleRate = sampleRate;
    this.risePerMs = (opts.driftMsPerSec ?? 2) / 1000;
    this.resetMs = opts.resetMs ?? 1000;
  }

  /** performance.now() time (ms) of the sample just after `endFrame`, given the block's arrival time. */
  map(endFrame: number, arrivalMs: number): number {
    const frameMs = (endFrame * 1000) / this.sampleRate;
    const o = arrivalMs - frameMs;
    if (!Number.isFinite(this.offset) || o < this.offset || o - this.offset > this.resetMs) {
      this.offset = o;
    } else {
      const dt = Number.isFinite(this.lastArrival) ? Math.max(0, arrivalMs - this.lastArrival) : 0;
      this.offset = Math.min(o, this.offset + dt * this.risePerMs);
    }
    this.lastArrival = arrivalMs;
    return frameMs + this.offset;
  }

  reset(): void {
    this.offset = Number.NaN;
    this.lastArrival = Number.NaN;
  }
}

/** AudioWorklet processor source: downmixes the input and posts MIC_BLOCK-sample blocks. */
export const MIC_WORKLET_SOURCE = `
class KlavioMicTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.size = o.blockSize > 0 ? o.blockSize | 0 : ${MIC_BLOCK};
    this.buf = new Float32Array(this.size);
    this.fill = 0;
    this.alive = true;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.alive = false; };
  }
  process(inputs) {
    if (!this.alive) return false;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const a = input[0];
    const b = input.length > 1 ? input[1] : null;
    const n = a.length;
    for (let i = 0; i < n; i++) {
      this.buf[this.fill++] = b ? 0.5 * (a[i] + b[i]) : a[i];
      if (this.fill === this.size) {
        const out = this.buf;
        this.port.postMessage({ samples: out, endFrame: currentFrame + i + 1 }, [out.buffer]);
        this.buf = new Float32Array(this.size);
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', KlavioMicTap);
`;

/** Contexts whose audioWorklet already has the tap processor registered. */
const workletLoaded = new WeakMap<BaseAudioContext, Promise<void>>();

function loadWorklet(ctx: AudioContext): Promise<void> {
  let p = workletLoaded.get(ctx);
  if (!p) {
    p = (async () => {
      if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') throw new Error('AudioWorklet unavailable');
      if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('Blob URLs unavailable');
      }
      const url = URL.createObjectURL(new Blob([MIC_WORKLET_SOURCE], { type: 'application/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    })();
    workletLoaded.set(ctx, p);
    // A failed load may succeed later (e.g. after a CSP change in dev); do not cache failures.
    p.catch(() => workletLoaded.delete(ctx));
  }
  return p;
}

export interface MicOptions {
  /** AudioContext to run on (the AudioEngine's), or a getter. Default: a new context per start(). */
  audioContext?: AudioContext | (() => AudioContext | null | undefined) | null;
  /** getUserMedia implementation (tests). Default: navigator.mediaDevices.getUserMedia. */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** Microphone device id (from enumerateDevices). Default: the system default. */
  deviceId?: string;
  /** Detector sensitivity 0 (strict) .. 1 (sensitive). Default 0.5. */
  sensitivity?: number;
  /** Lowest/highest note that may be reported. Default: the whole piano. */
  minMidi?: number;
  maxMidi?: number;
  /** Extra PitchDetector options (a4, hopMs, ...). */
  detector?: Omit<Partial<PitchDetectorOptions>, 'sampleRate'>;
  /** Use the ScriptProcessor capture path even when AudioWorklet is available. */
  forceScriptProcessor?: boolean;
  /** Clock (ms, performance.now() base). */
  now?: () => number;
  /** Secure-context check. Default: window.isSecureContext (true outside a browser). */
  isSecureContext?: () => boolean;
}

/**
 * The microphone note verifier (MicVerifier). Typical use:
 *
 *   const mic = new MicVerifierImpl(hub, { audioContext: () => audio.ctx });
 *   await mic.start();                 // from a user gesture; check mic.state afterwards
 *   mic.setExpected([60, 64, 67]);     // what the practice engine waits for
 *   mic.setPlaybackGuard([60], until); // notes the app itself is playing through the speaker
 *
 * start() never rejects: failures end in state 'denied' / 'no-device' / 'unsupported' /
 * 'insecure' / 'error' with a user-facing `errorMessage`.
 */
export class MicVerifierImpl implements MicVerifier {
  private readonly hub: InputHub | null;
  private readonly opts: MicOptions;
  private readonly now: () => number;
  private _state: MicState = 'idle';
  private _error: string | null = null;
  private _level = 0;
  private sensitivity: number;
  private expected: number[] = [];
  private ignoreUntilMs = -Infinity;
  private guard: { midis: number[]; untilMs: number; fromMs?: number } | null = null;
  private detector: PitchDetector | null = null;
  private clock: BlockClock | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private ownCtx = false;
  private nodes: AudioNode[] = [];
  private workletNode: AudioWorkletNode | null = null;
  private inputLatencyMs = 0;
  private frames = 0;
  private seq = 0;
  private starting: Promise<void> | null = null;
  /** Notes this verifier reported 'on' and not yet 'off' (released on stop). */
  private readonly sounding = new Set<number>();
  private readonly stateListeners = new Set<(s: MicState) => void>();
  private readonly taps = new Set<SampleTap>();
  private readonly eventListeners = new Set<MicEventListener>();

  constructor(hub: InputHub | null, options: MicOptions | number = {}) {
    this.hub = hub;
    this.opts = typeof options === 'number' ? { sensitivity: options } : options;
    this.now = this.opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.sensitivity = clamp01(this.opts.sensitivity ?? 0.5);
  }

  get running(): boolean {
    return this._state === 'running';
  }

  get state(): MicState {
    return this._state;
  }

  /** User-facing explanation of a failure state, null otherwise. */
  get errorMessage(): string | null {
    return this._error;
  }

  /** Smoothed input level 0..1 (about -60 .. -6 dBFS). */
  get level(): number {
    return this._state === 'running' || this.detector ? this._level : 0;
  }

  /** Sample rate of the running capture (0 when stopped). */
  get sampleRate(): number {
    return this.detector?.sampleRate ?? 0;
  }

  /** 'worklet' or 'script-processor' while running, null otherwise. */
  get captureMode(): 'worklet' | 'script-processor' | null {
    if (!this.nodes.length) return null;
    return this.workletNode ? 'worklet' : 'script-processor';
  }

  /** Notes currently reported as sounding. */
  get activeNotes(): number[] {
    return [...this.sounding].sort((a, b) => a - b);
  }

  /** The detector of the running capture (diagnostics); null when stopped. */
  get pitchDetector(): PitchDetector | null {
    return this.detector;
  }

  onState(cb: (s: MicState) => void): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  /** Raw captured audio (calibration, recording). */
  tap(cb: SampleTap): () => void {
    this.taps.add(cb);
    return () => {
      this.taps.delete(cb);
    };
  }

  /** Detector events including their evidence (expected flag, SNR). */
  onDetectorEvent(cb: MicEventListener): () => void {
    this.eventListeners.add(cb);
    return () => {
      this.eventListeners.delete(cb);
    };
  }

  setExpected(midis: number[]): void {
    this.expected = Array.isArray(midis) ? midis.filter((m) => Number.isInteger(m) && m >= MIDI_MIN && m <= MIDI_MAX) : [];
    this.detector?.setExpected(this.expected);
  }

  setSensitivity(s: number): void {
    this.sensitivity = clamp01(Number.isFinite(s) ? s : 0.5);
    this.detector?.setSensitivity(this.sensitivity);
  }

  getSensitivity(): number {
    return this.sensitivity;
  }

  /** Ignore everything heard before this performance.now() time (count-in clicks, UI sounds). */
  setIgnoreUntil(timeMs: number): void {
    if (!Number.isFinite(timeMs)) return;
    this.ignoreUntilMs = timeMs;
    this.detector?.setIgnoreUntil(timeMs);
  }

  /** Alias of setIgnoreUntil (name used by the settings UI). */
  ignoreUntil(timeMs: number): void {
    this.setIgnoreUntil(timeMs);
  }

  /**
   * Notes the app itself plays through the speaker between fromMs (default now) and untilMs:
   * they are only reported when a clearly stronger, separate strike is heard.
   */
  setPlaybackGuard(midis: Iterable<number>, untilMs: number, fromMs?: number): void {
    const list = [...midis].filter((m) => Number.isInteger(m));
    if (!Number.isFinite(untilMs)) return;
    this.guard = { midis: list, untilMs, fromMs };
    this.detector?.setPlaybackGuard(list, untilMs, fromMs);
  }

  clearPlaybackGuard(): void {
    this.guard = null;
    this.detector?.clearPlaybackGuard();
  }

  start(): Promise<void> {
    if (this._state === 'running') return Promise.resolve();
    if (this.starting) return this.starting;
    const seq = ++this.seq;
    const p = this.doStart(seq).finally(() => {
      if (this.starting === p) this.starting = null;
    });
    this.starting = p;
    return p;
  }

  stop(): void {
    this.seq++;
    this.starting = null;
    this.teardown();
    if (this._state === 'running' || this._state === 'starting') this.setState('idle', null);
  }

  /**
   * Analyse samples directly (tests, offline analysis, custom capture). Uses the running
   * detector, or creates one at `sampleRate` when not running. Returns the detector events
   * (which are also emitted to the hub).
   */
  ingest(samples: Float32Array, endTimeMs: number, sampleRate = this.detector?.sampleRate ?? 48000): DetectorEvent[] {
    if (!this.detector || this.detector.sampleRate !== sampleRate) this.detector = this.createDetector(sampleRate);
    return this.processBlock(samples, endTimeMs, sampleRate);
  }

  // ------------------------------------------------------------------ internals

  private createDetector(sampleRate: number): PitchDetector {
    const d = new PitchDetector({
      ...this.opts.detector,
      sampleRate,
      sensitivity: this.sensitivity,
      minMidi: this.opts.minMidi,
      maxMidi: this.opts.maxMidi,
    });
    d.setExpected(this.expected);
    if (Number.isFinite(this.ignoreUntilMs)) d.setIgnoreUntil(this.ignoreUntilMs);
    if (this.guard) d.setPlaybackGuard(this.guard.midis, this.guard.untilMs, this.guard.fromMs);
    return d;
  }

  private async doStart(seq: number): Promise<void> {
    const secure = this.opts.isSecureContext
      ? this.opts.isSecureContext()
      : typeof window === 'undefined' || window.isSecureContext !== false;
    if (!secure) return this.setState('insecure', describeMicState('insecure'));
    const gum =
      this.opts.getUserMedia ??
      (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
        ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
        : null);
    if (!gum) return this.setState('unsupported', describeMicState('unsupported'));
    this.setState('starting', null);

    // Resume (or create) the context first: start() is normally called from a user gesture and
    // some browsers only allow unlocking audio synchronously inside it.
    let ctx: AudioContext | null = null;
    let own = false;
    try {
      ctx = this.resolveContext();
      if (!ctx) {
        ctx = createAudioContext();
        own = true;
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    } catch (e) {
      console.error('[mic] no AudioContext', e);
      if (seq === this.seq) this.setState('unsupported', describeMicState('unsupported'));
      return;
    }

    let stream: MediaStream;
    try {
      const audio: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 1 },
      };
      if (this.opts.deviceId) audio.deviceId = { exact: this.opts.deviceId };
      stream = await gum({ audio, video: false });
    } catch (e) {
      if (own) void ctx.close().catch(() => undefined);
      if (seq === this.seq) {
        const st = micErrorState(e);
        this.setState(st, describeMicState(st));
      }
      return;
    }
    if (seq !== this.seq) {
      stopStream(stream);
      if (own) void ctx.close().catch(() => undefined);
      return;
    }

    try {
      if (ctx.state === 'closed') throw Object.assign(new Error('AudioContext is closed'), { name: 'InvalidStateError' });
      if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
      const source = ctx.createMediaStreamSource(stream);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      // Registered right away so an aborted start disconnects them.
      this.nodes = [source, sink];
      const sr = ctx.sampleRate;
      this.detector = this.createDetector(sr);
      this.clock = new BlockClock(sr);
      this.frames = 0;
      this.inputLatencyMs = trackLatencyMs(stream);

      let worklet: AudioWorkletNode | null = null;
      if (!this.opts.forceScriptProcessor && typeof AudioWorkletNode !== 'undefined') {
        try {
          await loadWorklet(ctx);
          if (seq !== this.seq) throw new StaleStart();
          worklet = new AudioWorkletNode(ctx, WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { blockSize: MIC_BLOCK },
          });
        } catch (e) {
          if (e instanceof StaleStart) throw e;
          console.warn('[mic] AudioWorklet unavailable, using ScriptProcessor', e);
          worklet = null;
        }
      }
      if (seq !== this.seq) {
        worklet?.port.postMessage('stop');
        throw new StaleStart();
      }

      if (worklet) {
        const node = worklet;
        node.port.onmessage = (ev: MessageEvent) => {
          if (this.workletNode !== node) return;
          const data = ev.data as { samples?: Float32Array; endFrame?: number } | null;
          if (!data || !(data.samples instanceof Float32Array) || !Number.isFinite(data.endFrame)) return;
          this.onCapturedBlock(data.samples, data.endFrame as number, sr);
        };
        source.connect(node);
        node.connect(sink);
        this.workletNode = node;
        this.nodes = [source, node, sink];
      } else {
        const proc = ctx.createScriptProcessor(SCRIPT_PROCESSOR_BLOCK, 1, 1);
        proc.onaudioprocess = (ev: AudioProcessingEvent) => {
          if (!this.nodes.includes(proc)) return;
          const data = ev.inputBuffer.getChannelData(0);
          this.frames += data.length;
          // Copy: the browser reuses the buffer.
          this.onCapturedBlock(new Float32Array(data), this.frames, sr);
        };
        source.connect(proc);
        proc.connect(sink);
        this.nodes = [source, proc, sink];
      }

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (this.stream !== stream) return;
          this.teardown();
          this.setState('no-device', describeMicState('no-device'));
        };
      }
      this.stream = stream;
      this.ctx = ctx;
      this.ownCtx = own;
      this._level = 0;
      this.setState('running', null);
    } catch (e) {
      const stale = e instanceof StaleStart || seq !== this.seq;
      this.disconnectNodes();
      stopStream(stream);
      if (own) void ctx.close().catch(() => undefined);
      this.detector = null;
      this.clock = null;
      if (stale) return;
      console.error('[mic] start failed', e);
      const st = micErrorState(e) === 'unsupported' ? 'unsupported' : 'error';
      this.setState(st, describeMicState(st));
    }
  }

  private resolveContext(): AudioContext | null {
    const c = this.opts.audioContext;
    const ctx = typeof c === 'function' ? c() : c;
    if (ctx && ctx.state !== 'closed') return ctx;
    return null;
  }

  private onCapturedBlock(samples: Float32Array, endFrame: number, sr: number): void {
    const clock = this.clock;
    if (!clock) return;
    const endMs = clock.map(endFrame, this.now()) - this.inputLatencyMs;
    try {
      this.processBlock(samples, endMs, sr);
    } catch (err) {
      console.error('[mic] analysis failed', err);
    }
  }

  private processBlock(samples: Float32Array, endTimeMs: number, sr: number): DetectorEvent[] {
    // Level meter: fast attack, ~150 ms release.
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      sum += Number.isFinite(v) ? v * v : 0;
    }
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    const target = levelFromDb(20 * Math.log10(rms + 1e-9));
    const blockMs = (samples.length * 1000) / sr;
    const k = Math.exp(-blockMs / 150);
    this._level = target > this._level ? target : this._level * k + target * (1 - k);

    for (const t of [...this.taps]) {
      try {
        t(samples, endTimeMs, sr);
      } catch (err) {
        console.error('[mic] tap failed', err);
      }
    }
    const detector = this.detector;
    if (!detector) return [];
    const events = detector.push(samples, endTimeMs);
    for (const e of events) {
      if (e.type === 'on') this.sounding.add(e.midi);
      else if (!this.sounding.delete(e.midi)) continue;
      for (const l of [...this.eventListeners]) {
        try {
          l(e);
        } catch (err) {
          console.error('[mic] event listener failed', err);
        }
      }
      this.hub?.emit({ type: e.type, midi: e.midi, velocity: e.velocity, timeMs: e.timeMs, source: 'mic' });
    }
    return events;
  }

  private disconnectNodes(): void {
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage('stop');
        this.workletNode.port.onmessage = null;
      } catch {
        /* port closed */
      }
    }
    for (const n of this.nodes) {
      try {
        if ('onaudioprocess' in n) (n as ScriptProcessorNode).onaudioprocess = null;
        n.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.nodes = [];
    this.workletNode = null;
  }

  private teardown(): void {
    if (this.sounding.size && this.hub) {
      const t = this.now();
      for (const midi of [...this.sounding]) {
        this.hub.emit({ type: 'off', midi, velocity: 0, timeMs: t, source: 'mic' });
      }
    }
    this.sounding.clear();
    this.disconnectNodes();
    if (this.stream) stopStream(this.stream);
    this.stream = null;
    if (this.ownCtx && this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
    this.ownCtx = false;
    this.detector = null;
    this.clock = null;
    this._level = 0;
  }

  private setState(s: MicState, error: string | null): void {
    this._error = error;
    if (s === this._state) return;
    this._state = s;
    for (const l of [...this.stateListeners]) {
      try {
        l(s);
      } catch (err) {
        console.error('[mic] state listener failed', err);
      }
    }
  }
}

class StaleStart extends Error {}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function stopStream(stream: MediaStream): void {
  try {
    for (const t of stream.getTracks()) t.stop();
  } catch {
    /* ignore */
  }
}

/** Capture latency reported by the track (Chrome), in ms, clamped to 0..200. */
function trackLatencyMs(stream: MediaStream): number {
  try {
    const track = stream.getAudioTracks()[0];
    const s = track?.getSettings?.() as (MediaTrackSettings & { latency?: number }) | undefined;
    const l = s?.latency;
    return typeof l === 'number' && Number.isFinite(l) && l > 0 ? Math.min(200, l * 1000) : 0;
  } catch {
    return 0;
  }
}

function createAudioContext(): AudioContext {
  const w = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const AC = w.AudioContext ?? w.webkitAudioContext;
  if (!AC) throw Object.assign(new Error('Web Audio unavailable'), { name: 'NotSupportedError' });
  return new AC({ latencyHint: 'interactive' });
}
