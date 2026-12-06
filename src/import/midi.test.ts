import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { ImportError } from './errors';
import { applyTrackRoles, keyToFifths, parseMidi } from './midi';

const PPQ = 480; // @tonejs/midi writes 480 ticks per quarter

interface TrackSpec {
  name?: string;
  channel?: number;
  program?: number;
  notes: { midi: number; beat: number; dur: number; vel?: number }[];
}

function makeMidi(tracks: TrackSpec[], opts: { bpm?: number; ts?: [number, number]; name?: string } = {}): Uint8Array {
  const m = new Midi();
  if (opts.bpm) m.header.setTempo(opts.bpm);
  if (opts.ts) m.header.timeSignatures.push({ ticks: 0, timeSignature: opts.ts });
  if (opts.name !== undefined) m.header.name = opts.name;
  m.header.update();
  for (const t of tracks) {
    const tr = m.addTrack();
    if (t.name) tr.name = t.name;
    if (t.channel !== undefined) tr.channel = t.channel;
    if (t.program !== undefined) tr.instrument.number = t.program;
    for (const n of t.notes) {
      tr.addNote({ midi: n.midi, ticks: Math.round(n.beat * PPQ), durationTicks: Math.round(n.dur * PPQ), velocity: n.vel ?? 0.8 });
    }
  }
  return m.toArray();
}

/** @tonejs/midi encodes key signatures with a wrong offset; patch the bytes to a valid FF 59 event. */
function patchKeySignature(bytes: Uint8Array, sf: number, minor: boolean): Uint8Array {
  const out = bytes.slice();
  for (let i = 0; i < out.length - 4; i++) {
    if (out[i] === 0xff && out[i + 1] === 0x59 && out[i + 2] === 0x02) {
      out[i + 3] = sf & 0xff;
      out[i + 4] = minor ? 1 : 0;
      return out;
    }
  }
  throw new Error('no key signature event');
}

const scale = (from: number, count: number, step = 1, dur = 1) =>
  Array.from({ length: count }, (_, i) => ({ midi: from + [0, 2, 4, 5, 7, 9, 11, 12][i % 8], beat: i * step, dur }));

describe('keyToFifths', () => {
  it('maps @tonejs/midi key names (major name of the signature) to fifths', () => {
    expect(keyToFifths('C', 'major')).toBe(0);
    expect(keyToFifths('C', 'minor')).toBe(0); // A minor is reported as C + minor
    expect(keyToFifths('G', 'major')).toBe(1);
    expect(keyToFifths('Bb', 'minor')).toBe(-2);
    expect(keyToFifths('F#', 'major')).toBe(6);
    expect(keyToFifths('Cb', 'major')).toBe(-7);
    expect(keyToFifths('C#', 'major')).toBe(7);
  });
  it('interprets other spellings as tonic + scale', () => {
    expect(keyToFifths('A#', 'minor')).toBe(MAJOR_OF(1)); // A# minor -> C# major pitch class
    expect(keyToFifths('Fb', 'major')).toBe(4); // Fb == E major
    expect(keyToFifths(undefined, 'major')).toBeNull();
    expect(keyToFifths('H', 'major')).toBeNull();
  });
});
// C#/Db major pitch class (1) is spelled Db (-5) by the analyzer table.
function MAJOR_OF(pc: number) {
  return [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][pc];
}

describe('parseMidi', () => {
  it('converts ticks to beats and reads tempo and time signature', () => {
    const bytes = makeMidi([{ name: 'Piano', notes: [{ midi: 72, beat: 0, dur: 1 }, { midi: 74, beat: 1.5, dur: 0.5 }] }], {
      bpm: 90,
      ts: [3, 4],
    });
    const d = parseMidi(bytes, 'test.mid');
    expect(d.source).toBe('midi');
    expect(d.notes.map((n) => [n.midi, n.start, n.dur])).toEqual([
      [72, 0, 1],
      [74, 1.5, 0.5],
    ]);
    expect(d.tempos).toEqual([{ beat: 0, bpm: 90 }]);
    expect(d.timeSigs).toEqual([{ beat: 0, num: 3, den: 4 }]);
    expect(d.originalFileName).toBe('test.mid');
  });

  it('handles tempo and time signature changes', () => {
    const m = new Midi();
    m.header.tempos.push({ ticks: 0, bpm: 100 }, { ticks: 4 * PPQ, bpm: 60 });
    m.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] }, { ticks: 8 * PPQ, timeSignature: [6, 8] });
    m.header.update();
    const t = m.addTrack();
    t.addNote({ midi: 60, ticks: 0, durationTicks: PPQ });
    t.addNote({ midi: 62, ticks: 9 * PPQ, durationTicks: PPQ });
    const d = parseMidi(m.toArray());
    expect(d.tempos).toEqual([
      { beat: 0, bpm: 100 },
      { beat: 4, bpm: 60 },
    ]);
    expect(d.timeSigs).toEqual([
      { beat: 0, num: 4, den: 4 },
      { beat: 8, num: 6, den: 8 },
    ]);
  });

  it('defaults to 120 bpm and 4/4 when the file has no tempo or meter', () => {
    const d = parseMidi(makeMidi([{ notes: [{ midi: 60, beat: 0, dur: 1 }] }]));
    expect(d.tempos).toEqual([{ beat: 0, bpm: 120 }]);
    expect(d.timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
  });

  it('reads key signatures (fifths + mode)', () => {
    const m = new Midi();
    m.header.keySignatures.push({ ticks: 0, key: 'C', scale: 'major' });
    const t = m.addTrack();
    t.addNote({ midi: 60, ticks: 0, durationTicks: PPQ });
    const bytes = patchKeySignature(m.toArray(), -3, true); // C minor: 3 flats
    const d = parseMidi(bytes);
    expect(d.keySigs).toEqual([{ beat: 0, fifths: -3, mode: 'minor' }]);
    const e = parseMidi(patchKeySignature(m.toArray(), 2, false));
    expect(e.keySigs).toEqual([{ beat: 0, fifths: 2, mode: 'major' }]);
  });

  it('skips drum tracks (channel 10)', () => {
    const bytes = makeMidi([
      { name: 'Drums', channel: 9, notes: [{ midi: 36, beat: 0, dur: 0.5 }, { midi: 38, beat: 1, dur: 0.5 }] },
      { name: 'Melody', notes: [{ midi: 72, beat: 0, dur: 1 }] },
    ]);
    const d = parseMidi(bytes);
    expect(d.notes.map((n) => n.midi)).toEqual([72]);
    const drums = d.tracks!.find((t) => t.isDrums)!;
    expect(drums.role).toBe('ignore');
    expect(drums.name).toBe('Drums');
  });

  it('throws a friendly error for a drums-only file', () => {
    const bytes = makeMidi([{ channel: 9, notes: [{ midi: 36, beat: 0, dur: 0.5 }] }]);
    expect(() => parseMidi(bytes)).toThrow(ImportError);
  });

  it('folds notes outside 21..108 into the piano range and enforces a minimum duration', () => {
    const bytes = makeMidi([
      {
        notes: [
          { midi: 12, beat: 0, dur: 1 }, // C0 -> C1 (24)
          { midi: 115, beat: 1, dur: 1 }, // G8 -> G7 (103)
          { midi: 60, beat: 2, dur: 0 }, // zero length
        ],
      },
    ]);
    const d = parseMidi(bytes);
    expect(d.notes.map((n) => n.midi)).toEqual([24, 103, 60]);
    const zero = d.notes.find((n) => n.midi === 60)!;
    expect(zero.dur).toBeCloseTo(1 / 32);
    for (const n of d.notes) {
      expect(n.midi).toBeGreaterThanOrEqual(21);
      expect(n.midi).toBeLessThanOrEqual(108);
    }
  });

  it('truncates overlapping notes of the same pitch', () => {
    const bytes = makeMidi([
      {
        name: 'RH',
        notes: [
          { midi: 67, beat: 0, dur: 2 },
          { midi: 67, beat: 1, dur: 1 },
        ],
      },
    ]);
    const d = parseMidi(bytes);
    const g = d.notes.filter((n) => n.midi === 67).sort((a, b) => a.start - b.start);
    expect(g.length).toBe(2);
    expect(g[0].dur).toBe(1);
    expect(g[1].start).toBe(1);
  });

  describe('track roles', () => {
    it('uses name hints (RH/LH, rechts/links, treble/bass, melody)', () => {
      const cases: [string, string][] = [
        ['Right Hand', 'Left Hand'],
        ['Piano RH', 'Piano LH'],
        ['rechts', 'links'],
        ['Treble', 'Bass'],
        ['Melody', 'Begeleiding'],
      ];
      for (const [r, l] of cases) {
        // Put the left-hand track first and higher, so only names can decide.
        const d = parseMidi(
          makeMidi([
            { name: l, notes: scale(72, 4) },
            { name: r, notes: scale(48, 4) },
          ]),
        );
        expect(d.tracks!.map((t) => t.role), `${r}/${l}`).toEqual(['L', 'R']);
        expect(d.notes.filter((n) => n.midi >= 72).every((n) => n.hand === 'L')).toBe(true);
      }
    });

    it('without hints: higher mean pitch -> R, lower -> L, extra tracks ignored', () => {
      const d = parseMidi(
        makeMidi([
          { name: 'Track 1', notes: scale(48, 8) },
          { name: 'Track 2', notes: scale(72, 8) },
          { name: 'Track 3', notes: scale(60, 8) },
        ]),
      );
      expect(d.tracks!.map((t) => t.role)).toEqual(['L', 'R', 'ignore']);
      expect(d.notes.length).toBe(16);
      expect(d.notes.filter((n) => n.hand === 'R').every((n) => n.midi >= 72)).toBe(true);
    });

    it('a single track is split between the hands', () => {
      const notes = [
        ...scale(72, 8, 1),
        { midi: 36, beat: 0, dur: 4 },
        { midi: 43, beat: 4, dur: 4 },
      ];
      const d = parseMidi(makeMidi([{ name: 'Piano', notes }]));
      expect(d.tracks!.map((t) => t.role)).toEqual(['split']);
      expect(d.notes.find((n) => n.midi === 36)!.hand).toBe('L');
      expect(d.notes.find((n) => n.midi === 76)!.hand).toBe('R');
    });

    it('fills the missing hand when only one track has a hint', () => {
      const d = parseMidi(
        makeMidi([
          { name: 'Melody', notes: scale(60, 8) },
          { name: 'Strings', notes: scale(67, 8) },
          { name: 'Track', notes: scale(36, 8) },
        ]),
      );
      expect(d.tracks!.map((t) => t.role)).toEqual(['R', 'ignore', 'L']);
    });

    it('prefers the piano tracks among other instruments', () => {
      const d = parseMidi(
        makeMidi([
          { name: 'Flute', program: 73, notes: scale(84, 8) },
          { name: 'Piano', program: 0, notes: [...scale(67, 8), { midi: 40, beat: 0, dur: 4 }] },
          { name: 'Cello', program: 42, notes: scale(36, 8) },
        ]),
      );
      expect(d.tracks!.map((t) => t.role)).toEqual(['ignore', 'split', 'ignore']);
    });

    it('applyTrackRoles reassigns tracks', () => {
      const bytes = makeMidi([
        { name: 'A', notes: scale(72, 4) },
        { name: 'B', notes: scale(48, 4) },
      ]);
      const base = parseMidi(bytes);
      expect(base.tracks!.map((t) => t.role)).toEqual(['R', 'L']);
      const swapped = applyTrackRoles(bytes, { 0: 'L', 1: 'R' });
      expect(swapped.tracks!.map((t) => t.role)).toEqual(['L', 'R']);
      expect(swapped.notes.filter((n) => n.midi >= 72).every((n) => n.hand === 'L')).toBe(true);
      const onlyA = applyTrackRoles(bytes, { 0: 'R', 1: 'ignore' });
      expect(onlyA.notes.length).toBe(4);
      const split = applyTrackRoles(bytes, { 0: 'split', 1: 'split' }, 60);
      expect(split.notes.length).toBe(8);
      expect(split.notes.filter((n) => n.midi < 60).every((n) => n.hand === 'L')).toBe(true);
    });

    it('applyTrackRoles with everything ignored gives a clear error', () => {
      const bytes = makeMidi([{ name: 'A', notes: scale(72, 4) }]);
      try {
        applyTrackRoles(bytes, { 0: 'ignore' });
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ImportError);
        expect((e as ImportError).messageNl).toMatch(/negeren/);
      }
    });

    it('reports track info for the import editor', () => {
      const d = parseMidi(makeMidi([{ name: 'Lead', program: 0, notes: scale(60, 8) }]));
      expect(d.tracks).toEqual([
        { index: 0, name: 'Lead', instrument: 'acoustic grand piano', noteCount: 8, minMidi: 60, maxMidi: 72, role: 'split', isDrums: false },
      ]);
    });
  });

  it('takes the title from the file name, or from a meaningful sequence name', () => {
    const bytes = makeMidi([{ name: 'Piano', notes: scale(60, 2) }]);
    expect(parseMidi(bytes, 'Some_Song.mid').title).toBe('Some Song');
    const named = makeMidi([{ name: 'Piano', notes: scale(60, 2) }], { name: 'Für Elise' });
    expect(parseMidi(named, 'x.mid').title).toBe('Für Elise');
    const generic = makeMidi([{ name: 'Piano', notes: scale(60, 2) }], { name: 'Track 1' });
    expect(parseMidi(generic, 'Beethoven - Moonlight.mid')).toMatchObject({ title: 'Moonlight', artist: 'Beethoven' });
  });

  it('rejects garbage and truncated files with ImportError', () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3, 4, 5]))).toThrow(ImportError);
    const ok = makeMidi([{ notes: scale(60, 8) }]);
    expect(() => parseMidi(ok.slice(0, 30))).toThrow(ImportError);
    expect(() => parseMidi(new Uint8Array(0))).toThrow(ImportError);
  });

  it('rejects SMPTE-timed files', () => {
    const ok = makeMidi([{ notes: scale(60, 2) }]);
    const smpte = ok.slice();
    // Division field at bytes 12..13: set the high bit (SMPTE format, 25 fps, 40 ticks/frame).
    smpte[12] = 0xe7;
    smpte[13] = 0x28;
    expect(() => parseMidi(smpte)).toThrow(/SMPTE/);
  });

  it('reads MIDI wrapped in a RIFF (.rmi) container', () => {
    const inner = makeMidi([{ notes: scale(60, 3) }]);
    const riff = new Uint8Array(20 + inner.length);
    riff.set([0x52, 0x49, 0x46, 0x46], 0);
    riff.set([0x52, 0x4d, 0x49, 0x44, 0x64, 0x61, 0x74, 0x61], 8);
    riff.set(inner, 20);
    expect(parseMidi(riff).notes.length).toBe(3);
  });
});
