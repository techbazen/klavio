import { describe, expect, it } from 'vitest';
import { CLUSTER_WINDOW, MAX_HAND_SPAN, clusterIndices, splitHands } from './handSplit';

type N = { midi: number; start: number; dur: number };
const note = (midi: number, start: number, dur = 1): N => ({ midi, start, dur });

function handsOf(notes: N[], split?: number) {
  return splitHands(notes, split).map((n) => n.hand);
}

/** Every cluster: notes of one hand span at most MAX_HAND_SPAN semitones. */
function maxSpanPerHand(notes: N[], split?: number): number {
  const res = splitHands(notes, split);
  let worst = 0;
  for (const c of clusterIndices(res)) {
    for (const h of ['L', 'R'] as const) {
      const ps = c.filter((i) => res[i].hand === h).map((i) => res[i].midi);
      if (ps.length > 1) worst = Math.max(worst, Math.max(...ps) - Math.min(...ps));
    }
  }
  return worst;
}

describe('clusterIndices', () => {
  it('groups onsets within the cluster window and sorts by pitch', () => {
    const notes = [note(64, 0.02), note(60, 0), note(67, 0.05), note(72, 1), note(48, 1.03)];
    const c = clusterIndices(notes);
    expect(c).toEqual([
      [1, 0, 2],
      [4, 3],
    ]);
  });
  it('separates onsets further apart than the window', () => {
    const c = clusterIndices([note(60, 0), note(62, CLUSTER_WINDOW + 0.01)]);
    expect(c.length).toBe(2);
  });
  it('handles empty input', () => {
    expect(clusterIndices([])).toEqual([]);
    expect(splitHands([])).toEqual([]);
  });
});

describe('splitHands', () => {
  it('keeps input order and data, adding hand', () => {
    const notes = [note(72, 1, 0.5), note(48, 0, 2)];
    const out = splitHands(notes);
    expect(out[0]).toMatchObject({ midi: 72, start: 1, dur: 0.5 });
    expect(out[1]).toMatchObject({ midi: 48, start: 0, dur: 2 });
    expect(out.map((n) => n.hand)).toEqual(['R', 'L']);
    // input not mutated
    expect('hand' in notes[0]).toBe(false);
  });

  it('melody above, bass below: obvious split', () => {
    const notes: N[] = [];
    const melody = [72, 74, 76, 77, 79, 77, 76, 74];
    melody.forEach((m, i) => notes.push(note(m, i, 1)));
    [48, 43, 48, 43].forEach((m, i) => notes.push(note(m, i * 2, 2)));
    const res = splitHands(notes);
    for (const n of res) expect(n.hand).toBe(n.midi >= 60 ? 'R' : 'L');
  });

  it('a melody dipping slightly below C4 stays in the right hand (hysteresis)', () => {
    const notes: N[] = [];
    // Right hand melody around C4..G4 that dips to B3, A3 and G3 by step.
    const melody = [64, 62, 60, 59, 57, 59, 60, 62, 64, 65, 67, 65, 64, 62, 60, 59, 60];
    melody.forEach((m, i) => notes.push(note(m, i * 0.5, 0.5)));
    // Left hand: low bass notes on each beat-pair, well below.
    for (let b = 0; b < 9; b += 2) notes.push(note(b % 4 === 0 ? 36 : 43, b, 2));
    const res = splitHands(notes);
    for (const n of res) {
      if (n.midi >= 55) expect(n.hand, `midi ${n.midi} at ${n.start}`).toBe('R');
      else expect(n.hand, `midi ${n.midi} at ${n.start}`).toBe('L');
    }
  });

  it('an unaccompanied melody that dips below the split stays in one hand', () => {
    const melody = [67, 65, 64, 62, 60, 59, 57, 59, 60, 62, 64, 60];
    const notes = melody.map((m, i) => note(m, i * 0.5, 0.5));
    expect(new Set(handsOf(notes))).toEqual(new Set(['R']));
  });

  it('an Alberti bass rising above C4 stays in the left hand', () => {
    const notes: N[] = [];
    // LH Alberti: C3 G3 E3 G3 ... then on a high chord position reaching E4/F4.
    const alberti = [48, 55, 52, 55, 53, 60, 57, 60, 55, 62, 59, 62, 57, 64, 60, 64];
    alberti.forEach((m, i) => notes.push(note(m, i * 0.5, 0.5)));
    // RH melody: long notes high up.
    [76, 77, 79, 81].forEach((m, i) => notes.push(note(m, i * 2, 2)));
    const res = splitHands(notes);
    for (const n of res) expect(n.hand, `midi ${n.midi} at ${n.start}`).toBe(n.midi >= 72 ? 'R' : 'L');
  });

  it('a pure bass line (all low) goes entirely to the left hand', () => {
    const notes = [36, 38, 40, 41, 43, 45, 47, 48].map((m, i) => note(m, i, 1));
    expect(new Set(handsOf(notes))).toEqual(new Set(['L']));
  });

  it('splits block chords in the middle of the gap', () => {
    // C3-E3-G3 + C5-E5-G5 played together.
    const notes = [48, 52, 55, 72, 76, 79].map((m) => note(m, 0, 2));
    const res = splitHands(notes);
    expect(res.map((n) => n.hand)).toEqual(['L', 'L', 'L', 'R', 'R', 'R']);
  });

  it('never gives one hand more than a ninth inside a cluster', () => {
    // A naive split at C4 would give the left hand F2..A3 (16 semitones).
    const notes = [41, 48, 53, 57, 60, 64, 69].map((m) => note(m, 0, 1));
    expect(maxSpanPerHand(notes)).toBeLessThanOrEqual(MAX_HAND_SPAN);
    expect(handsOf(notes)).toEqual(['L', 'L', 'L', 'R', 'R', 'R', 'R']);
    const wide = [48, 52, 55, 60, 67, 72, 76, 79].map((m) => note(m, 0, 1));
    expect(maxSpanPerHand(wide)).toBeLessThanOrEqual(MAX_HAND_SPAN);
    // Rolled chord (onsets 0.02 apart) is still one cluster.
    const rolled = [45, 52, 57, 61, 64, 69, 73].map((m, i) => note(m, i * 0.008, 2));
    expect(maxSpanPerHand(rolled)).toBeLessThanOrEqual(MAX_HAND_SPAN);
  });

  it('an unplayable chord still gets both hands, as compact as possible', () => {
    const notes = [36, 43, 48, 55, 64, 72, 79, 84].map((m) => note(m, 0, 1));
    const res = splitHands(notes);
    expect(new Set(res.map((n) => n.hand))).toEqual(new Set(['L', 'R']));
    expect(maxSpanPerHand(notes)).toBeLessThanOrEqual(24);
  });

  it('a chord that fits one hand and sits above the split stays together in the right hand', () => {
    const notes: N[] = [];
    for (let b = 0; b < 8; b++) {
      notes.push(note(36 + (b % 2) * 7, b, 1)); // bass
      for (const m of [60, 64, 67]) notes.push(note(m + (b % 2 ? 2 : 0), b, 1)); // RH triads at C4
    }
    const res = splitHands(notes);
    for (const n of res) expect(n.hand).toBe(n.midi >= 60 ? 'R' : 'L');
  });

  it('the split point acts as a prior', () => {
    // A lone note in the middle register with nothing else: the split decides.
    expect(handsOf([note(64, 0)], 60)).toEqual(['R']);
    expect(handsOf([note(64, 0)], 70)).toEqual(['L']);
    expect(handsOf([note(55, 0)], 60)).toEqual(['L']);
    expect(handsOf([note(55, 0)], 50)).toEqual(['R']);
  });

  it('hands do not cross: a note between two held hands goes to the nearer hand', () => {
    const notes = [note(40, 0, 4), note(76, 0, 4), note(70, 1, 1), note(47, 2, 1)];
    const res = splitHands(notes);
    expect(res.map((n) => n.hand)).toEqual(['L', 'R', 'R', 'L']);
  });

  it('two-hand texture in the same register is separated by voice continuity', () => {
    // RH line around E4-G4, LH line around C3-G3, alternating quickly.
    const notes: N[] = [];
    const rh = [64, 65, 67, 65, 64, 62, 64, 67];
    const lh = [48, 55, 52, 55, 48, 55, 52, 55];
    for (let i = 0; i < 8; i++) {
      notes.push(note(rh[i], i * 0.5, 0.5));
      notes.push(note(lh[i], i * 0.5 + 0.25, 0.25));
    }
    const res = splitHands(notes);
    for (const n of res) expect(n.hand).toBe(rh.includes(n.midi) ? 'R' : 'L');
  });

  it('is deterministic and handles large inputs quickly', () => {
    const notes: N[] = [];
    for (let i = 0; i < 4000; i++) {
      notes.push(note(60 + ((i * 7) % 24), i * 0.25, 0.25));
      if (i % 4 === 0) notes.push(note(36 + ((i * 5) % 12), i * 0.25, 1));
    }
    const t0 = performance.now();
    const a = handsOf(notes);
    const ms = performance.now() - t0;
    expect(handsOf(notes)).toEqual(a);
    expect(ms).toBeLessThan(2000);
  });

  it('ignores a non-finite split point', () => {
    expect(handsOf([note(72, 0), note(40, 0)], Number.NaN)).toEqual(['R', 'L']);
  });
});
