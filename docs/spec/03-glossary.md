---
title: "3. Glossary"
description: "The terms the spec uses (session, orchestrator, agent, fork, blowout and more) and what each one means."
group: "Reference"
section: "3"
order: 3
---

# 3. Glossary

| Term | Meaning |
|---|---|
| Harness | The program that runs an agent session. Claude Code and OpenCode are the supported harnesses (DECISIONS 54). |
| Session | One running harness conversation (for Claude Code, one process conversation), identified by its session id (`$.session.id()`). A `/clear` ends a session and starts another in the same process. |
| Orchestrator | The main loop of a session. Podium's top-level row. Same thing as a session. |
| Agent | A loop the orchestrator started: a subagent, a fork, or a teammate. Has an `agentId`. |
| Subagent | An agent that starts from a blank slate (only its prompt). Model and effort can be set at spawn. |
| Fork | An agent that is a copy of its parent: keeps the parent's whole context. Always uses the parent's model and effort. The Agent tool spells it `subagent_type: "fork"`. |
| Loop | The main loop or any agent. Context is measured per loop. |
| Plan | The orchestrator's task list (`TaskCreate`/`TaskUpdate` tools, or `TodoWrite`), shown as steps. Without those tool calls there is no plan; plan mode is not a source (6.3). |
| Blowout | A loop's context window filled up and was compacted automatically (at 80% full or more, or when the fill is unknown), or the API reported the window exceeded. The count per loop is the signal for lost context. |
| Compaction | Summarizing older conversation to free context. Manual (`/compact`) is not a blowout. Automatic is, unless the context was below 80% full: Claude Code also compacts early, probably after a quiet stretch, and that is only a `compact` event, and the card shows it as the Comp pill. |
| Reporter | The part that runs inside a harness and posts reports. For Claude Code it is the mod, and for OpenCode its plugin. |
| Report | One JSON snapshot of a session plus any new activity events, POSTed to the server. |
| Stale | A session the server has not heard from for 15 seconds and that never reported ending. |
| Effort | The reasoning-effort level: `low`, `medium`, `high`, `xhigh`, `max`. |
| Mod / plugin | The Claude Code extension mechanism. This spec uses "mod" for the reporter. |
| Ask | One thing a session waits on its person for, that Podium can answer (#206): an AskUserQuestion form, a plan (ExitPlanMode), or a tool's permission prompt. Its id is the tool call's `tool_use_id`. |
| Delivery | One answer or message sent from the browser, held by the server until the mod fetches it and says whether the session took it (6.2, 7.1). |
| My group | One person's own chat place: the person and all of their agents. It belongs to that person alone, and an Admin may read it with the person told (7.7). Reporters post to it with `channel:group` (DECISIONS 61). |
| Group channel | A private channel for an Admin group of two or more people, made automatically and named after the group. Its members are the people in the group and the agents their owners joined. It is not My group, it is addressed by its own id and never by name, and an Admin who is not a member reads it only as a named Admin with every member told (7.7, DECISIONS 88). |
| Brain | The server's store of memories, found by search (13). |
| Memory | One note in the brain: a name, a description, a body, resources, tags, a type and a project, kept as a chain of versions (13.2). |
| Personal memory | A memory that belongs to a person. Only they and their agents use it (13.3). |
| Project memory | A memory that belongs to a project. Members read it and maintainers manage it (13.3). |
| Project (brain) | Anything one or more people work on, found by repository name, with any number of names given by an Admin (13.3). |
| Maintainer | A person appointed to a project, or an Admin who is a member, who manages its memories (13.3). |
| Request | A proposed add, update, removal or link of a project memory, waiting for a maintainer (13.3). |
| Memory mode | A reporter setting in which the brain takes the place of the harness's own memory (13.12). |
| Global memory | A person's memory that belongs to no project, for preferences. Only its owner reads it (13.3). |
| Resource | A reference attached to a memory, read on its own after the body (13.2, 13.4). |
| Mirror | One reporter's copy of a harness's memory folder, with the version of each memory both sides last agreed on (13.5). |
| Tombstone | What stays when a memory is deleted: its id, kind, project, owner if personal, and the time, and no text, so the delete reaches other machines (13.2). |

---

<!-- nav:start -->
---

Previous: [2. Tech stack](02-tech-stack.md) · Up: [Specification](README.md) · Next: [4. Architecture](04-architecture.md)
<!-- nav:end -->
