/**
 * Public surface of the input module: the InputHub that merges every note source, Web MIDI,
 * the computer keyboard, microphone note verification and latency calibration.
 */
export { createInputHub, sanitizeInputEvent, SafeEmitter } from './hub';
export type { InputHubExt, InputHubOptions, InputSource, SustainListener, ListenerErrorHandler } from './hub';

export { MidiInput, parseMidiBytes, resolveMidiTimestamp, describeMidiStatus } from './midi';
export type {
  MidiStatus,
  MidiMessage,
  MidiInputOptions,
  MidiConnectOptions,
  MidiAccessLike,
  MidiInputLike,
  MidiOutputLike,
  MidiPortLike,
  MidiMessageEventLike,
  MidiConnectionEventLike,
  RequestMidiAccess,
} from './midi';

export {
  attachComputerKeyboard,
  computerKeyToMidi,
  clampOctaveShift,
  isTypingTarget,
  KEY_ROW,
  OCTAVE_DOWN_CODE,
  OCTAVE_UP_CODE,
  BASE_MIDI,
  MIN_OCTAVE_SHIFT,
  MAX_OCTAVE_SHIFT,
} from './computerKeyboard';
export type { ComputerKeyboardOptions, ComputerKeyboardHandle } from './computerKeyboard';

export { MicVerifierImpl, BlockClock, describeMicState, micErrorState, levelFromDb, MIC_BLOCK, MIC_WORKLET_SOURCE } from './mic';
export type { MicState, MicOptions, SampleTap, MicEventListener } from './mic';

export { PitchDetector, PIANO_LOW, PIANO_HIGH, inharmonicityFor, partialFrequency, velocityFromDb } from './pitchDetect';
export type { PitchDetectorOptions, DetectorEvent, FrameNoteInfo } from './pitchDetect';

export {
  measureLatency,
  measureLatencyDetailed,
  summarizeLatency,
  matchClicks,
  createMicOnsetStream,
  OnsetDetector,
  CalibrationError,
} from './calibrate';
export type {
  Onset,
  OnsetStream,
  OnsetDetectorOptions,
  TappableSource,
  CalibrationAudio,
  CalibrationErrorCode,
  MeasureLatencyOptions,
  LatencyResult,
} from './calibrate';
