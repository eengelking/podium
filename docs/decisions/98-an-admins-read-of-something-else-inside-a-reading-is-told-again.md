---
title: "98. An Admin's read of something else inside one reading is told again"
description: "Another item read within 30 minutes is a new record and callout; repeating one is not. A record now keeps what it included, never the text."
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
  group channels, and an agent's prompt or answer that has changed. Each project the session was shown memories of follows.
- **The same conversation, feed or list with something newer in it** is told when the Admin reads it after the reading stopped
  being live (30 seconds with no read or ping): messages in a Chat conversation or group channel, stored Activity, a recording,
  a list of memories or requests, and a person's list of conversations.
- **A held message or an access request's reason** stays as it was: every read is a record of its own (#1389).

A record keeps what it included (ids, hashes and the time of the newest thing), never any text. The console names an Admin
once however many of their records are live.

## Why

The person is owed to know what was read, and a second question is not the first one.

## Not decided here

These stay part of the same reading until the maintainer decides them: what arrives while the read is live and is read at
once, paging back to older content (older messages, replies, pins), an agent's live Activity feed, and a project's logs.

## Cost

A person can get several identical lines for one visit. The record table holds one more column in every database.

<!-- nav:start -->
---

Previous: [97. My usage and My reporters have a page header](97-my-usage-and-my-reporters-have-a-page-header.md) · Up: [Decisions](README.md)
<!-- nav:end -->
