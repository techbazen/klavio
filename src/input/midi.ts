/**
 * Web MIDI input driver.
 *
 *  - Connects to one input (deviceId) or to all inputs (deviceId null / not found).
 *  - Hot-plug: devices appearing/disappearing are picked up through MIDIAccess.onstatechange;
 *    notes held on a device that disappears are released so nothing stays stuck.
 *  - Parses note on (0x9n, vel > 0), note off (0x8n, or 0x9n with vel 0), sustain (CC64 >= 64 on,
 *    CC121 reset-all-controllers = off), all-notes-off / all-sound-off (CC123 / CC120) on all 16
 *    channels. The hub's sustain is on while any listened-to device holds its pedal down; a device
 *    that is unplugged, deselected or disconnected releases its pedal. System real-time messages
 *    (clock, active sensing, ...) and SysEx are ignored.
 *  - Timestamps come from MIDIMessageEvent.timeStamp (same base as performance.now()); a missing
 *    or implausible stamp falls back to performance.now().
 *  - Optional output echo (off by default) for keyboards without local sound: incoming notes and
 *    notes passed to sendToOutputs() are forwarded to the MIDI outputs.
 */
import type { MidiDeviceInfo, InputHub } from '../core/contracts';
import type { InputNoteEvent } from '../core/types';
import { SafeEmitter, type InputHubExt } from './hub';

export type MidiStatus = 'idle' | 'unsupported' | 'denied' | 'no-devices' | 'connected' | 'error';

// ------------------------------------------------------------------ minimal Web MIDI shapes
// Structural subsets of the Web MIDI API so the driver can be tested with plain fakes.

export interface MidiMessageEventLike {
  data: Uint8Array | null;
  timeStamp?: number;
}

export interface MidiPortLike {
  id: string;
  name?: string | null;
  manufacturer?: string | null;
  state: 'connected' | 'disconnected' | string;
  type?: 'input' | 'output' | string;
}

export interface MidiInputLike extends MidiPortLike {
  onmidimessage: ((e: MidiMessageEventLike) => void) | null;
}

export interface MidiOutputLike extends MidiPortLike {
  send(data: number[] | Uint8Array, timestamp?: number): void;
}

export interface MidiConnectionEventLike {
  port?: MidiPortLike | null;
}

export interface MidiAccessLike {
  inputs: { forEach(cb: (port: MidiInputLike) => void): void } | Iterable<[string, MidiInputLike]>;
  outputs: { forEach(cb: (port: MidiOutputLike) => void): void } | Iterable<[string, MidiOutputLike]>;
  onstatechange: ((e: MidiConnectionEventLike) => void) | null;
}

export type RequestMidiAccess = (options: { sysex: boolean }) => Promise<MidiAccessLike>;

// ------------------------------------------------------------------ message parsing (pure)

export type MidiMessage =
  | { kind: 'noteon'; channel: number; midi: number; velocity: number }
  | { kind: 'noteoff'; channel: number; midi: number; velocity: number }
  | { kind: 'sustain'; channel: number; on: boolean }
  | { kind: 'allnotesoff'; channel: number };

/** Number of data bytes that follow a channel-voice status byte. */
function dataLength(status: number): number {
  const type = status & 0xf0;
  return type === 0xc0 || type === 0xd0 ? 1 : 2;
}

/**
 * Parse raw MIDI bytes into the messages Klavio cares about. Handles several messages in one
 * buffer and running status (both should not occur with Web MIDI, but some drivers batch).
 * System messages are skipped; real-time bytes (0xF8..0xFF) may appear anywhere and are dropped.
 */
export function parseMidiBytes(data: ArrayLike<number> | null | undefined): MidiMessage[] {
  const out: MidiMessage[] = [];
  if (!data) return out;
  let running = 0;
  let i = 0;
  const n = data.length;
  while (i < n) {
    const b = data[i] & 0xff;
    if (b >= 0xf8) {
      // Real-time: clock, start/stop, active sensing, reset. Single byte, no effect on running status.
      i++;
      continue;
    }
    if (b >= 0xf0) {
      // System common / SysEx: skip until the next status byte; cancels running status.
      running = 0;
      i++;
      while (i < n && (data[i] & 0x80) === 0) i++;
      continue;
    }
    let status: number;
    if (b & 0x80) {
      status = b;
      running = b;
      i++;
    } else if (running) {
      status = running;
    } else {
      i++; // stray data byte
      continue;
    }
    const len = dataLength(status);
    // Collect the data bytes; real-time bytes may be interleaved and are skipped. Another status
    // byte means a truncated message: drop it and resynchronise there. The loop always
    // advances, so malformed input cannot loop forever.
    let d1 = -1;
    let d2 = len > 1 ? -1 : 0;
    let truncated = false;
    while (i < n && (d1 < 0 || d2 < 0)) {
      const v = data[i] & 0xff;
      if (v >= 0xf8) {
        i++;
        continue;
      }
      if (v & 0x80) {
        truncated = true;
        break;
      }
      if (d1 < 0) d1 = v;
      else d2 = v;
      i++;
    }
    if (truncated) continue;
    if (d1 < 0 || d2 < 0) break; // incomplete message at the end of the buffer
    const type = status & 0xf0;
    const channel = status & 0x0f;
    if (type === 0x90) {
      if (d2 > 0) out.push({ kind: 'noteon', channel, midi: d1, velocity: d2 / 127 });
      else out.push({ kind: 'noteoff', channel, midi: d1, velocity: 0 });
    } else if (type === 0x80) {
      out.push({ kind: 'noteoff', channel, midi: d1, velocity: d2 / 127 });
    } else if (type === 0xb0) {
      if (d1 === 64) out.push({ kind: 'sustain', channel, on: d2 >= 64 });
      // Reset All Controllers resets the damper pedal too.
      else if (d1 === 121) out.push({ kind: 'sustain', channel, on: false });
      else if (d1 === 123 || d1 === 120) out.push({ kind: 'allnotesoff', channel });
    }
  }
  return out;
}

/**
 * Event timestamps share performance.now()'s time origin. Some (older) implementations deliver 0
 * or an epoch-based value; such values are replaced by `now`.
 */
export function resolveMidiTimestamp(timeStamp: number | undefined, now: number): number {
  if (typeof timeStamp !== 'number' || !Number.isFinite(timeStamp) || timeStamp <= 0) return now;
  // Accept stamps slightly in the future (clock jitter) and up to 2 s in the past (busy main thread).
  if (timeStamp > now + 50 || timeStamp < now - 2000) return now;
  return timeStamp;
}

/** Human readable explanation for a status (English; UI may translate by status code). */
export function describeMidiStatus(status: MidiStatus): string {
  switch (status) {
    case 'idle':
      return 'MIDI is not connected yet.';
    case 'unsupported':
      return 'This browser does not support Web MIDI. Use Chrome on Android or desktop, or use the microphone instead.';
    case 'denied':
      return 'Access to MIDI devices was blocked. Allow MIDI access in the browser site settings and try again.';
    case 'no-devices':
      return 'No MIDI keyboard found. Connect your keyboard with a USB (OTG) cable and switch it on.';
    case 'connected':
      return 'MIDI keyboard connected.';
    case 'error':
      return 'Could not open MIDI. Reconnect the keyboard and try again.';
  }
}

function portsOf<T>(map: { forEach(cb: (port: T) => void): void } | Iterable<[string, T]>): T[] {
  const out: T[] = [];
  const m = map as { forEach?: unknown };
  if (typeof m.forEach === 'function') {
    (map as { forEach(cb: (port: T) => void): void }).forEach((p) => out.push(p));
  } else {
    for (const [, p] of map as Iterable<[string, T]>) out.push(p);
  }
  return out;
}

function infoOf(p: MidiPortLike): MidiDeviceInfo {
  return {
    id: String(p.id),
    name: (p.name ?? '').trim() || 'MIDI device',
    manufacturer: (p.manufacturer ?? '').trim(),
    state: p.state === 'disconnected' ? 'disconnected' : 'connected',
  };
}

function classifyError(err: unknown): MidiStatus {
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'denied';
  if (name === 'NotSupportedError') return 'unsupported';
  return 'error';
}

export interface MidiInputOptions {
  /** Inject a requestMIDIAccess implementation (tests). Default: navigator.requestMIDIAccess. */
  requestMIDIAccess?: RequestMidiAccess | null;
  /** Clock (ms, performance.now() base). */
  now?: () => number;
}

export interface MidiConnectOptions {
  /** Input to listen to; null/undefined (or an id that is not present) listens to all inputs. */
  deviceId?: string | null;
  /** Forward notes to MIDI outputs (for keyboards without local sound). Default false. */
  echo?: boolean;
  /** Output to echo to; null = all outputs. */
  outputId?: string | null;
}

const ECHO_CHANNEL = 0;

export class MidiInput {
  private readonly requestAccess: RequestMidiAccess | null;
  private readonly now: () => number;
  private access: MidiAccessLike | null = null;
  private hub: InputHub | null = null;
  private wantedId: string | null = null;
  /** Inputs we attached a handler to, by id. */
  private attached = new Map<string, MidiInputLike>();
  /** Notes held per input id (to release them when the device disappears). */
  private heldByDevice = new Map<string, Set<number>>();
  /** Inputs whose sustain pedal is currently down. */
  private sustainBy = new Set<string>();
  private _status: MidiStatus = 'idle';
  private _error: string | null = null;
  private echo = false;
  private echoOutputId: string | null = null;
  /** Notes we switched on at the outputs, so they can be switched off on disable/disconnect. */
  private echoedOn = new Set<number>();
  private connectSeq = 0;

  private readonly statusEmitter = new SafeEmitter<[MidiStatus]>('midi status listener');
  private readonly devicesEmitter = new SafeEmitter<[MidiDeviceInfo[]]>('midi devices listener');

  constructor(options: MidiInputOptions = {}) {
    this.now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    if (options.requestMIDIAccess !== undefined) {
      this.requestAccess = options.requestMIDIAccess;
    } else {
      const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { requestMIDIAccess?: unknown }) : null;
      this.requestAccess =
        nav && typeof nav.requestMIDIAccess === 'function'
          ? (opts) => (nav.requestMIDIAccess as (o: { sysex: boolean }) => Promise<MidiAccessLike>).call(nav, opts)
          : null;
    }
  }

  /** True when the browser exposes Web MIDI (Chrome/Edge/Opera, incl. Chrome on Android). */
  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess === 'function';
  }

  isSupported(): boolean {
    return this.requestAccess !== null;
  }

  get status(): MidiStatus {
    return this._status;
  }

  /** Friendly description of the last failure (or of the status), for the UI. */
  get errorMessage(): string | null {
    return this._error;
  }

  /** All known inputs (connected ones first). */
  get devices(): MidiDeviceInfo[] {
    if (!this.access) return [];
    return portsOf<MidiInputLike>(this.access.inputs)
      .map(infoOf)
      .sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'connected' ? -1 : 1));
  }

  get outputs(): MidiDeviceInfo[] {
    if (!this.access) return [];
    return portsOf<MidiOutputLike>(this.access.outputs).map(infoOf);
  }

  /** Ids of the inputs currently being listened to. */
  get activeInputIds(): string[] {
    return [...this.attached.keys()];
  }

  onStatusChange(cb: (status: MidiStatus) => void): () => void {
    return this.statusEmitter.on(cb);
  }

  onDevicesChange(cb: (devices: MidiDeviceInfo[]) => void): () => void {
    return this.devicesEmitter.on(cb);
  }

  /**
   * Request MIDI access and start listening. Safe to call again (e.g. to change device); the
   * previous connection is replaced. Never throws: failures are reported through the status.
   */
  async connect(hub: InputHub, opts: MidiConnectOptions = {}): Promise<MidiStatus> {
    const seq = ++this.connectSeq;
    if (this.hub && this.hub !== hub) this.releaseHub();
    this.hub = hub;
    this.wantedId = opts.deviceId ?? null;
    if (opts.echo !== undefined) this.setEcho(opts.echo, opts.outputId ?? null);
    if (!this.requestAccess) {
      this.setStatus('unsupported', describeMidiStatus('unsupported'));
      return this._status;
    }
    if (!this.access) {
      let access: MidiAccessLike;
      try {
        access = await this.requestAccess({ sysex: false });
      } catch (err) {
        if (seq !== this.connectSeq) return this._status;
        const st = classifyError(err);
        const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
        this.setStatus(st, describeMidiStatus(st) + (st === 'error' ? detail : ''));
        return this._status;
      }
      if (seq !== this.connectSeq) return this._status; // superseded by disconnect()/connect()
      if (!access) {
        this.setStatus('error', describeMidiStatus('error'));
        return this._status;
      }
      this.access = access;
      access.onstatechange = (e) => this.handleStateChange(e);
    }
    this.syncInputs();
    this.devicesEmitter.emit(this.devices);
    return this._status;
  }

  /** Switch to another input (null = all) without re-requesting access. */
  selectDevice(deviceId: string | null): void {
    this.wantedId = deviceId;
    if (this.access) this.syncInputs();
  }

  /**
   * Stop listening, release held notes and the sustain pedal. The next connect() requests MIDI
   * access again (the browser remembers the permission, so this is quick).
   */
  disconnect(): void {
    this.connectSeq++;
    for (const id of [...this.attached.keys()]) this.detachInput(id);
    // Pedal state of inputs that were never attached (cannot normally happen) is dropped too.
    if (this.sustainBy.size > 0) {
      this.sustainBy.clear();
      this.applySustain(this.now());
    }
    this.allEchoOff();
    if (this.access) this.access.onstatechange = null;
    this.access = null;
    this.hub = null;
    this.setStatus('idle', null);
  }

  /** Enable/disable forwarding of notes to MIDI outputs. Disabling switches echoed notes off. */
  setEcho(enabled: boolean, outputId: string | null = null): void {
    if (!enabled) this.allEchoOff();
    this.echo = !!enabled;
    this.echoOutputId = outputId;
  }

  get echoEnabled(): boolean {
    return this.echo;
  }

  /**
   * Send a note to the MIDI outputs (only when echo is enabled). Used for incoming notes and for
   * app-generated notes (auto-play) on keyboards whose local sound is off.
   */
  sendToOutputs(e: Pick<InputNoteEvent, 'type' | 'midi' | 'velocity'>): void {
    if (!this.echo || !this.access) return;
    const midi = Math.round(e.midi);
    if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
    const vel = Math.max(1, Math.min(127, Math.round((Number.isFinite(e.velocity) ? e.velocity : 0.7) * 127)));
    const bytes = e.type === 'on' ? [0x90 | ECHO_CHANNEL, midi, vel] : [0x80 | ECHO_CHANNEL, midi, 0];
    if (e.type === 'on') this.echoedOn.add(midi);
    else this.echoedOn.delete(midi);
    this.sendRaw(bytes);
  }

  // ---------------------------------------------------------------- internals

  private sendRaw(bytes: number[]): void {
    if (!this.access) return;
    for (const out of portsOf<MidiOutputLike>(this.access.outputs)) {
      if (out.state === 'disconnected') continue;
      if (this.echoOutputId && out.id !== this.echoOutputId) continue;
      try {
        out.send(bytes);
      } catch (err) {
        // A port that vanished between enumeration and send: ignore, hot-plug will clean up.
        console.warn('[midi] send failed', err);
      }
    }
  }

  private allEchoOff(): void {
    if (this.echoedOn.size === 0) return;
    const notes = [...this.echoedOn];
    this.echoedOn.clear();
    if (!this.echo || !this.access) return;
    for (const midi of notes) this.sendRaw([0x80 | ECHO_CHANNEL, midi, 0]);
  }

  private setStatus(status: MidiStatus, message: string | null): void {
    this._error = message;
    if (status === this._status) return;
    this._status = status;
    this.statusEmitter.emit(status);
  }

  private handleStateChange(e: MidiConnectionEventLike): void {
    if (!this.access) return;
    const port = e?.port;
    if (port && port.type === 'input' && port.state === 'disconnected') this.detachInput(String(port.id));
    this.syncInputs();
    this.devicesEmitter.emit(this.devices);
  }

  /** Attach/detach handlers so exactly the wanted, connected inputs are listened to. */
  private syncInputs(): void {
    if (!this.access) return;
    const connected = portsOf<MidiInputLike>(this.access.inputs).filter((p) => p.state !== 'disconnected');
    const wanted = this.wantedId ? connected.filter((p) => String(p.id) === this.wantedId) : [];
    // A remembered device that is not plugged in must not leave the user without input.
    const targets = wanted.length > 0 ? wanted : connected;
    const targetIds = new Set(targets.map((p) => String(p.id)));
    for (const id of [...this.attached.keys()]) if (!targetIds.has(id)) this.detachInput(id);
    for (const p of targets) {
      const id = String(p.id);
      if (this.attached.get(id) === p) continue;
      if (this.attached.has(id)) this.detachInput(id);
      this.attachInput(p);
    }
    if (targets.length === 0) this.setStatus('no-devices', describeMidiStatus('no-devices'));
    else this.setStatus('connected', null);
  }

  private attachInput(port: MidiInputLike): void {
    const id = String(port.id);
    port.onmidimessage = (ev) => this.handleMessage(id, ev);
    this.attached.set(id, port);
  }

  private detachInput(id: string): void {
    const port = this.attached.get(id);
    if (port) {
      try {
        port.onmidimessage = null;
      } catch {
        // Port object may be dead after unplugging.
      }
    }
    this.attached.delete(id);
    const t = this.now();
    this.releaseDevice(id, t);
    // A pedal held on a device we no longer listen to would otherwise stay down forever.
    if (this.sustainBy.delete(id)) this.applySustain(t);
  }

  /** Release every held note and the pedal on the current hub (before switching hubs). */
  private releaseHub(): void {
    const t = this.now();
    for (const id of [...this.heldByDevice.keys()]) this.releaseDevice(id, t);
    if (this.sustainBy.size > 0) {
      this.sustainBy.clear();
      this.applySustain(t);
    }
  }

  /** Push the combined pedal state (down while any device holds it) to the hub. */
  private applySustain(timeMs: number): void {
    const ext = this.hub as Partial<InputHubExt> | null;
    if (ext && typeof ext.setSustain === 'function') ext.setSustain(this.sustainBy.size > 0, timeMs);
  }

  private releaseDevice(id: string, timeMs: number): void {
    const notes = this.heldByDevice.get(id);
    if (!notes || notes.size === 0) return;
    const hub = this.hub;
    const list = [...notes];
    notes.clear();
    for (const midi of list) {
      if (!this.isHeldElsewhere(midi, id)) {
        hub?.emit({ type: 'off', midi, velocity: 0, timeMs, source: 'midi' });
        if (this.echo) this.sendToOutputs({ type: 'off', midi, velocity: 0 });
      }
    }
  }

  private isHeldElsewhere(midi: number, exceptId: string): boolean {
    for (const [id, set] of this.heldByDevice) if (id !== exceptId && set.has(midi)) return true;
    return false;
  }

  private handleMessage(deviceId: string, ev: MidiMessageEventLike): void {
    const hub = this.hub;
    if (!hub) return;
    let msgs: MidiMessage[];
    try {
      msgs = parseMidiBytes(ev?.data);
    } catch {
      return;
    }
    if (msgs.length === 0) return;
    const timeMs = resolveMidiTimestamp(ev?.timeStamp, this.now());
    let held = this.heldByDevice.get(deviceId);
    if (!held) {
      held = new Set();
      this.heldByDevice.set(deviceId, held);
    }
    for (const m of msgs) {
      switch (m.kind) {
        case 'noteon':
          held.add(m.midi);
          hub.emit({ type: 'on', midi: m.midi, velocity: m.velocity, timeMs, source: 'midi' });
          if (this.echo) this.sendToOutputs({ type: 'on', midi: m.midi, velocity: m.velocity });
          break;
        case 'noteoff':
          held.delete(m.midi);
          if (this.isHeldElsewhere(m.midi, deviceId)) break;
          hub.emit({ type: 'off', midi: m.midi, velocity: m.velocity, timeMs, source: 'midi' });
          if (this.echo) this.sendToOutputs({ type: 'off', midi: m.midi, velocity: 0 });
          break;
        case 'sustain':
          if (m.on) this.sustainBy.add(deviceId);
          else this.sustainBy.delete(deviceId);
          this.applySustain(timeMs);
          break;
        case 'allnotesoff':
          this.releaseDevice(deviceId, timeMs);
          break;
      }
    }
  }
}
