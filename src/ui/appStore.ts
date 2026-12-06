import { create } from 'zustand';
import type { PracticeOptions } from '../core/contracts';
import { DEFAULT_SETTINGS, type AppSettings } from '../core/types';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'err';
}

/** What the Player should start with (set by the song screen before navigating). */
export interface PlayConfig {
  songId: string;
  stepKey: string | null;
  opts: Partial<PracticeOptions>;
  arrangement: 'easy' | 'medium' | 'full';
  /** Title shown in the HUD for the step, e.g. "Deel 2 · Rechterhand". */
  stepTitle?: string;
}

interface AppState {
  settings: AppSettings;
  settingsLoaded: boolean;
  toasts: Toast[];
  playConfig: PlayConfig | null;
  setSettingsLocal: (s: AppSettings) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  setPlayConfig: (c: PlayConfig | null) => void;
}

let toastId = 0;

export const useAppStore = create<AppState>((set) => ({
  settings: DEFAULT_SETTINGS,
  settingsLoaded: false,
  toasts: [],
  playConfig: null,
  setSettingsLocal: (s) => set({ settings: s, settingsLoaded: true }),
  toast: (text, kind = 'info') => {
    const id = ++toastId;
    set((st) => ({ toasts: [...st.toasts, { id, text, kind }] }));
    setTimeout(() => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })), 3200);
  },
  setPlayConfig: (c) => set({ playConfig: c }),
}));

export function toast(text: string, kind: Toast['kind'] = 'info') {
  useAppStore.getState().toast(text, kind);
}
