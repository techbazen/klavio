import { describe, expect, it } from 'vitest';
import type { SongProgress, StepResult } from '../core/types';
import { buildLearningPath, effectiveStars, makeStepKey, nextRecommendedStep, songMastery, stepCovers } from './path';
import { makeSong } from './testUtils';

function progress(best: Record<string, number>): SongProgress {
  const b: Record<string, StepResult> = {};
  for (const [k, stars] of Object.entries(best)) b[k] = { stars: stars as StepResult['stars'], accuracy: 0.9, score: 1, at: 1 };
  return { songId: 'test-song', best: b, lastPlayedAt: 0, totalPracticeSec: 0, playCount: 0, updatedAt: 0 };
}

/** Section 1 (beats 0-8) has both hands, section 2 (8-16) only the right hand, section 3 (16-20) is empty. */
const twoHandSong = () =>
  makeSong(
    [
      [72, 0, 1, 'R'],
      [48, 0, 1, 'L'],
      [74, 4, 1, 'R'],
      [50, 6, 1, 'L'],
      [76, 8, 1, 'R'],
      [77, 12, 1, 'R'],
    ],
    {
      lengthBeats: 20,
      sections: [
        { id: 'a', name: 'Couplet', startBeat: 0, endBeat: 8 },
        { id: 'b', name: 'Refrein', startBeat: 8, endBeat: 16 },
        { id: 'c', name: 'Outro', startBeat: 16, endBeat: 20 },
      ],
    },
  );

describe('buildLearningPath', () => {
  it('builds the guided steps per section and then for the whole song', () => {
    const path = buildLearningPath(twoHandSong());
    expect(path.map((s) => s.key)).toEqual([
      'a:R:learn',
      'a:L:learn',
      'a:both:learn',
      'a:both:play',
      'b:R:learn',
      'b:both:learn',
      'b:both:play',
      'all:both:learn',
      'all:both:play',
    ]);
    expect(path.map((s) => s.speed)).toEqual([0.6, 0.6, 0.75, 1, 0.6, 0.75, 1, 1, 1]);
    expect(path[0]).toEqual({
      key: 'a:R:learn',
      sectionId: 'a',
      title: 'Deel 1 · Rechterhand · Leren',
      titleEn: 'Part 1 · Right hand · Learn',
      hands: 'R',
      mode: 'learn',
      speed: 0.6,
      range: { startBeat: 0, endBeat: 8 },
    });
    expect(path[1].title).toBe('Deel 1 · Linkerhand · Leren');
    expect(path[3].title).toBe('Deel 1 · Beide handen · Meespelen');
    expect(path[4].title).toBe('Deel 2 · Rechterhand · Leren');
    expect(path[4].range).toEqual({ startBeat: 8, endBeat: 16 });
    expect(path.at(-1)).toMatchObject({
      key: 'all:both:play',
      sectionId: null,
      title: 'Heel nummer · Beide handen · Meespelen',
      titleEn: 'Whole song · Both hands · Play along',
      range: { startBeat: 0, endBeat: 20 },
    });
    // keys are unique and follow the documented format
    expect(new Set(path.map((s) => s.key)).size).toBe(path.length);
    for (const s of path) expect(s.key).toBe(makeStepKey(s.sectionId, s.hands, s.mode));
  });

  it('returns an empty path for a song without notes', () => {
    expect(buildLearningPath(makeSong([], { lengthBeats: 8 }))).toEqual([]);
  });

  it('starts with one hand at a time when the song has no usable sections', () => {
    const song = makeSong([[72, 0, 1, 'R'], [48, 0, 1, 'L']], { sections: [] });
    expect(buildLearningPath(song).map((s) => [s.key, s.speed])).toEqual([
      ['all:R:learn', 0.6],
      ['all:L:learn', 0.6],
      ['all:both:learn', 1],
      ['all:both:play', 1],
    ]);
  });

  it('drops a section step that would duplicate a whole-song step', () => {
    const song = makeSong([[72, 0, 1, 'R'], [74, 1, 1, 'R']], { lengthBeats: 4 }); // one section 0-4
    expect(buildLearningPath(song).map((s) => s.key)).toEqual(['s1:R:learn', 's1:both:learn', 'all:both:learn', 'all:both:play']);
  });

  it('ignores invalid and duplicate sections', () => {
    const song = makeSong([[72, 0, 1, 'R'], [74, 5, 1, 'R']], {
      lengthBeats: 8,
      sections: [
        { id: 'x', name: '', startBeat: 0, endBeat: 4 },
        { id: 'x', name: '', startBeat: 4, endBeat: 8 },
        { id: 'y', name: '', startBeat: NaN, endBeat: 8 },
      ],
    });
    const keys = buildLearningPath(song).map((s) => s.key);
    expect(keys.filter((k) => k.startsWith('x:'))).toHaveLength(3);
    expect(keys.some((k) => k.startsWith('y:'))).toBe(false);
  });
});

describe('next step and mastery', () => {
  const path = buildLearningPath(twoHandSong());

  it('recommends the first step without progress', () => {
    expect(nextRecommendedStep(path, undefined)?.key).toBe('a:R:learn');
    expect(nextRecommendedStep([], undefined)).toBeUndefined();
    expect(songMastery(path, undefined)).toBe(0);
    expect(songMastery([], undefined)).toBe(0);
  });

  it('moves on once a step has at least one star', () => {
    expect(nextRecommendedStep(path, progress({ 'a:R:learn': 0 }))?.key).toBe('a:R:learn');
    expect(nextRecommendedStep(path, progress({ 'a:R:learn': 1 }))?.key).toBe('a:L:learn');
    expect(nextRecommendedStep(path, progress({ 'a:R:learn': 3, 'a:L:learn': 2 }))?.key).toBe('a:both:learn');
  });

  it('credits steps that are covered by a harder step already passed', () => {
    // playing section a with both hands at full speed proves the slower one-hand steps of a
    const p = progress({ 'a:both:play': 2 });
    expect(nextRecommendedStep(path, p)?.key).toBe('b:R:learn');
    expect(effectiveStars(path, path[0], p)).toBe(2);
    // the whole song played at full tempo covers everything: mastered
    const all = progress({ 'all:both:play': 3 });
    expect(nextRecommendedStep(path, all)).toBeUndefined();
    expect(songMastery(path, all)).toBe(1);
  });

  it('weighs play and whole-song steps more in the mastery', () => {
    const learnOnly = songMastery(path, progress({ 'a:R:learn': 3 }));
    const playSection = songMastery(path, progress({ 'b:both:play': 3 }));
    expect(learnOnly).toBeGreaterThan(0);
    expect(playSection).toBeGreaterThan(learnOnly);
    expect(songMastery(path, progress({ 'all:both:learn': 3 }))).toBeLessThan(1);
    const m = songMastery(path, progress({ 'a:R:learn': 9 as never, bogus: 3 }));
    expect(m).toBeGreaterThan(0);
    expect(m).toBeLessThanOrEqual(1);
  });

  it('stepCovers compares range, hands, mode and speed', () => {
    const [aR, aL, aBothLearn, aBothPlay] = path;
    const allPlay = path.at(-1)!;
    expect(stepCovers(aBothPlay, aR)).toBe(true);
    expect(stepCovers(aBothLearn, aL)).toBe(true);
    expect(stepCovers(aR, aBothLearn)).toBe(false); // fewer hands
    expect(stepCovers(aBothLearn, aBothPlay)).toBe(false); // easier mode
    expect(stepCovers(allPlay, aBothPlay)).toBe(true);
    expect(stepCovers(aBothPlay, allPlay)).toBe(false); // smaller range
  });
});
