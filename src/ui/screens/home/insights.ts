import { useCallback, useEffect, useState } from 'react';
import { tempoMapOf } from '../../../core/tempo';
import type { HandsSel, PracticeMode, PracticeSessionLog, Song, SongProgress, StepResult } from '../../../core/types';
import { buildLearningPath, nextRecommendedStep, songMastery } from '../../../practice/path';
import { useAppStore } from '../../appStore';
import { repo } from '../../data';
import type { Lang } from '../../i18n';
import { navigate } from '../../router';
import { loadPrefs, performPlayConfig, stepPlayConfig } from '../song/helpers';

/** The fields of a learning-path step these screens use (see src/practice/path.ts). */
export interface StepInfo {
  key: string;
  sectionId: string | null;
  title: string;
  titleEn: string;
  hands: HandsSel;
  mode: PracticeMode;
  speed: number;
  range: { startBeat: number; endBeat: number };
}

export interface SongInsight {
  song: Song;
  progress: SongProgress | undefined;
  steps: StepInfo[];
  next: StepInfo | undefined;
  /** 0..1 */
  mastery: number;
  /** Best stars on a whole-song step (keys starting with "all:"). */
  bestStars: 0 | 1 | 2 | 3;
  started: boolean;
  lastPlayedAt: number;
  hands: { L: boolean; R: boolean };
  durationSec: number;
}

export const MASTERED = 0.9;

export function emptyProgress(songId: string): SongProgress {
  return { songId, best: {}, lastPlayedAt: 0, totalPracticeSec: 0, playCount: 0, updatedAt: 0 };
}

const durationCache = new WeakMap<Song, number>();
export function songDurationSec(song: Song): number {
  const hit = durationCache.get(song);
  if (hit !== undefined) return hit;
  let sec = 0;
  try {
    sec = tempoMapOf(song).beatToSec(song.lengthBeats);
  } catch {
    sec = 0;
  }
  durationCache.set(song, sec);
  return sec;
}

const handsCache = new WeakMap<Song, { L: boolean; R: boolean }>();
export function songHands(song: Song): { L: boolean; R: boolean } {
  const hit = handsCache.get(song);
  if (hit) return hit;
  const h = { L: false, R: false };
  for (const n of song.notes) {
    h[n.hand] = true;
    if (h.L && h.R) break;
  }
  handsCache.set(song, h);
  return h;
}

export function computeInsight(song: Song, progress: SongProgress | undefined): SongInsight {
  const prog = progress ?? emptyProgress(song.id);
  let steps: StepInfo[] = [];
  let next: StepInfo | undefined;
  let mastery = 0;
  try {
    const path = buildLearningPath(song);
    steps = path;
    next = nextRecommendedStep(path, prog);
    mastery = Math.max(0, Math.min(1, songMastery(path, prog) || 0));
  } catch (e) {
    console.warn('learning path failed for', song.id, e);
  }
  let bestStars: 0 | 1 | 2 | 3 = 0;
  for (const [key, r] of Object.entries(prog.best)) {
    if (key.startsWith('all:') && r.stars > bestStars) bestStars = r.stars;
  }
  return {
    song,
    progress,
    steps,
    next,
    mastery,
    bestStars,
    started: prog.lastPlayedAt > 0 || Object.keys(prog.best).length > 0,
    lastPlayedAt: prog.lastPlayedAt || 0,
    hands: songHands(song),
    durationSec: songDurationSec(song),
  };
}

export function stepTitle(step: StepInfo, lang: Lang): string {
  return lang === 'en' && step.titleEn ? step.titleEn : step.title;
}

export function bestResult(insight: SongInsight, key: string): StepResult | undefined {
  return insight.progress?.best[key];
}

/**
 * Hand the Player a step to start with, then open it. Uses the same config as the song page
 * (section loop, the song's version / metronome / auto-play preferences), so "Verder" on Home
 * and tapping that step on the song page start exactly the same exercise.
 */
export function playStep(song: Song, step: StepInfo, lang: Lang) {
  useAppStore.getState().setPlayConfig(stepPlayConfig(song, step, loadPrefs(song.id), lang));
  navigate({ name: 'play', id: song.id });
}

/** Play the whole song with both hands at full tempo (used once a song is mastered). */
export function playWholeSong(insight: SongInsight) {
  const { song, steps } = insight;
  useAppStore.getState().setPlayConfig(performPlayConfig(song, steps, loadPrefs(song.id), song.title));
  navigate({ name: 'play', id: song.id });
}

/** Live songs without soft-deleted tombstones. */
export function visibleSongs(songs: Song[] | undefined): Song[] | undefined {
  return songs?.filter((s) => !s.deleted);
}

type LoadState<T> = { data: T | undefined; error: boolean; reload: () => void };

/** Re-run `load` when the data layer reports a change in `table` (local writes, cloud sync, other tabs). */
function useDataChanges(table: 'progress' | 'sessions', onChange: () => void) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = repo.subscribe((c) => {
      if (c.table !== table) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 150); // coalesce sync bursts
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [table, onChange]);
}

/** Progress of every song, keyed by song id; stays live while the screen is open. */
export function useAllProgress(): LoadState<Map<string, SongProgress>> {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ data: Map<string, SongProgress> | undefined; error: boolean }>({ data: undefined, error: false });
  useEffect(() => {
    let alive = true;
    repo
      .listProgress()
      .then((list) => {
        if (alive) setState({ data: new Map(list.map((p) => [p.songId, p])), error: false });
      })
      .catch((e: unknown) => {
        console.error('progress load failed', e);
        if (alive) setState((s) => ({ data: s.data ?? new Map(), error: true }));
      });
    return () => {
      alive = false;
    };
  }, [tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useDataChanges('progress', reload);
  return { ...state, reload };
}

/** All practice sessions, newest first; stays live while the screen is open. */
export function useSessions(): LoadState<PracticeSessionLog[]> {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ data: PracticeSessionLog[] | undefined; error: boolean }>({ data: undefined, error: false });
  useEffect(() => {
    let alive = true;
    repo
      .listSessions()
      .then((list) => {
        if (alive) setState({ data: [...list].sort((a, b) => b.startedAt - a.startedAt), error: false });
      })
      .catch((e: unknown) => {
        console.error('sessions load failed', e);
        if (alive) setState((s) => ({ data: s.data ?? [], error: true }));
      });
    return () => {
      alive = false;
    };
  }, [tick]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const reload = useCallback(() => {
    setState({ data: undefined, error: false });
    setTick((t) => t + 1);
  }, []);
  useDataChanges('sessions', refresh);
  return { ...state, reload };
}

/** Lower-case, accent-free text for search ("Für Elise" matches "fur"). */
export function searchable(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase();
}
