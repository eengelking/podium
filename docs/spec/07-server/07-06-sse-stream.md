---
title: "7.6 SSE stream"
description: "The live event stream: headers, events and when each is sent."
group: "Reference"
section: "7.6"
order: 6
---

# 7.6 SSE stream

`GET /api/fleet/stream` sends `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`, and flushes headers at once. Messages (`event:` name, `data:` one JSON line):

| Event | Data | When |
|---|---|---|
| `snapshot` | the full `/state` body | on connect, and when the Admin changes a model price or a feature flag |
| `session` | one `SessionView` | on change (throttled per session) |
| `activity` | one `ActivityView` | new event |
| `removed` | `{ sessionId, reason: 'done'\|'dropped'\|'deleted' }` | leaves the live set |
| `wall` | `{ notices, showBackgroundSessions, cardTitleMachine }` | when an Admin setting or a closed notice changes the wall's notices (8.1) |
| `chat` | `{ rev, scope: 'public'\|'group'\|'dm' }` | a Chat thread changed (`public` is General or a public channel, #1035; a channel opened, described or removed, and a message edited or deleted by its author (#1269), are changes too, and so are a message pinned or unpinned and a person's acknowledgement of a pin notice, #1036), or an Admin began reading one, or came back to a read after a lapse of more than 30 s (#1458). The console reads the strip, the Pinned list, the pin notices and open search results again on it. It carries no text, no person's name, no count and no id, because every open console receives it: `rev` is a change counter and `scope` says which kind of thread. One action (a request, or a task such as a session ending or the sweep) sends one `chat` for each scope it changed, when it is done and has stored everything, so `rev` rises by one for each event and an event is never sent for each person or step an action touched (#1296). A console asks the Chat routes, which check who is asking, for its own person's counts and for anything else (#1034) |
| `reads` | `{ rev }` | an Admin began reading a session's content, or resumed after a lapse of more than 30 s (not at each ping); also each read of a request's words (#1389), and the owner marking such reads seen; it carries a change counter and nothing else, so the owner's console asks for the readers |
| `replay` | `{ rev }` | an Admin opened, paged or left a replay of someone's recorded session (#1075). It carries a change counter and nothing else, because every open console receives it: the owner's console reads who is replaying from `GET /api/fleet/respond/recording-reads`. |
| `credentials` | `{ rev }` | a credential was replaced or first used (#1434): an Admin rotated a person's token, issued a new one or reissued their config, or the new credential was first used. It carries a change counter and nothing else, because every open console receives it: no person, Admin or credential. My reporters then reads its notices and history again |
| `group-notices` | `{ rev }` | a notice of a change to a group's channel was written or acknowledged (#1488): a membership change, a revoke or restore, an archive, an unarchive, or a notice of a permanent delete of an archived channel (#1496: its request, an approval, a refusal, a lapse, the delete). It carries a change counter and nothing else, because every open console receives it: no person, group, Admin or change. A console then reads `GET /api/fleet/respond/group-notices` for its own person |
| `access-notices` | `{ rev }` | a notice of a change to who can read a project was written, or a join, read and leave alert was raised (#1433): a person put in or taken out of a group or created in one, a project assigned to or taken off a group, a maintainer appointed or ended, a person revoked, restored or deleted, an Admin's read of a group channel was closed. It carries a change counter and nothing else, because every open console receives it: no person, project, Admin or change. A console then reads `GET /api/fleet/respond/access-notices` and `GET /api/fleet/respond/group-channel-reads` for its own person. A live Admin read of a group channel also moves the `chat` event of scope `group` |
| `brain-access` | `{ rev }` | a person's brain switches changed (#1395): a reporter stated its `brain` option for the first time or a different one (not at each report that states the same), a person saved the mode of a reporter, a maintainer gave or took back an agent's permission, or an Admin changed who is a member or a maintainer of a project (a group assigned or taken off, a person added to or removed from a group, a maintainer appointed or ended, a project or a group deleted), what a reporter says of its brain changed or was dropped (#1693; a new time on its offline copy alone is no change), or the search index started or finished a build. It carries a change counter and nothing else, because every open console receives it: no person, machine, option or mode. My reporters reads `GET /api/fleet/respond/brain/access` when it or `brain` moves and once when the page opens. It asks on no timer, except every 10 seconds while a machine's Memories window is open, since nothing says when a reporter goes quiet (#1693). |
| `brain` | `{ rev, scope: 'personal'\|'project' }` | a memory changed, was voted on, flagged, checked, pinned, trashed or restored (#1402). It carries a change counter and whether a project's memory was among those, and nothing else, because every open console receives it: no id, name, person or count. My memories asks its gated routes again when it moves, at most once a second, and on no timer. |
| `tick` | `{ serverTime, kpis }` | every 2 s (also serves as keepalive; the client treats 6 s of silence as disconnected) |

The registry removes a client on `close`/`error`, and a write that throws never crashes the process. Supports 100 simultaneous clients; past that the stream answers `event: error` with `{"error":"too many clients"}` and ends. Send `retry: 2000`. A client whose unsent queue passes 8 MB (the socket's `writableLength`; the largest snapshot is 1.4 MB at 52 sessions) is ended and removed, and the server logs `stream.slow_client_ended` once with the reason. The browser reconnects after 2 s and receives a fresh snapshot (#748). The stream is never compressed, whatever `Accept-Encoding` the client sends: a compressor per client cost about 0.8 points of CPU and 3 MB each, so at 100 clients the server went from 25% to 104% CPU and from 210 MB to 525 MB, past the 10% budget (#745). `GET /api/fleet/state` is compressed instead (7.1).

<!-- nav:start -->
---

Previous: [7.5 Lifecycle timers](07-05-lifecycle-timers.md) · Up: [7. The server](README.md) · Next: [7.7 Hardening](07-07-hardening.md)
<!-- nav:end -->
