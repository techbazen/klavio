/**
 * Guided learning path (Simply-Piano style). For every section of the song:
 *   1. right hand, learn (wait) mode, 60% speed   (skipped if the section has no right-hand notes)
 *   2. left hand, learn mode, 60% speed           (skipped if the section has no left-hand notes)
 *   3. both hands, learn mode, 75% speed
 *   4. both hands, play (in time) mode, full speed
 * and finally for the whole song: both hands learn at full speed, then both hands play.
 *
 * Results are stored per step under `StepKey` = `${sectionId|'all'}:${hands}:${mode}`.
 */
import type { HandsSel, NoteEvent, PracticeMode, Song, SongProgress, StepKey } from '../core/types';

export interface LearningStep {
  key: StepKey;
  /** Section the step practises; null = the whole song. */
  sectionId: string | null;
  /** Dutch title, e.g. "Deel 2 · Rechterhand · Leren". */
  title: string;
  /** English title, e.g. "Part 2 · Right hand · Learn". */
  titleEn: string;
  hands: HandsSel;
  mode: PracticeMode;
  speed: number;
  range: { startBeat: number; endBeat: number };
}

/** Stars needed before a step counts as done and the path moves on. */
export const PASS_STARS = 1;

export const SECTION_HAND_SPEED = 0.6;
export const SECTION_BOTH_LEARN_SPEED = 0.75;
export const FULL_SPEED = 1;

const EPS = 1e-6;

const HAND_NL: Record<HandsSel, string> = { R: 'Rechterhand', L: 'Linkerhand', both: 'Beide handen' };
const HAND_EN: Record<HandsSel, string> = { R: 'Right hand', L: 'Left hand', both: 'Both hands' };
const MODE_NL: Record<PracticeMode, string> = { learn: 'Leren', play: 'Meespelen', listen: 'Luisteren' };
const MODE_EN: Record<PracticeMode, string> = { learn: 'Learn', play: 'Play along', listen: 'Listen' };
const MODE_RANK: Record<PracticeMode, number> = { listen: 0, learn: 1, play: 2 };

/** Build the result key of a step. */
export function makeStepKey(sectionId: string | null, hands: HandsSel, mode: PracticeMode): StepKey {
  return `${sectionId ?? 'all'}:${hands}:${mode}`;
}

function validNote(n: NoteEvent | undefined): n is NoteEvent {
  return !!n && Number.isFinite(n.start) && Number.isFinite(n.midi) && n.start >= -EPS;
}

function makeStep(
  sectionId: string | null,
  label: { nl: string; en: string },
  hands: HandsSel,
  mode: PracticeMode,
  speed: number,
  range: { startBeat: number; endBeat: number },
): LearningStep {
  return {
    key: makeStepKey(sectionId, hands, mode),
    sectionId,
    title: `${label.nl} · ${HAND_NL[hands]} · ${MODE_NL[mode]}`,
    titleEn: `${label.en} · ${HAND_EN[hands]} · ${MODE_EN[mode]}`,
    hands,
    mode,
    speed,
    range: { ...range },
  };
}

/**
 * Build the guided path for a song. Sections without notes are skipped; sections are numbered
 * by their position in song.sections ("Deel 1" is song.sections[0]). A song without notes has
 * an empty path. A song without usable sections gets one-hand steps on the whole song before
 * the two whole-song steps, so beginners still start slowly with one hand.
 */
export function buildLearningPath(song: Song): LearningStep[] {
  const notes = (Array.isArray(song?.notes) ? song.notes : []).filter(validNote);
  if (notes.length === 0) return [];
  let lastEnd = 0;
  for (const n of notes) lastEnd = Math.max(lastEnd, n.start + (Number.isFinite(n.dur) && n.dur > 0 ? n.dur : 0));
  const len = Number.isFinite(song.lengthBeats) && song.lengthBeats > 0 ? song.lengthBeats : 0;
  const songEnd = Math.max(len, lastEnd);
  const whole = { startBeat: 0, endBeat: songEnd };

  const steps: LearningStep[] = [];
  const seenIds = new Set<string>();
  const sections = Array.isArray(song.sections) ? song.sections : [];
  // Path order follows the music even if the section list is not sorted; "Deel N" keeps
  // numbering sections by their position in song.sections, as the rest of the app does.
  const ordered = sections
    .map((sec, i) => ({ sec, i }))
    .sort((x, y) => (x.sec?.startBeat ?? 0) - (y.sec?.startBeat ?? 0) || x.i - y.i);
  ordered.forEach(({ sec, i }) => {
    if (!sec || typeof sec.id !== 'string' || sec.id === '' || sec.id === 'all' || seenIds.has(sec.id)) return;
    if (!Number.isFinite(sec.startBeat) || !Number.isFinite(sec.endBeat)) return;
    seenIds.add(sec.id);
    const startBeat = Math.max(0, sec.startBeat);
    const endBeat = Math.min(songEnd, sec.endBeat);
    if (endBeat - startBeat <= EPS) return;
    let hasR = false;
    let hasL = false;
    for (const n of notes) {
      if (n.start < startBeat - EPS || n.start >= endBeat - EPS) continue;
      if (n.hand === 'L') hasL = true;
      else hasR = true;
      if (hasL && hasR) break;
    }
    if (!hasR && !hasL) return;
    const label = { nl: `Deel ${i + 1}`, en: `Part ${i + 1}` };
    const range = { startBeat, endBeat };
    if (hasR) steps.push(makeStep(sec.id, label, 'R', 'learn', SECTION_HAND_SPEED, range));
    if (hasL) steps.push(makeStep(sec.id, label, 'L', 'learn', SECTION_HAND_SPEED, range));
    steps.push(makeStep(sec.id, label, 'both', 'learn', SECTION_BOTH_LEARN_SPEED, range));
    steps.push(makeStep(sec.id, label, 'both', 'play', FULL_SPEED, range));
  });

  const wholeLabel = { nl: 'Heel nummer', en: 'Whole song' };
  if (steps.length === 0) {
    // No usable sections: start with each hand separately on the whole song.
    const hasR = notes.some((n) => n.hand !== 'L');
    const hasL = notes.some((n) => n.hand === 'L');
    if (hasR) steps.push(makeStep(null, wholeLabel, 'R', 'learn', SECTION_HAND_SPEED, whole));
    if (hasL) steps.push(makeStep(null, wholeLabel, 'L', 'learn', SECTION_HAND_SPEED, whole));
  }
  const finals = [
    makeStep(null, wholeLabel, 'both', 'learn', FULL_SPEED, whole),
    makeStep(null, wholeLabel, 'both', 'play', FULL_SPEED, whole),
  ];
  // A section spanning the whole song would duplicate a final step exactly: keep the final one.
  const deduped = steps.filter(
    (s) =>
      !(
        s.sectionId !== null &&
        s.range.startBeat <= EPS &&
        s.range.endBeat >= songEnd - EPS &&
        finals.some((f) => f.hands === s.hands && f.mode === s.mode && Math.abs(f.speed - s.speed) < EPS)
      ),
  );
  return [...deduped, ...finals];
}

/**
 * True when succeeding at `b` demonstrates `a`: b covers a's range, uses at least a's hands,
 * is at least as demanding a mode (play > learn > listen) and at least as fast.
 */
export function stepCovers(b: LearningStep, a: LearningStep): boolean {
  return (
    b.range.startBeat <= a.range.startBeat + EPS &&
    b.range.endBeat >= a.range.endBeat - EPS &&
    (b.hands === 'both' || b.hands === a.hands) &&
    MODE_RANK[b.mode] >= MODE_RANK[a.mode] &&
    b.speed >= a.speed - EPS
  );
}

function starsOfKey(progress: SongProgress | undefined, key: StepKey): number {
  const s = progress?.best?.[key]?.stars;
  return typeof s === 'number' && Number.isFinite(s) ? Math.min(3, Math.max(0, s)) : 0;
}

/** Best stars for a step, also crediting results of harder steps that cover it. */
export function effectiveStars(path: readonly LearningStep[], step: LearningStep, progress: SongProgress | undefined): number {
  let best = starsOfKey(progress, step.key);
  if (best >= 3 || !progress?.best) return best;
  for (const other of path) {
    if (other === step || other.key === step.key || !stepCovers(other, step)) continue;
    best = Math.max(best, starsOfKey(progress, other.key));
    if (best >= 3) break;
  }
  return best;
}

/**
 * The step to practise next: the first step (in path order) that is not done yet, where done
 * means at least PASS_STARS stars on it or on a harder step that covers it. Returns undefined
 * when every step is done (the song is mastered) or the path is empty.
 */
export function nextRecommendedStep(
  path: readonly LearningStep[],
  progress: SongProgress | undefined,
): LearningStep | undefined {
  for (const step of path) {
    if (effectiveStars(path, step, progress) < PASS_STARS) return step;
  }
  return undefined;
}

/**
 * Mastery of the song 0..1: weighted average of (effective) stars / 3 over the path.
 * Play steps weigh double, whole-song steps weigh double (so full-song play counts 4x).
 */
export function songMastery(path: readonly LearningStep[], progress: SongProgress | undefined): number {
  if (path.length === 0) return 0;
  let sum = 0;
  let weights = 0;
  for (const step of path) {
    const w = (step.mode === 'play' ? 2 : 1) * (step.sectionId === null ? 2 : 1);
    sum += w * (effectiveStars(path, step, progress) / 3);
    weights += w;
  }
  const m = weights > 0 ? sum / weights : 0;
  return Math.min(1, Math.max(0, m));
}
