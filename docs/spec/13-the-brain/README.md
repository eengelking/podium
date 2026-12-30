---
title: "13. The brain"
description: "Personal and project memories, found by search: who may read and change them, how they can be a harness's memory, and how reads are recorded."
group: "Reference"
entries: "list"
section: "13"
sidebar_label: "13. The brain"
order: 13
---

# 13. The brain

| | |
|---|---|
| Status | Draft 5, amended after a database review (2026-11-29). Built in 1.8 (#1032). Parts a page calls "not built" are not. [13.10](13-10-open-questions.md) lists what has not been proved |
| Weight class | Staged DAG (the schema in every adapter, the sync protocol and the console views touch overlapping files) |
| Reasoning | [DECISIONS 79](../../decisions/79-the-brain-keeps-every-memory-in-a-project-personal-or-shared-and-every-admin-read-of-one-is-told.md) (what the brain is and who may read it), [DECISIONS 80](../../decisions/80-memories-sync-by-version-chain-with-a-three-way-merge-and-a-conflict-is-kept-and-asked.md) (how local memory files sync), [DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md) (how search works) and [DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md) (which amends all three) and [DECISIONS 83](../../decisions/83-the-brains-console-as-settled-with-the-mockups.md) (the console) |
| Visual reference | `mockup/podium-align-my-memories.html` (My memories) and `mockup/podium-align-admin-memories.html` (Admin > Memories) ([13.8](13-08-the-console.md)) |

A harness writes an agent's memories as files on the machine the agent runs on. They do not follow the work to another
machine, and the people on one project learn different things. The brain is a place on the Podium server where memories live
once, each a person's or a project's, are found by search, and rank higher the more they help. It can take the place of a
harness's own memory.

An agent reaches the brain only through `podium-reporter`, with tools the reporter registers. A person reaches it in the
console. The server stores it behind the storage adapter like everything else, and it works on SQLite, PostgreSQL and
MariaDB.

How to read this section:

| If you want | Read |
|---|---|
| What the brain is for, and what it must not become | [13.1](13-01-what-the-brain-is.md) |
| The record: fields, versions, tags, projects | [13.2](13-02-the-memory.md) |
| Projects, members, maintainers, requests and the Admin | [13.3](13-03-who-can-read-and-write.md) |
| How a search ranks, and how weight rises and falls | [13.4](13-04-search-and-weight.md) |
| How local memory files and the brain stay in line | [13.5](13-05-sync-with-local-memory-files.md) |
| The review of problem memories | [13.6](13-06-the-reviewer.md) |
| The tools an agent gets | [13.7](13-07-the-reporters-tools.md) |
| The console: My reporters, My memories, the Memory tab, Admin > Memories and notices | [13.8](13-08-the-console.md) |
| Tables, limits and retention | [13.9](13-09-storage-limits-and-retention.md) |
| What was decided, what is assumed, known limits and what had to be proved first | [13.10](13-10-open-questions.md) |
| Route, event, error and interface names | [13.11](13-11-interfaces.md) |
| The brain as a harness's memory | [13.12](13-12-memory-mode.md) |
| Who looked: the log, queries and notices | [13.13](13-13-the-record.md) |

## Pages

<!-- entries:start -->
- [13.1 What the brain is](13-01-what-the-brain-is.md): The goals of the brain, the consent it needs (all off until someone turns each on), what the switches protect against, and what it must not become.
- [13.2 The memory](13-02-the-memory.md): The memory record: its fields, types, tags, project, versions and states (including the 30-day trash), edges, and how an id binds it to a person.
- [13.3 Who can read and write](13-03-who-can-read-and-write.md): Projects and membership through groups, personal and project memories, maintainers and requests, and what an Admin may read and delete.
- [13.4 Search and weight](13-04-search-and-weight.md): Reading in steps from summary to resources, a swappable in-process search index checked against Storage, and adjustable weights with their history.
- [13.5 Sync with local memory files](13-05-sync-with-local-memory-files.md): How a harness's memory files and the brain stay in line: mirrors, the three-way merge, conflicts, deletes, the guards, and what each harness can do.
- [13.6 The reviewer](13-06-the-reviewer.md): A hand-run review that flags problem memories and proposes changes. A project member runs it, and a person approves each change.
- [13.7 The reporter's tools](13-07-the-reporters-tools.md): The tools podium-reporter registers for the brain, the switches that gate them, how a result is framed, and what the server decides.
- [13.8 The console](13-08-the-console.md): My memories, My reporters, the Memory tab and Admin > Memories: what each shows, the notices, the content-free live event, and the mockup.
- [13.9 Storage, limits and retention](13-09-storage-limits-and-retention.md): What the store holds in every adapter, the checks that must exist before any route, the limits and their defaults, and how long each kind of row is kept.
- [13.10 Open questions](13-10-open-questions.md): What the maintainer decided, what the draft assumed and stands unless changed, and what a live test must prove.
- [13.11 Interfaces](13-11-interfaces.md): The names the brain's issues share: routes for reporters, people and Admins, the live event, error codes, store and index interfaces.
- [13.12 The brain as the harness's memory](13-12-memory-mode.md): Memory mode: what loads when a session starts, the search on every prompt, how native memory is handled, and the offline copy and outbox.
- [13.13 The record of who looked](13-13-the-record.md): The memory log, stored queries, the notices for reads and access changes, and the notice when a credential is replaced.
<!-- entries:end -->

<!-- nav:start -->
---

Previous: [12. Open questions and flagged assumptions](../12-open-questions.md) · Up: [Specification](../README.md)
<!-- nav:end -->
