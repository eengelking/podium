---
name: podium-epic-create
description: How to file a new Podium epic and its child issues so that orchestrating agents can work it - the epic body (design basis, order-of-work table with waves, dependencies and a Parallel column, gates, checklist) and the child issues (Part of, Depends on, files likely touched, decided points). Load this when the maintainer asks to create an epic, break a spec or large feature into issues, plan a milestone's work, "make an epic for ...", add children to an existing epic, or reorder one; and when filing an issue that belongs to an epic. Use it even if the word "epic" is not said, for example "turn this spec into issues". To pick up and work an epic that exists, use podium-epic-work.
---

# Creating an epic

An epic tells an orchestrator three things without anyone being present: **what is decided** (the design basis), **what can start** (waves, dependencies, shared resources) and **what already happened** (which children are done, with their PR). `podium-epic-work` reads it and writes to it, and `node scripts/epic-status.mjs` parses it. So the shape matters, and it is the one epic #1032 and its sub-epic #1391 settled on. Filing an epic and its children is not authorization to start any of them (`CLAUDE.md`, Do Not).

For turning a spec into a dependency-ordered list in the first place, use `/eengelking:spec-writing`. For the body of one child, start from `/eengelking:github-issue-filing`'s template and add what this skill says. Voice: `/eengelking:documentation-voice-guide`.

## What an agent reads, and so what must be there

| Part of the epic | What an orchestrator does with it | If it is missing |
|---|---|---|
| **Design basis**: dated decisions, who made them | Treats them as binding on every child, and edits it first if a child needs to change one | Each child re-decides, and two children disagree |
| **Order of work** table: wave, issue, what, depends on, parallel?, DONE | Picks the first READY row; `epic-status.mjs` reads the *Issue* and *Depends on* columns | It cannot tell what is startable, so it asks |
| **Mockups** table: file, what it shows, status, issues that cite it | Finds the accepted mockup for a child with UI, and which file is current when an older page and a board draw the same element | It searches `mockup/` and the issues by hand, or builds to a superseded page |
| **Shared-resource rules** | Decides what may run beside what | Two agents edit the same files, or hold the database lock together |
| **Gates that are not issues** | Stops before starting | A UI issue starts with no accepted mockup |
| **Checklist** `- [ ] #N` | Ticks it on merge; the script compares it with GitHub | The epic cannot show drift |
| **Definition of Done and Validation** | Knows when the whole epic is finished | It stays open forever, or closes early |

## Steps

1. **Settle the questions only the maintainer can answer** before writing a line, one at a time: the goal, what is out of scope, the milestone, any decision that changes the order. Write each answer into the Design basis with today's date and "maintainer". Do not decide for them, and do not write an open point as if it were decided: put it in the child that needs it as "decide before code".
2. **Find what exists.** Check for a duplicate epic (`gh issue list --state all --label epic --search "<words>"`), the spec and DECISIONS entries it rests on, the mockups in `mockup/`, and the milestone (`gh api repos/:owner/:repo/milestones`). Reuse an existing mockup, never plan a second one for the same element (`/podium-mockup`).
3. **Split into children** by what a PR can hold: one Definition of Done, one reviewable change, one `db` schema change at most. A child that does two kinds of work (a schema and a screen) is two children. If a child needs a decision first, it still gets a row, marked as waiting.
4. **Give each child its dependencies and its shared resources.** Dependencies are issues that must be *merged* first. Then mark what it shares: the `db` label for any change to the store interface or an adapter; the files it will touch, especially `plugin/claudecode/hooks/register.ts`, `plugin/core/` and `contract.ts`; whether it changes the harness contract (live test); whether it has UI (mockup gate). Two children that share a resource are Serial, and the epic states the order.
5. **Compute the waves.** A child with no dependencies is wave 1; any other is one more than the highest wave among its dependencies. Within a wave, list in the order they should run. Count the longest chain and name it as the critical path, so the maintainer sees what sets the length.
6. **File the epic first,** from `resources/epic-template.md`, with the table rows as `#TBD` and the labels `epic` plus the area labels and the milestone. This gives you the epic number the children need.
7. **File each child** from `resources/child-template.md`, in wave order, with `**Part of:** #<epic>`, `**Depends on:** #a, #b` (or `none`), its labels (`db`, `ui`, `mod`, `server`, the milestone label), and the milestone. The `Depends on:` line is the one the epic's table must match, so write it once, exactly. Do not paste the epic's rules into a child: link them.
8. **Fill the epic.** Edit the table with the real numbers (the What cell is one short sentence on one line: detail belongs in the issue, and a merged issue's hand-off goes in its own body, `/podium-epic-work`), the Checklist (one `- [ ] #N (vX.Y, what)` line per child, and a final `documentation-sync` pass line), and the Parallel column. Fill the **Mockups** table too: one row for every file in `mockup/` that the epic or a child names (`node scripts/mockup-inventory.mjs` lists the files; grep the epic and the children for `mockup/` and `podium-.*\.html`), with what it shows, its status (a kind, alignment board or mockup, plus a state: draft, accepted, or superseded by which file) and the issues that cite it. An epic with no UI keeps the section and says "none". An existing epic that lacks the section gets it, built the same way, when a child is added. Re-read it with `gh issue view` and check that no `#TBD` or `<placeholder>` is left.
9. **Check it parses:** `node scripts/epic-status.mjs <epic>` must list every child as READY or BLOCKED (for a new epic none is DONE), with no drift. If it finds no table, the column headings are wrong.
10. **Tell the maintainer:** the epic and its children, the waves and critical path, the shared resources that force an order, and every open point. Stop there. Do not start a child.

## Rules that keep it workable

- **Every mockup the epic or a child cites is in the epic's Mockups table.** A child that names `mockup/<file>` that the table lacks is a defect: add the row the same day, when the issue is filed or edited. The status moves from draft to accepted when the maintainer accepts the board (the orchestrator edits it).
- **The epic has no code and no `Closes #N`.** Each child has its own Definition of Done and its own `Closes #N` on its PR.
- **One place for each fact.** The design basis lives in the epic. A child links to it and does not copy it. A decision made later is edited into the epic the same day.
- **A child names the files it will likely touch.** It is a guess, labelled as one, but it is what lets an orchestrator tell whether two children can run side by side without reading both diffs.
- **Closing issues of a milestone are not children.** The documentation review, the dependency update, the prep and the release come from `/podium-pre-release`; the epic's last checklist line only records that the `documentation-sync` pass ran.
- **Changing the order later** (a child moves wave, splits, or is dropped) is an edit to the epic that day, with a line in the Design basis or the row saying why. Never delete a row: mark it dropped with the reason, so the history stays.
- **Do not copy the format blindly:** a small epic of three children needs the table and checklist, and the slot rules only if a child has the `db` label. Keep a section only if an agent would act on it; the Mockups section always stays, saying "none" when there is no UI.
