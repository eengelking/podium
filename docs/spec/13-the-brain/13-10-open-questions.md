---
title: "13.10 Open questions"
description: "What the maintainer decided, what the draft assumed and stands unless changed, and what a live test must prove."
group: "Reference"
section: "13.10"
order: 10
---

# 13.10 Open questions

No question is waiting for the maintainer.

## 13.10 Decided

On 2026-11-25: projects by repository name, Global memories, membership by group, offers, an Admin who reads and deletes with the
person told, reading in steps, MiniSearch behind an interface, weight, sync with a dry run, review by hand, and the rules for
backup, versions and limits. DECISIONS 79 to 81 record them.

On 2026-11-29 ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)), replacing where they differ:

- A memory is personal or the project's. Maintainers manage project memories; others submit requests.
- `off`, `sync` or `memory` mode. In `memory` mode summaries of a person's and the project's memories load at start and every
  prompt is searched. A person turns the harness's memory off. Outages use a dated copy and an outbox.
- Queries are stored for their owner only. A memory log records every touch. Access changes, quiet join and leave, and replaced
  credentials are told.
- Project aliases, agent links on personal memories, linked memories in `get`, derived references, no graph database.
- The reporter signs in with a certificate only.
- All findings of the review and all of file sync are in v1.8.

- The offline copy expires after 3 days, queries are kept 30 days and loaded summaries are capped near 25 KB.
- A session keeps the project it started in. Offers and the flag rule stay. Votes and flags are in the memory log.
- A non-member Admin may delete and purge a project memory, with the maintainers told. Subagent task prompts are not searched.

On 2026-11-30 ([DECISIONS 83](../../decisions/83-the-brains-console-as-settled-with-the-mockups.md)), with the console mockups: a
person is told of changes to their own access, the join, read and leave alert shows for 30 days, an Admin sorts a person's
memories by date or state only, and the version window starts at 1.8.

Also on 2026-11-30, with the check of the search library (#1387): a person's search in the console covers all of their projects
([13.8](13-08-the-console.md)). Whether the size limits of [13.9](13-09-storage-limits-and-retention.md) fit a memory budget is
verified as part of #1399, and a limit that must change is changed in a later issue. No limit changes now.

On 2026-12-08, with the reporter routes (#1398): an agent adds, updates and removes its person's own memories. A removal moves the
memory to the trash with `podium_brain_delete` ([13.7](13-07-the-reporters-tools.md)).

## 13.10 Assumed, and stands unless changed

Filled in while writing the pages, and not yet confirmed by the maintainer:

- A maintainer must be a member, and leaving the project ends the role.
- A prompt gets at most 5 attached summaries and its search 2 seconds. A prompt with a secret is not searched.
- The offline copy holds summaries and bodies, not resources, and goes when the mode is turned off. A refused queued write is kept as
  a conflict.
- Loaded and attached summaries are left out of the Activity feed and recordings.
- The number of flags that hides a project memory stays an Admin setting, 3 by default.
- The ranking's choices of #1387 ([13.4](13-04-search-and-weight.md#134-the-score)): how the index is cut into parts, a longer
  word worth 0.375 of the word asked for, at most 64 longer words, no length normalization for names and tags, no bonus for
  matching more words, and which words of a long query are used.

## 13.10 Known limits

- Two unrelated repositories with the same name are one project. Aliases join names and cannot split one.

## 13.10 What must be proved first

- **What the live harness test (#1386) did not run:** parts of the Claude desktop app, teammates in split panes, and a Claude
  Code backend inside OpenCode (#1431, still not run: recorded as an exclusion in [13.5](13-05-sync-with-local-memory-files.md) and [13.12](13-12-memory-mode.md)). The rest, the file questions included, is recorded in
  [13.5](13-05-sync-with-local-memory-files.md).
- The certificate helper on every surface (#685), since the brain is reached only through it.
- The index's size at the limits with worst-case text was measured by #1399 ([13.9](13-09-storage-limits-and-retention.md#139-the-measured-size-of-the-index)): the limits do not fit a memory budget on their own, the cap (20,000 characters) and the budget (6,000,000 postings) bound it at about 3.3 GB in the worst case, and whether that is acceptable is the maintainer's decision.

## Related

- [DECISIONS 79](../../decisions/79-the-brain-keeps-every-memory-in-a-project-personal-or-shared-and-every-admin-read-of-one-is-told.md)
- [DECISIONS 80](../../decisions/80-memories-sync-by-version-chain-with-a-three-way-merge-and-a-conflict-is-kept-and-asked.md)
- [DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md)
- [DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)

<!-- nav:start -->
---

Previous: [13.9 Storage, limits and retention](13-09-storage-limits-and-retention.md) · Up: [13. The brain](README.md) · Next: [13.11 Interfaces](13-11-interfaces.md)
<!-- nav:end -->
