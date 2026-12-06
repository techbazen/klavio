import { afterEach, describe, expect, it, vi } from 'vitest';
import { barLengthBeats, computeBars } from '../core/tempo';
import type { Hand, NoteEvent, Song } from '../core/types';
import { parseAbc } from '../import/abc';
import { estimateDifficulty, finalizeSong } from '../import/analyze';
import { BUILTIN_SONGS, type BuiltinSong } from './builtin';
import { BUILTIN_CREATED_AT, buildBuiltinSong, builtinCreatedAt, builtinSongId, isBuiltinSongId, loadBuiltinSongs } from './library';

const EPS = 1e-6;
const LEVELS = ['beginner', 'gemiddeld', 'gevorderd'] as const;

const songs = loadBuiltinSongs();
const byId = new Map(songs.map((s) => [s.id.replace(/^builtin-/, ''), s]));
const song = (slug: string): Song => {
  const s = byId.get(slug);
  if (!s) throw new Error(`no built-in song ${slug}`);
  return s;
};
const handNotes = (s: Song, hand: Hand): NoteEvent[] => s.notes.filter((n) => n.hand === hand);
const midis = (notes: NoteEvent[], count: number): number[] => notes.slice(0, count).map((n) => n.midi);
const isExercise = (e: BuiltinSong) => e.tags.includes('oefening');

// ------------------------------------------------------------------ ABC voice helpers

interface SplitAbc {
  header: string[];
  voices: Map<string, string[]>;
}

/** Splits a library tune into its header (up to K:) and the music lines of every voice. */
function splitAbc(text: string): SplitAbc {
  const lines = text.split('\n');
  const k = lines.findIndex((l) => /^K:/.test(l));
  if (k < 0) throw new Error('tune without K: line');
  const voices = new Map<string, string[]>();
  let cur: string | null = null;
  for (const line of lines.slice(k + 1)) {
    const vm = /^V:\s*(\S+)/.exec(line);
    if (vm) {
      cur = vm[1];
      if (!voices.has(cur)) voices.set(cur, []);
      continue;
    }
    if (!line.trim() || line.startsWith('%')) continue;
    if (cur === null) throw new Error(`music before the first V: line: ${line}`);
    voices.get(cur)!.push(line);
  }
  return { header: lines.slice(0, k + 1), voices };
}

/** A one-voice tune with the same header, optionally with its music lines transformed. */
function voiceAbc(text: string, id: string, transform: (line: string) => string = (l) => l): string {
  const { header, voices } = splitAbc(text);
  const head = header.filter((l) => {
    const m = /^V:\s*(\S+)/.exec(l);
    return !m || m[1] === id;
  });
  return `${[...head, `V:${id}`, ...voices.get(id)!.map(transform)].join('\n')}\n`;
}

const stripTies = (line: string) => line.replace(/-/g, '');
/** Rests become notes so the voice's full length (trailing rests included) shows in lengthBeats. */
const restsAsNotes = (line: string) => line.replace(/z/g, 'B');

function voiceSong(text: string, id: string, transform?: (line: string) => string): Song {
  return finalizeSong(parseAbc(voiceAbc(text, id, transform)), { id: 'voice', now: 0 });
}

const noteKey = (n: { midi: number; start: number; dur: number; hand: Hand }) =>
  `${n.hand}:${n.midi}@${n.start.toFixed(4)}+${n.dur.toFixed(4)}`;

afterEach(() => {
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------ entries

describe('BUILTIN_SONGS entries', () => {
  it('has the expected library in order of increasing difficulty, then the exercises', () => {
    expect(BUILTIN_SONGS.map((e) => e.id)).toEqual([
      'twinkle-twinkle',
      'vader-jacob',
      'ode-an-die-freude',
      'sinterklaas-kapoentje',
      'happy-birthday',
      'jingle-bells',
      'amazing-grace',
      'greensleeves',
      'menuet-in-g',
      'fur-elise',
      'canon-in-d',
      'prelude-in-c',
      'gymnopedie-1',
      'rondo-alla-turca',
      'c-majeur-toonladder',
      'vijfvingeroefening',
    ]);
  });

  it.each(BUILTIN_SONGS.map((e) => [e.id, e] as const))('%s is well-formed', (_, e) => {
    expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(Number.isInteger(e.version) && e.version >= 1).toBe(true);
    expect(Number.isInteger(e.difficulty) && e.difficulty >= 1 && e.difficulty <= 10).toBe(true);
    expect(e.title.trim()).not.toBe('');
    expect(e.artist.trim()).not.toBe('');
    expect(e.notesText.trim()).not.toBe('');
    if (!isExercise(e)) expect(e.notesText).toContain('Publiek domein');
    expect(e.tags.filter((t) => (LEVELS as readonly string[]).includes(t))).toHaveLength(1);
    // ABC hygiene: one tune, header first, no blank lines (a blank line ends a tune), no inline voices.
    expect(e.abc.startsWith('X:')).toBe(true);
    expect(e.abc.trimEnd().split('\n').every((l) => l.trim() !== '')).toBe(true);
    expect(e.abc).not.toContain('[V:');
    expect(e.abc.match(/^X:/gm)).toHaveLength(1);
  });

  it('ids are unique', () => {
    expect(new Set(BUILTIN_SONGS.map((e) => e.id)).size).toBe(BUILTIN_SONGS.length);
  });

  it('level tags match the curated difficulty', () => {
    for (const e of BUILTIN_SONGS) {
      if (e.tags.includes('beginner')) expect(e.difficulty, e.id).toBeLessThanOrEqual(3);
      if (e.tags.includes('gemiddeld')) expect(e.difficulty, e.id).toBeGreaterThanOrEqual(4);
      if (e.tags.includes('gemiddeld')) expect(e.difficulty, e.id).toBeLessThanOrEqual(6);
      if (e.tags.includes('gevorderd')) expect(e.difficulty, e.id).toBeGreaterThanOrEqual(7);
    }
  });
});

// ------------------------------------------------------------------ loading

describe('loadBuiltinSongs', () => {
  it('parses every entry without errors', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const loaded = loadBuiltinSongs();
    expect(err).not.toHaveBeenCalled();
    expect(loaded).toHaveLength(BUILTIN_SONGS.length);
  });

  it('builds deterministic songs with stable ids, fixed timestamps and the entry metadata', () => {
    expect(loadBuiltinSongs()).toEqual(songs);
    songs.forEach((s, i) => {
      const e = BUILTIN_SONGS[i];
      expect(s.id).toBe(`builtin-${e.id}`);
      expect(s.id).toBe(builtinSongId(e.id));
      expect(isBuiltinSongId(s.id)).toBe(true);
      expect(s.source).toBe('builtin');
      expect(s.title).toBe(e.title);
      expect(s.artist).toBe(e.artist);
      expect(s.notesText).toBe(e.notesText);
      expect(s.tags).toEqual(e.tags);
      expect(s.difficulty).toBe(e.difficulty);
      expect(s.createdAt).toBe(builtinCreatedAt(i));
      expect(s.updatedAt).toBe(s.createdAt);
      expect(s.originalFileName).toBeUndefined();
    });
    expect(songs[0].createdAt).toBe(BUILTIN_CREATED_AT);
    // Newest first lists the easiest songs first.
    for (let i = 1; i < songs.length; i++) expect(songs[i].createdAt).toBeLessThan(songs[i - 1].createdAt);
  });

  it('returns fresh objects: mutating one result does not affect the next', () => {
    const a = loadBuiltinSongs();
    a[0].notes[0].midi = 1;
    a[0].tags.push('x');
    const b = loadBuiltinSongs();
    expect(b[0].notes[0].midi).not.toBe(1);
    expect(b[0].tags).not.toContain('x');
  });

  it('skips (and logs) an entry that cannot be parsed instead of failing the whole library', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken: BuiltinSong = { ...BUILTIN_SONGS[0], id: 'broken', abc: 'X:1\nT:leeg\nK:C\n' };
    expect(() => buildBuiltinSong(broken, 0)).toThrow();
    BUILTIN_SONGS.push(broken);
    try {
      const loaded = loadBuiltinSongs();
      expect(loaded).toHaveLength(BUILTIN_SONGS.length - 1);
      expect(loaded.some((s) => s.id === 'builtin-broken')).toBe(false);
      expect(err).toHaveBeenCalledTimes(1);
    } finally {
      BUILTIN_SONGS.pop();
    }
  });
});

// ------------------------------------------------------------------ musical structure

describe.each(BUILTIN_SONGS.map((e, i) => [e.id, e, i] as const))('%s', (_, entry, index) => {
  const s = songs[index];
  const { voices } = splitAbc(entry.abc);
  const voiceIds = [...voices.keys()];
  const meter = s.timeSigs[s.timeSigs.length - 1];
  const barLen = barLengthBeats(meter.num, meter.den);

  it('has notes in both hands (exercises: at least one)', () => {
    const r = handNotes(s, 'R').length;
    const l = handNotes(s, 'L').length;
    if (isExercise(entry)) expect(r + l).toBeGreaterThan(0);
    else {
      expect(r).toBeGreaterThan(0);
      expect(l).toBeGreaterThan(0);
    }
  });

  it('voice 1 is the right hand, the bass-clef voices the left hand', () => {
    expect(voiceIds[0]).toBe('1');
    for (const id of voiceIds) {
      const hands = new Set(parseAbc(voiceAbc(entry.abc, id)).notes.map((n) => n.hand));
      expect([...hands]).toEqual([id === '1' ? 'R' : 'L']);
    }
  });

  it('stays within a comfortable piano range (36..96) with valid fingering', () => {
    for (const n of s.notes) {
      expect(n.midi).toBeGreaterThanOrEqual(36);
      expect(n.midi).toBeLessThanOrEqual(96);
      if (n.finger !== undefined) expect([1, 2, 3, 4, 5]).toContain(n.finger);
    }
    // The first note of the right hand always tells the player where to start.
    expect(handNotes(s, 'R')[0].finger).toBeDefined();
  });

  it('explicit fingerings follow the hand: no impossible finger order between connected notes', () => {
    for (const hand of ['R', 'L'] as const) {
      const notes = handNotes(s, hand);
      const perStart = new Map<number, number>();
      for (const x of notes) perStart.set(x.start, (perStart.get(x.start) ?? 0) + 1);
      const line = notes.filter((x) => perStart.get(x.start) === 1); // single notes only, no chords
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        if (a.finger === undefined || b.finger === undefined) continue;
        if (b.start - (a.start + a.dur) > EPS) continue; // a rest gives time to reposition
        const up = b.midi > a.midi;
        const down = b.midi < a.midi;
        // Right hand: higher notes take higher fingers, except thumb-under (to 1) and crossing
        // over the thumb (from 1). The left hand is the mirror image.
        const bad =
          hand === 'R'
            ? (up && b.finger < a.finger && b.finger !== 1) || (down && b.finger > a.finger && a.finger !== 1)
            : (up && b.finger > a.finger && a.finger !== 1) || (down && b.finger < a.finger && b.finger !== 1);
        expect(bad, `${hand} at beat ${a.start}: ${a.midi}(${a.finger}) -> ${b.midi}(${b.finger})`).toBe(false);
      }
    }
  });

  it('uses one meter, with at most a pickup bar before it', () => {
    expect(s.timeSigs.length).toBeLessThanOrEqual(2);
    if (s.timeSigs.length === 2) {
      expect(s.timeSigs[0].beat).toBe(0);
      const pickup = s.timeSigs[1].beat;
      expect(pickup).toBeGreaterThan(0);
      expect(pickup).toBeLessThan(barLen);
    }
    const pickup = s.timeSigs.length === 2 ? s.timeSigs[1].beat : 0;
    // Whole number of full bars after the pickup.
    const bars = (s.lengthBeats - pickup) / barLen;
    expect(Math.abs(bars - Math.round(bars))).toBeLessThan(EPS);
  });

  it('every bar of every voice adds up to the meter; no note crosses a bar line unless tied', () => {
    for (const id of voiceIds) {
      // Without ties, every note must fit inside its own bar.
      const untied = voiceSong(entry.abc, id, stripTies);
      expect(untied.timeSigs, `voice ${id}`).toEqual(s.timeSigs);
      const bars = computeBars(untied.timeSigs, untied.lengthBeats);
      for (const n of untied.notes) {
        const bar = bars.find((b) => n.start >= b.startBeat - EPS && n.start < b.endBeat - EPS);
        expect(bar, `voice ${id} note at ${n.start}`).toBeDefined();
        expect(n.start + n.dur, `voice ${id} note at ${n.start}`).toBeLessThanOrEqual(bar!.endBeat + EPS);
      }
      // Counting rests as notes, every voice lasts exactly as long as the song.
      const full = voiceSong(entry.abc, id, (l) => restsAsNotes(stripTies(l)));
      expect(full.timeSigs, `voice ${id}`).toEqual(s.timeSigs);
      expect(full.lengthBeats, `voice ${id}`).toBe(s.lengthBeats);
      const lastEnd = Math.max(...full.notes.map((n) => n.start + n.dur));
      expect(lastEnd, `voice ${id}`).toBeCloseTo(s.lengthBeats, 6);
    }
  });

  it('the hands never collide on one key (no notes merged or shortened by the importer)', () => {
    const expected = voiceIds.flatMap((id) => voiceSong(entry.abc, id).notes.map(noteKey)).sort();
    expect(s.notes.map(noteKey).sort()).toEqual(expected);
  });

  it('notes start on a 16th-note grid', () => {
    for (const n of s.notes) {
      const q = n.start * 4;
      expect(Math.abs(q - Math.round(q)), `note at ${n.start}`).toBeLessThan(EPS);
    }
  });

  it('has learning sections covering the whole song', () => {
    expect(s.sections.length).toBeGreaterThan(0);
    expect(s.sections[0].startBeat).toBe(0);
    expect(s.sections[s.sections.length - 1].endBeat).toBe(s.lengthBeats);
    for (let i = 1; i < s.sections.length; i++) expect(s.sections[i].startBeat).toBe(s.sections[i - 1].endBeat);
  });

  it('has a tempo and a key', () => {
    expect(s.tempos[0].bpm).toBeGreaterThanOrEqual(40);
    expect(s.tempos[0].bpm).toBeLessThanOrEqual(140);
    expect(s.keySigs.length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ difficulty

describe('difficulty', () => {
  const pieces = songs.filter((s) => !s.tags.includes('oefening'));

  it('increases roughly from Twinkle to the Rondo', () => {
    expect(pieces[0].id).toBe('builtin-twinkle-twinkle');
    expect(pieces[pieces.length - 1].id).toBe('builtin-rondo-alla-turca');
    const d = pieces.map((s) => s.difficulty);
    // A later piece is never more than one level easier than an earlier one.
    for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) expect(d[j], `${pieces[j].id} vs ${pieces[i].id}`).toBeGreaterThanOrEqual(d[i] - 1);
    expect(Math.min(...d)).toBe(pieces[0].difficulty);
    expect(Math.max(...d)).toBe(pieces[pieces.length - 1].difficulty);
    const level = (tag: string) => pieces.filter((s) => s.tags.includes(tag)).map((s) => s.difficulty);
    expect(Math.max(...level('beginner'))).toBeLessThan(Math.min(...level('gemiddeld')));
    expect(Math.max(...level('gemiddeld'))).toBeLessThan(Math.min(...level('gevorderd')));
  });

  it('curated levels agree with the importer estimate within a few levels', () => {
    for (const s of songs) {
      const estimate = estimateDifficulty(s);
      expect(Math.abs(estimate - s.difficulty), `${s.id}: curated ${s.difficulty}, estimated ${estimate}`).toBeLessThanOrEqual(3);
    }
    // The ordering of the extremes holds for the estimate too.
    expect(estimateDifficulty(song('rondo-alla-turca'))).toBeGreaterThan(estimateDifficulty(song('twinkle-twinkle')) + 2);
  });

  it('exercises are the easiest level', () => {
    for (const s of songs.filter((x) => x.tags.includes('oefening'))) expect(s.difficulty).toBe(1);
  });
});

// ------------------------------------------------------------------ melodies (spot checks)

describe('melodies', () => {
  const C4 = 60;
  // Scientific pitch helpers for readability.
  const n = (name: string): number => {
    const m = /^([A-G])(#?)(\d)$/.exec(name)!;
    return (parseInt(m[3], 10) + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1] as 'C'] + (m[2] ? 1 : 0);
  };
  const seq = (names: string) => names.split(/\s+/).map(n);

  it('Twinkle Twinkle: C C G G A A G, F F E E D D C', () => {
    expect(midis(handNotes(song('twinkle-twinkle'), 'R'), 14)).toEqual(seq('C4 C4 G4 G4 A4 A4 G4 F4 F4 E4 E4 D4 D4 C4'));
    expect(n('C4')).toBe(C4);
  });

  it('Vader Jacob: C D E C, C D E C, E F G, then G A G F E C and C G C', () => {
    const r = handNotes(song('vader-jacob'), 'R');
    expect(midis(r, 14)).toEqual(seq('C4 D4 E4 C4 C4 D4 E4 C4 E4 F4 G4 E4 F4 G4'));
    expect(r.slice(14, 20).map((x) => x.midi)).toEqual(seq('G4 A4 G4 F4 E4 C4'));
    expect(r.slice(14, 18).map((x) => x.dur)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(r.slice(26, 29).map((x) => x.midi)).toEqual(seq('C4 G3 C4'));
  });

  it('Ode an die Freude: E E F G G F E D C C D E E. D D', () => {
    const r = handNotes(song('ode-an-die-freude'), 'R');
    expect(midis(r, 15)).toEqual(seq('E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4 D4 D4'));
    expect([r[12].start, r[12].dur, r[13].start, r[13].dur]).toEqual([12, 1.5, 13.5, 0.5]);
    // Bridge: D D E C, D E F E C ... C D G(low).
    expect(r.slice(30, 34).map((x) => x.midi)).toEqual(seq('D4 D4 E4 C4'));
  });

  it('Sinterklaas kapoentje: G G A A G E (twice), F F G G F D, E E F F E C', () => {
    const r = handNotes(song('sinterklaas-kapoentje'), 'R');
    expect(midis(r, 24)).toEqual(seq('G4 G4 A4 A4 G4 E4 G4 G4 A4 A4 G4 E4 F4 F4 G4 G4 F4 D4 E4 E4 F4 F4 E4 C4'));
    // Played twice (repeat).
    expect(r).toHaveLength(48);
    expect(song('sinterklaas-kapoentje').lengthBeats).toBe(32);
  });

  it('Happy Birthday: pickup G. G, then A G C B', () => {
    const r = handNotes(song('happy-birthday'), 'R');
    expect(midis(r, 25)).toEqual(seq('G4 G4 A4 G4 C5 B4 G4 G4 A4 G4 D5 C5 G4 G4 G5 E5 C5 B4 A4 F5 F5 E5 C5 D5 C5'));
    expect([r[0].start, r[0].dur, r[1].start, r[1].dur]).toEqual([0, 0.75, 0.75, 0.25]);
  });

  it('Jingle Bells: E E E, E E E, E G C D E', () => {
    const r = handNotes(song('jingle-bells'), 'R');
    expect(midis(r, 11)).toEqual(seq('E4 E4 E4 E4 E4 E4 E4 G4 C4 D4 E4'));
    expect([r[8].dur, r[9].dur]).toEqual([1.5, 0.5]);
    expect(r[r.length - 1].midi).toBe(C4);
  });

  it('Amazing Grace: D | G B G B A G E D', () => {
    const r = handNotes(song('amazing-grace'), 'R');
    expect(midis(r, 9)).toEqual(seq('D4 G4 B4 G4 B4 A4 G4 E4 D4'));
    expect([r[0].start, r[1].start, r[1].dur]).toEqual([0, 1, 2]);
    // "...wretch like me": the high D is held for five beats (tied over the bar line).
    const highD = r.find((x) => x.midi === n('D5'))!;
    expect(highD.dur).toBe(5);
  });

  it('Greensleeves: A | C D E F E D B G A B C A A G# A B G# E', () => {
    const r = handNotes(song('greensleeves'), 'R');
    expect(midis(r, 19)).toEqual(seq('A4 C5 D5 E5 F5 E5 D5 B4 G4 A4 B4 C5 A4 A4 G#4 A4 B4 G#4 E4'));
    // The refrain starts on a high G after 1 + 16 bars of 3/4.
    const refrain = r.find((x) => x.start === 49)!;
    expect(refrain.midi).toBe(n('G5'));
    expect(r.filter((x) => x.start >= 49).slice(0, 4).map((x) => x.midi)).toEqual(seq('G5 G5 F#5 E5'));
  });

  it('Menuet in G: D G A B C D G G, E C D E F# G G G', () => {
    const r = handNotes(song('menuet-in-g'), 'R');
    expect(midis(r, 16)).toEqual(seq('D5 G4 A4 B4 C5 D5 G4 G4 E5 C5 D5 E5 F#5 G5 G4 G4'));
    expect(midis(handNotes(song('menuet-in-g'), 'L'), 8)).toEqual(seq('G3 A3 B3 C4 B3 A3 G3 D4'));
  });

  it('Für Elise: E D# E D# E B D C A, with the left-hand arpeggios', () => {
    const s = song('fur-elise');
    const r = handNotes(s, 'R');
    expect(midis(r, 12)).toEqual(seq('E5 D#5 E5 D#5 E5 B4 D5 C5 A4 C4 E4 A4'));
    expect([r[0].start, r[0].dur, r[2].start]).toEqual([0, 0.25, 0.5]);
    expect(midis(handNotes(s, 'L'), 6)).toEqual(seq('A2 E3 A3 E2 E3 G#3'));
    expect(s.tempos[0].bpm).toBeCloseTo(63, 6);
    // The theme is played twice before the C-major episode (E. G F E).
    const episode = r.findIndex((x, i) => x.midi === n('E5') && x.dur === 0.75 && r[i + 1]?.midi === n('G4'));
    expect(episode).toBeGreaterThan(0);
    expect(r.slice(episode, episode + 4).map((x) => x.midi)).toEqual(seq('E5 G4 F5 E5'));
    expect(r[r.length - 1].midi).toBe(n('A4'));
  });

  it('Canon in D: the ground bass D A B F# G D G A under F# E D C# B A B C#', () => {
    const s = song('canon-in-d');
    expect(midis(handNotes(s, 'R'), 8)).toEqual(seq('F#5 E5 D5 C#5 B4 A4 B4 C#5'));
    const l = handNotes(s, 'L');
    expect(midis(l, 8)).toEqual(seq('D3 A2 B2 F#2 G2 D2 G2 A2'));
    // The ground repeats every four bars.
    expect(midis(l.slice(8), 8)).toEqual(seq('D3 A2 B2 F#2 G2 D2 G2 A2'));
  });

  it('Prelude in C: held C-E in the left hand, G C E twice in the right hand', () => {
    const s = song('prelude-in-c');
    expect(midis(handNotes(s, 'R'), 6)).toEqual(seq('G4 C5 E5 G4 C5 E5'));
    expect(handNotes(s, 'R')[0].start).toBe(0.5);
    const l = handNotes(s, 'L');
    expect(l.slice(0, 2).map((x) => [x.midi, x.start, x.dur])).toEqual([
      [C4, 0, 2],
      [n('E4'), 0.25, 1.75],
    ]);
    // Bar 10: D7 chord over a low D (D3 A3 | D4 F#4 C5).
    const bar10 = s.notes.filter((x) => x.start >= 36 && x.start < 38).map((x) => x.midi);
    expect(new Set(bar10)).toEqual(new Set(seq('D3 A3 D4 F#4 C5')));
    expect(s.lengthBeats).toBe(44);
  });

  it('Gymnopédie: four bars of introduction, then F# A G F# C# B C# D A F#', () => {
    const s = song('gymnopedie-1');
    const r = handNotes(s, 'R');
    expect(midis(r, 10)).toEqual(seq('F#5 A5 G5 F#5 C#5 B4 C#5 D5 A4 F#4'));
    expect(r[0].start).toBe(13);
    expect(r[r.length - 1].dur).toBe(12);
    const l = handNotes(s, 'L');
    expect(l.slice(0, 4).map((x) => [x.midi, x.start])).toEqual([
      [n('G2'), 0],
      [n('B3'), 1],
      [n('D4'), 1],
      [n('F#4'), 1],
    ]);
  });

  it('Rondo alla turca: B A G# A C, D C B C E, F E D# E, B A G# A B A G# A C', () => {
    const r = handNotes(song('rondo-alla-turca'), 'R');
    expect(midis(r, 23)).toEqual(seq('B4 A4 G#4 A4 C5 D5 C5 B4 C5 E5 F5 E5 D#5 E5 B5 A5 G#5 A5 B5 A5 G#5 A5 C6'));
    expect(r[0].dur).toBe(0.25);
    expect(r[r.length - 1].midi).toBe(n('A4'));
  });

  it('exercises: C major scale and five-finger exercise', () => {
    expect(midis(handNotes(song('c-majeur-toonladder'), 'R'), 15)).toEqual(seq('C4 D4 E4 F4 G4 A4 B4 C5 B4 A4 G4 F4 E4 D4 C4'));
    expect(handNotes(song('c-majeur-toonladder'), 'R').slice(0, 8).map((x) => x.finger)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
    expect(handNotes(song('c-majeur-toonladder'), 'L').slice(0, 8).map((x) => x.finger)).toEqual([5, 4, 3, 2, 1, 3, 2, 1]);
    expect(midis(handNotes(song('vijfvingeroefening'), 'R'), 10)).toEqual(seq('C4 D4 E4 F4 G4 G4 F4 E4 D4 C4'));
    expect(midis(handNotes(song('vijfvingeroefening'), 'L'), 10)).toEqual(seq('C3 D3 E3 F3 G3 G3 F3 E3 D3 C3'));
  });
});

describe('keys and meters', () => {
  const cases: [string, number, 'major' | 'minor', string][] = [
    ['twinkle-twinkle', 0, 'major', '4/4'],
    ['vader-jacob', 0, 'major', '4/4'],
    ['ode-an-die-freude', 0, 'major', '4/4'],
    ['sinterklaas-kapoentje', 0, 'major', '2/4'],
    ['happy-birthday', 0, 'major', '3/4'],
    ['jingle-bells', 0, 'major', '4/4'],
    ['amazing-grace', 1, 'major', '3/4'],
    ['greensleeves', 0, 'minor', '3/4'],
    ['menuet-in-g', 1, 'major', '3/4'],
    ['fur-elise', 0, 'minor', '3/8'],
    ['canon-in-d', 2, 'major', '4/4'],
    ['prelude-in-c', 0, 'major', '4/4'],
    ['gymnopedie-1', 2, 'major', '3/4'],
    ['rondo-alla-turca', 0, 'minor', '2/4'],
    ['c-majeur-toonladder', 0, 'major', '4/4'],
    ['vijfvingeroefening', 0, 'major', '4/4'],
  ];

  it('covers every song', () => {
    expect(cases.map((c) => c[0]).sort()).toEqual(BUILTIN_SONGS.map((e) => e.id).sort());
  });

  it.each(cases)('%s is in fifths=%i %s, %s', (slug, fifths, mode, meter) => {
    const s = song(slug);
    expect(s.keySigs).toEqual([{ beat: 0, fifths, mode }]);
    const ts = s.timeSigs[s.timeSigs.length - 1];
    expect(`${ts.num}/${ts.den}`).toBe(meter);
  });
});
