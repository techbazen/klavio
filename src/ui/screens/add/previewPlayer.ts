/**
 * Plays a song through the shared audio engine for quick previews (import preview, ABC editor,
 * recording review, edit screen), with a playhead the piano roll can follow.
 * Notes are scheduled a little ahead in small batches, so tempo/transposition changes can
 * restart playback at the current position without glitches.
 */
import { useEffect, useRef, useState } from 'react';
import { getAudioEngine } from '../../../audio/engine';
import { tempoMapOf, type TempoMap } from '../../../core/tempo';
import type { Song } from '../../../core/types';

export type PlayerState = 'idle' | 'loading' | 'playing';

const LOOKAHEAD_SEC = 0.25;
const TICK_MS = 40;
const LEAD_IN_SEC = 0.12;
const READY_WAIT_MS = 6000;

const perfSec = () => performance.now() / 1000;

export class PreviewPlayer {
  private song: Song | null = null;
  private map: TempoMap | null = null;
  /** performance-time (s) of song second 0. */
  private t0 = 0;
  private endSec = 0;
  private idx = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private token = 0;
  private listeners = new Set<() => void>();
  private _state: PlayerState = 'idle';
  private _from = 0;

  get state(): PlayerState {
    return this._state;
  }

  /** Beat where the current playback started. */
  get fromBeat(): number {
    return this._from;
  }

  /** Current playhead in beats, or null when not playing. */
  get beat(): number | null {
    if (this._state !== 'playing' || !this.map) return null;
    return Math.max(this._from, this.map.secToBeat(perfSec() - this.t0));
  }

  on(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setState(s: PlayerState) {
    if (this._state === s) return;
    this._state = s;
    for (const fn of [...this.listeners]) fn();
  }

  async play(song: Song, fromBeat = 0): Promise<void> {
    const token = ++this.token;
    this.clearTimer();
    const wasPlaying = this._state === 'playing';
    this.song = song;
    this._from = Math.max(0, Math.min(fromBeat, song.lengthBeats));
    const audio = getAudioEngine();
    if (wasPlaying) audio.allNotesOff();
    if (!song.notes.length) {
      this.setState('idle');
      return;
    }
    if (!wasPlaying) this.setState('loading');
    try {
      await audio.resume();
    } catch {
      /* playback is best effort */
    }
    if (audio.loadProgress < 1) {
      await Promise.race([audio.ready().catch(() => undefined), new Promise((r) => setTimeout(r, READY_WAIT_MS))]);
    }
    if (token !== this.token) return;
    const map = tempoMapOf(song);
    this.map = map;
    const startSec = map.beatToSec(this._from);
    this.t0 = perfSec() + LEAD_IN_SEC - startSec;
    this.endSec = map.beatToSec(Math.max(song.lengthBeats, lastNoteEnd(song)));
    // first note that starts at/after the start position
    let i = 0;
    while (i < song.notes.length && song.notes[i].start < this._from - 1e-6) i++;
    this.idx = i;
    this.setState('playing');
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private tick() {
    const song = this.song;
    const map = this.map;
    if (!song || !map) return;
    const audio = getAudioEngine();
    const now = perfSec();
    const horizon = now + LOOKAHEAD_SEC;
    const notes = song.notes;
    while (this.idx < notes.length) {
      const n = notes[this.idx];
      const s = map.beatToSec(n.start);
      const at = this.t0 + s;
      if (at > horizon) break;
      if (at >= now - 0.05) {
        const dur = Math.max(0.06, map.beatToSec(n.start + n.dur) - s);
        audio.schedulePerf(n.midi, n.vel > 0 ? n.vel : 0.7, dur, Math.max(at, now));
      }
      this.idx++;
    }
    if (this.idx >= notes.length && now > this.t0 + this.endSec + 0.3) this.stop();
  }

  private clearTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  stop() {
    this.token++;
    this.clearTimer();
    if (this._state === 'playing') getAudioEngine().allNotesOff();
    this.map = null;
    this.setState('idle');
  }
}

function lastNoteEnd(song: Song): number {
  let end = 0;
  for (const n of song.notes) end = Math.max(end, n.start + n.dur);
  return end;
}

/**
 * React binding: one player per component. Restarts at the current position when the song
 * changes while playing (live preview of transposition, hands, tempo ...), stops on unmount
 * and when the app goes to the background.
 */
export function usePreviewPlayer(song: Song | null) {
  const ref = useRef<PreviewPlayer | null>(null);
  if (!ref.current) ref.current = new PreviewPlayer();
  const player = ref.current;
  const [state, setState] = useState<PlayerState>('idle');

  useEffect(() => {
    const off = player.on(() => setState(player.state));
    const onVis = () => document.hidden && player.stop();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVis);
      player.stop();
    };
  }, [player]);

  useEffect(() => {
    if (player.state === 'idle') return;
    if (!song) player.stop();
    else void player.play(song, player.beat ?? player.fromBeat);
  }, [player, song]);

  return {
    player,
    state,
    toggle: () => {
      if (player.state !== 'idle') player.stop();
      else if (song) void player.play(song, 0);
    },
    seek: (beat: number) => {
      if (song) void player.play(song, beat);
    },
    stop: () => player.stop(),
  };
}
