import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isBlack, pitchClass } from '../../../core/music';
import { computeBars } from '../../../core/tempo';
import type { Hand, Section, TimeSigPoint } from '../../../core/types';
import type { PreviewPlayer } from './previewPlayer';
import { prettyNote } from './songTools';

export interface RollNote {
  midi: number;
  start: number;
  dur: number;
  hand: Hand;
}

interface Props {
  notes: readonly RollNote[];
  lengthBeats: number;
  timeSigs?: readonly TimeSigPoint[];
  /** Draw a split line between split-1 and split. */
  split?: number | null;
  sections?: readonly Section[];
  selectedSectionId?: string | null;
  player?: PreviewPlayer;
  onSeek?: (beat: number) => void;
  /** CSS height in px. */
  height?: number;
  label: string;
  emptyText?: string;
  /** Show the last `followBeats` beats only (live recording view). */
  followBeats?: number;
  className?: string;
}

const C = {
  bgTop: '#0c0a11',
  bgBottom: '#1a1622',
  laneBlack: 'rgba(255,255,255,0.028)',
  laneC: 'rgba(255,255,255,0.08)',
  bar: 'rgba(255,255,255,0.09)',
  right: '#2ED47A',
  rightTop: '#7CF0B0',
  left: '#3D8BFF',
  leftTop: '#8DB9FF',
  split: '#E3A821',
  playhead: '#FFE9B8',
  keyWhite: '#F7F2E7',
  keyBlack: '#15121B',
  felt: '#7A1F2B',
  sectionA: 'rgba(255,255,255,0.05)',
  sectionB: 'rgba(255,255,255,0.09)',
  sectionSel: 'rgba(227,168,33,0.16)',
  sectionText: 'rgba(247,242,231,0.72)',
};

const KEY_W = 18;
const SECTION_H = 18;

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

/**
 * Mini piano roll on ebony: right hand green, left hand blue. Redraws instantly when its
 * inputs change; a separate overlay canvas draws the playhead so playback never repaints notes.
 */
export function PianoRoll({
  notes,
  lengthBeats,
  timeSigs,
  split = null,
  sections,
  selectedSectionId = null,
  player,
  onSeek,
  height = 200,
  label,
  emptyText,
  followBeats,
  className,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

  // Measure synchronously before the first paint (no blank frame), then follow resizes.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      setWidth((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const showSections = !!sections && sections.length > 0;
  const top = showSections ? SECTION_H + 4 : 6;

  // Visible beat window
  const view = useMemo(() => {
    let end = Math.max(lengthBeats, 1);
    for (const n of notes) end = Math.max(end, n.start + n.dur);
    if (followBeats) {
      const s = Math.max(0, end - followBeats);
      return { start: s, end: Math.max(s + followBeats, end) };
    }
    return { start: 0, end };
  }, [notes, lengthBeats, followBeats]);

  // Pitch range
  const range = useMemo(() => {
    let lo = 127;
    let hi = 0;
    for (const n of notes) {
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    if (split != null) {
      lo = Math.min(lo, split - 1);
      hi = Math.max(hi, split);
    }
    if (lo > hi) {
      lo = 48;
      hi = 84;
    }
    lo -= 2;
    hi += 2;
    const minSpan = 24;
    if (hi - lo < minSpan) {
      const extra = minSpan - (hi - lo);
      lo -= Math.floor(extra / 2);
      hi += Math.ceil(extra / 2);
    }
    return { lo: Math.max(0, lo), hi: Math.min(127, hi) };
  }, [notes, split]);

  const geom = useMemo(() => {
    const x0 = KEY_W + 2;
    const w = Math.max(1, width - x0 - 4);
    const bottom = height - 4;
    const rowH = (bottom - top) / (range.hi - range.lo + 1);
    const span = Math.max(0.001, view.end - view.start);
    return {
      x0,
      w,
      bottom,
      rowH,
      xOf: (beat: number) => x0 + ((beat - view.start) / span) * w,
      beatOf: (x: number) => view.start + ((x - x0) / w) * span,
      yOf: (midi: number) => bottom - (midi - range.lo + 1) * rowH,
    };
  }, [width, height, top, range, view]);

  // ---------------------------------------------------------------- static layer
  useEffect(() => {
    const cv = baseRef.current;
    if (!cv || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, height);
    g.addColorStop(0, C.bgTop);
    g.addColorStop(1, C.bgBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);

    const { x0, w, bottom, rowH, xOf, yOf } = geom;

    // lanes
    for (let m = range.lo; m <= range.hi; m++) {
      const y = yOf(m);
      if (isBlack(m)) {
        ctx.fillStyle = C.laneBlack;
        ctx.fillRect(x0, y, w, rowH);
      }
      if (pitchClass(m) === 0) {
        ctx.fillStyle = C.laneC;
        ctx.fillRect(x0, y + rowH - 0.75, w, 0.75);
      }
    }

    // bar lines
    if (timeSigs && timeSigs.length) {
      const bars = computeBars([...timeSigs], view.end);
      const step = bars.length > 96 ? 8 : bars.length > 48 ? 4 : bars.length > 24 ? 2 : 1;
      ctx.fillStyle = C.bar;
      for (const b of bars) {
        if (b.index % step) continue;
        if (b.startBeat < view.start - 1e-6) continue;
        ctx.fillRect(Math.round(xOf(b.startBeat)), top, 1, bottom - top);
      }
    }

    // sections
    if (showSections && sections) {
      ctx.font = '600 11px "Lexend Variable", Lexend, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      sections.forEach((s, i) => {
        const xa = Math.max(x0, xOf(s.startBeat));
        const xb = Math.min(x0 + w, xOf(s.endBeat));
        if (xb <= xa) return;
        const sel = s.id === selectedSectionId;
        ctx.fillStyle = sel ? 'rgba(227,168,33,0.55)' : i % 2 ? C.sectionB : C.sectionA;
        roundRect(ctx, xa + 1, 2, xb - xa - 2, SECTION_H, 5);
        ctx.fill();
        if (sel) {
          ctx.fillStyle = C.sectionSel;
          ctx.fillRect(xa, top, xb - xa, bottom - top);
        }
        if (xb - xa > 34) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(xa + 6, 0, xb - xa - 10, SECTION_H + 4);
          ctx.clip();
          ctx.fillStyle = sel ? '#1a1720' : C.sectionText;
          ctx.fillText(s.name, xa + 7, 2 + SECTION_H / 2);
          ctx.restore();
        }
      });
    }

    // notes
    const nh = Math.max(2, rowH - (rowH > 6 ? 1.5 : 0.5));
    const r = Math.min(3, nh / 2);
    for (const n of notes) {
      if (n.start + n.dur < view.start) continue;
      const x = xOf(n.start);
      const nw = Math.max(2, xOf(n.start + n.dur) - x - 1);
      const y = yOf(n.midi) + (rowH - nh) / 2;
      const right = n.hand !== 'L';
      ctx.fillStyle = right ? C.right : C.left;
      roundRect(ctx, x, y, nw, nh, r);
      ctx.fill();
      if (nh >= 5 && nw >= 4) {
        ctx.fillStyle = right ? C.rightTop : C.leftTop;
        ctx.fillRect(x + 1, y + 0.5, nw - 2, 1);
      }
    }

    // split line
    if (split != null && split > range.lo && split <= range.hi) {
      const y = Math.round(yOf(split - 1)) + 0.5;
      ctx.save();
      ctx.strokeStyle = C.split;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x0 + w, y);
      ctx.stroke();
      ctx.restore();
      const label = prettyNote(split);
      ctx.font = '700 11px "Lexend Variable", Lexend, system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      const ly = Math.min(Math.max(y - 9, top), bottom - 18);
      ctx.fillStyle = C.split;
      roundRect(ctx, x0 + w - tw - 2, ly, tw, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#1a1720';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x0 + w - tw + 4, ly + 9);
    }

    // keyboard strip (vertical)
    ctx.fillStyle = C.felt;
    ctx.fillRect(KEY_W, top, 2, bottom - top);
    for (let m = range.lo; m <= range.hi; m++) {
      const y = yOf(m);
      if (!isBlack(m)) {
        ctx.fillStyle = C.keyWhite;
        ctx.fillRect(0, y, KEY_W, rowH);
        if (pitchClass(m) === 0 || pitchClass(m) === 5) {
          ctx.fillStyle = 'rgba(21,18,27,0.35)';
          ctx.fillRect(0, y + rowH - 0.75, KEY_W, 0.75);
        }
      }
    }
    for (let m = range.lo; m <= range.hi; m++) {
      if (!isBlack(m)) continue;
      ctx.fillStyle = C.keyBlack;
      ctx.fillRect(0, yOf(m), KEY_W * 0.62, rowH);
    }
  }, [notes, geom, range, view, width, height, timeSigs, sections, selectedSectionId, showSections, split, top]);

  // ---------------------------------------------------------------- playhead overlay
  useEffect(() => {
    const cv = overRef.current;
    if (!cv || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let raf = 0;
    let lastX = -1;
    const draw = () => {
      raf = 0;
      const beat = player?.beat ?? null;
      const x = beat == null ? -1 : Math.round(geom.xOf(beat));
      if (x !== lastX) {
        ctx.clearRect(0, 0, width, height);
        if (x >= geom.x0) {
          ctx.fillStyle = 'rgba(255,233,184,0.16)';
          ctx.fillRect(x - 6, top, 6, geom.bottom - top);
          ctx.fillStyle = C.playhead;
          ctx.fillRect(x, top, 2, geom.bottom - top);
        }
        lastX = x;
      }
      if (player && player.state !== 'idle') raf = requestAnimationFrame(draw);
    };
    draw();
    const off = player?.on(() => {
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off?.();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [player, geom, width, height, top]);

  // click (not pointerdown) so a scroll gesture that starts on the roll never starts playback
  const onClick = (e: React.MouseEvent) => {
    if (!onSeek || !notes.length) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const beat = geom.beatOf(e.clientX - rect.left);
    onSeek(Math.max(0, Math.min(view.end, beat)));
  };

  return (
    <div
      ref={wrapRef}
      className={`ar-roll ${onSeek ? 'seekable' : ''} ${className ?? ''}`}
      style={{ height }}
      onClick={onSeek ? onClick : undefined}
    >
      <canvas ref={baseRef} role="img" aria-label={label} style={{ width: '100%', height }} />
      <canvas ref={overRef} aria-hidden="true" className="ar-roll-over" style={{ width: '100%', height }} />
      {notes.length === 0 && emptyText && <span className="ar-roll-empty">{emptyText}</span>}
    </div>
  );
}
