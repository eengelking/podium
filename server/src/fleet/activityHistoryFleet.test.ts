// The Activity history as the Fleet wires it (#432): what the report reply asks for, what is captured, what removes it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet, type FleetConfig } from './fleet.js';
import type { PeopleStoreApi } from '../storage/types.js';
import { MAIN_LOOP, RESPOND_LIMITS, type ActivityEntry, type Report } from './protocol.js';
import { ACTIVITY_LOG_KINDS } from './activityHistoryTypes.js';
import { purgeActivityHistory, startSweeper } from './sweeper.js';
import { fixtureReport } from './testing.js';
import { silentLogger } from '../logging/logger.js';

const CFG: FleetConfig = { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' };
const T0 = 1_791_648_000_000; // the fixture's sentAt, so the clock skew is zero
const DAY = 86_400_000;

let clock = T0;
let storage: SqliteStorage;
let db: SqliteStorage['fleet'];
beforeEach(() => {
  clock = T0;
  storage = openSqliteStorage(':memory:');
  db = storage.fleet;
});
afterEach(() => {
  vi.useRealTimers();
});

const makeFleet = async (authOn = true) => {
  const fleet = new Fleet(storage, CFG, () => clock, undefined, { authOn });
  await fleet.init();
  return fleet;
};
const tool = (at: number, text = `Read f${at}`): ActivityEntry => ({ at, kind: 'tool', text });

/** The fixture with the reporter's activityFeed option on, a main-loop snapshot and one on the first agent. */
function report(main: ActivityEntry[], agent: ActivityEntry[] = [], feed = true): Report {
  const r = fixtureReport();
  r.session.activityFeed = feed;
  r.session.activity = main;
  r.agents[0]!.activity = agent;
  r.sentAt = clock;
  return r;
}

const runningAgents = (r: Report) => r.agents.filter((a) => a.status === 'running').map((a) => a.id);

describe('a failing history file', () => {
  it('is logged and does not refuse the report', async () => {
    const logger = { ...silentLogger, error: vi.fn() };
    const fleet = new Fleet(storage, CFG, () => clock, logger, { authOn: true });
    await fleet.init();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    vi.spyOn(fleet.activityHistory, 'ingest').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(fleet.ingest(report([tool(T0)]))).resolves.not.toThrow();
    expect(logger.error).toHaveBeenCalledWith('activity.ingest_failed', expect.stringContaining('disk full'), expect.anything());
  });
});

describe('what the report reply asks the mod to send', () => {
  it('is exactly the leases under the default policy, with or without the option on', async () => {
    const fleet = await makeFleet();
    const r = report([]);
    await fleet.ingest(r);
    expect(await fleet.watchedLoops(r.session.id)).toEqual([]);
    fleet.activity.watch(r.session.id, 'a2', 5);
    expect(await fleet.watchedLoops(r.session.id)).toEqual(['a2']);
  });

  it('adds the orchestrator and every running agent under a keep policy, for a reporter with the option on', async () => {
    const fleet = await makeFleet();
    const r = report([]);
    expect(runningAgents(r).length).toBeGreaterThan(0);
    expect(await fleet.activityHistorySettings.set({ policy: 'all' })).toMatchObject({ ok: true });
    await fleet.ingest(r);
    expect(await fleet.watchedLoops(r.session.id)).toEqual([MAIN_LOOP, ...runningAgents(r)]);
    // a lease on an agent already listed is not listed twice, and one on another loop is kept
    fleet.activity.watch(r.session.id, runningAgents(r)[0]!, 5);
    fleet.activity.watch(r.session.id, 'finished-agent', 5);
    expect(await fleet.watchedLoops(r.session.id)).toEqual([runningAgents(r)[0], 'finished-agent', MAIN_LOOP, ...runningAgents(r).slice(1)]);
  });

  it('adds nothing for a reporter with the option off or one that has not said', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const off = report([], [], false);
    await fleet.ingest(off);
    expect(await fleet.watchedLoops(off.session.id)).toEqual([]);
    expect(await fleet.watchedLoops('unheard')).toEqual([]);
  });

  it('lists nothing while the activity-feed flag is off', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const r = report([]);
    await fleet.ingest(r);
    await fleet.features.setFeature('activity-feed', false);
    expect(await fleet.watchedLoops(r.session.id)).toEqual([]);
  });

  it('lists nothing for a keep policy saved before the token was removed', async () => {
    await (await makeFleet()).activityHistorySettings.set({ policy: 'all' });
    const fleet = await makeFleet(false);
    const r = report([]);
    await fleet.ingest(r);
    expect(await fleet.watchedLoops(r.session.id)).toEqual([]);
  });
});

describe('capture through the fleet', () => {
  it('stores every loop of a report with no lease, and the live window still needs one', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const r = report([tool(T0 + 1), tool(T0 + 2)], [tool(T0 + 3)]);
    await fleet.ingest(r);
    await fleet.ingest(report([tool(T0 + 1), tool(T0 + 2), tool(T0 + 4)], [tool(T0 + 3)]));
    expect((await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries.map((e) => e.at)).toEqual([T0 + 1, T0 + 2, T0 + 4]);
    expect((await fleet.activityHistory.page(r.session.id, r.agents[0]!.id, null, 20)).entries).toHaveLength(1);
    expect(fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries).toEqual([]);
    const stored = (await fleet.activityHistory.list({})).rows[0]!;
    expect(stored).toMatchObject({ sessionId: r.session.id, name: (await db.getSession(r.session.id))!.name, project: (await db.getSession(r.session.id))!.repo_name });
  });

  it('keeps the live window as it was: entries come only after a lease, the last 20', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const r = report([]);
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    clock += 1000;
    await fleet.ingest(report(Array.from({ length: 25 }, (_, i) => tool(clock + i))));
    const live = fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries;
    expect(live.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 6 + i));
    expect((await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 100)).entries).toHaveLength(25);
  });

  it('stores nothing under the default policy, even for a watched loop', async () => {
    const fleet = await makeFleet();
    const r = report([]);
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    clock += 1000;
    await fleet.ingest(report([tool(clock + 1)]));
    expect(fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries).toHaveLength(1);
    expect((await fleet.activityHistory.totals()).entries).toBe(0);
  });

  it('stores nothing while the flag is off, and starts again when it is back on', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('activity-feed', false);
    await fleet.ingest(report([tool(T0 + 1)]));
    expect((await fleet.activityHistory.totals()).entries).toBe(0);
    await fleet.features.setFeature('activity-feed', true);
    await fleet.ingest(report([tool(T0 + 1)]));
    expect((await fleet.activityHistory.totals()).entries).toBe(1);
  });

  it('stores nothing without a token', async () => {
    await (await makeFleet()).activityHistorySettings.set({ policy: 'all' });
    const fleet = await makeFleet(false);
    await fleet.ingest(report([tool(T0 + 1)]));
    expect((await fleet.activityHistory.totals()).entries).toBe(0);
  });

  it('stores what is sent from Podium with its sender, updates its note and removes it when the session never took it', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('respond', true);
    const r = report([]);
    r.session.respond = { level: 'everything', accepts: ['message', 'command'], limits: [] };
    await fleet.ingest(r);
    const sent = fleet.respond.message(r.session.id, 'Ed', { text: 'please rerun the tests' });
    if (!sent.ok) throw new Error('message refused');
    // Podium-entry writes are queued (#313), so each read waits for them first.
    const stored = async () => {
      await fleet.flush();
      return (await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries;
    };
    expect(await stored()).toEqual([expect.objectContaining({ kind: 'podium', by: 'Ed', note: null })]);
    expect(fleet.respond.result(r.session.id, sent.delivery.id, 'queued')).toBe('new');
    expect((await stored())[0]!.note).toEqual(expect.any(String));
    expect((await stored())[0]!.note).not.toBeNull();

    const second = fleet.respond.message(r.session.id, 'Ed', { text: 'and again' });
    if (!second.ok) throw new Error('message refused');
    expect(await stored()).toHaveLength(2);
    fleet.respond.result(r.session.id, second.delivery.id, 'refused');
    expect(await stored()).toHaveLength(1);
  });

  it('keeps a long message from Podium whole in the live feed and the history, with its control characters replaced all the way (#1818)', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('respond', true);
    const r = report([]);
    r.session.respond = { level: 'everything', accepts: ['message', 'command'], limits: [] };
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    // 20,000 characters of multi-byte text, the message limit, with a control character near the end.
    const message = `${'é漢😀\n'.repeat(3999)}é漢😀\u0007`;
    expect(message).toHaveLength(RESPOND_LIMITS.message);
    expect(fleet.respond.message(r.session.id, 'Ed', { text: message })).toMatchObject({ ok: true });
    await fleet.flush();
    const kept = `${message.slice(0, -1)}`;
    expect(fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries.map((e) => e.text)).toEqual([kept]);
    expect((await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries.map((e) => e.text)).toEqual([kept]);
  });

  it('redacts what is sent from Podium in the live feed and the history, and delivers it as typed (#1818)', async () => {
    // Fake secrets, built in pieces so no scanner reads this source as holding one.
    const token = 'ghp_' + 'A1b2'.repeat(6);
    const password = 'hunter2' + 'hunter2';
    const admin = 'the-admin-' + 'secret-0123456789';
    const fleet = new Fleet(storage, CFG, () => clock, undefined, { authOn: true, secret: admin });
    await fleet.init();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('respond', true);
    const r = report([]);
    r.session.respond = { level: 'everything', accepts: ['message', 'command', 'permission'], limits: [] };
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    const texts = async () => {
      await fleet.flush();
      return {
        live: fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries.map((e) => e.text),
        stored: (await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries.map((e) => e.text),
      };
    };
    // A message at the limit whose last secret reaches the very end of it.
    const tail = ` psql --password ${password} ${token}`;
    const head = `use ${token} and ${admin} `;
    const message = `${head}${'word '.repeat(4000)}`.slice(0, RESPOND_LIMITS.message - tail.length) + tail;
    const sent = fleet.respond.message(r.session.id, 'Ed', { text: message });
    expect(sent).toMatchObject({ ok: true });
    expect(fleet.respond.deliveriesFor(r.session.id).map((d) => d.text)).toEqual([message]);
    // A tool's command is shortened to 120 characters in "allowed once": a secret across that cut must not leave its first half.
    const command = `${'x '.repeat(50)}echo ${token}`;
    fleet.respond.announce(r.session.id, { id: 'toolu_1', kind: 'permission', agentId: null, openedAt: clock, tool: { name: 'Bash', input: { command }, cut: false } });
    expect(fleet.respond.answer(r.session.id, 'toolu_1', 'Ed', { kind: 'allow-once' })).toMatchObject({ ok: true });
    const got = await texts();
    expect(got.stored).toEqual(got.live);
    expect(got.live).toHaveLength(2);
    for (const text of got.live) {
      expect(text).toContain('[redacted]');
      expect(text).not.toContain('ghp_');
      expect(text).not.toContain(password);
      expect(text).not.toContain(admin);
    }
    expect(got.live[0]).toMatch(/^use \[redacted\] and \[redacted\] word word /);
  });

  it('redacts a 20,000-character message in bounded time, whatever it holds (#1818)', async () => {
    const fleet = await makeFleet();
    await fleet.features.setFeature('respond', true);
    const r = report([]);
    r.session.respond = { level: 'everything', accepts: ['message'], limits: [] };
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    // Each shape is one a secret pattern starts to match and then backs out of.
    const shapes = ['a_', 'password', 'password = ', 'a: ', '          x', '\n', 'http://a:', '-----BEGIN PRIVATE KEY-----\n', 'Bearer ', 'curl -u ', 'eyJaaaaaa.', '--token ', 'Ab1/'];
    const from = performance.now();
    for (const shape of shapes) {
      const text = `x${shape.repeat(RESPOND_LIMITS.message)}`.slice(0, RESPOND_LIMITS.message);
      expect(fleet.respond.message(r.session.id, 'Ed', { text }), shape).toMatchObject({ ok: true });
    }
    // Far above what these take, so a slow machine does not fail it; a catastrophic backtrack takes minutes.
    expect(performance.now() - from).toBeLessThan(10_000);
  });

  it('keeps the text of a Chat message out of the live feed and the history, and writes nothing for a reporter with the activity feed off (#1051)', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('respond', true);
    const r = report([]);
    r.session.respond = { level: 'everything', accepts: ['message', 'command'], limits: [] };
    await fleet.ingest(r);
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    const chat = fleet.respond.message(r.session.id, 'Ed', { text: 'PRIVATE CHAT TEXT' }, true);
    const channel = fleet.respond.message(r.session.id, 'Ed', { text: 'PRIVATE CHANNEL TEXT' }, false, 'My group');
    const plain = fleet.respond.message(r.session.id, 'Ed', { text: 'plain console text' });
    if (!chat.ok || !channel.ok || !plain.ok) throw new Error('message refused');
    await fleet.flush();
    const live = fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries;
    const kept = (await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries;
    for (const entries of [live, kept]) {
      expect(JSON.stringify(entries)).not.toContain('PRIVATE');
      expect(entries.map((e) => e.text)).toEqual(['a Chat message from Ed', 'a Chat message from Ed', 'plain console text']);
    }
    // The delivery itself still carries the text to the agent.
    expect(chat.delivery).toMatchObject({ kind: 'message', text: 'PRIVATE CHAT TEXT', chat: true });

    const off = report([], [], false);
    off.session.id = 'sess-feed-off';
    off.session.respond = { level: 'everything', accepts: ['message', 'command'], limits: [] };
    await fleet.ingest(off);
    fleet.activity.watch(off.session.id, MAIN_LOOP, 5);
    expect(fleet.respond.message(off.session.id, 'Ed', { text: 'to a reporter with the feed off' }).ok).toBe(true);
    await fleet.flush();
    expect(fleet.activity.watch(off.session.id, MAIN_LOOP, 5).entries).toEqual([]);
    expect((await fleet.activityHistory.page(off.session.id, MAIN_LOOP, null, 20)).entries).toEqual([]);
  });

  it('skips a Podium entry for a session the main database does not hold', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    fleet.respond.noteReport(report([]), true);
    expect(() => fleet.respond.message('ghost', 'Ed', { text: 'hi' })).not.toThrow();
    await fleet.flush();
    expect((await fleet.activityHistory.totals()).entries).toBe(0);
  });
});

describe('removal through the fleet', () => {
  it('deleting a session deletes its stored rows', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const a = report([tool(T0 + 1)]);
    const b = { ...report([tool(T0 + 2)]), session: { ...report([tool(T0 + 2)]).session, id: 'second-session' } };
    await fleet.ingest(a);
    await fleet.ingest(b);
    expect((await fleet.activityHistory.totals()).sessions).toBe(2);
    await fleet.deleteSession(a.session.id);
    await fleet.activityHistory.idle();
    expect((await fleet.activityHistory.list({})).rows.map((r) => r.sessionId)).toEqual(['second-session']);
  });

  it('keeps the rows when a session only leaves the wall, and picks up where it left off if it reports again', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const r = report([tool(T0 + 1)]);
    await fleet.ingest(r);
    clock += 75_000;
    await fleet.sweep();
    expect(fleet.isLive(r.session.id)).toBe(false);
    expect((await fleet.activityHistory.totals()).entries).toBe(1);
    await fleet.ingest(report([tool(T0 + 1), tool(T0 + 2)]));
    expect((await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('the session retention removes the rows too, whatever the policy', async () => {
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    const old = report([tool(T0 - 31 * DAY)]);
    old.session.id = 'old-session';
    old.session.status = 'done';
    clock -= 31 * DAY;
    old.sentAt = clock;
    await fleet.ingest(old);
    clock += 31 * DAY;
    await fleet.ingest(report([tool(T0 + 1)]));
    expect((await fleet.activityHistory.totals()).sessions).toBe(2);
    await fleet.retain();
    // The cleanup is started in the background and now asks the store before it queues its delete, so let it get that far (#313).
    await new Promise((r) => setImmediate(r));
    await fleet.activityHistory.idle();
    expect((await fleet.activityHistory.list({})).rows.map((r) => r.sessionId)).not.toContain('old-session');
    expect((await fleet.activityHistory.totals()).sessions).toBe(1);
  });

  it('a failing cleanup is logged and does not stop the rest of retention', async () => {
    const errors: string[] = [];
    const fleet = new Fleet(storage, CFG, () => clock, { info() {}, warn() {}, debug() {}, error: (_e: string, m: string) => errors.push(m) } as never, { authOn: true });
    await fleet.init();
    vi.spyOn(fleet.activityHistory, 'dropMissingSessions').mockRejectedValue(new Error('disk full'));
    await expect(fleet.retain()).resolves.not.toThrow();
    await fleet.activityHistory.idle();
    await new Promise((r) => setImmediate(r));
    expect(errors.join('\n')).toContain('disk full');
  });
});

describe('the purge in the sweeper', () => {
  const ADMIN_LOG = async (people: PeopleStoreApi) => (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === ACTIVITY_LOG_KINDS.purged);
  const lines: string[] = [];
  const logger = { info: (_e: string, m: string) => lines.push(m) } as never;

  it('writes one Admin log row for a run that removed something and none for one that removed nothing', async () => {
    const fleet = await makeFleet();
    const people = storage.people;
    await fleet.activityHistorySettings.set({ policy: 'after', n: 1, unit: 'days' });
    await purgeActivityHistory(fleet.activityHistory, people, logger, clock);
    expect(await ADMIN_LOG(people)).toEqual([]);

    const r = report([tool(T0 - 3 * DAY), tool(T0 - 2 * DAY), tool(T0)]);
    await fleet.ingest(r);
    await purgeActivityHistory(fleet.activityHistory, people, logger, clock);
    const rows = await ADMIN_LOG(people);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'sweeper' });
    expect(rows[0]!.detail).toMatch(/^2 entries \(\d+ B\) removed under purge after 1 day$/);
    expect(lines).toHaveLength(1);

    await purgeActivityHistory(fleet.activityHistory, people, logger, clock);
    expect(await ADMIN_LOG(people)).toHaveLength(1);
  });

  it('writes the size in the unit that fits', async () => {
    const fleet = await makeFleet();
    const people = storage.people;
    await fleet.activityHistorySettings.set({ policy: 'end' });
    const spy = vi.spyOn(fleet.activityHistory, 'purge');
    for (const [bytes, text] of [[2048, '2.0 KB'], [3 * 1024 ** 2, '3.0 MB'], [2 * 1024 ** 3, '2.0 GB']] as const) {
      spy.mockResolvedValueOnce({ entries: 5, bytes, sessions: 1, freed: 0 });
      await purgeActivityHistory(fleet.activityHistory, people, logger, clock);
      expect((await ADMIN_LOG(people))[0]!.detail).toContain(`(${text})`);
    }
  });

  it('runs on its own interval and at start through the hook, and a failing hook is logged and survived', async () => {
    vi.useFakeTimers();
    const fleet = await makeFleet();
    const hook = vi.fn();
    const logs: string[] = [];
    const stop = startSweeper(fleet, { sweepMs: 1000, tickMs: 2000, retentionMs: 3600_000, activityPurgeMs: 5000 }, (l) => logs.push(l), undefined, hook);
    expect(hook).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(hook).toHaveBeenCalledTimes(3);
    hook.mockImplementationOnce(() => {
      throw new Error('locked');
    });
    vi.advanceTimersByTime(5000);
    expect(logs).toEqual(['podium sweeper: activity-purge failed: locked']);
    vi.advanceTimersByTime(5000);
    expect(hook).toHaveBeenCalledTimes(5);
    stop();
  });

  it('uses five minutes when the interval is not given', async () => {
    vi.useFakeTimers();
    const fleet = await makeFleet();
    const hook = vi.fn();
    const stop = startSweeper(fleet, undefined, () => {}, undefined, hook);
    vi.advanceTimersByTime(299_000);
    expect(hook).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(hook).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('the console state', () => {
  it('carries a derived activity-history entry that is true only with a keep policy, a token and the feed flag', async () => {
    const fleet = await makeFleet();
    expect((await fleet.state()).features['activity-history']).toBe(false);
    await fleet.activityHistorySettings.set({ policy: 'all' });
    expect((await fleet.state()).features['activity-history']).toBe(true);
    await fleet.features.setFeature('activity-feed', false);
    expect((await fleet.state()).features['activity-history']).toBe(false);
    expect((await (await makeFleet(false)).state()).features['activity-history']).toBe(false);
  });

  it('keeps it out of the Admin flags: the flag view, FEATURES and the stored rows', async () => {
    const { FEATURES } = await import('../storage/rows.js');
    const fleet = await makeFleet();
    await fleet.activityHistorySettings.set({ policy: 'all' });
    await fleet.features.setFeature('activity-feed', true);
    expect(fleet.features.view()).not.toHaveProperty('activity-history');
    expect(FEATURES.map((f) => f.id)).not.toContain('activity-history');
    const rows = storage.sqliteHandle.prepare("SELECT key FROM settings WHERE key LIKE 'feature%'").all() as { key: string }[];
    expect(rows.some((r) => r.key.includes('activity-history'))).toBe(false);
  });

  it('broadcasts a fresh snapshot when told the setting changed', async () => {
    const fleet = await makeFleet();
    const spy = vi.spyOn(fleet.hub, 'broadcast');
    await fleet.activityHistoryChanged();
    expect(spy).toHaveBeenCalledWith('snapshot', expect.objectContaining({ features: expect.objectContaining({ 'activity-history': false }) }));
  });
});
