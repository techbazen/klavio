/**
 * Klavio audio engine: sampled grand piano (Salamander), metronome and UI sounds on the Web
 * Audio API. Implements `AudioEngine` from core/contracts.
 *
 * Signal chain
 *   voice:  source(s) -> lowpass (velocity brightness) -> gain (envelope) -> pianoBus
 *   pianoBus -> master                                 (dry)
 *   pianoBus -> reverbSend (0.12) -> convolver -> master (wet, procedural small room)
 *   metronomeBus -> master,  sfxBus -> master
 *   master -> DynamicsCompressor (limiter) -> destination
 *
 * Clocks: methods taking `when` use AudioContext time. The practice engine works in
 * performance time (performance.now()/1000); `schedulePerf` / `clickPerf` convert with
 * `perfToAudioTime`, which also compensates the output latency where the browser reports it.
 *
 * All tuning curves and bookkeeping live in pure modules (curves, samples, voices, envelope,
 * timebase, synth, impulse, loader) that are unit-tested in node; this file only wires them
 * to Web Audio nodes.
 */
import type { AudioEngine } from '../core/contracts';
import { midiToFreq } from '../core/music';
import { DEFAULT_SETTINGS } from '../core/types';
import {
  ATTACK_SEC,
  MAX_POLYPHONY,
  PANIC_FADE_SEC,
  RELEASE_FLOOR,
  RESTRIKE_FADE_SEC,
  STEAL_FADE_SEC,
  brightnessCutoff,
  clamp01,
  releaseTime,
  velocityToGain,
  volumeToGain,
} from './curves';
import { ParamEnvelope } from './envelope';
import { renderImpulseResponse } from './impulse';
import { loadProgressively, type ProgressiveLoad } from './loader';
import {
  SAMPLE_SLOTS,
  chooseVoiceSource,
  copyTrimmed,
  findOnset,
  maxSampleSeconds,
  planSampleTrim,
  sampleLoadOrder,
  type SampleSlot,
} from './samples';
import { SFX_KINDS, pianoWaveHarmonics, renderClick, renderSfx, synthVoiceShape, type SfxKind } from './synth';
import { perfToAudioTime, planScheduledClick, planScheduledNote } from './timebase';
import { VoiceTracker, type Voice } from './voices';

export { perfToAudioTime } from './timebase';
export type { SfxKind } from './synth';

// ------------------------------------------------------------------ tuning constants

/** Send level of the piano into the convolution reverb. */
export const REVERB_WET = 0.12;
/**
 * Make-up gain on every piano voice. The Salamander samples peak at only ~0.3-0.4 and a
 * tablet speaker needs the level; chords are caught by the limiter.
 */
export const VOICE_TRIM = 1.5;
/** Level of the UI sound bus (sfx must never be louder than the music). */
export const SFX_LEVEL = 0.5;
/** ready() resolves at the latest after this, even if the middle register is still loading. */
export const READY_TIMEOUT_MS = 15000;
/** Per-attempt timeout for fetching (and separately decoding) one sample. */
export const FETCH_TIMEOUT_MS = 20000;
/** Shortest sounding time of any note (a key tapped and released at once still sounds). */
export const MIN_NOTE_SEC = 0.03;
/** Sources are stopped this long after their gain reached silence. */
const STOP_MARGIN_SEC = 0.02;
/** Voices are disconnected this long after their computed end (render-quantum safety). */
const PRUNE_MARGIN_SEC = 0.05;
/** ctx.resume() can hang forever on some devices when not allowed; don't wait longer. */
const RESUME_TIMEOUT_MS = 3000;
/**
 * While a gesture-initiated resume is still pending, sound requested within this many seconds
 * of that gesture is queued (it is the tap that unlocks audio, heard as soon as the context
 * starts). Anything later is dropped: on the frozen clock it would all burst out at once.
 */
const UNLOCK_GRACE_SEC = 1;
/** The same UI sound is not retriggered within this interval. */
const SFX_DEBOUNCE_SEC = 0.03;
/** Smoothing time constant for volume changes (avoids zipper noise). */
const VOLUME_SMOOTHING_SEC = 0.015;
/** Butterworth-like low-pass (Web Audio interprets lowpass Q in dB): no resonance peak. */
const VOICE_FILTER_Q_DB = -3;

const GESTURE_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'mousedown', 'keydown'] as const;

// ------------------------------------------------------------------ public types

export interface KlavioAudioEngine extends AudioEngine {
  /** Play a complete note at a performance-time instant (performance.now()/1000 seconds). */
  schedulePerf(midi: number, velocity: number, durationSec: number, perfSec: number): void;
  /** Metronome click at a performance-time instant (performance.now()/1000 seconds). */
  clickPerf(accent: boolean, perfSec: number): void;
  /** Convert performance-time seconds to this engine's AudioContext time. */
  toAudioTime(perfSec: number): number;
  /**
   * Withdraw notes (and optionally clicks) that were scheduled to start at or after `fromPerfSec`
   * (performance.now()/1000 seconds). `midis` limits it to those keys; clicks are withdrawn only
   * when `clicks` is true. Used when the practice engine re-times or cancels its lookahead.
   */
  cancelScheduledPerf(fromPerfSec: number, opts?: { midis?: Iterable<number>; clicks?: boolean }): void;
  /** Subscribe to sample loading progress (0..1). Returns an unsubscribe function. */
  onLoadProgress(listener: (progress: number) => void): () => void;
  /** 'uninitialized' until the AudioContext exists, 'unsupported' without Web Audio. */
  readonly state: AudioContextState | 'uninitialized' | 'unsupported';
  /** Piano voices currently counting against the polyphony limit. */
  readonly activeVoices: number;
  readonly sustain: boolean;
  /** Close the AudioContext and remove all listeners. The engine is unusable afterwards. */
  dispose(): Promise<void>;
}

/** Visibility-reporting event target (the document). */
export type VisibilityHost = EventTarget & { readonly visibilityState?: DocumentVisibilityState | string };

export interface AudioEngineOptions {
  /** Factory for the AudioContext (tests inject a fake). Default: AudioContext({latencyHint:'interactive'}). */
  createContext?: () => AudioContext;
  /** Fetch one sample file. Default: fetch() with a timeout. */
  fetchSample?: (url: string) => Promise<ArrayBuffer>;
  /** URL of a sample by base name ("Ds3"). Default: samples/piano/<name>.mp3 relative to document.baseURI. */
  sampleUrl?: (name: string) => string;
  /** Current performance time in seconds. Default: performance.now()/1000. */
  perfNow?: () => number;
  /** Target for user-gesture unlock listeners. Default: window (null disables). */
  gestureTarget?: EventTarget | null;
  /** Target for visibilitychange handling. Default: document (null disables). */
  visibilityTarget?: VisibilityHost | null;
  /** Samples loaded in parallel. Default 4. */
  loadConcurrency?: number;
  /** Delay before retrying a failed sample. Default 500 ms. */
  retryDelayMs?: number;
  /** Upper bound for ready(). Default READY_TIMEOUT_MS. */
  readyTimeoutMs?: number;
  /** Per-attempt timeout for fetching (and separately decoding) one sample. Default FETCH_TIMEOUT_MS. */
  fetchTimeoutMs?: number;
  /** Polyphony limit. Default MAX_POLYPHONY (64). */
  polyphony?: number;
  /** Start loading samples as soon as the AudioContext exists. Default true. */
  loadSamples?: boolean;
}

// ------------------------------------------------------------------ internals

interface Graph {
  master: GainNode;
  limiter: DynamicsCompressorNode;
  piano: GainNode;
  metronome: GainNode;
  sfx: GainNode;
  /** Null when the convolver could not be created (reverb is optional). */
  reverbSend: GainNode | null;
}

interface VoiceNodes {
  sources: AudioScheduledSourceNode[];
  filter: BiquadFilterNode;
  gain: GainNode;
  env: ParamEnvelope;
  /** Currently scheduled stop time of the sources (Infinity = play to the buffer end). */
  stopAt: number;
  disposed: boolean;
  synth: boolean;
}

interface PendingClick {
  src: AudioBufferSourceNode;
  start: number;
  end: number;
}

function nowPerfSec(): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
}

function defaultCreateContext(): AudioContext {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) throw new Error('Web Audio API is not supported in this browser');
  try {
    return new Ctor({ latencyHint: 'interactive' });
  } catch {
    // Very old implementations reject the options bag.
    return new Ctor();
  }
}

function defaultSampleUrl(name: string): string {
  const base = typeof document !== 'undefined' ? document.baseURI : globalThis.location?.href;
  if (!base) throw new Error('Cannot resolve sample URL without a document base URI');
  return new URL('samples/piano/' + name + '.mp3', base).href;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function defaultFetchSample(url: string): Promise<ArrayBuffer> {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => ac?.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, ac ? { signal: ac.signal } : undefined);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

/** decodeAudioData that works with both the promise form and the legacy callback-only form (old Safari). */
export function decodeAudio(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false;
    const ok = (b: AudioBuffer) => {
      if (settled) return;
      settled = true;
      resolve(b);
    };
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      reject(e instanceof Error ? e : new Error(`decodeAudioData failed: ${String(e ?? 'unknown error')}`));
    };
    try {
      const p = ctx.decodeAudioData(data, ok, fail) as Promise<AudioBuffer> | undefined;
      if (p && typeof p.then === 'function') p.then(ok, fail);
    } catch (e) {
      fail(e);
    }
  });
}

function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    /* already disconnected */
  }
}

function isValidMidi(midi: number): boolean {
  return Number.isFinite(midi) && midi >= 0 && midi <= 127;
}

// ------------------------------------------------------------------ engine

export class KlavioAudio implements KlavioAudioEngine {
  private context: AudioContext | null = null;
  private contextError: unknown = null;
  private graph: Graph | null = null;
  private readonly tracker: VoiceTracker<VoiceNodes>;
  private readonly samples = new Map<number, AudioBuffer>();
  /** Pitches of decoded samples, ascending. */
  private sampleMidis: number[] = [];
  private loader: ProgressiveLoad | null = null;
  private readyPromise: Promise<void> | null = null;
  private progress = 0;
  private readonly progressListeners = new Set<(p: number) => void>();
  private sustainOn = false;
  private readonly volumes = {
    master: DEFAULT_SETTINGS.masterVolume,
    piano: DEFAULT_SETTINGS.pianoVolume,
    metronome: DEFAULT_SETTINGS.metronomeVolume,
  };
  private periodicWave: PeriodicWave | null | undefined;
  private readonly clickBuffers = new Map<boolean, AudioBuffer>();
  private readonly sfxBuffers = new Map<SfxKind, AudioBuffer>();
  private readonly lastSfxAt = new Map<SfxKind, number>();
  private pendingClicks: PendingClick[] = [];
  /** Set while the latest (gesture-initiated) ctx.resume() is in flight. */
  private resumePending: Promise<void> | null = null;
  /** Performance time (s) of the latest resume() call that asked the browser to start. */
  private resumeRequestedAt = Number.NEGATIVE_INFINITY;
  /** True once resume() has been called, i.e. a user gesture asked for sound. */
  private unlocked = false;
  private disposed = false;
  private warnedUnsupported = false;
  private readonly cleanups: Array<() => void> = [];

  constructor(private readonly opts: AudioEngineOptions = {}) {
    this.tracker = new VoiceTracker<VoiceNodes>(opts.polyphony ?? MAX_POLYPHONY);
    this.installGlobalListeners();
  }

  // ---------------------------------------------------------------- context lifecycle

  get ctx(): AudioContext {
    return this.ensureContext();
  }

  get state(): AudioContextState | 'uninitialized' | 'unsupported' {
    if (this.context) return this.context.state;
    return this.contextError ? 'unsupported' : 'uninitialized';
  }

  get loadProgress(): number {
    return this.progress;
  }

  get outputLatency(): number {
    const c = this.context;
    if (!c) return 0;
    const base = Number(c.baseLatency) || 0;
    const out = Number((c as { outputLatency?: number }).outputLatency) || 0;
    return base + out;
  }

  get activeVoices(): number {
    return this.context ? this.tracker.activeAt(this.context.currentTime) : 0;
  }

  get sustain(): boolean {
    return this.sustainOn;
  }

  /** Create the AudioContext + graph on first use. Throws when Web Audio is unavailable. */
  private ensureContext(): AudioContext {
    if (this.disposed) throw new Error('Audio engine has been disposed');
    if (this.context) return this.context;
    if (this.contextError) throw this.contextError;
    let ctx: AudioContext | null = null;
    try {
      ctx = (this.opts.createContext ?? defaultCreateContext)();
      this.graph = this.buildGraph(ctx);
    } catch (e) {
      this.contextError = e instanceof Error ? e : new Error(String(e));
      this.graph = null;
      // Don't leak a half-initialised context (browsers cap how many may exist).
      try {
        void ctx?.close().catch(() => undefined);
      } catch {
        /* ignore */
      }
      throw this.contextError;
    }
    this.context = ctx;
    if (this.opts.loadSamples !== false) this.startLoading(ctx);
    return ctx;
  }

  /** Like ensureContext but never throws (logs once instead). */
  private tryContext(): AudioContext | null {
    try {
      return this.ensureContext();
    } catch (e) {
      if (!this.warnedUnsupported && !this.disposed) {
        this.warnedUnsupported = true;
        console.warn('[audio] Web Audio unavailable, sound disabled:', e);
      }
      return null;
    }
  }

  /**
   * The context if sound scheduled now will be heard promptly. While the context is
   * suspended its clock is frozen, so notes scheduled then would all burst out at once on
   * resume; they are only accepted while a resume requested by a user gesture is in flight
   * and at most UNLOCK_GRACE_SEC after that request (that is the very key tap that also
   * unlocks audio; it is heard as soon as the context starts).
   */
  private liveContext(): { ctx: AudioContext; graph: Graph } | null {
    if (this.disposed) return null;
    const ctx = this.tryContext();
    const graph = this.graph;
    if (!ctx || !graph) return null;
    if (ctx.state === 'running') return { ctx, graph };
    if (this.resumePending && this.perfNow() - this.resumeRequestedAt <= UNLOCK_GRACE_SEC) return { ctx, graph };
    this.recover();
    return null;
  }

  private perfNow(): number {
    return (this.opts.perfNow ?? nowPerfSec)();
  }

  async resume(): Promise<void> {
    const ctx = this.tryContext();
    if (!ctx) return;
    this.unlocked = true;
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    // Ask on EVERY call, synchronously inside the gesture handler (iOS requires that), even
    // while an earlier attempt is pending. On touch screens Chromium grants user activation on
    // pointerup/touchend, not on pointerdown: a resume() made at pointerdown stays pending and
    // the browser never retries it, so the activating event of the same tap (or a later click
    // handler) must call ctx.resume() again. Chromium then settles all pending calls at once.
    this.prime(ctx);
    this.resumeRequestedAt = this.perfNow();
    let r: Promise<void>;
    try {
      r = ctx.resume();
    } catch (e) {
      r = Promise.reject(e);
    }
    const pending: Promise<void> = withTimeout(Promise.resolve(r), RESUME_TIMEOUT_MS, 'AudioContext.resume')
      .catch((e: unknown) => {
        // Superseded attempts fail silently; only the latest one is worth a warning.
        if (this.resumePending === pending && !this.disposed) console.warn('[audio] could not resume AudioContext:', e);
      })
      .finally(() => {
        if (this.resumePending === pending) this.resumePending = null;
      });
    this.resumePending = pending;
    await pending;
  }

  /** Non-gesture recovery after an interruption (phone call, app switch). Best effort. */
  private recover(): void {
    const ctx = this.context;
    if (!ctx || !this.unlocked || this.disposed || this.resumePending) return;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      try {
        ctx.resume().catch(() => undefined);
      } catch {
        /* not allowed without a gesture; the next gesture will unlock */
      }
    }
  }

  /**
   * Play one silent frame: unlocks output on iOS/WebKit, but only when started inside an
   * activating gesture. Repeated on every unlock attempt until the context runs, because the
   * first attempt may come from an event that does not count as activation (a 1-frame buffer
   * is practically free).
   */
  private prime(ctx: AudioContext): void {
    try {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.onended = () => safeDisconnect(src);
      src.start(0);
    } catch {
      /* harmless */
    }
  }

  private installGlobalListeners(): void {
    const g = globalThis as unknown as { window?: EventTarget; document?: VisibilityHost };
    const gestureTarget = this.opts.gestureTarget === undefined ? (g.window ?? null) : this.opts.gestureTarget;
    const visTarget = this.opts.visibilityTarget === undefined ? (g.document ?? null) : this.opts.visibilityTarget;

    if (gestureTarget) {
      // Any interaction anywhere unlocks (or re-unlocks after an interruption) the audio.
      const onGesture = () => {
        if (this.disposed) return;
        if (!this.context || this.context.state !== 'running') void this.resume();
      };
      const lo: AddEventListenerOptions = { capture: true, passive: true };
      for (const t of GESTURE_EVENTS) gestureTarget.addEventListener(t, onGesture, lo);
      this.cleanups.push(() => {
        for (const t of GESTURE_EVENTS) gestureTarget.removeEventListener(t, onGesture, lo);
      });
    }

    if (visTarget) {
      const onVisibility = () => {
        if (this.disposed) return;
        if (visTarget.visibilityState === 'hidden') {
          // Key-up events can be lost while hidden: never leave notes hanging.
          this.allNotesOff();
        } else {
          this.recover();
        }
      };
      const onPageShow = () => this.recover();
      visTarget.addEventListener('visibilitychange', onVisibility);
      const win = gestureTarget;
      win?.addEventListener('pageshow', onPageShow);
      this.cleanups.push(() => {
        visTarget.removeEventListener('visibilitychange', onVisibility);
        win?.removeEventListener('pageshow', onPageShow);
      });
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const c of this.cleanups.splice(0)) {
      try {
        c();
      } catch {
        /* ignore */
      }
    }
    this.loader?.cancel();
    for (const v of [...this.tracker.all()]) this.disposeVoice(v);
    for (const c of this.pendingClicks) safeDisconnect(c.src);
    this.pendingClicks = [];
    this.progressListeners.clear();
    const ctx = this.context;
    this.graph = null;
    if (ctx && ctx.state !== 'closed') {
      try {
        await ctx.close();
      } catch {
        /* already closed */
      }
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  // ---------------------------------------------------------------- graph

  private buildGraph(ctx: AudioContext): Graph {
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    // Brick-wall-ish limiter: only touches peaks (big chords, many voices).
    limiter.threshold.value = -3;
    limiter.knee.value = 2;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    master.connect(limiter);
    limiter.connect(ctx.destination);

    const piano = ctx.createGain();
    piano.connect(master);

    const metronome = ctx.createGain();
    metronome.connect(master);

    const sfx = ctx.createGain();
    sfx.gain.value = SFX_LEVEL;
    sfx.connect(master);

    let reverbSend: GainNode | null = null;
    try {
      const [l, r] = renderImpulseResponse(ctx.sampleRate);
      const ir = ctx.createBuffer(2, l.length, ctx.sampleRate);
      ir.getChannelData(0).set(l);
      ir.getChannelData(1).set(r);
      const convolver = ctx.createConvolver();
      convolver.normalize = true;
      convolver.buffer = ir;
      reverbSend = ctx.createGain();
      reverbSend.gain.value = REVERB_WET;
      piano.connect(reverbSend);
      reverbSend.connect(convolver);
      convolver.connect(master);
    } catch (e) {
      safeDisconnect(reverbSend);
      reverbSend = null;
      console.warn('[audio] reverb unavailable:', e);
    }

    master.gain.value = volumeToGain(this.volumes.master);
    piano.gain.value = volumeToGain(this.volumes.piano);
    metronome.gain.value = volumeToGain(this.volumes.metronome);
    return { master, limiter, piano, metronome, sfx, reverbSend };
  }

  setVolumes(v: { master?: number; piano?: number; metronome?: number }): void {
    if (!v) return;
    for (const k of ['master', 'piano', 'metronome'] as const) {
      const x = v[k];
      if (typeof x === 'number' && Number.isFinite(x)) this.volumes[k] = clamp01(x);
    }
    const ctx = this.context;
    const g = this.graph;
    if (!ctx || !g) return; // applied when the graph is built
    const t = ctx.currentTime;
    const apply = (p: AudioParam, value: number) => {
      try {
        p.setTargetAtTime(value, t, VOLUME_SMOOTHING_SEC);
      } catch {
        p.value = value;
      }
    };
    apply(g.master.gain, volumeToGain(this.volumes.master));
    apply(g.piano.gain, volumeToGain(this.volumes.piano));
    apply(g.metronome.gain, volumeToGain(this.volumes.metronome));
  }

  // ---------------------------------------------------------------- sample loading

  ready(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        const ctx = this.ensureContext();
        const load = this.startLoading(ctx);
        const timeoutMs = this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        });
        try {
          // Resolves once the middle register settled; missing notes use the fallback voice.
          await Promise.race([load.priorityDone, timeout]);
        } finally {
          clearTimeout(timer);
        }
      })();
    }
    return this.readyPromise;
  }

  onLoadProgress(listener: (progress: number) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private startLoading(ctx: AudioContext): ProgressiveLoad {
    if (this.loader) return this.loader;
    const { priority, rest } = sampleLoadOrder(SAMPLE_SLOTS);
    const fetchSample = this.opts.fetchSample ?? defaultFetchSample;
    const sampleUrl = this.opts.sampleUrl ?? defaultSampleUrl;
    const timeoutMs = this.opts.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
    this.loader = loadProgressively<SampleSlot, AudioBuffer>({
      priority,
      rest,
      concurrency: this.opts.loadConcurrency ?? 4,
      retries: 1,
      retryDelayMs: this.opts.retryDelayMs ?? 500,
      load: async (slot) => {
        // The default fetch aborts on its own timer; this bound also covers injected fetchers
        // (a hung request would otherwise block a loader worker, and with it ready()).
        const data = await withTimeout(fetchSample(sampleUrl(slot.name)), timeoutMs, `fetching ${slot.name}`);
        if (this.disposed) throw new Error('disposed');
        const decoded = await withTimeout(decodeAudio(ctx, data), timeoutMs, `decoding ${slot.name}`);
        return this.prepareSample(ctx, decoded, slot.midi);
      },
      onLoaded: (slot, buffer) => {
        if (this.disposed) return;
        this.samples.set(slot.midi, buffer);
        this.sampleMidis = [...this.samples.keys()].sort((a, b) => a - b);
      },
      onFailed: (slot, error) => {
        if (!this.disposed) console.warn(`[audio] piano sample ${slot.name} unavailable, using fallback:`, error);
      },
      onProgress: (p) => {
        this.progress = p;
        for (const l of this.progressListeners) {
          try {
            l(p);
          } catch (e) {
            console.error('[audio] progress listener failed', e);
          }
        }
      },
    });
    // Rejections are impossible by construction, but never leave one unhandled.
    this.loader.done.catch(() => undefined);
    return this.loader;
  }

  /** Trim leading silence and the long tail; returns a compact buffer ready to play. */
  private prepareSample(ctx: AudioContext, decoded: AudioBuffer, midi: number): AudioBuffer {
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c));
    if (channels.length === 0 || decoded.length === 0) throw new Error('decoded sample is empty');
    const onset = findOnset(channels, decoded.sampleRate);
    const plan = planSampleTrim(decoded.length, decoded.sampleRate, onset, maxSampleSeconds(midi));
    const out = ctx.createBuffer(channels.length, plan.frameCount, decoded.sampleRate);
    channels.forEach((src, c) => copyTrimmed(src, out.getChannelData(c), plan));
    return out;
  }

  // ---------------------------------------------------------------- piano voices

  noteOn(midi: number, velocity: number, when?: number): void {
    if (!isValidMidi(midi)) return;
    if (!(velocity > 0)) {
      // MIDI convention: note-on with velocity 0 is a note-off.
      this.noteOff(midi, when);
      return;
    }
    const live = this.liveContext();
    if (!live) return;
    this.startVoice(live.ctx, live.graph, Math.round(midi), velocity, when ?? 0);
  }

  noteOff(midi: number, when?: number): void {
    if (!isValidMidi(midi) || !this.context || this.disposed) return;
    const v = this.tracker.heldFor(Math.round(midi));
    if (!v) return;
    if (this.sustainOn) {
      // Pedal down: the damper stays up until setSustain(false).
      this.tracker.markSustained(v);
      return;
    }
    // A missing / non-finite time means "now" (NaN would poison the AudioParam automation).
    this.releaseVoice(v, when !== undefined && Number.isFinite(when) ? when : 0);
  }

  /**
   * A complete note with a fixed duration (auto-play, listen mode). Its release is scheduled
   * up front and is deliberately independent of the live sustain pedal: the song's note
   * lengths are authoritative and a user's pedal must not smear the accompaniment.
   */
  playNote(midi: number, velocity: number, durationSec: number, when?: number): void {
    if (!isValidMidi(midi) || !Number.isFinite(durationSec) || !(velocity > 0)) return;
    const live = this.liveContext();
    if (!live) return;
    const v = this.startVoice(live.ctx, live.graph, Math.round(midi), velocity, when ?? 0);
    if (v) this.releaseVoice(v, v.start + Math.max(durationSec, MIN_NOTE_SEC));
  }

  setSustain(on: boolean): void {
    const next = !!on;
    if (next === this.sustainOn) return;
    this.sustainOn = next;
    if (next || !this.context || this.disposed) return;
    const now = this.context.currentTime;
    for (const v of this.tracker.sustained()) this.releaseVoice(v, now);
  }

  allNotesOff(): void {
    const ctx = this.context;
    if (!ctx || this.disposed) return;
    const now = ctx.currentTime;
    for (const v of [...this.tracker.all()]) this.fadeVoice(v, now, PANIC_FADE_SEC);
    // Cancel metronome clicks scheduled in the future (pause / seek / stop).
    const keep: PendingClick[] = [];
    for (const c of this.pendingClicks) {
      if (c.start > now) {
        try {
          c.src.stop();
        } catch {
          /* not started / already stopped */
        }
        safeDisconnect(c.src);
      } else if (c.end > now) keep.push(c);
    }
    this.pendingClicks = keep;
  }

  private startVoice(ctx: AudioContext, graph: Graph, midi: number, velocity: number, at: number): Voice<VoiceNodes> | null {
    const now = ctx.currentTime;
    const t = Math.max(Number.isFinite(at) ? at : 0, now);
    this.prune(now);
    // Re-striking a sounding key: the hammer hits the same string again.
    for (const old of this.tracker.soundingAt(midi, t)) this.fadeVoice(old, t, RESTRIKE_FADE_SEC);
    for (const victim of this.tracker.victimsFor(t)) this.fadeVoice(victim, t, STEAL_FADE_SEC);
    let built: { nodes: VoiceNodes; end: number };
    try {
      built = this.buildVoice(ctx, graph, midi, velocity, t);
    } catch (e) {
      console.warn('[audio] could not start voice', midi, e);
      return null;
    }
    const voice = this.tracker.add(midi, t, built.end, built.nodes);
    built.nodes.sources[0].onended = () => this.disposeVoice(voice);
    return voice;
  }

  private buildVoice(ctx: AudioContext, graph: Graph, midi: number, velocity: number, t: number): { nodes: VoiceNodes; end: number } {
    const vel = clamp01(velocity);
    const peak = velocityToGain(vel) * VOICE_TRIM;
    const cutoff = brightnessCutoff(midi, vel, ctx.sampleRate / 2);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = VOICE_FILTER_Q_DB;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const env = new ParamEnvelope(gain.gain, 0);
    filter.connect(gain);
    gain.connect(graph.piano);
    const created: AudioScheduledSourceNode[] = [];
    try {
      return this.buildVoiceSources(ctx, midi, t, peak, cutoff, filter, gain, env, created);
    } catch (e) {
      // Never leave a half-built voice connected to the piano bus.
      for (const s of created) safeDisconnect(s);
      safeDisconnect(filter);
      safeDisconnect(gain);
      throw e;
    }
  }

  private buildVoiceSources(
    ctx: AudioContext,
    midi: number,
    t: number,
    peak: number,
    cutoff: number,
    filter: BiquadFilterNode,
    gain: GainNode,
    env: ParamEnvelope,
    created: AudioScheduledSourceNode[],
  ): { nodes: VoiceNodes; end: number } {
    const source = chooseVoiceSource(midi, this.sampleMidis);
    const buffer = source.kind === 'sample' ? this.samples.get(source.choice.sampleMidi) : undefined;
    if (source.kind === 'sample' && buffer) {
      filter.frequency.value = cutoff;
      const src = ctx.createBufferSource();
      created.push(src);
      src.buffer = buffer;
      src.playbackRate.value = source.choice.playbackRate;
      src.connect(filter);
      env.set(0, t);
      env.linear(peak, t + ATTACK_SEC);
      src.start(t);
      const nodes: VoiceNodes = { sources: [src], filter, gain, env, stopAt: Infinity, disposed: false, synth: false };
      return { nodes, end: t + buffer.duration / source.choice.playbackRate };
    }

    // Synthesized fallback: two slightly detuned "strings" through a darkening low-pass.
    const shape = synthVoiceShape(midi);
    const f0 = midiToFreq(midi);
    const wave = this.pianoWave(ctx);
    const sources: OscillatorNode[] = [];
    for (const sign of [-1, 1]) {
      const osc = ctx.createOscillator();
      created.push(osc);
      if (wave) osc.setPeriodicWave(wave);
      else osc.type = 'triangle';
      osc.frequency.value = f0;
      osc.detune.value = (sign * shape.detuneCents) / 2;
      osc.connect(filter);
      sources.push(osc);
    }
    const cutoffEnd = Math.max(Math.min(cutoff, f0 * 2), cutoff * shape.brightnessEnd);
    filter.frequency.setValueAtTime(cutoff, t);
    filter.frequency.exponentialRampToValueAtTime(cutoffEnd, t + shape.brightDecaySec);
    const p = peak * shape.level;
    env.set(0, t);
    env.linear(p, t + ATTACK_SEC);
    env.exp(p * shape.sustainLevel, t + shape.fastDecaySec);
    env.exp(p * RELEASE_FLOOR, t + shape.lengthSec);
    const end = t + shape.lengthSec + STOP_MARGIN_SEC;
    for (const o of sources) {
      o.start(t);
      o.stop(end);
    }
    const nodes: VoiceNodes = { sources, filter, gain, env, stopAt: end, disposed: false, synth: true };
    return { nodes, end };
  }

  private pianoWave(ctx: AudioContext): PeriodicWave | null {
    if (this.periodicWave === undefined) {
      try {
        const { real, imag } = pianoWaveHarmonics();
        this.periodicWave = ctx.createPeriodicWave(real, imag);
      } catch (e) {
        console.warn('[audio] PeriodicWave unavailable, using triangle fallback', e);
        this.periodicWave = null;
      }
    }
    return this.periodicWave;
  }

  /** Damper release: exponential decay over releaseTime(midi) (longer for bass / undamped keys). */
  private releaseVoice(v: Voice<VoiceNodes>, at: number): void {
    const ctx = this.context;
    if (!ctx || v.state === 'stopping') return;
    const t = Math.max(Number.isFinite(at) ? at : 0, ctx.currentTime, v.start + MIN_NOTE_SEC);
    if (v.end <= t) {
      // Already decayed naturally before the release point.
      this.tracker.markReleased(v, t, v.end);
      return;
    }
    const rel = releaseTime(v.midi);
    const n = v.payload;
    const held = n.env.holdAt(t);
    n.env.exp(Math.max(held * RELEASE_FLOOR, 1e-7), t + rel);
    const stop = t + rel + STOP_MARGIN_SEC;
    this.stopSources(n, stop);
    this.tracker.markReleased(v, t, stop);
  }

  /** Quick linear fade to silence (re-strike, voice stealing, panic). */
  private fadeVoice(v: Voice<VoiceNodes>, at: number, fadeSec: number): void {
    const ctx = this.context;
    if (!ctx) return;
    const t = Math.max(Number.isFinite(at) ? at : 0, ctx.currentTime);
    const stop = t + fadeSec + STOP_MARGIN_SEC;
    if (v.end <= stop) {
      // Silent by then anyway (already fading / releasing / ending): just stop counting it.
      if (v.state !== 'stopping') this.tracker.markStopping(v, v.end);
      return;
    }
    const n = v.payload;
    n.env.holdAt(t);
    n.env.linear(0, t + fadeSec);
    // A voice scheduled to start later never becomes audible (gain held at 0).
    this.stopSources(n, Math.max(stop, v.start));
    this.tracker.markStopping(v, stop);
  }

  private stopSources(n: VoiceNodes, time: number): void {
    if (!(time < n.stopAt)) return;
    n.stopAt = time;
    for (const s of n.sources) {
      try {
        s.stop(time);
      } catch {
        /* some older engines reject a second stop(); the gain envelope silences it anyway */
      }
    }
  }

  private prune(now: number): void {
    for (const v of this.tracker.prune(now - PRUNE_MARGIN_SEC)) this.disposeNodes(v.payload);
  }

  private disposeVoice(v: Voice<VoiceNodes>): void {
    this.tracker.remove(v);
    this.disposeNodes(v.payload);
  }

  private disposeNodes(n: VoiceNodes): void {
    if (n.disposed) return;
    n.disposed = true;
    for (const s of n.sources) {
      s.onended = null;
      safeDisconnect(s);
    }
    safeDisconnect(n.filter);
    safeDisconnect(n.gain);
  }

  // ---------------------------------------------------------------- performance-time scheduling

  toAudioTime(perfSec: number): number {
    const ctx = this.context ?? this.tryContext();
    if (!ctx) return 0;
    return perfToAudioTime(ctx, perfSec, this.perfNow());
  }

  schedulePerf(midi: number, velocity: number, durationSec: number, perfSec: number): void {
    const live = this.liveContext();
    if (!live) return;
    const when = perfToAudioTime(live.ctx, perfSec, this.perfNow());
    const plan = planScheduledNote(when, live.ctx.currentTime, durationSec);
    if (plan) this.playNote(midi, velocity, plan.durationSec, plan.when);
  }

  cancelScheduledPerf(fromPerfSec: number, opts: { midis?: Iterable<number>; clicks?: boolean } = {}): void {
    const ctx = this.context;
    if (!ctx || this.disposed || !Number.isFinite(fromPerfSec)) return;
    const from = perfToAudioTime(ctx, fromPerfSec, this.perfNow()) - 0.002;
    const now = ctx.currentTime;
    const only = opts.midis ? new Set(opts.midis) : null;
    for (const v of [...this.tracker.all()]) {
      // A withdrawn note can have just started: the audio clock runs a few ms ahead of the
      // practice clock. It is re-emitted with its new time, so it must stop here too, or it
      // sounds twice.
      if (v.start >= from && (!only || only.has(v.midi))) this.fadeVoice(v, now, PANIC_FADE_SEC);
    }
    if (opts.clicks) {
      const keep: PendingClick[] = [];
      for (const c of this.pendingClicks) {
        if (c.start >= from && c.start > now) {
          try {
            c.src.stop();
          } catch {
            /* not started / already stopped */
          }
          safeDisconnect(c.src);
        } else keep.push(c);
      }
      this.pendingClicks = keep;
    }
  }

  clickPerf(accent: boolean, perfSec: number): void {
    const live = this.liveContext();
    if (!live) return;
    const when = perfToAudioTime(live.ctx, perfSec, this.perfNow());
    const t = planScheduledClick(when, live.ctx.currentTime);
    if (t !== null) this.click(accent, t);
  }

  // ---------------------------------------------------------------- metronome + sfx

  click(accent: boolean, when?: number): void {
    const live = this.liveContext();
    if (!live) return;
    const { ctx, graph } = live;
    const now = ctx.currentTime;
    const t = Math.max(when !== undefined && Number.isFinite(when) ? when : 0, now);
    let buffer = this.clickBuffers.get(!!accent);
    try {
      if (!buffer) {
        buffer = this.monoBuffer(ctx, renderClick(ctx.sampleRate, !!accent));
        this.clickBuffers.set(!!accent, buffer);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(graph.metronome);
      src.start(t);
      const entry: PendingClick = { src, start: t, end: t + buffer.duration };
      this.pendingClicks = this.pendingClicks.filter((c) => c.end > now);
      this.pendingClicks.push(entry);
      src.onended = () => {
        safeDisconnect(src);
        const i = this.pendingClicks.indexOf(entry);
        if (i >= 0) this.pendingClicks.splice(i, 1);
      };
    } catch (e) {
      console.warn('[audio] click failed', e);
    }
  }

  sfx(kind: 'success' | 'star' | 'fail' | 'tap'): void {
    if (!SFX_KINDS.includes(kind)) return;
    const live = this.liveContext();
    if (!live) return;
    const { ctx, graph } = live;
    const now = ctx.currentTime;
    const last = this.lastSfxAt.get(kind);
    if (last !== undefined && now - last >= 0 && now - last < SFX_DEBOUNCE_SEC) return;
    this.lastSfxAt.set(kind, now);
    try {
      let buffer = this.sfxBuffers.get(kind);
      if (!buffer) {
        buffer = this.monoBuffer(ctx, renderSfx(kind, ctx.sampleRate));
        this.sfxBuffers.set(kind, buffer);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(graph.sfx);
      src.onended = () => safeDisconnect(src);
      src.start(now);
    } catch (e) {
      console.warn('[audio] sfx failed', e);
    }
  }

  private monoBuffer(ctx: AudioContext, data: Float32Array): AudioBuffer {
    const b = ctx.createBuffer(1, Math.max(1, data.length), ctx.sampleRate);
    b.getChannelData(0).set(data);
    return b;
  }
}

// ------------------------------------------------------------------ singleton

let instance: KlavioAudio | null = null;

/** The app-wide audio engine. Creating it is cheap: the AudioContext is created lazily. */
export function getAudioEngine(): KlavioAudioEngine {
  if (!instance || instance.isDisposed) instance = new KlavioAudio();
  return instance;
}

// Vite HMR: never leak AudioContexts (browsers cap how many may exist).
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    const old = instance;
    instance = null;
    void old?.dispose();
  });
}
