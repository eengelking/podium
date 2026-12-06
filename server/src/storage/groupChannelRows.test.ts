// The candidate filter of `findCopy` (#1525): the `LIKE` pattern for a copy id, which every adapter runs with a backslash as the escape character.
import { describe, expect, it } from 'vitest';
import { copyLike } from './groupChannelRows.js';

describe('copyLike', () => {
  it('escapes the `_` of an id, so it matches only itself and not any one character', () => {
    expect(copyLike('pm_1a2b')).toBe('%"copyId":"pm\\_1a2b"%');
    expect(copyLike('a_b_c')).toBe('%"copyId":"a\\_b\\_c"%');
  });

  it('puts an id of letters, digits, dots, colons, at signs and hyphens in the pattern as it is', () => {
    expect(copyLike('dlv.1:a@b-c')).toBe('%"copyId":"dlv.1:a@b-c"%');
  });

  it.each(['pm%1', 'pm\\1', 'a"b', 'é', ''])('leaves an id with any other character (%j) out of the pattern, so it widens to every row with a copy', (id) => {
    expect(copyLike(id)).toBe('%"copyId":"%');
  });
});
