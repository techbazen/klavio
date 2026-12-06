/**
 * Loads the Salamander piano samples (public/samples/piano/*.mp3) in node for the real-audio
 * detector tests. Test-only helper.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { MPEGDecoder } from 'mpg123-decoder';
import { resampleLinear } from './testSignals';

const here = dirname(fileURLToPath(import.meta.url));
export const SAMPLE_DIR = resolve(here, '../../public/samples/piano');

export interface DecodedSample {
  name: string;
  midi: number;
  sampleRate: number;
  /** Mono mix. */
  data: Float32Array;
  /** Index of the first sample above -40 dBFS (attack start). */
  onsetIndex: number;
}

const NOTE_OFFSETS: Record<string, number> = { C: 0, Ds: 3, Fs: 6, A: 9 };

export function sampleMidi(name: string): number {
  const m = /^(C|Ds|Fs|A)(\d)$/.exec(name);
  if (!m) throw new Error(`bad sample name ${name}`);
  return (parseInt(m[2], 10) + 1) * 12 + NOTE_OFFSETS[m[1]];
}

let decoder: MPEGDecoder | null = null;
const cache = new Map<string, DecodedSample>();

export function samplesAvailable(): boolean {
  return existsSync(resolve(SAMPLE_DIR, 'C4.mp3'));
}

export async function loadSample(name: string): Promise<DecodedSample> {
  const hit = cache.get(name);
  if (hit) return hit;
  if (!decoder) {
    decoder = new MPEGDecoder();
    await decoder.ready;
  }
  await decoder.reset();
  const bytes = new Uint8Array(readFileSync(resolve(SAMPLE_DIR, `${name}.mp3`)));
  const r = decoder.decode(bytes);
  const chs = r.channelData;
  const n = r.samplesDecoded;
  const data = new Float32Array(n);
  for (let c = 0; c < chs.length; c++) for (let i = 0; i < n; i++) data[i] += chs[c][i] / chs.length;
  let onsetIndex = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(data[i]) > 0.01) {
      onsetIndex = i;
      break;
    }
  }
  const s: DecodedSample = { name, midi: sampleMidi(name), sampleRate: r.sampleRate, data, onsetIndex };
  cache.set(name, s);
  return s;
}

/**
 * Render `midi` from the nearest sample (pitch-shifted by linear resampling), at `outRate`,
 * trimmed so the attack starts at `startSec`, `lengthSec` long, scaled by `gain`.
 */
export async function renderNote(
  midi: number,
  outRate: number,
  lengthSec: number,
  startSec = 0.3,
  gain = 1,
): Promise<Float32Array> {
  const names = ['A0'];
  for (let o = 1; o <= 7; o++) names.push(`C${o}`, `Ds${o}`, `Fs${o}`, `A${o}`);
  names.push('C8');
  let best = names[0];
  for (const nm of names) if (Math.abs(sampleMidi(nm) - midi) < Math.abs(sampleMidi(best) - midi)) best = nm;
  const s = await loadSample(best);
  const semis = midi - s.midi;
  // Reading the source faster by 2^(semis/12) raises the pitch; also converts the sample rate.
  const ratio = Math.pow(2, semis / 12) * (s.sampleRate / outRate);
  const startIdx = Math.max(0, s.onsetIndex - Math.round(0.005 * s.sampleRate));
  const src = s.data.subarray(startIdx);
  const body = resampleLinear(src, ratio, Math.round((lengthSec - startSec) * outRate));
  const out = new Float32Array(Math.round(lengthSec * outRate));
  const off = Math.round(startSec * outRate);
  for (let i = 0; i < body.length && off + i < out.length; i++) out[off + i] = body[i] * gain;
  return out;
}
