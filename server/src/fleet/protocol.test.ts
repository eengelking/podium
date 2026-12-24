import { describe, it, expect } from 'vitest';
import { validateReport, shortId, harnessOf, validateAsk, acceptsFor, LIMITS, RESPOND_LIMITS, PEER_LIMITS } from './protocol.js';
import { bareFixture, loadFixture } from './testing.js';
import { checkReporter } from './compat.js';
import { ID_MAX } from '../storage/rows.js';

describe('protocol', () => {
  it('shortens a session id to its first eight characters after any prefix, keeping the prefix (#853)', () => {
    expect(shortId('3f9c2a1e-77b4-4d0a-9c55-1be2f4c0a8d6')).toBe('3f9c2a1e');
    expect(shortId('ses_5a91c0e4d2b7f3a8')).toBe('ses_5a91c0e4');
    expect(shortId('ses_5a91c0e4d2b7f3a8')).not.toBe(shortId('ses_5a91ffffd2b7f3a8'));
    expect(shortId('abc')).toBe('abc');
    expect(shortId('s1_')).toBe('s1_');
    expect(shortId('toolongprefix_1234567890')).toBe('toolongp');
  });

  it('keeps the signals a reporter sends and drops a name or a count it cannot use, without refusing the report (#724)', () => {
    const body = { ...(loadFixture() as Record<string, unknown>), signals: { 'hook:tool.check': 3, 'field:tool.call.tool_use_id': 2, 'bad name': 1, 'hook:odd': 'many', 'hook:neg': -1, 'hook:frac': 1.5, 'other:x': 4 } };
    const r = validateReport(body);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.report.signals).toEqual({ 'hook:tool.check': 3, 'field:tool.call.tool_use_id': 2 });
    const none = validateReport({ ...(loadFixture() as Record<string, unknown>) });
    expect(none.ok && none.report.signals).toBeUndefined();
  });

  it('keeps the repository name of the origin as its own field and drops one that is no repository name, without refusing the report (#1396)', () => {
    const base = loadFixture() as { session: Record<string, unknown> };
    const withOrigin = (originRepo: unknown) => validateReport({ ...base, session: { ...base.session, originRepo } });
    const origin = (v: unknown) => { const r = withOrigin(v); return r.ok ? r.report.session.originRepo : 'refused'; };
    expect(origin('Podium')).toBe('Podium');
    expect(origin(null)).toBeNull();
    expect(origin('café')).toBeNull();
    expect(origin('a'.repeat(101))).toBeNull();
    expect(origin('two words')).toBeNull();
    expect(origin(42)).toBeNull();
    const { originRepo: _kept, ...without } = base.session;
    const absent = validateReport({ ...base, session: without });
    expect(absent.ok && 'originRepo' in absent.report.session).toBe(false);
    // The sample report carries the field, as the spec's example does.
    expect(base.session.originRepo).toBe('billing-service');
    const sample = validateReport(base);
    expect(sample.ok && sample.report.session.originRepo).toBe('billing-service');
  });

  it('accepts the shared fixture', () => {
    const r = validateReport(loadFixture());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.agents).toHaveLength(4);
    expect(r.report.events).toHaveLength(3);
    expect(r.report.session.plan?.steps.map((s) => s.state).sort()).toEqual(['active', 'blocked', 'done', 'pending']);
  });

  it('fixture covers the required cases', () => {
    const f = loadFixture() as { session: { status: string }; agents: { kind: string; status: string; failure: unknown; blowouts: number }[] };
    expect(f.session.status).toBe('running');
    expect(f.agents.some((a) => a.kind === 'subagent' && a.status === 'done')).toBe(true);
    expect(f.agents.some((a) => a.kind === 'fork' && a.status === 'running')).toBe(true);
    expect(f.agents.some((a) => a.status === 'failed' && a.failure)).toBe(true);
    expect(f.agents.some((a) => a.blowouts === 2)).toBe(true);
  });

  it('fixture is a current-format report: supported reporter version and every optional field', () => {
    const f = loadFixture() as { reporter: { version: string }; session: Record<string, unknown>; agents: Record<string, unknown>[]; userName?: string; machine?: unknown };
    expect(checkReporter(f.reporter.version)).toBe('ok');
    for (const k of ['activityFeed', 'activityOutput', 'activity', 'background', 'respond', 'asks', 'clearedFrom', 'usageByModel', 'peers']) expect(f.session).toHaveProperty(k);
    expect(f.agents.some((a) => Array.isArray(a.activity))).toBe(true);
    expect(f.userName).toBeTruthy();
    expect(f.machine).toBeTruthy();
  });

  it('rejects a missing v', () => {
    const f = loadFixture();
    delete f.v;
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.v' });
  });

  it('rejects a version it does not know', () => {
    expect(validateReport({ ...loadFixture(), v: 3 })).toMatchObject({ ok: false, path: '$.v' });
    expect(validateReport({ ...loadFixture(), v: '2' })).toMatchObject({ ok: false, path: '$.v' });
  });

  describe('v2: a harness block and capabilities (#850)', () => {
    const v2 = () => {
      const f = loadFixture() as Record<string, any>;
      f.v = 2;
      f.reporter.name = 'podium-reporter-opencode';
      f.harness = { id: 'opencode', name: 'OpenCode', version: '1.2.3', surface: 'tui' };
      f.capabilities = { effort: true, plan: false, commands: ['/clear', '/compact'] };
      f.session.effort = 'minimal';
      f.session.modelProvider = 'anthropic';
      f.session.modelLabel = 'Claude Sonnet';
      f.session.costSource = 'harness';
      return f;
    };

    it('accepts a report from opencode and reads it as v2', () => {
      const r = validateReport(v2());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.v).toBe(2);
      expect(r.report.harness).toEqual({ id: 'opencode', name: 'OpenCode', version: '1.2.3', surface: 'tui' });
      expect(r.report.capabilities).toEqual({ effort: true, plan: false, commands: ['/clear', '/compact'] });
      expect(r.report.session.harness).toBe('opencode');
      expect(r.report.session.effort).toBe('minimal');
      expect(r.report.session.modelProvider).toBe('anthropic');
      expect(r.report.session.modelLabel).toBe('Claude Sonnet');
    });

    it('reads a v1 report as Claude Code with the closed lists kept', () => {
      const r = validateReport(loadFixture());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.v).toBe(1);
      expect(r.report.harness).toBeUndefined();
      expect(harnessOf(r.report)).toBe('claude-code');
      const f = loadFixture() as Record<string, any>;
      f.session.effort = 'minimal';
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.effort' });
    });

    it('takes free strings for an agent kind and a plan source', () => {
      const f = v2();
      f.agents[0].kind = 'task';
      f.session.plan = { source: 'opencode_todo', steps: [] , updatedAt: 1 };
      const r = validateReport(f);
      if (!r.ok) throw new Error(`${r.path}: ${r.error}`);
      expect(r.report.agents[0].kind).toBe('task');
    });

    it('keeps each command once', () => {
      const f = v2();
      f.capabilities.commands = ['/clear', ' /clear', '/compact'];
      const r = validateReport(f);
      if (!r.ok) throw new Error(r.error);
      expect(r.report.capabilities?.commands).toEqual(['/clear', '/compact']);
    });

    it('reads the adminNotices capability as declared, and an omitted one as not declared (#1051)', () => {
      const f = v2();
      f.capabilities = { adminNotices: true, commands: [] };
      const r = validateReport(f);
      if (!r.ok) throw new Error(r.error);
      expect(r.report.capabilities).toEqual({ adminNotices: true, commands: [] });
      expect(r.report.adminNotices).toBe(true);
      const none = validateReport(v2());
      if (!none.ok) throw new Error(none.error);
      expect(none.report.adminNotices).toBeUndefined();
      const bad = v2();
      bad.capabilities = { adminNotices: 'yes', commands: [] };
      expect(validateReport(bad)).toMatchObject({ ok: false, path: '$.capabilities.adminNotices' });
    });

    it('reads adminNotices from a v1 report, which has no capabilities block, and refuses a value that is not a boolean (#1051)', () => {
      const f = loadFixture() as Record<string, any>;
      f.adminNotices = true;
      const r = validateReport(f);
      if (!r.ok) throw new Error(r.error);
      expect(r.report.adminNotices).toBe(true);
      expect(r.report.capabilities).toBeUndefined();
      f.adminNotices = 'yes';
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.adminNotices' });
      delete f.adminNotices;
      const none = validateReport(f);
      if (!none.ok) throw new Error(none.error);
      expect(none.report.adminNotices).toBeUndefined();
    });

    it('treats an omitted capability as not supported and keeps null as null', () => {
      const f = v2();
      f.capabilities = {};
      f.session.effort = null;
      const r = validateReport(f);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.capabilities).toEqual({ commands: [] });
      expect(r.report.session.effort).toBeNull();
    });

    it.each([
      ['a missing harness', (f: any) => delete f.harness, '$.harness'],
      ['a harness that is not an object', (f: any) => (f.harness = 'opencode'), '$.harness'],
      ['an empty harness id', (f: any) => (f.harness.id = ''), '$.harness.id'],
      ['an id with characters outside letters, digits, - and _', (f: any) => (f.harness.id = 'open code'), '$.harness.id'],
      ['a harness id over 32 characters', (f: any) => (f.harness.id = 'a'.repeat(40)), '$.harness.id'],
      ['an empty harness name', (f: any) => (f.harness.name = ''), '$.harness.name'],
      ['a harness version that is not a string', (f: any) => (f.harness.version = 3), '$.harness.version'],
      ['a missing capabilities block', (f: any) => delete f.capabilities, '$.capabilities'],
      ['a capability that is not a boolean', (f: any) => (f.capabilities.effort = 'yes'), '$.capabilities.effort'],
      ['commands that are not an array', (f: any) => (f.capabilities.commands = '/clear'), '$.capabilities.commands'],
      ['a command that is not a string', (f: any) => (f.capabilities.commands = [1]), '$.capabilities.commands[0]'],
      ['too many commands', (f: any) => (f.capabilities.commands = Array.from({ length: 65 }, (_, i) => `/c${i}`)), '$.capabilities.commands'],
      ['an empty effort string', (f: any) => (f.session.effort = ''), '$.session.effort'],
      ['a model provider that is not a string', (f: any) => (f.session.modelProvider = 1), '$.session.modelProvider'],
      ['a cost source that is neither value', (f: any) => (f.session.costSource = 'guess'), '$.session.costSource'],
      ['a session harness that disagrees with the block', (f: any) => (f.session.harness = 'claude-code'), '$.session.harness'],
    ])('rejects %s', (_name, edit, path) => {
      const f = v2();
      edit(f);
      expect(validateReport(f)).toMatchObject({ ok: false, path });
    });
  });

  it.each([
    ['person:alex', 'a person end'],
    ['Person:Alex', 'a person end in other case'],
    ['..', 'dots only'],
    ['.', 'one dot'],
    ['a|b', 'a pipe'],
    ['a+b', 'a plus'],
    ['a/b', 'a slash'],
  ])('rejects the session id %s: %s (#1051)', (id) => {
    const f = loadFixture() as { session: Record<string, unknown> };
    f.session.id = id;
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.id' });
  });

  it('cuts a session id of 70,000 characters to LIMITS.id, so no store is given an id longer than ID_MAX (#1177)', () => {
    const f = loadFixture() as { session: Record<string, unknown> };
    f.session.id = 'y'.repeat(70_000);
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.report.session.id).toBe('y'.repeat(LIMITS.id));
    expect(LIMITS.id).toBeLessThanOrEqual(ID_MAX);
  });

  it('removes format characters and line separators from a session name, a user name and a machine name (#1051)', () => {
    const f = loadFixture() as { session: Record<string, unknown>; userName?: string; machine?: Record<string, unknown> };
    f.session.name = 'Al\u202Eex\u200B (an\u2028Admin)';
    f.userName = 'Ed\u200D\u2066';
    f.machine = { name: 'mb\u2029p\u0085', id: 'abcdef123456' };
    const r = validateReport(f);
    if (!r.ok) throw new Error(r.error);
    expect(r.report.session.name).toBe('Alex (an Admin)');
    expect(r.report.userName).toBe('Ed');
    expect(r.report.machine?.name).toBe('mb p');
  });

  it('accepts the session ids real clients make', () => {
    for (const id of ['3f9c2a1e-77b4-4d0a-9c55-1be2f4c0a8d6', 'ses_5a91c0e4d2b7f3a8', 'sess-dev', 'a.b']) {
      const f = loadFixture() as { session: Record<string, unknown> };
      f.session.id = id;
      expect(validateReport(f).ok).toBe(true);
    }
  });

  it('rejects a non-array agents', () => {
    expect(validateReport({ ...loadFixture(), agents: {} })).toMatchObject({ ok: false, path: '$.agents' });
  });

  it('rejects an agent with an unknown status', () => {
    const f = loadFixture() as { agents: Record<string, unknown>[] };
    f.agents[1]!.status = 'sleeping';
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.agents[1].status' });
  });

  it('clamps a 600-char event text instead of rejecting it', () => {
    const f = loadFixture() as { events: Record<string, unknown>[] };
    f.events[0]!.text = 'x'.repeat(600);
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.report.events[0]!.text).toHaveLength(LIMITS.text);
  });

  it('rejects 201 agents', () => {
    const f = loadFixture() as { agents: Record<string, unknown>[] };
    const a = f.agents[0]!;
    f.agents = Array.from({ length: 201 }, (_, i) => ({ ...a, id: `x${i}` }));
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.agents' });
  });

  it('accepts exactly 200 agents', () => {
    const f = loadFixture() as { agents: Record<string, unknown>[] };
    const a = f.agents[0]!;
    f.agents = Array.from({ length: 200 }, (_, i) => ({ ...a, id: `x${i}` }));
    expect(validateReport(f).ok).toBe(true);
  });

  it('rejects a non-object body', () => {
    for (const body of [null, 'report', 42, [], undefined]) {
      expect(validateReport(body)).toMatchObject({ ok: false, path: '$' });
    }
  });

  it('rejects more than 100 events and 100 plan steps', () => {
    const f = loadFixture() as { events: Record<string, unknown>[]; session: { plan: { steps: Record<string, unknown>[] } } };
    const e = f.events[0]!;
    expect(validateReport({ ...f, events: Array.from({ length: 101 }, (_, i) => ({ ...e, id: `e${i}` })) })).toMatchObject({ ok: false, path: '$.events' });
    const g = loadFixture() as typeof f;
    const s = g.session.plan.steps[0]!;
    g.session.plan.steps = Array.from({ length: 101 }, (_, i) => ({ ...s, id: `s${i}` }));
    expect(validateReport(g)).toMatchObject({ ok: false, path: '$.session.plan.steps' });
  });

  it('keeps line breaks in the full prompt and answer, strips other control characters, and clamps them', () => {
    const f = loadFixture() as { agents: Record<string, unknown>[] };
    f.agents[0]!.promptText = '# Task\n\n- one\u0000\n- two';
    f.agents[0]!.answerText = 'y'.repeat(30_000);
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.agents[0]!.promptText).toBe('# Task\n\n- one \n- two');
    expect(r.report.agents[0]!.answerText).toHaveLength(LIMITS.fullText);
    expect('promptText' in r.report.agents[1]!).toBe(false);
  });

  it('rejects a full text that is not a string', () => {
    const f = loadFixture() as { agents: Record<string, unknown>[] };
    f.agents[0]!.promptText = 42;
    expect(validateReport(f).ok).toBe(false);
  });

  it('clamps names, excerpts and output lines and strips control characters', () => {
    const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
    f.session.name = 'n'.repeat(200);
    f.agents[0]!.promptExcerpt = 'p'.repeat(900);
    f.agents[0]!.description = 'evil\u0000\u001b[31mred\nline';
    const failure = f.agents[2]!.failure as Record<string, unknown>;
    failure.outputTail = Array.from({ length: 30 }, (_, i) => `line ${i} ` + 'y'.repeat(400));
    failure.evidence = ['1', '2', '3', '4', '5', '6', '7'];
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.session.name).toHaveLength(LIMITS.name);
    expect(r.report.agents[0]!.promptExcerpt).toHaveLength(LIMITS.excerpt);
    expect(r.report.agents[0]!.description).toBe('evil  [31mred line');
    const tail = r.report.agents[2]!.failure!.outputTail;
    expect(tail).toHaveLength(12);
    expect(tail[11]!.startsWith('line 29')).toBe(true);
    expect(tail.every((l) => l.length <= LIMITS.line)).toBe(true);
    expect(r.report.agents[2]!.failure!.evidence).toHaveLength(5);
  });

  it('treats a missing optional field as null and drops unknown fields', () => {
    const f = loadFixture() as { session: Record<string, unknown> } & Record<string, unknown>;
    delete f.session.waitNote;
    f.extra = { anything: true };
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.session.waitNote).toBeNull();
    expect('extra' in r.report).toBe(false);
  });

  it('reads the harness and where the cost came from, and leaves both out when a report does not say (#851)', () => {
    const f = loadFixture() as { session: Record<string, unknown> };
    const bare = validateReport(f);
    expect(bare.ok && bare.report.session.harness).toBeFalsy();
    expect(bare.ok && bare.report.session.costSource).toBeFalsy();
    f.session.harness = 'opencode';
    f.session.costSource = 'harness';
    const r = validateReport(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.session.harness).toBe('opencode');
    expect(r.report.session.costSource).toBe('harness');
  });

  it('rejects a cost source that is neither the harness nor an estimate, and an empty harness (#851)', () => {
    const f = loadFixture() as { session: Record<string, unknown> };
    f.session.costSource = 'guess';
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.costSource' });
    f.session.costSource = 'estimate';
    f.session.harness = '';
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.harness' });
  });

  it('keeps a reporter build that is a commit hash and drops anything else (#400)', () => {
    const at = (build: unknown) => {
      const f = loadFixture() as { reporter: Record<string, unknown> };
      f.reporter.build = build;
      const r = validateReport(f);
      expect(r.ok).toBe(true);
      return r.ok ? r.report.reporter.build : undefined;
    };
    expect(at('a1b2c3d4')).toBe('a1b2c3d4');
    expect(at('a1b2c3d4-dirty')).toBe('a1b2c3d4-dirty');
    expect(at('v1.1.0')).toBeUndefined();
    expect(at(7)).toBeUndefined();
    expect(at(undefined)).toBeUndefined();
  });

  it('keeps the day of a nightly only beside a commit, and only as a real YYYYMMDD (#1394)', () => {
    const at = (build: unknown, nightly: unknown) => {
      const f = loadFixture() as { reporter: Record<string, unknown> };
      f.reporter.build = build;
      f.reporter.nightly = nightly;
      const r = validateReport(f);
      expect(r.ok).toBe(true);
      return r.ok ? r.report.reporter.nightly : undefined;
    };
    expect(at('a1b2c3d4', '20261201')).toBe('20261201');
    expect(at('a1b2c3d4-dirty', '20261201')).toBe('20261201');
    expect(at(undefined, '20261201')).toBeUndefined();
    expect(at('a1b2c3d4', '2026-12-01')).toBeUndefined();
    expect(at('a1b2c3d4', '20261301')).toBeUndefined();
    expect(at('a1b2c3d4', 20261201)).toBeUndefined();
    expect(at('a1b2c3d4', undefined)).toBeUndefined();
  });

  it('rejects wrong types with a path', () => {
    const f = loadFixture() as { session: Record<string, unknown> };
    f.session.startedAt = 'yesterday';
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.startedAt' });
  });

  describe('usageByModel (issue #117)', () => {
    const row = { model: 'claude-sonnet-5-5', tier: 'std', tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 20, cacheWrite1h: 0 } };
    const withUsage = (v: unknown, where: 'session' | 'agent' = 'session') => {
      const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
      (where === 'session' ? f.session : f.agents[0]!).usageByModel = v;
      return f;
    };

    it('is absent when an older reporter does not send it', () => {
      const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
      delete f.session.usageByModel;
      for (const a of f.agents) delete a.usageByModel;
      const r = validateReport(f);
      expect(r.ok && 'usageByModel' in r.report.session).toBe(false);
      expect(r.ok && 'usageByModel' in r.report.agents[0]!).toBe(false);
    });

    it('keeps a valid list on the session and on an agent', () => {
      const s = validateReport(withUsage([row]));
      expect(s.ok && s.report.session.usageByModel).toEqual([row]);
      const a = validateReport(withUsage([{ ...row, tier: 'long' }], 'agent'));
      expect(a.ok && a.report.agents[0]!.usageByModel).toEqual([{ ...row, tier: 'long' }]);
    });

    it('treats a missing cacheWrite1h as 0 (a reporter that cannot split cache writes)', () => {
      const { cacheWrite1h: _drop, ...tokens } = row.tokens;
      const r = validateReport(withUsage([{ ...row, tokens }]));
      expect(r.ok && r.report.session.usageByModel![0]!.tokens.cacheWrite1h).toBe(0);
    });

    it.each([
      ['not an array', 'x', '$.session.usageByModel'],
      ['a bad tier', [{ ...row, tier: 'huge' }], '$.session.usageByModel[0].tier'],
      ['a negative count', [{ ...row, tokens: { ...row.tokens, input: -1 } }], '$.session.usageByModel[0].tokens.input'],
      ['no model', [{ ...row, model: undefined }], '$.session.usageByModel[0].model'],
    ])('rejects %s with a path', (_n, bad, path) => {
      expect(validateReport(withUsage(bad))).toMatchObject({ ok: false, path });
    });

    it('rejects more rows than the limit', () => {
      expect(validateReport(withUsage(Array.from({ length: LIMITS.usageModels + 1 }, () => row)))).toMatchObject({ ok: false });
    });
  });

  describe('toolCounts', () => {
    const first = (f: unknown) => (f as { agents: Record<string, unknown>[] }).agents[0]!;
    const counts = (r: ReturnType<typeof validateReport>) => (r.ok ? r.report.agents[0]!.toolCounts : 'rejected');

    it('keeps the counts the fixture carries', () => {
      expect(counts(validateReport(loadFixture()))).toEqual({ Grep: 14, Read: 11, Glob: 6 });
    });

    it('treats a missing field, from an older reporter, as null', () => {
      const f = loadFixture();
      delete first(f).toolCounts;
      expect(counts(validateReport(f))).toBeNull();
    });

    it('rejects a non-object and a negative or non-numeric count, with a path', () => {
      for (const bad of ['Bash', [1], { Bash: -1 }, { Bash: 'many' }]) {
        const f = loadFixture();
        first(f).toolCounts = bad;
        expect(validateReport(f)).toMatchObject({ ok: false });
      }
      const f = loadFixture();
      first(f).toolCounts = { Bash: -1 };
      expect(validateReport(f)).toMatchObject({ path: '$.agents[0].toolCounts.Bash' });
    });

    it('clips long names, strips control characters and rounds counts', () => {
      const f = loadFixture();
      first(f).toolCounts = { ['x'.repeat(300)]: 2, 'a\u0001b': 3.4 };
      expect(counts(validateReport(f))).toEqual({ ['x'.repeat(LIMITS.short)]: 2, 'a b': 3 });
    });

    it('keeps the most used names when there are more than the cap, ties by name', () => {
      const f = loadFixture();
      const many: Record<string, number> = {};
      for (let i = 0; i < LIMITS.toolNames + 5; i++) many[`t${String(i).padStart(3, '0')}`] = 1;
      many.big = 50;
      first(f).toolCounts = many;
      const out = counts(validateReport(f)) as Record<string, number>;
      expect(Object.keys(out)).toHaveLength(LIMITS.toolNames);
      expect(out.big).toBe(50);
      expect(out.t000).toBe(1);
      expect(out[`t${String(LIMITS.toolNames + 4).padStart(3, '0')}`]).toBeUndefined();
    });
  });

  describe('session.loop', () => {
    const sess = (f: unknown) => (f as { session: Record<string, unknown> }).session;
    const loopOf = (r: ReturnType<typeof validateReport>) =>
      r.ok ? (r.report.session as unknown as { loop: unknown }).loop : 'rejected';
    const sample = () => ({
      skills: ['frontend-design'],
      lastTool: 'Edit',
      toolCalls: 5,
      toolCounts: { Edit: 3, Read: 2 },
      steps: { done: 7, total: null },
    });

    it('keeps the main loop block the fixture carries', () => {
      expect(loopOf(validateReport(loadFixture()))).toMatchObject({ toolCounts: expect.any(Object), steps: { total: null } });
    });

    it('treats a missing block, from an older reporter, as null', () => {
      const f = loadFixture();
      delete sess(f).loop;
      expect(loopOf(validateReport(f))).toBeNull();
    });

    it('accepts the same field shapes an agent entry uses', () => {
      const f = loadFixture();
      sess(f).loop = sample();
      expect(loopOf(validateReport(f))).toEqual(sample());
    });

    it('clips and caps names, skills and counts like an agent entry', () => {
      const f = loadFixture();
      sess(f).loop = { ...sample(), toolCounts: { ['x'.repeat(300)]: 2 }, skills: ['s'.repeat(300)] };
      const out = loopOf(validateReport(f)) as { toolCounts: Record<string, number>; skills: string[] };
      expect(out.toolCounts).toEqual({ ['x'.repeat(LIMITS.short)]: 2 });
      expect(out.skills).toEqual(['s'.repeat(LIMITS.short)]);
    });

    it('rejects a block with no steps rather than reading it as zero', () => {
      const f = loadFixture();
      sess(f).loop = { ...sample(), steps: undefined };
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.loop.steps' });
    });

    it('rejects a malformed block with a path', () => {
      const f = loadFixture();
      sess(f).loop = { ...sample(), toolCounts: { Bash: -1 } };
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.loop.toolCounts.Bash' });
    });
  });
  describe('session.files', () => {
    const sess = (f: unknown) => (f as { session: Record<string, unknown> }).session;
    const filesOf = (r: ReturnType<typeof validateReport>) =>
      r.ok ? (r.report.session as unknown as { files: { files: { path: string }[]; total: number; added: number; removed: number; since: string } | null }).files : 'rejected';
    const entry = (over: Record<string, unknown> = {}) => ({ path: 'src/a.ts', status: 'modified', added: 3, removed: 1, from: null, ...over });
    const block = (over: Record<string, unknown> = {}) => ({ files: [entry()], total: 1, added: 3, removed: 1, since: 'start', ...over });

    it('keeps the files block the fixture carries', () => {
      expect(filesOf(validateReport(loadFixture()))).toMatchObject({ total: 4, added: 85, removed: 119, since: 'start' });
    });

    it('treats a missing block, from an older reporter, as null', () => {
      const f = loadFixture();
      delete sess(f).files;
      expect(filesOf(validateReport(f))).toBeNull();
    });

    it('accepts binary files with null counts, and a rename with its old path', () => {
      const f = loadFixture();
      sess(f).files = block({ files: [entry({ path: 'a.png', added: null, removed: null }), entry({ path: 'b.ts', status: 'renamed', from: 'a.ts' })], total: 2 });
      expect(filesOf(validateReport(f))).toMatchObject({ files: [{ path: 'a.png', added: null }, { path: 'b.ts', from: 'a.ts' }] });
    });

    it('clips paths and strips control characters', () => {
      const f = loadFixture();
      sess(f).files = block({ files: [entry({ path: 'x/' + 'y'.repeat(2000) }), entry({ path: 'a\u0007b\nc' })] });
      const out = filesOf(validateReport(f)) as { files: { path: string }[] };
      expect(out.files[0]!.path.length).toBe(LIMITS.filePath);
      expect(out.files[1]!.path).toBe('a b c');
    });

    it('rounds a fractional count like every other count', () => {
      const f = loadFixture();
      sess(f).files = block({ files: [entry({ removed: 1.4 })] });
      expect(filesOf(validateReport(f))).toMatchObject({ files: [{ removed: 1 }] });
    });

    it('keeps the first 200 files and never lets total fall below what is listed', () => {
      const f = loadFixture();
      const many = Array.from({ length: LIMITS.files + 40 }, (_, i) => entry({ path: `f${i}.ts` }));
      sess(f).files = block({ files: many, total: 3 });
      const out = filesOf(validateReport(f)) as { files: unknown[]; total: number };
      expect(out.files).toHaveLength(LIMITS.files);
      expect(out.total).toBe(LIMITS.files);
    });

    it.each([
      ['a negative count', { files: [entry({ added: -1 })] }, '$.session.files.files[0].added'],
      ['an unknown status', { files: [entry({ status: 'moved' })] }, '$.session.files.files[0].status'],
      ['a missing path', { files: [entry({ path: undefined })] }, '$.session.files.files[0].path'],
      ['a negative total', { total: -2 }, '$.session.files.total'],
      ['an unknown since', { since: 'yesterday' }, '$.session.files.since'],
      ['files that are not an array', { files: 'a.ts' }, '$.session.files.files'],
    ])('rejects %s with a path', (_n, over, at) => {
      const f = loadFixture();
      sess(f).files = block(over as Record<string, unknown>);
      expect(validateReport(f)).toMatchObject({ ok: false, path: at });
    });
  });
  describe('session.attached', () => {
    const sess = (f: unknown) => (f as { session: Record<string, unknown> }).session;
    const attachedOf = (r: ReturnType<typeof validateReport>) => (r.ok ? (r.report.session as unknown as { attached: boolean | null }).attached : 'rejected');

    it('keeps true and false as sent', () => {
      const f = loadFixture();
      sess(f).attached = false;
      expect(attachedOf(validateReport(f))).toBe(false);
      sess(f).attached = true;
      expect(attachedOf(validateReport(f))).toBe(true);
    });

    it('treats a missing field, from an older reporter, as null', () => {
      const f = loadFixture();
      delete sess(f).attached;
      expect(attachedOf(validateReport(f))).toBeNull();
    });

    it('rejects a value that is not a boolean, with a path', () => {
      const f = loadFixture();
      sess(f).attached = 'yes';
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.attached' });
    });
  });
  describe('owner and machine', () => {
    const top = (f: unknown) => f as Record<string, unknown>;
    const ok = (r: ReturnType<typeof validateReport>) => {
      if (!r.ok) throw new Error(`rejected at ${r.path}: ${r.error}`);
      return r.report;
    };

    it('leaves both out for an older or unnamed reporter', () => {
      const r = ok(validateReport(bareFixture()));
      expect(r.userName).toBeUndefined();
      expect(r.machine).toBeUndefined();
    });

    it('keeps a name and a machine, clamped and stripped of control characters', () => {
      const f = top(loadFixture());
      f.userName = `Ed\u0007 E.${'x'.repeat(200)}`;
      f.machine = { name: `  eds-mbp\n${'y'.repeat(100)}`, id: 'a1b2c3d4' };
      const r = ok(validateReport(f));
      expect(r.userName).toHaveLength(LIMITS.name);
      expect(r.userName?.startsWith('Ed  E.')).toBe(true);
      expect(r.machine?.name).toHaveLength(LIMITS.machineName - 2);
      expect(r.machine?.name.startsWith('eds-mbp ')).toBe(true);
      expect(r.machine?.id).toBe('a1b2c3d4');
    });

    it('keeps the OS as free text, clamped, and leaves out a blank or missing one (#347)', () => {
      const f = top(loadFixture());
      f.machine = { name: 'eds-mbp', id: 'a1b2c3d4', os: `  Debian GNU/Linux 12 (bookworm)\n${'z'.repeat(100)}` };
      const os = ok(validateReport(f)).machine?.os ?? '';
      expect(os.startsWith('Debian GNU/Linux 12 (bookworm) ')).toBe(true);
      expect(os.length).toBeLessThanOrEqual(PEER_LIMITS.os);
      for (const blank of ['   ', null, undefined]) {
        f.machine = { name: 'eds-mbp', id: 'a1b2c3d4', os: blank };
        expect(ok(validateReport(f)).machine).toEqual({ name: 'eds-mbp', id: 'a1b2c3d4' });
      }
      f.machine = { name: 'eds-mbp', id: 'a1b2c3d4', os: 26 };
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.machine.os' });
    });

    it('keeps the peers option, and leaves it out for an older reporter (#347)', () => {
      const f = top(loadFixture());
      expect(ok(validateReport(f)).session.peers).toBe(true);
      expect(ok(validateReport(bareFixture())).session.peers).toBeUndefined();
      (f.session as Record<string, unknown>).peers = 'yes';
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.peers' });
    });

    it('keeps the brain option, off, sync or memory, leaves it out for an older reporter, and reads any other string as off (#1395)', () => {
      const f = top(loadFixture());
      expect(ok(validateReport(f)).session.brain).toBe('memory');
      delete (f.session as Record<string, unknown>).brain;
      expect(ok(validateReport(f)).session.brain).toBeUndefined();
      for (const mode of ['off', 'sync', 'memory']) {
        (f.session as Record<string, unknown>).brain = mode;
        expect(ok(validateReport(f)).session.brain).toBe(mode);
      }
      (f.session as Record<string, unknown>).brain = null;
      expect(ok(validateReport(f)).session.brain).toBeUndefined();
      // A value this server does not know is off, as the reporters read it, and never costs the whole report.
      for (const unknown of ['readwrite', 'MEMORY', '', 'on']) {
        (f.session as Record<string, unknown>).brain = unknown;
        expect(ok(validateReport(f)).session.brain).toBe('off');
      }
      for (const bad of [true, 1, {}]) {
        (f.session as Record<string, unknown>).brain = bad;
        expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.brain' });
      }
    });

    it('treats a null machine as none', () => {
      const f = top(loadFixture());
      f.machine = null;
      expect(ok(validateReport(f)).machine).toBeUndefined();
    });

    it.each([
      ['a string', 'eds-mbp', '$.machine'],
      ['a missing name', { id: 'abcd' }, '$.machine.name'],
      ['a blank name', { name: '   ', id: 'abcd' }, '$.machine.name'],
      ['a missing id', { name: 'eds-mbp' }, '$.machine.id'],
      ['an id with markup', { name: 'eds-mbp', id: '<b>x</b>' }, '$.machine.id'],
      ['an id over 32 characters', { name: 'eds-mbp', id: 'a'.repeat(33) }, '$.machine.id'],
      ['a non-string name', { name: 7, id: 'abcd' }, '$.machine.name'],
    ])('rejects %s, with a path', (_label, machine, at) => {
      const f = top(loadFixture());
      f.machine = machine;
      expect(validateReport(f)).toMatchObject({ ok: false, path: at });
    });

    it('rejects a userName that is not a string', () => {
      const f = top(loadFixture());
      f.userName = 42;
      expect(validateReport(f)).toMatchObject({ ok: false, path: '$.userName' });
    });
  });

  describe('background wait (#119)', () => {
    const bg = { tasks: [{ type: 'shell', description: 'nightly build', status: 'running' }], wakeAt: null };
    const withBg = (background: unknown) => {
      const f = loadFixture();
      return { ...(f as object), session: { ...(f as { session: object }).session, background } };
    };
    it('accepts a report that says what the session waits on', () => {
      const r = validateReport(withBg(bg));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.report.session.background).toEqual(bg);
    });
    it('treats a report without the field, or with null, as no background work', () => {
      expect(validateReport(loadFixture()).ok).toBe(true);
      const r = validateReport(withBg(null));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.report.session.background ?? null).toBeNull();
    });
    it('rejects an unknown task type', () => {
      expect(validateReport(withBg({ ...bg, tasks: [{ ...bg.tasks[0], type: 'cron' }] }))).toMatchObject({ ok: false, path: '$.session.background.tasks[0].type' });
    });
    it('rejects more tasks than the limit', () => {
      const tasks = Array.from({ length: LIMITS.backgroundTasks + 1 }, () => bg.tasks[0]);
      expect(validateReport(withBg({ ...bg, tasks }))).toMatchObject({ ok: false, path: '$.session.background.tasks' });
    });
    it('clamps a long description instead of rejecting it', () => {
      const r = validateReport(withBg({ ...bg, tasks: [{ ...bg.tasks[0], description: 'x'.repeat(500) }] }));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.report.session.background!.tasks[0]!.description.length).toBeLessThanOrEqual(LIMITS.backgroundDescription);
    });
    it('rejects a wake-up time that is not a number', () => {
      expect(validateReport(withBg({ ...bg, wakeAt: 'soon' }))).toMatchObject({ ok: false, path: '$.session.background.wakeAt' });
    });
  });

  describe('activity feed (#118)', () => {
    const entry = { at: 1_800_000_000_000, kind: 'tool', text: 'Read docs/spec/README.md' };
    const withActivity = (session: Record<string, unknown>, agent: Record<string, unknown> = {}) => {
      const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
      Object.assign(f.session, session);
      Object.assign(f.agents[0]!, agent);
      return f;
    };
    it('accepts the option flag and entries on the session and on an agent', () => {
      const r = validateReport(withActivity({ activityFeed: true, activity: [entry] }, { activity: [{ ...entry, kind: 'text', text: 'Next, the tests.' }] }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.session.activityFeed).toBe(true);
      expect(r.report.session.activity).toEqual([entry]);
      expect(r.report.agents[0]!.activity).toEqual([{ ...entry, kind: 'text', text: 'Next, the tests.' }]);
    });
    it('leaves both out for a reporter that sends neither', () => {
      const f = bareFixture() as { session: Record<string, unknown> };
      delete f.session.activityFeed;
      const r = validateReport(f);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect('activityFeed' in r.report.session).toBe(false);
      expect('activity' in r.report.session).toBe(false);
      expect('activity' in r.report.agents[0]!).toBe(false);
    });
    it('accepts the reserved reasoning kind and rejects an unknown one', () => {
      expect(validateReport(withActivity({ activity: [{ ...entry, kind: 'reasoning' }] })).ok).toBe(true);
      expect(validateReport(withActivity({ activity: [{ ...entry, kind: 'thinking' }] }))).toMatchObject({ ok: false, path: '$.session.activity[0].kind' });
    });
    it('rejects more entries than a loop keeps', () => {
      const many = Array.from({ length: LIMITS.activityEntries + 1 }, () => entry);
      expect(validateReport(withActivity({}, { activity: many }))).toMatchObject({ ok: false, path: '$.agents[0].activity' });
    });
    it('cuts a long entry and strips control characters instead of rejecting it', () => {
      const r = validateReport(withActivity({ activity: [{ ...entry, text: `a\u0007b${'x'.repeat(900)}` }] }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const t = r.report.session.activity![0]!.text;
      expect(t).toHaveLength(LIMITS.activityText);
      expect(t.startsWith('a b')).toBe(true);
    });
    it('rejects a flag that is not a boolean', () => {
      expect(validateReport(withActivity({ activityFeed: 'yes' }))).toMatchObject({ ok: false, path: '$.session.activityFeed' });
    });
    it('drops the entries past the per-report budget rather than the report', () => {
      const full = Array.from({ length: LIMITS.activityEntries }, (_, i) => ({ ...entry, at: entry.at + i, text: 'y'.repeat(LIMITS.activityText) }));
      const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
      f.session.activity = full;
      const base = f.agents[0]!;
      f.agents = Array.from({ length: 20 }, (_, i) => ({ ...base, id: `x${i}`, activity: full }));
      const r = validateReport(f);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const chars = [r.report.session.activity ?? [], ...r.report.agents.map((a) => a.activity ?? [])].flat().reduce((n, e) => n + e.text.length, 0);
      expect(chars).toBeLessThanOrEqual(LIMITS.activityChars);
      expect(r.report.session.activity).toHaveLength(LIMITS.activityEntries);
      expect(r.report.agents.at(-1)!.activity).toBeUndefined();
    });
  });

  describe('a Bash command and its output (#431)', () => {
    const base = { at: 1_800_000_000_000, kind: 'tool', text: 'Bash npm test' };
    const full = { ...base, id: 'toolu_01bash', command: 'npm test -- --run\nnpm run build', output: 'ok\nall passed', done: true, exitCode: 0 };
    const withEntries = (session: Record<string, unknown>, entries: unknown[], agentEntries?: unknown[]) => {
      const f = loadFixture() as { session: Record<string, unknown>; agents: Record<string, unknown>[] };
      Object.assign(f.session, { activityFeed: true }, session, { activity: entries });
      if (agentEntries) f.agents[0]!.activity = agentEntries;
      return f;
    };
    const first = (r: ReturnType<typeof validateReport>) => {
      expect(r.ok).toBe(true);
      if (!r.ok) throw new Error('invalid');
      return r.report.session.activity![0]!;
    };

    it('keeps the command, the output and the exit status of an entry with the output option on', () => {
      expect(first(validateReport(withEntries({ activityOutput: true }, [full])))).toEqual(full);
    });
    it('reads the new session option, and leaves it out when absent', () => {
      const on = validateReport(withEntries({ activityOutput: true }, [base]));
      expect(on.ok && on.report.session.activityOutput).toBe(true);
      const f = withEntries({}, [base]);
      delete (f.session as Record<string, unknown>).activityOutput;
      const off = validateReport(f);
      expect(off.ok && 'activityOutput' in off.report.session).toBe(false);
      expect(validateReport(withEntries({ activityOutput: 'yes' }, [base]))).toMatchObject({ ok: false, path: '$.session.activityOutput' });
    });
    it('an entry from an older mod validates and looks as it did', () => {
      expect(first(validateReport(withEntries({ activityOutput: true }, [base])))).toEqual(base);
    });
    it('drops the output unless the output option is on, and keeps the command and how the call ended (#598)', () => {
      const kept = { ...base, id: 'toolu_01bash', command: full.command, done: true, exitCode: 0 };
      expect(first(validateReport(withEntries({ activityOutput: false }, [full])))).toEqual(kept);
      const f = withEntries({}, [full]);
      delete (f.session as Record<string, unknown>).activityOutput;
      expect(first(validateReport(f))).toEqual(kept);
      expect(first(validateReport(withEntries({ activityOutput: false }, [{ ...base, output: 'boom', outputCut: true, done: true, failed: true, exitCode: 2 }])))).toEqual({ ...base, done: true, failed: true, exitCode: 2 });
    });
    it('keeps done, failed and exitCode on a call that finished with no output, and drops them from an entry that is not a tool call (#598)', () => {
      expect(first(validateReport(withEntries({ activityOutput: true }, [{ ...base, done: true, failed: true, exitCode: 1 }])))).toEqual({ ...base, done: true, failed: true, exitCode: 1 });
      expect(first(validateReport(withEntries({}, [{ ...base, kind: 'text', done: true, failed: true, exitCode: 1 }])))).toEqual({ ...base, kind: 'text' });
    });
    it('drops the command and output of an entry that is not a tool call', () => {
      expect(first(validateReport(withEntries({ activityOutput: true }, [{ ...full, kind: 'text' }])))).toEqual({ ...base, kind: 'text', id: 'toolu_01bash' });
    });
    it('keeps a failed exit status, with or without a code', () => {
      expect(first(validateReport(withEntries({ activityOutput: true }, [{ ...base, output: 'boom', done: true, failed: true, exitCode: 2 }])))).toMatchObject({ failed: true, exitCode: 2 });
      expect(first(validateReport(withEntries({ activityOutput: true }, [{ ...base, output: '', done: true, failed: true }])))).toEqual({ ...base, output: '', done: true, failed: true });
    });
    it('keeps line breaks, strips other control characters and cuts each at its limit, keeping the cut flags', () => {
      const long = `a\u0007b\n${'x'.repeat(LIMITS.activityDetail + 500)}`;
      const e = first(validateReport(withEntries({ activityOutput: true }, [{ ...base, command: long, commandCut: true, output: long, outputCut: true }])));
      expect(e.command).toHaveLength(LIMITS.activityDetail);
      expect(e.command!.startsWith('a b\n')).toBe(true);
      expect(e.output).toHaveLength(LIMITS.activityDetail);
      expect(e.commandCut).toBe(true);
      expect(e.outputCut).toBe(true);
    });
    it('allows a 20,000-character text with its cut marker', () => {
      expect(LIMITS.activityDetail).toBe(20_100);
    });
    it('rejects a wrong type, with the path', () => {
      const bad = (k: string, v: unknown) => validateReport(withEntries({ activityOutput: true }, [{ ...base, [k]: v }]));
      expect(bad('command', 5)).toMatchObject({ ok: false, path: '$.session.activity[0].command' });
      expect(bad('output', {})).toMatchObject({ ok: false, path: '$.session.activity[0].output' });
      expect(bad('exitCode', 'zero')).toMatchObject({ ok: false, path: '$.session.activity[0].exitCode' });
      expect(bad('exitCode', -1)).toMatchObject({ ok: false, path: '$.session.activity[0].exitCode' });
      expect(bad('done', 'yes')).toMatchObject({ ok: false, path: '$.session.activity[0].done' });
      expect(bad('failed', 1)).toMatchObject({ ok: false, path: '$.session.activity[0].failed' });
      expect(bad('outputCut', 'x')).toMatchObject({ ok: false, path: '$.session.activity[0].outputCut' });
      expect(bad('commandCut', 'x')).toMatchObject({ ok: false, path: '$.session.activity[0].commandCut' });
      expect(bad('id', 7)).toMatchObject({ ok: false, path: '$.session.activity[0].id' });
    });
    it('does not let a command or output count toward the 60,000-character summary budget', () => {
      const big = Array.from({ length: LIMITS.activityEntries }, (_, i) => ({ ...base, at: base.at + i, text: 'y'.repeat(LIMITS.activityText), command: 'c'.repeat(5000) }));
      const r = validateReport(withEntries({ activityOutput: true }, big));
      expect(r.ok && r.report.session.activity).toHaveLength(LIMITS.activityEntries);
      expect(r.ok && r.report.session.activity!.every((e) => e.command)).toBe(true);
    });
    describe('the budget of commands and output', () => {
      const entries = (n: number, size: number, at0 = base.at) => Array.from({ length: n }, (_, i) => ({ ...base, at: at0 + i, id: `t${i}`, command: 'c'.repeat(size), output: 'o'.repeat(size), done: true }));
      const total = (list: { command?: string; output?: string }[]) => list.reduce((n, e) => n + (e.command?.length ?? 0) + (e.output?.length ?? 0), 0);
      it('is 200,000 characters for the whole report', () => {
        expect(LIMITS.activityDetailChars).toBe(200_000);
      });
      it('takes the newest entries first and drops the output, then the command, of the ones that do not fit', () => {
        // 20 entries of 20,000 + 20,000 characters is 800,000: five whole entries fit, the sixth keeps nothing.
        const r = validateReport(withEntries({ activityOutput: true }, entries(20, 20_000)));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const list = r.report.session.activity!;
        expect(list).toHaveLength(20);
        expect(total(list)).toBeLessThanOrEqual(LIMITS.activityDetailChars);
        expect(list.at(-1)!.output).toHaveLength(20_000);
        expect(list.at(-5)!.output).toHaveLength(20_000);
        expect(list.at(-6)).toEqual({ ...base, at: base.at + 14, id: 't14', done: true });
        expect(list[0]).toEqual({ ...base, id: 't0', done: true });
      });
      it('keeps the command and drops only the output when the command alone fits', () => {
        const list = [{ ...entries(1, 20_000)[0]!, at: base.at - 1, id: 'old', output: 'o'.repeat(20_100) }, ...entries(4, 20_000)];
        const r = validateReport(withEntries({ activityOutput: true }, list));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const got = r.report.session.activity!;
        expect(got[0]).toEqual({ ...base, at: base.at - 1, id: 'old', command: 'c'.repeat(20_000), done: true });
        expect(total(got)).toBe(180_000);
      });
      it('is shared across the orchestrator and the agents, the orchestrator first', () => {
        const r = validateReport(withEntries({ activityOutput: true }, entries(5, 20_000), entries(5, 20_000, base.at + 100)));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(total(r.report.session.activity!)).toBe(200_000);
        expect(total(r.report.agents[0]!.activity!)).toBe(0);
        expect(r.report.agents[0]!.activity).toHaveLength(5);
      });
      it('leaves the summary budget alone', () => {
        const f = withEntries({ activityOutput: true }, entries(5, 20_000));
        const r = validateReport(f);
        expect(r.ok && r.report.session.activity!.every((e) => e.text === base.text)).toBe(true);
      });
    });
  });

  describe('responding (#206)', () => {
    const withSession = (over: Record<string, unknown>) => {
      const f = loadFixture() as { session: Record<string, unknown> };
      Object.assign(f.session, over);
      return f;
    };
    const question = {
      id: 'toolu_q1',
      kind: 'question',
      agentId: null,
      openedAt: 1_800_000_000_000,
      questions: [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Blue', description: 'The sky', preview: null }, { label: 'Red', description: 'A brick' }] }],
    };

    it('leaves respond, asks and clearedFrom out for a reporter older than 0.14.0', () => {
      const r = validateReport(bareFixture());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.session.respond).toBeUndefined();
      expect(r.report.session.asks).toBeUndefined();
      expect(r.report.session.clearedFrom).toBeUndefined();
    });

    it('keeps the level, accepts, limits, asks and clearedFrom as sent', () => {
      const r = validateReport(withSession({ respond: { level: 'everything', accepts: ['question', 'message', 'plan-feedback'], limits: ['no-permission-hooks'] }, asks: [question], clearedFrom: 'old-id' }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.session.respond).toEqual({ level: 'everything', accepts: ['question', 'message', 'plan-feedback'], limits: ['no-permission-hooks'] });
      expect(r.report.session.asks).toEqual([{ ...question, questions: [{ ...question.questions[0], options: [{ label: 'Blue', description: 'The sky', preview: null }, { label: 'Red', description: 'A brick', preview: null }] }] }]);
      expect(r.report.session.clearedFrom).toBe('old-id');
    });

    it('never lets a reporter claim a kind its level does not allow', () => {
      const r = validateReport(withSession({ respond: { level: 'questions', accepts: ['question', 'permission', 'command'], limits: [] } }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report.session.respond?.accepts).toEqual(['question']);
    });

    it('rejects an unknown level, kind or limit with a path', () => {
      for (const [respond, path] of [
        [{ level: 'all', accepts: [], limits: [] }, '$.session.respond.level'],
        [{ level: 'off', accepts: ['everything'], limits: [] }, '$.session.respond.accepts[0]'],
        [{ level: 'off', accepts: [], limits: ['managed'] }, '$.session.respond.limits[0]'],
      ] as const) {
        const r = validateReport(withSession({ respond }));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.path).toBe(path);
      }
    });

    it('rejects more than 8 open asks, and a question ask with more than 4 questions or options', () => {
      expect(validateReport(withSession({ asks: Array.from({ length: RESPOND_LIMITS.asks + 1 }, (_, i) => ({ ...question, id: `t${i}` })) })).ok).toBe(false);
      const five = { ...question, questions: Array.from({ length: 5 }, () => question.questions[0]) };
      expect(validateAsk(five)).toMatchObject({ ok: false, path: '$.questions' });
      const opts = { ...question, questions: [{ ...question.questions[0], options: Array.from({ length: 5 }, () => ({ label: 'x', description: '' })) }] };
      expect(validateAsk(opts)).toMatchObject({ ok: false, path: '$.questions[0].options' });
    });

    it('validates a plan ask and a tool ask, and refuses a tool input past its limit', () => {
      expect(validateAsk({ id: 'p1', kind: 'plan', agentId: null, openedAt: 1, plan: { text: '# Plan\n\n1. Do it', filePath: '/Users/dev/.claude/plans/x.md' } })).toEqual({
        ok: true,
        ask: { id: 'p1', kind: 'plan', agentId: null, openedAt: 1, plan: { text: '# Plan\n\n1. Do it', filePath: '/Users/dev/.claude/plans/x.md' } },
      });
      const tool = { id: 't1', kind: 'permission', agentId: 'agent-7', openedAt: 1, tool: { name: 'Bash', input: { command: 'git push' }, cut: false } };
      expect(validateAsk(tool)).toEqual({ ok: true, ask: tool });
      expect(validateAsk({ ...tool, tool: { ...tool.tool, input: { command: 'x'.repeat(RESPOND_LIMITS.toolInput + 100) } } })).toMatchObject({ ok: false, path: '$.tool.input' });
      expect(validateAsk({ ...tool, kind: 'other' })).toMatchObject({ ok: false, path: '$.kind' });
      expect(validateAsk({ ...tool, id: '' })).toMatchObject({ ok: false, path: '$.id' });
    });

    it('works out what each level accepts, less its limits', () => {
      expect(acceptsFor('off', [], true)).toEqual([]);
      expect(acceptsFor('questions', [], true)).toEqual(['question', 'message']);
      expect(acceptsFor('questions-and-plans', [], true)).toEqual(['question', 'message', 'plan-approve', 'plan-feedback']);
      expect(acceptsFor('everything', ['no-permission-hooks'], true)).toEqual(['question', 'message', 'plan-feedback', 'command']);
      expect(acceptsFor('everything', ['not-interactive'], true)).toEqual([]);
      expect(acceptsFor('everything', [], false)).toEqual([]);
    });
  });
});

describe('a number a column cannot store and read back (#1007)', () => {
  /** Every path to a number in the fixture, as an array of keys. */
  function numberPaths(v: unknown, trail: (string | number)[] = []): (string | number)[][] {
    if (typeof v === 'number') return [trail];
    if (Array.isArray(v)) return v.flatMap((x, i) => numberPaths(x, [...trail, i]));
    if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => numberPaths(x, [...trail, k]));
    return [];
  }
  function setAt(root: Record<string, unknown>, trail: (string | number)[], value: number): void {
    let at: any = root;
    for (const k of trail.slice(0, -1)) at = at[k];
    at[trail[trail.length - 1]!] = value;
  }
  // `v` picks the format and the reporter's version is checked beside the validator, not stored as a number.
  const paths = numberPaths(loadFixture()).filter((p) => p[0] !== 'v');

  it('finds the numeric fields of the fixture, so the cases below are not an empty list', () => {
    expect(paths.length).toBeGreaterThan(40);
  });

  it.each(paths.map((p) => [p.join('.'), p] as const))('rejects 1e16 in %s', (_name, trail) => {
    const f = loadFixture();
    setAt(f, [...trail], 1e16);
    expect(validateReport(f)).toMatchObject({ ok: false });
  });

  it.each(paths.map((p) => [p.join('.'), p] as const))('rejects -1e16 in %s', (_name, trail) => {
    const f = loadFixture();
    setAt(f, [...trail], -1e16);
    expect(validateReport(f)).toMatchObject({ ok: false });
  });

  it('names the field, for the token count that broke a session in the review', () => {
    const f = bareFixture() as any;
    f.session.tokens.input = 1e16;
    expect(validateReport(f)).toMatchObject({ ok: false, path: '$.session.tokens.input' });
  });

  it('still takes a large count that a column holds and reads back', () => {
    const f = bareFixture() as any;
    f.session.tokens.input = 1e12;
    expect(validateReport(f)).toMatchObject({ ok: true });
  });
});

describe('a fractional time or token count (#1007)', () => {
  function numberPaths(v: unknown, trail: (string | number)[] = []): (string | number)[][] {
    if (typeof v === 'number') return [trail];
    if (Array.isArray(v)) return v.flatMap((x, i) => numberPaths(x, [...trail, i]));
    if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => numberPaths(x, [...trail, k]));
    return [];
  }
  function setAt(root: Record<string, unknown>, trail: (string | number)[], value: number): void {
    let at: any = root;
    for (const k of trail.slice(0, -1)) at = at[k];
    at[trail[trail.length - 1]!] = value;
  }
  // SPEC 6.2: times are epoch milliseconds and token counts are integers.
  const WHOLE = new Set(['startedAt', 'endedAt', 'at', 't', 'openedAt', 'sentAt', 'wakeAt', 'window', 'tokens', 'input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'tokensBefore', 'tokensAfter']);
  // `tokens` is also an object holding the four counts; only a number there is a count of its own.
  const paths = numberPaths(loadFixture()).filter((p) => WHOLE.has(String(p[p.length - 1])));

  it('finds the time and token fields of the fixture, so the cases below are not an empty list', () => {
    expect(paths.length).toBeGreaterThan(15);
  });

  it.each(paths.map((p) => [p.join('.'), p] as const))('rejects 1000.5 in %s, naming the field', (_name, trail) => {
    const f = loadFixture();
    setAt(f, [...trail], 1000.5);
    const r = validateReport(f);
    expect(r).toMatchObject({ ok: false });
    expect((r as { path: string }).path).toBe('$.' + trail.join('.').replace(/\.(\d+)/g, '[$1]'));
  });

  it.each([
    ['session.startedAt', (f: any) => { f.session.startedAt = 1000.5; }, '$.session.startedAt'],
    ['session.tokens.input', (f: any) => { f.session.tokens.input = 10.5; }, '$.session.tokens.input'],
    ['session.context.tokens', (f: any) => { f.session.context.tokens = 10.5; }, '$.session.context.tokens'],
    ['session.context.window', (f: any) => { f.session.context.window = 200000.5; }, '$.session.context.window'],
    ['sentAt', (f: any) => { f.sentAt = 1000.5; }, '$.sentAt'],
  ])('rejects a fractional %s on a bare report', (_n, edit, path) => {
    const f = bareFixture() as any;
    edit(f);
    expect(validateReport(f)).toMatchObject({ ok: false, path });
  });

  it('still takes a fractional percentage and cost, which are not counts', () => {
    const f = bareFixture() as any;
    f.session.context.percent = 12.5;
    f.session.costUsdEst = 0.0123;
    expect(validateReport(f)).toMatchObject({ ok: true });
  });
});

describe('session.brainState is read beside the report (#1693)', () => {
  const withState = (brainState: unknown) => {
    const base = loadFixture() as { session: Record<string, unknown> };
    return validateReport({ ...base, session: { ...base.session, brainState } });
  };
  const good = { line: 'x'.repeat(300), copy: { at: 5, memories: 2 }, waiting: 1, outbox: [{ name: `a\u0007${'n'.repeat(300)}`, kind: 'request', at: 3, project: `p${'q'.repeat(300)}`, text: 'never' }], path: '/never' };

  it('keeps the known fields, clips the line and the names, and is never part of the report', () => {
    const r = withState(good);
    if (!r.ok) throw new Error(r.error);
    expect(r.report.session).not.toHaveProperty('brainState');
    expect(r.brainState).toEqual({ line: expect.any(String), copy: { at: 5, memories: 2 }, waiting: 1, outbox: [{ name: expect.any(String), kind: 'request', at: 3, project: expect.any(String) }] });
    expect(r.brainState!.outbox[0]!.project!.length).toBeLessThanOrEqual(200);
    expect(r.brainState!.line!.length).toBeLessThanOrEqual(200);
    expect(r.brainState!.outbox[0]!.name.length).toBeLessThanOrEqual(200);
    expect(r.brainState!.outbox[0]!.name).not.toContain('\u0007');
  });

  it('may have no line and no copy, and may be absent', () => {
    for (const copy of [null, undefined]) expect(withState({ copy, waiting: 0, outbox: [] })).toMatchObject({ ok: true, brainState: { copy: null, waiting: 0, outbox: [] } });
    for (const none of [null, undefined]) {
      const r = withState(none);
      expect(r.ok && 'brainState' in r).toBe(false);
    }
  });

  it('refuses a malformed value, naming the path', () => {
    const entry = { name: 'a', kind: 'save', at: 1 };
    const bad: [unknown, string][] = [
      ['x', '$.session.brainState'],
      [{ ...good, line: 1 }, '$.session.brainState.line'],
      [{ ...good, copy: 'x' }, '$.session.brainState.copy'],
      [{ ...good, copy: { at: -1, memories: 0 } }, '$.session.brainState.copy.at'],
      [{ ...good, copy: { at: 1 } }, '$.session.brainState.copy.memories'],
      [{ ...good, waiting: 1.5 }, '$.session.brainState.waiting'],
      [{ ...good, outbox: undefined }, '$.session.brainState.outbox'],
      [{ ...good, outbox: Array(101).fill(entry) }, '$.session.brainState.outbox'],
      [{ ...good, outbox: [{ ...entry, kind: 'vote' }] }, '$.session.brainState.outbox[0].kind'],
    ];
    for (const [v, path] of bad) expect(withState(v)).toMatchObject({ ok: false, path });
  });
});
