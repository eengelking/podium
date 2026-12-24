---
title: "89. A person's spend is counted once, in the group they have been in longest (#1518)"
description: "A person in several groups has spend counted once, in their longest-held group. Their other groups' figures leave it out."
group: "Project internals"
number: 89
date: "2026-12-07"
status: "accepted"
order: 89
---

# 89. A person's spend is counted once, in the group they have been in longest (#1518)

*Decided with the maintainer on 2026-12-07. Keeps the rule of #1390 and #1491, which had been accepted for now with this question left to revisit.*

## Context

A person can be in several groups (#1390), and the wall lists them under each (#1491). A group band, the Spend page and the group reports each put an amount against a group, so one rule has to say which group a person's spend goes to. #1390 and #1491 used the counted-once rule, and on 2026-12-05 the maintainer accepted it for now and asked for this follow-up (#1518).

## Decision

A person in several groups has their spend counted once, in the group they have been in longest (the lower group id on a tie, and an archived group is passed over). Their other groups' figures leave it out, and a band that lists them says they are counted in another group.

## Why

- Group figures add up to the total: no dollar is in two rows, and no row is a share of a person.
- No schema or history change: the stored figures and the store methods stay as they are.
- The daily rows hold one group id per person-day, so the reports can keep reading them as they are.

## Alternatives

- **Count a person's spend in every group they are in.** Declined: group figures would overlap and add up to more than the total.
- **Split a person's spend between their groups.** Declined: a group's figure would then be a share nobody spent, and the daily rows hold one group id per person-day.

## Cost

- A group's figure can be lower than what its people spent, and a group whose people are all counted elsewhere shows none for them.
- Which group counts follows from when a person joined, not from what the work was for, and nobody chooses it.
- The group is worked out when a figure is read or a daily row is written, so a change of membership can move the days the hourly rebuild writes again to another group (SPEC 7.2).

<!-- nav:start -->
---

Previous: [88. An Admin group has a private channel, and an Admin reads it only by name and with every member told (#1391)](88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md) · Up: [Decisions](README.md) · Next: [90. Mockups are one board per element, with the app inside dotted frames and a shell palette of their own](90-mockups-are-one-board-per-element-with-the-app-inside-dotted-frames-and-their-own-shell-palette.md)
<!-- nav:end -->
