---
title: "My reporters"
description: "See your reporters and choose which of them may see and message each other."
group: "Getting started"
order: 14
---

# My reporters

**My reporters** (`#/me/reporters`) lists the machines that report your sessions to this server, and is where you
decide which of them may see and message each other. Only your own reporters are there. A person using [Chat](16-chat.md)
who wants to message one of your agents asks you first, below. `mockup/podium-my-reporters.html` shows every case. To set messaging up from the start, follow
[MESSAGING.md](../../MESSAGING.md); this section is a tour of the page.

Sign in with your name and token from **Sign in** at the far right of the top bar. Signing in needs authentication on and nothing else, so
you can always see this page; the lists of your reporters and the rights between them need the Admin's **Orchestrator messaging** switch
(Admin > Settings > Feature flags). The top bar then reads *Signed in as Ed*,
**My reporters** and **Sign out**. While requests wait for you, the link reads **My reporters · N waiting**, where N is
how many.

The page sits between the orchestrator list on the left and the Activity panel on the right, which open collapsed so
the page gets the width. Open either from its edge tab or, with **Shortcuts** turned on, with `[` and `]`; the page remembers what you left open,
apart from the Fleet page and the Board. Picking an orchestrator or an activity event takes you to that orchestrator.
There is no wall here, so `w` does nothing. `\` still hides and shows the top bar.

## When an Admin reads a request

An Admin can read the text of a message waiting for your approval between your own agents, or the reason one of your agents gave when it asked for access, one at
a time. You are always told.

- **While they read**, the **My reporters** button in the top bar carries a red **Admin reading** tag, and the page shows a red notice at the top that names the
  Admin and what they are reading. The request's box carries the same tag. The notice clears about 30 seconds after they stop.
- **Afterward**, a line stays at the top of the page, such as "Dana (an Admin) read a held message in your Podium conversation between api-refactor and
  release-notes on Nov 30 at 14:02." The page shows three, with **Show N more reads** for the rest. The X hides a line in this browser only.
- **If you were not looking**, the button reads **My reporters · 1 Admin read** until you have seen the line, and your next session says it too.
- A held message's reads also show on its Direct Message in [Chat](16-chat.md).

These stay when messaging is switched off, for the reads made while it was on. **Sign in** is always there while authentication is on. The words themselves are never in a notice.

## A machine Podium revoked

A reporter that tries to connect with a token over plain HTTP is always refused: a token is not a way to report, and no setting allows it.
Podium remembers that refusal for you, and the machine appears in **Your reporters** as one **Revoked** row, with or without messaging on:
the name of the machine (or its address), **Stopped** under Messaging and **Refused** under Brain, each opening a note that says why. A machine
Podium had accepted before keeps that row, with the system, version and last report it had then. One it never accepted shows **Unknown** and when it
was last refused. Under the list, a note reads "<machine> is revoked, so nothing is sent or received on its links."
and **To connect this machine again** ("these machines" for several) gives the steps:

1. **Update the podium-reporter.** In Claude Code, run `claude plugin marketplace update eengelking-marketplace && claude plugin update podium-reporter@eengelking-marketplace`, or use `/plugin`, the Installed tab and Update now. In OpenCode, run `opencode plugin update` and restart its service; if you installed the zip, unzip the newer one over the same folder, then restart the service. See [Updating the mod](../09-updating-the-mod.md).
2. **Install a reporter configuration file.** Save the file in `~/.podium/` on that machine and ensure its permissions are set to only allow you to read it. If you're unsure
   where your configuration file is, please ask your Administrator for the file or request a new one. **Reissue config** on Admin > People stops the old file on every machine that has it, so each then needs the new one.
3. **Start a new agent harness session.** A session already running does not pick the file up. The podium-reporter needs Node.js on the machine's PATH.

The callout ends "If any instructions are unclear, ask your Administrator or read the User Guide in the Podium documentation."

The row goes when that machine connects with a certificate, and 30 days after its last refusal. Only you see it; an Admin cannot read it. A revoked machine has no
live sessions, so the Admin may respond switch on its row cannot be turned on. One you had left on can be turned off.

The row's **Memories** button opens the same window as any machine's (see [Brain](#brain)), read-only. **Settings** says how to connect the machine
again, the other tabs say why there is nothing to do there, and until it connects with a certificate the server refuses a change to it, its directory rules
included. Turning **Admin may respond** off is the one change it takes. A machine that signs in with a certificate is never shown as revoked.

## Waiting for you

A request shows here until you answer it. Each one names who asked and what would change, with a button per answer:

- **A change an Admin proposes.** **Accept change** applies it, **Decline** leaves things as they are. A proposal always
  waits for you, whatever your defaults say.
- **An orchestrator asks for access.** One of your orchestrators asked to see or send to another of your machines.
  Its reason is shown as it wrote it. **Allow** or **Decline**.
- **A person's message to your agent.** Someone using Chat wrote to one of your agents. Their name and the agent are shown.
  **Allow** delivers it and opens a link, so that what they write next goes through until you pause or remove it from Chat;
  **Decline** delivers nothing and tells them.
- **A message waiting for approval.** On a link with approval, the message is quoted here. **Deliver** sends it when the
  receiving orchestrator's turn has ended; **Decline** drops it, and the sender is told.

The same request also shows in your sessions on the machine it concerns. Answering in either place closes the other.
Anything Podium replaced as a possible secret on the sending machine reads `[redacted]`.

## Your reporters

One row per machine: its state, its system, whether messaging is on, what the brain does there, its podium-reporter version,
its last report, the **Admin may respond** switch and the **Memories** button. The state uses the same words as [Admin > Reporters](../05-admin/05-reporters.md): **Reporting**,
**Idle**, **Silent** or **Not since restart**; hover or focus it to read what it means. **Off on the machine** means the
reporter's `peers` option is off there, and only that machine can turn it on. In Claude Code there, run
`/plugin configure podium-reporter@eengelking-marketplace` and set `peers` to on. In the Claude desktop app there, open
**Settings** > **Plugins** > **Podium-Reporter** > **Settings** and turn on `peers`. In OpenCode there, set
`PODIUM_PEERS=true` in `~/.podium/config.env` and run `opencode service restart`. **Reporter can't message: update it** means the mod is too
old to send the option. A version this server does not support is marked **outdated** or **newer**, as on Admin >
Reporters, whether or not the machine has a live session.

**Admin may respond** is a switch on each row, off by default. Turn it on to let an Admin send a message to your sessions
on that machine, run `/clear` or `/compact` on them, and answer what they ask, as you can. Turn it off and an Admin who
tries is refused and you are told, in the console and in your session. An Admin can still read a waiting question, plan
or tool request, and you are told of that read too, as [Answering a session from Podium](12-answering-a-session-from-podium.md) says. A session an Admin owns is
theirs to answer without the switch.

## Directories with no git remote

Podium finds a session's project by the name of its git repository (see [Memory projects](../05-admin/15-memory-projects.md)). A folder with no `origin` remote has no
repository name, so a session there has no project until you name one. This section lists the folders your sessions have started in on a machine that have no
remote and no project yet. Pick a **Reporter** (a machine), pick a **Directory**, type **Its project** (letters, digits and hyphens, up to 60) and save it. You
can have up to 500 of these on one machine.

- **It applies to sessions that start after you save it.** A session keeps the project it started in.
- **It joins a project of that name or makes one.** If a repository has that name, your folder's sessions share its project.
- **A folder with a remote needs nothing here.** Its project is the repository's name, and the repository's name wins over a rule.
- **Remove a rule** with its row's action. New sessions there then work in no project. Memories are not deleted.

## Defaults

- **Trust my own reporters.** Every reporter of yours can send to every other one, without approval, including
  machines you add later. While it is on, the choices under Who can message whom are locked. Off by default.
- **When an orchestrator asks for access.** **Ask me** (the default) puts the request under Waiting for you. **Allow**
  and **Decline** answer it for you.
- **A new right to send starts as.** **With approval** (the default) or **Without approval**, for a right an orchestrator
  is given when it asks.
- **Limits on your links.** Three limits apply to messages between your reporters: **Round trips before a person
  approves** (after that many exchanges in one conversation, the next message waits for you), **Messages per minute on
  a link** and **Longest message, in characters**. The Admin sets the most each can be in Admin > Settings, and each box
  starts at that value, with *Uses the Admin's limit* under the name. Type a lower whole number and leave the box, or
  press Enter, to make it yours. **Use the Admin's limit** goes back, and so does typing the Admin's value exactly. A
  value above the Admin's, below 1, not a whole number, or an empty box is refused in the row with the reason, and
  nothing is saved. Over the rate or the length, a message is refused and its sender is told why; it is never cut. At
  the round-trip limit, the next message waits under Waiting for you, and approving it starts the count again. If the Admin
  later sets theirs below yours, theirs applies and the row says so, and yours is kept in case the Admin raises it again.

## Who can message whom

A right goes one way and has four levels, each with its own icon and word: **No access**, **Can see**, **Can send, with
approval** and **Can send**. Can send includes Can see. A reply is a message too, so it needs its own right: when you
let A send to B and B cannot send back, the page asks at once whether B can answer.

Two views show the same rights. **Grid | Board** switches between them, and this browser remembers your choice.

- **Grid** shows every pair at once. Rows send and columns receive, so each cell is a choice named like "ed-mbp to
  ci-runner-01". The diagonal is between orchestrators on the same machine. A cell for a machine with messaging off says
  so instead.
- **Board** shows one machine's peers in four columns, one per level, with a count on each. Drag a card to another
  column, or use its **Move to** list. The line at the bottom of a card is what that machine can do back.

A change saves at once. If it cannot be saved, the page says so and shows the level as it was. **Paused** on a pair means
the link is paused, and **Proposed** means an Admin's change is waiting for you.

## Brain

The brain is memories that follow your work. It is set for each machine in your table of reporters.

- **A banner** says when your Admin has turned the brain off for the server: no agent can save or find memories, and your choices and memories are kept. **An introduction** says the brain is off on all your machines until you turn it on for one.
- **The Brain column** is one word, what sessions on that machine do now: **Off**, **Sync** or **Memory**, with a check for Sync and Memory and an empty circle for Off. The word opens a note where there is something to say: a heading (for a machine that uses the brain, the mode and level, such as "Sync mode, read and write"), a badged item for each thing, and, on most items, a button
  that opens the machine's window on the tab that explains it. The things are that your Admin turned the brain off, that the machine has not allowed it, that Memory is not allowed there, that the machine is offline, not heard from since the server restarted, or its offline copy expired,
  that the search index is being rebuilt, that changes wait to be sent, and, where it syncs folders and can be heard, that folders moved, a first sync waits or a folder has no project. A folder item opens **Folders** with that row marked.
  With nothing to report it says **Live** or **Idle** and "Nothing needs you". The word itself is **Refused** for a machine Podium refuses, **Needs update** for a reporter older than 1.8 and **Not said** for one that has not said what it allows since the server started. Narrow, each machine is a block with its name first and a label on each value, so the Brain word and the **Memories** button are in view.
- **The Memories button** opens a window for that machine with six tabs, always all there: **Settings**, **Status**, **Folders**, **No git remote**, **Harness memory** and **Maintainer**. A line at the foot says that changes save as you make them and take effect at the next session, and **Close** ends it. A warning above the tabs says why what that machine's sessions use is not live, when that is so. The **Status** tab shows how many changes wait to be sent, and **Folders** how many folders need you. The open window reads again every 10 seconds.
  - **Settings** has **Brain** (**Off**, **Read** or **Read and write**) and **Mode** (**Sync** or **Memory**). It is off until you turn it on, and turning it on starts in Sync. **Read** lets agents on that machine search and open your memories and the project's, and they cannot save, change, delete, check, vote or flag. **Read and write** also lets them save, change, delete, check, vote and flag, on your own memories. Choosing Read or Read and write turns the brain on, and Read is the choice until you make one. Turning it off sets the mode back to Sync and the folder sync to Off and keeps the level you chose, and the mode stays shown and greyed with "Turn Brain on first."; turning it on again starts in Sync with no folder sync. **Sync** lets
    agents there ask for memories with a tool while the harness keeps its own memory. **Memory** lets the brain take the place of the harness's own memory. Only you can set it: an Admin cannot, and nobody sees another person's machines here. A bar at the top says what is in the way: the Admin's switch,
    the machine's own option (with the command to set it, in Claude Code or OpenCode), or that the machine allows only Sync.
  - **Sync its memory folders** is a row of **Settings** too: **Off**, **Pull** or **Both ways**. Choosing Pull or Both ways asks first, and says what the machine will write into its memory folders and that the harness may load it into every session. It waits until the brain is on and the mode is Sync, and it is not offered where the harness has no memory folder (OpenCode).
  - **Folders** lists each memory folder on the machine once a session has used it: the project it maps to, **Include Global memories**, **Everything** or **Pinned only** with how large the index would be, and where it stands. A folder that moved shows "Not found where it was", and **Re-link** asks which folder it is now. Until the machine has said what it allows, or while sync is off, it says why it has nothing to show instead.
  - **Harness memory** shows how to turn the harness's own memory off. In Memory mode on a machine with Claude Code it also offers **Import once…**, which asks first and then has the machine list its memory files at its next session, for you to approve in My memories. [Get your projects' memories](../13-get-your-projects-memories.md) says what each does.
  - **Status** shows what the machine last reported, and only you see it. See [The Status tab](#the-status-tab) below. **No git remote** says what a directory with no remote is, and the directories are named under **Directories with no git remote** on this page.
  - **Maintainer** works only for **Read and write**. It appears with a switch for each project you maintain: **Agent may act as maintainer**. It is off until you turn it on, for one machine and one project. With it on, that agent can list and decide the project's requests (see [Project memory requests](19-project-memory-requests.md)). An agent never decides a request from a session of its own person. Leaving the project ends the role and the permission.
    The switches wait until the brain is on with Read and write for the machine, and keep what you chose.
- **Sessions do the lowest of three switches:** the Admin's **Brain** flag in Admin > Settings, the machine's own `brain` option and your mode (Off, then Sync, then Memory). A browser alone can never turn on more than the machine allows, so a machine set to `sync` runs Sync even when you chose Memory, and the window says so.
  Set the machine's option in Claude Code with `/plugin configure podium-reporter@eengelking-marketplace`, or for OpenCode with `PODIUM_BRAIN=sync` or `PODIUM_BRAIN=memory` in `~/.podium/config.env`. A session with no person behind it never has the brain.
- **It follows changes at once.** When a machine states a different option, or you save a mode in another window, the column updates without a reload.
- **When messaging is off** the table has the Brain column and the Memories button without the messaging columns.

### The Status tab

The tab holds up to four things, from the machine's last report. A machine that cannot reach Podium cannot say what has happened since.

- **Connection:** **Live** or **Idle** with the time of the last report, **Offline** or **Not since restart** as in the table's state. While Podium rebuilds its search index, a live or idle machine reads **Re-indexing** instead.
- **Offline copy:** in Memory mode, the copy's date and, when the machine is not live, when it expires or expired (3 days after its last contact). In Sync mode a live machine says it keeps no copy.
- **Outbox:** each change waiting to be sent, by memory name, what it is (a new memory, a change to your memory, or a change request, with its project when known) and when it was saved. Only Memory mode sends what waits, so another mode lists none. The list names at most 100, and the count is the whole number. The text of a change is never sent here.
- **The session's status line:** the line a session on that machine shows, marked "at the last report" when the machine is not reporting now. It is left out when the status line is turned off.

A machine whose brain is off, or that has not reported it yet, says so instead. A revoked machine says it is revoked, when Podium last accepted a report, how it signs in and what that stops.
When changes wait on a machine, turning its brain off or leaving Memory mode in [Settings > Memories](../13-get-your-projects-memories.md#settings-in-my-memories) warns you first.

## Replaced credentials

An Admin can rotate your console token, issue you a new one after revoking it, or reissue your reporter config, and is shown the new credential when they do. So each is told to you, and to the maintainers of the projects you are in:

- **A notice** in the lower-right corner of whatever page you are on while you are signed in: the replacement is a Warning and the first use an Info notice, each with its word and shape. It says who did it ("Dana (an Admin)", or "Admin" when the admin secret was used), what, when, and "If you did not expect this, ask" them. When the new token is first used to sign in, or the new certificate first connects, a second line says so, with the time and, for a reporter, where it came from. A maintainer sees the same about you, worded to them and naming the projects they maintain that you are in (up to three, then "and N more"). Times are in your own time, as "Nov 26 at 2:02 PM". A line's X hides it in this browser only; the record stays. A notice leaves after 30 days.
- **Credential history** at the bottom of the page is your own table of every replacement: when, what changed, by whom and the first use of the new one, a page at a time, newest first. Nothing on the page can remove a line, and a session that holds the new credential cannot either.
- **In your terminal**, podium-reporter shows each notice once as a callout to you. It is never sent to the model. A reporter still holding the old certificate is refused with "certificate replaced", naming who and when.

It follows changes at once: the page updates when a credential is replaced or first used. This cannot cover someone with access to the database or the server's files, who can read and remove any record.

<!-- nav:start -->
---

Previous: [Session recording](13-session-recording.md) · Up: [Reading the console](README.md) · Next: [Traffic](15-traffic.md)
<!-- nav:end -->
