# Elements, naming and converting an old page

## The elements

One board per element. An element is one screen or modal family a person opens, at the level of a route. A tab belongs to the board of its screen (Settings > Notifications is a section of the Settings board). Two elements are not console screens, `podiumctl` and the `/podium config` settings window: their boards draw flows, tables and terminal stand-ins (`.al-term`), and the app frames of rules 3 and 4 apply only where they show the console. The maintainer's list:

| Element | Board file | Covers |
|---|---|---|
| Fleet (the wall, the page of cards) | `podium-align-fleet.html` | cards, groups and bands, wall options |
| Notices (the lower-right notice and its list) | `podium-align-notices.html` | the card, its X, the Back/Next bar, buttons and links in the card, the notification list (#1657); older: `podium-notification-center.html` |
| Orchestrator (one session's page) | `podium-align-orchestrator.html` | feed, plan and files, respond, terminal, background items |
| Kanban | `podium-align-kanban.html` | the board view of the wall |
| History | `podium-align-history.html` | activity history, replay |
| Chat | `podium-align-chat.html` | channels, Direct Messages, rules, edit and delete, people and agents |
| Admin | `podium-align-admin-<screen>.html` | one board per Admin screen (`admin-memories`, `admin-reporting`, ...), never one for all of Admin |
| My usage | `podium-align-my-usage.html` | the person's own spend |
| My reporters | `podium-align-my-reporters.html` | the person's reporters and their switches |
| podiumctl (the command that runs the server, not a console screen) | `podium-align-podiumctl.html` | its commands and their terminal output, and the database it runs beside the server (#1624); drawn as flows, tables and sample output |
| Harness names across the console | `podium-align-harness-names.html` | the words that name a harness (Claude Code, OpenCode, agentic harness) wherever a text may be read by a session of any harness (#1359) |
| Settings window (the `/podium config` window in a terminal, not a console screen) | `podium-align-config-window.html` | its rows, its key line, narrow and short terminals, and OpenCode's dialogs; drawn as terminal stand-ins |

Other pages that exist today (My memories, People, Themes, the Brain boards) take `podium-align-<name>.html` by the same rule. If an element is missing from this table, name it for the page a person sees and report the name. The orchestrator adds the row in the same change and tells the maintainer (a row added to this skill is a change to an instruction file, which `/podium-instructions-check` covers).

Words: the page of cards is the wall (the Fleet element). "Board" in a file name means an alignment board. Names that begin `podium-board-` are older mockups of the wall and keep that meaning. A file is named for the element, never for an issue or a change (`podium-chat-dm-ended.html` is the wrong pattern).

## When the element already has pages

1. List every page of the element: `node scripts/mockup-inventory.mjs --find <word> ...`, including those marked `[worktree name]`.
2. **If there is a board** (`podium-align-<element>.html` built from the template), extend it.
3. **If there is none, convert.** Build `podium-align-<element>.html` from the template. Bring in the old page's states as frames and state switchers, its decided points as Decided items, and its open points as questions. List every old page in the "Pages folded in" section: **Folded in** for those whose states are now frames, **Not yet folded in** for the others. Then add the new work as a section.
4. **Fold in what the change touches, and no more.** An element such as Chat has many old pages. The first change folds in the pages it touches and leaves the rest listed as not yet folded in; each later change folds in the pages it touches. Do not try to convert the whole element at once.
5. **Never delete or rename an old page yourself.** A folded-in page stays until the maintainer approves its removal. Say so in the report.
6. **Wording-only exception.** A change to a word, a spelling or a sentence and nothing else is shown as a before and after pair. If the element has a board, add it there as a small section. If it has only an old page, add the pair to that page and do not convert it. This is the one case where an old page is edited in its own format. The lint's findings that were already on that old page (a scrolling panel, say) are named in the PR and not fixed. If the element has no page at all, rule 2 applies: make the board.
7. An old-format board such as `podium-align-brain.html` (the app palette across the whole page) counts as "none": convert it the same way, because its palette and layout do not match the template. Never mix the two palettes on one page.

## Parallel batches

An element's board is one file, so in a batch the orchestrator gives it to one agent at a time, the second starting in the same worktree after the first has finished (two branches editing one board would conflict), and hands out id ranges (Q40 to Q49 to the first) so two agents never write the same ids.
