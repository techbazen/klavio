import type { FrameState } from '../core/contracts';
import { NS_AUTO, NS_HIT, NS_HIT_WAIT, NS_MISSED } from '../core/contracts';
import { fitKeyboardRange, isBlack, noteLabel, octaveOf, pitchClass, prefersFlats } from '../core/music';
import { TempoMap, songBars, type Bar } from '../core/tempo';
import type { Hand, NoteNameStyle, Song } from '../core/types';
import { Fx } from './fx';
import { keyAt, laneOf, layoutKeyboard, type KeyboardLayout } from './keyboardLayout';
import {
  BASS_BOTTOM,
  BASS_TOP,
  MIDDLE_C,
  TREBLE_BOTTOM,
  TREBLE_TOP,
  buildStaffModel,
  keySigPositions,
  type StaffModel,
} from './staff';
import { CB_HANDS, THEME, mix, withAlpha } from './theme';

export type StageView = 'waterfall' | 'staff' | 'split';

export interface StageOptions {
  view: StageView;
  noteNames: NoteNameStyle;
  showFingers: boolean;
  keyboardLabels: boolean;
  colorBlind: boolean;
  reduceMotion: boolean;
  /** Falling-note zoom: 1 = default spacing. */
  zoom: number;
  leftColor: string;
  rightColor: string;
}

export interface StageExtras {
  /** 0 none, 1 gold pulse on target keys, 2 also big name callout. */
  hintLevel: number;
  /** Seconds the engine has been waiting (learn mode). */
  waitingSec: number;
}

const FONT = '"Lexend Variable", "Lexend", system-ui, sans-serif';
const MUSIC_FONT = '"Noto Music", "Bravura", serif';
/** Diatonic steps shown on the grand staff (top and bottom of the panel). */
const STAFF_D_MIN = 12;
const STAFF_D_MAX = 45;
/** Staff and ledger lines: the see-through ink over paper, as one opaque colour, so lines that
 * overlap (the header's and the paper's) never add up to a darker stripe. */
const STAFF_LINE = mix(THEME.paper, THEME.ink, 0.55);

interface StaffLayer {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  /** Where the layer goes on the stage, in device pixels. */
  ox: number;
  oy: number;
}
interface StaffLayers {
  key: string;
  model: StaffModel;
  paper: StaffLayer;
  header: StaffLayer;
  /** Redrawn every frame: the notes fading out under the header. */
  strip: StaffLayer;
  /** Alpha ramp across the strip, kept with the strip (its transform never changes). */
  mask: CanvasGradient;
}

/** True while a canvas' context is lost (GPU reset); always false where the browser cannot tell. */
function isLost(g: CanvasRenderingContext2D): boolean {
  return (g as { isContextLost?: () => boolean }).isContextLost?.() ?? false;
}
type StaffGeom = ReturnType<Stage['staffGeom']>;

interface NoteGeom {
  startSec: number;
  endSec: number;
}

export class Stage {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private W = 0;
  private H = 0;
  private song: Song | null = null;
  private tempo: TempoMap | null = null;
  private geom: NoteGeom[] = [];
  private maxDurSec = 4;
  private bars: Bar[] = [];
  private barSecs: number[] = [];
  private staff: StaffModel | null = null;
  private layout: KeyboardLayout | null = null;
  private range = { low: 48, high: 84 };
  private kbTop = 0;
  private kbH = 0;
  private bottomPad = 0;
  private staffTop = 0;
  private staffH = 0;
  /** CSS px at the top covered by the player's HUD; the paper staff starts below it. */
  private topInset = 0;
  private fallTop = 0;
  private fallBottom = 0;
  private lastT = 0;
  readonly fx = new Fx();
  private keyFlash = new Map<number, { t: number; color: string; wrong: boolean }>();
  private bgGrad: CanvasGradient | null = null;
  /**
   * The static parts of the sheet music, drawn once per layout instead of every frame: the paper
   * with its shadow and the staff lines (under the notes), and the header with clefs, key and
   * time signature (over the notes, which slide beneath it).
   */
  private staffCache: StaffLayers | null = null;
  /** Offscreen canvases could not be made: paint the staff straight onto the stage. */
  private layersUnavailable = false;
  /** Ink box of music glyphs per font, to place accidentals on their line or space. */
  private glyphBoxes = new Map<string, { asc: number; desc: number }>();
  opts: StageOptions = {
    view: 'waterfall',
    noteNames: 'letters',
    showFingers: true,
    keyboardLabels: true,
    colorBlind: false,
    reduceMotion: false,
    zoom: 1,
    leftColor: THEME.left,
    rightColor: THEME.right,
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // NOT desynchronized: a low-latency canvas draws straight to the screen on Android, so a
    // half-drawn frame shows (dark background, then the white sheet music on top): the staff
    // view flickered continuously on a Galaxy Tab. Normal double buffering only shows whole frames.
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D not supported');
    this.ctx = ctx;
    this.resize();
    // the clef / accidental glyphs come from a web font that loads on first use: once it is in,
    // draw the cached header again with the real glyphs instead of the fallback font
    document.fonts?.addEventListener?.('loadingdone', this.onFontsLoaded);
    // fetch the music glyphs now, not on the first sheet-music frame, so the clefs do not first
    // show in a stand-in font and then change
    document.fonts?.load?.(`40px ${MUSIC_FONT}`, '𝄞𝄢♯♭♮').catch(() => undefined);
  }

  private onFontsLoaded = () => {
    this.releaseStaffCache();
    this.glyphBoxes.clear();
  };

  private dropStaffCache = () => {
    this.releaseStaffCache();
  };

  destroy() {
    document.fonts?.removeEventListener?.('loadingdone', this.onFontsLoaded);
    this.releaseStaffCache();
  }

  setOptions(p: Partial<StageOptions>) {
    this.opts = { ...this.opts, ...p };
    this.fx.reduceMotion = this.opts.reduceMotion;
    this.relayout();
  }

  private handColor(h: Hand): string {
    if (this.opts.colorBlind) return h === 'L' ? CB_HANDS.left : CB_HANDS.right;
    return h === 'L' ? this.opts.leftColor : this.opts.rightColor;
  }

  private handDeep(h: Hand): string {
    if (this.opts.colorBlind) return h === 'L' ? CB_HANDS.leftDeep : CB_HANDS.rightDeep;
    return mix(this.handColor(h), '#000000', 0.32);
  }

  setSong(song: Song) {
    this.song = song;
    this.tempo = new TempoMap(song.tempos);
    this.geom = song.notes.map((n) => ({
      startSec: this.tempo!.beatToSec(n.start),
      endSec: this.tempo!.beatToSec(n.start + n.dur),
    }));
    this.maxDurSec = this.geom.reduce((m, g) => Math.max(m, g.endSec - g.startSec), 0.5);
    this.bars = songBars(song);
    this.barSecs = this.bars.map((b) => this.tempo!.beatToSec(b.startBeat));
    this.staff = buildStaffModel(song);
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of song.notes) {
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    this.range = fitKeyboardRange(lo, hi, this.W > 900 ? 22 : 15);
    this.fx.clear();
    this.relayout();
  }

  setRange(low: number, high: number) {
    this.range = { low, high };
    this.relayout();
  }

  get keyboardRange() {
    return { ...this.range };
  }

  /**
   * Match the bitmap to the canvas' size on screen. Returns true when it changed: the bitmap is
   * then cleared, so the caller should draw again right away (not wait for the next frame).
   */
  resize(): boolean {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width));
    const H = Math.max(1, Math.round(r.height));
    const bw = Math.round(W * dpr);
    const bh = Math.round(H * dpr);
    // assigning width/height clears the canvas, even to the same value: only on a real change
    if (W === this.W && H === this.H && dpr === this.dpr && this.canvas.width === bw && this.canvas.height === bh) return false;
    this.dpr = dpr;
    this.W = W;
    this.H = H;
    this.canvas.width = bw;
    this.canvas.height = bh;
    this.relayout();
    return true;
  }

  setTopInset(px: number) {
    const v = Math.max(0, Math.round(px));
    if (v === this.topInset) return;
    this.topInset = v;
    this.relayout();
  }

  private relayout() {
    const W = this.W;
    const H = this.H;
    this.kbH = Math.round(Math.min(230, Math.max(110, H * 0.25)));
    // keep the keys clear of the Android bottom-edge gesture area (a "key bed" fills the gap)
    this.bottomPad = H > 500 ? 16 : 8;
    this.kbTop = H - this.kbH - this.bottomPad;
    const view = this.opts.view;
    if (view === 'staff') {
      this.staffTop = this.topInset + 8;
      this.staffH = this.kbTop - this.staffTop - 10;
      this.fallTop = this.kbTop;
      this.fallBottom = this.kbTop;
    } else if (view === 'split') {
      this.staffTop = this.topInset + 8;
      this.staffH = Math.round(Math.min(250, Math.max(150, (this.kbTop - this.staffTop - 2) * 0.42)));
      this.fallTop = this.staffTop + this.staffH + 8;
      this.fallBottom = this.kbTop - 8;
    } else {
      this.staffH = 0;
      this.releaseStaffCache(); // no sheet music: free the cached layers
      this.fallTop = 0;
      this.fallBottom = this.kbTop - 8;
    }
    this.layout = layoutKeyboard(this.range.low, this.range.high, 0, W);
    const g = this.ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, THEME.bgTop);
    g.addColorStop(1, THEME.bgBottom);
    this.bgGrad = g;
  }

  /** Map a client point to a key (for touch play). */
  keyAtClient(clientX: number, clientY: number): number | null {
    if (!this.layout) return null;
    const r = this.canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top - this.kbTop;
    return keyAt(this.layout, x, y, this.kbH);
  }

  get keyboardTopCss(): number {
    return this.kbTop;
  }

  /** Visual feedback for a correct note. */
  hit(midi: number, hand: Hand | null, label?: string) {
    const k = this.layout?.byMidi.get(midi);
    if (!k) return;
    const c = hand ? this.handColor(hand) : '#ffffff';
    const x = k.x + k.w / 2;
    this.fx.burst(x, this.fallBottom, mix(c, '#ffffff', 0.35), 16);
    this.fx.ring(x, this.fallBottom, c, Math.max(26, k.w * 1.6));
    if (label) this.fx.label(x, this.fallBottom - 34, label, mix(c, '#ffffff', 0.5), 15);
    this.keyFlash.set(midi, { t: performance.now(), color: c, wrong: false });
  }

  wrong(midi: number) {
    const k = this.layout?.byMidi.get(midi);
    if (!k) return;
    const x = k.x + k.w / 2;
    this.keyFlash.set(midi, { t: performance.now(), color: THEME.wrong, wrong: true });
    this.fx.label(x, this.fallBottom - 24, '✕', THEME.wrong, 20);
  }

  label(midi: number, text: string, color: string) {
    const k = this.layout?.byMidi.get(midi);
    if (!k) return;
    this.fx.label(k.x + k.w / 2, this.fallBottom - 40, text, color, 16);
  }

  // ------------------------------------------------------------------ drawing

  draw(frame: FrameState, extras: StageExtras = { hintLevel: 0, waitingSec: 0 }) {
    const now = performance.now();
    const dt = this.lastT ? Math.min(0.05, (now - this.lastT) / 1000) : 0;
    this.lastT = now;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.bgGrad ?? THEME.bgTop;
    ctx.fillRect(0, 0, this.W, this.H);
    if (!this.song || !this.tempo || !this.layout) return;

    const nowSec = this.tempo.beatToSec(frame.beat);
    const ctxInfo = this.nearInfo(frame);

    if (this.opts.view !== 'staff') this.drawWaterfall(frame, nowSec, ctxInfo);
    if (this.opts.view !== 'waterfall') this.drawStaff(frame);
    this.drawNowLine(frame);
    this.drawKeyboard(frame, ctxInfo, extras, now);

    this.fx.step(dt);
    this.fx.draw(ctx, FONT);

    if (frame.status === 'countin') this.drawCountIn(frame);
  }

  /** Hands for keys near the now-line + upcoming preview keys. */
  private nearInfo(frame: FrameState) {
    const song = this.song!;
    const handOf = new Map<number, Hand>();
    const fingerOf = new Map<number, number>();
    const upcoming = new Map<number, { hand: Hand; strength: number }>();
    const userHand = (h: Hand) => frame.hands === 'both' || frame.hands === h;
    const b = frame.beat;
    const notes = song.notes;
    let i = lowerBound(notes, b - 0.6);
    let stepsSeen = 0;
    let lastStart = -Infinity;
    for (; i < notes.length; i++) {
      const n = notes[i];
      if (n.start > b + 4) break;
      if (frame.expected.has(n.midi) && Math.abs(n.start - b) < 0.6 && !handOf.has(n.midi)) {
        handOf.set(n.midi, n.hand);
        if (n.finger) fingerOf.set(n.midi, n.finger);
      }
      if (n.start > b + 0.02 && userHand(n.hand) && frame.noteStatus[n.id] === 0 && frame.mode !== 'listen') {
        if (n.start - lastStart > 0.06) {
          stepsSeen++;
          lastStart = n.start;
        }
        if (stepsSeen <= 2 && !upcoming.has(n.midi) && !frame.expected.has(n.midi)) {
          upcoming.set(n.midi, { hand: n.hand, strength: stepsSeen === 1 ? 0.33 : 0.18 });
        }
      }
      if (n.start <= b + 0.05 && n.start + n.dur > b && !handOf.has(n.midi)) handOf.set(n.midi, n.hand);
    }
    return { handOf, fingerOf, upcoming };
  }

  private pxPerSec(): number {
    const h = this.fallBottom - this.fallTop;
    // ~3.1 s of music visible at zoom 1 on a typical tablet, never cramped on small screens
    return Math.max(90, (h / 3.1) * this.opts.zoom);
  }

  private drawWaterfall(frame: FrameState, nowSec: number, info: ReturnType<Stage['nearInfo']>) {
    const ctx = this.ctx;
    const L = this.layout!;
    const top = this.fallTop;
    const bottom = this.fallBottom;
    const pps = this.pxPerSec();
    const winSec = (bottom - top) / pps;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, this.W, bottom - top);
    ctx.clip();

    // lanes: darker columns for black keys, guide lines at C and F
    for (const k of L.keys) {
      if (k.black) {
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(k.x, top, k.w, bottom - top);
      } else {
        const pc = pitchClass(k.midi);
        if (pc === 0 || pc === 5) {
          ctx.fillStyle = pc === 0 ? THEME.laneC : THEME.lane;
          ctx.fillRect(Math.round(k.x), top, 1, bottom - top);
        }
      }
    }

    // loop region
    if (frame.loop) {
      const t0 = this.tempo!.beatToSec(frame.loop.startBeat);
      const t1 = this.tempo!.beatToSec(frame.loop.endBeat);
      const y0 = bottom - (t1 - nowSec) * pps;
      const y1 = bottom - (t0 - nowSec) * pps;
      ctx.fillStyle = 'rgba(255,197,61,0.06)';
      ctx.fillRect(0, Math.max(top, y0), this.W, Math.min(bottom, y1) - Math.max(top, y0));
      ctx.fillStyle = withAlpha(THEME.hint, 0.55);
      if (y0 > top && y0 < bottom) ctx.fillRect(0, y0, this.W, 2);
      if (y1 > top && y1 < bottom) ctx.fillRect(0, y1, this.W, 2);
    }

    // bar + beat lines
    ctx.font = `600 11px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    const bi0 = Math.max(0, upperBoundNum(this.barSecs, nowSec - 0.5) - 1);
    for (let bi = bi0; bi < this.bars.length; bi++) {
      const s = this.barSecs[bi];
      if (s > nowSec + winSec) break;
      const y = bottom - (s - nowSec) * pps;
      ctx.fillStyle = THEME.barLine;
      ctx.fillRect(0, Math.round(y), this.W, 1);
      ctx.fillStyle = THEME.barLabel;
      ctx.fillText(String(bi + 1), 6, y - 3);
      const bar = this.bars[bi];
      const step = 4 / bar.den;
      for (let bb = bar.startBeat + step; bb < bar.endBeat - 1e-6; bb += step) {
        const ys = bottom - (this.tempo!.beatToSec(bb) - nowSec) * pps;
        ctx.fillStyle = THEME.beatLine;
        ctx.fillRect(0, Math.round(ys), this.W, 1);
      }
    }

    // notes
    const song = this.song!;
    const notes = song.notes;
    const userHand = (h: Hand) => frame.hands === 'both' || frame.hands === h;
    const startIdx = lowerBoundSec(this.geom, nowSec - this.maxDurSec - 0.2);
    const labelStyle = this.opts.noteNames;
    const flats = prefersFlats(song.keySigs[0]?.fifths ?? 0);
    for (let i = startIdx; i < notes.length; i++) {
      const g = this.geom[i];
      if (g.startSec > nowSec + winSec + 0.05) break;
      if (g.endSec < nowSec - 0.05) continue;
      const n = notes[i];
      const lane = laneOf(L, n.midi);
      if (!lane) continue;
      const yBottom = bottom - (g.startSec - nowSec) * pps;
      const yTop = bottom - (g.endSec - nowSec) * pps;
      const h = Math.max(6, yBottom - yTop - 1.5);
      const st = frame.noteStatus[n.id];
      const mine = userHand(n.hand) && frame.mode !== 'listen';
      let base = this.handColor(n.hand);
      let alpha = 1;
      if (st === NS_MISSED) {
        base = THEME.missed;
        alpha = 0.75;
      } else if (!mine) {
        alpha = st === NS_AUTO || frame.mode === 'listen' ? 0.42 : 0.38;
      }
      const sounding = g.startSec <= nowSec && g.endSec > nowSec;
      const hit = st === NS_HIT || st === NS_HIT_WAIT;
      const glowBoost = sounding && (hit || st === NS_AUTO) ? 1 : 0;
      this.drawNoteBlock(lane.x, yBottom - h, lane.w, h, base, this.handDeep(n.hand), alpha, glowBoost, isBlack(n.midi));
      // labels at the leading (bottom) edge
      if (mine || frame.mode === 'listen') {
        const lw = lane.w;
        let ly = yBottom - 10;
        if (this.opts.showFingers && n.finger && h > 22 && lw >= 14) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.beginPath();
          ctx.arc(lane.x + lw / 2, ly, Math.min(9, lw / 2 - 1), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = THEME.textOnNote;
          ctx.font = `700 ${Math.min(12, Math.round(lw * 0.55))}px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(n.finger), lane.x + lw / 2, ly + 0.5);
          ly -= 20;
        }
        if (labelStyle !== 'none' && h > 18 && lw >= 13) {
          const txt = noteLabel(n.midi, labelStyle, flats);
          const fs = Math.max(9, Math.min(13, Math.round(lw * (txt.length > 2 ? 0.34 : 0.5))));
          ctx.globalAlpha = alpha;
          ctx.font = `700 ${fs}px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = 'rgba(8,10,18,0.78)';
          ctx.fillText(txt, lane.x + lw / 2, Math.max(yBottom - h + 9, ly));
        }
        ctx.globalAlpha = 1;
      }
    }
    void info;
    ctx.restore();
  }

  private drawNoteBlock(x: number, y: number, w: number, h: number, color: string, deep: string, alpha: number, glow: number, black: boolean) {
    const ctx = this.ctx;
    const r = Math.min(7, w / 3, h / 2);
    ctx.globalAlpha = alpha;
    // soft glow (cheap: translucent larger rect)
    if (alpha > 0.6) {
      ctx.fillStyle = withAlpha(color, 0.16 + glow * 0.22);
      roundRect(ctx, x - 3, y - 3, w + 6, h + 6, r + 3);
      ctx.fill();
    }
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    const c1 = black ? mix(color, deep, 0.35) : color;
    g.addColorStop(0, mix(c1, '#ffffff', 0.18 + glow * 0.25));
    g.addColorStop(1, mix(c1, deep, 0.45 - glow * 0.3));
    ctx.fillStyle = g;
    roundRect(ctx, x, y, w, h, r);
    ctx.fill();
    // top highlight
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(x + r, y + 1, Math.max(0, w - 2 * r), 1);
    ctx.globalAlpha = 1;
  }

  private drawNowLine(frame: FrameState) {
    if (this.opts.view === 'staff') return;
    const ctx = this.ctx;
    const y = this.fallBottom;
    const waiting = frame.status === 'waiting';
    const pulse = waiting && !this.opts.reduceMotion ? 0.5 + 0.5 * Math.sin((performance.now() / 1000) * Math.PI * 2 * 0.8) : 0.4;
    const g = ctx.createLinearGradient(0, y - 22, 0, y + 2);
    g.addColorStop(0, 'rgba(255,233,184,0)');
    g.addColorStop(1, `rgba(255,233,184,${0.1 + pulse * 0.22})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 22, this.W, 22);
    ctx.fillStyle = withAlpha(THEME.nowLine, 0.55 + pulse * 0.4);
    ctx.fillRect(0, y - 1, this.W, 2);
    // felt strip
    ctx.fillStyle = THEME.felt;
    ctx.fillRect(0, this.kbTop - 7, this.W, 7);
    ctx.fillStyle = THEME.feltHighlight;
    ctx.fillRect(0, this.kbTop - 7, this.W, 1);
  }

  private drawKeyboard(frame: FrameState, info: ReturnType<Stage['nearInfo']>, extras: StageExtras, now: number) {
    const ctx = this.ctx;
    const L = this.layout!;
    const top = this.kbTop;
    const H = this.kbH;
    const pulse = this.opts.reduceMotion ? 1 : 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 2 * 1.4);
    const flats = prefersFlats(this.song!.keySigs[0]?.fifths ?? 0);

    const fillFor = (midi: number): { color: string | null; alpha: number; pressed: boolean; ring: string | null } => {
      const user = frame.userKeys.get(midi);
      const flash = this.keyFlash.get(midi);
      if (flash && now - flash.t > 220) this.keyFlash.delete(midi);
      if (user !== undefined) {
        if (user === false) return { color: THEME.wrong, alpha: 1, pressed: true, ring: null };
        if (user === true) {
          const hand = info.handOf.get(midi) ?? 'R';
          return { color: this.handColor(hand), alpha: 1, pressed: true, ring: null };
        }
        return { color: '#B9B3C6', alpha: 0.9, pressed: true, ring: null };
      }
      const auto = frame.autoKeys.get(midi);
      if (auto) return { color: this.handColor(auto), alpha: 0.62, pressed: true, ring: null };
      if (flash?.wrong) return { color: THEME.wrong, alpha: 1 - (now - flash.t) / 220, pressed: false, ring: null };
      if (frame.expected.has(midi) && frame.mode !== 'listen') {
        const hand = info.handOf.get(midi) ?? 'R';
        const waiting = frame.status === 'waiting';
        if (extras.hintLevel >= 1 && waiting)
          return { color: THEME.hint, alpha: 0.55 + 0.45 * pulse, pressed: false, ring: THEME.hint };
        return { color: this.handColor(hand), alpha: waiting ? 0.75 + 0.25 * pulse : 0.5, pressed: false, ring: null };
      }
      const up = info.upcoming.get(midi);
      if (up) return { color: this.handColor(up.hand), alpha: up.strength, pressed: false, ring: null };
      return { color: null, alpha: 0, pressed: false, ring: null };
    };

    // key bed below the keys
    ctx.fillStyle = '#100d14';
    ctx.fillRect(0, top + H - 4, this.W, this.bottomPad + 4);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(0, top + H - 4, this.W, 1);
    // white keys
    for (const k of L.keys) {
      if (k.black) continue;
      const f = fillFor(k.midi);
      const x = k.x;
      const w = k.w;
      const depress = f.pressed ? 3 : 0;
      const g = ctx.createLinearGradient(0, top, 0, top + H);
      g.addColorStop(0, f.pressed ? THEME.whitePressedShadow : THEME.whiteShade);
      g.addColorStop(0.1, THEME.white);
      g.addColorStop(1, f.pressed ? THEME.whiteShade : THEME.white);
      ctx.fillStyle = g;
      roundRectBottom(ctx, x + 0.5, top, w - 1, H - 2 + depress - 3, 5);
      ctx.fill();
      if (f.color) {
        ctx.globalAlpha = Math.max(0, Math.min(1, f.alpha));
        const cg = ctx.createLinearGradient(0, top, 0, top + H);
        cg.addColorStop(0, f.color);
        cg.addColorStop(1, mix(f.color, '#ffffff', 0.35));
        ctx.fillStyle = cg;
        roundRectBottom(ctx, x + 1.5, top, w - 3, H - 4 + depress - 3, 4);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // key front edge shadow
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(x + 1, top + H - 6 + depress - 3, w - 2, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(Math.round(x), top, 1, H - 4);
    }
    // black keys
    for (const k of L.keys) {
      if (!k.black) continue;
      const f = fillFor(k.midi);
      const h = H * k.hFrac;
      const x = k.x;
      const w = k.w;
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      roundRectBottom(ctx, x + 1, top, w, h + 3, 4);
      ctx.fill();
      const g = ctx.createLinearGradient(x, 0, x + w, 0);
      g.addColorStop(0, THEME.black);
      g.addColorStop(0.5, f.pressed ? '#24202B' : THEME.blackTop);
      g.addColorStop(1, THEME.black);
      ctx.fillStyle = g;
      roundRectBottom(ctx, x, top, w, h, 4);
      ctx.fill();
      if (f.color) {
        ctx.globalAlpha = Math.max(0, Math.min(1, f.alpha));
        ctx.fillStyle = f.color;
        roundRectBottom(ctx, x + 2, top, w - 4, h - (f.pressed ? 4 : 8), 3);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        // lacquer highlight
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(x + w * 0.2, top + 2, w * 0.6, h - 14);
      }
    }

    // labels on keys
    const showAll = this.opts.noteNames !== 'none' && L.whiteW >= 26;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const k of L.keys) {
      if (k.black) continue;
      const pc = pitchClass(k.midi);
      const isC = pc === 0;
      if (!this.opts.keyboardLabels && !isC) continue;
      if (!showAll && !isC) continue;
      const style: NoteNameStyle = this.opts.noteNames === 'none' ? 'letters' : this.opts.noteNames;
      const txt = noteLabel(k.midi, style, flats) + (isC ? String(octaveOf(k.midi)) : '');
      ctx.font = `${isC ? 700 : 500} ${Math.max(9, Math.min(13, Math.round(L.whiteW * 0.34)))}px ${FONT}`;
      ctx.fillStyle = isC ? 'rgba(26,23,32,0.75)' : 'rgba(26,23,32,0.42)';
      ctx.fillText(txt, k.x + k.w / 2, top + H - 12);
    }

    // finger badges + hint callouts on expected keys
    if (frame.mode !== 'listen') {
      for (const midi of frame.expected) {
        const k = L.byMidi.get(midi);
        if (!k) continue;
        const cx = k.x + k.w / 2;
        const h = k.black ? H * k.hFrac : H;
        const finger = info.fingerOf.get(midi);
        const held = frame.userKeys.get(midi) === true;
        if (this.opts.showFingers && finger) {
          const r = Math.max(8, Math.min(12, k.w * 0.36));
          const cy = top + h - (k.black ? r + 8 : r + 26);
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = this.handColor(info.handOf.get(midi) ?? 'R');
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = THEME.ink;
          ctx.font = `700 ${Math.round(r * 1.15)}px ${FONT}`;
          ctx.textBaseline = 'middle';
          ctx.fillText(String(finger), cx, cy + 0.5);
          ctx.textBaseline = 'alphabetic';
        }
        if (held) {
          // chord tick badge
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(cx, top + 14, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = THEME.ink;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(cx - 4, top + 14);
          ctx.lineTo(cx - 1, top + 17);
          ctx.lineTo(cx + 4.5, top + 10.5);
          ctx.stroke();
        }
        if (extras.hintLevel >= 2 && frame.status === 'waiting') {
          const name = noteLabel(midi, this.opts.noteNames === 'none' ? 'letters' : this.opts.noteNames, flats);
          const by = this.fallBottom - 64;
          ctx.font = `800 26px ${FONT}`;
          const tw = Math.max(44, ctx.measureText(name).width + 22);
          ctx.fillStyle = THEME.hint;
          roundRect(ctx, cx - tw / 2, by - 20, tw, 40, 12);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(cx - 8, by + 19);
          ctx.lineTo(cx + 8, by + 19);
          ctx.lineTo(cx, by + 30);
          ctx.fill();
          ctx.fillStyle = THEME.ink;
          ctx.textBaseline = 'middle';
          ctx.fillText(name, cx, by + 1);
          ctx.textBaseline = 'alphabetic';
        }
      }
    }

    // flash glow for recent hits
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const [midi, f] of this.keyFlash) {
      if (f.wrong) continue;
      const k = L.byMidi.get(midi);
      if (!k) continue;
      const a = 1 - (now - f.t) / 220;
      if (a <= 0) continue;
      const cx = k.x + k.w / 2;
      const rg = ctx.createRadialGradient(cx, top, 0, cx, top, k.w * 2.2);
      rg.addColorStop(0, withAlpha(f.color, 0.55 * a));
      rg.addColorStop(1, withAlpha(f.color, 0));
      ctx.fillStyle = rg;
      ctx.fillRect(cx - k.w * 2.2, top - k.w * 2.2, k.w * 4.4, k.w * 4.4);
    }
    ctx.restore();
  }

  private drawCountIn(frame: FrameState) {
    const ctx = this.ctx;
    const n = Math.max(1, Math.ceil(-frame.beat - 1e-6));
    const frac = -frame.beat - Math.floor(-frame.beat);
    const cy = this.opts.view === 'staff' ? this.staffTop + this.staffH / 2 : (this.fallTop + this.fallBottom) / 2;
    const s = 1 + (this.opts.reduceMotion ? 0 : frac * 0.25);
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.65 * frac;
    ctx.font = `800 ${Math.round(96 * s)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = THEME.nowLine;
    ctx.fillText(String(n), this.W / 2, cy);
    ctx.restore();
  }

  // ------------------------------------------------------------------ staff

  /** Layout of the staff panel, shared by its cached layers and the scrolling notes. */
  private staffGeom(model: StaffModel) {
    const x0 = 8;
    const W = this.W - 16;
    const top = this.staffTop;
    const H = this.staffH;
    const dpr = this.dpr;
    // vertical layout: diatonic steps 12..45 mapped into H (half = half a staff space)
    const half = H / (STAFF_D_MAX - STAFF_D_MIN);
    const yOf = (d: number) => top + (STAFF_D_MAX - d) * half;
    const lineW = Math.max(1, half * 0.12);
    // staff and ledger lines fill whole device-pixel rows (lineDev of them); lineY is a line's
    // centre. Noteheads and stems use the same y, so a note on a line sits exactly on it.
    const lineDev = Math.max(1, Math.round(lineW * dpr));
    const lineH = lineDev / dpr;
    const lineY = (d: number) => (Math.round(yOf(d) * dpr) + (lineDev % 2 ? 0.5 : 0)) / dpr;
    const fifths = Math.abs(model.fifths);
    const tsDigits = Math.max(String(model.timeSig.num).length, String(model.timeSig.den).length);
    // header: clef, key signature, time signature; then a 22 px strip (fadeX..fadeEnd) in which
    // notes fade out as they slide beneath it
    const ksX = x0 + 15 + half * 7;
    const tsX = ksX + fifths * half * 1.5 + half * (1.6 + (tsDigits - 1) * 1.1);
    const headerW = Math.round(Math.max(70, 32 + half * (9.8 + (tsDigits - 1) * 2.2) + fifths * half * 1.5));
    const snap = (v: number) => Math.round(v * dpr) / dpr;
    const fadeX = snap(x0 + headerW - 16);
    const fadeEnd = snap(x0 + headerW + 6);
    return { x0, W, top, H, dpr, half, yOf, lineW, lineDev, lineH, lineY, ksX, tsX, headerW, fadeX, fadeEnd, snap };
  }

  /** Staff lines from x `from` to `to`, as filled whole device-pixel rows (crisp at any scale). */
  private fillStaffLines(g: CanvasRenderingContext2D, geo: StaffGeom, from: number, to: number) {
    g.fillStyle = STAFF_LINE;
    for (const base of [TREBLE_BOTTOM, BASS_BOTTOM]) {
      for (let i = 0; i < 5; i++) g.fillRect(from, geo.lineY(base + i * 2) - geo.lineH / 2, to - from, geo.lineH);
    }
  }

  /** The paper with its soft shadow, and the staff lines. */
  private paintPaper(g: CanvasRenderingContext2D, geo: StaffGeom) {
    const { x0, top, W, H } = geo;
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.4)';
    g.shadowBlur = 12; // in device pixels: shadows ignore the transform
    g.fillStyle = THEME.paper;
    roundRect(g, x0, top, W, H, 14);
    g.fill();
    g.restore();
    g.save();
    roundRect(g, x0, top, W, H, 14);
    g.clip();
    this.fillStaffLines(g, geo, x0 + 10, x0 + W - 10);
    g.restore();
  }

  /** The header over the notes: a paper panel up to fadeEnd, staff lines, clefs, key and time. */
  private paintHeader(g: CanvasRenderingContext2D, model: StaffModel, geo: StaffGeom) {
    const { x0, top, W, H, half, yOf, lineW, ksX, tsX, fadeEnd } = geo;
    g.save();
    roundRect(g, x0, top, W, H, 14);
    g.clip();
    g.fillStyle = THEME.paper;
    g.fillRect(x0, top, fadeEnd - x0, H);
    // the staff lines run on through the clefs, as on printed music
    this.fillStaffLines(g, geo, x0 + 10, fadeEnd);
    g.fillStyle = THEME.ink;
    // Noto Music draws a clef for a staff one em high. The G clef's baseline is the bottom line,
    // which puts its curl round the G line; the F clef's two dots are centred 0.645 em above its
    // baseline, and they must straddle the F line.
    const clefPx = Math.round(half * 7.6);
    g.font = `${clefPx}px ${MUSIC_FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillText('𝄞', x0 + 15, yOf(TREBLE_BOTTOM));
    g.fillText('𝄢', x0 + 15, yOf(BASS_BOTTOM + 6) + 0.645 * clefPx);
    // brace line
    g.fillRect(x0 + 10, yOf(TREBLE_TOP), Math.max(2, lineW * 2), yOf(BASS_BOTTOM) - yOf(TREBLE_TOP));
    // key signature
    g.font = `${Math.round(half * 3.4)}px ${MUSIC_FONT}`;
    g.textAlign = 'center';
    for (const staffName of ['treble', 'bass'] as const) {
      keySigPositions(model.fifths, staffName).forEach((p, i) => {
        g.fillText(p.glyph, ksX + i * half * 1.5, this.accidentalBaseline(g, p.glyph, yOf(p.d)));
      });
    }
    // time signature
    g.textBaseline = 'middle';
    g.font = `800 ${Math.round(half * 3.6)}px ${FONT}`;
    for (const base of [TREBLE_BOTTOM, BASS_BOTTOM]) {
      g.fillText(String(model.timeSig.num), tsX, yOf(base + 6));
      g.fillText(String(model.timeSig.den), tsX, yOf(base + 2));
    }
    g.restore();
  }

  /**
   * Baseline (textBaseline 'alphabetic', current font) that puts an accidental on its line or
   * space at y: a sharp or natural centred on it, a flat with its bowl round it (as engraved:
   * the bottom about 0.29 of its height below the line). Measured, so it holds for any font.
   */
  private accidentalBaseline(g: CanvasRenderingContext2D, glyph: string, y: number): number {
    const key = `${g.font}|${glyph}`;
    let m = this.glyphBoxes.get(key);
    if (!m) {
      const t = g.measureText(glyph);
      m = { asc: t.actualBoundingBoxAscent || 0, desc: t.actualBoundingBoxDescent || 0 };
      this.glyphBoxes.set(key, m);
    }
    return glyph === '♭' ? y + 0.29 * (m.asc + m.desc) - m.desc : y + (m.asc - m.desc) / 2;
  }

  /**
   * The parts of the staff that do not move (paper, shadow and staff lines; the header with clefs,
   * key and time signature), painted once into offscreen canvases and reused every frame: fewer
   * draw calls (no blur, no web-font glyphs) and pixel-identical from frame to frame. Each layer
   * sits on whole device pixels of the main canvas, so it is copied 1:1, never resampled. A third,
   * small canvas holds the notes in the fade strip each frame (see drawStaff).
   */
  private staffLayers(model: StaffModel, geo: StaffGeom): StaffLayers | null {
    if (this.layersUnavailable || typeof document === 'undefined') return null;
    const { x0, top, W, H, dpr, headerW, fadeX, fadeEnd } = geo;
    const key = `${this.W}x${this.H}@${dpr}|${top}|${H}|${headerW}`;
    const cached = this.staffCache;
    if (cached && cached.key === key && cached.model === model) {
      // a lost context (GPU reset) shows nothing until it is restored: paint directly meanwhile
      return isLost(cached.paper.g) || isLost(cached.header.g) || isLost(cached.strip.g) ? null : cached;
    }
    this.releaseStaffCache();
    const make = (x: number, y: number, w: number, h: number): StaffLayer | null => {
      const ox = Math.floor(x * dpr);
      const oy = Math.floor(y * dpr);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil((x + w) * dpr) - ox);
      c.height = Math.max(1, Math.ceil((y + h) * dpr) - oy);
      const g = c.getContext('2d');
      if (!g) return null;
      // a lost and restored canvas comes back empty: paint the layers again
      c.addEventListener('contextrestored', this.dropStaffCache);
      g.setTransform(dpr, 0, 0, dpr, -ox, -oy);
      return { c, g, ox, oy };
    };
    const pad = 24; // room for the shadow
    const paper = make(x0 - pad, top - pad, W + pad * 2, H + pad * 2);
    const header = paper && make(x0, top, fadeEnd - x0, H);
    const strip = header && make(fadeX, top, fadeEnd - fadeX, H);
    if (!paper || !header || !strip) {
      for (const l of [paper, header, strip]) if (l) this.freeLayer(l);
      this.layersUnavailable = true; // paint straight onto the stage from now on
      return null;
    }
    this.paintPaper(paper.g, geo);
    this.paintHeader(header.g, model, geo);
    const mask = strip.g.createLinearGradient(fadeX, 0, fadeEnd, 0);
    mask.addColorStop(0, 'rgba(0,0,0,0)');
    mask.addColorStop(1, 'rgba(0,0,0,1)');
    this.staffCache = { key, model, paper, header, strip, mask };
    return this.staffCache;
  }

  /** Drop the cached layers and free their memory now rather than at garbage collection. */
  private releaseStaffCache() {
    const c = this.staffCache;
    this.staffCache = null;
    if (!c) return;
    for (const l of [c.paper, c.header, c.strip]) this.freeLayer(l);
  }

  private freeLayer(l: StaffLayer) {
    l.c.removeEventListener('contextrestored', this.dropStaffCache);
    l.c.width = 0;
    l.c.height = 0;
  }

  private blit(layer: StaffLayer) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer.c, layer.ox, layer.oy);
    ctx.restore();
  }

  private drawStaff(frame: FrameState) {
    const model = this.staff;
    if (!model) return;
    const ctx = this.ctx;
    const geo = this.staffGeom(model);
    const { x0, W, top, H, headerW, half, fadeX, fadeEnd, snap } = geo;
    const playX = snap(x0 + headerW + (W - headerW) * 0.2);
    const ppb = model.pxPerBeatHint * Math.max(0.8, Math.min(1.6, half / 7));
    const layers = this.staffLayers(model, geo);

    // paper + staff lines
    if (layers) this.blit(layers.paper);
    else this.paintPaper(ctx, geo);
    ctx.save();
    roundRect(ctx, x0, top, W, H, 14);
    ctx.clip();

    // the music, right of the header
    ctx.save();
    ctx.beginPath();
    ctx.rect(fadeEnd, top, x0 + W - fadeEnd, H);
    ctx.clip();
    this.drawScore(ctx, frame, model, geo, playX, ppb, fadeEnd, x0 + W);
    ctx.restore();

    // the header (clefs, key, time) on its own paper, with the staff lines running through it
    if (layers) this.blit(layers.header);
    else this.paintHeader(ctx, model, geo);

    // notes sliding under the header fade out over its paper and lines: drawn into a small
    // canvas, faded there with a mask, then laid on top. The staff lines stay whole, and a
    // coloured (played) note fades without a line through it.
    if (layers) {
      const g = layers.strip.g;
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, layers.strip.c.width, layers.strip.c.height);
      g.restore();
      this.drawScore(g, frame, model, geo, playX, ppb, fadeX, fadeEnd);
      g.save();
      g.globalCompositeOperation = 'destination-in';
      g.fillStyle = layers.mask;
      g.fillRect(fadeX, top, fadeEnd - fadeX, H);
      g.restore();
      this.blit(layers.strip);
    } else {
      // no layers (rare: no canvas memory, or a GPU reset): fade in a few bands of rising opacity
      const n = 5;
      const bw = (fadeEnd - fadeX) / n;
      for (let i = 0; i < n; i++) {
        const a = fadeX + i * bw;
        ctx.save();
        ctx.beginPath();
        ctx.rect(a, top, bw, H);
        ctx.clip();
        ctx.globalAlpha = (i + 0.5) / n;
        this.drawScore(ctx, frame, model, geo, playX, ppb, a, a + bw);
        ctx.restore();
      }
    }
    void MIDDLE_C;
    void BASS_TOP;

    // playhead
    const phG = ctx.createLinearGradient(playX - 14, 0, playX + 2, 0);
    phG.addColorStop(0, 'rgba(56,130,255,0)');
    phG.addColorStop(1, 'rgba(56,130,255,0.18)');
    ctx.fillStyle = phG;
    ctx.fillRect(playX - 14, top + 6, 16, H - 12);
    ctx.fillStyle = '#2F6FE0';
    ctx.fillRect(playX - 1, top + 6, 2.5, H - 12);
    ctx.restore();
  }

  /**
   * The scrolling score (bar lines, loop region, ledger lines, notes, stems) for x between
   * xmin and xmax, onto `g` (the stage, or the fade-strip canvas).
   */
  private drawScore(g: CanvasRenderingContext2D, frame: FrameState, model: StaffModel, geo: StaffGeom, playX: number, ppb: number, xmin: number, xmax: number) {
    const { top, H, half, yOf, lineW, lineH, lineY, snap } = geo;

    // bar lines: from the top edge of the top line to the bottom edge of the bottom line
    g.fillStyle = 'rgba(26,23,32,0.6)';
    g.font = `600 ${Math.max(9, Math.round(half * 1.4))}px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    const barTop = lineY(TREBLE_TOP) - lineH / 2;
    const barBottom = lineY(BASS_BOTTOM) + lineH / 2;
    const barW = Math.max(1, Math.round(lineW * 1.3 * geo.dpr)) / geo.dpr;
    for (const bar of model.bars) {
      const x = snap(playX + (bar.startBeat - frame.beat) * ppb);
      if (x < xmin - half * 4) continue;
      if (x > xmax) break;
      g.fillRect(x, barTop, barW, barBottom - barTop);
      g.fillStyle = 'rgba(26,23,32,0.4)';
      g.fillText(String(bar.index + 1), x + 3, yOf(TREBLE_TOP) - 4);
      g.fillStyle = 'rgba(26,23,32,0.6)';
    }

    // loop region
    if (frame.loop) {
      const a = Math.max(xmin, playX + (frame.loop.startBeat - frame.beat) * ppb);
      const b = Math.min(xmax, playX + (frame.loop.endBeat - frame.beat) * ppb);
      if (b > a) {
        g.fillStyle = 'rgba(255,197,61,0.16)';
        g.fillRect(a, top, b - a, H);
      }
    }

    const userHand = (h: Hand) => frame.hands === 'both' || frame.hands === h;
    const headRx = half * 1.18;
    const headRy = half * 0.86;
    const stemLen = half * 7;
    const flats = prefersFlats(model.fifths);

    // the notes that reach into xmin..xmax: accidentals stick out left, flags, names and
    // duration tails to the right
    const visible: { sn: (typeof model.notes)[number]; x: number }[] = [];
    for (const sn of model.notes) {
      const x = snap(playX + (sn.note.start - frame.beat) * ppb);
      if (x - headRx * 4 > xmax) continue;
      if (x + Math.max(sn.note.dur * ppb, headRx * 3 + half * 4) < xmin) continue;
      visible.push({ sn, x });
    }

    // ledger lines first: the ledger lines of one note in a chord must not cross the head of
    // another drawn before it
    g.fillStyle = STAFF_LINE;
    for (const { sn, x } of visible) {
      const staffBase = sn.staff === 'treble' ? TREBLE_BOTTOM : BASS_BOTTOM;
      const staffTopD = staffBase + 8;
      // below: down to the note's own line, or to the line just above a note in a space;
      // above: up to its own line, or to the line just below it
      for (let d = staffBase - 2; d >= sn.d; d -= 2) g.fillRect(x - headRx * 1.7, lineY(d) - lineH / 2, headRx * 3.4, lineH);
      for (let d = staffTopD + 2; d <= sn.d; d += 2) g.fillRect(x - headRx * 1.7, lineY(d) - lineH / 2, headRx * 3.4, lineH);
    }

    // chord stem grouping: key `${staff}:${start}`
    const stems = new Map<string, { x: number; dmin: number; dmax: number; up: boolean; flags: number; color: string }>();
    for (const { sn, x } of visible) {
      const n = sn.note;
      const st = frame.noteStatus[n.id];
      const mine = userHand(n.hand) && frame.mode !== 'listen';
      let color = THEME.ink;
      if (!mine) color = withAlpha(THEME.ink, 0.38);
      if (st === NS_HIT || st === NS_HIT_WAIT) color = this.handDeep(n.hand);
      else if (st === NS_MISSED) color = THEME.missed;
      else if (st === NS_AUTO && n.start <= frame.beat) color = withAlpha(this.handDeep(n.hand), 0.55);
      const y = lineY(sn.d);
      // duration tail (light bar showing how long to hold) for mine
      if (mine && st !== NS_MISSED) {
        g.fillStyle = withAlpha(this.handColor(n.hand), 0.2);
        g.fillRect(x, y - headRy * 0.55, Math.max(0, n.dur * ppb - headRx * 1.5), headRy * 1.1);
      }
      // expected glow
      if (frame.expected.has(n.midi) && Math.abs(n.start - frame.beat) < 0.35 && mine) {
        g.fillStyle = withAlpha(THEME.hint, 0.45);
        g.beginPath();
        g.arc(x, y, headRx * 2.1, 0, Math.PI * 2);
        g.fill();
      }
      // accidental
      if (sn.acc) {
        g.fillStyle = color;
        g.font = `${Math.round(half * 3.4)}px ${MUSIC_FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        g.fillText(sn.acc, x - headRx * 2.4, this.accidentalBaseline(g, sn.acc, y));
      }
      // notehead
      g.save();
      g.translate(x, y);
      g.rotate(-0.33);
      g.beginPath();
      g.ellipse(0, 0, headRx, headRy, 0, 0, Math.PI * 2);
      if (sn.hollow) {
        g.strokeStyle = color;
        g.lineWidth = Math.max(1.4, half * 0.32);
        g.stroke();
      } else {
        g.fillStyle = color;
        g.fill();
      }
      g.restore();
      if (sn.dotted) {
        g.fillStyle = color;
        g.beginPath();
        g.arc(x + headRx * 1.9, y - (sn.d % 2 === 0 ? half * 0.5 : 0), half * 0.3, 0, Math.PI * 2);
        g.fill();
      }
      // note name inside/next to head for beginners
      if (this.opts.noteNames !== 'none' && mine && half >= 5) {
        g.fillStyle = withAlpha(color === THEME.ink ? THEME.inkSoft : color, 0.95);
        g.font = `700 ${Math.max(9, Math.round(half * 1.5))}px ${FONT}`;
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(noteLabel(n.midi, this.opts.noteNames, flats), x + headRx * 1.5 + (sn.dotted ? half : 0), y - half * 1.6);
      }
      if (sn.stem) {
        const key = `${sn.staff}:${n.start.toFixed(3)}`;
        const s = stems.get(key);
        const mid = sn.staff === 'treble' ? 34 : 22;
        if (!s) stems.set(key, { x, dmin: sn.d, dmax: sn.d, up: sn.d < mid, flags: sn.flags, color });
        else {
          s.dmin = Math.min(s.dmin, sn.d);
          s.dmax = Math.max(s.dmax, sn.d);
          s.up = (s.dmin + s.dmax) / 2 < mid;
          s.flags = Math.max(s.flags, sn.flags);
        }
      }
    }
    // stems & flags
    g.lineWidth = Math.max(1.2, half * 0.22);
    for (const s of stems.values()) {
      g.strokeStyle = s.color;
      const sx = snap(s.up ? s.x + headRx * 0.92 : s.x - headRx * 0.92);
      const y1 = s.up ? lineY(s.dmin) : lineY(s.dmax);
      const y2 = s.up ? lineY(s.dmax) - stemLen : lineY(s.dmin) + stemLen;
      g.beginPath();
      g.moveTo(sx, y1);
      g.lineTo(sx, y2);
      g.stroke();
      for (let f = 0; f < s.flags; f++) {
        const fy = y2 + (s.up ? 1 : -1) * f * half * 1.6;
        g.beginPath();
        g.moveTo(sx, fy);
        g.bezierCurveTo(sx + headRx * 1.6, fy + (s.up ? 1 : -1) * half * 1.6, sx + headRx * 1.8, fy + (s.up ? 1 : -1) * half * 3, sx + headRx * 0.9, fy + (s.up ? 1 : -1) * half * 4.2);
        g.stroke();
      }
    }
  }
}

// ---------------------------------------------------------------- helpers

function lowerBound(notes: { start: number }[], beat: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].start < beat) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lowerBoundSec(geom: NoteGeom[], sec: number): number {
  let lo = 0;
  let hi = geom.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (geom[mid].startSec < sec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundNum(arr: number[], v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function roundRectBottom(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.closePath();
}
