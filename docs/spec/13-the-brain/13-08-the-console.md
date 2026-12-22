---
title: "13.8 The console"
description: "My memories, My reporters, the Memory tab and Admin > Memories: what each shows, the notices, the content-free live event, and the mockup."
group: "Reference"
section: "13.8"
order: 8
---

# 13.8 The console

A mockup of every view here comes before any code. It is made with `/frontend-design:frontend-design`, `/dataviz` and
`/podium-standards-check`, uses the app's tokens and components, shows light, dark and a narrow width, is opened as an Artifact,
and is accepted by the maintainer first. A component the standards lack is added through the maintainer's approval.

## 13.8 My reporters

For each reporter a person sets:

- **Brain mode**: `off` (the default), `sync` or `memory`; `read` or `readwrite`; and for `sync`, `pull` or `both`.
- For sync, **Sync its memory folders** (**Off**, **Pull** or **Both ways**, #1411, which asks first and says what is written and that the harness may load it), the project each folder maps to, **Include Global memories** (off), **Pinned only** with the size of the index each choice makes, and re-linking a folder that moved, in the window's **Folders** tab (#1411). A folder is listed once its machine has planned a sync for it, so there is none before the first session; the server keeps the person's choices (`brain_sync_folders`) and the reporter takes them from the plan's answer. A folder that moved is a new folder id, and the old one is shown as "Not found where it was" until the person re-links it to the folder it is now: nothing is guessed. A machine in `memory` mode is offered the one-time import in the **Harness memory** tab ("Import once…", after a question), which asks the machine to list its memory files at its next session ([13.12](13-12-memory-mode.md)).
- **Directory rules** for a directory with no git remote.
- For a maintainer, **Agent may act as maintainer**, per project, off by default.

Turning a mode on says in plain words what it does. The words of Memory mode (what loads at a session's start, the search on each prompt, the search text kept 30 days, the dated copy) are said only where they are true, which is a machine that runs Claude Code or OpenCode (#1431, [13.12](13-12-memory-mode.md)), and not one whose harness is not known yet; the Settings tab also says what agents see: the person's memories of the project being worked on, their Global memories, and the project's memories when they are a member, in Memory mode. Turning `memory` on offers the one-time import ([13.12](13-12-memory-mode.md)).
Console sign-in is open whenever authentication is on (DECISIONS 86), so Brain does not turn it on. `memory` mode says that the harness's own memory should be turned off, how, and
whether the reporter sees that it is.

These are set in a window opened from the reporter's row. A reporter from before 1.8 shows that it needs an update. One that
still uses a token, which 1.8 refuses, shows as refused (a **Revoked** row) and says that it needs a reporter config
([DECISIONS 83](../../decisions/83-the-brains-console-as-settled-with-the-mockups.md), and 86 for how the server remembers it: the person's own record, kept until that reporter
connects with a certificate and for 30 days after its last refusal; [7.1](../07-server/07-01-endpoints.md) has the route).

## 13.8 My memories

The page opens on the person's projects and **Global**. Built in #1402: the Overview, a list for each project and for Global, a memory's page, **Recently deleted** and the person's own log; the page's address is `#/me/memories`, with a view after it (`/project/<id>`, `/global`, `/memory/<id>`, `/trash`, `/log`, `/project/<id>/log`). Under **Needs you**, built in #1411: **Conflicts**, **Import** and **Paused syncs** of the sync of memory files ([13.5](13-05-sync-with-local-memory-files.md)), with their counts. The Overview is a dashboard (#1673): what waits on the person (a tile each for requests to decide, offers in the Inbox, conflicts, a first sync to check, paused syncs and review proposals, each opening its page), what changed since they last looked and how often their memories were used each day for 30 days, and for each project and Global the memories that might be stale or wrong. The brain's introduction shows in its place only when the brain is off on every machine and nothing waits and no memory exists. The pages of **Settings** are below.

- A list with search, filters (type, tag, state, personal or project) and a sort (weight, newest, last used), paged.
  **The search covers all of the person's projects:** their own memories, those of every project and their Global ones, and the
  project memories of every project they are a member of. An agent's search stays narrower
  ([13.4](13-04-search-and-weight.md#134-a-search)). It ranks the same way, with its statistics counted over exactly what it may
  return, and like any search it finds no trashed or hidden memory. It gives no one a memory they could not read before
  ([13.3](13-03-who-can-read-and-write.md)).
- A memory's page: its fields, resources, tags, references, links, history, votes, when it was last checked, and its log
  ([13.13](13-13-the-record.md)).
- On a personal memory: edit, vote, delete, offer, mark as checked, pin, change project, **submit to project**. Every edit and
  delete sends the version the person saw.
- On a project memory, a member can vote, flag, copy and submit a request. A person who flagged a memory can clear their own flag, with a reason (#1675). A maintainer can also edit, link, pin, mark as checked, clear the flags, with a reason, and remove, and reads who flagged a memory and why ([13.3](13-03-who-can-read-and-write.md)); the owner of a personal memory reads why it was flagged too. In Admin > Memories, the count of a flagged memory has a tip with each flagger and the reason cut at 160 characters for an Admin who is a member of the project, and never for one who is not.
- **Requests**: for a maintainer, each pending request with a diff and **Approve** and **Reject**; for everyone else, their own. The **Requests** page of My memories lists the requests of every project the person maintains, Pending and Decided, with the project's name under the memory's (#1680); its count is the Overview's. It holds no other project, so it is never an Admin's read. A request's window has the **Log of this request**: sent, noticed out of date, and how it ended, with who and the agent when one acted.
- **The logs** (My log, a project's log and a memory's Log) name the memory on every line, as it was named at the touch; a memory that can still be opened is a link ([13.13](13-13-the-record.md)).
- **Recently deleted**, **Inbox** (offers), **Conflicts** and **Import** ([13.5](13-05-sync-with-local-memory-files.md)).
  - **Import** (#1411, #1678) is a folder's first sync as a dry run. A head panel says what will happen in three counts that jump to their sections (files that go up, memories that are written to the machine, files that stay because they hold a secret) and has the main action, **Upload n and write m…**, with **Throw this list away…** beside it, and under them the folder, **Everything** or **Pinned only**, and the size of the index. A bar names the files that have no tag. **1. Upload these files to the brain** lists each file with its type, tags and secret-scan result (a pattern's name, never the matched text; such a file cannot be picked) and a **Review** button (**Why?** on one with a secret), with Select all, Select none and, past 25 rows, a pager. A file needs at least one tag before it can go up and is not counted until it has one, and the server refuses one without. **2. Write these memories into the folder** lists the memories the brain has and the folder does not, each with why the brain has it and a link to open it. The **Review** window shows one file at a time (File k of N), Read or Edit, with **Upload this file**: Read has the type, description, size, scan, tags and rendered text, and Edit the description, type, tags and text; **Back**, **Next** and **Done**. A file with a secret shows only why it stays. **Apply this sync?** names the uploads and writes, with Cancel holding the focus. Applying moves nothing: the reporter's next plan carries it out, and the Review changes are what is saved, which the sync after writes back to the file ([13.5](13-05-sync-with-local-memory-files.md)). A list is applied once. A list nobody approves is purged after 7 days. It reads again when the stream's `brain` counter moves. Changes not yet applied are kept while the console stays open, and are lost when the page is reloaded.
  - **Paused syncs** lists a sync that stopped before a mass change, with the memories it would delete. **Yes, delete** approves it, **No, keep** throws the list away.
  - **Conflicts** settles one memory in three steps (#1677). **1. Choose what to keep in each change** has a panel for every change the shared merge code of `plugin/core` finds in conflict (a title, a description, a type or tags that differ, and each stretch of the text both sides rewrote), with a count of how many are chosen. Each panel shows the file's side and the server's side, the words each side added marked, and a **Keep this** button on each side, **Keep both, the file's first** and **Write it yourself**; **Keep the server's for all** and **Keep the file's for all** choose every change and save nothing. A change that only one side made is merged by itself and is not asked. **2. Check the result** shows the whole memory line by line as it will be saved, each line marked with the change it came from or **Merged by itself**, and a change not chosen yet as a link back to its panel; **Edit the whole result** swaps the lines for one text box, and **Back to change by change** returns. **3. Save** stays unavailable until every change is chosen and says how many are left. A text with a conflict marker left cannot be saved. Saving makes one new version, the conflict leaves the list, and an Info notice says it was saved and which machine gets it at its next sync, with a link to the memory. A memory in conflict says **Conflict** in its list row, and its page carries a bar that goes to the conflict. With more than one conflict, a table (Memory, Where, Found) sits above the open one. A settled conflict does not reopen.
  - For a machine in memory mode, **Import** makes the memories at once (the reporter runs no sync, and no file on the machine is changed), and its dialog and Review window say so.
  - A memory a sync merged by itself carries **Merged automatically** on its page until its person says they looked, and only while its current version is the merged one.
  - All three are the person's own data: the routes refuse the admin secret, answer another person's item as not found, and an Admin who is a person gets only their own, so there is no Admin read to tell anyone about.
- **Review** (Upkeep, #1407) lists the proposals of the person's own review runs, with the count of those that wait in the menu, in two tabs: **Waiting** (open and out of date) and **Decided**. A proposal opens beside the list with who made it, the agent's reason and note, and what it changes: an edit as a line diff of the memory's text against the proposed text, a delete with the memory's text, a merge with the memory it merges into, a flag with the reason. Every word of a proposal is drawn as text, with a line saying so. **Approve** asks first (Cancel is the safe button); **Reject** needs a reason of 1 to 200 characters. A proposal that went out of date can only be rejected, and Approve says why it is off. A project memory's edit, delete or merge is a request from the moment it is proposed: it shows as **Sent as a request** with a link to the Requests page and no buttons. A flag proposal on a project memory is decided by a maintainer of the project, who also reads those waiting, from every member's run, on the project's page; the starter who is not a maintainer sees no buttons. The counts and lists read again when the stream's `brain` counter moves.
  - **Starting a run** is on the Review page: the project, then which of the person's live sessions in it does the run (a session set to Read, or one whose reporter cannot, is listed with the reason and cannot be picked), what a run may read, how many memories there are (an estimate by count, not by tokens), and **Start review** as the confirmation. An open run shows its session, what it has read and proposed and when it ends, with **End run**.
  - Not built: the mockup's "Dismiss" and "Ask again" for an out-of-date proposal (the server has only Reject, with a reason), the estimate in input tokens (the server sends counts), and a Reviewer entry in Admin > Memories, which does not exist: there is no Admin read of a proposal.
- **Settings**: **Memories**, **Tags** and **Reviewer**, below.

Visible controls come first; a right-click menu is a shortcut and never the only way.

## 13.8 Settings

The accepted board is `mockup/podium-align-my-memories.html`, sections 28 to 31.

**Memories** (#1689) holds the same switches as My reporters, with one source of truth, so a change in either place is the same change. A table of the person's machines has **Brain** (Off, Read, Read and write), **Mode** (Sync, Memory), **Sync its memory folders** (Off, Pull, Both ways) and **Last synced**, with a note under a switch that is off for a reason. Raising access asks first and says what it allows. **Turning Brain off sets the machine's Mode back to Sync and its folder sync to Off** ([DECISIONS 96](../../decisions/96-settings-tags-changes-only-what-you-may-change-and-turning-the-brain-off-resets-a-machine.md)). Under it, **Memory folders** lists the folders of the machines that sync, with the project, **Include Global**, **Everything** or **Pinned only**, the state, a link to **Import** or **Paused syncs**, and **Re-link…** for a folder that moved. **When syncing happens** and **Safety limits** say how sync works; the limits are fixed and no setting changes them. The warnings that saved changes still wait in a machine's outbox are drawn and stay silent until the reporter sends that count (#1693).

**Tags** (#1689) lists every tag of the memories the person may read, with a **Find a tag** box and, past 25 rows, a pager: **Yours**, **By others**, **Projects**, and **Rename** and **Delete…**. A tag only on others' memories has no actions. **Yours** is the memories a rename or delete changes: the person's personal memories (Global included), and the project memories they wrote in a project they maintain. A project memory they wrote in a project they do not maintain is not changed and counts under **By others**, and so does one their agent wrote as maintainer. A project memory counts as written by the person when they added it, or when it came from their request, for as long as the memory lasts (#1738): who asked is kept on the memory, because its first version and the request are removed in time (a memory that had already lost both before the upgrade counts under **By others**, since nothing says who asked). Renaming onto a tag that is in use **merges** the two, after a question that says it cannot be reversed. Delete asks first. Each changed memory gets a new version and a log line, one at a time: if some cannot be changed, the rest are, the page says how many could not, and running it again finishes them. A click on a tag opens the list searching it. The menu shows the number of tags.

**Reviewer** (#1407) is the person's switch. Off until they turn it on; it says that the run uses their own model and tokens and needs the brain on and the session's reporter at Read and write. Turning it off ends their open runs and says how many.

## 13.8 The Memory tab

The expanded Activity window (the orchestrator's, with the brain on) gains a **Memory** tab beside **Output** and **Background** (#1428). Memory lists the searches the session made for its owner, which are each search an agent asked for: the text, when, and which memories came back, newest first under the day, 25, 50 or 100 to a page with 25 the default. A memory that came back is a link to its page in My memories; one the person can no longer read (trashed, deleted, or no longer theirs to read) is counted and not named. A long query is cut to three lines until **Show all**. It is asked again on the window's interval while the tab is open and the page is visible, so a new search shows without a refresh; it needs no `brain` event, which carries nothing about a memory. **Only the session's owner can read it**: anyone else, an Admin included, is told so and the console asks the server for nothing. The route refuses them too ([13.11](13-11-interfaces.md), `owner-only`). See [13.13](13-13-the-record.md).

Not built yet, and in the mockup (`mockup/podium-memory-notices.html`): the prompt-or-agent mark on a row, because a stored query does not say which it was; the "no answer in 2 seconds" row, because a search that did not answer is not stored; the line that a prompt that looks like it holds a secret is not searched; and a search made in the offline copy.

## 13.8 Admin > Memories

The pages (#1403) are, in the menu's order, **Memory projects**, **People's memories**, **Memory record** and **Memory settings**.

- **Memory settings**: the Brain flag, which is the one feature flag of Admin > Settings and asks first ("Turn the brain on?" or "Turn the brain off?", with Cancel the safe button) here and there, and the weight amounts, which save when their box is left. The thirteen limits of [13.9](13-09-storage-limits-and-retention.md), the trash days and the tombstone days among them, are number boxes that save when the box is left or Enter is pressed (#1584). Each says its range, a whole number from 1 to its top, and a change the server refuses shows its reason under the box and saves nothing. Every write of a memory reads the saved limits, and a change is a line in the Admin log. The mockup's warning that some memories are already longer than a lowered limit is **not built yet**: it needs a count from the server.
- **Memory projects**: names and aliases, groups, maintainers, counts.
- A project's memories and its log, from the project's page (**Open memories** and **Project log**). For an Admin who is not a member, opening the list, a memory or the log asks for confirmation that names who will be
  told. **Purge: exposed secret** is here. An Admin who is a member reads and manages them as a maintainer: no confirmation, no notice, a line in the Admin log. The list has a **Search** box (#1587) beside the Type choice: the words, or `#tag` for one tag, are found by the brain's index in a memory's name, description or tags, ranked with the best match first and in no page (the best 50). A search is made only when **Search** is pressed or Enter is, and the confirmation says that the words are shown to the maintainers. For an Admin who is not a member, the maintainers see "searched ... for “words”" in the red notice and in the project's log, and the Admin log keeps the words for the Admin who searched; for a member, nobody is told, and the log and the Admin log hold the words as for a maintainer. Another Admin sees the Admin log line and the Memory record without the words.
- **People's memories**: people with counts only, found by one search for a person. The counts of a whole page of people are read with one store call (`personMemoryCounts`, #1584); the list's cost is not shown. **Read memories** asks first, naming who is told and what they see in the console and in `podium-reporter`, then lists that person's memories under a red line with **Stop reading**, and keeps telling the person every 15 seconds while it is open. One memory opens after its own confirmation, with its text, resources, history and details. An Admin can **delete** it with a reason, which moves it to Recently deleted, or **purge** it for an exposed secret with a reason, which removes every copy; both are told to the people they belong to in those words. The reason is kept in the Admin log, the record and the person's notice, and also on the memory itself (#1584), so Recently deleted shows "Reason: ..." to its owner, to the project's members and to an Admin, and a purged memory's page shows the typed reason. A restore clears it. An Admin never edits a memory.
- The log of Admin reads and deletes, and of access changes. **Memory record** (#1433, #1403) lists every Admin read, delete and purge (who, whose, when, who was told and the reason an Admin typed, never any text) beside the join, read and leave alerts of every project, newest first, paged, with a **Show** choice for All, Reads, Deletes and purges, or Join, read and leave. An alert shows for 30 days as a red line above the table with no X, then as a quiet line with an X that hides it in that browser only; its row in the table stays. A project's own record for its maintainers (`GET /projects/:id/record`, [13.11](13-11-interfaces.md)) is the **Project log** page of My memories (#1402): the button is on the project's page for a maintainer who is not an Admin, and the page's join, read and leave alert lines are drawn above its list as well as above its table. An Admin reads those lines here, in Admin.

There is no search over another person's memories and no edit of one. A person's list sorts only by a date or by state.

**The person is told in the lower-right notice** (#1403), which has no switch to turn it off: Critical with no X while an Admin reads their memories (Admins reading at once are one notice), Info with an X after the read ends, and Critical until closed for each delete or purge, naming the Admin and the reason and never the memory's text. The console reads it again when the stream's `access-notices` counter moves. A person with no live session is owed it from the record.

## 13.8 Notices

A merge notice, the Admin-read notice, the access-change notice, the join, read and leave alert and the replaced-credential notice
are mocked up with the pages. While the index builds, every brain page says that search will be back shortly.

## 13.8 Live and paged

- **A `brain` event carries nothing about a memory.** It is `{ rev, scope: 'personal' | 'project' }`, with no id, name, person or
  count ([7.6](../07-server/07-06-sse-stream.md)). A console that gets one asks the gated routes.
- The access notices and the join, read and leave alerts (#1433) are read again when the stream's `access-notices` counter moves ([7.6](../07-server/07-06-sse-stream.md)), which carries no person, project or change, and are drawn in the lower-right notice on every page. A notice has an X that hides it in that browser only, with no Admin > Settings switch, because no notice of an Admin's read of a person's content can be turned off. An alert has no X for 30 days.
- My reporters' switches (#1395) are read again when the stream's `brain-access` counter moves ([7.6](../07-server/07-06-sse-stream.md)), and once when the page opens. Nothing asks on a timer.
- A console asks again at most once a second.
- Lists are paged as every list in the app is, 25, 50 or 100 rows with 50 the default, and a sort and a filter are part of the
  query.
- A picker that can reach hundreds, such as groups or people, is a search box with suggestions.
- A page has an accessibility case, a 400 px and 1440 px check, and e2e specs with a row in `docs/e2e/COVERAGE.md`.

## 13.8 Copy

The names are **memory**, **project memory** and **the brain**. The pages are **My memories**, **My reporters** and
**Admin > Memories**. Notices name the Admin and the action in plain words. Errors are never notices.

## Related

- [13.3 Who can read and write](13-03-who-can-read-and-write.md)
- [8. The UI](../08-ui/README.md)

<!-- nav:start -->
---

Previous: [13.7 The reporter's tools](13-07-the-reporters-tools.md) · Up: [13. The brain](README.md) · Next: [13.9 Storage, limits and retention](13-09-storage-limits-and-retention.md)
<!-- nav:end -->
