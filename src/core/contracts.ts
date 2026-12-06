/**
 * Interfaces between Klavio modules. Implementations live in:
 *   src/import/*      -> SongDraft parsing + finalizeSong (src/import/analyze.ts)
 *   src/audio/*       -> AudioEngine (src/audio/engine.ts)
 *   src/input/*       -> InputHub (src/input/hub.ts), MidiInput, MicInput
 *   src/practice/*    -> PracticeEngine (src/practice/engine.ts)
 *   src/render/*      -> Stage renderer (src/render/stage.ts)
 *   src/data/*        -> Repository + Firebase sync
 */
import type {
  Hand,
  HandsSel,
  InputNoteEvent,
  KeySigPoint,
  NoteEvent,
  PracticeMode,
  Song,
  SongSource,
  TempoPoint,
  TimeSigPoint,
} from './types';

// ---------------------------------------------------------------- import

/** What a parser produces before analysis. Notes need not be sorted; ids are assigned by finalizeSong. */
export interface SongDraft {
  title: string;
  artist?: string;
  source: SongSource;
  notes: Omit<NoteEvent, 'id'>[];
  tempos?: TempoPoint[];
  timeSigs?: TimeSigPoint[];
  keySigs?: KeySigPoint[];
  originalFileName?: string;
  notesText?: string;
  /** Raw track info for the import editor (MIDI): lets the user reassign tracks to hands. */
  tracks?: ImportTrack[];
}

export interface ImportTrack {
  index: number;
  name: string;
  instrument: string;
  noteCount: number;
  minMidi: number;
  maxMidi: number;
  /** Suggested role. */
  role: Hand | 'split' | 'ignore';
  isDrums: boolean;
}

// ---------------------------------------------------------------- audio

export interface AudioEngine {
  /** Must be called from a user gesture at least once (unlocks AudioContext). */
  resume(): Promise<void>;
  readonly ctx: AudioContext;
  /** Loading progress 0..1 of piano samples. */
  readonly loadProgress: number;
  ready(): Promise<void>;
  /** Play immediately (when <= ctx.currentTime) or at an AudioContext time. */
  noteOn(midi: number, velocity: number, when?: number): void;
  noteOff(midi: number, when?: number): void;
  /** Schedule a complete note. */
  playNote(midi: number, velocity: number, durationSec: number, when?: number): void;
  setSustain(on: boolean): void;
  allNotesOff(): void;
  click(accent: boolean, when?: number): void;
  setVolumes(v: { master?: number; piano?: number; metronome?: number }): void;
  /** Estimated output latency in seconds (baseLatency + outputLatency). */
  readonly outputLatency: number;
  /** One-shot UI sounds. */
  sfx(kind: 'success' | 'star' | 'fail' | 'tap'): void;
}

// ---------------------------------------------------------------- input

export type InputListener = (e: InputNoteEvent) => void;

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
}

export interface InputHub {
  on(listener: InputListener): () => void;
  /** Feed events from touch/computer keyboard UI. */
  emit(e: InputNoteEvent): void;
  /** Currently held keys (any source). */
  readonly held: ReadonlySet<number>;
  readonly sustain: boolean;
}

/** Microphone verifier: told what to listen for, reports notes it hears. */
export interface MicVerifier {
  start(): Promise<void>;
  stop(): void;
  readonly running: boolean;
  /** Notes the practice engine currently expects (improves detection a lot). */
  setExpected(midis: number[]): void;
  /** Current input level 0..1 for a VU meter. */
  readonly level: number;
  setSensitivity(s: number): void;
}

// ---------------------------------------------------------------- practice

export type NoteStatus = 0 | 1 | 2 | 3 | 4;
/** 0 pending, 1 hit (good/perfect), 2 missed, 3 auto-played (not the user's hand / listen mode), 4 hit-late (learn mode needed waiting) */
export const NS_PENDING = 0;
export const NS_HIT = 1;
export const NS_MISSED = 2;
export const NS_AUTO = 3;
export const NS_HIT_WAIT = 4;

export type Judgement = 'perfect' | 'good' | 'late' | 'early' | 'miss' | 'wrong';

export interface PracticeOptions {
  mode: PracticeMode;
  hands: HandsSel;
  /** 0.25 .. 1.5 */
  speed: number;
  /** Loop region in beats; null = whole song / play once. */
  loop: { startBeat: number; endBeat: number } | null;
  /**
   * Optional: finish (status 'finished' + 'finished' event) after this many passes through
   * `loop` instead of looping forever. Use 1 to practise a section once and get a result.
   * 0 / undefined = loop until stopped.
   */
  loopPasses?: number;
  /** When practising one hand, let the app play the other hand. */
  autoplayOtherHand: boolean;
  metronome: boolean;
  /** Count-in bars before start (0..2). */
  countInBars: number;
  /** Timing windows in ms (real time). */
  perfectMs: number;
  goodMs: number;
  /** Latency compensation in ms subtracted from input timestamps. */
  latencyMs: number;
}

export const DEFAULT_PRACTICE_OPTIONS: PracticeOptions = {
  mode: 'learn',
  hands: 'both',
  speed: 1,
  loop: null,
  autoplayOtherHand: true,
  metronome: false,
  countInBars: 1,
  perfectMs: 90,
  goodMs: 180,
  latencyMs: 0,
};

export type EngineStatus = 'ready' | 'countin' | 'playing' | 'waiting' | 'paused' | 'finished';

export interface JudgementEvent {
  noteId: number | null;
  midi: number;
  judgement: Judgement;
  /** Input time minus expected time in ms (positive = late). */
  offsetMs: number;
  hand: Hand | null;
}

export interface EngineSummary {
  notesTotal: number;
  notesHit: number;
  perfect: number;
  good: number;
  missed: number;
  wrong: number;
  /** 0..1 */
  accuracy: number;
  score: number;
  maxCombo: number;
  stars: 0 | 1 | 2 | 3;
  durationSec: number;
  /** Histogram of timing offsets in ms (play mode). */
  offsets: number[];
}

export interface EngineEvents {
  judgement: (e: JudgementEvent) => void;
  /** Ask audio to sound a note now/at audio time (auto-play, listen mode, other hand). */
  autoNote: (e: { midi: number; velocity: number; durationSec: number; atSec: number; hand: Hand }) => void;
  metronome: (e: { accent: boolean; atSec: number }) => void;
  status: (s: EngineStatus) => void;
  finished: (summary: EngineSummary) => void;
  loop: () => void;
}

/** Everything the renderer needs each frame. */
export interface FrameState {
  song: Song;
  /** Current playhead in beats (may be negative during count-in). */
  beat: number;
  status: EngineStatus;
  hands: HandsSel;
  mode: PracticeMode;
  noteStatus: Uint8Array;
  /** Notes the user must play right now (learn mode waiting) or next. */
  expected: ReadonlySet<number>;
  /** Keys held by user: midi -> correct? (null = no expectation) */
  userKeys: ReadonlyMap<number, boolean | null>;
  /** Keys sounding from auto-play: midi -> hand */
  autoKeys: ReadonlyMap<number, Hand>;
  combo: number;
  loop: { startBeat: number; endBeat: number } | null;
}
