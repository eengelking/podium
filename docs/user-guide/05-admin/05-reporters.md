---
title: "Reporters"
description: "Check which machines have reported to the server and filter them by state."
group: "Getting started"
order: 5
---

# Reporters

Every machine that has reported to this server, one row each. Rows are kept after the machine's sessions are deleted, so
you can check that a reporter is connected and see which ones ever were. The list updates by itself every 10 seconds.

The strip on top counts reporters by state and filters the list:

| State | Meaning |
|---|---|
| **Reporting** | Heard from in the last 2 minutes |
| **Idle** | Heard from up to an hour ago |
| **Silent** | Heard from longer ago. It means only that nothing has arrived: Podium cannot tell a reporter that is turned off from one that cannot reach it (hover or focus the state for this) |
| **Not since restart** | Last heard before the server started. After a restart, most rows read this until they report again. Hover or focus it to read why |

Each row shows the machine, the person, the token key id it was last heard with (older reporters only), the reporter version (with a warning when it is older or newer
than this Podium supports), the last report and the number of sessions.

Select a row for its details: version and compatibility, machine id, source address, the token's key id (never the
token), then two panels. **Recent sessions** is paged like the other Admin lists, so you can reach every session the
server still holds for it. **Reports the server turned away** lists refused reports.

A reporter with no user name (the `userName` option) sends no machine id. Its row shows its newest project, or its
address, with "no name set" beside it, and it is matched by its sessions, so a container that comes back on a new address
stays one row. Hover or focus a state, or "no name set", for what it means for that row.

**Rows from before 1.8.** The admin secret can no longer report, so there is no warning, band or filter for it. A row
an older Podium recorded with the admin secret stays on the list and reads like any other: its Token column says
`admin secret` and its person is `Admin`. It stops being heard from, because a reporter now connects with a certificate.
Remove it from the list when you no longer want to see it.

**Removing and ignoring.**

- **Remove from list** (in a reporter's details, with a tooltip that says the same) takes a reporter off the list. It
  comes back if it reports again, and its sessions are not touched.
- To clear out many at once, tick the boxes (the box in the header ticks the page, and **Select all N that match**
  reaches past it), then **Remove N…**. With a state chosen, **Remove all `<state>`** beside the search does the same.
- To keep a reporter off the list for good, choose **Ignore…** in its details. It sits beside **Remove from list**, and
  the … in its name means it asks what to ignore before doing anything. Its reports are then turned away, so its sessions stop
  appearing on the fleet.
- The **Ignore rules** section after the table shows every rule (a key, an address or a version, with `*` for "anything",
  as in `10.88.*` or `*-sim`). **Remove rule** undoes one.

**Messaging.** While **Orchestrator messaging** is on, a reporter's details add its **System** and **Messaging** (On,
Paused, Off on the machine, Reporter can't message: update it, or Cannot take part), and a **Messaging** section below
shows the owner's reporters with the same **Grid | Board** as [My reporters](../04-reading-the-console/14-my-reporters.md). How rights, proposals and
pauses fit together is in [MESSAGING.md](../../MESSAGING.md#rights-and-approval).

- An Admin never decides for the owner. A change you make there is sent to the owner as a proposal, shows as
  Proposed, waiting for them, and applies only once they accept it, on My reporters or in a session on the machine. You
  can only propose more than a pair has; lowering a right or taking it away is the owner's choice.
- **Pause all links** in the details' header pauses every link of that reporter at once, with no answer needed, and
  **Resume all links** undoes it. Pause all links is your pause, with your name on it: the person's page says an Admin paused the link and
  names you, only an Admin can resume it, and every live session of the person shows a notice naming you, once for the whole change.
  Removing a link does the same, and the Admin log records each.
- While the owner has **Trust my own reporters** on, the choices are locked and a band says so.
- A reporter on the admin secret, with no owner, with messaging off on its machine, or too old to message says why
  and offers no choices.

**Requests waiting for a person.** While **Orchestrator messaging** is on, a reporter's details also list the open requests between its person's own reporters:
held messages, access requests and Admin proposals (any Admin's), newest first, without their words.

- To read one held message or one agent's reason, choose **Read message…** or **Read reason…**. Podium shows what the person will be told and asks first.
  **Read and tell** the person shows you the words and tells them, every time.
- While you read, a red notice stays above the list. **Stop reading** takes the words off the page. So does leaving the page, closing the tab, Admin locking,
  messaging being switched off, or reading another request. Admin locks after 10 minutes in which you do nothing, so
  words left on screen do not stay there.
- The person sees a notice on [My reporters](../04-reading-the-console/14-my-reporters.md) and a callout in their sessions, and a line stays for them. The
  [Admin log](13-admin-log.md) records who, whose and when, never the words.
- You cannot answer a request for them.
- On your own reporter the button reads **Show message** or **Show reason**, and no one is told, because the words are yours.

A source address and a machine name are personal data, so only Admin shows them.

If one machine shows several rows, or a changed login does not reach a running session, see
[Reporters and machines](../../gotchas/README.md#reporters-and-machines).

<!-- nav:start -->
---

Previous: [Groups](04-groups.md) · Up: [Admin](README.md) · Next: [Settings](06-settings.md)
<!-- nav:end -->
