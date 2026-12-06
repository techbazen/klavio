/**
 * Regression tests from the adversarial review of the practice engine. Each block documents a
 * bug that the first implementation had (judging, timing or state handling) and pins the fix.
 */
import { describe, expect, it } from 'vitest';
import { NS_HIT, NS_PENDING } from '../core/contracts';
import { MAX_MISS_GRACE_SEC } from './engine';
import { buildLearningPath } from './path';
import { groupIntoSteps, normalizeMidi } from './timeline';
import { makeSong, rig, type NoteSpec } from './testUtils';

function scale(n: number, from = 60, hand: 'L' | 'R' = 'R'): NoteSpec[] {
  return Array.from({ length: n }, (_, i) => [from + i, i, 0.5, hand] as NoteSpec);
}

/** Send a note-on that happened at clock time `at` but is delivered now (mic / busy thread). */
function lateInput(r: ReturnType<typeof rig>, midi: number, at: number): void {
  r.engine.input({ type: 'on', midi, velocity: 0.8, timeMs: at * 1000, source: 'mic' });
}

describe('review: pitch normalisation helper', () => {
  it('rounds and clamps pitches the same way for steps and input', () => {
    expect([60.2, 59.6, -3, 300, 61].map(normalizeMidi)).toEqual([60, 60, 0, 127, 61]);
    const notes = [60.2, 64].map((midi, id) => ({ id, midi, start: 0, dur: 1, vel: 1, hand: 'R' as const }));
    expect([...groupIntoSteps(notes, [0, 1], (b) => b)[0].midis]).toEqual([60, 64]);
  });
});

describe('review: hand changes while ready', () => {
  it('auto-plays the other hand from the start after seeking forward, switching hands and seeking back', () => {
    // Bug: repartition() marked every other-hand note before the (idle) playhead as already
    // emitted, so after seeking back those notes were silent for the whole run.
    const song = makeSong([...scale(8, 72, 'R'), ...scale(8, 48, 'L')]);
    const r = rig(song, { mode: 'play', hands: 'both' });
    r.engine.seek(4);
    r.engine.setOptions({ hands: 'R' });
    r.engine.seek(0);
    r.engine.start();
    r.run(1.2);
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48, 49, 50]);
  });
});

describe('review: non-integer pitches in song data', () => {
  it('learn mode can complete a step whose note has a non-integer pitch', () => {
    // Bug: steps compared raw pitches with rounded input keys: 60.2 could never be pressed.
    const song = makeSong([[60, 0], [62, 1]]);
    (song.notes[0] as { midi: number }).midi = 60.2;
    const r = rig(song, { mode: 'learn' });
    r.engine.start();
    expect([...r.engine.frame().expected]).toEqual([60]);
    r.press(60);
    expect(r.rec.judgements).toMatchObject([{ midi: 60, judgement: 'perfect', noteId: 0 }]);
    expect(r.engine.status).toBe('playing');
  });

  it('play and listen mode report integer pitches', () => {
    const song = makeSong([[60, 0], [62, 1]]);
    (song.notes[1] as { midi: number }).midi = 61.8;
    const p = rig(song, { mode: 'play' });
    expect([...p.engine.frame().expected]).toEqual([60]);
    p.engine.start();
    p.run(0.5);
    p.press(62);
    expect(p.rec.judgements.at(-1)).toMatchObject({ midi: 62, judgement: 'perfect' });
    const l = rig(song, { mode: 'listen' });
    l.engine.start();
    l.run(1);
    expect(l.rec.autos.map((a) => a.midi)).toEqual([60, 62]);
  });
});

describe('review: late-delivered input in play mode', () => {
  it('judges a key whose event arrives late after a stalled frame by its own timestamp', () => {
    // Bug: input() first advanced the engine to "now" (declaring the note missed), then
    // judged the key, which no longer matched anything: miss + wrong for a good press.
    const r = rig(makeSong([[60, 1], [62, 2]]), { mode: 'play' });
    r.engine.start();
    r.run(0.5 + 0.15);
    const tPress = r.clock.t; // +150 ms: good (late)
    r.clock.t += 0.09; // main thread busy: no frames, then the event is delivered
    lateInput(r, 60, tPress);
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['good']);
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(150, 3);
    expect(r.engine.summary()).toMatchObject({ notesHit: 1, missed: 0, wrong: 0 });
  });

  it('adapts the miss grace to a steady input delay (microphone) while frames keep ticking', () => {
    const r = rig(makeSong([[60, 1], [62, 2], [64, 3]]), { mode: 'play' });
    r.engine.start();
    // First note: pressed on time, detected 90 ms later (this teaches the engine the delay).
    r.run(0.5);
    let tPress = r.clock.t;
    r.run(0.09);
    lateInput(r, 60, tPress);
    expect(r.rec.judgements.at(-1)).toMatchObject({ midi: 60, judgement: 'perfect' });
    // Second note: pressed 150 ms late and detected 90 ms after that, frames in between.
    r.run(0.5 + 0.15 - 0.09);
    tPress = r.clock.t;
    r.run(0.09);
    lateInput(r, 62, tPress);
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'good']);
    expect(r.rec.judgements[1].offsetMs).toBeCloseTo(150, 3);
    // A note that is really not played is still declared missed, just a little later.
    r.run(0.5 + 0.18 + 0.12);
    expect(r.rec.judgements.at(-1)).toMatchObject({ midi: 64, judgement: 'miss' });
  });

  it('caps the grace and falls back after a one-off slow event', () => {
    const r = rig(makeSong(scale(20)), { mode: 'play' });
    const missed = () => r.rec.judgements.filter((j) => j.judgement === 'miss').map((j) => j.midi);
    r.engine.start();
    lateInput(r, 30, r.clock.t - 1.5); // ancient timestamp: grace jumps to the cap
    r.run(0.9);
    expect(missed()).toEqual([60]); // 61 (0.5 s) waits until 0.5 + 0.18 + cap = 0.93 s
    r.run(0.05);
    expect(missed()).toEqual([60, 61]);
    for (let i = 0; i < 40; i++) r.press(30); // prompt events: the estimate falls back
    r.run(0.27); // 62 (1.0 s) is missed at 1.0 + 0.18 + 0.03 again, not at 1.43 s
    expect(missed()).toEqual([60, 61, 62]);
    expect(MAX_MISS_GRACE_SEC).toBeLessThanOrEqual(0.25);
  });
});

describe('review: negative latency compensation', () => {
  it('does not declare notes missed before their window has passed', () => {
    // Bug: input times were clamped to "now" (cancelling a negative compensation) while miss
    // detection still looked ahead by it: notes were missed before they were even due.
    const r = rig(makeSong([[60, 1], [62, 2]]), { mode: 'play', latencyMs: -60 });
    r.engine.start();
    r.run(0.5 + 0.1);
    expect(r.rec.judgements).toHaveLength(0);
    r.press(60); // pressed 100 ms after the note: judged as +160 ms (60 ms compensation)
    expect(r.rec.judgements).toMatchObject([{ midi: 60, judgement: 'good' }]);
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(160, 3);
  });

  it('extreme values are consistent too', () => {
    const r = rig(makeSong([[60, 1], [62, 2]]), { mode: 'play', latencyMs: -300 });
    r.engine.start();
    r.run(0.25); // 250 ms before the note, judged as 50 ms before it
    r.press(60);
    expect(r.rec.judgements).toMatchObject([{ midi: 60, judgement: 'perfect' }]);
    expect(r.rec.judgements[0].offsetMs).toBeCloseTo(50, 3);
  });
});

describe('review: seamless loops (no count-in) in play mode', () => {
  const loopRig = (opts = {}) =>
    rig(makeSong(scale(8)), { mode: 'play', loop: { startBeat: 0, endBeat: 4 }, countInBars: 0, ...opts });

  it('credits a key pressed just before the wrap to the first note of the next pass', () => {
    // Bug: the press was judged against the end of the old pass: wrong, and the first note
    // of the new pass was then missed as well.
    const r = loopRig();
    r.engine.start();
    for (let i = 0; i < 4; i++) {
      r.press(60 + i);
      r.run(i === 3 ? 0.45 : 0.5);
    }
    r.press(60); // 50 ms early for the first note of pass 2
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'perfect', 'perfect', 'perfect']);
    r.run(0.1);
    expect(r.rec.loops).toHaveLength(1);
    expect(r.rec.loops[0]).toMatchObject({ notesHit: 4, wrong: 0 });
    expect(r.rec.judgements.at(-1)).toMatchObject({ noteId: 0, midi: 60, judgement: 'perfect' });
    expect(r.rec.judgements.at(-1)!.offsetMs).toBeCloseTo(-50, 3);
    expect(r.engine.frame().noteStatus[0]).toBe(NS_HIT);
    r.run(1.2); // notes 61 and 62 of pass 2 are not played: missed, nothing else
    expect(r.rec.judgements.filter((j) => j.judgement === 'miss' || j.judgement === 'wrong').map((j) => j.midi)).toEqual([61, 62]);
    expect(r.engine.summary()).toMatchObject({ notesHit: 1, wrong: 0 });
  });

  it('a late key for the last note after the wrap is a miss, not also a wrong note', () => {
    // The last note (beat 3.75 = 1.875 s) is still in its window when the loop wraps at 2 s.
    const song = makeSong([[60, 0], [62, 1], [64, 2], [65, 3.75, 0.25]]);
    const r = rig(song, { mode: 'play', loop: { startBeat: 0, endBeat: 4 }, countInBars: 0 });
    r.engine.start();
    r.press(60);
    r.run(0.5);
    r.press(62);
    r.run(0.5);
    r.press(64);
    r.run(1.03); // 30 ms into pass 2
    expect(r.rec.loops).toHaveLength(1);
    r.press(65); // 155 ms late: the note was settled as missed at the wrap
    expect(r.rec.loops[0]).toMatchObject({ notesHit: 3, missed: 1, wrong: 0 });
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'perfect', 'perfect', 'miss']);
    expect(r.engine.summary().wrong).toBe(0);
    // the same key long after the seam is a wrong note again
    r.run(0.3);
    r.press(65);
    expect(r.engine.summary().wrong).toBe(1);
  });

  it('a key right after the very first loop start is judged normally', () => {
    const song = makeSong([[60, 0], [62, 1], [64, 2], [65, 3.75, 0.25]]);
    const r = rig(song, { mode: 'play', loop: { startBeat: 0, endBeat: 4 }, countInBars: 0 });
    r.engine.start();
    r.run(0.03);
    r.press(65); // no pass has ended yet: nothing to be late for
    expect(r.engine.summary().wrong).toBe(1);
  });

  it('still counts a random key near the seam as wrong', () => {
    const r = loopRig();
    r.engine.start();
    r.run(1.95);
    r.press(70);
    r.run(0.1);
    expect(r.rec.loops[0]).toMatchObject({ wrong: 1 });
  });

  it('does not carry a key over the seam on the last pass', () => {
    const r = loopRig({ loopPasses: 1 });
    r.engine.start();
    r.run(1.95);
    r.press(60);
    r.run(0.1);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished[0].wrong).toBe(1);
  });

  it('drops carried keys when the user pauses before the wrap', () => {
    const r = loopRig();
    r.engine.start();
    r.run(1.95);
    r.press(60);
    r.engine.pause();
    r.engine.resume();
    r.run(0.1);
    expect(r.rec.judgements.filter((j) => j.noteId === 0 && j.judgement !== 'miss')).toHaveLength(0);
  });
});

describe('review: learn mode timing', () => {
  it('continues from the moment the last key went down, not from when its event arrived', () => {
    // Bug: the playhead restarted at delivery time, so with a microphone the continuation
    // (and the other hand) lagged the user's own rhythm by the detection delay.
    const song = makeSong([[72, 0, 1, 'R'], [74, 1, 1, 'R'], [50, 0.5, 1, 'L']]);
    const r = rig(song, { mode: 'learn', hands: 'R' });
    r.engine.start();
    r.run(0.5);
    const tPress = r.clock.t;
    r.run(0.08);
    lateInput(r, 72, tPress);
    expect(r.rec.judgements).toMatchObject([{ midi: 72, judgement: 'good' }]);
    // the left-hand note half a beat later is scheduled 250 ms after the key press
    r.run(0.2);
    expect(r.rec.autos).toHaveLength(1);
    expect(r.rec.autos[0].atSec).toBeCloseTo(tPress + 0.25, 9);
    expect(r.engine.beat).toBeCloseTo((r.clock.t - tPress) * 2, 6);
  });

  it('continues at most a little in the past after a very late event, so held notes still sound', () => {
    const song = makeSong([[72, 0, 1, 'R'], [48, 1, 1, 'L'], [74, 1, 1, 'R'], [76, 2, 1, 'R']]);
    const r = rig(song, { mode: 'learn', hands: 'R' });
    r.engine.start();
    r.press(72);
    r.run(1);
    expect(r.engine.status).toBe('waiting');
    const tPress = r.clock.t;
    r.run(0.4);
    lateInput(r, 74, tPress); // detected 400 ms after the key went down
    expect(r.rec.autos.map((a) => a.midi)).toEqual([48]); // not dropped as stale
    expect(r.rec.autos[0].atSec).toBeCloseTo(r.clock.t - 0.15, 9);
  });

  it('empty songs with absurd lengths stay cheap and finish', () => {
    const r = rig(makeSong([], { lengthBeats: 1e9 }), { mode: 'listen' });
    r.engine.start();
    r.run(600, 0.5);
    expect(r.engine.status).toBe('finished');
  });

  it('never continues from before the step was reached', () => {
    const r = rig(makeSong([[60, 0], [62, 1]]), { mode: 'learn' });
    r.engine.start();
    r.run(0.4);
    r.engine.pause();
    r.run(3);
    r.engine.resume();
    lateInput(r, 60, r.clock.t - 1); // stamped during the pause
    r.run(0.25);
    expect(r.engine.beat).toBeCloseTo(0.5, 6);
  });

  it('completes a step without stopping when the key was pressed before the step arrived but delivered after', () => {
    const r = rig(makeSong([[60, 0], [62, 1], [64, 2]]), { mode: 'learn' });
    r.engine.start();
    r.press(60);
    r.run(0.45);
    const tPress = r.clock.t + 0.03; // 20 ms before the step at 0.5 s
    r.clock.t += 0.06; // no frame until the event comes in, 40 ms after the step time
    lateInput(r, 62, tPress);
    expect(r.rec.judgements.at(-1)).toMatchObject({ midi: 62, judgement: 'perfect' });
    expect(r.rec.judgements.at(-1)!.offsetMs).toBeCloseTo(-20, 3);
    expect(r.rec.statuses).toEqual(['playing', 'waiting', 'playing']);
    expect(r.engine.beat).toBeCloseTo(1.02, 6); // never stopped at beat 1
  });
});

describe('review: chords straddling the start of a loop or seek', () => {
  // Humanised MIDI: the chord on the downbeat of the section has one note a hair early.
  const song = () => makeSong([[60, 0], [64, 3.98], [67, 4.0], [69, 5], [71, 6]], { lengthBeats: 8 });

  it('learn mode asks for the whole chord and scores the notes inside the loop', () => {
    // Bug: the step began before the loop start and was skipped, so the note at 4.0 could
    // never be played (3 stars impossible) and pressing it counted as a wrong key.
    const r = rig(song(), { mode: 'learn', loop: { startBeat: 4, endBeat: 8 }, loopPasses: 1 });
    r.engine.start();
    expect(new Set(r.engine.frame().expected)).toEqual(new Set([64, 67]));
    r.press(67);
    r.press(64);
    expect(r.engine.frame().noteStatus[2]).toBe(NS_HIT);
    r.run(0.55);
    r.press(69);
    r.run(0.55);
    r.press(71);
    r.run(2);
    expect(r.engine.status).toBe('finished');
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 3, notesHit: 3, wrong: 0, stars: 3, maxCombo: 3 });
  });

  it('learn mode does the same after a seek', () => {
    const r = rig(song(), { mode: 'learn' });
    r.engine.seek(4);
    r.engine.start();
    expect(new Set(r.engine.frame().expected)).toEqual(new Set([64, 67]));
  });

  it('play mode does not count the out-of-range half of the chord as a wrong key', () => {
    const r = rig(song(), { mode: 'play', loop: { startBeat: 4, endBeat: 8 }, loopPasses: 1 });
    r.engine.start();
    r.press(64);
    r.press(67);
    r.run(0.5);
    r.press(69);
    r.run(0.5);
    r.press(71);
    r.run(2);
    expect(r.rec.finished[0]).toMatchObject({ notesTotal: 3, notesHit: 3, wrong: 0, stars: 3 });
  });

  it('play mode still counts a re-press of an already hit note as wrong', () => {
    const r = rig(makeSong(scale(4)), { mode: 'play' });
    r.engine.start();
    r.press(60);
    r.run(0.05);
    r.press(60);
    expect(r.rec.judgements.map((j) => j.judgement)).toEqual(['perfect', 'wrong']);
  });

  it('play mode ignores keys for notes skipped by a seek that are still in their window', () => {
    const r = rig(makeSong(scale(8)), { mode: 'play', countInBars: 0 });
    r.engine.start();
    r.engine.seek(4.05); // the note at beat 4 started 25 ms "ago" and is not part of the run
    r.press(64);
    expect(r.rec.judgements).toHaveLength(0);
    expect(r.engine.summary().wrong).toBe(0);
    expect(r.engine.frame().noteStatus[4]).toBe(NS_PENDING);
  });
});

describe('review: learning path', () => {
  it('orders section steps by position in the song even if the section list is not sorted', () => {
    const song = makeSong([[72, 0, 1, 'R'], [74, 9, 1, 'R']], {
      lengthBeats: 12,
      sections: [
        { id: 'b', name: '', startBeat: 8, endBeat: 12 },
        { id: 'a', name: '', startBeat: 0, endBeat: 8 },
      ],
    });
    const path = buildLearningPath(song);
    expect(path.map((s) => s.key).slice(0, 4)).toEqual(['a:R:learn', 'a:both:learn', 'a:both:play', 'b:R:learn']);
    expect(path[0].title).toBe('Deel 2 · Rechterhand · Leren'); // still the section's own number
  });
});
