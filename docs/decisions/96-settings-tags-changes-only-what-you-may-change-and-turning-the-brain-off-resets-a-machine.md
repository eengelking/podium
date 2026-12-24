---
title: "96. Settings > Tags changes only what you may change, and turning the brain off resets a machine"
description: "A tag change touches your memories and those you wrote where you maintain the project. Brain off resets a machine's mode and folder sync."
group: "Project internals"
number: 96
date: "2026-12-21"
status: "accepted"
order: 96
---

# 96. Settings > Tags changes only what you may change, and turning the brain off resets a machine

*Decided by the maintainer on 2026-12-21 on #1689. It amends [13.8](../spec/13-the-brain/13-08-the-console.md) and [13.11](../spec/13-the-brain/13-11-interfaces.md).*

## Context

The accepted board of My memories (`mockup/podium-align-my-memories.html`, sections 28 to 30) draws Settings > Memories and Settings > Tags. Building them showed places where the board and the server disagreed: the board counts any memory a person wrote as theirs, although only a maintainer changes a project memory ([13.3](../spec/13-the-brain/13-03-who-can-read-and-write.md)); it resets a machine's mode and folder sync when the brain is turned off, although the server kept both; and it says an Admin sets the sync safety limits, which are fixed.

## Decision

1. A tag rename or delete changes the person's personal memories, and the project memories they wrote in projects they maintain. A project memory they wrote elsewhere is unchanged and counts under "By others".
2. Turning a machine's brain off sets its mode back to `sync` and its folder sync to `off`, in Settings > Memories and in My reporters. The access chosen (`read` or `readwrite`) is kept. The server refuses a folder sync for a machine that is off.
3. The Safety limits section does not say that an Admin sets the limits.

## Why

A tag change must not be a way around the maintainers' say over a project memory. Turning the brain back on asks only about reading and writing, so it must not also bring back Memory mode or a folder sync that was never asked about again. A page says only what is true.

## Alternatives

- Change every memory the person wrote and send a request where they are not a maintainer. It needs a flow the board does not draw.
- Change personal memories only. It hides a maintainer's own project memories under "By others".
- Keep the mode and folder sync while the brain is off. It restores them without their questions.

## Cost

A person who turns the brain off and on again chooses the mode and the folder sync again. A project memory the person's agent wrote as maintainer stores only the agent, so it counts under "By others".

<!-- nav:start -->
---

Previous: [95. The reason a flag was cleared with is kept in the memory log and shown in My log and a memory's Log](95-the-reason-a-flag-was-cleared-with-is-kept-in-the-memory-log-and-shown-in-my-log-and-a-memorys-log.md) · Up: [Decisions](README.md) · Next: [97. My usage and My reporters have a page header](97-my-usage-and-my-reporters-have-a-page-header.md)
<!-- nav:end -->
