// The Admin's reports read just after midnight (#1716): a day that has ended is whole in them before the hourly run has written it. The clock is injected, and each
// report is read over the Admin API from a real Fleet, so what writes the rollups for a new day is the server's own code and not the test.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAdminRouter } from '../admin/adminRouter.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { reportDepsOf } from './reportDeps.js';
import type { ReportReply, SpendTodayReply } from './reports.js';
import { addDays } from './rollups.js';
import { fixtureReport } from './testing.js';
import { NOW, TODAY, at, session, world, type World } from '../storage/sqlite/rollupFixtures.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const TOMORROW = addDays(TODAY, 1);
const MIDNIGHT = at(-1, 0);
const MINUTE = 60_000;

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** A server started on `w`'s database at the clock's time, with nothing written yet: its run at start is `fleet.retain()`. */
async function server(w: World) {
  const fleet = new Fleet(w.storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => w.clock.t);
  await fleet.init();
  closers.push(() => fleet.close());
  const app = express();
  // The unlock has its own clock, so moving the reports' does not lock Admin again.
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage: w.storage, people: w.people, reports: reportDepsOf(fleet), now: () => NOW }));
  const admin = request.agent(app);
  await admin.post('/api/admin/unlock').set(H).send({ name: 'Admin', token: SECRET });
  const get = async <T = ReportReply>(path: string): Promise<T> => {
    const r = await admin.get(`/api/admin/reports/${path}`).set(H);
    expect([path, r.status]).toEqual([path, 200]);
    return r.body as T;
  };
  /** The three reports over the last 30 days, as the pages ask for them. */
  const three = async () => ({ usage: await get('usage'), sessions: await get('sessions'), spend: await get('spend') });
  return { fleet, get, three };
}

/** A finished session of Ed's, one hour long. */
const hourOf = (id: string, startedAt: number, costUsd: number) => session({ id, owner: 'Ed', started_at: startedAt, last_seen_at: startedAt + 60 * MINUTE, ended_at: startedAt + 60 * MINUTE, cost_usd: costUsd });

const perDay = (r: ReportReply): Record<string, unknown> => Object.fromEntries(r.rows.map((x) => [String(x.period), x.sessions]));

describe('a server that has been running all along', () => {
  /** A midday session that the hourly run at 21:30 wrote, one from 22:00 to 23:00 that no run has seen, and the clock at 00:10. */
  async function tenPast() {
    const w = world();
    w.clock.t = at(0, 21) + 30 * MINUTE;
    await w.fdb.upsertSession(hourOf('older', at(3, 12), 4));
    await w.fdb.upsertSession(hourOf('midday', at(0, 12), 1));
    const s = await server(w);
    await s.fleet.retain();
    await w.fdb.upsertSession(hourOf('late', at(0, 22), 2));
    w.clock.t = MIDNIGHT + 10 * MINUTE;
    return { w, ...s };
  }

  it('counts the 22:00 session of the day before in Usage, Sessions and Spend, and the midday one once', async () => {
    const { three } = await tenPast();
    const r = await three();
    const days = { [addDays(TODAY, -3)]: 1, [TODAY]: 2 };
    expect({ usage: perDay(r.usage), sessions: perDay(r.sessions), spend: perDay(r.spend) }).toEqual({ usage: days, sessions: days, spend: days });
    expect(r.usage.total.sessions).toBe(3);
    expect(r.sessions.total.sessions).toBe(3);
    expect(r.spend.total).toMatchObject({ sessions: 3, costUsd: 7 });
  });

  it('gives the same reports after the hourly run as before it, so nothing is counted twice', async () => {
    const { w, fleet, three } = await tenPast();
    const before = await three();
    w.clock.t += 20 * MINUTE;
    await fleet.retain();
    expect(await three()).toEqual(before);
  });

  // This held before #1665 as well: the older rows were stored. The next group has the case that did not.
  it('keeps the first day it has history of', async () => {
    const { three } = await tenPast();
    for (const r of Object.values(await three())) expect([r.report, r.to, r.oldestDay]).toEqual([r.report, TOMORROW, addDays(TODAY, -3)]);
  });
});

describe('a server that was stopped over several days', () => {
  /** Two days with a session after the last hourly run of each, then the server is off until 09:00 four days on. */
  async function backAfterFourDays() {
    const w = world();
    w.clock.t = at(5, 12);
    const first = await server(w);
    await w.fdb.upsertSession(hourOf('before', at(5, 9), 1));
    await first.fleet.retain();
    await w.fdb.upsertSession(hourOf('unwritten-1', at(5, 14), 2));
    await w.fdb.upsertSession(hourOf('unwritten-2', at(4, 10), 4));
    first.fleet.close();
    w.clock.t = at(0, 9);
    return { w, ...(await server(w)) };
  }
  const days = { [addDays(TODAY, -5)]: 2, [addDays(TODAY, -4)]: 1 };

  it('counts every day that no run had written, before its run at start has finished', async () => {
    const { three } = await backAfterFourDays();
    const r = await three();
    expect({ usage: perDay(r.usage), sessions: perDay(r.sessions), spend: perDay(r.spend) }).toEqual({ usage: days, sessions: days, spend: days });
    expect(r.spend.total.costUsd).toBe(7);
    expect(r.usage.oldestDay).toBe(addDays(TODAY, -5));
  });

  it('gives the same reports once that run is done, and across the next midnight', async () => {
    const { w, fleet, three } = await backAfterFourDays();
    await fleet.retain();
    await w.fdb.upsertSession(hourOf('late', at(0, 22), 8));
    w.clock.t = MIDNIGHT + MINUTE;
    const r = await three();
    const withLate = { ...days, [TODAY]: 1 };
    expect({ usage: perDay(r.usage), sessions: perDay(r.sessions), spend: perDay(r.spend) }).toEqual({ usage: withLate, sessions: withLate, spend: withLate });
  });
});

// The example in #1716: the server starts at midnight, and the first report of a session says it started 10 seconds before. The start is believed (it is within two minutes),
// so the session started yesterday and was last seen today. Usage counts it on the day it started; Sessions and Spend count it on the day it was last seen, which is today.
describe('a session that started just before midnight and is first heard of after it', () => {
  async function restartedAtMidnight(opts: { history: boolean }) {
    const w = world();
    if (opts.history) await w.fdb.upsertSession(hourOf('older', at(3, 12), 4));
    w.clock.t = MIDNIGHT;
    const s = await server(w);
    await s.fleet.retain();
    const say = async (id: string, now: number, costUsd: number) => {
      w.clock.t = now;
      const r = fixtureReport();
      r.sentAt = now;
      r.agents = [];
      r.events = [];
      // no usage, so the cost is the figure given here and is not priced again
      r.session = { ...r.session, id, startedAt: MIDNIGHT - 10_000, costUsd, usageByModel: undefined };
      await s.fleet.ingest(r, 'Ed');
    };
    return { w, say, ...s };
  }

  it('is counted in Usage on the day it started, and in Sessions and Spend today', async () => {
    const { say, three } = await restartedAtMidnight({ history: true });
    await three(); // a report read before the session is heard of must not settle the day
    await say('near-1', MIDNIGHT + 1000, 2);
    await say('near-2', MIDNIGHT + 1500, 3);
    const r = await three();
    expect(perDay(r.usage)).toEqual({ [addDays(TODAY, -3)]: 1, [TODAY]: 2, [TOMORROW]: 0 });
    expect(perDay(r.sessions)).toEqual({ [addDays(TODAY, -3)]: 1, [TOMORROW]: 2 });
    expect(perDay(r.spend)).toEqual({ [addDays(TODAY, -3)]: 1, [TOMORROW]: 2 });
    expect(r.usage.oldestDay).toBe(addDays(TODAY, -3));
  });

  it('makes the day it started the first day of history on a server with none earlier, not the new day', async () => {
    const { say, three } = await restartedAtMidnight({ history: false });
    await say('near-1', MIDNIGHT + 1000, 2);
    const r = await three();
    expect([r.usage.oldestDay, r.sessions.oldestDay, r.spend.oldestDay]).toEqual([TODAY, TODAY, TODAY]);
  });

  it('is counted in Usage on a server with no earlier history too, and stays counted', async () => {
    const { w, fleet, say, three } = await restartedAtMidnight({ history: false });
    await say('near-1', MIDNIGHT + 1000, 2);
    const r = await three();
    expect(perDay(r.usage)).toEqual({ [TODAY]: 1, [TOMORROW]: 0 });
    expect(r.usage.total).toMatchObject({ sessions: 1, people: 1 });
    // the hourly run keeps the day, and so does the next midnight
    w.clock.t = MIDNIGHT + 60 * MINUTE;
    await fleet.retain();
    expect(await three()).toEqual(r);
    w.clock.t = at(-2, 0) + MINUTE;
    expect(perDay((await three()).usage)).toMatchObject({ [TODAY]: 1 });
  });

  it('has nothing in Spend today until it spends after its first sample (#276), while the Spend report has all of it', async () => {
    const { say, get } = await restartedAtMidnight({ history: false });
    await say('near-1', MIDNIGHT + 1000, 2);
    expect(await get<SpendTodayReply>('spend/today/Ed')).toMatchObject({ total: 0, bySession: [] });
    await say('near-1', MIDNIGHT + 5000, 2.5);
    expect(await get<SpendTodayReply>('spend/today/Ed')).toMatchObject({ total: 0.5, bySession: [{ id: 'near-1', costUsd: 0.5 }] });
    expect((await get('spend')).total).toMatchObject({ sessions: 1, costUsd: 2.5 });
  });
});

// A rollup puts a whole session on the day it was last seen, so a session that reports again on a later day has to come off the day it left (#1798).
describe('a session that carries on into a new day', () => {
  /** Takes in one report of session `id` at `now`, costing `costUsd` so far. */
  async function report(w: World, fleet: Fleet, id: string, now: number, costUsd = 1) {
    w.clock.t = now;
    const r = fixtureReport();
    r.sentAt = now;
    r.agents = [];
    r.events = [];
    // no usage, so the cost is the figure given here and is not priced again
    r.session = { ...r.session, id, startedAt: now, costUsd, usageByModel: undefined };
    await fleet.ingest(r, 'Ed');
  }
  /**
   * The days that count a session, and the total, in Usage for one person (which counts the day a session was last seen, unlike the unfiltered
   * Usage, which counts the day it started), Sessions and Spend. A day with none is left out.
   */
  async function counted(get: Awaited<ReturnType<typeof server>>['get']) {
    const of = async (path: string) => {
      const r = await get(path);
      return [Object.fromEntries(Object.entries(perDay(r)).filter(([, n]) => n !== 0)), r.total.sessions];
    };
    return { usage: await of('usage?person=Ed'), sessions: await of('sessions'), spend: await of('spend') };
  }
  const all = (days: Record<string, number>, total: number) => ({ usage: [days, total], sessions: [days, total], spend: [days, total] });
  const night = at(0, 22);

  it('is counted once when it is the oldest stored session', async () => {
    const w = world();
    w.clock.t = night;
    const s = await server(w);
    await report(w, s.fleet, 'carried', night);
    await s.fleet.retain();
    await report(w, s.fleet, 'carried', MIDNIGHT + 10 * MINUTE, 3);
    await s.fleet.retain();
    expect(await counted(s.get)).toEqual(all({ [TOMORROW]: 1 }, 1));
    expect((await s.get('spend')).total.costUsd).toBe(3);
    // the unfiltered Usage counts it once, on the day it started
    expect((await s.get('usage')).total.sessions).toBe(1);
  });

  it('is counted once when it reports again after the new day was written, before the next hourly run, and the others of that day stay', async () => {
    const w = world();
    await w.fdb.upsertSession(hourOf('older', at(3, 12), 4));
    w.clock.t = night;
    const s = await server(w);
    await report(w, s.fleet, 'carried', night);
    await report(w, s.fleet, 'stayed', night + MINUTE, 2);
    await s.fleet.retain();
    w.clock.t = MIDNIGHT + MINUTE;
    await s.three(); // the first report of the new day writes the rollups, with the session on the day before
    await report(w, s.fleet, 'carried', MIDNIGHT + 10 * MINUTE, 3);
    expect(await counted(s.get)).toEqual(all({ [addDays(TODAY, -3)]: 1, [TODAY]: 1, [TOMORROW]: 1 }, 3));
    expect((await s.get('spend')).total.costUsd).toBe(9);
  });

  it('is counted once after a restart that came before the rollups were written again', async () => {
    const w = world();
    w.clock.t = night;
    const first = await server(w);
    await report(w, first.fleet, 'carried', night);
    await first.fleet.retain();
    await report(w, first.fleet, 'carried', MIDNIGHT + 10 * MINUTE, 3);
    first.fleet.close();
    const s = await server(w);
    expect(await counted(s.get)).toEqual(all({ [TOMORROW]: 1 }, 1));
    expect((await s.get('spend')).total.costUsd).toBe(3);
  });

  it('leaves a day retention has reached as it was written, so the sessions it has removed are not lost', async () => {
    const w = world();
    const then = at(40, 12);
    w.clock.t = then;
    const first = await server(w);
    await report(w, first.fleet, 'carried', then);
    await w.fdb.upsertSession(hourOf('removed', then, 2));
    await first.fleet.retain();
    first.fleet.close();
    await w.fdb.deleteSession('removed'); // as retention leaves it: the rollup is all that is left of it
    w.clock.t = night;
    const s = await server(w);
    await report(w, s.fleet, 'carried', night, 3);
    await s.fleet.retain();
    const r = await s.get('usage?person=Ed&from=' + addDays(TODAY, -45));
    expect(perDay(r)[addDays(TODAY, -40)]).toBe(2);
  });
});
