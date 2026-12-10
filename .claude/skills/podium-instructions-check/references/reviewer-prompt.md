# The reviewer's prompt

Fill the angle brackets and send it to a fresh, non-fork agent on the latest Opus at high effort (`model: "opus"`). It is the prompt that has worked; keep its shape. It states the agent's authority, gives the intent without the conclusion, and asks for scenarios before problems, because an agent that has followed the files through a case finds more than one that is asked to "look for contradictions".

```text
AUTHORITY: report only. You edit no file, run no test or build, start no other
agent, and you do not commit, push or touch any PR or issue. Use only read-only
commands (cat, sed -n, grep, git show, git diff, git log). Run nothing long.

TASK: check that a set of project instruction files agree, so that nothing in them
can confuse a future agent or pull it two different ways. Judge for yourself from
the files; I am not telling you what I found.

WHERE: worktree <path> (branch <branch>, base <base>). The whole change:
`git diff <base>...HEAD`. Instruction files: <list the files>.

INTENT (the maintainer's words, summarized): <the rule the files should state, and
the one place that states it; say that every other file points to that place>.

SCENARIOS: answer each as a new agent would, QUOTING the passage (file and a short
quote) that decides it, and noting any conflict or silence:
 1. <I change X: what must I run or do?>
 2. ...
(8 to 12 scenarios: one for each kind of change the rule covers, and always a
sub-agent, a batch, a docs-only branch, a change of two kinds at once, and a case
the rule says nothing about.)

THEN, for these six kinds, search the files and the repo (grep the old wording and
the key terms) and list every instance with file:line and a quote:
 overlap (a second source of truth), contradiction, dangling pointer, silent gap,
 consequence outside the edited files (script help text, tests that quote the
 files, other skills and agents, docs that mention them), scope word that pulls
 two ways ("any", "every", "only", "never"). Count the restatements of <the rule>
 outside its one place. Check the added lines for em-dash or en-dash characters.
 Say plainly for each kind if you searched it and found nothing.

KNOWN AND LEFT ON PURPOSE (do not report as new): <what you already decided to leave>.

REPORT (under 700 words): the scenario answers in a compact table (scenario, what
an agent does, deciding quote); the restatement count; a table of problems (file:line,
what is wrong, severity: blocks an agent / could mislead / cosmetic, a one-sentence
fix, not applied). Say plainly if the files agree and no change is needed; do not
invent a problem.
```

Two things make it work. The intent says where the rule lives but not what is wrong, so the agent has nothing to confirm. And the "known and left" line stops the second round from repeating the first.
