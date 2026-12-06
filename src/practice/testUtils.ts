/**
 * Deterministic fixtures for practice-engine tests (fake clock, tiny songs, event recorder).
 * Not imported by application code.
 */
import { DEFAULT_PRACTICE_OPTIONS, type EngineStatus, type EngineSummary, type JudgementEvent, type PracticeOptions } from '../core/contracts';
import type { Hand, InputNoteEvent, NoteEvent, Section, Song, TempoPoint, TimeSigPoint } from '../core/types';
import { PracticeEngine, type AutoCancelEvent, type AutoNoteEvent, type MetronomeEvent } from './engine';

/** Manually advanced clock in seconds. Starts at an arbitrary non-zero time like performance.now(). */
export class FakeClock {
  t: number;
  constructor(start = 1000) {
    this.t = start;
  }
  readonly now = (): number => this.t;
}

/** [midi, startBeat, durBeats, hand] */
export type NoteSpec = [number, number, number?, Hand?];

export interface SongSpec {
  tempos?: TempoPoint[];
  bpm?: number;
  timeSigs?: TimeSigPoint[];
  lengthBeats?: number;
  sections?: Section[];
}

export function makeSong(specs: NoteSpec[], s: SongSpec = {}): Song {
  const raw = specs.map(([midi, start, dur = 0.5, hand = 'R']) => ({ midi, start, dur, hand, vel: 0.8 }));
  raw.sort((a, b) => a.start - b.start || a.midi - b.midi);
  const notes: NoteEvent[] = raw.map((n, id) => ({ id, ...n }));
  const lastEnd = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
  const lengthBeats = s.lengthBeats ?? Math.ceil(lastEnd / 4) * 4;
  return {
    id: 'test-song',
    title: 'Test',
    artist: '',
    source: 'builtin',
    notes,
    tempos: s.tempos ?? [{ beat: 0, bpm: s.bpm ?? 120 }],
    timeSigs: s.timeSigs ?? [{ beat: 0, num: 4, den: 4 }],
    keySigs: [{ beat: 0, fifths: 0 }],
    sections: s.sections ?? [{ id: 's1', name: 'Deel 1', startBeat: 0, endBeat: lengthBeats }],
    lengthBeats,
    difficulty: 1,
    tags: [],
    coverHue: 200,
    createdAt: 0,
    updatedAt: 0,
  };
}

export interface Recorder {
  judgements: JudgementEvent[];
  autos: AutoNoteEvent[];
  clicks: MetronomeEvent[];
  statuses: EngineStatus[];
  finished: EngineSummary[];
  loops: EngineSummary[];
  cancels: AutoCancelEvent[];
}

export function record(engine: PracticeEngine): Recorder {
  const r: Recorder = { judgements: [], autos: [], clicks: [], statuses: [], finished: [], loops: [], cancels: [] };
  engine.on('judgement', (e) => r.judgements.push(e));
  engine.on('autoNote', (e) => r.autos.push(e));
  engine.on('metronome', (e) => r.clicks.push(e));
  engine.on('status', (s) => r.statuses.push(s));
  engine.on('finished', (s) => r.finished.push(s));
  engine.on('loop', (s) => r.loops.push(s));
  engine.on('autoCancel', (e) => r.cancels.push(e));
  return r;
}

export interface Rig {
  clock: FakeClock;
  engine: PracticeEngine;
  rec: Recorder;
  /** Advance the clock by `sec`, ticking at ~120 Hz (last step lands exactly on the target). */
  run(sec: number, stepSec?: number): void;
  /** Send a note-on stamped with the current clock (optionally shifted by `offsetSec`). */
  press(midi: number, offsetSec?: number): void;
  release(midi: number): void;
}

export function rig(song: Song, opts: Partial<PracticeOptions> = {}, start = 1000): Rig {
  const clock = new FakeClock(start);
  const engine = new PracticeEngine(song, { ...DEFAULT_PRACTICE_OPTIONS, countInBars: 0, ...opts }, clock.now);
  const rec = record(engine);
  return {
    clock,
    engine,
    rec,
    run(sec: number, stepSec = 1 / 120) {
      const end = clock.t + sec;
      while (clock.t < end - 1e-12) {
        clock.t = Math.min(end, clock.t + stepSec);
        engine.tick();
      }
      clock.t = end;
    },
    press(midi: number, offsetSec = 0) {
      const e: InputNoteEvent = { type: 'on', midi, velocity: 0.8, timeMs: (clock.t + offsetSec) * 1000, source: 'midi' };
      engine.input(e);
    },
    release(midi: number) {
      engine.input({ type: 'off', midi, velocity: 0, timeMs: clock.t * 1000, source: 'midi' });
    },
  };
}
