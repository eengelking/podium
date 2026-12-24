---
title: "90. Mockups are one board per element, with the app inside dotted frames and a shell palette of their own"
description: "A mockup is one alignment board per element, extended and not redrawn. The app is drawn inside dotted frames, and the board's shell has its own palette."
group: "Project internals"
number: 90
date: "2026-12-11"
status: "accepted"
order: 90
---

# 90. Mockups are one board per element, with the app inside dotted frames and a shell palette of their own

*Decided with the maintainer on 2026-12-11, when the `/podium-mockup` skill was written. It changes the pattern "A mockup links `tokens.css` and has no `:root`" in `docs/PATTERNS.md`.*

## Context

`mockup/` holds over a hundred pages, many drawn from scratch for one change, several with their own scrollbars, and some that stopped matching the app. Agents made new pages instead of extending the one for the element, loaded the design skills inconsistently, and drew lookalikes of the app. The two alignment boards (`podium-align-brain.html` and `podium-align-project-requests.html`) worked well: sections that keep one idea each, questions with a recommendation next to what they ask about, a register, and a block of text the maintainer pastes back into the chat. Both used the app's own colors for the whole page, which made the board and the app hard to tell apart.

## Decision

A mockup is an alignment board, one per element (a screen or modal, at the level of a route), and a change to an element extends its board instead of making a new page. Every UI change gets a mockup first, a one-line fix included. The page has one scrollbar, its own, and nothing inside it scrolls.

The board's shell (navigation, hero, register, bottom bar) uses a palette of its own, defined as `--al-*` variables on `.al-shell` in the template of `/podium-mockup`. The app appears only inside dotted frames, drawn with `tokens.css` and the app's classes, so the two never mix. A mockup still has no `:root` block of its own, and no color outside that one palette block.

## Why

- One page per element keeps the record of how an element was designed in one place, and stops the cost of redrawing it.
- A different shell makes it plain what is the proposal and what is the page around it, and the app's own look inside the frames keeps the drawing honest.
- A fixed board format, with ids, a recommendation on every question and one pasted text, lets the agent apply the maintainer's answers without guessing.

## Alternatives

- **Keep the app's tokens for the whole page.** Declined: the shell and the proposal looked alike, and the page had no place of its own.
- **A free-form page for each change.** Declined: it is what produced the stale pile in `mockup/`.

## Cost

- The shell palette is hex values in the template, the one place outside `tokens.css` that holds colors in a mockup. They are a copy of the marketing pages' palette (`.claude/skills/podium-marketing-design/assets/page-start.html`), so the shell follows the marketing look, and a change to the app's palette does not reach it.
- Old pages stay in their own formats until someone converts them.
- A diagram is drawn twice, wide and stacked, so it can be read at 400 px.

<!-- nav:start -->
---

Previous: [89. A person's spend is counted once, in the group they have been in longest (#1518)](89-a-persons-spend-is-counted-once-in-the-group-they-have-been-in-longest.md) · Up: [Decisions](README.md) · Next: [91. Chat pins are kept from retention, and Chat search is a second in-process index, searched one audience at a time](91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)
<!-- nav:end -->
