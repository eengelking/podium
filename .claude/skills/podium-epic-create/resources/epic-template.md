<!-- Replace every <...>. Delete a section only when the skill says it can go. Labels: epic, the areas, the milestone label. -->
# Epic: <what this delivers, in one line>

**Type:** enhancement (tracking issue; no code of its own)
**Reference:** <spec pages, DECISIONS entries, the Mockups section below, related and superseded issues>

## Context

<Why this exists, in a few sentences: what is broken or missing today, what the maintainer decided and when. A reader with no
session context must be able to follow it.>

## Design basis

Decisions made so far. Each child issue starts from these, and a child that needs to change one edits this issue first.

- **<Topic>.** <The decision.> (decided <YYYY-MM-DD>, maintainer)
- **Scope of <release>.** <What is in.>
- **Non-goal for now:** <what is deliberately not done.>

## Order of work

**Waves** come from each issue's `Depends on:` line: an issue starts only when everything it depends on has **merged**, so each
wave waits for the one before. The longest chain is <n> waves; the critical path is **<#a, #b, #c>**.

How to read the **Parallel?** column. The default for this repository is one issue at a time. **Yes** means the issue may run
beside others in its wave only when the maintainer says to (`CLAUDE.md`, Issue Management). **Serial** issues run one after
another, in the order given, because they share something that cannot be edited side by side:

- Issues with the `db` label share the store interface, every adapter's schema and migration, `contract.ts` and the machine's
  database lock: **one `db` issue in progress at a time** for the whole epic.
- <Any two issues that edit the same files, and the order, for example `#B starts after #A has merged`.>
- An issue with UI waits for the accepted mockup of <#mockup issue>.

| Wave | Issue | What | Depends on | Parallel? | DONE |
|---|---|---|---|---|---|
| 1 | #TBD | <what it delivers, one short sentence on one line> | none | Yes | |
| 2 | #TBD | <what it delivers, one short sentence on one line> | #TBD | Serial (`db`) | |

**Gates that are not issues.** <For example: the maintainer accepts the mockups before UI work; a spike must record its findings
before the issues that use them.> A change to this table is made in this issue the same day.

Not scheduled yet: <ideas that came up and are not planned.>

## Mockups

The accepted mockup is the source of truth. Every file is in `mockup/`. Where an element has an alignment board (`podium-align-*`),
the board is the one to build to; an older page for the same element is history. Every mockup the epic or a child names is a row,
and a new one is added the same day as the issue that cites it. <An epic with no UI says "none".>

| Mockup | Shows | Status | Issues that cite it |
|---|---|---|---|
| `podium-align-<element>.html` | <the element and the states it draws> | Alignment board, draft or accepted | #TBD |
| `podium-<element>.html` | <the element> | Mockup, superseded by `podium-align-<element>.html` | #TBD |

## Requirements

- Each child has its own issue, Definition of Done and `Closes #N`. This issue has none.
- Every child with a visible change has an accepted mockup (light, dark, narrow, linking `tokens.css`) before any UI code.
- Every child that changes storage changes every adapter in the same PR, with its contract case passing on each.
- A child that touches the harness contract considers every harness and runs `podium-live-test`.
- When a child finds the order wrong, this issue is edited the same day.

## Definition of Done

- Every child above is closed by its own merged PR.
- <What a person or an agent can do when the whole epic is finished.>
- A `documentation-sync` pass has run against this epic's docs.

## Out of Scope

- <What is excluded, including what looks as if it belongs.>

## Validation

- Each child's own Validation passes.
- `npm test` and `npm run build` on `development` after the last child merges.

## Checklist

- [ ] #TBD (<vX.Y>, <what>)
- [ ] `documentation-sync` pass completed (Definition of Done)
