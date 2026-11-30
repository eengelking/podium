---
title: "13.12 The brain as the harness's memory"
description: "Memory mode: what loads when a session starts, the search on every prompt, how native memory is handled, and the offline copy and outbox."
group: "Reference"
section: "13.12"
order: 12
---

# 13.12 The brain as the harness's memory

In `memory` mode the brain takes the place of the harness's own memory ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)). It needs the consent of
[13.1](13-01-what-the-brain-is.md). What each harness allows was tried live before this is built, and is recorded in
[13.5](13-05-sync-with-local-memory-files.md).

## 13.12 Native memory

The person turns the harness's own memory off. The reporter detects whether they did, suppresses it as a backup, and says which is
true. A suppression hook that fails leaves native memory on, so the reporter's status shows what the session is really using.
When a person turns `memory` mode on, they are offered a one-time import: the first-sync dry run of
[13.5](13-05-sync-with-local-memory-files.md), uploading only. The local files stay where they are. Sync does not otherwise run.

## 13.12 When a session starts

The reporter loads **summaries** (name and description) of the person's own memories of the project, their Global ones, and the
project's memories: pinned first, then by weight, to about 25 KB, with a line that says how many were left out. The block says it is
information, not instruction, and does not sit where the harness presents text as instructions. A body is opened with a tool.

## 13.12 Every prompt

When a person submits a prompt, the reporter runs the secret check, sends the text in a `POST /search` body, and attaches at most 5
matching summaries that are not already loaded. A prompt that matches a secret pattern is not searched. A search counts against the
session's rate limit. A task prompt given to a subagent is not searched. The text is stored for the person only
([13.13](13-13-the-record.md)). A search that fails or takes more than 2 seconds attaches nothing and does not hold the prompt.

## 13.12 What the person sees

The status line says **live** or **offline copy** with its date. Every fetch has a short timeout. A server that is rebuilding its
index answers `503 indexing`, and the reporter uses the copy.

## 13.12 When Podium cannot be reached

- The reporter keeps a dated copy of the person's own memories and the project's in **its own data folder**, readable by that
  user only, never in the harness's folder. No other person's personal memory is in it. It holds summaries and bodies, not resource content, and is removed when the mode is
  turned off.
- The copy **expires after 3 days** without contact. On contact, purged memories and a project the person no longer belongs to are
  removed.
- Saves and requests wait in an **outbox** and are sent as compare-and-swap writes, so an older write never buries a newer one. A
  write whose version is no longer current is kept as a conflict for the person, never dropped. Votes, flags and checked marks are
  not queued, and an approval never is.

A purge or a lost membership cannot reach a copy until the reporter is in contact again or the copy expires.

## Related

- [13.7 The reporter's tools](13-07-the-reporters-tools.md)
- [13.13 The record of who looked](13-13-the-record.md)

<!-- nav:start -->
---

Previous: [13.11 Interfaces](13-11-interfaces.md) · Up: [13. The brain](README.md) · Next: [13.13 The record of who looked](13-13-the-record.md)
<!-- nav:end -->
