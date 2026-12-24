// Vitest global setup (see vitest.config.ts): prints a warning for each deprecation removal that is due, once, before any test file.
// Vitest hides the output of a test that passes, so a warning from a test would never be seen. Not used at run time.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error the script is plain JavaScript with no declaration file
import { deprecationProblems } from '../../scripts/check-deprecations.mjs';

export default function setup(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const { overdue } = deprecationProblems(root) as { overdue: string[] };
  for (const o of overdue) console.warn(`warning: ${o}\n  (only a release fails on this: node scripts/check-deprecations.mjs --release)`);
}
