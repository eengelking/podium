// A call of a brain tool (`podium_brain_*`, under Claude Code's `mcp__podium-reporter__` prefix or OpenCode's bare name) never reaches the Activity feed, the stored Activity history or a recording (#1401, SPEC 13.7):
// the reporter leaves it out, and the server drops it again from whatever a reporter sends, so an older or faulty reporter cannot put one there.
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { MAIN_LOOP, validateRecordingBatch, validateReport, type ActivityEntry, type Report } from './protocol.js';
import { fixtureReport } from './testing.js';

const T0 = 1_791_648_000_000; // the fixture's sentAt, so the clock skew is zero
const open: SqliteStorage[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

const tool = (at: number, text: string): ActivityEntry => ({ at, kind: 'tool', text });
const BRAIN_CALLS = [tool(T0 + 1, 'mcp__podium-reporter__podium_brain_get 4182'), tool(T0 + 3, 'podium_brain_save {"name":"SECRET-NAME"}')];
const mixed = (): ActivityEntry[] => [BRAIN_CALLS[0]!, tool(T0 + 2, 'Read server/a.ts'), BRAIN_CALLS[1]!, tool(T0 + 4, 'mcp__podium-reporter__podium_peers'), { at: T0 + 5, kind: 'text', text: 'I saved podium_brain_get' }];
const KEPT = ['Read server/a.ts', 'mcp__podium-reporter__podium_peers', 'I saved podium_brain_get'];

/** The report as the server reads it off the wire, with `main` as the orchestrator's feed and `agent` as the first agent's. */
function wire(main: ActivityEntry[], agent: ActivityEntry[] = []): Report {
  const r = fixtureReport();
  r.session.activityFeed = true;
  r.session.activity = main;
  r.agents[0]!.activity = agent;
  r.sentAt = T0;
  const v = validateReport(JSON.parse(JSON.stringify(r)));
  if (!v.ok) throw new Error(`${v.path}: ${v.error}`);
  return v.report;
}

async function make() {
  const storage = openSqliteStorage(':memory:');
  open.push(storage);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => T0, undefined, { authOn: true });
  await fleet.init();
  await fleet.activityHistorySettings.set({ policy: 'all' });
  return fleet;
}

describe('the Activity feed', () => {
  it('drops a brain tool call from a report, in the orchestrator and in an agent, and keeps every other entry', () => {
    const r = wire(mixed(), mixed());
    expect(r.session.activity!.map((e) => e.text)).toEqual(KEPT);
    expect(r.agents[0]!.activity!.map((e) => e.text)).toEqual(KEPT);
  });

  it('never shows one in the live window of a watched loop', async () => {
    const fleet = await make();
    const r = wire(mixed());
    fleet.activity.watch(r.session.id, MAIN_LOOP, 5);
    await fleet.ingest(r);
    expect(fleet.activity.watch(r.session.id, MAIN_LOOP, 5).entries.map((e) => e.text)).toEqual(KEPT);
  });
});

describe('a code-run wrapper that calls a brain tool', () => {
  const WRAPPED = 'execute return await tools.podium_brain_search({ query: "SECRETQUERYTOKEN" })';

  it('is dropped from a report, and an execute call that names none stays', () => {
    const r = wire([tool(T0 + 1, WRAPPED), tool(T0 + 2, 'execute return 1 + 1')]);
    expect(r.session.activity!.map((e) => e.text)).toEqual(['execute return 1 + 1']);
  });

  it('is dropped from a recording with its result row', () => {
    const e = (seq: number, kind: 'tool' | 'result', text: string, name: string, callSeq?: number) => ({ loop: MAIN_LOOP, seq, at: T0 + seq, kind, text, name, ...(callSeq ? { callSeq } : {}) });
    const v = validateRecordingBatch({ v: 1, sentAt: T0, entries: [
      e(1, 'tool', 'return await tools.podium_brain_search({ query: "SECRETQUERYTOKEN" })', 'execute'),
      e(2, 'result', 'SECRETQUERYTOKEN memory', 'execute', 1),
      e(3, 'tool', 'return 1 + 1', 'execute'),
      e(4, 'result', '2', 'execute', 3),
    ] });
    if (!v.ok) throw new Error(v.error);
    expect(v.batch.entries.map((x) => x.seq)).toEqual([3, 4]);
    expect(JSON.stringify(v.batch.entries)).not.toContain('SECRETQUERYTOKEN');
  });
});

describe('the stored Activity history', () => {
  it('never holds a brain tool call, nor a word of it', async () => {
    const fleet = await make();
    const r = wire(mixed(), mixed());
    await fleet.ingest(r);
    const main = (await fleet.activityHistory.page(r.session.id, MAIN_LOOP, null, 20)).entries;
    const agent = (await fleet.activityHistory.page(r.session.id, r.agents[0]!.id, null, 20)).entries;
    expect(main.map((e) => e.text)).toEqual(KEPT);
    expect(agent.map((e) => e.text)).toEqual(KEPT);
    expect(JSON.stringify([main, agent])).not.toContain('SECRET-NAME');
  });
});

describe('a recording', () => {
  const entry = (seq: number, kind: 'tool' | 'result', text: string, name?: string, callSeq?: number) => ({ loop: MAIN_LOOP, seq, at: T0 + seq, kind, text, ...(name ? { name } : {}), ...(callSeq ? { callSeq } : {}) });
  const batchOf = (entries: unknown[]) => {
    const v = validateRecordingBatch({ v: 1, sentAt: T0, entries });
    if (!v.ok) throw new Error(v.error);
    return v.batch.entries;
  };

  it('drops a brain tool call and its result, whatever name the result carries, and keeps the rest with their own numbers', () => {
    const kept = batchOf([
      entry(1, 'tool', 'podium_brain_get 4182', 'mcp__podium-reporter__podium_brain_get'),
      entry(2, 'result', 'BODY-TEXT-OF-A-MEMORY', undefined, 1),
      entry(3, 'tool', 'Read a.ts', 'Read'),
      entry(4, 'result', 'file text', 'Read', 3),
      entry(5, 'tool', 'podium_brain_search', 'podium_brain_search'),
      entry(6, 'result', 'summaries', 'podium_brain_search', 5),
    ]);
    expect(kept.map((e) => [e.seq, e.kind])).toEqual([[3, 'tool'], [4, 'result']]);
    expect(JSON.stringify(kept)).not.toContain('BODY-TEXT');
  });
});
