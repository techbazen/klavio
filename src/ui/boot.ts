import { useAppStore } from './appStore';
import { repo } from './data';

/** App start: settings -> built-in songs -> optional cloud sync -> service worker. */
export async function boot() {
  try {
    const settings = await repo.getSettings();
    useAppStore.getState().setSettingsLocal(settings);
  } catch (e) {
    console.error('settings load failed', e);
    useAppStore.setState({ settingsLoaded: true });
  }
  try {
    const [{ loadBuiltinSongs }, { ensureBuiltinSongs }] = await Promise.all([
      import('../songs/library'),
      import('../data/repo'),
    ]);
    await ensureBuiltinSongs(loadBuiltinSongs);
  } catch (e) {
    console.error('builtin songs failed', e);
  }
  // Cloud sync is optional: only when Firebase config is available (Firebase Hosting / env).
  setTimeout(async () => {
    try {
      const sync = await import('../data/sync');
      await sync.startSync?.();
    } catch (e) {
      console.info('cloud sync not started', e);
    }
  }, 1500);
  registerServiceWorker();
  keepScreenAwakeWhenPlaying();
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  navigator.serviceWorker.register('sw.js').catch((e) => console.info('sw registration failed', e));
}

function keepScreenAwakeWhenPlaying() {
  // Handled per-screen by the Player (navigator.wakeLock); nothing global needed.
}
