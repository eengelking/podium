// A contract any Storage adapter must meet (#313, #1008): the same calls through the async interface give the same answers on every
// registered adapter, none of them the reference for another (`contractSame.ts`). Run it once over the list of adapters.
//
// It also states what the app relies on from any database, with expected values written out and not compared with another
// adapter: the JavaScript type of every field of the main rows, how names are compared, and the order lists come back in.
// An adapter whose database hands back bigints, 0/1 for flags, undefined for NULL, or sorts text with another collation,
// fails here and not in a screen.
import { describe, it, expect } from 'vitest';
import type { MessageRow } from '../fleet/peerTypes.js';
import { ACTIVITY_HISTORY_DEFAULTS } from '../fleet/activityHistoryTypes.js';
import { MAIN_LOOP, RECORDING_DEFAULTS, type ActivityEntry, type RecordingAdminRow, type RecordingBatch, type Report } from '../fleet/protocol.js';
import { fixtureReport } from '../fleet/testing.js';
import { PeopleError, REPORTING_MS, nameKey } from './rows.js';
import { sortedText } from './contractSame.js';
import { settingsCases } from './contractSettings.js';
import { reportCases } from './contractReports.js';
import { txCases } from './contractTx.js';
import { activityCases } from './contractActivity.js';
import { peerCases } from './contractPeers.js';
import { chatCases } from './contractChat.js';
import { conversationCases } from './contractConversations.js';
import { chatPinCases } from './contractChatPins.js';
import { pinMemoryCases } from './contractPinMemories.js';
import { chatSearchCases } from '../brain/chatSearchContract.js';
import { fleetCases, peopleCases, reporterCases } from './contractFleet.js';
import type { StoredSessionRow } from '../fleet/activityHistoryTypes.js';
import type { AgentRow, BlowoutRow, EventRow, GroupListRow, MembershipChangeRow, PersonGroupRow, PersonListRow, PersonMembership, PersonRow, ReporterRow, ReporterSeen, SampleRow, SessionRow } from './rows.js';
import { groupCases } from './contractGroups.js';
import { groupChannelCases } from './contractGroupChannels.js';
import { groupNoticeCases } from './contractGroupNotices.js';
import { channelDeleteCases } from './contractChannelDelete.js';
import { brainAccessCases } from './contractBrainAccess.js';
import { brainReviewCases } from './contractBrainReview.js';
import { brainOffersCases } from './contractBrainOffers.js';
import { accessAlertCases } from './contractAccessAlerts.js';
import { accessNoticeCases } from './contractAccessNotices.js';
import { credentialHistoryCases } from './contractCredentialHistory.js';
import { brainCases } from './contractBrain.js';
import { brainProjectCases } from './contractBrainProject.js';
import { maintainerAskCases } from './contractMaintainerAsks.js';
import { projectNoticeCases } from './contractProjectNotices.js';
import { brainLogCases } from './contractBrainLog.js';
import { brainSyncCases } from './contractBrainSync.js';
import { brainWeightCases } from './contractBrainWeight.js';
import { brainSearchStoreCases } from './contractBrainSearch.js';
import { brainSearchCases } from '../brain/searchContract.js';
import { brainSyncModelCases } from '../brain/syncModel.js';
import { projectCases } from './contractProjects.js';
import { credentialCases } from './contractCredentials.js';
import { reachCases } from './contractReach.js';
import type { ContractAdapter } from './contractAdapter.js';
import type { Storage } from './types.js';

export function session(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 's1', name: 'one', status: 'running', wait_reason: null, wait_note: null, end_reason: null, resume_id: null,
    started_at: 1000, last_seen_at: 2000, ended_at: null, dropped_at: null, cwd: '/w', project_root: null, repo_name: null,
    git_json: null, model: 'm', effort: null, context_tokens: null, context_window: null, context_percent: null,
    cost_usd: 1.5, tok_in: 1, tok_out: 2, tok_cr: 3, tok_cw: 4, rate_limits_json: null, blowouts: 0, plan_json: null,
    reporter_version: null, engine_version: null, loop_json: null, files_json: null, background_json: null,
    usage_json: null, attached: null, detached_at: null, owner: 'ed', owner_id: null, machine_json: null, cleared_from: null,
    harness: 'claude-code', cost_source: null, capabilities_json: null, model_label: null, model_provider: null,
    ...over,
  };
}


/** What a field holds in JavaScript. A `?` kind is also allowed to be `null`; no kind is ever `undefined`. */
type Kind = 'int' | 'real' | 'text' | 'bool' | 'int?' | 'real?' | 'text?' | 'bool?' | 'texts';
type Shape<T> = { [K in keyof T]-?: Kind };

/** Fails when a field of `row` is missing, undefined, a bigint, a 0/1 for a flag, a string for a number or the like; names the field. */
const byText = (a: string, b: string): number => a.localeCompare(b);

function expectShape<T extends object>(what: string, row: T, shape: Shape<T>): void {
  expect(Object.keys(row).sort(byText), `${what}: the fields`).toEqual(Object.keys(shape).sort(byText));
  for (const [field, kind] of Object.entries(shape) as [string, Kind][]) {
    const v = (row as Record<string, unknown>)[field];
    const at = `${what}.${field}`;
    if (kind.endsWith('?') && v === null) continue;
    expect(v, `${at} is not undefined`).not.toBeUndefined();
    switch (kind.replace('?', '')) {
      case 'int': expect(typeof v, `${at} is a number`).toBe('number'); expect(Number.isInteger(v), `${at} is whole`).toBe(true); break;
      case 'real': expect(typeof v, `${at} is a number`).toBe('number'); expect(Number.isFinite(v), `${at} is finite`).toBe(true); break;
      case 'text': expect(typeof v, `${at} is a string`).toBe('string'); break;
      case 'bool': expect(typeof v, `${at} is a boolean`).toBe('boolean'); break;
      default: expect(Array.isArray(v) && v.every((x) => typeof x === 'string'), `${at} is a list of strings`).toBe(true);
    }
  }
}

const T0 = 1_800_000_000_000;

const SESSION_SHAPE: Shape<SessionRow> = {
  id: 'text', name: 'text', status: 'text', wait_reason: 'text?', wait_note: 'text?', end_reason: 'text?', resume_id: 'text?',
  started_at: 'int', last_seen_at: 'int', ended_at: 'int?', dropped_at: 'int?', cwd: 'text', project_root: 'text?', repo_name: 'text?',
  git_json: 'text?', model: 'text?', effort: 'text?', context_tokens: 'int?', context_window: 'int?', context_percent: 'real?',
  cost_usd: 'real?', tok_in: 'int', tok_out: 'int', tok_cr: 'int', tok_cw: 'int', rate_limits_json: 'text?', blowouts: 'int',
  plan_json: 'text?', plan_kept_json: 'text?', reporter_version: 'text?', reporter_build: 'text?', reporter_nightly: 'text?', engine_version: 'text?',
  loop_json: 'text?', files_json: 'text?', background_json: 'text?', usage_json: 'text?', attached: 'int?', detached_at: 'int?',
  owner: 'text?', owner_id: 'int?', machine_json: 'text?', cleared_from: 'text?', harness: 'text', cost_source: 'text?',
  capabilities_json: 'text?', model_label: 'text?', model_provider: 'text?', resume_window_days: 'int?', signals_json: 'text?',
};
const AGENT_SHAPE: Shape<AgentRow> = {
  session_id: 'text', id: 'text', parent_id: 'text?', kind: 'text', type: 'text', name: 'text?', description: 'text', model: 'text?',
  effort: 'text?', effort_source: 'text?', status: 'text', started_at: 'int', ended_at: 'int?', context_tokens: 'int?',
  context_window: 'int?', context_percent: 'real?', tok_in: 'int', tok_out: 'int', tok_cr: 'int', tok_cw: 'int', cost_usd_est: 'real?',
  skills_json: 'text?', last_tool: 'text?', tool_calls: 'int', tool_counts_json: 'text?', tool_stats_json: 'text?', usage_json: 'text?', blowouts: 'int',
  steps_done: 'int?', steps_total: 'int?', prompt_excerpt: 'text?', answer_excerpt: 'text?', failure_json: 'text?', model_label: 'text?', model_provider: 'text?',
  prompt_chars: 'int?', answer_chars: 'int?',
};
const EVENT_SHAPE: Shape<EventRow> = { id: 'text', session_id: 'text', agent_id: 'text?', t: 'int', kind: 'text', text: 'text', data_json: 'text?' };
const BLOWOUT_SHAPE: Shape<BlowoutRow> = { id: 'int', session_id: 'text', agent_id: 'text?', t: 'int', kind: 'text', tokens_before: 'int?', tokens_after: 'int?' };
const SAMPLE_SHAPE: Shape<SampleRow> = { session_id: 'text', t: 'int', tokens_total: 'int', tokens_delta: 'int', peak_context: 'int', running_agents: 'int', cost_usd: 'real?', usage_json: 'text?' };
const PERSON_SHAPE: Shape<PersonRow> = { id: 'int', name: 'text', keyId: 'text', tokenHash: 'text', createdAt: 'int', rotatedAt: 'int?', revokedAt: 'int?', lastReportAt: 'int?' };
const PERSON_LIST_SHAPE: Shape<PersonListRow> = { id: 'int', name: 'text', createdAt: 'int', rotatedAt: 'int?', revokedAt: 'int?', lastReportAt: 'int?', credential: 'text', groupCount: 'int', inAdministrators: 'bool', soleOtherGroup: 'text?', machineCount: 'int' };
const GROUP_LIST_SHAPE: Shape<GroupListRow> = { id: 'int', name: 'text', createdAt: 'int', builtIn: 'bool', memberCount: 'int', activeCount: 'int', hasChannel: 'bool' };
const PERSON_MEMBERSHIP_SHAPE: Shape<PersonMembership> = { id: 'int', name: 'text', revokedAt: 'int?', groupCount: 'int', inAdministrators: 'bool', soleOtherGroup: 'text?' };
const PERSON_GROUP_SHAPE: Shape<PersonGroupRow> = { id: 'int', name: 'text', builtIn: 'bool', memberCount: 'int', addedAt: 'int' };
const CHANGE_SHAPE: Shape<MembershipChangeRow> = { id: 'int', t: 'int', personId: 'int', groupId: 'int', groupName: 'text', action: 'text', byId: 'int?', byName: 'text' };
const REPORTER_SHAPE: Shape<ReporterRow> = {
  key: 'text', state: 'text', name: 'text', named: 'bool', who: 'text', whoId: 'int?', credential: 'text?', adminSecret: 'bool', version: 'text', build: 'text?', nightly: 'text?', reporterName: 'text', compat: 'text',
  firstSeenAt: 'int', lastSeenAt: 'int', sessions: 'int', live: 'int', os: 'text?', peers: 'bool?', credentialKind: 'text?',
};
const MESSAGE_SHAPE: Shape<MessageRow> = {
  id: 'text', owner: 'text', ownerId: 'int?', link: 'text', fromKey: 'text', toKey: 'text', fromSession: 'text', toSession: 'text', fromName: 'text', fromMachine: 'text',
  toName: 'text', toMachine: 'text', text: 'text', sentAt: 'int', state: 'text', stateAt: 'int', why: 'text?', approved: 'bool', author: 'text',
  authorId: 'int?', fromAgent: 'int?', toAgent: 'int?', editedAt: 'int?', deletedAt: 'int?', threadOf: 'text?',
};
const RECORDING_SHAPE: Shape<RecordingAdminRow> = {
  sessionId: 'text', name: 'text', owner: 'text?', startedBy: 'text?', state: 'text', limit: 'text?', loops: 'int', label: 'text', bytes: 'int', keptUntil: 'int?',
};
const STORED_SHAPE: Shape<StoredSessionRow> = { sessionId: 'text', name: 'text', project: 'text?', owner: 'text?', live: 'bool', entries: 'int', bytes: 'int', oldestAt: 'int' };

/** The `people.id` of `ed` in these cases (#1284): reporters and sessions are bound to a person by this id, never by the name. */
const ED_PERSON = 11;
const mkSeen = (id: string, name: string | null, over: Partial<ReporterSeen> = {}): ReporterSeen => ({
  kind: 'mod', machineId: id, machineName: name, source: '127.0.0.1', owner: 'ed', ownerId: ED_PERSON, credential: 'person', version: '0.1.0', engineVersion: null,
  sessionId: `s-${id}`, os: 'macOS', peers: true, ...over,
});

/** The contract over every adapter given: the comparison cases once over all of them, then the cases about one adapter's rows, one set per adapter. */
export function runStorageContract(adapters: ContractAdapter[]): void {
  describe('storage contract', () => {
    const against = { adapters };
    settingsCases(against);
    fleetCases(against);
    peopleCases(against);
    groupCases(against);
    groupChannelCases(against);
    groupNoticeCases(against);
    channelDeleteCases(against);
    projectCases(against);
    brainAccessCases(against);
    brainReviewCases(against);
    brainOffersCases(against);
    accessAlertCases(against);
    accessNoticeCases(against);
    credentialHistoryCases(against);
    brainCases(against);
    brainProjectCases(against);
    maintainerAskCases(against);
    projectNoticeCases(against);
    brainLogCases(against);
    brainSyncCases(against);
    brainSyncModelCases(against);
    brainWeightCases(against);
    brainSearchStoreCases(against);
    brainSearchCases(against);
    reporterCases(against);
    credentialCases(against);
    peerCases(against);
    chatCases(against);
    conversationCases(against);
    chatPinCases(against);
    pinMemoryCases(against);
    chatSearchCases(against);
    activityCases(against);
    reportCases(against);
    txCases(against);
    reachCases(against);
    for (const a of adapters) describe(a.name, () => ownCases(a));
  });
}

/** What the app relies on from one adapter, with the expected values written out. The same cases run on each. */
function ownCases(adapter: ContractAdapter): void {
  {
    const open = () => adapter.open();

    it('returns the fleet rows with the types the interfaces declare', async () => {
      const store = await open();
      const f = store.fleet;
      // a row with every nullable field empty, and one with every field filled
      await f.upsertSession(session({ id: 'bare' }));
      expectShape('session (empty)', (await f.getSession('bare'))!, SESSION_SHAPE);
      expect(await f.getSession('bare')).toMatchObject({ harness: 'claude-code', cost_source: null, capabilities_json: null, model_label: null, model_provider: null });
      expect((await f.getSession('bare'))!.ended_at).toBeNull();
      const full = session({
        id: 'full', status: 'done', wait_reason: 'w', wait_note: 'n', end_reason: 'completed', resume_id: 'r', ended_at: T0 + 5, dropped_at: T0 + 6,
        project_root: '/p', repo_name: 'repo', git_json: '{}', model: 'm', effort: 'high', context_tokens: 10, context_window: 200, context_percent: 5.5,
        cost_usd: 0.25, rate_limits_json: '{}', blowouts: 2, plan_json: '{}', reporter_version: '1.0.0', engine_version: '2.0.0', loop_json: '{}',
        files_json: '{}', background_json: '{}', usage_json: '[]', attached: 1, detached_at: T0 + 7, machine_json: '{}', cleared_from: 'bare', started_at: T0, last_seen_at: T0 + 4,
        harness: 'opencode', cost_source: 'harness', capabilities_json: '{"context":false,"commands":["/clear"]}', model_label: 'GPT-5.1', model_provider: 'openai',
      });
      await f.upsertSession(full);
      expectShape('session (full)', (await f.getSession('full'))!, SESSION_SHAPE);
      expect(await f.getSession('full')).toMatchObject({
        harness: 'opencode', cost_source: 'harness', capabilities_json: '{"context":false,"commands":["/clear"]}', model_label: 'GPT-5.1', model_provider: 'openai',
      });
      expectShape('session (live candidates)', (await f.liveCandidates(0))[0]!, SESSION_SHAPE);

      const agent = (id: string, over: Partial<AgentRow> = {}): AgentRow => ({
        session_id: 'bare', id, parent_id: null, kind: 'sub', type: 'Explore', name: null, description: 'look', model: null, effort: null, effort_source: null,
        status: 'running', started_at: T0, ended_at: null, context_tokens: null, context_window: null, context_percent: null, tok_in: 1, tok_out: 2, tok_cr: 3, tok_cw: 4,
        cost_usd_est: null, skills_json: null, last_tool: null, tool_calls: 0, tool_counts_json: null, tool_stats_json: null, usage_json: null, blowouts: 0, steps_done: null, steps_total: null,
        prompt_excerpt: null, answer_excerpt: null, failure_json: null, model_label: null, model_provider: null, ...over,
      });
      await f.upsertAgent(agent('a1'));
      await f.upsertAgent(agent('a2', { parent_id: 'a1', name: 'n', model: 'm', effort: 'low', effort_source: 'report', status: 'done', ended_at: T0 + 9, context_tokens: 1, context_window: 2, context_percent: 0.5, cost_usd_est: 0.1, skills_json: '[]', last_tool: 'Read', tool_calls: 3, tool_counts_json: '{}', usage_json: '[]', steps_done: 1, steps_total: 2, prompt_excerpt: 'p', answer_excerpt: 'a', failure_json: '{}', model_label: 'GPT-5.1', model_provider: 'openai' }));
      for (const a of await f.getAgents('bare')) expectShape(`agent ${a.id}`, a, AGENT_SHAPE);
      // An agent stores its label and provider (#945), null when none was given, and a later write replaces them.
      expect(await f.getAgents('bare')).toMatchObject([{ id: 'a1', model_label: null, model_provider: null }, { id: 'a2', model_label: 'GPT-5.1', model_provider: 'openai' }]);
      await f.upsertAgent(agent('a2', { model_label: 'GPT-5.2', model_provider: null }));
      expect((await f.getAgents('bare')).find((a) => a.id === 'a2')).toMatchObject({ model_label: 'GPT-5.2', model_provider: null });
      await f.upsertAgentTexts('bare', 'a2', { prompt: 'full prompt', answer: 'full answer' });
      expect((await f.getAgents('bare')).find((a) => a.id === 'a2')!.prompt_chars).toBe('full prompt'.length);

      await f.insertEvent({ id: 'e-null', session_id: 'bare', agent_id: null, t: T0, kind: 'k', text: 't', data_json: null });
      await f.insertEvent({ id: 'e-full', session_id: 'bare', agent_id: 'a1', t: T0 + 1, kind: 'k', text: 't', data_json: '{}' });
      for (const e of await f.listEvents({ sessionId: 'bare', limit: 10 })) expectShape(`event ${e.id}`, e, EVENT_SHAPE);
      expect(await f.countEvents('bare')).toBe(2);

      await f.insertBlowout({ session_id: 'bare', agent_id: null, t: T0, kind: 'clear', tokens_before: null, tokens_after: null });
      await f.insertBlowout({ session_id: 'bare', agent_id: 'a1', t: T0 + 1, kind: 'compact', tokens_before: 900, tokens_after: 100 });
      for (const b of await f.getBlowouts('bare')) expectShape(`blowout ${b.id}`, b, BLOWOUT_SHAPE);
      expect(await f.countBlowouts('bare')).toBe(2);

      await f.upsertSample({ session_id: 'bare', t: 1_800_000_000, tokens_total: 10, tokens_delta: 1, peak_context: 5, running_agents: 0, cost_usd: null });
      await f.upsertSample({ session_id: 'bare', t: 1_800_000_001, tokens_total: 20, tokens_delta: 10, peak_context: 6, running_agents: 2, cost_usd: 0.5, usage_json: '[]' });
      for (const x of await f.samplesSince('bare', 0)) expectShape(`sample ${x.t}`, x, SAMPLE_SHAPE);
      expectShape('latest sample', (await f.latestSample('bare'))!, SAMPLE_SHAPE);
      expectShape('sample before', (await f.sampleBefore('bare', 1_800_000_001))!, SAMPLE_SHAPE);
      await store.close();
    });

    it('returns people, groups and the Admin log with the types the interfaces declare', async () => {
      const store = await open();
      const p = store.people;
      const group = await p.createGroup('Crew', T0);
      expect(Object.keys(group).sort(byText)).toEqual(['id', 'name']);
      expectShape('group', { id: group.id, name: group.name } as GroupListRow & object, { id: 'int', name: 'text' } as unknown as Shape<GroupListRow>);
      const { person } = await p.createPerson('Ed', group.id, T0);
      await p.createPerson('Una', null, T0);
      expectShape('person (created)', person, PERSON_SHAPE);
      expectShape('person (read)', (await p.getPerson(person.id))!, PERSON_SHAPE);
      expectShape('person (by name)', (await p.findByName('ed'))!, PERSON_SHAPE);
      await p.touch(person.id, '127.0.0.1', T0 + 1, { name: 'box', id: 'abcd1234' });
      await p.rotate(person.id, T0 + 2);
      const listed = await p.list({});
      expect(listed.rows.map((r) => r.name)).toEqual(['Ed', 'Una']);
      for (const r of listed.rows) expectShape(`person ${r.name} (listed)`, r, PERSON_LIST_SHAPE);
      expect(listed.rows[0]).toMatchObject({ groupCount: 1, machineCount: 1, inAdministrators: false, soleOtherGroup: 'crew' });
      expectShape('membership', (await p.membershipOf(person.id))!, PERSON_MEMBERSHIP_SHAPE);
      for (const r of (await p.membersOfGroup(group.id, {})).rows) expectShape(`member ${r.name}`, r, PERSON_MEMBERSHIP_SHAPE);
      for (const g of (await p.groupsOfPerson(person.id, {})).rows) expectShape(`group ${g.name} of a person`, g, PERSON_GROUP_SHAPE);
      expect((await p.machinesOfPerson(person.id, {})).rows).toEqual([{ name: 'box (abcd)', lastSeenAt: T0 + 1 }]);
      for (const c of (await p.membershipChanges({})).rows) expectShape(`change ${c.id}`, c, CHANGE_SHAPE);
      expectShape('group (summary)', (await p.groupSummary(group.id))!, { ...GROUP_LIST_SHAPE, onlyGroupCount: 'int' } as never);
      for (const k of ['total', 'page', 'pageSize'] as const) expect(typeof listed[k], `list.${k}`).toBe('number');
      await p.revoke((await p.findByName('Una'))!.id, T0 + 3);
      expectShape('person (revoked)', (await p.findByName('Una'))!, PERSON_SHAPE);
      expect(typeof (await p.findByName('Una'))!.revokedAt).toBe('number');
      for (const g of (await p.listGroups({})).rows) expectShape(`group ${g.name} (listed)`, g, GROUP_LIST_SHAPE);
      expect(typeof (await p.allGroups())[0]!.builtIn).toBe('boolean');
      expect(typeof (await p.isAdministrator(person.id))).toBe('boolean');
      await p.log('kind', 'detail', 'src', T0, null);
      await p.log('kind', 'detail', 'src', T0, 'me');
      for (const l of (await p.listLog({})).rows) expectShape(`log ${l.id}`, l, { id: 'int', t: 'int', kind: 'text', detail: 'text', source: 'text', actor: 'text?' });
      await store.close();
    });

    it('returns reporter rows with the types the interfaces declare', async () => {
      const store = await open();
      await store.fleet.upsertSession(session({ id: 's-m1', owner: 'ed' }));
      const key = await store.reporters.record(mkSeen('m1', 'box'), T0);
      await store.reporters.record(mkSeen('m2', null, { kind: 'hooks', source: '127.0.0.2', credential: null, os: null, peers: null }), T0 + 1);
      const { rows, ...rest } = await store.reporters.list({}, T0 + 2);
      expect(rows.map((r) => r.key).sort(byText)).toEqual([key, 'm2'].sort(byText));
      for (const r of rows) expectShape(`reporter ${r.key}`, r, REPORTER_SHAPE);
      for (const k of ['total', 'page', 'pageSize', 'serverStartedAt', 'adminSecret'] as const) expect(typeof rest[k], `list.${k}`).toBe('number');
      const detail = (await store.reporters.get(key, T0 + 2))!;
      expectShape('reporter detail (as a row)', Object.fromEntries(Object.entries(detail).filter(([k]) => k in REPORTER_SHAPE)) as ReporterRow, REPORTER_SHAPE);
      for (const k of ['serverStartedAt', 'recentTotal', 'recentPage', 'recentPageSize'] as const) expect(typeof detail[k], `detail.${k}`).toBe('number');
      expect(typeof detail.recent[0]!.lastSeenAt).toBe('number');
      await store.close();
    });

    // The end-to-end suite opens its test server's store with a shorter threshold (PODIUM_TEST_REPORTING_MS, #1623, DECISIONS 50); a real server never does.
    it('calls a reporter reporting until the reporting threshold and idle from it, in every view, at the default 2 minutes and at a threshold the store was opened with (#1623)', async () => {
      const states = async (store: Storage, key: string, now: number) => {
        const { rows, counts } = await store.reporters.list({}, now);
        return {
          list: rows.map((r) => r.state),
          counts: [counts.reporting, counts.idle, counts.silent, counts.restart],
          detail: (await store.reporters.get(key, now))!.state,
          seen: (await store.reporters.peerLookup().ofOwnerSeen(ED_PERSON, now)).map((r) => r.state),
          // A person's own My reporters reads through the peer service's lookup, which is built apart from the reporter store's.
          mine: (await store.peers({ now: () => now, flagOn: () => true, startedAt: 0 }).reporters.ofOwnerSeen(ED_PERSON, now)).map((r) => r.state),
          reporting: await store.reporters.keys({ state: 'reporting' }, now),
          idle: await store.reporters.keys({ state: 'idle' }, now),
        };
      };
      for (const [threshold, store] of [[REPORTING_MS, () => adapter.open()], [15_000, () => adapter.open({ reportingMs: 15_000 })]] as const) {
        const s = await store();
        const key = await s.reporters.record(mkSeen('m-th', 'box'), T0);
        expect(await states(s, key, T0 + threshold - 1), `${threshold} ms, 1 ms before`).toEqual({ list: ['reporting'], counts: [1, 0, 0, 0], detail: 'reporting', seen: ['reporting'], mine: ['reporting'], reporting: [key], idle: [] });
        expect(await states(s, key, T0 + threshold), `${threshold} ms, at it`).toEqual({ list: ['idle'], counts: [0, 1, 0, 0], detail: 'idle', seen: ['idle'], mine: ['idle'], reporting: [], idle: [key] });
        expect(await s.reporters.removeState('idle', T0 + threshold - 1), `${threshold} ms: nothing idle yet`).toBe(0);
        expect(await s.reporters.removeState('idle', T0 + threshold), `${threshold} ms: idle at it`).toBe(1);
        await s.close();
      }
      expect(REPORTING_MS).toBe(2 * 60_000);
    });

    it('keeps people names unique whatever their case or spacing', async () => {
      const store = await open();
      const p = store.people;
      const { person, token } = await p.createPerson('Ed', null, T0);
      expect(person.createdAt).toBe(T0);
      expect(token.length).toBeGreaterThan(10);
      await expect(p.createPerson('ed', null, T0)).rejects.toThrow('already taken');
      for (const again of ['ed', ' ED ', 'eD']) {
        expect(nameKey(again), again).toBe(nameKey('Ed'));
        await expect(p.createPerson(again, null, T0), again).rejects.toMatchObject({ code: 'duplicate' });
        await expect(p.createPerson(again, null, T0), again).rejects.toBeInstanceOf(PeopleError);
      }
      await p.createPerson('Ed  Two', null, T0);
      await expect(p.createPerson(' ed two', null, T0)).rejects.toMatchObject({ code: 'duplicate' });
      expect((await p.findByName('ED'))!.id).toBe(person.id);
      expect((await p.findByName('  eD '))!.id).toBe(person.id);
      expect((await p.findByName('Ed Two'))!.name).toBe('Ed Two');
      expect((await p.list({})).total).toBe(2);
      expect((await p.list({})).rows.map((r) => r.name)).toEqual(['Ed', 'Ed Two']);
      await store.close();
    });

    it('returns lists in the order the app relies on, ties included', async () => {
      const store = await open();
      const { fleet: f, people: p } = store;
      // Events: newest first; equal times by id, descending, as the bytes of the id compare (so 'b' > 'a' > 'B').
      for (const [id, t] of [['b', 100], ['B', 100], ['a', 100], ['c', 200], ['z', 50]] as const) await f.insertEvent({ id, session_id: 's1', agent_id: null, t, kind: 'k', text: id, data_json: null });
      expect((await f.listEvents({ sessionId: 's1', limit: 10 })).map((e) => e.id)).toEqual(['c', 'b', 'a', 'B', 'z']);
      expect((await f.listEvents({ sessionId: 's1', before: 100, limit: 10 })).map((e) => e.id)).toEqual(['z']);
      expect((await f.listEvents({ sessionId: 's1', limit: 2 })).map((e) => e.id)).toEqual(['c', 'b']);
      expect((await f.listEvents({ limit: 10 })).map((e) => e.id)).toEqual(['c', 'b', 'a', 'B', 'z']);
      // Agents: by start, then by id as bytes.
      await f.upsertSession(session({ id: 's1' }));
      const agent = (id: string, started: number): AgentRow => ({
        session_id: 's1', id, parent_id: null, kind: 'sub', type: 'Explore', name: null, description: '', model: null, effort: null, effort_source: null, status: 'done',
        started_at: started, ended_at: null, context_tokens: null, context_window: null, context_percent: null, tok_in: 0, tok_out: 0, tok_cr: 0, tok_cw: 0, cost_usd_est: null,
        skills_json: null, last_tool: null, tool_calls: 0, tool_counts_json: null, tool_stats_json: null, usage_json: null, blowouts: 0, steps_done: null, steps_total: null, prompt_excerpt: null,
        answer_excerpt: null, failure_json: null, model_label: null, model_provider: null,
      });
      for (const [id, at] of [['b', 20], ['a', 20], ['A', 20], ['z', 10], ['y', 30]] as const) await f.upsertAgent(agent(id, at));
      expect((await f.getAgents('s1')).map((a) => a.id)).toEqual(['z', 'A', 'a', 'b', 'y']);
      // Samples and blowouts: by time. Blowouts with the same time come back in the order they were stored.
      for (const t of [30, 10, 20]) await f.upsertSample({ session_id: 's1', t, tokens_total: t, tokens_delta: 1, peak_context: 0, running_agents: 0, cost_usd: null });
      expect((await f.samplesSince('s1', 0)).map((x) => x.t)).toEqual([10, 20, 30]);
      expect((await f.samplesSince('s1', 20)).map((x) => x.t)).toEqual([20, 30]);
      expect((await f.latestSample('s1'))!.t).toBe(30);
      expect((await f.sampleBefore('s1', 30))!.t).toBe(20);
      for (const t of [300, 100, 200]) await f.insertBlowout({ session_id: 's1', agent_id: null, t, kind: 'compact', tokens_before: null, tokens_after: null });
      expect((await f.getBlowouts('s1')).map((b) => b.t)).toEqual([100, 200, 300]);
      for (const kind of ['tie-b', 'tie-a']) await f.insertBlowout({ session_id: 's1', agent_id: null, t: 150, kind, tokens_before: null, tokens_after: null });
      expect((await f.getBlowouts('s1')).filter((b) => b.t === 150).map((b) => b.kind)).toEqual(['tie-b', 'tie-a']);
      // Sessions: the live set and an ended range come back by start time.
      for (const [id, started] of [['s3', 3000], ['s2', 2000], ['s4', 4000]] as const) await f.upsertSession(session({ id, started_at: started, ended_at: started + 1, last_seen_at: started + 1 }));
      expect((await f.liveCandidates(0)).map((r) => r.id)).toEqual(['s1', 's2', 's3', 's4']);
      expect((await f.endedBetween(0, 10_000)).map((r) => r.id)).toEqual(['s2', 's3', 's4']);
      // The same start time: by id, as bytes.
      for (const id of ['t-b', 't-B', 't-a']) await f.upsertSession(session({ id, started_at: 5000, ended_at: 5001, last_seen_at: 5001 }));
      expect((await f.liveCandidates(4999)).map((r) => r.id)).toEqual(['s1', 't-B', 't-a', 't-b']);
      expect((await f.endedBetween(5000, 5002)).map((r) => r.id)).toEqual(['t-B', 't-a', 't-b']);

      // People and groups: by name, ignoring case.
      for (const n of ['bob', 'Alice', 'Carol', 'alice-2']) await p.createPerson(n, null, T0);
      expect((await p.list({})).rows.map((r) => r.name)).toEqual(['Alice', 'alice-2', 'bob', 'Carol']);
      for (const n of ['crew', 'Beta', 'alpha']) await p.createGroup(n, T0);
      expect((await p.allGroups()).map((g) => g.name)).toEqual(['administrators', 'alpha', 'beta', 'crew']);
      expect((await p.listGroups({})).rows.map((g) => g.name)).toEqual(['administrators', 'alpha', 'beta', 'crew']);
      // The Admin log: newest first, and rows written in the same millisecond newest-written first.
      for (const d of ['first', 'second', 'third']) await p.log('k', d, 's', T0);
      expect((await p.listLog({})).rows.map((l) => l.detail)).toEqual(['third', 'second', 'first']);

      // Reporters: by machine name ignoring case, then key; a reporter without a name sorts by its key.
      for (const [id, name] of [['m-c', 'Charlie'], ['m-a', 'alpha'], ['m-b', 'Bravo'], ['m-2', 'bravo']] as const) await store.reporters.record(mkSeen(id, name), T0);
      const owned = await store.reporters.peerLookup().ofOwner(ED_PERSON);
      expect(owned.map((r) => r.key)).toEqual(['m-a', 'm-2', 'm-b', 'm-c']);
      expect((await store.reporters.list({ sort: 'name', dir: 1 }, T0)).rows.map((r) => r.key)).toEqual(['m-a', 'm-2', 'm-b', 'm-c']);
      // One rule for text (#822): bytes compare as they are, and a case-insensitive key folds ASCII letters only. So `zed` sorts before
      // `Émile`, which sorts before `émile`, whatever the database's locale.
      for (const [id, name] of [['m-e1', 'émile'], ['m-e2', 'Émile'], ['m-z', 'zed']] as const) await store.reporters.record(mkSeen(id, name), T0);
      expect((await store.reporters.list({ sort: 'name', dir: 1 }, T0)).rows.map((r) => r.key).slice(4)).toEqual(['m-z', 'm-e2', 'm-e1']);
      await store.close();
    });

    it('returns a person\'s certificates newest first, those issued in the same millisecond last-stored first', async () => {
      const store = await open();
      const { person } = await store.people.createPerson('cert-owner', null, T0);
      const cert = (n: number) => ({
        cert: `PEM${n}`, issuerFingerprint: n % 2 ? 'ca-a' : 'ca-b',
        info: { fingerprintSha256: `fp${n}`, serial: `0${n}`, notBefore: new Date(T0).toISOString(), notAfter: new Date(T0 + 86_400_000).toISOString() },
      }) as unknown as Parameters<Storage['personCerts']['add']>[1];
      for (const n of [1, 2]) await store.personCerts.add(person.id, cert(n), T0);
      await store.personCerts.add(person.id, cert(3), T0 - 1);
      expect((await store.personCerts.listFor(person.id)).map((c) => c.fingerprint)).toEqual(['fp2', 'fp1', 'fp3']);
      expect((await store.personCerts.current(person.id))!.fingerprint).toBe('fp2');
      const by = await store.personCerts.reportersByIssuer(T0 - 5);
      expect(by).toEqual({ total: 1, byIssuer: { 'ca-a': 1 } });
      await store.close();
    });

    it('judges a reporter in the peer lookup by its own name, not by another reporter\'s range (#852)', async () => {
      const store = await open();
      const claude = await store.reporters.record(mkSeen('m-two', 'box', { sessionId: 'sc', version: '9.0.0' }), T0);
      const other = await store.reporters.record(mkSeen('m-two', 'box', { sessionId: 'so', version: '9.0.0', reporterName: 'podium-reporter-opencode' }), T0 + 5);
      const lookup = store.reporters.peerLookup();
      const seen = await lookup.ofOwnerSeen(ED_PERSON, T0 + 10);
      const by = Object.fromEntries(seen.map((r) => [r.key, [r.reporterName, r.compat]]));
      expect(by[claude]).toEqual(['podium-reporter-claudecode', 'newer']);
      expect(by[other]).toEqual(['podium-reporter-opencode', 'newer']);
      expect(await lookup.get(other)).toMatchObject({ reporterName: 'podium-reporter-opencode' });
      // Many at once (#1309): the ones that exist, each once, and nothing for a key with none or for no keys.
      expect(sortedText((await lookup.getMany([claude, other, 'nope', claude])).map((r) => r.key))).toEqual(sortedText([claude, other]));
      expect(await lookup.getMany([])).toEqual([]);
      await store.close();
    });

    it('finds a reporter that sends no machine id by its session, whichever reporter it is, and keeps the two harnesses apart (#967)', async () => {
      const store = await open();
      const noId = (over: Partial<ReporterSeen>) => mkSeen('x', 'box', { machineId: null, ...over });
      const claude = await store.reporters.record(noId({ sessionId: 'sc', source: 'host-a' }), T0);
      const oc = await store.reporters.record(noId({ sessionId: 'so', source: 'host-a', reporterName: 'podium-reporter-opencode', version: '1.4.0' }), T0 + 1);
      expect(oc).not.toBe(claude);
      // The source changed; the session is how each is found again, and each keeps its own row.
      expect(await store.reporters.record(noId({ sessionId: 'sc', source: 'host-b', reporterName: 'podium-reporter-claudecode' }), T0 + 2)).toBe(claude);
      expect(await store.reporters.record(noId({ sessionId: 'so', source: 'host-b', reporterName: 'podium-reporter-opencode', version: '1.4.0' }), T0 + 3)).toBe(oc);
      expect((await store.reporters.list({}, T0 + 10)).rows).toHaveLength(2);
      await store.close();
    });

    it('files a reporter with a very long source address under a key clipped to the stored address, on every adapter', async () => {
      const store = await open();
      const long = 'x'.repeat(1000);
      const noId = (over: Partial<ReporterSeen>) => mkSeen('x', 'box', { machineId: null, ...over });
      const addr = await store.reporters.record(noId({ source: long, sessionId: 'l1' }), T0);
      const hooks = await store.reporters.record(noId({ kind: 'hooks', source: long, sessionId: 'l2' }), T0 + 1);
      expect(addr).toBe(`addr:${'x'.repeat(120)}`);
      expect(hooks).toBe(`hooks:${'x'.repeat(120)}`);
      expect(await store.reporters.record(noId({ source: long, sessionId: 'l1' }), T0 + 2)).toBe(addr);
      expect((await store.reporters.get(addr, T0 + 3))!.source).toBe('x'.repeat(120));
      // A second account on one machine with a very long owner name is keyed the same way on every adapter.
      await store.reporters.record(mkSeen('mach', 'box', { owner: 'a' }), T0 + 4);
      const apart = await store.reporters.record(mkSeen('mach', 'box', { owner: 'o'.repeat(1000) }), T0 + 5);
      expect(apart.length).toBeLessThanOrEqual(383);
      await store.close();
    });

    it('keeps two reporters on one machine as two rows, each with its own kind and version (#849)', async () => {
      const store = await open();
      const claude = await store.reporters.record(mkSeen('m-two', 'box', { sessionId: 'sc', version: '1.4.0' }), T0);
      const other = await store.reporters.record(mkSeen('m-two', 'box', { sessionId: 'so', version: '2.0.0', kind: 'hooks', reporterName: 'podium-reporter-opencode' }), T0 + 5);
      expect(other).not.toBe(claude);
      // The Claude Code reporter keeps the key it always had; the other is filed apart, with a name of its own.
      expect(claude).toBe('m-two');
      const { rows } = await store.reporters.list({ sort: 'ver', dir: 1 }, T0 + 10);
      expect(rows.map((r) => [r.key, r.reporterName, r.version, r.sessions])).toEqual([
        [claude, 'podium-reporter-claudecode', '1.4.0', 1],
        [other, 'podium-reporter-opencode', '2.0.0', 1],
      ]);
      // A later report from each updates its own row only.
      await store.reporters.record(mkSeen('m-two', 'box', { sessionId: 'sc', version: '1.99.0' }), T0 + 20);
      const after = (await store.reporters.list({ sort: 'ver', dir: 1 }, T0 + 30)).rows;
      expect(after.map((r) => [r.reporterName, r.version])).toEqual([['podium-reporter-claudecode', '1.99.0'], ['podium-reporter-opencode', '2.0.0']]);
      // Each is judged against its own range (#852): the Claude Code reporter at 1.99.0 is above its range, and the OpenCode one has its own range, which 2.0.0 is also above.
      expect(after.map((r) => [r.reporterName, r.compat])).toEqual([['podium-reporter-claudecode', 'newer'], ['podium-reporter-opencode', 'newer']]);
      // The hooks-kind row is not a mod reporter, so it cannot be messaged; the lookup filters on kind, and the reporter name is not part of it yet.
      const lookup = store.reporters.peerLookup();
      expect(await lookup.get(other)).toBeNull();
      expect(await lookup.get(claude)).toMatchObject({ key: claude, version: '1.99.0' });
    });

    it('returns the messages of a conversation in the order they were sent, ties included', async () => {
      const store = await open();
      let now = T0;
      const peers = store.peers({ now: () => now, flagOn: () => true, startedAt: T0 });
      const a = await store.reporters.record(mkSeen('a', 'box-a', { sessionId: 'sa' }), T0);
      const b = await store.reporters.record(mkSeen('b', 'box-b', { sessionId: 'sb' }), T0);
      await store.fleet.upsertSession(session({ id: 'sa', owner: 'ed' }));
      await store.fleet.upsertSession(session({ id: 'sb', owner: 'ed' }));
      const waiting = (name: string, machine: string): Report =>
        ({ session: { name, status: 'waiting', waitReason: 'input', peers: true, repoName: null, projectRoot: '~/dev' }, machine: { name: machine, os: 'macOS' } }) as unknown as Report;
      await peers.note('sa', a, 'ed', ED_PERSON, waiting('alpha', 'box-a'));
      await peers.note('sb', b, 'ed', ED_PERSON, waiting('beta', 'box-b'));
      const ed = { name: 'ed', admin: false };
      await peers.rights.setRight(ED_PERSON, a, b, 'send', ed);
      await peers.rights.setRight(ED_PERSON, b, a, 'send', ed);
      // the first two are sent in the same millisecond, one each way; the last a moment later
      for (const [from, to, text] of [['sa', 'beta@box-b', 'one'], ['sb', 'alpha@box-a', 'two']] as const) {
        const out = await peers.messages.send(from, to, text);
        expect(out.ok, text).toBe(true);
      }
      now += 5;
      expect((await peers.messages.send('sa', 'beta@box-b', 'three')).ok).toBe(true);
      const thread = await peers.messages.conversation('sb', 'sa');
      expect(thread.map((m) => m.text)).toEqual(['one', 'two', 'three']);
      expect((await peers.messages.conversation('sa', 'sb')).map((m) => m.text)).toEqual(['one', 'two', 'three']);
      expect(thread.map((m) => m.sentAt)).toEqual([T0, T0, T0 + 5]);
      for (const m of thread) expectShape(`message ${m.text}`, m, MESSAGE_SHAPE);
      const [summary] = await peers.messages.conversations({});
      expect(typeof summary!.messages).toBe('number');
      expect(typeof summary!.lastAt).toBe('number');
      expect(typeof summary!.paused).toBe('boolean');
      expect(summary!.messages).toBe(3);
      await store.close();
    });

    it('returns recordings and the Activity history with the types and order the interfaces declare', async () => {
      const store = await open();
      const memory = { now: T0, live: new Set(['B1', 'a1', 'c1']) };
      const act = store.activity({
        history: {
          now: () => memory.now, settings: () => ({ ...ACTIVITY_HISTORY_DEFAULTS, policy: 'all' }), isLive: (id) => memory.live.has(id), agentsOf: async () => [], authOn: true,
        },
        recordings: {
          now: () => memory.now, settings: () => ({ ...RECORDING_DEFAULTS }), flagOn: () => true, authOn: true, isLive: (id) => memory.live.has(id),
          loopsOf: async () => [{ loop: MAIN_LOOP, name: 'Orchestrator' }],
        },
      });
      const batch = (n: number): RecordingBatch => ({ v: 1, sentAt: T0, entries: [{ loop: MAIN_LOOP, seq: n, at: T0 + n, kind: 'tool', text: `text ${n}` }] });
      // Recordings: ids that differ in case, all started and last written at the same moment.
      for (const [id, owner] of [['a1', 'Ed'], ['B1', 'ann'], ['c1', null]] as const) {
        act.recordings.noteOption(id, true);
        expect(await act.recordings.start(id, [MAIN_LOOP], 'Ed', { name: `name ${id}`, project: owner === null ? null : 'acme/billing', owner }), id).toBe('ok');
        expect(await act.recordings.ingest(id, batch(1), { name: `name ${id}`, project: owner === null ? null : 'acme/billing', owner })).toBe(1);
      }
      const listed = await act.recordings.adminList({ page: 1, pageSize: 10 });
      expect(listed.rows.map((r) => r.sessionId)).toEqual(['B1', 'a1', 'c1']);
      for (const r of listed.rows) expectShape(`recording ${r.sessionId}`, r, RECORDING_SHAPE);
      for (const k of ['recordings', 'bytes', 'running'] as const) expect(typeof listed.totals[k], `totals.${k}`).toBe('number');
      const stored = await act.recordings.listStored({}, 1, 10);
      expect(stored.rows.map((r) => r.sessionId)).toEqual(['B1', 'a1', 'c1']);
      for (const r of stored.rows) expectShape(`stored recording ${r.sessionId}`, r, STORED_SHAPE);
      expect(await act.recordings.stateFor('a1')).toBe('recording');

      // Activity history: sessions with the same last entry time come back by id as bytes; the filter's choices likewise.
      const tool = (at: number): ActivityEntry => ({ at, kind: 'tool', text: `Read f${at}` });
      const report = (id: string): Report => {
        const r = fixtureReport();
        r.session.activityFeed = true;
        r.session.id = id;
        r.session.activity = [tool(T0)];
        r.agents[0]!.activity = [];
        return r;
      };
      await act.history.ingest(report('s-b'), 0, { name: 'n', project: 'Zeta', owner: 'ann' });
      await act.history.ingest(report('s-B'), 0, { name: 'n', project: 'alpha', owner: 'Bob' });
      await act.history.ingest(report('s-a'), 0, { name: 'n', project: null, owner: null });
      const hist = await act.history.list({}, 1, 10);
      expect(hist.rows.map((r) => r.sessionId)).toEqual(['s-B', 's-a', 's-b']);
      for (const r of hist.rows) expectShape(`stored session ${r.sessionId}`, r, STORED_SHAPE);
      expect(hist.owners).toEqual(['Bob', 'ann']);
      expect(hist.projects).toEqual(['Zeta', 'alpha']);
      for (const k of ['total', 'page', 'pageSize'] as const) expect(typeof hist[k], `list.${k}`).toBe('number');
      for (const k of ['entries', 'sessions', 'bytes', 'fileBytes'] as const) expect(typeof hist.totals[k], `totals.${k}`).toBe('number');
      await store.close();
    });
  }
}
