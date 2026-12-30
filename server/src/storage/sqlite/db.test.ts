import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, FleetDb, MIGRATIONS } from './db.js';
import { PeopleStore } from './people.js';
import type { SessionRow } from '../rows.js';

function session(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 's1', name: 'demo', status: 'running', wait_reason: null, wait_note: null, end_reason: null, resume_id: null,
    started_at: 1000, last_seen_at: 2000, ended_at: null, dropped_at: null, cwd: '/tmp/demo', project_root: null,
    repo_name: null, git_json: null, model: 'opus', effort: 'high', context_tokens: null, context_window: null,
    context_percent: null, cost_usd: 1.5, tok_in: 0, tok_out: 0, tok_cr: 0, tok_cw: 0, rate_limits_json: null,
    blowouts: 0, plan_json: null, reporter_version: '0.1.0', engine_version: null, loop_json: null, files_json: null, attached: null, detached_at: null, owner: null, owner_id: null, machine_json: null, background_json: null, usage_json: null, cleared_from: null, harness: 'claude-code', cost_source: null, capabilities_json: null, model_label: null, model_provider: null,
    ...over,
  };
}

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('openDb', () => {
  it('creates the schema and records the migration', () => {
    const db = openDb(':memory:');
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(['admin_log', 'agent_texts', 'agents', 'blowouts', 'events', 'groups', 'people', 'person_machines', 'peer_messages', 'peer_owner_settings', 'peer_requests', 'peer_rights', 'reporter_ignores', 'reporter_sessions', 'reporters', 'samples', 'schema_migrations', 'sessions', 'settings']));
    expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }, { version: 19 }, { version: 20 }, { version: 21 }, { version: 22 }, { version: 23 }, { version: 24 }, { version: 25 }, { version: 26 }, { version: 27 }, { version: 28 }, { version: 29 }, { version: 30 }, { version: 31 }, { version: 32 }, { version: 33 }, { version: 34 }, { version: 35 }, { version: 36 }, { version: 37 }, { version: 38 }, { version: 39 }, { version: 40 }, { version: 41 }, { version: 42 }, { version: 43 }, { version: 44 }, { version: 45 }, { version: 46 }, { version: 47 }, { version: 48 }, { version: 49 }, { version: 50 }, { version: 51 }, { version: 52 }, { version: 53 }, { version: 54 }, { version: 55 }, { version: 56 }, { version: 57 }, { version: 58 }, { version: 59 }, { version: 60 }, { version: 61 }, { version: 62 }, { version: 63 }, { version: 64 }, { version: 65 }, { version: 66 }, { version: 67 }, { version: 68 }, { version: 69 }, { version: 70 }, { version: 71 }, { version: 72 }, { version: 73 }, { version: 74 }, { version: 75 }, { version: 76 }, { version: 77 }, { version: 78 }, { version: 79 }, { version: 80 }, { version: 81 }, { version: 82 }, { version: 83 }, { version: 84 }, { version: 85 }, { version: 86 }, { version: 87 }, { version: 88 }, { version: 89 }, { version: 90 }, { version: 91 }, { version: 92 }, { version: 93 }, { version: 94 }, { version: 95 }, { version: 96 }, { version: 97 }, { version: 98 }, { version: 99 }, { version: 100 }]);
    db.close();
  });

  it('merges reporter rows that share a session into the oldest one (issue #166)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const old = openDb(file);
    old.exec('DELETE FROM schema_migrations WHERE version BETWEEN 12 AND 13');
    old.exec(`INSERT INTO reporters (key, kind, machine_id, source_address, reporter_version, first_seen_at, last_seen_at) VALUES
      ('addr:10.0.0.1', 'mod', NULL, '10.0.0.1', '0.13.0', 100, 200),
      ('addr:10.0.0.2', 'mod', NULL, '10.0.0.2', '0.13.0', 300, 400),
      ('addr:10.0.0.3', 'mod', NULL, '10.0.0.3', '0.13.0', 500, 600),
      ('abc123abc123', 'mod', 'abc123abc123', '10.0.0.9', '0.13.0', 50, 700)`);
    old.exec(`INSERT INTO reporter_sessions (reporter_key, session_id) VALUES
      ('addr:10.0.0.1', 's1'), ('addr:10.0.0.2', 's1'), ('addr:10.0.0.2', 's2'), ('addr:10.0.0.3', 's3'), ('abc123abc123', 's1')`);
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT key, first_seen_at AS f, last_seen_at AS l, source_address AS a FROM reporters ORDER BY key').all()).toEqual([
      { key: 'abc123abc123', f: 50, l: 700, a: '10.0.0.9' },
      { key: 'addr:10.0.0.1', f: 100, l: 400, a: '10.0.0.2' },
      { key: 'addr:10.0.0.3', f: 500, l: 600, a: '10.0.0.3' },
    ]);
    expect(db.prepare("SELECT reporter_key AS k, session_id AS s FROM reporter_sessions WHERE reporter_key LIKE 'addr:%' ORDER BY k, s").all()).toEqual([
      { k: 'addr:10.0.0.1', s: 's1' }, { k: 'addr:10.0.0.1', s: 's2' }, { k: 'addr:10.0.0.3', s: 's3' },
    ]);
    db.close();
  });

  it('follows a chain of shared sessions to one row when merging reporters (issue #166)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const old = openDb(file);
    old.exec('DELETE FROM schema_migrations WHERE version BETWEEN 12 AND 13');
    old.exec(`INSERT INTO reporters (key, kind, machine_id, source_address, reporter_version, first_seen_at, last_seen_at) VALUES
      ('addr:a', 'mod', NULL, 'a', '0.13.0', 100, 200), ('addr:b', 'mod', NULL, 'b', '0.13.0', 300, 400), ('addr:c', 'mod', NULL, 'c', '0.13.0', 500, 600)`);
    old.exec(`INSERT INTO reporter_sessions (reporter_key, session_id) VALUES ('addr:a', 's1'), ('addr:b', 's1'), ('addr:b', 's2'), ('addr:c', 's2')`);
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT key, first_seen_at AS f, last_seen_at AS l FROM reporters').all()).toEqual([{ key: 'addr:a', f: 100, l: 600 }]);
    expect(db.prepare('SELECT session_id AS s FROM reporter_sessions ORDER BY s').all()).toEqual([{ s: 's1' }, { s: 's2' }]);
    db.close();
  });

  it('migrates a version 1 database forward and keeps its agent rows, with no tool counts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'podium.sqlite');
    const a = new FleetDb(openDb(file));
    a.upsertSession(session());
    a.close();
    const old = openDb(file);
    old.exec('INSERT INTO agents (session_id, id, kind, type, description, status, started_at, tool_calls) VALUES (\'s1\', \'a\', \'subagent\', \'x\', \'d\', \'done\', 1, 7)');
    old.exec('ALTER TABLE agents DROP COLUMN tool_stats_json');
    old.exec('ALTER TABLE agents DROP COLUMN tool_counts_json');
    old.exec('ALTER TABLE sessions DROP COLUMN loop_json');
    old.exec('ALTER TABLE sessions DROP COLUMN files_json');
    old.exec('ALTER TABLE sessions DROP COLUMN attached');
    old.exec('ALTER TABLE sessions DROP COLUMN detached_at');
    old.exec('ALTER TABLE sessions DROP COLUMN owner_id');
    old.exec('ALTER TABLE sessions DROP COLUMN owner');
    old.exec('ALTER TABLE sessions DROP COLUMN machine_json');
    old.exec('ALTER TABLE sessions DROP COLUMN background_json');
    old.exec('ALTER TABLE sessions DROP COLUMN usage_json');
    old.exec('ALTER TABLE agents DROP COLUMN usage_json');
    old.exec('ALTER TABLE samples DROP COLUMN usage_json');
    old.exec('DROP INDEX sessions_cleared_from');
    old.exec('ALTER TABLE sessions DROP COLUMN cleared_from');
    old.exec('ALTER TABLE sessions DROP COLUMN reporter_build');
    old.exec('ALTER TABLE sessions DROP COLUMN reporter_nightly');
    old.exec('ALTER TABLE sessions DROP COLUMN plan_kept_json');
    old.exec('ALTER TABLE sessions DROP COLUMN harness');
    old.exec('ALTER TABLE sessions DROP COLUMN cost_source');
    old.exec('ALTER TABLE sessions DROP COLUMN capabilities_json');
    old.exec('ALTER TABLE sessions DROP COLUMN model_label');
    old.exec('ALTER TABLE sessions DROP COLUMN model_provider');
    old.exec('ALTER TABLE sessions DROP COLUMN resume_window_days');
    old.exec('ALTER TABLE sessions DROP COLUMN signals_json');
    old.exec('ALTER TABLE agents DROP COLUMN model_label');
    old.exec('ALTER TABLE agents DROP COLUMN model_provider');
    // Migration 61 keys `peer_owner_settings` by `owner_id`, which SQLite will not drop; the older steps make the table again.
    old.exec('DROP TABLE peer_owner_settings');
    for (const t of ['peer_rights', 'peer_requests']) old.exec(`ALTER TABLE ${t} DROP COLUMN owner_id`);
    // Migration 91 adds `thread_of`, and an index that ends in `seq`, to the tables that hold a message (#1608); the older database has neither. The group channel table goes below.
    for (const t of ['peer_messages', 'public_messages', 'group_messages', 'conversation_messages']) {
      old.exec(`DROP INDEX ${t}_thread`);
      old.exec(`ALTER TABLE ${t} DROP COLUMN thread_of`);
    }
    // Migration 60 indexes `peer_messages.owner_id` and the `seq` of two tables, which the older steps only create, and SQLite will not drop a column an index is on.
    old.exec('DROP INDEX peer_messages_owner');
    old.exec('ALTER TABLE peer_messages DROP COLUMN owner_id');
    old.exec('ALTER TABLE peer_rights DROP COLUMN paused_by_admin');
    old.exec('ALTER TABLE peer_rights DROP COLUMN paused_by');
    old.exec('DROP INDEX peer_messages_hidden');
    old.exec('ALTER TABLE peer_messages DROP COLUMN author');
    old.exec('ALTER TABLE peer_messages DROP COLUMN hidden_at');
    old.exec('ALTER TABLE peer_messages DROP COLUMN edited_at');
    old.exec('ALTER TABLE peer_messages DROP COLUMN deleted_at');
    old.exec('ALTER TABLE peer_messages DROP COLUMN author_id');
    old.exec('ALTER TABLE peer_messages DROP COLUMN from_agent');
    old.exec('ALTER TABLE peer_messages DROP COLUMN to_agent');
    old.exec('DROP TABLE agent_ids');
    for (const t of ['conversation_deliveries', 'conversation_messages', 'conversation_members', 'conversations', 'group_messages', 'public_messages', 'chat_read_state', 'chat_admin_reads', 'chat_admin_owed', 'public_channels']) old.exec(`DROP TABLE ${t}`);
    for (const t of ['peer_messages', 'person_certificates', 'peer_requests']) {
      old.exec(`DROP INDEX ${t}_seq`);
      old.exec(`DROP INDEX IF EXISTS ${t}_counter`);
      old.exec('DROP INDEX IF EXISTS peer_messages_owner'); // it ends in `seq` too
      old.exec(`ALTER TABLE ${t} DROP COLUMN seq`);
    }
    // Migration 66 makes the project tables, which the older steps do not, so the old database has none (#1396).
    // Migration 68 makes the record of replaced credentials (#1434), and 67 the brain's per-reporter tables (#1395); both reference the projects and the people dropped below.
    for (const t of ['credential_replacement_told', 'credential_replacements']) old.exec(`DROP TABLE ${t}`);
    for (const t of ['brain_agent_maintainers', 'brain_reporter_status', 'brain_reporters']) old.exec(`DROP TABLE ${t}`);
    // Migration 85 makes the pins of Chat and the notices of a pin removed (#1036); the older database has none of it.
    for (const t of ['chat_pin_notice_acks', 'chat_pin_notices', 'chat_pins']) old.exec(`DROP TABLE ${t}`);
    // Migration 88 makes the record of an unpin and the releases of a pin whose chat went (#1515), and adds the memory columns to the pins and the memories, all dropped with their tables here.
    for (const t of ['chat_pin_releases', 'chat_unpins']) old.exec(`DROP TABLE ${t}`);
    // Migrations 79 and 80 make the join, read and leave alert and the notices of a change to who can read a project (#1433); the older database has none of it.
    for (const t of ['access_notice_told', 'access_notices', 'access_alert_told', 'access_alerts', 'access_windows']) old.exec(`DROP TABLE ${t}`);
    // Migration 95 makes the table of the last visit to the Overview (#1673), which references the people dropped below; the older database has none of it.
    old.exec('DROP TABLE brain_visits');
    // Migration 94 makes the offers' tables (#1405), which reference the people, projects and memories dropped below; the older database has none of it.
    for (const t of ['brain_offer_blocks', 'brain_offers']) old.exec(`DROP TABLE ${t}`);
    // Migration 93 makes the reviewer's tables (#1407), which reference the people, projects and memories dropped below; the older database has none of it.
    for (const t of ['brain_review_proposals', 'brain_review_reads', 'brain_review_runs', 'brain_reviewers']) old.exec(`DROP TABLE ${t}`);
    for (const t of ['brain_project_notices', 'brain_maintainer_asks', 'project_changes', 'directory_rules', 'session_projects', 'project_maintainers', 'project_groups', 'project_names', 'projects']) old.exec(`DROP TABLE ${t}`);
    // Migration 77 makes the weight, votes and daily counts of the brain (#1400), and 84 the flags (#1404); the older database has none of it.
    for (const t of ['brain_flags', 'brain_use_marks', 'brain_use_days', 'brain_vote_events', 'brain_votes']) old.exec(`DROP TABLE ${t}`);
    // Migration 89 makes the folders of the sync of memory files, the notices of an automatic merge and the asks to list memory files (#1411); the older database has none of it.
    for (const t of ['brain_import_asks', 'brain_merge_notices', 'brain_sync_folders']) old.exec(`DROP TABLE ${t}`);
    // Migration 86 makes the mirrors, trash marks, sync uploads and conflicts of sync of the brain (#1408), which reference the memories dropped below; the older database has none of it.
    for (const t of ['brain_conflicts', 'brain_sync_upload_items', 'brain_sync_uploads', 'brain_trash_marks', 'brain_mirrors']) old.exec(`DROP TABLE ${t}`);
    // Migration 76 makes the memory log (#1427), and 87 the record of what a session was shown (#1406), and 75 the memory of the brain (#1397); the older database has none of it.
    old.exec('DROP TABLE brain_log');
    old.exec('DROP TABLE brain_shown');
    for (const t of ['brain_changes', 'brain_queries', 'brain_requests', 'brain_edges', 'brain_resources', 'brain_version_refs', 'brain_version_tags', 'brain_versions', 'brain_memories']) old.exec(`DROP TABLE ${t}`);
    // Migration 74 makes the tables of the permanent delete of an archived group channel (#1496).
    for (const t of ['channel_delete_answers', 'channel_delete_requests']) old.exec(`DROP TABLE ${t}`);
    // Migration 70 makes the group channel tables (#1486) and adds `groups.archived_at`, which the older database is given again when `groups` is dropped and made below.
    for (const t of ['gchannel_agents', 'gchannel_messages', 'gchannels']) old.exec(`DROP TABLE ${t}`);
    for (const t of ['group_renames', 'group_change_told', 'group_changes', 'person_groups', 'reporter_refusals', 'reporter_sessions', 'reporters', 'person_machines', 'people', 'groups', 'admin_log', 'settings', 'agent_texts']) old.exec(`DROP TABLE ${t}`);
    // Migration 54 drops `peer_messages.handed` and `peer_requests_owner`, which the older steps only create, so the old database has them back (#1296).
    old.exec('ALTER TABLE peer_messages ADD COLUMN handed INTEGER NOT NULL DEFAULT 0');
    old.exec('CREATE INDEX IF NOT EXISTS peer_requests_owner ON peer_requests(owner)');
    old.exec('DELETE FROM schema_migrations WHERE version >= 2');
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }, { version: 19 }, { version: 20 }, { version: 21 }, { version: 22 }, { version: 23 }, { version: 24 }, { version: 25 }, { version: 26 }, { version: 27 }, { version: 28 }, { version: 29 }, { version: 30 }, { version: 31 }, { version: 32 }, { version: 33 }, { version: 34 }, { version: 35 }, { version: 36 }, { version: 37 }, { version: 38 }, { version: 39 }, { version: 40 }, { version: 41 }, { version: 42 }, { version: 43 }, { version: 44 }, { version: 45 }, { version: 46 }, { version: 47 }, { version: 48 }, { version: 49 }, { version: 50 }, { version: 51 }, { version: 52 }, { version: 53 }, { version: 54 }, { version: 55 }, { version: 56 }, { version: 57 }, { version: 58 }, { version: 59 }, { version: 60 }, { version: 61 }, { version: 62 }, { version: 63 }, { version: 64 }, { version: 65 }, { version: 66 }, { version: 67 }, { version: 68 }, { version: 69 }, { version: 70 }, { version: 71 }, { version: 72 }, { version: 73 }, { version: 74 }, { version: 75 }, { version: 76 }, { version: 77 }, { version: 78 }, { version: 79 }, { version: 80 }, { version: 81 }, { version: 82 }, { version: 83 }, { version: 84 }, { version: 85 }, { version: 86 }, { version: 87 }, { version: 88 }, { version: 89 }, { version: 90 }, { version: 91 }, { version: 92 }, { version: 93 }, { version: 94 }, { version: 95 }, { version: 96 }, { version: 97 }, { version: 98 }, { version: 99 }, { version: 100 }]);
    expect(db.prepare("SELECT tool_calls, tool_counts_json FROM agents WHERE id = 'a'").get()).toEqual({ tool_calls: 7, tool_counts_json: null });
    expect(db.prepare("SELECT name, loop_json, files_json, attached, detached_at, owner, machine_json, cleared_from FROM sessions WHERE id = 's1'").get()).toEqual({ name: 'demo', loop_json: null, files_json: null, attached: null, detached_at: null, owner: null, machine_json: null, cleared_from: null });
    db.close();
  });

  it('upgrades the Admin read records of a database from before migration 34: every record is a reading (#1034)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const old = openDb(file, 33);
    expect((old.prepare('PRAGMA table_info(chat_admin_reads)').all() as { name: string }[]).some((c) => c.name === 'kind')).toBe(false);
    old.exec("INSERT INTO chat_admin_reads (thread, admin_key, admin, started_at, last_seen_at) VALUES ('group:ed', 'root', 'Root', 1000, 2000)");
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT thread, admin, started_at, last_seen_at, kind FROM chat_admin_reads').all()).toEqual([{ thread: 'group:ed', admin: 'Root', started_at: 1000, last_seen_at: 2000, kind: 'read' }]);
    db.close();
  });

  it('adds the samples(t) index to a database made before migration 43 and keeps its samples (#755)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const names = (d: ReturnType<typeof openDb>): string[] => (d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'samples'").all() as { name: string }[]).map((r) => r.name);
    const old = openDb(file, 42);
    expect(names(old)).not.toContain('samples_t');
    old.exec("INSERT INTO samples (session_id, t, tokens_total, tokens_delta, peak_context, running_agents, cost_usd) VALUES ('s1', 1000, 10, 1, 0.5, 0, 0.25)");
    old.close();
    const db = openDb(file);
    expect(names(db)).toContain('samples_t');
    expect(db.prepare('SELECT session_id, t FROM samples').all()).toEqual([{ session_id: 's1', t: 1000 }]);
    db.close();
  });

  it('drops the unread people.token_last4 column and keeps the people it had (issue #277)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    // A database made by 1.0.2: people has token_last4 (NOT NULL) and the migration 17 has not run.
    const old = openDb(file);
    if (!(old.prepare('PRAGMA table_info(people)').all() as { name: string }[]).some((c) => c.name === 'token_last4')) {
      old.exec("ALTER TABLE people ADD COLUMN token_last4 TEXT NOT NULL DEFAULT ''");
    }
    old.exec(`INSERT INTO people (name, name_lower, key_id, token_hash, token_last4, created_at)
      VALUES ('Ada', 'ada', 'aabbccddeeff', '${'0'.repeat(64)}', 'wxyz', 1000)`);
    old.exec('DELETE FROM schema_migrations WHERE version = 17');
    old.close();

    const db = openDb(file);
    const cols = (db.prepare('PRAGMA table_info(people)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).not.toContain('token_last4');
    expect(cols).toEqual(expect.arrayContaining(['name', 'key_id', 'token_hash']));
    expect(db.prepare('SELECT name, key_id, token_hash FROM people').all()).toEqual([
      { name: 'Ada', key_id: 'aabbccddeeff', token_hash: '0'.repeat(64) },
    ]);
    // A person can still be made and given a new token, with nothing writing the dropped column.
    const people = new PeopleStore(db);
    const made = people.createPerson('Grace');
    expect(made.token).toMatch(/^pdm_[0-9a-f]{12}_[0-9a-f]{48}$/);
    const rotated = people.rotate(made.person.id);
    expect(rotated?.token).not.toBe(made.token);
    expect(people.findByKeyId('aabbccddeeff')?.name).toBe('Ada');
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({ n: 100 });
    db.close();
  });

  it('prunes person_machines on upgrade to the 30 days and 10 most recent (#379)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const old = openDb(file);
    old.exec(`INSERT INTO people (name, name_lower, key_id, token_hash, created_at)
      VALUES ('Ada', 'ada', 'aabbccddeeff', '${'0'.repeat(64)}', 1000)`);
    const now = Date.now();
    for (let i = 0; i < 40; i++) old.exec(`INSERT INTO person_machines (person_id, machine, last_seen_at) VALUES (1, '10.88.0.${i}', ${now - i * 1000})`);
    old.exec(`INSERT INTO person_machines (person_id, machine, last_seen_at) VALUES (1, 'ancient', ${now - 60 * 86_400_000})`);
    old.exec('DELETE FROM schema_migrations WHERE version = 18');
    old.close();

    const db = openDb(file);
    const kept = (db.prepare('SELECT machine FROM person_machines ORDER BY last_seen_at DESC').all() as { machine: string }[]).map((r) => r.machine);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toBe('10.88.0.0');
    expect(kept).not.toContain('ancient');
    db.close();
  });

  it('gives existing peer messages and certificates their old insertion order as seq when it migrates to 25 (#822)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    // A database made by 1.4.0: migration 25 has not run, so neither table has a seq column.
    const old = openDb(file);
    for (const t of ['peer_messages', 'person_certificates']) {
      old.exec(`DROP INDEX ${t}_seq`);
      old.exec(`DROP INDEX IF EXISTS ${t}_counter`);
      old.exec(`DROP INDEX IF EXISTS ${t}_thread`); // migration 91 ends in `seq` too
      old.exec('DROP INDEX IF EXISTS peer_messages_owner'); // it ends in `seq` too
      old.exec(`ALTER TABLE ${t} DROP COLUMN seq`);
    }
    old.exec('DELETE FROM schema_migrations WHERE version = 25');
    old.exec(`INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES ('Ada', 'ada', 'aabbccddeeff', '${'0'.repeat(64)}', 1000)`);
    // Three messages sent in the same millisecond, stored in the order c, a, b: ids that sort differently from the order they came in.
    for (const id of ['c', 'a', 'b']) {
      old.exec(`INSERT INTO peer_messages (id, owner, link, from_key, to_key, from_session, to_session, from_name, from_machine, to_name, to_machine, text, sent_at, state, state_at)
        VALUES ('${id}', 'ed', 'l', 'k1', 'k2', 's1', 's2', 'n1', 'm1', 'n2', 'm2', 't-${id}', 5000, 'ready', 5000)`);
    }
    for (const fp of ['fz', 'fa']) {
      old.exec(`INSERT INTO person_certificates (fingerprint_sha256, serial, issuer_fingerprint, person_id, cert_pem, not_before, not_after, issued_at)
        VALUES ('${fp}', '01', 'ca', 1, 'PEM', 1, 99999, 7000)`);
    }
    old.close();

    const db = openDb(file);
    expect(db.prepare('SELECT id FROM peer_messages ORDER BY sent_at, seq').all()).toEqual([{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
    expect(db.prepare('SELECT seq FROM peer_messages ORDER BY seq').all()).toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }]);
    expect(db.prepare('SELECT fingerprint_sha256 AS f FROM person_certificates ORDER BY issued_at DESC, seq DESC').all()).toEqual([{ f: 'fa' }, { f: 'fz' }]);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 25').all()).toEqual([{ version: 25 }]);
    db.close();
  });

  it('numbers existing peer requests by time and then id as seq when it migrates to 26 (#890, #916)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    // A database made before migration 26: peer_requests has no seq column.
    const old = openDb(file);
    old.exec('DROP INDEX peer_requests_seq');
    old.exec('DROP INDEX peer_requests_counter');
    old.exec('ALTER TABLE peer_requests DROP COLUMN seq');
    old.exec('DELETE FROM schema_migrations WHERE version = 26');
    // Three requests made in the same millisecond, stored in the order c, a, b: ids that sort differently from the order they came in. The number follows the id, as PostgreSQL's does.
    for (const id of ['prq_c', 'prq_a', 'prq_b']) {
      old.exec(`INSERT INTO peer_requests (id, owner, kind, from_key, to_key, level, reason, by, from_session, message_id, created_at)
        VALUES ('${id}', 'ed', 'access', 'k1', 'k2', 'see', 'why-${id}', 'n1', 's1', NULL, 5000)`);
    }
    old.close();

    const db = openDb(file);
    expect(db.prepare('SELECT id FROM peer_requests ORDER BY created_at, seq').all()).toEqual([{ id: 'prq_a' }, { id: 'prq_b' }, { id: 'prq_c' }]);
    expect(db.prepare('SELECT seq FROM peer_requests ORDER BY seq').all()).toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }]);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 26').all()).toEqual([{ version: 26 }]);
    db.close();
  });

  it('is idempotent on an existing file and turns WAL on', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'nested', 'podium.sqlite');
    const a = new FleetDb(openDb(file));
    a.upsertSession(session());
    a.close();
    const db = openDb(file);
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({ n: 100 });
    expect(db.prepare('SELECT name FROM sessions').all()).toEqual([{ name: 'demo' }]);
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it('stores hostile strings as data, never as SQL', () => {
    const f = new FleetDb(openDb(':memory:'));
    const evil = "'); DROP TABLE sessions;--";
    f.upsertSession(session({ name: evil, id: evil }));
    f.insertEvent({ id: evil, session_id: evil, agent_id: null, t: 1, kind: 'note', text: evil, data_json: null });
    expect(f.getSession(evil)?.name).toBe(evil);
    expect(f.listEvents({ sessionId: evil, limit: 10 })[0]?.text).toBe(evil);
    const tables = (f.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toContain('sessions');
    f.close();
  });

  // #805: the card's Comp pill reads this count.
  it('counts a session\'s automatic compaction events, and nothing else', () => {
    const f = new FleetDb(openDb(':memory:'));
    f.upsertSession(session());
    f.upsertSession(session({ id: 's2' }));
    const ev = (id: string, sid: string, kind: string, data: unknown) => ({ id, session_id: sid, agent_id: null, t: 1, kind, text: 'x', data_json: data === null ? null : JSON.stringify(data) });
    f.insertEvent(ev('e1', 's1', 'compact', { trigger: 'auto', percent: 22 }));
    f.insertEvent(ev('e2', 's1', 'compact', { trigger: 'auto', percent: 25 }));
    f.insertEvent(ev('e3', 's1', 'compact', { tokensBefore: 1 }));
    f.insertEvent(ev('e4', 's1', 'compact', null));
    f.insertEvent(ev('e5', 's1', 'blow', { trigger: 'auto', kind: 'auto-compact' }));
    f.insertEvent(ev('e6', 's2', 'compact', { trigger: 'auto' }));
    expect(f.countAutoCompactions('s1')).toBe(2);
    expect(f.countAutoCompactions('s2')).toBe(1);
    expect(f.countAutoCompactions('nobody')).toBe(0);
    f.close();
  });

  // #808: the count is made in code, so an event the old SQL could not read must be skipped, not thrown on.
  it('counts automatic compactions across agents and loops, and skips a compact event that is not an auto one', () => {
    const f = new FleetDb(openDb(':memory:'));
    f.upsertSession(session());
    f.upsertSession(session({ id: 's2' }));
    const ev = (id: string, sid: string, agent: string | null, kind: string, data: string | null) => ({ id, session_id: sid, agent_id: agent, t: 1, kind, text: 'x', data_json: data });
    f.insertEvent(ev('a1', 's1', null, 'compact', '{"trigger":"auto"}'));
    f.insertEvent(ev('a2', 's1', 'ag1', 'compact', '{"trigger":"auto","percent":30}'));
    f.insertEvent(ev('a3', 's1', 'ag2', 'compact', '{"percent":30,"trigger":"auto"}'));
    f.insertEvent(ev('m1', 's1', null, 'compact', '{"trigger":"manual"}'));
    f.insertEvent(ev('m2', 's1', 'ag1', 'compact', '{"trigger":1}'));
    f.insertEvent(ev('m3', 's1', 'ag1', 'compact', '{"trigger":"AUTO"}'));
    f.insertEvent(ev('m4', 's1', null, 'compact', '{"trigger":null}'));
    f.insertEvent(ev('m5', 's1', null, 'compact', '{"tokensBefore":1}'));
    f.insertEvent(ev('m6', 's1', null, 'compact', null));
    f.insertEvent(ev('m7', 's1', null, 'compact', '["auto"]'));
    f.insertEvent(ev('m8', 's1', null, 'compact', '"auto"'));
    f.insertEvent(ev('m9', 's1', null, 'compact', 'null'));
    f.insertEvent(ev('o1', 's1', null, 'blow', '{"trigger":"auto"}'));
    f.insertEvent(ev('o2', 's2', null, 'compact', '{"trigger":"auto"}'));
    expect(f.countAutoCompactions('s1')).toBe(3);
    expect(f.countAutoCompactions('s2')).toBe(1);
    f.close();
  });

  it('does not throw on a compact event whose data is not valid JSON, and does not count it', () => {
    const f = new FleetDb(openDb(':memory:'));
    f.upsertSession(session());
    const ev = (id: string, data: string) => ({ id, session_id: 's1', agent_id: null, t: 1, kind: 'compact', text: 'x', data_json: data });
    f.insertEvent(ev('good', '{"trigger":"auto"}'));
    f.insertEvent(ev('bad1', '{"trigger":"auto"'));
    f.insertEvent(ev('bad2', 'not json'));
    f.insertEvent(ev('bad3', ''));
    expect(() => f.countAutoCompactions('s1')).not.toThrow();
    expect(f.countAutoCompactions('s1')).toBe(1);
    f.close();
  });

  it('upserts sessions, ignores duplicate events and deletes a session with its rows', () => {
    const f = new FleetDb(openDb(':memory:'));
    f.upsertSession(session());
    f.upsertSession(session({ name: 'renamed' }));
    expect(f.getSession('s1')?.name).toBe('renamed');
    const ev = { id: 'e1', session_id: 's1', agent_id: null, t: 5, kind: 'note', text: 'x', data_json: null };
    expect(f.insertEvent(ev)).toBe(true);
    expect(f.insertEvent(ev)).toBe(false);
    f.insertBlowout({ session_id: 's1', agent_id: 'a', t: 5, kind: 'auto-compact', tokens_before: 1, tokens_after: 0 });
    f.insertBlowout({ session_id: 's1', agent_id: 'a', t: 5, kind: 'auto-compact', tokens_before: 1, tokens_after: 0 });
    expect(f.countBlowouts('s1')).toBe(1);
    expect(f.deleteSession('s1')).toBe(true);
    expect(f.getSession('s1')).toBeUndefined();
    expect(f.countEvents()).toBe(0);
    expect(f.deleteSession('s1')).toBe(false);
    f.close();
  });

  describe('spend since a moment (#139)', () => {
    const MIDNIGHT = 1_000_000; // ms
    const sample = (f: FleetDb, id: string, tSec: number, cost: number) =>
      f.upsertSample({ session_id: id, t: tSec, tokens_total: 0, tokens_delta: 0, peak_context: 0, running_agents: 0, cost_usd: cost });

    it('counts only what a session started before the moment spent after it', () => {
      const f = new FleetDb(openDb(':memory:'));
      // Started yesterday, $10 at midnight, $14 now: $4 happened today.
      f.upsertSession(session({ id: 'long', started_at: MIDNIGHT - 3_600_000, cost_usd: 14 }));
      sample(f, 'long', MIDNIGHT / 1000 - 5, 10);
      sample(f, 'long', MIDNIGHT / 1000 + 500, 14);
      // Started today: all of it.
      f.upsertSession(session({ id: 'new', started_at: MIDNIGHT + 1000, cost_usd: 2 }));
      // Ended before midnight, nothing spent after it.
      f.upsertSession(session({ id: 'done', started_at: MIDNIGHT - 7_200_000, ended_at: MIDNIGHT - 60_000, cost_usd: 5 }));
      sample(f, 'done', MIDNIGHT / 1000 - 70, 5);
      expect(f.costSince(MIDNIGHT)).toBeCloseTo(6, 9);
    });

    it('follows repricing in proportion, and the owner split adds up to the total', () => {
      const f = new FleetDb(openDb(':memory:'));
      f.upsertSession(session({ id: 'long', owner: 'Dana K.', started_at: MIDNIGHT - 3_600_000, cost_usd: 10 }));
      sample(f, 'long', MIDNIGHT / 1000 - 5, 5);
      sample(f, 'long', MIDNIGHT / 1000 + 500, 10);
      f.upsertSession(session({ id: 'new', owner: null, started_at: MIDNIGHT + 1000, cost_usd: 1 }));
      const doubled = (r: { cost_usd: number | null }) => (r.cost_usd ?? 0) * 2;
      // Half of the long session's $10 (priced at $20) happened today, plus the new one's $2.
      expect(f.costSince(MIDNIGHT, doubled)).toBeCloseTo(12, 9);
      const by = f.costByOwnerSince(MIDNIGHT, doubled);
      expect(by.reduce((n, r) => n + r.costUsd, 0)).toBeCloseTo(12, 9);
      expect(by.find((r) => r.owner === 'Dana K.')?.costUsd).toBeCloseTo(10, 9);
      // One pass gives the same total and split.
      const both = f.spendTotals(MIDNIGHT, doubled);
      expect(both.total).toBeCloseTo(f.costSince(MIDNIGHT, doubled), 9);
      expect(both.byOwner).toEqual(by);
    });
  });

  it('gives a group an id that is never given again, which the daily rows bind to (#1505)', () => {
    const db = openDb(':memory:');
    const add = (name: string): number => Number(db.prepare('INSERT INTO groups (name, name_lower, created_at) VALUES (?, ?, 1)').run(name, name).lastInsertRowid);
    const first = add('ids-one');
    db.prepare('DELETE FROM groups WHERE id = ?').run(first);
    const second = add('ids-two');
    expect(second).toBeGreaterThan(first);
    expect((db.prepare("SELECT sql FROM sqlite_master WHERE name = 'groups'").get() as { sql: string }).sql).toContain('AUTOINCREMENT');
    // the column is on all three tables, and a row written without one has none
    for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) expect(db.prepare(`SELECT group_id FROM ${table} WHERE group_id <> 0`).all(), table).toEqual([]);
  });

  it('splits today\'s cost by owner with each owner\'s group, and finds an owner\'s group', () => {
    const f = new FleetDb(openDb(':memory:'));
    const people = new PeopleStore(f.db);
    const backend = people.createGroup('backend');
    const { person: priya } = people.createPerson('Priya N.', backend.id);
    const { person: dana } = people.createPerson('Dana K.');
    f.upsertSession(session({ id: 'a', owner: 'Priya N.', owner_id: priya.id, cost_usd: 2, started_at: 5000 }));
    f.upsertSession(session({ id: 'b', owner: 'Priya N.', owner_id: priya.id, cost_usd: 3, started_at: 6000 }));
    f.upsertSession(session({ id: 'c', owner: 'Dana K.', owner_id: dana.id, cost_usd: 1, started_at: 6000 }));
    f.upsertSession(session({ id: 'd', owner: 'Admin', cost_usd: 0.5, started_at: 6000 }));
    f.upsertSession(session({ id: 'e', owner: null, cost_usd: 0.25, started_at: 6000 }));
    f.upsertSession(session({ id: 'old', owner: 'Dana K.', owner_id: dana.id, cost_usd: 9, started_at: 10 }));
    f.upsertSession(session({ id: 'unpriced', owner: 'Dana K.', owner_id: dana.id, cost_usd: null, started_at: 6000 }));
    expect(f.costByOwnerSince(1000)).toEqual([
      { owner: 'Priya N.', group: 'backend', costUsd: 5 },
      { owner: 'Dana K.', group: null, costUsd: 1 },
      { owner: 'Admin', group: null, costUsd: 0.5 },
      { owner: null, group: null, costUsd: 0.25 },
    ]);
    expect(f.costByOwnerSince(1000).reduce((n, r) => n + r.costUsd, 0)).toBe(f.costSince(1000));
    expect(f.groupOfOwner(priya.id)).toBe('backend');
    expect(f.groupOfOwner(dana.id)).toBeNull();
    expect(f.groupOfOwner(priya.id + 1000)).toBeNull();
    expect(f.groupOfOwner(null)).toBeNull();
    f.close();
  });
});

describe('the peer step that binds a person\'s end of a link to the id (#1284)', () => {
  it('runs once: a second run leaves an id and a gone key as they are, and reads an all-digit name as a name on the first', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'podium-db-'));
    tmpDirs.push(dir);
    const file = path.join(dir, 'fleet.db');
    const old = openDb(file, 49);
    // Ids 1, 2 and 3: "a", "b" and a person called "1" (not the person with id 1).
    for (const n of ['a', 'b', '1']) old.exec(`INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES ('${n}', '${n}', 'key${n}', '${'0'.repeat(64)}', 1000)`);
    for (const k of ['person:a', 'person:1', 'person:zz']) old.exec(`INSERT INTO peer_rights (from_key, to_key, owner, level, paused, set_at) VALUES ('${k}', 'rk', 'a', 'send', 0, 5000)`);
    old.close();
    const db = openDb(file);
    const keys = (): string[] => (db.prepare('SELECT from_key FROM peer_rights ORDER BY from_key').all() as { from_key: string }[]).map((r) => r.from_key);
    // "a" is id 1, the person called "1" is id 3, and "zz" is nobody.
    expect(keys()).toEqual(['person:1', 'person:3', 'person:gone:zz']);
    MIGRATIONS.find((m) => m.version === 50)!.after!(db);
    MIGRATIONS.find((m) => m.version === 51)!.after!(db);
    expect(keys()).toEqual(['person:1', 'person:3', 'person:gone:zz']);
    db.close();
  });
});

describe('admin log retention (#303)', () => {
  const DAY = 24 * 3600_000;
  const policy = { samplesMs: DAY, eventsMs: 30 * DAY, sessionsMs: 30 * DAY, adminLogMs: 90 * DAY };
  const NOW = 1_000 * DAY;

  it('removes rows older than the period and keeps newer ones', () => {
    const f = new FleetDb(openDb(':memory:'));
    const people = new PeopleStore(f.db);
    for (let i = 0; i < 30; i++) people.log('old', `old${i}`, '1.2.3.4', NOW - 91 * DAY - i);
    people.log('new', 'edge', '1.2.3.4', NOW - 89 * DAY);
    for (let i = 0; i < 110; i++) people.log('new', `new${i}`, '1.2.3.4', NOW - i);
    expect(f.retain(NOW, policy).adminLog).toBe(30);
    expect(people.listLog({ page: 1, pageSize: 10 }).total).toBe(111);
    expect(f.db.prepare(`SELECT COUNT(*) AS n FROM admin_log WHERE kind = 'old'`).get()).toEqual({ n: 0 });
    expect(f.db.prepare(`SELECT COUNT(*) AS n FROM admin_log WHERE detail = 'edge'`).get()).toEqual({ n: 1 });
    f.close();
  });

  it('always keeps the newest 100 rows, however old, so a quiet server keeps some history', () => {
    const f = new FleetDb(openDb(':memory:'));
    const people = new PeopleStore(f.db);
    for (let i = 0; i < 120; i++) people.log('old', `n${i}`, '1.2.3.4', NOW - 365 * DAY + i);
    expect(f.retain(NOW, policy).adminLog).toBe(20);
    expect(people.listLog({ page: 1, pageSize: 10 }).total).toBe(100);
    expect(people.listLog({ page: 1, pageSize: 10 }).rows[0]!.detail).toBe('n119');
    expect(f.db.prepare(`SELECT MIN(id) AS m FROM admin_log`).get()).toEqual({ m: 21 });
    f.close();
  });
});
