/**
 * MusicXML importer (uncompressed .musicxml/.xml and compressed .mxl).
 *
 * Supports score-partwise (and score-timewise, which is read through the same code path):
 * divisions, pitches with alterations, chords, rests, backup/forward, multiple voices and
 * staves, ties (also across bar lines), grace and cue notes (skipped), fingering, tempo
 * (<sound tempo> and <metronome>), dynamics, time and key signatures, transposing
 * instruments, and repeats with 1st/2nd endings (expanded into playback order).
 *
 * Hands: a part with two (or more) staves is treated as a piano part (staff 1 = right hand,
 * lower staves = left hand). Without a piano part, two single-staff parts become right hand
 * (first) and left hand (second); any other layout is split with splitHands.
 */
import { unzipSync } from 'fflate';
import type { SongDraft } from '../core/contracts';
import type { Hand } from '../core/types';
import { ImportErrors, isImportError } from './errors';
import { splitHands } from './handSplit';
import { emptyMeasure, linearizeScore, type LinearNote, type ScoreMeasure, type ScoreNote, type ScoreVoice } from './score';
import {
  BEAT_EPS,
  clamp,
  decodeText,
  dynamicToVelocity,
  fifthsShiftForSemitones,
  isPlaceholderTitle,
  normalizeNotes,
  roundBeat,
  titleFromFileName,
  wrapFifths,
} from './util';
import { parseEndingNumbers } from './repeats';
import { handHintFromName } from './hints';

const STEP_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Note type names -> length in quarter notes (for metronome beat units). */
const NOTE_TYPE_BEATS: Record<string, number> = {
  maxima: 32,
  long: 16,
  breve: 8,
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
  '64th': 1 / 16,
  '128th': 1 / 32,
  '256th': 1 / 64,
  '512th': 1 / 128,
  '1024th': 1 / 256,
};

// ------------------------------------------------------------------ small DOM helpers

function kids(el: Element, name?: string): Element[] {
  const out: Element[] = [];
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (!name || c.localName === name) out.push(c);
  return out;
}

function kid(el: Element | null | undefined, name: string): Element | null {
  if (!el) return null;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) return c;
  return null;
}

function kidText(el: Element | null | undefined, name: string): string | null {
  const k = kid(el, name);
  return k ? (k.textContent ?? '').trim() : null;
}

function num(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const v = parseFloat(text.trim());
  return Number.isFinite(v) ? v : null;
}

function firstNumber(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /-?\d+(?:\.\d+)?/.exec(text);
  return m ? parseFloat(m[0]) : null;
}

// ------------------------------------------------------------------ public API

/** Parses MusicXML text (score-partwise or score-timewise) into a SongDraft. */
export function parseMusicXml(xmlText: string, fileName?: string): SongDraft {
  try {
    return parseMusicXmlUnchecked(xmlText, fileName);
  } catch (e) {
    if (isImportError(e)) throw e;
    throw ImportErrors.generic(e);
  }
}

function parseMusicXmlUnchecked(xmlText: string, fileName?: string): SongDraft {
  if (!xmlText || !xmlText.trim()) throw ImportErrors.empty();
  const doc = parseXmlDocument(xmlText);
  const root = doc.documentElement;
  if (root && root.localName === 'museScore') throw ImportErrors.museScore();
  if (!root || (root.localName !== 'score-partwise' && root.localName !== 'score-timewise')) {
    throw ImportErrors.notMusicXml();
  }
  const parts = collectParts(root);
  const partInfo = readPartList(root);

  const parsed = parts.map((p) => parsePart(p.id, p.measures));
  const used = parsed.filter((p) => p.noteCount > 0);
  if (used.length === 0) throw ImportErrors.noNotes();

  // Decide hands per part.
  const piano = used.filter((p) => p.staves >= 2);
  let chosen: ParsedPart[];
  if (piano.length > 0) {
    chosen = piano;
    for (const p of chosen) setHands(p, (n) => ((n.staff ?? 1) <= 1 ? 'R' : 'L'));
  } else if (used.length === 2) {
    chosen = used;
    const [a, b] = used;
    const hintA = handHintFromName(partInfo.get(a.id)?.name ?? '');
    const hintB = handHintFromName(partInfo.get(b.id)?.name ?? '');
    // Explicit names ("Left Hand", "Right Hand") win over the score order.
    const swap = (hintA === 'L' && hintB !== 'L') || (hintB === 'R' && hintA !== 'R');
    setHands(a, () => (swap ? 'L' : 'R'));
    setHands(b, () => (swap ? 'R' : 'L'));
  } else {
    chosen = used; // hands decided by splitHands below
  }

  // All parts take part in the timeline (tempo marks often live only in the top staff of a
  // voice + piano score, and the longest part defines bar lengths), but only the chosen parts
  // contribute notes. Chosen parts come first so their key signatures win.
  const others = parsed
    .filter((p) => !chosen.includes(p))
    .map((p) => ({ id: p.id, measures: p.voice.measures.map((m) => ({ ...m, notes: [], keys: [] })) }));
  const lin = linearizeScore([...chosen.map((p) => p.voice), ...others]);
  const fixed: LinearNote[] = [];
  const unassigned: LinearNote[] = [];
  for (const n of lin.notes) (n.hand ? fixed : unassigned).push(n);
  const split = splitHands(unassigned);
  const all = [...fixed, ...split].map((n) => {
    const d: SongDraft['notes'][number] = { midi: n.midi, start: n.start, dur: n.dur, vel: n.vel, hand: n.hand ?? 'R' };
    if (n.finger !== undefined) d.finger = n.finger;
    return d;
  });
  const notes = normalizeNotes(all);
  if (notes.length === 0) throw ImportErrors.noNotes();

  const meta = readMetadata(root);
  const fromFile = titleFromFileName(fileName);
  const draft: SongDraft = {
    title: meta.title || fromFile.title || 'MusicXML',
    source: 'musicxml',
    notes,
  };
  if (meta.artist) draft.artist = meta.artist;
  if (meta.notesText) draft.notesText = meta.notesText;
  if (fileName) draft.originalFileName = fileName;
  if (lin.tempos.length) draft.tempos = lin.tempos;
  if (lin.timeSigs.length) draft.timeSigs = lin.timeSigs;
  if (lin.keySigs.length) draft.keySigs = lin.keySigs;
  return draft;
}

/** Parses a compressed MusicXML (.mxl) file. */
export function parseMxl(bytes: Uint8Array, fileName?: string): SongDraft {
  const xml = extractMxlScore(bytes);
  return parseMusicXml(xml, fileName);
}

/**
 * Largest unpacked size of one file inside an .mxl archive. Real piano scores are a few MB; this
 * stops a tiny "zip bomb" from exhausting the tablet's memory (the unpacked score is also
 * decoded to a string and parsed into a DOM, which needs several times its size).
 */
export const MAX_MXL_UNPACKED_BYTES = 100 * 1024 * 1024;

/**
 * Unzips an .mxl archive and returns the text of the main score: the rootfile named in
 * META-INF/container.xml, or else the first .xml/.musicxml file outside META-INF.
 * Throws ImportError for damaged archives, archives without a score (with a specific message for
 * MuseScore .mscz files) and scores larger than `maxUnpackedBytes`.
 */
export function extractMxlScore(bytes: Uint8Array, maxUnpackedBytes = MAX_MXL_UNPACKED_BYTES): string {
  const isScoreFile = (name: string) => /\.(xml|musicxml)$/i.test(name) && !/^META-INF\//i.test(name);
  let files: Record<string, Uint8Array>;
  let tooLarge = false;
  let museScore = false;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (/\.mscx$/i.test(f.name)) museScore = true;
        const wanted = /^META-INF\/container\.xml$/i.test(f.name) || isScoreFile(f.name);
        if (wanted && !(f.originalSize <= maxUnpackedBytes)) {
          tooLarge = true;
          return false;
        }
        return wanted;
      },
    });
  } catch (e) {
    throw ImportErrors.badMxl(e);
  }
  const fail = () => {
    if (tooLarge) return ImportErrors.tooLarge(Math.round(maxUnpackedBytes / (1024 * 1024)));
    if (museScore) return ImportErrors.museScore();
    return ImportErrors.badMxl();
  };
  const names = Object.keys(files);
  const containerName = names.find((n) => /^META-INF\/container\.xml$/i.test(n));
  let target: string | undefined;
  if (containerName) {
    const container = decodeText(files[containerName]);
    for (const path of rootfilePaths(container)) {
      const hit = names.find((n) => n === path) ?? names.find((n) => n.toLowerCase() === path.toLowerCase());
      if (hit) {
        target = hit;
        break;
      }
    }
  }
  // A MuseScore archive (.mscz) holds a .mscx score; any other .xml in it is not a score.
  if (!target && museScore) throw ImportErrors.museScore();
  if (!target) target = names.filter(isScoreFile).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!target) throw fail();
  const text = decodeText(files[target]);
  if (!text.trim()) throw fail();
  return text;
}

/** Rootfile paths from container.xml, MusicXML media types first. */
function rootfilePaths(container: string): string[] {
  const out: { path: string; score: number }[] = [];
  const re = /<rootfile\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(container))) {
    const attrs = m[1];
    const path = /full-path\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!path) continue;
    const type = /media-type\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const mt = (type?.[1] ?? type?.[2] ?? '').toLowerCase();
    const p = decodeXmlEntities(path[1] ?? path[2] ?? '').replace(/^\.?\//, '');
    const score = mt === '' || mt.includes('musicxml') ? 0 : 1;
    out.push({ path: p, score });
  }
  return out.sort((a, b) => a.score - b.score).map((o) => o.path);
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// ------------------------------------------------------------------ document level

function parseXmlDocument(xmlText: string): Document {
  if (typeof DOMParser === 'undefined') throw ImportErrors.noXmlParser();
  // DOCTYPE declarations reference external DTDs that are never fetched; strip them so strict
  // parsers do not choke on them.
  const text = xmlText.replace(/^﻿/, '').replace(/<!DOCTYPE[^>[]*(\[[^\]]*\])?\s*>/i, '');
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch (e) {
    throw ImportErrors.invalidXml(e);
  }
  if (!doc || !doc.documentElement || doc.getElementsByTagName('parsererror').length > 0) {
    throw ImportErrors.invalidXml();
  }
  return doc;
}

interface RawMeasure {
  /** Element whose children are the measure content (<measure> or timewise <part>). */
  content: Element;
  implicit: boolean;
}

/** Returns parts with their measures, for both partwise and timewise documents. */
function collectParts(root: Element): { id: string; measures: RawMeasure[] }[] {
  if (root.localName === 'score-partwise') {
    return kids(root, 'part').map((p, i) => ({
      id: p.getAttribute('id') ?? `P${i + 1}`,
      measures: kids(p, 'measure').map((m) => ({ content: m, implicit: m.getAttribute('implicit') === 'yes' })),
    }));
  }
  // score-timewise: <measure><part id>...</part></measure>
  const byId = new Map<string, RawMeasure[]>();
  const order: string[] = [];
  const measures = kids(root, 'measure');
  measures.forEach((m, mi) => {
    for (const p of kids(m, 'part')) {
      const id = p.getAttribute('id') ?? 'P1';
      if (!byId.has(id)) {
        byId.set(id, []);
        order.push(id);
      }
      const list = byId.get(id)!;
      while (list.length < mi) list.push({ content: m.ownerDocument.createElement('part'), implicit: false });
      list.push({ content: p, implicit: m.getAttribute('implicit') === 'yes' });
    }
  });
  return order.map((id) => ({ id, measures: byId.get(id)! }));
}

function readPartList(root: Element): Map<string, { name: string }> {
  const map = new Map<string, { name: string }>();
  const list = kid(root, 'part-list');
  if (!list) return map;
  for (const sp of kids(list, 'score-part')) {
    const id = sp.getAttribute('id');
    if (!id) continue;
    map.set(id, { name: kidText(sp, 'part-name') ?? '' });
  }
  return map;
}

function readMetadata(root: Element): { title: string; artist: string; notesText: string } {
  const work = kid(root, 'work');
  // Placeholders such as MuseScore's "Untitled score" are ignored (the file name is better).
  const realTitle = (t: string | null) => (t && !isPlaceholderTitle(t) ? t : '');
  const workTitle = realTitle(kidText(work, 'work-title'));
  const movementTitle = realTitle(kidText(root, 'movement-title'));
  let title = '';
  if (workTitle && movementTitle && workTitle !== movementTitle) {
    // Both present: usually "Sonata" + "I. Allegro"; avoid repeating when one contains the other.
    if (movementTitle.includes(workTitle)) title = movementTitle;
    else if (workTitle.includes(movementTitle)) title = workTitle;
    else title = `${workTitle} – ${movementTitle}`;
  } else {
    title = workTitle || movementTitle;
  }

  const ident = kid(root, 'identification');
  const creators = ident ? kids(ident, 'creator') : [];
  const byType = (t: string) =>
    creators
      .filter((c) => (c.getAttribute('type') ?? '').toLowerCase() === t)
      .map((c) => (c.textContent ?? '').trim())
      .filter(Boolean);
  let artist = byType('composer').join(', ');

  // Fall back to credit texts (title page) when the metadata is missing.
  const credits = kids(root, 'credit');
  const creditWords = (type: string) => {
    for (const c of credits) {
      const types = kids(c, 'credit-type').map((t) => (t.textContent ?? '').trim().toLowerCase());
      if (types.includes(type)) {
        const words = kids(c, 'credit-words')
          .map((w) => (w.textContent ?? '').trim())
          .filter(Boolean)
          .join(' ');
        if (words) return words.replace(/\s+/g, ' ');
      }
    }
    return '';
  };
  if (!title) title = realTitle(creditWords('title'));
  if (!artist) artist = creditWords('composer');

  const extra: string[] = [];
  const arr = byType('arranger');
  if (arr.length) extra.push(`Arr. ${arr.join(', ')}`);
  const lyr = byType('lyricist');
  if (lyr.length) extra.push(`Lyrics: ${lyr.join(', ')}`);
  if (ident) {
    for (const r of kids(ident, 'rights')) {
      const t = (r.textContent ?? '').trim();
      if (t) extra.push(t);
    }
  }
  return { title: title.replace(/\s+/g, ' ').trim(), artist: artist.trim(), notesText: extra.join('\n') };
}

// ------------------------------------------------------------------ part parsing

interface ParsedPart {
  id: string;
  voice: ScoreVoice;
  staves: number;
  noteCount: number;
}

function setHands(p: ParsedPart, f: (n: ScoreNote) => Hand): void {
  for (const m of p.voice.measures) for (const n of m.notes) n.hand = f(n);
}

function parsePart(id: string, rawMeasures: RawMeasure[]): ParsedPart {
  let divisions = 1;
  let transpose = 0;
  let staves = 1;
  let timeSig: { num: number; den: number } | null = null;
  let noteCount = 0;
  const measures: ScoreMeasure[] = [];

  for (const raw of rawMeasures) {
    const m = emptyMeasure(timeSig);
    // Positions inside the measure, in beats. Kept at full precision and only rounded when stored:
    // rounding every step would let tuplets drift (three triplet eighths of 0.3333333 add up to
    // 0.9999999), pushing downbeats before their bar line.
    let cursor = 0;
    let maxCursor = 0;
    let lastStart = 0;
    let hadContent = false;
    const advance = (beats: number) => {
      cursor = Math.max(0, cursor + beats);
      if (cursor > maxCursor) maxCursor = cursor;
    };

    for (const el of kids(raw.content)) {
      switch (el.localName) {
        case 'attributes': {
          const d = num(kidText(el, 'divisions'));
          if (d && d > 0) divisions = d;
          const st = num(kidText(el, 'staves'));
          if (st && st > staves) staves = Math.round(st);
          const tr = kid(el, 'transpose');
          if (tr) {
            const chrom = num(kidText(tr, 'chromatic')) ?? 0;
            const oct = num(kidText(tr, 'octave-change')) ?? 0;
            transpose = Math.round(chrom + 12 * oct);
          }
          const time = kid(el, 'time');
          if (time) {
            const ts = parseTime(time);
            if (ts) {
              timeSig = ts;
              // A time signature at the start of the measure applies to this measure.
              if (cursor < BEAT_EPS) m.timeSig = ts;
            }
          }
          const key = kids(el, 'key').find((k) => !k.getAttribute('number') || k.getAttribute('number') === '1');
          if (key) {
            const f = num(kidText(key, 'fifths'));
            if (f !== null) {
              const fifths = wrapFifths(f + fifthsShiftForSemitones(transpose));
              const modeText = (kidText(key, 'mode') ?? '').toLowerCase();
              const mode = modeText === 'minor' || modeText === 'aeolian' ? 'minor' : modeText === 'major' || modeText === 'ionian' ? 'major' : undefined;
              const offset = roundBeat(cursor);
              m.keys.push(mode ? { offset, fifths, mode } : { offset, fifths });
            }
          }
          break;
        }
        case 'note': {
          const res = readNote(el, divisions, transpose);
          if (res.grace) break;
          // A whole-measure rest may omit its duration: it lasts the full bar.
          if (res.measureRest && res.dur <= 0 && m.timeSig) res.dur = (m.timeSig.num * 4) / m.timeSig.den;
          const start = roundBeat(res.chord ? lastStart : cursor);
          // Chord notes share the onset of the previous note and do not move the cursor.
          if (!res.chord) {
            lastStart = cursor;
            advance(res.dur);
          }
          hadContent = true;
          if (res.dynamics !== null) m.dynamics.push({ offset: start, vel: res.dynamics, staff: res.staff });
          const dur = roundBeat(res.dur);
          if (res.midi === null || res.cue || dur <= 0) break;
          const note: ScoreNote = { offset: start, dur, midi: res.midi, tieStart: res.tieStart, staff: res.staff };
          if (res.vel !== null) note.vel = res.vel;
          if (res.finger !== null) note.finger = res.finger;
          m.notes.push(note);
          noteCount++;
          break;
        }
        case 'backup': {
          const d = num(kidText(el, 'duration'));
          if (d) cursor = Math.max(0, cursor - d / divisions);
          break;
        }
        case 'forward': {
          const d = num(kidText(el, 'duration'));
          if (d) {
            advance(d / divisions);
            hadContent = true;
          }
          break;
        }
        case 'direction': {
          const offsetDiv = num(kidText(el, 'offset')) ?? 0;
          const pos = roundBeat(Math.max(0, cursor + offsetDiv / divisions));
          const staffNum = num(kidText(el, 'staff'));
          const staff = staffNum !== null ? Math.round(staffNum) : undefined;
          const sound = kid(el, 'sound');
          let tempo = sound ? num(sound.getAttribute('tempo')) : null;
          let vel = sound ? soundDynamics(sound) : null;
          for (const dt of kids(el, 'direction-type')) {
            if (tempo === null) {
              const met = kid(dt, 'metronome');
              if (met) tempo = metronomeBpm(met);
            }
            if (vel === null) {
              const dyn = kid(dt, 'dynamics');
              if (dyn) vel = dynamicsElementVelocity(dyn);
            }
          }
          if (tempo !== null && tempo > 0) m.tempos.push({ offset: pos, bpm: tempo });
          if (vel !== null) m.dynamics.push(staff !== undefined ? { offset: pos, vel, staff } : { offset: pos, vel });
          break;
        }
        case 'sound': {
          const tempo = num(el.getAttribute('tempo'));
          const offset = roundBeat(cursor);
          if (tempo !== null && tempo > 0) m.tempos.push({ offset, bpm: tempo });
          const vel = soundDynamics(el);
          if (vel !== null) m.dynamics.push({ offset, vel });
          break;
        }
        case 'barline':
          readBarline(el, m);
          break;
        default:
          break;
      }
    }

    let length = maxCursor;
    // An empty, regular measure still lasts a full bar (silence); an empty pickup lasts nothing.
    if (length <= 0 && !hadContent && !raw.implicit && m.timeSig) length = (m.timeSig.num * 4) / m.timeSig.den;
    // Unrounded: linearizeScore sums measure lengths at full precision and rounds positions.
    m.length = length;
    measures.push(m);
  }
  return { id, voice: { id, measures }, staves, noteCount };
}

interface NoteRead {
  grace: boolean;
  measureRest: boolean;
  cue: boolean;
  chord: boolean;
  midi: number | null;
  dur: number;
  staff: number;
  tieStart: boolean;
  finger: number | null;
  vel: number | null;
  dynamics: number | null;
}

function readNote(el: Element, divisions: number, transpose: number): NoteRead {
  const grace = !!kid(el, 'grace');
  const cue = !!kid(el, 'cue');
  const chord = !!kid(el, 'chord');
  const durDiv = num(kidText(el, 'duration')) ?? 0;
  let dur = durDiv > 0 ? durDiv / divisions : 0;
  const restEl = kid(el, 'rest');
  const isRest = !!restEl;
  const measureRest = restEl?.getAttribute('measure') === 'yes';
  let midi: number | null = null;
  const pitch = kid(el, 'pitch');
  if (pitch && !isRest) {
    const step = (kidText(pitch, 'step') ?? '').toUpperCase();
    const octave = num(kidText(pitch, 'octave'));
    const alter = num(kidText(pitch, 'alter')) ?? 0;
    if (step in STEP_PC && octave !== null) midi = (octave + 1) * 12 + STEP_PC[step] + Math.round(alter) + transpose;
  }
  // Whole-measure rests sometimes omit the duration; handled by the measure length logic.
  // The duration stays unrounded (see parsePart).
  if (!Number.isFinite(dur) || dur < 0) dur = 0;
  const staffNum = num(kidText(el, 'staff'));
  const staff = staffNum !== null && staffNum >= 1 ? Math.round(staffNum) : 1;

  let tieStart = kids(el, 'tie').some((t) => t.getAttribute('type') === 'start');
  let finger: number | null = null;
  let dynamics: number | null = null;
  for (const notations of kids(el, 'notations')) {
    for (const t of kids(notations, 'tied')) {
      const type = t.getAttribute('type');
      if (type === 'start' || type === 'continue') tieStart = true;
    }
    for (const tech of kids(notations, 'technical')) {
      if (finger !== null) break;
      for (const f of kids(tech, 'fingering')) {
        if (f.getAttribute('substitution') === 'yes' || f.getAttribute('alternate') === 'yes') continue;
        const d = /[1-5]/.exec(f.textContent ?? '');
        if (d) {
          finger = parseInt(d[0], 10);
          break;
        }
      }
    }
    const dyn = kid(notations, 'dynamics');
    if (dyn && dynamics === null) dynamics = dynamicsElementVelocity(dyn);
  }
  // <note dynamics="..">: percentage of the default forte velocity (90).
  const pct = num(el.getAttribute('dynamics'));
  const vel = pct !== null && pct >= 0 ? clamp((pct / 100) * (90 / 127), 0.05, 1) : null;
  return { grace, measureRest, cue, chord, midi, dur, staff, tieStart, finger, vel, dynamics };
}

function parseTime(time: Element): { num: number; den: number } | null {
  if (kid(time, 'senza-misura')) return null;
  const beatsEls = kids(time, 'beats');
  const typeEls = kids(time, 'beat-type');
  if (beatsEls.length === 0 || typeEls.length === 0) return null;
  // Composite signatures (3/8 + 2/4) are summed over a common denominator.
  let totalQuarter = 0;
  let maxDen = 1;
  for (let i = 0; i < Math.min(beatsEls.length, typeEls.length); i++) {
    const beats = (beatsEls[i].textContent ?? '')
      .split('+')
      .map((x) => parseFloat(x))
      .filter((x) => Number.isFinite(x) && x > 0)
      .reduce((a, b) => a + b, 0);
    const den = parseFloat(typeEls[i].textContent ?? '');
    if (!(beats > 0) || !(den > 0)) continue;
    totalQuarter += (beats * 4) / den;
    maxDen = Math.max(maxDen, den);
  }
  if (!(totalQuarter > 0)) return null;
  const n = Math.round((totalQuarter * maxDen) / 4);
  if (n < 1 || n > 64 || !Number.isInteger(Math.log2(maxDen))) return null;
  return { num: n, den: maxDen };
}

function metronomeBpm(met: Element): number | null {
  const units = kids(met, 'beat-unit');
  const perMinute = firstNumber(kidText(met, 'per-minute'));
  if (units.length === 0 || perMinute === null || perMinute <= 0) return null;
  const unit = NOTE_TYPE_BEATS[(units[0].textContent ?? '').trim()];
  if (!unit) return null;
  // Dots apply to the first beat unit: count <beat-unit-dot> elements before the 2nd beat-unit.
  let dots = 0;
  for (let c = units[0].nextElementSibling; c && c.localName === 'beat-unit-dot'; c = c.nextElementSibling) dots++;
  const beats = unit * (2 - Math.pow(0.5, dots));
  return perMinute * beats;
}

function soundDynamics(sound: Element): number | null {
  const v = num(sound.getAttribute('dynamics'));
  return v !== null && v >= 0 ? clamp((v / 100) * (90 / 127), 0.05, 1) : null;
}

function dynamicsElementVelocity(dyn: Element): number | null {
  for (const c of kids(dyn)) {
    const mark = c.localName === 'other-dynamics' ? (c.textContent ?? '') : c.localName;
    const v = dynamicToVelocity(mark);
    if (v !== null) return v;
  }
  return null;
}

function readBarline(el: Element, m: ScoreMeasure): void {
  const location = el.getAttribute('location') ?? 'right';
  const repeat = kid(el, 'repeat');
  if (repeat) {
    const dir = repeat.getAttribute('direction');
    if (dir === 'forward') m.forward = true;
    else if (dir === 'backward') {
      const times = num(repeat.getAttribute('times'));
      m.backwardTimes = Math.max(m.backwardTimes, times !== null && times >= 2 ? Math.min(16, Math.round(times)) : 2);
    }
  }
  const ending = kid(el, 'ending');
  if (ending) {
    const type = ending.getAttribute('type');
    if (type === 'start') {
      const nums = parseEndingNumbers(ending.getAttribute('number') ?? ending.textContent ?? '');
      if (nums.length) m.endingStart = nums;
    } else if ((type === 'stop' || type === 'discontinue') && location !== 'left') {
      m.endingStop = true;
    }
  }
}
