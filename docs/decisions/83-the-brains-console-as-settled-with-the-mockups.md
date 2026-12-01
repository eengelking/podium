---
title: "83. The brain's console, as settled with the mockups"
description: "The person is told of their own access changes, the join and leave alert lasts 30 days, and an Admin sorts a person's memories by date or state only."
group: "Project internals"
number: 83
date: "2026-11-30"
status: "accepted"
order: 83
---

# 83. The brain's console, as settled with the mockups

*Amends 82 (access notices, the join, read and leave alert, and the version window) and the body limit. Builds on 63 (the Admin read registry) and 69 (owed notices). The rules are in SPEC 13.2, 13.3, 13.7, 13.8, 13.9 and 13.13.*

## Context

Drawing every console view of the brain (#1388) raised questions the spec did not answer, or answered in a way that did not
work on a page: a person could lose access without hearing of it, an alert nobody can dismiss had no end, headers could not
sort a person's memories at all, and the version window counted releases that have no brain.

## Decision

- **A change to a person's access is told to that person**, as well as to the maintainers.
- **A change that alters who the maintainers are is told to those from before it and those from after it.**
- **A person who loses one way into a project and keeps another** is told that they left it and still have access.
- **A memory's body holds up to 10,000 characters**, not 8,000. Each resource stays at 8,000.
- **A memory shared between two accounts is the offer** of SPEC 13.3: each person has their own copy. There is no new kind.
- **The join, read and leave alert shows for 30 days** and then leaves the page. Its record line is permanent.
- **An Admin sorts a person's memory list only by a date or by state.** There is still no search or tag filter.
- **The brain's version window never reaches below 1.8.**
- **Lists page at 25, 50 or 100**, as the rest of the app does, and the Memory tab joins Output and Background in the Activity
  window.
- **My reporters shows an older reporter as needing an update, and a token reporter that 1.8 refuses as refused.**

## Why

- Taking access away is an Admin's power to stop something, and the person it affects is told (PROJECT.md).
- An alert with no end would stack on the page, and the record keeps the fact.
- A sort by name would let an Admin find one memory among thousands, which is what refusing search prevents. A date or a state
  says nothing about the text.
- A reporter with no brain code cannot be "supported" by a window that counts releases.
- A person upgrading to 1.8 whose token reporter stops would otherwise see only a machine that went quiet.

## Alternatives

- **Tell only the maintainers.** Rejected: a person would learn of lost access by finding memories gone.
- **Let the alert stay for ever, or let maintainers dismiss it.** Rejected: the first stacks, and the second lets a maintainer who
  is the Admin's ally hide it early.
- **Sort every column.** Rejected: a name is part of the memory's content.
- **Keep the list in a fixed order.** Rejected: thousands of rows with no way to see the newest or the flagged ones.

## Cost

- The server has to remember a refused token reporter and whose it was, which it does not do today (#683, #684).
- A person gets more notices, one for each change to their own access.
- After 30 days a maintainer who never looked sees the alert only in the record.

<!-- nav:start -->
---

Previous: [82. A memory is a person's or the project's, the brain can be the harness's memory, and who looked is on record](82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md) · Up: [Decisions](README.md) · Next: [84. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)](84-settings-hook-ingest-uses-the-reporter-port-with-a-certificate-and-a-command-that-renews-it.md)
<!-- nav:end -->
