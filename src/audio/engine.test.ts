import { afterEach, describe, expect, it, vi } from 'vitest';
import { brightnessCutoff, releaseTime, velocityToGain, volumeToGain } from './curves';
import {
  KlavioAudio,
  MIN_NOTE_SEC,
  REVERB_WET,
  VOICE_TRIM,
  decodeAudio,
  getAudioEngine,
  perfToAudioTime,
  type AudioEngineOptions,
} from './engine';
import { sampleLoadOrder } from './samples';
import {
  FakeAudioContext,
  FakeBiquad,
  FakeBufferSource,
  FakeCompressor,
  FakeConvolver,
  FakeGain,
  FakeOscillator,
  type ParamEvent,
} from './testing/fakeAudioContext';

const PRIORITY = sampleLoadOrder().priority.map((s) => s.name);

interface Setup {
  ctx: FakeAudioContext;
  engine: KlavioAudio;
  fetched: string[];
  attempts: Map<string, number>;
  perf: { now: number };
}

function setup(
  opts: Partial<AudioEngineOptions> & {
    state?: AudioContextState;
    /** Return true to make this fetch attempt fail; 'hang' to never settle. */
    fail?: (name: string, attempt: number) => boolean | 'hang';
  } = {},
): Setup {
  const ctx = new FakeAudioContext({ state: opts.state ?? 'running' });
  const fetched: string[] = [];
  const attempts = new Map<string, number>();
  const perf = { now: 100 };
  const engine = new KlavioAudio({
    createContext: () => ctx.asAudioContext(),
    sampleUrl: (name) => name,
    fetchSample: (name) => {
      fetched.push(name);
      const a = (attempts.get(name) ?? 0) + 1;
      attempts.set(name, a);
      const f = opts.fail?.(name, a);
      if (f === 'hang') return new Promise<ArrayBuffer>(() => undefined);
      if (f) return Promise.reject(new Error(`404 ${name}`));
      return Promise.resolve(new ArrayBuffer(8));
    },
    gestureTarget: null,
    visibilityTarget: null,
    retryDelayMs: 0,
    perfNow: () => perf.now,
    ...opts,
  });
  return { ctx, engine, fetched, attempts, perf };
}

function whenLoaded(engine: KlavioAudio): Promise<void> {
  return new Promise((resolve) => {
    if (engine.loadProgress === 1) resolve();
    engine.onLoadProgress((p) => {
      if (p === 1) resolve();
    });
  });
}

async function loaded(opts: Parameters<typeof setup>[0] = {}): Promise<Setup> {
  const s = setup(opts);
  void s.engine.ctx;
  await whenLoaded(s.engine);
  return s;
}

/** Piano voice sources (stereo sample buffers; clicks, sfx and the unlock blip are mono). */
function voiceSources(ctx: FakeAudioContext): FakeBufferSource[] {
  return ctx.ofKind(FakeBufferSource).filter((s) => s.buffer?.numberOfChannels === 2);
}
function monoSources(ctx: FakeAudioContext): FakeBufferSource[] {
  return ctx.ofKind(FakeBufferSource).filter((s) => s.buffer?.numberOfChannels === 1 && s.buffer.length > 1);
}
function lastVoice(ctx: FakeAudioContext): FakeBufferSource {
  const v = voiceSources(ctx);
  expect(v.length).toBeGreaterThan(0);
  return v[v.length - 1];
}
function envOf(src: { history: unknown[] }): FakeGain {
  const filter = src.history[0] as FakeBiquad;
  expect(filter).toBeInstanceOf(FakeBiquad);
  return filter.history[0] as FakeGain;
}
function lastEvent(events: ParamEvent[]): ParamEvent {
  return events[events.length - 1];
}
function masterOf(ctx: FakeAudioContext): FakeGain {
  const m = ctx.ofKind(FakeGain).find((g) => g.history[0] instanceof FakeCompressor);
  if (!m) throw new Error('no master');
  return m;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('context lifecycle and loading', () => {
  it('creates the AudioContext lazily', () => {
    const create = vi.fn(() => new FakeAudioContext().asAudioContext());
    const engine = new KlavioAudio({ createContext: create, gestureTarget: null, visibilityTarget: null, loadSamples: false });
    expect(engine.state).toBe('uninitialized');
    expect(engine.outputLatency).toBe(0);
    engine.setVolumes({ master: 0.5 });
    engine.noteOff(60);
    engine.allNotesOff();
    expect(create).not.toHaveBeenCalled();
    void engine.ctx;
    void engine.ctx;
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('loads the middle register first, resolves ready(), then loads the rest', async () => {
    const { engine, fetched } = setup();
    const progress: number[] = [];
    engine.onLoadProgress((p) => progress.push(p));
    await engine.ready();
    expect(fetched.slice(0, PRIORITY.length).sort()).toEqual([...PRIORITY].sort());
    expect(fetched[0]).toBe('C4');
    expect(engine.loadProgress).toBeGreaterThanOrEqual(PRIORITY.length / 30);
    await whenLoaded(engine);
    expect(new Set(fetched).size).toBe(30);
    expect(progress[progress.length - 1]).toBe(1);
    for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThan(progress[i - 1]);
    expect(engine.ready()).toBe(engine.ready());
  });

  it('ready() resolves after a timeout even when the network hangs', async () => {
    const { engine } = setup({ fail: () => 'hang', readyTimeoutMs: 20 });
    await expect(engine.ready()).resolves.toBeUndefined();
    expect(engine.loadProgress).toBe(0);
  });

  it('retries a failed sample once, then bridges the gap with neighbouring samples', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, engine, attempts } = await loaded({ fail: (n) => n === 'C4' });
    expect(attempts.get('C4')).toBe(2);
    expect(warn).toHaveBeenCalled();
    engine.noteOn(60, 0.7);
    const src = lastVoice(ctx);
    expect(src.playbackRate.value).toBeCloseTo(Math.pow(2, -3 / 12), 10); // Ds4 shifted down
    expect(ctx.ofKind(FakeOscillator)).toHaveLength(0);
  });

  it('uses a sample that loaded on its retry', async () => {
    const { ctx, engine, attempts } = await loaded({ fail: (n, a) => n === 'C4' && a === 1 });
    expect(attempts.get('C4')).toBe(2);
    engine.noteOn(60, 0.7);
    expect(lastVoice(ctx).playbackRate.value).toBe(1);
  });

  it('falls back to the synthesized piano when no sample is available', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, engine } = await loaded({ fail: () => true });
    await engine.ready();
    ctx.currentTime = 2;
    engine.noteOn(60, 0.8);
    const oscs = ctx.ofKind(FakeOscillator);
    expect(oscs).toHaveLength(2);
    for (const o of oscs) {
      expect(o.type).toBe('custom');
      expect(o.frequency.value).toBeCloseTo(261.6256, 3);
      expect(o.startedAt).toBe(2);
      expect(o.stopTime).toBeGreaterThan(3);
    }
    expect(oscs[0].detune.value).toBe(-oscs[1].detune.value);
    expect(oscs[0].detune.value).not.toBe(0);
    ctx.currentTime = 2.5;
    engine.noteOff(60);
    for (const o of oscs) expect(o.stopTime).toBeCloseTo(2.5 + releaseTime(60) + 0.02, 10);
  });

  it('uses relaxed shifts for outer notes while only the middle register is loaded', async () => {
    const middle = new Set(PRIORITY);
    const { ctx, engine } = setup({ fail: (n) => (middle.has(n) ? false : 'hang') });
    await engine.ready();
    engine.noteOn(40, 0.6); // E2: C3 (48) shifted down 8 semitones
    expect(lastVoice(ctx).playbackRate.value).toBeCloseTo(Math.pow(2, -8 / 12), 10);
    engine.noteOn(24, 0.6); // C1: too far from any loaded sample -> synth
    expect(ctx.ofKind(FakeOscillator)).toHaveLength(2);
  });

  it('removes the leading silence of decoded samples', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(60, 0.5);
    const buf = lastVoice(ctx).buffer!;
    expect(buf.length).toBeLessThan(96000); // 2 s synthetic sample with 10 ms silence
    expect(buf.length).toBeGreaterThan(95000);
    let firstNonZero = -1;
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++)
      if (d[i] !== 0) {
        firstNonZero = i;
        break;
      }
    expect(firstNonZero).toBeLessThan(0.003 * 48000);
  });

  it('decodeAudio supports promise and callback-only implementations', async () => {
    const ctx = new FakeAudioContext();
    await expect(decodeAudio(ctx as unknown as BaseAudioContext, new ArrayBuffer(4))).resolves.toBeTruthy();
    const legacy = {
      decodeAudioData: (_d: ArrayBuffer, ok: (b: unknown) => void) => {
        setTimeout(() => ok('buffer'), 0);
        return undefined;
      },
    };
    await expect(decodeAudio(legacy as unknown as BaseAudioContext, new ArrayBuffer(4))).resolves.toBe('buffer');
    const failing = {
      decodeAudioData: (_d: ArrayBuffer, _ok: unknown, fail: (e: unknown) => void) => {
        fail(null);
        return Promise.reject(new Error('x'));
      },
    };
    await expect(decodeAudio(failing as unknown as BaseAudioContext, new ArrayBuffer(4))).rejects.toThrow(/decodeAudioData/);
  });
});

describe('signal chain', () => {
  it('voices -> piano bus -> (dry + reverb 0.12) -> master -> limiter -> destination', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(60, 0.5);
    const env = envOf(lastVoice(ctx));
    const pianoBus = env.history[0] as FakeGain;
    const master = masterOf(ctx);
    expect(pianoBus.history).toContain(master);
    const send = pianoBus.history.find((n) => n !== master) as FakeGain;
    expect(send.gain.value).toBe(REVERB_WET);
    const conv = send.history[0] as FakeConvolver;
    expect(conv).toBeInstanceOf(FakeConvolver);
    expect(conv.buffer?.numberOfChannels).toBe(2);
    expect(conv.buffer!.duration).toBeLessThan(1.5);
    expect(conv.history[0]).toBe(master);
    const limiter = master.history[0] as FakeCompressor;
    expect(limiter.history[0]).toBe(ctx.destination);
    expect(limiter.ratio.value).toBeGreaterThanOrEqual(12);
    expect(limiter.threshold.value).toBeGreaterThan(-6);
  });

  it('applies volumes with a square law (before and after the context exists)', () => {
    const { ctx, engine } = setup({ loadSamples: false });
    engine.setVolumes({ master: 0.5, piano: 0.8, metronome: 0.2 });
    void engine.ctx;
    expect(masterOf(ctx).gain.value).toBeCloseTo(0.25, 10);
    engine.setVolumes({ master: 1, piano: Number.NaN });
    expect(lastEvent(masterOf(ctx).gain.events)).toMatchObject({ type: 'target', value: 1 });
    const gains = ctx.ofKind(FakeGain).filter((g) => g.history[0] === masterOf(ctx));
    expect(gains.map((g) => g.gain.value)).toEqual(expect.arrayContaining([volumeToGain(0.8), volumeToGain(0.2)]));
  });

  it('reports outputLatency as baseLatency + outputLatency', () => {
    const { engine } = setup({ loadSamples: false });
    void engine.ctx;
    expect(engine.outputLatency).toBeCloseTo(0.025, 10);
  });
});

describe('piano voices', () => {
  it('noteOn picks the nearest sample, velocity gain, brightness and a 3 ms attack', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.noteOn(62, 0.8);
    const src = lastVoice(ctx);
    expect(src.startedAt).toBe(1);
    expect(src.playbackRate.value).toBeCloseTo(Math.pow(2, -1 / 12), 10); // Ds4 shifted down
    const filter = src.history[0] as FakeBiquad;
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.value).toBeCloseTo(brightnessCutoff(62, 0.8, 24000), 6);
    const env = envOf(src);
    const peak = velocityToGain(0.8) * VOICE_TRIM;
    expect(env.gain.scheduled).toEqual([
      { type: 'set', value: 0, time: 1 },
      { type: 'linear', value: peak, time: 1.003 },
    ]);
  });

  it('harder strikes are louder and brighter', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(60, 0.3);
    const soft = lastVoice(ctx);
    engine.noteOn(64, 1);
    const hard = lastVoice(ctx);
    expect(envOf(hard).gain.scheduled[1].value).toBeGreaterThan(envOf(soft).gain.scheduled[1].value);
    expect((hard.history[0] as FakeBiquad).frequency.value).toBeGreaterThan((soft.history[0] as FakeBiquad).frequency.value);
  });

  it('ignores invalid notes and treats velocity 0 as note-off', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(Number.NaN, 0.5);
    engine.noteOn(200, 0.5);
    expect(voiceSources(ctx)).toHaveLength(0);
    ctx.currentTime = 1;
    engine.noteOn(60, 0.5);
    ctx.currentTime = 2;
    engine.noteOn(60, 0);
    expect(lastVoice(ctx).stopTime).toBeCloseTo(2 + releaseTime(60) + 0.02, 10);
    expect(voiceSources(ctx)).toHaveLength(1);
  });

  it('noteOff releases with an exponential ramp, longer in the bass', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.noteOn(36, 0.7);
    const bass = lastVoice(ctx);
    engine.noteOn(84, 0.7);
    const treble = lastVoice(ctx);
    ctx.currentTime = 2;
    engine.noteOff(36);
    engine.noteOff(84);
    const ev = lastEvent(envOf(bass).gain.scheduled);
    expect(ev.type).toBe('exp');
    expect(ev.time).toBeCloseTo(2 + releaseTime(36), 10);
    expect(bass.stopTime).toBeCloseTo(2 + releaseTime(36) + 0.02, 10);
    expect(treble.stopTime).toBeCloseTo(2 + releaseTime(84) + 0.02, 10);
    expect(bass.stopTime).toBeGreaterThan(treble.stopTime);
    expect(releaseTime(36)).toBeGreaterThan(0.5);
    expect(releaseTime(84)).toBeLessThan(0.25);
  });

  it('undamped top keys ring longer after key-up', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(86, 0.7);
    const damped = lastVoice(ctx);
    engine.noteOn(96, 0.7);
    const undamped = lastVoice(ctx);
    ctx.currentTime = 0.5;
    engine.noteOff(86);
    engine.noteOff(96);
    expect(undamped.stopTime - 0.5).toBeGreaterThan((damped.stopTime - 0.5) * 3);
  });

  it('a key tapped and released at once still sounds for MIN_NOTE_SEC', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 3;
    engine.noteOn(60, 0.7);
    engine.noteOff(60);
    const ev = envOf(lastVoice(ctx)).gain.scheduled;
    expect(ev.find((e) => e.type === 'linear')?.value).toBeGreaterThan(0);
    expect(lastVoice(ctx).stopTime).toBeCloseTo(3 + MIN_NOTE_SEC + releaseTime(60) + 0.02, 10);
  });

  it('sustain pedal defers releases until setSustain(false)', async () => {
    // (the fake samples are 2 s long: keep every event inside that window)
    const { ctx, engine } = await loaded();
    ctx.currentTime = 0.1;
    engine.setSustain(true);
    expect(engine.sustain).toBe(true);
    engine.noteOn(60, 0.7);
    const sustained = lastVoice(ctx);
    engine.noteOn(67, 0.7);
    const stillHeld = lastVoice(ctx);
    ctx.currentTime = 0.5;
    engine.noteOff(60);
    expect(sustained.stopCalls).toEqual([]);
    ctx.currentTime = 1.2;
    engine.setSustain(false);
    expect(engine.sustain).toBe(false);
    expect(sustained.stopTime).toBeCloseTo(1.2 + releaseTime(60) + 0.02, 10);
    expect(stillHeld.stopCalls).toEqual([]); // key still down
    ctx.currentTime = 1.5;
    engine.noteOff(67);
    expect(stillHeld.stopTime).toBeCloseTo(1.5 + releaseTime(67) + 0.02, 10);
  });

  it('re-striking a sounding key fades the old voice in 40 ms', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.noteOn(60, 0.7);
    const first = lastVoice(ctx);
    ctx.currentTime = 1.5;
    engine.noteOn(60, 0.9);
    const second = lastVoice(ctx);
    expect(second).not.toBe(first);
    expect(first.stopTime).toBeCloseTo(1.5 + 0.04 + 0.02, 10);
    expect(lastEvent(envOf(first).gain.scheduled)).toMatchObject({ type: 'linear', value: 0 });
    expect(lastEvent(envOf(first).gain.scheduled).time).toBeCloseTo(1.54, 10);
    ctx.currentTime = 2;
    engine.noteOff(60);
    expect(second.stopTime).toBeCloseTo(2 + releaseTime(60) + 0.02, 10);
  });

  it('re-striking a sustained key also replaces the old voice', async () => {
    const { ctx, engine } = await loaded();
    engine.setSustain(true);
    engine.noteOn(60, 0.7);
    const first = lastVoice(ctx);
    ctx.currentTime = 0.4;
    engine.noteOff(60);
    ctx.currentTime = 0.8;
    engine.noteOn(60, 0.7);
    expect(first.stopTime).toBeCloseTo(0.86, 10);
  });

  it('limits polyphony to 64 by stealing the oldest voice with a 30 ms fade', async () => {
    const { ctx, engine } = await loaded();
    for (let i = 0; i < 64; i++) {
      ctx.currentTime = 1 + i * 0.001;
      engine.noteOn(21 + i, 0.6);
    }
    expect(engine.activeVoices).toBe(64);
    const sources = voiceSources(ctx);
    expect(sources.every((s) => s.stopCalls.length === 0)).toBe(true);
    ctx.currentTime = 1.1;
    engine.noteOn(100, 0.6);
    expect(sources[0].stopTime).toBeCloseTo(1.1 + 0.03 + 0.02, 10);
    expect(lastEvent(envOf(sources[0]).gain.scheduled)).toMatchObject({ type: 'linear', value: 0 });
    expect(sources.slice(1).every((s) => s.stopCalls.length === 0)).toBe(true);
    expect(engine.activeVoices).toBe(64);
    ctx.currentTime = 1.2;
    engine.noteOn(101, 0.6);
    expect(sources[1].stopCalls.length).toBe(1);
  });

  it('prefers stealing voices that are already releasing', async () => {
    const { ctx, engine } = await loaded({ polyphony: 3 });
    engine.noteOn(60, 0.6);
    const a = lastVoice(ctx);
    engine.noteOn(62, 0.6);
    const b = lastVoice(ctx);
    engine.noteOn(64, 0.6);
    ctx.currentTime = 0.5;
    engine.noteOff(62);
    expect(b.stopTime).toBeCloseTo(0.5 + releaseTime(62) + 0.02, 10);
    ctx.currentTime = 0.6;
    engine.noteOn(65, 0.6); // over the limit: the releasing voice goes, not the oldest
    expect(a.stopCalls).toEqual([]);
    expect(b.stopTime).toBeCloseTo(0.6 + 0.03 + 0.02, 10);
  });

  it('playNote schedules start and release up front, independent of the pedal', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.setSustain(true);
    engine.playNote(60, 0.7, 0.5, 2);
    const src = lastVoice(ctx);
    expect(src.startedAt).toBe(2);
    expect(src.stopTime).toBeCloseTo(2.5 + releaseTime(60) + 0.02, 10);
    const ev = envOf(src).gain.scheduled;
    expect(ev[0]).toEqual({ type: 'set', value: 0, time: 2 });
    expect(lastEvent(ev)).toMatchObject({ type: 'exp' });
    // a past time plays now
    engine.playNote(64, 0.7, 0.5, 0.2);
    expect(lastVoice(ctx).startedAt).toBe(1);
    // invalid durations are ignored
    engine.playNote(65, 0.7, Number.NaN, 2);
    expect(voiceSources(ctx)).toHaveLength(2);
  });

  it('repeated scheduled notes of one pitch hand over cleanly', async () => {
    const { ctx, engine } = await loaded();
    engine.playNote(60, 0.7, 1, 1);
    const first = lastVoice(ctx);
    engine.playNote(60, 0.7, 1, 1.5);
    expect(first.stopTime).toBeCloseTo(1.5 + 0.04 + 0.02, 10);
  });

  it('allNotesOff fades every voice and cancels scheduled notes and clicks', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.noteOn(60, 0.7);
    const now = lastVoice(ctx);
    engine.playNote(64, 0.7, 1, 5);
    const future = lastVoice(ctx);
    engine.click(true, 3);
    engine.click(false);
    const [futureClick, nowClick] = monoSources(ctx);
    engine.allNotesOff();
    expect(now.stopTime).toBeCloseTo(1 + 0.05 + 0.02, 10);
    expect(future.stopTime).toBe(5); // never audible: gain held at 0
    const fev = envOf(future).gain.scheduled;
    expect(fev.every((e) => e.value === 0)).toBe(true);
    expect(futureClick.stopCalls.length).toBe(1);
    expect(futureClick.disconnected).toBe(true);
    expect(nowClick.stopCalls).toEqual([]);
    expect(engine.activeVoices).toBe(0);
  });

  it('disconnects voices once they have ended', async () => {
    const { ctx, engine } = await loaded();
    engine.noteOn(60, 0.7);
    const src = lastVoice(ctx);
    ctx.currentTime = 0.5;
    engine.noteOff(60);
    ctx.advance(1);
    expect(src.ended).toBe(true);
    expect(src.disconnected).toBe(true);
    expect((src.history[0] as FakeBiquad).disconnected).toBe(true);
    expect(envOf(src).disconnected).toBe(true);
    expect(engine.activeVoices).toBe(0);
  });
});

describe('suspended context and unlocking', () => {
  it('drops notes while suspended, plays them while a gesture resume is in flight', async () => {
    const { ctx, engine } = setup({ state: 'suspended' });
    void engine.ctx; // created before any gesture (e.g. ready() at mount): starts suspended
    await whenLoaded(engine);
    engine.noteOn(60, 0.7);
    engine.click(true);
    engine.sfx('tap');
    expect(voiceSources(ctx)).toHaveLength(0);
    expect(monoSources(ctx)).toHaveLength(0);
    ctx.resumeHangs = true;
    const p = engine.resume();
    engine.noteOn(60, 0.7); // the tap that unlocks audio must sound
    expect(voiceSources(ctx)).toHaveLength(1);
    ctx.resumeHangs = false;
    ctx.state = 'running';
    void p;
  });

  it('resume() resolves even if the browser never resumes', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, engine } = setup({ state: 'suspended', loadSamples: false });
    ctx.resumeHangs = true;
    let done = false;
    void engine.resume().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(3500);
    expect(done).toBe(true);
    // after the failed attempt, notes are dropped again (no burst once audio starts)
    engine.noteOn(60, 0.5);
    expect(ctx.ofKind(FakeOscillator)).toHaveLength(0);
  });

  it('resume() unlocks the context and primes the output once', async () => {
    const { ctx, engine } = setup({ state: 'suspended', loadSamples: false });
    await engine.resume();
    await engine.resume();
    expect(ctx.state).toBe('running');
    expect(ctx.resumeCalls).toBe(1);
    const blips = ctx.ofKind(FakeBufferSource).filter((s) => s.buffer?.length === 1);
    expect(blips).toHaveLength(1);
    expect(blips[0].history[0]).toBe(ctx.destination);
  });

  it('a user gesture anywhere resumes; hiding the page silences all notes; showing it recovers', async () => {
    const gestures = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as string });
    const { ctx, engine } = setup({ state: 'suspended', gestureTarget: gestures, visibilityTarget: doc });
    gestures.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');
    await whenLoaded(engine);
    engine.noteOn(60, 0.7);
    const src = lastVoice(ctx);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(src.stopTime).toBeCloseTo(0.07, 10);
    ctx.state = 'interrupted';
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(ctx.resumeCalls).toBe(2);
    await engine.dispose();
    expect(ctx.closed).toBe(true);
    ctx.state = 'suspended';
    gestures.dispatchEvent(new Event('pointerdown'));
    expect(ctx.resumeCalls).toBe(2); // listeners removed
    engine.noteOn(60, 0.7); // no throw after dispose
    expect(() => engine.ctx).toThrow(/disposed/);
  });

  it('never throws from playback methods when Web Audio is unsupported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const engine = new KlavioAudio({
      createContext: () => {
        throw new Error('no audio');
      },
      gestureTarget: null,
      visibilityTarget: null,
    });
    expect(() => {
      engine.noteOn(60, 0.5);
      engine.noteOff(60);
      engine.playNote(60, 0.5, 1);
      engine.schedulePerf(60, 0.5, 1, 1);
      engine.click(true);
      engine.clickPerf(true, 1);
      engine.sfx('success');
      engine.setSustain(true);
      engine.setSustain(false);
      engine.allNotesOff();
      engine.setVolumes({ master: 1 });
    }).not.toThrow();
    await expect(engine.resume()).resolves.toBeUndefined();
    await expect(engine.ready()).rejects.toThrow('no audio');
    expect(engine.state).toBe('unsupported');
    expect(engine.toAudioTime(5)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('graph construction failure', () => {
  it('closes the half-built context and reports unsupported', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ctx = new FakeAudioContext({ state: 'running' });
    ctx.createDynamicsCompressor = () => {
      throw new Error('no compressor');
    };
    const engine = new KlavioAudio({ createContext: () => ctx.asAudioContext(), gestureTarget: null, visibilityTarget: null });
    engine.noteOn(60, 0.5);
    await Promise.resolve();
    expect(ctx.closed).toBe(true);
    expect(engine.state).toBe('unsupported');
    await expect(engine.ready()).rejects.toThrow('no compressor');
  });
});

describe('performance-time scheduling', () => {
  it('schedulePerf maps performance time to audio time', async () => {
    const { ctx, engine, perf } = await loaded();
    ctx.currentTime = 10;
    perf.now = 100;
    engine.schedulePerf(60, 0.7, 0.5, 100.25);
    const src = lastVoice(ctx);
    expect(src.startedAt).toBeCloseTo(10.25, 10);
    expect(src.stopTime).toBeCloseTo(10.75 + releaseTime(60) + 0.02, 10);
    expect(engine.toAudioTime(101)).toBeCloseTo(11, 10);
  });

  it('compensates output latency via getOutputTimestamp', async () => {
    const { ctx, engine, perf } = await loaded();
    ctx.currentTime = 10;
    perf.now = 100;
    ctx.getOutputTimestamp = () => ({ contextTime: 9.96, performanceTime: 100000 });
    engine.schedulePerf(60, 0.7, 0.5, 100.25);
    expect(lastVoice(ctx).startedAt).toBeCloseTo(10.21, 10);
    expect(perfToAudioTime(ctx.asAudioContext(), 100.25, 100)).toBeCloseTo(10.21, 10);
  });

  it('plays slightly late notes now and drops a stale backlog', async () => {
    const { ctx, engine, perf } = await loaded();
    ctx.currentTime = 10;
    perf.now = 100;
    engine.schedulePerf(60, 0.7, 0.5, 99.9);
    const late = lastVoice(ctx);
    expect(late.startedAt).toBe(10);
    expect(late.stopTime).toBeCloseTo(10.4 + releaseTime(60) + 0.02, 10);
    engine.schedulePerf(64, 0.7, 2, 98);
    expect(voiceSources(ctx)).toHaveLength(1);
  });

  it('clickPerf schedules metronome clicks; the accent sounds different', async () => {
    const { ctx, engine, perf } = await loaded();
    ctx.currentTime = 10;
    perf.now = 100;
    engine.clickPerf(true, 100.5);
    engine.clickPerf(false, 101);
    engine.clickPerf(false, 99); // too late: dropped
    const clicks = monoSources(ctx);
    expect(clicks).toHaveLength(2);
    expect(clicks[0].startedAt).toBeCloseTo(10.5, 10);
    expect(clicks[1].startedAt).toBeCloseTo(11, 10);
    expect(clicks[0].buffer).not.toBe(clicks[1].buffer);
    const metronomeBus = clicks[0].history[0] as FakeGain;
    expect(metronomeBus.history[0]).toBe(masterOf(ctx));
    expect(clicks[1].history[0]).toBe(metronomeBus);
    expect(metronomeBus.gain.value).toBeCloseTo(volumeToGain(0.6), 10);
  });
});

describe('ui sounds', () => {
  it('plays each sfx on its own quiet bus, debounced', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.sfx('success');
    engine.sfx('success');
    expect(monoSources(ctx)).toHaveLength(1);
    engine.sfx('star');
    engine.sfx('fail');
    engine.sfx('tap');
    engine.sfx('nope' as never);
    const sfx = monoSources(ctx);
    expect(sfx).toHaveLength(4);
    const bus = sfx[0].history[0] as FakeGain;
    expect(bus.gain.value).toBeLessThanOrEqual(0.5);
    expect(sfx.every((s) => s.history[0] === bus && s.startedAt === 1)).toBe(true);
    ctx.currentTime = 1.2;
    engine.sfx('success');
    expect(monoSources(ctx)).toHaveLength(5);
    expect(monoSources(ctx)[4].buffer).toBe(sfx[0].buffer); // rendered once, cached
  });
});

describe('singleton', () => {
  it('getAudioEngine returns one lazily-initialised engine', async () => {
    const a = getAudioEngine();
    expect(getAudioEngine()).toBe(a);
    expect(a.state).toBe('uninitialized');
    expect(typeof a.schedulePerf).toBe('function');
    expect(typeof a.clickPerf).toBe('function');
    await a.dispose();
    expect(getAudioEngine()).not.toBe(a);
  });
});

// ------------------------------------------------------------------ adversarial review

describe('review: unlocking on touch devices (Chromium user-activation rules)', () => {
  it('the activating pointerup of a tap is not swallowed by the pending pointerdown resume', async () => {
    // On touch, Chromium grants user activation on pointerup/touchend, NOT on pointerdown. A
    // resume() made at pointerdown stays pending forever; the pointerup must ask again.
    const gestures = new EventTarget();
    const { ctx, engine } = setup({ state: 'suspended', gestureTarget: gestures, loadSamples: false });
    ctx.requireActivation = true;
    gestures.dispatchEvent(new Event('pointerdown'));
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    ctx.userActivation = true;
    gestures.dispatchEvent(new Event('pointerup'));
    expect(ctx.resumeCalls).toBe(2);
    expect(ctx.state).toBe('running');
    await engine.dispose();
  });

  it('resume() from a click handler is not stuck behind an earlier non-activated attempt', async () => {
    vi.useFakeTimers();
    const { ctx, engine } = setup({ state: 'suspended', loadSamples: false });
    ctx.requireActivation = true;
    let first = false;
    let second = false;
    void engine.resume().then(() => (first = true)); // pointerdown (no activation yet)
    ctx.userActivation = true;
    void engine.resume().then(() => (second = true)); // click (activation)
    await vi.advanceTimersByTimeAsync(10);
    expect(ctx.state).toBe('running');
    expect(second).toBe(true);
    expect(first).toBe(true);
  });

  it('only the unlocking tap is queued: notes long after a still-pending resume are dropped', async () => {
    const { ctx, engine, perf } = setup({ state: 'suspended' });
    void engine.ctx;
    await whenLoaded(engine);
    ctx.requireActivation = true;
    void engine.resume(); // never granted (e.g. the touch became a scroll)
    engine.noteOn(60, 0.7); // the tap itself
    expect(voiceSources(ctx)).toHaveLength(1);
    perf.now += 2; // MIDI notes seconds later must not pile up on the frozen clock
    engine.noteOn(62, 0.7);
    engine.playNote(64, 0.7, 0.5);
    engine.click(true);
    engine.sfx('tap');
    expect(voiceSources(ctx)).toHaveLength(1);
    expect(monoSources(ctx)).toHaveLength(0);
  });

  it('primes the output on every unlock attempt until the context runs', () => {
    const gestures = new EventTarget();
    const { ctx } = setup({ state: 'suspended', gestureTarget: gestures, loadSamples: false });
    ctx.requireActivation = true;
    const blips = () => ctx.ofKind(FakeBufferSource).filter((s) => s.buffer?.length === 1);
    gestures.dispatchEvent(new Event('pointerdown'));
    ctx.userActivation = true;
    gestures.dispatchEvent(new Event('touchend'));
    expect(ctx.state).toBe('running');
    expect(blips()).toHaveLength(2);
    expect(blips().every((b) => b.startedAt !== null)).toBe(true);
    gestures.dispatchEvent(new Event('pointerdown'));
    expect(blips()).toHaveLength(2); // running: nothing left to unlock
  });
});

describe('review: robustness', () => {
  it('noteOff with a non-finite time releases now instead of throwing', async () => {
    const { ctx, engine } = await loaded();
    ctx.currentTime = 1;
    engine.noteOn(60, 0.7);
    const a = lastVoice(ctx);
    ctx.currentTime = 1.5;
    expect(() => engine.noteOff(60, Number.NaN)).not.toThrow();
    expect(a.stopTime).toBeCloseTo(1.5 + releaseTime(60) + 0.02, 10);
    engine.noteOn(62, 0.7);
    const b = lastVoice(ctx);
    expect(() => engine.noteOff(62, Infinity)).not.toThrow();
    expect(b.stopTime).toBeCloseTo(1.5 + MIN_NOTE_SEC + releaseTime(62) + 0.02, 10);
  });

  it('does not leave orphaned nodes connected when a voice cannot be built', async () => {
    const { ctx, engine } = await loaded();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const original = ctx.createBufferSource.bind(ctx);
    ctx.createBufferSource = () => {
      throw new Error('boom');
    };
    expect(() => engine.noteOn(60, 0.7)).not.toThrow();
    ctx.createBufferSource = original;
    expect(warn).toHaveBeenCalled();
    const filters = ctx.ofKind(FakeBiquad);
    const orphan = filters[filters.length - 1];
    expect(orphan.disconnected).toBe(true);
    expect((orphan.history[0] as FakeGain).disconnected).toBe(true);
    expect(engine.activeVoices).toBe(0);
  });

  it('a hanging sample request times out, is retried once and then bridged', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, engine, attempts } = await loaded({ fail: (n) => (n === 'C4' ? 'hang' : false), fetchTimeoutMs: 10 });
    expect(attempts.get('C4')).toBe(2);
    engine.noteOn(60, 0.7);
    expect(lastVoice(ctx).playbackRate.value).toBeCloseTo(Math.pow(2, -3 / 12), 10);
  });
});
