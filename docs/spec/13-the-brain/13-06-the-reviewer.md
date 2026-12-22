---
title: "13.6 The reviewer"
description: "A hand-run review that flags problem memories and proposes changes. A project member runs it, and a person approves each change."
group: "Reference"
section: "13.6"
order: 6
---

# 13.6 The reviewer

A project memory is text that other people's agents may act on. Some will be wrong, stale, a duplicate, or an
attempt to steer another agent. The reviewer looks for those and flags them. It never removes one.

## 13.6 What it is

Podium never starts or stops an agent (section 1). So the reviewer is not a service in Podium. It is an agent definition and two
tools that ship with `podium-reporter`, run in a person's own harness on that person's model and tokens, and the console says so.

**It is a manual process.** A **project member** runs it over the project's memories, and a person may run one over their
own. Later, Podium is expected to create orchestration agents of its own for this work, which is out of scope here
([section 11](../11-out-of-scope-and-deferred.md)).

A run needs the Admin flag **Brain** on, the runner's reporter mode on with `readwrite`, their **Reviewer** switch on, and a
run started in the console.

## 13.6 What a run may read

A run is started for **one project**. It may read that project's memories, when the starter is a member, and the
starter's own memories of that project. **No run reads another person's personal memories.** A review runs in the starter's own
session, so what it reads is in that session's transcript, recording and answers.

**There is no Admin-run review.** A run is a member's.

## 13.6 What it may do

- `podium_brain_review_queue` lists the memories a run may look at, oldest unreviewed first, with the reason each was queued: new,
  downvoted, flagged, possible duplicate, superseded by something heavier, or not checked for a long time ([13.2](13-02-the-memory.md)).
  A memory a person asked the review to look at again comes before them all (below).
- `podium_brain_review_propose` records a **proposal** against one memory: `flag` (a reason and a note), `edit` (the new text),
  `merge` (this memory into another, as a `supersedes` edge) or `delete` (a reason).

A proposal changes nothing. It is a row in a **review log** with the run, the reviewer's agent id, who started the run, the
memory, the version the proposal is against, the change, the reason and the time. A proposal against a project memory becomes a
request to its maintainers ([13.3](13-03-who-can-read-and-write.md)).

## 13.6 A run belongs to one session

The console asks which of the starter's live sessions in that project will do the run, shows what it may read and an estimate of
its size (how many memories, and about how many input tokens: the characters of the bodies of the memories the run may read,
divided by 4, to the nearest thousand, never counting another person's personal memories), and asks for confirmation. The server **binds the run to that one session id** and refuses every review call from any
other session. Until a run is started the review tools answer `403`. A run ends when the reviewer says so, when the starter ends
it, after 200 proposals or 2 hours, or when its session ends. A run reads at most 500 memories. Turning **Reviewer** or the
reporter's mode off ends the run at the next call.

A review call for a session whose run is over is refused `no-run` with how it ended (#1686): "This run ended: the Reviewer was switched off.", or the person
who started it ended it, it timed out after 2 hours, it made its 200 proposals, the reviewer said it was done, the session ended, or its starter left the
project. A run the brain's gate ended (the brain or the reporter's access went off) says so, until the server restarts, after which it reads as the Reviewer
switch. A session that never had a run is told how to start one. The answer goes to the agent; no line is shown in the terminal.

## 13.6 How a proposal becomes a change

1. The reviewer adds proposals to the log.
2. The approver reads each one: the memory, the change as a diff, and the reason.
3. The approver approves or rejects it. **Nothing is written until it is approved.** An approval makes a new version that names
   the review run and the approver, or trashes the memory for a `delete`.
4. A proposal against a version that has changed since is **stale**. It cannot be approved. The person who would decide it can
   instead (#1727):
   - **Dismiss** it: the proposal is removed with no reason, and the memory stays as it is.
   - **Ask again**: the review looks at the memory's current version and may propose again. The next run that may read the memory
     (for a project memory, any run of that project; for a personal one, its owner's runs) is shown it first, with the reason
     `asked-again`, even if that run has already been shown it and nothing else queues it, and only once. A memory the run may not
     read, or that its 500 leave no room for, stays asked, for as long as the proposal is kept ([13.9](13-09-storage-limits-and-retention.md)).

   Either takes the proposal out of the console's lists and counts. Rejecting it with a reason stays possible through the API.
5. The replaced text, like any trashed memory, is kept for **30 days** ([13.2](13-02-the-memory.md)).

**Who approves.** A personal memory's owner approves a proposal about it. A project's maintainers approve proposals about its
memories.

## 13.6 Limits

- A review log keeps proposals and their outcome for the retention period ([13.9](13-09-storage-limits-and-retention.md)). The
  proposed text lives only as long as the proposal is open or the change can still be undone.
- A run never reads a conversation, a prompt or a session. It sees the memories and the vote reasons it is allowed to.
- Every proposal's text is shown as text, never run, rendered as HTML or followed.

## Related

- [13.3 Who can read and write](13-03-who-can-read-and-write.md)
- [13.7 The reporter's tools](13-07-the-reporters-tools.md)

<!-- nav:start -->
---

Previous: [13.5 Sync with local memory files](13-05-sync-with-local-memory-files.md) · Up: [13. The brain](README.md) · Next: [13.7 The reporter's tools](13-07-the-reporters-tools.md)
<!-- nav:end -->
