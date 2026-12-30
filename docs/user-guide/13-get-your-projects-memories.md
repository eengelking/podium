---
title: "Get your project's memories"
description: "Follow the steps from an Admin assigning a project to your first Claude Code or OpenCode session that loads the project's memories."
group: "Getting started"
order: 13
---

# Get your project's memories

This page covers what an Admin and a new person each do so that the person's Claude Code or OpenCode sessions get a project's memories. It is for
someone who has been added to Podium and for the Admin adding them. It assumes the server is running with authentication on and that
you have read [Set it up](02-set-it-up.md). A certificate and an install alone give you no memories: the steps below turn them on.

Memory mode works in Claude Code and in OpenCode. They differ in two places: how you allow the brain on the machine (step 4) and native
memory, which Claude Code has and OpenCode does not (step 5).

**OpenCode does not ship with a memory of its own, and Podium gives it one.** With the brain on, an OpenCode session loads your memories and
the project's when it starts, finds the ones that match each prompt, and, with Read and write access, can save new ones, all kept on the Podium server so that they
survive a restart and are the same in Claude Code and on another machine.

## What each person does

| Who | Step |
|---|---|
| Admin | 1. Turn the brain on, assign the project to a group, put the person in that group and name maintainers |
| New person | 2. Install the reporter with your reporter config file |
| New person | 3. Sign in to the console with your name and token |
| New person | 4. Turn the brain on for your machine and pick a mode |
| New person | 5. Turn Claude Code's own memory off (Claude Code only) |
| New person | 6. Start a session in a clone of the project's repository |

## 1. The Admin gives the person the project

Memories belong to a project, and you are shown only the memories of projects you are a member of. The Admin decides that, and nothing
below works until it is done.

1. In Admin > Settings > Feature flags, turn **Brain** on. It asks first ("Turn the brain on?"). It is off by default, and
   [Memory settings](05-admin/15-memory-projects.md#memory-settings) has the same switch.
2. In Admin > Memories > **Memory projects**, open the project and under **Assigned groups** add a group that the new person is
   in. A person is a member of every project assigned to any of their groups. The project is found by the name of the repository
   (for `git@github.com:eengelking/podium.git`, `podium`), so the project must have that name among its **Repository names**. If no
   project has it yet, the first session that reports it makes one.
3. Under **Maintainers**, appoint at least one member. Maintainers approve the changes that members request, so a project with none
   still shows its memories to members, but its requests wait.
4. Give the person a console token and a reporter config file (Admin > People > **Create user**, or **Reissue config**). Podium shows
   the token once. See [People page](05-admin/03-people-page.md).

Each change to who can read a project is told to the person and to the project's maintainers. Nobody has to be asked to keep quiet,
and there is no setting that stops it.

## 2. Install the reporter

Save the reporter config file in `~/.podium/` and install `podium-reporter` as in [Set it up](02-set-it-up.md#2-install-the-reporter-mod).
Start a Claude Code or OpenCode session and run `/podium`. You should see `TLS: connected over HTTPS`.

The certificate is what lets a reporter send. It is not what gives you memories, and the reporter has no console token of its own.

## 3. Sign in to the console

Open the console and choose **Sign in** at the far right of the top bar. Type your name and your token.

> **Warning:** Keep your console token out of the reporter's settings and out of every file on your machine, including
> `~/.podium/config.env`, `opencode.json` and the plugin's Settings. The token is how you approve a request, accept an
> offer and restore a memory, and those acts have to come from you. A process that can read a file holding the token can do them in
> your name. A reporter does not use the token, so it never needs to be written down for one.

## 4. Turn on the brain for your machine

A machine does the lowest of three switches: the Admin's **Brain** flag, this machine's `brain` option and your own mode. All three
have to allow it.

1. In Claude Code, run `/plugin configure podium-reporter@eengelking-marketplace` and set **Allow the brain** to `sync` or `memory`.
   It is `off` by default. Set it to `memory` if you want memory mode, because a machine set to `sync` runs sync even when you
   choose Memory in the console.
   In OpenCode, add `PODIUM_BRAIN=memory` (or `sync`) to `~/.podium/config.env`, then run `opencode service restart`. OpenCode does not read
   this from `opencode.json`.
2. In the console, open **My reporters**, find this machine's row and press its **Memories** button. On the **Settings** tab, choose
   **Read** or **Read and write** under **Brain**, then **Sync** or **Memory** under **Mode**. Choosing Read or Read and write turns
   the brain on and starts in Sync.

| Choice | What a session on this machine does |
|---|---|
| **Read** | Agents search and open your memories and the project's. They cannot save, vote or ask for a change. |
| **Read and write** | Agents can also save your memories, vote and flag, and ask maintainers to change project memories. |
| **Sync** | Agents ask for memories with a tool, while the harness keeps its own memory. In Claude Code the reporter also keeps your memories and the project's memory folder in step, as described below. OpenCode has no built-in memory files, so it does not sync them and the sync direction does not apply to it (#1410). |
| **Memory** | The brain takes the place of the harness's own memory. A session loads summaries of your memories and the project's when it starts, and every prompt you send is searched. |

Changes save as you make them and take effect at the next session.

## 5. Turn Claude Code's own memory off

This step is for Claude Code. OpenCode 2.2.5 has no memory of its own, so there is nothing to turn off and Podium asks you nothing.

In memory mode Podium hides Claude Code's own memory from the model for the session, but it cannot turn it off for good. So that two
memories never disagree, a toast and a line in the transcript ask you, once for the session, to turn it off yourself. Only you see it;
the model does not. Use the `autoMemoryEnabled` setting or the `/memory` command.

A session you resume or fork keeps the memory it started with until you run `/compact` or `/clear`.

## 6. Start a session in a clone of the project

Start Claude Code or OpenCode in a folder of a clone of the project's repository, one whose `origin` remote names the repository. The project is
decided once, from the session's first report, and the session keeps it for its life.

- **A folder with no `origin` remote** has no project until you name one under **No git remote** in the machine's **Memories** window
  (see [Directories with no git remote](04-reading-the-console/14-my-reporters.md#directories-with-no-git-remote)). It applies to
  sessions that start after you save it.
- **A fork** has the same repository name, so it is the same project.

## Sync of memory files in Claude Code

With the machine's option on `sync`, the reporter keeps your own memories of the project and Claude Code's memory folder for it in step.
It syncs when a session starts or resumes (not after `/compact` or `/clear`), when the agent calls `podium_brain_sync`, after the
agent saves a memory, and once more as the session ends if there is time. How far it goes is your choice for the machine: at Read it
only writes files, and it never changes a memory in Podium.

- A memory that changed in Podium is written to its file, and a file you edited becomes a new version of its memory. If both
  changed, the sync keeps both, leaves your file as it is and waits for you.
- A first sync, a file that shrank to under half and a sync that changes many files or deletes several memories wait for you. They are never sent quietly. A file that looks
  like it holds a secret is not uploaded.
- You are told what a sync did, in a toast and a line in the transcript. The model is not shown either.
- Claude Code does not load the files while its auto memory is off. The sync tells you so when that is the case.
- `[[name]]` in a file becomes a link between memories when it names one memory of the same folder.

### What you do in the console

- **Turn it on.** In My reporters, open a machine's Memories button and choose **Off**, **Pull** or **Both ways** for *Sync its memory folders*. Podium asks first and says what it will do: the machine writes your memories into its memory folders, where Claude Code may load them into every session, and with Both ways it also uploads the folders' own changes and deletes.
- **Import.** The first sync of a folder is a dry run. Nothing is written or uploaded until you approve it. My memories > Import lists each file with its type, its size and the result of the secret scan. A file that holds a secret stays on the machine, and Podium shows the name of the pattern and never the text. Pick the files that may go up. Each needs at least one tag, and **Review** lets you read or change a file first. Then choose **Upload n and write m…** and confirm. The machine carries it out at its next sync. **Throw this list away…** drops the list. A list nobody approves is thrown away after 7 days, and the next sync asks again.
- **Paused syncs.** A sync that would delete more than 3 memories (or 10 in a day), or write or delete more than 20 files on the machine, stops and waits here. Choose **Yes, delete** to approve it, or **No, keep** to throw the list away so the machine writes the files back.
- **Conflicts.** When a file and the memory both changed the same lines, My memories > Conflicts takes you through three steps. First, for each change both sides made, keep the file's side, the server's, both, or write your own text; "Keep the server's for all" and "Keep the file's for all" choose every change at once and save nothing. Then check the result, line by line, or edit the whole result by hand. Then save. Agents get the server's version until you decide, and a conflict you settled does not come back.
- **Folders.** In the same window, the Folders tab lists each memory folder on that machine once a session has used it. Choose which project a folder maps to (a folder with no git remote waits until you name one), whether your Global memories are written there too, and whether it gets everything or only the memories you pinned. Each choice shows how large the harness's index of that folder would be, because Claude Code loads the index into every session and documents a limit of 200 lines or 25 KB. A folder that moved shows as "Not found where it was". Choose **Re-link** and the folder it is now. Podium never guesses.
- **A merge Podium made by itself.** When a memory and its file changed in different places, the sync combines them. The memory says "Merged automatically" until you tell it you looked, because two edits that merge cleanly can still disagree in meaning.
- **One-time import in memory mode.** When you turn Memory mode on, the Harness memory tab offers to bring in the machine's memory files. Choose **Import once**, and at its next session the machine lists its files in My memories > Import, each with its secret check. Nothing becomes a memory until you approve, and the files stay where they are. OpenCode has no memory files, so it has nothing to bring in.

Only you see these lists, the folders and the notices. An Admin cannot open them, and the admin secret is refused.

OpenCode 2.2.5 has no built-in memory files, so it does not sync (decided on 2026-12-15, #1410). The memory files that a third-party OpenCode plugin keeps are not synced either.

## Give one memory to one person

You can give a personal memory to one other member of the same project. On the memory's page in My memories, choose **Share…**, pick **One member**, search for the person and confirm. A Global memory cannot be offered, because it is about you.

- The offer holds the version you picked. It waits in the other person's **Inbox** (My memories > Needs you) for 30 days. No agent sees it and no search finds it until they save it.
- They read the whole text, under a warning that another person wrote it. **Save** makes a new personal memory of theirs in the same project, with its source. They can also **Decline** it, or **Block** you, so that your later offers go nowhere. Podium does not tell you which one they chose: **Inbox > Sent** shows only *Waiting* or *Closed*.
- You can **Withdraw** an offer while it waits. You can have 20 waiting at a time.
- An Admin cannot read an offer's text.

## Settings in My memories

- **Settings > Memories** has the same switches as My reporters for all your machines in one table (**Brain**, **Mode** and **Sync its memory folders**), and a table of the memory folders that sync. Turning **Brain** off sets that machine's mode back to Sync and its folder sync to Off. When changes still wait in that machine's outbox, turning the brain off or leaving Memory mode says so first.
- **Settings > Tags** lists your tags. **Rename** and **Delete…** change your own memories that carry the tag, and the project memories you wrote in projects you maintain, each as a new version. Renaming a tag to one already in use merges the two, which cannot be undone.

## Check that it worked

1. The status line says `live brain` once Podium has answered the session-start load or a prompt's search. It says
   `offline copy, <date>` when the reporter's own copy answered instead, and nothing about the brain when no one answered or the brain is
   off. In OpenCode these words end the status line in the prompt's footer.
2. Send a prompt. Memories that match it are attached, at most five. OpenCode attaches them as a message you are not shown, and a
   subagent's task prompt is not searched, in either harness.
3. Ask the agent what it remembers about the project. It can open one with the `podium_brain_get` tool.

If none of that happens, check each switch in step 4, that your name is in a group the project is assigned to, and that the session
started in a folder that finds the project.

## What differs in OpenCode

- **Native memory:** none. OpenCode 2.2.5 does not ship with one, so Podium's memory is the only memory an OpenCode session has, and step 5
  does not apply.
- **Where the summaries go:** in a message of their own ahead of your prompt, not in the instructions, and the same text on every
  request of a turn.
- **Limits:** the same as Claude Code. About 25 KB load, at most five matches, a 5 second budget for a turn's first memory work, and a
  stopped Podium remembered for 30 seconds while the offline copy answers.
- **A memory saved in Claude Code** is loaded and found in OpenCode, because both read the same brain.
- **A Claude Code backend running inside OpenCode** was not tried. Whether it brings its own memory is not known, and Podium does not
  hide it.

## What this does not protect

- **No notice covers someone with access to the database or the server's files.** Podium tells you when an Admin reads something of
  yours through the console. A person who can open the database or the server's files, or run commands on the server, is not an
  Admin read, so nothing tells you.
- **A hostile process on your own machine** that can read the reporter's config file can claim to work in any repository you are a
  member of. The switches decide which reporters may use the brain, and you turn it on only for machines you trust.
- **A purge does not reach files already on a machine,** so a secret that was exposed is rotated as well.

## Where to go next

- [My reporters](04-reading-the-console/14-my-reporters.md#brain) has every setting in the Memories window.
- [Project memory requests](04-reading-the-console/19-project-memory-requests.md) says how a change to a project's memories is asked for and decided.
- [Memory projects](05-admin/15-memory-projects.md) is the Admin's side.
- [Remove it](11-remove-it.md) takes Podium off the machine.
