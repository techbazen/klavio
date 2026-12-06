// @vitest-environment jsdom
/**
 * Regression tests from the adversarial review of the import module. Each block pins down a
 * bug that was found (and fixed) so it cannot come back.
 */
import { Midi } from '@tonejs/midi';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { SongDraft } from '../core/contracts';
import type { Hand } from '../core/types';
import { parseAbc } from './abc';
import { finalizeSong, simplifyArrangement } from './analyze';
import { ImportError } from './errors';
import { splitHands } from './handSplit';
import { detectFormat, importBytes } from './index';
import { parseMidi } from './midi';
import { extractMxlScore, MAX_MXL_UNPACKED_BYTES, parseMusicXml } from './musicxml';
import { expandRepeats, type RepeatMeasure } from './repeats';
import { decodeByteString, isPlaceholderTitle } from './util';

type DN = SongDraft['notes'][number];
const nt = (midi: number, start: number, dur: number, hand: Hand = 'R'): DN => ({ midi, start, dur, hand, vel: 0.7 });
const sorted = <T extends { start: number; midi: number }>(xs: readonly T[]) => [...xs].sort((a, b) => a.start - b.start || a.midi - b.midi);

// ------------------------------------------------------------------ tuplet drift

/** One part, 4/4, every beat a triplet of eighths (C E G), `bars` bars long. */
function tripletScore(bars: number, divisions: number): string {
  const trip = (step: string) =>
    `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${divisions / 3}</duration><voice>1</voice>` +
    '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>';
  let measures = '';
  for (let b = 0; b < bars; b++) {
    let body = b === 0 ? `<attributes><divisions>${divisions}</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>` : '';
    for (let k = 0; k < 4; k++) body += trip('C') + trip('E') + trip('G');
    measures += `<measure number="${b + 1}">${body}</measure>`;
  }
  return `<score-partwise><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
}

describe('tuplets do not drift off the beat grid', () => {
  it('MusicXML: triplets keep every downbeat exactly on the bar line', () => {
    for (const divisions of [3, 6, 12]) {
      const d = parseMusicXml(tripletScore(64, divisions));
      const cs = sorted(d.notes).filter((n) => n.midi === 60);
      expect(cs.length).toBe(64 * 4);
      cs.forEach((n, i) => expect(n.start).toBe(i)); // exact: C falls on every beat
      expect(d.timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
    }
  });

  it('MusicXML: the first note of every section belongs to that section', () => {
    const s = finalizeSong(parseMusicXml(tripletScore(32, 3)), { id: 'x', now: 0 });
    expect(s.sections.length).toBeGreaterThan(1);
    for (const sec of s.sections) {
      expect(s.notes.some((n) => n.start === sec.startBeat && n.midi === 60)).toBe(true);
    }
  });

  it('ABC: triplets keep every downbeat exactly on the bar line', () => {
    const bar = '(3CEG (3CEG (3CEG (3CEG';
    const d = parseAbc(`X:1\nM:4/4\nL:1/8\nK:C\n${Array(64).fill(bar).join('|')}|]\n`);
    const cs = sorted(d.notes).filter((n) => n.midi === 60);
    expect(cs.length).toBe(64 * 4);
    cs.forEach((n, i) => expect(n.start).toBe(i));
    expect(d.timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
  });

  it('ABC: quintuplets and septuplets add up to whole beats', () => {
    // (5:4 = five sixteenths in the time of four; (7:4 = seven in the time of four.
    const bar = '(5:4CDEFG (7:4ABcdefg';
    const d = parseAbc(`X:1\nM:2/4\nL:1/16\nK:C\n${Array(40).fill(bar).join('|')}|c8|]\n`);
    const last = sorted(d.notes)[d.notes.length - 1];
    expect(last.midi).toBe(72);
    expect(last.start).toBe(80);
    const cs = sorted(d.notes).filter((n) => n.midi === 60);
    cs.forEach((n, i) => expect(n.start).toBe(2 * i));
    expect(d.timeSigs).toEqual([{ beat: 0, num: 2, den: 4 }]);
  });
});

// ------------------------------------------------------------------ skyline with legato overlap

describe('simplifyArrangement keeps a legato (overlapping) melody', () => {
  it('a descending melody with slightly overlapping notes loses no notes', () => {
    // Typical of performed MIDI / recordings: each note is released just after the next one starts.
    const s = finalizeSong(
      { title: 't', source: 'midi', notes: [nt(76, 0, 1.1), nt(74, 1, 1.1), nt(72, 2, 1.1), nt(71, 3, 1), nt(48, 0, 4, 'L')] },
      { id: 'x', now: 0 },
    );
    for (const level of ['easy', 'medium'] as const) {
      const r = simplifyArrangement(s, level).notes.filter((n) => n.hand === 'R');
      expect(r.map((n) => [n.midi, n.start, n.dur])).toEqual([
        [76, 0, 1],
        [74, 1, 1],
        [72, 2, 1],
        [71, 3, 1],
      ]);
    }
  });

  it('fast legato sixteenths with heavy overlap stay complete', () => {
    const notes: DN[] = [];
    const line = [84, 83, 81, 79, 77, 76, 74, 72];
    line.forEach((m, i) => notes.push(nt(m, i * 0.25, 0.4)));
    const s = finalizeSong({ title: 't', source: 'midi', notes }, { id: 'x', now: 0 });
    expect(simplifyArrangement(s, 'easy').notes.map((n) => n.midi)).toEqual(line);
  });

  it('still drops inner-voice notes that sit under a held melody note', () => {
    const s = finalizeSong(
      { title: 't', source: 'midi', notes: [nt(76, 0, 2), nt(67, 0.5, 0.5), nt(69, 1, 0.5), nt(67, 1.5, 0.5), nt(77, 2, 2)] },
      { id: 'x', now: 0 },
    );
    expect(simplifyArrangement(s, 'easy').notes.map((n) => [n.midi, n.start])).toEqual([
      [76, 0],
      [77, 2],
    ]);
  });
});

// ------------------------------------------------------------------ ABC tune boundaries

describe('ABC: a blank line ends the tune (ABC 2.1 §2.2)', () => {
  it('free text after the tune is not read as music', () => {
    const d = parseAbc('X:1\nT:A\nL:1/4\nK:C\nCDEF|]\n\nThis tune is great, by the way.\nLearn it slowly!\n');
    expect(sorted(d.notes).map((n) => n.midi)).toEqual([60, 62, 64, 65]);
  });

  it('music that continues after a blank line is still read (lenient for typed input)', () => {
    const d = parseAbc('X:1\nT:A\nL:1/4\nK:C\nCDEF|\n\nGABc|]\n');
    expect(sorted(d.notes).map((n) => n.midi)).toEqual([60, 62, 64, 65, 67, 69, 71, 72]);
  });

  it('a comment-only line is not a blank line', () => {
    const d = parseAbc('X:1\nT:A\nL:1/4\nK:C\nCDEF|\n% second line\nGABc|]\n\nNotes: by ear\n');
    expect(d.notes.length).toBe(8);
  });

  it('voices and lyrics after a blank line are kept', () => {
    const d = parseAbc('X:1\nL:1/4\nM:2/4\nK:C\nV:1\nc d|e f|\n\nV:2 clef=bass\nC, D,|E, F,|\nw: la la la la\n');
    expect(d.notes.filter((n) => n.hand === 'L').length).toBe(4);
    expect(d.notes.filter((n) => n.hand === 'R').length).toBe(4);
  });
});

// ------------------------------------------------------------------ volta brackets without repeats

describe('repeat expansion: endings without a backward repeat', () => {
  const m = (o: Partial<RepeatMeasure> = {}): RepeatMeasure => ({ forward: false, backwardTimes: 0, ending: null, endingId: null, ...o });

  it('plays every bracket when no repeat sign jumps back (D.C./D.S. layouts are not expanded)', () => {
    // A |1 B |2 C | D  (the jump back is a D.C. instruction we do not expand)
    const ms = [m(), m({ ending: [1], endingId: 1 }), m({ ending: [2], endingId: 2 }), m()];
    expect(expandRepeats(ms)).toEqual([0, 1, 2, 3]);
  });

  it('a multi-measure bracket entered by falling through is played completely', () => {
    const ms = [m(), m({ ending: [1], endingId: 1 }), m({ ending: [2], endingId: 2 }), m({ ending: [2], endingId: 2 }), m()];
    expect(expandRepeats(ms)).toEqual([0, 1, 2, 3, 4]);
  });

  it('normal 1st/2nd endings are unchanged', () => {
    const ms = [m({ forward: true }), m({ ending: [1], endingId: 1, backwardTimes: 2 }), m({ ending: [2], endingId: 2 }), m()];
    expect(expandRepeats(ms)).toEqual([0, 1, 0, 2, 3]);
    const three = [
      m({ forward: true }),
      m({ ending: [1], endingId: 1, backwardTimes: 2 }),
      m({ ending: [2], endingId: 2, backwardTimes: 2 }),
      m({ ending: [3], endingId: 3 }),
    ];
    expect(expandRepeats(three)).toEqual([0, 1, 0, 2, 0, 3]);
  });

  it('does not fall through into a bracket that starts a new repeat group', () => {
    // |: A |1 B :|2 C | D |1 E :|2 F  -- the [1] after [2] begins a new group: never jump back to A again.
    const ms = [
      m({ forward: true }),
      m({ ending: [1], endingId: 1, backwardTimes: 2 }),
      m({ ending: [2], endingId: 2 }),
      m({ ending: [2], endingId: 2 }),
      m({ ending: [1], endingId: 3, backwardTimes: 2 }),
      m({ ending: [2], endingId: 4 }),
    ];
    const order = expandRepeats(ms);
    expect(order.filter((x) => x === 0).length).toBe(2);
    expect(order.slice(0, 5)).toEqual([0, 1, 0, 2, 3]);
    expect(order[order.length - 1]).toBe(5);
  });

  it('ABC: |1 ... |2 ... without :| keeps the second ending', () => {
    const d = parseAbc('X:1\nL:1/4\nM:2/4\nK:C\nC D |1 E F |2 G A |]\n');
    expect(sorted(d.notes).map((n) => n.midi)).toEqual([60, 62, 64, 65, 67, 69]);
  });
});

// ------------------------------------------------------------------ hand split robustness

describe('splitHands stays fast with long-held notes', () => {
  it('splits 6000 notes that are all held to the end in well under a second', () => {
    const N = 6000;
    const notes = Array.from({ length: N }, (_, i) => ({ midi: 40 + ((i * 7) % 48), start: i * 0.25, dur: (N - i) * 0.25 + 1 }));
    const t0 = performance.now();
    const out = splitHands(notes);
    expect(out.length).toBe(N);
    expect(performance.now() - t0).toBeLessThan(600);
  });
});

// ------------------------------------------------------------------ .mxl / MuseScore files

describe('compressed files', () => {
  it('refuses an .mxl whose score would unpack to an absurd size (zip bomb)', () => {
    // 4 MB of zeros compresses to a few kB; checked against a 1 MB limit to keep the test fast.
    const zip = zipSync({ 'score.xml': new Uint8Array(4 * 1024 * 1024) });
    expect(zip.length).toBeLessThan(64 * 1024);
    let err: unknown;
    try {
      extractMxlScore(zip, 1024 * 1024);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ImportError);
    expect((err as ImportError).messageEn).toMatch(/too large/i);
    expect(MAX_MXL_UNPACKED_BYTES).toBeGreaterThanOrEqual(50 * 1024 * 1024);
  });

  it('gives a MuseScore-specific hint for .mscz archives and .mscx files', async () => {
    const mscz = zipSync({
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="song.mscx"/></rootfiles></container>'),
      'song.mscx': strToU8('<museScore version="4.00"><Score/></museScore>'),
      'Thumbnails/settings.xml': strToU8('<settings/>'),
    });
    await expect(importBytes('song.mscz', mscz)).rejects.toThrow(/MuseScore/);
    const mscx = strToU8('<?xml version="1.0"?>\n<museScore version="3.02"><Score/></museScore>');
    await expect(importBytes('song.mscx', mscx)).rejects.toThrow(/MuseScore/);
    expect(detectFormat('song.mscz', mscz)).toBe('mxl');
  });
});

// ------------------------------------------------------------------ text encoding and titles

describe('MIDI text meta events', () => {
  /** @tonejs/midi writes every UTF-16 code unit as one byte, so a "mojibake" string produces UTF-8 bytes. */
  const asUtf8Bytes = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));

  it('decodes UTF-8 track and sequence names (Für Elise, Één, café)', () => {
    const m = new Midi();
    m.header.name = asUtf8Bytes('Für Elise – Beethoven');
    const t = m.addTrack();
    t.name = asUtf8Bytes('Rechterhand é');
    for (let i = 0; i < 4; i++) t.addNote({ midi: 72 + i, ticks: i * 480, durationTicks: 480 });
    const t2 = m.addTrack();
    t2.name = asUtf8Bytes('Één linkerhand');
    for (let i = 0; i < 4; i++) t2.addNote({ midi: 48 + i, ticks: i * 480, durationTicks: 480 });
    const d = parseMidi(m.toArray(), 'x.mid');
    expect(d.title).toBe('Für Elise – Beethoven');
    expect(d.tracks!.map((x) => x.name)).toEqual(['Rechterhand é', 'Één linkerhand']);
    expect(d.tracks!.map((x) => x.role)).toEqual(['R', 'L']);
  });

  it('keeps Latin-1 / Windows-1252 names readable', () => {
    const m = new Midi();
    m.header.name = 'Café \u0092s Song'; // é in Latin-1, 0x92 = right quote in Windows-1252
    const t = m.addTrack();
    t.addNote({ midi: 60, ticks: 0, durationTicks: 480 });
    expect(parseMidi(m.toArray(), 'x.mid').title).toBe('Café ’s Song');
  });
});

describe('placeholder titles fall back to the file name', () => {
  it('MusicXML "Untitled score"', () => {
    const xml =
      '<score-partwise><work><work-title>Untitled score</work-title></work><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>' +
      '<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>';
    expect(parseMusicXml(xml, 'Mijn_liedje.musicxml').title).toBe('Mijn liedje');
  });

  it('MIDI sequence name "Untitled score"', () => {
    const m = new Midi();
    m.header.name = 'Untitled score';
    m.addTrack().addNote({ midi: 60, ticks: 0, durationTicks: 480 });
    expect(parseMidi(m.toArray(), 'Mijn liedje.mid').title).toBe('Mijn liedje');
  });
});

describe('text helpers', () => {
  it('decodeByteString: UTF-8, Windows-1252, ASCII and already-decoded strings', () => {
    expect(decodeByteString('FÃ¼r Elise')).toBe('Für Elise');
    expect(decodeByteString('Café')).toBe('Café');
    expect(decodeByteString('It\u0092s')).toBe('It’s');
    expect(decodeByteString('Plain')).toBe('Plain');
    expect(decodeByteString('Für Elise ♪')).toBe('Für Elise ♪');
    expect(decodeByteString('')).toBe('');
  });
  it('isPlaceholderTitle', () => {
    for (const t of ['Untitled score', 'untitled', 'Naamloos', 'Unnamed 2', ' Untitled Song ']) expect(isPlaceholderTitle(t)).toBe(true);
    for (const t of ['Untitled Love Song', 'Für Elise', '', 'Score']) expect(isPlaceholderTitle(t)).toBe(false);
  });
});
