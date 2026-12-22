// Test support for the upgrade contract (#892): a SQLite file at the schema before peer requests had an insertion number (migration 25), reporters a name (27) and sessions a harness (28) and peer messages an author (31), a person's link the one who paused it (32),
// holding the given requests and messages in the order given. Opening it as a storage then runs migrations 26 to 32 on rows that exist.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from './db.js';
import { nameKey } from '../rows.js';
import { openSqliteStorage } from './index.js';
import { LEGACY_RIGHT_AT, legacyDailyInsert, NEWCOMER_AT, type LegacyAdminRead, type LegacyChat, type LegacyDaily, type LegacyExtras, type LegacyMessage, type LegacyPublicMessage, type LegacyReporter, type LegacyRequest, type LegacyRight, type LegacySession } from '../contractUpgrade.js';
import type { Storage } from '../types.js';

/** The caller removes `dir` once the storage is closed. */
export function openUpgradedSqlite(rows: LegacyRequest[], reporters: LegacyReporter[] = [], sessions: LegacySession[] = [], messages: LegacyMessage[] = [], rights: LegacyRight[] = [], adminReads: LegacyAdminRead[] = [], publicMessages: LegacyPublicMessage[] = [], extras: LegacyExtras = {}, chat?: LegacyChat, daily: LegacyDaily[] = []): { storage: Storage; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'podium-upgrade-'));
  const file = path.join(dir, 'podium.sqlite');
  const old = openDb(file, 25);
  // The people this older database holds (#1284), in order, so an owner's name can be matched to one when the upgrade binds rows to ids, and the owner defaults it kept under a name.
  const insertPerson = old.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, 1000)');
  for (const name of extras.people ?? []) insertPerson.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64));
  const insertNewcomer = old.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const name of extras.newcomers ?? []) insertNewcomer.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64), NEWCOMER_AT);
  const insertSetting = old.prepare("INSERT INTO peer_owner_settings (owner_lower, trust, on_request, new_send, limits_json) VALUES (?, ?, 'ask', 'ask', NULL)");
  for (const x of extras.ownerSettings ?? []) insertSetting.run(nameKey(x.owner), Number(x.trust));
  const insert = old.prepare(
    `INSERT INTO peer_requests (id, owner, kind, from_key, to_key, level, reason, by, from_session, message_id, created_at, closed_at, outcome)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  );
  for (const r of rows) insert.run(r.id, r.owner, r.kind, r.fromKey, r.toKey, r.level, r.reason, r.by, r.fromSession, r.createdAt, r.closedAt, r.outcome);
  const insertReporter = old.prepare(
    `INSERT INTO reporters (key, kind, machine_id, machine_name, owner, reporter_version, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const link = old.prepare('INSERT INTO reporter_sessions (reporter_key, session_id) VALUES (?, ?)');
  for (const r of reporters.filter((x) => !x.bound)) {
    insertReporter.run(r.key, r.kind, r.machineId, r.machineName, r.owner, r.version, r.firstSeenAt, r.lastSeenAt);
    for (const id of r.sessionIds ?? []) link.run(r.key, id);
  }
  const insertSession = old.prepare(
    `INSERT INTO sessions (id, name, status, started_at, last_seen_at, cwd, model, cost_usd, tok_in, tok_out, tok_cr, tok_cw) VALUES (?, ?, 'done', ?, ?, '/w', ?, ?, 0, 0, 0, 0)`,
  );
  const insertAgent = old.prepare(`INSERT INTO agents (session_id, id, kind, type, description, status, started_at) VALUES (?, ?, 'subagent', 'Explore', 'look', 'done', ?)`);
  for (const x of sessions.filter((s) => !s.bound)) {
    insertSession.run(x.id, x.name, x.startedAt, x.startedAt, x.model, x.costUsd);
    if (x.agent) insertAgent.run(x.id, x.agent, x.startedAt);
  }
  const insertMessage = old.prepare(
    `INSERT INTO peer_messages (id, owner, link, from_key, to_key, from_session, to_session, from_name, from_machine, to_name, to_machine, text, sent_at, state, state_at, why, approved, handed, seq)
     VALUES (?, ?, 'ka|kb', 'ka', 'kb', ?, ?, 'alpha', 'box-a', 'beta', 'box-b', ?, ?, 'delivered', ?, NULL, 0, 1, ?)`,
  );
  for (const x of messages.filter((m) => !m.written)) insertMessage.run(x.id, x.owner, x.fromSession, x.toSession, x.text, x.sentAt, x.sentAt, x.seq);
  const insertRight = old.prepare('INSERT INTO peer_rights (from_key, to_key, owner, level, paused, set_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const x of rights) insertRight.run(x.fromKey, x.toKey, x.owner, x.level, Number(x.paused), LEGACY_RIGHT_AT);
  old.close();
  if (adminReads.length > 0) {
    // The Admin read records come from migration 33; migration 34 gave them a kind, so the rows go in at the schema before it.
    const mid = openDb(file, 33);
    const insertRead = mid.prepare('INSERT INTO chat_admin_reads (thread, admin_key, admin, started_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
    for (const x of adminReads.filter((r) => !r.lists)) insertRead.run(x.thread, x.adminKey, x.admin, x.startedAt, x.lastSeenAt);
    mid.close();
    if (adminReads.some((r) => r.lists)) {
      // Records that kept who they are owed to (migration 35) and came before the owed table (migration 44).
      const late = openDb(file, 43);
      const insertListed = late.prepare('INSERT INTO chat_admin_reads (thread, admin_key, admin, started_at, last_seen_at, kind, people, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const x of adminReads) if (x.lists) insertListed.run(x.thread, x.adminKey, x.admin, x.startedAt, x.lastSeenAt, x.lists.kind, JSON.stringify(x.lists.people), JSON.stringify(x.lists.seen));
      late.close();
    }
  }
  if (publicMessages.length > 0) {
    // General's messages come from migration 31; migration 45 gave them a channel, so the rows go in at the schema before it.
    const before = openDb(file, 44);
    const insertPublic = before.prepare(
      'INSERT INTO public_messages (id, author_kind, author_ref, author_name, text, created_at, updated_at, issue, project, milestone, reply_to, mentions_json, seq) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)',
    );
    const insertGroup = before.prepare(
      'INSERT INTO group_messages (id, owner, group_id, author_kind, author_ref, author_name, text, created_at, updated_at, issue, project, milestone, reply_to, mentions_json, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)',
    );
    const insertPerson = before.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, 1000)');
    for (const name of new Set(publicMessages.flatMap((x) => (x.person ? [x.person] : [])))) insertPerson.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64));
    for (const x of publicMessages) {
      if (x.group) insertGroup.run(x.id, x.group.owner, x.group.groupId, x.authorKind, x.authorRef, x.authorName, x.text, x.createdAt, x.createdAt, x.mentionsJson, x.seq);
      else insertPublic.run(x.id, x.authorKind, x.authorRef, x.authorName, x.text, x.createdAt, x.createdAt, x.mentionsJson, x.seq);
    }
    before.close();
  }
  if (messages.some((m) => m.written)) {
    // Rows that say who wrote them come from migration 31; migration 46 gave them an author's id, so they go in at the schema before it, with the people they will be matched to.
    const late = openDb(file, 45);
    const insertPerson = late.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, 1000)');
    for (const name of new Set(messages.flatMap((x) => (x.written?.person ? [x.written.person] : [])))) {
      if (!late.prepare('SELECT 1 FROM people WHERE name_lower = ?').get(nameKey(name))) insertPerson.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64));
    }
    const insertWritten = late.prepare(
      `INSERT INTO peer_messages (id, owner, link, from_key, to_key, from_session, to_session, from_name, from_machine, to_name, to_machine, text, sent_at, state, state_at, why, approved, handed, seq, author)
       VALUES (?, ?, 'ka|kb', 'ka', 'kb', ?, ?, ?, 'box-a', 'beta', 'box-b', ?, ?, ?, ?, NULL, 0, 0, ?, ?)`,
    );
    for (const x of messages) if (x.written) insertWritten.run(x.id, x.owner, x.fromSession, x.toSession, x.written.fromName, x.text, x.sentAt, x.written.state, x.sentAt, x.seq, x.written.author);
    late.close();
  }
  if (sessions.some((x) => x.bound) || reporters.some((r) => r.bound)) {
    // Rows that name their owner come from migrations 6 and 11; migration 49 bound them to the owner's id, so they go in at the schema before it, with the people they will be matched to.
    const late = openDb(file, 48);
    const insertPerson = late.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, 1000)');
    const names = [...sessions, ...reporters].flatMap((x) => (x.bound?.person ? [x.bound.person] : []));
    for (const name of new Set(names)) insertPerson.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64));
    const insertOwned = late.prepare(`INSERT INTO sessions (id, name, status, started_at, last_seen_at, cwd, model, cost_usd, tok_in, tok_out, tok_cr, tok_cw, owner) VALUES (?, ?, 'done', ?, ?, '/w', ?, ?, 0, 0, 0, 0, ?)`);
    for (const x of sessions) if (x.bound) insertOwned.run(x.id, x.name, x.startedAt, x.startedAt, x.model, x.costUsd, x.owner ?? null);
    const insertOwnedReporter = late.prepare('INSERT INTO reporters (key, kind, machine_id, machine_name, owner, reporter_version, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of reporters) if (r.bound) insertOwnedReporter.run(r.key, r.kind, r.machineId, r.machineName, r.owner, r.version, r.firstSeenAt, r.lastSeenAt);
    late.close();
  }
  if (chat) {
    // Chat kept under a person's name comes from migrations 31, 44 and 45; migration 51 bound it to the person's id, so it goes in at the schema before it, with the people it will be matched to.
    const late = openDb(file, 48);
    const insertPerson = late.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const p of chat.people ?? []) {
      if (!late.prepare('SELECT 1 FROM people WHERE name_lower = ?').get(nameKey(p.name))) insertPerson.run(p.name, nameKey(p.name), `key${nameKey(p.name).replace(/\W/g, '')}`, '0'.repeat(64), p.createdAt);
    }
    for (const r of chat.readState ?? []) late.prepare('INSERT INTO chat_read_state (person, thread, last_read, unread, mentions, updated_at) VALUES (?, ?, NULL, ?, 0, 0)').run(r.person, r.thread, r.unread);
    for (const c of chat.channels ?? []) late.prepare("INSERT INTO public_channels (name, description, created_by, created_by_name, created_at, updated_at) VALUES (?, '', ?, ?, ?, ?)").run(c.name, c.createdBy, c.createdByName, c.createdAt, c.createdAt);
    for (const o of chat.owed ?? []) late.prepare('INSERT INTO chat_admin_owed (person_key, thread, admin_key, started_at) VALUES (?, ?, ?, ?)').run(o.person, o.thread, o.adminKey, o.startedAt);
    for (const f of chat.flags ?? []) late.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(`chat.flag.${f.scope}`, f.value);
    // Conversations made before who a message was for was kept (#1282): their tables come from migration 47, and migration 53 added the deliveries.
    for (const cv of chat.conversations ?? []) {
      late.prepare('INSERT INTO conversations (id, created_by, created_at, members_key) VALUES (?, NULL, ?, ?)').run(cv.id, cv.messages[0]?.at ?? 0, `key-${cv.id}`);
      for (const m of cv.members) late.prepare('INSERT INTO conversation_members (conversation_id, member_kind, member_ref, member_name, added_by, joined_at, left_at) VALUES (?, ?, ?, ?, NULL, 0, NULL)').run(cv.id, m.kind, m.ref, m.name);
      cv.messages.forEach((m, i) => late.prepare('INSERT INTO conversation_messages (id, conversation_id, author_kind, author_ref, author_name, author_id, text, created_at, updated_at, reply_to, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)').run(m.id, cv.id, m.authorKind, m.authorRef, m.authorName, m.authorId, m.text, m.at, m.at, i + 1));
    }
    late.close();
  }
  if (daily.length > 0) {
    // Daily rows that name only their owner come from migrations 22 and 41; migration 52 bound them to the owner's id, so they go in at the schema before it, with the people they will be matched to.
    const late = openDb(file, 51);
    const insertPerson = late.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, 1000)');
    for (const name of new Set(daily.flatMap((x) => (x.person ? [x.person] : [])))) {
      if (!late.prepare('SELECT 1 FROM people WHERE name_lower = ?').get(nameKey(name))) insertPerson.run(name, nameKey(name), `key${nameKey(name).replace(/\W/g, '')}`, '0'.repeat(64));
    }
    for (const x of daily) {
      const { sql, args } = legacyDailyInsert(x);
      late.prepare(sql).run(...args);
    }
    late.close();
  }
  if (extras.members?.length) {
    // A person's one group was kept in `people.group_id` from migration 6; migration 63 moved it into `person_groups` (#1390).
    const late = openDb(file, 62);
    for (const m of extras.members) {
      const group = m.group === null ? null : nameKey(m.group);
      if (group !== null && !late.prepare('SELECT 1 FROM groups WHERE name_lower = ?').get(group)) late.prepare('INSERT INTO groups (name, name_lower, created_at) VALUES (?, ?, 1000)').run(m.group, group);
      late.prepare('INSERT INTO people (name, name_lower, key_id, token_hash, group_id, created_at, revoked_at) VALUES (?, ?, ?, ?, (SELECT id FROM groups WHERE name_lower = ?), ?, ?)')
        .run(m.name, nameKey(m.name), `key${nameKey(m.name).replace(/\W/g, '')}`, '0'.repeat(64), group, m.createdAt, m.revoked ? m.createdAt + 1 : null);
    }
    late.close();
  }
  if (extras.brainLog) {
    // The memory log is migration 76 and the record of what a session was shown migration 87 (#1406), which fills it from the log, so the rows go in at the schema before it.
    const late = openDb(file, 86);
    const insertMemory = late.prepare(
      "INSERT INTO brain_memories (id, kind, owner_id, project_id, type, state, written_by, written_by_name, created_at, updated_at, rev, last_change, versions_checked_at) VALUES (?, ?, ?, ?, 'project', 'active', ?, 'w', 0, 0, 1, 'c', 0)",
    );
    for (const m of extras.brainLog.memories) {
      insertMemory.run(m.id, m.kind, m.ownerId, m.projectId, m.writtenBy ?? 'agent:1');
      if (m.name === undefined) continue;
      const [kind, author] = m.askedBy === undefined ? ['agent', '1'] : ['request', m.writtenBy!.slice('request:'.length)];
      late.prepare("INSERT INTO brain_versions (id, memory_id, author_kind, author_id, author_name, asked_by, t, hash, type, name, description, body) VALUES (?, ?, ?, ?, 'w', ?, 0, 'h', 'project', ?, 'd', 'b')").run(`v-${m.id}`, m.id, kind!, author!, m.askedBy ?? null, m.name);
      late.prepare('UPDATE brain_memories SET version_id = ? WHERE id = ?').run(`v-${m.id}`, m.id);
    }
    const insertLog = late.prepare('INSERT INTO brain_log (t, act, memory_id, owner_id, project_id, person_id, agent_id, agent_name, session_id, loaded) VALUES (?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)');
    for (const r of extras.brainLog.log) insertLog.run(r.t, r.act, r.memoryId, r.projectId, r.sessionId, r.loaded === null ? null : JSON.stringify(r.loaded));
    late.close();
  }
  if (extras.brainRequests?.length) {
    // The memory of the brain comes from migration 75; migration 84 gave a request the memory it was copied from, the other end of a link and when its outcome was seen (#1404), so the rows go in at the schema before it.
    const late = openDb(file, 83);
    const insertRequest = late.prepare(
      'INSERT INTO brain_requests (id, action, memory_id, project_id, requester_id, requester_name, base_version, content_json, state, created_at, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const r of extras.brainRequests) insertRequest.run(r.id, r.action, r.memoryId, r.projectId, r.requesterId, r.requesterName, r.baseVersion, r.contentJson, r.state, r.createdAt, r.decidedAt, r.decidedBy);
    late.close();
  }
  return { storage: openSqliteStorage(file, 0), dir };
}
