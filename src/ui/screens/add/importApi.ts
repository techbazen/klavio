/**
 * Thin adapter between the add/edit screens and the import module (src/import).
 * Every call into the importers goes through here, so the screens stay independent of the
 * exact importer signatures.
 */
import type { ImportTrack, SongDraft } from '../../../core/contracts';
import type { Song } from '../../../core/types';
import { ACCEPTED_EXTENSIONS, MAX_IMPORT_BYTES, importBytes } from '../../../import';
import { parseAbc } from '../../../import/abc';
import { estimateDifficulty, finalizeSong, simplifyArrangement, transposeSong } from '../../../import/analyze';
import { ImportErrors, isImportError } from '../../../import/errors';
import { applyTrackRoles } from '../../../import/midi';
import type { Lang } from '../../i18n';

export type TrackRole = ImportTrack['role'];
export type Arrangement = 'easy' | 'medium' | 'full';

/** Largest file the importers accept. */
export const MAX_FILE_BYTES = MAX_IMPORT_BYTES;
export const MAX_FILE_MB = Math.round(MAX_IMPORT_BYTES / (1024 * 1024));

/**
 * accept= list for the file picker. Android's picker filters by MIME type, and unknown
 * extensions (.musicxml, .mxl, .abc) map to none, so generic types are included to keep those
 * files selectable.
 */
export const FILE_ACCEPT = [
  ...ACCEPTED_EXTENSIONS,
  'audio/midi',
  'audio/x-midi',
  'audio/mid',
  'application/vnd.recordare.musicxml+xml',
  'application/vnd.recordare.musicxml',
  'application/xml',
  'text/xml',
  'text/plain',
  'application/octet-stream',
].join(',');

export const MIDI_ACCEPT = ['.mid', '.midi', '.kar', '.smf', '.rmi', 'audio/midi', 'audio/x-midi', 'audio/mid', 'application/octet-stream'].join(',');
export const XML_ACCEPT = [
  '.musicxml',
  '.xml',
  '.mxl',
  'application/vnd.recordare.musicxml+xml',
  'application/vnd.recordare.musicxml',
  'application/xml',
  'text/xml',
  'application/zip',
  'application/octet-stream',
].join(',');

/** Parse any supported file (MIDI, MusicXML, .mxl, ABC) into a draft. Throws ImportError. */
export async function parseFileBytes(bytes: Uint8Array, fileName: string): Promise<SongDraft> {
  return await importBytes(fileName, bytes);
}

/** Re-derive a MIDI draft with user-chosen track roles. Throws ImportError. */
export function rederiveMidi(bytes: Uint8Array, roles: Record<number, TrackRole>, splitMidi: number, fileName?: string): SongDraft {
  return applyTrackRoles(bytes, roles, splitMidi, fileName);
}

/** Parse ABC text typed by the user. Throws ImportError. */
export function parseAbcText(text: string): SongDraft {
  return parseAbc(text);
}

/** Turn a draft into a complete Song (ids, sections, difficulty, key detection ...). */
export function draftToSong(draft: SongDraft, id?: string): Song {
  return finalizeSong(draft, id ? { id } : {});
}

/** Transpose by semitones (0 returns the song unchanged). */
export function transposed(song: Song, semitones: number): Song {
  return semitones ? transposeSong(song, semitones) : song;
}

/** Recompute the 1..10 difficulty after the music changed (hands, tempo). */
export function rescored(song: Song): Song {
  return { ...song, difficulty: estimateDifficulty(song) };
}

/** Simplified version of a song for the arrangement preview. */
export function arranged(song: Song, arrangement: Arrangement): Song {
  return arrangement === 'full' ? song : simplifyArrangement(song, arrangement);
}

/** The importer's own "file too large" error, so it is shown like every other import error. */
export function fileTooLargeError(): Error {
  return ImportErrors.tooLarge(MAX_FILE_MB);
}

/** User-facing message for any error thrown while importing. */
export function importErrorText(e: unknown, lang: Lang, fallback: string): string {
  if (isImportError(e)) return lang === 'nl' ? e.messageNl : e.messageEn;
  return fallback;
}
