---
title: "82. A memory is a person's or the project's, the brain can be the harness's memory, and who looked is on record"
description: "Project memories belong to the project and maintainers curate them. The brain can replace a harness's memory. Reads and access changes are recorded and told."
group: "Project internals"
number: 82
date: "2026-11-29"
status: "accepted"
order: 82
---

# 82. A memory is a person's or the project's, the brain can be the harness's memory, and who looked is on record

*Amends 79 (ownership, sharing, approval, the Admin, and putting memories into a session), 80 (what is mirrored) and 81 (one index). Builds on 63 (the Admin read registry), 69 (owed notices) and 77 (binding by id). Relies on the certificate-only reporter of #683 and #684.*

*Amended by #1427: a memory search is a touch too, written as one `search` entry with the ids it returned and never the query (SPEC 13.13).*

*Amended by #1587 (maintainer, 2026-12-15): an Admin's search of a project's memories keeps its words, for security. They are shown to the project's maintainers in the notice and the project's memory log, and kept in the Admin log for the Admin who searched; no other Admin, member or record shows them. A person's own query text is still stored for its owner only, and an Admin never reads a person's memory queries.*

*Amended by [83](83-the-brains-console-as-settled-with-the-mockups.md) (#1388): an access change is also told to the person it is about, the join, read and leave alert shows for 30 days, and the version window starts at 1.8. The text below is what was decided on 2026-11-29.*

*Amended by [81](81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md#checked-against-the-library-1387) (#1387): the index is cut into one part per project, one per person and project, and one per person's Global memories.*

## Context

Decision 79 gave every shared memory one owner. Only that person could change it, an agent's change waited for them, and a person who left froze what they had shared. What a team learns about a project should belong to the project and be looked after by the people responsible for it.

Decision 79 also kept memories out of a session unless the agent searched. A harness's own memory loads when a session starts, so an agent given only a search tool does not know what it has forgotten to look for. The brain is meant to make memory follow the work, so a person has to be able to use it in place of the harness's own.

A review of spec section 13 and the code on 2026-11-29 also found ways around the Admin notices: an Admin can join a group, read and leave, or replace a person's credential and sign in as them.

## Decision

### Two kinds of memory

- **A memory is personal or belongs to a project.** A personal memory belongs to a person. A project memory belongs to the project and to nobody in it. There is no shared memory owned by one person. A Global memory is personal, as before.
- **Maintainers manage project memories.** A maintainer is a person appointed to the project, or an Admin who is a member of it. Only maintainers add, update, remove and link project memories.
- **Everyone else asks.** A member, or their agent, submits a request to add, update, remove or link. A request names the version it was made from, and approval is refused if that version is no longer current.
- **A maintainer's agent may act with permission.** The permission is off by default and set by the maintainer for one reporter and one project. An agent never approves a request that came from a session of its own person. Each act is logged with the agent and the person.
- **Submitting a personal memory sends a copy.** The personal memory stays as it was.
- **Offering a memory to one member stays,** as a copy from one person to another.
- **Votes and flags** on a project memory stay open to members. A flag goes to the maintainers, and three different people flagging (an Admin setting) hides the memory until a maintainer clears it.
- **A reviewer's proposals** about project memories become requests.

### The brain as the harness's memory

- **Each reporter has a mode: `off`, `sync` or `memory`.** `off` is the default. The machine's option and the console switch must both allow a mode. `sync` is the tools and file sync with the harness's own memory left on. `memory` puts the brain in its place.
- **In `memory` mode the person turns the harness's own memory off.** The reporter detects whether they did, suppresses it as a backup, and says so.
- **When a session starts** the reporter loads summaries of the person's own memories and the project's, pinned first and then by weight, to about 25 KB, and says how many were left out. The block is labeled as information and does not sit where the harness presents text as instructions.
- **Every prompt a person submits is searched.** The reporter sends the text, after its secret check, in a request body, and attaches matching summaries. A task prompt given to a subagent is not searched this way.
- **The reporter says whether it is using the live brain or an offline copy,** and bounds every fetch with a short timeout.
- **When Podium cannot be reached,** the reporter uses its own dated copy of the person's memories and the project's, in its data folder and never in the harness's. The copy expires after 3 days without contact. Saves and requests wait in an outbox and are sent later without overwriting newer text. An approval is never queued.
- **File sync ships in v1.8 and mirrors personal memories only,** Global ones included.

### Queries

- **The text of each memory search is stored for the person who made it,** shown in a **Memory** tab of the Activity window, and kept 30 days. An Admin is refused it, and the route is registered owner-only.
- **No server log holds query text.** It records who, which session and project, when, which memories came back and how long it took. The one exception is an Admin's search of a project's memories (#1587): a project cannot be searched by an Admin without its maintainers learning what for, so the words are in the notice, the project's memory log (`brain_log.query_text`) and the Admin log, and nowhere else.
- **Brain tool inputs and results are left out of the Activity feed, stored activity and recordings.**
- **A prompt is still a prompt.** Where an Admin can read a person's prompts today, they still can, and the person is told each time.

### Admins

- **An Admin who is a member of a project is a maintainer of it.** Reading and changing its memories raises no read notice, and is logged like any maintainer's act.
- **An Admin who is not a member** cannot add or update. If they read a project memory, the project's memory log, or a session that was shown one, the maintainers are told. They can delete or purge for security, and the maintainers are told. With no maintainer, the members and the other Admins are told.
- **Personal memories are unchanged:** an Admin reads and deletes, never edits, and the person is told every time.
- **What a Chat pin holds is content** (#1647, decided by the maintainer on 2026-12-15): its pinner, whether it holds a memory or waits on a request, the project it names and whether it is shared. An Admin who is not the pinner reads it only as a member of the pin's conversation, or inside a live Admin read of that conversation, which already told its people and is noted again (the console notice, the `podium-reporter` callout, the record line and the Admin log, never text). Outside both, the Admin gets nothing, not even that the message is pinned. An Admin told of an assignment of pins in a conversation they do not read is not told where the pins are.

### Who looked

- **A memory log records every touch:** create, change, request, approval, rejection, link, vote, flag, delete, purge and full open, plus one entry per session for what was loaded at its start. An entry has the person, the agent, the time, the memory and the act, never the text. Maintainers read a project's log and a person reads the log of their own memories. No console action removes an entry. Entries last as long as the memory and its tombstone.
- **Every change that gives or takes access to a project is logged and told to its maintainers:** a group membership, a project assigned to a group, and a maintainer appointed or removed.
- **An Admin who gains access, reads and gives it up within 24 hours raises a second alert** that the Admin cannot dismiss, shown to the maintainers and the other Admins: "Dana, an Admin, added themselves to the Platform group, read 4 memories in podium, and left 11 minutes later. This sequence avoids the normal read notice." The 24 hours is not a setting.
- **Replacing a person's credential is told** to that person and to the maintainers of their projects: rotating or issuing a token, and reissuing a reporter config. The first use of the new credential is marked, and a session holding it cannot clear the person's record.

### Projects, links and storage

- **An Admin can map several repository names to one project.** Names are ASCII and compared by a key folded in code. A session keeps the project it started in.
- **A person's agents link their owner's personal memories.** `podium_brain_get` returns the linked memories the reader may read, and what superseded the memory.
- **References** (file paths, issues, pull requests, addresses) are derived from a version's text and searchable. There is no graph database, no extraction by a model and no multi-step traversal in v1.8.
- **Tags and references are stored by version.**
- **The index is split** into one part per project and one per person, so one reader's ranking is not computed from another's private words.

## Why

- A memory that belongs to the project outlives whoever wrote it, and one request queue replaces two live versions of one memory.
- Maintainer approval is where a person looks at text before other people's agents load it.
- Loading summaries and searching each prompt close the gap where an agent never looks.
- The reporter can add the brain with the harness's memory off, so an outage does not need it left on.
- A notice that can be avoided by changing membership or credentials is not a guarantee. Telling the change as well as the read removes the quiet route in the console.

## Alternatives

- **Shared memories with one owner (79).** Replaced.
- **Leave the harness's memory on and take it over while Podium is up.** Rejected: shell writes and the harness's own memory work can still reach the files, and two stores drift during outages.
- **Mark every personal memory saved after seeing another person's.** Not needed: what others load is approved by a maintainer first.
- **Do not store queries, or write them to the server log.** Rejected: the first hides what the brain did for a person, and the second lets whoever reads logs read a person's words with no notice.
- **Make the alert window an Admin setting.** Rejected: an Admin could shorten it.
- **A graph database.** Rejected: a second copy of private text that every access rule and purge would have to reach.

## Cost

- A project with no maintainer collects requests nobody approves.
- Podium stores text derived from prompts, which it did not keep before.
- The memory log shows who opened what, which section 13.4 was first written to avoid.
- A member Admin reads project memories with no notice.
- An offline copy on a person's disk cannot be purged, or withdrawn after lost membership, until the reporter connects again or the copy expires.
- `memory` mode depends on each harness's own behavior and an early-access mods API. A hook that fails falls back to the harness's memory.
- Notices cover the console. Someone with access to the database or the server's files can read and remove records without any of them.
- v1.8 grows: this work, every finding of the review and all of file sync.

<!-- nav:start -->
---

Previous: [81. Memory search is an in-process index behind an interface, fed from Storage and checked against it](81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md) · Up: [Decisions](README.md) · Next: [83. The brain's console, as settled with the mockups](83-the-brains-console-as-settled-with-the-mockups.md)
<!-- nav:end -->
