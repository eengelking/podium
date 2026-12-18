// A store call that takes a set (people, session ids, conversations) sends it to the database in batches, so a statement binds a bounded number of values whatever the
// size of the set (#1309). One batch holds as many as this, far below the number of values any adapter allows in one statement.

/** The most values of one set a statement binds. */
export const BATCH = 500;

/** `list` cut into parts of at most `size`, in order. An empty list has none. */
export function chunksOf<T>(list: readonly T[], size: number = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** The most files of an upload one transaction stores, and the most characters of their text: a long write is split so that it does not hold the one-at-a-time transaction gate (#1412). */
export const WRITE_BATCH_ITEMS = 10;
const WRITE_BATCH_CHARS = 500_000;

/** `list` cut into parts, in order, each with at most `maxItems` and, once it holds one, no more than `maxWeight` in all (an item over it is a part of its own). An empty list has none. */
export function chunksByWeight<T>(list: readonly T[], weight: (item: T) => number, maxItems: number = WRITE_BATCH_ITEMS, maxWeight: number = WRITE_BATCH_CHARS): T[][] {
  const out: T[][] = [];
  let part: T[] = [];
  let held = 0;
  for (const item of list) {
    const w = weight(item);
    if (part.length > 0 && (part.length >= maxItems || held + w > maxWeight)) {
      out.push(part);
      part = [];
      held = 0;
    }
    part.push(item);
    held += w;
  }
  if (part.length > 0) out.push(part);
  return out;
}

/** The longest a loop of synchronous work (checking and hashing the files of an upload) runs before it gives the event loop a turn, so that other requests are answered meanwhile (#1412). */
const SLICE_MS = 20;

/** Gives the event loop a turn: the rest of the process's requests are answered before the caller goes on. */
export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A function to call between the steps of a long loop: it gives the event loop a turn once the loop has run for `sliceMs` since its last turn. */
export function slicer(sliceMs: number = SLICE_MS): () => Promise<void> {
  let from = Date.now();
  return async () => {
    if (Date.now() - from < sliceMs) return;
    await turn();
    from = Date.now();
  };
}
