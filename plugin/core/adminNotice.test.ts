import { describe, test, expect } from 'claude-code/testing';
import { AdminNoticeSeen, adminNoticeLine, adminNoticeToast } from './adminNotice.ts';
import { isAdminNotice, Transport } from './transport.ts';
import type { AdminNotice, Report } from './protocol.ts';

const n = (id: string, text = 'Root (an Admin) is reading your Podium group.'): AdminNotice => ({ id, at: 1, text });

describe('the callout an Admin\'s reading shows the person (#1034)', () => {
  test('accepts only a notice with an id and a text', () => {
    expect(isAdminNotice(n('a'))).toBe(true);
    for (const bad of [null, 'x', {}, { id: '', at: 1, text: 'x' }, { id: 'a', at: 1 }, { id: 'a', at: 1, text: 5 }, { id: 'a', text: 'x' }]) expect(isAdminNotice(bad)).toBe(false);
  });

  test('shows each id once, and a list again shows only what is new', () => {
    const seen = new AdminNoticeSeen();
    expect(seen.fresh([n('a'), n('b')]).map((x) => x.id)).toEqual(['a', 'b']);
    expect(seen.fresh([n('a'), n('b'), n('c')]).map((x) => x.id)).toEqual(['c']);
    expect(seen.fresh([n('a')])).toEqual([]);
  });

  test('marks an id as shown when the harness is told so, without a list, and forgets the oldest past its limit (#1051)', () => {
    const seen = new AdminNoticeSeen(2);
    expect(seen.has('a')).toBe(false);
    seen.add('a');
    seen.add('b');
    seen.add('c');
    expect([seen.has('a'), seen.has('b'), seen.has('c')]).toEqual([false, true, true]);
    expect(seen.fresh([n('b'), n('d')]).map((x) => x.id)).toEqual(['d']);
  });

  test('forgets the oldest ids past its limit, so it stays small', () => {
    const seen = new AdminNoticeSeen(3);
    seen.fresh([n('a'), n('b'), n('c'), n('d')]);
    expect(seen.fresh([n('a')]).map((x) => x.id)).toEqual(['a']);
  });

  test('words the toast and the line on one line, from Podium, with nothing else added', () => {
    const t = n('a', 'Root (an Admin) is reading\nyour Podium group.   ');
    expect(adminNoticeToast(t)).toBe('Podium: Root (an Admin) is reading your Podium group.');
    expect(adminNoticeLine(t)).toBe('Root (an Admin) is reading your Podium group.');
    expect(adminNoticeToast(n('a', 'x'.repeat(2000))).length).toBeLessThan(400);
  });
});

describe('the callouts of an agent\'s whole text and live Activity (#1082)', () => {
  test('reach the person as the server words them, on one line and with nothing added', () => {
    for (const text of ['Root (an Admin) is reading the whole prompt and answer of an agent in stored-run.', 'Root (an Admin) is watching the live activity of an agent in stored-run.']) {
      expect(isAdminNotice(n('rd-1-t', text))).toBe(true);
      expect(adminNoticeLine(n('rd-1-t', text))).toBe(text);
      expect(adminNoticeToast(n('rd-1-t', text))).toBe(`Podium: ${text}`);
    }
  });
});

describe('the transport carries the callouts of a reply', () => {
  async function reply(extra: object): Promise<Transport> {
    const t = new Transport(async () => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, ackedEvents: 0, ...extra }) }), { serverUrl: 'http://h:1', heartbeatMs: 5000, version: '0.11.0' });
    await t.send(() => ({ v: 1, events: [] }) as unknown as Report, 0);
    return t;
  }
  test('keeps the well-formed ones, with the messaging option off too, and none from an older server', async () => {
    const t = await reply({ adminNotices: [n('a'), { bad: 1 }, n('b')] });
    expect(t.peers).toBe(false);
    expect(t.adminNotices.map((x) => x.id)).toEqual(['a', 'b']);
    expect((await reply({})).adminNotices).toEqual([]);
    expect((await reply({ adminNotices: 'x' })).adminNotices).toEqual([]);
  });
});

describe('a time in a notice is told in the machine\'s own time (#1434)', () => {
  test('replaces {time} with the notice\'s own time, 12-hour, no zone, and leaves any other text alone', () => {
    const at = new Date(2026, 10, 26, 14, 2).getTime();
    expect(adminNoticeLine({ id: 'a', at, text: 'Dana (an Admin) rotated your console token on {time} and was shown it.' })).toBe('Dana (an Admin) rotated your console token on Nov 26 at 2:02 PM and was shown it.');
    expect(adminNoticeLine({ id: 'b', at, text: 'Dana (an Admin) read your list.' })).toBe('Dana (an Admin) read your list.');
    expect(adminNoticeToast({ id: 'c', at, text: 'First use {time}.' })).toBe('Podium: First use Nov 26 at 2:02 PM.');
  });
});
