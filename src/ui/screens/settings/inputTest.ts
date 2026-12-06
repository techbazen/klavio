/**
 * React hooks for live input tests (Settings "Piano verbinden" and onboarding "Speel een C").
 * Each hook owns its own InputHub/driver while mounted, so testing never interferes with the
 * player's input service.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MidiDeviceInfo } from '../../../core/contracts';
import type { InputNoteEvent } from '../../../core/types';
import { createInputHub, type InputHubExt } from '../../../input/hub';
import { MidiInput, type MidiStatus } from '../../../input/midi';
import { LocalMic, type MicState } from './localMic';

/** One hub per component instance. */
export function useTestHub(): InputHubExt {
  const ref = useRef<InputHubExt | null>(null);
  if (!ref.current) ref.current = createInputHub();
  return ref.current;
}

export type MidiTestStatus = MidiStatus | 'connecting';

export interface MidiTest {
  status: MidiTestStatus;
  devices: MidiDeviceInfo[];
  /** Ids of the inputs being listened to right now. */
  activeIds: string[];
  supported: boolean;
  retry: () => void;
}

/** Connect Web MIDI to `hub` while `enabled`; follows hot-plugging and device selection. */
export function useMidiTest(hub: InputHubExt, enabled: boolean, deviceId: string | null): MidiTest {
  const midiRef = useRef<MidiInput | null>(null);
  const [status, setStatus] = useState<MidiTestStatus>('idle');
  const [devices, setDevices] = useState<MidiDeviceInfo[]>([]);
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const deviceRef = useRef(deviceId);
  useEffect(() => {
    deviceRef.current = deviceId;
  }, [deviceId]);
  const supported = MidiInput.isSupported();

  useEffect(() => {
    if (!enabled) return;
    const midi = new MidiInput();
    midiRef.current = midi;
    let alive = true;
    const refresh = () => {
      if (!alive) return;
      setDevices(midi.devices);
      setActiveIds(midi.activeInputIds);
    };
    const offStatus = midi.onStatusChange((s) => {
      if (!alive) return;
      setStatus(s);
      refresh();
    });
    const offDevices = midi.onDevicesChange(refresh);
    setStatus('connecting');
    void midi.connect(hub, { deviceId: deviceRef.current }).then((s) => {
      if (!alive) return;
      setStatus(s);
      refresh();
    });
    return () => {
      alive = false;
      offStatus();
      offDevices();
      midi.disconnect();
      hub.releaseAll('midi');
      if (midiRef.current === midi) midiRef.current = null;
    };
  }, [hub, enabled, attempt]);

  useEffect(() => {
    const midi = midiRef.current;
    if (!midi || !enabled) return;
    midi.selectDevice(deviceId);
    setActiveIds(midi.activeInputIds);
  }, [deviceId, enabled]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  return { status, devices, activeIds, supported, retry };
}

export interface MicTest {
  state: MicState;
  mic: LocalMic;
  start: () => Promise<void>;
  stop: () => void;
}

/** A microphone detector feeding `hub`; stopped automatically on unmount. */
export function useMicTest(hub: InputHubExt, sensitivity: number): MicTest {
  const ref = useRef<LocalMic | null>(null);
  if (!ref.current) ref.current = new LocalMic(hub, sensitivity);
  const mic = ref.current;
  const [state, setState] = useState<MicState>(mic.state);

  useEffect(() => mic.onState(setState), [mic]);
  useEffect(() => () => mic.stop(), [mic]);
  useEffect(() => mic.setSensitivity(sensitivity), [mic, sensitivity]);

  const start = useCallback(() => mic.start(), [mic]);
  const stop = useCallback(() => mic.stop(), [mic]);
  return { state, mic, start, stop };
}

export interface HeldKeys {
  held: ReadonlySet<number>;
  last: InputNoteEvent | null;
  sustain: boolean;
  /** Increments on every note-on (for one-shot animations keyed on it). */
  strikes: number;
}

/** Live view of the keys held on `hub`, the last note-on and the sustain pedal. */
export function useHeldKeys(hub: InputHubExt, onNote?: (e: InputNoteEvent) => void): HeldKeys {
  const [state, setState] = useState<HeldKeys>({ held: new Set(), last: null, sustain: hub.sustain, strikes: 0 });
  const cb = useRef(onNote);
  useEffect(() => {
    cb.current = onNote;
  });
  useEffect(() => {
    const offNote = hub.on((e) => {
      setState((s) => ({
        held: new Set(hub.held),
        last: e.type === 'on' ? e : s.last,
        sustain: hub.sustain,
        strikes: e.type === 'on' ? s.strikes + 1 : s.strikes,
      }));
      cb.current?.(e);
    });
    const offSustain = hub.onSustain((on) => setState((s) => ({ ...s, sustain: on })));
    return () => {
      offNote();
      offSustain();
    };
  }, [hub]);
  return state;
}
