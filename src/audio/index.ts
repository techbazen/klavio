/**
 * Public surface of the audio module. Most code only needs `getAudioEngine()`; the Player
 * also uses `perfToAudioTime` to convert performance-time seconds into AudioContext time.
 */
export { getAudioEngine, KlavioAudio, decodeAudio, REVERB_WET, VOICE_TRIM, SFX_LEVEL, MIN_NOTE_SEC } from './engine';
export type { KlavioAudioEngine, AudioEngineOptions, VisibilityHost } from './engine';
export { perfToAudioTime, planScheduledNote, planScheduledClick } from './timebase';
export type { SfxKind } from './synth';
