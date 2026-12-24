---
title: "95. The reason a flag was cleared with is kept in the memory log and shown in My log and a memory's Log"
description: "The reason for clearing a flag is stored on its log line and shown to the owner and in the memory's Log, so it is kept text a purge must remove."
group: "Project internals"
number: 95
date: "2026-12-21"
status: "accepted"
order: 95
---

# 95. The reason a flag was cleared with is kept in the memory log and shown in My log and a memory's Log

*Decided by the maintainer on 2026-12-21 on #1680. It amends point 2 of [94](94-a-flag-can-be-cleared-with-a-reason-by-its-flagger-or-a-maintainer-and-not-relevant-is-a-fourth-down-vote.md), with its Alternatives and Cost, and [13.3](../spec/13-the-brain/13-03-who-can-read-and-write.md) and [13.13](../spec/13-the-brain/13-13-the-record.md).*

## Context

DECISIONS 94 asked for a reason when a flag is cleared and kept no copy of it. The accepted board of My memories (`mockup/podium-align-my-memories.html`, sections 33 and 34, Q9) draws the line "Cleared the flag on <name>. Reason: ..." in My log and in a memory's Log. The two could not both be built.

## Decision

The reason a flag is cleared with, 10 to 500 characters, is stored on the clearing's `unflag` entry of the memory log, for a flagger clearing their own flag and for a maintainer or owner clearing every flag. It is refused when it looks like a secret, and then nothing is cleared. It is shown in the owner's My log and in the memory's Log, which the owner of a personal memory or the maintainers of a project memory read. It is not in a project's log or record, a notice, a server log line, an agent's tool answer, Admin > Memories, or what an Admin who is not a member reads. A purge for an exposed secret and the purge of a person's own memories remove it with the memory's name.

## Why

The maintainer chose the board: whoever reads that a flag was cleared reads why. Keeping it on the log line gives it the log's own readers and its retention, with no new table or column beyond the log's detail.

## Alternatives

- Keep 94 as it was and draw no reason. Rejected by the maintainer.
- Show the reason in the project's log as well. Not drawn, so not built.

## Cost

The log now holds words a person typed, which may say something about the memory, so a purge has to remove them and the secret check is best effort. A reason given before this was never kept and cannot be shown. The reason a flag was made with is still in no log.

<!-- nav:start -->
---

Previous: [94. A flag can be cleared with a reason by its flagger or a maintainer, and "Not relevant" is a fourth down vote](94-a-flag-can-be-cleared-with-a-reason-by-its-flagger-or-a-maintainer-and-not-relevant-is-a-fourth-down-vote.md) · Up: [Decisions](README.md) · Next: [96. Settings > Tags changes only what you may change, and turning the brain off resets a machine](96-settings-tags-changes-only-what-you-may-change-and-turning-the-brain-off-resets-a-machine.md)
<!-- nav:end -->
