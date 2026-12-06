// @vitest-environment jsdom
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { ImportError } from './errors';
import { extractMxlScore, parseMusicXml, parseMxl } from './musicxml';

// ------------------------------------------------------------------ fixture helpers

interface NoteOpts {
  staff?: number;
  voice?: number;
  chord?: boolean;
  tie?: 'start' | 'stop' | 'both';
  finger?: number;
  grace?: boolean;
  cue?: boolean;
  type?: string;
  alter?: number;
}

/** <note> for a pitch like "C4", "F#5", "Bb3" or "rest"; duration in divisions. */
function n(pitch: string, duration: number, o: NoteOpts = {}): string {
  const parts: string[] = ['<note>'];
  if (o.grace) parts.push('<grace/>');
  if (o.cue) parts.push('<cue/>');
  if (o.chord) parts.push('<chord/>');
  if (pitch === 'rest') parts.push('<rest/>');
  else {
    const m = /^([A-G])([#b]?)(-?\d)$/.exec(pitch)!;
    const alter = o.alter ?? (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    parts.push(`<pitch><step>${m[1]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${m[3]}</octave></pitch>`);
  }
  if (!o.grace) parts.push(`<duration>${duration}</duration>`);
  if (o.tie === 'start' || o.tie === 'both') parts.push('<tie type="start"/>');
  if (o.tie === 'stop' || o.tie === 'both') parts.push('<tie type="stop"/>');
  parts.push(`<voice>${o.voice ?? 1}</voice>`);
  if (o.type) parts.push(`<type>${o.type}</type>`);
  if (o.staff) parts.push(`<staff>${o.staff}</staff>`);
  const notations: string[] = [];
  if (o.tie === 'start' || o.tie === 'both') notations.push('<tied type="start"/>');
  if (o.tie === 'stop' || o.tie === 'both') notations.push('<tied type="stop"/>');
  if (o.finger) notations.push(`<technical><fingering>${o.finger}</fingering></technical>`);
  if (notations.length) parts.push(`<notations>${notations.join('')}</notations>`);
  parts.push('</note>');
  return parts.join('');
}

const backup = (d: number) => `<backup><duration>${d}</duration></backup>`;
const forward = (d: number) => `<forward><duration>${d}</duration></forward>`;

function attrs(o: { divisions?: number; fifths?: number; mode?: string; beats?: number; beatType?: number; staves?: number; transpose?: number }) {
  return (
    '<attributes>' +
    (o.divisions ? `<divisions>${o.divisions}</divisions>` : '') +
    (o.fifths !== undefined ? `<key><fifths>${o.fifths}</fifths>${o.mode ? `<mode>${o.mode}</mode>` : ''}</key>` : '') +
    (o.beats ? `<time><beats>${o.beats}</beats><beat-type>${o.beatType ?? 4}</beat-type></time>` : '') +
    (o.staves ? `<staves>${o.staves}</staves>` : '') +
    (o.transpose !== undefined ? `<transpose><diatonic>0</diatonic><chromatic>${o.transpose}</chromatic></transpose>` : '') +
    '</attributes>'
  );
}

function score(parts: { name?: string; measures: string[] }[], header = ''): string {
  const list = parts.map((p, i) => `<score-part id="P${i + 1}"><part-name>${p.name ?? `Part ${i + 1}`}</part-name></score-part>`).join('');
  const body = parts
    .map(
      (p, i) =>
        `<part id="P${i + 1}">` + p.measures.map((m, k) => (m.startsWith('<measure') ? m : `<measure number="${k + 1}">${m}</measure>`)).join('') + '</part>',
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">${header}<part-list>${list}</part-list>${body}</score-partwise>`;
}

const notesOf = (d: { notes: { midi: number; start: number; dur: number; hand: string }[] }) =>
  [...d.notes].sort((a, b) => a.start - b.start || a.midi - b.midi).map((x) => [x.midi, x.start, x.dur, x.hand]);

// ------------------------------------------------------------------ tests

describe('parseMusicXml: piano grand staff', () => {
  const header = `<work><work-title>Little Piece</work-title></work>
    <identification><creator type="composer">J. Doe</creator><creator type="arranger">K. Arr</creator><rights>CC-BY</rights></identification>`;
  const m1 =
    attrs({ divisions: 2, fifths: -1, mode: 'major', beats: 4, beatType: 4, staves: 2 }) +
    `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type><sound tempo="96"/></direction>` +
    `<direction><direction-type><dynamics><mf/></dynamics></direction-type><staff>1</staff></direction>` +
    // RH: C5 quarter (finger 1), chord E5+G5 quarter, then F5 half tied into next bar
    n('C5', 2, { staff: 1, finger: 1 }) +
    n('E5', 2, { staff: 1, finger: 3 }) +
    n('G5', 2, { staff: 1, chord: true, finger: 5 }) +
    n('F5', 4, { staff: 1, tie: 'start' }) +
    backup(8) +
    // LH: F3 whole note with an A3 C4 chord on top
    n('F3', 8, { staff: 2, voice: 5 }) +
    n('A3', 8, { staff: 2, voice: 5, chord: true }) +
    n('C4', 8, { staff: 2, voice: 5, chord: true });
  const m2 =
    n('F5', 2, { staff: 1, tie: 'stop' }) +
    n('rest', 2, { staff: 1 }) +
    n('Bb4', 4, { staff: 1 }) +
    backup(8) +
    `<direction><direction-type><dynamics><p/></dynamics></direction-type><staff>2</staff></direction>` +
    n('C3', 4, { staff: 2, voice: 5 }) +
    n('F2', 4, { staff: 2, voice: 5 });
  const xml = score([{ name: 'Piano', measures: [m1, m2] }], header);

  it('reads notes, chords, backup and staves as hands', () => {
    const d = parseMusicXml(xml, 'piece.musicxml');
    expect(notesOf(d)).toEqual([
      [53, 0, 4, 'L'],
      [57, 0, 4, 'L'],
      [60, 0, 4, 'L'],
      [72, 0, 1, 'R'],
      [76, 1, 1, 'R'],
      [79, 1, 1, 'R'],
      [77, 2, 3, 'R'], // F5 tied across the bar line: 2 + 1 beats
      [48, 4, 2, 'L'],
      [41, 6, 2, 'L'],
      [70, 6, 2, 'R'],
    ]);
  });

  it('reads tempo, time and key signature, fingering, dynamics and metadata', () => {
    const d = parseMusicXml(xml, 'piece.musicxml');
    expect(d.tempos).toEqual([{ beat: 0, bpm: 96 }]);
    expect(d.timeSigs).toEqual([{ beat: 0, num: 4, den: 4 }]);
    expect(d.keySigs).toEqual([{ beat: 0, fifths: -1, mode: 'major' }]);
    const byMidi = (m: number) => d.notes.find((x) => x.midi === m)!;
    expect(byMidi(72).finger).toBe(1);
    expect(byMidi(76).finger).toBe(3);
    expect(byMidi(79).finger).toBe(5);
    expect(byMidi(77).finger).toBeUndefined();
    // mf on staff 1 only; staff 2 keeps the default until the p marking in bar 2
    expect(byMidi(72).vel).toBeCloseTo(0.66);
    expect(byMidi(53).vel).toBeCloseTo(0.7);
    expect(byMidi(48).vel).toBeCloseTo(0.43);
    expect(d.title).toBe('Little Piece');
    expect(d.artist).toBe('J. Doe');
    expect(d.notesText).toContain('Arr. K. Arr');
    expect(d.notesText).toContain('CC-BY');
    expect(d.source).toBe('musicxml');
    expect(d.originalFileName).toBe('piece.musicxml');
  });
});

describe('parseMusicXml: details', () => {
  it('expands repeats with 1st and 2nd endings', () => {
    const m = (pitch: string, extra = '') => `${extra}${n(pitch, 4, { type: 'whole' })}`;
    const xml = score([
      {
        measures: [
          attrs({ divisions: 1, beats: 4 }) + m('C4'),
          `<barline location="left"><repeat direction="forward"/></barline>` + m('D4'),
          m('E4'),
          `<barline location="left"><ending number="1" type="start"/></barline>` +
            m('F4') +
            `<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>`,
          `<barline location="left"><ending number="2" type="start"/></barline>` +
            m('G4') +
            `<barline location="right"><ending number="2" type="discontinue"/></barline>`,
          m('A4'),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    const seq = [...d.notes].sort((a, b) => a.start - b.start).map((x) => x.midi);
    // C | D E F :| D E G | A
    expect(seq).toEqual([60, 62, 64, 65, 62, 64, 67, 69]);
    expect(d.notes.map((x) => x.start).sort((a, b) => a - b)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
  });

  it('repeats a section without endings and honours times="3"', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 1, beats: 2 }) + n('C4', 2),
          n('D4', 2) + `<barline location="right"><repeat direction="backward" times="3"/></barline>`,
          n('E4', 2),
        ],
      },
    ]);
    const seq = [...parseMusicXml(xml).notes].sort((a, b) => a.start - b.start).map((x) => x.midi);
    expect(seq).toEqual([60, 62, 60, 62, 60, 62, 64]);
  });

  it('merges ties across a repeat-free bar line and keeps a tied chord note separate from others', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 1, beats: 4 }) + n('rest', 2) + n('C5', 2, { tie: 'start' }) + n('E5', 2, { chord: true }),
          n('C5', 4, { tie: 'stop' }),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(notesOf(d).map((x) => x.slice(0, 3))).toEqual([
      [72, 2, 6],
      [76, 2, 2],
    ]);
  });

  it('a whole-measure rest without duration lasts the full bar', () => {
    const xml = score([
      {
        measures: [attrs({ divisions: 1, beats: 3 }) + '<note><rest measure="yes"/><voice>1</voice></note>', n('C5', 3)],
      },
    ]);
    expect(notesOf(parseMusicXml(xml))[0].slice(0, 2)).toEqual([72, 3]);
  });

  it('uses a dotted metronome mark when there is no sound tempo', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 2, beats: 6, beatType: 8 }) +
            `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>60</per-minute></metronome></direction-type></direction>` +
            n('C5', 6),
          `<direction><direction-type><metronome><beat-unit>half</beat-unit><per-minute>40</per-minute></metronome></direction-type></direction>` + n('D5', 6),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(d.tempos).toEqual([
      { beat: 0, bpm: 90 },
      { beat: 3, bpm: 80 },
    ]);
    expect(d.timeSigs).toEqual([{ beat: 0, num: 6, den: 8 }]);
  });

  it('skips grace and cue notes; cue notes still take time', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 1, beats: 3 }) + n('B4', 0, { grace: true }) + n('C5', 1) + n('D5', 1, { cue: true }) + n('E5', 1),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(notesOf(d).map((x) => x.slice(0, 2))).toEqual([
      [72, 0],
      [76, 2],
    ]);
  });

  it('handles a pickup (implicit) measure with an irregular first bar', () => {
    const xml = score([
      {
        measures: [
          `<measure number="0" implicit="yes">${attrs({ divisions: 1, beats: 3 })}${n('G4', 1)}</measure>`,
          n('C5', 3),
          n('E5', 2),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(d.timeSigs).toEqual([
      { beat: 0, num: 1, den: 4 },
      { beat: 1, num: 3, den: 4 },
      { beat: 4, num: 2, den: 4 },
    ]);
    expect(notesOf(d).map((x) => x.slice(0, 2))).toEqual([
      [67, 0],
      [72, 1],
      [76, 4],
    ]);
  });

  it('two single-staff parts: first is the right hand, second the left', () => {
    const xml = score([
      { name: 'Violin', measures: [attrs({ divisions: 1, beats: 4 }) + n('C4', 4)] },
      { name: 'Cello', measures: [attrs({ divisions: 1, beats: 4 }) + n('C3', 4)] },
    ]);
    expect(notesOf(parseMusicXml(xml))).toEqual([
      [48, 0, 4, 'L'],
      [60, 0, 4, 'R'],
    ]);
    // explicit names override the order
    const named = score([
      { name: 'Left Hand', measures: [attrs({ divisions: 1, beats: 4 }) + n('C5', 4)] },
      { name: 'Right Hand', measures: [attrs({ divisions: 1, beats: 4 }) + n('C4', 4)] },
    ]);
    expect(notesOf(parseMusicXml(named))).toEqual([
      [60, 0, 4, 'R'],
      [72, 0, 4, 'L'],
    ]);
  });

  it('a single single-staff part is split with splitHands', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 1, beats: 4 }) + n('C2', 4) + backup(4) + n('C5', 1, { voice: 2 }) + n('D5', 1, { voice: 2 }) + n('E5', 2, { voice: 2 }),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(d.notes.find((x) => x.midi === 36)!.hand).toBe('L');
    expect(d.notes.filter((x) => x.midi >= 72).every((x) => x.hand === 'R')).toBe(true);
  });

  it('a piano part wins over other parts (voice + piano)', () => {
    const xml = score([
      { name: 'Voice', measures: [attrs({ divisions: 1, beats: 4 }) + n('A4', 4)] },
      {
        name: 'Piano',
        measures: [attrs({ divisions: 1, beats: 4, staves: 2 }) + n('C5', 4, { staff: 1 }) + backup(4) + n('C3', 4, { staff: 2 })],
      },
    ]);
    expect(notesOf(parseMusicXml(xml))).toEqual([
      [48, 0, 4, 'L'],
      [72, 0, 4, 'R'],
    ]);
  });

  it('takes tempo marks from a part that is not played (voice + piano)', () => {
    const xml = score([
      {
        name: 'Voice',
        measures: [
          attrs({ divisions: 1, beats: 4, fifths: 0 }) + '<direction><direction-type><words>Andante</words></direction-type><sound tempo="72"/></direction>' + n('A4', 4),
        ],
      },
      {
        name: 'Piano',
        measures: [attrs({ divisions: 1, beats: 4, staves: 2, fifths: 2 }) + n('D5', 4, { staff: 1 }) + backup(4) + n('D3', 4, { staff: 2 })],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(d.tempos).toEqual([{ beat: 0, bpm: 72 }]);
    expect(d.keySigs).toEqual([{ beat: 0, fifths: 2 }]);
    expect(d.notes.map((x) => x.midi).sort()).toEqual([50, 74]);
  });

  it('applies <transpose> to notes and the key', () => {
    // Bb clarinet: written D major sounds C major; written E4 sounds D4.
    const xml = score([{ measures: [attrs({ divisions: 1, beats: 4, fifths: 2, transpose: -2 }) + n('E4', 4)] }]);
    const d = parseMusicXml(xml);
    expect(d.notes[0].midi).toBe(62);
    expect(d.keySigs).toEqual([{ beat: 0, fifths: 0 }]);
  });

  it('handles forward, multiple voices and accidentals', () => {
    const xml = score([
      {
        measures: [
          attrs({ divisions: 4, beats: 2 }) +
            n('F#5', 2) +
            n('Gb5', 2) +
            forward(4) +
            backup(8) +
            n('C#4', 8, { voice: 2 }),
        ],
      },
    ]);
    const d = parseMusicXml(xml);
    expect(notesOf(d).map((x) => x.slice(0, 3))).toEqual([
      [61, 0, 2],
      [78, 0, 0.5],
      [78, 0.5, 0.5],
    ]);
  });

  it('reads score-timewise documents', () => {
    const xml = `<?xml version="1.0"?><score-timewise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
      <measure number="1"><part id="P1">${attrs({ divisions: 1, beats: 2 })}${n('C5', 2)}</part></measure>
      <measure number="2"><part id="P1">${n('D5', 2)}</part></measure></score-timewise>`;
    const d = parseMusicXml(xml);
    expect(notesOf(d).map((x) => x.slice(0, 2))).toEqual([
      [72, 0],
      [74, 2],
    ]);
  });

  it('uses movement-title and credits as title fallbacks, then the file name', () => {
    const body = [{ measures: [attrs({ divisions: 1, beats: 4 }) + n('C5', 4)] }];
    expect(parseMusicXml(score(body, '<movement-title>Mov</movement-title>')).title).toBe('Mov');
    const credit = '<credit page="1"><credit-type>title</credit-type><credit-words>From Credit</credit-words></credit>';
    expect(parseMusicXml(score(body, credit)).title).toBe('From Credit');
    expect(parseMusicXml(score(body), 'my_song.musicxml').title).toBe('my song');
    expect(parseMusicXml(score(body, '<work><work-title>Sonata</work-title></work><movement-title>Allegro</movement-title>')).title).toBe(
      'Sonata – Allegro',
    );
  });

  it('throws ImportError for invalid XML, non-MusicXML and scores without notes', () => {
    expect(() => parseMusicXml('<score-partwise><part>')).toThrow(ImportError);
    expect(() => parseMusicXml('<?xml version="1.0"?><html><body/></html>')).toThrow(/not a MusicXML/);
    const empty = score([{ measures: [attrs({ divisions: 1, beats: 4 }) + n('rest', 4)] }]);
    expect(() => parseMusicXml(empty)).toThrow(/No playable notes/);
    expect(() => parseMusicXml('')).toThrow(ImportError);
  });
});

describe('parseMxl', () => {
  const xml = score([{ measures: [attrs({ divisions: 1, beats: 4 }) + n('C5', 2) + n('E5', 2)] }], '<work><work-title>Zipped</work-title></work>');

  it('reads the rootfile from META-INF/container.xml', () => {
    const container = `<?xml version="1.0" encoding="UTF-8"?><container><rootfiles>
      <rootfile full-path="scores/main.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`;
    const zip = zipSync({
      mimetype: strToU8('application/vnd.recordare.musicxml'),
      'META-INF/container.xml': strToU8(container),
      'decoy.xml': strToU8('<?xml version="1.0"?><nope/>'),
      'scores/main.musicxml': strToU8(xml),
    });
    const d = parseMxl(zip, 'song.mxl');
    expect(d.title).toBe('Zipped');
    expect(d.notes.length).toBe(2);
  });

  it('falls back to the first .xml file outside META-INF', () => {
    const zip = zipSync({ 'META-INF/other.xml': strToU8('<x/>'), 'score.xml': strToU8(xml) });
    expect(parseMxl(zip).notes.length).toBe(2);
    expect(extractMxlScore(zip)).toContain('Zipped');
  });

  it('rejects broken archives and archives without a score', () => {
    expect(() => parseMxl(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]))).toThrow(ImportError);
    expect(() => parseMxl(zipSync({ 'readme.txt': strToU8('hi') }))).toThrow(ImportError);
  });
});
