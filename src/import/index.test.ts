// @vitest-environment jsdom
import { Midi } from '@tonejs/midi';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { detectFormat, ImportError, importBytes, importFile, importSong, looksLikeAbc } from './index';

const enc = (s: string) => new TextEncoder().encode(s);

function midiBytes(): Uint8Array {
  const m = new Midi();
  const t = m.addTrack();
  t.addNote({ midi: 60, ticks: 0, durationTicks: 480 });
  t.addNote({ midi: 64, ticks: 480, durationTicks: 480 });
  return m.toArray();
}

const MUSICXML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`;

const ABC = 'X:1\nT:Tune\nM:4/4\nL:1/4\nK:G\nGABc|d4|]\n';

describe('detectFormat', () => {
  it('recognises magic bytes regardless of the file name', () => {
    expect(detectFormat('whatever.bin', midiBytes())).toBe('midi');
    expect(detectFormat('x', zipSync({ 'a.xml': strToU8('<a/>') }))).toBe('mxl');
    expect(detectFormat('x.txt', enc(MUSICXML))).toBe('musicxml');
    expect(detectFormat('x.txt', enc(ABC))).toBe('abc');
  });
  it('recognises RIFF-wrapped MIDI', () => {
    const inner = midiBytes();
    const riff = new Uint8Array(20 + inner.length);
    riff.set(enc('RIFF'), 0);
    riff.set(enc('RMIDdata'), 8);
    riff.set(inner, 20);
    expect(detectFormat('song.rmi', riff)).toBe('midi');
  });
  it('detects UTF-16 MusicXML', () => {
    const text = '﻿' + MUSICXML;
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      bytes[i * 2] = text.charCodeAt(i) & 0xff;
      bytes[i * 2 + 1] = text.charCodeAt(i) >> 8;
    }
    expect(detectFormat('x.xml', bytes)).toBe('musicxml');
  });
  it('falls back to the extension, then unknown', () => {
    expect(detectFormat('song.mid', enc('garbage'))).toBe('midi');
    expect(detectFormat('song.MXL', enc('garbage'))).toBe('mxl');
    expect(detectFormat('song.xml', enc('<?xml version="1.0"?><html/>'))).toBe('musicxml');
    expect(detectFormat('song.abc', enc('nothing'))).toBe('abc');
    expect(detectFormat('photo.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('unknown');
    expect(detectFormat('notes.txt', enc('just some text'))).toBe('unknown');
  });
  it('ABC heuristics', () => {
    expect(looksLikeAbc('X:1\nK:C\nabc')).toBe(true);
    expect(looksLikeAbc('T:Song\nM:3/4\nK:D\nabc')).toBe(true);
    expect(looksLikeAbc('Key: value\nK:\n')).toBe(false);
    expect(looksLikeAbc('hello')).toBe(false);
  });
});

describe('importBytes', () => {
  it('imports each format', async () => {
    const mid = await importBytes('a.mid', midiBytes());
    expect(mid.source).toBe('midi');
    expect(mid.notes.length).toBe(2);
    const xml = await importBytes('b.musicxml', enc(MUSICXML));
    expect(xml.source).toBe('musicxml');
    expect(xml.notes[0].midi).toBe(72);
    const mxl = await importBytes('c.mxl', zipSync({ 'score.xml': strToU8(MUSICXML) }));
    expect(mxl.notes.length).toBe(1);
    const abc = await importBytes('d.abc', enc(ABC));
    expect(abc.source).toBe('abc');
    expect(abc.title).toBe('Tune');
    expect(abc.originalFileName).toBe('d.abc');
  });

  it('throws ImportError with Dutch and English messages', async () => {
    const cases: [string, Uint8Array, RegExp][] = [
      ['empty.mid', new Uint8Array(0), /leeg/],
      ['photo.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]), /niet herkend/],
      ['broken.mid', enc('MThd garbage that is not midi'), /beschadigd/],
      ['broken.xml', enc('<score-partwise><part>'), /ongeldige XML/],
      ['nothing.abc', enc('X:1\nT:x\nK:C\n'), /geen speelbare noten/],
      ['bad.mxl', new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9, 9]), /\.mxl/],
    ];
    for (const [name, bytes, nl] of cases) {
      const err = await importBytes(name, bytes).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, name).toBeInstanceOf(ImportError);
      const ie = err as ImportError;
      expect(ie.messageNl, name).toMatch(nl);
      expect(ie.messageEn.length, name).toBeGreaterThan(5);
      expect(ie.localized('en')).toBe(ie.messageEn);
    }
  });

  it('importSong finalizes; importFile reads a File', async () => {
    const song = await importSong('d.abc', enc(ABC), { id: 'abc-1', now: 5 });
    expect(song.id).toBe('abc-1');
    expect(song.keySigs[0]).toMatchObject({ fifths: 1 });
    expect(song.sections.length).toBeGreaterThan(0);
    const file = new File([enc(ABC)], 'tune.abc');
    const d = await importFile(file);
    expect(d.title).toBe('Tune');
  });
});
