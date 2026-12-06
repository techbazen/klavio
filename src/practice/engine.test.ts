import { describe, expect, it } from 'vitest';
import { DEFAULT_PRACTICE_OPTIONS, NS_AUTO, NS_HIT, NS_HIT_WAIT, NS_MISSED, NS_PENDING } from '../core/contracts';
import { LOOKAHEAD_SEC, PracticeEngine } from './engine';
import { FakeClock, makeSong, record, rig, type NoteSpec } from './testUtils';

/** A simple melody: one note per beat. */
function scale(n: number, from = 60, hand: 'L' | 'R' = 'R'): NoteSpec[] {
  return Array.from({ length: n }, (_, i) => [from + i, i, 0.5, hand] as NoteSpec);
}

describe('learn mode (wait mode)', () => {
  it('waits at each step and resumes smoothly after the right key', () => {
    const r = rig(makeSong([[60, 0], [62, 1], [64, 2]]), { mode: 'learn' });
    r.engine.start();
    expect(r.engine.status).toBe('waiting');
    expect(r.engine.beat).toBeCloseTo(0, 9);
    expect([...r.engine.frame().expected]).toEqual([60]);

    r.run(1);
    expect(r.engine.status).toBe('waiting');
    expect(r.engine.beat).toBeCloseTo(0, 9);

    r.press(60); // waited 1 s (> goodMs): hit, but "after waiting"
    expect(r.engine.status).toBe('playing');
    expect(r.rec.judgements).toMatchObject([{ noteId: 0, midi: 60, judgement: 'good', hand: 'R' }]);
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(1000, 3);
    expect(r.engine.frame().noteStatus[0]).toBe(NS_HIT_WAIT);
    expect([...r.engine.frame().expected]).toEqual([62]); // hint for the next step while moving

    r.run(0.25);
    expect(r.engine.beat).toBeCloseTo(0.5, 6); // continues from the step, not from "real" time
    r.run(0.3);
    expect(r.engine.status).toBe('waiting');
    expect(r.engine.beat).toBeCloseTo(1, 9);
    r.press(62); // 50 ms after arrival: immediate hit
    expect(r.rec.judgements[1]).toMatchObject({ noteId: 1, judgement: 'perfect' });
    expect(r.rec.judgements[1].offsetMs).toBeCloseTo(50, 3);
    expect(r.engine.frame().noteStatus[1]).toBe(NS_HIT);

    r.run(0.55);
    r.press(64);
    r.run(1);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished).toHaveLength(1);
    const s = r.rec.finished[0];
    expect(s).toMatchObject({ notesTotal: 3, notesHit: 3, perfect: 2, good: 1, missed: 0, wrong: 0, maxCombo: 3, stars: 3 });
    expect(s.accuracy).toBe(1);
    // 60 (waited, combo 0) + 100*1.0125 + 100*1.025
    expect(s.score).toBe(Math.round(60 + 101.25 + 102.5));
    expect(s.offsets).toEqual([]); // timing histogram is a play-mode thing
    expect(r.rec.statuses).toEqual(['playing', 'waiting', 'playing', 'waiting', 'playing', 'waiting', 'playing', 'finished']);
  });

  it('needs every key of a chord, in any order', () => {
    const r = rig(makeSong([[60, 0], [64, 0], [67, 0.04], [72, 1]]), { mode: 'learn' });
    r.engine.start();
    expect(new Set(r.engine.frame().expected)).toEqual(new Set([60, 64, 67]));
    r.press(67);
    r.press(60);
    expect(r.engine.status).toBe('waiting');
    expect(r.rec.judgements).toHaveLength(0);
    expect(r.engine.frame().userKeys.get(67)).toBe(true);
    r.press(60); // repeated key of the same chord: neither credit nor penalty
    expect(r.rec.judgements).toHaveLength(0);
    r.press(64);
    expect(r.engine.status).toBe('playing');
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'perfect', 'perfect']);
    expect(Array.from(r.engine.frame().noteStatus.slice(0, 3))).toEqual([NS_HIT, NS_HIT, NS_HIT]);
    expect(r.engine.frame().noteStatus[3]).toBe(NS_PENDING);
  });

  it('counts a key pressed slightly before the step arrives, ignores far-too-early keys', () => {
    const r = rig(makeSong([[60, 0], [62, 1], [64, 2]]), { mode: 'learn' });
    r.engine.start();
    r.press(60);
    r.run(0.4); // beat 0.8: step at beat 1 arrives in 100 ms (< goodMs 180)
    r.press(62);
    expect(r.rec.judgements[1]).toMatchObject({ midi: 62, judgement: 'perfect' });
    expect(r.rec.judgements[1].offsetMs).toBeCloseTo(-100, 3);
    expect(r.engine.status).toBe('playing');
    r.run(0.2);
    expect(r.engine.beat).toBeCloseTo(1.2, 6); // never stopped at beat 1
    expect(r.rec.statuses).toEqual(['playing', 'waiting', 'playing']);

    r.press(64); // 400 ms early: shown as a hint, no credit, no penalty
    expect(r.rec.judgements).toHaveLength(2);
    expect(r.engine.frame().userKeys.get(64)).toBeNull();
    r.run(0.5);
    expect(r.engine.status).toBe('waiting');
    expect(r.engine.beat).toBeCloseTo(2, 9);
    expect(r.engine.summary().wrong).toBe(0);
  });

  it('counts wrong keys against accuracy without blocking the step', () => {
    const r = rig(makeSong([[60, 0], [62, 1]]), { mode: 'learn' });
    r.engine.start();
    r.press(61);
    r.press(63);
    expect(r.rec.judgements).toMatchObject([
      { noteId: null, midi: 61, judgement: 'wrong', hand: null },
      { noteId: null, midi: 63, judgement: 'wrong' },
    ]);
    expect(r.engine.frame().userKeys.get(61)).toBe(false);
    expect(r.engine.status).toBe('waiting');
    r.press(60);
    expect(r.engine.status).toBe('playing');
    r.press(60); // re-trigger of the chord just played: not a wrong note
    expect(r.engine.summary().wrong).toBe(2);
    r.run(0.6);
    r.press(62);
    r.run(2);
    const s = r.rec.finished[0];
    expect(s.wrong).toBe(2);
    expect(s.notesHit).toBe(2);
    expect(s.accuracy).toBeCloseTo(2 / 3, 9);
    expect(s.stars).toBe(1);
  });

  it('auto-plays the other hand in sync with the wait points', () => {
    const song = makeSong([
      [72, 0, 1, 'R'],
      [74, 2, 1, 'R'],
      [48, 0, 1, 'L'],
      [50, 1, 1, 'L'],
      [52, 2, 1, 'L'],
    ]);
    const r = rig(song, { mode: 'learn', hands: 'R', autoplayOtherHand: true });
    const emittedAt: number[] = [];
    r.engine.on('autoNote', () => emittedAt.push(r.clock.t));
    const idOf = (midi: number) => song.notes.findIndex((n) => n.midi === midi);
    expect(r.engine.frame().noteStatus[idOf(48)]).toBe(NS_AUTO);
    expect(r.engine.frame().noteStatus[idOf(72)]).toBe(NS_PENDING);

    r.engine.start();
    expect(r.engine.status).toBe('waiting');
    r.run(1);
    expect(r.rec.autos).toHaveLength(0); // the left hand waits with us

    const tPress = r.clock.t;
    r.press(72);
    expect(r.rec.autos).toHaveLength(1);
    expect(r.rec.autos[0]).toMatchObject({ midi: 48, hand: 'L' });
    expect(r.rec.autos[0].atSec).toBeCloseTo(tPress, 9);
    expect(r.rec.autos[0].durationSec).toBeCloseTo(0.5, 9);

    r.run(0.45);
    expect(r.rec.autos).toHaveLength(2);
    expect(r.rec.autos[1].midi).toBe(50);
    expect(r.rec.autos[1].atSec).toBeCloseTo(tPress + 0.5, 9);
    expect(r.rec.autos[1].atSec - emittedAt[1]).toBeLessThanOrEqual(LOOKAHEAD_SEC + 1e-9);
    expect(r.engine.frame().autoKeys.get(48)).toBe('L');

    r.run(0.6); // reaches beat 2 and waits there
    expect(r.engine.status).toBe('waiting');
    r.run(2);
    expect(r.rec.autos).toHaveLength(2); // never plays past the wait point

    const tPress2 = r.clock.t;
    r.press(74);
    expect(r.rec.autos).toHaveLength(3);
    expect(r.rec.autos[2].midi).toBe(52);
    expect(r.rec.autos[2].atSec).toBeCloseTo(tPress2, 9);
    r.run(3);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48, 50, 52]); // each exactly once
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished[0].notesTotal).toBe(2);
  });

  it('does not penalise playing along with the auto-played hand, or keys after the last step', () => {
    const song = makeSong([[72, 0, 1, 'R'], [48, 0, 1, 'L'], [74, 1, 1, 'R'], [50, 3, 1, 'L']]);
    const r = rig(song, { mode: 'learn', hands: 'R' });
    r.engine.start();
    r.press(48); // the left-hand note at this very step
    expect(r.engine.summary().wrong).toBe(0);
    r.press(50); // a left-hand note far away: that is a wrong key
    expect(r.engine.summary().wrong).toBe(1);
    r.press(72);
    r.run(0.6);
    r.press(74); // last right-hand step done
    r.press(60); // nothing is expected any more
    expect(r.engine.summary().wrong).toBe(1);
  });

  it('does not auto-play the other hand when autoplayOtherHand is off', () => {
    const song = makeSong([[72, 0, 1, 'R'], [48, 0.5, 1, 'L'], [74, 1, 1, 'R']]);
    const r = rig(song, { mode: 'learn', hands: 'R', autoplayOtherHand: false });
    r.engine.start();
    r.press(72);
    r.run(0.6);
    r.press(74);
    r.run(2);
    expect(r.rec.autos).toHaveLength(0);
    expect(r.engine.status).toBe('finished');
  });

  it('keeps an early-completed step in time with the auto-played hand', () => {
    const song = makeSong([[72, 0, 1, 'R'], [74, 1, 1, 'R'], [50, 1, 1, 'L']]);
    const r = rig(song, { mode: 'learn', hands: 'R' });
    r.engine.start();
    const t0 = r.clock.t;
    r.press(72);
    r.run(0.42);
    r.press(74); // 80 ms early: no wait, the left hand note keeps its exact time
    r.run(0.2);
    expect(r.rec.autos).toHaveLength(1);
    expect(r.rec.autos[0].atSec).toBeCloseTo(t0 + 0.5, 9);
    expect(r.rec.statuses).toEqual(['playing', 'waiting', 'playing']);
  });
});

describe('play mode', () => {
  it('judges perfect, good (early/late), miss and wrong, with combo', () => {
    const r = rig(makeSong([[60, 0], [62, 1], [64, 2], [65, 3]]), { mode: 'play' });
    r.engine.start();
    expect(r.engine.status).toBe('playing');
    r.run(0.05);
    r.press(60); // +50 ms
    r.run(0.33); // t = 0.38
    r.press(62); // -120 ms -> good (early)
    expect(r.engine.frame().combo).toBe(2);
    r.run(0.82); // t = 1.20: note at 1.0 still inside its window (+ grace)
    expect(r.rec.judgements).toHaveLength(2);
    r.run(0.05); // t = 1.25
    expect(r.rec.judgements[2]).toMatchObject({ midi: 64, noteId: 2, judgement: 'miss' });
    expect(r.engine.frame().noteStatus[2]).toBe(NS_MISSED);
    expect(r.engine.frame().combo).toBe(0);
    r.press(70);
    expect(r.rec.judgements[3]).toMatchObject({ midi: 70, noteId: null, judgement: 'wrong' });
    r.run(0.42); // t = 1.67
    r.press(65); // +170 ms -> good (late)
    r.run(2);

    const j = r.rec.judgements;
    expect(j.map((e) => e.judgement)).toEqual(['perfect', 'good', 'miss', 'wrong', 'good']);
    expect(j[0].offsetMs).toBeCloseTo(50, 3);
    expect(j[1].offsetMs).toBeCloseTo(-120, 3);
    expect(j[4].offsetMs).toBeCloseTo(170, 3);
    const s = r.rec.finished[0];
    expect(s).toMatchObject({ notesTotal: 4, notesHit: 3, perfect: 1, good: 2, missed: 1, wrong: 1, maxCombo: 2 });
    expect(s.accuracy).toBeCloseTo((1 + 0.75 * 2) / (4 + 0.25), 9);
    expect(s.stars).toBe(0);
    expect(s.offsets).toEqual([50, -120, 170]);
    expect(s.score).toBe(Math.round(100 + 60 * 1.0125 + 60));
  });

  it('matches the nearest pending note of the same pitch', () => {
    const r = rig(makeSong([[60, 0], [60, 0.25], [62, 1]]), { mode: 'play' });
    r.engine.start();
    r.run(0.1); // between both C's (0 and 0.125 s): nearest is the second
    r.press(60);
    expect(r.rec.judgements[0]).toMatchObject({ noteId: 1, judgement: 'perfect' });
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(-25, 3);
    r.press(60); // now the first one, 100 ms late (> perfectMs 90)
    expect(r.rec.judgements[1]).toMatchObject({ noteId: 0, judgement: 'good' });
    expect(r.rec.judgements[1].offsetMs).toBeCloseTo(100, 3);
  });

  it('scales the timing windows with the practice speed (windows are real time)', () => {
    const r = rig(makeSong([[60, 1], [62, 2], [64, 3]]), { mode: 'play', speed: 0.5 });
    r.engine.start();
    // at half speed beat 1 is 1 s of real time away
    r.run(1.15);
    r.press(60);
    expect(r.rec.judgements[0]).toMatchObject({ judgement: 'good' });
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(150, 3);
    r.run(1.05); // t = 2.2: 200 ms after the note at 2.0 (only 100 ms in song time)
    r.press(62);
    expect(r.rec.judgements[1]).toMatchObject({ midi: 62, judgement: 'wrong' });
    r.run(0.88); // t = 3.08
    r.press(64);
    expect(r.rec.judgements.at(-1)).toMatchObject({ midi: 64, judgement: 'perfect' });
    expect(r.rec.judgements.at(-1)!.offsetMs).toBeCloseTo(80, 3);
  });

  it('compensates input latency for judging and for miss detection', () => {
    const r = rig(makeSong([[60, 1], [62, 2]]), { mode: 'play', latencyMs: 100 });
    r.engine.start();
    r.run(0.6); // the note at 0.5 s is heard/played; the event arrives 100 ms later
    r.press(60);
    expect(r.rec.judgements[0]).toMatchObject({ judgement: 'perfect' });
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(0, 3);
    // note at 1.0 s: not missed before 1.0 + 0.18 + grace + latency
    r.run(0.66); // t = 1.26
    expect(r.rec.judgements).toHaveLength(1);
    r.run(0.06); // t = 1.32
    expect(r.rec.judgements[1]).toMatchObject({ midi: 62, judgement: 'miss' });
  });

  it('only judges the selected hand; the other hand is auto-played', () => {
    const song = makeSong([[72, 0, 0.5, 'R'], [48, 0, 0.5, 'L'], [74, 1, 0.5, 'R'], [50, 1, 0.5, 'L']]);
    const r = rig(song, { mode: 'play', hands: 'R' });
    r.engine.start();
    r.press(72);
    r.run(0.5);
    r.press(74);
    r.run(2);
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'perfect']);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48, 50]);
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 2, notesHit: 2, stars: 3 });
  });

  it('ignores keys of the other hand played in time, but not random keys', () => {
    const song = makeSong([[72, 0, 0.5, 'R'], [48, 1, 0.5, 'L'], [74, 2, 0.5, 'R']]);
    const r = rig(song, { mode: 'play', hands: 'R' });
    r.engine.start();
    r.press(72);
    r.run(0.52);
    r.press(48); // left-hand note, 20 ms late: playing along, not wrong
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect']);
    r.press(49);
    expect(r.rec.judgements.at(-1)).toMatchObject({ midi: 49, judgement: 'wrong' });
  });

  it('does not judge keys pressed during the count-in unless they hit the first note', () => {
    const r = rig(makeSong([[60, 0], [62, 1]]), { mode: 'play', countInBars: 1 });
    r.engine.start();
    expect(r.engine.status).toBe('countin');
    r.run(1);
    r.press(65); // noodling during the count-in
    expect(r.rec.judgements).toHaveLength(0);
    r.run(0.9); // 100 ms before the first note
    r.press(60);
    expect(r.rec.judgements[0]).toMatchObject({ midi: 60, judgement: 'good' });
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(-100, 3);
  });
});

describe('listen mode', () => {
  it('auto-plays every note exactly once with exact times and no count-in', () => {
    const song = makeSong([[60, 0, 1], [64, 0, 1], [62, 1, 0.5], [65, 2.5, 1]]);
    const r = rig(song, { mode: 'listen', countInBars: 2 });
    const emittedAt: number[] = [];
    r.engine.on('autoNote', () => emittedAt.push(r.clock.t));
    const t0 = r.clock.t;
    r.engine.start();
    expect(r.engine.status).toBe('playing');
    r.run(3);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([60, 64, 62, 65]);
    const at = r.rec.autos.map((a) => a.atSec - t0);
    [0, 0, 0.5, 1.25].forEach((v, i) => expect(at[i]).toBeCloseTo(v, 9));
    [0.5, 0.5, 0.25, 0.5].forEach((v, i) => expect(r.rec.autos[i].durationSec).toBeCloseTo(v, 9));
    r.rec.autos.forEach((a, i) => {
      expect(a.atSec - emittedAt[i]).toBeLessThanOrEqual(LOOKAHEAD_SEC + 1e-9);
      expect(a.atSec - emittedAt[i]).toBeGreaterThan(-1 / 60);
      expect(a.hand).toBe('R');
    });
    expect(Array.from(r.engine.frame().noteStatus)).toEqual([NS_AUTO, NS_AUTO, NS_AUTO, NS_AUTO]);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 0, accuracy: 0, stars: 0 });
    expect(r.rec.judgements).toHaveLength(0);
  });

  it('scales times and durations with the speed', () => {
    const r = rig(makeSong([[60, 0, 1], [62, 1, 1]]), { mode: 'listen', speed: 0.5 });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(3);
    expect(r.rec.autos[1].atSec - t0).toBeCloseTo(1, 9);
    expect(r.rec.autos[1].durationSec).toBeCloseTo(1, 9);
  });

  it('ignores user input', () => {
    const r = rig(makeSong([[60, 0], [62, 1]]), { mode: 'listen' });
    r.engine.start();
    r.press(60);
    expect(r.rec.judgements).toHaveLength(0);
    expect(r.engine.frame().userKeys.get(60)).toBeNull();
    expect(r.engine.frame().expected.size).toBe(0);
  });
});

describe('count-in and metronome', () => {
  it('counts in with negative beats and accented clicks', () => {
    const r = rig(makeSong(scale(4)), { mode: 'play', countInBars: 1 });
    const t0 = r.clock.t;
    r.engine.start();
    expect(r.engine.status).toBe('countin');
    expect(r.engine.beat).toBeCloseTo(-4, 9);
    expect(r.rec.clicks).toHaveLength(1);
    r.run(1);
    expect(r.engine.beat).toBeCloseTo(-2, 6);
    r.run(1);
    expect(r.engine.status).toBe('playing');
    expect(r.engine.beat).toBeCloseTo(0, 6);
    expect(r.rec.clicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    r.rec.clicks.forEach((c, i) => expect(c.atSec - t0).toBeCloseTo(i * 0.5, 9));
    expect(r.rec.statuses).toEqual(['countin', 'playing']);
  });

  it('counts in two bars of 3/4 and keeps the count-in at the practice speed', () => {
    const song = makeSong(scale(6), { timeSigs: [{ beat: 0, num: 3, den: 4 }] });
    const r = rig(song, { mode: 'play', countInBars: 2, speed: 0.5 });
    const t0 = r.clock.t;
    r.engine.start();
    expect(r.engine.beat).toBeCloseTo(-6, 9);
    r.run(6);
    expect(r.rec.clicks.slice(0, 6).map((c) => c.accent)).toEqual([true, false, false, true, false, false]);
    r.rec.clicks.slice(0, 6).forEach((c, i) => expect(c.atSec - t0).toBeCloseTo(i * 1.0, 9));
    expect(r.engine.beat).toBeCloseTo(0, 6);
  });

  it('counts in from a seek position (not necessarily negative)', () => {
    const r = rig(makeSong(scale(12)), { mode: 'play', countInBars: 1 });
    r.engine.seek(8);
    expect(r.engine.beat).toBeCloseTo(8, 9);
    r.engine.start();
    expect(r.engine.beat).toBeCloseTo(4, 9);
    r.run(2);
    expect(r.engine.beat).toBeCloseTo(8, 6);
    expect(r.rec.judgements).toHaveLength(0); // notes before the start are not judged
  });

  it('clicks on every beat with accents on bar starts when the metronome is on', () => {
    const r = rig(makeSong(scale(8)), { mode: 'listen', metronome: true });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(3.9);
    expect(r.rec.clicks.map((c) => c.accent)).toEqual([true, false, false, false, true, false, false, false]);
    r.rec.clicks.forEach((c, i) => expect(c.atSec - t0).toBeCloseTo(i * 0.5, 9));
  });

  it('clicks dotted quarters in 6/8 and can be switched live', () => {
    const song = makeSong(scale(12), { timeSigs: [{ beat: 0, num: 6, den: 8 }] });
    const r = rig(song, { mode: 'listen', metronome: true });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(2.85); // beats 0 .. 5.7 (+ lookahead stays before beat 6)
    expect(r.rec.clicks.map((c) => Math.round((c.atSec - t0) * 4) / 2)).toEqual([0, 1.5, 3, 4.5]);
    expect(r.rec.clicks.map((c) => c.accent)).toEqual([true, false, true, false]);
    r.engine.setOptions({ metronome: false });
    r.run(2);
    expect(r.rec.clicks).toHaveLength(4);
    r.engine.setOptions({ metronome: true });
    r.run(1);
    expect(r.rec.clicks.length).toBeGreaterThan(4);
    // no burst of stale clicks after re-enabling: every new click is in the future-ish
    for (const c of r.rec.clicks.slice(4)) expect(c.atSec - t0).toBeGreaterThan(4.85);
  });

  it('holds metronome clicks in learn mode while waiting', () => {
    const r = rig(makeSong([[60, 0], [62, 2]]), { mode: 'learn', metronome: true });
    r.engine.start();
    r.press(60);
    r.run(3); // reaches beat 2 after 1 s and waits for 2 s
    expect(r.engine.status).toBe('waiting');
    // clicks at beats 0 and 1 only; the click at beat 2 sounds together with the step
    expect(r.rec.clicks).toHaveLength(2);
    r.press(62);
    expect(r.rec.clicks).toHaveLength(3);
    expect(r.rec.clicks[2].atSec).toBeCloseTo(r.clock.t, 9);
  });
});

describe('loops', () => {
  it('emits loop with the pass summary, resets the range and counts in one bar', () => {
    const song = makeSong(scale(6));
    const r = rig(song, { mode: 'play', loop: { startBeat: 0, endBeat: 4 }, countInBars: 1 });
    r.engine.start();
    r.run(2); // count-in
    expect(r.engine.beat).toBeCloseTo(0, 6);
    r.press(60);
    r.run(0.5);
    r.press(61);
    r.press(70); // wrong
    r.run(1.2); // misses 62 and 63 (at 1.0 and 1.5 s)
    expect(r.rec.loops).toHaveLength(0);
    r.run(0.35); // beat 4.1 -> wrapped 50 ms ago
    expect(r.rec.loops).toHaveLength(1);
    expect(r.rec.loops[0]).toMatchObject({ notesTotal: 4, notesHit: 2, missed: 2, wrong: 1, perfect: 2 });
    expect(r.engine.status).toBe('countin');
    expect(r.engine.beat).toBeLessThan(0);
    expect(r.engine.beat).toBeCloseTo(-4 + 0.1, 6);
    const st = r.engine.frame().noteStatus;
    expect(Array.from(st.slice(0, 4))).toEqual([NS_PENDING, NS_PENDING, NS_PENDING, NS_PENDING]);
    expect(r.engine.summary()).toMatchObject({ notesHit: 0, wrong: 0, maxCombo: 0, notesTotal: 4 });
    expect(r.engine.frame().combo).toBe(0);
    // notes beyond the loop are never judged
    expect(r.rec.judgements.some((j) => j.noteId === 4 || j.noteId === 5)).toBe(false);

    const clicksBefore = r.rec.clicks.length;
    r.run(2);
    const loopClicks = r.rec.clicks.slice(clicksBefore - 1);
    expect(loopClicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    expect(r.engine.status).toBe('playing');
    expect(r.engine.beat).toBeCloseTo(0.1, 6);
    r.press(60, -0.05); // the pass can be played again
    expect(r.rec.judgements.at(-1)).toMatchObject({ noteId: 0, judgement: 'perfect' });
  });

  it('loops seamlessly without count-in and re-plays auto notes each pass', () => {
    const song = makeSong([[60, 0, 0.5, 'R'], [48, 1, 0.5, 'L'], [62, 2, 0.5, 'R']]);
    const r = rig(song, { mode: 'play', hands: 'R', loop: { startBeat: 0, endBeat: 2 }, countInBars: 0 });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(2.2); // two full passes (1 s each) and a bit of the third
    expect(r.rec.loops).toHaveLength(2);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48, 48]);
    r.run(0.3);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48, 48, 48]);
    r.rec.autos.forEach((a, i) => expect(a.atSec - t0).toBeCloseTo(0.5 + i, 9));
    expect(r.engine.beat).toBeCloseTo(1, 6);
  });

  it('finishes after loopPasses passes (practise a section once)', () => {
    const r = rig(makeSong(scale(4)), { mode: 'learn', loop: { startBeat: 0, endBeat: 2 }, loopPasses: 1 });
    r.engine.start();
    r.press(60);
    r.run(0.55);
    r.press(61);
    r.run(1);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.loops).toHaveLength(0);
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 2, notesHit: 2, stars: 3 });
  });

  it('restricts the summary to the loop range', () => {
    const r = rig(makeSong(scale(8)), { mode: 'play', loop: { startBeat: 4, endBeat: 8 } });
    expect(r.engine.beat).toBeCloseTo(4, 9);
    r.engine.start();
    r.press(64);
    expect(r.engine.summary()).toMatchObject({ notesTotal: 4, notesHit: 1 });
  });

  it('jumps into a newly set loop and clamps seeks to it', () => {
    const r = rig(makeSong(scale(16)), { mode: 'play' });
    r.engine.start();
    r.run(1); // beat 2
    r.engine.setOptions({ loop: { startBeat: 8, endBeat: 12 } });
    expect(r.engine.beat).toBeCloseTo(8, 6);
    r.engine.seek(2);
    expect(r.engine.beat).toBeCloseTo(8, 6);
    r.engine.seek(10);
    expect(r.engine.beat).toBeCloseTo(10, 6);
    expect(r.engine.frame().loop).toEqual({ startBeat: 8, endBeat: 12 });
  });
});

describe('seek', () => {
  it('restarts from the target with a count-in and makes later notes pending again', () => {
    const r = rig(makeSong(scale(8)), { mode: 'play', countInBars: 1 });
    r.engine.start();
    r.run(2);
    r.press(60);
    r.run(0.5);
    r.press(61);
    r.run(0.8); // misses note 2
    const st = r.engine.frame().noteStatus;
    expect(Array.from(st.slice(0, 3))).toEqual([NS_HIT, NS_HIT, NS_MISSED]);
    r.engine.seek(1);
    expect(r.engine.status).toBe('countin');
    expect(r.engine.beat).toBeCloseTo(-3, 9);
    expect(Array.from(r.engine.frame().noteStatus.slice(0, 3))).toEqual([NS_HIT, NS_PENDING, NS_PENDING]);
    r.run(2);
    expect(r.engine.status).toBe('playing');
    expect(r.engine.beat).toBeCloseTo(1, 6);
    r.press(61);
    expect(r.rec.judgements.at(-1)).toMatchObject({ noteId: 1, judgement: 'perfect' });
  });

  it('cancels scheduled auto notes and re-emits them from the new position', () => {
    const r = rig(makeSong(scale(8)), { mode: 'listen' });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(0.95); // the note at beat 2 (1.0 s) is already handed out
    expect(r.rec.autos.map((a) => a.midi)).toEqual([60, 61, 62]);
    r.engine.seek(5);
    expect(r.rec.cancels).toHaveLength(1);
    expect(r.rec.cancels[0]).toMatchObject({ silence: true, notes: [{ midi: 62 }] });
    expect(r.rec.cancels[0].notes[0].atSec - t0).toBeCloseTo(1, 9);
    r.run(0.6);
    expect(r.rec.autos.slice(3).map((a) => a.midi)).toEqual([65, 66]);
    r.engine.seek(2);
    r.run(0.1);
    expect(r.rec.autos.at(-1)!.midi).toBe(62); // earlier notes can be heard again after seeking back
  });

  it('while paused moves the playhead and counts in on resume', () => {
    const r = rig(makeSong(scale(8)), { mode: 'learn', countInBars: 1 });
    r.engine.start();
    r.run(2);
    r.press(60);
    r.engine.pause();
    r.engine.seek(4);
    expect(r.engine.status).toBe('paused');
    expect(r.engine.beat).toBeCloseTo(4, 9);
    r.engine.resume();
    expect(r.engine.status).toBe('countin');
    expect(r.engine.beat).toBeCloseTo(0, 9);
    r.run(2.1);
    expect(r.engine.status).toBe('waiting');
    expect([...r.engine.frame().expected]).toEqual([64]);
  });

  it('after finishing, seek returns to ready and start plays again', () => {
    const r = rig(makeSong(scale(2)), { mode: 'listen' });
    r.engine.start();
    r.run(2);
    expect(r.engine.status).toBe('finished');
    r.engine.seek(1);
    expect(r.engine.status).toBe('ready');
    expect(r.engine.beat).toBeCloseTo(1, 9);
    r.engine.start();
    r.run(0.1);
    expect(r.rec.autos.at(-1)!.midi).toBe(61);
  });
});

describe('pause / resume', () => {
  it('does not drift and re-times notes that were scheduled before the pause', () => {
    const r = rig(makeSong(scale(16)), { mode: 'listen' });
    r.engine.start();
    r.run(0.95);
    const beatAtPause = r.engine.beat;
    r.engine.pause();
    expect(r.engine.status).toBe('paused');
    expect(r.rec.cancels.at(-1)).toMatchObject({ silence: true, notes: [{ midi: 62 }] });
    r.run(5);
    expect(r.engine.beat).toBeCloseTo(beatAtPause, 9);
    const autosWhilePaused = r.rec.autos.length;
    r.engine.resume();
    const tResume = r.clock.t;
    r.run(0.05);
    expect(r.engine.beat).toBeCloseTo(2, 6);
    expect(r.rec.autos.length).toBe(autosWhilePaused + 1);
    expect(r.rec.autos.at(-1)!).toMatchObject({ midi: 62 });
    expect(r.rec.autos.at(-1)!.atSec).toBeCloseTo(tResume + 0.05, 9);
    r.run(1);
    expect(r.engine.beat).toBeCloseTo(4, 6);
    expect(r.engine.summary().durationSec).toBeCloseTo(2, 1);
  });

  it('keeps waiting after pausing in learn mode without counting the pause as waiting', () => {
    const r = rig(makeSong([[60, 0], [62, 1]]), { mode: 'learn' });
    r.engine.start();
    r.run(0.1);
    r.engine.pause();
    r.run(10);
    r.engine.resume();
    expect(r.engine.status).toBe('waiting');
    r.press(60);
    expect(r.rec.judgements[0]).toMatchObject({ judgement: 'perfect' }); // only 100 ms of real waiting
  });

  it('rolls in with a one-bar pre-roll in play mode and lands exactly on the paused beat', () => {
    const r = rig(makeSong(scale(12)), { mode: 'play', countInBars: 1 });
    r.engine.start();
    r.run(2 + 1.3);
    expect(r.engine.beat).toBeCloseTo(2.6, 6);
    r.engine.pause();
    r.run(3);
    const clicksBefore = r.rec.clicks.length;
    r.engine.resume();
    const tResume = r.clock.t;
    expect(r.engine.status).toBe('countin');
    expect(r.engine.beat).toBeCloseTo(-1.4, 6);
    r.run(2);
    // pre-roll clicks stay on the song's beat grid (beats -1, 0, 1, 2), accent on the bar line
    const pre = r.rec.clicks.slice(clicksBefore);
    expect(pre.map((c) => Math.round((c.atSec - tResume) * 100) / 100)).toEqual([0.2, 0.7, 1.2, 1.7]);
    expect(pre.map((c) => c.accent)).toEqual([false, true, false, false]);
    expect(r.engine.status).toBe('playing');
    expect(r.engine.beat).toBeCloseTo(2.6, 6);
    r.run(0.5);
    expect(r.engine.beat).toBeCloseTo(3.6, 6);
  });

  it('treats a frozen page (no ticks for seconds) as a pause', () => {
    const r = rig(makeSong(scale(16)), { mode: 'play' });
    r.engine.start();
    r.run(1);
    const missesBefore = r.rec.judgements.filter((j) => j.judgement === 'miss').length;
    r.clock.t += 5; // background tab: no animation frames
    r.engine.tick();
    expect(r.engine.beat).toBeCloseTo(2, 6);
    expect(r.rec.judgements.filter((j) => j.judgement === 'miss').length).toBe(missesBefore);
    r.run(0.5);
    expect(r.engine.beat).toBeCloseTo(3, 6);
  });
});

describe('live option changes', () => {
  it('changes speed without jumping the playhead', () => {
    const r = rig(makeSong(scale(16)), { mode: 'listen' });
    r.engine.start();
    r.run(1);
    expect(r.engine.beat).toBeCloseTo(2, 6);
    r.engine.setOptions({ speed: 0.5 });
    expect(r.engine.beat).toBeCloseTo(2, 6);
    r.run(1);
    expect(r.engine.beat).toBeCloseTo(3, 6);
    r.engine.setOptions({ speed: 1.5 });
    r.run(1);
    expect(r.engine.beat).toBeCloseTo(6, 6);
    // every note handed out exactly once despite re-timing
    const seen = new Map<number, number>();
    for (const a of r.rec.autos) seen.set(a.midi, (seen.get(a.midi) ?? 0) + 1);
    const cancelled = r.rec.cancels.flatMap((c) => c.notes.map((n) => n.midi));
    for (const [midi, count] of seen) expect(count - cancelled.filter((m) => m === midi).length).toBe(1);
  });

  it('switches hands live: the new hand is judged, the other auto-played', () => {
    const song = makeSong([...scale(8, 72, 'R'), ...scale(8, 48, 'L')]);
    const r = rig(song, { mode: 'play', hands: 'both' });
    r.engine.start();
    r.run(1.1); // beat 2.2
    r.engine.setOptions({ hands: 'R' });
    expect(r.engine.frame().hands).toBe('R');
    const leftIdx = song.notes.findIndex((n) => n.midi === 52 && n.hand === 'L'); // beat 4
    expect(r.engine.frame().noteStatus[leftIdx]).toBe(NS_AUTO);
    r.run(1);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([51, 52]); // beats 3, 4 of the left hand
    expect(r.engine.summary().notesTotal).toBe(5); // right-hand notes from beat 3 on
  });

  it('switches mode live', () => {
    const r = rig(makeSong(scale(8)), { mode: 'play' });
    r.engine.start();
    r.run(0.6);
    r.engine.setOptions({ mode: 'learn' });
    r.run(0.5);
    expect(r.engine.status).toBe('waiting');
    expect(r.engine.beat).toBeCloseTo(2, 9);
  });

  it('accepts and sanitises bad option values', () => {
    const r = rig(makeSong(scale(4)), { mode: 'play' });
    r.engine.setOptions({ speed: -2, goodMs: NaN, hands: 'X' as never, loop: { startBeat: 3, endBeat: 3 } });
    expect(r.engine.options).toMatchObject({ speed: 1, goodMs: 180, hands: 'both', loop: null });
  });
});

describe('tempo changes', () => {
  it('follows a tempo change mid-song for the playhead, auto notes and judging', () => {
    const song = makeSong(scale(8), { tempos: [{ beat: 0, bpm: 60 }, { beat: 4, bpm: 120 }] });
    const r = rig(song, { mode: 'listen' });
    const t0 = r.clock.t;
    r.engine.start();
    r.run(4.5);
    expect(r.engine.beat).toBeCloseTo(5, 6);
    const at = r.rec.autos.map((a) => a.atSec - t0);
    [0, 1, 2, 3, 4, 4.5].forEach((v, i) => expect(at[i]).toBeCloseTo(v, 9));
    expect(r.rec.autos[3].durationSec).toBeCloseTo(0.5, 9); // beat 3 at 60 bpm
    expect(r.rec.autos[5].durationSec).toBeCloseTo(0.25, 9); // beat 5 at 120 bpm

    const p = rig(song, { mode: 'play' });
    p.engine.start();
    p.run(5); // beat 6
    p.press(66);
    expect(p.rec.judgements.at(-1)).toMatchObject({ midi: 66, judgement: 'perfect' });
    expect(Math.abs(p.rec.judgements.at(-1)!.offsetMs)).toBeLessThan(1);
  });

  it('uses the tempo at the start position for the count-in', () => {
    const song = makeSong(scale(8), { tempos: [{ beat: 0, bpm: 60 }, { beat: 4, bpm: 120 }] });
    const r = rig(song, { mode: 'play', countInBars: 1 });
    r.engine.seek(4);
    r.engine.start();
    r.run(1.99);
    expect(r.engine.status).toBe('countin');
    r.run(0.02);
    expect(r.engine.status).toBe('playing');
  });
});

describe('summary and scoring', () => {
  it('scores perfect runs with a growing combo bonus and three stars', () => {
    const r = rig(makeSong(scale(10)), { mode: 'play' });
    r.engine.start();
    for (let i = 0; i < 10; i++) {
      r.press(60 + i);
      r.run(0.5);
    }
    r.run(1);
    const s = r.rec.finished[0];
    const expected = Array.from({ length: 10 }, (_, k) => 100 * (1 + (k / 40) * 0.5)).reduce((a, b) => a + b, 0);
    expect(s).toMatchObject({ notesTotal: 10, notesHit: 10, perfect: 10, accuracy: 1, stars: 3, maxCombo: 10 });
    expect(s.score).toBe(Math.round(expected));
    expect(s.offsets).toHaveLength(10);
  });

  it('maps accuracy to stars', () => {
    // 10 notes, 8 perfect, 2 missed -> 0.8 -> two stars
    const r = rig(makeSong(scale(10)), { mode: 'play' });
    r.engine.start();
    for (let i = 0; i < 10; i++) {
      if (i !== 3 && i !== 7) r.press(60 + i);
      r.run(0.5);
    }
    r.run(1);
    expect(r.rec.finished[0]).toMatchObject({ accuracy: 0.8, stars: 2, missed: 2, maxCombo: 3 });
  });

  it('summary() can be called at any time and counts unplayed notes as not hit', () => {
    const r = rig(makeSong(scale(4)), { mode: 'play' });
    expect(r.engine.summary()).toMatchObject({ notesTotal: 4, notesHit: 0, accuracy: 0, stars: 0 });
    r.engine.start();
    r.press(60);
    expect(r.engine.summary()).toMatchObject({ notesTotal: 4, notesHit: 1, perfect: 1 });
  });
});

describe('lifecycle and robustness', () => {
  it('stop resets to ready at the start; start after finish replays', () => {
    const r = rig(makeSong(scale(2)), { mode: 'play' });
    r.engine.start();
    r.press(60);
    r.engine.stop();
    expect(r.engine.status).toBe('ready');
    expect(r.engine.beat).toBe(0);
    expect(r.engine.summary()).toMatchObject({ notesHit: 0, wrong: 0 });
    expect(r.engine.frame().noteStatus[0]).toBe(NS_PENDING);
    r.engine.start();
    r.run(3);
    expect(r.engine.status).toBe('finished');
    r.engine.start();
    expect(r.engine.status).toBe('playing');
    expect(r.engine.frame().noteStatus[0]).toBe(NS_PENDING);
  });

  it('ignores input while ready or paused and tracks held keys', () => {
    const r = rig(makeSong(scale(2)), { mode: 'play' });
    r.press(60);
    expect(r.rec.judgements).toHaveLength(0);
    expect(r.engine.frame().userKeys.get(60)).toBeNull();
    r.release(60);
    expect(r.engine.frame().userKeys.has(60)).toBe(false);
    r.engine.input({ type: 'on', midi: 61, velocity: 0, timeMs: r.clock.t * 1000, source: 'midi' }); // velocity 0 = off
    expect(r.engine.frame().userKeys.has(61)).toBe(false);
  });

  it('lets listeners call back into the engine safely', () => {
    const clock = new FakeClock();
    const engine = new PracticeEngine(makeSong(scale(4)), { ...DEFAULT_PRACTICE_OPTIONS, mode: 'learn', countInBars: 0 }, clock.now);
    const rec = record(engine);
    let paused = false;
    engine.on('status', (s) => {
      if (s === 'waiting' && !paused) {
        paused = true;
        engine.pause();
      }
    });
    engine.on('judgement', () => {
      throw new Error('listener bug');
    });
    const err = console.error;
    console.error = () => undefined;
    try {
      engine.start();
      expect(engine.status).toBe('paused');
      expect(rec.statuses).toEqual(['playing', 'waiting', 'paused']);
      engine.resume();
      engine.input({ type: 'on', midi: 60, velocity: 1, timeMs: clock.t * 1000, source: 'touch' });
      expect(rec.judgements).toHaveLength(1); // a throwing listener does not break others
    } finally {
      console.error = err;
    }
  });

  it('unsubscribes listeners', () => {
    const r = rig(makeSong(scale(2)), { mode: 'play' });
    const seen: string[] = [];
    const off = r.engine.on('status', (s) => seen.push(s));
    r.engine.start();
    off();
    r.engine.pause();
    expect(seen).toEqual(['playing']);
  });

  it('handles an empty song', () => {
    const r = rig(makeSong([], { lengthBeats: 0 }), { mode: 'play', countInBars: 1 });
    r.engine.start();
    r.run(2.1);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 0, stars: 0 });
  });

  it('survives corrupt song data', () => {
    const song = makeSong(scale(3));
    song.tempos = [{ beat: 0, bpm: 0 }, { beat: NaN, bpm: 100 }];
    song.timeSigs = [{ beat: 0, num: 4, den: 0 }];
    song.notes.push({ id: 3, midi: NaN, start: 3, dur: 1, vel: 1, hand: 'R' });
    const r = rig(song, { mode: 'listen', metronome: true });
    r.engine.start();
    r.run(3);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.autos).toHaveLength(3);
  });

  it('frame() reports expected notes for the next chord in play mode', () => {
    const r = rig(makeSong([[60, 0], [64, 0], [62, 1]]), { mode: 'play' });
    expect(new Set(r.engine.frame().expected)).toEqual(new Set([60, 64]));
    r.engine.start();
    r.press(60);
    expect([...r.engine.frame().expected]).toEqual([64]);
    r.press(64);
    expect([...r.engine.frame().expected]).toEqual([62]);
  });
});
