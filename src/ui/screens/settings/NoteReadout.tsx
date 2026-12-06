import { noteLabel, octaveOf } from '../../../core/music';
import type { NoteNameStyle } from '../../../core/types';
import './shared.css';

/** Name of a note for test displays ("C♯4" / "Do♯4"); never empty, even with names switched off. */
export function noteText(midi: number, style: NoteNameStyle): { name: string; octave: number } {
  return { name: noteLabel(midi, style === 'none' ? 'letters' : style), octave: octaveOf(midi) };
}

/** Colour a key the way the practice screen does: left of middle C = left hand, else right hand. */
export function handColorFor(midi: number, left: string, right: string): string {
  return midi < 60 ? left : right;
}

export function litMap(held: ReadonlySet<number>, left: string, right: string): Map<number, string> {
  const m = new Map<number, string>();
  for (const midi of held) m.set(midi, handColorFor(midi, left, right));
  return m;
}

/** Big read-out of the last played note; re-animates on every strike. */
export function NoteReadout({
  midi,
  strikes,
  style,
  placeholder,
  caption,
  color,
}: {
  midi: number | null;
  strikes: number;
  style: NoteNameStyle;
  placeholder: string;
  caption?: string;
  color?: string;
}) {
  if (midi == null) {
    return (
      <div className="nr nr-empty" aria-live="polite">
        <span className="nr-ph">{placeholder}</span>
      </div>
    );
  }
  const { name, octave } = noteText(midi, style);
  return (
    <div className="nr" aria-live="polite">
      {caption && <span className="nr-cap">{caption}</span>}
      <span key={strikes} className="nr-name">
        {name}
        <sub className="nr-oct num">{octave}</sub>
      </span>
      {color && <span key={`b${strikes}`} className="nr-bar" style={{ background: color }} aria-hidden="true" />}
    </div>
  );
}
