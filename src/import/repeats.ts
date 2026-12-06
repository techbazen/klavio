/**
 * Repeat expansion shared by the MusicXML and ABC importers: turns repeat barlines and
 * volta brackets (1st/2nd endings) into a linear playback order of measure indices.
 */

export interface RepeatMeasure {
  /** The measure starts with a forward repeat barline `|:`. */
  forward: boolean;
  /**
   * The measure ends with a backward repeat barline `:|`. Value = total number of times the
   * repeated section is played (2 = play twice); 0 = no backward repeat.
   */
  backwardTimes: number;
  /** Pass numbers of the volta bracket this measure belongs to, or null. */
  ending: number[] | null;
  /** Identifies the bracket: consecutive measures of the same bracket share the id. */
  endingId: number | null;
}

/**
 * Returns the playback order as indices into `measures`.
 *
 * Semantics (standard practice):
 *  - `:|` jumps back to the most recent `|:` (or to the start of the piece, or to the measure
 *    after the previous completed repeat) until the section was played `backwardTimes` times;
 *  - a measure in a volta bracket is only played on the passes listed in its bracket;
 *  - a backward repeat inside a bracket for passes [1,2] implies at least 3 passes;
 *  - when a bracket ends without a repeat sign jumping back (the jump is a D.C./D.S. instruction,
 *    which is not expanded, or the repeat sign is simply missing), the next bracket is played
 *    straight after it instead of being skipped, so no music is lost.
 * A safety limit protects against malformed, endlessly looping input.
 */
export function expandRepeats(measures: readonly RepeatMeasure[], maxLength?: number): number[] {
  const n = measures.length;
  const order: number[] = [];
  const limit = maxLength ?? Math.max(1000, n * 16);
  const taken = new Array<number>(n).fill(0);
  let pass = 1;
  let sectionStart = 0;
  let fromJump = false;
  /** Bracket entered by falling through from the previous bracket (played whatever the pass). */
  let forced: number | null = null;
  let i = 0;
  while (i < n && order.length < limit) {
    const m = measures[i];
    if (m.forward && !fromJump) {
      sectionStart = i;
      pass = 1;
    }
    fromJump = false;

    if (m.ending && !m.ending.includes(pass) && m.endingId !== forced) {
      // Skip the whole bracket.
      const id = m.endingId;
      while (i < n && measures[i].endingId === id && measures[i].ending) i++;
      if (i < n && !measures[i].ending) {
        // Left the bracket group without playing a matching ending: the repeat is complete.
        pass = 1;
        sectionStart = i;
      }
      continue;
    }

    order.push(i);

    if (m.backwardTimes > 0) {
      let times = m.backwardTimes;
      if (m.ending && m.ending.length) times = Math.max(times, Math.max(...m.ending) + 1);
      if (taken[i] < times - 1) {
        taken[i]++;
        pass++;
        i = sectionStart;
        fromJump = true;
        forced = null;
        continue;
      }
      taken[i] = 0;
      if (!m.ending) {
        pass = 1;
        sectionStart = i + 1;
      }
    }

    if (m.ending) {
      const next = i + 1 < n ? measures[i + 1] : null;
      if (!next || !next.ending) {
        // Finished the last bracket that was played: back to normal flow.
        pass = 1;
        sectionStart = i + 1;
        forced = null;
      } else if (next.endingId !== m.endingId && next.ending && Math.min(...next.ending) > Math.max(...m.ending)) {
        // The next bracket of the same group follows ([1] then [2]) and nothing jumped back:
        // play it next rather than lose it. A bracket numbered from 1 again starts a new repeat
        // group and keeps the normal rules.
        forced = next.endingId;
      }
    }
    i++;
  }
  return order;
}

/**
 * Helper for parsers: assigns `endingId` to measures given the bracket start/stop markers.
 * `starts[i]` = pass numbers when a bracket starts at measure i; `stops[i]` = true when a
 * bracket ends after measure i. A bracket without an explicit stop ends before the next
 * forward repeat or next bracket start, or after a measure with a backward repeat.
 */
export function assignEndings(
  measures: RepeatMeasure[],
  starts: readonly (number[] | null | undefined)[],
  stops: readonly boolean[],
): void {
  let current: number[] | null = null;
  let id = 0;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const s = starts[i];
    if (s && s.length) {
      current = s;
      id++;
    } else if (current && m.forward) {
      current = null;
    }
    m.ending = current;
    m.endingId = current ? id : null;
    if (current && (stops[i] || m.backwardTimes > 0)) current = null;
  }
}

/** Parses volta numbers such as "1", "1, 2", "1-3", "1.", "2nd" into [1], [1,2], [1,2,3]. */
export function parseEndingNumbers(text: string): number[] {
  const out: number[] = [];
  const re = /(\d+)\s*(?:-\s*(\d+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const a = parseInt(m[1], 10);
    const b = m[2] ? parseInt(m[2], 10) : a;
    for (let k = Math.min(a, b); k <= Math.max(a, b) && k - Math.min(a, b) < 16; k++) if (!out.includes(k)) out.push(k);
  }
  return out;
}
