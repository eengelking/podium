// The statement and row counter the contract cases read (#1309, #1729).
import { describe, expect, it } from 'vitest';
import { costOf, countCalls, counted, statementCount } from './statementCount.js';

describe('countCalls and counted', () => {
  it('counts each call of a patched method, still runs it as before, and counted gives the statements of what it ran', async () => {
    const target = { run: function (this: { n: number }, by: number) { this.n += by; return this.n; }, other: () => 'x', n: 1 };
    countCalls(target, ['run'], () => 0);
    const before = statementCount.n;
    const { value, statements, rows } = await counted(async () => [target.run(2), target.run(3), target.other()]);
    expect(value).toEqual([3, 6, 'x']);
    expect(statements).toBe(2);
    expect(rows).toBe(0);
    expect(statementCount.n - before).toBe(2);
    expect((await counted(async () => 'nothing')).statements).toBe(0);
  });

  it('counts the rows of each result, one answered at once and one promised, and hands the result on (#1729)', async () => {
    const target = { now: (n: number) => Array(n).fill('row'), later: async (n: number) => ({ rows: Array(n).fill('row') }) };
    countCalls<string[]>(target, ['now'], (r) => r.length);
    countCalls<{ rows: string[] }>(target, ['later'], (r) => r.rows.length);
    expect(await counted(async () => target.now(2))).toEqual({ value: ['row', 'row'], statements: 1, rows: 2 });
    expect(await counted(() => target.later(3))).toEqual({ value: { rows: ['row', 'row', 'row'] }, statements: 1, rows: 3 });
    expect(await costOf(async () => [target.now(1), await target.later(4)])).toEqual({ statements: 2, rows: 5 });
  });

  it('counts the statement and no rows when a call fails, and lets the failure through', async () => {
    const target = { send: async () => { throw new Error('refused'); } };
    countCalls(target, ['send'], () => 1);
    const before = { ...statementCount };
    await expect(target.send()).rejects.toThrow('refused');
    expect(statementCount).toEqual({ n: before.n + 1, rows: before.rows });
  });

  it('throws for a method the target does not have, so a renamed driver call fails at load', () => {
    expect(() => countCalls({ run: () => 1 }, ['run', 'runAll'], () => 0)).toThrow('no method "runAll"');
  });
});
