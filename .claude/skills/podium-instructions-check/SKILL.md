---
name: podium-instructions-check
description: Check that the instruction files agree. Those are CLAUDE.md, PROJECT.md, the skills under .claude/skills, the agents under .claude/agents, and the parts of CONTRIBUTING.md that say what to run or do. Load this when you add or change a rule, a command, a step or a pointer in any of them, before the PR, even when the edit looks small (one changed "any", "every" or "only" changes what an agent does), and when an agent reports that two of them told it different things. Skip it for a typo or a wording fix that changes no rule. It finds overlap, contradictions, dangling pointers, silent gaps, consequences outside the edited files and scope words that pull two ways, by having a fresh read-only agent follow the files through concrete scenarios.
---

# Checking that the instruction files agree

A rule written in two places will drift, and an agent that reads both is pulled two ways. This check finds those places before the PR. It is for the files that tell an agent what to do. The product docs (`docs/spec`, `docs/architecture`) are not in scope: `/eengelking:documentation-sync` covers them.

## What to look for

| Kind | What it is |
|---|---|
| Overlap | The same rule, number, command or list in more than one place, a second source of truth, even when the copies agree today. |
| Contradiction | Two statements that give a different answer for the same situation: a flag, a database, a gate, who runs it, when. |
| Dangling pointer | A reference to a step, item number, section or file that no longer says what the pointer claims. |
| Silent gap | A situation an agent will plausibly meet where the files give no answer, or two readings: a sub-agent, a batch, a failing step, a flaky test, a docs-only branch, a change of two kinds at once, a new adapter. |
| Consequence | A place outside the edited files that the change now makes wrong: script help text, tests that quote the files, the PR template, skill descriptions, `docs/e2e/COVERAGE.md`, `docs/PATTERNS.md`, other skills and agents. Grep the repo for the old wording and for the key terms. |
| Scope word | "any", "every", "only" or "never" that disagrees with the scope in another file, or one file telling an agent to load or run something where another says not to. |

## How to run it

1. **Name the intent** in a few sentences, in the maintainer's words: the rule the files should state, and the one place that states it.
2. **Start a fresh, non-fork agent** on the latest Opus at high effort, as `PROJECT.md` asks for a second opinion. A sub-agent may have no way to start one, and then asks the orchestrator to run the check. The prompt is in `references/reviewer-prompt.md`: fill it in and keep its shape. It states the agent's authority (it edits nothing, commits nothing and runs nothing long), gives the intent and the six kinds, and lists 8 to 12 scenarios drawn from the change, including a sub-agent, a batch and a docs-only branch. It does not give the agent your conclusions, because a prompt that says what to find only confirms it.
3. **Ask for** each scenario answered with the file and a short quote that decides it; every restatement of the rule outside its one place, with a count; a table of problems (file and line, what is wrong, severity of blocks an agent, could mislead or cosmetic, a one-sentence fix that it does not apply); and a plain "the files agree" when that is true.

## What to do with the report

- **It is a claim.** Check each finding against the file yourself and fix the ones that hold. Say which you left and why: it already existed, it is out of scope, or it is a different quantity.
- **Fix by removing the second copy,** not by making the copies agree. Copies agree only until the next edit, and then an agent reads two answers. Put the rule in one place and point to it.
- **Run it again** only if the first round found a contradiction or a gap that blocks an agent, and run it on the fixed text. Put what you already decided to leave in the next prompt's "known and left" line, so the round does not repeat the last one. Stop after two rounds and say what is left.
- **The PR body says** that the check ran, how many rounds, and what was left.

## Limits

The check reads text, so it cannot show that an agent follows the files in practice; the first real use does that. A finding outside the files you changed, such as another skill or a script, is reported in the PR and filed as an issue unless it is a one-line fix. `docs/PATTERNS.md` and `docs/standards/` are never fixed this way: they change only as `PROJECT.md` says, so a finding there goes to the maintainer.
