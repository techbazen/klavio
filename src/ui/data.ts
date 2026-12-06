/**
 * Single entry point the UI uses for persistence. Re-exports the data module so screens
 * never depend on storage internals (Dexie / Firestore).
 *
 * Expected API (implemented in src/data):
 *   hooks: useSongs(): Song[] | undefined, useSong(id): Song | null | undefined,
 *          useProgress(songId): SongProgress | undefined, useSettings(): AppSettings,
 *          useStats(): Stats | undefined
 *   repo:  listSongs, getSong, saveSong, deleteSong, toggleFavorite, getProgress,
 *          recordStepResult, addPracticeTime, logSession, listSessions, getSettings,
 *          saveSettings, stats
 */
export * from '../data/hooks';
export * as repo from '../data/repo';
