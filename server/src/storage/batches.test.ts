// Bulk storage writes are split into fixed-size batches, including around the batch boundary (#1296).
import { describe, expect, it } from 'vitest';
import { BATCH, WRITE_BATCH_ITEMS, chunksByWeight, chunksOf, slicer, turn } from './batches.js';

describe('chunksOf', () => {
  it('cuts a list into parts of at most the size, in order, and gives none for none', () => {
    expect(chunksOf([])).toEqual([]);
    expect(chunksOf([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunksOf([1, 2], 2)).toEqual([[1, 2]]);
    expect(chunksOf(Array.from({ length: BATCH + 1 }, (_, i) => i)).map((p) => p.length)).toEqual([BATCH, 1]);
  });
});

describe('chunksByWeight (#1412)', () => {
  it('cuts a list into parts of at most the item count and the weight, an item over the weight alone, in order, and gives none for none', () => {
    expect(chunksByWeight([], () => 1)).toEqual([]);
    expect(chunksByWeight([1, 2, 3, 4, 5], () => 1, 2, 100)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunksByWeight([4, 4, 4, 9, 1], (n) => n, 10, 10)).toEqual([[4, 4], [4], [9, 1]]);
    expect(chunksByWeight([20, 1, 1], (n) => n, 10, 10)).toEqual([[20], [1, 1]]);
    expect(chunksByWeight(Array.from({ length: WRITE_BATCH_ITEMS * 2 + 1 }, (_, i) => i), () => 1).map((p) => p.length)).toEqual([WRITE_BATCH_ITEMS, WRITE_BATCH_ITEMS, 1]);
  });
});

describe('slicer and turn (#1412)', () => {
  it('gives the event loop a turn once the slice is used up, and never before', async () => {
    let ran = false;
    setImmediate(() => (ran = true));
    const rest = slicer(1_000_000);
    await rest();
    expect(ran).toBe(false);
    const always = slicer(0);
    await always();
    expect(ran).toBe(true);
    await turn();
  });
});
