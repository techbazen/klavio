import { ChevronDown, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import './shared.css';

export function SectionHead({ title, sub, id }: { title: string; sub?: string; id?: string }) {
  return (
    <header className="st-head">
      <h2 id={id}>{title}</h2>
      {sub && <p className="muted">{sub}</p>}
    </header>
  );
}

/** A titled card that groups related settings. */
export function Group({ title, aside, children, className = '' }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card st-group ${className}`}>
      {(title || aside) && (
        <div className="st-group-head">
          {title && <h3>{title}</h3>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

/** One setting: label + hint on the left, control on the right. */
export function Row({ label, hint, control, icon, htmlFor }: { label: ReactNode; hint?: ReactNode; control: ReactNode; icon?: ReactNode; htmlFor?: string }) {
  return (
    <div className="st-row">
      {icon && (
        <span className="st-row-ico" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="st-row-text">
        {htmlFor ? (
          <label className="st-row-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <div className="st-row-label">{label}</div>
        )}
        {hint && <div className="st-row-hint">{hint}</div>}
      </div>
      <div className="st-row-ctl">{control}</div>
    </div>
  );
}

export type Tone = 'ok' | 'busy' | 'warn' | 'err' | 'off';

export function StatusDot({ tone }: { tone: Tone }) {
  return <span className={`st-dot ${tone}`} aria-hidden="true" />;
}

export function Callout({
  tone = 'info',
  title,
  children,
  action,
  icon,
}: {
  tone?: 'info' | 'warn' | 'err' | 'ok';
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  const ico = icon ?? (tone === 'ok' ? <CircleCheck size={20} /> : tone === 'info' ? <Info size={20} /> : <TriangleAlert size={20} />);
  return (
    <div className={`st-callout ${tone}`} role={tone === 'err' || tone === 'warn' ? 'alert' : undefined}>
      <span className="st-callout-ico" aria-hidden="true">
        {ico}
      </span>
      <div className="st-callout-text">
        {title && <div className="st-callout-title">{title}</div>}
        {children && <div className="st-callout-body">{children}</div>}
      </div>
      {action && <div className="st-callout-action">{action}</div>}
    </div>
  );
}

/** Labelled range slider with a value read-out and optional trailing control. */
export function SliderRow({
  label,
  icon,
  value,
  min,
  max,
  step,
  onChange,
  display,
  valueText,
  trailing,
  minLabel,
  maxLabel,
}: {
  label: string;
  icon?: ReactNode;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  display: string;
  valueText?: string;
  trailing?: ReactNode;
  minLabel?: string;
  maxLabel?: string;
}) {
  const id = useId();
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="st-slider">
      <div className="st-slider-top">
        {icon && (
          <span className="st-row-ico" aria-hidden="true">
            {icon}
          </span>
        )}
        <label htmlFor={id} className="st-row-label">
          {label}
        </label>
        <span className="st-slider-val num">{display}</span>
        {trailing}
      </div>
      <input
        id={id}
        type="range"
        className="st-range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText ?? display}
        style={{ ['--pct' as string]: `${Math.max(0, Math.min(100, pct))}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {(minLabel || maxLabel) && (
        <div className="st-slider-ends small muted" aria-hidden="true">
          <span>{minLabel}</span>
          <span>{maxLabel}</span>
        </div>
      )}
    </div>
  );
}

/** Collapsible help block. */
export function Help({ title, icon, items }: { title: string; icon?: ReactNode; items: string[] }) {
  return (
    <details className="st-help">
      <summary>
        {icon && (
          <span className="st-help-ico" aria-hidden="true">
            {icon}
          </span>
        )}
        <span>{title}</span>
        <ChevronDown size={20} className="st-help-chev" aria-hidden="true" />
      </summary>
      <ol>
        {items.map((it) => (
          <li key={it}>{it}</li>
        ))}
      </ol>
    </details>
  );
}
