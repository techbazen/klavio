/**
 * Public entry point of the import module: format detection and one-call import of a file's
 * bytes into a SongDraft (and, via finalizeSong, into a Song).
 */
import type { SongDraft } from '../core/contracts';
import type { Song } from '../core/types';
import { parseAbc } from './abc';
import { finalizeSong, type FinalizeOptions } from './analyze';
import { ImportError, ImportErrors, isImportError } from './errors';
import { parseMidi } from './midi';
import { parseMusicXml, parseMxl } from './musicxml';
import { decodeText } from './util';

export type ImportFormat = 'midi' | 'musicxml' | 'mxl' | 'abc' | 'unknown';

/** Largest file we try to import. Real scores are far smaller; this guards memory on tablets. */
export const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

/** File extensions accepted by the file picker. */
export const ACCEPTED_EXTENSIONS = ['.mid', '.midi', '.kar', '.smf', '.rmi', '.musicxml', '.xml', '.mxl', '.abc', '.txt'];

function startsWith(bytes: Uint8Array, ascii: string, at = 0): boolean {
  if (bytes.length < at + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) if (bytes[at + i] !== ascii.charCodeAt(i)) return false;
  return true;
}

function extensionOf(fileName: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return m ? m[1].toLowerCase() : '';
}

/** Heuristic: does this text look like ABC notation? */
export function looksLikeAbc(text: string): boolean {
  const hasK = /^K:/m.test(text);
  const fields = (text.match(/^[XTMLQCKV]:/gm) ?? []).length;
  if (/^X:\s*\d*/m.test(text) && hasK) return true;
  return hasK && fields >= 2;
}

/**
 * Detects the file format from magic bytes and content, falling back to the extension.
 * MIDI: 'MThd' (also inside RIFF/RMID); zip ('PK') = compressed MusicXML; XML with a
 * <score-partwise>/<score-timewise> root = MusicXML; ABC by its header fields.
 */
export function detectFormat(fileName: string, bytes: Uint8Array): ImportFormat {
  const ext = extensionOf(fileName ?? '');
  if (bytes && bytes.length >= 4) {
    if (startsWith(bytes, 'MThd')) return 'midi';
    if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'RMID', 8)) return 'midi';
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05) && (bytes[3] === 0x04 || bytes[3] === 0x06)) {
      return 'mxl';
    }
  }
  if (bytes && bytes.length > 0) {
    const head = decodeText(bytes.subarray(0, Math.min(bytes.length, 256 * 1024)));
    if (/<score-(partwise|timewise)[\s>]/.test(head)) return 'musicxml';
    const trimmed = head.replace(/^\s+/, '');
    if (!trimmed.startsWith('<') && looksLikeAbc(head)) return 'abc';
    if (trimmed.startsWith('<') && (ext === 'xml' || ext === 'musicxml')) return 'musicxml';
  }
  switch (ext) {
    case 'mid':
    case 'midi':
    case 'kar':
    case 'smf':
    case 'rmi':
      return 'midi';
    case 'mxl':
      return 'mxl';
    case 'musicxml':
    case 'xml':
      return 'musicxml';
    case 'abc':
      return 'abc';
    default:
      return 'unknown';
  }
}

/** MuseScore's own formats: .mscx (XML with a <museScore> root) or the .mscz archive. */
function looksLikeMuseScore(fileName: string, bytes: Uint8Array): boolean {
  if (/\.msc[zx]$/i.test(fileName ?? '')) return true;
  const head = decodeText(bytes.subarray(0, Math.min(bytes.length, 4096)));
  return /<museScore[\s>]/.test(head);
}

/**
 * Imports a file's bytes as a SongDraft. Throws ImportError (with Dutch and English messages)
 * for empty, too large, unrecognised, damaged or note-less files.
 */
export async function importBytes(fileName: string, bytes: Uint8Array): Promise<SongDraft> {
  if (!bytes || bytes.length === 0) throw ImportErrors.empty();
  if (bytes.length > MAX_IMPORT_BYTES) throw ImportErrors.tooLarge(Math.round(MAX_IMPORT_BYTES / (1024 * 1024)));
  const format = detectFormat(fileName, bytes);
  let draft: SongDraft;
  try {
    switch (format) {
      case 'midi':
        draft = parseMidi(bytes, fileName);
        break;
      case 'mxl':
        draft = parseMxl(bytes, fileName);
        break;
      case 'musicxml':
        draft = parseMusicXml(decodeText(bytes), fileName);
        break;
      case 'abc':
        draft = parseAbc(decodeText(bytes), fileName);
        break;
      default:
        throw looksLikeMuseScore(fileName, bytes) ? ImportErrors.museScore() : ImportErrors.unknownFormat();
    }
  } catch (e) {
    if (isImportError(e)) throw e;
    throw ImportErrors.generic(e);
  }
  if (!draft.notes || draft.notes.length === 0) throw ImportErrors.noNotes();
  if (fileName && !draft.originalFileName) draft.originalFileName = fileName;
  return draft;
}

/** Convenience: reads a browser File and imports it. */
export async function importFile(file: Blob & { name: string }): Promise<SongDraft> {
  if (!file || file.size === 0) throw ImportErrors.empty();
  if (file.size > MAX_IMPORT_BYTES) throw ImportErrors.tooLarge(Math.round(MAX_IMPORT_BYTES / (1024 * 1024)));
  let buf: ArrayBuffer;
  try {
    buf = await file.arrayBuffer();
  } catch (e) {
    throw ImportErrors.generic(e);
  }
  return importBytes(file.name, new Uint8Array(buf));
}

/** Convenience: imports and finalizes in one step. */
export async function importSong(fileName: string, bytes: Uint8Array, opts?: FinalizeOptions): Promise<Song> {
  return finalizeSong(await importBytes(fileName, bytes), opts);
}

export { ImportError, ImportErrors, isImportError };
export { parseMidi, applyTrackRoles, keyToFifths, type TrackRole } from './midi';
export { parseMusicXml, parseMxl, extractMxlScore, MAX_MXL_UNPACKED_BYTES } from './musicxml';
export { parseAbc } from './abc';
export { splitHands, clusterIndices, CLUSTER_WINDOW, MAX_HAND_SPAN } from './handSplit';
export {
  finalizeSong,
  simplifyArrangement,
  transposeSong,
  songStats,
  detectKey,
  computeSections,
  estimateDifficulty,
  difficultyFeatures,
  coverHueFor,
  type ArrangementLevel,
  type FinalizeOptions,
  type SongStats,
  type DifficultyFeatures,
} from './analyze';
