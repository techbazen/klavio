/**
 * Detection accuracy on real piano recordings: the Salamander Grand Piano samples the app ships
 * (public/samples/piano, decoded in node), rendered at 48 kHz with -66 dBFS background noise.
 * Notes between the sampled pitches are pitch-shifted from the nearest sample.
 *
 * Prints an accuracy / false-positive report (run with --silent=false to see it) and asserts
 * minimum quality levels so regressions are caught. Measured values at the time of writing are
 * noted next to each threshold.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  chordTrials,
  describe as describeResult,
  evaluate,
  noiseTrials,
  omittedNoteTrials,
  repeatedNoteTrials,
  sequenceTrials,
  singleNoteTrials,
  summarize,
  wrongExpectationTrials,
  type TrialResult,
} from './evalCorpus.testutil';
import { samplesAvailable } from './realAudio.testutil';

const available = samplesAvailable();
const lines: string[] = [];

function pct(a: number, b: number): number {
  return b > 0 ? (100 * a) / b : 0;
}

function record(name: string, rs: TrialResult[]): ReturnType<typeof summarize> {
  const s = summarize(rs);
  lines.push(
    `${name}: ${s.hits}/${s.played} detected (${pct(s.hits, s.played).toFixed(1)}%), ` +
      `${s.extras} false notes in ${s.trialsWithExtras}/${s.trials} trials, onset error mean ${s.meanTimingErrorMs.toFixed(1)} ms`,
  );
  for (const r of rs) if (r.misses.length || r.extras.length) lines.push(`    ${describeResult(r)}`);
  return s;
}

describe.skipIf(!available)('PitchDetector on real piano samples', () => {
  let singles: TrialResult[] = [];

  beforeAll(async () => {
    singles = (await singleNoteTrials()).map((t) => evaluate(t));
  }, 120000);

  it('single expected notes C1..A7: >= 90% detected, few false notes', () => {
    const s = record('single notes, expected', singles.filter((r) => r.trial.name.endsWith(' expected')));
    // measured 92.9% (26/28, misses C1 and A7). A7 used to count as a hit, but only through a
    // phantom onset 196 ms late (string wobble); its real attack at 300 ms is not found.
    expect(pct(s.hits, s.played)).toBeGreaterThanOrEqual(90);
    expect(s.trialsWithExtras).toBeLessThanOrEqual(5); // measured 3/28
    expect(s.meanTimingErrorMs).toBeLessThan(25); // measured ~6 ms
  });

  it('single notes without expectation (wrong-note detection) from D#2 upwards: >= 80% detected', () => {
    const rs = singles.filter((r) => r.trial.name.endsWith('unexpected'));
    record('single notes, unexpected', rs);
    const upper = summarize(rs.filter((r) => r.trial.played[0].midi >= 39));
    expect(pct(upper.hits, upper.played)).toBeGreaterThanOrEqual(80); // measured 87.0% (20/23, D#2..A7; misses F#3, F#7, A7)
    expect(upper.trialsWithExtras).toBeLessThanOrEqual(4); // measured 2/23 (deep-bass phantoms A0, F#1)
  });

  it('wrong notes are rarely accepted as the expected note (octave, fifth, neighbour)', async () => {
    const wrong = (await wrongExpectationTrials()).map((t) => evaluate(t));
    const falseAccepts = wrong.filter((r) => r.extras.some((m) => r.trial.expected.includes(m)));
    lines.push(`wrong expectation: ${falseAccepts.length}/${wrong.length} trials accepted the expected (not played) note`);
    for (const r of falseAccepts) lines.push(`    ${describeResult(r)}`);
    expect(falseAccepts.length / wrong.length).toBeLessThanOrEqual(0.1); // measured 10/149 = 6.7%, all played note <= E2
    // Above the deep bass the expected-but-wrong note is never accepted.
    expect(falseAccepts.filter((r) => r.trial.played[0].midi >= 48)).toEqual([]);
  }, 120000);

  it('expected chords: >= 90% of chord notes detected', async () => {
    const rs = (await chordTrials()).map((t) => evaluate(t));
    const s = record('chords, expected', rs.filter((r) => r.trial.name.endsWith(' expected')));
    record('chords, unexpected', rs.filter((r) => r.trial.name.endsWith('unexpected')));
    expect(pct(s.hits, s.played)).toBeGreaterThanOrEqual(90); // measured 98.0% (50/51)
    expect(s.trialsWithExtras).toBeLessThanOrEqual(2); // measured 1/18
  }, 120000);

  it('a chord note that is not played is (almost) never accepted', async () => {
    const rs = (await omittedNoteTrials()).map((t) => evaluate(t));
    const s = record('chords with one note left out (extras = falsely accepted)', rs);
    expect(pct(s.hits, s.played)).toBeGreaterThanOrEqual(90); // measured 100%
    expect(s.trialsWithExtras / s.trials).toBeLessThanOrEqual(0.15); // measured 3/39
  }, 120000);

  it('melodies over ringing notes, including re-strikes', async () => {
    const rs = (await sequenceTrials()).map((t) => evaluate(t));
    const s = record('melodies (no damping)', rs);
    expect(pct(s.hits, s.played)).toBeGreaterThanOrEqual(85); // measured 96.2% (25/26)
    expect(s.extras).toBeLessThanOrEqual(4); // measured 2
  }, 120000);

  it('fast repeated notes (same key struck again), damped and with pedal', async () => {
    const rs = (await repeatedNoteTrials()).map((t) => evaluate(t));
    const s = record('repeated notes', rs);
    const damped = summarize(rs.filter((r) => !r.trial.name.endsWith('(pedal)')));
    const pedal = summarize(rs.filter((r) => r.trial.name.endsWith('(pedal)')));
    lines.push(`    -> damped ${damped.hits}/${damped.played}, pedal ${pedal.hits}/${pedal.played}`);
    // Before the re-strike fixes of the review: 70.8% (damped 118/144, pedal 86/144).
    expect(pct(s.hits, s.played)).toBeGreaterThanOrEqual(78); // measured 80.9% (233/288)
    expect(pct(damped.hits, damped.played)).toBeGreaterThanOrEqual(88); // measured 93.1% (134/144)
    expect(s.extras).toBeLessThanOrEqual(2); // measured 1 (G4 during G3 x6 every 200 ms, pedal)
  }, 240000);

  it('reports nothing for silence and noise; at most one false note for knocks', () => {
    const rs = noiseTrials().map((t) => evaluate(t));
    record('silence / noise / knocks', rs);
    const quiet = rs.filter((r) => !r.trial.name.startsWith('knocks'));
    expect(quiet.reduce((a, r) => a + r.extras.length, 0)).toBe(0);
    expect(rs.reduce((a, r) => a + r.extras.length, 0)).toBeLessThanOrEqual(1); // measured 1 (C2 expected, knocks)
    console.log(`\nMicrophone detector report (Salamander samples, 48 kHz):\n${lines.join('\n')}\n`);
  });
});
