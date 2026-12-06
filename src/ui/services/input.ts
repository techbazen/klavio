/**
 * App-wide input service: one InputHub that merges the MIDI piano, the microphone and the
 * computer keyboard. Screens add their own on-screen keyboard by emitting 'touch' events on
 * `hub`. Started lazily (the first screen that needs input calls ensureStarted) and kept alive
 * for the whole session, so a MIDI piano stays connected when moving between screens.
 */
import type { AppSettings, InputNoteEvent } from '../../core/types';
import { getAudioEngine } from '../../audio';
import { attachComputerKeyboard, type ComputerKeyboardHandle } from '../../input/computerKeyboard';
import { createInputHub, type InputHubExt } from '../../input/hub';
import { MidiInput, type MidiStatus } from '../../input/midi';
import { MicVerifierImpl, type MicState } from '../../input/mic';
import { diag } from './diagnostics';

export interface InputStatus {
  /** Name of the connected MIDI piano, if any. */
  midiName: string | null;
  midiStatus: MidiStatus;
  /** True while the microphone listens. */
  mic: boolean;
  micState: MicState;
  micError: string | null;
}

type StatusListener = (s: InputStatus) => void;

/** How long ensureStarted waits for the browser's MIDI permission before going on without it. */
const MIDI_TIMEOUT_MS = 2500;

class InputService {
  readonly hub: InputHubExt = createInputHub({ onListenerError: (e, ctx) => diag('error', `input listener ${ctx}: ${String(e)}`) });
  private midi: MidiInput | null = null;
  private mic: MicVerifierImpl | null = null;
  private keyboard: ComputerKeyboardHandle | null = null;
  private listeners = new Set<StatusListener>();
  private expected: (() => number[]) | null = null;
  private expectedTimer = 0;
  private starting: Promise<void> | null = null;
  private midiDeviceId: string | null = null;
  private soundForMidi = false;

  constructor() {
    // Sustain pedal of the MIDI piano also holds the tablet's sound when the tablet plays along.
    this.hub.onSustain((on) => {
      if (this.soundForMidi) getAudioEngine().setSustain(on);
    });
  }

  get status(): InputStatus {
    const midiStatus = this.midi?.status ?? 'idle';
    const devices = this.midi?.devices ?? [];
    const active = this.midi?.activeInputIds ?? [];
    const dev = devices.find((d) => active.includes(d.id)) ?? (midiStatus === 'connected' ? devices[0] : undefined);
    return {
      midiName: midiStatus === 'connected' && dev ? dev.name || 'MIDI' : null,
      midiStatus,
      mic: this.mic?.running ?? false,
      micState: this.mic?.state ?? 'idle',
      micError: this.mic?.errorMessage ?? null,
    };
  }

  onStatus(cb: StatusListener): () => void {
    this.listeners.add(cb);
    cb(this.status);
    return () => this.listeners.delete(cb);
  }

  private notify() {
    const s = this.status;
    for (const l of this.listeners) {
      try {
        l(s);
      } catch (e) {
        diag('error', `input status listener: ${String(e)}`);
      }
    }
  }

  /** Connect the sources that the settings ask for. Safe to call repeatedly. */
  ensureStarted(settings: AppSettings): Promise<void> {
    this.soundForMidi = settings.midiOutputEcho;
    if (!this.keyboard) this.keyboard = attachComputerKeyboard(this.hub);
    const run = async () => {
      if (settings.inputMode === 'auto' || settings.inputMode === 'midi') await this.startMidi(settings.midiInputId);
      else this.stopMidi();
      if (settings.inputMode === 'mic') await this.startMic(settings.micSensitivity);
      else this.stopMic();
      this.notify();
    };
    const prev = this.starting ?? Promise.resolve();
    this.starting = prev.then(run, run).finally(() => (this.starting = null));
    return this.starting;
  }

  private async startMidi(deviceId: string | null) {
    if (!MidiInput.isSupported()) return;
    if (!this.midi) {
      this.midi = new MidiInput();
      this.midi.onStatusChange((s) => {
        diag('info', `midi: ${s}`);
        if (s !== 'connected') this.hub.releaseAll('midi');
        this.notify();
      });
      this.midi.onDevicesChange(() => this.notify());
    } else if (this.midi.status === 'connected' && deviceId === this.midiDeviceId) {
      return;
    }
    this.midiDeviceId = deviceId;
    const connect = this.midi.connect(this.hub, { deviceId }).catch((e) => {
      diag('warn', `midi connect failed: ${String(e)}`);
      return 'error' as MidiStatus;
    });
    // Do not block the screen on a permission prompt that the user may never answer.
    await Promise.race([connect, new Promise((r) => setTimeout(r, MIDI_TIMEOUT_MS))]);
  }

  private stopMidi() {
    if (!this.midi) return;
    this.midi.disconnect();
    this.hub.releaseAll('midi');
  }

  /** Start microphone note recognition. Call from a user gesture where possible. */
  async startMic(sensitivity = 0.5): Promise<MicState> {
    if (!this.mic) {
      this.mic = new MicVerifierImpl(this.hub, { audioContext: () => getAudioEngine().ctx, sensitivity });
      this.mic.onState((s) => {
        diag('info', `mic: ${s}`);
        if (s !== 'running') this.hub.releaseAll('mic');
        this.notify();
      });
    }
    this.mic.setSensitivity(sensitivity);
    if (!this.mic.running) await this.mic.start();
    this.syncExpected();
    return this.mic.state;
  }

  stopMic() {
    if (!this.mic) return;
    this.mic.stop();
    this.hub.releaseAll('mic');
  }

  get micVerifier(): MicVerifierImpl | null {
    return this.mic;
  }

  get midiInput(): MidiInput | null {
    return this.midi;
  }

  /** Notes the app plays itself through the speaker: the microphone must not count them. */
  guardPlayback(midi: number, untilMs: number, fromMs?: number) {
    this.mic?.setPlaybackGuard([midi], untilMs, fromMs);
  }

  /** The app plays a sound effect (stars, success jingle): the microphone ignores everything briefly. */
  ignoreMicFor(ms: number) {
    this.mic?.ignoreUntil(performance.now() + ms);
  }

  /** What the practice engine waits for: helps the microphone pick the right note. */
  setExpectedProvider(fn: (() => number[]) | null) {
    this.expected = fn;
    if (!fn) {
      clearInterval(this.expectedTimer);
      this.expectedTimer = 0;
      this.mic?.setExpected([]);
      return;
    }
    this.syncExpected();
  }

  private syncExpected() {
    if (!this.expected || !this.mic?.running || this.expectedTimer) return;
    this.expectedTimer = window.setInterval(() => {
      if (!this.expected || !this.mic?.running) return;
      try {
        this.mic.setExpected(this.expected());
      } catch {
        /* provider gone */
      }
    }, 50);
  }

  /** Feed one note event from a screen-local source (touch). */
  emit(e: InputNoteEvent) {
    this.hub.emit(e);
  }
}

let service: InputService | null = null;

export function getInputService(): InputService {
  if (!service) {
    service = new InputService();
    if (typeof window !== 'undefined') {
      // No stuck keys when the app goes to the background.
      window.addEventListener('blur', () => service?.hub.releaseAll('keyboard'));
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          service?.hub.releaseAll('keyboard');
          service?.hub.releaseAll('touch');
        }
      });
    }
  }
  return service;
}

export type { InputService };
