---
title: "91. Chat pins are kept from retention, and Chat search is a second in-process index, searched one audience at a time"
description: "Pins are one table that keeps a message from retention and delete. Chat search is an in-process index behind ChatIndex, with one route per audience."
group: "Project internals"
number: 91
date: "2026-12-13"
status: "accepted"
order: 91
---

# 91. Chat pins are kept from retention, and Chat search is a second in-process index, searched one audience at a time

*Since built (#1608): threads. The panel has a Thread tab, and a pin on a root pins its thread.*

*Decided with the maintainer on 2026-12-13, building #1036 from the accepted Chat board (`mockup/podium-align-chat.html`, PR #1603). It amends [DECISIONS 81](81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md), which allowed one file to import a search library.*

## Context

#1036 asked for pins and search in Chat. Chat keeps five audiences apart on purpose (#1034, DECISIONS 61, 69, 74 and 88): General and the public channels, My group, the group channels, the conversations of people and the Direct Messages each have their own tables and routes, so a missed filter cannot hand one audience's text to another. Chat also deletes old messages, so a message worth keeping must survive retention, and an Admin may remove anything, which must never be quiet. A search has to find a message a month later without showing a word of a conversation the person cannot read now, on SQLite, PostgreSQL and MariaDB alike. The brain had solved the same search problem for memories (DECISIONS 81), with the rule that only one file may import the search library. Threads were on the same board and turned out to be a separate piece of work.

## Decision

**Pins.**

- One table, `chat_pins`, holds the pins of every audience, keyed by the message id, which is unique across the audiences.
- The store never reads a message. The server checks every pin, unpin and pin read against the audience's own store, through the place each audience hands it.
- A pinned message is exempt from every age sweep of Chat and from **Remove all messages**, which keeps the pinned messages and their pins. Once unpinned, it is measured from its own date again, with no extra column.
- A pinned message cannot be deleted by its author (Delete is off and says why), and Edit stays on.
- Removing a public channel, a conversation or a Direct Message removes its pins with it. So does the hidden Direct Message sweep.
- "A pin makes the message a memory" is left to #1515.

**Who is told when a pin is removed.**

- An Admin who removes someone else's pin tells that person in the console, as a Warning in the lower-right corner that names the Admin. They are also told in `podium-reporter`, as a callout to the person that is never sent to the model. The callout is recorded before the pin is removed, as a stop of kind `pin_removed` owed to them.
- A removal in a shared place (General, a public channel, a group channel, a conversation of people) is told to everyone else who can read it, as an Info notice.
- The notice is stored once for each removal, in `chat_pin_notices`, and each person acknowledges it with a row of their own. It is not stored once for each reader.
- A person's own unpin in their own My group or Direct Message tells no one.

**Search.**

- Chat's search is an in-process index of its own, behind the `ChatIndex` interface. Its one implementation, `chatIndex.ts`, is the second file allowed to import the search library. This amends DECISIONS 81's one-file rule.
- The index is cut into one part for each conversation, so no figure crosses a conversation the person cannot read.
- It is fed from `Storage`, with no database full-text search, and every hit is checked again through the audience's own store before it is answered.
- There is one `POST` route for each audience, keeping the #1034 separation, and the console merges the pages: pinned first, then the newest. The words are in the body, never in an address or a log.

**An Admin's search.**

- A named Admin may add group channels they are not a member of, but only the ones they pick, never every channel.
- The search follows the group channel read of #1490: the warning with Cancel, every member told in the console and in `podium-reporter`, and the Admin log without the words. It records each read before anything is searched.
- The admin secret cannot search Chat at all. An Admin reading as a person searches their own conversations, never that person's.

**Threads** move to #1608. The right panel ships with the Members and Pinned tabs only.

## Why

- A pin that retention or a delete could remove would fail the one job the issue gives it: pin an incident message, and find it first a month later.
- One pin table, checked against each audience's own store, adds no route that can read across audiences. A pin route of one audience can only find that audience's message.
- An Admin's power to remove is a power to stop, and PROJECT.md says it is told to the person it affects, in words, in both places.
- One notice row for each removal keeps a busy public channel from writing a row for every person on the server. Acknowledging it per person still lets each person close their own.
- A route for each audience keeps the separation the rest of Chat relies on, and `chatSeparation.test.ts` can check it.
- The brain's index design already answers the hard parts on every database: the split parts (P1), the re-check through `Storage`, and the contract over every implementation. A second index behind its own interface reuses that design without mixing memories and messages.
- Picking channels by id, behind the warning, makes an Admin's search a series of reads the members can see, and never a sweep of every private channel.

## Alternatives

- **A pin column on each message table.** Declined: five tables, five migrations in every adapter, and five ways to drift, for the same fact.
- **Let retention remove pinned messages, or have Remove all messages remove them.** Declined by the maintainer: Remove all messages keeps pinned messages, and the issue's own test needs a pinned message to last.
- **One notice row for each person told.** Declined: in General that is a row for everyone who can sign in, for every unpin.
- **One search route that returns every audience.** Declined: one answer would hold the text of several audiences, which #1034 forbids.
- **The databases' own full-text search.** Declined, as in DECISIONS 81: three engines that rank, stem and page differently, and SQL outside the adapters' plain queries.
- **Put Chat's messages in the brain's `MemoryIndex`.** Declined: memories and messages have different access rules, fields and ranking, and one index would carry both sets of rules.
- **Let an Admin search every group channel at once.** Declined: it would read every private channel with one click and tell no one in particular.
- **Build threads in the same issue.** Split to #1608, so pins and search could ship without a new message column.

## Cost

- Two files now import the search library, and the guard in `memoryIndex.test.ts` names both.
- The index is held in memory and read again after a restart, one part at a time, as searches need them.
- A pinned message outlives the Admin's retention period for as long as it stays pinned. An Admin who wants it gone unpins it first.
- The console makes up to five requests for one search and merges them, and pages only the first 1,000 merged results.
- **Open the conversation** opens a result's conversation at its newest messages, not at the message itself.

<!-- nav:start -->
---

Previous: [90. Mockups are one board per element, with the app inside dotted frames and a shell palette of their own](90-mockups-are-one-board-per-element-with-the-app-inside-dotted-frames-and-their-own-shell-palette.md) · Up: [Decisions](README.md) · Next: [92. podiumctl can run the database a person chooses, in a container beside Podium, with durability kept on (#1624)](92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md)
<!-- nav:end -->
