import type { PracticeSessionLog, StepResult } from '../../../core/types';
import { effectiveStars } from '../../../practice/path';
import { dayKey, startOfDay } from './dates';
import type { SongInsight, StepInfo } from './insights';

export interface WorkoutItem {
  insight: SongInsight;
  step: StepInfo;
  result: StepResult | undefined;
  /** Practised today (a better result today, or a session today with the same hands + mode). */
  done: boolean;
}

interface StoredWorkout {
  day: string;
  picks: { songId: string; stepKey: string }[];
}

const STORAGE_KEY = 'klavio.workout.v1';
const MAX_ITEMS = 3;
const MAX_PER_SONG = 2;

function readStored(): StoredWorkout | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredWorkout;
    return v && typeof v.day === 'string' && Array.isArray(v.picks) ? v : null;
  } catch {
    return null;
  }
}

export function storeWorkout(day: string, items: WorkoutItem[]) {
  try {
    const value: StoredWorkout = { day, picks: items.map((i) => ({ songId: i.insight.song.id, stepKey: i.step.key })) };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* private mode / quota: the workout is simply recomputed next time */
  }
}

function freshPicks(insights: SongInsight[]): { insight: SongInsight; step: StepInfo }[] {
  const weak: { insight: SongInsight; step: StepInfo; score: number }[] = [];
  for (const ins of insights) {
    const best = ins.progress?.best;
    if (!best) continue;
    for (const step of ins.steps) {
      const r = best[step.key];
      // a step a harder one already covers with 3 stars (e.g. after mastering the whole song)
      // is not a weak spot any more
      if (r && r.stars < 3 && effectiveStars(ins.steps, step, ins.progress) < 3) weak.push({ insight: ins, step, score: r.stars + r.accuracy });
    }
  }
  weak.sort((a, b) => a.score - b.score || b.insight.lastPlayedAt - a.insight.lastPlayedAt);
  const picks: { insight: SongInsight; step: StepInfo }[] = [];
  const perSong = new Map<string, number>();
  for (const w of weak) {
    if (picks.length >= MAX_ITEMS) break;
    const n = perSong.get(w.insight.song.id) ?? 0;
    if (n >= MAX_PER_SONG) continue;
    perSong.set(w.insight.song.id, n + 1);
    picks.push(w);
  }
  if (picks.length < MAX_ITEMS) {
    // top up with the next step of recently played songs
    const recent = insights.filter((i) => i.started && i.next).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
    for (const ins of recent) {
      if (picks.length >= MAX_ITEMS) break;
      const step = ins.next as StepInfo;
      if (picks.some((p) => p.insight.song.id === ins.song.id && p.step.key === step.key)) continue;
      picks.push({ insight: ins, step });
    }
  }
  // a single exercise isn't a workout yet
  return picks.length >= 2 ? picks : [];
}

/**
 * Today's workout: the 2-3 weakest steps across all songs (lowest stars), topped up with the
 * next step of recently played songs. The selection is kept for the whole day so items can be
 * ticked off; it is recomputed the next day.
 */
export function buildWorkout(
  insights: SongInsight[],
  sessions: readonly PracticeSessionLog[] | undefined,
  now: Date = new Date(),
): { day: string; items: WorkoutItem[]; fromStorage: boolean } {
  const day = dayKey(now);
  const todayStart = startOfDay(now).getTime();
  const byId = new Map(insights.map((i) => [i.song.id, i]));

  let picks: { insight: SongInsight; step: StepInfo }[] = [];
  let fromStorage = false;
  const stored = readStored();
  if (stored && stored.day === day) {
    for (const p of stored.picks) {
      const ins = byId.get(p.songId);
      const step = ins?.steps.find((s) => s.key === p.stepKey);
      if (ins && step) picks.push({ insight: ins, step });
    }
    fromStorage = picks.length > 0;
  }
  if (!fromStorage) picks = freshPicks(insights);

  const items = picks.map(({ insight, step }) => {
    const result = insight.progress?.best[step.key];
    const doneByResult = !!result && result.at >= todayStart;
    const doneBySession = !!sessions?.some(
      (s) => s.songId === insight.song.id && s.startedAt >= todayStart && s.hands === step.hands && s.mode === step.mode,
    );
    return { insight, step, result, done: doneByResult || doneBySession };
  });
  return { day, items, fromStorage };
}
