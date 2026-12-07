---
title: "7.5 Lifecycle timers"
description: "The sweeper's timers and their defaults: when a session goes stale, lingers and is dropped."
group: "Reference"
section: "7.5"
order: 5
---

# 7.5 Lifecycle timers

Module: `sweeper.ts`. It runs every second, and all values are env-configurable.

| Condition | Result | Default |
|---|---|---|
| `status ≠ done` and no report for `STALE_AFTER_MS` | Shown as `stale` (derived, not stored) | 15,000 |
| `stale` for `DROP_AFTER_MS` more | `dropped_at` set, removed from the live set, event `end` "heartbeat lost" | 60,000 |
| `status = done` for `LINGER_MS` | Removed from the live set, event `end` "session ended" | 8,000 |
| `attached = false` for `DETACHED_HIDE_AFTER_MS` | The wall sets the card aside behind a "N background sessions hidden" note (client-side; the session stays live, in History and in the totals). A client attaching again clears it at once | 60,000 |

An OpenCode session adds one more way to end: when its last terminal UI part closes, the reporter sends `done` with `endReason: detached` for each session that is quiet (not running, asking or compacting) at once, and the card then leaves after `LINGER_MS`, so about 10 seconds after the terminal closes with the defaults above (DECISIONS 65). The server's timers do not change, and no other harness is affected.

A stale session that reports again immediately returns to its stored status. A dropped session that reports again is revived (clear `dropped_at`, `ended_at`). On server start the sweeper treats every stored non-done session as stale until it reports. SSE broadcasts `removed` when a session leaves the live set.

`SessionView.dropAt` is when a stale session leaves the live set by itself: `max(last_seen + staleAfter, server start if not heard since) + DROP_AFTER_MS` (`staleAfter` is `STALE_AFTER_MS`, or `HOOK_STALE_AFTER_MS` for a hook-only session). The sweep and the view use the same calculation, so a heartbeat-lost card shows a countdown that matches what happens, including after a restart.

**The Claude desktop app (#737).** The reporter runs inside each session's own process, so it reports only for a session the app has started. After the app is quit and opened again it restores the session on screen and leaves the others dormant; a dormant session reports nothing until the person opens it. The timers above apply unchanged: quitting the app makes every session it had open stale, then dropped as "heartbeat lost". When the app starts the session on screen again, it reports under its old id and is revived as above. A dormant session has nothing to revive, so it stays off the wall until the person opens it. Once opened, it may report under a new id, and then it is a new card, not a revival; the old id stays in History. Podium does not keep a card for a session that is not reporting, because it cannot tell a dormant desktop session from one that has ended.

**Remove.** A heartbeat-lost card and its rail row have a Remove control, and the orchestrator page has "Remove now" on its status band. It calls `POST /api/fleet/sessions/:id/drop`, which runs the same exit as the automatic drop (`dropped_at` set, event `end` "heartbeat lost", `removed` with reason `dropped`), so every open tab updates. The session stays in History, so Remove asks for no confirmation. The server refuses a session that is not `stale`. Removing hides the card and nothing more: a removed session that reports again comes back on the wall, exactly as a dropped one does. Remove needs no token, like the other requests the dashboard makes, and sends nothing to the session.

**Quiet sessions are not part of the wall.** A session that has done nothing yet has a status other than
`running` and no tokens, cost, context, blowouts, agents or plan.

- It stays out of `/state`, the SSE `session` and `activity` messages, the KPIs, `/history`, `clearedToday`,
  the activity feed, and the `liveSessions` number in the report ack and `/health`.
- It appears as soon as any of those change.
- Sessions reported only through settings hooks are exempt, because hooks carry no usage and would never leave
  that state.
- Claude Code's background daemon runs such sessions (a parked twin of an interactive window, and a pool of
  pre-warmed spares), and each one loads the reporter.

**Chat (#1034).** Chat has its own timers, run by the hourly retention and by what happens to a session. They are set in
Admin > Settings > Chat ([7.2](07-02-database.md#what-chat-keeps-and-where-1034)).

| Condition | Result | Default |
|---|---|---|
| An agent session finishes (an ended session, and the old one after `/clear`) or is deleted (#1283) | Every Direct Message it is in is **concluded**: the conversation and its text are deleted, it leaves everyone's list, the people in it are told in the console, and a live agent that remains is told once. After a `/clear` the agent is still running under a new session, so the people and the agent that remains are told it was cleared and not that it ended, and a new Direct Message with it is allowed (#1340). A conversation with two or more people left stays, with the agent marked ended. A conversation between people alone is never concluded | at once |
| Every agent session in a Direct Message has lost its heartbeat (dropped), or was removed from the wall | The conversation is **hidden**: it leaves the list, and its messages are kept (`hidden_at` set). A report may undo this, so it is not an end | at once |
| A hidden conversation for the longest resume window of its agents (#1113) | Its messages are purged by the hourly run, and the conversation is gone. The window is what each reporter sent as `resumeWindowDays`: Claude Code's `cleanupPeriodDays`, else 30 days, and 30 days for OpenCode | the reporter's window (1 to 3650 days) |
| A hidden conversation for `graceHours`, when neither agent has a window (a session stored before the window was reported) | The same purge | 24 hours (1 to 720) |
| One of the same peers reports again within that time | The conversation is shown again, with its history | n/a |
| A channel message older than `retainDays` | Deleted by the hourly run, in General, every public channel, every person's My group and every group channel that is not archived (#1494) | 90 days (1 to 365) |
| A group channel that is archived, or was unarchived less than `retainDays` ago (#1494) | The hourly run deletes none of its messages. Its membership, archive, unarchive and rename lines are never deleted | n/a |
| The server starts, and every hour | Every owner's conversations are checked against the live set, so what changed while the server was down is hidden or shown | hourly |

- This replaces "kept until 30 days after the last message" for a conversation whose agents have all left. Before this, such a
  conversation stayed on the list until the Admin's messaging retention ended it, and it was deleted with its sessions. Now
  it leaves the list when the last agent leaves and is deleted when the harness's resume window ends. A window cannot keep chat past `RETAIN_SESSIONS_MS`, because deleting a session deletes its messages. Messaging's own retention
  ([7.7](07-07-hardening.md#orchestrator-messaging-347)) still removes a conversation that has been quiet for that many days.
- While only some agents of a conversation have lost their heartbeat, the conversation stays, the row names which have ended, and a message to
  an ended agent is refused with "has ended, so Podium did not queue the message".
- **Concluding a Direct Message (#1283)** is final: a finished agent is a different agent from a new session that takes its name, and the new one is never a party to the old
  conversation. A person's message still waiting for the owner's approval is discarded with the conversation, its request is closed, and the person is told how many messages
  were not delivered. A new message to the ended agent is refused as `409` "has ended". Concluding twice finds nothing the second time and does nothing. The agent that remains
  gets a notice in Podium's own words (it starts `A direct message you were in has ended.`, and both reporters turn it into a turn), once per conversation. The people in it are told
  in the console: a notice in the lower-right corner (a dismissible card, `concluded-direct-messages` in Admin > Settings > Wall notices, on by default; closing one dismisses only that one) and, in an
  open thread, a banner. That list is kept in memory for 24 hours, at most 20 for a person, and holds names and times, never text. An Admin's record of reading the conversation is
  not removed with it (`forget` keeps a record a person has not seen), and the Admin log gets one `chat_concluded` row with counts and never text.
- A conversation is hidden for the person who owns it; hiding it changes nothing about the link or the rights.
- The hourly run writes one `chat_purged` entry to the Admin log when it removes something, with counts and never text.
- The hourly run also ends every request to delete an archived channel that is past its 7 days as `expired` (#1496), tells every Admin, and writes one `channel_delete_expired` entry to the Admin log, by `Podium`, with no text. A list of archived channels, an answer and an unarchive end a lapsed request the same way when they meet it, so the hourly run is not the only way it lapses. It has no timer of its own.
- A held message (a channel that is paused) waits until the channel resumes. If the agent it was for ends first, it is marked
  Dropped with the reason.

<!-- nav:start -->
---

Previous: [7.4 View types](07-04-view-types.md) · Up: [7. The server](README.md) · Next: [7.6 SSE stream](07-06-sse-stream.md)
<!-- nav:end -->
