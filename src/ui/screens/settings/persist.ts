/**
 * Settings writes from the Settings and Onboarding screens: the store is updated immediately
 * (so every screen reacts on the same frame) and the change is persisted to the repository,
 * debounced for continuous controls such as sliders.
 */
import { getAudioEngine } from '../../../audio/engine';
import type { AppSettings } from '../../../core/types';
import { useAppStore } from '../../appStore';
import { repo } from '../../data';
import { fmt } from '../../i18n';

const STR = {
  nl: { saveFailed: 'Opslaan lukte niet. Je wijziging geldt alleen tot je de app sluit.' },
  en: { saveFailed: 'Could not save. Your change only lasts until you close the app.' },
};

let pending: Partial<AppSettings> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<void> = Promise.resolve();

const VOLUME_KEYS = ['masterVolume', 'pianoVolume', 'metronomeVolume'] as const;

function applySideEffects(patch: Partial<AppSettings>, next: AppSettings) {
  if (VOLUME_KEYS.some((k) => k in patch)) {
    try {
      getAudioEngine().setVolumes({ master: next.masterVolume, piano: next.pianoVolume, metronome: next.metronomeVolume });
    } catch {
      /* audio is optional (no Web Audio): settings still apply */
    }
  }
  if ('language' in patch && typeof document !== 'undefined') document.documentElement.lang = next.language;
}

/** Persist everything that is waiting. Resolves when the write finished (never rejects). */
export function flushSettings(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const patch = pending;
  pending = {};
  if (Object.keys(patch).length === 0) return inflight;
  inflight = inflight
    .then(() => repo.saveSettings(patch))
    .then(() => undefined)
    .catch((e: unknown) => {
      console.error('saving settings failed', e);
      const st = useAppStore.getState();
      st.toast(fmt(STR, st.settings.language, 'saveFailed'), 'err');
    });
  return inflight;
}

/**
 * Apply a settings change now and persist it. `debounceMs` coalesces rapid changes (sliders);
 * 0 writes on the next tick.
 */
export function updateSettings(patch: Partial<AppSettings>, debounceMs = 0): void {
  const st = useAppStore.getState();
  const next: AppSettings = { ...st.settings, ...patch };
  st.setSettingsLocal(next);
  applySideEffects(patch, next);
  pending = { ...pending, ...patch };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flushSettings(), Math.max(0, debounceMs));
}

if (typeof window !== 'undefined') {
  // Never lose a slider change when the app is backgrounded or closed mid-debounce.
  window.addEventListener('pagehide', () => void flushSettings());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushSettings();
  });
}
