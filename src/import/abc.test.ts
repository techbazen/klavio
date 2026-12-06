import { describe, expect, it } from 'vitest';
import { parseAbc, parseKeyField, parseMeter, parseTempo, parseUnitLength } from './abc';
import { ImportError } from './errors';

const tune = (body: string, header = 'X:1\nT:Test\nM:4/4\nL:1/8\nK:C') => `${header}\n${body}\n`;

/** [midi, start, dur] sorted by start then pitch. */
function seq(text: string): number[][] {
  const d = parseAbc(text);
  return [...d.notes].sort((a, b) => a.start - b.start || a.midi - b.midi).map((n) => [n.midi, n.start, n.dur]);
}
const midis = (text: string) => seq(text).map((x) => x[0]);
const starts = (text: string) => seq(text).map((x) => x[1]);

describe('ABC field parsers', () => {
  it('parses meters', () => {
    expect(parseMeter('6/8')).toEqual({ num: 6, den: 8 });
    expect(parseMeter('C')).toEqual({ num: 4, den: 4 });
    expect(parseMeter('C|')).toEqual({ num: 2, den: 2 });
    expect(parseMeter('(2+3)/8')).toEqual({ num: 5, den: 8 });
    expect(parseMeter('none')).toBeNull();
    expect(parseMeter('abc')).toBeUndefined();
  });
  it('parses unit lengths', () => {
    expect(parseUnitLength('1/8')).toBe(0.5);
    expect(parseUnitLength('1/16')).toBe(0.25);
    expect(parseUnitLength('1/4')).toBe(1);
    expect(parseUnitLength('x')).toBeNull();
  });
  it('parses tempos into quarter notes per minute', () => {
    expect(parseTempo('1/4=120', 0.5)).toBe(120);
    expect(parseTempo('120', 0.5)).toBe(120);
    expect(parseTempo('3/8=60', 0.5)).toBe(90);
    expect(parseTempo('1/2=60', 0.5)).toBe(120);
    expect(parseTempo('"Allegro" 1/4=132', 0.5)).toBe(132);
    expect(parseTempo('1/4 3/8=40', 0.5)).toBe(100);
    expect(parseTempo('C=100', 0.5)).toBe(50);
    expect(parseTempo('"Andante"', 0.5)).toBe(85);
    expect(parseTempo('', 0.5)).toBeNull();
  });
  it('parses keys with modes and explicit accidentals', () => {
    const k = (v: string) => parseKeyField(v).key;
    expect(k('C')).toMatchObject({ fifths: 0, mode: 'major' });
    expect(k('G')).toMatchObject({ fifths: 1, mode: 'major' });
    expect(k('Am')).toMatchObject({ fifths: 0, mode: 'minor' });
    expect(k('A minor')).toMatchObject({ fifths: 0, mode: 'minor' });
    expect(k('F#m')).toMatchObject({ fifths: 3, mode: 'minor' });
    expect(k('Bb')).toMatchObject({ fifths: -2, mode: 'major' });
    expect(k('Ebmaj')).toMatchObject({ fifths: -3, mode: 'major' });
    expect(k('Dmix')).toMatchObject({ fifths: 1 });
    expect(k('D Mixolydian')).toMatchObject({ fifths: 1 });
    expect(k('Ador')).toMatchObject({ fifths: 1 });
    expect(k('Ephr')).toMatchObject({ fifths: 0 });
    expect(k('Flyd')).toMatchObject({ fifths: 0 });
    expect(k('Bloc')).toMatchObject({ fifths: 0 });
    expect(k('Dmix')!.mode).toBeUndefined();
    expect(k('D =c')!.acc.C).toBe(0);
    expect(k('D =c')!.acc.F).toBe(1);
    expect(k('C ^f _b')!.acc).toMatchObject({ F: 1, B: -1, C: 0 });
    expect(k('D exp ^f')!.acc).toMatchObject({ F: 1, C: 0 });
    expect(parseKeyField('G clef=bass').props.clef).toBe('bass');
    expect(parseKeyField('clef=bass').key).toBeNull();
    expect(parseKeyField('bass').props.clef).toBe('bass');
    expect(parseKeyField('none').none).toBe(true);
  });
});

describe('parseAbc: header', () => {
  it('reads title, composer, meter, unit, tempo and key', () => {
    const d = parseAbc('X:1\nT:Twinkle\nT:subtitle\nC:Traditional\nM:3/4\nL:1/4\nQ:1/4=100\nK:G\nGAB|\n', 'x.abc');
    expect(d.title).toBe('Twinkle');
    expect(d.artist).toBe('Traditional');
    expect(d.source).toBe('abc');
    expect(d.tempos).toEqual([{ beat: 0, bpm: 100 }]);
    expect(d.timeSigs).toEqual([{ beat: 0, num: 3, den: 4 }]);
    expect(d.keySigs).toEqual([{ beat: 0, fifths: 1, mode: 'major' }]);
    expect(d.notes.map((n) => [n.midi, n.start, n.dur])).toEqual([
      [67, 0, 1],
      [69, 1, 1],
      [71, 2, 1],
    ]);
    expect(d.originalFileName).toBe('x.abc');
  });

  it('uses the default unit length from the meter (1/8 for >= 3/4, else 1/16)', () => {
    expect(seq('X:1\nM:4/4\nK:C\nC\n')[0][2]).toBe(0.5);
    expect(seq('X:1\nM:3/4\nK:C\nC\n')[0][2]).toBe(0.5);
    expect(seq('X:1\nM:2/4\nK:C\nC\n')[0][2]).toBe(0.25);
    expect(seq('X:1\nK:C\nC\n')[0][2]).toBe(0.5);
  });

  it('M:C and M:C| give 4/4 and 2/2', () => {
    expect(parseAbc('X:1\nM:C\nL:1/4\nK:C\nCDEF|\n').timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
    expect(parseAbc('X:1\nM:C|\nL:1/4\nK:C\nCDEF|\n').timeSigs).toEqual([
      { beat: 0, num: 2, den: 2 },
    ]);
  });

  it('Q forms: 1/4=120, 120 and 3/8=60', () => {
    expect(parseAbc('X:1\nQ:1/4=120\nK:C\nC\n').tempos).toEqual([{ beat: 0, bpm: 120 }]);
    expect(parseAbc('X:1\nQ:120\nK:C\nC\n').tempos).toEqual([{ beat: 0, bpm: 120 }]);
    expect(parseAbc('X:1\nM:6/8\nQ:3/8=60\nK:C\nCDE\n').tempos).toEqual([{ beat: 0, bpm: 90 }]);
  });

  it('falls back to the file name for the title and only reads the first tune', () => {
    const d = parseAbc('X:1\nK:C\nC\n\nX:2\nT:Second\nK:C\nDEFG\n', 'my_tune.abc');
    expect(d.title).toBe('my tune');
    expect(d.notes.length).toBe(1);
  });
});

describe('parseAbc: notes', () => {
  it('octave marks', () => {
    expect(midis(tune("C, C c c' c'' C,, B,"))).toEqual([48, 60, 72, 84, 96, 36, 59]);
  });

  it('lengths: 2, /2, /, //, 3/2, 3/', () => {
    expect(seq(tune('C2 D/2 E/ F// G3/2 A3/')).map((x) => x[2])).toEqual([1, 0.25, 0.25, 0.125, 0.75, 0.75]);
  });

  it('accidentals ^ ^^ _ __ = and bar-scoped persistence per pitch and octave', () => {
    expect(midis(tune('^C ^^D _E __B ='))).toEqual([61, 64, 63, 69]);
    // ^F persists for F in the same octave until the bar line, not for f an octave higher
    expect(midis(tune('^F F f | F'))).toEqual([66, 66, 77, 65]);
    // natural cancels the key signature for the rest of the bar
    expect(midis('X:1\nL:1/8\nK:G\nF =F F | F\n')).toEqual([66, 65, 65, 66]);
  });

  it('key signatures apply to all octaves', () => {
    expect(midis('X:1\nL:1/8\nK:D\nF c f C\n')).toEqual([66, 73, 78, 61]);
    expect(midis('X:1\nL:1/8\nK:Bb\nB e b\n')).toEqual([70, 75, 82]);
  });

  it('modes and explicit key accidentals', () => {
    expect(midis('X:1\nK:Dmix\nF c\n')).toEqual([66, 72]);
    expect(midis('X:1\nK:Ador\nF c\n')).toEqual([66, 72]);
    expect(midis('X:1\nK:D =c\nF c\n')).toEqual([66, 72]);
    expect(midis('X:1\nK:C ^f _b\nF B\n')).toEqual([66, 70]);
  });

  it('rests z and x take time', () => {
    expect(starts(tune('C z D x2 E'))).toEqual([0, 1, 2.5]);
  });

  it('multi-measure rests Z and Z4 fill whole bars', () => {
    const s = seq(tune('Z | C8 | Z4 | D8 |'));
    expect(s.map((x) => x[1])).toEqual([4, 24]);
    expect(seq('X:1\nM:3/4\nL:1/4\nK:C\nZ2|C3|\n')[0][1]).toBe(6);
  });

  it('chords with lengths and per-note lengths', () => {
    expect(seq(tune('[CEG]2 [ce]/ d'))).toEqual([
      [60, 0, 1],
      [64, 0, 1],
      [67, 0, 1],
      [72, 1, 0.25],
      [76, 1, 0.25],
      [74, 1.25, 0.5],
    ]);
    // chord duration follows its first note; other notes keep their own length
    expect(seq(tune('[C2E4] F'))).toEqual([
      [60, 0, 1],
      [64, 0, 2],
      [65, 1, 0.5],
    ]);
  });

  it('broken rhythm > >> < <<', () => {
    expect(seq(tune('A>B c<d e>>f g<<a')).map((x) => x[2])).toEqual([0.75, 0.25, 0.25, 0.75, 0.875, 0.125, 0.125, 0.875]);
  });

  it('ties merge notes, also across bar lines and keep an altered pitch', () => {
    expect(seq(tune('C4- C4 D'))).toEqual([
      [60, 0, 4],
      [62, 4, 0.5],
    ]);
    expect(seq(tune('^F8- | F2 F2'))).toEqual([
      [66, 0, 5],
      [65, 5, 1],
    ]);
    expect(seq(tune('[CE]2- [CE]2'))).toEqual([
      [60, 0, 2],
      [64, 0, 2],
    ]);
  });

  it('tuplets (3abc, (3:2:4 and (5', () => {
    const t = seq(tune('(3CDE F2'));
    expect(t.map((x) => x[1])).toEqual([0, 1 / 3, 2 / 3, 1].map((v) => expect.closeTo(v, 6)));
    const p = seq(tune('(3:2:4CDEF G'));
    expect(p.map((x) => x[2])).toEqual([1 / 3, 1 / 3, 1 / 3, 1 / 3, 0.5].map((v) => expect.closeTo(v, 6)));
    const q = seq('X:1\nM:4/4\nL:1/8\nK:C\n(5CDEFG A\n');
    expect(q[5][1]).toBeCloseTo(1); // 5 in the time of 2 eighths
    const compound = seq('X:1\nM:6/8\nL:1/8\nK:C\n(5CDEFG A\n');
    expect(compound[5][1]).toBeCloseTo(1.5); // 5 in the time of 3 in compound meter
  });

  it('skips grace notes, chord symbols, annotations and decorations', () => {
    expect(seq(tune('{ga}"Am"C "^above"D !trill!E +fermata+F ~G .A Hc'))).toEqual(
      [60, 62, 64, 65, 67, 69, 72].map((m, i) => [m, i * 0.5, 0.5]),
    );
  });

  it('finger decorations !1!..!5! (also inside chords)', () => {
    const d = parseAbc(tune('!1!C !3!E [!1!C!3!E!5!G] !2![DF]'));
    const f = [...d.notes].sort((a, b) => a.start - b.start || a.midi - b.midi).map((n) => n.finger ?? null);
    expect(f).toEqual([1, 3, 1, 3, 5, 2, null]);
  });

  it('dynamics decorations set the velocity', () => {
    const d = parseAbc(tune('C !p! D !ff! E'));
    const v = [...d.notes].sort((a, b) => a.start - b.start).map((n) => n.vel);
    expect(v[0]).toBeCloseTo(0.7);
    expect(v[1]).toBeCloseTo(0.32 + 0.11); // p
    expect(v[2]).toBeCloseTo(0.88);
  });

  it('comments, %% directives, line continuation and lyrics are ignored', () => {
    const text = 'X:1\nT:T\n%%MIDI program 1\nL:1/8\nK:C % key\nC D \\\nE F | % comment\nw: one two three four\nW: words\nG A|\n';
    expect(midis(text)).toEqual([60, 62, 64, 65, 67, 69]);
  });
});

describe('parseAbc: bars and repeats', () => {
  it('bar line variants do not create empty bars', () => {
    const t = tune('[| C8 || D8 |] E8 | F8 |\n| G8 |]');
    expect(starts(t)).toEqual([0, 4, 8, 12, 16]);
  });

  it('expands |: :| repeats', () => {
    expect(midis(tune('C8 |: D8 | E8 :| F8 |]'))).toEqual([60, 62, 64, 62, 64, 65]);
  });

  it('repeats from the start when there is no |:', () => {
    expect(midis(tune('C8 | D8 :| E8'))).toEqual([60, 62, 60, 62, 64]);
  });

  it(':: and :|: join two repeated sections', () => {
    expect(midis(tune('|: C8 :: D8 :|'))).toEqual([60, 60, 62, 62]);
    expect(midis(tune('|: C8 :|: D8 :|'))).toEqual([60, 60, 62, 62]);
  });

  it('first and second endings with |1 :|2', () => {
    expect(midis(tune('|: C8 |1 D8 :|2 E8 || F8 |]'))).toEqual([60, 62, 60, 64, 65]);
  });

  it('first and second endings with [1 [2', () => {
    expect(midis(tune('|: C8 | [1 D8 :| [2 E8 |] F8'))).toEqual([60, 62, 60, 64, 65]);
  });

  it('multi-bar first ending', () => {
    expect(midis(tune('|: C8 |1 D8 | E8 :|2 F8 |]'))).toEqual([60, 62, 64, 60, 65]);
  });

  it('pickup bar gives an irregular first bar', () => {
    const d = parseAbc('X:1\nM:3/4\nL:1/4\nK:G\nD | G B d | g3 |]\n');
    expect(d.timeSigs).toEqual([
      { beat: 0, num: 1, den: 4 },
      { beat: 1, num: 3, den: 4 },
    ]);
    expect(d.notes.map((n) => n.start)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('parseAbc: inline fields and voices', () => {
  it('inline [K:] [M:] [L:] [Q:]', () => {
    const d = parseAbc('X:1\nM:4/4\nL:1/8\nQ:1/4=100\nK:C\nF8 | [K:G] F8 | [M:3/4][L:1/4] C3 | [Q:1/4=60] D3 |\n');
    expect(d.notes.map((n) => [n.midi, n.start, n.dur])).toEqual([
      [65, 0, 4],
      [66, 4, 4],
      [60, 8, 3],
      [62, 11, 3],
    ]);
    expect(d.keySigs).toEqual([
      { beat: 0, fifths: 0, mode: 'major' },
      { beat: 4, fifths: 1, mode: 'major' },
    ]);
    expect(d.timeSigs).toEqual([
      { beat: 0, num: 4, den: 4 },
      { beat: 8, num: 3, den: 4 },
    ]);
    expect(d.tempos).toEqual([
      { beat: 0, bpm: 100 },
      { beat: 11, bpm: 60 },
    ]);
  });

  it('body field lines K: and M: apply from where they appear', () => {
    const d = parseAbc('X:1\nL:1/4\nK:C\nFFFF|\nK:D\nFFFF|\nM:3/4\nCCC|\n');
    expect(d.notes.map((n) => n.midi)).toEqual([65, 65, 65, 65, 66, 66, 66, 66, 61, 61, 61]); // C is C# in D major
    expect(d.timeSigs).toEqual([
      { beat: 0, num: 4, den: 4 },
      { beat: 8, num: 3, den: 4 },
    ]);
  });

  it('two voices: first right hand, second left; voices run in parallel', () => {
    const d = parseAbc('X:1\nM:4/4\nL:1/4\nK:C\nV:1\nc d e f|g4|\nV:2\nC,4|G,,4|\n');
    const r = d.notes.filter((n) => n.hand === 'R').map((n) => [n.midi, n.start]);
    const l = d.notes.filter((n) => n.hand === 'L').map((n) => [n.midi, n.start]);
    expect(r).toEqual([
      [72, 0],
      [74, 1],
      [76, 2],
      [77, 3],
      [79, 4],
    ]);
    expect(l).toEqual([
      [48, 0],
      [43, 4],
    ]);
  });

  it('V: with clef=bass or a left-hand name is the left hand, whatever the order', () => {
    const d = parseAbc('X:1\nL:1/4\nV:B clef=bass\nV:T name="Melody"\nK:C\n[V:B] C,4|\n[V:T] c4|\n');
    expect(d.notes.find((n) => n.midi === 48)!.hand).toBe('L');
    expect(d.notes.find((n) => n.midi === 72)!.hand).toBe('R');
    const e = parseAbc('X:1\nL:1/4\nK:C\nV:LH\nc4|\nV:RH\nC4|\n');
    expect(e.notes.find((n) => n.midi === 72)!.hand).toBe('L');
    expect(e.notes.find((n) => n.midi === 60)!.hand).toBe('R');
    const f = parseAbc('X:1\nL:1/4\nK:C\nV:1 name="Links"\nc4|\nV:2\nC4|\n');
    expect(f.notes.find((n) => n.midi === 72)!.hand).toBe('L');
    expect(f.notes.find((n) => n.midi === 60)!.hand).toBe('R');
  });

  it('a single voice is the right hand, or the left hand with a bass clef', () => {
    expect(new Set(parseAbc('X:1\nK:C\nC,D,EF|\n').notes.map((n) => n.hand))).toEqual(new Set(['R']));
    expect(new Set(parseAbc('X:1\nK:C clef=bass\nC,D,EF|\n').notes.map((n) => n.hand))).toEqual(new Set(['L']));
  });

  it('repeats in multi-voice music stay aligned', () => {
    const d = parseAbc('X:1\nL:1/4\nK:C\nV:1\n|: c4 :| d4 |]\nV:2\n|: C4 :| D4 |]\n');
    const pairs = [...d.notes].sort((a, b) => a.start - b.start || a.midi - b.midi).map((n) => [n.midi, n.start]);
    expect(pairs).toEqual([
      [60, 0],
      [72, 0],
      [60, 4],
      [72, 4],
      [62, 8],
      [74, 8],
    ]);
  });

  it('voice overlay & starts a second layer at the bar start', () => {
    expect(seq('X:1\nL:1/4\nK:C\nc d e f & C4 | g4 |\n')).toEqual([
      [60, 0, 4],
      [72, 0, 1],
      [74, 1, 1],
      [76, 2, 1],
      [77, 3, 1],
      [79, 4, 4],
    ]);
  });
});

describe('parseAbc: errors', () => {
  it('throws ImportError for empty input and text without music', () => {
    expect(() => parseAbc('')).toThrow(ImportError);
    expect(() => parseAbc('hello world')).toThrow(ImportError);
    expect(() => parseAbc('X:1\nT:Only header\nK:C\n')).toThrow(/No playable notes/);
    expect(() => parseAbc('X:1\nK:C\nz4 | Z |\n')).toThrow(ImportError);
  });

  it('accepts a header-less snippet of music but not arbitrary text', () => {
    expect(seq('C D E F | G2 G2 |')).toEqual([
      [60, 0, 0.5],
      [62, 0.5, 0.5],
      [64, 1, 0.5],
      [65, 1.5, 0.5],
      [67, 2, 1],
      [67, 3, 1],
    ]);
    expect(() => parseAbc('just some words')).toThrow(ImportError);
  });

  it('is lenient about a missing K: line', () => {
    expect(midis('X:1\nT:No key\nCDE\n')).toEqual([60, 62, 64]);
  });
});
