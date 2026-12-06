import { create } from 'zustand';
import { toast, useAppStore } from './appStore';
import { repo } from './data';
import { debugHook, installDebugHook } from './debugHook';
import { navigate } from './router';
import { diag, installDiagnostics } from './services/diagnostics';

/** A new app version is waiting; applied only when the user agrees (never during play). */
export const useUpdateStore = create<{ waiting: ServiceWorker | null; apply: () => void }>((set, get) => ({
  waiting: null,
  apply: () => {
    const w = get().waiting;
    if (!w) return;
    w.postMessage({ type: 'SKIP_WAITING' });
    set({ waiting: null });
  },
}));

/** App start: settings -> built-in songs -> optional cloud sync -> service worker. */
export async function boot() {
  installDiagnostics();
  installDebugHook();
  Object.assign(debugHook, { repo, navigate, store: useAppStore, input: () => import('./services/input').then((m) => m.getInputService()) });
  try {
    const { prepareStorage } = await import('../data/db');
    if ((await prepareStorage()) === 'memory') {
      diag('warn', 'IndexedDB unavailable: using in-memory storage');
      setTimeout(() => toast(useAppStore.getState().settings.language === 'en' ? 'Storage is unavailable here: progress is kept only until you close the app.' : 'Opslag is hier niet beschikbaar: je voortgang blijft alleen bewaard tot je de app sluit.'), 2500);
    }
  } catch (e) {
    diag('error', `storage probe failed: ${String(e)}`);
  }
  try {
    const settings = await repo.getSettings();
    useAppStore.getState().setSettingsLocal(settings);
  } catch (e) {
    console.error('settings load failed', e);
    diag('error', `settings load failed: ${String(e)}`);
    useAppStore.setState({ settingsLoaded: true });
  }
  try {
    const [{ loadBuiltinSongs }, { ensureBuiltinSongs }] = await Promise.all([import('../songs/library'), import('../data/repo')]);
    await ensureBuiltinSongs(loadBuiltinSongs);
  } catch (e) {
    console.error('builtin songs failed', e);
    diag('error', `builtin songs failed: ${String(e)}`);
  }
  // Ask the browser not to evict our local-first library.
  navigator.storage?.persist?.().catch(() => undefined);
  // Cloud sync is optional: only when Firebase config is available (Firebase Hosting / env).
  setTimeout(async () => {
    try {
      const sync = await import('../data/sync');
      await sync.startSync();
    } catch (e) {
      diag('info', `cloud sync not started: ${String(e)}`);
    }
  }, 1200);
  registerServiceWorker();
}

function registerServiceWorker() {
  if (!__PWA__ || !('serviceWorker' in navigator) || import.meta.env.DEV) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker
    .register('sw.js')
    .then((reg) => {
      const check = () => {
        if (reg.waiting && navigator.serviceWorker.controller) useUpdateStore.setState({ waiting: reg.waiting });
      };
      check();
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => nw.state === 'installed' && check());
      });
      // look for updates when the app comes back to the foreground
      document.addEventListener('visibilitychange', () => !document.hidden && reg.update().catch(() => undefined));
    })
    .catch((e) => diag('warn', `sw registration failed: ${String(e)}`));
}
