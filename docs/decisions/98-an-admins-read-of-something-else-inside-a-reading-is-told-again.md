---
title: "98. An Admin's read of something else inside one reading is told again"
description: "Another item, or a return to a live Activity feed, within 30 minutes is a new record and callout. A record now keeps what it included, never the text."
group: "Project internals"
number: 98
date: "2026-12-24"
status: "accepted"
order: 98
---

# 98. An Admin's read of something else inside one reading is told again

*Decided by the maintainer on 2026-12-24 on #1458. It amends [7.7](../spec/07-server/07-07-hardening.md#chat-1034).*

## Context

Reads of one thread by one Admin less than 30 minutes apart were one reading: one record line and one callout. A different
question or plan in the same session, read 20 minutes later, was not announced.

## Decision

Inside the 30 minutes, a read of a different item is a new read: the person is told again in `podium-reporter` and gets a new
record line. Loading or repeating the same item is not told again. The notice wording does not change.

- **A separate item** is told at once: another ask, another memory, another memory's log, another request, another search of
  group channels, and an agent's prompt, answer or waiting ask that has changed. Each project the session was shown memories of follows.
- **The same conversation, feed or list with something newer in it** is told when the Admin reads it after the reading stopped
  being live (30 seconds with no read or ping): messages in a Chat conversation or group channel, stored Activity, a recording,
  a list of memories or requests, and a person's list of conversations.
- **An edit is newer content** (decided by the maintainer on 2026-12-24). A message, or a memory, that was read, then edited, and read
  again after the reading stopped being live is told again with a new record. This holds for every Chat read, a search of group
  channels, a memory that is opened, searched for or listed, and a request (its memory edited, or the request decided, since).
  An answer added to a waiting ask since it was read, in the console or the terminal, counts the same way. The Admin's own
  answer does not.
  A search of a project's memories is recorded before it is made, so it takes the newest change of any memory of the project.
- **The record is made from what is served.** A list or page is put together first, the record is made from those very rows, and
  nothing is sent when it cannot be made.
- **A held message or an access request's reason** stays as it was: every read is a record of its own (#1389).

A record keeps what it included (ids, hashes and the time of the newest thing), never any text. The console names an Admin
once however many of their records are live.

## A return to a live Activity feed

*Decided by the maintainer on 2026-12-24.* An Admin who comes back to a session's live Activity feed
(`GET sessions/:id/agents/:agentId/activity`) inside the 30 minutes is told of again, on every return, even when nothing changed.

A return is a fetch made after that Admin's earlier visit ended. A visit lasts while their fetches keep their own viewer lease: the
interval the fetch asked for plus 15 seconds (20 to 75 seconds). Polling and refreshes inside it are one visit, so steady polling
makes one record however long it goes on. A ping renews no visit, so a hidden tab, which stops fetching but may go on pinging, is
a return when it is opened again. A restart of the server ends every visit. The visit is one of the things the record holds, so no
column changes.

A return cannot feed itself: the signal it sends makes no console fetch the feed, and another record needs a lapse of 20 seconds or
more between fetches.

## Why

The person is owed to know what was read, and a second question is not the first one.

## What stays part of the same reading

*Decided by the maintainer on 2026-12-24.* These are left as built, and none of them tells the person again:

- New content that arrives while the reading is live and is read at once.
- Paging back to older content (older messages, replies, pins, older Activity).
- New entries in a project's log.

## Cost

A person can get several identical lines for one visit. The record table holds one more column in every database.

<!-- nav:start -->
---

Previous: [97. My usage and My reporters have a page header](97-my-usage-and-my-reporters-have-a-page-header.md) · Up: [Decisions](README.md)
<!-- nav:end -->
