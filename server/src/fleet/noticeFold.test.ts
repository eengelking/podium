// What a reporter's reply keeps of the callouts (#1686): only information lines fold into a count, and a reporter that keeps 8 of a reply is still told how many more there are.
import { describe, expect, it } from 'vitest';
import type { AdminNotice } from './chatAdminNotices.js';
import { capReply, foldInfo, NOTICES_MAX } from './noticeFold.js';

const line = (id: number, severity?: AdminNotice['severity']): AdminNotice => ({ id: `n${id}`, at: id, text: `line ${id}`, ...(severity ? { severity } : {}) });
const ids = (list: AdminNotice[]) => list.map((l) => l.id);
const words = (n: number) => `${n} more notices are in the console.`;

describe('foldInfo', () => {
  it('keeps a reply within its room as it is, oldest first', () => {
    expect(ids(foldInfo([line(2, 'info'), line(1, 'info')], 3, 'an', words))).toEqual(['n1', 'n2']);
  });

  it('folds information lines only, and never a line with no severity', () => {
    const out = foldInfo([line(1, 'info'), line(2), line(3, 'warning'), line(4, 'critical'), line(5, 'info')], 3, 'an', words);
    expect(ids(out).slice(0, 3)).toEqual(['n2', 'n3', 'n4']);
    expect(out[3]).toMatchObject({ text: '2 more notices are in the console.' });
    expect(out[3]!.id).toMatch(/^an-more-2-/);
  });
});

describe('capReply', () => {
  it('leaves 8 or fewer as they are', () => {
    const list = [line(3), line(1, 'info'), line(2)];
    expect(capReply(list)).toEqual(list);
  });

  it('gives an older reporter the 7 that matter most and a count in the 8th place, which a newer one skips', () => {
    const list = [...Array.from({ length: 8 }, (_, i) => line(i + 1, 'info')), line(20, 'warning'), line(21), line(10, 'critical')];
    const out = capReply(list);
    expect(out[7]).toMatchObject({ legacy: true, text: '4 more notices are in the console.' });
    expect(ids(out.slice(0, 7))).toEqual(['n5', 'n6', 'n7', 'n8', 'n10', 'n20', 'n21']);
    expect(out.filter((l) => !l.legacy)).toHaveLength(list.length);
  });

  it('counts, for every reporter, what goes past the most a reply holds, information lines first', () => {
    const list = [...Array.from({ length: NOTICES_MAX }, (_, i) => line(i + 100, 'warning')), line(1, 'info'), line(2, 'info')];
    const out = capReply(list);
    const kept = out.filter((l) => !l.legacy);
    expect(kept).toHaveLength(NOTICES_MAX);
    expect(kept.at(-1)!.text).toBe('3 more notices are in the console.');
    expect(ids(kept)).not.toContain('n1');
  });
});
