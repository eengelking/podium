// The MariaDB schema (#823): the same steps as the PostgreSQL adapter's, so a database at step 1 holds what the upgrade cases load and
// the later steps run on rows that exist. A later change is a step added to the list, with the next version number, and never an edit
// to an earlier step.
//
// Text: every text column is utf8mb4 under `utf8mb4_nopad_bin`, so bytes compare as they are, `Ed` and `ed` are two names, emoji are
// kept, and a trailing space counts, as on SQLite. A column that is a key or in an index is a VARCHAR with a length (MariaDB indexes at
// most 3072 bytes, 4 per character); the others are LONGTEXT. Case-insensitive keys are stored folded (`name_lower`) or folded in the
// query with `asciiLower`, which folds ASCII letters only, as SQLite's `lower()` does.
//
// DDL commits on its own in MariaDB, so a step is not one transaction. Each statement is written to be run again (`IF NOT EXISTS`, an
// insert that skips a row that is there), and the version row is written after a step's last statement, so a runner that stops part way
// through a step does the whole step again at the next start, and ends in the same state.
import { COLLATION, type MariaDbConn } from './conn.js';
import { flagScopeWithId, listWithIds, OWED_FILLED_KEY, owedIds, peerPersonKey, personKey, threadWithId, type PersonIndex } from '../chatRows.js';
import { CHAT_IDS_DONE_KEY, keepOwnerSettings, OWNED_PEER_TABLES, OWNER_EVIDENCE_TABLES, PEER_IDS_DONE_KEY, PERSON_END_COLUMNS, personEndRewrite, personFirstDay, renameLinkEnd } from '../peerOwnerIds.js';
import { readShownLog, SHOWN_BACKFILL_IDS, SHOWN_BACKFILL_PAGE, shownOfNamed, type ShownLogRow } from '../brainShownBackfill.js';
import { GROUP_RENAMED_KIND, UPGRADE_ACTOR, groupIdForName, isNewServer, planGroupRenames, renameLogDetail } from '../groupNames.js';
import { nameKey } from '../rows.js';

type DB = MariaDbConn;

export interface Step { version: number; statements: string[]; after?: (db: MariaDbConn) => Promise<void> }

/**
 * Gives the person-written messages that exist the id of their author (#1269), by the author's folded name against `people.name_lower`, which `nameKey` also writes. It is JS
 * because SQL cannot fold a name the way `nameKey` does (it collapses runs of spaces and lowercases every letter, where the database's `lower()` is ASCII only). A message whose
 * author matches no person keeps no id, and nobody can change it. Agents' and reporters' messages keep none. Only rows without an id are written, so a run that is repeated adds nothing.
 */
async function fillAuthorIds(db: DB): Promise<void> {
  const ids = new Map((await db.all<{ id: number; name_lower: string }>('SELECT id, name_lower FROM people ORDER BY id')).map((r) => [r.name_lower, Number(r.id)]));
  if (ids.size === 0) return;
  for (const table of ['group_messages', 'public_messages']) {
    for (const r of await db.all<{ author_ref: string }>(`SELECT DISTINCT author_ref FROM ${table} WHERE author_kind = 'person' AND author_id IS NULL ORDER BY author_ref`)) {
      const id = ids.get(nameKey(r.author_ref));
      if (id !== undefined) await db.run(`UPDATE ${table} SET author_id = ? WHERE author_kind = 'person' AND author_ref = ? AND author_id IS NULL`, [id, r.author_ref]);
    }
  }
  for (const r of await db.all<{ from_session: string; owner: string }>("SELECT DISTINCT from_session, owner FROM peer_messages WHERE author = 'person' AND author_id IS NULL ORDER BY from_session, owner")) {
    const id = ids.get(peerPersonKey(r.from_session, r.owner));
    if (id !== undefined) await db.run("UPDATE peer_messages SET author_id = ? WHERE author = 'person' AND from_session = ? AND owner = ? AND author_id IS NULL", [id, r.from_session, r.owner]);
  }
}

/** Gives every session that exists an agent id, oldest first, then binds each stored message to the agents of its two sessions (#1284). See SQLite's `fillAgentIds`. */
async function fillAgentIds(db: DB): Promise<void> {
  await db.run('INSERT INTO agent_ids (session_id) SELECT id FROM sessions ORDER BY started_at, id ON DUPLICATE KEY UPDATE session_id = agent_ids.session_id');
  await db.run('UPDATE peer_messages SET from_agent = (SELECT id FROM agent_ids WHERE session_id = peer_messages.from_session) WHERE from_agent IS NULL');
  await db.run('UPDATE peer_messages SET to_agent = (SELECT id FROM agent_ids WHERE session_id = peer_messages.to_session) WHERE to_agent IS NULL');
}

/** The people by folded name, with the time each was made, for the upgrade steps that bind rows to a person's id. */
async function peopleIndex(db: DB): Promise<PersonIndex> {
  return new Map((await db.all<{ id: number; name_lower: string; created_at: number }>('SELECT id, name_lower, created_at FROM people ORDER BY id')).map((r) => [r.name_lower, { id: Number(r.id), createdAt: Number(r.created_at) }]));
}

/** True the first time it is called for `key` (an upgrade step's mark, `PEER_IDS_DONE_KEY` or `CHAT_IDS_DONE_KEY`), and writes the mark; false after, so the step's rewrite of name keys runs once. Called inside the step's transaction, so the mark and the rewrite commit together, even when the step's version is not yet recorded. */
async function firstRun(db: DB, key: string): Promise<boolean> {
  if (await db.get('SELECT 1 AS x FROM settings WHERE key = ?', [key])) return false;
  await db.run("INSERT INTO settings (key, value) VALUES (?, '1')", [key]);
  return true;
}

/** Gives the sessions and reporters that exist the id of their owner (#1284), by the owner's folded name against `people.name_lower`, and only a person who existed when the row was written. See SQLite's `fillOwnerIds`. Only rows without an id are written, so a step run again adds nothing. */
async function fillOwnerIds(db: DB): Promise<void> {
  const people = await peopleIndex(db);
  if (people.size === 0) return;
  for (const [table, at] of [['sessions', 'started_at'], ['reporters', 'first_seen_at']] as const) {
    for (const r of await db.all<{ owner: string }>(`SELECT DISTINCT owner FROM ${table} WHERE owner IS NOT NULL AND owner_id IS NULL ORDER BY owner`)) {
      const p = people.get(nameKey(r.owner));
      if (p) await db.run(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND ${at} >= ?`, [p.id, r.owner, p.createdAt]);
    }
  }
}

/**
 * Binds the peer-messaging tables to a person by id (#1284), as SQLite's `fillPeerOwnerIds` does: the rights, requests and messages that exist get the id of their owner by the owner's folded
 * name against `people.name_lower`, a row whose owner matches no person keeps none, a person's end of a link (`person:<name>`) becomes `person:<id>` for a row written since the person was made
 * (or `person:gone:<name>` for an older row, #1292), and the owner defaults are rekeyed by the id only for a person who provably owns them (`keepOwnerSettings`), every other row dropped. A row is only given to a person who existed when it was written. It runs as one transaction with its mark (`PEER_IDS_DONE_KEY`),
 * so a step that stopped part way never leaves keys half rewritten for the run that follows, and a step whose rewrite committed before its version was recorded does not run on its own result.
 */
async function fillPeerOwnerIds(db: DB): Promise<void> {
  await db.tx(async () => {
  if (!(await firstRun(db, PEER_IDS_DONE_KEY))) return;
  const people = await peopleIndex(db);
  for (const { table, at } of OWNED_PEER_TABLES) {
    // order-insensitive: each owner name is written on its own rows, whatever the order.
    for (const r of await db.all<{ owner: string }>(`SELECT DISTINCT owner FROM ${table} WHERE owner_id IS NULL ORDER BY owner`)) {
      const p = people.get(nameKey(r.owner));
      if (p) await db.run(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND ${at} >= ?`, [p.id, r.owner, p.createdAt]);
    }
  }
  // The link names first, while the session columns still say which end is the person. A row older than the person gets the gone end (#1292).
  const links = await db.all<{ link: string; from_session: string; to_session: string }>("SELECT DISTINCT link, from_session, to_session FROM peer_messages WHERE substr(from_session, 1, 7) = 'person:' OR substr(to_session, 1, 7) = 'person:' ORDER BY link, from_session, to_session");
  const setLink = 'UPDATE peer_messages SET link = ? WHERE link = ? AND (from_session = ? OR to_session = ?) AND sent_at >= ? AND sent_at < ?';
  for (const l of links) {
    const end = l.from_session.startsWith('person:') ? l.from_session : l.to_session;
    const w = personEndRewrite(end, people);
    if (w === null) continue;
    const live = renameLinkEnd(l.link, end, w.to);
    const old = renameLinkEnd(l.link, end, w.earlier);
    if (live !== null) await db.run(setLink, [`~${live}`, l.link, l.from_session, l.to_session, w.since, Number.MAX_SAFE_INTEGER]);
    if (old !== null) await db.run(setLink, [`~${old}`, l.link, l.from_session, l.to_session, 0, w.since]);
  }
  await db.run("UPDATE peer_messages SET link = substr(link, 2) WHERE substr(link, 1, 1) = '~'");
  for (const { table, columns, at } of PERSON_END_COLUMNS) {
    for (const col of columns) {
      // order-insensitive: each old key is moved to its new one, through a marker, so a new key is never taken for an old one.
      let moved = false;
      for (const { k } of await db.all<{ k: string }>(`SELECT DISTINCT ${col} AS k FROM ${table} WHERE substr(${col}, 1, 7) = 'person:' ORDER BY ${col}`)) {
        const w = personEndRewrite(k, people);
        if (w === null) continue;
        const move = `UPDATE ${table} SET ${col} = ? WHERE ${col} = ? AND ${at} >= ? AND ${at} < ?`;
        await db.run(move, [`~${w.to}`, k, w.since, Number.MAX_SAFE_INTEGER]);
        await db.run(move, [`~${w.earlier}`, k, 0, w.since]);
        moved = true;
      }
      if (moved) await db.run(`UPDATE ${table} SET ${col} = substr(${col}, 2) WHERE substr(${col}, 1, 8) = '~person:'`);
    }
  }
  // An owner's defaults have no time, so they are kept only for a person who provably owns them (#1292, `keepOwnerSettings`); every other row is dropped and the person has the server's defaults.
  const ownIds = new Set<number>();
  const olderNames = new Set<string>();
  for (const table of OWNER_EVIDENCE_TABLES) {
    // order-insensitive: the rows are folded into sets.
    for (const r of await db.all<{ id: number }>(`SELECT DISTINCT owner_id AS id FROM ${table} WHERE owner_id IS NOT NULL ORDER BY owner_id`)) ownIds.add(Number(r.id));
    // order-insensitive: the rows are folded into sets.
    for (const r of await db.all<{ owner: string }>(`SELECT DISTINCT owner FROM ${table} WHERE owner_id IS NULL AND owner IS NOT NULL ORDER BY owner`)) olderNames.add(nameKey(r.owner));
  }
  const settings = await db.all<{ owner_lower: string; trust: number; on_request: string; new_send: string; limits_json: string | null }>('SELECT owner_lower, trust, on_request, new_send, limits_json FROM peer_owner_settings WHERE owner_id IS NULL ORDER BY owner_lower');
  await db.run('DELETE FROM peer_owner_settings WHERE owner_id IS NULL');
  for (const s of settings) {
    const id = keepOwnerSettings(s.owner_lower, people, ownIds, olderNames);
    if (id !== null) await db.run('INSERT INTO peer_owner_settings (owner_lower, owner_id, trust, on_request, new_send, limits_json) VALUES (?, ?, ?, ?, ?, ?)', [String(id), id, s.trust, s.on_request, s.new_send, s.limits_json]);
  }
  });
}

/**
 * Binds the Chat data the older server kept under a person's NAME to the person's id (#1284), as SQLite's `fillChatPersonIds` does: see it for what is rewritten and why a row whose name matches no person
 * (or whose person did not exist yet when it was written) keeps no id. MariaDB cannot roll a step back, so the rows that are rewritten whole (read counts, what is owed) are written under their id first and
 * the older ones are deleted after, and every step writes only what still holds a name. The step runs as one transaction with its mark (`CHAT_IDS_DONE_KEY`), so one that stopped half way leaves nothing
 * and runs again whole, and one whose rewrite committed before its version was recorded does not read an id it wrote as a name (an all-digit name is a name here, as in the peer step).
 */
async function fillChatPersonIds(db: DB): Promise<void> {
  await db.tx(async () => {
  if (!(await firstRun(db, CHAT_IDS_DONE_KEY))) return;
  const people = await peopleIndex(db);
  if (people.size === 0) return;
  for (const r of await db.all<{ owner: string }>('SELECT DISTINCT owner FROM group_messages WHERE owner_id IS NULL ORDER BY owner')) {
    const p = people.get(nameKey(r.owner));
    if (p) await db.run('UPDATE group_messages SET owner_id = ? WHERE owner = ? AND owner_id IS NULL AND created_at >= ?', [p.id, r.owner, p.createdAt]);
  }
  for (const p of people.values()) {
    for (const table of ['group_messages', 'public_messages']) await db.run(`UPDATE ${table} SET author_id = NULL WHERE author_id = ? AND created_at < ?`, [p.id, p.createdAt]);
  }
  for (const r of await db.all<{ name: string; created_by: string; created_at: number }>("SELECT name, created_by, created_at FROM public_channels WHERE created_by_id IS NULL AND created_by <> '' ORDER BY name")) {
    const p = people.get(nameKey(r.created_by));
    if (p && p.createdAt <= Number(r.created_at)) await db.run('UPDATE public_channels SET created_by_id = ? WHERE name = ?', [p.id, r.name]);
  }
  for (const r of await db.all<{ thread: string }>('SELECT DISTINCT thread FROM chat_admin_reads ORDER BY thread')) {
    const to = threadWithId(r.thread, people);
    if (to) await db.run('UPDATE chat_admin_reads SET thread = ? WHERE thread = ?', [to, r.thread]);
  }
  const state = await db.all<{ person: string; thread: string; last_read: string | null; unread: number; mentions: number; updated_at: number }>('SELECT person, thread, last_read, unread, mentions, updated_at FROM chat_read_state WHERE person_id IS NULL ORDER BY person, thread');
  for (const r of state) {
    const p = people.get(nameKey(r.person));
    const thread = threadWithId(r.thread, people);
    if (!p || thread === '') continue;
    await db.run('INSERT INTO chat_read_state (person, person_id, thread, last_read, unread, mentions, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE person = person', [personKey(p.id), p.id, thread ?? r.thread, r.last_read, Number(r.unread), Number(r.mentions), Number(r.updated_at)]);
  }
  await db.run('DELETE FROM chat_read_state WHERE person_id IS NULL');
  const owed = await db.all<{ person_key: string; thread: string; admin_key: string; started_at: number }>('SELECT person_key, thread, admin_key, started_at FROM chat_admin_owed WHERE person_id IS NULL ORDER BY person_key, thread, admin_key, started_at');
  for (const r of owed) {
    const p = people.get(nameKey(r.person_key));
    if (!p) continue;
    const thread = threadWithId(r.thread, people);
    await db.run('INSERT INTO chat_admin_owed (person_key, person_id, thread, admin_key, started_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE person_key = person_key', [personKey(p.id), p.id, thread || r.thread, r.admin_key, Number(r.started_at)]);
  }
  await db.run('DELETE FROM chat_admin_owed WHERE person_id IS NULL');
  for (const r of await db.all<{ thread: string; admin_key: string; started_at: number; people: string; seen: string }>("SELECT thread, admin_key, started_at, people, seen FROM chat_admin_reads WHERE people <> '[]' OR seen <> '[]' ORDER BY thread, started_at, admin_key")) {
    const ps = listWithIds(r.people, people);
    const ss = listWithIds(r.seen, people);
    if (ps !== null || ss !== null) await db.run('UPDATE chat_admin_reads SET people = ?, seen = ? WHERE thread = ? AND admin_key = ? AND started_at = ?', [ps ?? r.people, ss ?? r.seen, r.thread, r.admin_key, Number(r.started_at)]);
  }
  for (const r of await db.all<{ key: string }>("SELECT key FROM settings WHERE substr(key, 1, 10) = 'chat.flag.' ORDER BY key")) {
    const to = flagScopeWithId(r.key.slice('chat.flag.'.length), people);
    if (to === null) continue;
    if (to === '') await db.run('DELETE FROM settings WHERE key = ?', [r.key]);
    else await db.run('UPDATE settings SET key = ? WHERE key = ?', [`chat.flag.${to}`, r.key]);
  }
  });
}

/** The daily tables that carry a person (#1284): their rows are bound to `people.id` by `owner_id`, with 0 for no person. */
const OWNED_DAILY = ['usage_daily', 'failures_daily', 'skills_daily', 'person_places_daily', 'person_sessions_daily'] as const;

/** Gives the daily rows that exist the id of their owner (#1284), and takes the group off the rows whose owner matches no person. See SQLite's `fillDailyOwnerIds`. Only rows with no id are written, so a step run again adds nothing. */
async function fillDailyOwnerIds(db: DB): Promise<void> {
  const people = await peopleIndex(db);
  for (const table of OWNED_DAILY) {
    for (const r of await db.all<{ owner: string }>(`SELECT DISTINCT owner FROM ${table} WHERE owner_id = 0 ORDER BY owner`)) {
      const p = people.get(nameKey(r.owner));
      if (p) await db.run(`UPDATE ${table} SET owner_id = ? WHERE owner = ? AND owner_id = 0 AND day >= ?`, [p.id, r.owner, personFirstDay(p.createdAt)]);
    }
    if (table !== 'failures_daily' && table !== 'skills_daily') await db.run(`UPDATE ${table} SET group_name = '' WHERE owner_id = 0 AND group_name <> ''`);
  }
}

/** The daily tables that carry a group (#1505): a row names the group it was counted in by `group_id`, 0 for none, beside the name kept as text. */
const GROUPED_DAILY = ['usage_daily', 'person_sessions_daily', 'person_places_daily'] as const;

/** Gives the daily rows that exist the id of the group their name is (#1505). See SQLite's `fillDailyGroupIds`. Only rows with no id and a name are written, so a step run again adds nothing. */
async function fillDailyGroupIds(db: DB): Promise<void> {
  const groups = (await db.all<{ id: number; name_lower: string }>('SELECT id, name_lower FROM groups ORDER BY id')).map((g) => ({ id: Number(g.id), nameLower: g.name_lower }));
  const renames = (await db.all<{ seq: number; group_id: number; old_name: string }>('SELECT seq, group_id, old_name FROM group_renames ORDER BY seq')).map((r) => ({ seq: Number(r.seq), groupId: Number(r.group_id), oldName: r.old_name }));
  for (const table of GROUPED_DAILY) {
    for (const r of await db.all<{ group_name: string }>(`SELECT DISTINCT group_name FROM ${table} WHERE group_id = 0 AND group_name <> '' ORDER BY group_name`)) {
      const id = groupIdForName(r.group_name, groups, renames);
      if (id !== 0) await db.run(`UPDATE ${table} SET group_id = ? WHERE group_name = ? AND group_id = 0`, [id, r.group_name]);
    }
  }
}

/** `TXT` is long text; `K(n)` is text of at most n characters that can be a key; `INT` is a 64-bit integer (times are milliseconds); `REAL` a double. */
const typed = (sql: string): string =>
  sql
    .replace(/\bTXT\b/g, `LONGTEXT CHARACTER SET utf8mb4 COLLATE ${COLLATION}`)
    .replace(/\bK\((\d+)\)/g, `VARCHAR($1) CHARACTER SET utf8mb4 COLLATE ${COLLATION}`)
    .replace(/\bINT\b/g, 'BIGINT')
    .replace(/\bREAL\b/g, 'DOUBLE')
    .replace(/\bAUTO_ID\b/g, 'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY')
    .replace(/\)\s*TABLE_OPTIONS/g, `) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=${COLLATION}`);

/** The statements of a script, one per `;` at a line end, each typed. */
const steps = (sql: string): string[] => typed(sql).split(/;\s*\n/).map((s) => s.trim().replace(/;$/, '')).filter(Boolean);

/** The table that records the main steps, and the one that records the Activity steps. The Activity tables share the database (their names do not overlap the main ones). */
export const MAIN_MIGRATIONS = 'schema_migrations';
export const ACTIVITY_MIGRATIONS = 'activity_schema_migrations';

/** Index names MariaDB makes for a constraint: the primary key, a `uq_` unique key and a `fk_` foreign key. The schema guard leaves them out, as the other adapters' constraint indexes are. */
export const CONSTRAINT_INDEX = /^(PRIMARY|uq_.*|fk_.*)$/;

const ID = 'K(255)';
const REPORTER_KEY = 'K(383)';

/**
 * Once, fills `chat_admin_owed` from the `people` and `seen` lists of the Admin records made before it (#1061), because SQL cannot split a JSON list the same way on every database. It is a step of its own, so that
 * `chat_admin_reads.seen`, which only this reads, can go in the step after (#1296). A mark in `settings` is written last, so a fill that stopped runs again and adds nothing twice.
 */
async function fillOwed(db: DB): Promise<void> {
  if (await db.get('SELECT 1 AS x FROM settings WHERE key = ?', [OWED_FILLED_KEY])) return;
  for (const r of await db.all<{ thread: string; admin_key: string; started_at: number; people: string; seen: string }>("SELECT thread, admin_key, started_at, people, seen FROM chat_admin_reads WHERE people <> '[]' ORDER BY thread, started_at, admin_key")) {
    for (const p of owedIds(r)) await db.run('INSERT INTO chat_admin_owed (person_id, thread, admin_key, started_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE person_id = person_id', [p, r.thread, r.admin_key, Number(r.started_at)]);
  }
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = value', [OWED_FILLED_KEY, '1']);
}

/**
 * Once, converts every group's name to the channel naming format (#1504, DECISIONS 88 rule 2), as SQLite's `convertGroupNames` does: see it for the rules. The renames and their records are one transaction, so a run that stopped half way leaves nothing and a run that committed finds every name converted and writes nothing.
 */
async function convertGroupNames(db: DB): Promise<void> {
  const body = async (): Promise<void> => {
    const groups = (await db.all<{ id: number; name: string; built_in: number }>('SELECT id, name, built_in FROM "groups" ORDER BY id')).map((g) => ({ id: Number(g.id), name: g.name, builtIn: Number(g.built_in) === 1 }));
    const channels = (await db.all<{ name: string }>('SELECT name FROM public_channels ORDER BY name')).map((c) => c.name);
    const tell = !isNewServer(groups.length, Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM people'))!.n));
    const now = Date.now();
    const renames = planGroupRenames(groups, channels);
    // Every group to be renamed lets go of its key first, because a new name can be the key another group still holds (`Gold Team` and `Gold-Team` both fold to `gold-team`).
    for (const r of renames) await db.run('UPDATE "groups" SET name_lower = ? WHERE id = ?', [`~upgrade-converting-group-${r.id}`, r.id]);
    for (const r of renames) {
      await db.run('UPDATE "groups" SET name = ?, name_lower = ? WHERE id = ?', [r.to, r.to, r.id]);
      if (!tell) continue;
      await db.run('INSERT INTO group_renames (t, group_id, old_name, new_name) VALUES (?, ?, ?, ?)', [now, r.id, r.from, r.to]);
      await db.run('INSERT INTO admin_log (t, kind, detail, source, actor) VALUES (?, ?, ?, ?, ?)', [now, GROUP_RENAMED_KIND, renameLogDetail(r), 'upgrade', UPGRADE_ACTOR]);
    }
  };
  await db.tx(body);
}

/** Fills `brain_shown` from the memory log (#1406), as SQLite's `fillShown` does; a step that stopped half way runs again and adds nothing twice. */
async function fillShown(db: DB): Promise<void> {
  let after = 0;
  for (;;) {
    const rows = await db.all<ShownLogRow>("SELECT seq, t, act, memory_id, project_id, session_id, loaded FROM brain_log WHERE seq > ? AND session_id IS NOT NULL AND (act = 'open' OR loaded IS NOT NULL) ORDER BY seq LIMIT ?", [after, SHOWN_BACKFILL_PAGE]);
    if (rows.length === 0) return;
    after = Number(rows[rows.length - 1]!.seq);
    const { opens, named } = readShownLog(rows);
    const ids = [...new Set(named.map((n) => n.id))];
    const projects = new Map<string, number>();
    for (let i = 0; i < ids.length; i += SHOWN_BACKFILL_IDS) {
      const part = ids.slice(i, i + SHOWN_BACKFILL_IDS);
      // order-insensitive: the projects are read into a map by memory id.
      for (const m of await db.all<{ id: string; project_id: number }>(`SELECT id, project_id FROM brain_memories WHERE kind = 'project' AND project_id IS NOT NULL AND id IN (${part.map(() => '?').join(', ')}) ORDER BY id`, part)) projects.set(m.id, Number(m.project_id));
    }
    for (const r of [...opens, ...shownOfNamed(named, projects)]) {
      await db.run('INSERT INTO brain_shown (session_id, project_id, memory_id, t) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE t = t', [r.session_id, r.project_id, r.memory_id, r.t]);
    }
  }
}

export const MAIN_STEPS: Step[] = [
  {
    version: 1,
    statements: steps(`
CREATE TABLE IF NOT EXISTS sessions (
  id ${ID} PRIMARY KEY, name TXT NOT NULL, status TXT NOT NULL,
  wait_reason TXT, wait_note TXT, end_reason TXT, resume_id TXT,
  started_at INT NOT NULL, last_seen_at INT NOT NULL, ended_at INT, dropped_at INT,
  cwd TXT NOT NULL, project_root TXT, repo_name TXT, git_json TXT,
  model TXT, effort TXT,
  context_tokens INT, context_window INT, context_percent REAL,
  cost_usd REAL, tok_in INT, tok_out INT, tok_cr INT, tok_cw INT,
  rate_limits_json TXT, blowouts INT NOT NULL DEFAULT 0,
  plan_json TXT, reporter_version TXT, engine_version TXT,
  loop_json TXT, files_json TXT, attached INT, detached_at INT, owner TXT, machine_json TXT, background_json TXT, usage_json TXT,
  cleared_from ${ID}, reporter_build TXT, plan_kept_json TXT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS sessions_cleared_from ON sessions(cleared_from);
CREATE TABLE IF NOT EXISTS agents (
  session_id ${ID} NOT NULL, id ${ID} NOT NULL,
  parent_id TXT, kind TXT NOT NULL, type TXT NOT NULL, name TXT, description TXT NOT NULL,
  model TXT, effort TXT, effort_source TXT, status TXT NOT NULL,
  started_at INT NOT NULL, ended_at INT,
  context_tokens INT, context_window INT, context_percent REAL,
  tok_in INT, tok_out INT, tok_cr INT, tok_cw INT, cost_usd_est REAL,
  skills_json TXT, last_tool TXT, tool_calls INT, blowouts INT NOT NULL DEFAULT 0,
  steps_done INT, steps_total INT, prompt_excerpt TXT, answer_excerpt TXT, failure_json TXT,
  tool_counts_json TXT, usage_json TXT,
  PRIMARY KEY (session_id, id),
  CONSTRAINT fk_agents_session FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS events (
  id ${ID} PRIMARY KEY, session_id ${ID} NOT NULL, agent_id TXT, t INT NOT NULL,
  kind TXT NOT NULL, text TXT NOT NULL, data_json TXT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS events_session_t ON events(session_id, t DESC);
CREATE INDEX IF NOT EXISTS events_t ON events(t DESC);
CREATE TABLE IF NOT EXISTS blowouts (
  id AUTO_ID, session_id ${ID} NOT NULL, agent_id ${ID}, t INT NOT NULL,
  kind K(64) NOT NULL, tokens_before INT, tokens_after INT, CONSTRAINT uq_blowouts UNIQUE (session_id, agent_id, t, kind)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS samples (
  session_id ${ID} NOT NULL, t INT NOT NULL,
  tokens_total INT NOT NULL, tokens_delta INT NOT NULL, peak_context REAL NOT NULL,
  running_agents INT NOT NULL, cost_usd REAL, usage_json TXT, PRIMARY KEY (session_id, t)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS "groups" (
  id AUTO_ID, name TXT NOT NULL, name_lower K(255) NOT NULL, created_at INT NOT NULL, CONSTRAINT uq_groups_name UNIQUE (name_lower)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS people (
  id AUTO_ID, name TXT NOT NULL, name_lower K(255) NOT NULL,
  key_id K(255) NOT NULL, token_hash TXT NOT NULL,
  group_id INT,
  created_at INT NOT NULL, rotated_at INT, revoked_at INT, last_report_at INT,
  CONSTRAINT uq_people_name UNIQUE (name_lower), CONSTRAINT uq_people_key UNIQUE (key_id),
  CONSTRAINT fk_people_group FOREIGN KEY (group_id) REFERENCES "groups"(id) ON DELETE SET NULL
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS person_machines (
  person_id INT NOT NULL, machine K(255) NOT NULL, last_seen_at INT NOT NULL,
  PRIMARY KEY (person_id, machine),
  CONSTRAINT fk_person_machines_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS admin_log (
  id AUTO_ID, t INT NOT NULL, kind TXT NOT NULL, detail TXT NOT NULL, source TXT NOT NULL, actor TXT
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS settings ("key" K(255) PRIMARY KEY, value TXT NOT NULL) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS agent_texts (
  session_id ${ID} NOT NULL, agent_id ${ID} NOT NULL, prompt_text TXT, answer_text TXT,
  PRIMARY KEY (session_id, agent_id)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS reporters (
  "key" ${REPORTER_KEY} PRIMARY KEY, kind TXT NOT NULL, machine_id TXT, machine_name TXT, source_address TXT,
  owner TXT, credential TXT, reporter_version TXT NOT NULL, engine_version TXT,
  first_seen_at INT NOT NULL, last_seen_at INT NOT NULL, os TXT, peers INT
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS reporter_sessions (
  reporter_key ${REPORTER_KEY} NOT NULL, session_id ${ID} NOT NULL, peers INT,
  PRIMARY KEY (reporter_key, session_id),
  CONSTRAINT fk_reporter_sessions_reporter FOREIGN KEY (reporter_key) REFERENCES reporters("key") ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS reporter_sessions_session ON reporter_sessions(session_id);
CREATE TABLE IF NOT EXISTS reporter_ignores (
  id AUTO_ID, kind K(64) NOT NULL, pattern K(255) NOT NULL, created_at INT NOT NULL,
  CONSTRAINT uq_reporter_ignores UNIQUE (kind, pattern)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS peer_rights (
  from_key ${REPORTER_KEY} NOT NULL, to_key ${REPORTER_KEY} NOT NULL, owner TXT NOT NULL,
  level TXT NOT NULL, paused INT NOT NULL DEFAULT 0, set_at INT NOT NULL,
  PRIMARY KEY (from_key, to_key)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS peer_owner_settings (
  owner_lower K(255) PRIMARY KEY, trust INT NOT NULL DEFAULT 0, on_request TXT NOT NULL DEFAULT 'ask',
  new_send TXT NOT NULL DEFAULT 'ask', limits_json TXT
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS peer_requests (
  id ${ID} PRIMARY KEY, owner K(255) NOT NULL, kind TXT NOT NULL, from_key TXT NOT NULL, to_key TXT NOT NULL,
  level TXT, reason TXT, "by" TXT NOT NULL, from_session TXT, message_id TXT,
  created_at INT NOT NULL, closed_at INT, outcome TXT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS peer_requests_owner ON peer_requests(owner, closed_at);
CREATE TABLE IF NOT EXISTS peer_messages (
  id ${ID} PRIMARY KEY, owner TXT NOT NULL, link K(760) NOT NULL, from_key TXT NOT NULL, to_key TXT NOT NULL,
  from_session ${ID} NOT NULL, to_session ${ID} NOT NULL, from_name TXT NOT NULL, from_machine TXT NOT NULL,
  to_name TXT NOT NULL, to_machine TXT NOT NULL, text TXT NOT NULL, sent_at INT NOT NULL,
  state K(64) NOT NULL, state_at INT NOT NULL, why TXT, approved INT NOT NULL DEFAULT 0, handed INT NOT NULL DEFAULT 0, seq INT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS peer_messages_link ON peer_messages(link, sent_at);
CREATE INDEX IF NOT EXISTS peer_messages_to ON peer_messages(to_session, state);
CREATE INDEX IF NOT EXISTS peer_messages_from ON peer_messages(from_session);
CREATE INDEX IF NOT EXISTS peer_messages_seq ON peer_messages(sent_at, seq);
CREATE TABLE IF NOT EXISTS usage_daily (
  day K(32) NOT NULL, owner K(128) NOT NULL, group_name TXT NOT NULL, model K(191) NOT NULL, project K(255) NOT NULL,
  sessions INT NOT NULL, agents INT NOT NULL, cost_usd REAL NOT NULL,
  unpriced_sessions INT NOT NULL, tok_in INT NOT NULL, tok_out INT NOT NULL, tok_cr INT NOT NULL, tok_cw INT NOT NULL,
  PRIMARY KEY (day, owner, model, project)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS sessions_daily (
  day K(32) NOT NULL, outcome K(64) NOT NULL, model K(191) NOT NULL, effort K(64) NOT NULL, plan K(64) NOT NULL,
  sessions INT NOT NULL, duration_s INT NOT NULL, max_duration_s INT NOT NULL, agents INT NOT NULL, blowouts INT NOT NULL, max_context_pct REAL NOT NULL,
  PRIMARY KEY (day, outcome, model, effort, plan)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS failures_daily (
  day K(32) NOT NULL, owner K(128) NOT NULL, class K(64) NOT NULL, tool K(255) NOT NULL, count INT NOT NULL,
  PRIMARY KEY (day, owner, class, tool)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS fleet_daily (
  day K(32) PRIMARY KEY, active_people INT NOT NULL, active_reporters INT NOT NULL,
  sessions_started INT NOT NULL, peak_live_sessions INT NOT NULL,
  reporter_versions_json TXT NOT NULL, engine_versions_json TXT NOT NULL
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS person_certificates (
  fingerprint_sha256 K(191) PRIMARY KEY, serial TXT NOT NULL, issuer_fingerprint TXT NOT NULL,
  person_id INT NOT NULL, cert_pem TXT NOT NULL,
  not_before INT NOT NULL, not_after INT NOT NULL, issued_at INT NOT NULL,
  revoked_at INT, reason TXT, seq INT,
  CONSTRAINT fk_person_certificates_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS person_certificates_person ON person_certificates(person_id);
CREATE INDEX IF NOT EXISTS person_certificates_seq ON person_certificates(person_id, seq);
INSERT INTO "groups" (name, name_lower, created_at) SELECT 'Administrators', 'administrators', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS SIGNED) FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM "groups" WHERE name_lower = 'administrators');
`),
  },
  {
    version: 2,
    // An explicit insertion order for open requests (#890), as peer messages have. A row that already exists takes its place from its time
    // and then its id, as the other adapters number it. Run again, the numbering comes out the same.
    statements: steps(`
ALTER TABLE peer_requests ADD COLUMN IF NOT EXISTS seq INT;
UPDATE peer_requests r JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS n FROM peer_requests) o ON o.id = r.id SET r.seq = o.n;
CREATE INDEX IF NOT EXISTS peer_requests_seq ON peer_requests(created_at, seq);
`),
  },
  {
    version: 3,
    // A machine can run more than one reporter (#849). Rows from before this keep their key and become `podium-reporter` rows.
    statements: steps(`ALTER TABLE reporters ADD COLUMN IF NOT EXISTS reporter_name TXT NOT NULL DEFAULT 'podium-reporter';`),
  },
  {
    version: 4,
    // The harness that runs a session (#851) and who worked out its cost. Every session stored before this ran under Claude Code.
    statements: steps(`
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS harness TXT NOT NULL DEFAULT 'claude-code';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cost_source TXT;
`),
  },
  {
    version: 5,
    // What a harness declares (#940). NULL means no report has declared it.
    statements: steps(`
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS capabilities_json TXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model_label TXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model_provider TXT;
`),
  },
  {
    version: 6,
    // An agent's model label and provider (#945).
    statements: steps(`
ALTER TABLE agents ADD COLUMN IF NOT EXISTS model_label TXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS model_provider TXT;
`),
  },
  {
    version: 7,
    // The Chat page (#1034), as SQLite migration 31 and PostgreSQL step 7 make it.
    statements: steps(`
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS author TXT NOT NULL DEFAULT 'agent';
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS hidden_at INT;
CREATE INDEX IF NOT EXISTS peer_messages_hidden ON peer_messages(hidden_at);
CREATE TABLE IF NOT EXISTS group_messages (
  id ${ID} PRIMARY KEY, owner K(255) NOT NULL, group_id K(255) NOT NULL, author_kind TXT NOT NULL, author_ref TXT NOT NULL, author_name TXT NOT NULL,
  text TXT NOT NULL, created_at INT NOT NULL, updated_at INT NOT NULL, issue TXT, project TXT, milestone TXT, reply_to TXT,
  mentions_json TXT NOT NULL DEFAULT '[]', seq INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS group_messages_channel ON group_messages(owner, group_id, created_at, seq);
CREATE INDEX IF NOT EXISTS group_messages_created ON group_messages(created_at);
CREATE TABLE IF NOT EXISTS public_messages (
  id ${ID} PRIMARY KEY, author_kind TXT NOT NULL, author_ref TXT NOT NULL, author_name TXT NOT NULL,
  text TXT NOT NULL, created_at INT NOT NULL, updated_at INT NOT NULL, issue TXT, project TXT, milestone TXT, reply_to TXT,
  mentions_json TXT NOT NULL DEFAULT '[]', seq INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS public_messages_channel ON public_messages(created_at, seq);
CREATE TABLE IF NOT EXISTS chat_read_state (
  person K(255) NOT NULL, thread K(255) NOT NULL, last_read TXT, unread INT NOT NULL DEFAULT 0, mentions INT NOT NULL DEFAULT 0,
  updated_at INT NOT NULL, PRIMARY KEY (person, thread)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_read_state_thread ON chat_read_state(thread);
`),
  },
  {
    version: 8,
    // Who paused a person's link to another person's agent (#1034), as SQLite migration 32 keeps it.
    statements: steps(`ALTER TABLE peer_rights ADD COLUMN IF NOT EXISTS paused_by TXT;`),
  },
  {
    version: 9,
    // An Admin reading a person's group or a Direct Message (#1034), as SQLite migration 33 keeps it: who and when, never any text.
    statements: steps(`
ALTER TABLE peer_rights ADD COLUMN IF NOT EXISTS paused_by_admin TXT;
CREATE TABLE IF NOT EXISTS chat_admin_reads (
  thread K(255) NOT NULL, admin_key ${REPORTER_KEY} NOT NULL, admin TXT NOT NULL, started_at INT NOT NULL, last_seen_at INT NOT NULL,
  PRIMARY KEY (thread, admin_key, started_at)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_admin_reads_seen ON chat_admin_reads(last_seen_at);
`),
  },
  {
    version: 10,
    // What an Admin record says (#1034), as SQLite migration 34 keeps it.
    statements: steps(`ALTER TABLE chat_admin_reads ADD COLUMN IF NOT EXISTS kind TXT NOT NULL DEFAULT 'read';`),
  },
  {
    version: 11,
    // An Admin record is kept until the person has seen it (#1051), as SQLite migration 35 keeps it.
    statements: steps(`
ALTER TABLE chat_admin_reads ADD COLUMN IF NOT EXISTS people TXT NOT NULL DEFAULT '[]';
ALTER TABLE chat_admin_reads ADD COLUMN IF NOT EXISTS seen TXT NOT NULL DEFAULT '[]';
`),
  },
  {
    version: 12,
    // The days the harness lets a person resume a session once it is closed (#1113), as SQLite migration 36 keeps it.
    statements: steps('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS resume_window_days INT;'),
  },
  {
    version: 13,
    // The tool counts behind Admin > Reporting > Tools (#720), as SQLite migration 37 keeps them.
    statements: steps(`
CREATE TABLE IF NOT EXISTS tools_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, tool K(255) NOT NULL, calls INT NOT NULL,
  PRIMARY KEY (day, harness, tool)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS tool_sessions_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, bucket INT NOT NULL, sessions INT NOT NULL,
  PRIMARY KEY (day, harness, bucket)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS harness_versions_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, version K(128) NOT NULL, reporters INT NOT NULL,
  PRIMARY KEY (day, harness, version)
) TABLE_OPTIONS;
`),
  },
  {
    version: 14,
    // What each tool did beyond being called (#721), as SQLite migration 38 keeps it.
    statements: steps(`
ALTER TABLE agents ADD COLUMN IF NOT EXISTS tool_stats_json TXT;
CREATE TABLE IF NOT EXISTS tool_stats_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, tool K(255) NOT NULL,
  failed INT NOT NULL, asked INT NOT NULL, allowed INT NOT NULL, denied INT NOT NULL, podium INT NOT NULL, times_json TXT NOT NULL,
  PRIMARY KEY (day, harness, tool)
) TABLE_OPTIONS;
`),
  },
  {
    version: 15,
    // How long sessions ran and waited on their person, which agents they launched, who ran them and when they overlapped (#722), as SQLite
    // migration 39 keeps them. `session_waits` goes with its session.
    statements: steps(`
CREATE TABLE IF NOT EXISTS session_waits (
  session_id ${ID} PRIMARY KEY,
  permission_ms INT NOT NULL, permission_n INT NOT NULL, question_ms INT NOT NULL, question_n INT NOT NULL, plan_ms INT NOT NULL, plan_n INT NOT NULL,
  tracked_since INT NOT NULL, open_kind TXT, open_since INT,
  CONSTRAINT fk_session_waits_session FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS session_time_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, sessions INT NOT NULL, duration_s INT NOT NULL, max_duration_s INT NOT NULL,
  tracked_sessions INT NOT NULL, tracked_s INT NOT NULL,
  permission_s INT NOT NULL, permission_n INT NOT NULL, question_s INT NOT NULL, question_n INT NOT NULL, plan_s INT NOT NULL, plan_n INT NOT NULL,
  PRIMARY KEY (day, harness)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS agents_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, type K(191) NOT NULL, depth INT NOT NULL, agents INT NOT NULL,
  PRIMARY KEY (day, harness, type, depth)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS person_sessions_daily (
  day K(32) NOT NULL, owner K(128) NOT NULL, group_name TXT NOT NULL, harness K(64) NOT NULL, sessions INT NOT NULL,
  PRIMARY KEY (day, owner, harness)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS hour_peaks_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, hour INT NOT NULL, peak INT NOT NULL,
  PRIMARY KEY (day, harness, hour)
) TABLE_OPTIONS;
`),
  },
  {
    version: 16,
    // What sessions cost and how they ended (#723), as SQLite migration 40 keeps it.
    statements: steps(`
CREATE TABLE IF NOT EXISTS cost_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, model K(191) NOT NULL, effort K(64) NOT NULL,
  sessions INT NOT NULL, priced_sessions INT NOT NULL, calls INT NOT NULL, priced_calls INT NOT NULL, cost_usd REAL NOT NULL, call_cost_usd REAL NOT NULL,
  tok_in INT NOT NULL, tok_out INT NOT NULL, tok_cr INT NOT NULL, tok_cw INT NOT NULL,
  ended_low INT NOT NULL, ended_mid INT NOT NULL, ended_high INT NOT NULL, ended_unknown INT NOT NULL,
  compacted INT NOT NULL, cleared INT NOT NULL,
  PRIMARY KEY (day, harness, model, effort)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS tool_cost_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, tool K(255) NOT NULL,
  sessions INT NOT NULL, priced_sessions INT NOT NULL, cost_usd REAL NOT NULL, calls INT NOT NULL,
  PRIMARY KEY (day, harness, tool)
) TABLE_OPTIONS;
`),
  },
  {
    version: 17,
    // What each version of a harness sent (#724), as SQLite migration 41 keeps it.
    statements: steps(`
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS signals_json TXT;
CREATE TABLE IF NOT EXISTS feature_versions_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, version K(128) NOT NULL, feature K(191) NOT NULL, sessions INT NOT NULL,
  PRIMARY KEY (day, harness, version, feature)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS skills_daily (
  day K(32) NOT NULL, owner K(128) NOT NULL, harness K(64) NOT NULL, skill K(255) NOT NULL, sessions INT NOT NULL,
  PRIMARY KEY (day, owner, harness, skill)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS person_places_daily (
  day K(32) NOT NULL, owner K(128) NOT NULL, group_name TXT NOT NULL, harness K(64) NOT NULL, project K(255) NOT NULL, branch K(255) NOT NULL, sessions INT NOT NULL,
  PRIMARY KEY (day, owner, harness, project, branch)
) TABLE_OPTIONS;
`),
  },
  {
    version: 18,
    // How often sessions were answered from Podium and how long they had waited (#725), as SQLite migration 42 keeps it.
    statements: steps(`
CREATE TABLE IF NOT EXISTS answers_daily (
  day K(32) NOT NULL, harness K(64) NOT NULL, kind K(64) NOT NULL, bucket INT NOT NULL, count INT NOT NULL,
  PRIMARY KEY (day, harness, kind, bucket)
) TABLE_OPTIONS;
`),
  },
  {
    version: 19,
    // An index on the sample time (#755), as SQLite migration 43 keeps it: the fleet-wide token and cost queries and the retention delete read by time alone.
    statements: ['CREATE INDEX IF NOT EXISTS samples_t ON samples(t)'],
  },
  {
    version: 20,
    // Who an Admin record is still owed to (#1061), as SQLite migration 44 keeps it. The key is 3,072 bytes, the most InnoDB takes: a person (128 characters, as
    // `owner` elsewhere), a thread (255), an Admin's key (383) and the time.
    statements: steps(`
CREATE TABLE IF NOT EXISTS chat_admin_owed (
  person_key K(128) NOT NULL, thread K(255) NOT NULL, admin_key ${REPORTER_KEY} NOT NULL, started_at INT NOT NULL,
  PRIMARY KEY (person_key, thread, admin_key, started_at)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_admin_owed_record ON chat_admin_owed(thread, admin_key, started_at);
`),
  },
  {
    version: 21,
    // Public channels beside General (#1035), as SQLite migration 45 keeps them. A name is at most 40 characters and a link key at most 150 (the kind, a colon and a
    // reference of at most 100), so both can be keys. NULLs in a unique key never collide, so a channel with no link takes no link.
    statements: steps(`
ALTER TABLE public_messages ADD COLUMN IF NOT EXISTS channel K(40) NOT NULL DEFAULT 'general';
CREATE INDEX IF NOT EXISTS public_messages_in_channel ON public_messages(channel, created_at, seq);
CREATE TABLE IF NOT EXISTS public_channels (
  name K(40) PRIMARY KEY, description TXT NOT NULL, link_kind K(16), link_ref TXT, link_key K(150),
  created_by TXT NOT NULL, created_by_name TXT NOT NULL, created_at INT NOT NULL, updated_at INT NOT NULL,
  CONSTRAINT uq_public_channels_link UNIQUE (link_key)
) TABLE_OPTIONS;
`),
  },
  {
    version: 22,
    // A person edits or deletes their own Chat message (#1269), as SQLite migration 46 keeps it: when the text last changed and when the author deleted it, NULL for every
    // message already there, on the two channel tables and on `peer_messages` (so a direct message needs no later step). `author_id` is the writer's `people.id`, with no foreign key
    // (a message kept after its person is deleted names nobody); `fillAuthorIds` gives the ones that exist their author's id right after, and only fills a row that has none, so a step that
    // stopped half way (MariaDB cannot roll back a column added) runs again and adds nothing twice.
    statements: steps(`
ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS edited_at INT;
ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS deleted_at INT;
ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS author_id INT;
ALTER TABLE public_messages ADD COLUMN IF NOT EXISTS edited_at INT;
ALTER TABLE public_messages ADD COLUMN IF NOT EXISTS deleted_at INT;
ALTER TABLE public_messages ADD COLUMN IF NOT EXISTS author_id INT;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS edited_at INT;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS deleted_at INT;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS author_id INT;
`),
    after: fillAuthorIds,
  },
  {
    version: 23,
    // The conversations of people and agents (#1278, DECISIONS 74), as SQLite migration 47 keeps them. A conversation or message id is at most 37 characters and a hash 64, so they can be keys.
    // `members_key` is an index and not a unique key. Every statement can run twice, so a step that stopped half way (MariaDB cannot roll back a table made) runs again and adds nothing twice.
    statements: steps(`
CREATE TABLE IF NOT EXISTS conversations (id K(64) PRIMARY KEY, created_by INT, created_at INT NOT NULL, members_key K(64) NOT NULL) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS conversations_members ON conversations(members_key);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id K(64) NOT NULL, member_kind K(16) NOT NULL, member_ref K(255) NOT NULL, member_name TXT NOT NULL, added_by INT, joined_at INT NOT NULL, left_at INT,
  PRIMARY KEY (conversation_id, member_kind, member_ref)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS conversation_members_ref ON conversation_members(member_kind, member_ref);
CREATE TABLE IF NOT EXISTS conversation_messages (
  id K(64) PRIMARY KEY, conversation_id K(64) NOT NULL, author_kind TXT NOT NULL, author_ref TXT NOT NULL, author_name TXT NOT NULL, author_id INT, text TXT NOT NULL,
  created_at INT NOT NULL, updated_at INT NOT NULL, reply_to TXT, seq INT NOT NULL, edited_at INT, deleted_at INT, handed_at INT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS conversation_messages_page ON conversation_messages(conversation_id, created_at, seq);
CREATE INDEX IF NOT EXISTS conversation_messages_created ON conversation_messages(created_at);
`),
  },
  {
    version: 24,
    // Every agent has an id the server gives it, never reused (#1284), as SQLite migration 48 keeps it: an auto-increment key, one row per session id, and the agent each direct message was
    // written by and aimed at (NULL for a person's end). `fillAgentIds` gives the sessions that exist ids, oldest first, and the messages those of their sessions; each of its statements skips
    // a row that is done, so a step that stopped half way runs again and adds nothing twice.
    statements: steps(`
CREATE TABLE IF NOT EXISTS agent_ids (id AUTO_ID, session_id ${ID} NOT NULL, CONSTRAINT uq_agent_ids_session UNIQUE (session_id)) TABLE_OPTIONS;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS from_agent INT;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS to_agent INT;
`),
    after: fillAgentIds,
  },
  {
    version: 25,
    // A session and a reporter belong to a person by id, never by name (#1284), as SQLite migration 49 keeps it: `owner_id` is `people.id` (no foreign key), NULL for the admin secret's rows and
    // for a row whose owner matches no person. `fillOwnerIds` gives the others their person's id; it writes only rows without one, so a step that stopped half way runs again and adds nothing twice.
    statements: steps(`
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS owner_id INT;
ALTER TABLE reporters ADD COLUMN IF NOT EXISTS owner_id INT;
`),
    after: fillOwnerIds,
  },
  {
    version: 26,
    // The peer-messaging tables belong to a person by id, never by name (#1284), as SQLite migration 50 keeps it: `owner_id` is `people.id` on the rights, requests and messages (NULL for a row whose owner
    // matches no person), and the owner defaults are found by it. `fillPeerOwnerIds` gives the others their person's id, rewrites a person's end of a link to `person:<id>`, and rekeys the defaults.
    statements: steps(`
ALTER TABLE peer_rights ADD COLUMN IF NOT EXISTS owner_id INT;
ALTER TABLE peer_requests ADD COLUMN IF NOT EXISTS owner_id INT;
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS owner_id INT;
ALTER TABLE peer_owner_settings ADD COLUMN IF NOT EXISTS owner_id INT;
CREATE INDEX IF NOT EXISTS peer_owner_settings_owner_id ON peer_owner_settings(owner_id);
`),
    after: fillPeerOwnerIds,
  },
  {
    version: 27,
    // Chat belongs to a person by id, never by name (#1284), as SQLite migration 51 keeps it: `group_messages.owner_id`, `person_id` on the read counts and on what an Admin record is owed (the older
    // name key beside it now holds `#<id>`), and `public_channels.created_by_id`, all with no foreign key and NULL where the name matched no person. `fillChatPersonIds` gives the rest their person's id.
    statements: steps(`
ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS owner_id INT;
CREATE INDEX IF NOT EXISTS group_messages_owner ON group_messages(owner_id, created_at, seq);
ALTER TABLE chat_read_state ADD COLUMN IF NOT EXISTS person_id INT;
CREATE INDEX IF NOT EXISTS chat_read_state_person ON chat_read_state(person_id, thread);
ALTER TABLE chat_admin_owed ADD COLUMN IF NOT EXISTS person_id INT;
CREATE INDEX IF NOT EXISTS chat_admin_owed_person ON chat_admin_owed(person_id, thread);
ALTER TABLE public_channels ADD COLUMN IF NOT EXISTS created_by_id INT;
`),
    after: fillChatPersonIds,
  },
  {
    version: 28,
    // The daily rows that name a person are bound to the person by id (#1284), as SQLite migration 52 keeps it: `owner_id` is `people.id` (no foreign key), 0 is no person, and a row's key gains it so a
    // person deleted and a newcomer who takes the name keep apart their rows of one day. `fillDailyOwnerIds` gives the rows of people that exist their id and takes the group off the others. Each
    // statement can run twice (a column that is there is skipped, and the key is dropped and added whole), so a step that stopped half way runs again and adds nothing twice.
    statements: steps(`
ALTER TABLE usage_daily ADD COLUMN IF NOT EXISTS owner_id INT NOT NULL DEFAULT 0;
ALTER TABLE usage_daily DROP PRIMARY KEY, ADD PRIMARY KEY (day, owner_id, owner, model, project);
ALTER TABLE failures_daily ADD COLUMN IF NOT EXISTS owner_id INT NOT NULL DEFAULT 0;
ALTER TABLE failures_daily DROP PRIMARY KEY, ADD PRIMARY KEY (day, owner_id, owner, class, tool);
ALTER TABLE person_sessions_daily ADD COLUMN IF NOT EXISTS owner_id INT NOT NULL DEFAULT 0;
ALTER TABLE person_sessions_daily DROP PRIMARY KEY, ADD PRIMARY KEY (day, owner_id, owner, harness);
ALTER TABLE skills_daily ADD COLUMN IF NOT EXISTS owner_id INT NOT NULL DEFAULT 0;
ALTER TABLE skills_daily DROP PRIMARY KEY, ADD PRIMARY KEY (day, owner_id, owner, harness, skill);
ALTER TABLE person_places_daily ADD COLUMN IF NOT EXISTS owner_id INT NOT NULL DEFAULT 0;
ALTER TABLE person_places_daily DROP PRIMARY KEY, ADD PRIMARY KEY (day, owner_id, owner, harness, project, branch);
`),
    after: fillDailyOwnerIds,
  },
  {
    version: 29,
    // Who a message of a conversation was for, and what became of it (#1282), as SQLite migration 53 keeps it: one row per member a message went to or named; `named` is 1 for a member the writer
    // addressed with an @; `state` is an agent's `queued`, `delivered` or `dropped` and NULL for a person. A message with no row was sent to everyone and keeps no delivery line. The statement can run
    // twice, so a step that stopped half way runs again and adds nothing twice.
    statements: steps(`
CREATE TABLE IF NOT EXISTS conversation_deliveries (
  conversation_id K(64) NOT NULL, message_id K(64) NOT NULL, member_kind K(16) NOT NULL, member_ref K(255) NOT NULL, member_name TXT NOT NULL, named INT NOT NULL, state TXT, state_at INT,
  PRIMARY KEY (conversation_id, message_id, member_kind, member_ref)
) TABLE_OPTIONS;
`),
  },
  {
    version: 30,
    // Every fact in one place (#1296): the columns and indexes nothing reads go, and `updated_at` is worked out where a message is read. See SQLite migration 54. Each table is changed in one statement,
    // because each `ALTER TABLE` that drops a column rebuilds the table; `group_messages` loses three columns and its index, and MariaDB does not keep the index on the columns left because it is dropped in the
    // same statement. Each statement can run twice (`IF EXISTS`), so a step that stopped half way runs again.
    statements: steps(`
ALTER TABLE group_messages DROP INDEX IF EXISTS group_messages_channel, DROP COLUMN IF EXISTS owner, DROP COLUMN IF EXISTS group_id, DROP COLUMN IF EXISTS updated_at;
ALTER TABLE public_messages DROP COLUMN IF EXISTS updated_at;
ALTER TABLE conversation_messages DROP COLUMN IF EXISTS updated_at;
ALTER TABLE public_channels DROP COLUMN IF EXISTS created_by;
ALTER TABLE peer_messages DROP COLUMN IF EXISTS handed;
ALTER TABLE peer_requests DROP INDEX IF EXISTS peer_requests_owner;
ALTER TABLE conversations DROP COLUMN IF EXISTS created_by;
`),
  },
  {
    version: 31,
    // A person's counts in a thread, keyed by `(person_id, thread)` (#1296). Rows at zero or with no person go first. See SQLite migration 55. The key and the columns change in one statement, so a step
    // that stopped half way runs again: the delete can run twice, and the change finds the key, the index and the columns as it left them.
    statements: steps(`
DELETE FROM chat_read_state WHERE person_id IS NULL OR (unread = 0 AND mentions = 0);
ALTER TABLE chat_read_state MODIFY person_id INT NOT NULL, DROP PRIMARY KEY, ADD PRIMARY KEY (person_id, thread), DROP INDEX IF EXISTS chat_read_state_person, DROP COLUMN IF EXISTS person, DROP COLUMN IF EXISTS last_read, DROP COLUMN IF EXISTS updated_at;
`),
  },
  {
    version: 32,
    // A delivery is found by its message (#1296): `conversation_id` was the message's own conversation said again, and the key that led with it left the purge no way in but a scan. See SQLite migration 56,
    // which also lays its table out another way (DECISIONS 78); InnoDB already keeps a row once, in its key, so there is nothing to do for that here. The key and the column change in one statement, which can run
    // twice: a step that stopped half way finds the key and the column as it left them.
    statements: steps(`
ALTER TABLE conversation_deliveries DROP PRIMARY KEY, ADD PRIMARY KEY (message_id, member_kind, member_ref), DROP COLUMN IF EXISTS conversation_id;
`),
  },
  {
    version: 33,
    // What an Admin record is owed to, found by the person's id (#1296): `person_key` and `chat_admin_owed_person` go, and the key is `(person_id, thread, admin_key, started_at)`. A row with no person is not kept. The key, the index and
    // the column change in one statement, so a step that stopped half way runs again: the delete can run twice, and the change finds the key, the index and the column as it left them. Then the lists of the records made before this
    // table existed fill it, once (`fillOwed`), which needs the `seen` list the next step drops. See SQLite migration 57, which also lays its table out another way (DECISIONS 78).
    statements: steps(`
DELETE FROM chat_admin_owed WHERE person_id IS NULL;
ALTER TABLE chat_admin_owed MODIFY person_id INT NOT NULL, DROP PRIMARY KEY, ADD PRIMARY KEY (person_id, thread, admin_key, started_at), DROP INDEX IF EXISTS chat_admin_owed_person, DROP COLUMN IF EXISTS person_key;
`),
    after: fillOwed,
  },
  {
    version: 34,
    // An Admin record no longer keeps the list of who has seen it (#1296). See SQLite migration 58.
    statements: steps('ALTER TABLE chat_admin_reads DROP COLUMN IF EXISTS seen;'),
  },
  {
    version: 35,
    // Two reads that scanned a table read an index now (#1296): the next `seq` of five tables, and `peer_messages` by `owner_id`, in the order its readers sort in. See SQLite migration 60. Each statement can run twice (`IF NOT EXISTS`).
    statements: steps(`
CREATE INDEX IF NOT EXISTS peer_messages_counter ON peer_messages(seq);
CREATE INDEX IF NOT EXISTS group_messages_counter ON group_messages(seq);
CREATE INDEX IF NOT EXISTS public_messages_counter ON public_messages(seq);
CREATE INDEX IF NOT EXISTS conversation_messages_counter ON conversation_messages(seq);
CREATE INDEX IF NOT EXISTS peer_requests_counter ON peer_requests(seq);
CREATE INDEX IF NOT EXISTS peer_messages_owner ON peer_messages(owner_id, sent_at, seq);
`),
  },
  {
    version: 36,
    // An owner's defaults are found by the person's id alone, which is the key now (#1296). A row with no `owner_id` is dropped, and so are the rows of an `owner_id` that has more than one. See SQLite migration 61. The key, the index
    // and the column change in one statement, so a step that stopped half way runs again: the delete reads only `owner_id` and can run twice, and the change finds the key, the index and the column as it left them.
    statements: steps(`
DELETE FROM peer_owner_settings WHERE owner_id IS NULL OR owner_id IN (SELECT owner_id FROM (SELECT owner_id FROM peer_owner_settings GROUP BY owner_id HAVING COUNT(*) > 1) dup);
ALTER TABLE peer_owner_settings MODIFY owner_id INT NOT NULL, DROP PRIMARY KEY, ADD PRIMARY KEY (owner_id), DROP INDEX IF EXISTS peer_owner_settings_owner_id, DROP COLUMN IF EXISTS owner_lower;
`),
  },
  {
    version: 37,
    // An Admin's stop on a person's links or public channel keeps its words with its record (#1328). See SQLite migration 62.
    statements: steps(`ALTER TABLE chat_admin_reads ADD COLUMN IF NOT EXISTS detail TXT NOT NULL DEFAULT '';`),
  },
  {
    version: 38,
    // A person can be in several groups, and every membership added or removed is recorded (#1390). See SQLite migration 63. A step that stopped half way runs again: the tables are made only if
    // missing, `group_id` is put back empty where it had already gone so the copy can still read it, a membership that is there is left, and the column and its key go only if they are there.
    statements: steps(`
CREATE TABLE IF NOT EXISTS person_groups (
  person_id INT NOT NULL, group_id INT NOT NULL, added_at INT NOT NULL,
  PRIMARY KEY (person_id, group_id),
  CONSTRAINT fk_person_groups_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_person_groups_group FOREIGN KEY (group_id) REFERENCES "groups"(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS person_groups_group ON person_groups(group_id, person_id);
ALTER TABLE people ADD COLUMN IF NOT EXISTS group_id INT;
INSERT INTO person_groups (person_id, group_id, added_at) SELECT id, group_id, created_at FROM people WHERE group_id IS NOT NULL ON DUPLICATE KEY UPDATE person_id = person_groups.person_id;
ALTER TABLE people DROP FOREIGN KEY IF EXISTS fk_people_group, DROP INDEX IF EXISTS fk_people_group, DROP COLUMN IF EXISTS group_id;
CREATE TABLE IF NOT EXISTS group_changes (
  id AUTO_ID, t INT NOT NULL, person_id INT NOT NULL, group_id INT NOT NULL, group_name TXT NOT NULL,
  action K(16) NOT NULL, by_id INT, by_name TXT NOT NULL
) TABLE_OPTIONS;
`),
  },
  {
    version: 39,
    // The label of a development or nightly build is put together from its version, its commit and, for a nightly, its day (#1394, DECISIONS 84). A reporter row keeps the build and the day beside its version, and a session keeps the day beside its build, so a console can label what it lists. A row stored before holds none of them: it is null, and a later report sets it. See SQLite migration 64. A step that stopped half way runs again: each column is added only if it is missing.
    statements: steps(`
ALTER TABLE reporters ADD COLUMN IF NOT EXISTS reporter_build TXT;
ALTER TABLE reporters ADD COLUMN IF NOT EXISTS reporter_nightly TXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS reporter_nightly TXT;
`),
  },
  {
    version: 40,
    // A reporter row keeps how it last proved who it is, `certificate` or `token`, and a token reporter the server refused over HTTP is remembered by the person it belongs to (#684, DECISIONS 86). See SQLite migration 65. A step that stopped half way runs again: the column, the table and the index are made only if missing.
    statements: steps(`
ALTER TABLE reporters ADD COLUMN IF NOT EXISTS credential_kind TXT;
CREATE TABLE IF NOT EXISTS reporter_refusals (
  person_id INT NOT NULL, source_address K(255) NOT NULL, machine_name TXT, reason TXT NOT NULL,
  first_at INT NOT NULL, last_at INT NOT NULL, refusals INT NOT NULL,
  PRIMARY KEY (person_id, source_address),
  CONSTRAINT fk_reporter_refusals_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS reporter_refusals_last ON reporter_refusals(last_at);
`),
  },
  {
    version: 41,
    // Projects of the brain, their names, groups, maintainers, sessions, directory rules and the record of changes of access (#1396). See SQLite migration 66. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS projects (id AUTO_ID, name TXT NOT NULL, created_at INT NOT NULL) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS project_names (
  name_key K(100) PRIMARY KEY, name TXT NOT NULL, project_id INT NOT NULL, added_at INT NOT NULL,
  CONSTRAINT fk_project_names_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS project_names_project ON project_names(project_id, added_at);
CREATE TABLE IF NOT EXISTS project_groups (
  project_id INT NOT NULL, group_id INT NOT NULL, assigned_at INT NOT NULL,
  PRIMARY KEY (project_id, group_id),
  CONSTRAINT fk_project_groups_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_project_groups_group FOREIGN KEY (group_id) REFERENCES "groups"(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS project_groups_group ON project_groups(group_id, project_id);
CREATE TABLE IF NOT EXISTS project_maintainers (
  project_id INT NOT NULL, person_id INT NOT NULL, appointed_at INT NOT NULL, by_id INT, by_name TXT NOT NULL,
  PRIMARY KEY (project_id, person_id),
  CONSTRAINT fk_project_maintainers_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_project_maintainers_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS session_projects (
  session_id ${ID} PRIMARY KEY, project_id INT, owner_id INT, machine_id K(255) NOT NULL, root TXT NOT NULL, origin TXT, started_at INT NOT NULL,
  CONSTRAINT fk_session_projects_session FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT fk_session_projects_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS session_projects_owner ON session_projects(owner_id, machine_id);
CREATE TABLE IF NOT EXISTS directory_rules (
  person_id INT NOT NULL, machine_id K(255) NOT NULL, directory K(255) NOT NULL, project_name TXT NOT NULL, created_at INT NOT NULL,
  PRIMARY KEY (person_id, machine_id, directory),
  CONSTRAINT fk_directory_rules_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS project_changes (
  id AUTO_ID, t INT NOT NULL, kind K(32) NOT NULL, project_id INT NOT NULL, project_name TXT NOT NULL, group_id INT, group_name TXT,
  person_id INT, person_name TXT, by_id INT, by_name TXT NOT NULL
) TABLE_OPTIONS;
`),
  },
  {
    version: 42,
    // What a person decides about the brain for each of their reporters (#1395): the mode, and the permission for a reporter's agents to act as maintainer in one project. See SQLite migration 67. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_reporters (
  reporter_key ${REPORTER_KEY} PRIMARY KEY, person_id INT NOT NULL, mode K(16) NOT NULL, enabled INT NOT NULL, updated_at INT NOT NULL,
  CONSTRAINT fk_brain_reporters_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_reporters_person ON brain_reporters(person_id, reporter_key);
CREATE TABLE IF NOT EXISTS brain_agent_maintainers (
  reporter_key ${REPORTER_KEY} NOT NULL, project_id INT NOT NULL, person_id INT NOT NULL, granted_at INT NOT NULL,
  PRIMARY KEY (reporter_key, project_id),
  CONSTRAINT fk_brain_agent_maintainers_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_agent_maintainers_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_agent_maintainers_person ON brain_agent_maintainers(person_id, reporter_key, project_id);
`),
  },
  {
    version: 43,
    // The record of replaced credentials (#1434): one row for each Rotate token, Issue new token and Reissue config, and the people told of each. See SQLite migration 68. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS credential_replacements (
  seq AUTO_ID, id K(36) NOT NULL, person_id INT NOT NULL, kind K(32) NOT NULL, t INT NOT NULL, by_name K(255) NOT NULL, by_id INT,
  fingerprint_replaced K(128), first_used_at INT, first_used_detail K(255),
  CONSTRAINT uq_credential_replacements_id UNIQUE (id),
  CONSTRAINT fk_credential_replacements_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS credential_replacements_person ON credential_replacements(person_id, t, seq);
CREATE INDEX IF NOT EXISTS credential_replacements_fingerprint ON credential_replacements(fingerprint_replaced);
CREATE TABLE IF NOT EXISTS credential_replacement_told (
  replacement_id K(36) NOT NULL, person_id INT NOT NULL,
  PRIMARY KEY (replacement_id, person_id),
  CONSTRAINT fk_credential_told_replacement FOREIGN KEY (replacement_id) REFERENCES credential_replacements(id) ON DELETE CASCADE,
  CONSTRAINT fk_credential_told_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS credential_replacement_told_person ON credential_replacement_told(person_id, replacement_id);
`),
  },
  {
    version: 44,
    // Group names follow the channel naming format (#1504, DECISIONS 88 rule 2). See SQLite migration 69. A step that stopped half way runs again: the column and the table are made only if missing, flagging the group is the same write twice, and `convertGroupNames` finds every name converted.
    statements: steps(`
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS built_in INT NOT NULL DEFAULT 0;
UPDATE "groups" SET built_in = 1 WHERE name_lower = 'administrators';
CREATE TABLE IF NOT EXISTS group_renames (
  seq AUTO_ID, t INT NOT NULL, group_id INT NOT NULL, old_name K(255) NOT NULL, new_name K(255) NOT NULL
) TABLE_OPTIONS;
`),
    after: convertGroupNames,
  },
  {
    version: 45,
    // Group channels (#1486, DECISIONS 88). See SQLite migration 70. A step that stopped half way runs again: the column, the tables and the indexes are made only if missing, and the channels are inserted only where there is none (a row is never skipped with an INSERT IGNORE).
    statements: steps(`
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS archived_at INT;
CREATE TABLE IF NOT EXISTS gchannels (
  id INT NOT NULL PRIMARY KEY, name K(255) NOT NULL, created_at INT NOT NULL, archived_at INT, archived_by_id INT, archived_by_name K(255),
  unarchived_at INT, unarchived_by_id INT, unarchived_by_name K(255)
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS gchannel_messages (
  id K(255) NOT NULL PRIMARY KEY, channel_id INT NOT NULL, author_kind TXT NOT NULL, author_ref TXT NOT NULL, author_name TXT NOT NULL, text TXT NOT NULL, created_at INT NOT NULL,
  issue TXT, project TXT, milestone TXT, reply_to TXT, mentions_json TXT NOT NULL DEFAULT '[]', seq INT NOT NULL, author_id INT, edited_at INT, deleted_at INT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS gchannel_messages_channel ON gchannel_messages(channel_id, created_at, seq);
CREATE INDEX IF NOT EXISTS gchannel_messages_created ON gchannel_messages(created_at);
CREATE INDEX IF NOT EXISTS gchannel_messages_counter ON gchannel_messages(seq);
CREATE TABLE IF NOT EXISTS gchannel_agents (
  channel_id INT NOT NULL, session_id K(255) NOT NULL, owner_id INT NOT NULL, added_at INT NOT NULL, PRIMARY KEY (channel_id, session_id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS gchannel_agents_owner ON gchannel_agents(owner_id);
CREATE INDEX IF NOT EXISTS group_changes_group ON group_changes(group_id, t, id);
INSERT INTO gchannels (id, name, created_at)
  SELECT g.id, g.name, (SELECT o.added_at FROM person_groups o JOIN people op ON op.id = o.person_id WHERE o.group_id = g.id AND op.revoked_at IS NULL ORDER BY o.added_at, o.person_id LIMIT 1 OFFSET 1)
  FROM "groups" g WHERE (SELECT COUNT(*) FROM person_groups c JOIN people cp ON cp.id = c.person_id WHERE c.group_id = g.id AND cp.revoked_at IS NULL) >= 2 AND NOT EXISTS (SELECT 1 FROM gchannels x WHERE x.id = g.id) ORDER BY g.id;
`),
  },
  {
    version: 46,
    // The daily rows that name a group are bound to the group by id (#1505). See SQLite migration 71. `group_id` is `groups.id`, which is never reused (an AUTO_INCREMENT counter is kept across a restart on MariaDB 11.4), and 0 is no group. A step that stopped half way runs again: the columns are added only if missing, and `fillDailyGroupIds` writes only rows that have no id.
    statements: steps(`
ALTER TABLE usage_daily ADD COLUMN IF NOT EXISTS group_id INT NOT NULL DEFAULT 0;
ALTER TABLE person_sessions_daily ADD COLUMN IF NOT EXISTS group_id INT NOT NULL DEFAULT 0;
ALTER TABLE person_places_daily ADD COLUMN IF NOT EXISTS group_id INT NOT NULL DEFAULT 0;
`),
    after: fillDailyGroupIds,
  },
  {
    version: 47,
    // Who is told of a change to a group's channel, stored with the change (#1488). See SQLite migration 72. The table starts empty: a line already there is told to nobody. A step that stopped half way runs again: the table and the index are made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS group_change_told (
  change_id INT NOT NULL, group_id INT NOT NULL, person_id INT NOT NULL, kind K(16) NOT NULL, acked_at INT,
  PRIMARY KEY (change_id, person_id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS group_change_told_person ON group_change_told(person_id, change_id);
`),
  },
  {
    version: 48,
    // The built-in Administrators group's channel always exists (#1493). See SQLite migration 73. One a step before made (a group of two or more Admins) is kept as it is. A step that stopped half way runs again: the row is made only if missing.
    statements: steps(`
INSERT INTO gchannels (id, name, created_at) SELECT g.id, g.name, g.created_at FROM "groups" g WHERE g.built_in = 1 AND NOT EXISTS (SELECT 1 FROM gchannels x WHERE x.id = g.id);
`),
  },
  {
    version: 49,
    // The permanent delete of an archived group channel (#1496). See SQLite migration 74. A step that stopped half way runs again: the columns and the tables and indexes are made only if missing.
    statements: steps(`
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS deleted_at INT;
ALTER TABLE group_changes ADD COLUMN IF NOT EXISTS detail TXT;
CREATE TABLE IF NOT EXISTS channel_delete_requests (
  group_id INT NOT NULL PRIMARY KEY, requested_at INT NOT NULL, requested_by_id INT NOT NULL, requested_by_name TXT NOT NULL, expires_at INT NOT NULL, state K(16) NOT NULL,
  ended_at INT, ended_by_id INT, ended_by_name TXT, admins_at_start INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS channel_delete_requests_state ON channel_delete_requests(state, expires_at);
CREATE TABLE IF NOT EXISTS channel_delete_answers (
  group_id INT NOT NULL, person_id INT NOT NULL, person_name TXT NOT NULL, answer K(16) NOT NULL, answered_at INT, PRIMARY KEY (group_id, person_id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS channel_delete_answers_person ON channel_delete_answers(person_id, group_id);
`),
  },
  {
    version: 50,
    // The memory of the brain (#1397): the memories without their text, their versions with the tags, references and resources that hang on each, the edges, the requests, a person's stored queries and the change ids. See SQLite migration 75. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_memories (
  seq AUTO_ID, id K(36) NOT NULL, kind K(16) NOT NULL, owner_id INT, project_id INT, type K(16) NOT NULL, state K(16) NOT NULL, version_id K(36),
  written_by TXT NOT NULL, written_by_name TXT NOT NULL, approved_by TXT, approved_at INT, source_memory K(36), source_version K(36), created_at INT NOT NULL, updated_at INT NOT NULL,
  last_used INT, trashed_at INT, trashed_by TXT, trashed_by_name TXT, trashed_from K(16), deleted_at INT, deleted_by TXT, deleted_by_name TXT, delete_reason K(16),
  rev INT NOT NULL, last_change K(36) NOT NULL, versions_checked_at INT NOT NULL,
  CONSTRAINT uq_brain_memories_id UNIQUE (id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_memories_owner ON brain_memories(owner_id, state, updated_at, seq);
CREATE INDEX IF NOT EXISTS brain_memories_project ON brain_memories(project_id, state, updated_at, seq);
CREATE INDEX IF NOT EXISTS brain_memories_trashed ON brain_memories(state, trashed_at);
CREATE INDEX IF NOT EXISTS brain_memories_deleted ON brain_memories(state, deleted_at);
CREATE INDEX IF NOT EXISTS brain_memories_checked ON brain_memories(versions_checked_at, id);
CREATE TABLE IF NOT EXISTS brain_versions (
  seq AUTO_ID, id K(36) NOT NULL, memory_id K(36) NOT NULL, parent_id K(36), parent2_id K(36),
  author_kind K(16) NOT NULL, author_id K(255) NOT NULL, author_name TXT NOT NULL, asked_by TXT, approved_by TXT, t INT NOT NULL, hash K(64) NOT NULL,
  type K(16) NOT NULL, name TXT NOT NULL, description TXT NOT NULL, body TXT NOT NULL,
  CONSTRAINT uq_brain_versions_id UNIQUE (id),
  CONSTRAINT fk_brain_versions_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_versions_memory ON brain_versions(memory_id, t, seq);
CREATE TABLE IF NOT EXISTS brain_version_tags (
  version_id K(36) NOT NULL, tag K(40) NOT NULL, PRIMARY KEY (version_id, tag),
  CONSTRAINT fk_brain_version_tags_version FOREIGN KEY (version_id) REFERENCES brain_versions(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_version_refs (
  version_id K(36) NOT NULL, pos INT NOT NULL, kind K(16) NOT NULL, value TXT NOT NULL, PRIMARY KEY (version_id, pos),
  CONSTRAINT fk_brain_version_refs_version FOREIGN KEY (version_id) REFERENCES brain_versions(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_resources (
  version_id K(36) NOT NULL, id K(36) NOT NULL, pos INT NOT NULL, name TXT NOT NULL, description TXT NOT NULL, content TXT NOT NULL,
  PRIMARY KEY (version_id, id),
  CONSTRAINT fk_brain_resources_version FOREIGN KEY (version_id) REFERENCES brain_versions(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_edges (
  seq AUTO_ID, id K(36) NOT NULL, kind K(16) NOT NULL, from_id K(36) NOT NULL, to_id K(36) NOT NULL, created_at INT NOT NULL, created_by TXT NOT NULL,
  CONSTRAINT uq_brain_edges_id UNIQUE (id),
  CONSTRAINT uq_brain_edges_link UNIQUE (kind, from_id, to_id),
  CONSTRAINT fk_brain_edges_from FOREIGN KEY (from_id) REFERENCES brain_memories(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_edges_to FOREIGN KEY (to_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_edges_to ON brain_edges(to_id, seq);
CREATE TABLE IF NOT EXISTS brain_requests (
  seq AUTO_ID, id K(36) NOT NULL, action K(16) NOT NULL, memory_id K(36), project_id INT NOT NULL, requester_id INT NOT NULL, requester_name TXT NOT NULL,
  base_version K(36), content_json TXT, state K(16) NOT NULL, created_at INT NOT NULL, decided_at INT, decided_by TXT,
  CONSTRAINT uq_brain_requests_id UNIQUE (id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_requests_memory ON brain_requests(memory_id, created_at, seq);
CREATE INDEX IF NOT EXISTS brain_requests_requester ON brain_requests(requester_id, state);
CREATE INDEX IF NOT EXISTS brain_requests_decided ON brain_requests(decided_at, seq);
CREATE TABLE IF NOT EXISTS brain_queries (
  id K(36) PRIMARY KEY, owner_id INT NOT NULL, t INT NOT NULL, session_id TXT NOT NULL, project_id INT, text TXT NOT NULL, result_ids TXT NOT NULL, ms INT NOT NULL,
  CONSTRAINT fk_brain_queries_owner FOREIGN KEY (owner_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_queries_owner ON brain_queries(owner_id, t);
CREATE INDEX IF NOT EXISTS brain_queries_t ON brain_queries(t, id);
CREATE TABLE IF NOT EXISTS brain_changes (
  seq AUTO_ID, id K(36) NOT NULL, memory_id K(36) NOT NULL, t INT NOT NULL, kind K(16) NOT NULL, rev INT NOT NULL,
  CONSTRAINT uq_brain_changes_id UNIQUE (id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_changes_t ON brain_changes(t, seq);
CREATE INDEX IF NOT EXISTS brain_changes_memory ON brain_changes(memory_id, rev);
`),
  },
  {
    version: 51,
    // The memory log (#1427): one row for each touch of a memory, never any text. See SQLite migration 76. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_log (
  seq AUTO_ID, t INT NOT NULL, act K(16) NOT NULL, memory_id K(36), owner_id INT, project_id INT, person_id INT, agent_id TXT, agent_name TXT, session_id TXT, loaded TXT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_log_project ON brain_log(project_id, t, seq);
CREATE INDEX IF NOT EXISTS brain_log_owner ON brain_log(owner_id, t, seq);
CREATE INDEX IF NOT EXISTS brain_log_memory ON brain_log(memory_id, t, seq);
CREATE INDEX IF NOT EXISTS brain_log_act ON brain_log(act, t, seq);
`),
  },
  {
    version: 52,
    // Weight, votes and flags (#1400): the weight columns of a memory, the votes, the weight history and the marks of a counted use. See SQLite migration 77. A step that stopped half way runs again: each column, table and index is made only if missing.
    statements: steps(`
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS weight_use REAL NOT NULL DEFAULT 0;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS weight_vote REAL NOT NULL DEFAULT 0;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS weight_at INT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS brain_memories_weight ON brain_memories(weight_at, id);
CREATE TABLE IF NOT EXISTS brain_votes (
  memory_id K(36) NOT NULL, person_id INT NOT NULL, vote_id K(36) NOT NULL, agent_id TXT NOT NULL, reason K(16) NOT NULL, amount REAL NOT NULL, t INT NOT NULL,
  PRIMARY KEY (memory_id, person_id),
  CONSTRAINT fk_brain_votes_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_votes_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_votes_person ON brain_votes(person_id);
CREATE INDEX IF NOT EXISTS brain_votes_t ON brain_votes(t, memory_id, person_id);
CREATE TABLE IF NOT EXISTS brain_vote_events (
  seq AUTO_ID, vote_id K(36) NOT NULL, memory_id K(36) NOT NULL, event K(16) NOT NULL, reason K(16) NOT NULL, amount REAL NOT NULL, t INT NOT NULL,
  CONSTRAINT fk_brain_vote_events_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_vote_events_memory ON brain_vote_events(memory_id, seq);
CREATE TABLE IF NOT EXISTS brain_use_days (
  memory_id K(36) NOT NULL, day INT NOT NULL, kind K(16) NOT NULL, n INT NOT NULL, PRIMARY KEY (memory_id, day, kind),
  CONSTRAINT fk_brain_use_days_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_use_marks (
  seq AUTO_ID, memory_id K(36) NOT NULL, person_id INT NOT NULL, day INT NOT NULL, kind K(16) NOT NULL,
  CONSTRAINT uq_brain_use_marks UNIQUE (memory_id, person_id, day, kind),
  CONSTRAINT fk_brain_use_marks_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_use_marks_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_use_marks_day ON brain_use_marks(day, seq);
CREATE INDEX IF NOT EXISTS brain_use_marks_person ON brain_use_marks(person_id);
`),
  },
  {
    version: 53,
    // The checked mark of a memory (#1398): three nullable columns. See SQLite migration 78. A step that stopped half way runs again: each column is made only if missing.
    statements: steps(`
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS checked_at INT;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS checked_by TXT;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS checked_by_name TXT;
`),
  },
  {
    version: 54,
    // The join, read and leave alert (#1433): the open windows of access an Admin's act gave, the alerts raised and who is told of each. See SQLite migration 79. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS access_windows (
  person_id INT NOT NULL, project_id INT NOT NULL, via K(16) NOT NULL, group_id INT, group_name TXT, by_id INT, by_name TXT NOT NULL, gained_at INT NOT NULL,
  PRIMARY KEY (person_id, project_id),
  CONSTRAINT fk_access_windows_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_access_windows_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS access_windows_gained ON access_windows(gained_at, person_id, project_id);
CREATE TABLE IF NOT EXISTS access_alerts (
  seq AUTO_ID, t INT NOT NULL, person_id INT NOT NULL, person_name TXT NOT NULL, project_id INT NOT NULL, project_name TXT NOT NULL, via K(16) NOT NULL,
  group_id INT, group_name TXT, by_id INT, by_name TXT NOT NULL, gained_at INT NOT NULL, read_count INT NOT NULL, memory_count INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS access_alerts_project ON access_alerts(project_id, t, seq);
CREATE INDEX IF NOT EXISTS access_alerts_t ON access_alerts(t, seq);
CREATE TABLE IF NOT EXISTS access_alert_told (
  alert_seq INT NOT NULL, person_id INT NOT NULL, kind K(16) NOT NULL,
  PRIMARY KEY (alert_seq, person_id),
  CONSTRAINT fk_access_alert_told_alert FOREIGN KEY (alert_seq) REFERENCES access_alerts(seq) ON DELETE CASCADE,
  CONSTRAINT fk_access_alert_told_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS access_alert_told_person ON access_alert_told(person_id, alert_seq);
`),
  },
  {
    version: 55,
    // The notices of a change to who can read a project (#1433): the change to one project and who is told of it. See SQLite migration 80. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS access_notices (
  seq AUTO_ID, t INT NOT NULL, action K(32) NOT NULL, project_id INT NOT NULL, project_name TXT NOT NULL, group_id INT, group_name TXT, person_id INT, person_name TXT,
  by_id INT, by_name TXT NOT NULL, affected INT NOT NULL, kept INT NOT NULL, keeps_name TXT, change_id INT
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS access_notices_project ON access_notices(project_id, t, seq);
CREATE TABLE IF NOT EXISTS access_notice_told (
  notice_seq INT NOT NULL, person_id INT NOT NULL, kind K(16) NOT NULL, keeps_name TXT,
  PRIMARY KEY (notice_seq, person_id),
  CONSTRAINT fk_access_notice_told_notice FOREIGN KEY (notice_seq) REFERENCES access_notices(seq) ON DELETE CASCADE,
  CONSTRAINT fk_access_notice_told_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS access_notice_told_person ON access_notice_told(person_id, notice_seq);
`),
  },
  {
    version: 56,
    // The pin of a memory (#1402): one nullable column. See SQLite migration 81. A step that stopped half way runs again: the column is made only if missing.
    statements: steps(`
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS pinned_at INT;
`),
  },
  {
    version: 57,
    // What a reporter's agents may do with the brain, `read` or `readwrite` (#1401). See SQLite migration 82. A step that stopped half way runs again: the column is made only if missing.
    statements: steps(`
ALTER TABLE brain_reporters ADD COLUMN IF NOT EXISTS access K(16) NOT NULL DEFAULT 'read';
`),
  },
  {
    version: 58,
    // The reason an Admin typed for a delete or a purge (#1584): one nullable column. See SQLite migration 83. A step that stopped half way runs again: the column is made only if missing.
    statements: steps(`
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS trash_reason TXT;
`),
  },
  {
    version: 59,
    // Project memories, their requests and their flags (#1404): eleven nullable columns on a request, two indexes, the flags table and the notices table. See SQLite migration 84. A step that stopped half way runs again: each is made only if missing.
    statements: steps(`
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS source_memory K(36);
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS target_memory K(36);
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS link_kind K(16);
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS outcome_seen_at INT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS decision_reason TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS request_reason TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS memory_name TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS requested_by_agent TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS requested_by_agent_name TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS decided_by_agent TXT;
ALTER TABLE brain_requests ADD COLUMN IF NOT EXISTS decided_by_agent_name TXT;
CREATE INDEX IF NOT EXISTS brain_requests_source ON brain_requests(source_memory);
CREATE INDEX IF NOT EXISTS brain_requests_project ON brain_requests(project_id, state, created_at, seq);
CREATE TABLE IF NOT EXISTS brain_flags (
  memory_id K(36) NOT NULL, person_id INT NOT NULL, t INT NOT NULL,
  PRIMARY KEY (memory_id, person_id),
  CONSTRAINT fk_brain_flags_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_flags_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_flags_person ON brain_flags(person_id);
CREATE TABLE IF NOT EXISTS brain_maintainer_asks (
  id K(36) PRIMARY KEY, project_id INT NOT NULL, person_id INT NOT NULL, created_at INT NOT NULL, ended_at INT, how_ended K(16), made_when_no_maintainer INT NOT NULL,
  CONSTRAINT fk_brain_maintainer_asks_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_maintainer_asks_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_maintainer_asks_project ON brain_maintainer_asks(project_id, ended_at, created_at);
CREATE INDEX IF NOT EXISTS brain_maintainer_asks_person ON brain_maintainer_asks(person_id, project_id);
CREATE TABLE IF NOT EXISTS brain_project_notices (
  id K(36) PRIMARY KEY, kind K(40) NOT NULL, project_id INT NOT NULL, person_id INT NOT NULL, memory_id K(36), severity K(16) NOT NULL, head TXT NOT NULL, rest TXT NOT NULL, terminal TXT, link_json TXT, notice_key K(64),
  created_at INT NOT NULL, acknowledged_at INT,
  CONSTRAINT fk_brain_project_notices_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_project_notices_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_project_notices_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_project_notices_person ON brain_project_notices(person_id, created_at);
CREATE INDEX IF NOT EXISTS brain_project_notices_key ON brain_project_notices(notice_key, person_id);
CREATE INDEX IF NOT EXISTS brain_project_notices_created ON brain_project_notices(created_at);
CREATE INDEX IF NOT EXISTS brain_project_notices_memory ON brain_project_notices(memory_id);
CREATE INDEX IF NOT EXISTS brain_project_notices_project ON brain_project_notices(project_id);
`),
  },
  {
    version: 60,
    // The pins of Chat (#1036): `chat_pins`, `chat_pin_notices` and `chat_pin_notice_acks`, with their indexes. See SQLite migration 85. A step that stopped half way runs again: each is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS chat_pins (
  message_id K(255) PRIMARY KEY, thread K(255) NOT NULL, pinned_by_id INT, pinned_by_name TXT NOT NULL, pinned_at INT NOT NULL, seq INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_pins_thread ON chat_pins(thread, pinned_at, seq);
CREATE INDEX IF NOT EXISTS chat_pins_seq ON chat_pins(seq);
CREATE TABLE IF NOT EXISTS chat_pin_notices (
  id INT PRIMARY KEY, thread K(255) NOT NULL, message_id K(255) NOT NULL, by_id INT, by_name TXT NOT NULL, by_admin INT NOT NULL, person_id INT, created_at INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_pin_notices_thread ON chat_pin_notices(thread, created_at);
CREATE INDEX IF NOT EXISTS chat_pin_notices_person ON chat_pin_notices(person_id, created_at);
CREATE INDEX IF NOT EXISTS chat_pin_notices_created ON chat_pin_notices(created_at);
CREATE TABLE IF NOT EXISTS chat_pin_notice_acks (
  notice_id INT NOT NULL, person_id INT NOT NULL, acknowledged_at INT NOT NULL,
  PRIMARY KEY (notice_id, person_id)
) TABLE_OPTIONS;
`),
  },
  {
    version: 61,
    // Sync of the brain on the server (#1408): the sync direction on `brain_reporters`, and the mirrors, trash marks, sync uploads with their items and conflicts. See SQLite migration 86. A step that stopped half way runs again: each is made only if missing.
    statements: steps(`
ALTER TABLE brain_reporters ADD COLUMN IF NOT EXISTS sync_direction K(8) NOT NULL DEFAULT 'off';
CREATE TABLE IF NOT EXISTS brain_mirrors (
  reporter_key ${REPORTER_KEY} NOT NULL, harness K(32) NOT NULL, folder_id K(64) NOT NULL, memory_id K(36) NOT NULL, base_version K(36) NOT NULL, synced_at INT NOT NULL,
  PRIMARY KEY (reporter_key, harness, folder_id, memory_id),
  CONSTRAINT fk_brain_mirrors_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_mirrors_memory ON brain_mirrors(memory_id, synced_at);
CREATE INDEX IF NOT EXISTS brain_mirrors_synced ON brain_mirrors(synced_at);
CREATE TABLE IF NOT EXISTS brain_trash_marks (
  reporter_key ${REPORTER_KEY} NOT NULL, memory_id K(36) NOT NULL, t INT NOT NULL,
  PRIMARY KEY (reporter_key, memory_id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_trash_marks_t ON brain_trash_marks(t);
CREATE TABLE IF NOT EXISTS brain_sync_uploads (
  id K(36) PRIMARY KEY, person_id INT NOT NULL, reporter_key ${REPORTER_KEY} NOT NULL, harness K(32) NOT NULL, folder_id K(64) NOT NULL, kind K(16) NOT NULL, created_at INT NOT NULL,
  CONSTRAINT fk_brain_sync_uploads_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_sync_uploads_person ON brain_sync_uploads(person_id, created_at);
CREATE INDEX IF NOT EXISTS brain_sync_uploads_created ON brain_sync_uploads(created_at);
CREATE TABLE IF NOT EXISTS brain_sync_upload_items (
  upload_id K(36) NOT NULL, pos INT NOT NULL, name TXT NOT NULL, memory_id K(36), hash K(64) NOT NULL, scan TXT, approved INT NOT NULL, content_json TXT NOT NULL,
  PRIMARY KEY (upload_id, pos),
  CONSTRAINT fk_brain_sync_upload_items_upload FOREIGN KEY (upload_id) REFERENCES brain_sync_uploads(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_sync_upload_items_hash ON brain_sync_upload_items(hash);
CREATE INDEX IF NOT EXISTS brain_sync_upload_items_memory ON brain_sync_upload_items(memory_id);
CREATE TABLE IF NOT EXISTS brain_conflicts (
  id K(36) PRIMARY KEY, memory_id K(36) NOT NULL, reporter_key ${REPORTER_KEY} NOT NULL, harness K(32) NOT NULL, folder_id K(64) NOT NULL, base_version K(36) NOT NULL,
  side_version K(36) NOT NULL, server_version K(36) NOT NULL, created_at INT NOT NULL, resolved_at INT, resolution K(16), resolved_version K(36),
  CONSTRAINT fk_brain_conflicts_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_conflicts_memory ON brain_conflicts(memory_id, created_at);
CREATE INDEX IF NOT EXISTS brain_conflicts_mirror ON brain_conflicts(reporter_key, harness, folder_id, memory_id);
CREATE INDEX IF NOT EXISTS brain_conflicts_resolved ON brain_conflicts(resolved_at);
`),
  },
  {
    version: 62,
    // The record of which project memories a session was shown (#1406): one row for each session, project and memory, never any text, filled from the memory log by `fillShown`. See SQLite migration 87. A step that stopped half way runs again: each table and index is made only if missing and a row is written once.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_shown (
  session_id ${ID} NOT NULL, project_id INT NOT NULL, memory_id K(36) NOT NULL, t INT NOT NULL, PRIMARY KEY (session_id, project_id, memory_id)
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_shown_t ON brain_shown(t);
`),
    after: fillShown,
  },
  {
    version: 63,
    // A pin makes a memory (#1515): the memory or request of a pin and whether its conversation shares it, the kind of a notice, when a message was unpinned, the releases of pins whose chat went, and a memory's
    // source in Chat, the pin that holds it and the conversation that reads it. See SQLite migration 88. A step that stopped half way runs again: each column, table and index is made only if missing.
    statements: steps(`
ALTER TABLE chat_pins ADD COLUMN IF NOT EXISTS memory_id K(36);
ALTER TABLE chat_pins ADD COLUMN IF NOT EXISTS request_id K(36);
ALTER TABLE chat_pins ADD COLUMN IF NOT EXISTS shared INT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS chat_pins_request ON chat_pins(request_id);
CREATE INDEX IF NOT EXISTS chat_pins_person ON chat_pins(pinned_by_id, pinned_at, seq);
ALTER TABLE chat_pin_notices ADD COLUMN IF NOT EXISTS kind K(16) NOT NULL DEFAULT 'removed';
CREATE TABLE IF NOT EXISTS chat_unpins (
  message_id ${ID} PRIMARY KEY, unpinned_at INT NOT NULL
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS chat_unpins_at ON chat_unpins(unpinned_at);
CREATE TABLE IF NOT EXISTS chat_pin_releases (
  message_id ${ID} PRIMARY KEY, thread K(255) NOT NULL, memory_id K(36), request_id K(36), pinned_by_id INT, pinned_by_name TXT NOT NULL
) TABLE_OPTIONS;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS source_message K(255);
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS source_thread K(255);
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS source_at INT;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS source_removed_at INT;
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS pin_message K(255);
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS share_thread K(255);
CREATE INDEX IF NOT EXISTS brain_memories_share ON brain_memories(share_thread);
`),
  },
  {
    version: 64,
    // The console's side of the sync of memory files (#1411): the folders a reporter planned a sync for with the person's choices for each, the memory a sync merged by itself and its person has not looked at, and a
    // reporter asked to list its memory files once. See SQLite migration 89. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_sync_folders (
  reporter_key ${REPORTER_KEY} NOT NULL, harness K(32) NOT NULL, folder_id K(64) NOT NULL, person_id INT NOT NULL, label K(255) NOT NULL, files INT NOT NULL, present INT NOT NULL,
  seen_project_id INT, project_id INT, include_global INT NOT NULL, pinned_only INT NOT NULL, settings_at INT, adopt_from K(64), seen_at INT NOT NULL,
  PRIMARY KEY (reporter_key, harness, folder_id),
  CONSTRAINT fk_brain_sync_folders_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_sync_folders_person ON brain_sync_folders(person_id, label, folder_id);
CREATE TABLE IF NOT EXISTS brain_merge_notices (
  memory_id K(36) PRIMARY KEY, version_id K(36) NOT NULL, created_at INT NOT NULL,
  CONSTRAINT fk_brain_merge_notices_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_import_asks (
  reporter_key ${REPORTER_KEY} PRIMARY KEY, person_id INT NOT NULL, asked_at INT NOT NULL,
  CONSTRAINT fk_brain_import_asks_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
`),
  },
  {
    version: 65,
    // An Admin's search of a project's memories keeps the words searched for (#1587): `brain_log.query_text`, NULL for every entry that exists. See SQLite migration 90. A step that stopped half way runs again: the column is made only if missing.
    statements: steps(`
ALTER TABLE brain_log ADD COLUMN IF NOT EXISTS query_text TXT;
`),
  },
  {
    version: 66,
    // Threads (#1608): `thread_of`, the id of the root a reply belongs to, NULL for every row that exists, in the five message tables, with an index for the replies of one root. See SQLite migration 91. A step that stopped half way runs again: each column and index is made only if missing.
    statements: steps(`
ALTER TABLE public_messages ADD COLUMN IF NOT EXISTS thread_of ${ID};
CREATE INDEX IF NOT EXISTS public_messages_thread ON public_messages(thread_of, created_at, seq);
ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS thread_of ${ID};
CREATE INDEX IF NOT EXISTS group_messages_thread ON group_messages(thread_of, created_at, seq);
ALTER TABLE gchannel_messages ADD COLUMN IF NOT EXISTS thread_of ${ID};
CREATE INDEX IF NOT EXISTS gchannel_messages_thread ON gchannel_messages(thread_of, created_at, seq);
ALTER TABLE conversation_messages ADD COLUMN IF NOT EXISTS thread_of ${ID};
CREATE INDEX IF NOT EXISTS conversation_messages_thread ON conversation_messages(thread_of, created_at, seq);
ALTER TABLE peer_messages ADD COLUMN IF NOT EXISTS thread_of ${ID};
CREATE INDEX IF NOT EXISTS peer_messages_thread ON peer_messages(thread_of, sent_at, seq);
`),
  },
  {
    version: 67,
    // The reason an agent gives when it flags a memory is kept with the flag (#1586): `brain_flags.reason`, NULL for every flag that exists. See SQLite migration 92. A step that stopped half way runs again: the column is made only if missing.
    statements: steps(`
ALTER TABLE brain_flags ADD COLUMN IF NOT EXISTS reason TXT;
`),
  },
  {
    version: 68,
    // The reviewer a project member runs by hand (#1407, SPEC 13.6, 13.9 and 13.11): the Reviewer switch, the runs, what a run was shown and the review log of proposals. See SQLite migration 93. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_reviewers (
  person_id INT NOT NULL PRIMARY KEY, enabled INT NOT NULL, updated_at INT NOT NULL,
  CONSTRAINT fk_brain_reviewers_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS brain_review_runs (
  id K(36) PRIMARY KEY, starter_id INT NOT NULL, starter_name TXT NOT NULL, session_id ${ID} NOT NULL, project_id INT NOT NULL, started_at INT NOT NULL, ended_at INT, ended_how K(16), agent_id TXT, agent_name TXT,
  CONSTRAINT fk_brain_review_runs_person FOREIGN KEY (starter_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_review_runs_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_review_runs_session ON brain_review_runs(session_id, ended_at);
CREATE INDEX IF NOT EXISTS brain_review_runs_starter ON brain_review_runs(starter_id, project_id, ended_at);
CREATE INDEX IF NOT EXISTS brain_review_runs_ended ON brain_review_runs(ended_at);
CREATE TABLE IF NOT EXISTS brain_review_reads (
  run_id K(36) NOT NULL, memory_id K(36) NOT NULL, t INT NOT NULL, PRIMARY KEY (run_id, memory_id),
  CONSTRAINT fk_brain_review_reads_run FOREIGN KEY (run_id) REFERENCES brain_review_runs(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_review_reads_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_review_reads_memory ON brain_review_reads(memory_id, t);
CREATE TABLE IF NOT EXISTS brain_review_proposals (
  id K(36) PRIMARY KEY, run_id K(36) NOT NULL, starter_id INT NOT NULL, starter_name TXT NOT NULL, project_id INT NOT NULL, memory_id K(36) NOT NULL, memory_kind K(16) NOT NULL, memory_name TXT, base_version K(36) NOT NULL, change_kind K(16) NOT NULL, reason TXT, note TXT,
  content_json TXT, target_memory K(36), state K(16) NOT NULL, created_at INT NOT NULL, decided_at INT, decided_by INT, decision_reason TXT, request_id K(36), agent_id TXT, agent_name TXT,
  CONSTRAINT fk_brain_review_proposals_run FOREIGN KEY (run_id) REFERENCES brain_review_runs(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_review_proposals_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_review_proposals_run ON brain_review_proposals(run_id, created_at);
CREATE INDEX IF NOT EXISTS brain_review_proposals_starter ON brain_review_proposals(starter_id, state, created_at);
CREATE INDEX IF NOT EXISTS brain_review_proposals_project ON brain_review_proposals(project_id, state, created_at);
CREATE INDEX IF NOT EXISTS brain_review_proposals_memory ON brain_review_proposals(memory_id, created_at);
CREATE INDEX IF NOT EXISTS brain_review_proposals_target ON brain_review_proposals(target_memory);
CREATE INDEX IF NOT EXISTS brain_review_proposals_decided ON brain_review_proposals(state, decided_at);
`),
  },
  {
    version: 69,
    // A memory offered to one member (#1405, SPEC 13.3, 13.9 and 13.11): the offers and a person's blocks of a sender. See SQLite migration 94. A step that stopped half way runs again: each table and index is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_offers (
  id K(36) PRIMARY KEY, memory_id K(36) NOT NULL, version_id K(36) NOT NULL, project_id INT NOT NULL, sender_id INT NOT NULL, sender_name TXT NOT NULL, recipient_id INT NOT NULL, recipient_name TXT NOT NULL,
  content_json TXT, state K(16) NOT NULL, created_at INT NOT NULL, expires_at INT NOT NULL, answered_at INT,
  CONSTRAINT fk_brain_offers_memory FOREIGN KEY (memory_id) REFERENCES brain_memories(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_offers_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_offers_sender FOREIGN KEY (sender_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_offers_recipient FOREIGN KEY (recipient_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_offers_recipient ON brain_offers(recipient_id, state, created_at);
CREATE INDEX IF NOT EXISTS brain_offers_sender ON brain_offers(sender_id, state, created_at);
CREATE INDEX IF NOT EXISTS brain_offers_memory ON brain_offers(memory_id);
CREATE INDEX IF NOT EXISTS brain_offers_project ON brain_offers(project_id);
CREATE INDEX IF NOT EXISTS brain_offers_lapse ON brain_offers(state, expires_at);
CREATE TABLE IF NOT EXISTS brain_offer_blocks (
  person_id INT NOT NULL, blocked_id INT NOT NULL, blocked_name TXT NOT NULL, created_at INT NOT NULL, PRIMARY KEY (person_id, blocked_id),
  CONSTRAINT fk_brain_offer_blocks_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE,
  CONSTRAINT fk_brain_offer_blocks_blocked FOREIGN KEY (blocked_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_offer_blocks_blocked ON brain_offer_blocks(blocked_id);
`),
  },
  {
    version: 70,
    // When a person last opened the Overview of My memories (#1673): `seen_at` is the last open (slid on every open) and `since_at` is the end of the visit before this one, which the page shows as "since your last visit" (null for a first visit). One row for each person, which goes with the person. A new table: no row of any table is rewritten, so no upgrade case is needed. The same step is SQLite migration 95, PostgreSQL step 70 and MariaDB step 70. A step that stopped half way runs again: the table is made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_visits (
  person_id INT NOT NULL PRIMARY KEY, seen_at INT NOT NULL, since_at INT,
  CONSTRAINT fk_brain_visits_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
`),
  },
  {
    version: 71,
    // Where an upload item's text comes from, and what the approval of a first sync left out (#1678). See SQLite migration 96. A step that stopped half way runs again: each column is added only if missing.
    statements: steps(`
ALTER TABLE brain_sync_upload_items ADD COLUMN IF NOT EXISTS origin_json TXT;
ALTER TABLE brain_sync_folders ADD COLUMN IF NOT EXISTS first_sync_json TXT;
`),
  },
  {
    version: 72,
    // The memory log names the memory (#1680). See SQLite migration 97. A step that stopped half way runs again: each part is added only if missing, and the names are read again.
    statements: steps(`
ALTER TABLE brain_log ADD COLUMN IF NOT EXISTS memory_name TXT;
ALTER TABLE brain_log ADD COLUMN IF NOT EXISTS request_id K(36);
ALTER TABLE brain_log ADD COLUMN IF NOT EXISTS detail_json TXT;
CREATE INDEX IF NOT EXISTS brain_log_request ON brain_log(request_id, t, seq);
UPDATE brain_log SET memory_name = (SELECT v.name FROM brain_memories m JOIN brain_versions v ON v.id = m.version_id WHERE m.id = brain_log.memory_id) WHERE memory_id IS NOT NULL;
`),
  },
  {
    version: 73,
    // Who asked for a memory made from a request is kept on the memory (#1738). See SQLite migration 98. A step that stopped half way runs again: the column is added only if missing, and the people are read again.
    statements: steps(`
ALTER TABLE brain_memories ADD COLUMN IF NOT EXISTS requested_by TXT;
UPDATE brain_memories SET requested_by = COALESCE(
  (SELECT MIN(v.asked_by) FROM brain_versions v WHERE v.memory_id = brain_memories.id AND v.author_kind = 'request' AND brain_memories.written_by = CONCAT('request:', v.author_id)),
  (SELECT CONCAT('person:', r.requester_id) FROM brain_requests r WHERE brain_memories.written_by = CONCAT('request:', r.id))
) WHERE written_by LIKE 'request:%';
`),
  },
  {
    version: 74,
    // What each person's reporter last said of its brain (#1693). See SQLite migration 99. A step that stopped half way runs again: the table and the index are made only if missing.
    statements: steps(`
CREATE TABLE IF NOT EXISTS brain_reporter_status (
  reporter_key ${REPORTER_KEY} PRIMARY KEY, person_id INT NOT NULL, status TXT NOT NULL, reported_at INT NOT NULL,
  CONSTRAINT fk_brain_reporter_status_person FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
) TABLE_OPTIONS;
CREATE INDEX IF NOT EXISTS brain_reporter_status_person ON brain_reporter_status(person_id, reporter_key);
`),
  },
  {
    version: 75,
    // What an Admin's reading has included (DECISIONS 98). See SQLite migration 100. A step that stopped half way runs again: the column is added only if missing.
    statements: steps(`ALTER TABLE chat_admin_reads ADD COLUMN IF NOT EXISTS covered TXT NOT NULL DEFAULT '';`),
  },
];

export const ACTIVITY_STEPS: Step[] = [
  {
    version: 1,
    statements: steps(`
CREATE TABLE IF NOT EXISTS entries (
  id AUTO_ID,
  session_id ${ID} NOT NULL, "loop" K(255) NOT NULL, seq INT NOT NULL, at INT NOT NULL, t INT NOT NULL,
  kind TXT NOT NULL, text TXT NOT NULL, "by" TXT, note TXT, ref K(255), command TXT, command_cut INT
) TABLE_OPTIONS;
CREATE UNIQUE INDEX IF NOT EXISTS entries_loop_seq ON entries (session_id, "loop", seq);
CREATE INDEX IF NOT EXISTS entries_t ON entries (t);
CREATE INDEX IF NOT EXISTS entries_ref ON entries (session_id, ref);
CREATE INDEX IF NOT EXISTS entries_session_t ON entries (session_id, t, "loop");
CREATE TABLE IF NOT EXISTS stored_sessions (
  session_id ${ID} PRIMARY KEY, name TXT NOT NULL, project TXT, owner TXT,
  first_t INT NOT NULL, last_t INT NOT NULL,
  entries INT NOT NULL DEFAULT 0, bytes INT NOT NULL DEFAULT 0, oldest_t INT
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS loops (
  session_id ${ID} NOT NULL, "loop" K(255) NOT NULL, entries INT NOT NULL, first_at INT, last_t INT,
  PRIMARY KEY (session_id, "loop")
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS rec_sessions (
  session_id ${ID} PRIMARY KEY, name TXT NOT NULL, project TXT, owner TXT, state TXT NOT NULL, limit_kind TXT, loops TXT NOT NULL,
  started_by TXT, started_at INT, stopped_by TXT, stopped_at INT,
  entries INT NOT NULL DEFAULT 0, bytes INT NOT NULL DEFAULT 0, oldest_t INT, last_t INT
) TABLE_OPTIONS;
CREATE TABLE IF NOT EXISTS rec_entries (
  n AUTO_ID,
  session_id ${ID} NOT NULL, "loop" K(255) NOT NULL, seq INT NOT NULL, at INT NOT NULL, t INT NOT NULL,
  kind TXT NOT NULL, text TXT NOT NULL, name TXT, call_seq INT, failed INT, cut INT, lost INT, "by" TXT, b INT NOT NULL
) TABLE_OPTIONS;
CREATE UNIQUE INDEX IF NOT EXISTS rec_entries_loop_seq ON rec_entries (session_id, "loop", seq);
CREATE INDEX IF NOT EXISTS rec_entries_session_n ON rec_entries (session_id, n);
CREATE INDEX IF NOT EXISTS rec_entries_t ON rec_entries (t);
`),
  },
];

/** Called before each statement a migration runs, with the step and the statement's place in it. A test stops the runner here. */
export type BeforeStatement = (version: number, index: number) => void | Promise<void>;

/**
 * Sets the database to utf8mb4 under the byte collation, makes `table` (the record of applied steps) if it is missing, then runs each
 * step above the stored version, statement by statement, and records the step after its last statement. Returns the version it ends on.
 */
export async function migrate(db: MariaDbConn, table: string, list: readonly Step[], before?: BeforeStatement): Promise<number> {
  await db.exec(`ALTER DATABASE CHARACTER SET utf8mb4 COLLATE ${COLLATION}`);
  await db.exec(typed(`CREATE TABLE IF NOT EXISTS ${table} (version INT PRIMARY KEY, applied_at INT NOT NULL) TABLE_OPTIONS`));
  const have = new Set((await db.all<{ version: number }>(`SELECT version FROM ${table}`)).map((r) => r.version));
  let version = Math.max(0, ...have);
  for (const step of list) {
    if (have.has(step.version)) continue;
    for (const [i, statement] of step.statements.entries()) {
      await before?.(step.version, i);
      await db.exec(statement);
    }
    await step.after?.(db);
    await db.run(`INSERT INTO ${table} (version, applied_at) VALUES (?, ?)`, [step.version, Date.now()]);
    version = Math.max(version, step.version);
  }
  return version;
}
