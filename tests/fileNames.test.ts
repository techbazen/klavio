import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Windows and macOS ignore letter case in file names: `Library.tsx` next to `library.ts` works on
 * Linux, but on Windows an import of './Library' finds both and the build fails. Keep every
 * module name unique regardless of case.
 */
describe('file names', () => {
  it('no two modules differ only in letter case', () => {
    const root = join(__dirname, '..');
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        const rel = relative(root, p).replace(/\\/g, '/');
        const stem = rel.replace(/\.[^./]+$/, '');
        const key = stem.toLowerCase();
        const other = seen.get(key);
        if (other !== undefined && other !== stem) clashes.push(`${seen.get(key + '\u0000file')} <-> ${rel}`);
        else if (other === undefined) {
          seen.set(key, stem);
          seen.set(key + '\u0000file', rel);
        }
      }
    };
    for (const dir of ['src', 'tests', 'scripts']) walk(join(root, dir));
    expect(clashes).toEqual([]);
  });
});
