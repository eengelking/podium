---
title: "Settings"
description: "Turn features on or off for everyone on this server and change its settings."
group: "Getting started"
order: 6
---

# Settings

These settings apply to every browser and stay after a restart.

**Feature flags**, at the top, turn a feature on or off for everyone on this server.

- **Respond from Podium** (`respond`) is off by default. It lets people answer and message the sessions they own (see
  [Answering a session from Podium](../04-reading-the-console/12-answering-a-session-from-podium.md)). Each answer is written to the Admin log with who
  sent it, followed by a row saying what became of it:
  - the session took it, or refused it;
  - it never got there, because its sender discarded it, its ask closed first, the session ended or was deleted first, or
    responding was turned off first;
  - a message the session had queued when it ended says only that the session ended while it was still queued, because
    Podium cannot tell whether Claude Code read it.
- **Agent activity feed** (`activity-feed`) is on by default. Turned off, every agent and orchestrator panel says the
  Admin turned the feed off, the server asks no mod for activity and forgets what it held, whatever each machine's
  `activityFeed` option says. Turned back on, open panels start the feed again, empty, without a reload. Turned off, nothing
  new is stored either, even if the Admin keeps stored history.
- **Bash output in the activity feed** (`activity-output`) is off by default. On, a person can open a Bash row in the
  Activity feed to see what the command printed and how it exited. It needs the Agent activity feed on, and the
  `activityOutput` option on the machine as well. The output is held in memory while the panel is open and is never
  stored. Off, no output is captured or sent.
- **Background shell output in the activity modal** (`background-output`) is off by default. On, a person can open a background shell or monitor in the
  Activity modal's Background tab to see its whole command and what it printed. It needs the Agent activity feed on, and the `backgroundOutput` option on the
  machine as well. The output is held in memory while the tab is open and is never stored. An Admin who reads another person's items is recorded and
  that person is told. Off, the tab still lists each item's state and times, and no command or output is captured or sent.
- **File diff** (`file-diff`) is off by default. On, only the owner of a session, signed in, can click a file in
  the Files list to read its diff in a window, and step to the next or previous file with the buttons at the window's lower left. The diff is source code: the mod reads it from the machine only if that machine's `fileDiff` option is on. With the
  `fileDiffPreload` option also on (the default), it reads the diff of every changed file while the owner has the session's page
  open, so a file opens with no wait and updates when it is edited again; set `fileDiffPreload` to false to read a diff
  only when someone opens the file. The diffs sit in the owner's browser page and are thrown away when the page is left. The server passes it to the one browser
  that asked and keeps no copy. The mod hides what looks like a secret (tokens, passwords, keys, credentials in URLs) as `[redacted]` before
  the diff leaves the machine, and never sends `.env` files, keys or credentials files at all. Hiding is best
  effort, not a guarantee. Off, the Files rows show their counts and no link.
- **Brain** (`brain`) is off by default. Changing it asks first ("Turn the brain on?" or "Turn the brain off?"), here and in Admin > Memories > Memory settings, and Cancel changes nothing. It needs authentication on. The brain is memories that follow the work; this switch is the Admin's say that people may use
  it. A session has the brain only when this switch, its machine's `brain` option (`off`, `sync` or `memory`) and its person's mode for that machine on
  [My reporters](../04-reading-the-console/14-my-reporters.md) all allow it, and it does the lowest of the last two (`off`, then `sync`, then `memory`). A session with
  no person behind it, such as one that reports with the admin secret, never has the brain. Turned off, every brain call is refused at once and nothing is deleted:
  people's choices and every memory are kept. Turned on, nothing changes for a machine until its option and its person say so.
- **Release check** (`update-check`) is on by default. About once a day the server asks GitHub for the latest Podium
  release, and when it is newer than the one running, the wall shows a notice with both versions and a link to the
  release notes. To update, pull the new release and run `podiumctl build`. Turned off, the server makes no request to
  GitHub at all, which is the setting for an install that must not make outbound calls. A check that fails (offline,
  rate limited) shows nothing and tries again the next day.
- **Orchestrator messaging** (`peer-messaging`) is off by default. It lets a person's orchestrators message each
  other, only between that person's own machines, once each machine's podium-reporter has its `peers` option on and the
  owner has given the pair a right on [My reporters](../04-reading-the-console/14-my-reporters.md). It needs authentication on. Turned on, it adds an
  **Orchestrator messaging** section here, a Messaging section on each reporter, [My reporters](../04-reading-the-console/14-my-reporters.md) and
  [Chat](../04-reading-the-console/16-chat.md). Chat has its own settings, below. ([Traffic](../04-reading-the-console/15-traffic.md) is deprecated.)
- **My usage page** (`my-usage`) is off by default. It needs authentication on. Turned on, each signed-in person gets a **My usage** button in the top bar
  that opens [My usage](../04-reading-the-console/18-my-usage.md): their own spend, sessions, failures and tool calls, and nobody else's. An Administrator who opens it sees their own figures too, not the fleet's.
  Turned off, the button and the page are gone. It reads only; it changes nothing.
- **Address @group and @everyone in Chat** (`chat-everyone`) is off by default and needs Orchestrator messaging on. Turned on, a
  message in [Chat](../04-reading-the-console/16-chat.md) can address `@group` (every agent in the sender's group) or `@everyone`.
  Turned off, a message that uses either is refused and nothing is sent. Addressing one agent as `name@location` is always allowed.
  Chat's days are set in the **Chat** section below, while Orchestrator messaging is on. Its other limits (how long a Direct Message with no agents left is kept when its harness gave no resume window, the longest
  message and the posts a minute) are settings in the Admin API (`chat`, [SPEC 7.1](../../spec/07-server/07-01-endpoints.md)); this page has no
  boxes for them yet.

- **Session recording** (`session-recording`) is off by default. It lets the owner of a session, or an Admin, record the
  session whole and replay it (see [Session recording](../04-reading-the-console/13-session-recording.md)). It needs authentication on, and the switch is
  unavailable without a token. Turned on, it adds a **Session recording** section and a **Recordings** table here. Turned
  off, every recording stops and what is stored stays until it expires.

**Session recording**, shown while that flag is on, sets how long recordings are kept and how big they may get. The
**Recordings** table below it lists every recording with its owner, who started it, state, size and when it goes, with
**Stop**, **Open replay** and **Delete**. Stop and Delete ask first. [REPLAY.md](../../REPLAY.md#limits) has the ranges and what
happens at each limit.

| Setting | Default | What it does |
|---|---|---|
| Keep a recording for | 6 hours | Counted per part from when it was recorded, at most 7 days. A shorter time removes recordings already older |
| Disk budget | 4 GB | All recordings together. Reaching it stops every recording |
| Limit for one session | 512 MB | A recording stops when its session reaches it |

**Orchestrator messaging**, shown while that flag is on, sets the limits on every link. An owner can make them stricter
on their own links in My reporters, never looser. [MESSAGING.md](../../MESSAGING.md#limits) says what happens at each one.

| Setting | Default | Range | What it does |
|---|---|---|---|
| Round trips before a person approves | 10 | 1 to 100 | After this many exchanges in one conversation, the next message waits for the owner to approve it |
| Messages per minute on a link | 6 | 1 to 60 | More than this is refused, and the sender is told to wait |
| Longest message, in characters | 20,000 | 1 to 20,000 | A longer message is refused, never cut |
| Keep conversations, in days | 30 | 1 to 365 | How long a conversation is kept after its last message |

A value is saved when you leave its box or press Enter. One out of range is refused in its row: the error says nothing
was saved and which value still applies.

**Chat**, shown while Orchestrator messaging is on, sets how long Chat keeps what is written in it.

| Setting | Default | Range | What it does |
|---|---|---|---|
| Keep chat messages, in days | 90 | 1 to 365 | A message in General, a public channel, My group or a group channel is deleted this long after it was sent |

A group channel's lines about its members are never removed, and neither is an archived channel by this setting. Chat shows the
number at the foot of its list, to everyone, and it changes there as soon as you save it. A server that never had the setting
set kept messages for 30 days before 1.8 and keeps them for 90 days now; a number you set yourself is unchanged.

**Wall notices.** The notes about the wall that Podium shows in the lower-right corner of every page each have a switch here. The two with a button of their own,
**Background sessions** (**Turn off**) and **Update available** (**Skip** the release), act for everyone through that
button: **Turn off** switches the note off, Podium says so and links to this page, and **Skip** hides the release it
names until a newer one is published (its switch is **Release check** under Feature flags). The X on those two notes
dismisses them for you only, in this browser: **Update available** comes back for a newer release and **Background
sessions** when the number of hidden sessions changes. The **Concluded direct messages** note (#1283) works on its own: it appears once for each conversation that was deleted because an agent in it ended, for the people in it only, its X
dismisses just that note, and its switch here turns the whole kind off.

**Background sessions.** **Show background sessions on the wall** keeps sessions nobody is attached to in view. It is off
by default.

**Card titles.** **Title cards with the machine** titles each card on the wall with the machine and the session, such as
`Silverbolt | Foobar`, so cards from several machines are told apart at a glance. It is off by default, and it changes
every browser at once. A session whose machine is not known keeps its own name.

**Forget old reporters** is off by default. It removes a reporter from Admin > Reporters once the server has not heard
from it for the number of **Days** you set (30 to start with).

- It is checked when the server starts and then every hour.
- Each run that removes any is written to the Admin log.
- Sessions are not touched, and a reporter comes back if it reports again.

<!-- nav:start -->
---

Previous: [Reporters](05-reporters.md) · Up: [Admin](README.md) · Next: [Model prices](07-model-prices.md)
<!-- nav:end -->
