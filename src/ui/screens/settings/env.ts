/** What this browser/device can do for piano input (used for help texts and warnings). */
export interface InputEnv {
  /** https (or localhost): required for Web MIDI and the microphone. */
  secure: boolean;
  midi: boolean;
  mic: boolean;
  android: boolean;
  samsungInternet: boolean;
  chrome: boolean;
  ios: boolean;
  firefox: boolean;
}

export function inputEnv(): InputEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { secure: false, midi: false, mic: false, android: false, samsungInternet: false, chrome: false, ios: false, firefox: false };
  }
  const ua = navigator.userAgent;
  const samsungInternet = /SamsungBrowser/i.test(ua);
  const firefox = /Firefox\//i.test(ua);
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const chrome = !samsungInternet && !firefox && /Chrome\//.test(ua);
  return {
    secure: window.isSecureContext === true,
    midi: typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess === 'function',
    mic: typeof navigator.mediaDevices?.getUserMedia === 'function',
    android: /Android/i.test(ua),
    samsungInternet,
    chrome,
    ios,
    firefox,
  };
}

/** Short browser label for diagnostics ("Samsung Internet 27", "Chrome 131"...). */
export function browserLabel(): string {
  if (typeof navigator === 'undefined') return '';
  const ua = navigator.userAgent;
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : null;
  };
  return (
    pick(/SamsungBrowser\/(\d+)/, 'Samsung Internet') ??
    pick(/Edg\/(\d+)/, 'Edge') ??
    pick(/Firefox\/(\d+)/, 'Firefox') ??
    pick(/Chrome\/(\d+)/, 'Chrome') ??
    pick(/Version\/(\d+).*Safari/, 'Safari') ??
    'Browser'
  );
}
