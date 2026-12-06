/**
 * Backup export/import as JSON. Exports the user's own songs (built-in songs ship with the app;
 * only their favourite flags are kept), all progress, practice sessions and settings. Import
 * merges: songs are upserted by id, best results are kept, sessions are upserted by id.
 */
import type { AppSettings, PracticeSessionLog, Song, SongProgress } from '../../../core/types';
import { repo } from '../../data';

export const BACKUP_APP = 'klavio';
export const BACKUP_VERSION = 1;

export interface KlavioBackup {
  app: typeof BACKUP_APP;
  kind: 'backup';
  version: number;
  exportedAt: string;
  appVersion: string;
  settings: Partial<AppSettings>;
  songs: Song[];
  /** Ids of built-in songs marked as favourite. */
  builtinFavorites: string[];
  progress: SongProgress[];
  sessions: PracticeSessionLog[];
}

export async function buildBackup(appVersion: string): Promise<KlavioBackup> {
  const [songs, progress, sessions, settings] = await Promise.all([repo.listSongs(), repo.listProgress(), repo.listSessions(), repo.getSettings()]);
  return {
    app: BACKUP_APP,
    kind: 'backup',
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion,
    settings,
    songs: songs.filter((s) => s.source !== 'builtin'),
    builtinFavorites: songs.filter((s) => s.source === 'builtin' && s.favorite).map((s) => s.id),
    progress,
    sessions,
  };
}

export function backupFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `klavio-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`;
}

/** Start a download of `text`; returns false when the browser refused. */
export function downloadText(fileName: string, text: string): boolean {
  try {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return true;
  } catch (e) {
    console.warn('download failed', e);
    return false;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ validation

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';

function validSong(v: unknown): v is Song {
  if (!isObj(v)) return false;
  if (!str(v.id) || !v.id || !str(v.title) || !Array.isArray(v.notes)) return false;
  if (!Array.isArray(v.tempos) || v.tempos.length === 0 || !Array.isArray(v.timeSigs) || !Array.isArray(v.keySigs) || !Array.isArray(v.sections)) return false;
  if (!fin(v.lengthBeats) || !fin(v.difficulty)) return false;
  return v.notes.every(
    (n) => isObj(n) && fin(n.midi) && n.midi >= 0 && n.midi <= 127 && fin(n.start) && fin(n.dur) && n.dur > 0 && (n.hand === 'L' || n.hand === 'R'),
  );
}

function validProgress(v: unknown): v is SongProgress {
  return isObj(v) && str(v.songId) && !!v.songId && isObj(v.best);
}

function validSession(v: unknown): v is PracticeSessionLog {
  return isObj(v) && str(v.id) && !!v.id && str(v.songId) && !!v.songId && fin(v.startedAt);
}

export interface ParsedBackup {
  backup: KlavioBackup;
  /** Records that failed validation and will be skipped. */
  invalid: number;
}

export type ParseResult = { ok: true; value: ParsedBackup } | { ok: false; error: 'invalid' | 'empty' };

export function parseBackup(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (!isObj(raw) || raw.app !== BACKUP_APP || !fin(raw.version) || raw.version > BACKUP_VERSION) return { ok: false, error: 'invalid' };
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const songsIn = arr(raw.songs);
  const progressIn = arr(raw.progress);
  const sessionsIn = arr(raw.sessions);
  const songs = songsIn.filter(validSong);
  const progress = progressIn.filter(validProgress);
  const sessions = sessionsIn.filter(validSession);
  const builtinFavorites = arr(raw.builtinFavorites).filter((x): x is string => str(x) && !!x);
  const invalid = songsIn.length - songs.length + (progressIn.length - progress.length) + (sessionsIn.length - sessions.length);
  const settings = isObj(raw.settings) ? repo.sanitizeSettings(raw.settings) : {};
  if (!songs.length && !progress.length && !sessions.length && !builtinFavorites.length && !Object.keys(settings).length) {
    return { ok: false, error: 'empty' };
  }
  return {
    ok: true,
    value: {
      invalid,
      backup: {
        app: BACKUP_APP,
        kind: 'backup',
        version: raw.version,
        exportedAt: str(raw.exportedAt) ? raw.exportedAt : '',
        appVersion: str(raw.appVersion) ? raw.appVersion : '',
        settings,
        songs,
        builtinFavorites,
        progress,
        sessions,
      },
    },
  };
}

export interface RestoreSummary {
  songs: number;
  sessions: number;
  progress: number;
  failed: number;
  /** Settings as merged and saved (apply to the store). */
  settings: AppSettings;
}

/** Write a parsed backup into the local database. Never touches `onboarded`. */
export async function restoreBackup(b: KlavioBackup, onProgress?: (fraction: number) => void): Promise<RestoreSummary> {
  const total = Math.max(1, b.songs.length + b.progress.length + b.sessions.length + b.builtinFavorites.length + 1);
  let done = 0;
  let failed = 0;
  let songs = 0;
  let sessions = 0;
  let progress = 0;
  const step = () => onProgress?.(++done / total);

  for (const s of b.songs) {
    try {
      await repo.saveSong({ ...s, source: s.source === 'builtin' ? 'midi' : s.source, deleted: false });
      songs++;
    } catch (e) {
      console.warn('restore song failed', s.id, e);
      failed++;
    }
    step();
  }
  for (const id of b.builtinFavorites) {
    try {
      await repo.setFavorite(id, true);
    } catch {
      /* built-in song no longer shipped */
    }
    step();
  }
  for (const p of b.progress) {
    try {
      const existing = await repo.getProgress(p.songId);
      for (const [key, r] of Object.entries(p.best)) {
        if (isObj(r) && fin(r.score)) await repo.recordStepResult(p.songId, key, r);
      }
      const extra = (fin(p.totalPracticeSec) ? p.totalPracticeSec : 0) - (existing?.totalPracticeSec ?? 0);
      if (extra > 0) await repo.addPracticeTime(p.songId, extra);
      progress++;
    } catch (e) {
      console.warn('restore progress failed', p.songId, e);
      failed++;
    }
    step();
  }
  for (const s of b.sessions) {
    try {
      await repo.logSession(s);
      sessions++;
    } catch (e) {
      console.warn('restore session failed', s.id, e);
      failed++;
    }
    step();
  }
  const { onboarded: _ignored, ...rest } = b.settings;
  const settings = await repo.saveSettings(rest);
  step();
  return { songs, sessions, progress, failed, settings };
}
