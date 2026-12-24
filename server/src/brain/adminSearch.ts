// What an Admin sees of a search of a project's memories (#1587, SPEC 13.3 and 13.4, DECISIONS 82). The brain's index also reads a memory's text and resources, which an Admin does not read in the list, so a memory is shown
// only for a word its name, description or tags hold; a match in the text alone shows nothing, and the entry in the memory log counts what the Admin was shown.
import { MIN_PREFIX } from './indexTypes.js';
import { tokenize } from './memoryIndex.js';

/** The words of a query as the index tells them apart, each once. */
export const queryWords = (query: string): string[] => [...new Set(tokenize(query))];

/** Whether the name, description or tags hold one of `words`, or a word that begins with it (from MIN_PREFIX characters, as the index matches a word). */
export function showsWord(m: { name: string; description: string; tags: readonly string[] }, words: readonly string[]): boolean {
  const held = tokenize(`${m.name} ${m.description} ${m.tags.join(' ')}`);
  return words.some((w) => held.some((h) => h === w || (w.length >= MIN_PREFIX && h.startsWith(w))));
}
