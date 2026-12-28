---
title: "7.2 Database"
description: "The databases (SQLite, PostgreSQL and MariaDB): path, pragmas, migrations and tables."
group: "Reference"
section: "7.2"
order: 2
---

# 7.2 Database

Path: `PODIUM_DB` env, default `<repo>/data/podium.sqlite` (add `data/` to `.gitignore`). Pragmas: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`. Migrations are a numbered list applied in order and recorded in `schema_migrations`.

The server reaches the database through async storage interfaces, and SQLite is the default adapter (#313, [DECISIONS 48](../../decisions/48-storage-sits-behind-async-interfaces-with-sqlite-as-the-only-adapter.md)); PostgreSQL and MariaDB are the others, [below](#postgresql-822). A plain `PODIUM_DB` path or `:memory:` means a SQLite file; `kind://target` chooses another registered kind, and an unknown kind stops the server at start. What the server keeps beside the database, today the TLS CA, lives in `PODIUM_DATA_DIR`, which is the folder of the SQLite file when it is not set. [How it is built](../../architecture/02-components/19-storage.md).

The Activity history (#432) is a second file, `activity.sqlite`, in the same folder (`:memory:` when the main
database is). It has its own schema version in `PRAGMA user_version`, WAL, `synchronous=NORMAL` and incremental
auto-vacuum (schema version 5), and holds these tables and the recording tables `rec_sessions` and `rec_entries` (what a recording keeps is in [6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353); they are not printed here), which nothing in the main database references:

```sql
CREATE TABLE entries (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, loop TEXT NOT NULL, seq INTEGER NOT NULL,
  at INTEGER NOT NULL, t INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, "by" TEXT, note TEXT, ref TEXT,
  command TEXT, command_cut INTEGER);  -- command and command_cut hold a Bash row's command and whether it was cut (schema version 5, #431)
  -- unique (session_id, loop, seq); indexes on t, on (session_id, ref) and `entries_session_t` on (session_id, t, loop); `at` is the entry's own time, `t` the same
  -- instant on the server's clock; "by", note and ref are set only for an entry sent from Podium
CREATE TABLE stored_sessions (session_id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT, owner TEXT,
  first_t INTEGER NOT NULL, last_t INTEGER NOT NULL,
  entries INTEGER NOT NULL, bytes INTEGER NOT NULL, oldest_t INTEGER);  -- what the Admin pages show, with no join into the main
  -- database; entries, bytes (an estimate) and oldest_t are kept in step with `entries` (schema version 2)
CREATE TABLE loops (session_id TEXT NOT NULL, loop TEXT NOT NULL, entries INTEGER NOT NULL, first_at INTEGER,
  last_t INTEGER, PRIMARY KEY (session_id, loop));  -- per-loop counts and first and last times, so the live feed's `history`
  -- note and a history page cost one indexed read (schema version 3)
```

A session's rows are removed by code (a deleted session, a purge, an Admin delete, or the hourly run that drops the
entries of sessions the main database no longer holds), since no foreign key crosses files.

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL,           -- running | waiting | done
  wait_reason TEXT, wait_note TEXT, end_reason TEXT, resume_id TEXT,
  started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, ended_at INTEGER, dropped_at INTEGER,
  cwd TEXT NOT NULL, project_root TEXT, repo_name TEXT,
  git_json TEXT,                                                           -- Report.session.git
  model TEXT, effort TEXT,
  context_tokens INTEGER, context_window INTEGER, context_percent REAL,
  cost_usd REAL, tok_in INTEGER, tok_out INTEGER, tok_cr INTEGER, tok_cw INTEGER,
  rate_limits_json TEXT, blowouts INTEGER NOT NULL DEFAULT 0,
  plan_json TEXT, reporter_version TEXT, engine_version TEXT,
  loop_json TEXT,                                                          -- Report.session.loop; NULL from a reporter older than 0.4.0
  files_json TEXT,                                                         -- Report.session.files; NULL from a reporter older than 0.6.0
  attached INTEGER,                                                        -- Report.session.attached (1 or 0); NULL when unknown
  detached_at INTEGER,                                                     -- when the first report with attached = false arrived; NULL while attached or unknown
  owner TEXT,                                                              -- who the server decided the session belongs to from the token: a person's name, 'Admin', or NULL (auth off, or from before migration 6)
  background_json TEXT,                                                    -- Report.session.background (#119); NULL when the session waits on nothing in the background
  machine_json TEXT,                                                       -- Report.machine ({ name, id }); kept when a later report or hook carries none; NULL when never sent (migration 7)
  usage_json TEXT                                                          -- Report.session.usageByModel (#117, migration 10); NULL from an older reporter
);
CREATE TABLE agents (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, id TEXT NOT NULL,
  parent_id TEXT, kind TEXT NOT NULL, type TEXT NOT NULL, name TEXT, description TEXT NOT NULL,
  model TEXT, effort TEXT, effort_source TEXT, status TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER,
  context_tokens INTEGER, context_window INTEGER, context_percent REAL,
  tok_in INTEGER, tok_out INTEGER, tok_cr INTEGER, tok_cw INTEGER, cost_usd_est REAL,
  usage_json TEXT,                                                         -- AgentReport.usageByModel (#117, migration 10); NULL from an older reporter
  skills_json TEXT, last_tool TEXT, tool_calls INTEGER, tool_counts_json TEXT, blowouts INTEGER NOT NULL DEFAULT 0,
  steps_done INTEGER, steps_total INTEGER, prompt_excerpt TEXT, answer_excerpt TEXT, failure_json TEXT,
  PRIMARY KEY (session_id, id)
);
CREATE TABLE agent_texts (   -- migration 8: the whole prompt and answer (6.4), apart so agents stays small
  session_id TEXT NOT NULL, agent_id TEXT NOT NULL, prompt_text TEXT, answer_text TEXT,
  PRIMARY KEY (session_id, agent_id)
);
CREATE TABLE events (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT, t INTEGER NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, data_json TEXT
);
CREATE INDEX events_session_t ON events(session_id, t DESC);  CREATE INDEX events_t ON events(t DESC);
CREATE TABLE blowouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, agent_id TEXT, t INTEGER NOT NULL,
  kind TEXT NOT NULL,                                                      -- auto-compact | window-exceeded | server-compaction
  tokens_before INTEGER, tokens_after INTEGER, UNIQUE (session_id, agent_id, t, kind)
);
CREATE TABLE samples (                                                     -- one row per second per live session
  session_id TEXT NOT NULL, t INTEGER NOT NULL,                            -- t = whole seconds
  tokens_total INTEGER NOT NULL, tokens_delta INTEGER NOT NULL, peak_context REAL NOT NULL,
  running_agents INTEGER NOT NULL, cost_usd REAL, usage_json TEXT,        -- usage_json: the session's usageByModel at that second (migration 16, #270), stored in full only when it changed or at a minute's first sample, else '='; NULL from an older reporter
  PRIMARY KEY (session_id, t)
);
```

Migration 43 (#755; PostgreSQL and MariaDB main step 19) adds the index `samples_t` on `samples(t)`, because the fleet-wide token and cost queries and the hourly retention delete read `samples` by time alone.

Migration 6 adds the tables for the Admin section (7.7). A token is never stored: only its SHA-256 (migration 17, #277, dropped the last four characters it used to keep).

```sql
CREATE TABLE groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_lower TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE people (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_lower TEXT NOT NULL UNIQUE,
  key_id TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL,   -- token_last4 existed until migration 17 (#277)
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,   -- until migration 63 (#1390): memberships are in person_groups
  created_at INTEGER NOT NULL, rotated_at INTEGER, revoked_at INTEGER, last_report_at INTEGER
);
CREATE TABLE person_machines (person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, machine TEXT NOT NULL, last_seen_at INTEGER NOT NULL, PRIMARY KEY (person_id, machine));
-- person_machines.machine is `name (first four of machine.id)` when the report sent a machine, else the source address.
-- Rows unseen for 30 days are deleted and only a person's 10 most recent are kept (#379, migration 18).
CREATE TABLE admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, source TEXT NOT NULL);
CREATE TABLE reporters (                                                  -- #142, migration 11 (12 merges rows that share a session, #166): every reporter the server has heard from; retention never touches it, only the Admin (or the forget-by-age setting) removes rows
  key TEXT PRIMARY KEY,                                                    -- the machine id the reporter sends (`<machine id>#<owner>` for a second account on the same machine, #221), else 'addr:<source address>' (a mod that sends none) or 'hooks:<source address>' (settings hooks)
  kind TEXT NOT NULL, machine_id TEXT, machine_name TEXT, source_address TEXT,  -- kind: 'mod' or 'hooks'
  owner TEXT, credential TEXT,                                             -- credential: 'pdm_<key id>' or 'admin secret', never a token; NULL when auth is off
  credential_kind TEXT,                                                    -- #684, migration 65: how it last proved who it is, 'certificate' or 'token'; NULL until it reports again
  reporter_version TEXT NOT NULL, engine_version TEXT,                     -- reporter_version is 'hooks' for settings hooks
  first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL
);
CREATE TABLE reporter_sessions (reporter_key TEXT NOT NULL REFERENCES reporters(key) ON DELETE CASCADE, session_id TEXT NOT NULL, PRIMARY KEY (reporter_key, session_id));  -- counts a reporter's sessions and finds the recent ones that still exist
CREATE TABLE reporter_ignores (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, pattern TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (kind, pattern));  -- #167, migration 13: a report from a reporter that matches a rule is refused. kind is key, address or version; pattern is text with * for "anything"
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);       -- `allow_admin_secret_reporting` is removed in 1.8 (the admin secret no longer reports, #683), and a row left in an old database is unread; feature.<id>: '0' once the Admin turns a feature flag off and '1' once on, an unset flag taking its default (on, except `respond`, `file-diff`, `peer-messaging`, `chat-everyone`, `session-recording`, `activity-output`, `background-output`, `my-usage` and `brain`, which are off, #206, #319, #347, #353, #431, #726, #897, #1034, #1395); wall_card_title_machine and wall_update_dismissed (#1129 and the release check's close); tls.* (`tls.serving.*`, `tls.reporter.lifetimeDays`, `tls.header.countdown`; `tls.allowReportersOverHttp` is removed in 1.8, and a row left in an old database is unread); wall_notice.<id>: '0' once a notice is off; wall_show_background_sessions: '1' when on (default off); model_prices: JSON of only what the Admin changed from the built-in prices, `{ "<key>": { std?, long? } }` (#117); peer_settings: JSON of the orchestrator messaging limits and retention, `{ roundTrips, perMinute, maxChars, retainDays }` (#347); activity_history: JSON of the Admin's Activity history choice, `{ policy, n, unit, capGb }`, an unset row meaning `default` (#432); recording_settings: JSON of the session recording limits, `{ keepHours, budgetMb, sessionMb }`, an unset row meaning `{ 6, 4096, 512 }` (#353); the recordings themselves are in `activity.sqlite`, not here; chat_scope, `chat.*` and `chat.flag.*`: Chat's server scope, limits and channel flags ([What Chat keeps](#what-chat-keeps-and-where-1034), #1034)
```

Migration 22 (#484) adds the daily rollups that Admin > Reporting reads ([8.1](../08-ui/08-01-what-the-ui-must-do.md#admin-layout-143-mockuppodium-adminhtml)). A rollup row
holds counts, tokens, cost and names (a person, group, model, project and effort), never a prompt, an answer, a tool's
input or a path. A day is a calendar day in the server's time zone (`day` is `YYYY-MM-DD`); every report states that zone.

```sql
CREATE TABLE usage_daily (      -- one row per day, person, model and project; a session counts on the day it was last seen
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,  -- '' when none: no owner, no group, no model, no repo
  sessions INTEGER NOT NULL, agents INTEGER NOT NULL, cost_usd REAL NOT NULL,   -- cost_usd: summed only from priced models (the unpriced-model dash stays a dash); unpriced_sessions says how many sessions had none
  unpriced_sessions INTEGER NOT NULL, tok_in INTEGER NOT NULL, tok_out INTEGER NOT NULL, tok_cr INTEGER NOT NULL, tok_cw INTEGER NOT NULL,
  PRIMARY KEY (day, owner, model, project)
);
CREATE TABLE sessions_daily (   -- one row per day, outcome, model, effort and plan; durations in whole seconds
  day TEXT NOT NULL, outcome TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, plan TEXT NOT NULL,   -- outcome: the session's end_reason, or 'running' for one still live when the rollup ran; plan: where the session's plan came from (TaskCreate, TodoWrite, podium_plan) or 'none'
  sessions INTEGER NOT NULL, duration_s INTEGER NOT NULL, max_duration_s INTEGER NOT NULL, agents INTEGER NOT NULL, blowouts INTEGER NOT NULL, max_context_pct REAL NOT NULL,
  PRIMARY KEY (day, outcome, model, effort, plan)
);
CREATE TABLE failures_daily (   -- one row per day, person, failure class and tool
  day TEXT NOT NULL, owner TEXT NOT NULL, class TEXT NOT NULL, tool TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (day, owner, class, tool)
);
CREATE TABLE fleet_daily (      -- one row per day for the fleet as a whole
  day TEXT PRIMARY KEY, active_people INTEGER NOT NULL, active_reporters INTEGER NOT NULL,
  sessions_started INTEGER NOT NULL, peak_live_sessions INTEGER NOT NULL,
  reporter_versions_json TEXT NOT NULL, engine_versions_json TEXT NOT NULL   -- { "<version>": reporters heard from that day }
);
```

Migration 37 (#720; PostgreSQL and MariaDB main step 13) adds the tool counts of every harness to the rollups, under the same rule: names and
counts, never a tool's input, a path or a command. A session counts on the day it was last seen, under the harness stored on it.

```sql
CREATE TABLE tools_daily (          -- one row per day, harness and tool; an MCP tool keeps its `mcp__<server>__<tool>` name
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL, calls INTEGER NOT NULL,
  PRIMARY KEY (day, harness, tool)
);
CREATE TABLE tool_sessions_daily (  -- how many sessions made about `bucket` calls; a session with no tool counts is left out, not counted as zero calls
  day TEXT NOT NULL, harness TEXT NOT NULL, bucket INTEGER NOT NULL, sessions INTEGER NOT NULL,   -- bucket: the calls up to 100, then the next ten up to 1,000, then the next hundred
  PRIMARY KEY (day, harness, bucket)
);
CREATE TABLE harness_versions_daily ( -- how many reporters ran a version of a harness that day
  day TEXT NOT NULL, harness TEXT NOT NULL, version TEXT NOT NULL, reporters INTEGER NOT NULL,
  PRIMARY KEY (day, harness, version)
);
```

The three tables fill from the rows still stored on each run, so a database upgraded to this migration holds tool counts only for the days its
sessions are still kept (30), and the Tools report says "Podium has no history before ..." for the earlier days rather than showing zeros.

Migration 38 (#721; PostgreSQL and MariaDB main step 14) adds what each tool did, under the same rule. `agents.tool_stats_json` is the agent's `toolStats`
as JSON (NULL from a reporter that does not send it); the main loop's own are in `sessions.loop_json`. The same migration makes the tool
counts above include the main loop's own calls, which `tools_daily` read from the agents only until then.

```sql
CREATE TABLE tool_stats_daily (      -- one row per day, harness and tool that has any of it
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL,
  failed INTEGER NOT NULL, asked INTEGER NOT NULL, allowed INTEGER NOT NULL, denied INTEGER NOT NULL, podium INTEGER NOT NULL,
  times_json TEXT NOT NULL,          -- JSON of call length bucket to calls: a bucket is a step of 10%, so a median and a 95th percentile survive being added across days
  PRIMARY KEY (day, harness, tool)
);
```

Migration 39 (#722; PostgreSQL and MariaDB main step 15) adds how long sessions ran and waited on a person, which agents they launched and how deep the chains went, who ran
sessions on a day, and the peak of live sessions in each hour. Names, counts and times only: never a question, a plan, a tool's input, a note or a path. They are
kept per harness, and a session counts on the day it was last seen, as in migration 22.

```sql
CREATE TABLE session_waits (        -- what one session has waited on its person for, added up as its reports arrive; goes with its session
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  permission_ms INTEGER NOT NULL, permission_n INTEGER NOT NULL, question_ms INTEGER NOT NULL, question_n INTEGER NOT NULL, plan_ms INTEGER NOT NULL, plan_n INTEGER NOT NULL,
  tracked_since INTEGER NOT NULL,   -- the first report stored after the upgrade: a session older than this has no row, which is not the same as a session that never waited
  open_kind TEXT, open_since INTEGER  -- the wait in progress, closed by the first report that no longer shows it
);
CREATE TABLE session_time_daily (   -- one row per day and harness
  day TEXT NOT NULL, harness TEXT NOT NULL, sessions INTEGER NOT NULL, duration_s INTEGER NOT NULL, max_duration_s INTEGER NOT NULL,
  tracked_sessions INTEGER NOT NULL, tracked_s INTEGER NOT NULL,   -- the sessions that have a session_waits row, and how long they ran since it began
  permission_s INTEGER NOT NULL, permission_n INTEGER NOT NULL, question_s INTEGER NOT NULL, question_n INTEGER NOT NULL, plan_s INTEGER NOT NULL, plan_n INTEGER NOT NULL,
  PRIMARY KEY (day, harness)
);
CREATE TABLE agents_daily (         -- agents launched; depth 1 is launched by the session itself, capped at 10
  day TEXT NOT NULL, harness TEXT NOT NULL, type TEXT NOT NULL, depth INTEGER NOT NULL, agents INTEGER NOT NULL,
  PRIMARY KEY (day, harness, type, depth)
);
CREATE TABLE person_sessions_daily (
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness)
);
CREATE TABLE hour_peaks_daily (     -- harness '' is every harness together: the peak of the whole is not the sum of the parts
  day TEXT NOT NULL, harness TEXT NOT NULL, hour INTEGER NOT NULL, peak INTEGER NOT NULL,
  PRIMARY KEY (day, harness, hour)
);
```

The four daily tables fill from the rows still stored on each run, except `hour_peaks_daily`, which is upserted so an hour's stored peak never goes down once the
samples that made it (kept 24 hours) are gone. A database upgraded to this migration holds waiting only from the upgrade on, so the Sessions page shows a dash for
the days before it and says when waiting began, rather than showing zeros. Agent types, depths and people per day fill for the days the sessions are still kept (30).

Migration 40 (#723; PostgreSQL and MariaDB main step 16) adds what sessions cost and how they ended, kept per harness: counts, tokens and names only, never a prompt, a tool's input or a path.

```sql
CREATE TABLE cost_daily (           -- one row per day, harness, model and effort; a session counts on the day it was last seen
  day TEXT NOT NULL, harness TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  sessions INTEGER NOT NULL, priced_sessions INTEGER NOT NULL, calls INTEGER NOT NULL, priced_calls INTEGER NOT NULL, cost_usd REAL NOT NULL, call_cost_usd REAL NOT NULL,   -- cost_usd is the priced sessions' only; priced_calls and call_cost_usd are those of the priced sessions that have tool counts, so a cost per call is not inflated by one that has none
  tok_in INTEGER NOT NULL, tok_out INTEGER NOT NULL, tok_cr INTEGER NOT NULL, tok_cw INTEGER NOT NULL,
  ended_low INTEGER NOT NULL, ended_mid INTEGER NOT NULL, ended_high INTEGER NOT NULL, ended_unknown INTEGER NOT NULL,   -- context window used at the end: under 50%, 50% to 80%, above 80%, not reported
  compacted INTEGER NOT NULL, cleared INTEGER NOT NULL,   -- sessions that compacted on their own, and that continue after a /clear
  PRIMARY KEY (day, harness, model, effort)
);
CREATE TABLE tool_cost_daily (      -- the sessions that called one tool on a day: a tool has no cost of its own, so this is what those sessions cost
  day TEXT NOT NULL, harness TEXT NOT NULL, tool TEXT NOT NULL,
  sessions INTEGER NOT NULL, priced_sessions INTEGER NOT NULL, cost_usd REAL NOT NULL, calls INTEGER NOT NULL,
  PRIMARY KEY (day, harness, tool)
);
```

Both fill from the rows still stored on each run, like the other rebuilt tables. Compactions are counted from the stored `compact` events, which are kept 30 days, and a day older than
that is not rebuilt. A database upgraded to this migration has these tables only from the first run after the upgrade, so a period before it says "Podium has no history before ...".

Migration 41 (#724; PostgreSQL and MariaDB main step 17) adds what each version of a harness sent, the skills each person used and where each person worked: names and counts only, never a prompt, a tool's input, a command's text or a path.

```sql
ALTER TABLE sessions ADD COLUMN signals_json TEXT;   -- what the harness sent the reporter in this session: signal name (`hook:...`, `field:...`) to count; NULL from a reporter that does not send it
CREATE TABLE feature_versions_daily (  -- sessions on one version of a harness that sent a feature on a day: `hook:...`, `field:...`, `tool:...`; and the reserved names `signals` and `tools`, the sessions to compare against
  day TEXT NOT NULL, harness TEXT NOT NULL, version TEXT NOT NULL, feature TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, harness, version, feature)
);
CREATE TABLE skills_daily (            -- sessions of one person that used one skill on a harness on a day
  day TEXT NOT NULL, owner TEXT NOT NULL, harness TEXT NOT NULL, skill TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness, skill)
);
CREATE TABLE person_places_daily (     -- sessions of one person in one project (the repository's name) on one git branch on a harness on a day; no path
  day TEXT NOT NULL, owner TEXT NOT NULL, group_name TEXT NOT NULL, harness TEXT NOT NULL, project TEXT NOT NULL, branch TEXT NOT NULL, sessions INTEGER NOT NULL,
  PRIMARY KEY (day, owner, harness, project, branch)
);
```

The three tables fill from the rows still stored on each run, like the other rebuilt tables, and are kept 395 days. `sessions.signals_json` is replaced by each report that carries signals and kept by one that carries none. A database upgraded to this
migration has these tables only from the first run after the upgrade, so a period before it says "Podium has no history before ...". The branch names are the ones the wall already shows, so the rollups keep them for as long as the other rollups.

Migration 42 (#725; PostgreSQL and MariaDB main step 18) adds the answers sent from Podium, behind Admin > Reporting > Sessions. Kinds, days, harnesses and wait classes only: never what was said, who said it or which session.

```sql
CREATE TABLE answers_daily (        -- one row per day, harness, kind of answer and wait class
  day TEXT NOT NULL, harness TEXT NOT NULL,
  kind TEXT NOT NULL,               -- permission, question, plan or message; 'none' is a marker row (harness '', count 0) that the hourly run leaves for each day it ran
  bucket INTEGER NOT NULL,          -- timeBucket of the milliseconds between the ask being first seen and the answer being taken (10% classes, up to an hour); -1 for no wait
  count INTEGER NOT NULL,
  PRIMARY KEY (day, harness, kind, bucket)
);
```

Unlike the other daily tables it is not rebuilt from the stored sessions, because nothing else keeps an answer: each answer taken from the console adds one to its row as it is
taken (an upsert that adds one), today included. It is kept 395 days like the others. The marker rows say when counting began, so the Sessions page can show a dash for the days
before it and a zero for a quiet day after it.

Migration 15 (#206) links a session to the one it continues after a `/clear` (5.8):

```sql
ALTER TABLE sessions ADD COLUMN cleared_from TEXT;                        -- Report.session.clearedFrom; NULL when the session does not continue another
CREATE INDEX sessions_cleared_from ON sessions(cleared_from);             -- finds clearedInto for History
```

Migrations 14, 19, 21, 23, 24 and 26 change the tables above without a block of their own (14, 19, 21, 23 and 24 are in the PostgreSQL and MariaDB baseline, main step 1; 26 is main step 2):

```sql
-- 14 (#172): the built-in Administrators group, and who made each Admin change
INSERT OR IGNORE INTO groups (name, name_lower, created_at) VALUES ('Administrators', 'administrators', <now>);
ALTER TABLE admin_log ADD COLUMN actor TEXT;                   -- NULL for rows from before it existed
-- 19 (#400): the commit of a dev build of the mod; NULL for a release, a hooks-only session and an older mod
ALTER TABLE sessions ADD COLUMN reporter_build TEXT;
-- 21 (#465): the last plan a session reported, kept while a report carries none, so the finish order survives the gap
ALTER TABLE sessions ADD COLUMN plan_kept_json TEXT;
-- 23 (#583): the client certificate each person's reporter authenticates with, found by SHA-256 fingerprint; a revoked row stays
CREATE TABLE person_certificates (fingerprint_sha256 TEXT PRIMARY KEY, serial TEXT NOT NULL, issuer_fingerprint TEXT NOT NULL,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, cert_pem TEXT NOT NULL,
  not_before INTEGER NOT NULL, not_after INTEGER NOT NULL, issued_at INTEGER NOT NULL, revoked_at INTEGER, reason TEXT);
CREATE INDEX person_certificates_person ON person_certificates(person_id);
-- 24 (#838): the `peers` option each session last reported; a reporter takes part while any of its live sessions does
ALTER TABLE reporter_sessions ADD COLUMN peers INTEGER;
-- 64 (#1394; PostgreSQL and MariaDB step 39): what labels a development or nightly build. A reporter's row keeps the build and the nightly day beside
-- its version, and a session keeps the day beside its build. NULL for a release, for a row stored before, and for a reporter that sends neither;
-- a report sets the reporter's two on every report, so one that moves to a release loses them
ALTER TABLE reporters ADD COLUMN reporter_build TEXT;
ALTER TABLE reporters ADD COLUMN reporter_nightly TEXT;
ALTER TABLE sessions ADD COLUMN reporter_nightly TEXT;
-- 65 (#684; PostgreSQL and MariaDB step 40): a reporter's row keeps how it last proved who it is, `certificate` or `token`, and a token reporter the
-- server refused over HTTP is remembered by the person it belongs to. credential_kind is NULL until the reporter reports again.
-- reporter_refusals holds one row per person and source address, never a token, and goes with the person
ALTER TABLE reporters ADD COLUMN credential_kind TEXT;
CREATE TABLE reporter_refusals (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, source_address TEXT NOT NULL, machine_name TEXT, reason TEXT NOT NULL,
  first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, refusals INTEGER NOT NULL,
  PRIMARY KEY (person_id, source_address)
);
CREATE INDEX reporter_refusals_last ON reporter_refusals(last_at);
-- 66 (#1396, PostgreSQL and MariaDB step 41): the projects of the brain (SPEC 13.3). A project has a shown name and is found by its repository names, one row of
-- project_names per name key (the name folded to lower case in code, ASCII only), so a name belongs to one project. A group assigned to a project makes its people
-- members; an Admin appoints maintainers. session_projects keeps the project a session started in, with the folder and the repository name its first report gave;
-- directory_rules a person's name for a folder with no remote on one machine. project_changes records every group assigned or removed and every maintainer
-- appointed or removed with the names at the time and no foreign key, so it outlives them. All seven tables are new, so no row is rewritten
CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE project_names (name_key TEXT PRIMARY KEY, name TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, added_at INTEGER NOT NULL);
CREATE INDEX project_names_project ON project_names(project_id, added_at);
CREATE TABLE project_groups (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, assigned_at INTEGER NOT NULL, PRIMARY KEY (project_id, group_id));
CREATE INDEX project_groups_group ON project_groups(group_id, project_id);
CREATE TABLE project_maintainers (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  appointed_at INTEGER NOT NULL, by_id INTEGER, by_name TEXT NOT NULL, PRIMARY KEY (project_id, person_id));
CREATE TABLE session_projects (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  owner_id INTEGER, machine_id TEXT NOT NULL, root TEXT NOT NULL, origin TEXT, started_at INTEGER NOT NULL);
CREATE INDEX session_projects_owner ON session_projects(owner_id, machine_id);
CREATE TABLE directory_rules (person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, machine_id TEXT NOT NULL, directory TEXT NOT NULL, project_name TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (person_id, machine_id, directory));
CREATE TABLE project_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, kind TEXT NOT NULL, project_id INTEGER NOT NULL, project_name TEXT NOT NULL,
  group_id INTEGER, group_name TEXT, person_id INTEGER, person_name TEXT, by_id INTEGER, by_name TEXT NOT NULL);
-- 67 (#1395, PostgreSQL and MariaDB step 42): what a person decides about the brain for each of their reporters (SPEC 13.1 and 13.3). brain_reporters holds the mode the person chose, sync or memory, and whether the brain is on for the reporter (enabled; a reporter with no row is off, and since #1689 turning it off sets the mode back to sync and the folder sync to off),
-- and the person who set it; brain_agent_maintainers the permission, off by default, for a reporter's agents to act as maintainer in one project. A reporter key is the key of the reporters table with no
-- foreign key to it, so a reporter taken off the list keeps what its person set. Both tables are new, so no row is rewritten
CREATE TABLE brain_reporters (reporter_key TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, mode TEXT NOT NULL, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX brain_reporters_person ON brain_reporters(person_id, reporter_key);
CREATE TABLE brain_agent_maintainers (reporter_key TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  granted_at INTEGER NOT NULL, PRIMARY KEY (reporter_key, project_id));
CREATE INDEX brain_agent_maintainers_person ON brain_agent_maintainers(person_id, reporter_key, project_id);
-- 68 (#1434, PostgreSQL and MariaDB step 43): the record of replaced credentials (SPEC 13.13). credential_replacements has one row for each Rotate token, Issue new token and Reissue config: who did it, when, the certificate a reissue
-- ended, and the first sign-in or reporter connection with the new credential. credential_replacement_told names the people told of each. Both are new, so no row is rewritten
CREATE TABLE credential_replacements (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, kind TEXT NOT NULL, t INTEGER NOT NULL, by_name TEXT NOT NULL, by_id INTEGER,
  fingerprint_replaced TEXT, first_used_at INTEGER, first_used_detail TEXT);
CREATE INDEX credential_replacements_person ON credential_replacements(person_id, t, seq);
CREATE INDEX credential_replacements_fingerprint ON credential_replacements(fingerprint_replaced);
CREATE TABLE credential_replacement_told (replacement_id TEXT NOT NULL REFERENCES credential_replacements(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (replacement_id, person_id));
CREATE INDEX credential_replacement_told_person ON credential_replacement_told(person_id, replacement_id);
-- 75 (#1397, PostgreSQL and MariaDB step 50): the memory of the brain (SPEC 13.2, 13.9). All nine tables are new, so no row is rewritten. owner_id has no foreign key; versions, resources and edges use random ids
-- and none has a foreign key to people. brain_queries goes with its person. The tables and indexes are in server/src/storage/sqlite/db.ts, postgres/schema.ts and mariadb/schema.ts
-- brain_memories, brain_versions, brain_version_tags, brain_version_refs, brain_resources, brain_edges, brain_requests, brain_queries (owner_id REFERENCES people(id) ON DELETE CASCADE), brain_changes
-- 76 (#1427, PostgreSQL and MariaDB step 51): the memory log (SPEC 13.13). One row for each touch of a memory, never any text; no foreign key. The table and indexes are in server/src/storage/sqlite/db.ts, postgres/schema.ts and mariadb/schema.ts
-- brain_log (acts include search, one row per memory search with the returned ids and never the query) (seq, t, act, memory_id, owner_id, project_id, person_id, agent_id, agent_name, session_id, loaded)
-- 78 (#1398, PostgreSQL and MariaDB step 53): the checked mark of a memory (SPEC 13.2). Three nullable columns, so no row is rewritten: a memory that exists was never checked
ALTER TABLE brain_memories ADD COLUMN checked_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN checked_by TEXT;
ALTER TABLE brain_memories ADD COLUMN checked_by_name TEXT;
-- 79 (#1433, PostgreSQL and MariaDB step 54): the join, read and leave alert (SPEC 13.13). All three tables are new, so no row is rewritten. access_windows is one open row for each person and project whose access an Admin's act gave (via, the Admin, the group when one is involved,
-- gained_at); it is deleted when the access is given up and swept after 24 hours. access_alerts is one row for each alert raised, with the names as they were then and no foreign key, so it is the permanent record line. access_alert_told names who is told of it
-- (maintainer, admin or member); it goes with the person and, after 30 days, with the sweep. The tables and indexes are in server/src/storage/sqlite/db.ts, postgres/schema.ts and mariadb/schema.ts
-- access_windows (person_id REFERENCES people(id) ON DELETE CASCADE, project_id REFERENCES projects(id) ON DELETE CASCADE, via, group_id, group_name, by_id, by_name, gained_at; PRIMARY KEY (person_id, project_id))
-- access_alerts (seq, t, person_id, person_name, project_id, project_name, via, group_id, group_name, by_id, by_name, gained_at, read_count, memory_count)
-- access_alert_told (alert_seq REFERENCES access_alerts(seq) ON DELETE CASCADE, person_id REFERENCES people(id) ON DELETE CASCADE, kind; PRIMARY KEY (alert_seq, person_id))
-- 80 (#1433, PostgreSQL and MariaDB step 55): the notices of a change to who can read a project (SPEC 13.13). Both tables are new, so no row is rewritten. access_notices is one row for each change to one project (the action, the project, the group and the one person it was about with their
-- names as they were then, who did it, how many gained or lost access and how many of them kept it another way, and the group_changes line of the same act as change_id); it has no foreign key and is the permanent record. access_notice_told names who is told: the person
-- whose access changed (with the group they keep access through), a maintainer, or a member or an admin when the project has no maintainer; it goes with the person and, after 30 days, with the sweep
-- access_notices (seq, t, action, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name, affected, kept, keeps_name, change_id)
-- access_notice_told (notice_seq REFERENCES access_notices(seq) ON DELETE CASCADE, person_id REFERENCES people(id) ON DELETE CASCADE, kind, keeps_name; PRIMARY KEY (notice_seq, person_id))
-- 81 (#1402, PostgreSQL and MariaDB step 56): the pin of a memory (SPEC 13.8). One nullable column, so no row is rewritten: a memory that exists was never pinned. It is when the person pinned it, NULL when not, and it is part of no version and no change of the memory
ALTER TABLE brain_memories ADD COLUMN pinned_at INTEGER;
-- 83 (#1584, PostgreSQL and MariaDB step 58): the reason an Admin typed for a delete or a purge (SPEC 13.3), kept on the memory so its owner or maintainers see it. One nullable column, so no row is rewritten: a memory that exists has none. A restore sets it to NULL. The Admin's changed limits need no step: they are the `brain_limits` row of `settings`
ALTER TABLE brain_memories ADD COLUMN trash_reason TEXT;
-- 85 (#1036, PostgreSQL and MariaDB step 60): the pins of Chat and the notices of a pin removed. All three tables are new, so no row is rewritten. See "Chat pins (#1036)" below
CREATE TABLE chat_pins (message_id TEXT PRIMARY KEY, thread TEXT NOT NULL, pinned_by_id INTEGER, pinned_by_name TEXT NOT NULL, pinned_at INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE INDEX chat_pins_thread ON chat_pins(thread, pinned_at, seq);
CREATE INDEX chat_pins_seq ON chat_pins(seq);
CREATE TABLE chat_pin_notices (id INTEGER PRIMARY KEY, thread TEXT NOT NULL, message_id TEXT NOT NULL, by_id INTEGER, by_name TEXT NOT NULL, by_admin INTEGER NOT NULL, person_id INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX chat_pin_notices_thread ON chat_pin_notices(thread, created_at);
CREATE INDEX chat_pin_notices_person ON chat_pin_notices(person_id, created_at);
CREATE INDEX chat_pin_notices_created ON chat_pin_notices(created_at);
CREATE TABLE chat_pin_notice_acks (notice_id INTEGER NOT NULL, person_id INTEGER NOT NULL, acknowledged_at INTEGER NOT NULL, PRIMARY KEY (notice_id, person_id));
-- 88 (#1515, PostgreSQL and MariaDB step 63): a pin makes a memory. Every new column is NULL or its default for a row that exists, so no row is rewritten. See "Chat pins (#1036)" below
ALTER TABLE chat_pins ADD COLUMN memory_id TEXT;
ALTER TABLE chat_pins ADD COLUMN request_id TEXT;
ALTER TABLE chat_pins ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
CREATE INDEX chat_pins_request ON chat_pins(request_id);
CREATE INDEX chat_pins_person ON chat_pins(pinned_by_id, pinned_at, seq);
ALTER TABLE chat_pin_notices ADD COLUMN kind TEXT NOT NULL DEFAULT 'removed';
CREATE TABLE chat_unpins (message_id TEXT PRIMARY KEY, unpinned_at INTEGER NOT NULL);
CREATE INDEX chat_unpins_at ON chat_unpins(unpinned_at);
CREATE TABLE chat_pin_releases (message_id TEXT PRIMARY KEY, thread TEXT NOT NULL, memory_id TEXT, request_id TEXT, pinned_by_id INTEGER, pinned_by_name TEXT NOT NULL);
ALTER TABLE brain_memories ADD COLUMN source_message TEXT;
ALTER TABLE brain_memories ADD COLUMN source_thread TEXT;
ALTER TABLE brain_memories ADD COLUMN source_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN source_removed_at INTEGER;
ALTER TABLE brain_memories ADD COLUMN pin_message TEXT;
ALTER TABLE brain_memories ADD COLUMN share_thread TEXT;
CREATE INDEX brain_memories_share ON brain_memories(share_thread);
-- 98 (#1738, PostgreSQL and MariaDB step 73): who asked for a memory made from a request, as `person:<id>`, because its first version is trimmed and a decided request is swept. NULL for every other memory. The upgrade fills it from the first version or the request where either is left
ALTER TABLE brain_memories ADD COLUMN requested_by TEXT;
-- 91 (#1608, PostgreSQL and MariaDB step 66): threads. `thread_of` is the id of the root message a reply belongs to, in each of the five message tables; it is NULL for every row that exists, which is a message of the main chat, so no row is rewritten. It is not `reply_to`, which quotes another message. See "Threads (#1608)" below
ALTER TABLE public_messages ADD COLUMN thread_of TEXT;
CREATE INDEX public_messages_thread ON public_messages(thread_of, created_at, seq);
ALTER TABLE group_messages ADD COLUMN thread_of TEXT;
CREATE INDEX group_messages_thread ON group_messages(thread_of, created_at, seq);
ALTER TABLE gchannel_messages ADD COLUMN thread_of TEXT;
CREATE INDEX gchannel_messages_thread ON gchannel_messages(thread_of, created_at, seq);
ALTER TABLE conversation_messages ADD COLUMN thread_of TEXT;
CREATE INDEX conversation_messages_thread ON conversation_messages(thread_of, created_at, seq);
ALTER TABLE peer_messages ADD COLUMN thread_of TEXT;
CREATE INDEX peer_messages_thread ON peer_messages(thread_of, sent_at, seq);
-- 26 (#890): open requests are listed oldest first, with an insertion number as peer messages have (migration 25)
ALTER TABLE peer_requests ADD COLUMN seq INTEGER;              -- existing rows numbered by time, then id
CREATE INDEX peer_requests_seq ON peer_requests(created_at, seq);
-- Migrations not printed above:
-- 77 (PostgreSQL and MariaDB step 52, SPEC 13.4): brain_votes, brain_vote_events, brain_use_days, brain_use_marks, and brain_memories.weight_use, weight_vote, weight_at
-- 82 (step 57): brain_reporters.access
-- 84 (#1404, step 59): brain_flags, brain_maintainer_asks, brain_project_notices, and new columns on brain_requests
-- 86 (step 61): brain_mirrors, brain_trash_marks, brain_sync_uploads, brain_sync_upload_items, brain_conflicts, brain_reporters.sync_direction
-- 87 (step 62): brain_shown
-- 89 (step 64): brain_sync_folders, brain_merge_notices, brain_import_asks
-- 90 (step 65): brain_log.query_text
-- 92 (step 67): brain_flags.reason
-- 93 (step 68): brain_reviewers, brain_review_runs, brain_review_reads, brain_review_proposals
-- 94 (step 69): brain_offers, brain_offer_blocks
-- 95 (step 70): brain_visits
-- 96 (step 71): brain_sync_upload_items.origin_json, brain_sync_folders.first_sync_json
-- 97 (step 72): brain_log.memory_name, request_id, detail_json
-- 99 (#1693, PostgreSQL and MariaDB step 74): what each person's reporter last said of its brain (SPEC 13.11): the status line, the offline copy's date and size, and the name, kind and time of the changes waiting. One row for a reporter,
-- the values as one JSON text that no query looks inside. It holds memory names, so only its owner reads it. It is written only when it differs, deleted when the reporter states its brain option off, and goes with the person. A new table, so no row is rewritten
CREATE TABLE brain_reporter_status (reporter_key TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, status TEXT NOT NULL, reported_at INTEGER NOT NULL);
CREATE INDEX brain_reporter_status_person ON brain_reporter_status(person_id, reporter_key);
```

Migration 28 (#851; PostgreSQL and MariaDB main step 4) records the harness a session runs under and who worked out its cost (6.5):

```sql
ALTER TABLE sessions ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude-code';  -- Report.session.harness; every earlier row is a Claude Code session
ALTER TABLE sessions ADD COLUMN cost_source TEXT;                              -- 'harness' when cost_usd is the harness's own figure; NULL when Podium priced it
```

Migration 29 (#940; PostgreSQL and MariaDB main step 5) stores what a harness declares. NULL in each means no report has declared it, which is what every earlier row and every v1 session is:

```sql
ALTER TABLE sessions ADD COLUMN capabilities_json TEXT;  -- Report.capabilities as sent: a JSON Capabilities; a key left out was not declared
ALTER TABLE sessions ADD COLUMN model_label TEXT;        -- Report.session.modelLabel
ALTER TABLE sessions ADD COLUMN model_provider TEXT;     -- Report.session.modelProvider
```

Migration 30 (#945; PostgreSQL and MariaDB main step 6) gives an agent the same two fields. NULL means no report gave one, which is every agent stored before this. A report that sends neither keeps what the agent has, unless it names a different `model` (6.2):

```sql
ALTER TABLE agents ADD COLUMN model_label TEXT;     -- Report.agents[].modelLabel
ALTER TABLE agents ADD COLUMN model_provider TEXT;  -- Report.agents[].modelProvider
```

Migration 17 (#277) drops `people.token_last4`, the last four characters of a person's token, which nothing has read since #218:

```sql
ALTER TABLE people DROP COLUMN token_last4;
```

## The messaging and Chat tables as they are now (#1296)

The sections below follow the order the migrations came in, so a table is printed first as the migration that made it left it and changed in a later paragraph. This is each of them after migration 61 (PostgreSQL and MariaDB main step 36), read from the schema. Later migrations add `chat_admin_reads.detail` (62), `thread_of` on the message tables (91, above) and `chat_admin_reads.covered` (100, `TEXT NOT NULL DEFAULT ''`: what the reading has included, below). PostgreSQL and MariaDB carry the same columns, keys and indexes; only SQLite lays three tables out without a `rowid` ([Physical layout](../../architecture/02-components/19-storage.md#physical-layout)).

```
agent_ids              (id PK autoincrement, session_id UNIQUE)
peer_rights            (from_key, to_key, owner, level, paused, set_at, paused_by, paused_by_admin, owner_id)           PK (from_key, to_key)
peer_owner_settings    (owner_id, trust, on_request, new_send, limits_json)                                              PK owner_id
peer_requests          (id, owner, kind, from_key, to_key, level, reason, by, from_session, message_id, created_at, closed_at, outcome, seq, owner_id)
                         PK id;  indexes (created_at, seq), (seq)
peer_messages          (id, owner, link, from_key, to_key, from_session, to_session, from_name, from_machine, to_name, to_machine, text, sent_at, state, state_at,
                        why, approved, seq, author, hidden_at, edited_at, deleted_at, author_id, from_agent, to_agent, owner_id)
                         PK id;  indexes (sent_at, seq), (seq), (link, sent_at), (from_session), (to_session, state), (hidden_at), (owner_id, sent_at, seq)
group_messages         (id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, mentions_json, seq, edited_at, deleted_at, author_id, owner_id)
                         PK id;  indexes (owner_id, created_at, seq), (created_at), (seq)
public_messages        (id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, mentions_json, seq, channel, edited_at, deleted_at, author_id)
                         PK id;  indexes (created_at, seq), (channel, created_at, seq), (seq)
public_channels        (name, description, link_kind, link_ref, link_key UNIQUE, created_by_name, created_at, updated_at, created_by_id)    PK name
chat_read_state        (person_id, thread, unread, mentions)                                                              PK (person_id, thread);  index (thread)
chat_admin_reads       (thread, admin_key, admin, started_at, last_seen_at, kind, people, detail)                                 PK (thread, admin_key, started_at);  index (last_seen_at)
chat_admin_owed        (person_id, thread, admin_key, started_at)                                                         PK all four;  index (thread, admin_key, started_at)
conversations          (id, created_at, members_key)                                                                      PK id;  index (members_key)
conversation_members   (conversation_id, member_kind, member_ref, member_name, added_by, joined_at, left_at)               PK (conversation_id, member_kind, member_ref);  index (member_kind, member_ref)
conversation_messages  (id, conversation_id, author_kind, author_ref, author_name, author_id, text, created_at, reply_to, seq, edited_at, deleted_at, handed_at)
                         PK id;  indexes (conversation_id, created_at, seq), (created_at), (seq)
conversation_deliveries (message_id, member_kind, member_ref, member_name, named, state, state_at)                         PK (message_id, member_kind, member_ref)
```

`owner_id` and `person_id` are `people.id`, with no foreign key. A person's rows are found by it and never by a name.

## What orchestrator messaging keeps, and where (#347)

Migration 20 adds four tables and two reporter columns. Unlike responding, it keeps a message's text, so a person can
read a conversation afterwards ([7.7](07-07-hardening.md#orchestrator-messaging-347)).

```sql
ALTER TABLE reporters ADD COLUMN os TEXT;                                 -- Report.machine.os as last reported; a report without one keeps it
ALTER TABLE reporters ADD COLUMN peers INTEGER;                           -- the `peers` option as last reported (1 or 0); NULL from an older reporter
ALTER TABLE reporters ADD COLUMN reporter_name TEXT NOT NULL DEFAULT 'podium-reporter';  -- #849, migration 27: which reporter sent the row; the key is the machine id (or address) plus `@<name>` for any reporter but `podium-reporter`, so a machine running two reporters has two rows and every earlier key stays valid
CREATE TABLE peer_rights (from_key TEXT, to_key TEXT, owner TEXT, level TEXT, paused INTEGER, set_at INTEGER, PRIMARY KEY (from_key, to_key));
  -- one direction between two of one owner's reporters (the same reporter twice included); level none | see | ask | send.
  -- A `none` row exists only to hold a pause, or a removal under Trust my own reporters
CREATE TABLE peer_owner_settings (owner_lower TEXT PRIMARY KEY, trust INTEGER, on_request TEXT, new_send TEXT, limits_json TEXT);   -- keyed by owner_id since migration 61, below
  -- My reporters > Defaults: Trust my own reporters, the answer to an orchestrator's request, a new right to send, stricter limits
CREATE TABLE peer_requests (id TEXT PRIMARY KEY, owner TEXT, kind TEXT, from_key TEXT, to_key TEXT, level TEXT, reason TEXT, by TEXT,
  from_session TEXT, message_id TEXT, created_at INTEGER, closed_at INTEGER, outcome TEXT);
  -- kind proposal | access | message; outcome allowed | declined | delivered | dropped once closed
CREATE TABLE peer_messages (id TEXT PRIMARY KEY, owner TEXT, link TEXT, from_key TEXT, to_key TEXT, from_session TEXT, to_session TEXT,
  from_name TEXT, from_machine TEXT, to_name TEXT, to_machine TEXT, text TEXT, sent_at INTEGER, state TEXT, state_at INTEGER, why TEXT,
  approved INTEGER, handed INTEGER);
  -- link: the two reporter keys, sorted, joined by |. state approval | ready | handed | queued | delivered | declined | dropped
```

- The Admin's limits and retention are one `settings` row, `peer_settings`, JSON of `{ roundTrips, perMinute, maxChars,
  retainDays }`; an unset or invalid value takes its default. The flag is `feature.peer-messaging`.
- In memory only: the live orchestrators (each one's reporter, owner, name, machine, OS, status and `peers` option,
  refilled by its next report after a restart) and Podium's notices to them (at most 20 each). A restart loses the
  notices; the messages, rights and requests survive it.
- A message's text is never in the state, the stream, the Admin log or the server log.

## What Chat keeps, and where (#1034)

Chat has three tables, one for each audience, so that a missed filter can never send one audience's text to another. A
conversation between agents, or between a person and one agent, is `peer_messages` above. My group is
`group_messages` and General is `public_messages`, which since migration 45 (#1035, below) also holds the public channels' messages, keyed by channel. **`peer_messages` is never copied into, merged with or returned together with the
other two**: each has its own read and write path in the storage interface, and a test holds the server's code to it.

Migration 31 (PostgreSQL and MariaDB main step 7; migration 32 is PostgreSQL and MariaDB main step 8) adds the following. Every adapter carries the same
columns, indexes and rows.

```sql
ALTER TABLE peer_messages ADD COLUMN author TEXT NOT NULL DEFAULT 'agent';  -- 'agent' (an orchestrator, over podium_send) or 'person' (the owner, from Chat). Every earlier row is an agent's
ALTER TABLE peer_messages ADD COLUMN hidden_at INTEGER;                    -- when every agent session in the conversation had left the live set; NULL while it shows
CREATE INDEX peer_messages_hidden ON peer_messages(hidden_at);
CREATE TABLE group_messages (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, group_id TEXT NOT NULL, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, issue TEXT, project TEXT, milestone TEXT, reply_to TEXT,
  mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL
);
CREATE INDEX group_messages_channel ON group_messages(owner, group_id, created_at, seq);   -- dropped by migration 54, with owner and group_id
CREATE INDEX group_messages_created ON group_messages(created_at);
CREATE TABLE public_messages (   -- the same row as group_messages, without owner and group_id: the table is the audience
  id TEXT PRIMARY KEY, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, issue TEXT, project TEXT, milestone TEXT, reply_to TEXT,
  mentions_json TEXT NOT NULL DEFAULT '[]', seq INTEGER NOT NULL
);
CREATE INDEX public_messages_channel ON public_messages(created_at, seq);
CREATE TABLE chat_read_state (   -- one person's counts in one thread, kept on the server so the stream can carry counts and no text. Changed by migration 55: keyed by (person_id, thread), no person, last_read or updated_at
  person TEXT NOT NULL, thread TEXT NOT NULL, last_read TEXT, unread INTEGER NOT NULL DEFAULT 0, mentions INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, PRIMARY KEY (person, thread)
);
CREATE INDEX chat_read_state_thread ON chat_read_state(thread);
```

Migration 32 (#1034) records who paused a link between a person and another person's agent, so only they (or an Admin) can
resume it: `ALTER TABLE peer_rights ADD COLUMN paused_by TEXT;` (`sender`, `owner` or `admin`; NULL when the link is not
paused, and for a pause made before it was kept, which either owner may resume).

Migrations 33 and 34 (#1034; PostgreSQL and MariaDB main steps 9 and 10) keep what an Admin does in a person's conversation, so the people in it can always
see it (7.7). Migration 33 names the Admin who paused a link and adds one table; migration 34 adds what a record says:

```sql
ALTER TABLE peer_rights ADD COLUMN paused_by_admin TEXT;   -- the Admin's name while paused_by is 'admin'; NULL otherwise
CREATE TABLE chat_admin_reads (   -- one row per Admin and thread and reading session; never any text
  thread TEXT NOT NULL,           -- 'dm:<a>|<b>' for a conversation, 'group:<person>' for a group, 'public' for General (only an Admin's stops, never a reading), 'ask:<session>', 'activity:<session>:<loop>', 'text:<session>:<agent>' and 'live:<session>:<loop>' for an Admin's read of a person's waiting ask, stored Activity, an agent's whole prompt and answer, or its live Activity (#1073, #1074, #1082)
  admin_key TEXT NOT NULL,        -- the Admin's name, folded
  admin TEXT NOT NULL,            -- the name as shown ("Admin secret" for the admin secret)
  started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (thread, admin_key, started_at)
);
CREATE INDEX chat_admin_reads_seen ON chat_admin_reads(last_seen_at);
ALTER TABLE chat_admin_reads ADD COLUMN kind TEXT NOT NULL DEFAULT 'read';   -- migration 34: 'read', 'cleared', 'paused', 'resumed', 'disconnected', 'reconnected', or (#1078, on an `act:<name>` thread, no migration) 'recording_stopped', 'recording_deleted', 'activity_deleted', 'session_deleted', 'access_revoked', 'person_deleted', 'reporter_removed', (#1487) 'group_renamed' or (#1251) 'respond_refused', or (#1328, with its words in `detail`) 'links_paused', 'links_resumed', 'link_removed', 'channel_edited', 'channel_removed', 'pin_removed' or 'pins_assigned', or 'memory_deleted' or 'memory_purged'
```

Migration 35 (#1051; PostgreSQL and MariaDB main step 11) keeps a record until each person it names has seen it:

```sql
ALTER TABLE chat_admin_reads ADD COLUMN people TEXT NOT NULL DEFAULT '[]';   -- the people the record is owed to: a JSON list of folded names
ALTER TABLE chat_admin_reads ADD COLUMN seen TEXT NOT NULL DEFAULT '[]';     -- the ones of those who have seen it: a JSON list of folded names. Dropped by migration 58
```

A row made before migration 35 owes nobody, so retention treats it as before. General's rows owe nobody either.

An Admin's read of a request's words (#1389, no migration) is a row of kind `read` on the thread `request:<owner id>:<request id>`: one row for every confirmed
read, never merged, with JSON in `detail` naming what was read (names and session ids, never the words). It is owed to the owner like any other, and is seen one
row at a time.

Migration 44 (#1061; PostgreSQL and MariaDB main step 20) finds a person's unseen records without reading every record. `chat_admin_owed` holds one row for each person a record is owed to and has not seen it, and it is the only place that says so: `chat_admin_reads.seen` is no longer written, and `people` stays as the list the record was made with.

```sql
CREATE TABLE chat_admin_owed (   -- changed by migration 57: person_id replaces person_key in the key
  person_key TEXT NOT NULL,       -- the person, folded
  thread TEXT NOT NULL, admin_key TEXT NOT NULL, started_at INTEGER NOT NULL,   -- the record (chat_admin_reads' key)
  PRIMARY KEY (person_key, thread, admin_key, started_at)
);
CREATE INDEX chat_admin_owed_record ON chat_admin_owed(thread, admin_key, started_at);
```

A person's overview reads their rows by the key's first column. A row is added when a record is written for the person, and removed when the person sees the thread, when the person is deleted, and 90 days after the record was last read (the record is then no longer owed to anyone who had not seen it, and retention removes it). The records an older database holds are filled into the table once, from `people` and `seen`, because a JSON list cannot be split the same way on every database (the store did this at its first use, and migration 57 does it now).

Migration 45 (#1035; PostgreSQL and MariaDB main step 21) adds public channels beside General. The audience is still the table ([DECISIONS 61](../../decisions/61-chat-keeps-each-audience-in-its-own-table-and-a-person-may-write-to.md), amended by [69](../../decisions/69-public-channels-are-a-catalogue-inside-the-public-audience.md)): a public channel's messages stay in `public_messages`, now keyed by channel, and there is no `visibility` column. General is the built-in key `general` and is not a row of `public_channels`.

```sql
ALTER TABLE public_messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'general';   -- every message already there is General's
CREATE INDEX public_messages_in_channel ON public_messages(channel, created_at, seq);
CREATE TABLE public_channels (   -- the channels beside General: a catalogue, never any message text
  name TEXT PRIMARY KEY,         -- the channel's key and id: a lowercase slug, ^[a-z0-9][a-z0-9-]{0,39}$, never changed. `general` and `group` are reserved
  description TEXT NOT NULL DEFAULT '',   -- at most 280 characters
  link_kind TEXT, link_ref TEXT, -- 'issue', 'milestone' or 'project' and its reference (at most 100 characters), or NULL for a channel about any other topic
  link_key TEXT UNIQUE,          -- the folded `<kind>:<reference>` (an issue's `#12` and `12` are one), so one link has one channel; NULL for no link, which never collides
  created_by TEXT NOT NULL,      -- the opener's folded name; '' once that person is deleted, so a new person of the same name does not inherit it
  created_by_name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
```

At most 50 channels are kept beside General, and the limit is checked in the same step as the insert so two at once cannot pass it. A name is folded to lowercase before it is checked and compared without case.
Deleting a person clears `created_by_id` (migration 51) of the channels they opened, and `created_by_name` stays as the text shown, and leaves the channels and their messages. Removing a channel deletes it and every message in it in one step, then the pause and disconnect flags, the read counts and the Admin's records that belonged to it.
A page of a public channel orders by `created_at, seq` like every other. The retention days apply to a public channel's messages as they do to General's.

Migration 46 (#1269; PostgreSQL and MariaDB main step 22) lets a person edit and delete their own Chat messages. The same three columns go on `group_messages`, `public_messages` and `peer_messages`:

```sql
ALTER TABLE group_messages ADD COLUMN edited_at INTEGER;    -- when the text last changed; NULL if it never did
ALTER TABLE group_messages ADD COLUMN deleted_at INTEGER;   -- when the author deleted it; NULL while it shows
ALTER TABLE group_messages ADD COLUMN author_id INTEGER;    -- the writer's people.id; NULL for an agent's or a reporter's message
-- the same three columns on public_messages and peer_messages
```

`author_id` has no foreign key, so a message kept after its person is deleted names nobody and no one can match it. Who may change a message is decided by this id and never by the name. The migration gives each message already stored the id of the person whose current name matches its author, and a message whose author has no current person keeps NULL and cannot be changed. A deleted message stays as a tombstone: its row keeps its id, place, author and links, its `text` is `''`, its mentions are `[]` and `deleted_at` is set, so a page and its cursor do not move. A message is locked, and neither edited nor deleted, once Podium has sent it to an agent: in a channel, when any mention of an agent is `waiting`, `working` or `done`; in a Direct Message, when its state is `queued`, `handed` or `delivered`, or when its owner has approved it and it is `ready` for the agent to fetch. A mention of a person never locks. A mention that waits for another person's approval records `copyId`, the id of its Direct Message copy, inside `mentions_json`, so a change reaches the copy too. A message to two agents in a conversation is two rows, and a change is made to both in one step.

Migration 47 (#1278; PostgreSQL and MariaDB main step 23) adds the conversations of people, a fourth audience beside General, My group and `peer_messages` ([DECISIONS 74](../../decisions/74-a-direct-message-is-a-conversation-of-two-or-more-people-and-an-admin-cannot-read-one-without-an-agent-in-it.md)). It is never copied into, merged with or returned together with any of them:

```sql
CREATE TABLE conversations (id TEXT PRIMARY KEY, created_by INTEGER, created_at INTEGER NOT NULL, members_key TEXT NOT NULL);
  -- members_key: a hash of the sorted kind:ref of the members who are in it now, so the conversation of a set of members is found (an index, not a unique key)
CREATE TABLE conversation_members (conversation_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL, added_by INTEGER,
  joined_at INTEGER NOT NULL, left_at INTEGER, PRIMARY KEY (conversation_id, member_kind, member_ref));
  -- member_kind person | agent; member_ref the person's people.id or the agent's session id
CREATE TABLE conversation_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, author_kind TEXT NOT NULL, author_ref TEXT NOT NULL, author_name TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, reply_to TEXT, seq INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER, author_id INTEGER, handed_at INTEGER);
  -- handed_at: when Podium handed it to an agent of the conversation; a handed message can no longer be edited or deleted
CREATE INDEX conversations_members ON conversations(members_key);
CREATE INDEX conversation_messages_page ON conversation_messages(conversation_id, created_at, seq);
CREATE INDEX conversation_members_ref ON conversation_members(member_kind, member_ref);
```

A person's counts for a conversation are kept like a channel's, under the thread `convo:<id>`, and so are an Admin's records of a conversation with an agent in it. A page orders by `created_at, seq` like every other. A conversation has no Admin read, so it has no `chat_admin_reads` row while no agent is a member. The retention days apply to its messages as they do to a channel's. Deleting a person removes their membership and a conversation left with no person is deleted with its messages.

Migration 53 (#1282; PostgreSQL and MariaDB main step 29) keeps who a message of a conversation was for and what became of it for each agent it was handed to:

```sql
CREATE TABLE conversation_deliveries (conversation_id TEXT NOT NULL, message_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL,
  named INTEGER NOT NULL, state TEXT, state_at INTEGER, PRIMARY KEY (conversation_id, message_id, member_kind, member_ref));
  -- named: 1 for a member the writer addressed with an @, 0 for an agent that took a message sent to everyone
  -- state: an agent's queued, delivered or dropped (it moves once, from queued); NULL for a person, who is told by the unread count
```

A message with no row was sent to everyone before this existed, or had no agent to hand it to, and keeps no delivery line. A message's rows are written in the step that stores the message, and are removed with it by retention and with its conversation.

Migration 54 (#1296; PostgreSQL and MariaDB main step 30) keeps each fact of the chat and peer tables in one place. The columns and indexes below are gone, because nothing read them or they held what another column holds:

```sql
DROP INDEX group_messages_channel;                      -- built on owner and group_id; no query used it
ALTER TABLE group_messages DROP COLUMN owner;           -- the id's key (#<people.id>) beside owner_id
ALTER TABLE group_messages DROP COLUMN group_id;        -- the same value again
ALTER TABLE public_channels DROP COLUMN created_by;     -- always '' beside created_by_id and created_by_name
ALTER TABLE peer_messages DROP COLUMN handed;           -- what `state` says
DROP INDEX peer_requests_owner;                         -- no query used it
ALTER TABLE conversations DROP COLUMN created_by;       -- the other members' added_by records who opened it
ALTER TABLE group_messages DROP COLUMN updated_at;      -- and on public_messages and conversation_messages
```

`updated_at` of a message is the newest of its `created_at`, `edited_at`, `deleted_at` and the `stateAt` of its mentions, because a post, an edit, a delete and a mention changing state are the only things that stamp a message. The store works it out when it reads the message, and the field `updatedAt` of the routes carries that value.

What the upgrade costs and frees: a new database gets the full saving, and an existing one stops growing into the dropped columns at once. SQLite's file does not shrink at the migration and can grow while `group_messages` is made again (about that table's size plus its indexes, so the disk needs that much free space plus the WAL); the freed pages go to the free list and new rows reuse them, and it shrinks only after a `VACUUM`, and the app never vacuums the main database. On PostgreSQL the `DROP COLUMN`s only change the catalog, and the space comes back on `VACUUM FULL`. On MariaDB each `ALTER TABLE` rebuilds its table, and step 30 does that once for each table.

Migration 55 (#1296; PostgreSQL and MariaDB main step 31) keeps a person's counts in a thread by the person's id and the thread alone:

```sql
CREATE TABLE chat_read_state (person_id INTEGER NOT NULL, thread TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, mentions INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (person_id, thread));
CREATE INDEX chat_read_state_thread ON chat_read_state(thread);
```

The name key `person`, the second index on the same two columns (`chat_read_state_person`), `last_read` and `updated_at` are gone. Nothing read the last-read cursor and no route returned it, so the maintainer approved dropping it: `POST /chat/read` still checks `upTo` and no longer keeps it. A row at zero says what no row says, so reading a thread deletes the row, and the upgrade drops the rows at zero and the rows of no person (`person_id` NULL, which nothing could read or clear); every count that is not zero is kept.

Migrations 56 to 58 (#1296; PostgreSQL and MariaDB main steps 32 to 34) keep a delivery by its message, and an Admin record's owed rows by the person's id:

```sql
CREATE TABLE conversation_deliveries (message_id TEXT NOT NULL, member_kind TEXT NOT NULL, member_ref TEXT NOT NULL, member_name TEXT NOT NULL,
  named INTEGER NOT NULL, state TEXT, state_at INTEGER, PRIMARY KEY (message_id, member_kind, member_ref));   -- 56: conversation_id is gone
CREATE TABLE chat_admin_owed (person_id INTEGER NOT NULL, thread TEXT NOT NULL, admin_key TEXT NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, thread, admin_key, started_at));                                                   -- 57: person_key and chat_admin_owed_person are gone
CREATE INDEX chat_admin_owed_record ON chat_admin_owed(thread, admin_key, started_at);
ALTER TABLE chat_admin_reads DROP COLUMN seen;                                                               -- 58
ALTER TABLE chat_admin_reads ADD COLUMN detail TEXT NOT NULL DEFAULT '';                                  -- 62 (#1328): the words after the Admin's name for a stop on a person's links or a public channel they opened; a reporter or a channel name, never any message text
```

## Chat pins (#1036)

A pin marks one message of any Chat audience ([DECISIONS 91](../../decisions/91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)). The tables are migration 85 (PostgreSQL and MariaDB step 60), above, and the store is `ChatPinsApi` (`Storage.chat.pins`).

- **`chat_pins`** is one row for each pinned message, keyed by the message id, which is unique across the audiences, so one table serves General, the public channels, My group, the group channels, the conversations of people and the Direct Messages. `thread` is the read-state key of its conversation (`public`, `public:<name>`, `group:<id>`, `gch:<id>`, `convo:<id>` or `dm:<a>|<b>`). `pinned_by_id` is the person's id (bound by id, never by name) and `pinned_by_name` the name as it was then; `seq` is the insertion number (`MAX(seq) + 1`), so two pins made at one time list in the same order on every database (newest `pinned_at` first, then the later `seq`).
- **The store never reads a message.** Who may pin, unpin or see a pin is checked by the server first, against the audience's own store, so a pin route of one audience cannot answer about another's message.
- **What a pin keeps.** A pinned message is skipped by every age sweep of Chat (General, the public channels, every group, every group channel, the conversations of people, and the messages of a link past the Admin's period) and by **Remove all messages**, which leaves the pinned messages with their pins. Its author cannot delete it (`409` `pinned`, "This message is pinned, so it is a memory and cannot be removed. Unpin it first.") and can still edit it. Once unpinned, it gets a fresh retention period counted from the unpin (#1515): `chat_unpins` holds when each message was last unpinned, every age sweep keeps a message unpinned after its cutoff, and the hourly run drops a record older than 400 days, longer than any period counts.
- **What removes a pin.** An unpin. Removing a public channel, deleting a conversation or a Direct Message, the last person leaving a conversation (or being deleted from it), and the hidden Direct Message sweep ([7.5](07-05-lifecycle-timers.md)) remove the messages and their pins in the same step. Removing a public channel also removes the notices of its pins.
- **`chat_pin_notices`** is one row for each pin removed that someone is told of, written in the same transaction as the unpin: the thread and message, who removed it (`by_id`, `by_name`), `by_admin`, and `person_id`, the person named (the pinner, when an Admin removed someone else's pin; NULL otherwise). It never holds a message's text. A shared conversation (a channel, a group channel, a conversation of people) is told through one row, not one for each reader: the server works out who can read the thread when it lists a person's notices, and the person named is shown it wherever it was. A person's own unpin in their own My group or Direct Message writes no row.
- **`chat_pin_notice_acks`** is each person's acknowledgement of a notice, `(notice_id, person_id)`. A notice is listed for 7 days, and the hourly run deletes the older ones with their acknowledgements.
- **No foreign key.** A pin and a notice name people by id, which is never reused, and outlive them as the messages do.
- **The memory a pin holds (#1515, [13.2](../13-the-brain/13-02-the-memory.md#132-a-memory-made-from-a-pin)).** `chat_pins.memory_id` is the memory the pin made, `request_id` the request it waits on (a channel pin to a project its pinner does not maintain), and `shared` whether the conversation's members read it. On the memory, `brain_memories.pin_message` is the message whose pin holds it (NULL when nothing pins it, so it may be trashed and purged again), `share_thread` the conversation whose members read it, and `source_message`, `source_thread`, `source_at` and `source_removed_at` where it came from and when its chat went. `chat_pin_notices.kind` says what a notice is about: `removed`, `released`, `request-ended` or `assigned`. A removal that drops pins holding a memory or a request first writes each to `chat_pin_releases`, in the same step; the hourly run marks each memory chat removed, tells its pinner and deletes the row.
- **The reporter callout** for a pin an Admin removed is a stop of kind `pin_removed` on the person's `act:<id>` record (`chat_admin_reads` and `chat_admin_owed`, #1328), recorded before the pin is removed, so it is owed until they have seen it, as the other stops are.

## Threads (#1608)

A thread is the replies to one message of a Chat audience, the root. A reply keeps the id of its root in `thread_of` (migration 91, above), in the table of its own audience: `public_messages` (General and the public channels), `group_messages` (My group), `gchannel_messages` (a group channel), `conversation_messages` and `peer_messages` (a Direct Message). The stores in `types.ts` keep the reads of the main chat and of a thread apart.

- **A reply is not on the page.** `page`, and the counts that say how many messages a chat holds (`count`, `counts`, a conversation's `messages`, a Direct Message's `messages` in its summary), read only the rows whose `thread_of` is NULL. `getMessage` returns any row, with its `threadOf`.
- **`threadPage(root, { before, limit })`** returns the replies of one root, oldest first within the page and the newest page first, with the cursor of `page` (strictly older than it, so a removed row cannot break it; a cursor the server did not give out throws), and `total`, every reply of the root. A group channel's takes the reader as `page` does and answers null for a person who is not a member, and a Direct Message's takes the owner and the pair and answers an empty page for a pair the owner does not own.
- **`replyCounts(roots)`** is one grouped read: for each root that has a reply, its count and the time of the newest reply. A root with none is absent.
- **The store stores.** It does not check that `thread_of` names a message, that the root is itself a root (a thread is one level deep), or that it is in the same channel or conversation: the server checks that before it posts. `thread_of` is a different thing from `reply_to`, which quotes another message and shows as a reply row; a message may carry both.
- **Retention.** A reply is kept by every age sweep and by **Remove all messages** while its root is pinned, and for the fresh period after its root is unpinned (a thread is pinned by its root, [Chat pins](#chat-pins-1036)); a pin on the reply itself keeps it too. A reply whose root a sweep removed is removed with it, so none is left with no root, unless the reply is pinned or was itself unpinned within the period. Deleting a root (a tombstone) keeps its replies and the thread still reads under it. Removing a channel, a conversation or a person removes the replies with the rest.
- **A Direct Message to two agents** is stored as one row for each agent. Every row carries the same `thread_of`, and two rows merge into one message only when they are in the same thread (or both in the main conversation), so an edit or a delete reaches the rows of that message and no other.

## Group channels (#1391)

A group channel is a private channel for an Admin group of two or more people ([DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md)), and a fifth audience in Chat. It is not a row of `group_messages` (My group, one person's), not a key of `public_messages`, and not in the conversation tables of #1278 (they merge with Direct Messages, delete a conversation that has no person left and cap members at 50). It has its own tables, which do not use the `group_*` prefix, so a reader of the schema cannot mistake it for My group; #1486 gives their names and columns, in every adapter, with a `contract.ts` case.

- **Its key** is the id of its group (#1486): `gchannels.id` is `groups.id`, with no foreign key, and `gchannel_messages` and `gchannel_agents` name it as `channel_id`. Deleting a group archives the group and its channel together (`groups.archived_at`, `gchannels.archived_at`), so deleting a group cannot delete its history, and `unarchiveGroup` restores both. Access is worked out from current membership (`person_groups`, not revoked) when the channel is read, and not stored as a copy of it.
- **Its columns** (migration 70; PostgreSQL and MariaDB step 45). `groups` gains `archived_at` (INTEGER, NULL while live) and, with #1496, `deleted_at`. `gchannels`: `id` (primary key, the group's), `name`, `created_at`, `archived_at`, `archived_by_id`, `archived_by_name`, `unarchived_at`, `unarchived_by_id`, `unarchived_by_name`. `gchannel_messages` has the columns of `public_messages` with `channel_id` in place of the channel key (`id`, `channel_id`, `author_kind`, `author_ref`, `author_name`, `text`, `created_at`, `issue`, `project`, `milestone`, `reply_to`, `mentions_json`, `seq`, `author_id`, `edited_at`, `deleted_at`), indexed by (`channel_id`, `created_at`, `seq`), `created_at` and `seq`. `gchannel_agents`: `channel_id`, `session_id`, `owner_id`, `added_at`, primary key (`channel_id`, `session_id`), indexed by `owner_id`.
- **A membership change** is the permanent line in the channel and is read from `group_changes` below, written in the same transaction as the change and never swept. So are the archive, the unarchive and a rename (#1487): a rename writes one row with `action` `renamed`, no person (`person_id` 0), the Admin who made it, and both names in `group_name` as `<old> <new>` (a group name has no space), and the channel shows it as "<Admin> renamed this group from <old> to <new>". A rename to the name the group already has writes none. The rename and its line are one transaction. Revoking a person writes a `revoked` line, and restoring one (a certificate reissued, or a new token, which lifts the revocation) a `restored` line, in every live group of theirs, even one with fewer than two members (the line waits for the channel); a group that is archived writes none (#1488). The Admin's history of memberships (`membershipChanges`) still lists only `added` and `removed`.
- **Who is told** of a line is stored with it, in the same transaction, in `group_change_told` (migration 72; PostgreSQL and MariaDB step 47), by the change's id and the person's id and never a name: `change_id`, `group_id`, `person_id`, `kind`, `acked_at` (null until the person acknowledges), primary key (`change_id`, `person_id`), indexed by `person_id`, with no foreign key, as `group_changes` has none. The kind is `member` (a current member of the channel at that moment, not the person who acted and never a revoked person), `removed` (the person who was removed or revoked: their notice is critical, and acknowledging it is only their closing it), or `admin` (an Admin who is not a member, told of an archive or an unarchive; every current member is told of those too). The severity is not stored: it is `info` for a person added or restored, `warning` for someone else removed or revoked and for an archive and an unarchive, and `critical` for the person removed. A group with fewer than two members has no channel and tells nobody, and a change to an archived group writes no line and tells nobody. The upgrade makes the table empty, so nothing an older database holds is owed. A deleted person's rows are removed with them. `people.groupNoticesOwed(personId)` reads what a person is owed, oldest first (by time, then by change), and `people.acknowledgeGroupNotice(changeId, personId)` acknowledges one.
- **Names** follow the channel naming format and share one list with the public channels' names (7.7). An archived channel is renamed `<name>-<archiveEpoch>` and is never removed by retention; after an unarchive, a message goes only once it is older than `retainDays` and `gchannels.unarchived_at` is at least `retainDays` ago (#1494). Data binds to ids (DECISIONS 77), and spend reports gain a group id (#1505).
- **A group of fewer than two** has no channel, except Administrators, whose channel always exists. Only current members count (a revoked person does not): the channel is made when a second current member joins, or a revoked person is restored and the group then has two (#1486). The upgrade gives a channel to each group with two current members, and (migration 73; PostgreSQL and MariaDB step 48, #1493) to the group the `built_in` flag marks, with the group's id, its name and its creation time, whatever the number of Admins in it; a first start gets it the same way, and `ensureChannel` makes it too, so the flagged group never lacks one. Nothing archives, deletes or renames it, so it is never in Admin > Archived channels, and its members are the Admins in the group, who read it as members.
- **Permanently deleting an archived group channel** (#1496; migration 74, PostgreSQL and MariaDB step 49) acts on an ARCHIVED group and its channel together, which share one id (a group with no channel is archived and deleted the same way). A named Admin (never the admin secret) asks, and asking is their approval; every Admin named at that moment is asked, as a snapshot, and must approve. An Admin who is deleted, revoked or taken out of Administrators later no longer counts, and one made an Admin later is not asked. One refusal ends the request, and a request lapses seven days after it was asked. An Admin who is the only one deletes at once. Only the Admin who asked can cancel it, which clears it and tells no one. The tables are new, with no foreign key: `channel_delete_requests` (`group_id` primary key, `requested_at`, `requested_by_id`, `requested_by_name`, `expires_at`, `state` `open`, `refused` or `expired`, `ended_at`, `ended_by_id`, `ended_by_name`, `admins_at_start`; one row for each group, and an ended request stays until a new one replaces it or the group is unarchived, and an open one blocks an unarchive) and `channel_delete_answers` (`group_id`, `person_id`, `person_name`, `answer` `approved` or `pending`, `answered_at`; primary key (`group_id`, `person_id`), indexed by `person_id`). `groups.deleted_at` is set when the delete has run, and `group_changes.detail` (null otherwise) holds the counts and lapse date of a notice as JSON, never a name or text. The events are `group_changes` rows with no person and the actions `delete_requested`, `delete_approved`, `delete_refused`, `delete_expired` and `deleted`: they are not channel lines, they are told to every named Admin but the one who acted and to no member of the channel, and they survive the delete (the Admin log is the caller's). The delete is one transaction, by the group's id: it removes the channel's messages, agents, read counts, Admin-read records and flags (`chat.flag.gch:<id>:global` and `...:person:<id>`), the channel's lines in `group_changes` and their acknowledgements, the memberships, the project assignments, the channel row, the group's rows of `group_renames`, and the request and its answers; it rewrites the group's name in `usage_daily`, `person_sessions_daily`, `person_places_daily` (the rows and their numbers stay) and `project_changes` to `(deleted group <id>)`, and renames the group row to the same, which no group can have, so the id is never given out again and nothing lists, finds or unarchives it. The name the group was archived under stays only in the notices of the delete's events, which only Admins are told, and in the Admin log.

## Several groups per person (#1390)

Migration 63 (PostgreSQL and MariaDB main step 38) lets a person be in any number of groups. `people.group_id` is gone, so a membership is kept in one place:

```sql
CREATE TABLE person_groups (
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL, PRIMARY KEY (person_id, group_id)
);
CREATE INDEX person_groups_group ON person_groups(group_id, person_id);
CREATE TABLE group_changes (   -- every membership added or removed
  id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, person_id INTEGER NOT NULL, group_id INTEGER NOT NULL, group_name TEXT NOT NULL,
  action TEXT NOT NULL,        -- 'added', 'removed', 'revoked' or 'restored' (#1488); with no person (`person_id` 0) 'archived', 'unarchived' (#1486), 'renamed' (#1487, `group_name` is `<old> <new>`), or 'delete_requested', 'delete_approved', 'delete_refused', 'delete_expired' or 'deleted' (#1496)
  by_id INTEGER, by_name TEXT NOT NULL,  -- the Admin: their people.id (NULL for the admin secret) and the name the server gave them
  detail TEXT                  -- 74 (#1496): the counts and lapse date of a delete notice, as JSON; NULL for every other row; never a name or text
);
```

- **The upgrade** makes a membership for each person who had a group, with the person's `created_at` as `added_at` (no time of joining was
  kept, and this one is earlier than any added later). It records no change.
- **The one group.** A person in several groups has their spend counted once, in the group they have been in longest
  (DECISIONS 89). Every figure that needs one group per person (spend, the reports and the daily rollups) uses that group: the earliest
  `added_at`, and the lower group id when two are the same, as for a person created in several.
  Each adapter defines it once (`mainGroup.ts`), as a subquery and never a join, so a person in several groups is counted once. The daily
  rows already stored keep the group name they were written with. The wall's people and group view is the one place that lists a
  person under every group that is not archived (#1491): `allGroupsOfOwners` returns each as `{ id, name }` in that same order, so its
  first is the one group, and the wall's totals still come from the one group.
- **The record** has no foreign key, so it outlives the person and the group. A change is recorded when one membership is added or removed,
  when a person is created in groups, and for each membership that ends because the group or the person is deleted. Nothing purges it.
- A person is an Administrator when any of their groups is the built-in group and their token is not revoked.

## Group names (#1504)

Migration 69 (PostgreSQL and MariaDB main step 44) gives a group's name the format of a public channel's ([7.7](07-07-hardening.md)) and makes the built-in group a flag, not a name:

```sql
ALTER TABLE groups ADD COLUMN built_in INTEGER NOT NULL DEFAULT 0;      -- 1 for the built-in group: the one that opens Admin
UPDATE groups SET built_in = 1 WHERE name_lower = 'administrators';     -- the only place the name is read; nothing reads it afterwards
CREATE TABLE group_renames (   -- each group the upgrade renamed, kept
  seq INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, group_id INTEGER NOT NULL, old_name TEXT NOT NULL, new_name TEXT NOT NULL   -- no foreign key
);
```

- **The upgrade** renames the built-in group `administrators` and each other group that does not already fit and is free: lowercase, a space to a hyphen, any other character dropped, cut to 40, and a number (`-2` and up, the whole name kept within 40) when another group or a public channel has the name. It writes one `group_renames` row and one Admin log row (`group_renamed`, source `upgrade`) for each, and Admin > Groups lists them. A new server (no person and no group but the built-in one) is renamed with no record.
- **A name** is checked on create and rename as a public channel's is, and a group and a public channel cannot share one (`createGroup`, `renameGroup` and a public channel's create). `renameGroup` refuses the built-in group.

A delivery's conversation was its message's conversation said again, and a key that began with it left the retention delete no way in but a scan of every delivery. A conversation's deliveries are now those of its messages, and a store call that names a message in another conversation finds nothing, as before. `chat_admin_owed.person_key` was the older name key and said the id again, and its person index duplicated the key's first columns; a row that names no person (`person_id` NULL) is not kept, because nothing can see it and step 51 had already removed such rows. `chat_admin_reads.seen` held `[]` for every record made since `chat_admin_owed` was made, because a record is seen when its owed row is deleted, so the owed table was filled once from the lists an older record holds (step 57, in code, as the store did before) and the column goes after it (step 58). `people` stays: deleting a person decides from it whether a record other people had seen is kept, and no Admin notice, record line or Admin log row changes.

Migrations 56, 57 and 59 also lay three SQLite tables out without a `rowid` (`conversation_deliveries`, `chat_admin_owed`, `chat_read_state`), as the Activity history's `loops` table already was. That is how SQLite stores a row, not a table, column, index or key, so PostgreSQL and MariaDB have no step for it: MariaDB's InnoDB keeps a row once in its primary key, and PostgreSQL keeps a key beside its row and has no layout that stores it once. Each is declared in `server/src/storage/sqlite/contractAdapter.ts` with the contract case that holds the data the same, and `adapters.test.ts` reads each adapter's layouts back from its database ([DECISIONS 78](../../decisions/78-an-adapter-may-differ-in-physical-layout-when-the-difference-is-declared-and-checked.md)). On 100,000 messages with two deliveries each (200,000 delivery rows) the table and its key went from 59.1 MB to 24.1 MB; per 100,000 rows `chat_admin_owed` went from 22.3 MB to 14.4 MB and `chat_read_state` from 15.5 MB to 9.9 MB.

Migration 60 (#1296; PostgreSQL and MariaDB main step 35) adds six indexes, because two reads scanned a table:

```sql
CREATE INDEX peer_messages_counter ON peer_messages(seq);               -- and group_messages, public_messages, conversation_messages and peer_requests, each `<table>_counter`
CREATE INDEX peer_messages_owner ON peer_messages(owner_id, sent_at, seq);
```

Every insert into those five tables numbers its row with `SELECT COALESCE(MAX(seq), 0) + 1` over the table, and no index began with `seq`, so each insert read a whole index (5 to 8 ms at 300,000 rows on SQLite, 15 to 41 ms on PostgreSQL and 28 to 33 ms on MariaDB, and growing with the table). With an index on `seq` the database reads its last entry, and an insert costs the same at any size (under 0.2 ms on SQLite). `peer_messages` was read by `owner_id` with no index on it (`conversations`, `ownerConversations` and the lookup of an ended agent's name), which scanned every person's messages. The index is `(owner_id, sent_at, seq)`, the order those reads sort in, and not `owner_id` alone, because on MariaDB an index on `owner_id` alone loses to the `seq` index for the lookup of an agent that has no message (it sorts and stops at the first match): at 300,000 messages of 50 owners that lookup took about 1,050 ms with the narrow index and takes about 4.7 ms with this one. On PostgreSQL the wider index buys nothing once the table has statistics, which autovacuum keeps (a narrow index and this one both answer in about 2 ms); before the first `ANALYZE` the narrow index loses there too (22 ms against 1.6 ms). It costs about 33 bytes a row more than the narrow one on PostgreSQL (41 against 7), and it is one definition because every adapter has to have the same index and MariaDB needs this one. With 50 owners `conversations` went from 34 to 10.5 ms on SQLite, from 31 to 11 ms on PostgreSQL and from 591 to 17 ms on MariaDB, and `ownerConversations` from 40 to 11 ms on SQLite and 31 to 11 ms on PostgreSQL. On MariaDB `ownerConversations` still scans the table when each person holds a fiftieth of it, because its `OR` makes the planner choose a scan, and an index of any shape did not change that; with 500 owners it reads the index (479 to 2.6 ms). When one person holds a fifth of the table no index helps, and the table is read in full.

The indexes cost space on every insert too, measured on 300,000 `peer_messages` with 28-character ids. Each `seq` index takes about 12 bytes a row on SQLite, 23 on PostgreSQL and 51 on MariaDB, and `peer_messages_owner` takes 21, 41 and 69 (an InnoDB index entry carries the row's primary key, so MariaDB's figure grows with the id's length; PostgreSQL stores a repeated owner once, which a narrow index would use to cost 7). That is 2.1, 4.1 and 6.9 MB for 100,000 messages for the owner index.

A step that builds an index needs the table read once. On PostgreSQL `CREATE INDEX` blocks writes to the table while it builds, about 0.1 s for each million rows, and on MariaDB it builds online. The server serves nothing until the migration steps finish, which took 0.3 s on SQLite, 0.6 s on PostgreSQL and 1.1 s on MariaDB for 100,000 messages with 200,000 deliveries, steps 56 to 60 and 32 to 35 together.

What the upgrade costs: SQLite migrations 56, 57 and 59 each make their table again and copy its rows, so the file can grow by about the size of the biggest table (the deliveries) plus the WAL while they run, and it shrinks only after a `VACUUM`, which the app never runs on the main database. Migration 60 reads each of its tables once to build an index and adds the space above. On PostgreSQL steps 32 and 33 rewrite their tables' keys and indexes and the column drops only change the catalog, and step 35 builds six indexes. On MariaDB each `ALTER TABLE` in steps 32 to 34 rebuilds its table, once for each table, and step 35 builds six indexes.

Migration 61 (#1296; PostgreSQL and MariaDB main step 36) keys an owner's defaults by the person's id and nothing else:

```sql
CREATE TABLE peer_owner_settings (owner_id INTEGER PRIMARY KEY, trust INTEGER NOT NULL DEFAULT 0, on_request TEXT NOT NULL DEFAULT 'ask', new_send TEXT NOT NULL DEFAULT 'ask', limits_json TEXT);
```

`owner_lower`, the key, held the folded name until migration 50 and the person's id as text after it, so the id was stored three times: in the key, in `owner_id` and in `peer_owner_settings_owner_id`. Every read, the write and the delete of a person already went by `owner_id`, and nothing read the key. A row with no `owner_id` is dropped, because nothing can read it and the step that gave the rows their ids had already dropped every one that was not provably a person's. The rows of an `owner_id` that more than one row holds are dropped too, so that person has the server's defaults: no code writes two, and nothing says which one is theirs.

What the upgrade costs: the table has one row for each person, so the step is fast. For 1,000 rows it took 1.3 ms on SQLite, 2 ms on PostgreSQL and 7 ms on MariaDB. SQLite makes the table again and copies its rows, and after a `VACUUM` the table and its indexes went from 94 KB to 53 KB (a database of 10 people, from 12 KB to 4 KB); the file does not shrink by itself. PostgreSQL drops the column and the index and builds the key, and its table with its indexes went from 221 KB to 172 KB. MariaDB does the key, the index and the column in one `ALTER TABLE`, which rebuilds the table once, and it went from 180 KB to 98 KB. A step that stopped half way on MariaDB runs again: its delete reads only `owner_id`, and its `ALTER TABLE` finds the key, the index and the column as it left them.

Migration 48 (#1284; PostgreSQL and MariaDB main step 24) gives every agent an id the server assigns and never reuses:

```sql
CREATE TABLE agent_ids (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE);
  -- the key is an auto-increment: a number is never handed out twice, even after its session is deleted
ALTER TABLE peer_messages ADD COLUMN from_agent INTEGER;   -- the agent that wrote it; NULL for a person's end
ALTER TABLE peer_messages ADD COLUMN to_agent INTEGER;     -- the agent it was aimed at; NULL for a person's end
```

One session has one id, and a new session (a `/clear` makes one) gets a new id whatever name it takes, so an id never reaches a later agent that took an earlier one's name. `agent_ids` has no foreign key and its rows are never removed. The sessions that exist are given ids in the order they started, and each stored message the ids of its two sessions; a message whose session is gone keeps NULL, so it is never matched to a newcomer. No two live agents of one owner hold the same name: the later one is shown as "Name 2" and takes its own name back once it is free ([7.1](07-01-endpoints.md)).

Migration 49 (#1284; PostgreSQL and MariaDB main step 25) binds a session and a reporter to a person by id, never by name ([DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md) gives the rule and its two limits):

```sql
ALTER TABLE sessions ADD COLUMN owner_id INTEGER;    -- the owner's people.id; NULL for the admin secret's sessions and for one whose person was deleted
ALTER TABLE reporters ADD COLUMN owner_id INTEGER;   -- the same for a reporter
```

`owner_id` has no foreign key, and a `people.id` is never reused, so a session or reporter kept after its person is deleted names nobody and a new person who takes the name owns none of it. `owner` stays as the display text. Who owns a session or a reporter (who may answer it, delete it, read its asks, activity and recording as its owner, or sees it in My reporters) is decided by `owner_id` and never by `owner`; a row with no `owner_id` is nobody's, and only an Admin reaches it. A report from a person's token writes that person's id, and a session already owned by another id, or by nobody, is refused (`OwnerConflict`). The migration gives each row already stored the id of the person whose folded name matches its `owner` (`fillOwnerIds`, in code because SQL cannot fold a name as `nameKey` does) and leaves the others without one; deleting a person sets `owner_id` to NULL on their sessions and reporters in the same step. A person is only given the rows written after they existed (`people.created_at` is not after the row's `started_at` or `first_seen_at`), because an older server kept a deleted person's sessions and reporters as name text and a newcomer who took the name must not be handed them; such a row stays without an id.

Migration 50 (#1284; PostgreSQL and MariaDB main step 26) binds the peer-messaging tables to a person the same way:

```sql
ALTER TABLE peer_rights ADD COLUMN owner_id INTEGER;          -- the owner's people.id; NULL for a row whose owner matched no person
ALTER TABLE peer_requests ADD COLUMN owner_id INTEGER;        -- the same
ALTER TABLE peer_messages ADD COLUMN owner_id INTEGER;        -- the same
ALTER TABLE peer_owner_settings ADD COLUMN owner_id INTEGER;  -- the owner's defaults are found by it
```

The rights, requests, messages and owner defaults of a person are found by `owner_id`, never by `owner`, which stays as display text. A person's end of a link is `person:<people.id>`; the migration rewrites each stored `person:<name>` (in `from_key`, `to_key`, `from_session`, `to_session` and the link names) to `person:<id>` for a row written when the person existed (the row's `set_at`, `created_at` or `sent_at` is not before `people.created_at`), and to `person:gone:<name>` for an older row or when no person has the name, a key no live person's can equal (`fillPeerOwnerIds`, with the pure part in `storage/peerOwnerIds.ts`). `peer_owner_settings` kept the folded name as its primary key `owner_lower` and has no time column, so a row cannot be dated; the step wrote the id as text in that key (migration 61 keys the table by `owner_id` and drops `owner_lower`), and a row is kept only when it is provably the person's own: the name matches a person, that person owns a row written since they were made (in `sessions`, `reporters`, `peer_rights`, `peer_requests` or `peer_messages`, by `owner_id`), and no row of that name is older than the person, which would show that an earlier person held the name. Every other row is dropped and the person has the server's defaults, so a newcomer who takes a deleted person's name gets none of what the earlier person set, and a person with nothing of their own written yet starts from the defaults (`keepOwnerSettings`, #1292). A row gets its `owner_id` only when its person existed when it was written (`people.created_at` is not after its `set_at`, `created_at` or `sent_at`), so a newcomer who takes a deleted person's name is not handed that person's rights, requests or messages. The key rewrite reads every `person:<text>` as a name, an all-digit name included (a person called "42" is `person:<their id>`, never the person with id 42) and one that begins `gone:` included (a person called `gone:x` is `person:<their id>`, and an unmatched name `gone:y` is `person:gone:gone:y`, so a `gone:` name never collides with a key already rewritten), so it must run once on name-keyed data: it writes a mark in `settings` (`upgrade.peer_person_ids_done`) in the same transaction as the rewrite and does nothing when the mark is there, and, because no key is in the new form on the first run, it needs no exemption for one. That makes it safe when MariaDB, whose step is not one transaction with its version row, runs it again after a crash. Deleting a person removes their peer rows, their end of every link and their defaults by id. A reporter row that changes hands (a report for its key from another person's id, or from a person claiming a row with no id) first loses its links, rights, requests and session links, so a newcomer who takes a deleted person's name inherits none of them. The agent-facing address `person:<name>` still works: `replyToPerson` finds the person among those who wrote to that very session.

Migration 51 (#1284; PostgreSQL and MariaDB main step 27) binds Chat to a person by id, never by name, as migration 49 does for sessions and reporters:

```sql
ALTER TABLE group_messages ADD COLUMN owner_id INTEGER;       -- the group's person (people.id); NULL for a group whose name matched no person
ALTER TABLE chat_read_state ADD COLUMN person_id INTEGER;     -- whose counts these are
ALTER TABLE chat_admin_owed ADD COLUMN person_id INTEGER;     -- who is owed an Admin record
ALTER TABLE public_channels ADD COLUMN created_by_id INTEGER; -- who opened the channel; NULL once that person is deleted
```

None has a foreign key, and a `people.id` is never reused, so a person who takes a deleted person's name finds none of that person's group channel, read counts, owed Admin records or opened channels. The columns that held a name beside them (`group_messages.owner` and `.group_id`, `chat_read_state.person`, `chat_admin_owed.person_key`, `public_channels.created_by`) are dropped by migrations 54 to 57. The `people` and `seen` lists of an Admin record hold ids (`seen` until migration 58), and so do the person parts of the names `group:`, `list:` and `act:` (a thread) and the person end of a `dm:` thread (`person:<id>`, or `person:gone:<name>` for a name no person holds, as migration 50 writes it) and of the flag scopes `group:`, `public:person:` and `channel:<name>:person:` in `settings`. An Admin's record is kept under `#<id>` for an Admin who signed in as a person, and under the folded name for the admin secret. The step gives each row already stored the id of the person whose folded name it holds (`fillChatPersonIds`, in code because SQL cannot fold a name as `nameKey` does) and only when that person existed when the row was written: a row older than the person, or whose name matches no person, is left to nobody. The same check clears an author id that migration 46 gave a message older than the person it names. Every name in a thread name or flag scope is read as a name, an all-digit one included, as in migration 50, so the step runs once: it writes a mark in `settings` (`upgrade.chat_person_ids_done`) in the same transaction as its rewrite (on MariaDB the whole step is one transaction now) and does nothing when the mark is there. Deleting a person removes the group channel, counts, owed records and flags found by their id, and sets `created_by_id` to NULL on the channels they opened.

Migration 52 (#1284; PostgreSQL and MariaDB main step 28) binds the daily rows that name a person (`usage_daily`, `failures_daily`, `person_sessions_daily`, `skills_daily` and `person_places_daily`) to the person by id too:

```sql
-- on each of the five tables, shown for usage_daily
owner_id INTEGER NOT NULL DEFAULT 0,                 -- the owner's people.id; 0 is no person (the admin secret, or a person who was deleted)
PRIMARY KEY (day, owner_id, owner, model, project)   -- the key gains owner_id; the other four tables gain it the same way, before owner
```

`owner_id` has no foreign key, like the one on `sessions`. It is part of the key so that a person who was deleted and a new person of the same name keep their rows of one day apart, and it is `0` and not NULL because a key column cannot be NULL. `owner` stays as the display text. A row is a person's by its `owner_id`: My usage and the group a session is counted in go by the id, so a deleted person's spend is in the fleet's totals and in no person's or group's figures, and a new person of the same name has none of it. SQLite cannot change a key, so migration 52 makes each table again and copies its rows; PostgreSQL and MariaDB add the column and replace the key. Rows already stored are given the id of the person their owner name matches, only when the row's `day` is not before the day the person was made (a day before it is an earlier holder of the name, and a newcomer is not given that person's spend), and a row that matches nobody, or fails that check, keeps `0` and loses its `group_name`; deleting a person takes `group_name` off their rows the same way. The hourly rebuild writes each day's rows from the stored sessions with the session's `owner_id`, and `group_name` from the person that id names.

Migration 71 (#1505; PostgreSQL and MariaDB main step 46) binds the daily rows that name a group to the group by id, as migration 52 binds a person ([DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md) rule 13):

```sql
-- on usage_daily, person_sessions_daily and person_places_daily
group_id INTEGER NOT NULL DEFAULT 0     -- the groups.id of the person's one group when the row was made; 0 is no group. The key does not change
```

`group_id` has no foreign key, and a `groups.id` is never reused (SQLite `AUTOINCREMENT`, a PostgreSQL identity column and a MariaDB `AUTO_INCREMENT` column, none of which gives a number again; deleting a group archives it and removes no row, and a permanent delete of its archived channel (#1496) keeps the group row, renamed `(deleted group <id>)`, [7.2 group channels](#group-channels-1391)). `group_name` stays as the name kept with the row. A report shows a row's group by the name its id has now, so a rename moves no row, and an archived group shows as `<name>-<archiveEpoch>` as stored and by its original name again after an unarchive. A row with `group_id` `0` shows the name kept with it, and a row of a group whose channel was permanently deleted shows `(deleted group <id>)`, the name the delete rewrote it to (#1496). A new group that takes an old name has a new id and starts with none of the history. A rename, an archive or an unarchive changes no row; the hourly rebuild writes each day's rows with the id of the person's one group (the one `mainGroup` picks, so a person in two groups is one row, counted once, in the group they have been in longest), and deleting a person sets `group_id` to `0` with the group name. The upgrade gives each stored row the id of the group whose name is its `group_name` without regard to case, or else the group the upgrade to the channel format (migration 69) renamed from that name; a row that matches none keeps `0` and its text.

Migration 36 (#1113; PostgreSQL and MariaDB main step 12) keeps how long a closed session can be resumed:

```sql
ALTER TABLE sessions ADD COLUMN resume_window_days INTEGER;   -- the days the harness lets a person resume a closed session; NULL when no report has said (30 days apply)
```

It is read from the report's `resumeWindowDays` ([6.2](../06-reporter-protocol/06-02-the-report.md)) and decides how long a hidden Direct Message is kept ([7.5](07-05-lifecycle-timers.md)).

A reading is one row for the reads of one thread by one Admin less than 30 minutes apart; `last_seen_at` moves on each read or ping, and a person a later read names that `people` does not hold is added to it and owed the row (#1458). A read of something else inside those 30 minutes starts another row (DECISIONS 98); `covered` holds what the reading has included, as JSON `{ "i": [ids and hashes], "n": newest time }` with at most 500 ids, never any text, and is empty for a row made by a ping or before SQLite migration 100 (PostgreSQL and MariaDB step 75), which takes the next read's without starting another. The other kinds
are one row for each stop (an Admin's remove all messages, pause or resume), never a session. A look at a person's list of conversations is a reading of the
thread `list:<id>` (the person's `people.id`, #1284). A row is protected until every person in `people` is in `seen`; after that it goes by retention. A person has seen a row when Podium sent it to their console: they loaded the
group or conversation it is about, or, for a look at their list, their own overview. The row of a conversation they can no longer open is not seen on a thread,
so their own overview lists it (`goneReads`: the newest 20, with the Admin, the time, what it was and the other party's name, never any text) and marks it seen
when it loads, after which it goes by retention. Until then neither the hourly retention (which removes rows last seen before the channels' retention days, and those of a conversation that no
longer exists), the purge of a hidden conversation, nor Delete conversation removes it; once it is seen, they do. Remove all messages never removes
any. An Admin's stop is recorded before it happens, so a stop that cannot be recorded does not happen. Deleting a person removes their group, read counts,
Direct Messages (the ones they own and the ones with their `person:<id>` end), links, requests and owner defaults, and the Admin records owed only to them (they
can never be seen); a record owed to others as well stays for them, without the deleted person. A record that names nobody is not theirs. Sessions, spend, the
Admin log and General keep their name as text, but a session and a day's spend keep no person: their `owner_id` is NULL or `0` (migrations 49 and 52), so a new person who takes the name owns none of them (#1284, [DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md)).

- **Ids.** A channel message's id is `grp_<scope>_<24 hex>` (group) or `pub_<scope>_<24 hex>` (General and a public channel). `<scope>` is
  the server's 8 hex digits, made once and kept in `settings` as `chat_scope`, so ids from two servers differ and can be carried
  unchanged later. A direct message keeps its `dlv_` style id.
- **Author.** `author_kind` is `person`, `orchestrator`, `subagent` or `reporter`; `author_ref` is the person's name, the session id
  or the reporter key. `author_id` is a person's `people.id` (migration 46), the only thing that says a person may change a message. `issue`, `project` and `milestone` are optional links. Neither channel table has a `visibility`
  column: the table is the audience. `peer_messages.author` is how a person is a peer in a direct message: a person's message
  has the person's name as its sender and no machine. A person's end of a conversation across owners is `person:<people.id>` in
  `from_session` or `to_session`, and in `from_key` or `to_key` for the link (#1284: never the name). An agent's answer to such a person is an `agent` message with `to_session`
  and `to_key` `person:<id>`, `state` `delivered`, no approval and nothing handed to a reporter. The hourly retention never counts a
  `person:` end as a missing session, so neither a person's message nor an answer to one is dropped as an orphan.
- **Mentions.** `mentions_json` is a JSON array of `{ sessionId, peerKey, typed, state, why, stateAt, copyId? }` (`copyId` since migration 46) ([7.1](07-01-endpoints.md#routes-for-chat-1034)).
- **Order.** A page orders by `created_at, seq` in every adapter (`seq` is the insertion number, so a tie is decided the same
  way everywhere), and a page back starts strictly before its cursor, so a message deleted between two page reads cannot break it.
- **Direct messages.** A conversation is concluded and deleted when an agent in it finishes or is deleted (#1283), and hidden, not deleted, when its agents only lose their heartbeat (`hidden_at`); see [7.5](07-05-lifecycle-timers.md). Concluding changes no table. How long it is kept follows the harness's resume window, which `sessions.resume_window_days` holds (NULL when no report has said).
- **Settings rows**, all in `settings`: `chat.retainDays` (days a channel keeps its messages, default 90, 1 to 365),
  `chat.graceHours` (hours a hidden conversation is kept when none of its agents has a resume window, default 24, 1 to 720), `chat.maxChars` (the longest channel message, message to another person's agent,
  or message to one's own agent from Chat, default 4,000, 1 to 20,000) and `chat.perMinute` (posts or messages a minute for one author, default 6, 1
  to 600). A value outside its range is ignored on read and refused on write. `chat.flag.<scope>` holds a channel's flags as
  letters (`p` paused, `d` disconnected), with the scope `public:global` (General, paused for everyone), `public:person:<id>`
  (General, one person's agents; the person's `people.id` since #1284) or `group:<id>`; a public channel besides General has its own, `channel:<name>:global` and `channel:<name>:person:<id>`, so pausing one never touches General or another channel,
  and removing a channel resets them. A scope with neither flag has no row. The flag `feature.chat-everyone`
  is '0' or '1' like the other features, and is off by default.
- A message's text is never in the state, the stream, the Admin log or the server log.

## What responding keeps, and where (#206)

Only two things reach the database: the `cleared_from` link above and the Admin's `feature.respond` setting. A message a person
writes to an agent from Chat is the exception, and is not responding's: it is stored as Chat's, in `peer_messages` (above),
because the person is a peer in a Direct Message and can read the conversation afterwards. Responding's own answers and commands
are still kept nowhere.
Each answer is also written to `admin_log` ([7.7](07-07-hardening.md)) with who sent it, the session and the kind of
answer, never its text.

Everything else is held in the server's memory, in one store per live session, and never in the database, the
state body or the stream:

- the open asks, with their questions, plan text or tool input ([6.2](../06-reporter-protocol/06-02-the-report.md)), at most 8 per session;
- a closed ask's outcome (who answered and when, the terminal's answer summary), until a report shows the session
  running again after it closed, for at most 10 minutes, or until its next ask opens;
- the pending deliveries: the one answer taken for each ask, and at most 20 messages and commands per session,
  each with who sent it, when, and its result once the mod reports one.

What a restart does:

- A pending answer or message does **not** survive a server restart. It is gone, and the person sends it
  again.
- A delivery that a restart lost before the mod took it never reaches the session. One the mod already took
  and reports on afterwards gets a `404` the mod ignores.
- The asks come back by themselves, since the mod re-sends its open asks in every report and announces an ask
  again when a held request gets a `404`.
- This keeps the text of answers, questions and plans off the disk. The cost is small: a delivery normally
  waits a second or two, so only one sent to a session that isn't checking in is at risk.

When the store lets go:

- The store drops a session's asks and deliveries when the session leaves the live set
  ([7.5](07-05-lifecycle-timers.md)), when it reports `done`, and when it is deleted. An ask closes as `ended` then.
- While a session is stale it keeps them, so an answer sent then is delivered once the reporter checks in
  again, unless the ask closed by then ("Session not checking in").
- Turning the `respond` flag off drops every ask and delivery the store holds, and refuses every respond route
  until it is on again.

## Retention

The sweeper runs this hourly:

- Samples older than 24 h are deleted.
- Events older than 30 days are deleted.
- Sessions ended more than 30 days ago are deleted with their rows.
- Admin log rows older than 90 days are deleted, except that the newest 100 rows are always kept, so a quiet
  server keeps some history (#303).
- Access notices and alerts (#1433, [13.13](../13-the-brain/13-13-the-record.md)): who was told of a notice or an alert raised more than 30 days ago is deleted (`access_notice_told`, `access_alert_told`), and an open `access_windows` row more than 24 hours old is deleted, because nothing can raise an alert from it. `access_notices` and `access_alerts` are never swept: they are the permanent record. A failing sweep is logged and does not stop the rest of the run.
- Chat (#1034): a channel message older than the Admin's `retainDays` (90 days unless the Admin sets another, #1495) is deleted from
  General, every public channel (#1035; the channel itself stays, however old), every group and every group channel (#1494; one with no members too, never an archived one, and an unarchived one only once it has been unarchived for `retainDays`; its lines from `group_changes` are never deleted), and the messages of a Direct Message hidden for longer than the longest resume window of its agents (#1113, 30 days unless
  the harness says another) are deleted, or longer than `graceHours` (24 unless set) when neither agent has a window ([7.5](07-05-lifecycle-timers.md)). A Direct Message with a live agent is still removed by the messaging rule below.
  A pinned message is kept by the age sweeps until it is unpinned (#1036), and so are the replies of a pinned root, which a sweep removes with their root otherwise ([Threads](#threads-1608)); the hidden Direct Message sweep removes a conversation whole, pins included ([Chat pins](#chat-pins-1036)). The notices of a pin removed are deleted after 7 days.
- Orchestrator messages on a link whose newest message is older than the Admin's period (30 days unless the Admin
  sets another) are deleted, as are the messages of a session the server no longer holds and closed requests past the
  same period. Rights and requests about a reporter that has been removed go too. Deleting a session deletes its
  messages at once, after dropping any that were still held.
- The `reporters` table is kept, so a reporter outlives its sessions until the Admin removes it, or until the
  forget-by-age setting does. That setting is off by default. In the same hourly run, once the server has been
  up for an hour (so a long outage cannot empty the list before anyone reports), it removes reporters not heard
  from for `days` days (30 unless the Admin sets another) and writes a `reporters_forgotten` entry to the Admin
  log.
- Before it deletes anything, the same run writes the daily rollups (#484): for each day from the oldest
  retained session's day to today, it rebuilds that day's rows in `usage_daily`, `sessions_daily`,
  `failures_daily`, `fleet_daily`, `tools_daily`, `tool_sessions_daily`, `harness_versions_daily`, `tool_stats_daily`, `session_time_daily`, `agents_daily`, `person_sessions_daily`, `hour_peaks_daily`, `cost_daily`, `tool_cost_daily`, `feature_versions_daily`, `skills_daily` and `person_places_daily` from the rows still stored (a day that began before the session retention is
  skipped, since what is left of it would lower its figures, except the day the retention cutoff falls in: when no run
  has written it yet, as on the first run after an upgrade, it is written from what is left, so the oldest day can be
  partly built), in one transaction, so a run twice gives the
  same rows. A day whose raw rows are already gone is left as it is, with one exception (#1798): a report that moves a session
  from the day it was last seen to a later one notes that day, in a `rollup.stale.<day>` row of `settings`, and the next run
  rebuilds it from the sessions still stored, also when none of them is left on it, so the session is counted on one day. A noted
  day the session retention has reached is left as it was written, since sessions it has removed may be in it. Rollup rows older than 395 days are deleted.
  `peak_live_sessions` is the highest count of sessions live at one second, read from the day's samples while
  they last and never lowered once written (a day's figure only grows). `answers_daily` (#725) is the one rollup the run does not rebuild: it is written as answers are
  taken, the run only leaves its marker row for the day and deletes rows older than 395 days.
  The rollups, and nothing else of the run, are also written before the first report read after midnight (server's zone), when no run has come since: a
  report takes every day before today from them, and yesterday's last figures would otherwise be missing until the next run (#1665).
  They are also written before a report when a session first heard of today started yesterday, which `sessions_started` counts there, and a report read while
  the server starts waits for its first run (#1716). They are written too before a report when a session has reported on a later day
  than before (#1798). When nothing stored was last seen on that day, the run raises its `sessions_started` and leaves the rest of the row alone.
- A rollup holds no session content (see the schema). Admin > Server > Data lists each table, its row
  count, its oldest day and how long it is kept.
- The Activity history (#432) is purged by its own run every 5 minutes, not by this hourly one, because the
  Admin may keep it for hours. It lives in `activity.sqlite` and follows the Admin's policy
  ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)). The hourly run also removes the entries of any session the main
  database no longer holds, so a session's own retention ends its history too (the shorter wins).
- Session recordings (#353) are purged by the same 5-minute run. Each part older than the Admin's *Keep a recording
  for* (6 hours by default, at most 7 days) is removed, and so are the parts of a session the main database no
  longer holds. A recording left with no entry is dropped only once it was started more than that long ago, and never
  while it is running and its session is live. The run compacts the file as for the Activity history, and writes one `recording_purged` entry to the
  Admin log per run that removes something, with counts and sizes and never text.

The thresholds are env-configurable: `RETAIN_SAMPLES_MS`, `RETAIN_EVENTS_MS`, `RETAIN_SESSIONS_MS`,
`RETAIN_ADMIN_LOG_MS` and `RETAIN_ROLLUP_MS` (395 days). `GET /api/admin/log` also returns the period as `retainMs`, and Admin > Admin log says
"Entries are kept for N days."

## Reaching the database at start (#1624)

These hold for PostgreSQL and MariaDB, whether `podiumctl` runs the database ([4.4](../04-architecture.md#a-database-podiumctl-runs),
[DECISIONS 92](../../decisions/92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md))
or the person runs it. SQLite has no server to reach: opening the file is the check, as before.

**The password from a file.** The setting is `PODIUM_DB_PASSWORD_FILE`, the path of the file. It is named the way the other
database settings are (`PODIUM_DB`, `PODIUM_DATA_DIR`), with the `_FILE` ending the database images use for the same thing
(`POSTGRES_PASSWORD_FILE`, `MARIADB_PASSWORD_FILE`). An empty value is the same as not setting it.

- When the setting names a file, the server reads the database password from it once at start, drops one trailing newline (`\n`)
  and nothing else (no other space or line ending is trimmed), and connects with it. The `PODIUM_DB` URL then holds the user and
  no password.
- An unreadable or empty file stops the server at start, as does a file that holds only the newline. The message names the file
  and the reason (`ENOENT`, `EACCES`, `EISDIR` and the like) and never holds its content.
- A `PODIUM_DB` URL that holds a password while the setting is set stops the server at start and says to give the password one way.
  The setting with a SQLite `PODIUM_DB` stops the server at start too.
- Without the setting, a URL that holds its password works as before.
- A PostgreSQL or MariaDB URL with an `@` (or `%40`) in its database name stops the server at start, with a message that does not
  repeat the URL. Three slashes, or a `/` in the password that is not written as `%2F`, make such a URL.
- A value that is not a `kind://` URL but starts with `postgres:`, `postgresql:` or `mariadb:` in any case, or has a `:` and then an
  `@` before any `/`, is a mistyped URL and not a SQLite file. It stops the server at start, and its label is
  `sqlite://<unparseable>`. A SQLite file with such a name is written with `./` before it.
- A label shows `<kind>://<unparseable>` when the URL cannot be read, or holds an `@` after the host, where a piece of the password
  could be.
- The password is never logged, returned by `/health` or put in an error, whichever way it came.

**The check before start.** Before it migrates and before it opens any port, the server connects to its database and checks
that it answers. The check runs at every start on PostgreSQL or MariaDB, whether the password came from the file or from the URL.

- While the database cannot be reached yet (the connection is refused or cut, the host name does not resolve yet or the host is not
  routed yet, the connection times out, or the database says it is starting up), the server tries again, once a second, until it
  answers or 60 s have passed. The 60 s is the same wait `podiumctl start` gives a managed database. One try may take up to 5 s to
  connect before it counts as a timeout, so the last try can end a few seconds after the 60 s.
- A failure that waiting cannot fix stops the server at once: a wrong password, an unknown user or database, or a refused TLS
  connection (a server without TLS, or a certificate that does not verify). So does any failure the adapter does not know as one
  of the kinds above.
- The server logs one line when it starts waiting and one when the database answers, naming the database by its label
  (`host:port/dbname`), never the user or the password. When it gives up, or stops at once, it logs one line with the database's
  label and the database's own last error, without the password, and exits with a non-zero status. A database that answers at
  the first try logs nothing more than before.
- Each adapter says which of its driver's failures are worth waiting for; the wait itself is the same for every database.

## PostgreSQL (#822)

`PODIUM_DB=postgres://user:password@host:5432/dbname` (or `postgresql://`) makes PostgreSQL the database
([DECISIONS 53](../../decisions/53-postgresql-is-the-second-storage-adapter-on-the-pg-driver-with-one-process-per.md)).
The supported databases are SQLite (built in), PostgreSQL 17 and MariaDB 11.x (tested on 11.4). PostgreSQL 17 is the one
version tested; other versions are untested. The
database must exist and be empty or made by Podium; the server creates its schemas and tables and migrates them at start. The
tables above, and every rule that comes with them, hold on PostgreSQL as written, with these differences in how they are kept:

- **Two schemas in one database.** The main tables are in the schema `podium`. The Activity history (`entries`,
  `stored_sessions`, `loops`) and the recordings (`rec_sessions`, `rec_entries`) are in `podium_activity`, with their own
  connections, as they are in `activity.sqlite`. Each has its own `schema_migrations` table (`version`, `applied_at`) in place
  of `schema_migrations` in the main file and `PRAGMA user_version` in the Activity file.
- **One baseline migration.** Version 1 of each schema creates the end state of the SQLite migrations (migration 25 included).
  A later change is the next numbered step.
- **Types.** Times are `BIGINT` milliseconds, reals are `DOUBLE PRECISION`, ids that were `INTEGER PRIMARY KEY` are `BIGINT`
  identity columns, and flags stay 0/1 integers. A number the server reads is a JavaScript number; a whole number above
  `Number.MAX_SAFE_INTEGER` is an error.
- **Text compares as bytes.** Every text column is `COLLATE "C"`, and the case-folding the SQLite tables do with `lower()` uses
  `podium_lower`, which folds ASCII letters only.
- **Order.** Where two rows can tie, the order ends on `seq` or `id`: peer messages by `sent_at, seq`, person certificates by
  `issued_at DESC, seq DESC`, sessions by `started_at, id`, blowouts by `t, id`. SQLite migration 25 adds `seq` to
  `peer_messages` and `person_certificates` for it.
- **No pragmas, no VACUUM.** Autovacuum gives back space, and the Activity history's compaction does nothing.
- **Limits.** One server process for each database: the server holds a session advisory lock, and a second server on the same
  database stops at start. Podium does not move data from a SQLite file into PostgreSQL, and it supports no read replica or high
  availability. The password is never logged or returned by `/health`, which show `host:port/dbname`.
- **Run by `podiumctl`.** `podiumctl` can run PostgreSQL 17 for an install, in a container beside the server
  ([A database podiumctl runs](../04-architecture.md#a-database-podiumctl-runs)).

## MariaDB (#823)

`PODIUM_DB=mariadb://user:password@host:3306/dbname` makes MariaDB the database (the addition to
[DECISIONS 53](../../decisions/53-postgresql-is-the-second-storage-adapter-on-the-pg-driver-with-one-process-per.md)).
Podium supports MariaDB 11.x and tests one version, 11.4; other versions are untested, and MySQL is not supported. The database
must exist and be empty or made by Podium; the server creates its tables and migrates them at start. The only URL parameter is
`ssl=true` or `ssl=false`; any other, or a URL with no database name, stops the server at start. The tables above, and every rule
that comes with them, hold on MariaDB as written, with these differences in how they are kept:

- **One database, two sets of tables.** The main tables and the Activity history (`entries`, `stored_sessions`, `loops`) and
  recordings (`rec_sessions`, `rec_entries`) share the database under their plain names, on connections of their own, as they are
  in `activity.sqlite`. The main steps are recorded in `schema_migrations` and the Activity steps in `activity_schema_migrations`
  (`version`, `applied_at`).
- **The same steps as PostgreSQL.** Main step 1 creates the end state of the SQLite migrations (migration 25 included), and each
  later step has PostgreSQL's number and change. MariaDB commits each `CREATE` and `ALTER` on its own, so each statement in a step
  can be run again and the step is recorded after its last statement: a step stopped part way through is run again whole.
- **Types.** Times are `BIGINT` milliseconds, reals are `DOUBLE`, ids that were `INTEGER PRIMARY KEY` are `BIGINT AUTO_INCREMENT`,
  and flags stay 0/1 integers. A number the server reads is a JavaScript number; a whole number above `Number.MAX_SAFE_INTEGER` is
  an error. A fraction sent straight to an integer column is rounded by MariaDB, where SQLite keeps it and PostgreSQL refuses it;
  the routes refuse such a number first.
- **Text compares as bytes.** Every text column, the database and each connection are `utf8mb4` under `utf8mb4_nopad_bin`, so a
  trailing space counts and emoji are kept. The case-folding the SQLite tables do with `lower()` folds ASCII letters only here too.
  A text column that is a key or in an index has a length in characters (an id 255, a reporter key 383, `peer_messages.link` 760,
  the key parts of the daily summaries 32 to 255); a longer value is an error, never cut. The others are `LONGTEXT`.
- **Order.** As on PostgreSQL. MariaDB has no `NULLS FIRST` or `NULLS LAST`, so where the place of a NULL matters the order says it
  with an `x IS NULL` term.
- **No pragmas, no OPTIMIZE.** InnoDB reuses the space of removed rows, and the Activity history's compaction does nothing.
- **Limits.** One server process for each database: the server holds a named lock (`GET_LOCK`) on a connection of its own, and a
  second server on the same database stops at start. Podium does not move data from a SQLite file or a PostgreSQL database into
  MariaDB, it supports no replica, cluster or high availability, and MySQL is not supported. The password is never logged or
  returned by `/health`, which show `host:port/dbname`.
- **Run by `podiumctl`.** `podiumctl` can run MariaDB 11.4 for an install, in a container beside the server
  ([A database podiumctl runs](../04-architecture.md#a-database-podiumctl-runs)).

<!-- nav:start -->
---

Previous: [7.1 Endpoints](07-01-endpoints.md) · Up: [7. The server](README.md) · Next: [7.3 Ingest rules and derivation](07-03-ingest-rules-and-derivation.md)
<!-- nav:end -->
