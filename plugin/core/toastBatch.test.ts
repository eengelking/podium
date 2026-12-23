import { describe, test, expect } from 'claude-code/testing';
import { joinToasts, rankOfSeverity, ToastBatch, TOAST_DRAWN, TOAST_RANK, type Toast } from './toastBatch.ts';

describe('the toasts of one step are one toast (#1157)', () => {
  test('ranks an Admin callout by its severity, and one with none as a warning', () => {
    expect(rankOfSeverity('critical')).toBe(TOAST_RANK.critical);
    expect(rankOfSeverity('warning')).toBe(TOAST_RANK.warning);
    expect(rankOfSeverity(undefined)).toBe(TOAST_RANK.warning);
    expect(rankOfSeverity('info')).toBe(TOAST_RANK.info);
  });

  test('nothing offered is no toast, and one line is shown as it came, with its own time or none', () => {
    expect(joinToasts([])).toBeNull();
    expect(joinToasts([{ text: 'Podium: reporting to https://x', rank: TOAST_RANK.status }])).toEqual({ text: 'Podium: reporting to https://x' });
    expect(joinToasts([{ text: 'A message waits.', rank: TOAST_RANK.request, timeoutMs: 30_000 }])).toEqual({ text: 'A message waits.', timeoutMs: 30_000 });
  });

  test('a request comes first, ahead of a critical line: its text and reason are in the toast and nowhere else in the terminal, which cuts the toast at its width', () => {
    const t = joinToasts([
      { text: 'Podium: You were removed from ops by Admin.', rank: TOAST_RANK.critical, timeoutMs: 60_000 },
      { text: 'A message for arm64-check waits for your approval. From claude-dashboard: "WAITING-TEXT".', rank: TOAST_RANK.request, timeoutMs: 30_000 },
      { text: 'Tester on ci-runner-01 asks to send to build-pi. Its reason: "REASON-TEXT".', rank: TOAST_RANK.request, timeoutMs: 30_000 },
    ])!;
    expect(t.text).toBe('Podium: A message for arm64-check waits for your approval. From claude-dashboard: "WAITING-TEXT". Tester on ci-runner-01 asks to send to build-pi. Its reason: "REASON-TEXT". You were removed from ops by Admin.');
    expect(TOAST_RANK.request).toBeLessThan(TOAST_RANK.critical);
  });

  test('several are one Podium toast, the weightiest first and in the order offered within a rank, for the longest time asked', () => {
    const t = joinToasts([
      { text: 'Podium: reporting to https://x', rank: TOAST_RANK.status },
      { text: 'Podium: Admin added you to the group other.', rank: TOAST_RANK.info, timeoutMs: 60_000 },
      { text: 'Podium: Root (an Admin) is reading your Podium group.', rank: TOAST_RANK.warning, timeoutMs: 60_000 },
      { text: 'a message for arm64-check waits for your approval.', rank: TOAST_RANK.request, timeoutMs: 30_000 },
      { text: 'Podium: You were removed from ops by Admin.', rank: TOAST_RANK.critical, timeoutMs: 60_000 },
    ]);
    expect(t).toEqual({
      text: 'Podium: A message for arm64-check waits for your approval. You were removed from ops by Admin. Root (an Admin) is reading your Podium group. Admin added you to the group other. Reporting to https://x.',
      timeoutMs: 60_000,
    });
  });

  test('a line with no time counts as the default one', () => {
    expect(joinToasts([{ text: 'a.', rank: 3 }, { text: 'b.', rank: 3 }])?.timeoutMs).toBe(4000);
    expect(joinToasts([{ text: 'a.', rank: 3 }, { text: 'b.', rank: 3 }], 9000)?.timeoutMs).toBe(9000);
  });

  test('keeps to what the terminal draws: the lines past it are counted at the end, and the weightiest are the ones kept', () => {
    const long = (c: string) => `Podium: ${c.repeat(600)}.`;
    const t = joinToasts([
      { text: long('i'), rank: TOAST_RANK.info },
      { text: long('w'), rank: TOAST_RANK.warning },
      { text: long('c'), rank: TOAST_RANK.critical },
      { text: long('s'), rank: TOAST_RANK.status },
      { text: long('r'), rank: TOAST_RANK.request },
    ])!;
    expect(t.text.length).toBeLessThanOrEqual(TOAST_DRAWN);
    expect(t.text.startsWith(`Podium: R${'r'.repeat(599)}. C${'c'.repeat(599)}. W`)).toBe(true);
    expect(t.text.endsWith(' And 2 more.')).toBe(true);
    expect(t.text).not.toContain('iii');
  });

  test('a first line longer than the terminal draws is still shown, the rest counted', () => {
    const t = joinToasts([{ text: `Podium: ${'x'.repeat(2500)}.`, rank: 0 }, { text: 'b.', rank: 1 }])!;
    expect(t.text.startsWith('Podium: X')).toBe(true);
    expect(t.text.endsWith(' And 1 more.')).toBe(true);
  });

  test('the batch raises once per step, after it, and a later step raises its own', () => {
    const raised: Toast[] = [];
    const byFirst: Toast[] = [];
    const later: (() => void)[] = [];
    const batch = new ToastBatch((fn) => later.push(fn));
    batch.add('Podium: one.', TOAST_RANK.info, 60_000, (t) => byFirst.push(t));
    batch.add('Podium: two.', TOAST_RANK.critical, 60_000, (t) => raised.push(t));
    expect(raised).toEqual([]);
    expect(later).toHaveLength(1);
    later.shift()!();
    // The last offer's way raises it.
    expect(raised).toEqual([{ text: 'Podium: Two. One.', timeoutMs: 60_000 }]);
    expect(byFirst).toEqual([]);
    batch.add('Podium: three.', TOAST_RANK.status, undefined, (t) => raised.push(t));
    expect(later).toHaveLength(1);
    later.shift()!();
    expect(raised.at(-1)).toEqual({ text: 'Podium: three.' });
    batch.flush();
    expect(raised).toHaveLength(2);
  });
});
