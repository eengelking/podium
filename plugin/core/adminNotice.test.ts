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
  test('keeps every line of a long reply, up to 64, and skips the count meant for a reporter that keeps 8 (#1686)', async () => {
    const lines = Array.from({ length: 70 }, (_, i) => ({ ...n(`x${i}`), severity: i % 2 ? 'warning' : 'critical' }));
    const t = await reply({ adminNotices: [...lines.slice(0, 7), { ...n('old'), legacy: true }, ...lines.slice(7)] });
    expect(t.adminNotices.map((x) => x.id)).toEqual(lines.slice(0, 64).map((x) => x.id));
  });
});

describe('a time in a notice is told in the machine\'s own time when the server says where it is (#1434)', () => {
  const at = new Date(2026, 10, 26, 14, 2).getTime();
  const UTC = 'Nov 26 at 10:02 PM UTC';
  const sentence = (who: string) => `${who} (an Admin) rotated your console token on ${UTC} and was shown it.`;
  const spanOf = (text: string): [number, number] => [text.indexOf(UTC), text.indexOf(UTC) + UTC.length];

  test('replaces the span with the notice\'s own time, 12-hour, no zone, and leaves the rest of the sentence alone', () => {
    const text = sentence('Dana');
    expect(adminNoticeLine({ id: 'a', at, text, span: spanOf(text) })).toBe('Dana (an Admin) rotated your console token on Nov 26 at 2:02 PM and was shown it.');
    expect(adminNoticeToast({ id: 'c', at, text, span: spanOf(text) })).toBe('Podium: Dana (an Admin) rotated your console token on Nov 26 at 2:02 PM and was shown it.');
  });

  test('shows a notice with no span, from a server that has none or an older one, as the server wrote it, whole and with its time in UTC', () => {
    const text = sentence('Dana');
    expect(adminNoticeLine({ id: 'a', at, text })).toBe(text);
  });

  test('never substitutes over names: an Admin named "x {time} y" or one named like a time is shown as named', () => {
    for (const who of ['x {time} y', UTC, '{time}']) {
      const text = sentence(who);
      const span: [number, number] = [text.lastIndexOf(UTC), text.lastIndexOf(UTC) + UTC.length];
      expect(adminNoticeLine({ id: 'a', at, text, span })).toBe(`${who} (an Admin) rotated your console token on Nov 26 at 2:02 PM and was shown it.`);
    }
  });

  test('ignores a span that is not a position inside the text, so the server\'s sentence is shown whole', () => {
    const text = sentence('Dana');
    for (const span of [[5, 3], [-1, 4], [0, 9999], [1.5, 4], [4, 4], 'x', null, [1], [1, 2, 3]]) {
      expect(adminNoticeLine({ id: 'a', at, text, span } as unknown as AdminNotice)).toBe(text);
    }
  });
});

describe('the callouts of a change to a group (#1488)', () => {
  const GROUP = [
    n('gn-41', 'Dana (an Admin) removed Priya from the group Backend.'),
    n('gn-42', 'Dana (an Admin) removed you from the group Backend.'),
  ];

  test('are accepted as they are, shown on one line from Podium, and carry nothing but the sentence', () => {
    for (const g of GROUP) {
      expect(isAdminNotice(g)).toBe(true);
      expect(adminNoticeLine(g)).toBe(g.text);
      expect(adminNoticeToast(g)).toBe(`Podium: ${g.text}`);
    }
  });

  test('are shown once by id, however long the server hands them over, and a new id is shown', () => {
    const seen = new AdminNoticeSeen();
    expect(seen.fresh(GROUP).map((x) => x.id)).toEqual(['gn-41', 'gn-42']);
    expect(seen.fresh(GROUP)).toEqual([]);
    expect(seen.fresh([...GROUP, n('gn-43', 'Dana (an Admin) added Priya to the group Backend.')]).map((x) => x.id)).toEqual(['gn-43']);
  });

  test('an ended read\'s line is shown after the live one it replaces, and the live one is never shown after it (#1460)', () => {
    const live = n('rq-1', 'Root (an Admin) is reading why Tester asks to see ed-mbp.');
    const ended: AdminNotice = { ...n('rq-1-end', 'Root (an Admin) read why Tester asked to see ed-mbp on Nov 30 at 14:02 UTC.'), replaces: 'rq-1' };
    const seen = new AdminNoticeSeen();
    expect(seen.fresh([live])).toEqual([live]);
    expect(seen.fresh([ended])).toEqual([ended]);
    expect(seen.fresh([ended])).toEqual([]);
    const late = new AdminNoticeSeen();
    expect(late.fresh([ended])).toEqual([ended]);
    expect(late.fresh([live])).toEqual([]);
  });

  test('come through the transport with the messaging option off, next to the rest of the reply, and no other field of the reply carries them', async () => {
    const t = new Transport(async () => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, ackedEvents: 0, adminNotices: GROUP }) }), { serverUrl: 'http://h:1', heartbeatMs: 5000, version: '0.11.0' });
    await t.send(() => ({ v: 1, events: [] }) as unknown as Report, 0);
    expect(t.peers).toBe(false);
    expect(t.adminNotices.map((x) => x.id)).toEqual(['gn-41', 'gn-42']);
    expect(t.peerDeliveries).toEqual([]);
    expect(t.peerRequests).toEqual([]);
  });
});
