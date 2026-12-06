/**
 * Loads the built-in song library (src/songs/builtin.ts) into complete Song objects.
 *
 * The result is deterministic: song ids are `builtin-<slug>` and the timestamps are fixed, so
 * loading twice yields deep-equal songs and the repository can detect real content changes by
 * hashing them. Songs are ordered as in BUILTIN_SONGS (roughly from easiest to hardest, then the
 * warm-up exercises); createdAt decreases along that order so a "newest first" listing shows the
 * easiest songs first.
 */
import type { Song } from '../core/types';
import { parseAbc } from '../import/abc';
import { finalizeSong } from '../import/analyze';
import { BUILTIN_SONGS, type BuiltinSong } from './builtin';

/** Prefix of the ids of all built-in songs. */
export const BUILTIN_ID_PREFIX = 'builtin-';

/** Fixed creation time of the library (2025-01-01T00:00:00Z); see builtinCreatedAt. */
export const BUILTIN_CREATED_AT = Date.UTC(2025, 0, 1);

/** Song id of a built-in entry. */
export function builtinSongId(slug: string): string {
  return `${BUILTIN_ID_PREFIX}${slug}`;
}

export function isBuiltinSongId(id: string): boolean {
  return id.startsWith(BUILTIN_ID_PREFIX);
}

/** Fixed timestamp for the entry at `index`: one minute earlier for every next entry. */
export function builtinCreatedAt(index: number): number {
  return BUILTIN_CREATED_AT - index * 60_000;
}

/** Parses one library entry into a Song. Throws (an ImportError) when its ABC is invalid. */
export function buildBuiltinSong(entry: BuiltinSong, index: number): Song {
  const draft = parseAbc(entry.abc);
  // The library entry is the source of truth for the metadata, not the ABC header.
  draft.title = entry.title;
  draft.artist = entry.artist;
  draft.notesText = entry.notesText;
  draft.source = 'builtin';
  delete draft.originalFileName;
  const song = finalizeSong(draft, { id: builtinSongId(entry.id), now: builtinCreatedAt(index) });
  song.tags = [...entry.tags];
  song.difficulty = Math.min(10, Math.max(1, Math.round(entry.difficulty)));
  return song;
}

/**
 * All built-in songs as Song objects (fresh objects on every call). An entry that fails to
 * parse is logged and skipped so one broken arrangement cannot take the whole library down;
 * the unit tests make sure that never happens for the shipped entries.
 */
export function loadBuiltinSongs(): Song[] {
  const songs: Song[] = [];
  BUILTIN_SONGS.forEach((entry, index) => {
    try {
      songs.push(buildBuiltinSong(entry, index));
    } catch (e) {
      console.error(`Built-in song "${entry.id}" could not be loaded`, e);
    }
  });
  return songs;
}
