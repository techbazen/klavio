import { useEffect, useRef } from 'react';
import './shared.css';

/**
 * Segmented VU meter with peak hold. Reads the level every animation frame (no React
 * re-renders), so it stays smooth even while the rest of the screen is idle.
 */
export function LevelMeter({ getLevel, active, label }: { getLevel: () => number; active: boolean; label: string }) {
  const root = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const setView = (v: number, p: number) => {
      if (fill.current) fill.current.style.clipPath = `inset(0 ${((1 - v) * 100).toFixed(1)}% 0 0)`;
      if (peak.current) {
        peak.current.style.left = `calc(${(p * 100).toFixed(1)}% - 2px)`;
        peak.current.style.opacity = p > 0.02 ? '1' : '0';
      }
    };
    if (!active) {
      setView(0, 0);
      root.current?.setAttribute('aria-valuenow', '0');
      return;
    }
    let raf = 0;
    let peakVal = 0;
    let peakAt = 0;
    let ariaAt = 0;
    const tick = (now: number) => {
      const v = Math.max(0, Math.min(1, getLevel()));
      if (v >= peakVal) {
        peakVal = v;
        peakAt = now;
      } else if (now - peakAt > 700) {
        peakVal = Math.max(v, peakVal - 0.015);
      }
      setView(v, peakVal);
      if (now - ariaAt > 250) {
        ariaAt = now;
        root.current?.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, getLevel]);

  return (
    <div className="lm" ref={root} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}>
      <div className="lm-track" />
      <div className="lm-fill" ref={fill} style={{ clipPath: 'inset(0 100% 0 0)' }} />
      <div className="lm-peak" ref={peak} />
    </div>
  );
}
