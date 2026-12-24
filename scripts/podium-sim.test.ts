import { afterEach, describe, it, expect, vi } from 'vitest';
import { logSafe, parseArgs, peopleFor, post, Simulator } from './podium-sim.ts';
import { ReporterSetupError } from './reporter-call.mjs';
import { MAIN_LOOP, validateReport, type Report } from '../server/src/fleet/protocol.ts';

function run(seed: number, ticks: number, chaos = false): Report[] {
  let t = 1_800_000_000_000;
  const sim = new Simulator({ sessions: 5, seed, chaos, extraAgents: 0, now: () => t, home: '/Users/sim' });
  const out: Report[] = [];
  for (let i = 0; i < ticks; i++) {
    t += 1000;
    for (const r of sim.step()) {
      out.push(r);
      sim.ack(r.session.id, r.events.length);
    }
  }
  out.push(...sim.endAll());
  return out;
}

/** Drops every timestamp so runs on different clocks compare. */
function untimed(reports: Report[]): string {
  return JSON.stringify(reports, (k, v) => (['t', 'sentAt', 'startedAt', 'endedAt', 'at', 'id'].includes(k) && typeof v !== 'object' ? (k === 'id' && typeof v === 'string' ? v.replace(/:\d{13}:/, ':T:') : 0) : v));
}

describe('podium-sim', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    expect(untimed(run(7, 200, true))).toBe(untimed(run(7, 200, true)));
    expect(untimed(run(7, 50))).not.toBe(untimed(run(8, 50)));
  });

  it('produces reports the server accepts, with forks, failures, blowouts and replacements', () => {
    const reports = run(3, 600, true);
    for (const r of reports) {
      const v = validateReport(JSON.parse(JSON.stringify(r)));
      if (!v.ok) throw new Error(`${v.path}: ${v.error}`);
    }
    const agents = reports.flatMap((r) => r.agents);
    expect(agents.some((a) => a.kind === 'fork')).toBe(true);
    expect(agents.some((a) => a.status === 'failed' && a.failure)).toBe(true);
    expect(agents.some((a) => a.blowouts > 0)).toBe(true);
    expect(agents.some((a) => a.skills.length > 0)).toBe(true);
    const sessionIds = new Set(reports.map((r) => r.session.id));
    expect(sessionIds.size).toBeGreaterThan(5);
    expect(reports.some((r) => r.session.status === 'done')).toBe(true);
  });

  it('ends every session it started', () => {
    const reports = run(5, 120, true);
    const last = new Map<string, Report>();
    for (const r of reports) last.set(r.session.id, r);
    for (const r of last.values()) expect(r.session.status).toBe('done');
  });

  it('parses its flags', () => {
    expect(parseArgs(['--help'])).toBe('help');
    expect(parseArgs(['--sessions', '3', '--speed', '2', '--seed', '9', '--duration', '20', '--chaos', '--config', 'c.pem', '--url', 'http://h:1/'])).toMatchObject({
      sessions: 3, speed: 2, seed: 9, duration: 20, chaos: true, config: 'c.pem', url: 'http://h:1',
    });
    expect(parseArgs(['--open'])).toMatchObject({ open: true, config: null });
    expect(() => parseArgs(['--reporter-url', 'https://h:1'])).not.toThrow();
    expect(parseArgs([])).toMatchObject({ open: false, config: null });
    expect(parseArgs(['--reporter-version', '0.1.0'])).toMatchObject({ reporterVersion: '0.1.0' });
    expect(() => parseArgs(['--sessions', 'many'])).toThrow();
    // Up to 200 sessions, so the browser can be measured at a large fleet (#758).
    expect(parseArgs(['--sessions', '200'])).toMatchObject({ sessions: 200 });
    expect(() => parseArgs(['--sessions', '201'])).toThrow();
    expect(() => parseArgs(['--bogus'])).toThrow();
  });

  it('says what replaced --token and a person\'s token, which no longer sign a report in (#683)', () => {
    expect(() => parseArgs(['--token', 'x'])).toThrow(/--token is gone.*--config/);
    expect(() => parseArgs(['--person', 'Ed=tok'])).toThrow(/NAME=TOKEN is gone/);
  });

  it('reports every session as the person a certificate is for, and as --person otherwise', () => {
    const people = [{ name: 'Ed E.' }];
    expect(peopleFor({ user: 'Dana' }, people)).toEqual([{ name: 'Dana' }]);
    expect(peopleFor({ user: null }, people)).toBe(people);
  });

  it('refuses --person with --config, since a certificate is one person', () => {
    expect(() => parseArgs(['--config', 'c.pem', '--person', 'Ed'])).toThrow(/one person/);
    expect(() => parseArgs(['--person', 'Ed', '--config', 'c.pem'])).toThrow(/one person/);
    expect(() => parseArgs(['--unnamed', '--config', 'c.pem'])).toThrow(/one person/);
    expect(parseArgs(['--open', '--person', 'Ed'])).toMatchObject({ open: true });
  });

  it('drops trailing slashes from --url, in linear time (#362)', () => {
    expect(parseArgs(['--url', 'http://h:1///'])).toMatchObject({ url: 'http://h:1' });
    expect(parseArgs(['--url', '///'])).toMatchObject({ url: '' });
    expect(parseArgs(['--url', 'a / '])).toMatchObject({ url: 'a / ' });
    const start = Date.now();
    expect(parseArgs(['--url', `${'/'.repeat(100_000)}x`])).toMatchObject({ url: `${'/'.repeat(100_000)}x` });
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('parses people and the unnamed share', () => {
    expect(parseArgs(['--person', 'Ed E.', '--person', 'Priya N.', '--unnamed'])).toMatchObject({
      people: [{ name: 'Ed E.' }, { name: 'Priya N.' }],
      unnamed: true,
    });
    expect(parseArgs([])).toMatchObject({ people: [], unnamed: false });
    expect(() => parseArgs(['--person', ' '])).toThrow();
  });

  it('reports as people in turn, each on a laptop and a build box, plus unnamed sessions', () => {
    let t = 1_800_000_000_000;
    const sim = new Simulator({
      sessions: 9, seed: 2, chaos: false, extraAgents: 0, now: () => t, home: '/Users/sim',
      people: [{ name: 'Ed E.' }, { name: 'Priya N.' }], unnamed: true,
    });
    t += 1000;
    const reports = sim.step();
    for (const r of reports) {
      const v = validateReport(JSON.parse(JSON.stringify(r)));
      if (!v.ok) throw new Error(`${v.path}: ${v.error}`);
    }
    expect(reports.map((r) => r.userName ?? null)).toEqual(['Ed E.', 'Priya N.', null, 'Ed E.', 'Priya N.', null, 'Ed E.', 'Priya N.', null]);
    const ed = reports.filter((r) => r.userName === 'Ed E.');
    expect(ed.map((r) => r.machine!.name)).toEqual(['ed-e-laptop', 'ed-e-laptop', 'ed-e-build']);
    expect(new Set(ed.map((r) => r.machine!.id)).size).toBe(2);
    for (const r of reports) if (r.machine) expect(r.machine.id).toMatch(/^[0-9a-f]{12}$/);
    expect(reports.find((r) => !r.userName)!.machine).toBeUndefined();
    // Each person's laptop reports one of a few systems, or none (an older reporter), and the build box is Ubuntu (#427).
    expect(new Set(ed.filter((r) => r.machine!.name.endsWith('-build')).map((r) => r.machine!.os))).toEqual(new Set(['Ubuntu 24.04']));
    expect(new Set(ed.filter((r) => r.machine!.name.endsWith('-laptop')).map((r) => r.machine!.os)).size).toBe(1);
    const systems = new Set(Array.from({ length: 40 }, (_, i) => {
      const one = new Simulator({ sessions: 1, seed: 2, chaos: false, extraAgents: 0, now: () => 1000, home: '/Users/sim', people: [{ name: `Person ${i}` }] });
      return one.step()[0]!.machine!.os ?? null;
    }));
    expect(systems.has(null)).toBe(true);
    expect([...systems].filter((o) => o !== null).length).toBeGreaterThan(1);
  });

  it('with --nested keeps a session whose agents launch agents, in every shape a real run produced (#101)', () => {
    expect(parseArgs(['--nested'])).toMatchObject({ nested: true });
    expect(parseArgs([])).toMatchObject({ nested: false });
    let t = 1_800_000_000_000;
    const sim = new Simulator({ sessions: 3, seed: 11, chaos: false, extraAgents: 0, now: () => t, home: '/Users/sim', nested: true });
    const reports: Report[] = [];
    for (let i = 0; i < 240; i++) {
      t += 1000;
      for (const r of sim.step()) {
        reports.push(r);
        sim.ack(r.session.id, r.events.length);
      }
    }
    const nested = reports.filter((r) => r.session.git?.branch === 'feat/adapter-rewrite');
    expect(nested.length).toBeGreaterThan(0);
    let deepest = 0;
    const shapes = new Set<string>();
    for (const r of nested) {
      const v = validateReport(JSON.parse(JSON.stringify(r)));
      if (!v.ok) throw new Error(`${v.path}: ${v.error}`);
      const byId = new Map(r.agents.map((a) => [a.id, a]));
      for (const a of r.agents) {
        if (!a.parentId) continue;
        const p = byId.get(a.parentId);
        // Every parent is in the same report, and a parent never finishes while a child it launched runs.
        expect(p, `${a.description} has its parent`).toBeDefined();
        if (a.status === 'running') expect(['running', 'failed']).toContain(p!.status);
        shapes.add(`${a.kind} under ${p!.kind}`);
        if (a.kind === 'fork') expect([a.model, a.effort]).toEqual([p!.model, p!.effort]);
        let d = 1;
        for (let q: typeof a | undefined = a; q?.parentId; q = byId.get(q.parentId)) d++;
        deepest = Math.max(deepest, d);
      }
    }
    expect([...shapes].sort()).toEqual(['fork under subagent', 'subagent under fork', 'subagent under subagent']);
    expect(deepest).toBe(4);
  });

  it('sends a feed only for the loops the reply says are watched, and none from a reporter older than 0.13.0 (#118)', () => {
    let t = 1_800_000_000_000;
    const sim = new Simulator({ sessions: 2, seed: 4, chaos: false, extraAgents: 1, now: () => t, home: '/Users/sim' });
    t += 1000;
    const first = sim.step()[0]!;
    expect(first.session.activityFeed).toBe(true);
    expect(first.agents.some((a) => a.activity) || !!first.session.activity).toBe(false);
    const running = first.agents.find((a) => a.status === 'running')!;
    sim.watch(first.session.id, [running.id, MAIN_LOOP]);
    let last: Report | undefined;
    for (let i = 0; i < 25; i++) {
      t += 1000;
      last = sim.step().find((r) => r.session.id === first.session.id);
    }
    const v = validateReport(JSON.parse(JSON.stringify(last)));
    if (!v.ok) throw new Error(`${v.path}: ${v.error}`);
    const feed = last!.agents.find((a) => a.id === running.id)?.activity ?? [];
    if (last!.agents.find((a) => a.id === running.id)!.status === 'running') expect(feed).toHaveLength(20);
    expect(last!.agents.filter((a) => a.id !== running.id).every((a) => !a.activity)).toBe(true);
    sim.watch(first.session.id, []);
    t += 1000;
    const after = sim.step().find((r) => r.session.id === first.session.id)!;
    expect(after.agents.some((a) => a.activity) || !!after.session.activity).toBe(false);
    const old = new Simulator({ sessions: 1, seed: 4, chaos: false, extraAgents: 0, reporterVersion: '0.12.0', now: () => t, home: '/Users/sim' });
    t += 1000;
    expect('activityFeed' in old.step()[0]!.session).toBe(false);
  });

  it('sends no name or machine without --person', () => {
    expect(run(4, 20).some((r) => 'userName' in r || 'machine' in r)).toBe(false);
  });
});

describe('logSafe', () => {
  it('replaces newlines and control characters so logged input cannot forge a log line', () => {
    expect(logSafe('ok\nFAKE podium-sim: forged\r\u001b[31m')).toBe('ok FAKE podium-sim: forged  [31m');
    expect(logSafe('a\u0085b c d')).toBe('a b c d');
    expect(logSafe('plain text')).toBe('plain text');
  });

  describe('post', () => {
    afterEach(() => vi.restoreAllMocks());

    /** Runs post() against a client whose server answers with `status` and `body`, and returns what was logged. */
    async function logged(status: number, body: unknown, userName?: string): Promise<string> {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      await post({ call: async () => ({ status, body }) }, { userName, events: [] } as unknown as Report);
      return err.mock.calls.map((c) => String(c[0])).join('\n');
    }

    it('prints a refused reply and a name on one line', async () => {
      const out = await logged(401, 'bad\nFAKE podium-sim: forged', 'Ann\nBob');
      expect(out).toBe('podium-sim: report refused (401) for Ann Bob: bad FAKE podium-sim: forged');
    });

    it('prints a rejected reply on one line', async () => {
      const out = await logged(400, 'no\r\nFAKE');
      expect(out).toBe('podium-sim: report rejected: no  FAKE');
    });

    it('prints a rejected JSON reply as text', async () => {
      expect(await logged(400, { error: 'bad' })).toBe('podium-sim: report rejected: {"error":"bad"}');
    });

    it('answers what the server acked and the sessions it wants watched', async () => {
      expect(await post({ call: async () => ({ status: 200, body: { ackedEvents: 3, watch: ['a', 7] } }) }, { events: [] } as unknown as Report)).toEqual({ acked: 3, watch: ['a'] });
      expect(await post({ call: async () => ({ status: 200, body: null }) }, { events: [] } as unknown as Report)).toEqual({ acked: 0, watch: [] });
      expect(await post({ call: async () => ({ status: 500, body: null }) }, { events: [] } as unknown as Report)).toBeNull();
      expect(await post({ call: async () => { throw new Error('refused'); } }, { events: [] } as unknown as Report)).toBeNull();
    });

    it('lets a trust failure through, so the run stops instead of retrying', async () => {
      const stop = new ReporterSetupError('the server does not trust the certificate');
      await expect(post({ call: async () => { throw stop; } }, { events: [] } as unknown as Report)).rejects.toBe(stop);
    });
  });
});
