/**
 * State model of the import flow: one ImportItem per file (or typed ABC tune), with the user's
 * choices kept per item so switching between files never loses edits.
 */
import type { ImportTrack, SongDraft } from '../../../core/contracts';
import type { Song } from '../../../core/types';
import { draftToSong, rederiveMidi, transposed, type TrackRole } from './importApi';
import { applyHandMode, cleanTitle, newId, suggestSplit, titleFromFile, type HandMode } from './songTools';

export type ItemStatus = 'reading' | 'ready' | 'error' | 'saved' | 'skipped';

export interface ImportEdit {
  title: string;
  artist: string;
  /** MIDI only: role per track index. */
  roles: Record<number, TrackRole>;
  /** Split point (sounding pitch, i.e. after transposition). */
  split: number;
  transpose: number;
  /** Non-MIDI drafts: what to do with the hands from the file. */
  handMode: HandMode;
}

export interface ImportItem {
  key: string;
  /** Stable id of the song this item becomes (saving twice overwrites instead of duplicating). */
  songId: string;
  fileName: string;
  origin: 'file' | 'abc';
  status: ItemStatus;
  bytes?: Uint8Array;
  /** Current draft (MIDI: re-derived with the chosen track roles). */
  draft?: SongDraft;
  tracks?: ImportTrack[];
  edit: ImportEdit;
  /** Import failure (ImportError or anything else). */
  error?: unknown;
  /** The last re-derivation failed; `draft` still holds the previous good one. */
  rederiveError?: unknown;
  /** All melodic tracks are ignored. */
  noTracks?: boolean;
}

export function newReadingItem(fileName: string): ImportItem {
  return {
    key: newId('imp'),
    songId: newId(),
    fileName,
    origin: 'file',
    status: 'reading',
    edit: { title: '', artist: '', roles: {}, split: 60, transpose: 0, handMode: 'keep' },
  };
}

/** Item state after a successful parse. */
export function readyItem(item: ImportItem, draft: SongDraft, bytes: Uint8Array | undefined): ImportItem {
  const fromFile = titleFromFile(item.fileName || '');
  const title = cleanTitle(draft.title || '') || fromFile.title;
  const artist = (draft.artist ?? '').trim() || (title === fromFile.title ? fromFile.artist : '');
  const tracks = draft.source === 'midi' && draft.tracks?.length ? draft.tracks.map((tr) => ({ ...tr })) : undefined;
  const roles: Record<number, TrackRole> = {};
  if (tracks) for (const tr of tracks) roles[tr.index] = tr.isDrums ? 'ignore' : tr.role;
  return {
    ...item,
    status: 'ready',
    bytes,
    draft,
    tracks,
    error: undefined,
    rederiveError: undefined,
    noTracks: false,
    // MIDI drafts were split at middle C by the importer; other files get a split that fits their hands.
    edit: { ...item.edit, title, artist, roles, split: tracks ? 60 : suggestSplit(draft.notes), transpose: 0, handMode: 'keep' },
  };
}

export function isMidiItem(item: ImportItem): boolean {
  return !!item.tracks && !!item.bytes;
}

export function usesSplit(item: ImportItem): boolean {
  if (isMidiItem(item)) return Object.values(item.edit.roles).some((r) => r === 'split');
  return item.edit.handMode === 'split';
}

/** Split point in the pitch of the file (the user picks it in sounding pitch). */
function fileSplit(edit: ImportEdit): number {
  return Math.max(21, Math.min(108, edit.split - edit.transpose));
}

/**
 * Apply a change to an item's edit; re-derives the MIDI draft when roles / split change.
 * Never throws: a failed re-derivation keeps the previous draft and flags the item.
 */
export function applyEdit(item: ImportItem, patch: Partial<ImportEdit>): ImportItem {
  const edit: ImportEdit = { ...item.edit, ...patch, roles: patch.roles ? { ...patch.roles } : item.edit.roles };
  const next: ImportItem = { ...item, edit };
  if (!isMidiItem(item) || !item.bytes || !item.tracks) return next;
  const anySplit = Object.values(edit.roles).some((r) => r === 'split');
  const needs =
    patch.roles !== undefined ||
    (anySplit && (patch.split !== undefined || patch.transpose !== undefined) && fileSplit(edit) !== fileSplit(item.edit));
  if (!needs) return next;
  const melodic = item.tracks.filter((tr) => !tr.isDrums);
  if (melodic.length > 0 && melodic.every((tr) => (edit.roles[tr.index] ?? 'ignore') === 'ignore')) {
    return { ...next, noTracks: true, rederiveError: undefined };
  }
  try {
    const draft = rederiveMidi(item.bytes, edit.roles, fileSplit(edit), item.fileName || undefined);
    return { ...next, draft, noTracks: false, rederiveError: undefined };
  } catch (e) {
    return { ...next, noTracks: false, rederiveError: e };
  }
}

/** Build the song this item would save as (without title/artist for live previews). */
export function buildPreviewSong(item: ImportItem): Song | null {
  const draft = item.draft;
  if (!draft) return null;
  const notes = isMidiItem(item) ? draft.notes : applyHandMode(draft.notes, item.edit.handMode, fileSplit(item.edit));
  const song = draftToSong({ ...draft, notes }, item.songId);
  return { ...transposed(song, item.edit.transpose), id: item.songId };
}

export function finalSong(item: ImportItem, untitled: string): Song | null {
  const song = buildPreviewSong(item);
  if (!song) return null;
  const now = Date.now();
  return {
    ...song,
    id: item.songId,
    title: item.edit.title.trim() || untitled,
    artist: item.edit.artist.trim(),
    originalFileName: item.fileName || song.originalFileName,
    deleted: false,
    createdAt: song.createdAt || now,
    updatedAt: now,
  };
}

export function canSave(item: ImportItem): boolean {
  return item.status === 'ready' && !!item.draft && !item.noTracks && !item.rederiveError;
}
