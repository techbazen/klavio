import { describe, expect, it, vi } from 'vitest';
import { renderClick } from '../audio/synth';
import {
  CalibrationError,
  OnsetDetector,
  createMicOnsetStream,
  matchClicks,
  measureLatency,
  measureLatencyDetailed,
  summarizeLatency,
  type CalibrationAudio,
  type Onset,
  type OnsetStream,
  type TappableSource,
} from './calibrate';
import type { SampleTap } from './mic';
import { addNoise, addPianoNote, rng } from './testSignals';

// ------------------------------------------------------------------ onset detector

function clickTrack(sr: number, clickTimesSec: number[], lengthSec: number, gain = 0.3, noiseDb = -60): Float32Array {
  const buf = new Float32Array(Math.round(lengthSec * sr));
  const click = renderClick(sr, false);
  for (const t of clickTimesSec) {
    const at = Math.round(t * sr);
    for (let i = 0; i < click.length && at + i < buf.length; i++) buf[at + i] += click[i] * gain;
  }
  return addNoise(buf, noiseDb, 7);
}

function detect(signal: Float32Array, sr: number, block = 512, startMs = 0, opts = {}): Onset[] {
  const d = new OnsetDetector(opts);
  const out: Onset[] = [];
  for (let i = 0; i < signal.length; i += block) {
    const b = signal.subarray(i, Math.min(signal.length, i + block));
    out.push(...d.push(b, startMs + ((i + b.length) * 1000) / sr, sr));
  }
  return out;
}

describe('OnsetDetector', () => {
  it('finds metronome clicks with ~1 ms accuracy at 48 and 44.1 kHz', () => {
    for (const sr of [48000, 44100]) {
      const times = [0.3, 0.75, 1.32, 1.8];
      const on = detect(clickTrack(sr, times, 2.2), sr, 480, 1000);
      expect(on).toHaveLength(times.length);
      on.forEach((o, i) => {
        expect(Math.abs(o.timeMs - (1000 + times[i] * 1000))).toBeLessThan(1.5);
        expect(o.strengthDb).toBeGreaterThan(15);
      });
    }
  });

  it('is independent of the block size', () => {
    const sig = clickTrack(48000, [0.4, 0.9], 1.3);
    const a = detect(sig, 48000, 128).map((o) => o.timeMs);
    const b = detect(sig, 48000, 4096).map((o) => o.timeMs);
    expect(b).toHaveLength(2);
    b.forEach((t, i) => expect(t).toBeCloseTo(a[i], 6));
  });

  it('finds clicks over a sustained piano chord', () => {
    const sr = 48000;
    const sig = clickTrack(sr, [0.5, 1.1], 1.6, 0.2);
    for (const midi of [48, 60, 64]) addPianoNote(sig, { midi, sampleRate: sr, lengthSec: 1.6, startSec: 0.1, amplitude: 0.1 });
    const on = detect(sig, sr).filter((o) => o.timeMs > 300);
    expect(on).toHaveLength(2);
    expect(Math.abs(on[0].timeMs - 500)).toBeLessThan(1.5);
    expect(Math.abs(on[1].timeMs - 1100)).toBeLessThan(1.5);
  });

  it('reports nothing for silence and stationary noise', () => {
    expect(detect(new Float32Array(48000), 48000)).toEqual([]);
    expect(detect(addNoise(new Float32Array(96000), -30, 3), 48000)).toEqual([]);
  });

  it('respects the refractory time and ignores invalid input', () => {
    const sig = clickTrack(48000, [0.3, 0.36], 0.8);
    expect(detect(sig, 48000, 512, 0, { refractoryMs: 150 })).toHaveLength(1);
    expect(detect(sig, 48000, 512, 0, { refractoryMs: 30 })).toHaveLength(2);
    const d = new OnsetDetector();
    expect(d.push(new Float32Array(10), Number.NaN, 48000)).toEqual([]);
    expect(d.push(new Float32Array(10), 0, 0)).toEqual([]);
  });
});

// ------------------------------------------------------------------ matching / summary

describe('matchClicks / summarizeLatency', () => {
  it('pairs each click with the strongest onset in its window, each onset once', () => {
    const clicks = [1000, 2000, 3000];
    const onsets: Onset[] = [
      { timeMs: 1050, strengthDb: 10 }, // weak early noise
      { timeMs: 1120, strengthDb: 30 }, // the click
      { timeMs: 2125, strengthDb: 28 },
      { timeMs: 2600, strengthDb: 40 }, // too late for click 2, too early for click 3
    ];
    expect(matchClicks(clicks, onsets, -40, 450)).toEqual([120, 125, null]);
  });

  it('summarises robustly', () => {
    const s = summarizeLatency([100, 102, 98, 101, 99, 250])!;
    expect(s.latencyMs).toBe(100);
    expect(s.kept).toBe(5);
    expect(s.spreadMs).toBe(1);
    expect(summarizeLatency([])).toBeNull();
    expect(summarizeLatency([Number.NaN])).toBeNull();
  });
});

// ------------------------------------------------------------------ measureLatency with fakes

/** Deterministic fake clock with scheduled callbacks. */
function fakeTime(start = 10000) {
  let now = start;
  const timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => now,
    schedule(at: number, fn: () => void) {
      timers.push({ at, fn });
    },
    async sleep(ms: number) {
      const target = now + Math.max(0, ms);
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > target) break;
        timers.shift();
        now = Math.max(now, next.at);
        next.fn();
      }
      now = target;
    },
  };
}

/** Onset stream fed by the fake audio: every click is "heard" latencyMs (+ jitter) later. */
function fakeRig(latencyMs: number, opts: { jitter?: number; deaf?: boolean; perf?: boolean; extraNoise?: boolean; outputLatencySec?: number } = {}) {
  const time = fakeTime();
  const listeners = new Set<(o: Onset) => void>();
  const stream: OnsetStream & { started: boolean; stopped: boolean } = {
    started: false,
    stopped: false,
    async start() {
      this.started = true;
    },
    stop() {
      this.stopped = true;
    },
    onOnset(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const r = rng(42);
  const emitAt = (perfMs: number) => {
    if (opts.deaf) return;
    const t = perfMs + latencyMs + (r() * 2 - 1) * (opts.jitter ?? 2);
    time.schedule(t, () => listeners.forEach((l) => l({ timeMs: t, strengthDb: 30 })));
  };
  if (opts.extraNoise) {
    for (let k = 0; k < 6; k++) {
      const t = 10000 + 900 + k * 700;
      time.schedule(t, () => listeners.forEach((l) => l({ timeMs: t, strengthDb: 18 })));
    }
  }
  const ctx = {
    get currentTime() {
      return (time.now() - 5000) / 1000; // audio clock = perf clock - 5 s
    },
  };
  const outLat = opts.outputLatencySec ?? 0;
  const audio: CalibrationAudio & { clicks: number } = {
    clicks: 0,
    ctx,
    outputLatency: outLat,
    click(_accent, when) {
      this.clicks++;
      // A click scheduled at context time `when` reaches the speaker outputLatency later.
      emitAt((when ?? ctx.currentTime) * 1000 + 5000 + outLat * 1000);
    },
    resume: vi.fn(async () => undefined),
  };
  if (opts.perf !== false) {
    audio.clickPerf = (_accent, perfSec) => {
      audio.clicks++;
      emitAt(perfSec * 1000);
    };
  }
  return { time, stream, audio };
}

describe('measureLatency', () => {
  it('returns the median click-to-microphone delay', async () => {
    const { time, stream, audio } = fakeRig(85, { jitter: 3 });
    const ms = await measureLatency({ audio, micAnalyzerFactory: () => stream, now: time.now, sleep: time.sleep });
    expect(ms).toBeGreaterThan(82);
    expect(ms).toBeLessThan(88);
    expect(audio.clicks).toBe(8);
    expect(stream.started).toBe(true);
    expect(stream.stopped).toBe(true);
    expect(audio.resume).toHaveBeenCalled();
  });

  it('uses click(when) on the AudioContext clock when clickPerf is missing', async () => {
    const { time, stream, audio } = fakeRig(140, { perf: false });
    const r = await measureLatencyDetailed({ audio, micAnalyzerFactory: () => stream, now: time.now, sleep: time.sleep, clicks: 6 });
    expect(Math.abs(r.latencyMs - 140)).toBeLessThan(4);
    expect(r.clicks).toBe(6);
    expect(r.matched).toBe(6);
    expect(r.reliable).toBe(true);
  });

  it('ignores unrelated noises and reports click progress', async () => {
    const { time, stream, audio } = fakeRig(60, { extraNoise: true });
    const progress: number[] = [];
    const r = await measureLatencyDetailed({
      audio,
      micAnalyzerFactory: () => stream,
      now: time.now,
      sleep: time.sleep,
      onClick: (i) => progress.push(i),
    });
    expect(Math.abs(r.latencyMs - 60)).toBeLessThan(4);
    expect(progress).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('fails with no-signal when the clicks are not heard', async () => {
    const { time, stream, audio } = fakeRig(80, { deaf: true });
    const p = measureLatency({ audio, micAnalyzerFactory: () => stream, now: time.now, sleep: time.sleep });
    await expect(p).rejects.toBeInstanceOf(CalibrationError);
    await expect(p).rejects.toMatchObject({ code: 'no-signal' });
    expect(stream.stopped).toBe(true);
  });

  it('fails with mic-unavailable when the stream cannot start', async () => {
    const { time, audio } = fakeRig(80);
    const broken: OnsetStream = {
      start: async () => Promise.reject(new Error('denied')),
      stop: () => undefined,
      onOnset: () => () => undefined,
    };
    await expect(measureLatency({ audio, micAnalyzerFactory: () => broken, now: time.now, sleep: time.sleep })).rejects.toMatchObject({
      code: 'mic-unavailable',
    });
    await expect(
      measureLatency({
        audio,
        micAnalyzerFactory: () => {
          throw new Error('no mic');
        },
        now: time.now,
        sleep: time.sleep,
      }),
    ).rejects.toMatchObject({ code: 'mic-unavailable' });
  });

  it('can be aborted', async () => {
    const { time, stream, audio } = fakeRig(80);
    const ac = new AbortController();
    const p = measureLatency({
      audio,
      micAnalyzerFactory: () => stream,
      now: time.now,
      sleep: time.sleep,
      signal: ac.signal,
      onClick: (i) => {
        if (i === 2) ac.abort();
      },
    });
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    expect(stream.stopped).toBe(true);
    const ac2 = new AbortController();
    ac2.abort();
    await expect(measureLatency({ audio, micAnalyzerFactory: () => stream, signal: ac2.signal })).rejects.toMatchObject({ code: 'aborted' });
  });
});

// ------------------------------------------------------------------ microphone onset stream

/** A fake microphone that "hears" the fake speaker: click audio delayed by `latencyMs`. */
function fakeMicSource(sr: number) {
  const taps = new Set<SampleTap>();
  const source: TappableSource & { running: boolean; starts: number; stops: number; deliver(signal: Float32Array, endMs: number): void } = {
    running: false,
    starts: 0,
    stops: 0,
    async start() {
      this.starts++;
      this.running = true;
    },
    stop() {
      this.stops++;
      this.running = false;
    },
    tap(cb) {
      taps.add(cb);
      return () => taps.delete(cb);
    },
    deliver(signal, endMs) {
      taps.forEach((t) => t(signal, endMs, sr));
    },
  };
  return source;
}

describe('createMicOnsetStream', () => {
  it('starts and stops a source it started itself; leaves a running one alone', async () => {
    const src = fakeMicSource(48000);
    const s = createMicOnsetStream(src);
    await s.start();
    expect(src.starts).toBe(1);
    s.stop();
    expect(src.stops).toBe(1);

    const running = fakeMicSource(48000);
    running.running = true;
    const s2 = createMicOnsetStream(running);
    await s2.start();
    s2.stop();
    expect(running.starts).toBe(0);
    expect(running.stops).toBe(0);
  });

  it('rejects when the microphone does not run', async () => {
    const src = fakeMicSource(48000);
    src.start = async () => undefined; // stays not running (e.g. permission denied)
    await expect(createMicOnsetStream(src).start()).rejects.toMatchObject({ code: 'mic-unavailable' });
  });

  it('measures the latency end to end through the onset detector', async () => {
    const sr = 48000;
    const latencyMs = 112;
    const time = fakeTime(20000);
    const src = fakeMicSource(sr);
    // Speaker -> room -> microphone: the mic signal is the click track delayed by latencyMs.
    const heard: number[] = [];
    const audio: CalibrationAudio = {
      ctx: { currentTime: 0 },
      click: () => undefined,
      clickPerf: (_a, perfSec) => heard.push(perfSec * 1000 + latencyMs),
    };
    // Deliver microphone blocks of 10 ms as the fake clock advances.
    const block = 480;
    let deliveredUntil = 20000;
    const click = renderClick(sr, false);
    const r = rng(1);
    const pump = (untilMs: number) => {
      while (deliveredUntil + 10 <= untilMs) {
        const buf = new Float32Array(block);
        const t0 = deliveredUntil;
        for (let i = 0; i < block; i++) {
          const t = t0 + (i * 1000) / sr;
          let v = (r() * 2 - 1) * 0.002;
          for (const h of heard) {
            const k = Math.round(((t - h) * sr) / 1000);
            if (k >= 0 && k < click.length) v += click[k] * 0.25;
          }
          buf[i] = v;
        }
        deliveredUntil += 10;
        src.deliver(buf, deliveredUntil);
      }
    };
    const sleep = async (ms: number) => {
      await time.sleep(ms);
      pump(time.now());
    };
    const result = await measureLatencyDetailed({ audio, micAnalyzerFactory: () => createMicOnsetStream(src), now: time.now, sleep });
    expect(Math.abs(result.latencyMs - latencyMs)).toBeLessThan(2);
    expect(result.matched).toBe(8);
    expect(result.reliable).toBe(true);
    expect(src.stops).toBe(1);
  });
});

// ------------------------------------------------------------------ review

describe('measureLatency (review)', () => {
  it('click(when) fallback compensates the output latency so the result means "heard -> timestamp"', async () => {
    const { time, stream, audio } = fakeRig(140, { perf: false, outputLatencySec: 0.06 });
    const r = await measureLatencyDetailed({ audio, micAnalyzerFactory: () => stream, now: time.now, sleep: time.sleep, clicks: 6 });
    expect(Math.abs(r.latencyMs - 140)).toBeLessThan(4);
  });

  it('rejects promptly when aborted while waiting', async () => {
    const { time, stream, audio } = fakeRig(80);
    const ac = new AbortController();
    const p = measureLatency({
      audio,
      micAnalyzerFactory: () => stream,
      now: time.now,
      sleep: () => new Promise<void>(() => undefined), // a wait that never ends by itself
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 5);
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    expect(stream.stopped).toBe(true);
  }, 1000);

  it('does not hang when the audio engine cannot resume (no user gesture)', async () => {
    const { time, stream, audio } = fakeRig(80);
    audio.resume = () => new Promise<void>(() => undefined);
    const ms = await measureLatency({ audio, micAnalyzerFactory: () => stream, now: time.now, sleep: time.sleep, resumeTimeoutMs: 10 });
    expect(Math.abs(ms - 80)).toBeLessThan(4);
  }, 1000);
});
