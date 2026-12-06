import { KEY_NAMES_MAJOR } from '../../../core/music';
import { TempoMap } from '../../../core/tempo';
import type { HandsSel, PracticeMode, Section, Song, SongProgress, SongSource, StepResult } from '../../../core/types';
import type { PlayConfig } from '../../appStore';
import type { SongStrings, StrKey } from './strings';

/**
 * Structural view of a learning-path step as produced by practice/path.buildLearningPath.
 * Only the fields this screen reads; extra fields on the real type are fine.
 */
export interface PathStep {
  key: string;
  sectionId?: string | null;
  title: string;
  titleEn: string;
  hands: HandsSel;
  mode: PracticeMode;
  speed: number;
  range: { startBeat: number; endBeat: number };
}

export type Arrangement = PlayConfig['arrangement'];
export type CardMode = 'learn' | 'play' | 'perform' | 'listen';
export type Range = { startBeat: number; endBeat: number };

/** Free-practice "Optreden" result key when the path has no full-tempo whole-song step. */
export const PERFORM_KEY = 'all:both:perform';

const EPS = 1e-6;

// ------------------------------------------------------------------ step keys

export function parseStepKey(key: string): { sectionId: string; hands: string; mode: string } | null {
  const parts = key.split(':');
  if (parts.length < 3) return null;
  const mode = parts.pop() as string;
  const hands = parts.pop() as string;
  return { sectionId: parts.join(':'), hands, mode };
}

export function isWholeSongStep(step: PathStep, song: Song): boolean {
  if (!step.sectionId || step.sectionId === 'all') return true;
  return step.range.startBeat <= EPS && step.range.endBeat >= song.lengthBeats - EPS;
}

export function stepLoop(step: PathStep, song: Song): Range | null {
  return isWholeSongStep(step, song) ? null : { startBeat: step.range.startBeat, endBeat: step.range.endBeat };
}

export function bestOf(progress: SongProgress | null | undefined, key: string): StepResult | undefined {
  return progress?.best?.[key];
}

export function starsOf(progress: SongProgress | null | undefined, key: string): number {
  return bestOf(progress, key)?.stars ?? 0;
}

/** The path step that "Optreden" corresponds to (whole song, both hands, play mode, full tempo). */
export function performStep(path: PathStep[], song: Song): PathStep | undefined {
  return path.find((s) => isWholeSongStep(s, song) && s.hands === 'both' && s.mode === 'play' && s.speed >= 1 - EPS);
}

export function performKey(path: PathStep[], song: Song): string {
  return performStep(path, song)?.key ?? PERFORM_KEY;
}

/** Best stars on the whole song for a practice card. */
export function bestStarsForCard(mode: CardMode, path: PathStep[], song: Song, progress: SongProgress | null | undefined): number {
  if (!progress?.best || mode === 'listen') return 0;
  if (mode === 'perform') return starsOf(progress, performKey(path, song));
  const wholeKeys = new Set(path.filter((s) => isWholeSongStep(s, song)).map((s) => s.key));
  let best = 0;
  for (const [key, res] of Object.entries(progress.best)) {
    if (key === PERFORM_KEY) continue;
    const p = parseStepKey(key);
    if (!p || p.mode !== mode) continue;
    if (p.sectionId !== 'all' && !wholeKeys.has(key)) continue;
    best = Math.max(best, res.stars);
  }
  return best;
}

/** Best stars of any attempt that targeted one section. */
export function sectionStars(progress: SongProgress | null | undefined, sectionId: string, path: PathStep[]): number {
  if (!progress?.best) return 0;
  const keys = new Set(path.filter((s) => s.sectionId === sectionId).map((s) => s.key));
  let best = 0;
  for (const [key, res] of Object.entries(progress.best)) {
    const p = parseStepKey(key);
    if (keys.has(key) || p?.sectionId === sectionId) best = Math.max(best, res.stars);
  }
  return best;
}

/**
 * Result key for a free-practice start. Credits a learning-path step only when the chosen
 * settings are at least as demanding as that step; otherwise returns null so the Player
 * records it under its own "custom" key and the path is not unlocked too cheaply.
 */
export function freeStepKey(path: PathStep[], song: Song, mode: CardMode, hands: HandsSel, speed: number, section: Section | null): string | null {
  if (mode === 'listen') return null;
  if (mode === 'perform') return performKey(path, song);
  const match = path.find(
    (s) =>
      (section ? s.sectionId === section.id && !isWholeSongStep(s, song) : isWholeSongStep(s, song)) &&
      s.hands === hands &&
      s.mode === mode &&
      speed >= s.speed - EPS,
  );
  if (match) return match.key;
  const key = `${section ? section.id : 'all'}:${hands}:${mode}`;
  return path.some((s) => s.key === key) ? null : key;
}

// ------------------------------------------------------------------ practice prefs (per song)

export interface Prefs {
  mode: CardMode;
  hands: HandsSel;
  speed: number;
  arrangement: Arrangement;
  metronome: boolean;
  autoplayOtherHand: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  mode: 'learn',
  hands: 'both',
  speed: 1,
  arrangement: 'full',
  metronome: false,
  autoplayOtherHand: true,
};

const PREFS_KEY = 'klavio.songPrefs.v1';

function readAllPrefs(): Record<string, Partial<Prefs>> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Partial<Prefs>>) : {};
  } catch {
    return {};
  }
}

export function clampSpeed(v: number): number {
  if (!isFinite(v)) return 1;
  return Math.round(Math.max(0.25, Math.min(1.5, v)) * 20) / 20;
}

export function loadPrefs(songId: string): Prefs {
  const p = readAllPrefs()[songId] ?? {};
  const modes: CardMode[] = ['learn', 'play', 'perform', 'listen'];
  const hands: HandsSel[] = ['L', 'R', 'both'];
  const arr: Arrangement[] = ['easy', 'medium', 'full'];
  return {
    mode: p.mode && modes.includes(p.mode) ? p.mode : DEFAULT_PREFS.mode,
    hands: p.hands && hands.includes(p.hands) ? p.hands : DEFAULT_PREFS.hands,
    speed: typeof p.speed === 'number' ? clampSpeed(p.speed) : DEFAULT_PREFS.speed,
    arrangement: p.arrangement && arr.includes(p.arrangement) ? p.arrangement : DEFAULT_PREFS.arrangement,
    metronome: typeof p.metronome === 'boolean' ? p.metronome : DEFAULT_PREFS.metronome,
    autoplayOtherHand: typeof p.autoplayOtherHand === 'boolean' ? p.autoplayOtherHand : DEFAULT_PREFS.autoplayOtherHand,
  };
}

export function savePrefs(songId: string, prefs: Prefs) {
  try {
    const all = readAllPrefs();
    // re-insert so the most recently touched song is last; keep only the 60 most recent
    delete all[songId];
    all[songId] = prefs;
    const ids = Object.keys(all);
    if (ids.length > 60) for (const id of ids.slice(0, ids.length - 60)) delete all[id];
    localStorage.setItem(PREFS_KEY, JSON.stringify(all));
  } catch {
    /* private mode / quota: preferences are a convenience only */
  }
}

// ------------------------------------------------------------------ labels & formatting

const MINOR_NAMES: Record<number, string> = {
  [-7]: 'A♭', [-6]: 'E♭', [-5]: 'B♭', [-4]: 'F', [-3]: 'C', [-2]: 'G', [-1]: 'D',
  0: 'A', 1: 'E', 2: 'B', 3: 'F♯', 4: 'C♯', 5: 'G♯', 6: 'D♯', 7: 'A♯',
};

export function keyLabel(song: Song, t: SongStrings): string {
  const ks = song.keySigs?.[0];
  const fifths = Math.max(-7, Math.min(7, Math.round(ks?.fifths ?? 0)));
  if (ks?.mode === 'minor') return t('keyMinor', { k: MINOR_NAMES[fifths] });
  return t('keyMajor', { k: KEY_NAMES_MAJOR[fifths] });
}

export function initialBpm(song: Song): number {
  return Math.round(song.tempos?.[0]?.bpm ?? 120);
}

export function songSeconds(song: Song): number {
  try {
    return new TempoMap(song.tempos?.length ? song.tempos : [{ beat: 0, bpm: 120 }]).beatToSec(song.lengthBeats || 0);
  } catch {
    return 0;
  }
}

export function sourceKey(source: SongSource): StrKey {
  return `src_${source}` as StrKey;
}

export function levelKey(difficulty: number): StrKey {
  if (difficulty <= 3) return 'lvlEasy';
  if (difficulty <= 6) return 'lvlMid';
  return 'lvlHard';
}

export function handsLong(h: HandsSel): StrKey {
  return h === 'L' ? 'handL' : h === 'R' ? 'handR' : 'handBoth';
}

export function handsShort(h: HandsSel): StrKey {
  return h === 'L' ? 'handLShort' : h === 'R' ? 'handRShort' : 'handBothShort';
}

export function cardModeKey(m: CardMode): StrKey {
  return m === 'learn' ? 'modeLearn' : m === 'play' ? 'modePlay' : m === 'perform' ? 'modePerform' : 'modeListen';
}

export function stepModeKey(m: PracticeMode): StrKey {
  return m === 'learn' ? 'stepLearn' : m === 'play' ? 'stepPlay' : 'stepListen';
}

export function formatPracticeTime(sec: number, t: SongStrings): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return t('sec', { n: s });
  const totalMin = Math.round(s / 60);
  if (totalMin < 60) return t('min', { n: totalMin });
  return t('hMin', { h: Math.floor(totalMin / 60), m: totalMin % 60 });
}

export function relativeDay(ts: number, t: SongStrings, now = Date.now()): string {
  if (!ts) return t('never');
  const startOfDay = (d: number) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  };
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (days <= 0) return t('today');
  if (days === 1) return t('yesterday');
  return t('daysAgo', { n: days });
}

/** Distinct, harmonious colour per section, derived from the song's cover hue. */
export function sectionColor(index: number, hue: number): string {
  return `hsl(${Math.round((hue + 30 + index * 57) % 360)} 62% 52%)`;
}

/** "Deel 2" style label; keeps a meaningful custom name ("Refrein") as subtitle. */
export function sectionLabel(song: Song, sectionId: string | null | undefined, t: SongStrings): { title: string; sub: string | null; index: number } {
  if (!sectionId || sectionId === 'all') return { title: t('whole'), sub: null, index: -1 };
  const index = song.sections.findIndex((s) => s.id === sectionId);
  if (index < 0) return { title: t('whole'), sub: null, index: -1 };
  const name = song.sections[index].name?.trim() ?? '';
  const generic = !name || /^(deel|part|section|sectie|phrase|frase)?\s*\d+$/i.test(name);
  return { title: t('part', { n: index + 1 }), sub: generic ? null : name, index };
}

// ------------------------------------------------------------------ copy of a built-in song

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** Editable copy of a (built-in) song: new id, own title, not a built-in any more. */
export function makeEditableCopy(song: Song, suffix: string): Song {
  const now = Date.now();
  return {
    ...song,
    id: newId(),
    title: `${song.title} ${suffix}`,
    source: song.source === 'builtin' ? 'abc' : song.source,
    notes: song.notes.map((n) => ({ ...n })),
    tempos: song.tempos.map((x) => ({ ...x })),
    timeSigs: song.timeSigs.map((x) => ({ ...x })),
    keySigs: song.keySigs.map((x) => ({ ...x })),
    sections: song.sections.map((x) => ({ ...x })),
    tags: song.tags.filter((tag) => tag !== 'builtin'),
    favorite: false,
    deleted: false,
    createdAt: now,
    updatedAt: now,
  };
}
