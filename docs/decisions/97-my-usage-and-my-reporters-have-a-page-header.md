---
title: "97. My usage and My reporters have a page header"
description: "Both pages show their title and one description, as the Admin pages do. The banner above says much the same again."
group: "Project internals"
number: 97
date: "2026-12-22"
status: "accepted"
order: 97
---

# 97. My usage and My reporters have a page header

*Decided by the maintainer on 2026-12-22 on #1614. It amends [8.1](../spec/08-ui/08-01-what-the-ui-must-do.md).*

## Context

#1209 had Chat, My reporters, My usage and Traffic start at their content, with a visually hidden `h1`, because the top bar's pill and the row under it already give the name and the description. The accepted mockups of My usage and My reporters draw a page header.

## Decision

My usage and My reporters show the page header the other pages use: a title and a one-line description, with My usage's Export beside the title. This reverses #1209 for these two pages only. Chat and Traffic, the pill and the row under the top bar do not change.

## Why

A page without a heading of its own reads as unfinished beside the pages that have one.

## Cost

The page's name is on the screen twice, and the header's description repeats much of the row's. The body starts lower.

<!-- nav:start -->
---

Previous: [96. Settings > Tags changes only what you may change, and turning the brain off resets a machine](96-settings-tags-changes-only-what-you-may-change-and-turning-the-brain-off-resets-a-machine.md) · Up: [Decisions](README.md) · Next: [98. An Admin's read of something else inside one reading is told again](98-an-admins-read-of-something-else-inside-a-reading-is-told-again.md)
<!-- nav:end -->
