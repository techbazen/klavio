import { describe, expect, it } from 'vitest';
import type { SongDraft } from '../core/contracts';
import { computeBars, TempoMap } from '../core/tempo';
import type { Hand, Song } from '../core/types';
import {
  computeSections,
  coverHueFor,
  detectKey,
  difficultyFeatures,
  difficultyScore,
  finalizeSong,
  sanitizeTempos,
  sanitizeTimeSigs,
  simplifyArrangement,
  songStats,
  transposeSong,
} from './analyze';

type DN = SongDraft['notes'][number];
const nt = (midi: number, start: number, dur: number, hand: Hand = 'R', vel = 0.7): DN => ({ midi, start, dur, hand, vel });

function draft(notes: DN[], extra: Partial<SongDraft> = {}): SongDraft {
  return { title: 'Test', source: 'midi', notes, ...extra };
}

// ------------------------------------------------------------------ calibration pieces

/** Twinkle Twinkle Little Star, right hand only (C major, quarter notes). */
function twinkle(bpm = 100): SongDraft {
  const phrases = [
    [60, 60, 67, 67, 69, 69, 67],
    [65, 65, 64, 64, 62, 62, 60],
    [67, 67, 65, 65, 64, 64, 62],
    [67, 67, 65, 65, 64, 64, 62],
    [60, 60, 67, 67, 69, 69, 67],
    [65, 65, 64, 64, 62, 62, 60],
  ];
  const notes: DN[] = [];
  let t = 0;
  for (const p of phrases) {
    p.forEach((m, i) => notes.push(nt(m, t + i, i === 6 ? 2 : 1)));
    t += 8;
  }
  return draft(notes, { title: 'Twinkle Twinkle', tempos: [{ beat: 0, bpm }], timeSigs: [{ beat: 0, num: 4, den: 4 }] });
}

/** Für Elise, opening section (A part with repeat) in 3/8 at quarter = 70, both hands. */
function furElise(): SongDraft {
  const notes: DN[] = [];
  const s = 0.25; // sixteenth
  let bar = 0.5; // after the pickup
  const rh = (m: number, at: number, d = s) => notes.push(nt(m, bar + at, d, 'R'));
  const lh = (ms: number[]) => ms.forEach((m, i) => notes.push(nt(m, bar + i * s, s, 'L')));
  const E5 = 76, Ds5 = 75, B4 = 71, D5 = 74, C5 = 72, A4 = 69, C4 = 60, E4 = 64, Gs4 = 68, G4 = 67, F5 = 77, F4 = 65;
  const turn = () => [E5, Ds5, E5, Ds5, E5, B4, D5, C5].slice(2).forEach((m, i) => rh(m, i * s));
  const phraseA = (ending: number[]) => {
    turn();
    bar += 1.5;
    rh(A4, 0, 0.5); lh([45, 52, 57]); [C4, E4, A4].forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
    rh(B4, 0, 0.5); lh([40, 52, 56]); [E4, Gs4, B4].forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
    rh(C5, 0, 0.5); lh([45, 52, 57]); [E4, E5, Ds5].forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
    turn();
    bar += 1.5;
    rh(A4, 0, 0.5); lh([45, 52, 57]); [C4, E4, A4].forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
    rh(B4, 0, 0.5); lh([40, 52, 56]); [E4, C5, B4].forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
    rh(A4, 0, 0.5); lh([45, 52, 57]); ending.forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
  };
  notes.push(nt(E5, 0, s), nt(Ds5, s, s));
  phraseA([E5, Ds5, E5].slice(0, 2));
  phraseA([B4, C5, D5]);
  // B phrase
  const bPart: [number, number[], number[]][] = [
    [E5, [G4, F5, E5], [48, 55, 60]],
    [D5, [F4, E5, D5], [43, 55, 59]],
    [C5, [E4, D5, C5], [45, 52, 57]],
    [B4, [E4, E5, E5], [40, 52, 64]],
  ];
  for (const [first, rest, left] of bPart) {
    rh(first, 0, 0.75);
    lh(left);
    rest.forEach((m, i) => rh(m, 0.75 + i * s));
    bar += 1.5;
  }
  phraseA([]);
  return draft(notes, {
    title: 'Für Elise',
    tempos: [{ beat: 0, bpm: 70 }],
    timeSigs: [{ beat: 0, num: 1, den: 8 }, { beat: 0.5, num: 3, den: 8 }],
    keySigs: [{ beat: 0, fifths: 0, mode: 'minor' }],
  });
}

/** Etude in the style of Chopin op. 10 no. 1: fast four-octave arpeggios over bass octaves. */
function chopinEtude(): SongDraft {
  const notes: DN[] = [];
  const chords = [
    [48, 55, 60, 64],
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [50, 54, 60, 62],
    [43, 50, 53, 59],
    [48, 55, 60, 64],
    [40, 47, 56, 62],
    [45, 52, 57, 60],
    [46, 50, 53, 58],
    [44, 51, 56, 60],
    [49, 54, 58, 61],
    [43, 50, 55, 59],
  ];
  let t = 0;
  for (const ch of chords) {
    const up: number[] = [];
    for (let o = 0; o < 4; o++) for (const m of ch) up.push(m + 12 * o);
    const pattern = [...up.slice(0, 8), ...up.slice(8, 16).reverse()];
    pattern.forEach((m, i) => notes.push(nt(m, t + i * 0.25, 0.25, 'R')));
    notes.push(nt(ch[0] - 24, t, 4, 'L'), nt(ch[0] - 12, t, 4, 'L'));
    notes.push(nt(ch[1] - 12, t + 2, 2, 'L'), nt(ch[2] - 12, t + 2, 2, 'L'));
    t += 4;
  }
  return draft(notes, {
    title: 'Etude',
    tempos: [{ beat: 0, bpm: 176 }],
    timeSigs: [{ beat: 0, num: 4, den: 4 }],
    keySigs: [{ beat: 0, fifths: 0, mode: 'major' }],
  });
}

/** Simple two-hand beginner piece: RH quarter melody, LH whole notes. */
function beginnerTwoHands(): SongDraft {
  const notes: DN[] = [];
  const mel = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62, 62];
  mel.forEach((m, i) => notes.push(nt(m, i, 1, 'R')));
  [48, 43, 48, 43].forEach((m, i) => notes.push(nt(m, i * 4, 4, 'L')));
  return draft(notes, { title: 'Ode', tempos: [{ beat: 0, bpm: 100 }] });
}

// ------------------------------------------------------------------ tests

describe('finalizeSong', () => {
  it('sorts notes, assigns ids and merges exact duplicates (keeping the longer)', () => {
    const s = finalizeSong(draft([nt(64, 1, 1), nt(60, 0, 1), nt(67, 0, 0.5), nt(60, 0, 2)]), { id: 'x', now: 1000 });
    expect(s.notes.map((n) => [n.id, n.midi, n.start, n.dur])).toEqual([
      [0, 60, 0, 2],
      [1, 67, 0, 0.5],
      [2, 64, 1, 1],
    ]);
    expect(s.id).toBe('x');
    expect(s.createdAt).toBe(1000);
    expect(s.updatedAt).toBe(1000);
  });

  it('defaults tempo, meter and detects the key when missing', () => {
    const s = finalizeSong(draft([nt(60, 0, 1), nt(64, 1, 1), nt(67, 2, 1), nt(72, 3, 1), nt(65, 4, 1), nt(62, 5, 1), nt(71, 6, 1), nt(60, 7, 1)]));
    expect(s.tempos).toEqual([{ beat: 0, bpm: 120 }]);
    expect(s.timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
    expect(s.keySigs).toEqual([{ beat: 0, fifths: 0, mode: 'major' }]);
    expect(typeof s.id).toBe('string');
    expect(s.id.length).toBeGreaterThan(5);
  });

  it('keeps given key signatures', () => {
    const s = finalizeSong(draft([nt(60, 0, 1)], { keySigs: [{ beat: 0, fifths: -3, mode: 'minor' }] }));
    expect(s.keySigs).toEqual([{ beat: 0, fifths: -3, mode: 'minor' }]);
  });

  it('rounds the length up to the end of the bar', () => {
    expect(finalizeSong(draft([nt(60, 0, 4.5)])).lengthBeats).toBe(8);
    expect(finalizeSong(draft([nt(60, 0, 8)])).lengthBeats).toBe(8);
    expect(finalizeSong(draft([nt(60, 0, 4)], { timeSigs: [{ beat: 0, num: 3, den: 4 }] })).lengthBeats).toBe(6);
    expect(finalizeSong(draft([nt(60, 0, 0.5)], { timeSigs: [{ beat: 0, num: 6, den: 8 }] })).lengthBeats).toBe(3);
  });

  it('produces contiguous sections covering the whole song', () => {
    const notes: DN[] = [];
    for (let b = 0; b < 64; b++) notes.push(nt(60 + (b % 12), b, 1));
    const s = finalizeSong(draft(notes, { tempos: [{ beat: 0, bpm: 100 }] }));
    expect(s.lengthBeats).toBe(64);
    expect(s.sections.map((x) => [x.id, x.name, x.startBeat, x.endBeat])).toEqual([
      ['s1', 'Deel 1', 0, 16],
      ['s2', 'Deel 2', 16, 32],
      ['s3', 'Deel 3', 32, 48],
      ['s4', 'Deel 4', 48, 64],
    ]);
  });

  it('gives a stable cover hue per title', () => {
    const a = finalizeSong(draft([nt(60, 0, 1)], { title: 'Für Elise' }));
    const b = finalizeSong(draft([nt(62, 0, 1)], { title: 'Für Elise' }));
    expect(a.coverHue).toBe(b.coverHue);
    expect(a.coverHue).toBe(coverHueFor('Für Elise'));
    expect(a.coverHue).toBeGreaterThanOrEqual(0);
    expect(a.coverHue).toBeLessThan(360);
    expect(coverHueFor('Für Elise')).not.toBe(coverHueFor('Clair de Lune'));
  });

  it('cleans up the title and carries metadata', () => {
    const s = finalizeSong(draft([nt(60, 0, 1)], { title: '  ', originalFileName: 'my_song.mid', artist: ' Me ', notesText: 'n' }));
    expect(s.title).toBe('my song');
    expect(s.artist).toBe('Me');
    expect(s.originalFileName).toBe('my_song.mid');
    expect(s.notesText).toBe('n');
    expect(s.tags).toEqual([]);
  });

  it('handles an empty draft without crashing', () => {
    const s = finalizeSong(draft([]));
    expect(s.notes).toEqual([]);
    expect(s.lengthBeats).toBe(4);
    expect(s.sections.length).toBe(1);
    expect(s.difficulty).toBe(1);
  });
});

describe('map sanitizers', () => {
  it('tempos: sorted, deduplicated, first at 0', () => {
    expect(sanitizeTempos([{ beat: 4, bpm: 90 }, { beat: 2, bpm: 100 }, { beat: 4, bpm: 80 }])).toEqual([
      { beat: 0, bpm: 100 },
      { beat: 4, bpm: 80 },
    ]);
    expect(sanitizeTempos([{ beat: 0, bpm: Number.NaN }])).toEqual([{ beat: 0, bpm: 120 }]);
    expect(sanitizeTempos([{ beat: 0, bpm: 100 }, { beat: 4, bpm: 100 }])).toEqual([{ beat: 0, bpm: 100 }]);
  });
  it('time signatures: invalid ones dropped, 4/4 before a late first signature', () => {
    expect(sanitizeTimeSigs([{ beat: 0, num: 3, den: 5 }])).toEqual([{ beat: 0, num: 4, den: 4 }]);
    expect(sanitizeTimeSigs([{ beat: 8, num: 3, den: 4 }])).toEqual([
      { beat: 0, num: 4, den: 4 },
      { beat: 8, num: 3, den: 4 },
    ]);
  });
});

describe('detectKey (Krumhansl-Schmuckler)', () => {
  const run = (pcs: number[], base = 60) => detectKey(pcs.map((pc, i) => ({ midi: base + pc, dur: i % 4 === 0 ? 2 : 1 })));
  it('C major', () => {
    expect(run([0, 2, 4, 5, 7, 9, 11, 12, 7, 4, 0, 5, 9, 7, 4, 0])).toMatchObject({ fifths: 0, mode: 'major' });
  });
  it('A minor (harmonic)', () => {
    expect(run([9, 11, 12, 14, 16, 17, 20, 21, 16, 12, 9, 4, 8, 9, 12, 16, 9], 48)).toMatchObject({ fifths: 0, mode: 'minor' });
  });
  it('G major and E flat major', () => {
    expect(run([7, 9, 11, 12, 14, 16, 18, 19, 14, 11, 7, 2, 7], 48)).toMatchObject({ fifths: 1, mode: 'major' });
    expect(run([3, 5, 7, 8, 10, 12, 14, 15, 10, 7, 3, 10, 3], 60)).toMatchObject({ fifths: -3, mode: 'major' });
  });
  it('is used by finalizeSong for Twinkle and Für Elise', () => {
    const t = twinkle();
    delete t.keySigs;
    expect(finalizeSong(t).keySigs[0]).toMatchObject({ fifths: 0, mode: 'major' });
    const f = furElise();
    delete f.keySigs;
    expect(finalizeSong(f).keySigs[0]).toMatchObject({ fifths: 0, mode: 'minor' });
  });
});

describe('computeSections', () => {
  const sectionsFor = (bars: number, opts: { bpm?: number; num?: number; den?: number; pickup?: number } = {}) => {
    const num = opts.num ?? 4;
    const den = opts.den ?? 4;
    const barLen = (num * 4) / den;
    const sigs = opts.pickup
      ? [
          { beat: 0, num: Math.round((opts.pickup * den) / 4), den },
          { beat: opts.pickup, num, den },
        ]
      : [{ beat: 0, num, den }];
    const length = (opts.pickup ?? 0) + bars * barLen;
    const b = computeBars(sigs, length);
    return computeSections(b, new TempoMap([{ beat: 0, bpm: opts.bpm ?? 120 }]), length);
  };
  const barsPerSection = (secs: ReturnType<typeof sectionsFor>, barLen = 4) => secs.map((s) => Math.round((s.endBeat - s.startBeat) / barLen));

  it('prefers 4-bar phrases', () => {
    expect(barsPerSection(sectionsFor(32))).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
  });
  it('uses 2-bar phrases for short songs, 1-bar for tiny ones', () => {
    expect(barsPerSection(sectionsFor(8))).toEqual([2, 2, 2, 2]);
    expect(barsPerSection(sectionsFor(12))).toEqual([2, 2, 2, 2, 2, 2]);
    expect(barsPerSection(sectionsFor(6))).toEqual([1, 1, 1, 1, 1, 1]);
    expect(sectionsFor(1).length).toBe(1);
  });
  it('uses 2-bar phrases when bars are long', () => {
    expect(barsPerSection(sectionsFor(16, { bpm: 30 }))).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  });
  it('uses longer phrases for long songs to stay near 16 sections', () => {
    const secs = sectionsFor(100);
    expect(secs.length).toBeLessThanOrEqual(16);
    expect(secs.length).toBeGreaterThanOrEqual(8);
    expect(barsPerSection(secs)[0]).toBe(8);
  });
  it('merges a pickup into the first section and a short tail into the last', () => {
    const secs = sectionsFor(17, { num: 3, pickup: 1 });
    expect(secs[0].startBeat).toBe(0);
    expect(secs[0].endBeat).toBe(1 + 4 * 3);
    expect(secs.length).toBe(4);
    expect(secs[3].endBeat).toBe(1 + 17 * 3);
    expect(secs[3].endBeat - secs[3].startBeat).toBe(5 * 3);
  });
  it('sections are contiguous and named', () => {
    const secs = sectionsFor(40);
    for (let i = 1; i < secs.length; i++) expect(secs[i].startBeat).toBe(secs[i - 1].endBeat);
    expect(secs.map((s) => s.name)).toEqual(secs.map((_, i) => `Deel ${i + 1}`));
    expect(new Set(secs.map((s) => s.id)).size).toBe(secs.length);
  });
});

describe('difficulty', () => {
  const diff = (d: SongDraft) => finalizeSong(d).difficulty;
  const score = (d: SongDraft) => difficultyScore(difficultyFeatures(finalizeSong(d)));

  it('Twinkle Twinkle (right hand only) is about 1', () => {
    expect(diff(twinkle(100))).toBe(1);
    expect(diff(twinkle(120))).toBe(1);
  });
  it('a simple two-hand piece is easy (2..3)', () => {
    const d = diff(beginnerTwoHands());
    expect(d).toBeGreaterThanOrEqual(2);
    expect(d).toBeLessThanOrEqual(3);
  });
  it('Für Elise is about 5', () => {
    const s = score(furElise());
    expect(s).toBeGreaterThanOrEqual(4.5);
    expect(s).toBeLessThan(5.9);
    expect(diff(furElise())).toBe(5);
  });
  it('a Chopin etude is about 10', () => {
    expect(diff(chopinEtude())).toBeGreaterThanOrEqual(9);
  });
  it('is monotonic in tempo', () => {
    const slow = furElise();
    slow.tempos = [{ beat: 0, bpm: 40 }];
    const fast = furElise();
    fast.tempos = [{ beat: 0, bpm: 120 }];
    expect(score(slow)).toBeLessThan(score(furElise()));
    expect(score(fast)).toBeGreaterThan(score(furElise()));
  });
  it('always stays within 1..10', () => {
    const crazy: DN[] = [];
    for (let i = 0; i < 2000; i++) for (const m of [21, 40, 61, 75, 90, 108]) crazy.push(nt(m, i * 0.05, 0.05, m < 60 ? 'L' : 'R'));
    expect(diff(draft(crazy, { tempos: [{ beat: 0, bpm: 300 }] }))).toBe(10);
    expect(diff(draft([nt(60, 0, 4)]))).toBe(1);
  });
});

describe('simplifyArrangement', () => {
  const song = (): Song =>
    finalizeSong(
      draft([
        // RH chords with melody on top
        nt(64, 0, 1, 'R'), nt(67, 0, 1, 'R'), nt(72, 0, 1, 'R'),
        nt(65, 1, 2, 'R'), nt(74, 1, 2, 'R'),
        nt(76, 1.5, 1, 'R'),
        nt(77, 4, 4, 'R'),
        // LH: broken chords
        nt(48, 0, 1, 'L'), nt(55, 0, 1, 'L'), nt(52, 1, 1, 'L'), nt(55, 2, 1, 'L'), nt(52, 3, 1, 'L'),
        nt(53, 4.5, 1, 'L'), nt(41, 4.5, 2, 'L'), nt(57, 6, 1, 'L'),
      ]),
      { id: 'song' },
    );

  it('full returns the song unchanged', () => {
    const s = song();
    expect(simplifyArrangement(s, 'full')).toBe(s);
  });

  it('easy: RH skyline (monophonic) + LH lowest note per bar', () => {
    const s = song();
    const e = simplifyArrangement(s, 'easy');
    const r = e.notes.filter((n) => n.hand === 'R').map((n) => [n.midi, n.start, n.dur]);
    expect(r).toEqual([
      [72, 0, 1],
      [74, 1, 0.5],
      [76, 1.5, 1],
      [77, 4, 4],
    ]);
    const l = e.notes.filter((n) => n.hand === 'L').map((n) => [n.midi, n.start, n.dur]);
    // bar 1: C3 at the downbeat held to the bar end; bar 2: no downbeat note, first cluster's lowest (F2)
    expect(l).toEqual([
      [48, 0, 4],
      [41, 4.5, 3.5],
    ]);
    expect(e.notes.map((n) => n.id)).toEqual(e.notes.map((_, i) => i));
    expect(e.sections).toEqual(s.sections);
    expect(e.lengthBeats).toBe(s.lengthBeats);
    expect(e.id).toBe(s.id);
    expect(e.difficulty).toBeLessThanOrEqual(s.difficulty);
  });

  it('the melody line skips inner voices under a held melody note', () => {
    const s = finalizeSong(
      draft([nt(76, 0, 2, 'R'), nt(72, 0, 1, 'R'), nt(74, 1, 1, 'R'), nt(77, 2, 1, 'R'), nt(71, 2, 1, 'R'), nt(48, 0, 4, 'L')]),
    );
    const r = simplifyArrangement(s, 'medium').notes.filter((n) => n.hand === 'R').map((n) => [n.midi, n.start, n.dur]);
    expect(r).toEqual([
      [76, 0, 2],
      [77, 2, 1],
    ]);
  });

  it('medium: RH skyline + LH lowest note per cluster', () => {
    const m = simplifyArrangement(song(), 'medium');
    const l = m.notes.filter((n) => n.hand === 'L').map((n) => [n.midi, n.start]);
    expect(l).toEqual([
      [48, 0],
      [52, 1],
      [55, 2],
      [52, 3],
      [41, 4.5],
      [57, 6],
    ]);
    expect(m.notes.filter((n) => n.hand === 'R').length).toBe(4);
  });

  it('is monophonic per hand', () => {
    for (const level of ['easy', 'medium'] as const) {
      const s = simplifyArrangement(finalizeSong(chopinEtude()), level);
      for (const h of ['L', 'R'] as const) {
        const hn = s.notes.filter((n) => n.hand === h);
        for (let i = 1; i < hn.length; i++) expect(hn[i].start).toBeGreaterThanOrEqual(hn[i - 1].start + hn[i - 1].dur - 1e-9);
      }
    }
  });

  it('a left-hand-only song keeps a melody line', () => {
    const s = finalizeSong(draft([nt(48, 0, 1, 'L'), nt(52, 0, 1, 'L'), nt(53, 1, 1, 'L')]));
    expect(simplifyArrangement(s, 'easy').notes.map((n) => n.midi)).toEqual([52, 53]);
  });
});

describe('transposeSong', () => {
  it('moves notes and key signature', () => {
    const s = finalizeSong(draft([nt(60, 0, 1), nt(64, 1, 1)], { keySigs: [{ beat: 0, fifths: 0, mode: 'major' }] }));
    const up = transposeSong(s, 2);
    expect(up.notes.map((n) => n.midi)).toEqual([62, 66]);
    expect(up.keySigs).toEqual([{ beat: 0, fifths: 2, mode: 'major' }]);
    expect(transposeSong(s, 1).keySigs[0].fifths).toBe(-5); // Db rather than C#
    expect(transposeSong(s, -2).keySigs[0].fifths).toBe(-2); // Bb
    expect(transposeSong(s, 0)).toBe(s);
  });
  it('keeps notes inside 21..108 (octave folding) and merges resulting duplicates', () => {
    const s = finalizeSong(draft([nt(105, 0, 1), nt(93, 0, 1), nt(22, 1, 1)]));
    const up = transposeSong(s, 5);
    expect(up.notes.map((n) => n.midi)).toEqual([98, 27]);
    const down = transposeSong(s, -5);
    expect(down.notes.map((n) => n.midi).sort((a, b) => a - b)).toEqual([29, 88, 100]);
    for (const n of [...up.notes, ...down.notes]) {
      expect(n.midi).toBeGreaterThanOrEqual(21);
      expect(n.midi).toBeLessThanOrEqual(108);
    }
  });
});

describe('songStats', () => {
  it('counts notes per hand, range, duration and density', () => {
    const s = finalizeSong(draft([nt(60, 0, 1, 'R'), nt(64, 1, 1, 'R'), nt(48, 0, 2, 'L')], { tempos: [{ beat: 0, bpm: 120 }] }));
    const st = songStats(s);
    expect(st.noteCount).toEqual({ L: 1, R: 2, total: 3 });
    expect(st.range).toEqual({ min: 48, max: 64 });
    expect(st.durationSec).toBeCloseTo(2); // one 4/4 bar at 120 bpm
    expect(st.notesPerSec).toBeCloseTo(1.5);
    expect(songStats(finalizeSong(draft([]))).range).toBeNull();
  });
});
