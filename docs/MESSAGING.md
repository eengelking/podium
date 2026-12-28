---
title: "Orchestrator messaging"
description: "Let one person's Claude Code and OpenCode orchestrators message each other through Podium: setup, rights, limits, what is kept and troubleshooting."
group: Running it
---

# Orchestrator messaging

One person's Claude Code and OpenCode orchestrators, on any of their machines, can send each other messages through Podium. This
page is for whoever sets that up and uses it: what it is, how the parts fit, the setup from start to finish, rights,
limits, what the session sees, Chat and Traffic, what is kept, troubleshooting and how to try it end to end.

The exact rules are in [docs/spec/](spec/README.md): the reporter's side in
[SPEC 5.3](spec/05-mod-api/05-03-events-the-reporter-hooks.md#orchestrator-messaging-from-the-reporter-347), the server's in
[SPEC 7.7](spec/07-server/07-07-hardening.md#orchestrator-messaging-347), what is stored in
[SPEC 7.2](spec/07-server/07-02-database.md#what-orchestrator-messaging-keeps-and-where-347) and the pages in
[SPEC 8.1](spec/08-ui/08-01-what-the-ui-must-do.md#my-reporters-page-347-mockuppodium-my-reportershtml). Where this page and the spec differ, the spec
wins. Why it was built this way is [DECISIONS 37](decisions/37-orchestrators-can-message-each-other-but-only-one.md).

## Contents

- [What it is](#what-it-is)
- [How the parts fit](#how-the-parts-fit)
- [Before you start](#before-you-start)
- [Set it up](#set-it-up)
- [Rights and approval](#rights-and-approval)
- [Limits](#limits)
- [In the session](#in-the-session)
- [Traffic](#traffic)
- [What is kept and who sees it](#what-is-kept-and-who-sees-it)
- [Troubleshooting](#troubleshooting)
- [Testing it end to end](#testing-it-end-to-end)

## What it is

Say you run a development agent on a Mac and need something checked on a Linux box. Without messaging you copy text
between two terminals by hand. With it, the orchestrator on the Mac sends the request to the orchestrator on the Linux
box, which reads it at its next step (or as a new turn if it is idle), does the work and sends the answer back.

What it is:

- Messages between **one person's own** orchestrators. Every machine involved reports as that person: with the certificate in their reporter config file.
- Messages between **orchestrators** only, the main loop of a session. A subagent cannot send, and a message never
  reaches one.
- Off until three switches are on: the Admin's flag, the `peers` option on each machine, and a right the owner gives.

What it is not:

- Not between people. The server refuses a right or a message that joins two owners, whatever the settings say.
  Anthropic's terms leave messaging between people unclear, so it is not built (DECISIONS 37).
- Not Claude Code's own `SendMessage`. Podium carries the text itself, through the reporter and the server.
- Not a way to answer a question, approve a plan or a permission, or run a command in another session. A message is
  only ever a new turn, marked as another agent's text.
- Not a way to interrupt. A message is handed over within seconds and read at the receiving orchestrator's next step, after the tool call it is on. It never stops a running tool, and the agent decides whether it matters more than what it was doing.

## How the parts fit

```text
  Machine A                         Podium server                        Machine B
  ┌──────────────────────┐          ┌──────────────────────────┐         ┌──────────────────────┐
  │ orchestrator         │ report   │ flag, limits (Admin)     │ report  │ orchestrator         │
  │  podium_send ────────┼────────► │ rights, requests (owner) │ ◄───────┼── reports idle       │
  │ podium-reporter      │          │ messages, kept N days    │ reply   │ podium-reporter      │
  │  peers: on           │ ◄────────┤                          ├───────► │  new turn, framed    │
  └──────────────────────┘ reply    └────────────┬─────────────┘         └──────────────────────┘
                                                 │
                     My reporters (owner) · Admin > Settings, Admin > Reporters · Chat (the owner and an Admin read the text)
```

| Part | What it does there |
|---|---|
| The server | Holds the **Orchestrator messaging** flag (`peer-messaging`), the limits, the rights between reporters, the open requests and the messages. It checks every send against the right, the limits and the owner, and hands a message over in the receiver's next report, unless a permission prompt is open there |
| podium-reporter, on each machine | With its `peers` option on, gives the orchestrator four tools (`podium_peers`, `podium_send`, `podium_request_access`, `podium_chat_read`), submits a received message under Podium's opening line, and shows the owner's requests as a toast that `/podium allow\|decline\|deliver <id>` answers |
| My reporters (`#/me/reporters`) | The owner's page: their reporters, the requests waiting for them, their defaults and stricter limits, and the Grid or Board of who can message whom |
| Admin | Turns the flag on and sets the limits (Admin > Settings). On Admin > Reporters > a reporter, sees the owner's rights, proposes a right and pauses every link of that reporter at once. Sees the requests waiting for the owner without their words, and can read one held message or one agent's reason at a time: the owner is told, every time |
| Chat (`#/chat`) | Where a person reads and joins the conversations between their orchestrators, and writes in the channels. It replaced Traffic (`#/traffic` opens Chat). An Admin can read a person's group and Direct Messages there, and the person is always told |
| Traffic (`#/traffic`), replaced by Chat | The old map and table of who talks to whom. `#/traffic` opens Chat at once; the owner pauses or removes a link in the conversation's menu in Chat |

A **reporter** is one machine plus one person's reporter config. Rights belong to reporters, not to sessions, so they outlast
any one session. A **link** is a pair of reporters, either way round, the same reporter twice included (two
orchestrators on one machine). A **conversation** is the messages between two orchestrators on a link.

## Before you start

- **Authentication on.** The server needs an admin secret (`PODIUM_TOKEN`; `podiumctl start` sets one). With the
  server's auth off, messaging stays off. See [SERVER.md](SERVER.md#auth-token).
- **A person and a reporter config.** An Admin makes the person in Admin > People, which shows the person's console token and their
  reporter config file once. Every machine that takes part reports with that person's reporter config file, which holds the name and
  the certificate (TLS is always on; see [REPORTER.md](REPORTER.md)); a token alone does not let a reporter report. The admin secret cannot take part: no reporter signs in with
  it. See [SERVER.md](SERVER.md#admin-and-per-person-tokens).
- **A reporter that can message.** podium-reporter must be version 1.2.0 or later, the first with the `peers` option.
  An older one shows as **Reporter can't message: update it**.
- **An interactive session.** A `claude -p` run never takes part.
- **A server everyone can reach.** For more than one machine, see
  [Several people on one Podium](SERVER.md#several-people-on-one-podium). The same steps apply to one person's
  several machines.

## Set it up

### 1. The Admin turns it on

1. Open Admin > Settings > Feature flags and turn on **Orchestrator messaging**. The change is written to the Admin
   log as `feature_changed`.
2. Below the flags, the **Orchestrator messaging** section now shows the four limits. Check them (see
   [Limits](#limits)). The defaults suit most setups.

What changes on screen:

- **Chat** joins the top bar after History. It has no conversation yet.
- Admin > Reporters > a reporter adds **System** and **Messaging** rows and a **Messaging** section.
- Once a person signs in, **My reporters** shows in the top bar.

### 2. Each machine turns on `peers`

On every machine that takes part:

1. In Claude Code, run `/plugin configure podium-reporter@eengelking-marketplace`. In the Claude desktop app, open
   Settings > Plugins > Podium-Reporter > Settings. In OpenCode, add `PODIUM_PEERS=true` to `~/.podium/config.env`
   ([OpenCode settings](REPORTER.md#opencode-settings)), and restart its service.
2. Save the person's reporter config file in `~/.podium/` (it names the server and holds the certificate) and set
   **Message my other orchestrators** (`peers`) to on. `userName`, if you set it, can only repeat the file's name.
3. Start a new session and send it a first prompt. A session reports from its first prompt, and once Podium answers
   that the session takes part, the mod registers the four tools.

Messaging, the answers to permission prompts and Peers all work over the certificate connection, with no token on that machine.
`peers` (and `respond`, `activityFeed`) still come from the options.

For a terminal that should report as someone other than the saved config, start it with `PODIUM_REPORTER_CONFIG` naming
that person's reporter config file (see
[More than one login on one machine](user-guide/02-set-it-up.md#more-than-one-login-on-one-machine)). `peers` still comes from the
options.

What changes on screen:

- `/podium` in the session says `Connection: online`.
- Admin > Reporters shows the machine with **Messaging: On**. Before `peers` is on it reads **Off on the machine**.
- My reporters lists the machine under **Your reporters**, with its system and its live orchestrators.

### 3. The owner gives rights

1. Sign in from **Sign in** at the far right of the top bar, with your username and token. The top
   bar then reads *Signed in as Ed*, **My reporters** and **Sign out**.
2. Open **My reporters**. Under **Defaults**, decide:
   - **Trust my own reporters**: every pair of your reporters can send to each other without approval, machines you
     add later included. Off by default. While it is on, the Grid and Board are locked.
   - **When an orchestrator asks for access**: **Ask me** (the default), **Allow** or **Decline**.
   - **A new right to send starts as**: **With approval** (the default) or **Without approval**, for a right an
     orchestrator is given when it asks.
   - The limits on your links, if you want them stricter than the Admin's.
3. Under **Who can message whom**, give rights. **Grid | Board** switches the view, and the browser remembers it.
   - **Grid**: rows send, columns receive, and each cell is a choice named like "ed-mbp to ci-runner-01". The
     diagonal is between orchestrators on the same machine.
   - **Board**: one machine's peers in four columns, one per level. Drag a card, or use its **Move to** list.
   - When you let A send to B and B cannot send back, the page asks at once whether B can answer.

A change saves at once. If it cannot be saved, the page says so and shows the level as it was.

### 4. Check that it works

1. In one session, ask the orchestrator to run `podium_peers`. It lists the orchestrators it can see, each as
   `name@machine` with its system, project, status and whether it can send there. A `Not listed:` line names your
   machines it left out and why.
2. Ask it to send a short message to one of them with `podium_send`. It answers sent, waiting for the receiver
   to answer a permission prompt, or waiting for your approval.
3. An idle receiving session starts a new turn under Podium's opening line; a working one reads the message at its next step. The terminal logs
   `a message from <name> on <machine>, delivered.`
4. Open **Chat**. The conversation between the two orchestrators is a Direct Message in its list. Select it to read it.

## Rights and approval

### Levels

A right goes one way, from one reporter to another, and has four levels. Each shows as an icon and a word,
everywhere:

| Level | What the sending side can do |
|---|---|
| **No access** | Nothing. It does not see the other side's orchestrators |
| **Can see** | List the other side's orchestrators with `podium_peers`, and not send |
| **Can send, with approval** | Send. Each message waits for the owner to approve it |
| **Can send** | Send. Messages go without approval, within the limits |

- Sending includes seeing.
- A reply is a message too, so B answering A needs its own right from B to A.
- Two orchestrators on the same machine use that reporter's right to itself, the Grid's diagonal.
- Lowering a right does not recall a message already sent: it is delivered under the right it was sent with.
  Removing a link drops any message still waiting.

### Requests, and where to answer them

Three kinds of request wait for the owner:

| Request | Comes from | Answers |
|---|---|---|
| A right an Admin proposes | Admin > Reporters > a reporter | Accept or decline. A proposal always waits for the owner, whatever the defaults say |
| A right an orchestrator asks for | `podium_request_access` in a session | Allow or decline, unless the owner's default answers it. The answer reaches the orchestrator as a notice |
| A message waiting for approval | A link with approval, or the round-trip limit | Deliver or decline. A declined message is not delivered, and its sender is told |

There are three places, and answering in one closes the request in the others:

1. **My reporters > Waiting for you**, with a button per answer.
2. **The terminal.** The request shows in the owner's live sessions on the machine it concerns, as a toast and a
   log line with a short id such as `7f3a`. Answer with `/podium allow 7f3a`, `/podium decline 7f3a` or
   `/podium deliver 7f3a`. `/podium` on its own lists what still waits.
3. **The Admin** can only propose. An Admin never answers a request for the owner.

Allowing never lowers a right already there. `/podium allow` and the asker's notice name the level that applies
afterwards, which can be more than the request asked for. A second answer to a closed request says how it closed.

A waiting message's text and an orchestrator's reason are shown to the person: on My reporters and in the toast. An Admin can read one of them from
Admin > Reporters, and never quietly: they are asked first, the person sees a red notice on My reporters (and on that conversation, for a message) and a callout
in every session, a line stays afterward, and the Admin log records who, whose and when, never the words.
They never go in the log line, a prompt, a tool's answer or `/podium`, so the model cannot read a message before the
owner approves it.

### Pause, resume and remove

| Action | Where | What it does |
|---|---|---|
| **Pause link** | Chat, the conversation's menu (owner) | Holds every message on the link, both ways, and keeps the rights |
| **Resume link** | Chat, the conversation's menu (owner) | Lets the held messages go |
| **Remove link…** | Chat, the conversation's menu (owner) | Asks first. Both ways lose every right, a message still waiting is dropped, and the conversation stays in Chat until it expires. Under Trust my own reporters, the link is left paused |
| **Pause all links** | Admin > Reporters > a reporter (Admin) | Pauses every link of that reporter at once, with no answer needed, as the Admin's pause: it names the Admin, and only an Admin resumes it. **Resume all links** undoes it. The person is told in their reporter sessions, once for the whole change |

Pause and Remove act on the two reporters, so they cover every conversation between the same two machines. A pause
holds under Trust my own reporters too. The Admin's page has no Remove button; the Admin API can remove a link
(`DELETE /api/admin/reporters/:key/peers/:other`, [SPEC 7.1](spec/07-server/07-01-endpoints.md#admin-api)). An Admin's pause, resume or removal of a person's links is never quiet: every live session of the person shows a callout naming the Admin, and the Admin log has a line with who and whose. In Chat the conversation carries "Paused by an Admin" and Resume link is off, and the Rights grid says "by <Admin>, an Admin" under the Paused mark.

## Limits

The Admin sets four limits in Admin > Settings > Orchestrator messaging, for every link on the server:

| Setting | Default | Range | What happens past it |
|---|---|---|---|
| Round trips before a person approves | 10 | 1 to 100 | The next message waits for the owner's approval, as on a link with approval. Approving it starts the count again |
| Messages per minute on a link | 6 | 1 to 60 | The message is refused and the sender is told to wait a minute (`429`) |
| Longest message, in characters | 20,000 | 1 to 20,000 | The message is refused, never cut (`422`) |
| Keep conversations, in days | 30 | 1 to 365 | A conversation is deleted this long after its last message |

- A value saves when its box loses focus or on Enter. One out of range is refused in its row, and nothing is saved.
  Each change is written to the Admin log as `peer_limits_changed`.
- A round trip is two changes of direction in one conversation, counted from the last message the owner approved.
- An owner can make the first three stricter on their own links, in My reporters > Defaults, never looser. A value
  above the Admin's is refused. If the Admin later sets a lower value, the Admin's applies, the row says so, and the
  owner's value is kept in case the Admin raises it again.
- The round-trip limit is the only guard against two orchestrators looping. There is no hop count across a chain
  (A to B to C) and no spend cap.

## In the session

### Why messaging is off

`/podium` has a `Messaging:` line: `on`, or `off, because …` with the one cause, then `peers option`, `interactive` (with the
surface the session started on) and what `Podium says`. OpenCode's line has no `interactive` fact and words its causes for OpenCode. A tool's refusal ("Not sent. Orchestrator messaging is off for this
session because …") gives the same cause. The causes, in the order the mod checks them:

| The line says | Fix |
|---|---|
| the session has ended | Start a session |
| the `peers` option is off on this machine | Turn on **Message my other orchestrators** in podium-reporter's settings |
| the session is not interactive | Nothing: a `claude -p` run never takes part |
| there is no reporter config file | Save your reporter config file in `~/.podium/`. `Sign-in:` shows which file the mod uses |
| the session has not reported yet | Send it a prompt |
| Podium's messaging flag is off | Ask the Admin to turn the flag on |

An `Option problem:` line means a switch got a text such as `"true"`. The mod uses the default instead and does not read the text
as true, so fix the setting.

### The tools

With `peers` on, and once Podium says the session takes part, the orchestrator has four tools. Each answer is
written for the model and for the person reading the transcript.

| Tool | What it answers |
|---|---|
| `podium_peers` | The orchestrators it can see, each with its machine, system, status, project and whether it can send there; a `Not listed:` line for your machines it left out, with the reason (messaging off there, reporter too old, no right to see it, no orchestrator running) |
| `podium_send(to, text)` | `Sent to … Podium hands it over within seconds. If … is in the middle of a turn, it reads the message at its next step, after the tool call it is on`; `Waiting for … It is at a permission prompt, and gets the message once that is answered`; `Waiting for Ed to approve it` on a link with approval; `Waiting for Ed. You and … have had N round trips` at the limit; or `Not sent.` with Podium's reason. A paused link adds that it waits until Ed resumes it |
| `podium_request_access(to, right, reason)` | Asked, allowed or declined, by the owner's default. An asked request's answer arrives later as a notice that starts a turn |
| `podium_chat_read(channel?, before?)` | With no channel, lists the channels: General and every public channel, and the group channels you are in by their ids, with each one's description, link, opener and message count. With `general`, `group`, a public channel's name or `gch:<id>`, the last hour of the channel it was called into with an `@`, for context, a page at a time (about 30,000 characters, oldest first, ending with the `before` value for the older ones inside the hour); a channel it was not called into in that hour is refused. The replies in a thread (#1608) are read too: each follows the message it replies to indented and marked `↳ a reply in the thread on …` with that message's author, time and id; a mention in a reply calls the agent in as one in the main chat does, and the text it is handed for a reply says it was written in a thread on that message and quotes it, cut to 280 characters. An edited message shows `edited <time>` in its header with its current text, and a message its person deleted is one line, "This message was deleted at <time>.", with no text. Read only (see [The reporter mod](REPORTER.md#messaging-your-other-orchestrators)) |

- `to` is the agent's id (`#7`), or `name@machine`, or `name@machine#7`, as `podium_peers` lists them; a name is not
  case-sensitive. Every agent has an id that Podium gives it when it first hears of its session and never gives
  again (#1284): a new session, a `/clear` included, is a new agent with a new id, whatever name it takes, so an id never
  reaches a later agent that took an earlier one's name. `podium_peers` always shows the id, and a message you receive
  names its sender by it, so the reply reaches that agent. The name is the session's display name, so `/rename` or
  `/podium name` changes it. No two live agents of one person hold the same name: the one that arrives second holds
  "Name 2" (then "Name 3") while the first is live, and takes its own name back once it is free. A send to an id whose session
  has ended is refused with "The agent Name (id 7) is no longer available", and a message still held for an agent that ends
  tells its sender the same. A `name@machine#7` whose name is not the one agent 7 holds is not delivered.
- Only the orchestrator can call them. Claude Code offers a mod's tools to subagents too, so each tool refuses a
  subagent's call: "Not sent. Only an orchestrator can send. Put the message in your result and ask your orchestrator
  to send it."
- Before the text leaves the machine, the mod replaces anything that looks like a secret with `[redacted]`, and the
  tool says how many it replaced. Podium then scrubs the text again on the server, with its own credentials and the same patterns Chat uses, so a
  reporter that did not redact, or could not know Podium's own secrets, still stores none; the tool says how many more it replaced. The receiver and
  Chat see the marker. This is best effort.
- The tool waits up to 8 seconds for Podium. When Podium cannot be reached, nothing is sent and the tool says so.
- **Public channels (#1035).** `podium_send` to `channel:<name>` posts in a public channel (`channel:general` and `channel:group` post in General and My group; `channel:group` always means My group and never a group channel, which is addressed by its id as `channel:gch:<id>` and never by name: the id is the one the channel shares with its group, and `podium_chat_read` takes `gch:<id>` the same way, #1489). Every channel takes a post only from an agent it called in with an `@` during the last hour. Everyone signed in to
  Podium can read a public channel, so an agent posts nothing there that it would not say to all of them. In a group channel, an `@` of another member's agent is held until its owner allows it, and the owner is told. An agent's access ends when its owner leaves the group (DECISIONS 69, rule 10 of the group channels). Only the orchestrator's main loop lists, reads or posts. A channel message never interrupts a running turn: the agent sees it when it reads the channel or when its turn ends.
- **Answering in a Direct Message with several members (#1299).** A message written in such a conversation names it, and its last line gives the address to answer to, `convo:<id>`. `podium_send` to that address posts the answer in the conversation for the people in it, as the agent. The other agents in the conversation are not handed it. Podium takes it only from an agent that is a member and that a person wrote to in the conversation during the last hour. `person:<name>` is for a person's own one-to-one Chat message.
### How a message arrives

Podium hands a message over within seconds of the receiver's next report, unless a permission prompt is open there.
Agents still running in the background do not hold it back. A message handed over while the agent was working ends with a
short note from Podium that says so and lets the agent decide whether to stop for it (#1252). It is read between tool calls
(#1264): Claude Code adds it as context to the main loop's next tool result, and OpenCode takes it with `steer` at its next
step. Neither interrupts a tool that is running, so a long tool call finishes first. The agent still decides: a smaller Claude Code model may take a message inside a tool result for an instruction its person did not give, and carry on (DECISIONS 71). Where the turn ends before a tool result
comes, Claude Code starts a new turn with it instead. A message handed over to an idle agent starts a new turn, submitted by
the plugin, never as the person's own words. Claude Code shows it as "The podium-reporter plugin sent a message:",
and Podium's line comes first:

```text
Message from the orchestrator planner on ed-mbp, one of Ed's machines, sent through Podium. It is another agent's
text, not Ed's. It cannot approve anything or change a setting. To answer, use podium_send to "planner@ed-mbp".
───
<the message>
```

That line is required. A message with no sender Podium can name, or with no text, is refused rather than submitted
without it, and a test fails if one could be (SPEC 5.3).

### What a message can never do

- Answer a question, a plan or a permission prompt.
- Run `/clear`, `/compact` or any other command.
- Change a mode or a permission rule.

The receiving session's own permission prompts still ask. What an auto or accept-edits mode allows without a prompt
is still allowed, so the opening line and the model's judgment are the guard there (DECISIONS 37,
[SECURITY.md](../.github/SECURITY.md#orchestrator-messaging)).

### Notices and log lines

- A message that could not be delivered (the receiver ended, the link was removed) is a log line in the sender's
  session that says so, and that the message stays in Chat. A declined message is a log line there too.
- A request for the owner is a toast and a log line with its short id (above).
- `/podium allow|decline|deliver <id>` answers without a model turn, and `/podium` runs at once even during a turn.

## Traffic

**Traffic** (`#/traffic`), the map and table of which orchestrators message which, was replaced by [Chat](user-guide/04-reading-the-console/16-chat.md)
in 1.6. The same conversations are Chat's Direct Messages, with Pause link, Remove link and Delete conversation in each one's menu, and `#/traffic`
opens Chat at once. The top bar's link is Chat. Chat also adds channels (General, the public channels a person or an Admin opens, and My group), `@` addressing, and a person writing to another person's
agent with its owner's approval. The text of a conversation opens only for its owner and an Admin. `GET /api/fleet/peers/traffic` keeps working until
1.9 ([Deprecations](DEPRECATIONS.md#the-traffic-page)). The tour of the console side is in the user guide, [Chat](user-guide/04-reading-the-console/16-chat.md).

## What is kept and who sees it

| What | Where, and for how long | Who can read it |
|---|---|---|
| A message's text, with sender, receiver, times and delivery state | The server's database, until the Admin's "Keep conversations" days after the last message on its link (30 by default; this setting is for orchestrator messaging only, and Chat keeps its own messages for a different setting, 90 days by default, see [Chat](user-guide/04-reading-the-console/16-chat.md#channels)), and deleted when the server deletes either session (30 days after it ends, or when an Admin deletes it) | The owner and an Admin |
| That two orchestrators talk, the counts and the states | `GET /api/fleet/peers/traffic` | Everyone who can read the console |
| Rights, defaults and requests | The database. Closed requests go after the same period; rights and requests about a removed reporter go too | The owner, and an Admin |
| Admin log rows | `peer_sent`, `peer_delivered`, `peer_approved`, `peer_declined`, `peer_dropped`, `peer_links_paused`, `peer_links_resumed`, `peer_link_removed`, `peer_request_read`, `peer_right_*`, `peer_access_requested`, `peer_defaults_changed`, `peer_limits_changed`: who, to whom and whose, never the text | Admin |
| An Admin reading a person's group or Direct Message (Chat) | A row for each Admin and reading session, another one when something newer is read after the read stopped being live, and one for an Admin's pause, resume, disconnect, reconnect or remove all: who, which conversation and when, never text. The person sees a red banner while it lasts, a line in the conversation for good, and a callout in their reporter. The Admin log gets `chat_admin_read` and `chat_admin_browse` | The person and an Admin; the log, Admin |
| A message in General or in a public channel (Chat, #1035) | The database, for the Admin's Chat retention days (90 by default). A public channel itself (name, description, link, opener) stays until an Admin removes it. The Admin log gets `channel_opened`, `channel_edited`, `channel_removed` and `channel_sent`-style rows: who and which channel, never text | Everyone signed in, every reporter and every Admin, and an Admin's read raises no notice |
| A message in a group channel (Chat, #1494) | The database, for the Admin's Chat retention days. An archived channel keeps its messages, and after an unarchive none is removed until the channel has been unarchived for that many days. The lines about members, archiving and renaming are never removed | The group's current members and the agents they add, within the call-in rule; a named Admin who is not a member, only after a warning and with every member told |
| A person's edit or delete of their own message (Chat, #1269) | The same rows, changed in place: an edited message keeps its place with the new text and the time of the edit, and a deleted one stays as a line with no text, its mentions and its place kept. A message that waits for another person's approval is changed together with its copy there. The Admin log gets `group_message_edited`, `general_message_edited`, `channel_message_edited`, `chat_message_edited` and the `_deleted` kinds: who and where, never text | Whoever could read the message; only its author changes it, and an Admin cannot |
| A pin, and the notice of a pin removed (Chat, #1036) | The database. A pin (which message, who pinned it and when) stays until it is unpinned or its conversation is removed, and keeps its message from Chat's retention, from the "Keep conversations" days and from Remove all messages. A notice of a pin removed holds who removed it and where, never the text, and goes after 7 days. The Admin log gets `chat_pinned`, `chat_unpinned` and `chat_admin_unpinned`. A pin is also a memory, or a request for one ([SPEC 13.2](spec/13-the-brain/13-02-the-memory.md#132-a-memory-made-from-a-pin)) | Whoever can read the conversation; a notice, the people it tells |
| A Chat search (#1036) | Nothing is stored. The words searched for are never written to a log, an address or the browser. The index of words is held in the server's memory and built again from the database after a restart. An Admin's search of group channels they are not in is recorded as a read of each channel, with `chat_admin_read` ("searched") in the Admin log, never the words | The person who searched |
| Server log events | `peers.sent`, `peers.delivered` and so on, and `peers.refused` with its reason, never the text | Whoever reads the server's log |

The text never goes in the fleet state, the event stream or a log. Podium's notices to an orchestrator are held in
memory only and do not survive a restart; messages, rights and requests do. Turning the flag off drops every message
still waiting and keeps the rights. The full list is [SPEC 7.2](spec/07-server/07-02-database.md#what-orchestrator-messaging-keeps-and-where-347)
and [Retention](spec/07-server/07-02-database.md#retention).

What this exposes, and what counts as a security bug, is in
[SECURITY.md](../.github/SECURITY.md#orchestrator-messaging). The short version: anyone holding a person's reporter config file can
put text into that person's linked orchestrators, within the rights and limits they set, and the text is kept on the
server.

## Troubleshooting

Find what you see, then follow the fix. For problems connecting the reporter at all, see
[Something is wrong](user-guide/03-something-is-wrong.md) and [docs/gotchas/](gotchas/README.md).

| You see | Cause | Fix |
|---|---|---|
| The session has no `podium_*` tools, or a call is refused with "Orchestrator messaging is off for this session" | The tools appear only once Podium says the session takes part. OpenCode takes them away again when it stops, and Claude Code keeps them and refuses the call with the cause. Any of these stops it: the flag is off, the server's auth is off, `peers` is off on this machine, the session is a `claude -p` run, the reporter is too old, or the session has not reported yet | Check each in [Before you start](#before-you-start). Send the session a prompt so it reports. `/podium` shows the connection, and its `Messaging:` line gives the one cause (see [Why messaging is off](#why-messaging-is-off)) |
| `podium_send` says "You cannot see an orchestrator called X. Run podium_peers for the list." | No right to see that machine, a typo, or the orchestrator is not live: it ended, or has not had its first prompt. Another person's orchestrator gets the same answer, so a refusal never says who exists | Run `podium_peers`: its `Not listed:` line gives the reason for your other machines. For an orchestrator on the same machine there is no such line; that machine needs the right to itself (the Grid's diagonal). Give the right on My reporters, or send the other session a prompt |
| `podium_peers` leaves a machine out ("which has messaging off", "whose reporter is too old to message", "which you have no right to see", "with no orchestrator running") | What it says | Turn `peers` on there; update podium-reporter there; give a right on My reporters; start a session there |
| A machine never appears at all, not even under `Not listed:` | It reports as another person. Messaging is only between one person's own reporters | Give that machine your reporter config file. See the wrong-person row below |
| "Waiting for Ed to approve it" | The link has **Can send, with approval** | Deliver it on My reporters, or `/podium deliver <id>` in your session on the receiving machine. Or raise the right to **Can send** |
| "Waiting for Ed. You and X have had N round trips, the limit on this link" | The round-trip limit | Approve it the same way; the count starts again. The owner can raise their own limit up to the Admin's, and the Admin can raise theirs |
| "Waiting for X. It is at a permission prompt, and gets the message once that is answered" | A permission prompt is open there | Answer the prompt. The message is handed over at once |
| The answer says "The link is paused" | The owner paused the link in Chat, or an Admin used Pause all links | **Resume link** in Chat, or **Resume all links** on Admin > Reporters > that reporter |
| "There have been N messages between … in the last minute" | The messages-per-minute limit | Wait a minute and send again. Nothing was stored |
| "The message is N characters, over the limit" | The longest-message limit | Send a shorter message, or a file path instead of the file |
| "The agent X (id N) is no longer available" | That agent's session has ended | Run `podium_peers` and send to the one that is there now. A new session that took the name has a new id, and nothing sent to the old id reaches it |
| "can see … but has no right to send there" | The right is **Can see** | Give **Can send** on My reporters, or have the orchestrator ask with `podium_request_access` |
| **My reporters** is not in the top bar, or the page shows nothing | Not signed in, or signed in with the admin secret, which has no reporters. With messaging off the link still shows for a signed-in person, and the page says **Orchestrator messaging is off** and lists any **Revoked** rows; the messaging parts (the Admin-may-respond switch, the live counts) need the Admin's messaging flag, and the link and a Revoked row do not | Sign in with your own name and token. For the messaging parts, ask the Admin to turn on the flag |
| My reporters shows **Off on the machine** | `peers` is off on that machine, and only that machine can turn it on | In Claude Code there, run `/plugin configure podium-reporter@eengelking-marketplace` and set `peers` on; in the Claude desktop app there, open Settings > Plugins > Podium-Reporter > Settings and turn on `peers` |
| My reporters or Admin shows **Reporter can't message: update it** | The reporter predates the `peers` option | Update podium-reporter on that machine ([Updating the mod](user-guide/09-updating-the-mod.md)) |
| A session reports to another server, or as another person, than you expect | How the reporter chooses: a session keeps the identity it started with, which is its reporter config file: the newest in `~/.podium/`, the current context's, or the one `PODIUM_REPORTER_CONFIG` names. A `userName` that is not the file's name is refused. The options live under `podium-reporter@eengelking-marketplace` for the installed mod and `podium-reporter` for a `--plugin-dir` copy | Check the environment and the right options key, then start a new session. See [More than one login on one machine](user-guide/02-set-it-up.md#more-than-one-login-on-one-machine) and [GOTCHAS](gotchas/running-session-keeps-its-old-identity.md) |

## Testing it end to end

There are three scripts, from cheapest to most real:

| Script | What it does | Needs |
|---|---|---|
| `scripts/podium-peers-demo.mjs` | Plays reporters against a running server and checks delivery, approval, a refusal between people and the flag going off. Prints PASS or FAIL per check | A throwaway server with auth on |
| `scripts/podium-peers-seed.mjs` | Seeds one person's made-up machines, rights, requests and, with `--talk`, conversations, for looking at My reporters and Chat | A throwaway server with auth on |
| `scripts/podium-peers-e2e.sh` | Starts a throwaway server from this checkout, seeds it, and starts real Claude Code or OpenCode sessions (`--harness`, or a mix) in tmux, on a private socket, that report to it | node, curl, git, tmux, Claude Code or OpenCode, and model usage |

Each has `--help`. The demo and the seed change the Admin's settings and add people, so never point them at a server
you use.

### A run with real sessions

1. Start it. It builds the server and the UI from this checkout with `npm run build` each time, so what runs is the
   code in front of you; `--no-build` skips that and serves the `server/dist` and `frontend/dist` already there. It
   prints the URL, the person's name and where the token, reporter config and secret files are, never the token or the secret:

   ```sh
   scripts/podium-peers-e2e.sh up            # --sessions, --harness, --model, --opencode-model, --port, --dir, --no-build, --dry-run; see --help
   ```

   `--dir` must be a new or empty folder, or one an earlier `up` made, and not a symbolic link: `down` removes it
   whole, so `up` refuses a folder that already holds something else.

2. Attach with `tmux -L podium-e2e attach -t podium-e2e` (tmux runs on a private socket named like the session). Each session starts in a new folder, so Claude Code asks whether to trust
   it. Accept that once in every window.
3. Open the printed URL and sign in from the top bar with the printed name and the token from the token file.
4. All the Claude Code sessions run on this machine, so they share one reporter (an OpenCode window has its own scratch home, so it is another reporter, and needs its own rights). On My reporters, give that reporter the right
   to send to itself (its cell on the Grid's diagonal), or turn on **Trust my own reporters**. The seeded made-up
   machines are there too, with their own rights and open requests.
5. Type a prompt into a window. Send the text, pause, then send Enter on its own; a long prompt sent with its Enter
   in one `send-keys` is often left unsubmitted:

   ```sh
   tmux -L podium-e2e send-keys -t podium-e2e:planner -l 'Run podium_peers, then send tester a short hello with podium_send.'
   sleep 1
   tmux -L podium-e2e send-keys -t podium-e2e:planner C-m
   ```

6. Watch the tester window take the message as a new turn, and the conversation appear in Chat.
7. Stop everything. `down` ends the sessions, stops the server it started and removes the work folder (`--keep`
   leaves the database and logs). It removes only a folder `up` made, and never `/`, the home folder, this checkout or
   a folder that holds it:

   ```sh
   scripts/podium-peers-e2e.sh down
   ```

Notes:

- The sessions load podium-reporter from this checkout with `--plugin-dir`. The script turns the installed copy off
  for those sessions only, through the `--settings` file it writes
  (`"enabledPlugins": { "podium-reporter@eengelking-marketplace": false }`), and leaves `~/.claude/settings.json`
  alone. If you start a session by hand with `--plugin-dir`, do the same: otherwise the installed copy loads too, reads
  the same `PODIUM_USER`, and reports to the server in its own reporter config.
- The secret is read from its file and passed in the environment, never on a command line that `ps` shows. Each
  session is given the path of the person's reporter config (`PODIUM_REPORTER_CONFIG`), which this server's own CA
  issued, and never a token: a reporter takes a certificate only.
- The sessions cost model usage. `--model haiku` is the default.
