import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputNoteEvent } from '../core/types';
import { createInputHub } from './hub';
import { BlockClock, MIC_BLOCK, MIC_WORKLET_SOURCE, MicVerifierImpl, describeMicState, levelFromDb, micErrorState, type MicOptions } from './mic';
import { synthPianoNote } from './testSignals';

// ------------------------------------------------------------------ fakes

class FakeNode {
  connected: unknown[] = [];
  disconnected = false;
  connect(n: unknown) {
    this.connected.push(n);
    return n;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeScriptProcessor extends FakeNode {
  onaudioprocess: ((e: { inputBuffer: { getChannelData(c: number): Float32Array } }) => void) | null = null;
  constructor(public bufferSize: number) {
    super();
  }
}

class FakeWorkletNode extends FakeNode {
  static instances: FakeWorkletNode[] = [];
  port = { postMessage: vi.fn(), onmessage: null as ((e: { data: unknown }) => void) | null };
  constructor(
    public ctx: unknown,
    public name: string,
    public options: unknown,
  ) {
    super();
    FakeWorkletNode.instances.push(this);
  }
}

class FakeTrack {
  stopped = false;
  onended: (() => void) | null = null;
  constructor(private latency?: number) {}
  stop() {
    this.stopped = true;
  }
  getSettings() {
    return this.latency === undefined ? {} : { latency: this.latency };
  }
}

class FakeStream {
  tracks: FakeTrack[];
  constructor(latency?: number) {
    this.tracks = [new FakeTrack(latency)];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

class FakeContext {
  state: 'running' | 'suspended' | 'closed' = 'running';
  sampleRate = 48000;
  currentTime = 0;
  destination = new FakeNode();
  nodes: FakeNode[] = [];
  addModule = vi.fn(async (_url: string) => undefined);
  audioWorklet = { addModule: this.addModule };
  closed = false;
  createMediaStreamSource() {
    const n = new FakeNode();
    this.nodes.push(n);
    return n;
  }
  createGain() {
    const n = Object.assign(new FakeNode(), { gain: { value: 1 } });
    this.nodes.push(n);
    return n;
  }
  createScriptProcessor(size: number) {
    const n = new FakeScriptProcessor(size);
    this.nodes.push(n);
    return n;
  }
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.closed = true;
    this.state = 'closed';
  }
}

interface Rig {
  mic: MicVerifierImpl;
  ctx: FakeContext;
  stream: FakeStream;
  gum: ReturnType<typeof vi.fn>;
  events: InputNoteEvent[];
  hub: ReturnType<typeof createInputHub>;
  clock: { now: number };
}

function rig(opts: Partial<MicOptions> = {}, latencySec?: number): Rig {
  const ctx = new FakeContext();
  const stream = new FakeStream(latencySec);
  const gum = vi.fn(async (_c: MediaStreamConstraints) => stream as unknown as MediaStream);
  const hub = createInputHub();
  const events: InputNoteEvent[] = [];
  hub.on((e) => events.push(e));
  const clock = { now: 0 };
  const mic = new MicVerifierImpl(hub, {
    audioContext: ctx as unknown as AudioContext,
    getUserMedia: gum as unknown as MicOptions['getUserMedia'],
    isSecureContext: () => true,
    now: () => clock.now,
    ...opts,
  });
  return { mic, ctx, stream, gum, events, hub, clock };
}

/** Deliver a signal through the worklet port in MIC_BLOCK blocks; arrival = frame time + offset + jitter. */
function deliverWorklet(node: FakeWorkletNode, signal: Float32Array, clock: { now: number }, offsetMs: number, startFrame = 0) {
  for (let i = 0; i + MIC_BLOCK <= signal.length; i += MIC_BLOCK) {
    const endFrame = startFrame + i + MIC_BLOCK;
    clock.now = (endFrame * 1000) / 48000 + offsetMs + ((i / MIC_BLOCK) % 3) * 4; // 0..8 ms jitter
    node.port.onmessage?.({ data: { samples: signal.slice(i, i + MIC_BLOCK), endFrame } });
  }
}

const note = (midi: number, startSec: number, lengthSec = 1) =>
  synthPianoNote({ midi, sampleRate: 48000, lengthSec, startSec, amplitude: 0.15 });

beforeEach(() => {
  FakeWorkletNode.instances = [];
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------ pure helpers

describe('helpers', () => {
  it('maps errors to states with friendly messages', () => {
    expect(micErrorState({ name: 'NotAllowedError' })).toBe('denied');
    expect(micErrorState({ name: 'SecurityError' })).toBe('denied');
    expect(micErrorState({ name: 'NotFoundError' })).toBe('no-device');
    expect(micErrorState({ name: 'OverconstrainedError' })).toBe('no-device');
    expect(micErrorState({ name: 'NotSupportedError' })).toBe('unsupported');
    expect(micErrorState(new Error('x'))).toBe('error');
    expect(micErrorState(null)).toBe('error');
    for (const s of ['idle', 'starting', 'running', 'denied', 'no-device', 'unsupported', 'insecure', 'error'] as const) {
      expect(describeMicState(s).length).toBeGreaterThan(5);
    }
  });

  it('levelFromDb maps -60..-6 dBFS to 0..1', () => {
    expect(levelFromDb(-80)).toBe(0);
    expect(levelFromDb(-60)).toBe(0);
    expect(levelFromDb(-33)).toBeCloseTo(0.5, 6);
    expect(levelFromDb(0)).toBe(1);
    expect(levelFromDb(Number.NaN)).toBe(0);
  });

  it('the worklet source registers the processor', () => {
    expect(MIC_WORKLET_SOURCE).toContain("registerProcessor('klavio-mic-tap'");
    expect(MIC_WORKLET_SOURCE).toContain('currentFrame');
  });
});

describe('BlockClock', () => {
  it('uses the minimum arrival delay as the clock offset', () => {
    const c = new BlockClock(48000);
    // Frame 48000 = 1000 ms on the audio clock; true offset 500 ms, arrivals delayed 0..20 ms.
    expect(c.map(48000, 1520)).toBe(1520);
    expect(c.map(96000, 2505)).toBe(2505); // smaller delay found
    expect(c.map(144000, 3510)).toBeCloseTo(3505 + 0.002 * 1005, 6); // larger delay: only a slow rise
    expect(c.map(192000, 4530)).toBeLessThan(4510);
  });

  it('re-anchors after a discontinuity and on reset', () => {
    const c = new BlockClock(1000, { resetMs: 500 });
    c.map(1000, 1100);
    expect(c.map(2000, 5000)).toBe(5000); // context was suspended: offset jumped by ~3.9 s
    c.reset();
    expect(c.map(3000, 3300)).toBe(3300);
    expect(() => new BlockClock(0)).toThrow(RangeError);
  });
});

// ------------------------------------------------------------------ start / failure states

describe('MicVerifierImpl start', () => {
  it('requires a secure context', async () => {
    const { mic, gum } = rig({ isSecureContext: () => false });
    await mic.start();
    expect(mic.state).toBe('insecure');
    expect(mic.errorMessage).toMatch(/https/);
    expect(gum).not.toHaveBeenCalled();
  });

  it('reports unsupported without getUserMedia', async () => {
    const mic = new MicVerifierImpl(null, { isSecureContext: () => true, getUserMedia: undefined, audioContext: null });
    if (typeof navigator !== 'undefined' && (navigator as Navigator).mediaDevices) return; // real browser env
    await mic.start();
    expect(mic.state).toBe('unsupported');
  });

  it('maps permission denial and missing devices', async () => {
    for (const [name, state] of [
      ['NotAllowedError', 'denied'],
      ['NotFoundError', 'no-device'],
      ['NotReadableError', 'error'],
    ] as const) {
      const { mic, gum } = rig();
      gum.mockRejectedValueOnce(Object.assign(new Error(name), { name }));
      const states: string[] = [];
      mic.onState((s) => states.push(s));
      await mic.start();
      expect(mic.state).toBe(state);
      expect(states).toEqual(['starting', state]);
      expect(mic.errorMessage).toBe(describeMicState(state));
      expect(mic.running).toBe(false);
    }
  });

  it('asks for raw audio (no echo cancellation / noise suppression / AGC)', async () => {
    const { mic, gum } = rig({ deviceId: 'usb-mic' });
    await mic.start();
    const c = gum.mock.calls[0][0] as MediaStreamConstraints;
    expect(c.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, deviceId: { exact: 'usb-mic' } });
    expect(c.video).toBe(false);
  });

  it('runs on an AudioWorklet loaded from a Blob URL', async () => {
    const { mic, ctx } = rig();
    await mic.start();
    expect(mic.state).toBe('running');
    expect(mic.running).toBe(true);
    expect(mic.captureMode).toBe('worklet');
    expect(ctx.addModule).toHaveBeenCalledTimes(1);
    expect(String(ctx.addModule.mock.calls[0][0])).toMatch(/^blob:/);
    expect(FakeWorkletNode.instances).toHaveLength(1);
    expect(FakeWorkletNode.instances[0].name).toBe('klavio-mic-tap');
    expect(mic.sampleRate).toBe(48000);
    // Second start while running: no-op.
    await mic.start();
    expect(FakeWorkletNode.instances).toHaveLength(1);
  });

  it('falls back to a ScriptProcessor when the worklet cannot be loaded', async () => {
    const { mic, ctx, events, clock } = rig();
    ctx.addModule.mockRejectedValueOnce(new Error('CSP'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mic.start();
    warn.mockRestore();
    expect(mic.captureMode).toBe('script-processor');
    const proc = ctx.nodes.find((n) => n instanceof FakeScriptProcessor) as FakeScriptProcessor;
    mic.setExpected([60]);
    const sig = note(60, 0.3);
    for (let i = 0; i + proc.bufferSize <= sig.length; i += proc.bufferSize) {
      clock.now = ((i + proc.bufferSize) * 1000) / 48000 + 200;
      const block = sig.slice(i, i + proc.bufferSize);
      proc.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
    }
    const on = events.filter((e) => e.type === 'on');
    expect(on.map((e) => [e.midi, e.source])).toEqual([[60, 'mic']]);
    expect(Math.abs(on[0].timeMs - 500)).toBeLessThan(40);
  });

  it('can be forced to use the ScriptProcessor', async () => {
    const { mic } = rig({ forceScriptProcessor: true });
    await mic.start();
    expect(mic.captureMode).toBe('script-processor');
  });

  it('creates and closes its own context when none is given', async () => {
    const created: FakeContext[] = [];
    vi.stubGlobal(
      'AudioContext',
      class extends FakeContext {
        constructor() {
          super();
          created.push(this);
        }
      },
    );
    const { mic } = rig({ audioContext: null });
    await mic.start();
    expect(created).toHaveLength(1);
    mic.stop();
    expect(created[0].closed).toBe(true);
  });

  it('a stop() during getUserMedia aborts the start and releases the stream', async () => {
    const { mic, gum, stream } = rig();
    let resolve!: (s: MediaStream) => void;
    gum.mockImplementationOnce(() => new Promise<MediaStream>((r) => (resolve = r)));
    const p = mic.start();
    expect(mic.state).toBe('starting');
    mic.stop();
    expect(mic.state).toBe('idle');
    resolve(stream as unknown as MediaStream);
    await p;
    expect(mic.state).toBe('idle');
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it('concurrent start() calls share one attempt', async () => {
    const { mic, gum } = rig();
    await Promise.all([mic.start(), mic.start()]);
    expect(gum).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------------ detection through the worklet

describe('MicVerifierImpl detection', () => {
  it('emits detected notes into the hub with mapped timestamps', async () => {
    const { mic, events, clock } = rig({}, 0.01); // the track reports 10 ms capture latency
    mic.setExpected([64]);
    await mic.start();
    const node = FakeWorkletNode.instances[0];
    deliverWorklet(node, note(64, 0.4, 1.2), clock, 1000);
    const on = events.filter((e) => e.type === 'on');
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ midi: 64, source: 'mic' });
    // Onset at frame time 400 ms + 1000 ms offset - 10 ms reported latency.
    expect(Math.abs(on[0].timeMs - 1390)).toBeLessThan(30);
    expect(on[0].velocity).toBeGreaterThan(0);
    expect(mic.activeNotes).toEqual([64]);
    expect(mic.level).toBeGreaterThan(0.2);
  });

  it('passes the expectation, sensitivity and guards to the detector', async () => {
    const { mic, events, clock } = rig();
    mic.setExpected([60]);
    mic.setSensitivity(0.7);
    await mic.start();
    expect(mic.pitchDetector?.getSensitivity()).toBeCloseTo(0.7);
    mic.setPlaybackGuard([60], 1000 + 1500, 1000);
    deliverWorklet(FakeWorkletNode.instances[0], note(60, 0.3, 1.2), clock, 1000);
    expect(events.filter((e) => e.type === 'on')).toEqual([]);
  });

  it('ignoreUntil suppresses early sounds (alias of setIgnoreUntil)', async () => {
    const { mic, events, clock } = rig();
    mic.setExpected([67]);
    mic.ignoreUntil(5000);
    await mic.start();
    deliverWorklet(FakeWorkletNode.instances[0], note(67, 0.3), clock, 1000);
    expect(events).toEqual([]);
  });

  it('feeds taps and detector-event listeners; isolates their errors', async () => {
    const { mic, clock } = rig();
    mic.setExpected([72]);
    await mic.start();
    const taps: number[] = [];
    const detector: string[] = [];
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mic.tap(() => {
      throw new Error('bad tap');
    });
    const offTap = mic.tap((s, t, sr) => {
      expect(Number.isFinite(t)).toBe(true);
      expect(sr).toBe(48000);
      taps.push(s.length);
    });
    mic.onDetectorEvent((e) => detector.push(`${e.type}${e.midi}${e.expected ? '!' : ''}`));
    deliverWorklet(FakeWorkletNode.instances[0], note(72, 0.2, 0.6), clock, 1000);
    err.mockRestore();
    expect(taps.length).toBeGreaterThan(10);
    expect(taps.every((n) => n === MIC_BLOCK)).toBe(true);
    expect(detector).toContain('on72!');
    offTap();
  });

  it('ignores malformed worklet messages', async () => {
    const { mic, events } = rig();
    await mic.start();
    const port = FakeWorkletNode.instances[0].port;
    port.onmessage?.({ data: null });
    port.onmessage?.({ data: { samples: [1, 2, 3], endFrame: 3 } });
    port.onmessage?.({ data: { samples: new Float32Array(4), endFrame: Number.NaN } });
    expect(events).toEqual([]);
    expect(mic.running).toBe(true);
  });

  it('stop() releases sounding notes, disconnects and stops the tracks', async () => {
    const { mic, ctx, stream, events, clock, hub } = rig();
    mic.setExpected([60]);
    await mic.start();
    const node = FakeWorkletNode.instances[0];
    deliverWorklet(node, note(60, 0.2, 0.6), clock, 1000);
    expect(hub.isHeld(60)).toBe(true);
    mic.stop();
    expect(hub.isHeld(60)).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'off', midi: 60, source: 'mic' });
    expect(stream.tracks[0].stopped).toBe(true);
    expect(ctx.nodes.every((n) => n.disconnected)).toBe(true);
    expect(node.port.postMessage).toHaveBeenCalledWith('stop');
    expect(mic.state).toBe('idle');
    expect(mic.level).toBe(0);
    expect(ctx.closed).toBe(false); // shared context stays open
  });

  it('a disconnected microphone ends in no-device', async () => {
    const { mic, stream } = rig();
    await mic.start();
    stream.tracks[0].onended?.();
    expect(mic.state).toBe('no-device');
    expect(mic.running).toBe(false);
  });

  it('ingest() analyses samples without a running capture', () => {
    const hub = createInputHub();
    const got: InputNoteEvent[] = [];
    hub.on((e) => got.push(e));
    const mic = new MicVerifierImpl(hub, 0.5);
    mic.setExpected([69]);
    const sig = note(69, 0.25, 0.8);
    for (let i = 0; i < sig.length; i += 1024) mic.ingest(sig.subarray(i, i + 1024), ((i + 1024) * 1000) / 48000, 48000);
    expect(got.map((e) => `${e.type}${e.midi}`)).toContain('on69');
  });
});
