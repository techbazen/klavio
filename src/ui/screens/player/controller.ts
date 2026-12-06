import type { EngineStatus, EngineSummary, JudgementEvent, PracticeOptions } from '../../../core/contracts';
import { DEFAULT_PRACTICE_OPTIONS } from '../../../core/contracts';
import type { AppSettings, Hand, InputNoteEvent, PracticeMode, Song } from '../../../core/types';
import { getAudioEngine } from '../../../audio/engine';
import { PracticeEngine, type AutoCancelEvent } from '../../../practice/engine';
import { Stage, type StageView } from '../../../render/stage';
import { getInputService } from '../../services/input';

/** Height of the player HUD bar (CSS px); the paper staff is drawn below it. */
const HUD_INSET_PX = 64;
/** Velocity factor for Klavio's quiet guide playback while the user plays along on a real piano. */
const GUIDE_SOFT = 0.4;

export interface HudState {
  status: EngineStatus;
  beat: number;
  combo: number;
  hits: number;
  misses: number;
  wrong: number;
  waitingSec: number;
  hintLevel: number;
  loop: { startBeat: number; endBeat: number } | null;
  opts: PracticeOptions;
  view: StageView;
  audioReady: boolean;
  audioProgress: number;
  /** Practising on a real piano that Klavio does not listen to (input mode 'free'). */
  free: boolean;
  /** Free mode, play along: Klavio plays softly along. */
  guideSound: boolean;
}

export interface ControllerInit {
  canvas: HTMLCanvasElement;
  song: Song;
  opts: Partial<PracticeOptions>;
  settings: AppSettings;
  view: StageView;
  onHud: (s: HudState) => void;
  onFinished: (s: EngineSummary) => void;
  onJudgement?: (e: JudgementEvent) => void;
}

const JUDGE_LABEL: Record<string, Record<'nl' | 'en', string>> = {
  perfect: { nl: 'Perfect', en: 'Perfect' },
  good: { nl: 'Goed', en: 'Good' },
  early: { nl: 'Te vroeg', en: 'Early' },
  late: { nl: 'Te laat', en: 'Late' },
};

/**
 * Owns the realtime loop: engine tick -> stage draw, inputs -> engine, engine events -> audio/fx.
 * Lives outside React so the 60-120 Hz loop never re-renders components.
 */
export class PlayerController {
  readonly stage: Stage;
  readonly engine: PracticeEngine;
  private song: Song;
  private settings: AppSettings;
  private init: ControllerInit;
  private raf = 0;
  private offInput: (() => void) | null = null;
  private unsubs: (() => void)[] = [];
  private waitingSince = 0;
  private wrongWhileWaiting = 0;
  private lastHudPush = 0;
  private hud: HudState;
  private pointerKeys = new Map<number, number>();
  private soundingTouch = new Set<number>();
  private autoUntil = new Map<number, number>();
  private destroyed = false;
  private lastExtras = { hintLevel: 0, waitingSec: 0 };
  private wakeLock: { release: () => Promise<void> } | null = null;
  private startedAtMs = 0;
  private activeMs = 0;
  private lastActiveTick = 0;
  private scrub: { pointerId: number; y: number; beat: number } | null = null;
  /** Input mode 'free': nothing listens, so the user moves on by tapping or with a pedal. */
  readonly free: boolean;
  /** The mode the user picked; in free mode "play along" runs the engine as 'listen'. */
  private uiMode: PracticeMode;
  private guideSound = false;
  private advanceTimer = 0;
  private pressedFree: number[] = [];

  constructor(init: ControllerInit) {
    this.init = init;
    this.song = init.song;
    this.settings = init.settings;
    const opts: PracticeOptions = {
      ...DEFAULT_PRACTICE_OPTIONS,
      latencyMs: init.settings.latencyMs,
      ...init.opts,
    };
    this.stage = new Stage(init.canvas);
    this.stage.setTopInset(HUD_INSET_PX);
    this.stage.setOptions({
      view: init.view,
      noteNames: init.settings.noteNames,
      showFingers: init.settings.showFingers,
      keyboardLabels: init.settings.keyboardLabels,
      reduceMotion: init.settings.reduceMotion,
      leftColor: init.settings.leftHandColor,
      rightColor: init.settings.rightHandColor,
      colorBlind: false,
    });
    this.stage.setSong(init.song);
    this.free = init.settings.inputMode === 'free';
    this.uiMode = opts.mode;
    // free mode: no count-in (a tap starts right away; a step back must not count in again)
    const engineOpts: PracticeOptions = this.free ? { ...opts, mode: this.engineMode(opts.mode), countInBars: 0 } : opts;
    this.engine = new PracticeEngine(init.song, engineOpts, () => performance.now() / 1000);
    this.hud = {
      status: 'ready',
      beat: 0,
      combo: 0,
      hits: 0,
      misses: 0,
      wrong: 0,
      waitingSec: 0,
      hintLevel: 0,
      loop: opts.loop,
      opts,
      view: init.view,
      audioReady: false,
      audioProgress: 0,
      free: this.free,
      guideSound: false,
    };
    this.wireEngine();
    this.wireInput();
    this.wirePointer();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    const audio = getAudioEngine();
    audio.setVolumes({ master: init.settings.masterVolume, piano: init.settings.pianoVolume, metronome: init.settings.metronomeVolume });
    audio.ready().then(() => {
      this.hud.audioReady = true;
      this.pushHud(true);
    }).catch(() => {
      this.hud.audioReady = true;
      this.pushHud(true);
    });
  }

  private get lang(): 'nl' | 'en' {
    return this.settings.language;
  }

  /** Free mode cannot judge playing along, so the engine just runs the song ('listen'). */
  private engineMode(m: PracticeMode): PracticeMode {
    return this.free && m === 'play' ? 'listen' : m;
  }

  /** Free mode, play along: Klavio is silent unless the user asks for the soft guide. */
  private get muted(): boolean {
    return this.free && this.uiMode === 'play' && !this.guideSound;
  }

  private wireEngine() {
    const e = this.engine;
    const audio = getAudioEngine();
    this.unsubs.push(
      e.on('judgement', (j: JudgementEvent) => {
        if (j.judgement === 'wrong') {
          this.stage.wrong(j.midi);
          this.hud.wrong++;
          if (this.engine.status === 'waiting') this.wrongWhileWaiting++;
        } else if (j.judgement === 'miss') {
          this.hud.misses++;
        } else {
          this.hud.hits++;
          const mode = this.engine.frame().mode;
          let label: string | undefined;
          if (mode === 'play') {
            const k = j.judgement === 'good' ? (j.offsetMs < -40 ? 'early' : j.offsetMs > 40 ? 'late' : 'good') : j.judgement;
            label = JUDGE_LABEL[k]?.[this.lang];
          }
          this.stage.hit(j.midi, j.hand, label);
        }
        this.init.onJudgement?.(j);
        this.pushHud(true);
      }),
      e.on('autoNote', (a: { midi: number; velocity: number; durationSec: number; atSec: number; hand: Hand }) => {
        if (this.muted) return;
        const soft = this.free && this.uiMode === 'play';
        audio.schedulePerf(a.midi, soft ? a.velocity * GUIDE_SOFT : a.velocity, a.durationSec, a.atSec);
        // tell the microphone not to mistake our own playback for the user
        const until = (a.atSec + Math.min(a.durationSec, 1.2)) * 1000 + 150;
        this.autoUntil.set(a.midi, Math.max(this.autoUntil.get(a.midi) ?? 0, until));
        getInputService().guardPlayback(a.midi, until, a.atSec * 1000);
      }),
      e.on('metronome', (m: { accent: boolean; atSec: number }) => audio.clickPerf(m.accent, m.atSec)),
      e.on('autoCancel', (c: AutoCancelEvent) => {
        if (c.silence) {
          // pause / seek / hands or mode change: everything the engine played stops now
          audio.allNotesOff();
          this.autoUntil.clear();
        } else {
          // speed change: only the withdrawn future notes / clicks (they are re-emitted re-timed)
          audio.cancelScheduledPerf(c.fromSec, { midis: c.notes.map((n) => n.midi), clicks: c.clicks > 0 });
        }
      }),
      e.on('status', (s: EngineStatus) => {
        if (s === 'waiting') {
          this.waitingSince = performance.now();
          this.wrongWhileWaiting = 0;
        }
        this.hud.status = s;
        this.pushHud(true);
      }),
      e.on('finished', (sum: EngineSummary) => {
        this.releaseWakeLock();
        audio.allNotesOff();
        if (this.free) {
          // no stars without listening: a friendly "done" instead
          if (this.uiMode !== 'listen') audio.sfx('success');
          this.init.onFinished(sum);
          return;
        }
        if (this.uiMode === 'listen') {
          // only listened: no stars, no jingle
          this.init.onFinished(sum);
          return;
        }
        if (sum.stars > 0) getInputService().ignoreMicFor(1600);
        if (sum.stars === 3) audio.sfx('star');
        else if (sum.stars > 0) audio.sfx('success');
        this.init.onFinished(sum);
      }),
      e.on('loop', () => {
        this.hud.hits = 0;
        this.hud.misses = 0;
        this.hud.wrong = 0;
        this.pushHud(true);
      }),
    );
  }

  private wireInput() {
    const svc = getInputService();
    const audio = getAudioEngine();
    this.offInput = svc.hub.on((ev: InputNoteEvent) => {
      if (this.destroyed) return;
      // Sound for keys without their own sound (touch / computer keyboard, or MIDI when echo is enabled)
      const needsSound = ev.source === 'touch' || ev.source === 'keyboard' || (ev.source === 'midi' && this.settings.midiOutputEcho);
      if (needsSound) {
        if (ev.type === 'on') audio.noteOn(ev.midi, Math.max(0.35, ev.velocity));
        else audio.noteOff(ev.midi);
      }
      const st = this.engine.status;
      if (st === 'ready' && ev.type === 'on') {
        // first key press starts the song (like Simply Piano)
        this.start();
      }
      this.engine.input(ev);
      if (ev.type === 'on') this.pushHud(true);
    });
    svc.setExpectedProvider(() => [...this.engine.frame().expected]);
  }

  private wirePointer() {
    const cv = this.stage.canvas;
    const svc = getInputService();
    const down = (e: PointerEvent) => {
      const midi = this.stage.keyAtClient(e.clientX, e.clientY);
      if (midi != null) {
        e.preventDefault();
        cv.setPointerCapture?.(e.pointerId);
        void getAudioEngine().resume();
        this.pointerKeys.set(e.pointerId, midi);
        svc.hub.emit({ type: 'on', midi, velocity: 0.75, timeMs: performance.now(), source: 'touch' });
        return;
      }
      const st = this.engine.status;
      // free mode, learn: a tap on the note area moves on to the next note
      if (this.free && this.uiMode === 'learn' && (st === 'waiting' || st === 'playing')) {
        e.preventDefault();
        this.advance();
        return;
      }
      // drag on the note area scrubs while paused/ready
      if (st === 'paused' || st === 'ready' || st === 'finished') {
        this.scrub = { pointerId: e.pointerId, y: e.clientY, beat: this.engine.beat };
        cv.setPointerCapture?.(e.pointerId);
      }
    };
    const move = (e: PointerEvent) => {
      if (this.scrub && this.scrub.pointerId === e.pointerId) {
        const dy = e.clientY - this.scrub.y;
        const bpm = this.song.tempos[0]?.bpm ?? 120;
        const beatsPerPx = (3.1 / Math.max(200, this.stage.keyboardTopCss)) * (bpm / 60);
        const target = Math.max(0, Math.min(this.song.lengthBeats, this.scrub.beat + dy * beatsPerPx));
        this.engine.seek(target);
        this.pushHud(true);
        return;
      }
      const prev = this.pointerKeys.get(e.pointerId);
      if (prev === undefined) return;
      const midi = this.stage.keyAtClient(e.clientX, e.clientY);
      if (midi != null && midi !== prev) {
        svc.hub.emit({ type: 'off', midi: prev, velocity: 0, timeMs: performance.now(), source: 'touch' });
        svc.hub.emit({ type: 'on', midi, velocity: 0.7, timeMs: performance.now(), source: 'touch' });
        this.pointerKeys.set(e.pointerId, midi);
      }
    };
    const up = (e: PointerEvent) => {
      if (this.scrub && this.scrub.pointerId === e.pointerId) {
        this.scrub = null;
        return;
      }
      const prev = this.pointerKeys.get(e.pointerId);
      if (prev === undefined) return;
      this.pointerKeys.delete(e.pointerId);
      svc.hub.emit({ type: 'off', midi: prev, velocity: 0, timeMs: performance.now(), source: 'touch' });
    };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('lostpointercapture', up);
    // a new size clears the canvas, and this runs after this frame's drawing: draw again right
    // away, or the cleared (black) canvas would show for a frame
    const ro = new ResizeObserver(() => {
      if (this.destroyed) return;
      if (this.stage.resize()) this.stage.draw(this.engine.frame(), this.lastExtras);
    });
    ro.observe(cv);
    this.unsubs.push(() => {
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointercancel', up);
      cv.removeEventListener('lostpointercapture', up);
      ro.disconnect();
    });
    void this.soundingTouch;
  }

  private loop() {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    this.engine.tick();
    const frame = this.engine.frame();
    const waiting = frame.status === 'waiting';
    const waitingSec = waiting ? (now - this.waitingSince) / 1000 : 0;
    const hintLevel = waiting && frame.mode === 'learn' && this.free ? 1 : waiting && frame.mode === 'learn' ? (this.wrongWhileWaiting >= 3 || waitingSec > 4.5 ? 2 : waitingSec > 1.5 || this.wrongWhileWaiting >= 1 ? 1 : 0) : 0;
    this.lastExtras = { hintLevel, waitingSec };
    this.stage.draw(frame, this.lastExtras);
    // practice-time accounting: count time while actively playing/waiting
    const st = frame.status;
    if (st === 'playing' || st === 'waiting' || st === 'countin') {
      if (this.lastActiveTick) this.activeMs += Math.min(250, now - this.lastActiveTick);
      this.lastActiveTick = now;
    } else this.lastActiveTick = 0;
    this.hud.beat = frame.beat;
    this.hud.combo = frame.combo;
    this.hud.waitingSec = waitingSec;
    this.hud.hintLevel = hintLevel;
    this.hud.status = st;
    this.hud.loop = frame.loop;
    if (now - this.lastHudPush > 100) this.pushHud();
  }

  private pushHud(force = false) {
    const now = performance.now();
    if (!force && now - this.lastHudPush < 100) return;
    this.lastHudPush = now;
    this.init.onHud({ ...this.hud, opts: { ...this.hud.opts } });
  }

  /** The app's audio engine (exposed for diagnostics and the e2e tests). */
  get audio() {
    return getAudioEngine();
  }

  /** Practice seconds accumulated (for logging). */
  get practiceSec(): number {
    return this.activeMs / 1000;
  }

  async start() {
    const audio = getAudioEngine();
    await audio.resume().catch(() => undefined);
    void this.requestWakeLock();
    this.startedAtMs = Date.now();
    this.engine.start();
    this.pushHud(true);
  }

  get startedAt(): number {
    return this.startedAtMs || Date.now();
  }

  pause() {
    if (this.engine.status === 'finished' || this.engine.status === 'ready') return;
    this.engine.pause();
    getAudioEngine().allNotesOff();
    this.pushHud(true);
  }

  resume() {
    void getAudioEngine().resume();
    this.engine.resume();
    void this.requestWakeLock();
    this.pushHud(true);
  }

  restart() {
    getAudioEngine().allNotesOff();
    this.hud.hits = 0;
    this.hud.misses = 0;
    this.hud.wrong = 0;
    const loop = this.engine.frame().loop;
    this.engine.stop();
    this.engine.seek(loop ? loop.startBeat : 0);
    void this.start();
  }

  seek(beat: number) {
    getAudioEngine().allNotesOff();
    this.engine.seek(beat);
    this.pushHud(true);
  }

  setOptions(p: Partial<PracticeOptions>) {
    if (p.mode) this.uiMode = p.mode;
    this.engine.setOptions(this.free && p.mode ? { ...p, mode: this.engineMode(p.mode) } : p);
    this.hud.opts = { ...this.hud.opts, ...p };
    if ('loop' in p) this.hud.loop = p.loop ?? null;
    if (p.hands || p.mode) getAudioEngine().allNotesOff();
    this.pushHud(true);
  }

  /**
   * Free mode, learn: the user played the shown notes on their own piano (tap / pedal), so
   * credit them and move on. Silent: the real piano already sounded.
   */
  advance() {
    if (!this.free || this.uiMode !== 'learn') return;
    const st = this.engine.status;
    if (st === 'ready') {
      void this.start();
      return;
    }
    // 'playing': still gliding to the next note (a long note can take seconds). The tap means
    // that note was played already: jump there, so every tap counts right away.
    if (st === 'playing') {
      const target = this.nextOnset(this.engine.frame().beat);
      if (target == null) return;
      this.engine.seek(target);
      this.engine.tick();
    } else if (st !== 'waiting') return;
    const midis = [...this.engine.frame().expected];
    if (!midis.length) return;
    const now = performance.now();
    // a chord still held from the previous step would not count again: release it first
    window.clearTimeout(this.advanceTimer);
    for (const midi of this.pressedFree) this.engine.input({ type: 'off', midi, velocity: 0, timeMs: now, source: 'touch' });
    this.pressedFree = midis;
    for (const midi of midis) this.engine.input({ type: 'on', midi, velocity: 0.7, timeMs: now, source: 'touch' });
    this.advanceTimer = window.setTimeout(() => {
      const t = performance.now();
      for (const midi of this.pressedFree) this.engine.input({ type: 'off', midi, velocity: 0, timeMs: t, source: 'touch' });
      this.pressedFree = [];
    }, 120);
    this.pushHud(true);
  }

  /** First onset of the practised hands after `beat` (inside the loop, if any). */
  private nextOnset(beat: number): number | null {
    const hands = this.hud.opts.hands;
    const loop = this.engine.frame().loop;
    let best: number | null = null;
    for (const n of this.song.notes) {
      if (hands !== 'both' && n.hand !== hands) continue;
      if (n.start > beat + 1e-3 && (!loop || n.start < loop.endBeat - 1e-6) && (best == null || n.start < best)) best = n.start;
    }
    return best;
  }

  /** Free mode, learn: back to the previous note (chord) of the hands being practised. */
  back() {
    if (!this.free || this.uiMode !== 'learn') return;
    const st = this.engine.status;
    if (st !== 'waiting' && st !== 'playing' && st !== 'paused') return;
    const frame = this.engine.frame();
    const hands = this.hud.opts.hands;
    const loopStart = frame.loop ? frame.loop.startBeat : 0;
    const cur = frame.beat;
    let prev = -1;
    for (const n of this.song.notes) {
      if (hands !== 'both' && n.hand !== hands) continue;
      if (n.start < cur - 1e-3 && n.start >= loopStart - 1e-6 && n.start > prev) prev = n.start;
    }
    if (prev < 0) return;
    this.engine.seek(prev);
    this.pushHud(true);
  }

  /** Free mode, play along: let Klavio play softly along (or not). */
  setGuideSound(on: boolean) {
    this.guideSound = on;
    this.hud.guideSound = on;
    if (!on) getAudioEngine().allNotesOff();
    this.pushHud(true);
  }

  setView(v: StageView) {
    this.stage.setOptions({ view: v });
    this.hud.view = v;
    this.pushHud(true);
  }

  applySettings(s: AppSettings) {
    this.settings = s;
    this.stage.setOptions({
      noteNames: s.noteNames,
      showFingers: s.showFingers,
      keyboardLabels: s.keyboardLabels,
      reduceMotion: s.reduceMotion,
      leftColor: s.leftHandColor,
      rightColor: s.rightHandColor,
    });
    this.engine.setOptions({ latencyMs: s.latencyMs });
  }

  private async requestWakeLock() {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
      if (nav.wakeLock && !this.wakeLock) this.wakeLock = await nav.wakeLock.request('screen');
    } catch {
      /* not allowed (e.g. battery saver) — harmless */
    }
  }

  private releaseWakeLock() {
    const w = this.wakeLock;
    this.wakeLock = null;
    w?.release().catch(() => undefined);
  }

  destroy() {
    this.destroyed = true;
    window.clearTimeout(this.advanceTimer);
    cancelAnimationFrame(this.raf);
    this.offInput?.();
    this.unsubs.forEach((u) => u());
    getInputService().setExpectedProvider(null);
    for (const midi of this.pointerKeys.values())
      getInputService().hub.emit({ type: 'off', midi, velocity: 0, timeMs: performance.now(), source: 'touch' });
    this.pointerKeys.clear();
    this.engine.stop();
    this.stage.destroy();
    getAudioEngine().allNotesOff();
    this.releaseWakeLock();
  }
}
