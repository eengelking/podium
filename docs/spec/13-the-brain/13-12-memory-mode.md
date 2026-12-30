---
title: "13.12 The brain as the harness's memory"
description: "Memory mode: what loads when a session starts, the search on every prompt, how native memory is handled, and the offline copy and outbox."
group: "Reference"
section: "13.12"
order: 12
---

# 13.12 The brain as the harness's memory

In `memory` mode the brain takes the place of the harness's own memory ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)). It needs the consent of
[13.1](13-01-what-the-brain-is.md). What each harness allows was tried live before this was built, and is recorded in
[13.5](13-05-sync-with-local-memory-files.md).

## 13.12 Native memory

The person turns the harness's own memory off. The reporter detects whether they did, suppresses it as a backup, and says which is
true. In Claude Code the brain being the memory leaves out the system prompt's memory section and the instruction files of kind `memory`,
and the person is asked once for the session, in a notice that only they see (a toast and a line in the transcript), to turn native memory
off for good. The model never sees it, and the status line does not show native memory. A suppression hook that fails leaves native
memory on. A session that is resumed or forked keeps the memory it started with until `/compact` or `/clear`, and the person is told so.
OpenCode 2.2.5 has no memory of its own, so there is nothing to hide and nobody is asked. A Claude Code backend running inside OpenCode may bring Claude Code's own memory with it. That was
not run (#1431: no such backend was available to try), so it is an exclusion and not a promise: the reporter in OpenCode neither detects nor hides it, and the
person turns that memory off in the backend itself, as Claude Code's own notice says.
When a person turns `memory` mode on, they are offered a one-time import: the first-sync dry run of
[13.5](13-05-sync-with-local-memory-files.md), uploading only. The local files stay where they are. Sync does not otherwise run.
How it runs (#1411): the person asks in the console (Harness memory tab, after a question), the server keeps the ask per reporter, and the next `GET /load` of that reporter says `importAsked`. The reporter then reads its memory folder once with the harness's format, runs the secret check, and uploads the list (`POST /sync/uploads`, `kind: import`), the one call a reporter in `memory` mode may make to the sync routes, and only while it is asked. The upload ends the ask, and so does an empty list the reporter sends when there is nothing to list for a reason that stays (an empty or unreadable folder, more than 1000 files, a refusal), so the next session does not list again and the person is not told twice; the listing runs once for a session, and a `/compact` or `/clear` does not repeat it. A file whose text one of the person's memories in the folder's project already has is not made again, and the console says how many were left out. The person approves in My memories > Import, and approving makes each file with no secret a personal memory at once, in the project the folder was listed in (a Global memory, of type user or feedback, when it had none); the files are not touched and nothing is deleted. A reporter that has no such files does nothing: OpenCode 2.2.5 has no memory files (#1410), so its reporter ignores `importAsked`, and the console says so instead of offering the import.

## 13.12 When a session starts

The reporter loads **summaries** (name and description) of the person's own memories of the project, their Global ones, and the
project's memories: pinned first, then by weight, to about 25 KB (the cut counts characters), with a line that says how many were left out.
The server sends at most 200 summaries ([13.11](13-11-interfaces.md)). The block says it is information, not instruction, and does not sit
where the harness presents text as instructions. A body is opened with a tool. A load that is late for the first message is carried by the next prompt.
In OpenCode the load is a message of its own that the `context` hook puts in front of every request's messages (an instruction entry would be presented as instructions, and
a changed prompt is stored and shown as the person's own words). The text is built once for a load and given again, byte for byte, on every request, so the
provider's cache holds. A subagent's requests carry the root session's load, and a load that lands late is in the next request.

## 13.12 Every prompt

When a person submits a prompt, the reporter runs the secret check, sends the text in a `POST /search` body, and attaches at most 5
matching summaries that are not already loaded. A prompt that matches a secret pattern is not searched. A search counts against the
session's rate limit. A task prompt given to a subagent is not searched. The text is stored for the person only
([13.13](13-13-the-record.md)). A search that fails or takes more than 2 seconds attaches nothing and does not hold the prompt.
In OpenCode the matches are a synthetic message (`resume: false`) added in the `prompt` hook: it reaches the model before the prompt, is stored, so it stays the same on
every later request, and is not shown as the person's words. A subagent's task prompt also runs that hook, so a session is told to be a child by its `parentID`, which OpenCode
is asked for because `session.created` can arrive after the hook, and a child is not searched. Neither is a message or notice the reporter itself submitted for Podium, a command, or a prompt that
holds a secret. Every wait has the reporter's own deadline, because OpenCode puts no time limit on a hook.

## 13.12 What the person sees

The status line says `live brain` when Podium answered the last load or search, and `offline copy, <date>` when the copy did. It says nothing of the
brain when no one answered, or when the brain is off. The words follow the last answer. Every fetch has a short timeout.

The memory work of a first turn shares one budget of 5 seconds. The first report of the session (2 seconds at most), the load and the search
(2 seconds at most) take what is left of it, so the hold does not grow with the number of hooks. The call gives up about 0.6 seconds before the hook does, so that the
copy can answer in its place. A Podium that could not be reached is remembered for 30 seconds, and the copy answers at once. A load that failed is asked
for again on a prompt after 30 seconds. A server that is rebuilding its index answers `503 indexing`, and the reporter uses the copy.

## 13.12 When Podium cannot be reached

- The reporter keeps a dated copy of the person's own memories and the project's in **its own data folder**, readable by that
  user only, never in the harness's folder. No other person's personal memory is in it. It holds summaries and bodies, not resource content, and is removed when the mode is
  turned off.
- The copy is filled by the session-start load and by what a session opens or searches. It **expires after 3 days** without contact. After an outage the
  load is asked for again, and that is how a purge, or a project the person no longer belongs to, reaches the copy: what the load no longer holds is
  removed on that contact.
- Saves and requests wait in an **outbox** and are sent as compare-and-swap writes, so an older write never buries a newer one. A
  write whose version is no longer current is kept as a conflict for the person, never dropped. Votes, flags and checked marks are
  not queued, and an approval never is.
- Each conflict is told to the person once, in one line only they see and the model never gets (#1686): "Podium: your offline save of "<name>" was not
  applied: <why>. It is kept on this machine and is not sent again." (a new memory and a request are named as such). Claude Code shows a toast and a transcript
  line, OpenCode a toast and a board line. A line that cannot be shown (no terminal attached) is kept and shown at a later contact, in this session or a later one.

- What the copy serves a session is noted (the session, the way, the project and the ids, never a text) and sent to the server when the
  reporter is back in contact (`POST /shown`, [13.11](13-11-interfaces.md)), where it joins the record of what the session was shown
  ([13.9](13-09-storage-limits-and-retention.md)). Until it is taken it waits in the outbox, at most 500 notes.

- The reporter says in its report the copy's date (its last contact) and how many memories it holds, and the name, kind and time of each waiting change, never a text or a path ([13.11](13-11-interfaces.md), #1693), so the person sees them in the console ([13.8](13-08-the-console.md)). The console shows the last report: a machine that cannot reach Podium cannot say what it queued since.

A purge or a lost membership cannot reach a copy until the reporter is in contact again or the copy expires.

## Related

- [13.7 The reporter's tools](13-07-the-reporters-tools.md)
- [13.13 The record of who looked](13-13-the-record.md)

<!-- nav:start -->
---

Previous: [13.11 Interfaces](13-11-interfaces.md) · Up: [13. The brain](README.md) · Next: [13.13 The record of who looked](13-13-the-record.md)
<!-- nav:end -->
