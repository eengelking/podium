---
title: "13.1 What the brain is"
description: "The goals of the brain, the consent it needs (all off until someone turns each on), what the switches protect against, and what it must not become."
group: "Reference"
section: "13.1"
order: 1
---

# 13.1 What the brain is

## 13.1 Goals

1. Memories follow the work: across machines, harnesses, people and teams. What was learned about a project on one machine is
   there on the next.
2. **A memory is personal or belongs to a project** ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)). A personal memory belongs to a person. A project memory belongs to
   the project and to nobody in it. A **Global** memory is personal, belongs to no project and holds preferences.
3. **A person and an agent are shown only the memories of the project being worked on,** plus the person's Global ones. What is
   true in one repository can be false in another.
4. **The brain can be a harness's memory.** In `memory` mode it takes the place of the harness's own: summaries load when a
   session starts and every prompt is searched ([13.12](13-12-memory-mode.md)).
5. A memory is found by search, ordered by how well it matches and how useful it has been ([13.4](13-04-search-and-weight.md)).
6. **Maintainers curate project memories.** Everyone else asks, and nothing reaches other people's agents until a maintainer
   approves it ([13.3](13-03-who-can-read-and-write.md)).
7. A person sees, edits, votes on, deletes and restores every one of their own personal memories, in the console ([13.8](13-08-the-console.md)).
8. Local memory files and a person's own memories converge in both directions, and a conflict is kept for the person
   ([13.5](13-05-sync-with-local-memory-files.md)).
9. **Who looked is on record.** Every touch of a memory is logged, and a read or a change of access that someone should know
   about is told to them ([13.13](13-13-the-record.md)).
10. An agent reads a memory in steps, summary first ([13.4](13-04-search-and-weight.md)).

## 13.1 Consent

Everything is off until someone turns it on, as responding, messaging and the Admin's right to respond are (DECISIONS 28, 37, 72).

1. **The Admin** turns on **Brain** in Admin > Settings, assigns projects to groups and appoints maintainers
   ([13.3](13-03-who-can-read-and-write.md)).
2. **The person**, for each reporter in My reporters, sets the **mode**: `off` (the default), `sync` or `memory`. Beside it they
   set what the tools may do, `read` (the default) or `readwrite`, and which way sync goes, `pull` or `both`. The console shows the two as one row, Off, Read and Read and write: Off is the mode `off`. A session set to `read` is refused `read-only` by the tools that write ([13.7](13-07-the-reporters-tools.md), [13.11](13-11-interfaces.md)).
3. **The person** also decides, each off by default: **Reviewer** ([13.6](13-06-the-reviewer.md)), and, for a maintainer, whether
   a reporter's agents may act as maintainer in one project.
4. **The machine has the last word.** A reporter has its own `brain` option (`off`, `sync` or `memory`), set on the machine as
   other reporter options are. A session does the lower of the two (`off`, then `sync`, then `memory`), so a browser alone can
   never turn on the writing of files or replace a harness's memory.

Reading a project's memories needs the brain on and membership of the project.

A session with no person behind it never has the brain, whatever the switches say. A reporter reaches the brain only with a client
certificate on the reporter port; there is no token ([13.11](13-11-interfaces.md)). An unauthenticated browser never sees a
memory.

Turning the Admin flag off stops every call and every sync at once and keeps the data. Turning a reporter's mode off stops that
reporter and keeps its mirror state. Neither deletes a memory.

## 13.1 What the switches protect against

The switches decide which reporters may use the brain at all, and a person turns on only the ones they trust. Within a reporter the
project it works in keeps a cooperative agent to that project. They do not stop a hostile process on the person's own machine that
can read the reporter config file, and such a process can claim to work in any repository the person is a member of. That limit
is accepted for the first version.

The acts that must come from a human (approve a request, accept an offer, approve an import, start a review run, restore a memory)
are console acts, which sign in with the person's name and token. A person who keeps that token off the machine keeps those acts
out of a hostile process's reach. The one exception is a maintainer's agent that the maintainer has permitted.

Nothing here protects against someone with access to the database or the server's files.

## 13.1 Non-goals

- **The brain is not a transcript store.** A memory is a note written on purpose, never a conversation, a diff or a tool's
  output. The one thing it keeps from a prompt is the text of a memory search, for the person who made it
  ([13.13](13-13-the-record.md)).
- **Outside `memory` mode the brain adds only its tool descriptions,** which say that project memories exist and how many. In
  `sync` mode an agent asks for memories with a tool, and sync writes the harness's memory files. In `memory` mode the reporter adds summaries labeled as information, and only those.
- **The brain does not run an agent.** Podium never starts, stops or resumes a session or an agent (section 1).
- **An Admin never edits a person's memory and never touches a person's machine.** An Admin reads and deletes one with the person
  told, and an Admin who is not a member of a project reads its memories with the maintainers told ([13.3](13-03-who-can-read-and-write.md)).
- **Brain needs no sign-in of its own.** The console sign-in is open whenever authentication is on (DECISIONS 86), so Brain's pages and routes check the
  person's sign-in and their own switch, and do not turn it on.
- **No graph database, no extraction by a model, no multi-step traversal.** Linked memories and derived references only.
- **There is no search by meaning in the first version.** Embeddings are deferred
  ([section 11](../11-out-of-scope-and-deferred.md), DECISIONS 81).
- **No memory crosses projects,** apart from a person's own Global memories.
- **No hosted service and no memory shared between two Podium servers.**
- **English only in the first version.**

Prompt injection through memories is in scope: a maintainer approves what others load, results and loaded summaries are labeled as
information, and an offer is read in full before it is accepted.

## Related

- [13.2 The memory](13-02-the-memory.md)
- [Section 1, goals and non-goals](../01-goals-and-non-goals.md)

<!-- nav:start -->
---

Up: [13. The brain](README.md) · Next: [13.2 The memory](13-02-the-memory.md)
<!-- nav:end -->
