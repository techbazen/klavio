/**
 * Input for the recorder. Listens to the app-wide input service (MIDI piano over USB/Bluetooth,
 * and whatever else the service has started) and adds two local sources that only exist while
 * the recorder is open: the on-screen keyboard and the computer keyboard (A W S E D F T G ...).
 * The local sources use a private hub, so nothing leaks into the shared hub; duplicate events
 * (e.g. when the service also listens to the computer keyboard) are filtered out here.
 */
import type { AppSettings, InputNoteEvent } from '../../../core/types';
import { attachComputerKeyboard } from '../../../input/computerKeyboard';
import { createInputHub } from '../../../input/hub';
import { getInputService } from '../../services/input';

export interface RecorderInput {
  /** Feed a press/release from the on-screen keyboard. */
  touch(type: 'on' | 'off', midi: number): void;
  setOctaveShift(shift: number): void;
  readonly octaveShift: number;
  /** Release every local note (e.g. when recording stops). */
  releaseLocal(): void;
  dispose(): void;
}

const DUP_WINDOW_MS = 40;
/** After a local key is released its sound still rings; a microphone must not record that echo. */
const MIC_ECHO_MS = 350;

export function connectRecorderInput(opts: {
  settings: AppSettings;
  onNote: (e: InputNoteEvent) => void;
  onMidiName: (name: string | null) => void;
  onOctaveChange: (shift: number) => void;
}): RecorderInput {
  const held = new Map<number, number>();
  const handle = (e: InputNoteEvent) => {
    if (e.type === 'on') {
      const prev = held.get(e.midi);
      if (prev !== undefined && Math.abs(e.timeMs - prev) < DUP_WINDOW_MS) return;
      held.set(e.midi, e.timeMs);
    } else {
      if (!held.has(e.midi)) return;
      held.delete(e.midi);
    }
    opts.onNote(e);
  };

  // Notes we sound ourselves (on-screen / computer keyboard): held = Infinity, released = time.
  const localSounding = new Map<number, number>();
  const isMicEcho = (e: InputNoteEvent) => {
    if (e.source !== 'mic') return false;
    const until = localSounding.get(e.midi);
    return until !== undefined && e.timeMs < until;
  };

  const local = createInputHub();
  const offLocal = local.on((e) => {
    localSounding.set(e.midi, e.type === 'on' ? Infinity : e.timeMs + MIC_ECHO_MS);
    handle(e);
  });
  const kb = attachComputerKeyboard(local, { onOctaveChange: opts.onOctaveChange });

  const offs: (() => void)[] = [];
  try {
    const svc = getInputService();
    offs.push(svc.hub.on((e: InputNoteEvent) => (isMicEcho(e) ? undefined : handle(e))));
    offs.push(svc.onStatus((s: { midiName?: string | null }) => opts.onMidiName(s.midiName ?? null)));
    void Promise.resolve(svc.ensureStarted(opts.settings)).catch((err: unknown) => console.info('input service not started', err));
  } catch (err) {
    // Without the shared service the on-screen and computer keyboards still work.
    console.info('input service unavailable', err);
  }

  return {
    touch(type, midi) {
      local.emit({ type, midi, velocity: type === 'on' ? 0.75 : 0, timeMs: performance.now(), source: 'touch' });
    },
    setOctaveShift(shift) {
      kb.setOctaveShift(shift);
    },
    get octaveShift() {
      return kb.octaveShift;
    },
    releaseLocal() {
      local.releaseAll();
    },
    dispose() {
      local.releaseAll();
      kb();
      offLocal();
      for (const off of offs) off();
      try {
        getInputService().stopMic();
      } catch {
        /* service unavailable */
      }
    },
  };
}
