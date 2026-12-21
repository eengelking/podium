// The words of the search a memory was opened from (#1675, the board's "Showing your search … marked in the text"): kept in memory and never in an address, because a search's words are in no address. They belong to one memory,
// so another memory, or a page opened some other way, shows none.
let held: { id: string; words: string[] } | null = null;

/** The list remembers the words of its search for the memory it opens (none, when it was not searching). */
export const holdMarks = (id: string, words: readonly string[]): void => {
  held = words.length > 0 ? { id, words: [...words] } : null;
};

/** The words to mark in a memory, or none. */
export const marksOf = (id: string): string[] => (held && held.id === id ? held.words : []);

/** The person cleared the marks. */
export const clearMarks = (): void => {
  held = null;
};
