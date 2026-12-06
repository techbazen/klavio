/**
 * Cloud ("wire") document format and pure conversions between local records and Firestore
 * documents. Binary data is represented as Uint8Array here; the Firestore adapter converts it
 * to/from Firestore Bytes.
 *
 *   users/{uid}                         { settings: SyncedSettings, settingsUpdatedAt }
 *   users/{uid}/songs/{songId}          WireSongDoc (user songs; built-ins only carry flags)
 *   users/{uid}/songs/{songId}/chunks/{n}  WireChunkDoc (only for very large songs)
 *   users/{uid}/progress/{songId}       WireProgressDoc
 *   users/{uid}/sessions/{sessionId}    WireSessionDoc
 *
 * Song metadata is stored as a JSON string (`meta`) so any future Song fields round-trip without
 * fighting Firestore's value restrictions (nested arrays, reserved map keys); title/artist are
 * duplicated top-level for readability in the console.
 */
import type {
  HandsSel,
  KeySigPoint,
  PracticeMode,
  PracticeSessionLog,
  Section,
  Song,
  SongProgress,
  SongSource,
  StepResult,
  TempoPoint,
  TimeSigPoint,
} from '../core/types';
import { decodeNotes, encodeNotes } from './codec';
import type { RemoteSongPayload } from './local';
import { pickSyncedSettings, type BuiltinFlags, type SettingsVersion, type SyncedSettings } from './merge';

export const WIRE_VERSION = 1;
/** Firestore's hard limit is 1 MiB; stay well below it (spec: < 900 KB). */
export const MAX_DOC_BYTES = 900_000;
/** Size of one chunk of encoded notes for very large songs. */
export const CHUNK_BYTES = 800_000;
/** Reserve for field names, metadata overhead etc. when deciding whether notes fit inline. */
const DOC_OVERHEAD = 4_096;

export interface WireSongDoc {
  id: string;
  v: number;
  updatedAt: number;
  source: SongSource;
  deleted: boolean;
  favorite: boolean;
  /** Built-in song: only favorite/deleted are meaningful (updatedAt = flags clock). */
  builtin?: boolean;
  title?: string;
  artist?: string;
  /** JSON of the remaining Song metadata. */
  meta?: string;
  /** Encoded notes (codec.ts) when stored inline. */
  notes?: Uint8Array | null;
  noteCount?: number;
  /** Number of chunk documents holding the encoded notes (0 = inline). */
  chunks?: number;
  /** Version tag shared by the main doc and its chunks (guards against mixing versions). */
  notesRev?: string;
}

export interface WireChunkDoc {
  n: number;
  rev: string;
  data: Uint8Array;
}

export interface WireStepResult {
  k: string;
  stars: number;
  accuracy: number;
  score: number;
  at: number;
}

export interface WireProgressDoc {
  songId: string;
  v: number;
  /** Stored as a list so step keys never clash with Firestore field-name rules. */
  best: WireStepResult[];
  lastPlayedAt: number;
  totalPracticeSec: number;
  playCount: number;
  updatedAt: number;
}

export type WireSessionDoc = PracticeSessionLog & { v: number };

export interface WireUserDoc {
  settings?: SyncedSettings;
  settingsUpdatedAt?: number;
}

// ------------------------------------------------------------------ helpers

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown, d = 0): number => (isNum(v) ? v : d);

/**
 * Firestore document id for a record id. Valid ids are used as-is; ids containing '/', reserved
 * names ('.', '..', '__x__') or very long ids are escaped (the doc also stores the real id).
 */
export function docIdFor(id: string): string {
  const ok = id.length > 0 && id.length <= 700 && !id.includes('/') && id !== '.' && id !== '..' && !/^__.*__$/.test(id) && !id.startsWith('x~');
  if (ok) return id;
  return `x~${encodeURIComponent(id).replace(/\./g, '%2E')}`.slice(0, 1400);
}

const SONG_TOP_KEYS = new Set(['id', 'notes', 'updatedAt', 'deleted', 'favorite', 'source']);

function songMetaJson(song: Song): string {
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(song)) if (!SONG_TOP_KEYS.has(k) && v !== undefined) meta[k] = v;
  return JSON.stringify(meta);
}

// ------------------------------------------------------------------ songs

export interface SongWire {
  doc: WireSongDoc;
  chunks: WireChunkDoc[];
}

/** Wire doc for a built-in song's user flags. */
export function builtinFlagsToWire(id: string, flags: BuiltinFlags): WireSongDoc {
  return {
    id,
    v: WIRE_VERSION,
    updatedAt: flags.updatedAt,
    source: 'builtin',
    builtin: true,
    favorite: !!flags.favorite,
    deleted: !!flags.deleted,
  };
}

/**
 * Wire representation of a user song. Deleted songs become small tombstones. Notes that would
 * push the document over MAX_DOC_BYTES are split into chunk documents tagged with `rev`.
 */
export function songToWire(
  song: Song,
  rev: string,
  limits: { maxDocBytes: number; chunkBytes: number } = { maxDocBytes: MAX_DOC_BYTES, chunkBytes: CHUNK_BYTES },
): SongWire {
  if (song.deleted) {
    return {
      doc: { id: song.id, v: WIRE_VERSION, updatedAt: song.updatedAt, source: song.source, deleted: true, favorite: false },
      chunks: [],
    };
  }
  const meta = songMetaJson(song);
  const encoded = encodeNotes(song.notes);
  const doc: WireSongDoc = {
    id: song.id,
    v: WIRE_VERSION,
    updatedAt: song.updatedAt,
    source: song.source,
    deleted: false,
    favorite: !!song.favorite,
    title: song.title.slice(0, 500),
    artist: (song.artist ?? '').slice(0, 500),
    meta,
    noteCount: song.notes.length,
    notesRev: rev,
  };
  const metaBytes = meta.length * 3; // worst-case UTF-8 size
  if (encoded.length + metaBytes + DOC_OVERHEAD <= limits.maxDocBytes) {
    doc.notes = encoded;
    doc.chunks = 0;
    return { doc, chunks: [] };
  }
  if (metaBytes + DOC_OVERHEAD > limits.maxDocBytes) throw new Error(`Song ${song.id} metadata is too large to sync`);
  const size = Math.max(1, Math.floor(limits.chunkBytes));
  const chunks: WireChunkDoc[] = [];
  for (let off = 0, n = 0; off < encoded.length; off += size, n++) {
    chunks.push({ n, rev, data: encoded.slice(off, off + size) });
  }
  doc.notes = null;
  doc.chunks = chunks.length;
  return { doc, chunks };
}

export type DecodedSongDoc = RemoteSongPayload | { kind: 'builtin'; id: string; flags: BuiltinFlags };

/** Parse the cheap part of a song doc (no note decoding). Returns null for malformed docs. */
export function peekSongDoc(raw: unknown): { id: string; updatedAt: number; builtin: boolean; deleted: boolean; chunks: number; notesRev: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Partial<WireSongDoc>;
  if (!isStr(d.id) || !d.id || !isNum(d.updatedAt)) return null;
  return {
    id: d.id,
    updatedAt: d.updatedAt,
    builtin: d.builtin === true || d.source === 'builtin',
    deleted: d.deleted === true,
    chunks: Math.max(0, Math.floor(num(d.chunks))),
    notesRev: isStr(d.notesRev) ? d.notesRev : '',
  };
}

/** Reassemble encoded notes from chunk docs; null when chunks are missing or from another version. */
export function joinChunks(chunks: readonly WireChunkDoc[], count: number, rev: string): Uint8Array | null {
  const parts: Uint8Array[] = new Array(count);
  for (const c of chunks) {
    if (!c || c.rev !== rev || !Number.isInteger(c.n) || c.n < 0 || c.n >= count) continue;
    if (!(c.data instanceof Uint8Array)) return null;
    parts[c.n] = c.data;
  }
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (!parts[i]) return null;
    total += parts[i].length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const DEFAULT_TEMPOS: TempoPoint[] = [{ beat: 0, bpm: 120 }];
const DEFAULT_TIMESIGS: TimeSigPoint[] = [{ beat: 0, num: 4, den: 4 }];
const DEFAULT_KEYSIGS: KeySigPoint[] = [{ beat: 0, fifths: 0 }];

/**
 * Decode a song doc. `chunkBytes` must be supplied for chunked songs (see joinChunks).
 * Throws on undecodable notes/metadata; returns null for structurally invalid docs.
 */
export function wireToSong(raw: unknown, chunkBytes?: Uint8Array | null): DecodedSongDoc | null {
  const peek = peekSongDoc(raw);
  if (!peek) return null;
  const d = raw as WireSongDoc;
  if (peek.builtin) {
    return { kind: 'builtin', id: peek.id, flags: { favorite: d.favorite === true, deleted: d.deleted === true, updatedAt: peek.updatedAt } };
  }
  if (peek.deleted) return { kind: 'tombstone', id: peek.id, updatedAt: peek.updatedAt };

  const bytes = peek.chunks > 0 ? chunkBytes : d.notes;
  if (!(bytes instanceof Uint8Array)) throw new Error(`Song ${peek.id}: note data missing`);
  const notes = decodeNotes(bytes);
  let meta: Record<string, unknown> = {};
  if (isStr(d.meta) && d.meta) {
    const parsed: unknown = JSON.parse(d.meta);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
  }
  const lastEnd = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
  const song: Song = {
    ...(meta as Partial<Song>),
    id: peek.id,
    title: isStr(meta.title) ? meta.title : isStr(d.title) ? d.title : '',
    artist: isStr(meta.artist) ? meta.artist : isStr(d.artist) ? d.artist : '',
    source: (isStr(d.source) ? d.source : 'midi') as SongSource,
    notes,
    tempos: Array.isArray(meta.tempos) && meta.tempos.length ? (meta.tempos as TempoPoint[]) : DEFAULT_TEMPOS,
    timeSigs: Array.isArray(meta.timeSigs) && meta.timeSigs.length ? (meta.timeSigs as TimeSigPoint[]) : DEFAULT_TIMESIGS,
    keySigs: Array.isArray(meta.keySigs) && meta.keySigs.length ? (meta.keySigs as KeySigPoint[]) : DEFAULT_KEYSIGS,
    sections: Array.isArray(meta.sections) ? (meta.sections as Section[]) : [],
    lengthBeats: isNum(meta.lengthBeats) ? meta.lengthBeats : Math.ceil(lastEnd / 4) * 4,
    difficulty: isNum(meta.difficulty) ? meta.difficulty : 1,
    tags: Array.isArray(meta.tags) ? (meta.tags as unknown[]).filter(isStr) : [],
    coverHue: isNum(meta.coverHue) ? meta.coverHue : 0,
    createdAt: isNum(meta.createdAt) ? meta.createdAt : peek.updatedAt,
    updatedAt: peek.updatedAt,
    favorite: d.favorite === true,
    deleted: false,
  };
  return { kind: 'song', song };
}

// ------------------------------------------------------------------ progress

export function progressToWire(p: SongProgress): WireProgressDoc {
  const best: WireStepResult[] = [];
  for (const [k, r] of Object.entries(p.best ?? {})) {
    if (!r) continue;
    best.push({ k, stars: num(r.stars), accuracy: num(r.accuracy), score: num(r.score), at: num(r.at) });
  }
  return {
    songId: p.songId,
    v: WIRE_VERSION,
    best,
    lastPlayedAt: num(p.lastPlayedAt),
    totalPracticeSec: num(p.totalPracticeSec),
    playCount: num(p.playCount),
    updatedAt: num(p.updatedAt),
  };
}

export function wireToProgress(raw: unknown): SongProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Partial<WireProgressDoc>;
  if (!isStr(d.songId) || !d.songId || !isNum(d.updatedAt)) return null;
  const best: Record<string, StepResult> = {};
  if (Array.isArray(d.best)) {
    for (const r of d.best) {
      if (!r || !isStr(r.k) || !r.k) continue;
      const stars = Math.max(0, Math.min(3, Math.round(num(r.stars)))) as StepResult['stars'];
      best[r.k] = { stars, accuracy: num(r.accuracy), score: num(r.score), at: num(r.at) };
    }
  }
  return {
    songId: d.songId,
    best,
    lastPlayedAt: num(d.lastPlayedAt),
    totalPracticeSec: num(d.totalPracticeSec),
    playCount: num(d.playCount),
    updatedAt: d.updatedAt,
  };
}

// ------------------------------------------------------------------ sessions

const MODES: readonly PracticeMode[] = ['learn', 'play', 'listen'];
const HANDS: readonly HandsSel[] = ['L', 'R', 'both'];

export function sessionToWire(s: PracticeSessionLog): WireSessionDoc {
  const out: Record<string, unknown> = { v: WIRE_VERSION };
  for (const [k, v] of Object.entries(s)) if (v !== undefined && k !== 'dirty') out[k] = v;
  return out as unknown as WireSessionDoc;
}

export function wireToSession(raw: unknown): PracticeSessionLog | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Partial<WireSessionDoc>;
  if (!isStr(d.id) || !d.id || !isStr(d.songId) || !isNum(d.startedAt) || !isNum(d.updatedAt)) return null;
  const { v: _v, ...rest } = d as WireSessionDoc;
  return {
    ...rest,
    id: d.id,
    songId: d.songId,
    startedAt: d.startedAt,
    durationSec: Math.max(0, num(d.durationSec)),
    mode: MODES.includes(d.mode as PracticeMode) ? (d.mode as PracticeMode) : 'learn',
    hands: HANDS.includes(d.hands as HandsSel) ? (d.hands as HandsSel) : 'both',
    speed: num(d.speed, 1),
    accuracy: num(d.accuracy),
    notesHit: num(d.notesHit),
    notesTotal: num(d.notesTotal),
    updatedAt: d.updatedAt,
  };
}

// ------------------------------------------------------------------ settings (user doc)

export function settingsToWire(s: SettingsVersion): WireUserDoc {
  return { settings: pickSyncedSettings(s.values), settingsUpdatedAt: s.updatedAt };
}

export function wireToSettings(raw: unknown): SettingsVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as WireUserDoc;
  if (!d.settings || typeof d.settings !== 'object' || !isNum(d.settingsUpdatedAt)) return null;
  return { values: pickSyncedSettings(d.settings), updatedAt: d.settingsUpdatedAt };
}
