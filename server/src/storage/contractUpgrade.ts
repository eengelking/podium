// The contract case for a database that already holds data when it is upgraded (#892). The cases in contract.ts open a fresh database, so no
// migration ever runs on rows that exist. Here an adapter builds a database at the schema before a row-rewriting migration, loads the same rows,
// and opens it as a Storage (which migrates it); what comes back through the interface is written out below and must be the same in every adapter.
import { it, expect } from 'vitest';
import { personKeyOf, type Actor } from '../fleet/peerTypes.js';
import type { Storage } from './types.js';

/** A peer request as an older database stores it, before it had an insertion number. */
export interface LegacyRequest {
  id: string;
  owner: string;
  kind: 'proposal' | 'access';
  fromKey: string;
  toKey: string;
  level: 'see' | 'send';
  reason: string | null;
  by: string;
  fromSession: string | null;
  createdAt: number;
  closedAt: number | null;
  outcome: string | null;
}

/** A reporter as an older database stores it, before a row named the reporter that sent it (#849). */
export interface LegacyReporter {
  key: string;
  kind: 'mod' | 'hooks';
  machineId: string | null;
  machineName: string | null;
  owner: string | null;
  version: string;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Sessions this reporter already carries a link to. */
  sessionIds?: string[];
  /** Set to store the row as a database holds it after a row named its owner and before it was bound to the owner's id (#1284); `person` is a person of that name the older database holds too (made once, however many rows name it), so the upgrade can match it. */
  bound?: { person?: string };
}

/** A right between a person and another person's agent as an older database stores it, before it kept who paused it (#1034). */
export interface LegacyRight {
  fromKey: string;
  toKey: string;
  owner: string;
  level: 'send' | 'none';
  paused: boolean;
}

/** An Admin's read record as an older database stores it, before a record had a kind (#1034). */
export interface LegacyAdminRead {
  thread: string;
  adminKey: string;
  admin: string;
  startedAt: number;
  lastSeenAt: number;
  /** Set when the record was made after it was kept who it is owed to (#1051) and before `chat_admin_owed` (#1061): the two lists, as the record kept them. */
  lists?: { kind: string; people: string[]; seen: string[] };
}

/** A session as an older database stores it, before a session named its harness (#851). */
export interface LegacySession {
  id: string;
  name: string;
  model: string | null;
  costUsd: number | null;
  startedAt: number;
  /** The id of an agent the session had, stored before an agent had a model label (#945). */
  agent?: string;
  /** The owner's name the row holds, with `bound`: the row as a database holds it after a row named its owner and before it was bound to the owner's id (#1284). `person` is a person of that name the older database holds too, so the upgrade can match it. */
  owner?: string | null;
  bound?: { person?: string };
}

/** A peer message as an older database stores it, before a row said who wrote it (#1034). */
export interface LegacyMessage {
  id: string;
  owner: string;
  fromSession: string;
  toSession: string;
  text: string;
  sentAt: number;
  /** The insertion number the older schema already had. */
  seq: number;
  /**
   * Set to store the row as a database holds it after a row said who wrote it (#1034) and before it kept its author's id (#1269): who wrote it, under what name, in what state, and (once, however many rows name it)
   * the person of that name the older database holds, so the upgrade can give the row that person's id. Without it the row is an agent's, `delivered`, from `alpha`, as before.
   */
  written?: { author: 'agent' | 'person'; fromName: string; state: string; person?: string };
}

/** A public message as an older database stores it, before a message was kept in a channel (#1035): in General's table, with its insertion number. */
export interface LegacyPublicMessage {
  id: string;
  authorKind: string;
  authorRef: string;
  authorName: string;
  text: string;
  createdAt: number;
  mentionsJson: string;
  seq: number;
  /** Set to put the row in the group channel's table (`group_messages`) of this owner and group instead of General's, as the same older database holds both. */
  group?: { owner: string; groupId: string };
  /** Set to have a person of this name in the older database too (made once, however many rows name it), so the upgrade can give the rows that person's id. */
  person?: string;
}

/** What else an older database holds for the peer tables (#1284): the people it has, so the upgrade can match an owner's name to one, and owner defaults kept under a name. */
export interface LegacyExtras {
  people?: string[];
  /** People made after every row the older database holds (at `NEWCOMER_AT`): a newcomer who took the name of an earlier holder, so a row that names one is not theirs (#1284). */
  newcomers?: string[];
  ownerSettings?: { owner: string; trust: boolean }[];
  /** People as a database from before a person could be in several groups stores them (#1390): each with the one group they are in, made once however many are in it. */
  members?: { name: string; group: string | null; createdAt: number; revoked?: boolean }[];
  /** Memories and memory log rows as a database from before the record of what a session was shown stores them (#1406): a memory with only the columns the older schema requires, and a log row as the log wrote it. */
  brainLog?: {
    /** `name` gives the memory a current version of that name, as every memory that is not a tombstone has. */
    /** `writtenBy` is who wrote it (an agent without it); with `askedBy` as well, the version is still the one the request made, as before trimming drops it (#1738). */
    memories: { id: string; kind: 'personal' | 'project'; ownerId: number | null; projectId: number | null; name?: string; writtenBy?: string; askedBy?: string }[];
    log: { t: number; act: string; memoryId: string | null; projectId: number | null; sessionId: string | null; loaded: string[] | null }[];
  };
  /** Requests for a project's memories as a database from before a request named a memory it was copied from, the other end of a link and when its outcome was seen stores them (#1404). */
  brainRequests?: { id: string; action: string; memoryId: string | null; projectId: number; requesterId: number; requesterName: string; baseVersion: string | null; contentJson: string | null; state: string; createdAt: number; decidedAt: number | null; decidedBy: string | null }[];
}

/**
 * What an older database holds in Chat under a person's NAME, before it was kept under the person's id (#1284): the people it holds (made once each, with the time they were made), read counts, channels
 * opened, Admin records owed, and flags, each as that database stored it. The upgrade gives each person's rows their id; a name that is no person's stays with nobody.
 */
export interface LegacyChat {
  people?: { name: string; createdAt: number }[];
  readState?: { person: string; thread: string; unread: number }[];
  channels?: { name: string; createdBy: string; createdByName: string; createdAt: number }[];
  owed?: { person: string; thread: string; adminKey: string; startedAt: number }[];
  /** A flag by its scope as the older database named it (`group:ed`), with the value stored. */
  flags?: { scope: string; value: string }[];
  /** A conversation of people and agents as a database made before who a message was for was kept (#1282) stores it: its members and its messages, and no deliveries. */
  conversations?: { id: string; members: { kind: 'person' | 'agent'; ref: string; name: string }[]; messages: { id: string; authorKind: 'person' | 'agent'; authorRef: string; authorName: string; authorId: number | null; text: string; at: number }[] }[];
}

/** A daily row as an older database stores it, before the row was bound to its owner's id (#1284): named by the owner's name only. `person` is a person of that name the older database holds too (made once, however many rows name it), so the upgrade can match it. */
export interface LegacyDaily {
  table: 'usage_daily' | 'failures_daily' | 'person_sessions_daily' | 'skills_daily' | 'person_places_daily';
  day: string;
  owner: string;
  group: string;
  person?: string;
}

/** When a person in `LegacyExtras.newcomers` was made: after every row a test writes (rows are at 1.8e12 ms or earlier, days in 2026), so the person did not exist when they were written. */
export const NEWCOMER_AT = 2_800_000_000_000;
/** When a legacy right was set: after the people a test makes (1000 ms), before the newcomers. */
export const LEGACY_RIGHT_AT = 1_700_000_000_000;

/** The statement and values that write a `LegacyDaily` at the schema before it had an owner id: every other column is filled with one fixed value. */
export function legacyDailyInsert(r: LegacyDaily): { sql: string; args: (string | number)[] } {
  switch (r.table) {
    case 'usage_daily':
      return { sql: 'INSERT INTO usage_daily (day, owner, group_name, model, project, sessions, agents, cost_usd, unpriced_sessions, tok_in, tok_out, tok_cr, tok_cw) VALUES (?, ?, ?, \'m\', \'p\', 1, 0, 2, 0, 0, 0, 0, 0)', args: [r.day, r.owner, r.group] };
    case 'failures_daily':
      return { sql: 'INSERT INTO failures_daily (day, owner, class, tool, count) VALUES (?, ?, \'c\', \'t\', 1)', args: [r.day, r.owner] };
    case 'person_sessions_daily':
      return { sql: 'INSERT INTO person_sessions_daily (day, owner, group_name, harness, sessions) VALUES (?, ?, ?, \'h\', 1)', args: [r.day, r.owner, r.group] };
    case 'skills_daily':
      return { sql: 'INSERT INTO skills_daily (day, owner, harness, skill, sessions) VALUES (?, ?, \'h\', \'s\', 1)', args: [r.day, r.owner] };
    case 'person_places_daily':
      return { sql: 'INSERT INTO person_places_daily (day, owner, group_name, harness, project, branch, sessions) VALUES (?, ?, ?, \'h\', \'p\', \'b\', 1)', args: [r.day, r.owner, r.group] };
  }
}

/** What an adapter provides: a Storage over a database built at the schema before the request insertion number, the reporter name and the session harness, holding `rows`, `reporters` and `sessions` inserted in the order given. */
export interface UpgradeOpeners {
  openUpgraded(rows: LegacyRequest[], reporters?: LegacyReporter[], sessions?: LegacySession[], messages?: LegacyMessage[], rights?: LegacyRight[], adminReads?: LegacyAdminRead[], publicMessages?: LegacyPublicMessage[], extras?: LegacyExtras, chat?: LegacyChat, daily?: LegacyDaily[]): Promise<Storage>;
}

const T0 = 1_800_000_000_000;
const ED: Actor = { name: 'ed', admin: false };

/** Orders [name, count] pairs by name (plain code-unit order, as the default sort's string form did) and then by count. */
const byPair = (a: [string, number], b: [string, number]): number => {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  return a[1] - b[1];
};

const req = (id: string, createdAt: number, over: Partial<LegacyRequest> = {}): LegacyRequest => ({
  id, owner: 'ed', kind: 'access', fromKey: 'k1', toKey: 'k2', level: 'see', reason: `why-${id}`, by: 'alpha', fromSession: 's1', createdAt, closedAt: null, outcome: null, ...over,
});

// Inserted out of time order. `prq_a` and `prq_c` share a time and are inserted out of id order (`prq_c` first). Rows made before
// the insertion number have no true insertion order in every adapter, so each numbers such a tie by id (#916).
const FIXTURE: LegacyRequest[] = [
  req('prq_c', T0 + 5000),
  req('prq_a', T0 + 5000),
  req('prq_b', T0 + 4000, { fromSession: null }),
  req('prq_z', T0 + 1000, { owner: 'eve' }),
  req('prq_done', T0 + 3000, { closedAt: T0 + 9000, outcome: 'declined' }),
  req('prq_prop', T0 + 6000, { kind: 'proposal', level: 'send', reason: null, by: 'Admin' }),
];

export function upgradeCases(o: UpgradeOpeners): void {
  it('keeps every session and its cost as a Claude Code session with Podium\'s own estimate when a database made before sessions had a harness is upgraded (#851)', async () => {
    const legacy: LegacySession[] = [
      { id: 'old1', name: 'first', model: 'claude-opus-4-5', costUsd: 1.5, startedAt: T0, agent: 'old-agent' },
      { id: 'old2', name: 'second', model: null, costUsd: null, startedAt: T0 + 1 },
    ];
    const s = await o.openUpgraded([], [], legacy);
    try {
      const a = (await s.fleet.getSession('old1'))!;
      expect(a).toMatchObject({ name: 'first', model: 'claude-opus-4-5', cost_usd: 1.5, started_at: T0, harness: 'claude-code', cost_source: null });
      expect(await s.fleet.getSession('old2')).toMatchObject({ cost_usd: null, harness: 'claude-code', cost_source: null });
      // Nor did a session keep the day of a nightly (#1394), so one stored before has none, and a later write sets it.
      for (const id of ['old1', 'old2']) expect(await s.fleet.getSession(id)).toMatchObject({ reporter_nightly: null });
      await s.fleet.upsertSession({ ...(await s.fleet.getSession('old2'))!, reporter_build: 'a1b2c3d4', reporter_nightly: '20261201' });
      expect(await s.fleet.getSession('old2')).toMatchObject({ reporter_build: 'a1b2c3d4', reporter_nightly: '20261201' });
      // Nothing was declared before the columns existed (#940), so both read as not declared.
      for (const id of ['old1', 'old2']) expect(await s.fleet.getSession(id)).toMatchObject({ capabilities_json: null, model_label: null, model_provider: null });
      // Nor had a session a resume window (#1113), so one stored before reads as unknown: its chat follows the grace period, and a later report sets it.
      for (const id of ['old1', 'old2']) expect(await s.fleet.getSession(id)).toMatchObject({ resume_window_days: null });
      await s.fleet.upsertSession({ ...(await s.fleet.getSession('old1'))!, resume_window_days: 14 });
      expect(await s.fleet.getSession('old1')).toMatchObject({ resume_window_days: 14 });
      // Nor did an agent have a label or provider (#945), so one stored before reads as not declared, and a later write sets them.
      expect(await s.fleet.getAgents('old1')).toMatchObject([{ id: 'old-agent', model_label: null, model_provider: null }]);
    } finally {
      await s.close();
    }
  });

  it('keeps every reporter, its key and its values as a Claude Code reporter when a database made before reporters had a name is upgraded (#849)', async () => {
    const legacy: LegacyReporter[] = [
      { key: 'ma', kind: 'mod', machineId: 'ma', machineName: 'box-a', owner: 'ed', version: '1.2.0', firstSeenAt: T0, lastSeenAt: T0 + 10 },
      { key: 'ma#eve', kind: 'mod', machineId: 'ma', machineName: 'box-a', owner: 'eve', version: '1.3.0', firstSeenAt: T0 + 1, lastSeenAt: T0 + 20 },
      { key: 'hooks:10.0.0.9', kind: 'hooks', machineId: null, machineName: null, owner: null, version: 'hooks', firstSeenAt: T0 + 2, lastSeenAt: T0 + 30 },
    ];
    const s = await o.openUpgraded([], legacy);
    try {
      const { rows } = await s.reporters.list({ sort: 'last', dir: 1 }, T0 + 40);
      // A reporter stored before the build and the nightly day were kept has neither (#1394): a later report sets them.
      expect(rows.map((r) => [r.build, r.nightly])).toEqual([[null, null], [null, null], [null, null]]);
      // Nor did it keep how a reporter proved who it is (#684): null until it reports again, and a certificate report then sets it.
      expect(rows.map((r) => r.credentialKind)).toEqual([null, null, null]);
      expect(rows.map((r) => [r.key, r.reporterName, r.version, r.firstSeenAt, r.lastSeenAt, r.who])).toEqual([
        ['ma', 'podium-reporter-claudecode', '1.2.0', T0, T0 + 10, 'ed'],
        ['ma#eve', 'podium-reporter-claudecode', '1.3.0', T0 + 1, T0 + 20, 'eve'],
        ['hooks:10.0.0.9', 'podium-reporter-claudecode', 'hooks', T0 + 2, T0 + 30, 'Unassigned'],
      ]);
      // A report from the same machine by the same reporter lands on the row it already had; another reporter gets a row of its own.
      const same = await s.reporters.record({ kind: 'mod', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', credential: 'person', version: '1.4.0', engineVersion: null, sessionId: 'x1' }, T0 + 50);
      expect(same).toBe('ma');
      expect(await s.reporters.get('ma', T0 + 51)).toMatchObject({ build: null, nightly: null });
      await s.reporters.record({ kind: 'mod', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', credential: 'person', credentialKind: 'certificate', version: '1.4.0', engineVersion: null, sessionId: 'x5' }, T0 + 51);
      expect(await s.reporters.get('ma', T0 + 51)).toMatchObject({ credentialKind: 'certificate' });
      await s.reporters.record({ kind: 'mod', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', credential: 'person', version: '1.4.0', build: 'a1b2c3d4', nightly: '20261201', engineVersion: null, sessionId: 'x4' }, T0 + 51);
      expect(await s.reporters.get('ma', T0 + 51)).toMatchObject({ version: '1.4.0', build: 'a1b2c3d4', nightly: '20261201' });
      // The Claude Code reporter's new wire name lands on the same row as the legacy one, with the same key (#967).
      const renamed = await s.reporters.record({ kind: 'mod', reporterName: 'podium-reporter-claudecode', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', credential: 'person', version: '1.4.0', engineVersion: null, sessionId: 'x3' }, T0 + 52);
      expect(renamed).toBe('ma');
      const other = await s.reporters.record({ kind: 'mod', reporterName: 'podium-reporter-opencode', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', credential: 'person', version: '2.0.0', engineVersion: null, sessionId: 'x2' }, T0 + 51);
      expect(other).toBe('ma@podium-reporter-opencode');
      expect((await s.reporters.list({}, T0 + 60)).rows).toHaveLength(4);
    } finally {
      await s.close();
    }
  });

  it('finds the row that already holds a session by its key prefix in the same way whatever the case, on every adapter (#943)', async () => {
    // The oldest row of each pair has the prefix in another case (and `hooksX…` is not the prefix at all). A byte comparison skips them; a case-folding LIKE would pick the first.
    const row = (key: string, kind: 'mod' | 'hooks', at: number): LegacyReporter => ({ key, kind, machineId: null, machineName: null, owner: null, version: '1.0.0', firstSeenAt: at, lastSeenAt: at, sessionIds: ['sx'] });
    const s = await o.openUpgraded([], [
      row('hooksX10.0.0.5', 'hooks', T0 - 1), row('HOOKS:10.0.0.9', 'hooks', T0), row('hooks:10.0.0.9', 'hooks', T0 + 1),
      row('Addr:10.0.0.8', 'mod', T0 + 2), row('addr:10.0.0.8', 'mod', T0 + 3),
    ]);
    try {
      const keys = (kind: 'mod' | 'hooks') => s.reporters.keysFor({ kind, machineId: null, source: '192.0.2.77', sessionId: 'sx', owner: null });
      expect(await keys('hooks')).toEqual(['hooks:192.0.2.77', 'hooks:10.0.0.9']);
      expect(await keys('mod')).toEqual(['addr:192.0.2.77', 'addr:10.0.0.8']);
    } finally {
      await s.close();
    }
  });

  it('keeps every peer request, its values and its order when a database made before their insertion number is upgraded', async () => {
    const s = await o.openUpgraded(FIXTURE, [], [], [], [], [], [], { people: ['ed', 'eve'] });
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const eve = (await s.people.findByName('eve'))!.id;
      const open = await s.peers({ now: () => T0 + 10_000, flagOn: () => true, startedAt: T0 }).rights.openRequests(ed);
      expect(open.map((r) => r.id)).toEqual(['prq_b', 'prq_a', 'prq_c', 'prq_prop']);
      expect(open.find((r) => r.id === 'prq_b')).toEqual({
        id: 'prq_b', owner: 'ed', ownerId: ed, kind: 'access', fromKey: 'k1', toKey: 'k2', level: 'see', reason: 'why-prq_b', by: 'alpha', fromSession: null,
        messageId: null, createdAt: T0 + 4000, closedAt: null, outcome: null,
      });
      expect(open.find((r) => r.id === 'prq_prop')).toMatchObject({ kind: 'proposal', level: 'send', reason: null, by: 'Admin', createdAt: T0 + 6000 });
      expect((await s.peers({ now: () => T0, flagOn: () => true, startedAt: T0 }).rights.openRequests(eve)).map((r) => r.id)).toEqual(['prq_z']);
    } finally {
      await s.close();
    }
  });

  it('numbers a request made after the upgrade after every request already there', async () => {
    const s = await o.openUpgraded(FIXTURE, [], [], [], [], [], [], { people: ['ed', 'eve'] });
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const peers = s.peers({ now: () => T0 + 5000, flagOn: () => true, startedAt: T0 });
      const a = await s.reporters.record({ kind: 'mod', machineId: 'ma', machineName: 'box-a', source: '127.0.0.1', owner: 'ed', ownerId: ed, credential: 'person', version: '1.2.0', engineVersion: null, sessionId: 'sa', os: 'macOS', peers: true }, T0);
      const b = await s.reporters.record({ kind: 'mod', machineId: 'mb', machineName: 'box-b', source: '127.0.0.1', owner: 'ed', ownerId: ed, credential: 'person', version: '1.2.0', engineVersion: null, sessionId: 'sb', os: 'macOS', peers: true }, T0);
      const made = await peers.rights.propose(a, b, 'see', ED);
      expect(made).toMatchObject({ ok: true });
      // The same time as prq_a and prq_c: only the number the migration left decides that the new one comes last.
      const ids = (await peers.rights.openRequests(ed)).map((r) => r.id);
      expect(ids.slice(0, 3)).toEqual(['prq_b', 'prq_a', 'prq_c']);
      expect(ids).toHaveLength(5);
      expect(ids[3]).toBe((made as { request: { id: string } }).request.id);
    } finally {
      await s.close();
    }
  });

  it('keeps every peer message and its order, as one an agent wrote and none hidden, when a database made before a message had an author is upgraded (#1034)', async () => {
    const msg = (id: string, from: string, to: string, text: string, sentAt: number, seq: number, owner = 'ed'): LegacyMessage => ({ id, owner, fromSession: from, toSession: to, text, sentAt, seq });
    // Inserted out of time order, and two share a moment: the insertion number the old schema had still decides.
    const s = await o.openUpgraded([], [], [], [
      msg('dlv_3', 's2', 's1', 'three', T0 + 9, 3),
      msg('dlv_1', 's1', 's2', 'one', T0 + 1, 1),
      msg('dlv_2', 's2', 's1', 'two', T0 + 1, 2),
      msg('dlv_x', 's3', 's4', 'someone else', T0, 4, 'eve'),
    ], [], [], [], { people: ['ed', 'eve'] });
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const peers = s.peers({ now: () => T0 + 20, flagOn: () => true, startedAt: T0 });
      const thread = await peers.messages.conversation('s1', 's2');
      expect(thread.map((m) => [m.text, m.author])).toEqual([['one', 'agent'], ['two', 'agent'], ['three', 'agent']]);
      const page = await peers.messages.page(ed, 's1', 's2', { limit: 2 });
      expect(page.messages.map((m) => m.text)).toEqual(['two', 'three']);
      expect((await peers.messages.page(ed, 's1', 's2', { before: page.older, limit: 2 })).messages.map((m) => m.text)).toEqual(['one']);
      expect(await peers.messages.page(ed, 's3', 's4', { limit: 5 })).toEqual({ messages: [], older: null });
      const mine = await peers.messages.ownerConversations(ed);
      expect(mine.map((c) => [c.messages, c.hiddenAt])).toEqual([[3, null]]);
      expect(await peers.messages.purgeHidden(T0 + 1e9, 0)).toBe(0);
      expect(await peers.messages.deleteConversation(ed, 's1', 's2')).toBe(3);
      expect(await peers.messages.conversation('s3', 's4')).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  it('keeps a paused link between a person and another person\'s agent paused, with no pauser known, so either owner may resume it, when a database made before a link kept its pauser is upgraded (#1034)', async () => {
    const reporter: LegacyReporter = { key: 'rk-a', kind: 'mod', machineId: 'ma', machineName: 'box-a', owner: 'ed', version: '1.0.0', firstSeenAt: T0, lastSeenAt: T0, sessionIds: ['sa'] };
    const right = (paused: boolean): LegacyRight => ({ fromKey: 'person:eve', toKey: 'rk-a', owner: 'ed', level: 'send', paused });
    const s = await o.openUpgraded([], [reporter], [], [], [right(true), { ...right(false), fromKey: 'person:zoe' }], [], [], { people: ['ed', 'eve', 'zoe'] });
    try {
      const peers = s.peers({ now: () => T0 + 20, flagOn: () => true, startedAt: T0 });
      // A person's end is `person:<id>` now (#1284).
      const eveKey = personKeyOf((await s.people.findByName('eve'))!.id);
      const zoeKey = personKeyOf((await s.people.findByName('zoe'))!.id);
      const paused = await peers.rights.personLink(eveKey, 'rk-a');
      expect(paused).toMatchObject({ level: 'send', paused: true });
      expect(paused).not.toHaveProperty('pausedBy');
      expect(await peers.rights.personLink(zoeKey, 'rk-a')).toMatchObject({ level: 'send', paused: false });
      // A pause made now keeps its pauser; a resume clears it.
      expect(await peers.setPersonLink(zoeKey, 'rk-a', 'pause', ED, 'owner')).toMatchObject({ ok: true, right: { paused: true, pausedBy: 'owner' } });
      expect(await peers.setPersonLink(eveKey, 'rk-a', 'resume', ED)).toMatchObject({ ok: true, right: { paused: false } });
      expect(await peers.rights.personLink(zoeKey, 'rk-a')).toMatchObject({ paused: true, pausedBy: 'owner' });
    } finally {
      await s.close();
    }
  });
  it('takes a record of a read of a person\'s session beside the records an older database holds, owed to the person and kept apart by thread, when the database is upgraded (#1073, #1074)', async () => {
    const MIN = 60_000;
    const old: LegacyAdminRead = { thread: 'group:ed', adminKey: 'root', admin: 'Root', startedAt: T0 - MIN, lastSeenAt: T0 - MIN };
    const s = await o.openUpgraded([], [], [], [], [], [old]);
    try {
      const reads = s.chat({ now: () => T0 + MIN }).adminReads;
      expect(await reads.touch('ask:sa', 'Root', null, 30 * MIN, [11])).toMatchObject({ started: true, record: { startedAt: T0 + MIN, kind: 'read' } });
      expect(await reads.touch('activity:sa:a1', 'Root', null, 30 * MIN, [11])).toMatchObject({ started: true });
      expect(await reads.threads('ask:')).toEqual(['ask:sa']);
      expect(await reads.threads('activity:sa:')).toEqual(['activity:sa:a1']);
      expect(await reads.list('group:ed')).toEqual([{ admin: 'Root', startedAt: T0 - MIN, lastSeenAt: T0 - MIN, kind: 'read' }]);
      // The new records are owed to the person, the older one owes nothing.
      expect((await reads.unseenFor(11)).map((r) => r.thread).sort((a, b) => a.localeCompare(b))).toEqual(['activity:sa:a1', 'ask:sa']);
      expect(await reads.seen('ask:sa', 11)).toBe(1);
      expect(await reads.forget('activity:sa:a1')).toBe(0);
      expect(await reads.forget('ask:sa')).toBe(1);
    } finally {
      await s.close();
    }
  });
  it('takes what a read included into a reading made before a record held it, without starting another, when the database is upgraded (DECISIONS 98, #1458)', async () => {
    const MIN = 60_000;
    const old: LegacyAdminRead = { thread: 'ask:sa', adminKey: 'root', admin: 'Root', startedAt: T0 - MIN, lastSeenAt: T0 - MIN };
    const s = await o.openUpgraded([], [], [], [], [], [old]);
    try {
      const reads = s.chat({ now: () => T0 + MIN }).adminReads;
      expect(await reads.touch('ask:sa', 'Root', null, 30 * MIN, [11], { items: ['a'], liveMs: 30_000 })).toMatchObject({ started: false, record: { startedAt: T0 - MIN } });
      expect(await reads.touch('ask:sa', 'Root', null, 30 * MIN, [11], { items: ['a'], liveMs: 30_000 })).toMatchObject({ started: false });
      expect(await reads.touch('ask:sa', 'Root', null, 30 * MIN, [11], { items: ['b'], liveMs: 30_000 })).toMatchObject({ started: true });
      expect(await reads.list('ask:sa')).toHaveLength(2);
    } finally {
      await s.close();
    }
  });
  it('reads an Admin\'s record made before a record had a kind as a reading, in order, that live and touch treat as a reading, when the database is upgraded (#1034)', async () => {
    const MIN = 60_000;
    const read = (adminKey: string, admin: string, startedAt: number, lastSeenAt: number, thread = 'group:ed'): LegacyAdminRead => ({ thread, adminKey, admin, startedAt, lastSeenAt });
    const s = await o.openUpgraded([], [], [], [], [], [read('zoe', 'Zoe', T0 + MIN, T0 + 2 * MIN), read('root', 'Root', T0, T0 + 5 * MIN), read('root', 'Root', T0 - 90 * MIN, T0 - 80 * MIN, 'dm:a|b')]);
    try {
      const reads = s.chat({ now: () => T0 + 6 * MIN }).adminReads;
      expect(await reads.list('group:ed')).toEqual([
        { admin: 'Root', startedAt: T0, lastSeenAt: T0 + 5 * MIN, kind: 'read' },
        { admin: 'Zoe', startedAt: T0 + MIN, lastSeenAt: T0 + 2 * MIN, kind: 'read' },
      ]);
      expect(await reads.list('dm:a|b')).toEqual([{ admin: 'Root', startedAt: T0 - 90 * MIN, lastSeenAt: T0 - 80 * MIN, kind: 'read' }]);
      // Live counts them as readings.
      expect(await reads.live(['group:ed', 'dm:a|b'], T0 + MIN)).toEqual([
        { thread: 'group:ed', admin: 'Root', startedAt: T0, lastSeenAt: T0 + 5 * MIN, kind: 'read' },
        { thread: 'group:ed', admin: 'Zoe', startedAt: T0 + MIN, lastSeenAt: T0 + 2 * MIN, kind: 'read' },
      ]);
      // A touch within the gap continues the old record rather than starting a new one.
      expect(await reads.touch('group:ed', 'Root', null, 30 * MIN)).toMatchObject({ started: false, previousSeenAt: T0 + 5 * MIN, record: { startedAt: T0, lastSeenAt: T0 + 6 * MIN, kind: 'read' } });
      expect((await reads.list('group:ed')).map((r) => r.kind)).toEqual(['read', 'read']);
      // A record made before it was kept who it is owed to owes nothing, so retention and forgetting take it as they did (#1051).
      expect(await reads.purge(T0 - 70 * MIN)).toBe(1);
      expect(await reads.forget('group:ed')).toBe(2);
      expect(await reads.list('dm:a|b')).toEqual([]);
    } finally {
      await s.close();
    }
  });
  it('owes a person the records an older database kept in its lists, and not the ones the person had seen, when the database is upgraded (#1061)', async () => {
    const MIN = 60_000;
    const list = (adminKey: string, thread: string, startedAt: number, people: string[], seen: string[]): LegacyAdminRead => ({
      thread, adminKey, admin: adminKey, startedAt, lastSeenAt: startedAt, lists: { kind: 'read', people, seen },
    });
    const s = await o.openUpgraded([], [], [], [], [], [
      list('root', 'dm:a|b', T0, ['ed', 'eve'], ['eve']),
      list('zoe', 'dm:a|b', T0 + MIN, ['ed'], []),
      list('root', 'group:eve', T0 + 2 * MIN, ['eve'], ['eve']),
      list('root', 'dm:none', T0 + 3 * MIN, [], []),
    ], [], {}, { people: [{ name: 'Ed', createdAt: 1000 }, { name: 'Eve', createdAt: 1000 }] });
    try {
      const reads = s.chat({ now: () => T0 + 10 * MIN }).adminReads;
      const brief = (l: { thread: string; admin: string }[]) => l.map((r) => `${r.thread}:${r.admin}`);
      // The lists named the people; the upgrade turned each name into the person's id (#1284), and a person is found by it.
      const ed = (await s.people.findByName('ed'))!.id;
      const eve = (await s.people.findByName('eve'))!.id;
      expect(brief(await reads.unseenFor(ed))).toEqual(['dm:a|b:zoe', 'dm:a|b:root']);
      expect(brief(await reads.unseenFor(eve))).toEqual([]);
      expect(brief(await reads.unseenFor(99_999))).toEqual([]);
      // It is filled once: a second look, and a record made now, add to it and do not repeat it.
      await reads.mark('dm:a|b', 'Root', null, 'paused', [ed]);
      expect(await s.chat({ now: () => T0 + 11 * MIN }).adminReads.unseenFor(ed)).toHaveLength(3);
      expect(await reads.seen('dm:a|b', ed)).toBe(3);
      // Nobody is owed the first two now; the one that names nobody goes by retention alone.
      expect(await reads.forget('dm:a|b')).toBe(3);
      expect(await reads.purge(T0 + 4 * MIN)).toBe(2);
    } finally {
      await s.close();
    }
  });
  it('gives a person who takes a name an older database kept Chat under none of it, and gives the person who holds the name their own, when the database is upgraded (#1284)', async () => {
    const MIN = 60_000;
    const legacyGroup = (id: string, seq: number, owner: string, createdAt: number): LegacyPublicMessage => ({
      id, authorKind: 'orchestrator', authorRef: 'sa', authorName: 'alpha', text: id, createdAt, mentionsJson: '[]', seq, group: { owner, groupId: owner },
    });
    const s = await o.openUpgraded([], [], [], [], [], [{ thread: 'group:ghost', adminKey: 'root', admin: 'Root', startedAt: T0, lastSeenAt: T0, lists: { kind: 'read', people: ['ghost', 'ed'], seen: [] } }], [
      legacyGroup('grp_00000000_ed', 1, 'ed', T0), legacyGroup('grp_00000000_ghost', 2, 'ghost', T0),
      // A message older than the person it names is not theirs, so a person made after it is not credited with it.
      legacyGroup('grp_00000000_early', 3, 'ed', 500),
    ], {}, {
      people: [{ name: 'Ed', createdAt: 1000 }],
      // A thread at zero (`group:ed`) is a row an older server kept after the person read it, and is no row now (#1296).
      readState: [{ person: 'ed', thread: 'public', unread: 4 }, { person: 'ed', thread: 'dm:person:ed|sa', unread: 2 }, { person: 'ed', thread: 'group:ed', unread: 0 }, { person: 'ghost', thread: 'public', unread: 9 }],
      channels: [{ name: 'eds', createdBy: 'ed', createdByName: 'Ed', createdAt: T0 }, { name: 'ghosts', createdBy: 'ghost', createdByName: 'Ghost', createdAt: T0 }],
      flags: [{ scope: 'group:ed', value: 'p' }, { scope: 'group:ghost', value: 'p' }, { scope: 'public:person:ghost', value: 'd' }],
    });
    try {
      const chat = s.chat({ now: () => T0 + MIN });
      const ed = (await s.people.findByName('ed'))!.id;
      // The person who held the name when the rows were made has theirs, found by id.
      expect((await chat.group.page({ ownerId: ed }, { limit: 10 })).messages.map((m) => m.text)).toEqual(['grp_00000000_ed']);
      // A direct message's person end is the person's id too, as the peer tables' own upgrade writes it.
      expect((await chat.readState.list(ed)).map((r): [string, number] => [r.thread, r.unread]).sort(byPair)).toEqual([[`dm:person:${ed}|sa`, 2], ['public', 4]]);
      expect(await chat.readState.get(ed, `group:${ed}`)).toEqual({ personId: ed, thread: `group:${ed}`, unread: 0, mentions: 0 });
      expect(await chat.channels.get('eds')).toMatchObject({ createdById: ed });
      expect(await chat.settings.flags(`group:${ed}`)).toMatchObject({ paused: true });
      // The rows of a name that is no person's go to nobody: a person who takes it later finds none of them.
      await s.people.deleteMany([ed]);
      const ghost = (await s.people.createPerson('Ghost', null, T0 + 2 * MIN)).person;
      expect(await chat.group.page({ ownerId: ghost.id }, { limit: 10 })).toEqual({ messages: [], older: null });
      expect(await chat.readState.list(ghost.id)).toEqual([]);
      expect(await chat.channels.get('ghosts')).toMatchObject({ createdById: null });
      expect(await chat.settings.flags(`group:${ghost.id}`)).toMatchObject({ paused: false });
      expect(await chat.settings.flags(`public:person:${ghost.id}`)).toMatchObject({ disconnected: false });
      expect(await chat.adminReads.unseenFor(ghost.id)).toEqual([]);
    } finally {
      await s.close();
    }
  });
  it('puts every public message an older database holds in General, in order and with its mentions, and lets a channel be opened beside it, when the database is upgraded (#1035)', async () => {
    const old = (id: string, createdAt: number, seq: number, text: string, mentionsJson = '[]'): LegacyPublicMessage => ({ id, authorKind: 'person', authorRef: 'ed', authorName: 'Ed', text, createdAt, mentionsJson, seq });
    const held = JSON.stringify([{ sessionId: 'sa', peerKey: 'k', typed: 'alpha@box', state: 'held', why: null, stateAt: T0 }]);
    const s = await o.openUpgraded([], [], [], [], [], [], [old('pub_00000000_a', T0, 1, 'first'), old('pub_00000000_c', T0 + 5, 3, 'third', held), old('pub_00000000_b', T0, 2, 'second')]);
    try {
      const chat = s.chat({ now: () => T0 + 10 });
      const page = await chat.public.page('general', { limit: 10 });
      expect(page.messages.map((m) => [m.text, m.channel])).toEqual([['first', 'general'], ['second', 'general'], ['third', 'general']]);
      expect(page.messages[2]!.mentions[0]).toMatchObject({ sessionId: 'sa', state: 'held' });
      // The stored `updated_at` went in a later step (#1296): a message an older database holds reads the time it was made, as it stored.
      expect(page.messages.map((m) => [m.createdAt, m.updatedAt])).toEqual([[T0, T0], [T0, T0], [T0 + 5, T0 + 5]]);
      expect(await chat.public.count('general')).toBe(3);
      expect((await chat.public.heldMentions('general', {})).map((m) => m.text)).toEqual(['third']);
      expect(await chat.channels.list()).toEqual([]);
      // A channel beside General has none of them, and a new General post follows the old ones.
      expect(await chat.channels.create({ name: 'new', createdBy: 'ed', createdById: 11 }, T0 + 10)).toMatchObject({ ok: true });
      expect(await chat.public.count('new')).toBe(0);
      await chat.public.post('new', { authorKind: 'person', authorRef: 'ed', authorName: 'Ed', text: 'in new' });
      await chat.public.post('general', { authorKind: 'person', authorRef: 'ed', authorName: 'Ed', text: 'fourth' });
      expect((await chat.public.page('general', { limit: 10 })).messages.map((m) => m.text)).toEqual(['first', 'second', 'third', 'fourth']);
      expect((await chat.public.page('new', { limit: 10 })).messages.map((m) => m.text)).toEqual(['in new']);
      expect(await chat.public.purge(T0 + 1)).toBe(2);
    } finally {
      await s.close();
    }
  });
  it('reads the group and public messages an older database holds as never edited and never deleted, gives a person\'s the id of the person their author name matches, and lets only that person edit and delete them, when the database is upgraded (#1269)', async () => {
    const old = (id: string, createdAt: number, seq: number, text: string, over: Partial<LegacyPublicMessage> = {}): LegacyPublicMessage => ({
      id, authorKind: 'person', authorRef: 'ed', authorName: 'Ed', text, createdAt, mentionsJson: '[]', seq, ...over,
    });
    const gOld = { owner: 'ed', groupId: 'g1' };
    const s = await o.openUpgraded([], [], [], [], [], [], [
      old('pub_00000000_a', T0, 1, 'public one', { person: 'Ed' }),
      // The name differs from the person's in case and in the spaces between its words, and folds to it.
      old('pub_00000000_b', T0 + 1, 2, 'public two', { authorRef: 'ED   Smith', authorName: 'ED   Smith', person: 'Ed Smith' }),
      old('pub_00000000_c', T0 + 2, 3, 'public three', { authorRef: 'ghost', authorName: 'Ghost' }),
      old('pub_00000000_d', T0 + 3, 4, 'public four', { authorKind: 'orchestrator', authorRef: 'ed', authorName: 'alpha' }),
      old('grp_00000000_a', T0, 1, 'group one', { group: gOld }),
      old('grp_00000000_b', T0 + 1, 2, 'group two', { group: gOld, authorRef: 'ghost', authorName: 'Ghost' }),
    ]);
    try {
      const chat = s.chat({ now: () => T0 + 10 });
      const ed = (await s.people.findByName('ed'))!.id;
      const g = { ownerId: ed };
      const smith = (await s.people.findByName('ed smith'))!.id;
      expect(ed).not.toBe(smith);
      const publicPage = await chat.public.page('general', { limit: 10 });
      const groupPage = await chat.group.page(g, { limit: 10 });
      expect(publicPage.messages.map((m) => [m.text, m.editedAt, m.deletedAt, m.authorId])).toEqual([['public one', null, null, ed], ['public two', null, null, smith], ['public three', null, null, null], ['public four', null, null, null]]);
      expect(groupPage.messages.map((m) => [m.text, m.editedAt, m.deletedAt, m.authorId])).toEqual([['group one', null, null, ed], ['group two', null, null, null]]);
      // The group's old name key columns (`owner`, `group_id`) went in a later step (#1296): the messages are still found by the person's id alone.
      expect(groupPage.messages.map((m) => [m.ownerId, m.updatedAt])).toEqual([[ed, T0], [ed, T0 + 1]]);
      // A message whose author matches nobody, and an agent's, are nobody's to change.
      for (const who of [ed, smith, 0, 999]) {
        expect(await chat.public.editMessage('general', 'pub_00000000_c', { author: who, text: 'x', now: T0 + 10 })).toEqual({ ok: false, reason: 'not-yours' });
        expect(await chat.public.deleteMessage('general', 'pub_00000000_d', { author: who, now: T0 + 10 })).toEqual({ ok: false, reason: 'not-yours' });
        expect(await chat.group.editMessage(g, 'grp_00000000_b', { author: who, text: 'x', now: T0 + 10 })).toEqual({ ok: false, reason: 'not-yours' });
      }
      expect(await chat.public.editMessage('general', 'pub_00000000_a', { author: smith, text: 'x', now: T0 + 10 })).toEqual({ ok: false, reason: 'not-yours' });
      expect(await chat.public.editMessage('general', 'pub_00000000_a', { author: ed, text: 'public one edited', now: T0 + 10 })).toMatchObject({ ok: true, message: { text: 'public one edited', editedAt: T0 + 10, createdAt: T0, authorId: ed } });
      expect(await chat.public.deleteMessage('general', 'pub_00000000_b', { author: smith, now: T0 + 11 })).toMatchObject({ ok: true, message: { text: '', mentions: [], deletedAt: T0 + 11, authorId: smith } });
      expect(await chat.group.editMessage(g, 'grp_00000000_a', { author: ed, text: 'group one edited', now: T0 + 10 })).toMatchObject({ ok: true, message: { text: 'group one edited', editedAt: T0 + 10 } });
      expect(await chat.group.deleteMessage(g, 'grp_00000000_a', { author: ed, now: T0 + 12 })).toMatchObject({ ok: true, message: { text: '', deletedAt: T0 + 12 } });
      expect((await chat.public.page('general', { limit: 10 })).messages.map((m) => m.text)).toEqual(['public one edited', '', 'public three', 'public four']);
      expect(await chat.public.count('general')).toBe(4);
    } finally {
      await s.close();
    }
  });
  it('reads the direct messages an older database holds as never edited and never deleted, gives a person\'s the id of the person its sender or owner names, and lets only that person edit and delete it and the row it is merged with, when the database is upgraded (#1269)', async () => {
    const wrote = (id: string, seq: number, owner: string, from: string, to: string, text: string, written: NonNullable<LegacyMessage['written']>): LegacyMessage => ({ id, owner, fromSession: from, toSession: to, text, sentAt: T0 + seq, seq, written });
    const ed = (over: Partial<NonNullable<LegacyMessage['written']>> = {}): NonNullable<LegacyMessage['written']> => ({ author: 'person', fromName: 'Ed', state: 'ready', person: 'Ed', ...over });
    const s = await o.openUpgraded([], [], [], [
      // An agent's message, stored the old way, and one the older database already said an agent wrote.
      { id: 'dlv_old', owner: 'ed', fromSession: 'sa', toSession: 'sb', text: 'agent, old', sentAt: T0, seq: 1 },
      wrote('dlv_agent', 2, 'ed', 'sa', 'sb', 'agent, written', { author: 'agent', fromName: 'alpha', state: 'delivered' }),
      // The person with one of their own agents: the sender names them, and the name differs from theirs in case and in the spaces between words.
      wrote('dlv_own', 3, 'ed', 'person:ed', 'sb', 'in my conversation', ed()),
      // A person writing to another person's agent: held for approval.
      wrote('dlv_across', 4, 'ed', 'person:eve smith', 'sb', 'across', ed({ fromName: 'Eve Smith', person: 'Eve Smith', state: 'approval' })),
      // A person adding to a conversation between two agents is two rows, one per agent, owned by the person, with an agent as the sender.
      wrote('dlv_two_a', 5, 'ED', 'sa', 'sb', 'to both', ed()),
      wrote('dlv_two_b', 6, 'ED', 'sb', 'sa', 'to both', ed()),
      // A person nobody is called, in a conversation of their own, and between two other agents.
      wrote('dlv_ghost', 7, 'ghost', 'person:ghost', 'sc', 'nobody', ed({ fromName: 'Ghost', person: undefined })),
      wrote('dlv_nobody', 8, 'Nobody', 'sc', 'sd', 'no one at all', ed({ fromName: 'Nobody', person: undefined })),
    ]);
    try {
      const m = s.peers({ now: () => T0 + 100, flagOn: () => true, startedAt: T0 }).messages;
      const edId = (await s.people.findByName('ed'))!.id;
      const eve = (await s.people.findByName('eve smith'))!.id;
      expect(edId).not.toBe(eve);
      // A person's end is `person:<id>` after the upgrade (#1284), and one no person is called is kept under a key no person's can equal.
      const all = [...(await m.conversation('sa', 'sb')), ...(await m.conversation(personKeyOf(edId), 'sb')), ...(await m.conversation(personKeyOf(eve), 'sb')), ...(await m.conversation('person:gone:ghost', 'sc')), ...(await m.conversation('sc', 'sd'))];
      expect(all.map((x) => [x.id, x.author, x.authorId, x.editedAt, x.deletedAt, x.text === '' ? null : x.state])).toEqual([
        ['dlv_old', 'agent', null, null, null, 'delivered'],
        ['dlv_agent', 'agent', null, null, null, 'delivered'],
        ['dlv_two_a', 'person', edId, null, null, 'ready'],
        ['dlv_two_b', 'person', edId, null, null, 'ready'],
        ['dlv_own', 'person', edId, null, null, 'ready'],
        ['dlv_across', 'person', eve, null, null, 'approval'],
        ['dlv_ghost', 'person', null, null, null, 'ready'],
        ['dlv_nobody', 'person', null, null, null, 'ready'],
      ]);
      // Nobody changes an agent's message, or a person's that no person matches.
      for (const who of [edId, eve, 0, 999]) {
        for (const id of ['dlv_old', 'dlv_agent', 'dlv_ghost', 'dlv_nobody']) {
          expect(await m.editMessage(id, { author: who, text: 'x', now: T0 + 100 }), `${id} edited by ${who}`).toEqual({ ok: false, reason: 'not-yours' });
          expect(await m.deleteMessage(id, { author: who, now: T0 + 100 }), `${id} deleted by ${who}`).toEqual({ ok: false, reason: 'not-yours' });
        }
      }
      // The person whose name matches changes theirs, and nobody else's.
      expect(await m.editMessage('dlv_own', { author: eve, text: 'x', now: T0 + 100 })).toEqual({ ok: false, reason: 'not-yours' });
      expect(await m.editMessage('dlv_own', { author: edId, text: 'in my conversation, edited', now: T0 + 100 })).toMatchObject({ ok: true, message: { text: 'in my conversation, edited', editedAt: T0 + 100, state: 'ready', authorId: edId } });
      expect(await m.deleteMessage('dlv_across', { author: edId, now: T0 + 101 })).toEqual({ ok: false, reason: 'not-yours' });
      expect(await m.deleteMessage('dlv_across', { author: eve, now: T0 + 101 })).toMatchObject({ ok: true, message: { text: '', deletedAt: T0 + 101, state: 'dropped', why: 'deleted' } });
      // The two rows of one message to two agents change together, whichever row is asked for.
      expect(await m.editMessage('dlv_two_b', { author: edId, text: 'to both, edited', now: T0 + 102 })).toMatchObject({ ok: true, message: { id: 'dlv_two_b', text: 'to both, edited' } });
      expect((await m.conversation('sa', 'sb')).filter((x) => x.author === 'person').map((x) => [x.id, x.text, x.editedAt])).toEqual([['dlv_two_a', 'to both, edited', T0 + 102], ['dlv_two_b', 'to both, edited', T0 + 102]]);
      expect(await m.deleteMessage('dlv_two_a', { author: edId, now: T0 + 103 })).toMatchObject({ ok: true });
      expect((await m.conversation('sa', 'sb')).map((x) => [x.id, x.text, x.deletedAt])).toEqual([['dlv_old', 'agent, old', null], ['dlv_agent', 'agent, written', null], ['dlv_two_a', '', T0 + 103], ['dlv_two_b', '', T0 + 103]]);
    } finally {
      await s.close();
    }
  });
  it('gives the sessions an older database holds agent ids in the order they started, binds its messages to them, and leaves a message whose session is gone with none (#1284)', async () => {
    const s = await o.openUpgraded([], [], [
      // Started in the other order from how they are listed, so the ids follow the start and not the row order.
      { id: 'sb', name: 'beta', startedAt: T0 + 20, model: 'm', costUsd: 0 },
      { id: 'sa', name: 'alpha', startedAt: T0 + 10, model: 'm', costUsd: 0 },
    ], [
      { id: 'dlv_ab', owner: 'ed', fromSession: 'sa', toSession: 'sb', text: 'a to b', sentAt: T0, seq: 1 },
      { id: 'dlv_gone', owner: 'ed', fromSession: 'sa', toSession: 'sgone', text: 'to a deleted session', sentAt: T0 + 1, seq: 2 },
      { id: 'dlv_person', owner: 'ed', fromSession: 'person:ed', toSession: 'sb', text: 'from a person', sentAt: T0 + 2, seq: 3 },
    ]);
    try {
      const m = s.peers({ now: () => T0 + 100, flagOn: () => true, startedAt: T0 }).messages;
      // No person is called ed in this older database, so the person's end is kept under a key no person's can equal (#1284).
      const rows = [...(await m.conversation('sa', 'sb')), ...(await m.conversation('sa', 'sgone')), ...(await m.conversation('person:gone:ed', 'sb'))];
      expect(rows.map((x) => [x.id, x.fromAgent, x.toAgent])).toEqual([['dlv_ab', 1, 2], ['dlv_gone', 1, null], ['dlv_person', null, 2]]);
    } finally {
      await s.close();
    }
  });
  it('gives every session and reporter an older database holds the id of the person its owner name matches, leaves one that matches nobody with none, and lets no newcomer who takes the name own it, when the database is upgraded (#1284)', async () => {
    const reporter = (key: string, owner: string | null, person?: string): LegacyReporter => ({ key, kind: 'mod', machineId: key, machineName: `box-${key}`, owner, version: '1.0.0', firstSeenAt: T0, lastSeenAt: T0, bound: person ? { person } : {} });
    const owned = (id: string, owner: string | null, startedAt: number, person?: string): LegacySession => ({ id, name: id, model: null, costUsd: null, startedAt, owner, bound: person ? { person } : {} });
    const s = await o.openUpgraded([], [
      // The owner differs from the person's name in case and in the spaces between its words, and folds to it.
      reporter('r-ed', 'ED   Smith', 'Ed Smith'),
      reporter('r-ann', 'ann', 'Ann'),
      reporter('r-ghost', 'ghost'),
      reporter('r-admin', 'Admin'),
      reporter('r-none', null),
    ], [
      owned('s-ed', 'ed smith', T0, 'Ed Smith'),
      owned('s-ann', 'Ann', T0 + 1, 'Ann'),
      owned('s-ghost', 'ghost', T0 + 2),
      owned('s-admin', 'Admin', T0 + 3),
      owned('s-none', null, T0 + 4),
    ]);
    try {
      const ed = (await s.people.findByName('ed smith'))!.id;
      const ann = (await s.people.findByName('ann'))!.id;
      expect(ed).not.toBe(ann);
      const sessions = async () => Object.fromEntries(await Promise.all(['s-ed', 's-ann', 's-ghost', 's-admin', 's-none'].map(async (id) => [id, (await s.fleet.getSession(id))!.owner_id])));
      // The owner's id is set where a person matches the name, and the name stays as the text it was.
      expect(await sessions()).toEqual({ 's-ed': ed, 's-ann': ann, 's-ghost': null, 's-admin': null, 's-none': null });
      expect((await s.fleet.getSession('s-ed'))!.owner).toBe('ed smith');
      expect((await s.fleet.getSession('s-ghost'))!.owner).toBe('ghost');
      const lookup = s.reporters.peerLookup();
      expect((await lookup.ofOwner(ed)).map((r) => r.key)).toEqual(['r-ed']);
      expect((await lookup.ofOwner(ann)).map((r) => r.key)).toEqual(['r-ann']);
      expect(await Promise.all(['r-ed', 'r-ann', 'r-ghost', 'r-admin', 'r-none'].map(async (k) => (await lookup.get(k))!.ownerId))).toEqual([ed, ann, null, null, null]);
      expect(await lookup.ofOwner(null)).toEqual([]);
      // Deleting the person detaches what they own, and a new person who takes the name owns none of it: ids are never reused.
      expect((await s.people.deleteMany([ed])).map((p) => p.name)).toEqual(['Ed Smith']);
      const again = (await s.people.createPerson('Ed Smith', null, T0 + 10)).person.id;
      expect(again).not.toBe(ed);
      expect(await sessions()).toEqual({ 's-ed': null, 's-ann': ann, 's-ghost': null, 's-admin': null, 's-none': null });
      expect((await s.fleet.getSession('s-ed'))!.owner).toBe('ed smith');
      expect(await lookup.ofOwner(ed)).toEqual([]);
      expect(await lookup.ofOwner(again)).toEqual([]);
      expect((await lookup.ofOwner(ann)).map((r) => r.key)).toEqual(['r-ann']);
      expect(await lookup.get('r-ed')).toMatchObject({ owner: 'ED   Smith', ownerId: null });
    } finally {
      await s.close();
    }
  });
  it('gives the daily rows an older database holds the id of the person their owner name matches, leaves the others with none and no group, and keeps a newcomer of the same name apart from them, when the database is upgraded (#1284)', async () => {
    const D1 = '2026-10-01';
    const D2 = '2026-10-02';
    const row = (table: LegacyDaily['table'], day: string, owner: string, group: string, person?: string): LegacyDaily => ({ table, day, owner, group, ...(person ? { person } : {}) });
    const s = await o.openUpgraded([], [], [], [], [], [], [], undefined, undefined, [
      // The owner differs from the person's name in case and folds to it.
      row('usage_daily', D1, 'ANN', 'Crew', 'Ann'),
      row('usage_daily', D2, 'Ann', 'Crew', 'Ann'),
      row('usage_daily', D1, 'ghost', 'Crew'),
      row('usage_daily', D1, 'Admin', ''),
      row('failures_daily', D1, 'ann', '', 'Ann'),
      row('failures_daily', D1, 'ghost', ''),
      row('person_sessions_daily', D1, 'Ann', 'Crew', 'Ann'),
      row('person_sessions_daily', D1, 'ghost', 'Crew'),
      row('skills_daily', D1, 'Ann', '', 'Ann'),
      row('skills_daily', D1, 'ghost', ''),
      row('person_places_daily', D1, 'Ann', 'Crew', 'Ann'),
      row('person_places_daily', D1, 'ghost', 'Crew'),
    ]);
    try {
      const ann = (await s.people.findByName('ann'))!.id;
      const read = async (table: LegacyDaily['table']) => (await s.fleet.rollupRows(table, D1, D2)).map((r) => [r.day, r.owner, Number(r.owner_id), r.group_name ?? null]);
      // The rows of a person that exists have the person's id and keep their group; the others have 0 and no group; the owner stays as the text it was, and no total changes.
      expect(await read('usage_daily')).toEqual([[D1, 'Admin', 0, ''], [D1, 'ghost', 0, ''], [D1, 'ANN', ann, 'Crew'], [D2, 'Ann', ann, 'Crew']]);
      expect(await read('failures_daily')).toEqual([[D1, 'ghost', 0, null], [D1, 'ann', ann, null]]);
      expect(await read('person_sessions_daily')).toEqual([[D1, 'ghost', 0, ''], [D1, 'Ann', ann, 'Crew']]);
      expect(await read('skills_daily')).toEqual([[D1, 'ghost', 0, null], [D1, 'Ann', ann, null]]);
      expect(await read('person_places_daily')).toEqual([[D1, 'ghost', 0, ''], [D1, 'Ann', ann, 'Crew']]);
      expect((await s.fleet.rollupRows('usage_daily', D1, D2)).reduce((n, r) => n + Number(r.cost_usd), 0)).toBe(8);
      // Deleting the person keeps the rows under the id, which no newcomer gets, and takes the group off them.
      expect((await s.people.deleteMany([ann])).map((p) => p.name)).toEqual(['Ann']);
      const again = (await s.people.createPerson('Ann', null, T0)).person.id;
      expect(again).not.toBe(ann);
      expect(await read('usage_daily')).toEqual([[D1, 'Admin', 0, ''], [D1, 'ghost', 0, ''], [D1, 'ANN', ann, ''], [D2, 'Ann', ann, '']]);
      expect((await s.fleet.rollupRows('usage_daily', D1, D2)).filter((r) => Number(r.owner_id) === again)).toEqual([]);
      // The same name, day, model and project under two ids is two rows, not a clash of keys.
      const usage = (ownerId: number, costUsd: number) => ({ day: D1, ownerId, owner: 'Ann', groupId: 0, group: '', model: 'm', project: 'p', sessions: 1, agents: 0, costUsd, unpricedSessions: 0, tokIn: 0, tokOut: 0, tokCr: 0, tokCw: 0 });
      await s.fleet.insertUsage([usage(ann, 1), usage(again, 2), usage(0, 4)]);
      expect((await s.fleet.rollupRows('usage_daily', D1, D1)).filter((r) => r.owner === 'Ann').map((r) => Number(r.cost_usd))).toEqual([4, 1, 2]);
    } finally {
      await s.close();
    }
  });
  it('gives the daily rows an older database holds the id of the group their kept name is, without regard to case or, for a group the channel format renamed, by its old name, and leaves the others with 0 and their text, when the database is upgraded (#1505)', async () => {
    const D1 = '2026-10-01';
    const D2 = '2026-10-02';
    const row = (table: LegacyDaily['table'], day: string, group: string): LegacyDaily => ({ table, day, owner: 'Ann', group, person: 'Ann' });
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      // Two groups the older database held: `Crew`, which the upgrade to the channel format lowercases, and `Front End`, which it renames to `front-end`.
      members: [{ name: 'Gus', group: 'Crew', createdAt: 1000 }, { name: 'Hal', group: 'Front End', createdAt: 1000 }],
    }, undefined, [
      row('usage_daily', D1, 'CREW'),
      row('usage_daily', D2, ''),
      row('person_sessions_daily', D1, 'Front End'),
      row('person_places_daily', D1, 'Gone'),
      row('person_places_daily', D2, 'crew'),
    ]);
    try {
      const names = await s.fleet.groupNamesById();
      const crew = names.find((g) => g.name === 'crew')!.id;
      const front = names.find((g) => g.name === 'front-end')!.id;
      expect(new Set([crew, front]).size).toBe(2);
      const read = async (table: LegacyDaily['table']) => (await s.fleet.rollupRows(table, D1, D2)).map((r) => [r.day, Number(r.group_id), r.group_name]);
      expect(await read('usage_daily')).toEqual([[D1, crew, 'CREW'], [D2, 0, '']]);
      expect(await read('person_sessions_daily')).toEqual([[D1, front, 'Front End']]);
      expect(await read('person_places_daily')).toEqual([[D1, 0, 'Gone'], [D2, crew, 'crew']]);
    } finally {
      await s.close();
    }
  });
  it('gives a person made after a row the name only, never the row, for sessions, reporters, peer rows and daily spend, and gives a person who existed before the row theirs, when the database is upgraded (#1284)', async () => {
    const D1 = '2026-10-01';
    const reporter = (key: string, owner: string): LegacyReporter => ({ key, kind: 'mod', machineId: key, machineName: `box-${key}`, owner, version: '1.0.0', firstSeenAt: T0, lastSeenAt: T0 });
    const session = (id: string, owner: string, startedAt: number): LegacySession => ({ id, name: id, model: null, costUsd: null, startedAt, owner, bound: {} });
    const message = (id: string, owner: string, from: string, to: string, seq: number): LegacyMessage => ({ id, owner, fromSession: from, toSession: to, text: id, sentAt: T0, seq });
    const row = (table: LegacyDaily['table'], owner: string, person: string): LegacyDaily => ({ table, day: D1, owner, group: 'Crew', person });
    // Ed was made before every row. Zed was made after every row: the rows name a Zed who held the name earlier and is gone, and the newcomer must not be handed them.
    const s = await o.openUpgraded(
      [req('prq_ed', T0, { owner: 'Ed' }), req('prq_zed', T0 + 1, { owner: 'Zed' })],
      [reporter('r-ed', 'Ed'), reporter('r-zed', 'Zed')],
      [session('s-ed', 'Ed', T0), session('s-zed', 'Zed', T0 + 1)],
      [message('m_ed', 'Ed', 'sa', 'sb', 1), message('m_zed', 'Zed', 'sc', 'sd', 2)],
      [{ fromKey: 'rk-a', toKey: 'rk-b', owner: 'Ed', level: 'send', paused: false }, { fromKey: 'rk-c', toKey: 'rk-d', owner: 'Zed', level: 'send', paused: false }],
      [], [], { people: ['Ed'], newcomers: ['Zed'] }, undefined,
      (['usage_daily', 'failures_daily', 'skills_daily', 'person_places_daily', 'person_sessions_daily'] as const).flatMap((t) => [row(t, 'Ed', 'Ed'), row(t, 'Zed', 'Zed')]),
    );
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const zed = (await s.people.findByName('zed'))!.id;
      expect(zed).not.toBe(ed);
      const peers = s.peers({ now: () => T0 + 10_000, flagOn: () => true, startedAt: T0 });
      // Sessions and reporters.
      expect((await s.fleet.getSession('s-ed'))!.owner_id).toBe(ed);
      expect((await s.fleet.getSession('s-zed'))!.owner_id).toBeNull();
      expect((await s.fleet.getSession('s-zed'))!.owner).toBe('Zed');
      const lookup = s.reporters.peerLookup();
      expect((await lookup.get('r-ed'))!.ownerId).toBe(ed);
      expect((await lookup.get('r-zed'))!.ownerId).toBeNull();
      expect(await lookup.ofOwner(zed)).toEqual([]);
      // Requests, messages and rights.
      expect((await peers.rights.openRequests(ed)).map((r) => r.id)).toEqual(['prq_ed']);
      expect(await peers.rights.openRequests(zed)).toEqual([]);
      expect((await peers.messages.page(ed, 'sa', 'sb', { limit: 10 })).messages.map((m) => m.id)).toEqual(['m_ed']);
      expect((await peers.messages.page(zed, 'sc', 'sd', { limit: 10 })).messages).toEqual([]);
      expect((await peers.rights.rightsOf(ed)).map((r) => r.from)).toEqual(['rk-a']);
      expect(await peers.rights.rightsOf(zed)).toEqual([]);
      // Daily spend: a row of a day before the person was made stays with nobody and loses its group.
      for (const t of ['usage_daily', 'failures_daily', 'skills_daily', 'person_places_daily', 'person_sessions_daily'] as const) {
        const rows = await s.fleet.rollupRows(t, D1, D1);
        expect(rows.map((r): [string, number] => [String(r.owner), Number(r.owner_id)]).sort(byPair), t).toEqual([['Ed', ed], ['Zed', 0]]);
        if (t !== 'failures_daily' && t !== 'skills_daily') expect(rows.filter((r) => r.owner === 'Zed').map((r) => r.group_name), t).toEqual(['']);
      }
    } finally {
      await s.close();
    }
  });
  it('reads an all-digit person name the same way in the Chat and the peer upgrades: as a name, to the person\'s id, and never as an id already (#1284)', async () => {
    const MIN = 60_000;
    // The person called "42" is not the person with id 42: ids here are 1 and 2.
    const s = await o.openUpgraded([], [], [], [], [{ fromKey: 'person:42', toKey: 'rk-a', owner: 'ed', level: 'send', paused: false }, { fromKey: 'person:7', toKey: 'rk-a', owner: 'ed', level: 'send', paused: true }], [], [], { people: ['ed', '42'] }, {
      people: [{ name: '42', createdAt: 1000 }],
      readState: [{ person: '42', thread: 'dm:person:42|sa', unread: 5 }, { person: '42', thread: 'group:42', unread: 1 }],
      flags: [{ scope: 'group:42', value: 'p' }],
    });
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const num = (await s.people.findByName('42'))!.id;
      expect(num).not.toBe(42);
      expect(num).not.toBe(ed);
      const peers = s.peers({ now: () => T0, flagOn: () => true, startedAt: T0 });
      // Peer: the end that was `person:42` is the person's id, and nothing is left under the name; `person:7` matches nobody and is kept under a key no person's equals.
      expect(await peers.rights.personLink(personKeyOf(num), 'rk-a')).toMatchObject({ level: 'send', paused: false });
      expect(await peers.rights.personLink('person:42', 'rk-a')).toBeNull();
      expect(await peers.rights.personLink('person:gone:7', 'rk-a')).toMatchObject({ paused: true });
      // Chat: the same name is the same person, in a direct message thread, a thread and a flag scope.
      const chat = s.chat({ now: () => T0 + MIN });
      expect((await chat.readState.list(num)).map((r): [string, number] => [r.thread, r.unread]).sort(byPair)).toEqual([[`dm:person:${num}|sa`, 5], [`group:${num}`, 1]]);
      expect(await chat.readState.list(42)).toEqual([]);
      expect(await chat.settings.flags(`group:${num}`)).toMatchObject({ paused: true });
      expect(await chat.settings.flags('group:42')).toMatchObject({ paused: false });
    } finally {
      await s.close();
    }
  });

  it('gives a newcomer who took a deleted person\'s name none of the defaults or link ends the earlier person left, keeps them for the person who provably owns them, and reads a name that begins gone: as a name, when the database is upgraded (#1292)', async () => {
    // Ed was made before his rows and owns them. Zed was made after every row: the rows (a right, a request, a message, defaults) name a Zed who held the name earlier and is gone. gone:x was made
    // early and has no row but a link end; nobody has the name "nobody".
    const s = await o.openUpgraded(
      [req('prq_ed', T0, { owner: 'Ed' }), req('prq_zed', T0 + 1, { owner: 'Zed' }), req('prq_amy_old', T0 + 2, { owner: 'Amy' }), req('prq_amy_new', NEWCOMER_AT + 5, { owner: 'Amy' })], [], [],
      [{ id: 'm_ed', owner: 'Ed', fromSession: 'person:ed', toSession: 'sb', text: 'ed', sentAt: T0, seq: 1 }, { id: 'm_zed', owner: 'Zed', fromSession: 'person:zed', toSession: 'sb', text: 'zed', sentAt: T0, seq: 2 }],
      [
        { fromKey: 'person:ed', toKey: 'rk-a', owner: 'Ed', level: 'send', paused: false },
        { fromKey: 'person:zed', toKey: 'rk-a', owner: 'Zed', level: 'send', paused: false },
        { fromKey: 'person:gone:x', toKey: 'rk-b', owner: 'Ed', level: 'send', paused: false },
        { fromKey: 'person:gone:y', toKey: 'rk-b', owner: 'Ed', level: 'send', paused: false },
      ],
      [], [],
      { people: ['Ed', 'gone:x'], newcomers: ['Zed', 'Amy'], ownerSettings: [{ owner: 'Ed', trust: true }, { owner: 'Zed', trust: true }, { owner: 'Amy', trust: true }, { owner: 'gone:x', trust: true }, { owner: 'Nobody', trust: true }] },
    );
    try {
      const ed = (await s.people.findByName('ed'))!.id;
      const zed = (await s.people.findByName('zed'))!.id;
      const goneX = (await s.people.findByName('gone:x'))!.id;
      const amy = (await s.people.findByName('amy'))!.id;
      const peers = s.peers({ now: () => T0 + 10_000, flagOn: () => true, startedAt: T0 });
      // Defaults: kept for the person who owns a row written since they were made, reset for a newcomer, for a person with nothing of their own, and for a name nobody has.
      expect((await peers.rights.defaults(ed)).trust).toBe(true);
      expect((await peers.rights.defaults(zed)).trust).toBe(false);
      expect((await peers.rights.defaults(goneX)).trust).toBe(false);
      // Amy owns a row written since she was made, and a row of the name older than she is shows an earlier Amy held it, so the defaults are not hers.
      expect((await peers.rights.openRequests(amy)).map((x) => x.id)).toEqual(['prq_amy_new']);
      expect((await peers.rights.defaults(amy)).trust).toBe(false);
      // Link ends in a right: Ed's is his id, the newcomer's is not handed the earlier Zed's, which stays under a key no person's equals.
      expect(await peers.rights.personLink(personKeyOf(ed), 'rk-a')).toMatchObject({ level: 'send' });
      expect(await peers.rights.personLink(personKeyOf(zed), 'rk-a')).toBeNull();
      expect(await peers.rights.personLink('person:zed', 'rk-a')).toBeNull();
      expect(await peers.rights.personLink('person:gone:zed', 'rk-a')).toMatchObject({ level: 'send' });
      // A person called gone:x is a person, the id of the person, and the stored key person:gone:x was not taken for one already rewritten; a name nobody has is kept under gone: before its whole name, so `gone:y` is never read as `y`.
      expect(await peers.rights.personLink(personKeyOf(goneX), 'rk-b')).toMatchObject({ level: 'send' });
      expect(await peers.rights.personLink('person:gone:x', 'rk-b')).toBeNull();
      expect(await peers.rights.personLink('person:gone:gone:y', 'rk-b')).toMatchObject({ level: 'send' });
      expect(await peers.rights.personLink('person:gone:y', 'rk-b')).toBeNull();
      // The ends of a message: Ed's is his id; the earlier Zed's stays under the gone key and the newcomer's conversation is empty.
      const m = peers.messages;
      expect((await m.conversation(personKeyOf(ed), 'sb')).map((x) => x.id)).toEqual(['m_ed']);
      expect(await m.conversation(personKeyOf(zed), 'sb')).toEqual([]);
      expect((await m.conversation('person:gone:zed', 'sb')).map((x) => x.id)).toEqual(['m_zed']);
    } finally {
      await s.close();
    }
  });

  it('keeps each person\'s group as a membership an older database holds only one of, with no recorded change, and adds more beside it, when the database is upgraded (#1390)', async () => {
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      members: [{ name: 'Ann', group: 'Crew', createdAt: 1000 }, { name: 'Bea', group: 'Administrators', createdAt: 2000 }, { name: 'Cy', group: null, createdAt: 3000 }, { name: 'Dee', group: 'Crew', createdAt: 4000 }],
    });
    try {
      const id = async (name: string) => (await s.people.findByName(name))!.id;
      const [ann, bea, cy, dee] = [await id('ann'), await id('bea'), await id('cy'), await id('dee')];
      const groupsOf = async (person: number) => (await s.people.groupsOfPerson(person, {})).rows.map((g) => [g.name, g.addedAt]);
      expect(await groupsOf(ann)).toEqual([['crew', 1000]]);
      expect(await groupsOf(bea)).toEqual([['administrators', 2000]]);
      expect(await groupsOf(cy)).toEqual([]);
      expect(await groupsOf(dee)).toEqual([['crew', 4000]]);
      expect(await s.people.isAdministrator(bea)).toBe(true);
      expect(await s.fleet.groupOfOwner(ann)).toBe('crew');
      expect((await s.people.membershipChanges({})).total).toBe(0);
      // The group that was there stays the one used where one is needed, whatever is added after it.
      const early = await s.people.createGroup('Aaa', T0);
      expect(await s.people.addToGroup(ann, early.id, T0)).toMatchObject({ changed: true });
      expect(await groupsOf(ann)).toEqual([['aaa', T0], ['crew', 1000]]);
      expect(await s.fleet.groupOfOwner(ann)).toBe('crew');
    } finally {
      await s.close();
    }
  });

  it('converts each group\'s name to the channel format, finds the built-in group by its flag, tells every Admin which were renamed and logs each, when the database is upgraded (#1504)', async () => {
    const long = 'Abcdefghij Abcdefghij Abcdefghij Abcdefghij xyz';
    const groups = ['Red Team', 'red-team', 'Gold Team', 'Gold-Team', 'Ops', long, 'Q&A Team!', '\u65E5\u672C\u8A9E'];
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      members: [{ name: 'Bea', group: 'Administrators', createdAt: 100 }, ...groups.map((group, i) => ({ name: `m${i}`, group, createdAt: 1000 + i }))],
    }, { channels: [{ name: 'ops', createdBy: 'Ed', createdByName: 'Ed', createdAt: 500 }] });
    try {
      const all = await s.people.allGroups();
      // A name with spaces and capitals, a name that clashes after conversion, a name that clashes with a public channel, and a name over 40 characters.
      expect(all.map((g) => g.name)).toEqual([
        'administrators', 'abcdefghij-abcdefghij-abcdefghij-abcdefg'.slice(0, 40), 'gold-team', 'gold-team-2', 'group-2', 'ops-2', 'qa-team', 'red-team', 'red-team-2',
      ].sort((a, b) => (a < b ? -1 : 1)));
      const idOf = (name: string) => all.find((g) => g.name === name)!.id;
      expect(all.find((g) => g.name.startsWith('abcdefghij'))!.name).toHaveLength(40);
      // The built-in group is the one the flag marks, and its member still opens Admin.
      expect(all.filter((g) => g.builtIn).map((g) => g.name)).toEqual(['administrators']);
      expect(await s.people.administratorsGroupId()).toBe(idOf('administrators'));
      expect(await s.people.isAdministrator((await s.people.findByName('bea'))!.id)).toBe(true);
      // The group that already fit kept its name, so the one converted into it took the next.
      const renames = await s.people.groupRenames();
      expect(renames.map((r) => [r.from, r.to])).toEqual([
        ['Administrators', 'administrators'], ['Red Team', 'red-team-2'], ['Gold Team', 'gold-team'], ['Gold-Team', 'gold-team-2'], ['Ops', 'ops-2'],
        [long, 'abcdefghij-abcdefghij-abcdefghij-abcdefg'], ['Q&A Team!', 'qa-team'], ['\u65E5\u672C\u8A9E', 'group-2'],
      ]);
      expect(renames.map((r) => r.seq)).toEqual([...renames.map((r) => r.seq)].sort((a, b) => a - b));
      expect(new Set(renames.map((r) => r.groupId)).size).toBe(8);
      expect(renames.every((r) => r.t > 0)).toBe(true);
      // Each rename is in the Admin log, by the upgrade, with no one's text.
      const log = (await s.people.listLog({ pageSize: 50 })).rows.filter((l) => l.kind === 'group_renamed');
      const byRow = (a: (string | null)[], b: (string | null)[]): number => a.join('\n').localeCompare(b.join('\n'));
      expect(log.map((l) => [l.actor, l.source, l.detail]).sort(byRow)).toEqual(renames.map((r) => ['Podium upgrade', 'upgrade', `Renamed the group ${r.from} to ${r.to}, so it follows the channel naming format`]).sort(byRow));
      // Memberships stay with their groups, and the converted names are free of nothing: a name now taken is refused, and the public channel keeps its own.
      expect((await s.people.groupsOfPerson((await s.people.findByName('m0'))!.id, {})).rows.map((g) => g.name)).toEqual(['red-team-2']);
      await expect(s.people.createGroup('Gold-Team', T0)).rejects.toThrow('That group already exists');
      await expect(s.people.createGroup('Ops', T0)).rejects.toThrow('There is already a channel named ops.');
      expect((await s.chat({ now: () => T0 }).channels.list()).map((c) => c.name)).toEqual(['ops']);
    } finally {
      await s.close();
    }
  });

  it('converts nothing and tells no one on a database that holds no one and no group but the built-in one, and keeps it named administrators (#1504)', async () => {
    const s = await o.openUpgraded([]);
    try {
      expect((await s.people.allGroups()).map((g) => [g.name, g.builtIn])).toEqual([['administrators', true]]);
      expect(await s.people.groupRenames()).toEqual([]);
      expect((await s.people.listLog({ pageSize: 50 })).rows.filter((l) => l.kind === 'group_renamed')).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('gives every group of two or more members a channel under its own id, made when its second member was added, and none to a group of one, when the database is upgraded (#1486)', async () => {
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      members: [
        { name: 'Bea', group: 'Administrators', createdAt: 50 }, { name: 'Cal', group: 'Administrators', createdAt: 60 },
        { name: 'a1', group: 'Duo Team', createdAt: 1000 }, { name: 'a2', group: 'Duo Team', createdAt: 2000 },
        { name: 'b1', group: 'Trio', createdAt: 1500 }, { name: 'b2', group: 'Trio', createdAt: 3000 }, { name: 'b3', group: 'Trio', createdAt: 2500 },
        { name: 'c1', group: 'Solo', createdAt: 100 },
        // A revoked person does not count toward the two (#1486): this group has one current member, and the next has two once the revoked one is left out.
        { name: 'd1', group: 'Half', createdAt: 100 }, { name: 'd2', group: 'Half', createdAt: 200, revoked: true },
        { name: 'e1', group: 'Most', createdAt: 100 }, { name: 'e2', group: 'Most', createdAt: 150, revoked: true }, { name: 'e3', group: 'Most', createdAt: 400 },
      ],
    });
    try {
      const gc = s.chat({ now: () => T0 }).groupChannels;
      const groups = await s.people.allGroups();
      const idOf = (name: string): number => groups.find((g) => g.name === name)!.id;
      expect(groups.map((g) => g.name)).toEqual(['administrators', 'duo-team', 'half', 'most', 'solo', 'trio']);
      expect(await gc.get(idOf('half'))).toBeNull();
      expect(await gc.get(idOf('most'))).toMatchObject({ id: idOf('most'), createdAt: 400 });
      // One id for the group and its channel; the channel is named as the group is after the names were converted.
      expect(await gc.get(idOf('duo-team'))).toEqual({ id: idOf('duo-team'), name: 'duo-team', createdAt: 2000, unarchivedAt: null });
      expect(await gc.get(idOf('trio'))).toEqual({ id: idOf('trio'), name: 'trio', createdAt: 2500, unarchivedAt: null });
      expect(await gc.get(idOf('administrators'))).toMatchObject({ name: 'administrators', createdAt: 60 });
      expect(await gc.get(idOf('solo'))).toBeNull();
      const a1 = (await s.people.findByName('a1'))!;
      const c1 = (await s.people.findByName('c1'))!;
      expect((await gc.listFor(a1.id)).map((c) => c.name)).toEqual(['duo-team']);
      expect(await gc.listFor(c1.id)).toEqual([]);
      // The channels are empty, and the members read and write at once; the membership of an older database has no lines.
      expect(await gc.page(idOf('duo-team'), a1.id, { limit: 50 })).toEqual({ items: [], older: null });
      expect(await gc.post(idOf('duo-team'), { authorKind: 'person', authorRef: 'a1', authorName: 'a1', authorId: a1.id, text: 'first' })).toMatchObject({ text: 'first', authorId: a1.id });
      // The upgrade made the table of who is told empty (#1488): a membership an older database holds is owed to nobody, and no line it had is lost.
      for (const name of ['a1', 'b1', 'c1', 'e3']) expect(await s.people.groupNoticesOwed((await s.people.findByName(name))!.id), name).toEqual([]);
      expect((await s.people.membershipChanges({ pageSize: 100 })).total).toBe(0);
      // A group of one that gets a second member now has its channel from then on, and its members are told of it.
      const a2 = (await s.people.findByName('a2'))!;
      await s.people.addToGroup(a2.id, idOf('solo'), T0 + 5);
      expect(await gc.get(idOf('solo'))).toMatchObject({ id: idOf('solo'), createdAt: T0 + 5 });
      expect((await s.people.groupNoticesOwed(c1.id)).map((n) => [n.action, n.groupName, n.personName, n.kind, n.severity])).toEqual([['added', 'solo', 'a2', 'member', 'info']]);
      expect((await s.people.groupNoticesOwed(a2.id)).map((n) => n.kind)).toEqual(['member']);
      expect(await s.people.acknowledgeGroupNotice((await s.people.groupNoticesOwed(c1.id))[0]!.changeId, c1.id, T0 + 6)).toBe(true);
      expect(await s.people.groupNoticesOwed(c1.id)).toEqual([]);
      // The upgraded group is archived and unarchived as any other.
      expect((await s.people.deleteGroup(idOf('trio'), T0 + 10))!.map((p) => p.name)).toEqual(['b1', 'b2', 'b3']);
      expect(await gc.get(idOf('trio'))).toBeNull();
      expect(await s.people.unarchiveGroup(idOf('trio'), T0 + 11)).toEqual({ id: idOf('trio'), name: 'trio' });
    } finally {
      await s.close();
    }
  });

  it('gives the Administrators group a channel whatever the number of Admins it holds, made once and kept, when the database is upgraded (#1493)', async () => {
    for (const members of [[], [{ name: 'Bea', group: 'Administrators', createdAt: 50 }]]) {
      const s = await o.openUpgraded([], [], [], [], [], [], [], { members });
      try {
        const gc = s.chat({ now: () => T0 }).groupChannels;
        const admins = (await s.people.administratorsGroupId())!;
        const row = (await s.people.listGroups({})).rows.find((g) => g.id === admins)!;
        expect(row).toMatchObject({ name: 'administrators', builtIn: true, hasChannel: true });
        // The channel is the group's own, made when the group was, and it is still found by id.
        expect(await gc.get(admins)).toEqual({ id: admins, name: 'administrators', createdAt: row.createdAt, unarchivedAt: null });
        // The Admin of an older database reads it at once; a person who is in no group does not.
        for (const m of members) expect(await gc.page(admins, (await s.people.findByName(m.name))!.id, { limit: 50 })).toEqual({ items: [], older: null });
        // A second Admin does not make a second channel.
        const second = (await s.people.createPerson('Cal', [admins], T0 + 5)).person;
        expect(await gc.get(admins)).toMatchObject({ createdAt: row.createdAt });
        expect((await gc.listFor(second.id)).map((c) => c.id)).toEqual([admins]);
      } finally {
        await s.close();
      }
    }
  });

  it('leaves the groups, channels and lines an older database holds as they were, with no request to delete one for good, and lets an archived group be requested, answered and deleted, when the database is upgraded (#1496)', async () => {
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      members: [
        { name: 'Bea', group: 'Administrators', createdAt: 50 }, { name: 'Cal', group: 'Administrators', createdAt: 60 },
        { name: 'a1', group: 'Duo Team', createdAt: 1000 }, { name: 'a2', group: 'Duo Team', createdAt: 2000 },
        { name: 'c1', group: 'Solo', createdAt: 100 },
      ],
    });
    try {
      const gc = s.chat({ now: () => T0 }).groupChannels;
      const groups = await s.people.allGroups();
      const idOf = (name: string): number => groups.find((g) => g.name === name)!.id;
      const [bea, cal] = [(await s.people.findByName('Bea'))!, (await s.people.findByName('Cal'))!];
      const duo = idOf('duo-team');
      // The new tables hold nothing: no group has a request, and no group is marked deleted or has lost anything.
      for (const g of groups) expect(await s.people.getChannelDelete(g.id), g.name).toBeNull();
      expect((await s.people.listArchivedChannels({})).total).toBe(0);
      expect(await gc.get(duo)).toMatchObject({ id: duo, name: 'duo-team' });
      expect((await s.people.membersOfGroup(duo, {})).rows.map((m) => m.name)).toEqual(['a1', 'a2']);
      // A live group is refused, then the group is archived, and archive and unarchive work as they did.
      await expect(s.people.requestChannelDelete(duo, bea.id, T0 + 1)).rejects.toMatchObject({ code: 'not_archived' });
      expect((await s.people.deleteGroup(duo, T0 + 2))!.map((p) => p.name)).toEqual(['a1', 'a2']);
      expect((await s.people.listArchivedChannels({})).rows.map((r) => [r.id, r.group, r.request])).toEqual([[duo, 'duo-team', null]]);
      expect(await s.people.unarchiveGroup(duo, T0 + 3)).toEqual({ id: duo, name: 'duo-team' });
      // Archived again, two Admins are asked: the asker's approval counts, and the other's makes the delete, leaving the id and the group of one that was not touched.
      await s.people.deleteGroup(duo, T0 + 4);
      expect(await s.people.requestChannelDelete(duo, bea.id, T0 + 5)).toEqual({ state: 'open', approved: 1, of: 2, name: 'duo-team' });
      expect((await s.people.groupNoticesOwed(cal.id)).filter((n) => n.action === 'delete_requested').map((n) => [n.groupName, n.byName, n.detail])).toEqual([['duo-team', 'Bea', { approved: 1, of: 2, admins: 2, expiresAt: T0 + 5 + 7 * 86_400_000 }]]);
      expect(await s.people.answerChannelDelete(duo, cal.id, 'approve', T0 + 6)).toEqual({ state: 'deleted', approved: 2, of: 2, name: 'duo-team' });
      expect(await s.people.getGroup(duo)).toBeUndefined();
      expect(await gc.get(duo)).toBeNull();
      expect((await s.people.allGroups()).map((g) => g.name)).toEqual(['administrators', 'solo']);
      expect(await gc.get(idOf('solo'))).toBeNull();
      expect((await s.people.findByName('c1'))!.name).toBe('c1');
    } finally {
      await s.close();
    }
  });

  it('keeps every message of a conversation an older database holds, with no delivery, and takes who a later message is for beside them, when the database is upgraded (#1282)', async () => {
    const CID = 'cnv_00000000_aaaaaaaaaaaaaaaaaaaaaaaa';
    const s = await o.openUpgraded([], [], [], [], [], [], [], { people: ['ed'] }, {
      conversations: [{
        id: CID,
        members: [{ kind: 'person', ref: '1', name: 'Ed' }, { kind: 'agent', ref: 'sess-tester', name: 'Tester' }, { kind: 'agent', ref: 'sess-notes', name: 'infra-notes' }],
        messages: [
          { id: 'cmg_00000000_000000000000000000000001', authorKind: 'person', authorRef: '1', authorName: 'Ed', authorId: 1, text: 'before', at: T0 },
          { id: 'cmg_00000000_000000000000000000000002', authorKind: 'agent', authorRef: 'sess-tester', authorName: 'Tester', authorId: null, text: 'an answer', at: T0 + 1 },
        ],
      }],
    });
    try {
      const c = s.chat({ now: () => T0 + 1000 }).conversations;
      const old = await c.page(CID, { limit: 50 });
      expect(old.messages.map((m) => [m.text, m.deliveries])).toEqual([['before', []], ['an answer', []]]);
      // The stored `updated_at` went in a later step (#1296): a message an older database holds reads the time it was made, as it stored.
      expect(old.messages.map((m) => [m.createdAt, m.updatedAt])).toEqual([[T0, T0], [T0 + 1, T0 + 1]]);
      const next = await c.post(CID, { authorKind: 'person', authorRef: '1', authorName: 'Ed', authorId: 1, text: 'after', targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] }, T0 + 10);
      expect(next?.deliveries).toEqual([{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true, state: 'queued', stateAt: T0 + 10 }]);
      expect((await c.page(CID, { limit: 50 })).messages.map((m) => [m.text, m.deliveries.length])).toEqual([['before', 0], ['an answer', 0], ['after', 1]]);
    } finally {
      await s.close();
    }
  });
  it('reads every message an older database holds in a channel, a group, a conversation and a direct message as one of the main chat, with no thread, and takes a reply beside them, when the database is upgraded (#1608)', async () => {
    const CID = 'cnv_00000000_bbbbbbbbbbbbbbbbbbbbbbbb';
    const old = (id: string, createdAt: number, seq: number, text: string, over: Partial<LegacyPublicMessage> = {}): LegacyPublicMessage => ({ id, authorKind: 'person', authorRef: 'ed', authorName: 'Ed', text, createdAt, mentionsJson: '[]', seq, ...over });
    const wrote = (id: string, seq: number, text: string): LegacyMessage => ({ id, owner: 'ed', fromSession: 'person:ed', toSession: 'sb', text, sentAt: T0 + seq, seq, written: { author: 'person', fromName: 'Ed', state: 'ready', person: 'Ed' } });
    const s = await o.openUpgraded([], [], [], [wrote('dlv_one', 1, 'direct one'), wrote('dlv_two', 2, 'direct two')], [], [], [
      old('pub_00000000_a', T0, 1, 'public one'), old('pub_00000000_b', T0 + 1, 2, 'public two'),
      old('grp_00000000_a', T0, 1, 'group one', { group: { owner: 'ed', groupId: 'g1' } }), old('grp_00000000_b', T0 + 1, 2, 'group two', { group: { owner: 'ed', groupId: 'g1' } }),
    ], { people: ['ed'] }, {
      conversations: [{
        id: CID,
        members: [{ kind: 'person', ref: '1', name: 'Ed' }, { kind: 'agent', ref: 'sess-tester', name: 'Tester' }],
        messages: [
          { id: 'cmg_00000000_000000000000000000000001', authorKind: 'person', authorRef: '1', authorName: 'Ed', authorId: 1, text: 'convo one', at: T0 },
          { id: 'cmg_00000000_000000000000000000000002', authorKind: 'agent', authorRef: 'sess-tester', authorName: 'Tester', authorId: null, text: 'convo two', at: T0 + 1 },
        ],
      }],
    });
    try {
      const chat = s.chat({ now: () => T0 + 1000 });
      const ed = (await s.people.findByName('ed'))!.id;
      const g = { ownerId: ed };
      const author = { authorKind: 'person' as const, authorRef: 'ed', authorName: 'Ed', authorId: ed };
      // Each row reads as a message of the main chat, still pages, counts and is found by id, and no thread has a reply yet.
      const pub = await chat.public.page('general', { limit: 10 });
      const grp = await chat.group.page(g, { limit: 10 });
      expect(pub.messages.map((m) => [m.text, m.threadOf])).toEqual([['public one', null], ['public two', null]]);
      expect(grp.messages.map((m) => [m.text, m.threadOf])).toEqual([['group one', null], ['group two', null]]);
      expect([await chat.public.count('general'), await chat.group.count(g)]).toEqual([2, 2]);
      expect((await chat.public.getMessage('general', 'pub_00000000_a'))?.threadOf).toBeNull();
      expect(await chat.public.replyCounts('general', ['pub_00000000_a', 'pub_00000000_b'])).toEqual({});
      expect(await chat.public.threadPage('general', 'pub_00000000_a', { limit: 10 })).toEqual({ messages: [], older: null, total: 0 });
      const convo = await chat.conversations.page(CID, { limit: 10 });
      expect(convo.messages.map((m) => [m.text, m.threadOf])).toEqual([['convo one', null], ['convo two', null]]);
      expect((await chat.conversations.get(CID))?.messages).toBe(2);
      const m = s.peers({ now: () => T0 + 100, flagOn: () => true, startedAt: T0 }).messages;
      const direct = await m.conversation(personKeyOf(ed), 'sb');
      expect(direct.map((x) => [x.id, x.threadOf])).toEqual([['dlv_one', null], ['dlv_two', null]]);
      expect((await m.page(ed, personKeyOf(ed), 'sb', { limit: 10 })).messages.map((x) => x.id)).toEqual(['dlv_one', 'dlv_two']);
      expect(await m.replyCounts(ed, personKeyOf(ed), 'sb', ['dlv_one', 'dlv_two'])).toEqual({});
      // A reply posted after the upgrade is in the thread of an old root and not on the page, in every audience.
      const reply = await chat.public.post('general', { ...author, text: 'public reply', threadOf: 'pub_00000000_a' });
      expect(reply.threadOf).toBe('pub_00000000_a');
      expect((await chat.public.page('general', { limit: 10 })).messages.map((x) => x.text)).toEqual(['public one', 'public two']);
      expect((await chat.public.threadPage('general', 'pub_00000000_a', { limit: 10 })).messages.map((x) => x.text)).toEqual(['public reply']);
      await chat.group.post(g, { ...author, text: 'group reply', threadOf: 'grp_00000000_a' });
      expect((await chat.group.threadPage(g, 'grp_00000000_a', { limit: 10 })).total).toBe(1);
      expect(await chat.group.count(g)).toBe(2);
      await chat.conversations.post(CID, { ...author, authorRef: '1', authorId: 1, text: 'convo reply', threadOf: 'cmg_00000000_000000000000000000000001' }, T0 + 10);
      expect((await chat.conversations.threadPage(CID, 'cmg_00000000_000000000000000000000001', { limit: 10 })).total).toBe(1);
      expect((await chat.conversations.page(CID, { limit: 10 })).messages.map((x) => x.text)).toEqual(['convo one', 'convo two']);
      // A group channel made after the upgrade has the column too (its table is made by an earlier step and widened by this one).
      const crew = await s.people.createGroup('crew', T0);
      const ann = (await s.people.createPerson('ann', [crew.id], T0 + 1)).person;
      await s.people.createPerson('bob', [crew.id], T0 + 2);
      const root = (await chat.groupChannels.post(crew.id, { authorKind: 'person', authorRef: 'ann', authorName: 'ann', authorId: ann.id, text: 'channel root' }))!;
      await chat.groupChannels.post(crew.id, { authorKind: 'person', authorRef: 'ann', authorName: 'ann', authorId: ann.id, text: 'channel reply', threadOf: root.id });
      expect(root.threadOf).toBeNull();
      expect((await chat.groupChannels.threadPage(crew.id, ann.id, root.id, { limit: 10 }))?.total).toBe(1);
    } finally {
      await s.close();
    }
  });

  it('keeps the requests for a project\'s memories an older database holds, with the new fields empty, and works on them as on new ones, when the database is upgraded (#1404)', async () => {
    const proposal = JSON.stringify({ type: 'project', name: 'From before', description: 'd', body: 'an old proposal', tags: [], resources: [] });
    const row = (id: string, state: string, createdAt: number, decidedAt: number | null) => ({ id, action: 'add', memoryId: null, projectId: 7, requesterId: 5, requesterName: 'sam', baseVersion: null, contentJson: state === 'open' ? proposal : null, state, createdAt, decidedAt, decidedBy: decidedAt === null ? null : 'person:1' });
    const s = await o.openUpgraded([], [], [], [], [], [], [], { brainRequests: [row('r-open', 'open', T0, null), row('r-approved', 'approved', T0 + 1, T0 + 5), row('r-rejected', 'rejected', T0 + 2, T0 + 6)] });
    try {
      const listed = await s.brain.listRequests({ projectId: 7 }, undefined, { withContent: true });
      expect(listed.rows.map((r) => [r.id, r.state, r.sourceMemory, r.targetMemory, r.linkKind, r.outcomeSeenAt])).toEqual([['r-rejected', 'rejected', null, null, null, null], ['r-approved', 'approved', null, null, null, null], ['r-open', 'open', null, null, null, null]]);
      expect(listed.rows[2]!.content).toMatchObject({ body: 'an old proposal' });
      // A request an older database rejected has no reason, which a new rejection requires.
      expect(listed.rows.map((r) => r.decisionReason)).toEqual([null, null, null]);
      expect(listed.rows.map((r) => r.requestReason)).toEqual([null, null, null]);
      expect(listed.rows.map((r) => [r.memoryName, r.requestedByAgent, r.requestedByAgentName, r.decidedByAgent, r.decidedByAgentName])).toEqual([[null, null, null, null, null], [null, null, null, null, null], [null, null, null, null, null]]);
      // The two that ended are outcomes their requester has not seen, the later decided first, and one is seen.
      expect((await s.brain.unseenOutcomes(5)).rows.map((r) => r.id)).toEqual(['r-rejected', 'r-approved']);
      expect(await s.brain.markOutcomeSeen('r-approved', 5, T0 + 10)).toMatchObject({ outcomeSeenAt: T0 + 10 });
      expect((await s.brain.unseenOutcomes(5)).rows.map((r) => r.id)).toEqual(['r-rejected']);
      // The open one is approved as a new request is, and what it made is flagged by people, hidden at three.
      const decided = await s.brain.decideRequest('r-open', 'approved', { kind: 'person', id: '1', name: 'Root' }, T0 + 11);
      expect(decided).toMatchObject({ state: 'approved', applied: { kind: 'project', projectId: 7, current: { content: { body: 'an old proposal' } } } });
      const id = decided.applied!.id;
      for (const name of ['a', 'b', 'c']) await s.brain.flag(id, (await s.people.createPerson(name, [], T0)).person.id, T0 + 12);
      expect(await s.brain.isHidden(id)).toBe(true);
      expect(await s.brain.flaggerCount(id)).toBe(3);
    } finally {
      await s.close();
    }
  });
  it('fills the record of what a session was shown from the memory log an older database holds, under each memory\'s project, and keeps it working, when the database is upgraded (#1406)', async () => {
    const own = { ownerId: 5, projectId: null };
    const log = (t: number, act: string, sessionId: string | null, memoryId: string | null, projectId: number | null, loaded: string[] | null = null) => ({ t, act, memoryId, projectId, sessionId, loaded });
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      brainLog: {
        memories: [{ id: 'm-a', kind: 'project', ownerId: null, projectId: 7 }, { id: 'm-b', kind: 'project', ownerId: null, projectId: 8 }, { id: 'm-own', kind: 'personal', ...own }],
        log: [
          log(T0, 'open', 's1', 'm-a', 7), log(T0 + 1, 'open', 's1', 'm-a', 7), log(T0 + 2, 'open', 's1', 'm-own', null),
          log(T0 + 3, 'session-load', 's1', null, 7, ['m-a', 'm-b', 'm-own', 'gone']), log(T0 + 4, 'search', 's2', null, 7, ['m-b']),
          log(T0 + 5, 'search', 's3', null, 7, []), log(T0 + 6, 'open', null, 'm-a', 7), log(T0 + 7, 'create', 's4', 'm-a', 7),
        ],
      },
    });
    try {
      // An open and a load or a search that named a project memory are in the record, once for each memory, under the memory's project; a person's own memory, an id that is no memory and a row of no session are not.
      expect(await s.brain.projectsShown('s1')).toEqual([{ projectId: 7, memories: 1 }, { projectId: 8, memories: 1 }]);
      expect(await s.brain.projectsShown('s2')).toEqual([{ projectId: 8, memories: 1 }]);
      for (const none of ['s3', 's4', 'nobody']) expect(await s.brain.projectsShown(none)).toEqual([]);
      // It goes on as a record that was made new.
      expect(await s.brain.recordShown([{ sessionId: 's2', t: T0 + 10, items: [{ id: 'm-a', projectId: 7 }, { id: 'm-b', projectId: 8 }] }])).toBe(2);
      expect(await s.brain.projectsShown('s2')).toEqual([{ projectId: 7, memories: 1 }, { projectId: 8, memories: 1 }]);
    } finally {
      await s.close();
    }
  });
  it("names each row of the memory log an older database holds by its memory's current name, leaves the rows of a memory with no text and of no memory without one, and writes new ones, when the database is upgraded (#1680)", async () => {
    const log = (t: number, act: string, memoryId: string | null) => ({ t, act, memoryId, projectId: 7, sessionId: null, loaded: null });
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      brainLog: {
        memories: [{ id: 'm-a', kind: 'project', ownerId: null, projectId: 7, name: 'Tabs rule' }, { id: 'm-gone', kind: 'project', ownerId: null, projectId: 7 }],
        log: [log(T0, 'open', 'm-a'), log(T0 + 1, 'open', 'm-gone'), log(T0 + 2, 'request', null), log(T0 + 3, 'open', 'never-was')],
      },
    });
    try {
      const rows = (await s.brain.projectLog(7)).rows;
      expect(rows.map((r) => [r.memoryId, r.memoryName])).toEqual([['never-was', undefined], [null, undefined], ['m-gone', undefined], ['m-a', 'Tabs rule']]);
      await s.brain.appendLog([{ t: T0 + 4, act: 'change', memoryId: 'm-a', ownerId: null, projectId: 7, personId: null, agentId: null, agentName: null, sessionId: null, loaded: null, memoryName: 'Spaces rule', version: 2 }]);
      expect((await s.brain.projectLog(7)).rows[0]).toMatchObject({ memoryName: 'Spaces rule', version: 2 });
    } finally {
      await s.close();
    }
  });
  it('keeps who asked on every memory a request made, from its first version or else from the request, and on none where both are gone, when the database is upgraded (#1738)', async () => {
    const memory = (id: string, writtenBy: string, askedBy?: string) => ({ id, kind: 'project' as const, ownerId: null, projectId: 7, name: id, writtenBy, ...(askedBy === undefined ? {} : { askedBy }) });
    const request = (id: string, requesterId: number) => ({ id, action: 'add', memoryId: null, projectId: 7, requesterId, requesterName: 'sam', baseVersion: null, contentJson: null, state: 'approved', createdAt: T0, decidedAt: T0 + 1, decidedBy: 'person:1' });
    const s = await o.openUpgraded([], [], [], [], [], [], [], {
      brainLog: {
        memories: [memory('m-version', 'request:r-gone', 'person:5'), memory('m-request', 'request:r-kept'), memory('m-lost', 'request:r-swept'), memory('m-agent', 'agent:1'), memory('m-other', 'request:r-other')],
        log: [],
      },
      brainRequests: [request('r-kept', 5), request('r-other', 6)],
    });
    try {
      for (const id of ['m-version', 'm-request', 'm-lost', 'm-agent', 'm-other']) {
        const content = { type: 'project' as const, name: id, description: 'd', body: 'b2', tags: ['lint'], resources: [] };
        await s.brain.saveMemory(id, { version: `v-${id}`, content, author: { kind: 'agent', id: '1', name: 'w' } }, T0 + 2);
      }
      const reader = { personId: 5, projectId: null, memberOf: [7], maintainerOf: [7], console: true };
      expect((await s.brain.ownTagged(reader, 'lint')).map((m) => m.id)).toEqual(['m-request', 'm-version']);
      expect((await s.brain.ownTagged({ ...reader, personId: 6 }, 'lint')).map((m) => m.id)).toEqual(['m-other']);
    } finally {
      await s.close();
    }
  });
  it('makes the table of asks to maintain, empty and working, beside the requests an older database holds, when the database is upgraded (#1404)', async () => {
    const s = await o.openUpgraded([], [], [], [], [], [], [], { brainRequests: [{ id: 'r-1', action: 'add', memoryId: null, projectId: 7, requesterId: 5, requesterName: 'sam', baseVersion: null, contentJson: null, state: 'approved', createdAt: T0, decidedAt: T0 + 1, decidedBy: 'person:1' }] });
    try {
      const p = await s.projects.create('shop', T0);
      const crew = await s.people.createGroup('crew', T0);
      const ann = (await s.people.createPerson('ann', [crew.id], T0)).person;
      await s.projects.assignGroup(p.id, crew.id, T0, { id: 1, name: 'Root' });
      expect(await s.projects.openAsks(p.id)).toEqual([]);
      expect(await s.projects.askToMaintain(p.id, ann.id, T0 + 1)).toMatchObject({ madeWhenNoMaintainer: true, endedAt: null });
      await s.projects.appoint(p.id, ann.id, T0 + 2, { id: 1, name: 'Root' });
      expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ howEnded: 'appointed' });
      // The upgraded request is still read.
      expect((await s.brain.getRequest('r-1'))).toMatchObject({ state: 'approved', decisionReason: null });
    } finally {
      await s.close();
    }
  });
  it('makes the table of project notices, empty and working, with the requests an older database holds, when the database is upgraded (#1404)', async () => {
    const s = await o.openUpgraded([], [], [], [], [], [], [], { brainRequests: [{ id: 'r-1', action: 'add', memoryId: null, projectId: 7, requesterId: 5, requesterName: 'sam', baseVersion: null, contentJson: null, state: 'rejected', createdAt: T0, decidedAt: T0 + 1, decidedBy: 'agent:9' }] });
    try {
      const p = await s.projects.create('shop', T0);
      const ann = (await s.people.createPerson('ann', [], T0)).person;
      expect(await s.brain.projectNoticesOwed(ann.id, T0)).toEqual([]);
      expect(await s.brain.raiseProjectNotice({ personIds: [ann.id], projectId: p.id, kind: 'flag', severity: 'info', head: 'Bo flagged a memory.', rest: 'Tabs rule.', key: 'k' }, T0 + 1)).toHaveLength(1);
      expect(await s.brain.sweepProjectNotices(T0 + 2)).toBe(0);
      // A request from before keeps no agent and no name, and a decision made by an agent before had no name for it.
      expect(await s.brain.getRequest('r-1')).toMatchObject({ decidedBy: 'agent:9', decidedByAgent: null, decidedByAgentName: null, memoryName: null, requestedByAgent: null });
    } finally {
      await s.close();
    }
  });
}
