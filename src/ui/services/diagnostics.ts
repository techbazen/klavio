/**
 * On-device diagnostics: the developer has no Galaxy Tab, so the app keeps a small ring
 * buffer of errors and input events that the user can copy from Settings and send.
 */

interface DiagEntry {
  t: number;
  kind: 'error' | 'warn' | 'info' | 'input' | 'perf';
  msg: string;
}

const MAX = 400;
const entries: DiagEntry[] = [];
const frameTimes: number[] = [];

export function diag(kind: DiagEntry['kind'], msg: string) {
  entries.push({ t: Date.now(), kind, msg: msg.slice(0, 500) });
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
}

export function recordFrameTime(ms: number) {
  frameTimes.push(ms);
  if (frameTimes.length > 600) frameTimes.shift();
}

export function frameStats() {
  if (!frameTimes.length) return null;
  const s = [...frameTimes].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s[s.length - 1].toFixed(1), over33: s.filter((x) => x > 33).length };
}

let installed = false;
export function installDiagnostics() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => diag('error', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => diag('error', `unhandled: ${String((e.reason && (e.reason.stack || e.reason.message)) || e.reason)}`));
}

export async function diagnosticsReport(extra: Record<string, unknown> = {}): Promise<string> {
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { platform?: string; mobile?: boolean; brands?: { brand: string; version: string }[] } };
  let audio: Record<string, unknown> = {};
  try {
    const AC = window.AudioContext;
    if (AC) {
      const ctx = new AC({ latencyHint: 'interactive' });
      audio = { sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: (ctx as AudioContext & { outputLatency?: number }).outputLatency };
      void ctx.close();
    }
  } catch (e) {
    audio = { error: String(e) };
  }
  let storage: unknown = null;
  try {
    storage = await navigator.storage?.estimate?.();
  } catch {
    /* ignore */
  }
  const report = {
    app: 'klavio',
    version: import.meta.env.VITE_APP_VERSION ?? 'dev',
    at: new Date().toISOString(),
    ua: navigator.userAgent,
    uaData: nav.userAgentData ? { platform: nav.userAgentData.platform, mobile: nav.userAgentData.mobile, brands: nav.userAgentData.brands } : null,
    screen: { w: screen.width, h: screen.height, iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, orientation: screen.orientation?.type },
    standalone: matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches,
    features: {
      webMidi: 'requestMIDIAccess' in navigator,
      mic: !!navigator.mediaDevices?.getUserMedia,
      wakeLock: 'wakeLock' in navigator,
      audioWorklet: typeof AudioWorkletNode !== 'undefined',
      serviceWorker: 'serviceWorker' in navigator,
      deviceMemory: nav.deviceMemory,
      cores: navigator.hardwareConcurrency,
    },
    audio,
    storage,
    frames: frameStats(),
    ...extra,
    log: entries.map((e) => `${new Date(e.t).toISOString().slice(11, 23)} ${e.kind} ${e.msg}`),
  };
  return JSON.stringify(report, null, 2);
}
