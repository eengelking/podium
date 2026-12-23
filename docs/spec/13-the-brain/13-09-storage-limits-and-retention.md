---
title: "13.9 Storage, limits and retention"
description: "What the store holds in every adapter, the checks that must exist before any route, the limits and their defaults, and how long each kind of row is kept."
group: "Reference"
section: "13.9"
order: 9
---

# 13.9 Storage, limits and retention

The brain reaches its database only through `Storage` ([DECISIONS 48](../../decisions/48-storage-sits-behind-async-interfaces-with-sqlite-as-the-only-adapter.md)).
Every query is a method on a store interface in `server/src/storage/types.ts`, every table is made in SQLite, PostgreSQL and
MariaDB with its own migration, and every method has a case in `contract.ts` that passes on all three. The names below describe
the data the build needs. The column names are not fixed until the schema lands. Search is not here: it is an index in the server
([13.4](13-04-search-and-weight.md)), fed by store methods.

## 13.9 What the store holds

| Data | Holds |
|---|---|
| Memories | The record of [13.2](13-02-the-memory.md) without the text: id, kind, owner, project, type, state, current version, weight, `weight_at`, last use, provenance, `source`, and a change counter |
| Versions | One row per version: its memory, parent (and a second parent for a merge), author, time, content hash and content. A conflict's local side is a version on a side branch |
| Requests | A request: project, requester, action, proposed content, the version it was made from, outcome and who decided |
| Memory log | One row per touch ([13.13](13-13-the-record.md)): person, agent, time, memory, act |
| Queries | A person's search text, time, session, project and returned ids |
| Access changes | Each change that gives or takes access: who, whom, which project, when. Kept as the Admin log is |
| Credential changes | Each rotation or reissue: who, whom, when, and the first use of the new credential |
| Access alerts | A join, read and leave alert, who has seen it, and when it was raised, so that it leaves the page after 30 days |
| Tags and references | One row per **version** and tag or reference |
| Edges | `related` and `supersedes` between two memories |
| Votes | One row per person and memory: the person's id (not nullable), the agent that cast it, the value, the reason and the time ([13.4](13-04-search-and-weight.md)) |
| Daily counts | One row per person, memory, day and kind (use or not relevant), swept after two days |
| Resources | Part of a version: id, name, description and content for each |
| Weight history | Every vote event (random vote id, cast, changed or withdrawn, amount, reason, time) and counts per memory per day, with no voter and no reader |
| Released files and import uploads | What a reporter dropped, and the content a dry run uploaded, until approved or purged ([13.5](13-05-sync-with-local-memory-files.md)) |
| Projects | One row per project; its names (each unique by folded key), groups and maintainers; a person's directory rules; a maintainer's agent permissions |
| Shown memories | Which project memories a session was shown, so that a non-member Admin's read of the session is told to the maintainers |
| Mirrors | One row per server-side reporter, harness, folder id and memory: the base version and the time of the last sync ([13.5](13-05-sync-with-local-memory-files.md)) |
| Trash marks | One row for each reporter and memory it trashed in the last 24 hours, so a repeated or waiting delete counts once against the guard ([13.5](13-05-sync-with-local-memory-files.md)); removed by the sweep after a day |
| Conflicts | An open conflict: the stored local version, the base, the folder, the time, and how it was resolved |
| Offers | An offer to one person: sender, recipient, memory, the version it is bound to, a copy of that version's text for the offer's life, state, times |
| Proposals | The review log ([13.6](13-06-the-reviewer.md)): run, reviewer, session, memory, base version, change, reason, outcome |
| Settings | Entries in the existing settings store, read through the `Live*` cache like the other Admin settings |

Admin reads and deletes go to the existing Admin log, which never holds the text. The act the person is owed is kept on their
`act:` thread as for other Admin acts (DECISIONS 69, #1328).

Purges, sweeps and the half-life fade run in bounded batches, so the one-at-a-time transaction gate is not held. A purge for an
exposed secret removes every copy (versions, including those a mirror names, requests, offers, proposals, import uploads, the
index, and offline copies at their next contact) and outranks every retention rule.

Membership comes from groups, and a person in more than one group is a change to the existing people tables, not a brain table
([13.3](13-03-who-can-read-and-write.md), [7.2](../07-server/07-02-database.md#several-groups-per-person-1390)). It ships on its own before project memories.

## 13.9 Before any route exists

Two things are built first, because the rest rests on them:

1. **The Admin read registry check covers memory fields** (#1389). Without it, a new memory route with no entry would pass
   `npm test` and be a quiet read.
2. **The harness spike of [13.5](13-05-sync-with-local-memory-files.md)** is done, so no sync issue is written on an assumption.

`adminReads.test.ts` treats a type as content when it declares one of these fields and the field can hold text:

| From | Fields |
|---|---|
| Messages, prompts and asks | `text`, `prompt`, `answer`, `input`, `question`, `plan` |
| A memory, its resources and its versions | `body`, `description`, `tags`, `content`, `resources` |
| A proposal | `change`, `reason`, `note` |

A type that holds, extends or picks from such a type is content too. A request's proposed content, a conflict's stored version, an
offer's copy and a query's search text are caught through these fields and types, so a type that holds one under another field
name is caught only if its own fields are in the table. A memory's `name` alone does not count.

**A type whose name has `Memory` or `Brain` and `Query` or `Queries` is a memory query.** A method that returns one passes only
with `owner-only` entries. The issue that adds the query store names its row type that way.

The check reads the declared return types of methods in the server, with types from `plugin/core/`. It does not see a method whose
return type is inferred, a function-typed property or an answer built inline in a handler. It matches entries by method name, so
a new method that shares a listed name passes (DECISIONS 63).

Every adapter runs transactions one at a time per process, so a long write blocks the rest; imports and purges are batched. The measurement at the limits is
`scripts/brain-limits-measure.ts` (#1412), and its numbers are in the next two sections. #1399 measured the index's size.

## 13.9 The measured size of the index

`scripts/brain-index-measure.ts` builds the real index from generated text on a laptop (Node 24), with no database. Heap after a collection:

| Memories | Text | Postings | Heap | Per memory | Build | Search (median / 95th) |
|---|---|---|---|---|---|---|
| 25,000 | typical: 1,500-character body | 4.9 M | 460 MB | 18 kB | 5.2 s | 0.3 / 1.7 ms |
| 5,000 | every field at its limit, no resources | 5.2 M | 463 MB | 93 kB | 4.1 s | 0.2 / 1.2 ms |
| 1,000 | the above and 10 resources of 8,000 characters (cut at the 20,000-character cap) | 2.9 M | 341 MB | 341 kB | 2.0 s | 0.1 / 0.8 ms |
| 1,000 | the same, with words no other memory holds | 3.3 M | 1.77 GB | 1.77 MB | 2.6 s | 0.7 / 3.8 ms |

About 95 bytes of heap for a posting of ordinary text and about 540 for a word nobody else holds. **Verdict: the limits of this page do not fit a memory budget on their own.** 25,000 memories with a body and 10 resources at their limits, uncapped, would be about 8 to 44 GB. With the cap of 20,000 indexed characters and the budget of 6,000,000 postings the index is bounded by about 0.6 GB of ordinary text and 3.3 GB of the worst case, whatever is stored, and a memory over the budget is searchable by its short text. No limit changes now. Whether 3.3 GB is acceptable on the smallest server the maintainer supports is a decision for the maintainer: if not, the budget (one constant) is lowered, or a later issue shortens the resource limits.

## 13.9 The measured limits on every database

`scripts/brain-limits-measure.ts` runs the real `Storage` of each adapter and the server's own services (`BrainSearch`, `BrainSync`, the load's lists), writes no SQL and calls no driver. Each run was made on a laptop (Node 24, a throwaway PostgreSQL 17 and MariaDB 11.4 in containers with their data in memory, SQLite in a file) on 2026-12-17, with text from a generator: the **typical** database has 20,000 memories (the limit of a project; 5,000 of them one person's, the limit of a person) with a body of 1,500 characters, and the **worst** has 1,000 memories with every field at its limit (a 10,000-character body, 10 resources of 8,000, 10 tags) and words no other memory holds. While each step ran, another reporter sent a small write (one transaction) every 5 ms; **wait** is how long that write took from when it was due, as median / 95th / longest, so a process blocked by a synchronous write counts as waiting. The same write waits 1 / 1 / 2 ms on SQLite and 4 / 6 / 10 ms on PostgreSQL and MariaDB when nothing runs.

| Step | SQLite | PostgreSQL | MariaDB |
|---|---|---|---|
| Index build, typical (20,000 memories, 4.1 M postings, 230 MB heap) | 3.6 s | 4.8 s | 5.2 s |
| Index build, worst (1,000 memories, 3.4 M postings, 1.9 GB heap) | 3.7 s | 4.4 s | 4.3 s |
| Index rebuild: longest wait of another request, typical / worst | 30 / 48 ms | 33 / 159 ms | 31 / 160 ms |
| Per-prompt search, median / 95th, typical | 10 / 22 ms | 18 / 49 ms | 18 / 40 ms |
| Per-prompt search, median / 95th, worst | 26 / 74 ms | 32 / 86 ms | 32 / 85 ms |
| Session-start load of 200 summaries, typical / worst | 54 / 6 ms | 147 / 19 ms | 76 / 34 ms |
| Session-start sync of 1,000 files: confirm / plan | 47 / 21 ms | 1,257 / 358 ms | 1,185 / 363 ms |
| Longest wait during that confirm / plan | 43 / 16 ms | 69 / 9 ms | 79 / 17 ms |
| First import of 300 files (15 MB): list stored | 1.6 s | 1.9 s | 1.8 s |
| Longest wait while the list is stored | 39 ms | 154 ms | 155 ms |
| 300 memories made from the approved list (memory mode) | 2.4 s | 5.6 s | 5.5 s |
| 300 memories pushed one a call (sync mode) | 2.6 s | 5.5 s | 5.5 s |
| Longest wait during either | 32 ms | 28 ms | 101 ms |
| Writing the 20,000 typical memories, for reference | 21 s | 102 s | 101 s |

Offline copy: the 200 summaries of a load with their bodies and no resources are 0.4 MB for typical text and 2.2 MB for memories at their limits, under the 3 MiB the reporter keeps a copy to. With the index at its budget of 6,000,000 postings, 2,500 worst-case memories took a heap of 3.3 GB (5.7 M postings), 6.6 s to build, a per-prompt search of 48 ms median and 236 ms 95th, and a longest wait of 342 ms.

**What the measurement changed.** Before it, the list of a first import was stored in one transaction and one request checked and hashed all 300 files without giving up the process, so another reporter's write waited 1.6 s on PostgreSQL and MariaDB and 1.65 s on SQLite, and a confirm of 1,000 mirrors held the gate for 0.8 s. Both are now batches (at most 10 files or 500,000 characters of an import list in a transaction, 100 mirrors in a transaction, with the checks first so that a refused entry still changes nothing), the loops that check files and make memories give the event loop a turn every 20 ms or at each memory, and a batch that fails removes the upload. The longest wait is now 155 ms on PostgreSQL and MariaDB and 39 ms on SQLite. No limit changed, and no table did.

**Verdict.** Every step is inside the budgets of [13.12](13-12-memory-mode.md): a load answers in under 150 ms against 2 s, a per-prompt search in under 100 ms at the 95th percentile (236 ms at the index's budget) against 2 s, and no request waited more than about 190 ms for another's import, sync or index rebuild at the sizes above (single spikes of 352 ms on SQLite, in one push of a worst-case file, and 342 ms at the index's budget, were each seen once). Nothing is over a budget, so no limit changes. What is left for the maintainer to decide is the one already named above: the index at its budget takes 3.3 GB of heap, and a server with less memory than that needs the budget lowered. A search on SQLite holds the process while it runs (the database is in process), so on SQLite a request waits for another's search, up to 78 ms measured. A first import takes seconds on PostgreSQL and MariaDB (the 300 memories are 300 transactions, about 19 ms each) and does not block anything while it does.

## 13.9 Rules for the schema and the store

- **A schema change lands in every adapter** (PATTERNS, "A schema change lands in every adapter"). `adapters.test.ts` fails a table,
  column or index that exists in one adapter and not another.
- **A memory change and its change counter are written in one transaction** with `Storage.tx`, and nothing waits on a network
  call inside it. The index is updated after the commit, in the same request ([13.4](13-04-search-and-weight.md)).
- **Memory, version and resource ids are random,** so a restored database never gives one out again ([13.2](13-02-the-memory.md)).
- **No memory row has a foreign key to `people.id`,** so deleting a person never takes a project memory or its history with it, and
  names are kept as text (DECISIONS 77).
- **Every change carries a random change id,** and the server keeps them for the tombstone retention, so that it can tell
  whether it knows the last one a mirror saw ([13.5](13-05-sync-with-local-memory-files.md)).
- **No nullable column is part of a unique key.** `NULL` counts as distinct in all three databases, so a nullable voter would let
  duplicates through.
- **A contract case for every behavior:** the access rules (a reader never gets a memory the rules deny, and a denied id answers as
  a missing one), requests and stale approval, the log, aliases, the readable-ids check the index's results go through, the version chain, the compare-and-swap of a push, the
  trash, restore and purge of a memory, the fade of weight and a changed or withdrawn vote, an offer's accept, decline,
  withdraw and expiry, membership through several groups, a person's deletion,
  and a limit lowered below existing data. A migration that
  rewrites rows gets an upgrade test in each adapter.
- **Search has its own tests** ([13.4](13-04-search-and-weight.md)): the tokenizer and ranking with fixtures, one differential case that loads the same
  fixtures through every adapter and requires the same results, a test that a stale index returns nothing the reader may not
  read, and one that a trashed memory is not found.
- **The Admin read registry** has an entry for every route that returns a memory's text, a version, an offer, a proposal, a
  conflict or an import list, and each `told` entry names the case that signs in as an Admin ([13.3](13-03-who-can-read-and-write.md)).

## 13.9 Limits and defaults

The Admin changes these limits in Admin > Memories > Memory settings (#1584): the memory body, resources per memory, each resource, name, description, tags per memory, memories per person and per project, open requests per person, versions kept of one memory, trash days, tombstone days and the flags that hide a project memory. Each is a whole number from 1 to the top the console shows, kept as the `brain_limits` row of `settings` and read by every memory write, the sweep and the trash window. The weight amounts and the half-life are settings too. The other values in the table are fixed. A limit lowered below existing data **grandfathers** what is there: an
existing memory keeps working, and a new write over the limit is refused with the limit named, never truncated. The defaults are:

| Limit | Default |
|---|---|
| Memory `body` | 10,000 characters |
| Resources per memory / each resource | 10 / 8,000 characters |
| Weight amounts | use +1, up +3, not relevant -1, wrong, outdated or unsafe -4 |
| What uses alone can add to a weight | 10 |
| A typed project name | 60 characters; a repository name 100 |
| Memories a review run reads | 500 |
| `name` / `description` | 120 / 300 characters |
| Tags per memory | 10 |
| Memories per person | 5,000 |
| Memories per project | 20,000 |
| Open requests per person | 100 |
| Open offers per sender | 20 |
| Tool calls per session | 60 a minute; saves 20 a minute and 200 an hour |
| Flags per person | 20 a day |
| Search results per page | 10, at most 50 |
| Weight half-life | 90 days |
| Flags that hide a project memory | 3 people |
| Trash | 30 days |
| Versions kept of one memory, at most | 100 |
| Tombstone | 180 days |
| An offer expires | 30 days |
| A reviewer's run | 200 proposals or 2 hours |

## 13.9 Fixed values

These are fixed by DECISIONS 82 and 83 and are not settings.

| Value | |
|---|---|
| Stored queries are kept | 30 days |
| An offline copy expires without contact | 3 days |
| Summaries loaded at session start | about 25 KB |
| Summaries attached to a prompt | at most 5 |
| A per-prompt search gives up after | 2 seconds |
| The join, read and leave window | 24 hours |
| The join, read and leave alert shows for | 30 days |

## 13.9 Retention

| Kind | Kept |
|---|---|
| The current version of a live memory | As long as the memory is |
| An older version | While a mirror names it as a base, for 30 days, and the 20 most recent, then purged with its text |
| A trashed memory, with its text | 30 days, then purged to a tombstone |
| A tombstone | 180 days by default, then removed |
| A mirror | Until it has not synced for the tombstone retention. Then it expires and its next sync is a full reconcile ([13.5](13-05-sync-with-local-memory-files.md)), and its base versions can be purged |
| A resolved conflict | 30 days |
| An answered or expired offer | 30 days, without the text |
| A proposal and its outcome | 90 days, and its proposed text only while open or while the change can be undone |
| An Admin read or delete in the Admin log | As the Admin log is kept, never with the text |
| A vote, and the weight history | As long as the memory is |
| A request and its outcome | 90 days, and its proposed text only while open |
| The memory log | As long as the memory and its tombstone. A session's load and a search name no one memory, so each is kept as long as a tombstone is (180 days) |
| A query | 30 days |
| Which project memories a session was shown | As long as anything of the session an Admin could read is kept |

A sweep applies these on the server's existing sweep timer ([7.5](../07-server/07-05-lifecycle-timers.md)) and logs the counts it removed, never a memory.
Where a rule says a mirror's base is kept and another says an old version is purged, the mirror wins until the mirror expires.

## 13.9 Backup and restore

`podiumctl backup` and `podiumctl restore` are a versioned backup and a checked restore, for the whole database and not only
the brain. The steps are in [Back up and restore](../../user-guide/12-back-up-and-restore.md), and
[SERVER.md](../../SERVER.md#backup-and-restore) says what lives outside the database.

- **Back up with the server stopped.** Both commands refuse while one runs. `podiumctl` copies the SQLite files. For a
  PostgreSQL or MariaDB database the person runs, the person uses the database's own dump tool and gives the file to `backup`,
  which cannot tell when or from what version it was taken. For a database `podiumctl` runs
  ([4.4](../04-architecture.md#a-database-podiumctl-runs), DECISIONS 92), `podiumctl` takes the dump itself and loads it on
  restore, with the database's own tools inside the database's container (`pg_dump` and `pg_restore`, `mariadb-dump` and
  `mariadb`), and needs no `--dump`. The backup records the database server's version. Before a restore loads a dump, `podiumctl`
  checks it is a dump of that kind and takes a dump of the database that is there now into a `pre-restore-<time>` folder; if the
  load fails, it puts that dump back. `podiumctl` opens no connection of its own to a database, and runs no query on a Podium
  table.
- **A backup records the server version and build** it was taken from. The server writes both into its data folder once it has
  migrated the database, and removes the old record before it migrates, so a backup never trusts a record it cannot rely on.
- **A restore into a different version or build is refused.** A server that starts on an older database migrates it and cannot
  tell that it was restored, so the check lives in `podiumctl restore`, which compares the recorded version and build with the
  installed ones. A release has no build, so a release backup restores into that release only, and never into a development
  build or the reverse. Two identical `-dirty` builds are accepted with a warning that their trees may differ. An unknown version
  never matches.
  **A restore made with a database's own tools is not checked,** and the user guide says so. To restore an older backup after an
  upgrade, install that version, restore, then upgrade.
- A restore also refuses another kind of database and a file that does not match its recorded checksum, checks everything before
  it changes anything, and replaces the whole set, keeping what was there.
- A backup includes everything [SERVER.md](../../SERVER.md#backup-and-restore) lists as living outside the database, the Activity
  history file and the TLS folder among them.
- After a restore, mirrors reconcile in full ([13.5](13-05-sync-with-local-memory-files.md)), and the index is rebuilt with its banner
  ([13.4](13-04-search-and-weight.md)).

This is a separate issue from the brain's own tables, and it ships before the first release that holds memories.

## 13.9 What every issue must carry

Each issue cut from this section lists, in its Definition of Done, the tests it must add and run: the contract cases on every
adapter, the index contract, the e2e specs and their row in `docs/e2e/COVERAGE.md`, the live test for each harness it touches,
and the documentation-sync sweep (the user guide, the atlas when the change is structural, and the standards through their own
process).

## Related

- [13.2 The memory](13-02-the-memory.md)
- [7.2 Database](../07-server/07-02-database.md)

<!-- nav:start -->
---

Previous: [13.8 The console](13-08-the-console.md) · Up: [13. The brain](README.md) · Next: [13.10 Open questions](13-10-open-questions.md)
<!-- nav:end -->
