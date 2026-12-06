/**
 * PracticeEngine: the realtime core of a practice session.
 *
 * Time model
 * ----------
 * The engine keeps a playhead in "song seconds" (seconds at speed 1.0 on the song's tempo
 * map). While moving, songSec = anchorSec + (clock() - anchorClock) * speed; every event
 * that changes the motion (start, pause, speed change, a wait in learn mode, a loop wrap)
 * re-anchors, so long sessions never accumulate drift. Beats come from the tempo map.
 *
 * Before the start of a run (count-in / pre-roll) the song-second axis simply continues
 * backwards from the run's start point using the tempo at that point, which yields the
 * negative (or "before the seek point") beats the renderer expects during a count-in.
 *
 * Audio is never played directly: `autoNote` and `metronome` events carry an exact `atSec`
 * in the clock's time base (performance.now()/1000 in the app) and are emitted LOOKAHEAD_SEC
 * ahead so the audio layer can schedule sample-accurately. When something invalidates
 * events that were already handed out (pause, seek, big speed change, hands/mode change)
 * an `autoCancel` event lists them.
 *
 * Events are queued and delivered after each public call has finished updating state, so
 * listeners may safely call back into the engine.
 *
 * Input timing
 * ------------
 * A key is judged at the time it carries (`timeMs` minus `latencyMs`), not at the time its
 * event happens to be delivered: `input()` first brings the engine up to that moment when it
 * can (no frame ran since), and play-mode miss detection waits for the observed delivery delay
 * (adaptive grace, see MAX_MISS_GRACE_SEC), so microphone detection lag or a busy main thread
 * does not turn a good key into "miss + wrong". In learn mode the song continues from the
 * moment the last key of a step went down.
 */
import {
  DEFAULT_PRACTICE_OPTIONS,
  NS_AUTO,
  NS_HIT,
  NS_HIT_WAIT,
  NS_MISSED,
  NS_PENDING,
  type EngineEvents,
  type EngineStatus,
  type EngineSummary,
  type FrameState,
  type PracticeOptions,
} from '../core/contracts';
import { TempoMap, computeBars, type Bar } from '../core/tempo';
import type { Hand, InputNoteEvent, NoteEvent, Song, TempoPoint, TimeSigPoint } from '../core/types';
import { sanitizeOptions } from './options';
import { accuracyFor, hitPoints, starsFor } from './scoring';
import {
  BEAT_EPS,
  CHORD_TOL_BEATS,
  barAt,
  buildClicks,
  buildCountIn,
  groupIntoSteps,
  lowerBound,
  normalizeMidi,
  type Click,
  type PracticeStep,
} from './timeline';

/** Auto notes and clicks are handed to audio this far (real seconds) before they are due. */
export const LOOKAHEAD_SEC = 0.1;
/** Auto notes / clicks that are already this late when processed are dropped, not played late. */
export const STALE_SEC = 0.25;
/** A gap between updates longer than this (frozen/background tab) is treated as a pause. */
export const STALL_SEC = 0.5;
/**
 * Learn mode: after a wait the song continues from the moment the last key went down, but at
 * most this far in the past (a very late event must not make the held notes go stale).
 */
const MAX_CATCH_UP_SEC = 0.15;
/** Minimum extra real time before a play-mode note is declared missed (input delivery jitter). */
export const MISS_GRACE_SEC = 0.03;
/**
 * Upper bound of the adaptive miss grace. Inputs can reach the engine well after the moment
 * they carry in `timeMs` (microphone onset detection, a busy main thread); the grace follows
 * the observed delivery delay so a correctly timed but late-delivered key is not judged as a
 * miss plus a wrong note.
 */
export const MAX_MISS_GRACE_SEC = 0.25;
/** How fast the delivery-delay estimate falls back after a slow input (per input event). */
const INPUT_LAG_DECAY = 0.1;
/** A speed change re-times already scheduled events only if they would be off by more than this. */
const RESCHEDULE_TOL_SEC = 0.02;
/** Input timestamps older than this (relative to the clock) are clamped. */
const MAX_INPUT_AGE_SEC = 2;
const SEC_EPS = 1e-9;

const J_PERFECT = 1;
const J_GOOD = 2;

const EMPTY_SET: ReadonlySet<number> = new Set<number>();

export type AutoNoteEvent = Parameters<EngineEvents['autoNote']>[0];
export type MetronomeEvent = Parameters<EngineEvents['metronome']>[0];

/** Withdraws auto notes / clicks that were emitted but are no longer valid. */
export interface AutoCancelEvent {
  /** Clock time (s). Everything previously emitted with atSec after this is withdrawn. */
  fromSec: number;
  /**
   * True on pause / stop / seek / hands or mode change: notes that are already sounding
   * should be silenced too. False when only future events are re-timed (speed change).
   */
  silence: boolean;
  /** The withdrawn auto notes (they will be re-emitted with new times if still due). */
  notes: { midi: number; atSec: number }[];
  /** Number of withdrawn metronome / count-in clicks. */
  clicks: number;
}

/**
 * Engine events: the shared EngineEvents contract plus
 *  - `autoCancel` (see AutoCancelEvent);
 *  - `loop` receives the summary of the pass that just ended (listeners typed `() => void`
 *    remain valid).
 */
export type PracticeEngineEvents = Omit<EngineEvents, 'loop'> & {
  loop: (passSummary: EngineSummary) => void;
  autoCancel: (e: AutoCancelEvent) => void;
};

type EventName = keyof PracticeEngineEvents;
type AnyListener = (...args: never[]) => void;

interface ScheduledNote {
  idx: number;
  midi: number;
  hand: Hand;
  atSec: number;
  endSec: number;
}

interface ScheduledClick {
  /** 0 = count-in list, 1 = song metronome list. */
  src: 0 | 1;
  i: number;
  atSec: number;
}

function handOf(n: NoteEvent): Hand {
  return n.hand === 'L' ? 'L' : 'R';
}

function sameLoop(
  a: PracticeOptions['loop'],
  b: PracticeOptions['loop'],
): boolean {
  if (!a || !b) return a === b;
  return a.startBeat === b.startBeat && a.endBeat === b.endBeat;
}

function cleanTempos(t: unknown): TempoPoint[] {
  if (!Array.isArray(t)) return [];
  return t.filter(
    (p): p is TempoPoint =>
      !!p && Number.isFinite(p.beat) && p.beat >= 0 && Number.isFinite(p.bpm) && p.bpm > 0 && p.bpm <= 2000,
  );
}

function cleanTimeSigs(t: unknown): TimeSigPoint[] {
  if (!Array.isArray(t)) return [];
  return t.filter(
    (s): s is TimeSigPoint =>
      !!s &&
      Number.isFinite(s.beat) &&
      s.beat >= 0 &&
      Number.isInteger(s.num) &&
      s.num > 0 &&
      s.num <= 64 &&
      Number.isFinite(s.den) &&
      s.den > 0 &&
      s.den <= 64,
  );
}

export class PracticeEngine {
  // ------------------------------------------------------------ immutable song data
  private readonly song: Song;
  private readonly clock: () => number;
  private readonly tempo: TempoMap;
  private readonly notes: readonly NoteEvent[];
  private readonly valid: Uint8Array;
  /** Valid note indices sorted by (start, midi). */
  private readonly order: Int32Array;
  /** Note index -> position in `order` (-1 for invalid notes). */
  private readonly orderPos: Int32Array;
  private readonly startSec: Float64Array;
  private readonly endSec: Float64Array;
  /** Integer MIDI pitch per note (song data may carry non-integer pitches). */
  private readonly midi: Int16Array;
  private readonly bars: Bar[];
  private readonly clicks: Click[];
  /** Beat at which an unlooped run is finished. */
  private readonly endBeat: number;
  /** Furthest beat a seek or loop may reach. */
  private readonly maxBeat: number;

  private opts: PracticeOptions;

  // ------------------------------------------------------------ hand partition
  private isUser: Uint8Array;
  /** User note indices in time order. */
  private userList: number[] = [];
  /** Note index -> position in userList (-1 when not a user note). */
  private userPos: Int32Array;
  private userByMidi = new Map<number, number[]>();
  /** Notes of the hand that is not practised (auto-played or silent), by pitch. */
  private otherByMidi = new Map<number, number[]>();
  private steps: PracticeStep[] = [];

  // ------------------------------------------------------------ per-note results
  private readonly noteStatus: Uint8Array;
  private readonly judge: Uint8Array;
  private readonly noteScore: Float64Array;
  private readonly noteOffset: Float64Array;
  private readonly emitted: Uint8Array;
  /** Bumped whenever note statuses change (cache key). */
  private version = 0;

  // ------------------------------------------------------------ transport
  private _status: EngineStatus = 'ready';
  private pausedFrom: EngineStatus | null = null;
  private pausedAt = 0;
  /** A seek happened while paused: resume starts a fresh run (with count-in). */
  private resumeFresh = false;
  private anchorSec = 0;
  private anchorClock = 0;
  private curSec = 0;
  private lastUpdate = 0;
  private runStartBeat = 0;
  private runStartSec = 0;
  private runBpm = 120;
  /** Start of the scored range when no loop is set. */
  private origin = 0;
  private countIn: Click[] = [];
  private countInCursor = 0;
  private clickCursor = 0;
  private autoCursor = 0;
  private judgeCursor = 0;
  private stepCursor = 0;
  private waitArrival = 0;
  /**
   * Earliest clock time the playhead may continue from after the current wait: the arrival,
   * or the end of a pause / frozen page during the wait (waitArrival itself is shifted by
   * those for the 'waited' judgement, so it is not a valid time to continue from).
   */
  private waitFloor = 0;
  /** Keys credited for the current learn step: midi -> (latency compensated) press time. */
  private readonly pressed = new Map<number, number>();
  private lastStep: PracticeStep | null = null;
  private lastStepAt = -Infinity;
  private passes = 0;
  /** Recent input delivery delay (s): how long after `timeMs` events reach the engine. */
  private inputLag = 0;
  /**
   * Play mode, seamless loop (no count-in on the wrap): keys pressed just before the loop end
   * that match the loop's first notes. They are judged against the next pass right after the
   * wrap instead of being counted as wrong now.
   */
  private carry: { midi: number; t: number }[] = [];

  // ------------------------------------------------------------ counters
  private wrong = 0;
  private combo = 0;
  private maxCombo = 0;
  private activeSec = 0;

  // ------------------------------------------------------------ scheduling / keys
  private schedNotes: ScheduledNote[] = [];
  private schedClicks: ScheduledClick[] = [];
  private readonly userKeys = new Map<number, boolean | null>();
  private readonly autoKeys = new Map<number, Hand>();
  private expectCache: { first: number; version: number; set: ReadonlySet<number> } | null = null;

  // ------------------------------------------------------------ events
  private readonly listeners = new Map<EventName, Set<AnyListener>>();
  private readonly queue: (() => void)[] = [];
  private flushing = false;

  constructor(song: Song, opts: PracticeOptions, clock: () => number) {
    this.song = song;
    this.clock = clock;
    const notes: readonly NoteEvent[] = Array.isArray(song?.notes) ? song.notes : [];
    this.notes = notes;
    const n = notes.length;
    this.tempo = new TempoMap(cleanTempos(song?.tempos));

    this.valid = new Uint8Array(n);
    this.startSec = new Float64Array(n);
    this.endSec = new Float64Array(n);
    this.midi = new Int16Array(n);
    const validIdx: number[] = [];
    let lastEnd = 0;
    for (let i = 0; i < n; i++) {
      const note = notes[i];
      if (!note || !Number.isFinite(note.start) || !Number.isFinite(note.midi) || note.start < -BEAT_EPS) continue;
      const dur = Number.isFinite(note.dur) && note.dur > 0 ? note.dur : 0.25;
      this.valid[i] = 1;
      this.midi[i] = normalizeMidi(note.midi);
      validIdx.push(i);
      this.startSec[i] = this.tempo.beatToSec(note.start);
      this.endSec[i] = this.tempo.beatToSec(note.start + dur);
      lastEnd = Math.max(lastEnd, note.start + dur);
    }
    validIdx.sort((a, b) => notes[a].start - notes[b].start || this.midi[a] - this.midi[b] || a - b);
    this.order = Int32Array.from(validIdx);
    this.orderPos = new Int32Array(n).fill(-1);
    for (let k = 0; k < this.order.length; k++) this.orderPos[this.order[k]] = k;

    // Song end: lengthBeats, but never before the last note ends and at most one beat after it.
    let len = Number.isFinite(song?.lengthBeats) && song.lengthBeats > 0 ? song.lengthBeats : 0;
    // (bounded, so corrupt lengths cannot make the bar / click tables huge)
    len = validIdx.length ? Math.min(len, lastEnd + 256) : Math.min(len, 1024);
    this.endBeat = validIdx.length ? Math.max(lastEnd, Math.min(len > 0 ? len : Infinity, lastEnd + 1)) : len;
    this.maxBeat = Math.max(this.endBeat, len);
    this.bars = computeBars(cleanTimeSigs(song?.timeSigs), this.maxBeat + 16);
    this.clicks = buildClicks(this.bars);

    this.opts = sanitizeOptions(opts ?? {}, DEFAULT_PRACTICE_OPTIONS, this.maxBeat);

    this.isUser = new Uint8Array(n);
    this.userPos = new Int32Array(n).fill(-1);
    this.noteStatus = new Uint8Array(n).fill(NS_AUTO);
    this.judge = new Uint8Array(n);
    this.noteScore = new Float64Array(n);
    this.noteOffset = new Float64Array(n).fill(NaN);
    this.emitted = new Uint8Array(n);
    this.partition();
    for (const idx of this.order) this.clearNote(idx);

    const start = this.opts.loop ? this.opts.loop.startBeat : 0;
    this.setPosition(start);
    this.cursorsFrom(start);
    this.origin = start;
  }

  // ================================================================ public API

  /** Subscribe to an engine event. Returns an unsubscribe function. */
  on<K extends EventName>(event: K, cb: PracticeEngineEvents[K]): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const fn = cb as unknown as AnyListener;
    set.add(fn);
    return () => {
      this.listeners.get(event)?.delete(fn);
    };
  }

  /** Current playhead in beats (negative / before the run start during a count-in). */
  get beat(): number {
    return this.beatOfSec(this.curSec);
  }

  get status(): EngineStatus {
    return this._status;
  }

  /** A copy of the effective (validated) options. */
  get options(): PracticeOptions {
    const o = this.opts;
    return { ...o, loop: o.loop ? { ...o.loop } : null };
  }

  /** Start from the current position (ready), restart after finishing, or resume when paused. */
  start(): void {
    const st = this._status;
    if (st === 'paused') {
      this.resume();
      return;
    }
    if (st !== 'ready' && st !== 'finished') return;
    const now = this.clock();
    if (st === 'finished') this.fullReset(this.opts.loop ? this.opts.loop.startBeat : 0);
    this.origin = this.runStartBeat;
    this.wrong = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.activeSec = 0;
    this.passes = 0;
    this.lastUpdate = now;
    this.beginRun(this.runStartBeat, this.countInBarsFor(), now, true);
    this.advanceLoop(now);
    this.flush();
  }

  pause(): void {
    if (!this.isActive()) return;
    const now = this.clock();
    this.update(now);
    if (!this.isActive()) {
      this.flush();
      return;
    }
    this.pausedFrom = this._status;
    // update() just placed curSec at "now"; freeze the playhead there.
    if (this._status !== 'waiting') this.anchorSec = this.curSec;
    this.anchorClock = now;
    this.pausedAt = now;
    this.carry = [];
    this.cancelScheduled(now, true);
    this.setStatus('paused');
    this.flush();
  }

  resume(): void {
    if (this._status !== 'paused') return;
    const now = this.clock();
    const from = this.pausedFrom ?? 'playing';
    this.pausedFrom = null;
    this.lastUpdate = now;
    if (this.resumeFresh) {
      this.resumeFresh = false;
      this.beginRun(this.runStartBeat, this.countInBarsFor(), now, true);
    } else if (from === 'waiting') {
      this.waitArrival += Math.max(0, now - this.pausedAt);
      this.waitFloor = now;
      this.anchorClock = now;
      this.setStatus('waiting');
    } else if (from === 'playing' && this.opts.mode === 'play' && this.opts.countInBars > 0) {
      // Pre-roll: one bar of clicks leading back into the exact pause position.
      this.beginRun(this.beatOfSec(this.curSec), 1, now, false);
    } else {
      this.anchorClock = now;
      this.setStatus(from);
    }
    this.advanceLoop(now);
    this.flush();
  }

  /** Abort the session: everything is reset and the playhead returns to the loop start / 0. */
  stop(): void {
    const now = this.clock();
    this.cancelScheduled(now, true);
    this.fullReset(this.opts.loop ? this.opts.loop.startBeat : 0);
    this.flush();
  }

  /**
   * Move the playhead. While running this restarts from `beat` with a count-in; notes from
   * `beat` on become pending again. Inside an active loop the target is kept in the loop.
   */
  seek(beat: number): void {
    if (!Number.isFinite(beat)) return;
    const now = this.clock();
    this.update(now);
    this.seekCore(beat, now);
    this.flush();
  }

  /** Change options live (speed, hands, mode, loop, metronome, windows, latency...). */
  setOptions(p: Partial<PracticeOptions>): void {
    if (!p || typeof p !== 'object') return;
    const now = this.clock();
    this.update(now);
    const prev = this.opts;
    const next = sanitizeOptions({ ...prev, ...p }, prev, this.maxBeat);
    const moving = this._status === 'countin' || this._status === 'playing';
    if (next.speed !== prev.speed && moving) {
      // keep the playhead where it is; only the rate changes from now on
      this.anchorSec = this.curSec;
      this.anchorClock = now;
    }
    this.opts = next;

    if (next.speed !== prev.speed && moving && Math.abs(prev.speed / next.speed - 1) * LOOKAHEAD_SEC > RESCHEDULE_TOL_SEC) {
      this.cancelScheduled(now, false);
    }
    if (next.hands !== prev.hands || next.mode !== prev.mode) {
      this.repartition(now);
    } else {
      if (prev.autoplayOtherHand && !next.autoplayOtherHand) this.cancelScheduled(now, false, true, 'none');
      if (prev.metronome && !next.metronome) this.cancelScheduled(now, false, false, 'metro');
    }
    if (!sameLoop(prev.loop, next.loop)) this.applyLoopChange(prev.loop, now);
    else if ((prev.loopPasses ?? 0) !== (next.loopPasses ?? 0)) this.passes = 0;
    this.advanceLoop(now);
    this.flush();
  }

  /** Advance the engine to the current clock time. Call once per animation frame. */
  tick(): void {
    const now = this.clock();
    this.update(now);
    this.flush();
  }

  /** Feed a user note (MIDI, microphone, touch, computer keyboard). */
  input(e: InputNoteEvent): void {
    if (!e || !Number.isFinite(e.midi)) return;
    const midi = Math.round(e.midi);
    if (e.type !== 'on' || e.velocity <= 0) {
      this.userKeys.delete(midi);
      return;
    }
    const now = this.clock();
    // When the key went down (clock base), bounded to the recent past.
    const stamp = Number.isFinite(e.timeMs) ? e.timeMs / 1000 : now;
    const raw = Math.min(now, Math.max(now - MAX_INPUT_AGE_SEC, stamp));
    this.trackInputLag(now - raw);
    // Judge the key in the state the engine had when it was pressed (as far as we can go
    // back): a late-delivered event must not first let its own note be declared missed, and
    // in learn mode a key pressed before the step arrived completes it without a stop.
    if (this.isActive() && raw > this.lastUpdate) this.update(raw);
    // Latency compensation. Not clamped to `now`: with a negative compensation the judged time
    // lies slightly ahead, consistently with miss detection (which uses the same offset).
    const t = raw - this.opts.latencyMs / 1000;
    if (!this.isActive() || this.opts.mode === 'listen') this.userKeys.set(midi, null);
    else if (this.opts.mode === 'learn') this.learnInput(midi, t, now);
    else this.playInput(midi, t, true);
    this.update(now);
    this.flush();
  }

  /** Everything the renderer needs for one frame (reflects the last tick/input). */
  frame(): FrameState {
    return {
      song: this.song,
      beat: this.beat,
      status: this._status,
      hands: this.opts.hands,
      mode: this.opts.mode,
      noteStatus: this.noteStatus,
      expected: this.expected(),
      userKeys: this.userKeys,
      autoKeys: this.autoKeys,
      combo: this.combo,
      loop: this.opts.loop,
    };
  }

  /** Result of the current attempt (current loop pass when looping). */
  summary(): EngineSummary {
    const loop = this.opts.loop;
    const from = loop ? loop.startBeat : this.origin;
    const to = loop ? loop.endBeat : Infinity;
    const play = this.opts.mode === 'play';
    let total = 0;
    let hits = 0;
    let perfect = 0;
    let good = 0;
    let missed = 0;
    let score = 0;
    const offsets: number[] = [];
    for (const idx of this.userList) {
      const s = this.notes[idx].start;
      if (s < from - BEAT_EPS) continue;
      if (s >= to - BEAT_EPS) break;
      total++;
      const st = this.noteStatus[idx];
      if (st === NS_HIT || st === NS_HIT_WAIT) hits++;
      else if (st === NS_MISSED) missed++;
      if (this.judge[idx] === J_PERFECT) perfect++;
      else if (this.judge[idx] === J_GOOD) good++;
      score += this.noteScore[idx];
      if (play && st === NS_HIT && Number.isFinite(this.noteOffset[idx])) offsets.push(Math.round(this.noteOffset[idx]));
    }
    const accuracy = accuracyFor(this.opts.mode, { total, hits, perfect, good, wrong: this.wrong });
    return {
      notesTotal: total,
      notesHit: hits,
      perfect,
      good,
      missed,
      wrong: this.wrong,
      accuracy,
      score: Math.round(score),
      maxCombo: this.maxCombo,
      stars: starsFor(accuracy),
      durationSec: Math.round(this.activeSec * 10) / 10,
      offsets,
    };
  }

  /** Stop and drop all listeners. The engine can still be inspected afterwards. */
  dispose(): void {
    this.stop();
    this.listeners.clear();
    this.queue.length = 0;
  }

  // ================================================================ transport internals

  private isActive(): boolean {
    const s = this._status;
    return s === 'countin' || s === 'playing' || s === 'waiting';
  }

  /** Follow the delivery delay of input events: rises at once, falls back gradually. */
  private trackInputLag(lagSec: number): void {
    const l = Math.min(Math.max(0, lagSec), MAX_MISS_GRACE_SEC);
    this.inputLag = l >= this.inputLag ? l : this.inputLag + (l - this.inputLag) * INPUT_LAG_DECAY;
  }

  /** Real time a play-mode note stays judgeable after its window, for late-delivered input. */
  private missGraceSec(): number {
    return Math.min(MAX_MISS_GRACE_SEC, Math.max(MISS_GRACE_SEC, this.inputLag + 0.01));
  }

  private countInBarsFor(): number {
    return this.opts.mode === 'listen' ? 0 : this.opts.countInBars;
  }

  private setStatus(s: EngineStatus): void {
    if (this._status === s) return;
    this._status = s;
    this.emit('status', s);
  }

  /** Place the (idle) playhead at `beat`; the next run starts there. */
  private setPosition(beat: number): void {
    this.runStartBeat = beat;
    this.runStartSec = this.tempo.beatToSec(beat);
    this.runBpm = this.tempo.bpmAt(beat);
    this.curSec = this.runStartSec;
    this.anchorSec = this.curSec;
    this.countIn = [];
    this.countInCursor = 0;
  }

  /** Start moving from `beat` after `bars` bars of count-in, anchored at clock time `at`. */
  private beginRun(beat: number, bars: number, at: number, resetCursors: boolean): void {
    this.setPosition(beat);
    const bar = barAt(this.bars, beat);
    const ci = buildCountIn(beat, bars, bar?.num ?? 4, bar?.den ?? 4, bar?.startBeat ?? beat);
    this.countIn = ci.clicks;
    this.countInCursor = 0;
    this.anchorSec = this.runStartSec - (ci.beats * 60) / this.runBpm;
    this.anchorClock = at;
    this.curSec = this.anchorSec;
    if (resetCursors) this.cursorsFrom(beat);
    this.setStatus(ci.beats > 0 ? 'countin' : 'playing');
  }

  /** Point every cursor at the first item at/after `beat`. */
  private cursorsFrom(beat: number): void {
    const b = beat - BEAT_EPS;
    const notes = this.notes;
    const order = this.order;
    const users = this.userList;
    this.autoCursor = lowerBound(order.length, (k) => notes[order[k]].start >= b);
    this.judgeCursor = lowerBound(users.length, (k) => notes[users[k]].start >= b);
    // A chord whose (humanised) notes straddle `beat` (e.g. 3.98 and 4.0 with a loop at 4)
    // is still a step of this run: its notes at/after `beat` are scored and must be playable.
    const steps = this.steps;
    this.stepCursor = lowerBound(steps.length, (k) => {
      const sn = steps[k].notes;
      return notes[sn[sn.length - 1]].start >= b;
    });
    this.clickCursor = lowerBound(this.clicks.length, (k) => this.clicks[k].beat >= b);
    this.pressed.clear();
    this.lastStep = null;
    this.lastStepAt = -Infinity;
    this.expectCache = null;
    this.carry = [];
  }

  private fullReset(beat: number): void {
    for (const idx of this.order) this.clearNote(idx);
    this.version++;
    this.wrong = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.activeSec = 0;
    this.passes = 0;
    this.pausedFrom = null;
    this.resumeFresh = false;
    this.schedNotes = [];
    this.schedClicks = [];
    this.autoKeys.clear();
    this.setPosition(beat);
    this.cursorsFrom(beat);
    this.origin = beat;
    this.setStatus('ready');
  }

  private clampSeek(beat: number): number {
    let b = Math.min(Math.max(beat, 0), this.maxBeat);
    const loop = this.opts.loop;
    if (loop && (b < loop.startBeat - BEAT_EPS || b >= loop.endBeat - BEAT_EPS)) b = loop.startBeat;
    return b;
  }

  private seekCore(beat: number, now: number): void {
    const b = this.clampSeek(beat);
    const st = this._status;
    this.cancelScheduled(now, true);
    if (st === 'finished') {
      this.fullReset(b);
      return;
    }
    if (st === 'ready') {
      this.setPosition(b);
      this.cursorsFrom(b);
      this.origin = b;
      return;
    }
    const loop = this.opts.loop;
    this.resetResults(b, loop ? loop.endBeat : Infinity);
    if (!loop) this.origin = Math.min(this.origin, b);
    this.combo = 0;
    if (st === 'paused') {
      this.setPosition(b);
      this.cursorsFrom(b);
      this.resumeFresh = true;
      return;
    }
    this.lastUpdate = now;
    this.beginRun(b, this.countInBarsFor(), now, true);
    this.advanceLoop(now);
  }

  private applyLoopChange(prevLoop: PracticeOptions['loop'], now: number): void {
    const loop = this.opts.loop;
    this.passes = 0;
    this.carry = [];
    if (!loop) {
      if (prevLoop) this.origin = Math.min(this.origin, prevLoop.startBeat);
      return;
    }
    const st = this._status;
    if (st === 'finished') return;
    const cur = st === 'ready' || this.curSec < this.runStartSec ? this.runStartBeat : this.beatOfSec(this.curSec);
    if (cur >= loop.startBeat - BEAT_EPS && cur < loop.endBeat - BEAT_EPS) return;
    if (st === 'ready') {
      this.setPosition(loop.startBeat);
      this.cursorsFrom(loop.startBeat);
      this.origin = loop.startBeat;
      return;
    }
    this.seekCore(loop.startBeat, now);
  }

  // ================================================================ hands / note state

  /** Decide which notes the user plays; rebuild per-hand lookups and learn steps. */
  private partition(): void {
    const { mode, hands } = this.opts;
    const n = this.notes.length;
    this.isUser = new Uint8Array(n);
    this.userPos = new Int32Array(n).fill(-1);
    this.userList = [];
    this.userByMidi = new Map();
    this.otherByMidi = new Map();
    if (mode !== 'listen') {
      for (const idx of this.order) {
        const note = this.notes[idx];
        const user = hands === 'both' || handOf(note) === hands;
        const byMidi = user ? this.userByMidi : this.otherByMidi;
        const key = this.midi[idx];
        const list = byMidi.get(key);
        if (list) list.push(idx);
        else byMidi.set(key, [idx]);
        if (!user) continue;
        this.isUser[idx] = 1;
        this.userPos[idx] = this.userList.length;
        this.userList.push(idx);
      }
    }
    this.steps = mode === 'learn' ? groupIntoSteps(this.notes, this.userList, (b) => this.tempo.beatToSec(b)) : [];
    this.expectCache = null;
  }

  /** Hands or mode changed: the attempt restarts from the current position. */
  private repartition(now: number): void {
    const st = this._status;
    this.cancelScheduled(now, true);
    const b = st === 'ready' || st === 'finished' || this.curSec < this.runStartSec ? this.runStartBeat : this.beatOfSec(this.curSec);
    const wasUser = this.isUser;
    this.partition();
    for (const idx of this.order) {
      const start = this.notes[idx].start;
      if (start >= b - BEAT_EPS || !this.isUser[idx]) this.clearNote(idx);
      else if (!wasUser[idx]) this.clearNote(idx);
      // else: a user note before the playhead that stays a user note keeps its result.
      // Auto notes before the playhead are not replayed: every cursor restarts at `b` below,
      // and anything that moves back before `b` later (seek, loop wrap) resets those notes.
    }
    this.version++;
    this.wrong = 0;
    this.combo = 0;
    this.maxCombo = 0;
    if (!this.opts.loop) this.origin = b;
    this.cursorsFrom(b);
    if (st === 'waiting') {
      this.anchorSec = this.curSec;
      this.anchorClock = now;
      this.setStatus('playing');
    } else if (st === 'paused' && this.pausedFrom === 'waiting') {
      this.pausedFrom = 'playing';
    }
  }

  private clearNote(idx: number): void {
    this.noteStatus[idx] = this.isUser[idx] ? NS_PENDING : NS_AUTO;
    this.judge[idx] = 0;
    this.noteScore[idx] = 0;
    this.noteOffset[idx] = NaN;
    this.emitted[idx] = 0;
  }

  /** Reset notes starting in [from, to) to their initial state (pending / auto, not emitted). */
  private resetResults(from: number, to: number): void {
    for (const idx of this.order) {
      const s = this.notes[idx].start;
      if (s >= from - BEAT_EPS && s < to - BEAT_EPS) this.clearNote(idx);
    }
    this.version++;
  }

  private autoPlays(idx: number): boolean {
    return !this.isUser[idx] && (this.opts.mode === 'listen' || this.opts.autoplayOtherHand);
  }

  // ================================================================ time mapping

  /** Song seconds at clock time t while moving. */
  private secAt(t: number): number {
    return this.anchorSec + (t - this.anchorClock) * this.opts.speed;
  }

  /** Clock time at which the (moving) playhead reaches song second `sec`. */
  private clockAt(sec: number): number {
    return this.anchorClock + (sec - this.anchorSec) / this.opts.speed;
  }

  private beatOfSec(sec: number): number {
    if (sec < this.runStartSec - SEC_EPS) return this.runStartBeat - ((this.runStartSec - sec) * this.runBpm) / 60;
    return this.tempo.secToBeat(sec);
  }

  private secOfBeat(beat: number): number {
    if (beat < this.runStartBeat - BEAT_EPS) return this.runStartSec - ((this.runStartBeat - beat) * 60) / this.runBpm;
    return this.tempo.beatToSec(beat);
  }

  // ================================================================ realtime update

  private update(now: number): void {
    if (!this.isActive()) {
      // e.g. finished: the last auto notes may still be ringing
      this.prune(now);
      return;
    }
    let gap = now - this.lastUpdate;
    if (!(gap > 0)) gap = 0;
    if (gap > STALL_SEC) {
      // The page was frozen (background tab, debugger, ...): treat the gap as a pause so the
      // song does not jump ahead and judge a burst of notes as missed.
      this.anchorClock += gap;
      this.waitArrival += gap;
      if (this._status === 'waiting') this.waitFloor = now;
      gap = 0;
    }
    this.activeSec += gap;
    if (now > this.lastUpdate) this.lastUpdate = now;
    this.advanceLoop(now);
  }

  private advanceLoop(now: number): void {
    for (let guard = 0; guard < 64; guard++) {
      if (!this.advance(now)) break;
    }
    this.prune(now);
  }

  /** One transition of the playhead state machine. Returns true when it should run again. */
  private advance(now: number): boolean {
    const st = this._status;
    if (st === 'waiting') {
      this.curSec = this.anchorSec;
      return false;
    }
    if (st !== 'countin' && st !== 'playing') return false;
    const target = this.secAt(now);
    if (st === 'countin' && target >= this.runStartSec - SEC_EPS) this.setStatus('playing');
    const mode = this.opts.mode;
    const loop = this.opts.loop;

    if (mode === 'learn') {
      const s = this.nextStep();
      if (s && target >= s.sec - SEC_EPS) {
        const arrival = this.clockAt(s.sec);
        this.emitAhead(now);
        this.anchorSec = s.sec;
        this.anchorClock = arrival;
        this.curSec = s.sec;
        this.waitArrival = arrival;
        this.waitFloor = arrival;
        this.setStatus('waiting');
        return false;
      }
    }

    if (loop) {
      const endSec = this.tempo.beatToSec(loop.endBeat);
      if (target >= endSec - SEC_EPS) {
        const tEnd = this.clockAt(endSec);
        this.emitAhead(now);
        this.curSec = endSec;
        this.endPass(tEnd);
        return this._status !== 'finished';
      }
    }

    this.curSec = target;
    if (mode === 'play') this.processMisses(now);
    this.emitAhead(now);
    if (!loop) {
      const beat = this.beatOfSec(target);
      if (beat >= this.endBeat - BEAT_EPS && (mode !== 'play' || this.judgeCursor >= this.userList.length || beat >= this.endBeat + 8)) {
        this.finishRun();
      }
    }
    return false;
  }

  /** Loop end reached: finish (loopPasses) or wrap to the loop start with a 1-bar count-in. */
  private endPass(tEnd: number): void {
    const loop = this.opts.loop;
    if (!loop) return;
    if (this.opts.mode === 'play') this.finalizePending(loop.endBeat);
    this.passes++;
    const limit = this.opts.loopPasses ?? 0;
    if (limit > 0 && this.passes >= limit) {
      this.finishRun();
      return;
    }
    // Listeners get the summary of the pass that just ended, before counters reset.
    this.emit('loop', this.summary());
    this.resetResults(loop.startBeat, loop.endBeat);
    this.wrong = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.activeSec = 0;
    const carried = this.carry;
    const seamless = this.countInBarsFor() === 0;
    this.beginRun(loop.startBeat, seamless ? 0 : 1, tEnd, true);
    // Keys pressed just before the seam for the first notes of this pass: with the new anchor
    // their timestamps map to song time right before the loop start, so they judge normally.
    if (seamless && this.opts.mode === 'play') for (const c of carried) this.playInput(c.midi, c.t, false);
  }

  private finishRun(): void {
    if (this.opts.mode === 'play') this.finalizePending(this.opts.loop ? this.opts.loop.endBeat : Infinity);
    this.pressed.clear();
    this.setStatus('finished');
    this.emit('finished', this.summary());
  }

  /** Mark every still-pending user note before `endBeat` (from the judge cursor on) as missed. */
  private finalizePending(endBeat: number): void {
    while (this.judgeCursor < this.userList.length) {
      const idx = this.userList[this.judgeCursor];
      if (this.notes[idx].start >= endBeat - BEAT_EPS) break;
      if (this.noteStatus[idx] === NS_PENDING) this.markMissed(idx);
      this.judgeCursor++;
    }
  }

  /** Play mode: notes whose hit window has fully passed become misses. */
  private processMisses(now: number): void {
    const judgeSec = this.secAt(now - this.opts.latencyMs / 1000 - this.missGraceSec());
    const win = (this.opts.goodMs / 1000) * this.opts.speed;
    const loopEnd = this.opts.loop ? this.opts.loop.endBeat : Infinity;
    while (this.judgeCursor < this.userList.length) {
      const idx = this.userList[this.judgeCursor];
      if (this.notes[idx].start >= loopEnd - BEAT_EPS) break;
      if (judgeSec - this.startSec[idx] <= win) break;
      if (this.noteStatus[idx] === NS_PENDING) this.markMissed(idx);
      this.judgeCursor++;
    }
  }

  /** Learn mode: the next step that still has pending notes (inside the loop, if any). */
  private nextStep(): PracticeStep | null {
    const loopEnd = this.opts.loop ? this.opts.loop.endBeat : Infinity;
    while (this.stepCursor < this.steps.length) {
      const s = this.steps[this.stepCursor];
      if (s.start >= loopEnd - BEAT_EPS) return null;
      if (s.notes.some((idx) => this.noteStatus[idx] === NS_PENDING)) return s;
      this.stepCursor++;
      this.pressed.clear();
    }
    return null;
  }

  // ================================================================ scheduling

  /** Emit count-in clicks, metronome clicks and auto notes that are due within the lookahead. */
  private emitAhead(now: number): void {
    const st = this._status;
    if (st !== 'countin' && st !== 'playing') return;
    const horizon = now + LOOKAHEAD_SEC;
    const staleBefore = now - STALE_SEC;
    const loop = this.opts.loop;
    let limit = loop ? loop.endBeat : Infinity;
    if (this.opts.mode === 'learn') {
      // Never sound anything at or beyond the step we are going to wait for.
      const s = this.nextStep();
      if (s) limit = Math.min(limit, s.start - CHORD_TOL_BEATS);
    }

    while (this.countInCursor < this.countIn.length) {
      const c = this.countIn[this.countInCursor];
      const at = this.clockAt(this.secOfBeat(c.beat));
      if (at > horizon) break;
      this.countInCursor++;
      if (at >= staleBefore) this.scheduleClick(0, this.countInCursor - 1, c.accent, at);
    }

    const clickLimit = Math.min(limit, loop ? Infinity : this.endBeat);
    while (this.clickCursor < this.clicks.length) {
      const c = this.clicks[this.clickCursor];
      if (c.beat < this.runStartBeat - BEAT_EPS) {
        this.clickCursor++;
        continue;
      }
      if (c.beat >= clickLimit - BEAT_EPS) break;
      const at = this.clockAt(this.secOfBeat(c.beat));
      if (at > horizon) break;
      this.clickCursor++;
      if (this.opts.metronome && at >= staleBefore) this.scheduleClick(1, this.clickCursor - 1, c.accent, at);
    }

    while (this.autoCursor < this.order.length) {
      const idx = this.order[this.autoCursor];
      const note = this.notes[idx];
      if (note.start >= limit - BEAT_EPS) break;
      const at = this.clockAt(this.startSec[idx]);
      if (at > horizon) break;
      this.autoCursor++;
      if (this.emitted[idx] || !this.autoPlays(idx) || note.start < this.runStartBeat - BEAT_EPS) continue;
      this.emitted[idx] = 1;
      if (at < staleBefore) continue;
      const durationSec = Math.max(0.03, (this.endSec[idx] - this.startSec[idx]) / this.opts.speed);
      const velocity = Number.isFinite(note.vel) ? Math.min(1, Math.max(0.05, note.vel)) : 0.7;
      const hand = handOf(note);
      const midi = this.midi[idx];
      this.schedNotes.push({ idx, midi, hand, atSec: at, endSec: at + durationSec });
      this.emit('autoNote', { midi, velocity, durationSec, atSec: at, hand });
    }
  }

  private scheduleClick(src: 0 | 1, i: number, accent: boolean, atSec: number): void {
    this.schedClicks.push({ src, i, atSec });
    this.emit('metronome', { accent, atSec });
  }

  /** Drop scheduled items that are over; refresh the map of sounding auto keys. */
  private prune(now: number): void {
    let w = 0;
    for (const c of this.schedClicks) if (c.atSec > now) this.schedClicks[w++] = c;
    this.schedClicks.length = w;
    w = 0;
    this.autoKeys.clear();
    for (const s of this.schedNotes) {
      if (s.endSec <= now) continue;
      this.schedNotes[w++] = s;
      if (s.atSec <= now) this.autoKeys.set(s.midi, s.hand);
    }
    this.schedNotes.length = w;
  }

  /**
   * Withdraw emitted-but-not-yet-due items. Withdrawn auto notes are re-emitted later (with
   * fresh times) if they are still due; withdrawn clicks likewise.
   *
   * @param silence also forget notes that are sounding right now (pause, seek, ...)
   * @param notes   withdraw auto notes
   * @param clicks  which clicks to withdraw
   */
  private cancelScheduled(now: number, silence: boolean, notes = true, clicks: 'all' | 'metro' | 'none' = 'all'): void {
    const cancelled: { midi: number; atSec: number }[] = [];
    let hadSounding = false;
    if (notes) {
      let w = 0;
      for (const s of this.schedNotes) {
        if (s.atSec > now + 1e-6) {
          this.emitted[s.idx] = 0;
          this.autoCursor = Math.min(this.autoCursor, this.orderPos[s.idx]);
          cancelled.push({ midi: s.midi, atSec: s.atSec });
        } else if (silence) {
          hadSounding = true;
        } else {
          this.schedNotes[w++] = s;
        }
      }
      this.schedNotes.length = w;
      if (silence) this.autoKeys.clear();
    }
    let clickCount = 0;
    if (clicks !== 'none') {
      let w = 0;
      for (const c of this.schedClicks) {
        if (c.atSec > now + 1e-6 && (clicks === 'all' || c.src === 1)) {
          clickCount++;
          if (c.src === 0) this.countInCursor = Math.min(this.countInCursor, c.i);
          else this.clickCursor = Math.min(this.clickCursor, c.i);
        } else {
          this.schedClicks[w++] = c;
        }
      }
      this.schedClicks.length = w;
    }
    if (cancelled.length || clickCount || hadSounding) {
      this.emit('autoCancel', { fromSec: now, silence, notes: cancelled, clicks: clickCount });
    }
  }

  // ================================================================ judging

  private learnInput(midi: number, t: number, now: number): void {
    const s = this.nextStep();
    const goodSec = this.opts.goodMs / 1000;
    if (s && s.midis.has(midi)) {
      if (this.pressed.has(midi)) {
        this.userKeys.set(midi, true);
        return;
      }
      if (this._status !== 'waiting' && this.clockAt(s.sec) - t > goodSec) {
        // Right key, but far too early: no credit and no penalty, it is shown as a hint.
        this.userKeys.set(midi, null);
        return;
      }
      this.pressed.set(midi, t);
      this.userKeys.set(midi, true);
      if (this.pressed.size >= s.midis.size) this.completeStep(s, t, now);
      return;
    }
    if (this.lastStep && this.lastStep.midis.has(midi) && t - this.lastStepAt <= goodSec) {
      // Re-trigger of the chord that was just completed (key chatter, mic echo): ignore.
      this.userKeys.set(midi, true);
      return;
    }
    if (!s || this._status === 'countin' || this.matchesOtherHand(midi, this.songPosAt(t))) {
      // nothing is expected any more, warming up during the count-in, or playing along with
      // the hand the app plays: no expectation, so no penalty
      this.userKeys.set(midi, null);
      return;
    }
    this.registerWrong(midi);
  }

  /** Song second of clock time t in the current state (frozen while waiting). */
  private songPosAt(t: number): number {
    return this._status === 'waiting' ? this.anchorSec : this.secAt(t);
  }

  /**
   * True when `midi` is a note of the non-practised hand starting within the good window of
   * song second `sec` (the user plays along with both hands while practising one).
   */
  private matchesOtherHand(midi: number, sec: number): boolean {
    const list = this.otherByMidi.get(midi);
    if (!list) return false;
    const win = (this.opts.goodMs / 1000) * this.opts.speed;
    const k = lowerBound(list.length, (i) => this.startSec[list[i]] >= sec - win - SEC_EPS);
    return k < list.length && this.startSec[list[k]] <= sec + win + SEC_EPS;
  }

  private completeStep(s: PracticeStep, tDone: number, now: number): void {
    const waiting = this._status === 'waiting';
    const arrival = waiting ? this.waitArrival : this.clockAt(s.sec);
    const waited = waiting && (tDone - arrival) * 1000 > this.opts.goodMs;
    for (const idx of s.notes) {
      if (this.noteStatus[idx] !== NS_PENDING) continue;
      const note = this.notes[idx];
      const pressT = this.pressed.get(this.midi[idx]) ?? tDone;
      const offsetMs = (pressT - arrival) * 1000;
      if (this.inScoredRange(idx)) {
        // (a chord straddling the loop start also has notes outside it: shown as hit, not scored)
        this.noteScore[idx] = hitPoints(!waited, this.combo);
        this.combo++;
        if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      }
      this.noteStatus[idx] = waited ? NS_HIT_WAIT : NS_HIT;
      this.judge[idx] = waited ? J_GOOD : J_PERFECT;
      this.noteOffset[idx] = offsetMs;
      this.emit('judgement', {
        noteId: Number.isFinite(note.id) ? note.id : idx,
        midi: this.midi[idx],
        judgement: waited ? 'good' : 'perfect',
        offsetMs,
        hand: handOf(note),
      });
    }
    this.version++;
    this.lastStep = s;
    this.lastStepAt = tDone;
    this.pressed.clear();
    this.stepCursor++;
    if (waiting) {
      // Continue from the step position, timed from the moment the last key went down (not
      // from when its event was delivered, which can be tens of ms later with a microphone),
      // so the following notes keep the rhythm the user started. Never before the arrival.
      this.anchorSec = s.sec;
      this.anchorClock = Math.min(now, Math.max(this.waitFloor, tDone, now - MAX_CATCH_UP_SEC));
      this.curSec = s.sec;
      this.setStatus('playing');
    }
    // The caller (input) advances the engine to `now` right after this, which releases the
    // auto notes / clicks that were held for this step (and keeps the stall accounting right).
  }

  /**
   * Play mode: judge a key pressed at clock time `t` (latency compensated).
   * @param allowDefer may hold the key over a seamless loop wrap (see `carry`)
   */
  private playInput(midi: number, t: number, allowDefer: boolean): void {
    const inSec = this.secAt(t);
    const speed = this.opts.speed;
    const win = (this.opts.goodMs / 1000) * speed;
    const list = this.userByMidi.get(midi);
    let best = -1;
    let bestDist = Infinity;
    let unscored = false;
    if (list) {
      let k = lowerBound(list.length, (i) => this.startSec[list[i]] >= inSec - win - SEC_EPS);
      for (; k < list.length; k++) {
        const idx = list[k];
        const d = this.startSec[idx] - inSec;
        if (d > win + SEC_EPS) break;
        if (!this.inScoredRange(idx) || this.userPos[idx] < this.judgeCursor) {
          // A real note of the song in time, but not one this attempt scores (before the start
          // or seek point, past the loop end, e.g. the other half of a chord straddling the
          // loop start) or one that was already settled: playing it is not a mistake.
          unscored = true;
          continue;
        }
        if (this.noteStatus[idx] !== NS_PENDING) continue;
        if (Math.abs(d) < bestDist) {
          best = idx;
          bestDist = Math.abs(d);
        }
      }
    }
    if (best >= 0) {
      this.registerHit(best, ((inSec - this.startSec[best]) / speed) * 1000);
      return;
    }
    if (unscored || this._status === 'countin' || this.matchesOtherHand(midi, inSec)) {
      // warming up during the count-in (or a late key from the previous loop pass), a song
      // note outside the scored range, or playing along with the auto-played hand: not judged
      this.userKeys.set(midi, null);
      return;
    }
    if (this._status === 'playing') {
      const seam = this.seamMatch(midi, inSec);
      if (seam === 'early' && allowDefer && this.hasNextPass() && this.carry.length < 32) {
        // Early for the first notes of the next pass: judged right after the wrap.
        this.carry.push({ midi, t });
        this.userKeys.set(midi, null);
        return;
      }
      if (seam === 'late' && this.passes > 0) {
        // Late for the last notes of the pass that just ended (they were settled at the
        // wrap): the note already counts as missed, the key is not an extra wrong note.
        this.userKeys.set(midi, null);
        return;
      }
    }
    this.registerWrong(midi);
  }

  /** The note lies in the range the current attempt is scored on (loop, or from the run origin). */
  private inScoredRange(idx: number): boolean {
    const start = this.notes[idx].start;
    const loop = this.opts.loop;
    if (loop) return start >= loop.startBeat - BEAT_EPS && start < loop.endBeat - BEAT_EPS;
    return start >= this.origin - BEAT_EPS;
  }

  /** Another loop pass follows the current one. */
  private hasNextPass(): boolean {
    const limit = this.opts.loopPasses ?? 0;
    return !!this.opts.loop && (limit <= 0 || this.passes + 1 < limit);
  }

  /**
   * Seamless loop (no count-in on the wrap): does a key at song second `inSec` belong to a
   * loop note on the other side of the seam? 'early' = within the good window before the loop
   * end and matching a note at the loop start; 'late' = just after the loop start and matching
   * a note at the loop end.
   */
  private seamMatch(midi: number, inSec: number): 'early' | 'late' | null {
    const loop = this.opts.loop;
    const list = this.userByMidi.get(midi);
    if (!loop || !list || this.countInBarsFor() > 0) return null;
    const win = (this.opts.goodMs / 1000) * this.opts.speed;
    const startSec = this.tempo.beatToSec(loop.startBeat);
    const endSec = this.tempo.beatToSec(loop.endBeat);
    const toEnd = endSec - inSec;
    if (Math.abs(toEnd) <= win + SEC_EPS && this.loopNoteNear(list, startSec - toEnd, win)) return 'early';
    const fromStart = inSec - startSec;
    if (Math.abs(fromStart) <= win + SEC_EPS && this.loopNoteNear(list, endSec + fromStart, win)) return 'late';
    return null;
  }

  /** A note (from `list`, one pitch) inside the loop starts within `win` song seconds of `sec`. */
  private loopNoteNear(list: readonly number[], sec: number, win: number): boolean {
    const loop = this.opts.loop;
    if (!loop) return false;
    for (let k = lowerBound(list.length, (i) => this.startSec[list[i]] >= sec - win - SEC_EPS); k < list.length; k++) {
      const idx = list[k];
      if (this.startSec[idx] > sec + win + SEC_EPS) break;
      const start = this.notes[idx].start;
      if (start >= loop.startBeat - BEAT_EPS && start < loop.endBeat - BEAT_EPS) return true;
    }
    return false;
  }

  private registerHit(idx: number, offsetMs: number): void {
    const note = this.notes[idx];
    const perfect = Math.abs(offsetMs) <= this.opts.perfectMs;
    this.noteScore[idx] = hitPoints(perfect, this.combo);
    this.combo++;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    this.noteStatus[idx] = NS_HIT;
    this.judge[idx] = perfect ? J_PERFECT : J_GOOD;
    this.noteOffset[idx] = offsetMs;
    this.version++;
    this.userKeys.set(this.midi[idx], true);
    this.emit('judgement', {
      noteId: Number.isFinite(note.id) ? note.id : idx,
      midi: this.midi[idx],
      judgement: perfect ? 'perfect' : 'good',
      offsetMs,
      hand: handOf(note),
    });
  }

  private markMissed(idx: number): void {
    const note = this.notes[idx];
    this.noteStatus[idx] = NS_MISSED;
    this.version++;
    this.combo = 0;
    this.emit('judgement', {
      noteId: Number.isFinite(note.id) ? note.id : idx,
      midi: this.midi[idx],
      judgement: 'miss',
      offsetMs: 0,
      hand: handOf(note),
    });
  }

  private registerWrong(midi: number): void {
    this.wrong++;
    this.combo = 0;
    this.userKeys.set(midi, false);
    this.emit('judgement', { noteId: null, midi, judgement: 'wrong', offsetMs: 0, hand: null });
  }

  // ================================================================ frame helpers

  private expected(): ReadonlySet<number> {
    if (this._status === 'finished' || this.opts.mode === 'listen') return EMPTY_SET;
    if (this.opts.mode === 'learn') return this.nextStep()?.midis ?? EMPTY_SET;
    // play: the next pending chord
    const loopEnd = this.opts.loop ? this.opts.loop.endBeat : Infinity;
    let first = -1;
    for (let k = this.judgeCursor; k < this.userList.length; k++) {
      const idx = this.userList[k];
      if (this.notes[idx].start >= loopEnd - BEAT_EPS) break;
      if (this.noteStatus[idx] === NS_PENDING) {
        first = idx;
        break;
      }
    }
    if (first < 0) return EMPTY_SET;
    const cache = this.expectCache;
    if (cache && cache.first === first && cache.version === this.version) return cache.set;
    const set = new Set<number>();
    const s0 = this.notes[first].start;
    for (let k = this.userPos[first]; k < this.userList.length; k++) {
      const idx = this.userList[k];
      if (this.notes[idx].start > s0 + CHORD_TOL_BEATS + BEAT_EPS) break;
      if (this.noteStatus[idx] === NS_PENDING) set.add(this.midi[idx]);
    }
    this.expectCache = { first, version: this.version, set };
    return set;
  }

  // ================================================================ events

  private emit<K extends EventName>(event: K, ...args: Parameters<PracticeEngineEvents[K]>): void {
    if (!this.listeners.get(event)?.size) return;
    this.queue.push(() => {
      const set = this.listeners.get(event);
      if (!set) return;
      for (const cb of Array.from(set)) {
        if (!set.has(cb)) continue; // unsubscribed by an earlier listener
        try {
          (cb as unknown as (...a: Parameters<PracticeEngineEvents[K]>) => void)(...args);
        } catch (err) {
          console.error(`[PracticeEngine] '${String(event)}' listener failed`, err);
        }
      }
    });
  }

  /** Deliver queued events. Listeners may call back into the engine; their events are appended. */
  private flush(): void {
    if (this.flushing) return;
    this.flushing = true;
    try {
      for (let i = 0; i < this.queue.length; i++) this.queue[i]();
    } finally {
      this.queue.length = 0;
      this.flushing = false;
    }
  }
}
