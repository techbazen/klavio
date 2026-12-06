/**
 * Standard MIDI File importer (built on @tonejs/midi).
 *
 * Ticks are converted to beats with the header PPQ. Tempo, time signature and key signature
 * maps come from the header. Drum tracks (channel 10, i.e. channel index 9) are never
 * playable. Every track gets a suggested role (right hand, left hand, split between hands, or
 * ignore) that the import editor can change through `applyTrackRoles`.
 */
import { Midi } from '@tonejs/midi';
import type { ImportTrack, SongDraft } from '../core/contracts';
import type { Hand, KeySigPoint, TempoPoint, TimeSigPoint } from '../core/types';
import { ImportErrors, isImportError } from './errors';
import { splitHands } from './handSplit';
import { handHintFromName, nameTokens } from './hints';
import {
  type DraftNote,
  decodeByteString,
  isPlaceholderTitle,
  mean,
  normalizeNotes,
  roundBeat,
  titleFromFileName,
} from './util';

export type TrackRole = ImportTrack['role'];

/** Order of key names in @tonejs/midi: index - 7 = number of fifths. */
const TONEJS_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const PC_OF: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** Major key fifths per tonic pitch class (enharmonic choice: the more common spelling). */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

/**
 * Converts a key signature as reported by @tonejs/midi to fifths.
 *
 * Note: @tonejs/midi reports the *major* key name that has the signature's number of
 * accidentals, plus the scale, i.e. A minor is reported as { key: 'C', scale: 'minor' }. Names
 * in that list therefore map directly to fifths. Other spellings (not produced by @tonejs/midi)
 * are interpreted as the tonic of the given scale.
 */
export function keyToFifths(key: string | undefined | null, scale?: string | null): number | null {
  if (!key) return null;
  const k = key.trim().replace('♯', '#').replace('♭', 'b');
  const idx = TONEJS_KEYS.indexOf(k);
  if (idx >= 0) return idx - 7;
  const m = /^([A-Ga-g])([#b]*)$/.exec(k);
  if (!m) return null;
  let pc = PC_OF[m[1].toUpperCase()];
  for (const ch of m[2]) pc += ch === '#' ? 1 : -1;
  pc = ((pc % 12) + 12) % 12;
  if ((scale ?? '').toLowerCase() === 'minor') pc = (pc + 3) % 12; // relative major
  return MAJOR_FIFTHS_BY_PC[pc];
}

// ------------------------------------------------------------------ reading

interface MidiFile {
  midi: Midi;
  ppq: number;
}

/** Locates the 'MThd' header, also inside RIFF (.rmi) wrappers. */
function findMthd(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 4, 4096);
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] === 0x4d && bytes[i + 1] === 0x54 && bytes[i + 2] === 0x68 && bytes[i + 3] === 0x64) return i;
  }
  return -1;
}

function readMidi(bytes: Uint8Array): MidiFile {
  if (!bytes || bytes.length === 0) throw ImportErrors.empty();
  const at = findMthd(bytes);
  if (at < 0) throw ImportErrors.corruptMidi();
  let midi: Midi;
  try {
    midi = new Midi(at === 0 ? bytes : bytes.subarray(at));
  } catch (e) {
    throw ImportErrors.corruptMidi(e);
  }
  const ppq = midi.header.ppq;
  if (!(typeof ppq === 'number' && ppq > 0)) throw ImportErrors.smpteMidi();
  return { midi, ppq };
}

interface TrackData {
  info: ImportTrack;
  notes: DraftNote[];
  meanPitch: number;
  isPiano: boolean;
  isBassInstrument: boolean;
}

function readTracks({ midi, ppq }: MidiFile): TrackData[] {
  const out: TrackData[] = [];
  midi.tracks.forEach((track, index) => {
    const isDrums = track.channel === 9 || track.instrument.percussion;
    const notes: DraftNote[] = [];
    for (const n of track.notes) {
      if (!Number.isFinite(n.ticks) || !Number.isFinite(n.durationTicks) || !Number.isFinite(n.midi)) continue;
      notes.push({
        midi: n.midi,
        start: roundBeat(n.ticks / ppq),
        dur: roundBeat(Math.max(0, n.durationTicks) / ppq),
        vel: Number.isFinite(n.velocity) ? n.velocity : 0.7,
        hand: 'R',
      });
    }
    if (notes.length === 0) return; // tempo/conductor tracks and empty tracks are not listed
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    let instrument = '';
    let family = '';
    try {
      instrument = track.instrument.name ?? '';
      family = track.instrument.family ?? '';
    } catch {
      // Unknown program numbers can make the lookup throw; the name is cosmetic.
    }
    out.push({
      info: {
        index,
        name: decodeByteString((track.name ?? '').trim()),
        instrument,
        noteCount: notes.length,
        minMidi: lo,
        maxMidi: hi,
        role: 'ignore',
        isDrums,
      },
      notes,
      meanPitch: mean(notes.map((n) => n.midi)),
      isPiano: !isDrums && track.instrument.number >= 0 && track.instrument.number <= 7,
      isBassInstrument: !isDrums && family === 'bass',
    });
  });
  return out;
}

/**
 * Suggests a role for every track:
 *  - drum tracks are ignored;
 *  - name hints ("RH", "Left Hand", "Bass", "Rechts", "melody", ...) decide first;
 *  - otherwise, with one candidate track it is split between the hands, with more the track
 *    with the highest mean pitch becomes the right hand and the lowest the left hand;
 *  - other tracks are ignored.
 * Among many instruments, piano tracks are preferred as candidates.
 */
function suggestTrackRoles(tracks: readonly TrackData[]): Map<number, TrackRole> {
  const roles = new Map<number, TrackRole>();
  for (const t of tracks) roles.set(t.info.index, 'ignore');
  const melodic = tracks.filter((t) => !t.info.isDrums);
  if (melodic.length === 0) return roles;
  if (melodic.length === 1) {
    roles.set(melodic[0].info.index, 'split');
    return roles;
  }

  const hinted = new Map<number, Hand>();
  for (const t of melodic) {
    const h = handHintFromName(t.info.name);
    if (h) hinted.set(t.info.index, h);
  }
  const hasR = [...hinted.values()].includes('R');
  const hasL = [...hinted.values()].includes('L');
  for (const [i, h] of hinted) roles.set(i, h);
  if (hasR && hasL) return roles;

  // Candidate pool for the missing hand(s): piano tracks if the file mixes instruments, and no
  // tiny tracks (a few effect notes) unless nothing else is left.
  let pool = melodic.filter((t) => !hinted.has(t.info.index));
  const pianos = pool.filter((t) => t.isPiano);
  if (pianos.length > 0 && pianos.length < pool.length) pool = pianos;
  const maxCount = Math.max(...pool.map((t) => t.info.noteCount), 0);
  const big = pool.filter((t) => t.info.noteCount >= Math.max(4, maxCount * 0.05));
  if (big.length > 0) pool = big;
  if (pool.length === 0) return roles;

  const byPitch = [...pool].sort((a, b) => b.meanPitch - a.meanPitch);
  if (!hasR && !hasL) {
    if (byPitch.length === 1) {
      roles.set(byPitch[0].info.index, 'split');
      return roles;
    }
    // A bass instrument track is the natural left hand.
    const bassTrack = byPitch.find((t) => t.isBassInstrument);
    const left = bassTrack ?? byPitch[byPitch.length - 1];
    const right = byPitch.find((t) => t !== left)!;
    roles.set(right.info.index, 'R');
    roles.set(left.info.index, 'L');
    return roles;
  }
  if (hasR) {
    const bassTrack = byPitch.find((t) => t.isBassInstrument);
    roles.set((bassTrack ?? byPitch[byPitch.length - 1]).info.index, 'L');
  } else {
    roles.set(byPitch[0].info.index, 'R');
  }
  return roles;
}

function readTempos({ midi, ppq }: MidiFile): TempoPoint[] {
  const raw = midi.header.tempos
    .filter((t) => Number.isFinite(t.bpm) && t.bpm > 0 && Number.isFinite(t.ticks))
    .map((t) => ({ beat: roundBeat(t.ticks / ppq), bpm: Math.round(t.bpm * 1000) / 1000 }))
    .sort((a, b) => a.beat - b.beat);
  const out: TempoPoint[] = [];
  for (const t of raw) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - t.beat) < 1e-9) {
      last.bpm = t.bpm; // the later event at the same tick wins
      continue;
    }
    if (last && last.bpm === t.bpm) continue;
    out.push({ ...t });
  }
  // MIDI default until the first tempo event is 120 bpm.
  if (out.length === 0 || out[0].beat > 0) out.unshift({ beat: 0, bpm: 120 });
  return out;
}

function readTimeSigs({ midi, ppq }: MidiFile): TimeSigPoint[] {
  const out: TimeSigPoint[] = [];
  const raw = [...midi.header.timeSignatures].sort((a, b) => a.ticks - b.ticks);
  for (const ts of raw) {
    const [num, den] = ts.timeSignature ?? [];
    if (!Number.isInteger(num) || num < 1 || num > 64) continue;
    if (!Number.isInteger(den) || den < 1 || den > 64 || (den & (den - 1)) !== 0) continue;
    const beat = roundBeat(ts.ticks / ppq);
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - beat) < 1e-9) {
      last.num = num;
      last.den = den;
      continue;
    }
    if (last && last.num === num && last.den === den) continue;
    out.push({ beat, num, den });
  }
  // MIDI default is 4/4.
  if (out.length === 0 || out[0].beat > 0) out.unshift({ beat: 0, num: 4, den: 4 });
  return out;
}

function readKeySigs({ midi, ppq }: MidiFile): KeySigPoint[] {
  const out: KeySigPoint[] = [];
  const raw = [...midi.header.keySignatures].sort((a, b) => a.ticks - b.ticks);
  for (const k of raw) {
    // @tonejs/midi reports an undefined key for out-of-range values (and for files written by
    // its own encoder); such entries are skipped and the key is detected from the notes.
    const fifths = keyToFifths(k.key, k.scale);
    if (fifths === null) continue;
    const beat = roundBeat(k.ticks / ppq);
    const mode: 'major' | 'minor' = k.scale === 'minor' ? 'minor' : 'major';
    const last = out[out.length - 1];
    if (last && Math.abs(last.beat - beat) < 1e-9) out.pop();
    const prev = out[out.length - 1];
    if (prev && prev.fifths === fifths && prev.mode === mode) continue;
    out.push({ beat, fifths, mode });
  }
  if (out.length && out[0].beat > 0) out[0] = { ...out[0], beat: 0 };
  return out;
}

const GENERIC_NAME_WORDS = new Set([
  'untitled', 'unnamed', 'track', 'tracks', 'seq', 'sequence', 'sequenced', 'midi', 'piano', 'grand', 'acoustic',
  'bright', 'electric', 'instrument', 'staff', 'part', 'voice', 'channel', 'copyright', 'tempo', 'conductor',
  'song', 'new', 'default', 'smf', 'file', 'by', 'and', 'the', 'hand', 'hands', 'solo', 'main', 'master', 'system',
  'setup', 'gs', 'gm', 'xg', 'reset', 'sound', 'organ', 'keyboard', 'keys',
]);

/** A MIDI sequence name worth using as a title (not "Track 1", "Piano", "RH", ...). */
function meaningfulName(name: string, trackNames: readonly string[]): boolean {
  const n = name.trim();
  if (n.length < 2 || n.length > 120) return false;
  if (isPlaceholderTitle(n)) return false;
  if (/[\u0000-\u001f]/.test(n)) return false;
  const tokens = nameTokens(n);
  if (tokens.length === 0) return false;
  if (tokens.every((t) => GENERIC_NAME_WORDS.has(t) || /^\d+$/.test(t))) return false;
  if (handHintFromName(n) && tokens.length <= 3) return false;
  // The first track's name doubles as sequence name; skip it when it is just an instrument label.
  if (trackNames.filter((t) => t.trim().toLowerCase() === n.toLowerCase()).length > 1) return false;
  return true;
}

// ------------------------------------------------------------------ building drafts

function buildDraft(
  file: MidiFile,
  tracks: TrackData[],
  roles: Map<number, TrackRole>,
  fileName: string | undefined,
  splitMidi: number | undefined,
): SongDraft {
  const fixed: DraftNote[] = [];
  const toSplit: DraftNote[] = [];
  for (const t of tracks) {
    const role = t.info.isDrums ? 'ignore' : (roles.get(t.info.index) ?? 'ignore');
    t.info.role = t.info.isDrums ? 'ignore' : role;
    if (role === 'R' || role === 'L') for (const n of t.notes) fixed.push({ ...n, hand: role });
    else if (role === 'split') for (const n of t.notes) toSplit.push({ ...n });
  }
  const split = toSplit.length ? splitHands(toSplit, splitMidi ?? 60) : [];
  const notes = normalizeNotes([...fixed, ...split]);
  if (notes.length === 0) {
    const melodic = tracks.filter((t) => !t.info.isDrums);
    if (melodic.length > 0 && melodic.every((t) => (roles.get(t.info.index) ?? 'ignore') === 'ignore')) {
      throw ImportErrors.allTracksIgnored();
    }
    throw ImportErrors.noNotes();
  }

  const fromFile = titleFromFileName(fileName, true);
  // Meta-event text arrives as one character per byte; decode UTF-8 / Windows-1252 properly.
  const headerName = decodeByteString((file.midi.header.name ?? '').trim());
  const useHeader = meaningfulName(headerName, file.midi.tracks.map((t) => decodeByteString(t.name ?? '')));
  const draft: SongDraft = {
    title: (useHeader ? headerName : fromFile.title) || (isPlaceholderTitle(headerName) ? '' : headerName) || 'MIDI',
    source: 'midi',
    notes,
    tempos: readTempos(file),
    timeSigs: readTimeSigs(file),
    tracks: tracks.map((t) => ({ ...t.info })),
  };
  // "Artist - Title.mid": only trusted when the title also comes from the file name.
  if (!useHeader && fromFile.artist) draft.artist = fromFile.artist;
  const keySigs = readKeySigs(file);
  if (keySigs.length) draft.keySigs = keySigs;
  if (fileName) draft.originalFileName = fileName;
  const texts = file.midi.header.meta
    .filter((m) => m.type === 'text' && m.text && m.text.trim().length > 2)
    .map((m) => decodeByteString(m.text.trim()))
    .slice(0, 5);
  if (texts.length) draft.notesText = texts.join('\n');
  return draft;
}

/** Parses a Standard MIDI File into a SongDraft with suggested track roles. */
export function parseMidi(bytes: Uint8Array, fileName?: string): SongDraft {
  try {
    const file = readMidi(bytes);
    const tracks = readTracks(file);
    if (tracks.length === 0 || tracks.every((t) => t.info.isDrums)) throw ImportErrors.noNotes();
    const roles = suggestTrackRoles(tracks);
    return buildDraft(file, tracks, roles, fileName, undefined);
  } catch (e) {
    if (isImportError(e)) throw e;
    throw ImportErrors.corruptMidi(e);
  }
}

/**
 * Re-imports a MIDI file with user-chosen track roles (from the import editor). Tracks not in
 * `roles` keep their suggested role. `splitMidi` is the split-point prior for 'split' tracks.
 */
export function applyTrackRoles(
  bytes: Uint8Array,
  roles: Record<number, TrackRole>,
  splitMidi?: number,
  fileName?: string,
): SongDraft {
  try {
    const file = readMidi(bytes);
    const tracks = readTracks(file);
    if (tracks.length === 0) throw ImportErrors.noNotes();
    const merged = suggestTrackRoles(tracks);
    for (const t of tracks) {
      const r = roles[t.info.index];
      if (r === 'L' || r === 'R' || r === 'split' || r === 'ignore') merged.set(t.info.index, r);
    }
    return buildDraft(file, tracks, merged, fileName, splitMidi);
  } catch (e) {
    if (isImportError(e)) throw e;
    throw ImportErrors.corruptMidi(e);
  }
}
