// SQLite storage for Podium (SPEC 7.2). Uses Node's built-in node:sqlite. It is loaded through
// process.getBuiltinModule because Vite (vitest) strips the `node:` prefix from a static import and
// then cannot resolve `sqlite`. Every statement is parameterized; no reported string is ever
// interpolated into SQL.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { cleanBinds } from './bind.js';
import { mainGroupName } from './mainGroup.js';
import { flagScopeWithId, listWithIds, OWED_FILLED_KEY, owedIds, peerPersonKey, personKey, threadWithId, type PersonIndex } from '../chatRows.js';
import { readShownLog, SHOWN_BACKFILL_IDS, SHOWN_BACKFILL_PAGE, shownOfNamed, type ShownLogRow } from '../brainShownBackfill.js';
import { GROUP_RENAMED_KIND, UPGRADE_ACTOR, groupIdForName, isNewServer, planGroupRenames, renameLogDetail } from '../groupNames.js';
import { CHAT_IDS_DONE_KEY, keepOwnerSettings, OWNED_PEER_TABLES, OWNER_EVIDENCE_TABLES, PEER_IDS_DONE_KEY, PERSON_END_COLUMNS, personEndRewrite, personFirstDay, renameLinkEnd } from '../peerOwnerIds.js';
import { type SessionRow, type SessionWaitRow, type AgentRow, type EventRow, type BlowoutRow, type SampleRow, SAME_USAGE, type CostRow, type CostOf, type SessionSpend, type RetentionPolicy, type StorageInfo, ADMIN_LOG_KEEP, nameKey } from '../rows.js';

const sqlite = process.getBuiltinModule('node:sqlite');

/**
 * Gives the person-written messages that exist the id of their author (#1269), by the author's folded name against `people.name_lower`, which `nameKey` also writes. It is JS
 * because SQL cannot fold a name the way `nameKey` does (it collapses runs of spaces and lowercases every letter, where SQLite's `lower()` is ASCII only). A message whose author
 * matches no person keeps no id, and nobody can change it. Agents' and reporters' messages keep none.
 */
function fillAuthorIds(db: DatabaseSync): void {
  // order-insensitive: the rows are folded into a map by name.
  const ids = new Map((db.prepare('SELECT id, name_lower FROM people ORDER BY id').all() as unknown as { id: number; name_lower: string }[]).map((r) => [r.name_lower, r.id]));
  if (ids.size === 0) return;
  for (const table of ['group_messages', 'public_messages']) {
    const set = db.prepare(`UPDATE ${table} SET author_id = ? WHERE author_kind = 'person' AND author_ref = ? AND author_id IS NULL`);
    // order-insensitive: each author name is written on its own rows, whatever the order.
    for (const r of db.prepare(`SELECT DISTINCT author_ref FROM ${table} WHERE author_kind = 'person' AND author_id IS NULL ORDER BY author_ref`).all() as unknown as { author_ref: string }[]) {
      const id = ids.get(nameKey(r.author_ref));
      if (id !== undefined) set.run(id, r.author_ref);
    }
  }
  const setPeer = db.prepare("UPDATE peer_messages SET author_id = ? WHERE author = 'person' AND from_session = ? AND owner = ? AND author_id IS NULL");
  // order-insensitive: each sender and owner pair is written on its own rows, whatever the order.
  for (const r of db.prepare("SELECT DISTINCT from_session, owner FROM peer_messages WHERE author = 'person' AND author_id IS NULL ORDER BY from_session, owner").all() as unknown as { from_session: string; owner: string }[]) {
    const id = ids.get(peerPersonKey(r.from_session, r.owner));
    if (id !== undefined) setPeer.run(id, r.from_session, r.owner);
  }
}

/**
 * Gives every session that exists an agent id, oldest first so the numbers follow the order the sessions started (#1284), then binds each stored message to the agents of its two
 * sessions. A person's end (`person:<name>`) has no agent and keeps NULL. A message whose session is gone is left NULL, so it is never matched to a newcomer.
 */
function fillAgentIds(db: DatabaseSync): void {
  db.exec('INSERT OR IGNORE INTO agent_ids (session_id) SELECT id FROM sessions ORDER BY started_at, id');
  db.exec('UPDATE peer_messages SET from_agent = (SELECT id FROM agent_ids WHERE session_id = peer_messages.from_session) WHERE from_agent IS NULL');
  db.exec('UPDATE peer_messages SET to_agent = (SELECT id FROM agent_ids WHERE session_id = peer_messages.to_session) WHERE to_agent IS NULL');
}

/**
 * Gives the sessions and reporters that exist the id of their owner (#1284), by the owner's folded name against `people.name_lower`, which `nameKey` also writes. It is JS because SQL
 * cannot fold a name the way `nameKey` does. A row whose owner matches no current person (the admin secret's, or a person since deleted) keeps no id: it belongs to nobody, and no
 * newcomer who takes the name can claim it. A person is only given what was written after they existed (`people.created_at` is not after the row's `started_at` or `first_seen_at`), so a
 * newcomer is not handed the sessions an earlier person of the same name left. Only rows without an id are written, so a run that is repeated adds nothing.
 */
function fillOwnerIds(db: DatabaseSync): void {
  const people = peopleIndex(db);
  if (people.size === 0) return;
  for (const [table, at] of [['sessions', 'started_at'], ['reporters', 'first_seen_at']] as const) {
    const set = db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND ${at} >= ?`);
    // order-insensitive: each owner name is written on its own rows, whatever the order.
    for (const r of db.prepare(`SELECT DISTINCT owner FROM ${table} WHERE owner IS NOT NULL AND owner_id IS NULL ORDER BY owner`).all() as unknown as { owner: string }[]) {
      const p = people.get(nameKey(r.owner));
      if (p) set.run(p.id, r.owner, p.createdAt);
    }
  }
}

/** The people by folded name, with the time each was made, for the upgrade steps that bind rows to a person's id. */
function peopleIndex(db: DatabaseSync): PersonIndex {
  // order-insensitive: the rows are folded into a map by name.
  return new Map((db.prepare('SELECT id, name_lower, created_at FROM people ORDER BY id').all() as unknown as { id: number; name_lower: string; created_at: number }[]).map((r) => [r.name_lower, { id: r.id, createdAt: r.created_at }]));
}

/** True the first time it is called for `key` (an upgrade step's mark, `PEER_IDS_DONE_KEY` or `CHAT_IDS_DONE_KEY`), and writes the mark; false after, so the step's rewrite of name keys runs once. */
function firstRun(db: DatabaseSync, key: string): boolean {
  return Number(db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").run(key).changes) > 0;
}

/**
 * Binds the peer-messaging tables to a person by id (#1284). The rights, requests and messages that exist get the id of their owner, by the owner's folded name against `people.name_lower`
 * (JS, because SQL cannot fold a name the way `nameKey` does); a row whose owner matches no person keeps none, so it belongs to nobody and a newcomer with the name cannot reach it. A person's
 * end of a link (`person:<name>`) becomes `person:<id>` for a row written since the person was made, or `person:gone:<name>` for an older row or when no person has the name (#1292), in every column
 * and link name that holds one. An owner's defaults have no time, so they are kept under the id (the table's key now holds it as text) only for a person who provably owns them (`keepOwnerSettings`); every other
 * row is dropped, because defaults nobody can read or that an earlier person of the name left are not worth a key a newcomer could meet. A row is only given to a person who existed when it was written (`people.created_at` is not after its `set_at`, `created_at` or `sent_at`), so a newcomer who takes a deleted person's
 * name is not handed what the person left. The key rewrite goes through a marker so no new key is rewritten again within a run, and a mark in `settings` (`PEER_IDS_DONE_KEY`) makes the step run
 * once: a key `person:5` is a person named "5" before it and the id 5 after it, and only the mark tells which, so a second run would read an id as a name.
 */
function fillPeerOwnerIds(db: DatabaseSync): void {
  if (!firstRun(db, PEER_IDS_DONE_KEY)) return;
  const people = peopleIndex(db);
  for (const { table, at } of OWNED_PEER_TABLES) {
    const set = db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND ${at} >= ?`);
    // order-insensitive: each owner name is written on its own rows, whatever the order.
    for (const r of db.prepare(`SELECT DISTINCT owner FROM ${table} WHERE owner_id IS NULL ORDER BY owner`).all() as unknown as { owner: string }[]) {
      const p = people.get(nameKey(r.owner));
      if (p) set.run(p.id, r.owner, p.createdAt);
    }
  }
  // The link names first, while the session columns still say which end is the person. A row older than the person gets the gone end (#1292).
  // order-insensitive: each link name is rewritten on its own rows, whatever the order.
  const links = db.prepare("SELECT DISTINCT link, from_session, to_session FROM peer_messages WHERE substr(from_session, 1, 7) = 'person:' OR substr(to_session, 1, 7) = 'person:' ORDER BY link, from_session, to_session").all() as unknown as { link: string; from_session: string; to_session: string }[];
  const setLink = db.prepare('UPDATE peer_messages SET link = ? WHERE link = ? AND (from_session = ? OR to_session = ?) AND sent_at >= ? AND sent_at < ?');
  for (const l of links) {
    const end = l.from_session.startsWith('person:') ? l.from_session : l.to_session;
    const w = personEndRewrite(end, people);
    if (w === null) continue;
    const live = renameLinkEnd(l.link, end, w.to);
    const old = renameLinkEnd(l.link, end, w.earlier);
    if (live !== null) setLink.run(`~${live}`, l.link, l.from_session, l.to_session, w.since, Number.MAX_SAFE_INTEGER);
    if (old !== null) setLink.run(`~${old}`, l.link, l.from_session, l.to_session, 0, w.since);
  }
  db.prepare("UPDATE peer_messages SET link = substr(link, 2) WHERE substr(link, 1, 1) = '~'").run();
  for (const { table, columns, at } of PERSON_END_COLUMNS) {
    for (const col of columns) {
      // order-insensitive: each old key is moved to its new one, through a marker, so a new key is never taken for an old one.
      const olds = db.prepare(`SELECT DISTINCT ${col} AS k FROM ${table} WHERE substr(${col}, 1, 7) = 'person:' ORDER BY ${col}`).all() as unknown as { k: string }[];
      const move = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ? AND ${at} >= ? AND ${at} < ?`);
      let moved = false;
      for (const { k } of olds) {
        const w = personEndRewrite(k, people);
        if (w === null) continue;
        move.run(`~${w.to}`, k, w.since, Number.MAX_SAFE_INTEGER);
        move.run(`~${w.earlier}`, k, 0, w.since);
        moved = true;
      }
      if (moved) db.prepare(`UPDATE ${table} SET ${col} = substr(${col}, 2) WHERE substr(${col}, 1, 8) = '~person:'`).run();
    }
  }
  // An owner's defaults have no time, so they are kept only for a person who provably owns them (#1292, `keepOwnerSettings`); every other row is dropped and the person has the server's defaults.
  const ownIds = new Set<number>();
  const olderNames = new Set<string>();
  for (const table of OWNER_EVIDENCE_TABLES) {
    // order-insensitive: the rows are folded into sets.
    for (const r of db.prepare(`SELECT DISTINCT owner_id AS id FROM ${table} WHERE owner_id IS NOT NULL ORDER BY owner_id`).all() as unknown as { id: number }[]) ownIds.add(r.id);
    // order-insensitive: the rows are folded into sets.
    for (const r of db.prepare(`SELECT DISTINCT owner FROM ${table} WHERE owner_id IS NULL AND owner IS NOT NULL ORDER BY owner`).all() as unknown as { owner: string }[]) olderNames.add(nameKey(r.owner));
  }
  // order-insensitive: the rows are all dropped and written again, whatever the order.
  const settings = db.prepare('SELECT owner_lower, trust, on_request, new_send, limits_json FROM peer_owner_settings WHERE owner_id IS NULL ORDER BY owner_lower').all() as unknown as { owner_lower: string; trust: number; on_request: string; new_send: string; limits_json: string | null }[];
  db.prepare('DELETE FROM peer_owner_settings WHERE owner_id IS NULL').run();
  for (const s of settings) {
    const id = keepOwnerSettings(s.owner_lower, people, ownIds, olderNames);
    if (id !== null) db.prepare('INSERT INTO peer_owner_settings (owner_lower, owner_id, trust, on_request, new_send, limits_json) VALUES (?, ?, ?, ?, ?, ?)').run(String(id), id, s.trust, s.on_request, s.new_send, s.limits_json);
  }
}

/**
 * Binds the Chat data the older server kept under a person's NAME to the person's id (#1284): a person's group channel (`group_messages.owner`), their read counts (`chat_read_state.person`), the
 * Admin records they are owed (`chat_admin_owed.person_key` and the `people` and `seen` lists of `chat_admin_reads`), the channels they opened (`public_channels.created_by`), and the names inside the
 * thread names (`group:`, `list:`, `act:`) and flag scopes (`settings`, `chat.flag.`). It is JS because SQL cannot fold a name the way `nameKey` does. A row whose name matches no current person keeps no id
 * and is not handed to anyone: a newcomer who takes the name finds none of it. A person only gets what was written after they existed (a row older than the person is not theirs), so a newcomer is not
 * credited with the messages of an earlier person of the same name, and the same check clears an author id #1269 gave a message that predates the person it names. Every step writes only what still holds a name,
 * so a run that is repeated adds nothing. Every name in a thread name or scope is read as a name, an all-digit one included (`group:42` is the person called "42" before the step and the person with
 * id 42 after it), as the peer step reads `person:42`; a mark in `settings` (`CHAT_IDS_DONE_KEY`) makes the step run once, so an id is never read as a name.
 */
function fillChatPersonIds(db: DatabaseSync): void {
  if (!firstRun(db, CHAT_IDS_DONE_KEY)) return;
  const people = peopleIndex(db);
  if (people.size === 0) return;
  const setGroup = db.prepare('UPDATE group_messages SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND created_at >= ?');
  // order-insensitive: each owner name is written on its own rows, whatever the order.
  for (const r of db.prepare('SELECT DISTINCT owner FROM group_messages WHERE owner_id IS NULL ORDER BY owner').all() as unknown as { owner: string }[]) {
    const p = people.get(nameKey(r.owner));
    if (p) setGroup.run(p.id, r.owner, p.createdAt);
  }
  for (const p of people.values()) {
    for (const table of ['group_messages', 'public_messages']) db.prepare(`UPDATE ${table} SET author_id = NULL WHERE author_id = ? AND created_at < ?`).run(p.id, p.createdAt);
  }
  // order-insensitive: each channel is written on its own row.
  for (const r of db.prepare("SELECT name, created_by, created_at FROM public_channels WHERE created_by_id IS NULL AND created_by <> '' ORDER BY name").all() as unknown as { name: string; created_by: string; created_at: number }[]) {
    const p = people.get(nameKey(r.created_by));
    if (p && p.createdAt <= r.created_at) db.prepare('UPDATE public_channels SET created_by_id = ? WHERE name = ?').run(p.id, r.name);
  }
  // The thread names inside the records, then the rows that key a person by name: read counts and what is owed. Those two are rewritten whole, because their name key is part of the primary key.
  // order-insensitive: each thread is renamed on its own rows, whatever the order.
  for (const r of db.prepare('SELECT DISTINCT thread FROM chat_admin_reads ORDER BY thread').all() as unknown as { thread: string }[]) {
    const to = threadWithId(r.thread, people);
    if (to) db.prepare('UPDATE chat_admin_reads SET thread = ? WHERE thread = ?').run(to, r.thread);
  }
  // order-insensitive: each read count is rewritten under its own new key; two old rows never share one.
  const state = db.prepare('SELECT person, thread, last_read, unread, mentions, updated_at FROM chat_read_state WHERE person_id IS NULL ORDER BY person, thread').all() as unknown as { person: string; thread: string; last_read: string | null; unread: number; mentions: number; updated_at: number }[];
  db.exec('DELETE FROM chat_read_state WHERE person_id IS NULL');
  for (const r of state) {
    const p = people.get(nameKey(r.person));
    const thread = threadWithId(r.thread, people);
    if (!p || thread === '') continue;
    db.prepare('INSERT INTO chat_read_state (person, person_id, thread, last_read, unread, mentions, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').run(personKey(p.id), p.id, thread ?? r.thread, r.last_read, r.unread, r.mentions, r.updated_at);
  }
  // order-insensitive: each owed row is rewritten under its own new key; two old rows never share one.
  const owed = db.prepare('SELECT person_key, thread, admin_key, started_at FROM chat_admin_owed WHERE person_id IS NULL ORDER BY person_key, thread, admin_key, started_at').all() as unknown as { person_key: string; thread: string; admin_key: string; started_at: number }[];
  db.exec('DELETE FROM chat_admin_owed WHERE person_id IS NULL');
  for (const r of owed) {
    const p = people.get(nameKey(r.person_key));
    if (!p) continue;
    const thread = threadWithId(r.thread, people);
    db.prepare('INSERT INTO chat_admin_owed (person_key, person_id, thread, admin_key, started_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').run(personKey(p.id), p.id, thread || r.thread, r.admin_key, r.started_at);
  }
  // order-insensitive: each record is rewritten on its own key.
  for (const r of db.prepare("SELECT thread, admin_key, started_at, people, seen FROM chat_admin_reads WHERE people <> '[]' OR seen <> '[]' ORDER BY thread, started_at, admin_key").all() as unknown as { thread: string; admin_key: string; started_at: number; people: string; seen: string }[]) {
    const ps = listWithIds(r.people, people);
    const ss = listWithIds(r.seen, people);
    if (ps !== null || ss !== null) db.prepare('UPDATE chat_admin_reads SET people = ?, seen = ? WHERE thread = ? AND admin_key = ? AND started_at = ?').run(ps ?? r.people, ss ?? r.seen, r.thread, r.admin_key, r.started_at);
  }
  // order-insensitive: each flag is renamed or dropped on its own key.
  for (const r of db.prepare("SELECT key FROM settings WHERE substr(key, 1, 10) = 'chat.flag.' ORDER BY key").all() as unknown as { key: string }[]) {
    const to = flagScopeWithId(r.key.slice('chat.flag.'.length), people);
    if (to === null) continue;
    if (to === '') db.prepare('DELETE FROM settings WHERE key = ?').run(r.key);
    else db.prepare('UPDATE settings SET key = ? WHERE key = ?').run(`chat.flag.${to}`, r.key);
  }
}

/** The daily tables that carry a person (#1284): their rows are bound to `people.id` by `owner_id`, with 0 for no person. `group_name` is on every one of them but skills and failures. */
const OWNED_DAILY = ['usage_daily', 'failures_daily', 'skills_daily', 'person_places_daily', 'person_sessions_daily'] as const;

/**
 * Gives the daily rows that exist the id of their owner (#1284), by the owner's folded name against `people.name_lower`, as `fillOwnerIds` does for sessions. A row whose owner matches no
 * current person (the admin secret's, or a person since deleted) keeps 0 and loses its group: it is counted in the fleet's figures and in no person's or group's. A person is only given the rows of
 * the day they were made and after (`day` is not before `personFirstDay`), so a newcomer who takes a deleted person's name is not handed that person's spend. Only rows with no id are
 * written, so a run that is repeated adds nothing.
 */
function fillDailyOwnerIds(db: DatabaseSync): void {
  const people = peopleIndex(db);
  for (const table of OWNED_DAILY) {
    const set = db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id = 0 AND day >= ?`);
    // order-insensitive: each owner name is written on its own rows, whatever the order.
    for (const r of db.prepare(`SELECT DISTINCT owner FROM ${table} WHERE owner_id = 0 ORDER BY owner`).all() as unknown as { owner: string }[]) {
      const p = people.get(nameKey(r.owner));
      if (p) set.run(p.id, r.owner, personFirstDay(p.createdAt));
    }
    if (table !== 'failures_daily' && table !== 'skills_daily') db.exec(`UPDATE ${table} SET group_name = '' WHERE owner_id = 0 AND group_name <> ''`);
  }
}

/** The daily tables that carry a group (#1505): a row names the group it was counted in by `group_id`, 0 for none, beside the name kept as text. */
const GROUPED_DAILY = ['usage_daily', 'person_sessions_daily', 'person_places_daily'] as const;

/**
 * Gives the daily rows that exist the id of the group their name is (#1505), by `groupIdForName`: the group with that name without regard to case, else the group the upgrade to the channel format renamed from it. A row
 * that matches no group keeps 0 and its text. Only rows with no id and a name are written, so a run that is repeated adds nothing.
 */
function fillDailyGroupIds(db: DatabaseSync): void {
  // order-insensitive: the groups are only looked up by name.
  const groups = (db.prepare('SELECT id, name_lower FROM groups ORDER BY id').all() as unknown as { id: number; name_lower: string }[]).map((g) => ({ id: g.id, nameLower: g.name_lower }));
  // order-insensitive: `groupIdForName` takes the newest rename of a name by its `seq`, whatever order they come in.
  const renames = (db.prepare('SELECT seq, group_id, old_name FROM group_renames ORDER BY seq').all() as unknown as { seq: number; group_id: number; old_name: string }[]).map((r) => ({ seq: Number(r.seq), groupId: r.group_id, oldName: r.old_name }));
  for (const table of GROUPED_DAILY) {
    const set = db.prepare(`UPDATE ${table} SET group_id = ? WHERE group_name = ? AND group_id = 0`);
    // order-insensitive: each name is written on its own rows, whatever the order.
    for (const r of db.prepare(`SELECT DISTINCT group_name FROM ${table} WHERE group_id = 0 AND group_name <> '' ORDER BY group_name`).all() as unknown as { group_name: string }[]) {
      const id = groupIdForName(r.group_name, groups, renames);
      if (id !== 0) set.run(id, r.group_name);
    }
  }
}

/**
 * Once, fills `chat_admin_owed` from the `people` and `seen` lists of the Admin records made before it (#1061), because SQL cannot split a JSON list the same way on every database. It is a step of its own, so that
 * `chat_admin_reads.seen`, which only this reads, can go in the step after (#1296). A mark in `settings` is written last, so a fill that stopped runs again and adds nothing twice.
 */
function fillOwed(db: DatabaseSync): void {
  if (db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(OWED_FILLED_KEY)) return;
  const add = db.prepare('INSERT INTO chat_admin_owed (person_id, thread, admin_key, started_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  // order-insensitive: each owed row is written under its own key, whatever the order.
  for (const r of db.prepare("SELECT thread, admin_key, started_at, people, seen FROM chat_admin_reads WHERE people <> '[]' ORDER BY thread, started_at, admin_key").all() as unknown as { thread: string; admin_key: string; started_at: number; people: string; seen: string }[]) {
    for (const p of owedIds(r)) add.run(p, r.thread, r.admin_key, r.started_at);
  }
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(OWED_FILLED_KEY, '1');
}

/**
 * Once, converts every group's name to the channel naming format (#1504, DECISIONS 88 rule 2), by `planGroupRenames`: the built-in group takes `administrators`, a name that clashes with another group or a public channel takes a
 * numeric suffix, and each rename is kept in `group_renames` (which Admin > Groups reads so every Admin is told) and written to the Admin log. Run again it finds every name converted and writes nothing. A server that is new has
 * no one to tell, so its built-in group is renamed without a record (`isNewServer`).
 */
function convertGroupNames(db: DatabaseSync): void {
  // order-insensitive: `planGroupRenames` sorts the groups by id itself.
  const groups = (db.prepare('SELECT id, name, built_in FROM groups ORDER BY id').all() as unknown as { id: number; name: string; built_in: number }[]).map((g) => ({ id: g.id, name: g.name, builtIn: g.built_in === 1 }));
  // order-insensitive: the names are folded into a set.
  const channels = (db.prepare('SELECT name FROM public_channels ORDER BY name').all() as unknown as { name: string }[]).map((c) => c.name);
  const tell = !isNewServer(groups.length, Number((db.prepare('SELECT COUNT(*) AS n FROM people').get() as { n: number }).n));
  const now = Date.now();
  const renames = planGroupRenames(groups, channels);
  // Every group to be renamed lets go of its key first, because a new name can be the key another group still holds (`Gold Team` and `Gold-Team` both fold to `gold-team`).
  for (const r of renames) db.prepare('UPDATE groups SET name_lower = ? WHERE id = ?').run(`~upgrade-converting-group-${r.id}`, r.id);
  for (const r of renames) {
    db.prepare('UPDATE groups SET name = ?, name_lower = ? WHERE id = ?').run(r.to, r.to, r.id);
    if (!tell) continue;
    db.prepare('INSERT INTO group_renames (t, group_id, old_name, new_name) VALUES (?, ?, ?, ?)').run(now, r.id, r.from, r.to);
    db.prepare('INSERT INTO admin_log (t, kind, detail, source, actor) VALUES (?, ?, ?, ?, ?)').run(now, GROUP_RENAMED_KIND, renameLogDetail(r), 'upgrade', UPGRADE_ACTOR);
  }
}

/**
 * Fills `brain_shown`, the record of what a session was shown (#1406), from the memory log, so a session that was shown project memories before the upgrade is still read with its maintainers told: the opens
 * under the project the log named and the ids of loads and searches under the project the memory belongs to now (`brainShownBackfill.ts` says what is and is not made). Written with a conflict-ignoring
 * insert, so a step that stopped half way runs again and adds nothing twice.
 */
function fillShown(db: DatabaseSync): void {
  const add = db.prepare('INSERT INTO brain_shown (session_id, project_id, memory_id, t) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  let after = 0;
  for (;;) {
    // order-insensitive: a page of the log by `seq`, each row of which is written under its own key, whatever the order.
    const rows = db.prepare("SELECT seq, t, act, memory_id, project_id, session_id, loaded FROM brain_log WHERE seq > ? AND session_id IS NOT NULL AND (act = 'open' OR loaded IS NOT NULL) ORDER BY seq LIMIT ?").all(after, SHOWN_BACKFILL_PAGE) as unknown as ShownLogRow[];
    if (rows.length === 0) return;
    after = rows[rows.length - 1]!.seq;
    const { opens, named } = readShownLog(rows);
    const ids = [...new Set(named.map((n) => n.id))];
    const projects = new Map<string, number>();
    for (let i = 0; i < ids.length; i += SHOWN_BACKFILL_IDS) {
      const part = ids.slice(i, i + SHOWN_BACKFILL_IDS);
      // order-insensitive: the projects are read into a map by memory id.
      for (const m of db.prepare(`SELECT id, project_id FROM brain_memories WHERE kind = 'project' AND project_id IS NOT NULL AND id IN (${part.map(() => '?').join(', ')})`).all(...part) as unknown as { id: string; project_id: number }[]) projects.set(m.id, Number(m.project_id));
    }
    for (const r of [...opens, ...shownOfNamed(named, projects)]) add.run(r.session_id, r.project_id, r.memory_id, r.t);
  }
}

/** The migrations, in order. Exported so a test can run a step's `after` hook a second time. */
export const MIGRATIONS: { version: number; sql: string; after?: (db: DatabaseSync) => void }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL,
  wait_reason TEXT, wait_note TEXT, end_reason TEXT, resume_id TEXT,
  started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, ended_at INTEGER, dropped_at INTEGER,
  cwd TEXT NOT NULL, project_root TEXT, repo_name TEXT,
  git_json TEXT,
  model TEXT, effort TEXT,
  context_tokens INTEGER, context_window INTEGER, context_percent REAL,
  cost_usd REAL, tok_in INTEGER, tok_out INTEGER, tok_cr INTEGER, tok_cw INTEGER,
  rate_limits_json TEXT, blowouts INTEGER NOT NULL DEFAULT 0,
  plan_json TEXT, reporter_version TEXT, engine_version TEXT
);
CREATE TABLE agents (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, id TEXT NOT NULL,
  parent_id TEXT, kind TEXT NOT NULL, type TEXT NOT NULL, name TEXT, description TEXT NOT NULL,
  model TEXT, effort TEXT, effort_source TEXT, status TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER,
  context_tokens INTEGER, context_window INTEGER, context_percent REAL,
  tok_in INTEGER, tok_out INTEGER, tok_cr INTEGER, tok_cw INTEGER, cost_usd_est REAL,
  skills_json TEXT, last_tool TEXT, tool_calls INTEGER, blowouts INTEGER NOT NULL DEFAULT 0,
  steps_done INTEGER, steps_total INTEGER, prompt_excerpt TEXT, answer_excerpt TEXT, failure_json TEXT,
  PRIMARY KEY (session_id, id)
);
CREATE TABLE events (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT, t INTEGER NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, data_json TEXT
);
CREATE INDEX events_session_t ON events(session_id, t DESC);
CREATE INDEX events_t ON events(t DESC);
CREATE TABLE blowouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, agent_id TEXT, t INTEGER NOT NULL,
  kind TEXT NOT NULL,
  tokens_before INTEGER, tokens_after INTEGER, UNIQUE (session_id, agent_id, t, kind)
);
CREATE TABLE samples (
  session_id TEXT NOT NULL, t INTEGER NOT NULL,
  tokens_total INTEGER NOT NULL, tokens_delta INTEGER NOT NULL, peak_context REAL NOT NULL,
  running_agents INTEGER NOT NULL, cost_usd REAL, PRIMARY KEY (session_id, t)
);
`,
  },
  {
    version: 2,
    // Calls per tool name as JSON; NULL for rows and reporters from before it existed.
    sql: 'ALTER TABLE agents ADD COLUMN tool_counts_json TEXT;',
  },
  {
    version: 3,
    // The main loop's steps, tools and skills as JSON; NULL for rows and reporters from before it existed.
    sql: 'ALTER TABLE sessions ADD COLUMN loop_json TEXT;',
  },
  {
    version: 4,
    // The files the session changed, as JSON; NULL for rows and reporters from before it existed.
    sql: 'ALTER TABLE sessions ADD COLUMN files_json TEXT;',
  },
  {
    version: 5,
    // Whether any client is attached (1 or 0; NULL when the reporter does not say), and when it first reported nobody attached.
    sql: 'ALTER TABLE sessions ADD COLUMN attached INTEGER; ALTER TABLE sessions ADD COLUMN detached_at INTEGER;',
  },
  {
    version: 6,
    // Per-person tokens, groups, the admin log and server settings (SPEC 7.2, issue #36). A token is never stored,
    // only its SHA-256 and its last four characters. sessions.owner is the name the server decided from the token
    // (the person's name, 'Admin' for the admin secret); NULL for rows from before it existed or with auth off.
    sql: `
CREATE TABLE groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_lower TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE people (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_lower TEXT NOT NULL UNIQUE,
  key_id TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL, token_last4 TEXT NOT NULL,
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL, rotated_at INTEGER, revoked_at INTEGER, last_report_at INTEGER
);
CREATE TABLE person_machines (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, machine TEXT NOT NULL, last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, machine)
);
CREATE TABLE admin_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, source TEXT NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
ALTER TABLE sessions ADD COLUMN owner TEXT;
`,
  },
  {
    version: 7,
    // The machine a session runs on ({ name, id } as JSON, issue #34); NULL when the reporter sent none.
    sql: 'ALTER TABLE sessions ADD COLUMN machine_json TEXT;',
  },
  {
    version: 8,
    // The full task prompt and final answer of an agent (issue #97), kept apart so the agents table and
    // the state sent every tick stay small. Rows exist only for reporters with fullPrompts on.
    sql: `CREATE TABLE agent_texts (
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  prompt_text TEXT,
  answer_text TEXT,
  PRIMARY KEY (session_id, agent_id)
);`,
  },
  {
    version: 9,
    // What a session idle between turns still waits on (BackgroundWait as JSON, issue #119); NULL when nothing.
    sql: 'ALTER TABLE sessions ADD COLUMN background_json TEXT;',
  },
  {
    version: 10,
    // Tokens per model and prompt-size tier as JSON (issue #117), so the server prices them with the Admin's
    // prices when it reads; NULL for rows and reporters from before it existed (their stored cost stands).
    sql: 'ALTER TABLE sessions ADD COLUMN usage_json TEXT; ALTER TABLE agents ADD COLUMN usage_json TEXT;',
  },
  {
    version: 11,
    // Every reporter the server has heard from (issue #142), kept after its sessions are removed. The key is the
    // machine id the reporter sends, or its source address when it sends none. reporter_sessions links it to the
    // sessions it reported, only to count them and to list the recent ones that still exist.
    sql: `CREATE TABLE reporters (
  key TEXT PRIMARY KEY, kind TEXT NOT NULL, machine_id TEXT, machine_name TEXT, source_address TEXT,
  owner TEXT, credential TEXT, reporter_version TEXT NOT NULL, engine_version TEXT,
  first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL
);
CREATE TABLE reporter_sessions (
  reporter_key TEXT NOT NULL REFERENCES reporters(key) ON DELETE CASCADE, session_id TEXT NOT NULL,
  PRIMARY KEY (reporter_key, session_id)
);`,
  },
  {
    version: 12,
    // One row per reporter (issue #166). A reporter with no machine id was keyed on its source address, so a container
    // that came back on a new address added a row. Rows that share a session are one reporter: each is merged into
    // the oldest row it shares a session with, keeping every session link, the first seen time of the oldest row and the
    // address and last seen time of the newest.
    sql: `CREATE INDEX IF NOT EXISTS reporter_sessions_session ON reporter_sessions(session_id);
CREATE TEMP TABLE rmap0 AS
  SELECT a.reporter_key AS from_key, MIN((
    SELECT b.reporter_key FROM reporter_sessions b JOIN reporters rb ON rb.key = b.reporter_key
    WHERE b.session_id = a.session_id AND rb.machine_id IS NULL AND rb.kind = ra.kind AND rb.key LIKE (CASE ra.kind WHEN 'hooks' THEN 'hooks:%' ELSE 'addr:%' END)
    ORDER BY rb.first_seen_at, rb.key LIMIT 1)) AS to_key
  FROM reporter_sessions a JOIN reporters ra ON ra.key = a.reporter_key
  WHERE ra.machine_id IS NULL AND (ra.key LIKE 'addr:%' OR ra.key LIKE 'hooks:%')
  GROUP BY a.reporter_key;
DELETE FROM rmap0 WHERE from_key = to_key;
-- A row can point at a row that is itself merged away: follow each chain to its last row.
CREATE TEMP TABLE rmap AS WITH RECURSIVE chase(from_key, cur) AS (
  SELECT from_key, to_key FROM rmap0 UNION SELECT c.from_key, m.to_key FROM chase c JOIN rmap0 m ON m.from_key = c.cur)
  SELECT from_key, cur AS to_key FROM chase WHERE cur NOT IN (SELECT from_key FROM rmap0);
INSERT OR IGNORE INTO reporter_sessions (reporter_key, session_id)
  SELECT m.to_key, s.session_id FROM reporter_sessions s JOIN rmap m ON s.reporter_key = m.from_key;
UPDATE reporters SET
  first_seen_at = MIN(first_seen_at, COALESCE((SELECT MIN(f.first_seen_at) FROM reporters f JOIN rmap m ON m.from_key = f.key WHERE m.to_key = reporters.key), first_seen_at)),
  source_address = COALESCE((SELECT f.source_address FROM reporters f JOIN rmap m ON m.from_key = f.key WHERE m.to_key = reporters.key AND f.last_seen_at > reporters.last_seen_at ORDER BY f.last_seen_at DESC LIMIT 1), source_address),
  last_seen_at = MAX(last_seen_at, COALESCE((SELECT MAX(f.last_seen_at) FROM reporters f JOIN rmap m ON m.from_key = f.key WHERE m.to_key = reporters.key), 0))
  WHERE key IN (SELECT to_key FROM rmap);
DELETE FROM reporter_sessions WHERE reporter_key IN (SELECT from_key FROM rmap);
DELETE FROM reporters WHERE key IN (SELECT from_key FROM rmap);
DROP TABLE rmap;
DROP TABLE rmap0;`,
  },
  {
    version: 13,
    // Ignore rules (issue #167): a report from a reporter that matches one is refused. `kind` is key, address or version;
    // `pattern` is exact text with * for "anything".
    sql: `CREATE TABLE IF NOT EXISTS reporter_ignores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  pattern TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (kind, pattern)
);`,
  },
  {
    version: 14,
    // The built-in Administrators group and who made each Admin change (issue #172). A group already named
    // Administrators is adopted as the built-in one. admin_log.actor is NULL for rows from before it existed.
    sql: `INSERT OR IGNORE INTO groups (name, name_lower, created_at) VALUES ('Administrators', 'administrators', CAST(strftime('%s','now') AS INTEGER) * 1000);
ALTER TABLE admin_log ADD COLUMN actor TEXT;`,
  },
  {
    version: 15,
    // The session a session continues after a /clear (issue #206), so History can link the two. NULL otherwise.
    sql: `ALTER TABLE sessions ADD COLUMN cleared_from TEXT;
CREATE INDEX IF NOT EXISTS sessions_cleared_from ON sessions(cleared_from);`,
  },
  {
    version: 16,
    // The session's per-model usage at each sample (issue #270), so the cost-per-minute chart can be priced with the
    // Admin's prices like every other figure. NULL for samples from before it existed and from older reporters.
    sql: 'ALTER TABLE samples ADD COLUMN usage_json TEXT;',
  },
  {
    version: 17,
    // The last four characters of a person's token, stored since #36 and unread since #218 (issue #277). Only the
    // SHA-256 of a token is kept now. The column is not indexed, so it can be dropped in place.
    sql: 'ALTER TABLE people DROP COLUMN token_last4;',
  },
  {
    version: 18,
    // Admin > People "Machines seen" grew without limit, one row per source address (issue #379). Drop what has not
    // reported for 30 days and keep each person's 10 most recent; PeopleStore.touch() holds the same bound from here on.
    sql: `
DELETE FROM person_machines WHERE last_seen_at < (strftime('%s', 'now') * 1000 - 30 * 86400000);
DELETE FROM person_machines WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY last_seen_at DESC, machine) AS rn FROM person_machines
  ) WHERE rn > 10
);`,
  },
  {
    version: 19,
    // The commit hash of a dev build of the mod (issue #400), so the facts bar can say which build a session reports from.
    // NULL for a release, for a hooks-only session and for an older mod.
    sql: 'ALTER TABLE sessions ADD COLUMN reporter_build TEXT;',
  },
  {
    version: 20,
    // Orchestrator messaging (#347, #412). A reporter's OS and `peers` option as last reported; the rights between one
    // owner's reporters, one row per direction; each owner's defaults and stricter limits; the requests the owner
    // answers; and the messages, whose text is kept until 30 days after the last one on its link (SPEC 7.2, 7.7).
    sql: `
ALTER TABLE reporters ADD COLUMN os TEXT;
ALTER TABLE reporters ADD COLUMN peers INTEGER;
CREATE TABLE IF NOT EXISTS peer_rights (
  from_key TEXT NOT NULL, to_key TEXT NOT NULL, owner TEXT NOT NULL,
  level TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0, set_at INTEGER NOT NULL,
  PRIMARY KEY (from_key, to_key)
);
CREATE TABLE IF NOT EXISTS peer_owner_settings (
  owner_lower TEXT PRIMARY KEY, trust INTEGER NOT NULL DEFAULT 0, on_request TEXT NOT NULL DEFAULT 'ask',
  new_send TEXT NOT NULL DEFAULT 'ask', limits_json TEXT
);
CREATE TABLE IF NOT EXISTS peer_requests (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, from_key TEXT NOT NULL, to_key TEXT NOT NULL,
  level TEXT, reason TEXT, by TEXT NOT NULL, from_session TEXT, message_id TEXT,
  created_at INTEGER NOT NULL, closed_at INTEGER, outcome TEXT
);
CREATE INDEX IF NOT EXISTS peer_requests_owner ON peer_requests(owner, closed_at);
CREATE TABLE IF NOT EXISTS peer_messages (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, link TEXT NOT NULL, from_key TEXT NOT NULL, to_key TEXT NOT NULL,
  from_session TEXT NOT NULL, to_session TEXT NOT NULL, from_name TEXT NOT NULL, from_machine TEXT NOT NULL,
  to_name TEXT NOT NULL, to_machine TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER NOT NULL,
  state TEXT NOT NULL, state_at INTEGER NOT NULL, why TEXT, approved INTEGER NOT NULL DEFAULT 0, handed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS peer_messages_link ON peer_messages(link, sent_at);
CREATE INDEX IF NOT EXISTS peer_messages_to ON peer_messages(to_session, state);
CREATE INDEX IF NOT EXISTS peer_messages_from ON peer_messages(from_session);`,
  },
  {
    version: 21,
    // The last plan a session reported, kept while a report carries none, so the finish order of its steps survives the gap (#465).
    sql: 'ALTER TABLE sessions ADD COLUMN plan_kept_json TEXT;',
  },
  {
    version: 22,
    // The daily rollups Admin > Reporting reads (#484, SPEC 7.2). Counts, tokens, cost and names only: never a prompt, an
    // answer, a tool's input or a path. A day is a calendar day in the server's time zone; a session counts on the day it
    // was last seen. Written by the hourly retention (rollups.ts) before it deletes anything.
    sql: `
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
  sessions INTEGER NOT NULL, agents INTEGER NOT NULL, cost_usd REAL NOT NULL,
  unpriced_sessions INTEGER NOT NULL, tok_in INTEGER NOT NULL, tok_out INTEGER NOT NULL, tok_cr INTEGER NOT NULL, tok_cw INTEGER NOT NULL,
  PRIMARY KEY (day, owner, model, project)
);
CREATE TABLE IF NOT EXISTS sessions_daily (
  day TEXT NOT NULL, outcome TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, plan TEXT NOT NULL,
  sessions INTEGER NOT NULL, duration_s INTEGER NOT NULL, max_duration_s INTEGER NOT NULL, agents INTEGER NOT NULL, blowouts INTEGER NOT NULL, max_context_pct REAL NOT NULL,
  PRIMARY KEY (day, outcome, model, effort, plan)
);
CREATE TABLE IF NOT EXISTS failures_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, class TEXT NOT NULL, tool TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (day, owner, class, tool)
);
CREATE TABLE IF NOT EXISTS fleet_daily (
  day TEXT PRIMARY KEY, active_people INTEGER NOT NULL, active_reporters INTEGER NOT NULL,
  sessions_started INTEGER NOT NULL, peak_live_sessions INTEGER NOT NULL,
  reporter_versions_json TEXT NOT NULL, engine_versions_json TEXT NOT NULL
);`,
  },
  {
    version: 23,
    // The client certificate each person's reporter authenticates with (#583, SPEC 7.7). Found by SHA-256 fingerprint, never by
    // subject or serial. Only the certificate is stored, never its key. A revoked row stays, so the history of a person's
    // certificates is kept; the certificates go with the person.
    sql: `
CREATE TABLE IF NOT EXISTS person_certificates (
  fingerprint_sha256 TEXT PRIMARY KEY, serial TEXT NOT NULL, issuer_fingerprint TEXT NOT NULL,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, cert_pem TEXT NOT NULL,
  not_before INTEGER NOT NULL, not_after INTEGER NOT NULL, issued_at INTEGER NOT NULL,
  revoked_at INTEGER, reason TEXT
);
CREATE INDEX IF NOT EXISTS person_certificates_person ON person_certificates(person_id);`,
  },
  {
    version: 24,
    // The `peers` option each session last reported (#838). A reporter's own value is derived from these: it takes part
    // while any of its live sessions does, so a `claude -p` run reporting false cannot switch the machine Off.
    sql: 'ALTER TABLE reporter_sessions ADD COLUMN peers INTEGER;',
  },
  {
    version: 25,
    // An explicit insertion order for the two tables that were ordered by SQLite's rowid on a tie (#822): a database with no rowid
    // has none to give. Existing rows take their rowid; a new row takes the next number (the stores add it on insert).
    sql: `
ALTER TABLE peer_messages ADD COLUMN seq INTEGER;
UPDATE peer_messages SET seq = rowid;
CREATE INDEX IF NOT EXISTS peer_messages_seq ON peer_messages(sent_at, seq);
ALTER TABLE person_certificates ADD COLUMN seq INTEGER;
UPDATE person_certificates SET seq = rowid;
CREATE INDEX IF NOT EXISTS person_certificates_seq ON person_certificates(person_id, seq);`,
  },
  {
    version: 26,
    // Open requests are listed oldest first, and two made in the same millisecond used to be told apart by their random id (#890). They
    // take an insertion number like peer messages do (migration 25). Existing rows are numbered by time and then id, as PostgreSQL step 2 does, because PostgreSQL
    // cannot recover the insertion order of rows made before the column and both adapters must list the same data the same way (#916). A new row gets the next number.
    sql: `
ALTER TABLE peer_requests ADD COLUMN seq INTEGER;
UPDATE peer_requests SET seq = o.n FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM peer_requests) o WHERE o.id = peer_requests.id;
CREATE INDEX IF NOT EXISTS peer_requests_seq ON peer_requests(created_at, seq);`,
  },
  {
    version: 27,
    // A machine can run more than one reporter (#849). A reporter row names the reporter that sent it; the key carries the name for any reporter but the
    // Claude Code one, so every row and ignore rule made before this keeps its key and becomes a `podium-reporter` row.
    sql: `ALTER TABLE reporters ADD COLUMN reporter_name TEXT NOT NULL DEFAULT 'podium-reporter';`,
  },
  {
    version: 28,
    // The harness that runs a session (#851) and who worked out its cost. Every session stored before this ran under Claude Code, and the cost
    // it has is Podium's own estimate (NULL cost_source), so the default marks existing rows as Claude Code.
    sql: `ALTER TABLE sessions ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude-code';
ALTER TABLE sessions ADD COLUMN cost_source TEXT;`,
  },
  {
    version: 29,
    // What a harness declares (#940): the capabilities it can report, its model's label and its model's provider. NULL means no report has
    // declared it, which is what every session stored before this, and every v1 session, is.
    sql: `ALTER TABLE sessions ADD COLUMN capabilities_json TEXT;
ALTER TABLE sessions ADD COLUMN model_label TEXT;
ALTER TABLE sessions ADD COLUMN model_provider TEXT;`,
  },
  {
    version: 30,
    // An agent's model label and provider (#945), as a session has since #940. NULL means no report gave one, which is every agent stored before this.
    sql: `ALTER TABLE agents ADD COLUMN model_label TEXT;
ALTER TABLE agents ADD COLUMN model_provider TEXT;`,
  },
  {
    version: 31,
    // The Chat page (#1034). A direct message records who wrote it, an agent or the owning person (every message stored before this was an agent's), and
    // when every agent in its conversation had left (hidden_at), so the conversation is kept for a grace period and comes back if the same peers return.
    // Group and General messages are tables of their own, one per audience, with the same row shape (the group's also carries its owner and group); a
    // direct message is never copied into either. A person's unread and mention counts are kept per thread.
    sql: `
ALTER TABLE peer_messages ADD COLUMN author TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE peer_messages ADD COLUMN hidden_at INTEGER;
CREATE INDEX IF NOT EXISTS peer_messages_hidden ON peer_messages(hidden_at);
CREATE TABLE group_messages (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, group_id TEXT NOT NULL, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, issue TEXT, project TEXT, milestone TEXT, reply_to TEXT,
  mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL
);
CREATE INDEX group_messages_channel ON group_messages(owner, group_id, created_at, seq);
CREATE INDEX group_messages_created ON group_messages(created_at);
CREATE TABLE public_messages (
  id TEXT PRIMARY KEY, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, issue TEXT, project TEXT, milestone TEXT, reply_to TEXT,
  mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL
);
CREATE INDEX public_messages_channel ON public_messages(created_at, seq);
CREATE TABLE chat_read_state (
  person TEXT NOT NULL, thread TEXT NOT NULL, last_read TEXT, unread INTEGER NOT NULL DEFAULT 0, mentions INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, PRIMARY KEY (person, thread)
);
CREATE INDEX chat_read_state_thread ON chat_read_state(thread);`,
  },
  {
    version: 32,
    // Who paused a person's link to another person's agent (#1034): the person, the agent's owner or an Admin, so only they (or an Admin) can resume it.
    // NULL means not paused, or paused before this was kept, which either owner may resume.
    sql: `ALTER TABLE peer_rights ADD COLUMN paused_by TEXT;`,
  },
  {
    version: 33,
    // An Admin reading a person's group or a Direct Message (#1034): one record per reading session, so the people in the thread can be told. It holds who,
    // which thread and when, never any text. A session is the Admin's reads of one thread with less than 30 minutes between them.
    // The Admin who paused a link is named with the pause (paused_by_admin), so the owner knows whom to ask.
    sql: `
ALTER TABLE peer_rights ADD COLUMN paused_by_admin TEXT;
CREATE TABLE chat_admin_reads (
  thread TEXT NOT NULL, admin_key TEXT NOT NULL, admin TEXT NOT NULL, started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (thread, admin_key, started_at)
);
CREATE INDEX chat_admin_reads_seen ON chat_admin_reads(last_seen_at);`,
  },
  {
    version: 34,
    // What an Admin record says (#1034): a reading (every record before this one), or one of the Admin's stops that stay on the record for good: removed all
    // messages, paused, resumed. The rows already there are readings, which the default says.
    sql: `ALTER TABLE chat_admin_reads ADD COLUMN kind TEXT NOT NULL DEFAULT 'read';`,
  },
  {
    version: 35,
    // An Admin record is kept until the person has seen it (#1051): who it is owed to (`people`) and who has seen it (`seen`), each a JSON list of folded names.
    // The rows already there owe nothing, so retention treats them as before.
    sql: `
ALTER TABLE chat_admin_reads ADD COLUMN people TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chat_admin_reads ADD COLUMN seen TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    version: 36,
    // The days the harness lets a person resume a session once it is closed (#1113), which is how long its chat is kept. NULL means no report has said, as for every
    // session stored before this: the default of 30 days applies.
    sql: 'ALTER TABLE sessions ADD COLUMN resume_window_days INTEGER;',
  },
  {
    version: 37,
    // The tool counts behind Admin > Reporting > Tools (#720), from every harness. Names and counts only: never a tool's input, a path or a
    // command. `tools_daily` is calls per tool; `tool_sessions_daily` is how many sessions made about that many calls (a bucket, so a
    // median and a 90th percentile survive being added across days); `harness_versions_daily` is how many reporters ran each version of a
    // harness. A day is a calendar day in the server's time zone and a session counts on the day it was last seen, as in migration 22.
    sql: `
CREATE TABLE IF NOT EXISTS tools_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL, calls INTEGER NOT NULL,
  PRIMARY KEY (day, harness, tool)
);
CREATE TABLE IF NOT EXISTS tool_sessions_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, bucket INTEGER NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, harness, bucket)
);
CREATE TABLE IF NOT EXISTS harness_versions_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, version TEXT NOT NULL, reporters INTEGER NOT NULL,
  PRIMARY KEY (day, harness, version)
);`,
  },
  {
    version: 38,
    // What each tool did beyond being called (#721), from every harness: counts only, never a tool's input, a path or an error's text. An agent
    // keeps its reporter's per-tool stats as JSON (NULL from a reporter that does not send them). `tool_stats_daily` is the day's totals per
    // harness and tool: failed calls, permission asks and how they ended, the ones answered from Podium, and the call lengths as JSON of
    // bucket to calls (a bucket is a step of 10%, so a median and a 95th percentile survive being added across days).
    sql: `
ALTER TABLE agents ADD COLUMN tool_stats_json TEXT;
CREATE TABLE IF NOT EXISTS tool_stats_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL,
  failed INTEGER NOT NULL, asked INTEGER NOT NULL, allowed INTEGER NOT NULL, denied INTEGER NOT NULL, podium INTEGER NOT NULL, times_json TEXT NOT NULL,
  PRIMARY KEY (day, harness, tool)
);`,
  },
  {
    version: 39,
    // How long sessions ran and waited on their person, which agents they launched, who ran them and when they overlapped (#722), behind Admin > Reporting
    // > Sessions and Usage. Names, counts and times only: never a question, a plan, a tool's input or a path.
    // `session_waits` is added up as reports arrive (a session is blocked on its person for a permission, a question or a plan) and goes with its session.
    // The four daily tables are written by the hourly retention like the others, per harness; the peak of an hour is upserted, so it never goes down.
    sql: `
CREATE TABLE IF NOT EXISTS session_waits (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  permission_ms INTEGER NOT NULL, permission_n INTEGER NOT NULL, question_ms INTEGER NOT NULL, question_n INTEGER NOT NULL, plan_ms INTEGER NOT NULL, plan_n INTEGER NOT NULL,
  tracked_since INTEGER NOT NULL, open_kind TEXT, open_since INTEGER
);
CREATE TABLE IF NOT EXISTS session_time_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, sessions INTEGER NOT NULL, duration_s INTEGER NOT NULL, max_duration_s INTEGER NOT NULL,
  tracked_sessions INTEGER NOT NULL, tracked_s INTEGER NOT NULL,
  permission_s INTEGER NOT NULL, permission_n INTEGER NOT NULL, question_s INTEGER NOT NULL, question_n INTEGER NOT NULL, plan_s INTEGER NOT NULL, plan_n INTEGER NOT NULL,
  PRIMARY KEY (day, harness)
);
CREATE TABLE IF NOT EXISTS agents_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, type TEXT NOT NULL, depth INTEGER NOT NULL, agents INTEGER NOT NULL,
  PRIMARY KEY (day, harness, type, depth)
);
CREATE TABLE IF NOT EXISTS person_sessions_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness)
);
CREATE TABLE IF NOT EXISTS hour_peaks_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, hour INTEGER NOT NULL, peak INTEGER NOT NULL,
  PRIMARY KEY (day, harness, hour)
);`,
  },
  {
    version: 40,
    // What sessions cost and how they ended (#723), behind Admin > Reporting > Tools, Spend and Sessions. `cost_daily` is a day's sessions of one harness, model and
    // effort: their count, the calls they made, the priced cost, the token split and how full their context was when they ended. `tool_cost_daily` is the sessions that
    // called one tool and what they cost. Counts, tokens and names only: never a prompt, a tool's input or a path. Written by the hourly retention like the other rollups.
    sql: `
CREATE TABLE IF NOT EXISTS cost_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  sessions INTEGER NOT NULL, priced_sessions INTEGER NOT NULL, calls INTEGER NOT NULL, priced_calls INTEGER NOT NULL, cost_usd REAL NOT NULL, call_cost_usd REAL NOT NULL,
  tok_in INTEGER NOT NULL, tok_out INTEGER NOT NULL, tok_cr INTEGER NOT NULL, tok_cw INTEGER NOT NULL,
  ended_low INTEGER NOT NULL, ended_mid INTEGER NOT NULL, ended_high INTEGER NOT NULL, ended_unknown INTEGER NOT NULL,
  compacted INTEGER NOT NULL, cleared INTEGER NOT NULL,
  PRIMARY KEY (day, harness, model, effort)
);
CREATE TABLE IF NOT EXISTS tool_cost_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL,
  sessions INTEGER NOT NULL, priced_sessions INTEGER NOT NULL, cost_usd REAL NOT NULL, calls INTEGER NOT NULL,
  PRIMARY KEY (day, harness, tool)
);`,
  },
  {
    version: 41,
    // What each version of a harness sent (#724), behind Admin > Reporting > Harness updates, so a hook, an event field or a tool name that stops after an update is found.
    // A session keeps what its reporter counted as JSON of signal name to count (NULL from a reporter that does not send it). `feature_versions_daily` is, per day, harness and
    // harness version, how many sessions sent each feature (`hook:...`, `field:...`, or `tool:...` from the tool counts), and how many sessions there were to compare
    // against (the reserved names `signals` and `tools`: the sessions whose reporter sent signals, and the sessions that have tool counts). Names and counts only.
    sql: `
ALTER TABLE sessions ADD COLUMN signals_json TEXT;
CREATE TABLE IF NOT EXISTS feature_versions_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, version TEXT NOT NULL, feature TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, harness, version, feature)
);
-- Which skills each person used and where each person worked (#724): names and counts only. A project is the repository's name and a branch is the git branch's name, both
-- already on the wall; never a path or a prompt. A day is a calendar day in the server's time zone and a session counts on the day it was last seen.
CREATE TABLE IF NOT EXISTS skills_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, harness TEXT NOT NULL, skill TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness, skill)
);
CREATE TABLE IF NOT EXISTS person_places_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, project TEXT NOT NULL, branch TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness, project, branch)
);`,
  },
  {
    version: 42,
    // How often sessions were answered from Podium and how long they had waited (#725), behind Admin > Reporting > Sessions. One row per day, harness, kind of answer
    // (`permission`, `question`, `plan` or `message`) and wait class, with how many answers fell in it. A wait class is a `timeBucket` of the milliseconds between the ask
    // opening and the answer being sent, and -1 for an answer that has no wait (a message goes to a session that is not waiting). Kinds, days and times only: never what
    // was said. Unlike the other daily tables it is written as each answer is taken and is not rebuilt from the stored sessions, because nothing else keeps an answer.
    sql: `
CREATE TABLE IF NOT EXISTS answers_daily (
  day TEXT NOT NULL, harness TEXT NOT NULL, kind TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (day, harness, kind, bucket)
);`,
  },
  {
    version: 43,
    // The fleet-wide token and cost queries (`WHERE t >= ?`, every tick and every five seconds) and the hourly retention delete (`WHERE t < ?`)
    // read `samples` by time alone, and its key starts with the session, so they scanned the whole table (#755). The same step is
    // PostgreSQL step 19 and MariaDB step 19.
    sql: 'CREATE INDEX IF NOT EXISTS samples_t ON samples(t);',
  },
  {
    version: 44,
    // Who an Admin record is still owed to (#1061): one row per person and record, there while the person has not seen it, so a person's unseen records are
    // read by the person (the key's first column) and not found by parsing the `people` and `seen` lists of every record. A row goes when the person sees the
    // record, when the person is deleted, or 90 days after the record's last read. The records already there are filled from their lists by the store, once,
    // because the lists are JSON text and SQL cannot split them the same way on every database. `chat_admin_reads.seen` is no longer written.
    sql: `
CREATE TABLE IF NOT EXISTS chat_admin_owed (
  person_key TEXT NOT NULL, thread TEXT NOT NULL, admin_key TEXT NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY (person_key, thread, admin_key, started_at)
);
CREATE INDEX IF NOT EXISTS chat_admin_owed_record ON chat_admin_owed(thread, admin_key, started_at);`,
  },
  {
    version: 45,
    // Public channels beside General (#1035). The audience is still the table (decision 61), so a public channel's messages stay in `public_messages`, now keyed by a
    // channel: every message already there is General's, and the column's default is its fixed key `general`. `public_channels` lists the others: the name is the
    // key (a lowercase slug, never changed), the description is at most 280 characters, the link is a kind and a reference, and `link_key` is the folded
    // `<kind>:<reference>` under a unique key so one link has one channel (a channel with no link keeps NULL, which never collides). The same step is PostgreSQL step 21
    // and MariaDB step 21. `created_by` is the opener's folded name and is emptied when that person is deleted.
    sql: `
ALTER TABLE public_messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'general';
CREATE INDEX IF NOT EXISTS public_messages_in_channel ON public_messages(channel, created_at, seq);
CREATE TABLE IF NOT EXISTS public_channels (
  name TEXT PRIMARY KEY, description TEXT NOT NULL DEFAULT '', link_kind TEXT, link_ref TEXT, link_key TEXT UNIQUE,
  created_by TEXT NOT NULL, created_by_name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);`,
  },
  {
    version: 46,
    // A person edits or deletes their own Chat message (#1269): `edited_at` is when the text last changed and `deleted_at` when the author deleted it (the row stays as a tombstone
    // with no text and no mentions, so the pages and their cursors do not move). Both are NULL for every message already there. `peer_messages` gets them now so that a direct
    // message can be edited and deleted without another migration. `author_id` is the id of the person who wrote the message (`people.id`, never reused), with no foreign key, so a
    // message kept after its person is deleted still names nobody and no one can match it; it is NULL for an agent's or a reporter's message. The ones that exist are given their
    // author's id by `fillAuthorIds`, right after the columns are added. The same step is PostgreSQL step 22 and MariaDB step 22.
    sql: `
ALTER TABLE group_messages ADD COLUMN edited_at INTEGER;
ALTER TABLE group_messages ADD COLUMN deleted_at INTEGER;
ALTER TABLE group_messages ADD COLUMN author_id INTEGER;
ALTER TABLE public_messages ADD COLUMN edited_at INTEGER;
ALTER TABLE public_messages ADD COLUMN deleted_at INTEGER;
ALTER TABLE public_messages ADD COLUMN author_id INTEGER;
ALTER TABLE peer_messages ADD COLUMN edited_at INTEGER;
ALTER TABLE peer_messages ADD COLUMN deleted_at INTEGER;
ALTER TABLE peer_messages ADD COLUMN author_id INTEGER;`,
    after: fillAuthorIds,
  },
  {
    version: 47,
    // The conversations of people and agents (#1278, DECISIONS 74): a fourth audience in its own tables, never merged with a channel's or `peer_messages`. A conversation has two or more
    // members, each a person (`member_ref` is `people.id` as text) or an agent (a session id), with who added them and when they joined or left. `members_key` is a hash of the sorted
    // `kind:ref` of the members who are in it now, so the conversation of a set of members is found without reading every conversation (it is an index, not a unique key: leaving or adding can
    // make two conversations hold the same members, and the oldest is the one found). A message keeps its writer's `people.id` (no foreign key, like `author_id` elsewhere), `handed_at`
    // when Podium handed it to an agent, and `seq` for the order within a millisecond. The same step is PostgreSQL step 23 and MariaDB step 23.
    sql: `
CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, created_by INTEGER, created_at INTEGER NOT NULL, members_key TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS conversations_members ON conversations(members_key);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL, added_by INTEGER, joined_at INTEGER NOT NULL, left_at INTEGER,
  PRIMARY KEY (conversation_id, member_kind, member_ref)
);
CREATE INDEX IF NOT EXISTS conversation_members_ref ON conversation_members(member_kind, member_ref);
CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL, author_id INTEGER, text TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, reply_to TEXT, seq INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER, handed_at INTEGER
);
CREATE INDEX IF NOT EXISTS conversation_messages_page ON conversation_messages(conversation_id, created_at, seq);
CREATE INDEX IF NOT EXISTS conversation_messages_created ON conversation_messages(created_at);`,
  },
  {
    version: 48,
    // Every agent has an id the server gives it, never reused (#1284). `id` is an auto-increment key, so a number is never handed out twice even after its row's session is deleted
    // (no foreign key, and rows are never removed); `session_id` is unique, so one session has one id and a new session (a `/clear` makes one) gets a new id, whatever name it takes.
    // `peer_messages.from_agent` and `to_agent` bind a message to the agent it was written by and aimed at (NULL for a person's end). The sessions that exist are given ids in the order
    // they started, and the messages the ids of their sessions, by `fillAgentIds`. The same step is PostgreSQL step 24 and MariaDB step 24.
    sql: `
CREATE TABLE IF NOT EXISTS agent_ids (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE);
ALTER TABLE peer_messages ADD COLUMN from_agent INTEGER;
ALTER TABLE peer_messages ADD COLUMN to_agent INTEGER;`,
    after: fillAgentIds,
  },
  {
    version: 49,
    // A session and a reporter belong to a person by id, never by name (#1284): `owner_id` is `people.id` (never reused, no foreign key), so a person who is deleted leaves rows that name
    // nobody and a newcomer with the same name inherits none of them. `owner` stays as the display text. NULL for the admin secret's rows and for a row whose owner matches no person;
    // `fillOwnerIds` gives the others their person's id. The same step is PostgreSQL step 25 and MariaDB step 25.
    sql: `
ALTER TABLE sessions ADD COLUMN owner_id INTEGER;
ALTER TABLE reporters ADD COLUMN owner_id INTEGER;`,
    after: fillOwnerIds,
  },
  {
    version: 50,
    // The peer-messaging tables belong to a person by id, never by name (#1284): `owner_id` is `people.id` on the rights, requests and messages, and the owner defaults are found by it. `owner` stays as
    // display text. NULL for a row whose owner matches no person. `fillPeerOwnerIds` gives the others their person's id, rewrites a person's end of a link (`person:<name>`) to `person:<id>`, and rekeys the
    // defaults. The same step is PostgreSQL step 26 and MariaDB step 26.
    sql: `
ALTER TABLE peer_rights ADD COLUMN owner_id INTEGER;
ALTER TABLE peer_requests ADD COLUMN owner_id INTEGER;
ALTER TABLE peer_messages ADD COLUMN owner_id INTEGER;
ALTER TABLE peer_owner_settings ADD COLUMN owner_id INTEGER;
CREATE INDEX IF NOT EXISTS peer_owner_settings_owner_id ON peer_owner_settings(owner_id);`,
    after: fillPeerOwnerIds,
  },
  {
    version: 51,
    // Chat belongs to a person by id, never by name (#1284), as sessions and reporters do (49): a person's group channel (`group_messages.owner_id`), their read counts and the Admin records
    // they are owed (`person_id`, with the older name key beside it now holding `#<id>`), and the channel they opened (`public_channels.created_by_id`). `people.id` is never reused and has no
    // foreign key, so a person who is deleted leaves rows that name nobody and a newcomer with the same name inherits none of them. NULL for a row whose name matched no person.
    // `fillChatPersonIds` gives the rest their person's id and rewrites the names inside thread names, flag scopes and the Admin records' `people` lists. The same step is PostgreSQL step 27 and MariaDB step 27.
    sql: `
ALTER TABLE group_messages ADD COLUMN owner_id INTEGER;
CREATE INDEX group_messages_owner ON group_messages(owner_id, created_at, seq);
ALTER TABLE chat_read_state ADD COLUMN person_id INTEGER;
CREATE INDEX chat_read_state_person ON chat_read_state(person_id, thread);
ALTER TABLE chat_admin_owed ADD COLUMN person_id INTEGER;
CREATE INDEX chat_admin_owed_person ON chat_admin_owed(person_id, thread);
ALTER TABLE public_channels ADD COLUMN created_by_id INTEGER;`,
    after: fillChatPersonIds,
  },
  {
    version: 52,
    // The daily rows that name a person are bound to the person by id (#1284), as sessions are in migration 49: `owner_id` is `people.id` (never reused, no foreign key), and 0 is no person (the
    // admin secret, or a person who was deleted). A row's key gains it, so a person deleted and a newcomer who takes the name keep apart their rows of one day; SQLite cannot change a key, so each
    // table is made again and its rows copied. `owner` stays as the display text. `fillDailyOwnerIds` gives the rows of people that exist their id and takes the group off the others. The same
    // step is PostgreSQL step 28 and MariaDB step 28.
    sql: `
CREATE TABLE usage_daily_new (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
  sessions INTEGER NOT NULL, agents INTEGER NOT NULL, cost_usd REAL NOT NULL,
  unpriced_sessions INTEGER NOT NULL, tok_in INTEGER NOT NULL, tok_out INTEGER NOT NULL, tok_cr INTEGER NOT NULL, tok_cw INTEGER NOT NULL, owner_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_id, owner, model, project)
);
INSERT INTO usage_daily_new (day, owner, group_name, model, project, sessions, agents, cost_usd, unpriced_sessions, tok_in, tok_out, tok_cr, tok_cw)
  SELECT day, owner, group_name, model, project, sessions, agents, cost_usd, unpriced_sessions, tok_in, tok_out, tok_cr, tok_cw FROM usage_daily;
DROP TABLE usage_daily;
ALTER TABLE usage_daily_new RENAME TO usage_daily;
CREATE TABLE failures_daily_new (
  day TEXT NOT NULL, owner TEXT NOT NULL, class TEXT NOT NULL, tool TEXT NOT NULL, count INTEGER NOT NULL, owner_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_id, owner, class, tool)
);
INSERT INTO failures_daily_new (day, owner, class, tool, count) SELECT day, owner, class, tool, count FROM failures_daily;
DROP TABLE failures_daily;
ALTER TABLE failures_daily_new RENAME TO failures_daily;
CREATE TABLE person_sessions_daily_new (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, sessions INTEGER NOT NULL, owner_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_id, owner, harness)
);
INSERT INTO person_sessions_daily_new (day, owner, group_name, harness, sessions) SELECT day, owner, group_name, harness, sessions FROM person_sessions_daily;
DROP TABLE person_sessions_daily;
ALTER TABLE person_sessions_daily_new RENAME TO person_sessions_daily;
CREATE TABLE skills_daily_new (
  day TEXT NOT NULL, owner TEXT NOT NULL, harness TEXT NOT NULL, skill TEXT NOT NULL, sessions INTEGER NOT NULL, owner_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_id, owner, harness, skill)
);
INSERT INTO skills_daily_new (day, owner, harness, skill, sessions) SELECT day, owner, harness, skill, sessions FROM skills_daily;
DROP TABLE skills_daily;
ALTER TABLE skills_daily_new RENAME TO skills_daily;
CREATE TABLE person_places_daily_new (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, project TEXT NOT NULL, branch TEXT NOT NULL, sessions INTEGER NOT NULL, owner_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, owner_id, owner, harness, project, branch)
);
INSERT INTO person_places_daily_new (day, owner, group_name, harness, project, branch, sessions) SELECT day, owner, group_name, harness, project, branch, sessions FROM person_places_daily;
DROP TABLE person_places_daily;
ALTER TABLE person_places_daily_new RENAME TO person_places_daily;`,
    after: fillDailyOwnerIds,
  },
  {
    version: 53,
    // Who a message of a conversation was for, and what became of it (#1282): one row per member a message went to or named. `named` is 1 for a member the writer addressed with an @ and 0 for one
    // that took a message sent to everyone; a message with no row, such as every message written before this step, was sent to everyone and keeps no delivery line. `state` is an agent's
    // `queued`, `delivered` or `dropped`, and NULL for a person, who is told by the unread count and not by a delivery. The same step is PostgreSQL step 29 and MariaDB step 29.
    sql: `
CREATE TABLE IF NOT EXISTS conversation_deliveries (
  conversation_id TEXT NOT NULL, message_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL, named INTEGER NOT NULL, state TEXT, state_at INTEGER,
  PRIMARY KEY (conversation_id, message_id, member_kind, member_ref)
);`,
  },
  {
    version: 54,
    // Every fact in one place (#1296): the columns and the index that nothing reads, or that hold what another column holds, go. `group_messages.owner` and `group_id` held the
    // id's key (`#<id>`) beside `owner_id`, and `group_messages_channel` was built on them and no query used it; `public_channels.created_by` was always empty beside `created_by_id`
    // and `created_by_name`; `peer_messages.handed` said once handed what `state` says; `peer_requests_owner` served no query; `conversations.created_by` is only what each other member's
    // `added_by` records. `updated_at` on the three message tables is the newest of the row's other times (`created_at`, `edited_at`, `deleted_at` and a mention's `stateAt`), so it is
    // worked out where a message is read. The earlier steps that read `group_messages.owner`, `public_channels.created_by` and `chat_read_state.person` have already run when this one does.
    // `DROP COLUMN` rewrites the whole table each time, so `group_messages`, which loses three, is made again once and its rows copied, as migration 52 does; the others lose one column each.
    // The same step is PostgreSQL step 30 and MariaDB step 30.
    sql: `
CREATE TABLE group_messages_new (
  id TEXT PRIMARY KEY, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
  issue TEXT, project TEXT, milestone TEXT, reply_to TEXT, mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL,
  edited_at INTEGER, deleted_at INTEGER, author_id INTEGER, owner_id INTEGER
);
INSERT INTO group_messages_new (id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, mentions_json, seq, edited_at, deleted_at, author_id, owner_id)
  SELECT id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, mentions_json, seq, edited_at, deleted_at, author_id, owner_id FROM group_messages;
DROP TABLE group_messages;
ALTER TABLE group_messages_new RENAME TO group_messages;
CREATE INDEX group_messages_owner ON group_messages(owner_id, created_at, seq);
CREATE INDEX group_messages_created ON group_messages(created_at);
ALTER TABLE public_messages DROP COLUMN updated_at;
ALTER TABLE conversation_messages DROP COLUMN updated_at;
ALTER TABLE public_channels DROP COLUMN created_by;
ALTER TABLE peer_messages DROP COLUMN handed;
DROP INDEX IF EXISTS peer_requests_owner;
ALTER TABLE conversations DROP COLUMN created_by;`,
  },
  {
    version: 55,
    // A person's counts in a thread, in one place (#1296). The row is found by the person's id and the thread, which is its key now: `person` (`#<id>`, the older name key still in the key) goes with the second
    // index on the same two columns, and so do `last_read` and `updated_at`, which were written and never read. A row at zero says what no row says (`emptyReadState` answers a thread with none), so
    // those are not copied, and nor is a row that names no person (`person_id` NULL: nothing can read, bump or clear it). Every count that is not zero is kept. SQLite cannot change a key, so the table is
    // made again and its rows copied, as migration 52 does. The same step is PostgreSQL step 31 and MariaDB step 31.
    sql: `
CREATE TABLE chat_read_state_new (
  person_id INTEGER NOT NULL, thread TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, mentions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (person_id, thread)
);
INSERT INTO chat_read_state_new (person_id, thread, unread, mentions)
  SELECT person_id, thread, unread, mentions FROM chat_read_state WHERE person_id IS NOT NULL AND (unread > 0 OR mentions > 0);
DROP TABLE chat_read_state;
ALTER TABLE chat_read_state_new RENAME TO chat_read_state;
CREATE INDEX chat_read_state_thread ON chat_read_state(thread);`,
  },
  {
    version: 56,
    // A delivery is found by its message (#1296). `conversation_id` was the message's own conversation said again, and the key that led with it left the purge no way in but a scan of every
    // delivery; the key is `(message_id, member_kind, member_ref)` now, and a conversation's deliveries are those of its messages. The table is made again and its rows copied, as migration 52
    // does, and made `WITHOUT ROWID` as DECISIONS 78 allows: a row is kept in its key's own order and not twice, once in the table and once in the key's index (PHYSICAL in `contractAdapter.ts`
    // declares it). That part is SQLite's alone, so PostgreSQL step 32 and MariaDB step 32 change the key and the column and nothing else.
    sql: `
CREATE TABLE conversation_deliveries_new (
  message_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL, named INTEGER NOT NULL, state TEXT, state_at INTEGER,
  PRIMARY KEY (message_id, member_kind, member_ref)
) WITHOUT ROWID;
INSERT INTO conversation_deliveries_new (message_id, member_kind, member_ref, member_name, named, state, state_at)
  SELECT message_id, member_kind, member_ref, member_name, named, state, state_at FROM conversation_deliveries;
DROP TABLE conversation_deliveries;
ALTER TABLE conversation_deliveries_new RENAME TO conversation_deliveries;`,
  },
  {
    version: 57,
    // What an Admin record is owed to, found by the person's id (#1296). `person_key` (`#<id>`, the name key the table began with) said the id again and was part of the key, and `chat_admin_owed_person`
    // indexed the id beside it; the key is `(person_id, thread, admin_key, started_at)` now and a person's rows are its prefix. A row that names no person (`person_id` NULL) is not copied: nothing can see it, and
    // the step that gave the others their id (51) already removed them. The table is made again and its rows copied, as migration 52 does, and made `WITHOUT ROWID`, as migration 56 does the deliveries (DECISIONS 78):
    // all of a row is its key. Then the lists of the records made before this table existed fill it, once (`fillOwed`), which needs the `seen` list the next step drops. The same step is PostgreSQL step 33 and MariaDB step 33.
    sql: `
CREATE TABLE chat_admin_owed_new (
  person_id INTEGER NOT NULL, thread TEXT NOT NULL, admin_key TEXT NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, thread, admin_key, started_at)
) WITHOUT ROWID;
INSERT INTO chat_admin_owed_new (person_id, thread, admin_key, started_at)
  SELECT person_id, thread, admin_key, started_at FROM chat_admin_owed WHERE person_id IS NOT NULL;
DROP TABLE chat_admin_owed;
ALTER TABLE chat_admin_owed_new RENAME TO chat_admin_owed;
CREATE INDEX chat_admin_owed_record ON chat_admin_owed(thread, admin_key, started_at);`,
    after: fillOwed,
  },
  {
    version: 58,
    // An Admin record no longer keeps the list of who has seen it (#1296): a record is seen when its row in `chat_admin_owed` is deleted, so `seen` has held `[]` for every record made since that table was made, and the
    // fill in step 57 was the last to read it. `people`, the list the record was made with, stays: deleting a person decides from it whether a record other people had seen is kept. The same step is PostgreSQL step 34 and MariaDB step 34.
    sql: 'ALTER TABLE chat_admin_reads DROP COLUMN seen;',
  },
  {
    version: 59,
    // A person's counts in a thread are laid out `WITHOUT ROWID` (DECISIONS 78), as the deliveries and the owed rows are in 56 and 57: the key is the person's id and the thread, and a row is little more than its key, so the table
    // and the key's index held it twice. The table is made again and its rows copied; the key, the columns and the index on the thread are as migration 55 left them, and nothing outside SQLite changes.
    sql: `
CREATE TABLE chat_read_state_new (
  person_id INTEGER NOT NULL, thread TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, mentions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (person_id, thread)
) WITHOUT ROWID;
INSERT INTO chat_read_state_new (person_id, thread, unread, mentions) SELECT person_id, thread, unread, mentions FROM chat_read_state;
DROP TABLE chat_read_state;
ALTER TABLE chat_read_state_new RENAME TO chat_read_state;
CREATE INDEX chat_read_state_thread ON chat_read_state(thread);`,
  },
  {
    version: 60,
    // Two reads that scanned a table read an index now (#1296). Every insert into `peer_messages`, `group_messages`, `public_messages`, `conversation_messages` and `peer_requests` takes the next `seq` from
    // `SELECT COALESCE(MAX(seq), 0) + 1` over its table, and no index began with `seq`, so each insert read a whole index: 5 to 8 ms at 300,000 rows on SQLite, and the time grew with the table. An index on `seq`
    // answers MAX from its last entry. And `peer_messages` was read by `owner_id` (`conversations`, `ownerConversations`, `gone`) with no index on it, so each read scanned every message of every person. The index is
    // `(owner_id, sent_at, seq)`, the order those reads sort in, because on MariaDB an index on `owner_id` alone loses to the `seq` index for the read of an ended agent (`gone`), which
    // sorts and stops at the first row: about 1 s against 5 ms at 300,000 messages of 50 owners. On PostgreSQL the narrow index is as fast once the table has statistics and is 33 bytes a row smaller, but every
    // adapter has the same index, so this is the one.
    // The same step is PostgreSQL step 35 and MariaDB step 35.
    sql: `
CREATE INDEX peer_messages_counter ON peer_messages(seq);
CREATE INDEX group_messages_counter ON group_messages(seq);
CREATE INDEX public_messages_counter ON public_messages(seq);
CREATE INDEX conversation_messages_counter ON conversation_messages(seq);
CREATE INDEX peer_requests_counter ON peer_requests(seq);
CREATE INDEX peer_messages_owner ON peer_messages(owner_id, sent_at, seq);`,
  },
  {
    version: 61,
    // An owner's defaults are found by the person's id alone (#1296). `owner_lower` was the folded name the table began with, then (#1284) the id as text, so it said `owner_id` a second time as the key, and
    // `peer_owner_settings_owner_id` indexed `owner_id` beside it: the person's id was stored three times. The key is `owner_id` now, and it is the table's row id, so a row is stored once. A row with no `owner_id` is dropped
    // (nothing reads one, and step 50 already removed every one that was not provably a person's), and so are the rows of an `owner_id` that has more than one (no code writes that; nothing says which is the person's,
    // so they have the server's defaults). SQLite cannot change a key, so the table is made again and its rows copied, as migration 52 does. The same step is PostgreSQL step 36 and MariaDB step 36.
    sql: `
CREATE TABLE peer_owner_settings_new (
  owner_id INTEGER PRIMARY KEY, trust INTEGER NOT NULL DEFAULT 0, on_request TEXT NOT NULL DEFAULT 'ask', new_send TEXT NOT NULL DEFAULT 'ask', limits_json TEXT
);
INSERT INTO peer_owner_settings_new (owner_id, trust, on_request, new_send, limits_json)
  SELECT owner_id, trust, on_request, new_send, limits_json FROM peer_owner_settings
  WHERE owner_id IS NOT NULL AND owner_id NOT IN (SELECT owner_id FROM peer_owner_settings WHERE owner_id IS NOT NULL GROUP BY owner_id HAVING COUNT(*) > 1);
DROP TABLE peer_owner_settings;
ALTER TABLE peer_owner_settings_new RENAME TO peer_owner_settings;`,
  },
  {
    version: 62,
    // An Admin's stop on a person's messaging links or on a public channel they opened keeps its words with its record (#1328), so the person's reporter session can be shown it from the record until they have seen it, across a restart. The words name a reporter or a channel and never hold message text. The same step is PostgreSQL step 37 and MariaDB step 37.
    sql: `ALTER TABLE chat_admin_reads ADD COLUMN detail TEXT NOT NULL DEFAULT '';`,
  },
  {
    version: 63,
    // A person can be in several groups (#1390). `person_groups` holds each membership with the time it was added, and `people.group_id` goes, so a membership is kept once. A membership that
    // exists has no recorded time, so it takes the person's own `created_at`, which is earlier than any membership added later. `group_changes` records every membership added or removed, by the
    // person's and the group's id with the group's name at the time and who did it; it has no foreign key, so it outlives both. The same step is PostgreSQL step 38 and MariaDB step 38.
    sql: `
CREATE TABLE person_groups (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, added_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, group_id)
);
CREATE INDEX person_groups_group ON person_groups(group_id, person_id);
INSERT INTO person_groups (person_id, group_id, added_at) SELECT id, group_id, created_at FROM people WHERE group_id IS NOT NULL;
ALTER TABLE people DROP COLUMN group_id;
CREATE TABLE group_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, person_id INTEGER NOT NULL, group_id INTEGER NOT NULL, group_name TEXT NOT NULL,
  action TEXT NOT NULL, by_id INTEGER, by_name TEXT NOT NULL
);`,
  },
  {
    version: 64,
    // The label of a development or nightly build is put together from its version, its commit and, for a nightly, its day (#1394, DECISIONS 84). A reporter row keeps the build and the day beside its version, and a session keeps the day beside its build, so a console can label what it lists. A row stored before holds none of them: it is null, and a later report sets it. The same step is PostgreSQL step 39 and MariaDB step 39.
    sql: `
ALTER TABLE reporters ADD COLUMN reporter_build TEXT;
ALTER TABLE reporters ADD COLUMN reporter_nightly TEXT;
ALTER TABLE sessions ADD COLUMN reporter_nightly TEXT;`,
  },
  {
    version: 65,
    // A reporter row keeps how it last proved who it is, `certificate` or `token`, and a token reporter the server refused over HTTP is remembered by the person it belongs to (#684, DECISIONS 86).
    // A row stored before holds no kind: it is null until the reporter reports again. `reporter_refusals` holds one row per person and source address, never a token, and goes with the person.
    // The same step is PostgreSQL step 40 and MariaDB step 40.
    sql: `
ALTER TABLE reporters ADD COLUMN credential_kind TEXT;
CREATE TABLE reporter_refusals (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, source_address TEXT NOT NULL, machine_name TEXT, reason TEXT NOT NULL,
  first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, refusals INTEGER NOT NULL,
  PRIMARY KEY (person_id, source_address)
);
CREATE INDEX reporter_refusals_last ON reporter_refusals(last_at);`,
  },
  {
    version: 66,
    // Projects of the brain (#1396, SPEC 13.3). A project has a shown name and is found by its repository names (`project_names`, one row per name key, so a name belongs to one project; the key is the name folded to lower case
    // in code, which is ASCII only). A group assigned to a project makes its people members (`project_groups`); an Admin appoints maintainers (`project_maintainers`). `session_projects` keeps the project a session
    // started in, with the folder and the repository name its first report gave, and `directory_rules` a person's name for a folder with no remote on one machine. `project_changes` records every group assigned or removed and
    // every maintainer appointed or removed, with the names at the time and no foreign key, so it outlives them (the notices of #1433 read it). All are new, so no row is rewritten. The same step is PostgreSQL step 41 and MariaDB step 41.
    sql: `
CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE project_names (
  name_key TEXT PRIMARY KEY, name TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, added_at INTEGER NOT NULL
);
CREATE INDEX project_names_project ON project_names(project_id, added_at);
CREATE TABLE project_groups (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, assigned_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, group_id)
);
CREATE INDEX project_groups_group ON project_groups(group_id, project_id);
CREATE TABLE project_maintainers (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  appointed_at INTEGER NOT NULL, by_id INTEGER, by_name TEXT NOT NULL,
  PRIMARY KEY (project_id, person_id)
);
CREATE TABLE session_projects (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  owner_id INTEGER, machine_id TEXT NOT NULL, root TEXT NOT NULL, origin TEXT, started_at INTEGER NOT NULL
);
CREATE INDEX session_projects_owner ON session_projects(owner_id, machine_id);
CREATE TABLE directory_rules (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, machine_id TEXT NOT NULL, directory TEXT NOT NULL, project_name TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, machine_id, directory)
);
CREATE TABLE project_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, kind TEXT NOT NULL, project_id INTEGER NOT NULL, project_name TEXT NOT NULL, group_id INTEGER, group_name TEXT,
  person_id INTEGER, person_name TEXT, by_id INTEGER, by_name TEXT NOT NULL
);`,
  },
  {
    version: 67,
    // What a person decides about the brain for each of their reporters (#1395, SPEC 13.1 and 13.3). `brain_reporters` holds the mode the person chose (`sync` or `memory`), whether the brain is on for the reporter (`enabled`; a reporter with no row is off) and the person who set it. Since #1689, turning it off sets the mode back to `sync` and the folder sync to `off`.
    // `brain_agent_maintainers` holds the permission, off by default, for a reporter's agents to act as maintainer in one project. A reporter key is the key of the `reporters` table, with no foreign key to it: a reporter taken
    // off the list keeps what its person set, and comes back with it if it reports again. Both are new, so no row is rewritten. The same step is PostgreSQL step 42 and MariaDB step 42.
    sql: `
CREATE TABLE brain_reporters (
  reporter_key TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, mode TEXT NOT NULL, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX brain_reporters_person ON brain_reporters(person_id, reporter_key);
CREATE TABLE brain_agent_maintainers (
  reporter_key TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, granted_at INTEGER NOT NULL,
  PRIMARY KEY (reporter_key, project_id)
);
CREATE INDEX brain_agent_maintainers_person ON brain_agent_maintainers(person_id, reporter_key, project_id);`,
  },
  {
    version: 68,
    // The record of replaced credentials (#1434, SPEC 13.13). `credential_replacements` has one row for each Rotate token, Issue new token and Reissue config: who did it (`by_name` as it was then, `by_id` the Admin's person,
    // null for the admin secret), when, the fingerprint of the certificate a reissue replaced, and the first console sign-in or reporter connection with the new credential (`first_used_*`, filled once). `id` is made by the
    // server, so every database has the same key, and `seq` is the database's own insertion order, which every list ends on, because a generated id is no order for two rows at one time. `credential_replacement_told` names the people told of each: the person and the maintainers of their projects. Both go with their person. Both are new, so no row is
    // rewritten. The same step is PostgreSQL step 43 and MariaDB step 43.
    sql: `
CREATE TABLE credential_replacements (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, kind TEXT NOT NULL, t INTEGER NOT NULL, by_name TEXT NOT NULL, by_id INTEGER,
  fingerprint_replaced TEXT, first_used_at INTEGER, first_used_detail TEXT
);
CREATE INDEX credential_replacements_person ON credential_replacements(person_id, t, seq);
CREATE INDEX credential_replacements_fingerprint ON credential_replacements(fingerprint_replaced);
CREATE TABLE credential_replacement_told (
  replacement_id TEXT NOT NULL REFERENCES credential_replacements(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (replacement_id, person_id)
);
CREATE INDEX credential_replacement_told_person ON credential_replacement_told(person_id, replacement_id);`,
  },
  {
    version: 69,
    // Group names follow the channel naming format (#1504, DECISIONS 88 rule 2). `groups.built_in` flags the built-in administrators group, so it is found by the flag and never by its name: the one group called
    // Administrators (since #172) is adopted here, by the name it has until this step renames it, and nothing reads a name after it. `group_renames` keeps every group the conversion renamed, for the Admins to be told, with no
    // foreign key so it outlives the group. `convertGroupNames` then renames the groups that exist. The same step is PostgreSQL step 44 and MariaDB step 44.
    sql: `
ALTER TABLE groups ADD COLUMN built_in INTEGER NOT NULL DEFAULT 0;
UPDATE groups SET built_in = 1 WHERE name_lower = 'administrators';
CREATE TABLE group_renames (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, group_id INTEGER NOT NULL, old_name TEXT NOT NULL, new_name TEXT NOT NULL
);`,
    after: convertGroupNames,
  },
  {
    version: 70,
    // Group channels (#1486, DECISIONS 88): the private channel of a group of two or more, a fifth audience with its own tables, none of them named `group_*` (My group's name). `gchannels.id` is the id of its group,
    // for life; the channel keeps its own name, which is the group's while it is live and the name to restore while the group is archived, because archiving a group renames it `<name>-<archiveEpoch>` to free the name
    // (`groups.archived_at` is set in the same transaction as `gchannels.archived_at`, and a group with no channel is archived the same way). `gchannel_messages` has the shape of `public_messages` with the channel's
    // id; `gchannel_agents` holds the agents a person joined, by session and owner. Membership lines are not stored here: they are read from `group_changes` (the archive and unarchive of a channel are rows of it with no
    // person, `person_id` 0), which gets an index on its group. Every group that has two members or more gets a channel, made at the time its second member was added. No foreign key, as the other Chat tables have none.
    // The same step is PostgreSQL step 45 and MariaDB step 45.
    sql: `
ALTER TABLE groups ADD COLUMN archived_at INTEGER;
CREATE TABLE gchannels (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, archived_at INTEGER, archived_by_id INTEGER, archived_by_name TEXT,
  unarchived_at INTEGER, unarchived_by_id INTEGER, unarchived_by_name TEXT
);
CREATE TABLE gchannel_messages (
  id TEXT PRIMARY KEY, channel_id INTEGER NOT NULL, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
  issue TEXT, project TEXT, milestone TEXT, reply_to TEXT, mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL, author_id INTEGER, edited_at INTEGER, deleted_at INTEGER
);
CREATE INDEX gchannel_messages_channel ON gchannel_messages(channel_id, created_at, seq);
CREATE INDEX gchannel_messages_created ON gchannel_messages(created_at);
CREATE INDEX gchannel_messages_counter ON gchannel_messages(seq);
CREATE TABLE gchannel_agents (
  channel_id INTEGER NOT NULL, session_id TEXT NOT NULL, owner_id INTEGER NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (channel_id, session_id)
);
CREATE INDEX gchannel_agents_owner ON gchannel_agents(owner_id);
CREATE INDEX group_changes_group ON group_changes(group_id, t, id);
INSERT INTO gchannels (id, name, created_at)
  SELECT g.id, g.name, (SELECT o.added_at FROM person_groups o JOIN people op ON op.id = o.person_id WHERE o.group_id = g.id AND op.revoked_at IS NULL ORDER BY o.added_at, o.person_id LIMIT 1 OFFSET 1)
  FROM groups g WHERE (SELECT COUNT(*) FROM person_groups c JOIN people cp ON cp.id = c.person_id WHERE c.group_id = g.id AND cp.revoked_at IS NULL) >= 2 ORDER BY g.id;`,
  },
  {
    version: 71,
    // The daily rows that name a group are bound to the group by id (#1505, DECISIONS 88 rule 13, as owner_id binds a person, #1284): `group_id` is `groups.id`, never reused (the key is AUTOINCREMENT), and 0 is no group.
    // The key does not change, so each table only gains the column. `group_name` stays as the name kept with the row, for a row with no group and for a group that no longer exists; reports look the name up by the id.
    // Existing rows are given the group of their name by `fillDailyGroupIds`; the rest keep 0 and their
    // text. A rename, an archive or an unarchive of a group changes no row. The same step is PostgreSQL step 46 and MariaDB step 46.
    sql: `
ALTER TABLE usage_daily ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE person_sessions_daily ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE person_places_daily ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;`,
    after: fillDailyGroupIds,
  },
  {
    version: 72,
    // Who is told of a change to a group's channel is stored with the change (#1488, DECISIONS 88 rule 9). `group_change_told` has one row for each person told of one `group_changes` line, by the line's id and
    // the group's and the person's id (never a name), with why (`member`, `removed` for the person who was removed or revoked, `admin` for an Admin who is not a member told of an archive) and when they acknowledged it
    // (null until they do). It is written in the step that writes the line, has no foreign key (as `group_changes` has none, so it outlives the group and the person's name), and is found by the person. A line already
    // there is told to nobody: the table starts empty and nothing becomes owed. The same step is PostgreSQL step 47 and MariaDB step 47.
    sql: `
CREATE TABLE group_change_told (
  change_id INTEGER NOT NULL, group_id INTEGER NOT NULL, person_id INTEGER NOT NULL, kind TEXT NOT NULL, acked_at INTEGER,
  PRIMARY KEY (change_id, person_id)
);
CREATE INDEX group_change_told_person ON group_change_told(person_id, change_id);`,
  },
  {
    version: 73,
    // The built-in Administrators group's channel always exists (#1493, DECISIONS 88 rules 6, 7 and 11), whatever the number of Admins: the two-member rule of step 70 left it out while the group held fewer than two.
    // It is made here, with the id of the group (found by `built_in`, never by name) and its name, and dated as the group is; one made by step 70 is kept as it is. From now on `ensureChannel` makes it too, so a
    // group the flag marks never lacks one. The same step is PostgreSQL step 48 and MariaDB step 48.
    sql: `
INSERT INTO gchannels (id, name, created_at) SELECT g.id, g.name, g.created_at FROM groups g WHERE g.built_in = 1 AND NOT EXISTS (SELECT 1 FROM gchannels x WHERE x.id = g.id);`,
  },
  {
    version: 74,
    // The permanent delete of an archived group channel (#1496, DECISIONS 88). `groups.deleted_at` is set when the delete has run: the row stays (its id is never given out again, and the spend rows keep it) under a name that
    // is no group's. `channel_delete_requests` holds one request for each group, with when it lapses (seven days) and its state (`open`, `refused` or `expired`; an ended one stays until a new request replaces it),
    // and `channel_delete_answers` one row for each Admin named when it was asked, with whether they have approved. Neither has a foreign key, as the Chat tables have none. `group_changes.detail` holds the counts
    // of a request's notices (JSON, never a name). All are new, so no row is rewritten. The same step is PostgreSQL step 49 and MariaDB step 49.
    sql: `
ALTER TABLE groups ADD COLUMN deleted_at INTEGER;
ALTER TABLE group_changes ADD COLUMN detail TEXT;
CREATE TABLE channel_delete_requests (
  group_id INTEGER PRIMARY KEY, requested_at INTEGER NOT NULL, requested_by_id INTEGER NOT NULL, requested_by_name TEXT NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
  ended_at INTEGER, ended_by_id INTEGER, ended_by_name TEXT, admins_at_start INTEGER NOT NULL
);
CREATE INDEX channel_delete_requests_state ON channel_delete_requests(state, expires_at);
CREATE TABLE channel_delete_answers (
  group_id INTEGER NOT NULL, person_id INTEGER NOT NULL, person_name TEXT NOT NULL, answer TEXT NOT NULL, answered_at INTEGER, PRIMARY KEY (group_id, person_id)
);
CREATE INDEX channel_delete_answers_person ON channel_delete_answers(person_id, group_id);`,
  },
  {
    version: 75,
    // The memory of the brain (#1397, SPEC 13.2 and 13.9, DECISIONS 82). `brain_memories` holds a memory without its text: personal (`owner_id` is a `people.id`) or the project's (no owner), its state, its current version, the change counter
    // (`rev`) and the random id of its last change. `owner_id` has no foreign key, so a project memory and every history outlive a person; a deleted person's personal memories are purged by the store. `brain_versions` holds each version with its
    // content, and `brain_version_tags`, `brain_version_refs` and `brain_resources` hold what hangs on it, all by the version's random id and none with a foreign key to a person; they go with their version. `brain_edges` links two memories.
    // `brain_requests` holds a request bound to the version it was made from, and its proposed text only while it is open. `brain_queries` holds what a person searched for, for them alone, and goes with them (a foreign key). `brain_changes`
    // holds the random id of each change, for the tombstone retention. `seq` is the database's own insertion order, which every list ends on. All are new, so no row is rewritten. The same step is PostgreSQL step 50 and MariaDB step 50.
    sql: `
CREATE TABLE brain_memories (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, owner_id INTEGER, project_id INTEGER, type TEXT NOT NULL, state TEXT NOT NULL, version_id TEXT,
  written_by TEXT NOT NULL, written_by_name TEXT NOT NULL, approved_by TEXT, approved_at INTEGER, source_memory TEXT, source_version TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  last_used INTEGER, trashed_at INTEGER, trashed_by TEXT, trashed_by_name TEXT, trashed_from TEXT, deleted_at INTEGER, deleted_by TEXT, deleted_by_name TEXT, delete_reason TEXT,
  rev INTEGER NOT NULL, last_change TEXT NOT NULL, versions_checked_at INTEGER NOT NULL
);
CREATE INDEX brain_memories_owner ON brain_memories(owner_id, state, updated_at, seq);
CREATE INDEX brain_memories_project ON brain_memories(project_id, state, updated_at, seq);
CREATE INDEX brain_memories_trashed ON brain_memories(state, trashed_at);
CREATE INDEX brain_memories_deleted ON brain_memories(state, deleted_at);
CREATE INDEX brain_memories_checked ON brain_memories(versions_checked_at, id);
CREATE TABLE brain_versions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, parent_id TEXT, parent2_id TEXT,
  author_kind TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, asked_by TEXT, approved_by TEXT, t INTEGER NOT NULL, hash TEXT NOT NULL,
  type TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX brain_versions_memory ON brain_versions(memory_id, t, seq);
CREATE TABLE brain_version_tags (
  version_id TEXT NOT NULL REFERENCES brain_versions(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (version_id, tag)
);
CREATE TABLE brain_version_refs (
  version_id TEXT NOT NULL REFERENCES brain_versions(id) ON DELETE CASCADE, pos INTEGER NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (version_id, pos)
);
CREATE TABLE brain_resources (
  version_id TEXT NOT NULL REFERENCES brain_versions(id) ON DELETE CASCADE, id TEXT NOT NULL, pos INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, content TEXT NOT NULL,
  PRIMARY KEY (version_id, id)
);
CREATE TABLE brain_edges (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, from_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, UNIQUE (kind, from_id, to_id)
);
CREATE INDEX brain_edges_to ON brain_edges(to_id, seq);
CREATE TABLE brain_requests (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, action TEXT NOT NULL, memory_id TEXT, project_id INTEGER NOT NULL, requester_id INTEGER NOT NULL, requester_name TEXT NOT NULL,
  base_version TEXT, content_json TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER, decided_by TEXT
);
CREATE INDEX brain_requests_memory ON brain_requests(memory_id, created_at, seq);
CREATE INDEX brain_requests_requester ON brain_requests(requester_id, state);
CREATE INDEX brain_requests_decided ON brain_requests(decided_at, seq);
CREATE TABLE brain_queries (
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, t INTEGER NOT NULL, session_id TEXT NOT NULL, project_id INTEGER, text TEXT NOT NULL,
  result_ids TEXT NOT NULL, ms INTEGER NOT NULL
);
CREATE INDEX brain_queries_owner ON brain_queries(owner_id, t);
CREATE INDEX brain_queries_t ON brain_queries(t, id);
CREATE TABLE brain_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, memory_id TEXT NOT NULL, t INTEGER NOT NULL, kind TEXT NOT NULL, rev INTEGER NOT NULL
);
CREATE INDEX brain_changes_t ON brain_changes(t, seq);
CREATE INDEX brain_changes_memory ON brain_changes(memory_id, rev);`,
  },
  {
    version: 76,
    // The memory log (#1427, SPEC 13.13, DECISIONS 82): one row for each touch of a memory, with who (`person_id`, and the agent and session when one acted), when, the memory and the act, and never any text.
    // `owner_id` is the person whose log the row shows in (the owner of a personal memory, and for a `session-load` the person whose session it was) and `project_id` the project's log it shows in. A `session-load` names
    // no memory and holds the JSON list of the ids it loaded in `loaded`. There is no foreign key: a row outlives the person and is removed by the store's sweep with the memory's tombstone, never by the memory's delete.
    // The table is new, so no row is rewritten. The same step is PostgreSQL step 51 and MariaDB step 51.
    sql: `
CREATE TABLE brain_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, act TEXT NOT NULL, memory_id TEXT, owner_id INTEGER, project_id INTEGER, person_id INTEGER, agent_id TEXT, agent_name TEXT, session_id TEXT, loaded TEXT
);
CREATE INDEX brain_log_project ON brain_log(project_id, t, seq);
CREATE INDEX brain_log_owner ON brain_log(owner_id, t, seq);
CREATE INDEX brain_log_memory ON brain_log(memory_id, t, seq);
CREATE INDEX brain_log_act ON brain_log(act, t, seq);`,
  },
  {
    version: 77,
    // Weight, votes and flags (#1400, SPEC 13.4 and 13.9, DECISIONS 82). `brain_memories` gets the use part, the vote part and when both were last faded to (`weight_at`); a memory that exists has 0 and 0, which is no weight, so no row is
    // rewritten and no upgrade case is needed. `brain_votes` holds one current vote for each person and memory: the key holds the person's id and neither part of it can be NULL, because a NULL in a unique key lets duplicates through on
    // all three databases. `brain_vote_events` and `brain_use_days` are the weight history and hold no person at all (a vote id pairs a withdrawal with its vote and leads to none). `brain_use_marks` says a person's use of a memory
    // was counted on a UTC day, so a second one is not, and is removed once the day is two days old. A person's votes and marks go with the person; every row goes with its memory. The same step is PostgreSQL step 52 and MariaDB step 52.
    sql: `
ALTER TABLE brain_memories ADD COLUMN weight_use REAL NOT NULL DEFAULT 0;
ALTER TABLE brain_memories ADD COLUMN weight_vote REAL NOT NULL DEFAULT 0;
ALTER TABLE brain_memories ADD COLUMN weight_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX brain_memories_weight ON brain_memories(weight_at, id);
CREATE TABLE brain_votes (
  memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, vote_id TEXT NOT NULL, agent_id TEXT NOT NULL,
  reason TEXT NOT NULL, amount REAL NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (memory_id, person_id)
);
CREATE INDEX brain_votes_person ON brain_votes(person_id);
CREATE INDEX brain_votes_t ON brain_votes(t, memory_id, person_id);
CREATE TABLE brain_vote_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, vote_id TEXT NOT NULL, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, event TEXT NOT NULL, reason TEXT NOT NULL, amount REAL NOT NULL, t INTEGER NOT NULL
);
CREATE INDEX brain_vote_events_memory ON brain_vote_events(memory_id, seq);
CREATE TABLE brain_use_days (
  memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, day INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (memory_id, day, kind)
);
CREATE TABLE brain_use_marks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, day INTEGER NOT NULL, kind TEXT NOT NULL,
  UNIQUE (memory_id, person_id, day, kind)
);
CREATE INDEX brain_use_marks_day ON brain_use_marks(day, seq);
CREATE INDEX brain_use_marks_person ON brain_use_marks(person_id);`,
  },
  {
    version: 78,
    // The checked mark of a memory (#1398, SPEC 13.2): when someone last confirmed it is still true, and who (`kind:id`, with the name as it was then). It is part of no version. A memory that exists was never checked, which is
    // NULL, so no row is rewritten and no upgrade case is needed. (`versions_checked_at` is another thing: when the sweep last looked at a memory's old versions.) The same step is PostgreSQL step 53 and MariaDB step 53.
    sql: `
ALTER TABLE brain_memories ADD COLUMN checked_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN checked_by TEXT;
ALTER TABLE brain_memories ADD COLUMN checked_by_name TEXT;`,
  },
  {
    version: 79,
    // The join, read and leave alert (#1433, SPEC 13.13, DECISIONS 83). `access_windows` holds one open row for each person and project whose access an Admin's act gave (`via`: how, `by_*`: which Admin, the group when one is
    // involved), from `gained_at`; it is deleted when the access is given up, and a row older than 24 hours is swept, because nothing can raise an alert from it. `access_alerts` holds one row for each alert raised: the person
    // who held the access and read, the project, how it was gained, who did it, when, and how many reads and memories the memory log counted between. Its names are as they were then and it has no foreign key, so it is the permanent
    // record line and outlives the person and the project. `access_alert_told` names who is told of it (`maintainer`, `admin` or `member`), and goes with the person and, after 30 days, with the sweep. All three are new,
    // so no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 54 and MariaDB step 54.
    sql: `
CREATE TABLE access_windows (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, via TEXT NOT NULL,
  group_id INTEGER, group_name TEXT, by_id INTEGER, by_name TEXT NOT NULL, gained_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, project_id)
);
CREATE INDEX access_windows_gained ON access_windows(gained_at, person_id, project_id);
CREATE TABLE access_alerts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, person_id INTEGER NOT NULL, person_name TEXT NOT NULL, project_id INTEGER NOT NULL, project_name TEXT NOT NULL, via TEXT NOT NULL,
  group_id INTEGER, group_name TEXT, by_id INTEGER, by_name TEXT NOT NULL, gained_at INTEGER NOT NULL, read_count INTEGER NOT NULL, memory_count INTEGER NOT NULL
);
CREATE INDEX access_alerts_project ON access_alerts(project_id, t, seq);
CREATE INDEX access_alerts_t ON access_alerts(t, seq);
CREATE TABLE access_alert_told (
  alert_seq INTEGER NOT NULL REFERENCES access_alerts(seq) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  PRIMARY KEY (alert_seq, person_id)
);
CREATE INDEX access_alert_told_person ON access_alert_told(person_id, alert_seq);`,
  },
  {
    version: 80,
    // The notices of a change to who can read a project (#1433, SPEC 13.13, DECISIONS 83). `access_notices` holds one row for each change to one project: what changed (a person put in or taken out of a group or created in one, a project
    // assigned to or taken off a group, a maintainer appointed or removed), the project, the group and the one person it was about with their names as they were then, who did it, how many people gained or lost access and how
    // many of them kept it another way, and the `group_changes` line of the same act (`change_id`). It has no foreign key, so it is the permanent record and outlives the person, the group and the project. `access_notice_told` names
    // who is told: `person` (the one whose access changed, with the group they keep access through), a `maintainer`, or a `member` or an `admin` when the project has none. It goes with the person and, after 30 days, with the sweep.
    // Both are new, so no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 55 and MariaDB step 55.
    sql: `
CREATE TABLE access_notices (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, action TEXT NOT NULL, project_id INTEGER NOT NULL, project_name TEXT NOT NULL, group_id INTEGER, group_name TEXT, person_id INTEGER, person_name TEXT,
  by_id INTEGER, by_name TEXT NOT NULL, affected INTEGER NOT NULL, kept INTEGER NOT NULL, keeps_name TEXT, change_id INTEGER
);
CREATE INDEX access_notices_project ON access_notices(project_id, t, seq);
CREATE TABLE access_notice_told (
  notice_seq INTEGER NOT NULL REFERENCES access_notices(seq) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, kind TEXT NOT NULL, keeps_name TEXT,
  PRIMARY KEY (notice_seq, person_id)
);
CREATE INDEX access_notice_told_person ON access_notice_told(person_id, notice_seq);`,
  },
  {
    version: 81,
    // The pin of a memory (#1402, SPEC 13.8): when its person pinned it so that it leads their lists, NULL when it is not pinned. It is part of no version and not a change of the memory. A memory that exists was never pinned,
    // which is NULL, so no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 56 and MariaDB step 56.
    sql: `
ALTER TABLE brain_memories ADD COLUMN pinned_at INTEGER;`,
  },
  {
    version: 82,
    // What a reporter's agents may do with the brain, chosen by the person in My reporters (#1401, SPEC 13.1): `read` or `readwrite`, `read` until they choose. A row that exists keeps its mode and gets `read`, the safe side; no
    // value is rewritten from another, so no upgrade case is needed. The same step is PostgreSQL step 57 and MariaDB step 57.
    sql: `
ALTER TABLE brain_reporters ADD COLUMN access TEXT NOT NULL DEFAULT 'read';`,
  },
  {
    version: 83,
    // The reason an Admin typed for a delete or a purge (#1584, SPEC 13.3), kept on the memory so its owner or maintainers see it: nullable text, NULL for a memory nobody has given one to. A memory that exists has no such
    // reason, which is NULL, so no row is rewritten and no upgrade case is needed. The Admin's changed limits need no step: they are a row of `settings`. The same step is PostgreSQL step 58 and MariaDB step 58.
    sql: `
ALTER TABLE brain_memories ADD COLUMN trash_reason TEXT;`,
  },
  {
    version: 84,
    // Project memories, their requests and their flags (#1404, SPEC 13.2 and 13.3). A request gets the personal memory a copy was made from (`source_memory`, indexed, so a purge of that memory finds the copies), the memory
    // at the other end of a `link` and its kind, when the requester saw the outcome, the reason a maintainer gave for a rejection, the reason the requester gave, the memory's name and the agents that sent and decided it; all are NULL for a request that exists, which names none of them, so no row is rewritten and no upgrade case is needed beyond the
    // one that opens a database holding requests. `brain_flags` holds one row for each person who flagged a memory: a memory is hidden when it has as many rows as the Admin's limit says, which is worked out and never stored.
    // `brain_maintainer_asks` holds a member's ask to be a maintainer (one open ask for each project and person, kept by the store in its transaction, because MariaDB has no partial unique index).
    // `brain_project_notices` keeps the notices of requests, flags and asks to maintain for 30 days, with a memory's name in the words and never its text (#1404).
    // The same step is PostgreSQL step 59 and MariaDB step 59.
    sql: `
ALTER TABLE brain_requests ADD COLUMN source_memory TEXT;
ALTER TABLE brain_requests ADD COLUMN target_memory TEXT;
ALTER TABLE brain_requests ADD COLUMN link_kind TEXT;
ALTER TABLE brain_requests ADD COLUMN outcome_seen_at INTEGER;
ALTER TABLE brain_requests ADD COLUMN decision_reason TEXT;
ALTER TABLE brain_requests ADD COLUMN request_reason TEXT;
ALTER TABLE brain_requests ADD COLUMN memory_name TEXT;
ALTER TABLE brain_requests ADD COLUMN requested_by_agent TEXT;
ALTER TABLE brain_requests ADD COLUMN requested_by_agent_name TEXT;
ALTER TABLE brain_requests ADD COLUMN decided_by_agent TEXT;
ALTER TABLE brain_requests ADD COLUMN decided_by_agent_name TEXT;
CREATE INDEX brain_requests_source ON brain_requests(source_memory);
CREATE INDEX brain_requests_project ON brain_requests(project_id, state, created_at, seq);
CREATE TABLE brain_flags (
  memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, t INTEGER NOT NULL, PRIMARY KEY (memory_id, person_id)
);
CREATE INDEX brain_flags_person ON brain_flags(person_id);
CREATE TABLE brain_maintainer_asks (
  id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, ended_at INTEGER, how_ended TEXT,
  made_when_no_maintainer INTEGER NOT NULL
);
CREATE INDEX brain_maintainer_asks_project ON brain_maintainer_asks(project_id, ended_at, created_at);
CREATE INDEX brain_maintainer_asks_person ON brain_maintainer_asks(person_id, project_id);
CREATE TABLE brain_project_notices (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  memory_id TEXT REFERENCES brain_memories(id) ON DELETE CASCADE, severity TEXT NOT NULL, head TEXT NOT NULL, rest TEXT NOT NULL, terminal TEXT, link_json TEXT, notice_key TEXT, created_at INTEGER NOT NULL, acknowledged_at INTEGER
);
CREATE INDEX brain_project_notices_person ON brain_project_notices(person_id, created_at);
CREATE INDEX brain_project_notices_key ON brain_project_notices(notice_key, person_id);
CREATE INDEX brain_project_notices_created ON brain_project_notices(created_at);
CREATE INDEX brain_project_notices_memory ON brain_project_notices(memory_id);
CREATE INDEX brain_project_notices_project ON brain_project_notices(project_id);`,
  },
  {
    version: 85,
    // The pins of Chat (#1036). `chat_pins` has one row for each pinned message of any audience, keyed by the message id (unique across the audiences), with the read-state key of its thread, who pinned it
    // (`pinned_by_id`, the person's id, NULL for the admin secret, and the name shown then) and when; `seq` is the insertion number (`MAX(seq) + 1`), so two pins at one time list the same on every database.
    // `chat_pin_notices` has one row for each pin removed that someone is told of, with who removed it, whether as an Admin, and the person named (the pinner an Admin's removal tells); never a message's text.
    // `chat_pin_notice_acks` is each person's acknowledgement of one. No foreign key: a pin and a notice name people by id, which is never reused, and outlive them like the messages do. All three are new, so
    // no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 60 and MariaDB step 60.
    sql: `
CREATE TABLE chat_pins (
  message_id TEXT PRIMARY KEY, thread TEXT NOT NULL, pinned_by_id INTEGER, pinned_by_name TEXT NOT NULL, pinned_at INTEGER NOT NULL, seq INTEGER NOT NULL
);
CREATE INDEX chat_pins_thread ON chat_pins(thread, pinned_at, seq);
CREATE INDEX chat_pins_seq ON chat_pins(seq);
CREATE TABLE chat_pin_notices (
  id INTEGER PRIMARY KEY, thread TEXT NOT NULL, message_id TEXT NOT NULL, by_id INTEGER, by_name TEXT NOT NULL, by_admin INTEGER NOT NULL, person_id INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX chat_pin_notices_thread ON chat_pin_notices(thread, created_at);
CREATE INDEX chat_pin_notices_person ON chat_pin_notices(person_id, created_at);
CREATE INDEX chat_pin_notices_created ON chat_pin_notices(created_at);
CREATE TABLE chat_pin_notice_acks (
  notice_id INTEGER NOT NULL, person_id INTEGER NOT NULL, acknowledged_at INTEGER NOT NULL, PRIMARY KEY (notice_id, person_id)
);`,
  },
  {
    version: 86,
    // Sync of the brain on the server (#1408, SPEC 13.5 and 13.9, DECISIONS 80). `brain_reporters` gets the sync direction (`off`, `pull` or `both`), `off` for every row that exists, so no row is rewritten and no upgrade case is needed.
    // `brain_mirrors` holds one row for each reporter key, harness, folder id and memory: the base version both sides last agreed on, and when the mirror last synced. It goes with its memory (a foreign key), and the store removes it
    // once it has not synced for the tombstone retention. `brain_trash_marks` is the rolling 24 hours of trashes a reporter made (one row for each reporter and memory, so a repeated delete counts once). `brain_sync_uploads` and
    // `brain_sync_upload_items` hold what a first or paused sync uploaded for its person to approve (the person's own data, which goes with them), with the hash of each text so that a purge for an exposed secret finds it;
    // `memory_id` has no foreign key, because an item may name a memory that is purged. `brain_conflicts` holds an open or resolved conflict: the version on the side branch that holds the local side, the base, and the server's
    // version it was made against. All are new. The same step is PostgreSQL step 61 and MariaDB step 61.
    sql: `
ALTER TABLE brain_reporters ADD COLUMN sync_direction TEXT NOT NULL DEFAULT 'off';
CREATE TABLE brain_mirrors (
  reporter_key TEXT NOT NULL, harness TEXT NOT NULL, folder_id TEXT NOT NULL, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, base_version TEXT NOT NULL, synced_at INTEGER NOT NULL,
  PRIMARY KEY (reporter_key, harness, folder_id, memory_id)
);
CREATE INDEX brain_mirrors_memory ON brain_mirrors(memory_id, synced_at);
CREATE INDEX brain_mirrors_synced ON brain_mirrors(synced_at);
CREATE TABLE brain_trash_marks (
  reporter_key TEXT NOT NULL, memory_id TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (reporter_key, memory_id)
);
CREATE INDEX brain_trash_marks_t ON brain_trash_marks(t);
CREATE TABLE brain_sync_uploads (
  id TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, reporter_key TEXT NOT NULL, harness TEXT NOT NULL, folder_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX brain_sync_uploads_person ON brain_sync_uploads(person_id, created_at);
CREATE INDEX brain_sync_uploads_created ON brain_sync_uploads(created_at);
CREATE TABLE brain_sync_upload_items (
  upload_id TEXT NOT NULL REFERENCES brain_sync_uploads(id) ON DELETE CASCADE, pos INTEGER NOT NULL, name TEXT NOT NULL, memory_id TEXT, hash TEXT NOT NULL, scan TEXT, approved INTEGER NOT NULL, content_json TEXT NOT NULL,
  PRIMARY KEY (upload_id, pos)
);
CREATE INDEX brain_sync_upload_items_hash ON brain_sync_upload_items(hash);
CREATE INDEX brain_sync_upload_items_memory ON brain_sync_upload_items(memory_id);
CREATE TABLE brain_conflicts (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, reporter_key TEXT NOT NULL, harness TEXT NOT NULL, folder_id TEXT NOT NULL, base_version TEXT NOT NULL,
  side_version TEXT NOT NULL, server_version TEXT NOT NULL, created_at INTEGER NOT NULL, resolved_at INTEGER, resolution TEXT, resolved_version TEXT
);
CREATE INDEX brain_conflicts_memory ON brain_conflicts(memory_id, created_at);
CREATE INDEX brain_conflicts_mirror ON brain_conflicts(reporter_key, harness, folder_id, memory_id);
CREATE INDEX brain_conflicts_resolved ON brain_conflicts(resolved_at);`,
  },
  {
    version: 87,
    // The record of which project memories a session was shown (#1406, SPEC 13.9, DECISIONS 82). One row for each session, project and memory, with the project the memory belonged to when it was shown (a later move
    // of the memory does not change it, and shown again under the new project it is a second row) and when it was first shown. It holds ids and a time, never any text. No foreign key: a row outlives the memory (a
    // purge, a tombstone) and the person, and is removed with its session by the store's `dropMissingShown`, never by the memory log's sweep. The primary key serves a session's lookup. A database that has a memory log is given the
    // record of what its sessions were shown by `fillShown`, from the log: an open under the project the log row names and the ids of a load or a search under the project the memory belongs to NOW, which the log did not keep for each id. The same step is PostgreSQL step 62 and MariaDB step 62.
    sql: `
CREATE TABLE brain_shown (
  session_id TEXT NOT NULL, project_id INTEGER NOT NULL, memory_id TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (session_id, project_id, memory_id)
);
CREATE INDEX brain_shown_t ON brain_shown(t);`,
    after: fillShown,
  },
  {
    version: 88,
    // A pin makes a memory (#1515, SPEC 13.2, DECISIONS 82). `chat_pins` gets the memory the pin made or the request it waits on, and whether the conversation's members read the memory (`shared`); `chat_pin_notices`
    // gets what a notice is about (`kind`, `removed` for every row that exists, which is what each was). `chat_unpins` is when a message was last unpinned, so a retention sweep keeps it for a fresh period
    // counted from the unpin. `chat_pin_releases` keeps a pin whose message went with its conversation, channel or person, when it held a memory or a request, until the server has released the memory and told the
    // pinner. `brain_memories` gets its source in Chat (the message, its thread, when it was pinned, and when its chat was removed), the message whose pin holds it now (`pin_message`, NULL when nothing pins it),
    // and the conversation whose current members read it (`share_thread`). Every new column is NULL or its default for a row that exists, which no pin had made, so no row is rewritten and no upgrade case is
    // needed. The same step is PostgreSQL step 63 and MariaDB step 63.
    sql: `
ALTER TABLE chat_pins ADD COLUMN memory_id TEXT;
ALTER TABLE chat_pins ADD COLUMN request_id TEXT;
ALTER TABLE chat_pins ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
CREATE INDEX chat_pins_request ON chat_pins(request_id);
CREATE INDEX chat_pins_person ON chat_pins(pinned_by_id, pinned_at, seq);
ALTER TABLE chat_pin_notices ADD COLUMN kind TEXT NOT NULL DEFAULT 'removed';
CREATE TABLE chat_unpins (
  message_id TEXT PRIMARY KEY, unpinned_at INTEGER NOT NULL
);
CREATE INDEX chat_unpins_at ON chat_unpins(unpinned_at);
CREATE TABLE chat_pin_releases (
  message_id TEXT PRIMARY KEY, thread TEXT NOT NULL, memory_id TEXT, request_id TEXT, pinned_by_id INTEGER, pinned_by_name TEXT NOT NULL
);
ALTER TABLE brain_memories ADD COLUMN source_message TEXT;
ALTER TABLE brain_memories ADD COLUMN source_thread TEXT;
ALTER TABLE brain_memories ADD COLUMN source_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN source_removed_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN pin_message TEXT;
ALTER TABLE brain_memories ADD COLUMN share_thread TEXT;
CREATE INDEX brain_memories_share ON brain_memories(share_thread);`,
  },
  {
    version: 89,
    // The console's side of the sync of memory files (#1411, SPEC 13.5 and 13.8). `brain_sync_folders` is each memory folder a reporter has planned a sync for (what it is called, how many files it holds, whether it is
    // there, the project its last plan resolved) and the person's own choices for it (the project they named, Include Global memories, Pinned only), with the folder a re-link says it came from until the reporter has
    // taken its state over. `brain_merge_notices` is the memory whose current version a sync merged by itself and that its person has not looked at yet. `brain_import_asks` is a reporter whose person asked it to list its
    // memory files once (memory mode's first import). All are new, so no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 64 and MariaDB step 64.
    sql: `
CREATE TABLE brain_sync_folders (
  reporter_key TEXT NOT NULL, harness TEXT NOT NULL, folder_id TEXT NOT NULL, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, label TEXT NOT NULL, files INTEGER NOT NULL, present INTEGER NOT NULL,
  seen_project_id INTEGER, project_id INTEGER, include_global INTEGER NOT NULL, pinned_only INTEGER NOT NULL, settings_at INTEGER, adopt_from TEXT, seen_at INTEGER NOT NULL,
  PRIMARY KEY (reporter_key, harness, folder_id)
);
CREATE INDEX brain_sync_folders_person ON brain_sync_folders(person_id, label, folder_id);
CREATE TABLE brain_merge_notices (
  memory_id TEXT PRIMARY KEY REFERENCES brain_memories(id) ON DELETE CASCADE, version_id TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE brain_import_asks (
  reporter_key TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, asked_at INTEGER NOT NULL
);`,
  },
  {
    version: 90,
    // An Admin's search of a project's memories keeps the words searched for (#1587, SPEC 13.3 and 13.13, DECISIONS 82): `brain_log.query_text` is NULL for every entry that exists, which was written with no words, so no row is rewritten and no upgrade case is needed. It is set on the one `search` entry of an Admin's search of a project, which has no `owner_id`, so no person's own log holds it, and it is at most 200 characters, cut by the store. The same step is PostgreSQL step 64 and MariaDB step 64.
    sql: `
ALTER TABLE brain_log ADD COLUMN query_text TEXT;`,
  },
  {
    version: 91,
    // Threads (#1608): a reply to a chat message keeps the id of its root in `thread_of`, in each of the five message tables (`public_messages`, `group_messages`, `gchannel_messages`, `conversation_messages` and
    // `peer_messages`). It is NULL for every row that exists, which is a message of the main chat, so no row is rewritten and no upgrade case beyond reading them as main-chat messages is needed. `reply_to` is a
    // different thing (a quote of another message) and is unchanged. The index serves the replies of one root, oldest first. The same step is PostgreSQL step 66 and MariaDB step 66.
    sql: `
ALTER TABLE public_messages ADD COLUMN thread_of TEXT;
CREATE INDEX public_messages_thread ON public_messages(thread_of, created_at, seq);
ALTER TABLE group_messages ADD COLUMN thread_of TEXT;
CREATE INDEX group_messages_thread ON group_messages(thread_of, created_at, seq);
ALTER TABLE gchannel_messages ADD COLUMN thread_of TEXT;
CREATE INDEX gchannel_messages_thread ON gchannel_messages(thread_of, created_at, seq);
ALTER TABLE conversation_messages ADD COLUMN thread_of TEXT;
CREATE INDEX conversation_messages_thread ON conversation_messages(thread_of, created_at, seq);
ALTER TABLE peer_messages ADD COLUMN thread_of TEXT;
CREATE INDEX peer_messages_thread ON peer_messages(thread_of, sent_at, seq);`,
  },
  {
    version: 92,
    // The reason an agent gives when it flags a memory is kept with the flag (#1586, SPEC 13.7 and 13.11): `brain_flags.reason` is NULL for every flag that exists, which was made with no words kept, so no row is rewritten and no upgrade case is needed. It is at most 500 characters, cut by the route and checked by the store, and never in a log. The same step is PostgreSQL step 67 and MariaDB step 67.
    sql: `
ALTER TABLE brain_flags ADD COLUMN reason TEXT;`,
  },
  {
    version: 93,
    // The reviewer a project member runs by hand (#1407, SPEC 13.6, 13.9 and 13.11). Four new tables, no row of any table rewritten, so no upgrade case is needed. `brain_reviewers` holds a person's Reviewer switch (a person with
    // no row has it off). `brain_review_runs` holds a run, bound to one session id (no foreign key: a run outlives its session), for one project and the person who started it. `brain_review_reads` holds the memories a run was shown
    // (the 500 limit, and the order of the queue by when each was last shown to any run); it goes with its run or its memory. `brain_review_proposals` is the review log: a proposal against a version of one memory, its change, the
    // reason, an edit's new text while it is open, and how it ended; its text is blanked when the memory is purged, and the row goes with its run, its memory or after 90 days. The same step is PostgreSQL step 68 and MariaDB step 68.
    sql: `
CREATE TABLE brain_reviewers (
  person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE brain_review_runs (
  id TEXT PRIMARY KEY, starter_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, starter_name TEXT NOT NULL, session_id TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL, ended_at INTEGER, ended_how TEXT, agent_id TEXT, agent_name TEXT
);
CREATE INDEX brain_review_runs_session ON brain_review_runs(session_id, ended_at);
CREATE INDEX brain_review_runs_starter ON brain_review_runs(starter_id, project_id, ended_at);
CREATE INDEX brain_review_runs_ended ON brain_review_runs(ended_at);
CREATE TABLE brain_review_reads (
  run_id TEXT NOT NULL REFERENCES brain_review_runs(id) ON DELETE CASCADE, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, t INTEGER NOT NULL, PRIMARY KEY (run_id, memory_id)
);
CREATE INDEX brain_review_reads_memory ON brain_review_reads(memory_id, t);
CREATE TABLE brain_review_proposals (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES brain_review_runs(id) ON DELETE CASCADE, starter_id INTEGER NOT NULL, starter_name TEXT NOT NULL, project_id INTEGER NOT NULL, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE,
  memory_kind TEXT NOT NULL, memory_name TEXT, base_version TEXT NOT NULL, change_kind TEXT NOT NULL, reason TEXT, note TEXT, content_json TEXT, target_memory TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER, decided_by INTEGER,
  decision_reason TEXT, request_id TEXT, agent_id TEXT, agent_name TEXT
);
CREATE INDEX brain_review_proposals_run ON brain_review_proposals(run_id, created_at);
CREATE INDEX brain_review_proposals_starter ON brain_review_proposals(starter_id, state, created_at);
CREATE INDEX brain_review_proposals_project ON brain_review_proposals(project_id, state, created_at);
CREATE INDEX brain_review_proposals_memory ON brain_review_proposals(memory_id, created_at);
CREATE INDEX brain_review_proposals_target ON brain_review_proposals(target_memory);
CREATE INDEX brain_review_proposals_decided ON brain_review_proposals(state, decided_at);`,
  },
  {
    version: 94,
    // A memory offered to one member (#1405, SPEC 13.3, 13.9 and 13.11). Two new tables, no row of any table rewritten, so no upgrade case is needed. `brain_offers` holds an offer: the sender's personal memory and the version it is bound to,
    // the project (both people are members of it), the two people by id and the name they had, a copy of the version's text for the offer's life (`content_json`, removed when the offer is answered, lapses, is voided, is purged with its memory,
    // or when it never was readable), its state, and when it lapses (30 days after it was made). It goes with the memory, the project or either person. `brain_offer_blocks` holds a person's block of one sender. The same step is PostgreSQL step 69 and MariaDB step 69.
    sql: `
CREATE TABLE brain_offers (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES brain_memories(id) ON DELETE CASCADE, version_id TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, sender_name TEXT NOT NULL, recipient_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, recipient_name TEXT NOT NULL,
  content_json TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, answered_at INTEGER
);
CREATE INDEX brain_offers_recipient ON brain_offers(recipient_id, state, created_at);
CREATE INDEX brain_offers_sender ON brain_offers(sender_id, state, created_at);
CREATE INDEX brain_offers_memory ON brain_offers(memory_id);
CREATE INDEX brain_offers_project ON brain_offers(project_id);
CREATE INDEX brain_offers_lapse ON brain_offers(state, expires_at);
CREATE TABLE brain_offer_blocks (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, blocked_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, blocked_name TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, blocked_id)
);
CREATE INDEX brain_offer_blocks_blocked ON brain_offer_blocks(blocked_id);`,
  },
  {
    version: 95,
    // When a person last opened the Overview of My memories (#1673): `seen_at` is the last open (slid on every open) and `since_at` is the end of the visit before this one, which the page shows as "since your last visit" (null for a first visit). One row for each person, which goes with the person. A new table: no row of any table is rewritten, so no upgrade case is needed. The same step is SQLite migration 95, PostgreSQL step 70 and MariaDB step 70.
    sql: `
CREATE TABLE brain_visits (
  person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, seen_at INTEGER NOT NULL, since_at INTEGER
);`,
  },
  {
    version: 96,
    // The Import page's review (#1678, SPEC 13.5): `brain_sync_upload_items.origin_json` says where an item's text comes from (a memory the sync writes, or a file the person edited), and `brain_sync_folders.first_sync_json`
    // what the approval of a first sync left out and writes back. Two nullable columns, NULL for every row that exists, so no row is rewritten and no upgrade case is needed. The same step is PostgreSQL step 71 and MariaDB step 71.
    sql: `
ALTER TABLE brain_sync_upload_items ADD COLUMN origin_json TEXT;
ALTER TABLE brain_sync_folders ADD COLUMN first_sync_json TEXT;`,
  },
  {
    version: 97,
    // The memory log names the memory (#1680, SPEC 13.13): `memory_name` as it was at the touch, `request_id` for a request's entry and `detail_json` for its version and request words. Every row there is takes the memory's current name; a tombstone has no text, so its rows stay without one, and no row gets request words, which were never written. The same step is PostgreSQL step 72 and MariaDB step 72.
    sql: `
ALTER TABLE brain_log ADD COLUMN memory_name TEXT;
ALTER TABLE brain_log ADD COLUMN request_id TEXT;
ALTER TABLE brain_log ADD COLUMN detail_json TEXT;
CREATE INDEX brain_log_request ON brain_log(request_id, t, seq);
UPDATE brain_log SET memory_name = (SELECT v.name FROM brain_memories m JOIN brain_versions v ON v.id = m.version_id WHERE m.id = brain_log.memory_id) WHERE memory_id IS NOT NULL;
`,
  },
  {
    version: 98,
    // Who asked for a memory made from a request is kept on the memory (#1738), because trimming removes the version that says it (SPEC 13.9) and a decided request is swept. Every memory `request:<id>` wrote takes the person from its first version, or else from the request; where both are gone nothing says who, and it stays NULL. The same step is PostgreSQL step 73 and MariaDB step 73.
    sql: `
ALTER TABLE brain_memories ADD COLUMN requested_by TEXT;
UPDATE brain_memories SET requested_by = COALESCE(
  (SELECT MIN(v.asked_by) FROM brain_versions v WHERE v.memory_id = brain_memories.id AND v.author_kind = 'request' AND brain_memories.written_by = 'request:' || v.author_id),
  (SELECT 'person:' || r.requester_id FROM brain_requests r WHERE brain_memories.written_by = 'request:' || r.id)
) WHERE written_by LIKE 'request:%';
`,
  },
  {
    version: 99,
    // What each person's reporter last said of its brain, for that person's own Status tab (#1693): one row for a reporter, the values as one JSON text that no query looks inside. It holds memory names, so only its owner reads it. A new table, so no row is rewritten. The same step is PostgreSQL step 74 and MariaDB step 74.
    sql: `
CREATE TABLE brain_reporter_status (
  reporter_key TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, status TEXT NOT NULL, reported_at INTEGER NOT NULL
);
CREATE INDEX brain_reporter_status_person ON brain_reporter_status(person_id, reporter_key);
`,
  },
  {
    version: 100,
    // What an Admin's reading has included (DECISIONS 98): ids, hashes and a time as one JSON text that no query looks inside, so a later read of something else is told again. Empty for every record there already, which the next read fills without telling again. The same step is PostgreSQL step 75 and MariaDB step 75.
    sql: `ALTER TABLE chat_admin_reads ADD COLUMN covered TEXT NOT NULL DEFAULT '';`,
  },
];
const storedCost: CostOf = (r) => r.cost_usd;

/** Opens (and migrates) a database. `:memory:` for tests; a file path gets WAL and its folder made. `upTo` stops after that migration, so a test can build an older database. */
export function openDb(file: string, upTo = Infinity): DatabaseSync {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = cleanBinds(new sqlite.DatabaseSync(file));
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(
    // order-insensitive: the versions are collected into a set.
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version) || m.version > upTo) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      m.after?.(db);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

type Params = Record<string, string | number | null>;

/** Typed, prepared queries over one database. */
/** A list of ids is cut into pieces well under SQLite's limit on bound values. */
function pieces<T>(list: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** `?, ?, ?` for `n` values. */
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** A key for every id asked, in the order asked, each with its own list. */
function grouped<T extends { session_id: string }>(ids: readonly string[], rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>(ids.map((id) => [id, []]));
  for (const r of rows) out.get(r.session_id)?.push(r);
  return out;
}

export class FleetDb {
  private readonly stmts = new Map<string, StatementSync>();

  constructor(readonly db: DatabaseSync) {}

  /** A read whose text changes with the number of ids, so it is prepared for the one call and not kept in the statement cache. */
  private many(sql: string, values: (string | number)[]): Record<string, unknown>[] {
    return this.db.prepare(sql).all(...values) as Record<string, unknown>[];
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** Runs `fn` in one transaction; rolls back if it throws. */
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- sessions -------------------------------------------------------------------------------

  upsertSession(row: SessionRow): void {
    const cols = Object.keys(row) as (keyof SessionRow)[];
    const sql =
      `INSERT INTO sessions (${cols.join(', ')}) VALUES (${cols.map((c) => `:${c}`).join(', ')}) ` +
      `ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`;
    this.stmt(sql).run(row as unknown as Params);
  }

  getSession(id: string): SessionRow | undefined {
    return this.stmt('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
  }

  getSessionWait(id: string): SessionWaitRow | undefined {
    return this.stmt('SELECT * FROM session_waits WHERE session_id = ?').get(id) as SessionWaitRow | undefined;
  }

  putSessionWait(row: SessionWaitRow): void {
    this.stmt(
      `INSERT INTO session_waits (session_id, permission_ms, permission_n, question_ms, question_n, plan_ms, plan_n, tracked_since, open_kind, open_since)
       VALUES (:session_id, :permission_ms, :permission_n, :question_ms, :question_n, :plan_ms, :plan_n, :tracked_since, :open_kind, :open_since)
       ON CONFLICT(session_id) DO UPDATE SET permission_ms = excluded.permission_ms, permission_n = excluded.permission_n, question_ms = excluded.question_ms, question_n = excluded.question_n,
         plan_ms = excluded.plan_ms, plan_n = excluded.plan_n, tracked_since = excluded.tracked_since, open_kind = excluded.open_kind, open_since = excluded.open_since`,
    ).run(row as unknown as Params);
  }

  /** `getSession` for many ids, in the order given (#906), in one statement per 500. */
  getSessions(ids: string[]): SessionRow[] {
    const found = new Map<string, SessionRow>();
    for (const part of pieces([...new Set(ids)])) {
      // order-insensitive: the rows are put in a map and returned in the order of the ids asked.
      for (const r of this.many(`SELECT * FROM sessions WHERE id IN (${marks(part.length)})`, part) as unknown as SessionRow[]) found.set(r.id, r);
    }
    return ids.flatMap((id) => found.get(id) ?? []);
  }

  /** Sessions that may be in the live set: not dropped, and either not ended or ended after `endedAfter`. */
  liveCandidates(endedAfter: number): SessionRow[] {
    return this.stmt(
      'SELECT * FROM sessions WHERE dropped_at IS NULL AND (ended_at IS NULL OR ended_at > ?) ORDER BY started_at, id',
    ).all(endedAfter) as unknown as SessionRow[];
  }

  setDropped(id: string, at: number): void {
    this.stmt('UPDATE sessions SET dropped_at = ? WHERE id = ?').run(at, id);
  }

  deleteSession(id: string): boolean {
    return this.tx(() => {
      this.stmt('DELETE FROM events WHERE session_id = ?').run(id);
      this.stmt('DELETE FROM blowouts WHERE session_id = ?').run(id);
      this.stmt('DELETE FROM samples WHERE session_id = ?').run(id);
      this.stmt('DELETE FROM agents WHERE session_id = ?').run(id);
      this.stmt('DELETE FROM agent_texts WHERE session_id = ?').run(id);
      this.stmt('DELETE FROM session_waits WHERE session_id = ?').run(id);
      return Number(this.stmt('DELETE FROM sessions WHERE id = ?').run(id).changes) > 0;
    });
  }

  /** The session that continued `id` after a /clear, if any (the newest when there are several). */
  clearedInto(id: string): string | null {
    const r = this.stmt('SELECT id FROM sessions WHERE cleared_from = ? ORDER BY started_at DESC, id DESC LIMIT 1').get(id) as { id: string } | undefined;
    return r?.id ?? null;
  }

  /** Sessions that ended (or were dropped) in [from, to). */
  endedBetween(from: number, to: number): SessionRow[] {
    return this.stmt(
      `SELECT * FROM sessions WHERE (dropped_at >= :from AND dropped_at < :to)
         OR (dropped_at IS NULL AND ended_at >= :from AND ended_at < :to) ORDER BY started_at, id`,
    ).all({ from, to }) as unknown as SessionRow[];
  }

  /**
   * What each session spent at or after `since`, with its owner and the owner's group. A session that started
   * after `since` counts whole. One that started before counts the share of its cost that came after the ledger's
   * last sample before `since` (samples are cumulative), so a session left running over midnight adds only today's
   * spend. One first heard of after `since` has no sample before it and counts what it spent since its first sample; one with
   * no sample at all adds nothing. `cost` says what a session costs in all (the Admin's
   * prices repriced from its usage); by default its stored cost_usd. That total is scaled by the ledger's share.
   */
  private spendSince(since: number, cost: CostOf): SessionSpend[] {
    const rows = this.stmt(
      `SELECT s.id AS id, s.name AS name, s.model AS model, s.owner AS owner, ${mainGroupName('s.owner_id')} AS grp, s.cost_usd AS cost_usd, s.usage_json AS usage_json, s.started_at AS started_at, s.last_seen_at AS last_seen_at,
         COALESCE(
           (SELECT m.cost_usd FROM samples m WHERE m.session_id = s.id AND m.t < :sec AND m.cost_usd IS NOT NULL ORDER BY m.t DESC LIMIT 1),
           (SELECT m.cost_usd FROM samples m WHERE m.session_id = s.id AND m.cost_usd IS NOT NULL ORDER BY m.t ASC LIMIT 1)
         ) AS base
       FROM sessions s
       WHERE s.started_at >= :since OR s.ended_at IS NULL OR s.ended_at >= :since
       ORDER BY s.id`,
    ).all({ since, sec: Math.floor(since / 1000) }) as unknown as (CostRow & {
      id: string;
      name: string;
      model: string | null;
      owner: string | null;
      grp: string | null;
      started_at: number;
      last_seen_at: number;
      base: number | null;
    })[];
    return rows.map((r) => {
      const whole = cost(r);
      const total = whole ?? 0;
      const id = { id: r.id, name: r.name, model: r.model, owner: r.owner, grp: r.grp, priced: whole !== null, usageJson: r.usage_json, lastSeenAt: r.last_seen_at, whole };
      if (r.started_at >= since) return { ...id, usd: total };
      // No ledger figure now (the mod sends none on a local model): split by the priced usage on the sample before
      // `since` instead, so the Claude spend of an earlier part of the day is not lost (#286).
      if (r.cost_usd === null) return { ...id, usd: Math.max(0, total - this.pricedUsageAt(r.id, since, cost)) };
      const ledger = r.cost_usd;
      const share = r.base === null || ledger <= 0 ? 0 : Math.max(0, ledger - r.base) / ledger;
      return { ...id, usd: total * share };
    });
  }

  /**
   * What a session had cost, priced from its usage, at its last sample before `since`; its first sample when it has
   * none before (a session first heard of after `since`, as in `spendSince`). 0 when no sample kept any usage, so a
   * session from a reporter older than 0.12.0 on a local model still counts nothing today. A sample may hold
   * `SAME_USAGE` for the usage of the one before it, so the usage is the newest one stored in full at or before it.
   */
  private pricedUsageAt(sessionId: string, since: number, cost: CostOf): number {
    const sec = Math.floor(since / 1000);
    const at =
      (this.stmt('SELECT t, usage_json FROM samples WHERE session_id = ? AND t < ? AND usage_json IS NOT NULL ORDER BY t DESC LIMIT 1').get(sessionId, sec) as
        | { t: number; usage_json: string }
        | undefined) ??
      (this.stmt('SELECT t, usage_json FROM samples WHERE session_id = ? AND usage_json IS NOT NULL ORDER BY t ASC LIMIT 1').get(sessionId) as
        | { t: number; usage_json: string }
        | undefined);
    if (!at) return 0;
    let usage: string | null = at.usage_json;
    if (usage === SAME_USAGE) {
      const full = this.stmt('SELECT usage_json FROM samples WHERE session_id = ? AND t <= ? AND usage_json IS NOT NULL AND usage_json != ? ORDER BY t DESC LIMIT 1').get(
        sessionId,
        at.t,
        SAME_USAGE,
      ) as { usage_json: string } | undefined;
      usage = full?.usage_json ?? null;
    }
    return usage === null ? 0 : (cost({ cost_usd: null, usage_json: usage }) ?? 0);
  }

  /**
   * Every session's share of the spend at or after `since`, in the order `costTodayByOwner` adds them, so a cut of it adds up
   * to the same total (#482). `priced` is false when the session has no price (its `usd` is then 0).
   */
  sessionSpendSince(since: number, cost: CostOf = storedCost): SessionSpend[] {
    return this.spendSince(since, cost);
  }

  /**
   * Σ cost_usd_est of the agents of each session `spendSince(since)` looks at, repriced with `cost`, in one query; agents
   * with no figure add nothing, and a session with no agents is not in the map.
   */
  agentCostsSince(since: number, cost: CostOf): Map<string, number> {
    // order-insensitive: the costs are summed per session into a map.
    const rows = this.stmt(
      `SELECT a.session_id AS id, a.cost_usd_est AS cost_usd, a.usage_json AS usage_json FROM agents a JOIN sessions s ON s.id = a.session_id
       WHERE s.started_at >= :since OR s.ended_at IS NULL OR s.ended_at >= :since`,
    ).all({ since }) as unknown as (CostRow & { id: string })[];
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.id, (out.get(r.id) ?? 0) + (cost(r) ?? 0));
    return out;
  }

  /** Σ spend at or after `since` (see `spendSince`). */
  costSince(since: number, cost: CostOf = storedCost): number {
    return this.spendSince(since, cost).reduce((n, r) => n + r.usd, 0);
  }

  /** `costSince` split by owner, with the group each owner is in (Admin, no owner and no group give null), largest first. */
  costByOwnerSince(since: number, cost: CostOf = storedCost): { owner: string | null; group: string | null; costUsd: number }[] {
    return this.spendBy(this.spendSince(since, cost));
  }

  /** `costSince` and `costByOwnerSince` from one pass over the sessions, so the total is the sum of the split. */
  spendTotals(since: number, cost: CostOf = storedCost): { total: number; byOwner: { owner: string | null; group: string | null; costUsd: number }[] } {
    const rows = this.spendSince(since, cost);
    return { total: rows.reduce((n, r) => n + r.usd, 0), byOwner: this.spendBy(rows) };
  }

  private spendBy(rows: { owner: string | null; grp: string | null; usd: number }[]): { owner: string | null; group: string | null; costUsd: number }[] {
    const by = new Map<string, { owner: string | null; group: string | null; costUsd: number }>();
    for (const r of rows) {
      const k = `${r.owner ?? ''}\u0000${r.grp ?? ''}`;
      const e = by.get(k) ?? { owner: r.owner, group: r.grp, costUsd: 0 };
      e.costUsd += r.usd;
      by.set(k, e);
    }
    return [...by.values()].sort((a, b) => b.costUsd - a.costUsd || (a.owner ?? '').localeCompare(b.owner ?? ''));
  }

  /** The one group of a session's owner (`mainGroupName`), by the owner's `people.id` (#1284); null for the admin secret, a person who was deleted (no id) or a person with no group. */
  groupOfOwner(ownerId: number | null): string | null {
    if (ownerId === null) return null;
    const r = this.stmt(`SELECT ${mainGroupName('p.id')} AS grp FROM people p WHERE p.id = ?`).get(ownerId) as { grp: string | null } | undefined;
    return r?.grp ?? null;
  }

  /** `groupOfOwner` for many owners (#906). */
  groupsOfOwners(ownerIds: (number | null)[]): Map<number | null, string | null> {
    const out = new Map<number | null, string | null>(ownerIds.map((o) => [o, null]));
    for (const part of pieces([...new Set(ownerIds.filter((o): o is number => o !== null))])) {
      // order-insensitive: the rows are put in a map by the owner's id.
      const rows = this.many(`SELECT p.id AS id, ${mainGroupName('p.id')} AS grp FROM people p WHERE p.id IN (${marks(part.length)})`, part) as unknown as { id: number; grp: string | null }[];
      for (const r of rows) out.set(r.id, r.grp);
    }
    return out;
  }

  /** Every group of each owner that is not archived, in the order `mainGroupName` takes the first from (#1491). */
  allGroupsOfOwners(ownerIds: number[]): Map<number, { id: number; name: string }[]> {
    const ids = [...new Set(ownerIds)];
    const out = new Map<number, { id: number; name: string }[]>(ids.map((o) => [o, []]));
    for (const part of pieces(ids)) {
      const rows = this.many(`SELECT pg.person_id AS pid, g.id AS gid, g.name AS gname FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE g.archived_at IS NULL AND pg.person_id IN (${marks(part.length)}) ORDER BY pg.person_id, pg.added_at, pg.group_id`, part) as unknown as { pid: number; gid: number; gname: string }[];
      for (const r of rows) out.get(r.pid)!.push({ id: r.gid, name: r.gname });
    }
    return out;
  }

  distinctReporterVersions(): string[] {
    return (
      this.stmt('SELECT DISTINCT reporter_version AS v FROM sessions WHERE reporter_version IS NOT NULL ORDER BY v').all() as {
        v: string;
      }[]
    ).map((r) => r.v);
  }

  engineInfo(): StorageInfo {
    const version = (this.db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v;
    const schema = (this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
    const pages = (this.db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count;
    const size = (this.db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size;
    return { engine: 'SQLite', version, schemaVersion: schema, sizeBytes: pages * size };
  }

  // ---- agents ---------------------------------------------------------------------------------

  upsertAgent(row: AgentRow): void {
    const cols = Object.keys(row) as (keyof AgentRow)[];
    const sql =
      `INSERT INTO agents (${cols.join(', ')}) VALUES (${cols.map((c) => `:${c}`).join(', ')}) ` +
      `ON CONFLICT(session_id, id) DO UPDATE SET ${cols
        .filter((c) => c !== 'id' && c !== 'session_id')
        .map((c) => `${c} = excluded.${c}`)
        .join(', ')}`;
    this.stmt(sql).run(row as unknown as Params);
  }

  /** `upsertAgent` for every row (#906). */
  upsertAgents(rows: AgentRow[]): void {
    for (const row of rows) this.upsertAgent(row);
  }

  getAgents(sessionId: string): AgentRow[] {
    return this.stmt(
      'SELECT a.*, length(t.prompt_text) AS prompt_chars, length(t.answer_text) AS answer_chars FROM agents a ' +
        'LEFT JOIN agent_texts t ON t.session_id = a.session_id AND t.agent_id = a.id ' +
        'WHERE a.session_id = ? ORDER BY a.started_at, a.id',
    ).all(sessionId) as unknown as AgentRow[];
  }

  /** The agents of one session with these ids (#952). */
  getAgentsByIds(sessionId: string, agentIds: string[]): AgentRow[] {
    const rows: AgentRow[] = [];
    for (const part of pieces([...new Set(agentIds)])) {
      rows.push(
        ...(this.many(
          'SELECT a.*, length(t.prompt_text) AS prompt_chars, length(t.answer_text) AS answer_chars FROM agents a ' +
            'LEFT JOIN agent_texts t ON t.session_id = a.session_id AND t.agent_id = a.id ' +
            `WHERE a.session_id = ? AND a.id IN (${marks(part.length)}) ORDER BY a.started_at, a.id`,
          [sessionId, ...part],
        ) as unknown as AgentRow[]),
      );
    }
    return rows;
  }

  /** `getAgents` for many sessions (#906). */
  getAgentsOf(sessionIds: string[]): Map<string, AgentRow[]> {
    const rows: AgentRow[] = [];
    for (const part of pieces([...new Set(sessionIds)])) {
      rows.push(
        ...(this.many(
          'SELECT a.*, length(t.prompt_text) AS prompt_chars, length(t.answer_text) AS answer_chars FROM agents a ' +
            'LEFT JOIN agent_texts t ON t.session_id = a.session_id AND t.agent_id = a.id ' +
            `WHERE a.session_id IN (${marks(part.length)}) ORDER BY a.started_at, a.id`,
          part,
        ) as unknown as AgentRow[]),
      );
    }
    return grouped(sessionIds, rows);
  }

  /** Keeps the full texts a report carried; a text the report leaves out is left as it was. */
  upsertAgentTexts(sessionId: string, agentId: string, t: { prompt?: string; answer?: string }): void {
    this.stmt(
      'INSERT INTO agent_texts (session_id, agent_id, prompt_text, answer_text) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(session_id, agent_id) DO UPDATE SET ' +
        'prompt_text = COALESCE(excluded.prompt_text, prompt_text), answer_text = COALESCE(excluded.answer_text, answer_text)',
    ).run(sessionId, agentId, t.prompt ?? null, t.answer ?? null);
  }

  /** `upsertAgentTexts` for many agents of one session (#906). */
  upsertAgentTextsMany(sessionId: string, texts: { agentId: string; prompt?: string; answer?: string }[]): void {
    for (const t of texts) this.upsertAgentTexts(sessionId, t.agentId, t);
  }

  getAgentTexts(sessionId: string, agentId: string): { prompt: string | null; answer: string | null } | null {
    const r = this.stmt('SELECT prompt_text, answer_text FROM agent_texts WHERE session_id = ? AND agent_id = ?').get(
      sessionId,
      agentId,
    ) as { prompt_text: string | null; answer_text: string | null } | undefined;
    return r ? { prompt: r.prompt_text, answer: r.answer_text } : null;
  }

  /** Marks every running or queued agent of a session aborted. */
  abortOpenAgents(sessionId: string, at: number): void {
    this.stmt(
      `UPDATE agents SET status = 'aborted', ended_at = COALESCE(ended_at, ?)
       WHERE session_id = ? AND status IN ('running', 'queued')`,
    ).run(at, sessionId);
  }

  // ---- events ---------------------------------------------------------------------------------

  /** Inserts an event unless its id exists. Returns true when it was new. */
  insertEvent(row: EventRow): boolean {
    const r = this.stmt(
      `INSERT OR IGNORE INTO events (id, session_id, agent_id, t, kind, text, data_json)
       VALUES (:id, :session_id, :agent_id, :t, :kind, :text, :data_json)`,
    ).run(row as unknown as Params);
    return Number(r.changes) > 0;
  }

  /** Newest first. `before` is exclusive on event time. */
  listEvents(opts: { sessionId?: string | null; before?: number | null; limit: number }): EventRow[] {
    const before = opts.before ?? Number.MAX_SAFE_INTEGER;
    if (opts.sessionId) {
      return this.stmt(
        'SELECT * FROM events WHERE session_id = ? AND t < ? ORDER BY t DESC, id DESC LIMIT ?',
      ).all(opts.sessionId, before, opts.limit) as unknown as EventRow[];
    }
    return this.stmt('SELECT * FROM events WHERE t < ? ORDER BY t DESC, id DESC LIMIT ?').all(
      before,
      opts.limit,
    ) as unknown as EventRow[];
  }

  countEvents(sessionId?: string): number {
    const r = (
      sessionId
        ? this.stmt('SELECT COUNT(*) AS n FROM events WHERE session_id = ?').get(sessionId)
        : this.stmt('SELECT COUNT(*) AS n FROM events').get()
    ) as { n: number };
    return r.n;
  }

  // ---- blowouts -------------------------------------------------------------------------------

  insertBlowout(row: Omit<BlowoutRow, 'id'>): void {
    this.stmt(
      `INSERT OR IGNORE INTO blowouts (session_id, agent_id, t, kind, tokens_before, tokens_after)
       VALUES (:session_id, :agent_id, :t, :kind, :tokens_before, :tokens_after)`,
    ).run(row as unknown as Params);
  }

  getBlowouts(sessionId: string): BlowoutRow[] {
    return this.stmt('SELECT * FROM blowouts WHERE session_id = ? ORDER BY t, id').all(sessionId) as unknown as BlowoutRow[];
  }

  /** `getBlowouts` for many sessions (#906). */
  getBlowoutsOf(sessionIds: string[]): Map<string, BlowoutRow[]> {
    const rows: BlowoutRow[] = [];
    for (const part of pieces([...new Set(sessionIds)])) {
      rows.push(...(this.many(`SELECT * FROM blowouts WHERE session_id IN (${marks(part.length)}) ORDER BY t, id`, part) as unknown as BlowoutRow[]));
    }
    return grouped(sessionIds, rows);
  }

  /** `countAutoCompactions` for many sessions (#906). */
  countAutoCompactionsOf(sessionIds: string[]): Map<string, number> {
    const out = new Map<string, number>(sessionIds.map((id) => [id, 0]));
    for (const part of pieces([...new Set(sessionIds)])) {
      // order-insensitive: the rows are counted.
      const rows = this.many(`SELECT session_id, data_json FROM events WHERE session_id IN (${marks(part.length)}) AND kind = 'compact'`, part) as unknown as { session_id: string; data_json: string | null }[];
      for (const r of rows) if (FleetDb.isAutoCompact(r.data_json)) out.set(r.session_id, (out.get(r.session_id) ?? 0) + 1);
    }
    return out;
  }

  countBlowouts(sessionId?: string): number {
    const r = (
      sessionId
        ? this.stmt('SELECT COUNT(*) AS n FROM blowouts WHERE session_id = ?').get(sessionId)
        : this.stmt('SELECT COUNT(*) AS n FROM blowouts').get()
    ) as { n: number };
    return r.n;
  }

  /**
   * How many times the session's harness compacted it on its own (any loop): its stored `compact` events with trigger auto (#805).
   * Counted in code over the compact events, so the query uses no database's JSON functions (#808); a row whose data is missing,
   * is not JSON or has no string `auto` trigger is not counted.
   */
  countAutoCompactions(sessionId: string): number {
    // order-insensitive: the rows are counted.
    const rows = this.stmt(`SELECT data_json FROM events WHERE session_id = ? AND kind = 'compact'`).all(sessionId) as { data_json: string | null }[];
    let n = 0;
    for (const r of rows) if (FleetDb.isAutoCompact(r.data_json)) n++;
    return n;
  }

  /** Whether a compact event's `data_json` is an object whose `trigger` is exactly the string `auto`; anything else, unreadable JSON included, is not. */
  private static isAutoCompact(dataJson: string | null): boolean {
    if (dataJson === null) return false;
    try {
      const data: unknown = JSON.parse(dataJson);
      return typeof data === 'object' && data !== null && !Array.isArray(data) && (data as { trigger?: unknown }).trigger === 'auto';
    } catch {
      return false;
    }
  }

  // ---- samples --------------------------------------------------------------------------------

  /** The latest sample strictly before second `t`. */
  sampleBefore(sessionId: string, t: number): SampleRow | undefined {
    return this.stmt('SELECT * FROM samples WHERE session_id = ? AND t < ? ORDER BY t DESC LIMIT 1').get(
      sessionId,
      t,
    ) as SampleRow | undefined;
  }

  latestSample(sessionId: string): SampleRow | undefined {
    return this.stmt('SELECT * FROM samples WHERE session_id = ? ORDER BY t DESC LIMIT 1').get(sessionId) as
      | SampleRow
      | undefined;
  }

  /** `latestSample` for many sessions (#750). */
  latestSamplesOf(sessionIds: string[]): Map<string, SampleRow> {
    const out = new Map<string, SampleRow>();
    for (const part of pieces([...new Set(sessionIds)])) {
      for (const r of this.many(`SELECT s.* FROM samples s JOIN (SELECT session_id, MAX(t) AS t FROM samples WHERE session_id IN (${marks(part.length)}) GROUP BY session_id) m ON s.session_id = m.session_id AND s.t = m.t ORDER BY s.session_id`, [...part]) as unknown as SampleRow[]) out.set(r.session_id, r);
    }
    return out;
  }

  /** Writes the sample for second `t`, replacing one already there (at most one per second). */
  upsertSample(row: SampleRow): void {
    this.stmt(
      `INSERT INTO samples (session_id, t, tokens_total, tokens_delta, peak_context, running_agents, cost_usd, usage_json)
       VALUES (:session_id, :t, :tokens_total, :tokens_delta, :peak_context, :running_agents, :cost_usd, :usage_json)
       ON CONFLICT(session_id, t) DO UPDATE SET tokens_total = excluded.tokens_total,
         tokens_delta = excluded.tokens_delta, peak_context = excluded.peak_context,
         running_agents = excluded.running_agents, cost_usd = excluded.cost_usd,
         usage_json = CASE WHEN excluded.usage_json = '=' THEN samples.usage_json ELSE excluded.usage_json END`,
    ).run({ ...row, usage_json: row.usage_json ?? null } as unknown as Params);
  }

  /** Writes a sample only if that second has none yet. */
  insertSampleIfAbsent(row: SampleRow): void {
    this.stmt(
      `INSERT OR IGNORE INTO samples (session_id, t, tokens_total, tokens_delta, peak_context, running_agents, cost_usd, usage_json)
       VALUES (:session_id, :t, :tokens_total, :tokens_delta, :peak_context, :running_agents, :cost_usd, :usage_json)`,
    ).run({ ...row, usage_json: row.usage_json ?? null } as unknown as Params);
  }

  samplesSince(sessionId: string, fromT: number): SampleRow[] {
    return this.stmt('SELECT * FROM samples WHERE session_id = ? AND t >= ? ORDER BY t').all(
      sessionId,
      fromT,
    ) as unknown as SampleRow[];
  }

  /** `samplesSince` for many sessions (#906). */
  samplesSinceOf(sessionIds: string[], fromT: number): Map<string, SampleRow[]> {
    const rows: SampleRow[] = [];
    for (const part of pieces([...new Set(sessionIds)])) {
      rows.push(...(this.many(`SELECT * FROM samples WHERE session_id IN (${marks(part.length)}) AND t >= ? ORDER BY t, session_id`, [...part, fromT]) as unknown as SampleRow[]));
    }
    return grouped(sessionIds, rows);
  }

  /** Σ tokens_delta per second across all sessions, for seconds >= fromT. */
  fleetTokensPerSecond(fromT: number): { t: number; v: number }[] {
    return this.stmt('SELECT t, SUM(tokens_delta) AS v FROM samples WHERE t >= ? GROUP BY t ORDER BY t').all(
      fromT,
    ) as unknown as { t: number; v: number }[];
  }

  /** Positive cost increase per minute across all sessions, for seconds >= fromT (minute = floor(t/60)). */
  fleetCostPerMinute(fromT: number, cost: CostOf = storedCost): { m: number; v: number }[] {
    const rows = this.stmt('SELECT session_id, t, cost_usd, usage_json FROM samples WHERE t >= ? ORDER BY session_id, t').all(
      fromT,
    ) as unknown as { session_id: string; t: number; cost_usd: number | null; usage_json: string | null }[];
    const by = new Map<number, number>();
    let session = '';
    let prev = 0;
    let hadUsage = false;
    let carried: string | null = null; // the last usage a sample of this session stored in full
    let lastUsage: string | null = null;
    let lastStored: number | null = null;
    let lastCost: number | null = null;
    for (const r of rows) {
      if (r.session_id !== session) carried = null;
      const usage: string | null = r.usage_json === SAME_USAGE ? carried : r.usage_json;
      carried = usage;
      // Cost depends only on the usage and the stored figure, which hardly change from one sample to the next.
      if (lastCost === null || usage === null || usage !== lastUsage || r.cost_usd !== lastStored) {
        lastCost = cost({ cost_usd: r.cost_usd, usage_json: usage });
        lastUsage = usage;
        lastStored = r.cost_usd;
      }
      const c = lastCost ?? 0;
      // The first sample in the window, or one where the source of the figure changes (an older sample priced from
      // the ledger next to a newer one priced from usage), has nothing comparable before it.
      const d = r.session_id !== session || (usage !== null) !== hadUsage ? 0 : Math.max(0, c - prev);
      session = r.session_id;
      hadUsage = usage !== null;
      prev = c;
      const m = Math.floor(r.t / 60);
      by.set(m, (by.get(m) ?? 0) + d);
    }
    return [...by].sort((a, b) => a[0] - b[0]).map(([m, v]) => ({ m, v }));
  }

  // ---- retention ------------------------------------------------------------------------------

  /** Deletes old samples, events, ended sessions (with their rows) and admin log rows. Returns what was deleted. */
  retain(now: number, p: RetentionPolicy): { samples: number; events: number; sessions: number; adminLog: number } {
    return this.tx(() => {
      const samples = Number(this.stmt('DELETE FROM samples WHERE t < ?').run(Math.floor((now - p.samplesMs) / 1000)).changes);
      const events = Number(this.stmt('DELETE FROM events WHERE t < ?').run(now - p.eventsMs).changes);
      const cutoff = now - p.sessionsMs;
      // order-insensitive: every row listed is deleted, in whatever order.
      const old = this.stmt(
        'SELECT id FROM sessions WHERE (ended_at IS NOT NULL AND ended_at < ?) OR (dropped_at IS NOT NULL AND dropped_at < ?)',
      ).all(cutoff, cutoff) as { id: string }[];
      for (const { id } of old) {
        this.stmt('DELETE FROM events WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM blowouts WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM samples WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM agents WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM agent_texts WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM session_waits WHERE session_id = ?').run(id);
        this.stmt('DELETE FROM sessions WHERE id = ?').run(id);
      }
      const adminLog = Number(
        this.stmt('DELETE FROM admin_log WHERE t < ? AND id NOT IN (SELECT id FROM admin_log ORDER BY id DESC LIMIT ?)').run(now - p.adminLogMs, ADMIN_LOG_KEEP).changes,
      );
      return { samples, events, sessions: old.length, adminLog };
    });
  }
}
