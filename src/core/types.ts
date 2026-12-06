/**
 * Klavio core data model. Every module (import, practice engine, renderer, storage)
 * speaks these types. Musical time is expressed in BEATS = quarter notes from the
 * start of the song. Seconds are derived through the tempo map (see tempo.ts).
 */

export type Hand = 'L' | 'R';
export type HandsSel = 'L' | 'R' | 'both';

export interface NoteEvent {
  /** Index of the note in song.notes (stable for a given song version). */
  id: number;
  /** MIDI note number, 21 (A0) .. 108 (C8). */
  midi: number;
  /** Start in beats (quarter notes) from song start. */
  start: number;
  /** Duration in beats (> 0). */
  dur: number;
  /** Velocity 0..1. */
  vel: number;
  hand: Hand;
  /** Optional fingering 1 (thumb) .. 5 (pinky). */
  finger?: number;
}

export interface TempoPoint {
  /** Beat position where this tempo starts. */
  beat: number;
  /** Quarter notes per minute. */
  bpm: number;
}

export interface TimeSigPoint {
  beat: number;
  num: number;
  den: number;
}

export interface KeySigPoint {
  beat: number;
  /** -7..7, negative = flats, positive = sharps. */
  fifths: number;
  mode?: 'major' | 'minor';
}

export interface Section {
  id: string;
  name: string;
  startBeat: number;
  endBeat: number;
}

export type SongSource = 'builtin' | 'midi' | 'musicxml' | 'abc' | 'recording' | 'audio';

export interface Song {
  id: string;
  title: string;
  artist: string;
  source: SongSource;
  /** Sorted by start asc, then midi asc. ids equal array index. */
  notes: NoteEvent[];
  /** At least one entry, first at beat 0. Sorted by beat. */
  tempos: TempoPoint[];
  /** At least one entry, first at beat 0. */
  timeSigs: TimeSigPoint[];
  /** At least one entry, first at beat 0. */
  keySigs: KeySigPoint[];
  /** Learning sections (phrases), contiguous, covering [0, lengthBeats]. */
  sections: Section[];
  /** End of the song in beats (end of last note, rounded up to the bar). */
  lengthBeats: number;
  /** 1 (very easy) .. 10 (very hard). */
  difficulty: number;
  tags: string[];
  /** Hue 0..360 used for generated cover art. */
  coverHue: number;
  createdAt: number;
  updatedAt: number;
  originalFileName?: string;
  /** Free text: composer/arranger/license notes. */
  notesText?: string;
  favorite?: boolean;
  /** Soft-deleted (kept for sync tombstones). */
  deleted?: boolean;
}

/** Result of one practice "step" attempt. */
export interface StepResult {
  stars: 0 | 1 | 2 | 3;
  /** 0..1 */
  accuracy: number;
  score: number;
  at: number;
}

/** Key for a learning-path step: `${sectionId|'all'}:${hands}:${mode}` */
export type StepKey = string;

export interface SongProgress {
  songId: string;
  best: Record<StepKey, StepResult>;
  lastPlayedAt: number;
  totalPracticeSec: number;
  playCount: number;
  updatedAt: number;
}

export type PracticeMode = 'learn' | 'play' | 'listen';

export interface PracticeSessionLog {
  id: string;
  songId: string;
  startedAt: number;
  durationSec: number;
  mode: PracticeMode;
  hands: HandsSel;
  speed: number;
  accuracy: number;
  notesHit: number;
  notesTotal: number;
  updatedAt: number;
}

/** A note on/off coming from any input (MIDI, microphone, touch, computer keyboard). */
export interface InputNoteEvent {
  type: 'on' | 'off';
  midi: number;
  /** 0..1 */
  velocity: number;
  /** performance.now() based timestamp in milliseconds. */
  timeMs: number;
  source: 'midi' | 'mic' | 'touch' | 'keyboard';
}

export type NoteNameStyle = 'none' | 'letters' | 'solfege';

export interface AppSettings {
  language: 'nl' | 'en';
  noteNames: NoteNameStyle;
  showFingers: boolean;
  keyboardLabels: boolean;
  defaultView: 'waterfall' | 'staff' | 'split';
  masterVolume: number;
  pianoVolume: number;
  metronomeVolume: number;
  /** 'free': a real piano that Klavio does not listen to (practice without feedback). */
  inputMode: 'auto' | 'midi' | 'mic' | 'touch' | 'free';
  midiInputId: string | null;
  midiOutputEcho: boolean;
  /** Extra latency compensation in ms applied to judged input timing. */
  latencyMs: number;
  micSensitivity: number;
  rightHandColor: string;
  leftHandColor: string;
  dailyGoalMin: number;
  onboarded: boolean;
  reduceMotion: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'nl',
  noteNames: 'letters',
  showFingers: true,
  keyboardLabels: true,
  defaultView: 'waterfall',
  masterVolume: 0.9,
  pianoVolume: 0.85,
  metronomeVolume: 0.6,
  inputMode: 'auto',
  midiInputId: null,
  midiOutputEcho: false,
  latencyMs: 0,
  micSensitivity: 0.5,
  rightHandColor: '#2ED47A',
  leftHandColor: '#3D8BFF',
  dailyGoalMin: 10,
  onboarded: false,
  reduceMotion: false,
};
