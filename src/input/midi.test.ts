import { describe, expect, it, vi } from 'vitest';
import type { InputNoteEvent } from '../core/types';
import { createInputHub } from './hub';
import {
  MidiInput,
  describeMidiStatus,
  parseMidiBytes,
  resolveMidiTimestamp,
  type MidiAccessLike,
  type MidiConnectionEventLike,
  type MidiInputLike,
  type MidiOutputLike,
} from './midi';

// ------------------------------------------------------------------ fakes

class FakeInput implements MidiInputLike {
  type = 'input';
  onmidimessage: MidiInputLike['onmidimessage'] = null;
  constructor(
    public id: string,
    public name: string,
    public state: 'connected' | 'disconnected' = 'connected',
    public manufacturer = 'Acme',
  ) {}
  send(bytes: number[], timeStamp?: number) {
    this.onmidimessage?.({ data: Uint8Array.from(bytes), timeStamp });
  }
}

class FakeOutput implements MidiOutputLike {
  type = 'output';
  sent: number[][] = [];
  constructor(
    public id: string,
    public name = 'Out',
    public state: 'connected' | 'disconnected' = 'connected',
  ) {}
  send(data: number[] | Uint8Array) {
    this.sent.push([...data]);
  }
}

class FakeAccess implements MidiAccessLike {
  inputs = new Map<string, FakeInput>();
  outputs = new Map<string, FakeOutput>();
  onstatechange: ((e: MidiConnectionEventLike) => void) | null = null;
  constructor(inputs: FakeInput[] = [], outputs: FakeOutput[] = []) {
    for (const i of inputs) this.inputs.set(i.id, i);
    for (const o of outputs) this.outputs.set(o.id, o);
  }
  plug(input: FakeInput) {
    input.state = 'connected';
    this.inputs.set(input.id, input);
    this.onstatechange?.({ port: input });
  }
  unplug(input: FakeInput) {
    input.state = 'disconnected';
    this.onstatechange?.({ port: input });
  }
}

function setup(inputs: FakeInput[] = [new FakeInput('a', 'Piano A')], outputs: FakeOutput[] = []) {
  const access = new FakeAccess(inputs, outputs);
  const request = vi.fn(async () => access);
  let now = 1000;
  const midi = new MidiInput({ requestMIDIAccess: request, now: () => now });
  const hub = createInputHub({ now: () => now });
  const events: InputNoteEvent[] = [];
  hub.on((e) => events.push(e));
  return { access, request, midi, hub, events, setNow: (t: number) => (now = t) };
}

// ------------------------------------------------------------------ parser

describe('parseMidiBytes', () => {
  it('parses note on/off on every channel', () => {
    expect(parseMidiBytes([0x90, 60, 127])).toEqual([{ kind: 'noteon', channel: 0, midi: 60, velocity: 1 }]);
    expect(parseMidiBytes([0x9f, 61, 64])[0]).toMatchObject({ kind: 'noteon', channel: 15, midi: 61 });
    expect(parseMidiBytes([0x83, 62, 10])[0]).toMatchObject({ kind: 'noteoff', channel: 3, midi: 62 });
  });

  it('treats note on with velocity 0 as note off', () => {
    expect(parseMidiBytes([0x90, 60, 0])).toEqual([{ kind: 'noteoff', channel: 0, midi: 60, velocity: 0 }]);
  });

  it('parses sustain (CC64) and all-notes-off', () => {
    expect(parseMidiBytes([0xb0, 64, 127])).toEqual([{ kind: 'sustain', channel: 0, on: true }]);
    expect(parseMidiBytes([0xb2, 64, 63])).toEqual([{ kind: 'sustain', channel: 2, on: false }]);
    expect(parseMidiBytes([0xb0, 123, 0])).toEqual([{ kind: 'allnotesoff', channel: 0 }]);
    expect(parseMidiBytes([0xb0, 120, 0])).toEqual([{ kind: 'allnotesoff', channel: 0 }]);
    expect(parseMidiBytes([0xb0, 7, 100])).toEqual([]); // volume: ignored
  });

  it('ignores clock and active sensing, also between data bytes', () => {
    expect(parseMidiBytes([0xf8])).toEqual([]);
    expect(parseMidiBytes([0xfe])).toEqual([]);
    expect(parseMidiBytes([0x90, 0xf8, 60, 0xfe, 100])).toEqual([{ kind: 'noteon', channel: 0, midi: 60, velocity: 100 / 127 }]);
  });

  it('handles running status and several messages per packet', () => {
    const msgs = parseMidiBytes([0x90, 60, 100, 64, 100, 67, 0]);
    expect(msgs.map((m) => m.kind)).toEqual(['noteon', 'noteon', 'noteoff']);
  });

  it('skips program change, pitch bend and SysEx', () => {
    expect(parseMidiBytes([0xc0, 5, 0x90, 60, 100])).toHaveLength(1);
    expect(parseMidiBytes([0xe0, 0, 64])).toEqual([]);
    expect(parseMidiBytes([0xf0, 1, 2, 3, 0xf7, 0x90, 60, 1])).toHaveLength(1);
  });

  it('survives truncated and garbage input', () => {
    expect(parseMidiBytes(null)).toEqual([]);
    expect(parseMidiBytes([0x90, 60])).toEqual([]);
    expect(parseMidiBytes([0x90, 0x80, 60, 0])).toEqual([{ kind: 'noteoff', channel: 0, midi: 60, velocity: 0 }]);
    expect(parseMidiBytes([1, 2, 3])).toEqual([]);
    // Random bytes must terminate.
    const junk = Array.from({ length: 500 }, (_, i) => (i * 73 + 11) & 0xff);
    expect(() => parseMidiBytes(junk)).not.toThrow();
  });
});

describe('resolveMidiTimestamp', () => {
  it('accepts plausible timestamps and replaces bad ones', () => {
    expect(resolveMidiTimestamp(990, 1000)).toBe(990);
    expect(resolveMidiTimestamp(0, 1000)).toBe(1000);
    expect(resolveMidiTimestamp(undefined, 1000)).toBe(1000);
    expect(resolveMidiTimestamp(Date.now(), 1000)).toBe(1000); // epoch based
    expect(resolveMidiTimestamp(5000, 10000)).toBe(10000); // too old
  });
});

// ------------------------------------------------------------------ driver

describe('MidiInput', () => {
  it('reports unsupported without Web MIDI', async () => {
    const midi = new MidiInput({ requestMIDIAccess: null });
    expect(midi.isSupported()).toBe(false);
    expect(await midi.connect(createInputHub())).toBe('unsupported');
    expect(midi.errorMessage).toBe(describeMidiStatus('unsupported'));
  });

  it('reports denied access with a friendly message', async () => {
    const err = Object.assign(new Error('nope'), { name: 'SecurityError' });
    const midi = new MidiInput({ requestMIDIAccess: async () => Promise.reject(err) });
    const statuses: string[] = [];
    midi.onStatusChange((s) => statuses.push(s));
    expect(await midi.connect(createInputHub())).toBe('denied');
    expect(statuses).toEqual(['denied']);
    expect(midi.errorMessage).toMatch(/blocked/i);
  });

  it('reports no-devices and connects on hot-plug', async () => {
    const { access, midi, events } = setup([]);
    expect(await midi.connect(createInputHub())).toBe('no-devices');
    const hub2 = createInputHub();
    const got: InputNoteEvent[] = [];
    hub2.on((e) => got.push(e));
    await midi.connect(hub2);
    const kb = new FakeInput('k', 'Keyboard');
    const lists: number[] = [];
    midi.onDevicesChange((d) => lists.push(d.length));
    access.plug(kb);
    expect(midi.status).toBe('connected');
    expect(lists).toEqual([1]);
    kb.send([0x90, 60, 100], 995);
    expect(got).toHaveLength(1);
    expect(events).toHaveLength(0);
  });

  it('requests access without SysEx and emits notes with event timestamps', async () => {
    const { access, request, midi, hub, events } = setup();
    expect(await midi.connect(hub)).toBe('connected');
    expect(request).toHaveBeenCalledWith({ sysex: false });
    access.inputs.get('a')!.send([0x91, 60, 127], 990);
    access.inputs.get('a')!.send([0x81, 60, 0], 995);
    expect(events).toEqual([
      { type: 'on', midi: 60, velocity: 1, timeMs: 990, source: 'midi' },
      { type: 'off', midi: 60, velocity: 0, timeMs: 995, source: 'midi' },
    ]);
  });

  it('forwards sustain to the hub', async () => {
    const { access, midi, hub } = setup();
    await midi.connect(hub);
    access.inputs.get('a')!.send([0xb0, 64, 127]);
    expect(hub.sustain).toBe(true);
    access.inputs.get('a')!.send([0xb0, 64, 0]);
    expect(hub.sustain).toBe(false);
  });

  it('listens to the chosen device only, or to all when it is missing', async () => {
    const a = new FakeInput('a', 'A');
    const b = new FakeInput('b', 'B');
    const { midi, hub, events } = setup([a, b]);
    await midi.connect(hub, { deviceId: 'b' });
    expect(midi.activeInputIds).toEqual(['b']);
    a.send([0x90, 60, 100]);
    b.send([0x90, 62, 100]);
    expect(events.map((e) => e.midi)).toEqual([62]);
    midi.selectDevice('zzz');
    expect(midi.activeInputIds.sort()).toEqual(['a', 'b']);
    midi.selectDevice(null);
    expect(midi.activeInputIds.sort()).toEqual(['a', 'b']);
  });

  it('releases held notes when a device is unplugged', async () => {
    const a = new FakeInput('a', 'A');
    const { access, midi, hub, events } = setup([a]);
    await midi.connect(hub);
    a.send([0x90, 60, 100]);
    a.send([0x90, 64, 100]);
    access.unplug(a);
    expect(hub.held.size).toBe(0);
    expect(events.filter((e) => e.type === 'off').map((e) => e.midi).sort()).toEqual([60, 64]);
    expect(midi.status).toBe('no-devices');
  });

  it('releases held notes on all-notes-off and on disconnect', async () => {
    const a = new FakeInput('a', 'A');
    const { midi, hub } = setup([a]);
    await midi.connect(hub);
    a.send([0x90, 60, 100]);
    a.send([0xb0, 123, 0]);
    expect(hub.held.size).toBe(0);
    a.send([0x90, 62, 100]);
    midi.disconnect();
    expect(hub.held.size).toBe(0);
    expect(midi.status).toBe('idle');
    expect(a.onmidimessage).toBeNull();
  });

  it('lists devices with connected ones first', async () => {
    const { midi, hub } = setup([new FakeInput('z', 'Zeta', 'disconnected'), new FakeInput('y', 'Yamaha')]);
    await midi.connect(hub);
    expect(midi.devices.map((d) => [d.name, d.state])).toEqual([
      ['Yamaha', 'connected'],
      ['Zeta', 'disconnected'],
    ]);
  });

  it('does not echo by default; echoes notes to outputs when enabled', async () => {
    const out = new FakeOutput('o');
    const a = new FakeInput('a', 'A');
    const { midi, hub } = setup([a], [out]);
    await midi.connect(hub);
    a.send([0x90, 60, 127]);
    expect(out.sent).toEqual([]);
    midi.setEcho(true);
    a.send([0x90, 62, 127]);
    a.send([0x80, 62, 0]);
    expect(out.sent).toEqual([
      [0x90, 62, 127],
      [0x80, 62, 0],
    ]);
    // Disabling echo switches echoed notes off.
    midi.sendToOutputs({ type: 'on', midi: 70, velocity: 0.5 });
    midi.setEcho(false);
    expect(out.sent.at(-1)).toEqual([0x80, 70, 0]);
  });

  it('isolates a throwing status listener', async () => {
    const { midi, hub } = setup();
    midi.onStatusChange(() => {
      throw new Error('ui bug');
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(midi.connect(hub)).resolves.toBe('connected');
    spy.mockRestore();
  });
});

// ------------------------------------------------------------------ review: sustain must never stay stuck

describe('MidiInput sustain bookkeeping', () => {
  it('releases the sustain pedal when the device holding it is unplugged', async () => {
    const a = new FakeInput('a', 'A');
    const { access, midi, hub } = setup([a]);
    await midi.connect(hub);
    a.send([0xb0, 64, 127]);
    expect(hub.sustain).toBe(true);
    access.unplug(a);
    expect(hub.sustain).toBe(false);
  });

  it('releases the sustain pedal on disconnect()', async () => {
    const a = new FakeInput('a', 'A');
    const { midi, hub } = setup([a]);
    await midi.connect(hub);
    a.send([0xb0, 64, 127]);
    midi.disconnect();
    expect(hub.sustain).toBe(false);
  });

  it('keeps sustain while another device still holds its pedal down', async () => {
    const a = new FakeInput('a', 'A');
    const b = new FakeInput('b', 'B');
    const { access, midi, hub } = setup([a, b]);
    await midi.connect(hub);
    a.send([0xb0, 64, 127]);
    b.send([0xb0, 64, 127]);
    a.send([0xb0, 64, 0]);
    expect(hub.sustain).toBe(true); // b's pedal is still down
    access.unplug(b);
    expect(hub.sustain).toBe(false);
  });

  it('switching to another device releases the pedal of the device that is no longer listened to', async () => {
    const a = new FakeInput('a', 'A');
    const b = new FakeInput('b', 'B');
    const { midi, hub } = setup([a, b]);
    await midi.connect(hub);
    a.send([0xb0, 64, 127]);
    midi.selectDevice('b');
    expect(hub.sustain).toBe(false);
  });

  it('treats Reset All Controllers (CC121) as pedal up', async () => {
    expect(parseMidiBytes([0xb0, 121, 0])).toEqual([{ kind: 'sustain', channel: 0, on: false }]);
    const a = new FakeInput('a', 'A');
    const { midi, hub } = setup([a]);
    await midi.connect(hub);
    a.send([0xb0, 64, 127]);
    a.send([0xb0, 121, 0]);
    expect(hub.sustain).toBe(false);
  });
});

describe('MidiInput reconnect to another hub', () => {
  it('releases notes and the pedal on the previous hub', async () => {
    const a = new FakeInput('a', 'A');
    const { midi, hub } = setup([a]);
    await midi.connect(hub);
    a.send([0x90, 60, 100]);
    a.send([0xb0, 64, 127]);
    const hub2 = createInputHub();
    await midi.connect(hub2);
    expect(hub.held.size).toBe(0);
    expect(hub.sustain).toBe(false);
    a.send([0x90, 62, 100]);
    expect([...hub2.held]).toEqual([62]);
    expect(hub.held.size).toBe(0);
  });
});
