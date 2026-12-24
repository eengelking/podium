---
name: podium-epic-work
description: How an orchestrator works an epic in Podium - reading the epic and what is really in progress, choosing the next item that is not blocked (and whether it can run beside work already in flight), starting it, and writing the result back into the epic after its PR merges. Load this when the maintainer says "pri" followed by an epic number, "wni" for an epic, "work on epic N", "what is next in the epic", "can this run in parallel with that", or "update the epic"; when an issue has a Part-of line naming an epic and you are about to start or finish it; after `prm` for an issue that belongs to an epic; and when a UAT pass compares an epic's pages with their mockups. Use it even when the request never says "epic", for example "start the next brain issue". To file a new epic and its children, use podium-epic-create.
---

# Working an epic

An epic is a tracking issue with no code of its own. Its body is the one map that every session and every agent reads to learn what is done, what is claimed, what waits for what, and which closed issues hold what they left behind (each in its own `## Hand-off` section). It is only as good as the last person who kept it true, so this skill has two halves: **read it and start**, and **write it back after the merge**. The epic is edited on GitHub and never in a PR.

`/eengelking:github-issue-workflow` owns the lifecycle of one issue (plan-mode research, the task list, the checklist, Validation). This skill adds what the epic changes: which issue, whether it is safe beside the others, and what you owe the epic afterward.

## 1. Read the epic

Do all of it before choosing. Nothing here claims anything.

1. **The epic itself:** `gh issue view <N> --json title,state,labels,milestone,body,comments`. Read the whole body, and the comments, which can hold rulings. Five parts matter most: the **Design basis** (decided, and binding on every child), the **Order of work** table with the text that explains its Parallel column, the **Mockups** table (which file to build to, and which are superseded), the **shared-resource rules** (one `db` slot, files two issues cannot both edit), and the **Gates that are not issues** (accepted mockups, a spike that must record its findings first).
2. **What is really done and claimed:** `node scripts/epic-status.mjs <N>`. It reads GitHub, the worktrees and the open PRs, not the epic's own DONE column, and says DONE, IN PROGRESS, READY, BLOCKED or DB SLOT for each child, plus where the epic and GitHub disagree. Trust it over the table. It is a starting point: it cannot read prose, so a row that says "takes the `db` slot" without the label, or "open points to decide before code", is yours to catch. A closed issue counts as DONE here even when it was closed as not planned, so check that by hand. A hotfix is cut from `main` (`PROJECT.md`) and counts as done once `main` is merged back into `development`.
3. **What else is claimed:** the script already counts the worktrees, the open PRs and the branches pushed to origin (from another machine, say); `git worktree list`, `ls .claude/worktrees/` and `gh pr list --state open` show the same things in full, and say how fresh the work is. **A worktree, an open PR or a pushed branch that carries an epic item's number means that item is claimed.** Do not ask, and do not take it. A pushed branch with no worktree here is reported to the maintainer, not assumed abandoned.
4. When sources disagree, the order is: GitHub state and merged PRs, then the epic's table, then what you remember. Drift you find on an item that is not yours goes in your report, and you leave it alone.

## 2. Choose the item

Take the READY items in the epic's own order (wave, then listed order). For the first one, check all of this before you say it is startable:

- **Its own issue:** read the body and comments in full. Its `Depends on:` line must match the epic's row. If they differ, use the stricter and say so.
- **Gates.** Any of these stops you, with the reason reported: the issue says some points are the maintainer's to decide before code; it has UI and no accepted mockup in `mockup/` (`node scripts/mockup-inventory.mjs` finds the file; whether it was accepted is in the issue or the epic, and you check that by hand); it needs a `Decided` answer that is not recorded; a dependency's PR is open but not merged (done means merged into `development`).
- **Beside what is in flight.** For each IN PROGRESS item, compare: the `db` slot (one `db` issue in progress at a time across the whole epic, and across any other epic it names as sharing the slot; the script looks only at this epic's children; an issue the epic says takes the slot counts even without the label); files two issues cannot both edit (`plugin/claudecode/hooks/register.ts`, `plugin/core/`, the store interface, `contract.ts`); any order the epic names (`#X starts after #Y has merged`); the Serial marks. When two share a resource, the second waits.
- **Parallel is the maintainer's to scope.** The default is one issue at a time. Start beside work in flight only when the maintainer's prompt said to ("if the next item can run in parallel, proceed"). Without those words, report the choice and ask. Items that run side by side are independent single-issue PRs into `development`, each in its own worktree with its own `Closes #N`; this is not a `/eengelking:git-branching` batch with an integration branch, which the maintainer has to ask for.

**Show the decision before you start,** as a short block: the item chosen and why it is first; what is in flight; the parallel verdict with the shared resource named; the gates checked. `pri` and an epic number is the maintainer's go-ahead to start one item once this block shows it clear (and shows parallel work was scoped, if something is in flight). Print the block and go on. If anything is blocked, unclear or needs a decision, stop: name each READY item and what it waits for, say you are blocked, and do not start a nearly-clear one. Do not go on until the maintainer confirms.

## 3. Start the work

You are the orchestrator: you oversee, verify and open the PR; fresh sub-agents write the code. Reading and choosing (sections 1 and 2) come first and change nothing. Then follow `/eengelking:github-issue-workflow` (plan-mode research, the task list), with the worktree made before the plan-mode research so the claim is visible while you read. In this order:

1. **Claim it first.** Create the worktree right away (`issue/<n>-<slug>` from `origin/development`, folder named after the branch with `/` as `-`, `npm ci --ignore-scripts`, then enter it and confirm with `pwd` and `git branch --show-current`). The worktree is the claim: every other session finds it with `git worktree list`, so make it before the long reading, not after. Plan mode cannot create a worktree, so make it first and do the plan-mode research inside it.
2. **Load the skills the item touches:** the database, a store or a route that reads it → `/podium-db-test-loop`; any code → `/podium-patterns-check`; UI → `/podium-mockup` and `/podium-standards-check`; a feature a browser sees → `/podium-e2e-update`; `plugin/` or the harness contract → `/podium-pr-workflow` and `/podium-live-test`; a structural change → `/podium-atlas-update`; a doc page → `/podium-docs-site`; a change to a skill, agent or rule file → `/podium-instructions-check`. `PROJECT.md`'s skills table is the full list.
3. **Gather what the sub-agents need,** because they know none of this: the issue; the part of the Design basis that applies; the spec pages and DECISIONS it cites; the accepted mockup (the file the epic's Mockups table gives for it; with no such table, the issue's `UI:` line and `node scripts/mockup-inventory.mjs`); and the **hand-off of each issue it depends on**, which is the `## Hand-off` section in that issue's body (what it built, what it left to this issue, its schema step numbers); the epic's row for it is one line and holds none of that. A closed issue with no such section (closed before hand-offs moved, or closed by the maintainer with no PR) is read through its body, its merged PR and its comments. A hand-off is where an earlier agent says what you can rely on and what you must finish.
4. **Delegate** to fresh, non-fork sub-agents on your own model, with no `isolation: "worktree"`, the worktree path named in the prompt, their authority stated (edit files in that path; no commit, push or merge), their file scope, and the console-output rule (`set -o pipefail; <cmd> 2>&1 | tee <log>`). Review each report and diff, and run the checks yourself rather than take the report's word.
5. **Open the PR** after the pre-PR steps in `PROJECT.md`, with `Closes #<n>` and `Part of #<epic>` in the body. Opening it is a stopping point: do not start the next item.

## 4. After the merge, write it back

When `prm` has confirmed the merge and closed the issue, update the epic **the same day**. An epic child the maintainer closes with no PR (a UAT or tracking issue) gets the DONE `X`, the tick and the one-line row at once, and a `## Hand-off` only if it left anything for the next agent. The next agent starts from what you write, so it is part of the work and not paperwork.

1. **Fetch the body again right before editing,** because other agents edit it too: `gh issue view <N> --json body --jq .body > <scratchpad>/epic-<N>.md`. Change only your lines with the Edit tool (your row, your checkbox, the Mockups rows your PR changed, and the text of other rows that your merge made stale, step 4), then `gh issue edit <N> --body-file <that file>`. Read it back and diff it: nothing else may differ.
2. **Your row:** mark DONE `X`, and keep the What cell to one short sentence on one line, with `(done, PR #M)` at its end. The row never holds the **hand-off record**: that goes in the closed issue's own body, as a `## Hand-off` section added at its end (fetch the body again right before, `gh issue edit <n> --body-file`, diff it), because a comment is missed. It says what was built, what was left out and where it went, the schema steps, and anything the next agent must know. `references/handoff-record.md` has the fields and real examples.
3. **The checklist:** tick your box. If your PR added or converted a mockup, fix the **Mockups** table the same way: a new row for a new file, and each page it replaced marked superseded by it.
4. **Rows downstream:** for each row that depends on yours or shares its slot, fix any text that is now wrong ("ready for an agent when the `db` slot is free", "(merged)" in a Depends cell, a file it can now touch), and put a new fact it needs into that issue's body (fetch the body right before, add it under its own heading, diff), not into its row.
5. **Left-out work:** every item left out needs an owner. If there is no issue, tell the maintainer and propose one. Filing is separate from starting it (`/podium-epic-create` has the child template, so the new issue carries `Part of` and `Depends on`); add it to the table and checklist only once it exists.
6. **A decision that changed the design** goes into the Design basis with the date and who decided it, and only when the maintainer decided it. You do not change a decision yourself.
7. **Check:** run `node scripts/epic-status.mjs <N>` again. Your item is DONE and adds no drift. If yours was the last child, tell the maintainer; only they close an epic, after the `documentation-sync` pass its Definition of Done names, which is the release's documentation review issue (`/podium-pre-release`) and no child's.

Then run `node scripts/gh-mentions.mjs` and open your final message with its block if it prints one (`PROJECT.md`).

## 5. UAT against the mockup

For a UAT issue, or any pass that says a page matches what was accepted. `PROJECT.md`, "UI Standards", says what counts as a failure and what is minor drift. Do this for every page in scope:

- [ ] Find the accepted mockup (the epic's **Mockups** table, or `node scripts/mockup-inventory.mjs`) and list every view, dialog and state it draws. That list is what gets checked.
- [ ] Seed a throwaway server, never the maintainer's own, so that every state on the list exists.
- [ ] Open the built page beside its frame and compare **structure first**: layout and order; every control, with none missing and none extra; states and defaults; each flow clicked through to its result.
- [ ] Then compare words: labels, headings, notices and dialog copy.
- [ ] Record each view as **PASS**, **FAIL** (what differs), **minor drift** (with the reason) or **NOT REACHED**. A page or a state that has content in the mockup and was seen only empty, or was not seeded or not opened, is NOT REACHED, never a pass.
- [ ] A page passes only when every view on the list is PASS or minor drift. A "not built" line in the spec excuses a difference only when it has the DECISIONS entry or recorded approval that `PROJECT.md` asks for. One with neither is reported to the maintainer.
