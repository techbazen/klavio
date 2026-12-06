import type { AppSettings } from '../../../core/types';

export type Level = 'never' | 'some' | 'reader';

/** Display defaults per experience level (SPEC §2.4 A3). */
export const LEVEL_PRESETS: Record<Level, Pick<AppSettings, 'noteNames' | 'keyboardLabels' | 'showFingers' | 'defaultView'>> = {
  never: { noteNames: 'letters', keyboardLabels: true, showFingers: true, defaultView: 'waterfall' },
  some: { noteNames: 'none', keyboardLabels: true, showFingers: true, defaultView: 'waterfall' },
  reader: { noteNames: 'none', keyboardLabels: false, showFingers: false, defaultView: 'split' },
};
