/**
 * Microphone note detection for the Settings test panel, latency calibration and onboarding.
 * The same verifier the player uses (src/input/mic.ts), running on the app's AudioContext so
 * timestamps share the clock the audio engine schedules clicks with.
 */
import { getAudioEngine } from '../../../audio/engine';
import type { InputHub } from '../../../core/contracts';
import { MicVerifierImpl } from '../../../input/mic';

export type { MicState, SampleTap } from '../../../input/mic';

export class LocalMic extends MicVerifierImpl {
  constructor(hub: InputHub | null, sensitivity = 0.5) {
    super(hub, { sensitivity, audioContext: () => getAudioEngine().ctx });
  }
}

/** Current microphone permission without prompting ('unknown' where the API is missing). */
export async function micPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  try {
    const st = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    return st ? (st.state as 'granted' | 'denied' | 'prompt') : 'unknown';
  } catch {
    return 'unknown';
  }
}
