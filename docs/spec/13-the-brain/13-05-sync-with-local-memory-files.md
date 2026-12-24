---
title: "13.5 Sync with local memory files"
description: "How a harness's memory files and the brain stay in line: mirrors, the three-way merge, conflicts, deletes, the guards, and what each harness can do."
group: "Reference"
section: "13.5"
order: 5
---

# 13.5 Sync with local memory files

The reasoning is in [DECISIONS 80](../../decisions/80-memories-sync-by-version-chain-with-a-three-way-merge-and-a-conflict-is-kept-and-asked.md).
This page is the rules.

Sync writes and deletes files on the person's machine, which nothing in Podium did before. It runs in `sync` mode, with a
direction (`pull` or `both`), under the consent of [13.1](13-01-what-the-brain-is.md). In `memory` mode it does not run, apart
from a one-time import ([13.12](13-12-memory-mode.md)). **Only personal memories are mirrored** ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)). No sync changes a
project memory. `pull` writes local
files from the brain and never uploads one. `both` also uploads. An Admin never causes a file on a person's machine to be
written or deleted ([13.3](13-03-who-can-read-and-write.md)).

## 13.5 What each harness can do

The engine each harness gives a reporter decides what this page and [13.12](13-12-memory-mode.md) can promise. This is what a
spike found (#1386, 2026-11-30, macOS), and "by the means the spike found" below refers to it. The versions were Claude Code
2.1.332 (terminal, `-p`, and the Agent SDK 0.3.332), the engine of the Claude desktop app (2.1.309) and OpenCode 2.2.5.

**How it was checked.** The real harness ran a throwaway plugin against a stand-in model on the same machine that records each
request, so "the model receives" means the text was in the request. No real model ran there, so nothing here says how a model
treats the text. The desktop app is the exception: it ran a real model, and what reached it rests on the model's own account of
what it saw and on the plugin's log of the hooks that ran. **Verified** means seen in a live session. **Not testable** means this setup could not provoke it.
**Not run** means it still needs doing.

### 13.5 Files

| Question | Claude Code | OpenCode |
|---|---|---|
| Replace a file whole | Verified. The engine's `$.fs.write` writes in place and keeps the mode, so it is not atomic. Write a temporary file and `mv` it over with `$.process.run` | Verified. The plugin runs in Bun with Node's file functions: write a temporary file and rename it |
| Delete a file | Verified. `$.fs` has no delete; `rm` through `$.process.run` | Verified. `unlink` |
| Symbolic links | Verified. A write follows the link to its target. `$.fs.stat` reports `isLink` and, with `resolve`, the real path, so the reporter refuses before writing. A `mv` onto a link replaces the link | Verified. A write follows the link. `lstat` reports it and `O_NOFOLLOW` fails with `ELOOP` |
| Time at the end of a session | Verified. 1.5 seconds for every hook together | Verified. The plugin's cleanup got about 2.8 seconds on leaving the TUI and at the end of `opencode run`, then the process was gone |
| Detect a resume | Verified. `session.start` does not say. The `SessionStart` event's `source` is `startup`, `resume`, `fork`, `compact` or `clear` | Verified. No `session.created` is sent: a prompt for a session this process has not seen, with no such event, is a resume or a continue |
| Memory folder | Verified. `<config folder>/projects/<project>/memory/`, one for a repository and its git worktrees. `MEMORY.md` is the index and is loaded whole into the first message; topic files are not loaded with it. Its documented limit is 200 lines or 25 KB | Verified for 2.2.5: it has none. It loads `AGENTS.md` as instructions and nothing else was found |
| Resources as separate files | Verified that only `MEMORY.md` loads by itself. Not testable: whether Claude Code's own recall picks up files in a folder beside a memory | Does not apply |
| An agent's shell reads a reporter credential | Verified. A file readable only by the user was read with `cat` | Verified |

Not checked on Windows.

### 13.5 What reaches the model, on Claude Code

| What was checked | Result |
|---|---|
| Replace the `memory` section of the system prompt | Verified in the terminal and `-p`. With the Agent SDK's default system prompt there is no such section and the hook never runs; with its `claude_code` preset it does |
| A block of the plugin's own in the first message | Verified in all three. It arrives as its own reminder, labeled ambient context, apart from the reminder that holds instruction files. 250,000 characters arrived whole, so the 25 KB of [13.12](13-12-memory-mode.md) is the reporter's own limit |
| `/compact`, automatic compaction, `/clear` | Verified. The section and the block are built again, and earlier per-prompt attachments are gone |
| Resume (new process or the same one) and fork | Verified. **The old section and block are kept** until the next compaction or `/clear`, even though the hooks run again |
| Subagents | Verified. A subagent gets the plugin's block and `MEMORY.md`, not the replaced section and no per-prompt attachment, and no `prompt.submit` runs for its task. The documentation says a subagent does not load the main session's auto memory, which is not what 2.1.332 did |
| `/branch` and `/fork` | Verified. Both report `source: fork` and keep the old section and block. `/fork` starts a background session |
| Teammates (experimental, in process) | Verified. A teammate gets the replaced section, the block and `MEMORY.md`, which a subagent does not all get, and no per-prompt attachment; no `prompt.submit` runs for its task. Teammates in split panes were not run |
| Attach text to a prompt | Verified. `prompt.submit` adds it beside the prompt, and the engine's types say that past 100,000 characters the model gets only the head and a path |
| Token and prompt-cache cost | Verified that an attachment only appends: earlier messages were unchanged on the next turn, so the cached prefix holds. The engine wraps each in about 80 characters. Estimated, not measured: five summaries of 200 characters are about 300 tokens, and every attachment stays in the history until a compaction |
| Time limit of a hook | Verified. A hook has 10 seconds of its own time and is then skipped without a word to the person. Time inside an engine call does not count, and a fetch has its own 30 seconds, so a hung server held the prompt for 30 seconds. With a 2 second deadline of the plugin's own the prompt went on at 2 seconds, but a `-p` process did not exit until the fetch ended |
| Server refused or `503` | Verified. Both answer at once and the prompt goes on |
| Is native memory off | Verified. With `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` or `autoMemoryEnabled: false` the `memory` section's text is null and `MEMORY.md` is not loaded. In the Agent SDK's default prompt there is no section either way, so this cannot be used there |
| Suppress native memory | Verified. Replacing the section and dropping the instruction files of kind `memory` kept `MEMORY.md` from the main session and a subagent |
| Sync's files with native memory off | Verified: **they are not loaded**. In `sync` mode a person with auto memory off gets nothing from the files |
| The harness's own recall and background memory work | Not testable: no such request was seen with a stand-in model, with memory on or off, and the documentation describes none |
| Desktop app: start | Verified. The replaced section, the block and a per-prompt attachment reached the model beside `MEMORY.md`, and the plugin could run `node` |
| Desktop app: `/compact` | Verified. The section and the block are built again. A compaction summary can still quote what was loaded before it |
| Desktop app: quit and reopen | Verified. Quitting runs `session.end` with the 1.5 second budget. Reopening reports `source: resume` and **the old section and block are kept** |
| Desktop app: is a person there | Verified. The app runs Claude Code in its streaming headless mode, so `session.start` says `isInteractive: false` with no surface. The prompt's origin is `composer`. The reporter already settles this: a client in `$.session.surfaces()`, read after the start, is a person (#408), and the brain uses the same rule |
| Desktop app: `/clear`, subagents, native memory off, a server that drops | Not run |

### 13.5 What reaches the model, on OpenCode

| Mechanism | Result |
|---|---|
| Instruction entry (`session.instructions.entry.put`) | Verified. At most 262,144 bytes. It is part of the system message with `AGENTS.md`, so **it is presented as instructions**. It is kept across resume and compaction. Putting a new value leaves the system text as it was and appends the new value as a later message. A child session does not inherit it |
| `context` hook | Verified. It runs before every request of the agent loop, child sessions included, and can add a system part or a message. Nothing it adds is stored, so it holds across resume, fork and compaction, and the text must stay the same from request to request or the provider cache is lost. It is not run for the compaction request |
| Changing the prompt in the `prompt` hook | Verified. The change **is stored as the person's own message and shown to them**, and it reaches the title request too |
| A synthetic message (`session.synthetic` with `resume: false`) | Verified. It reaches the model before the prompt, is stored, and was not shown in the TUI |
| Compaction | Verified with `/compact` and automatic: the messages become a summary, the instruction entry stays and the context hook adds again |
| `/new` and fork | Verified. A new session, with nothing of the plugin's own carried by an entry unless it is put again |
| Subagents | Verified. A child session has a `parentID`, gets `AGENTS.md` and what the context hook adds, and **its task prompt runs the `prompt` hook**, so the reporter must tell a child apart to leave it unsearched. The `session.created` event can arrive after that hook |
| Time limit of a hook | Verified that none was seen: a 45 second wait in the `prompt` hook held the request for 45 seconds, so the plugin needs its own deadline |
| Server refused or `503` | Verified. Both answer at once from the plugin's own `fetch` and the prompt goes on. A hung server holds it as the time limit above does |
| A memory of its own | Verified for 2.2.5: none |
| A Claude Code backend inside OpenCode | Not run, in #1386 or in #1431: no such backend was installed or signed in on the machine that built memory mode in OpenCode, so whether it brings Claude Code's own memory is not known. It is an exclusion: the reporter in OpenCode neither detects nor hides that memory ([13.12](13-12-memory-mode.md)) |
| Memory mode in OpenCode (#1431) | Built on the rows above: the load is a message of the `context` hook, a prompt's matches a synthetic message, a child is told by `parentID`, and every wait has the reporter's own deadline. Its status words are drawn in the prompt's footer after the connection's. What reaches a real model is for `/podium-live-test` (C31) to show |

## 13.5 What is mirrored

- A **folder** is one harness's memory folder, whatever working directories share it. It maps to the project of its repository
  ([13.3](13-03-who-can-read-and-write.md)), the same one its agents hold, so an agent's project and its folder's project can
  never differ. A folder with no git remote syncs only once the person has named its project. Nothing in any other folder is read.
- A folder mirrors the **owner's own personal** memories of its project, at their current version. It mirrors the owner's
  **Global** memories only when the person turned on **Include Global memories** for that folder, which is off by default. The person sets it, the project the folder maps to and Pinned only in the console (13.8, #1411), the server keeps them per folder, and the plan answers with them for the reporter to keep: a folder the person never chose for keeps the reporter's own Include Global.
- **A project memory is never written to a memory folder.** It is found by search, or loaded in `memory` mode.
- **Only the owner's side writes what is mirrored.** Nothing an Admin or a maintainer did to a project memory reaches a file.
- **What an agent writes on its own syncs too,** with no further step, because agents write local memories on the fly today.
  The person's tools are the answer: see, review, change and remove them in the console. The risk is stated: text an agent
  picked up from a project or offered memory and saved as its own reaches every machine that syncs.
- **Everything by default, with a pinned-only choice.** A folder syncs every memory of its set, or only the ones the owner
  pinned. Claude Code loads its memory index into every session, so before the first sync the console shows how large the
  index would be and offers the pinned-only choice. Memories that are not on disk are still found by search.
- **Resources.** A memory with resources is written as its main file with its resource files in a folder of their own beside it,
  where the harness's format allows, and the whole memory is one mirror entry: its files change, merge and delete together. A
  resource file's name comes from the resource's name, and the state file maps it to the resource's id. Where the format
  cannot, only the main file is written, and the agent reads resources with the tool.
- A **mirror entry** ties one memory to one local file. It holds the memory id, the **base version** (the version both sides
  last agreed on), the file's hash then, and the time of the last sync.
- **A mirror is keyed by the server, the reporter's key, the harness and a folder id.** A reporter can talk to several
  servers, a machine has one key for every harness, and one machine has many folders. The
  reporter makes the folder id when the folder is mapped and keeps it in its state file, so it survives a rename of the
  path. A folder that moved is re-linked to its id in My reporters, never guessed.
- The server holds each mirror's base version ids, so it can keep the text of those versions. The reporter holds the paths,
  hashes and folder ids in a state file in its own data folder, never in the harness's memory folder, so Podium adds nothing
  there but memory files. Two sessions on one machine take a lock per folder, and a state-file write merges what is there.

## 13.5 The format of a local file

Each harness has a **memory format** in its own folder under `plugin/`, which reads a local file into the record of
[13.2](13-02-the-memory.md) and writes a record back as a file of that harness's shape (Claude Code's is a Markdown file with frontmatter
and an index file beside it). The shared parts, the hashing, the merge and the conflict rules, live in `plugin/core/`, and a
harness supplies only the format ([PATTERNS](../../PATTERNS.md), "A shared rule lives in `plugin/core/`").

- **What is hashed is a normalized record,** never the bytes: the fields the brain owns (`name`, `description`, `type`, `tags`
  where the harness has them), the body and each resource, with line endings and the trailing newline normalized. Frontmatter the brain does
  not own, such as a harness's own session id or modified time, is kept and written back unchanged, never hashed, and never makes
  a change.
- A file the format cannot read is **skipped and counted**, never treated as missing or as changed, and never rewritten.
- The reporter derives a file's name itself, in the characters `a-z`, `0-9` and `-`, and **adopts the name of a file that
  already exists**. It never takes a path from the server.
- A write goes by the means the spike found, then reads the file back and checks its hash. It refuses to write through a symbolic
  link or to a real path outside the memory folder, keeps the file's permission bits, and leaves a file that changed since it was read for the
  next sync.
- An index file that the harness keeps is edited only on the lines whose link is a file the reporter manages.
- A file that cannot be parsed, or whose body would shrink to less than half of the base's, is not uploaded without the person
  confirming it in the console, because a truncated file must not become every machine's version.

### 13.5 Claude Code's files (#1409)

Claude Code is the only harness with a format. **OpenCode is excluded from sync (#1410, decided 2026-12-15).** OpenCode 2.2.5 has no built-in memory folder or memory files (the spike, #1386). `AGENTS.md`, and `CLAUDE.md` as a fallback, are instruction files the person writes, not memories the harness stores. So there is nothing to sync, and Podium defines no file set of its own for it. Its reporter offers no `podium_brain_sync`, sends no sync request in `sync` mode and writes nothing outside the harness's own folder, and the direction (`pull` or `both`) does not apply to it. Third-party OpenCode plugins exist that keep their own memory files (for example `opencode-agent-memory`, which writes markdown blocks under `~/.config/opencode/memory/` and `.opencode/memory/`). The reporter does not sync them. A later OpenCode version with memory files, or a decision to sync such a plugin's files, would reopen this under a new issue.

- **The folder and the files.** A file the reporter manages is a top-level `*.md` file of the memory folder, other than `MEMORY.md`,
  whose name starts with a letter or digit and holds only `A-Za-z0-9._-`. Any other file in the folder is left alone. A new file is
  `<normalized-name>.md`, with `name`, `description` and `type` in its frontmatter and `tags: [a, b]` only when the memory has tags.
  `type` may also sit under a `metadata:` key, where it is read and kept. A file with no `type` of the four is skipped and counted.
- **Resources** are files of a folder beside the main file, `<name>.resources/`, one Markdown file each with `name` and
  `description` frontmatter and the content as the body.
- **The index.** `MEMORY.md` is edited only on the lines that link a managed file. A new memory adds one line at the end, unless the
  index would pass Claude Code's limit of 200 lines or 25,000 bytes. Then the file is written, no line is added, and search still
  finds the memory.
- **The state file** is `~/.podium/brain/sync-claudecode.json`, readable by its user only, in a folder made for its user only. For
  each folder it holds the folder id, the path, whether Include Global is on, the entries (memory id, base version, file name,
  hash, the file of each resource and the time of the last sync), the released files, the last change id and the list awaiting the
  person's approval. A lock folder per folder keeps two sessions apart.
- **One call names at most 1000 entries, files or released files.** A folder with more is not synced: the sync stops with
  `too-many` and does nothing. Only the confirm is split across calls.
- **The reporter's own shrink hold is all or nothing.** The files held for shrinking to under half of their base go on the person's
  list with the rest, and are uploaded only when the person has approved the whole list. The next sync carries the approval out,
  and the reporter does not wait for the person.
- **The tool and the toast.** `podium_brain_sync` runs a sync when the agent calls it ([13.7](13-07-the-reporters-tools.md)).
  The person, and never the model, is told by a toast and a transcript line what a sync did, and, when Claude Code's auto memory is
  off, that Claude Code does not load the files.
- **Related links** from `[[name]]` are made only in direction `both`, for at most 15 memories of a sync, and only to a memory that
  is mirrored in the same folder, through the save route of the brain.

## 13.5 Links between memories

A `[[name]]` link in a local file's body becomes a `related` edge ([13.2](13-02-the-memory.md)) on import and on sync, when exactly one
of the owner's personal memories has that name. A link that matches none or several is kept as text and creates no edge. The edge is by
id, so renaming a memory does not break it, and a sync writes the current name back into the link.

## 13.5 When a sync runs

A sync runs when a session starts (pull, then push), and when the agent calls `podium_brain_sync` ([13.7](13-07-the-reporters-tools.md)).
A sync also tries at the end of a session, but only within what the harness allows there, so **the next start is the guarantee,
and an end-of-session push is a courtesy**. There is no file watcher in the first version. A memory an agent saves with
`podium_brain_save` is written to the local file of its project's folder straight away, because the server's reply carries it,
and is not written when the session's folder does not sync.

## 13.5 The rules for one memory

L is the local file compared with the mirror entry, S is the server's current version compared with the base, and the mode is
`both` unless the row says `pull`.

| Local file | Server | What the sync does |
|---|---|---|
| Same as base | Same as base | Nothing |
| Same as base | Changed | **Fast-forward**: write the server's version to the file. The base becomes it |
| Changed | Same as base | **Push**: a new version whose parent is the base. The base becomes it. In `pull` mode: keep the local edit, upload nothing, and show "not uploaded" |
| Changed | Changed to the same content | Converge: the base becomes the server's version, and no new version is made |
| Changed | Changed, different content | **Three-way merge** (below). In `pull` mode: a conflict, because nothing may be uploaded |
| Missing | Same as base | **Trash** the memory on the server, if the guards allow it.  In `pull` mode: mark the entry "deleted here", do not recreate the file, send nothing |
| Missing | Changed | **Conflict** (an edit against a delete) |
| Same as base | Trashed or deleted | Delete the file, if the guards allow it, by the means the spike found |
| Changed | Trashed or deleted | **Conflict** (a delete against an edit). The file is left as it is |
| Missing | Trashed or deleted | Drop the entry |
| Not readable | Any | Skip, count and show it. Never treated as missing |
| Any | The memory is no longer in this folder's set (its project moved, a directory rule changed, Include Global was turned off, an Admin deleted it) | Leave the file where it is, drop the entry, tell the person, and never upload it again unless the person imports it |
| A file with no entry, on the first sync | Any | **Match** it to a server memory by content, then by normalized name. The same content: adopt it. The same name with different content: a conflict. No match: a new memory after the first-sync approval below |
| A new file with no entry, after the first sync | None | A new memory, uploaded in `both` mode, subject to the secret scan and the guards |
| A released file (one this reporter dropped) | Any | Never uploaded again unless the person imports it. The state file keeps the list of released files |
| None | A memory with no entry | Adopt a matching file as above. If none matches, write a new file and make the entry |
| A new file | A new memory of the same normalized name | Two memories, both marked `possible duplicate` for the person. They are never merged unasked |

**A push is a compare-and-swap.** The server accepts it only when the memory's current version is the base the reporter names. If
another machine has pushed in between, the push fails and the sync falls back to the merge row. Without this, two machines that
edit from one version and sync in the same second would let the second bury the first, which is last-write-wins.

### 13.5 The three-way merge

The base version's text is the common ancestor. The merge works field by field.

- `name`, `description` and `type`: a field changed on one side takes that side. A field changed on both sides to different
  values is a conflict.
- `tags`: the base's tags with each side's additions and removals applied. A tag one side added and the other removed is a conflict.
- `body`: merged by lines against the base. Changes to lines that do not overlap are both applied. Changes to the same lines, or
  to lines next to each other, are a conflict.
- `resources`: matched by id. A name and a description merge as fields and content as the body does. A resource one side removed
  and the other changed is a conflict, and so are two resources that would end with one name.

A merge with no conflict makes a version with two parents, the local one and the server's, marked `merged`. The console shows it as
**merged automatically**, with both sides, in the memory's history, and the memory carries a notice until the person looks at it,
because two edits that merge cleanly can still disagree in meaning. The merged text is written to the file and sent to the server.

### 13.5 A conflict

A conflict is kept, never decided. The server keeps its current version as the memory's version, so every other machine is
unchanged, and **stores the local side as a version on a side branch** whose parent is the base. The file on the machine that conflicted
is not touched. The memory shows **Conflict** in My memories with the two texts side by side and a draft of the merge, and the
person chooses, change by change, the file's side, the server's, both or a text of their own (or writes the whole merged text), and saves. The choice makes a new version whose parents are the server's current version
and the stored local side. **The conflicted mirror's base then becomes that stored local side,** so on its next sync the file
is the same as its base and the server has changed, which is a fast-forward. Without that step the same conflict would open
again at every sync. If the file changed again meanwhile, the merge uses the stored side as its ancestor.

While a conflict is open, the server's version is the one search and `get` return, and a further sync of the same file
adds nothing new.

## 13.5 Guards

- **After a restore, every mirror reconciles in full.** Each reply from the brain carries the id of the server's latest change, a
  random id. A mirror sends the last one it saw, and a server that does not have it was restored (or is another server). So does
  a base the server does not know. Either way the mirror is treated as expired, below: nothing is written or deleted unasked, and a file that is missing for such a mirror is listed as a write, which the person approves.
  This works whether the restore used `podiumctl` or a database's own tools.
- **A missing folder is not a deleted folder.** A sync trashes on the server only when the folder exists, is readable and holds at
  least one memory file the reporter manages. Otherwise it does nothing and says why.
- **A mass change pauses.** A sync that would write or delete more than 20 local files, or trash more than 3 memories on the
  server, stops before doing any of it and asks the person in the console with the list. **A rolling 24 hours counts too**: a
  reporter that has trashed more than 10 memories in that time pauses (a repeated or waiting delete counts once), so repeating a small sync does not get round the guard.
- **A first sync is a dry run.** It writes and uploads nothing. The console shows what it would do in both directions: the
  files it would upload (**Import**), with each file's secret-scan result, the files it would write, and the size of the index.
  The person approves once, the files and memories they choose, and only then does anything change on either side. A file needs
  at least one tag to be uploaded from this list. **What is not approved is left out** (#1678): the server keeps, for the folder,
  the left-out file names and memory ids, and no later sync uploads those files or writes those memories. A file with a secret
  is not one of them: once the secret is gone, a later sync treats it as any new file.
- **A change made in Review is what the brain holds** (#1678). The reporter uploads the file as it is, the server saves the
  change as the memory's next version, by the person, and the next sync writes it back to the file. Those write-backs do not
  count toward the mass-change guard below. A file the approving sync does not upload (the same name as a memory with other
  content) is uploaded by a later sync, and the server holds its approved tags and changes until then, for the 7 days any
  upload is kept. A file changed in between is a different file, and takes none of them. The type chosen in Review is the
  memory's type in sync and memory mode alike: in a folder with no project it must be `user` or `feedback`, and a file of
  another type that was changed to one of them is written back with it. A folder whose approved first sync mirrored nothing
  is remembered as past its first sync.
- **A secret is never uploaded.** Before any upload the reporter scans the file with the patterns of 13.2. A file that matches is
  not uploaded, and the person sees its name and the pattern's name, never the matched text. The server scans again and refuses.
- **A machine that has been away too long reconciles in full.** A mirror whose last sync is older than the tombstone retention
  ([13.9](13-09-storage-limits-and-retention.md)) expires. Its next sync applies nothing by itself: every difference is listed for the person, as in a first sync.
- **A reporter whose mode is off, or a server without the Admin flag,** does nothing and queues nothing. When they come back on,
  the next sync finds the differences as above.
- **A limit lowered below existing data** never blocks a mirror silently: a file over the new limit is shown as "over the limit"
  and its existing version is kept ([13.9](13-09-storage-limits-and-retention.md)).

## 13.5 What the person is told

When a memory is written into a folder, it is the person's own: their agent or they wrote it, they accepted an offer, approved a
review change, or restored it. Because a harness may load its memory files and index into every session's context, the first time a
folder is set to sync, the console says so in plain words: what is written there, that the harness may load it into sessions, and
how to stop it.

## 13.5 The steps of a sync

The routes are in [13.11](13-11-interfaces.md). A sync is these exchanges, in this order, and every one is safe to repeat.

1. **Plan.** The reporter sends the folder id, the last change id it saw, and for each entry the memory id, the base version id
   and the file's hash now (or "missing"), with the new files' hashes. The server answers one outcome for each:
   `nothing`, `write`, `delete`, `push`, `merge`, `conflict`, `drop`, `import-needed`, or `paused` for the whole folder.
2. **Base text.** For a `merge`, the reporter fetches the base version's content by id and merges, with the shared code in
   `plugin/core/`.
3. **Push.** The reporter sends the content with the base it was made from. The server accepts it only if that base is current,
   and otherwise answers `version-mismatch`, and the memory is planned again.
4. **Conflict.** The reporter uploads the local side with its base. The server stores it and opens the conflict.
5. **Dry run and pause.** For a first sync or a paused one, the reporter uploads the list with each file's content, hash and
   scan result, which is the owner's own data and is refused to an Admin. The person approves in the console, and the next plan
   carries the approval out. Uploaded content that is not approved is purged after 7 days.
6. **Confirm.** The reporter says which writes and deletes it did, and the server moves those mirrors' bases.

The console's draft of a merge is made by the same shared code, on the server.

## 13.5 The model test

A sync is hard to get right, so the build includes a model of it: a test that runs two mirrors and a server through random
sequences of edits, deletes, conflicts, resolutions, memory restores, restarts and a database restore to an earlier point, over
every adapter, and checks these invariants. Invariants 1 and 4 are about mirrors in `both` mode, because a `pull` mirror keeps
local edits that it never uploads.

1. **Nothing is lost inside the windows.** After any sequence, every text a person or an agent wrote in the last 30 days is in a
   current version, a conflict, a version in the history or the trash.
2. **A deleted memory does not return on its own.** No sequence that ends with a memory trashed or deleted ends with it active
   on a mirror, unless a person restored it.
3. **A second sync with nothing in between changes nothing.**
4. **Two mirrors converge.** Two mirrors that have synced, with no edits since, in either order, hold the same files for the
   memories they share.
5. **A resolved conflict does not reopen.**
6. **No sync changes a project memory.**

## Related

- [13.2 The memory](13-02-the-memory.md)
- [13.7 The reporter's tools](13-07-the-reporters-tools.md)

<!-- nav:start -->
---

Previous: [13.4 Search and weight](13-04-search-and-weight.md) · Up: [13. The brain](README.md) · Next: [13.6 The reviewer](13-06-the-reviewer.md)
<!-- nav:end -->
