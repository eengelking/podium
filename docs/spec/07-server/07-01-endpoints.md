---
title: "7.1 Endpoints"
description: "Every server route, grouped as fleet, responding and Admin routes, with its purpose."
group: "Reference"
section: "7.1"
order: 1
---

# 7.1 Endpoints

All JSON unless noted. The routes are grouped below: fleet routes (read by the console and written by the
mod), the mod's responding routes, the browser's responding routes, and the Admin API.
The brain's routes, for reporters, the browser and the Admin API, are listed in [13.11](../13-the-brain/13-11-interfaces.md) and are not repeated here.

## Fleet routes

| Method and path | Purpose |
|---|---|
| `POST /api/fleet/report` | Ingest ([6.1](../06-reporter-protocol/06-01-endpoint.md)). |
| `GET /api/fleet/state` | Everything live plus the latest 150 events. First paint and resync. Details below. |
| `GET /api/fleet/stream` | SSE ([7.6](07-06-sse-stream.md)). |
| `GET /api/fleet/sessions/:id` | One `SessionView`, live or historical. 404 if unknown. |
| `GET /api/fleet/sessions/:id/agents/:agentId/text` | The agent's whole task prompt and final answer ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)). Details below. |
| `GET /api/fleet/sessions/:id/agents/:agentId/activity?every=` | A loop's activity feed ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)). Details below. |
| `GET /api/fleet/events?sessionId=&before=&limit=` | Page through stored events newest first (`limit` ≤ 200, default 50, `before` = event time). |
| `GET /api/fleet/history?day=YYYY-MM-DD&page=N&pageSize=N` | Ended or dropped sessions that day. Phase 4. Details below. |
| `POST /api/fleet/notices/:id/close` | Turn a wall notice off for everyone ([8.1](../08-ui/08-01-what-the-ui-must-do.md)). No token, like Remove. 400 for an id that is not a known notice. |
| `POST /api/fleet/update-notice/close` | Body `{ version }`: the X on the update notice hides the release it names for everyone ([6.8](../06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml)). No token. 400 unless `version` is `MAJOR.MINOR.PATCH` and is not newer than the release on offer (or none is on offer), so a made-up version cannot hide every later release. |
| `PUT /api/fleet/wall/background-sessions` | Body `{ show: boolean }`: the Show them / Hide them link on the background-sessions note changes this setting. No token. 400 unless `show` is a boolean. |
| `POST /api/fleet/sessions/:id/drop` | Remove a heartbeat-lost session from the live view now: the same exit as the automatic drop ([7.5](07-05-lifecycle-timers.md)). No token. 404 if the session is not live, 409 if it is not `stale`. |
| `DELETE /api/fleet/sessions/:id` | Remove a session and its rows (for stuck test data). Requires the token if one is configured; a person's token works only on that person's own sessions (`403` otherwise). |
| `GET /api/health` | `{ status: "ok" }`. Any other path under `/api` that no route answers gets the JSON `404 { error: "Not found" }`, except under `/api/fleet`, where it is `404 { ok: false, error: "not found", path: "$" }`. |
| `GET /api/fleet/health` | `{ ok, dbPath, dbKind, liveSessions, uptimeSec, reporterVersionsSeen, serverVersion, serverBuild, serverNightly, reporterSupport, sseClients, maxClockSkewMs }`. |
| `POST /api/fleet/hook` | Phase 5: classic settings-hook payloads. A reporter route: from 1.8 it is answered on the reporter port to a valid client certificate and the person is the one in the certificate, never one named in the payload. It takes no token and the HTTP port refuses it ([DECISIONS 85](../../decisions/85-settings-hook-ingest-uses-the-reporter-port-with-a-certificate-and-a-command-that-renews-it.md)). |
| `GET /api/fleet/peers/traffic?range=` | Which orchestrators message which, for Traffic (#347): `{ enabled, conversations, retainDays, serverTime }`. Counts and states, never the text. No token, like the other reads. A conversation with a person at either end is that person's Chat and is left out. Details under the messaging routes below. |

**`GET /api/fleet/state`**
- Body: `{ serverTime, config, sessions: SessionView[], kpis, clearedToday, events: ActivityView[], server: { version, build, nightly, reporterSupport }, wall, features }`.
- Gzipped (`Content-Encoding: gzip`, `Vary: Accept-Encoding`) when the request sends `Accept-Encoding: gzip`, the body is at least 1 KB and `PODIUM_COMPRESSION` is not `off`; plain JSON otherwise, so a client that sends no `Accept-Encoding` (the health check, `podiumctl`, the scripts) is unaffected (#745).
- `wall` is the wall's notice and background-sessions settings ([8.1](../08-ui/08-01-what-the-ui-must-do.md)).
- `features` maps each Admin feature flag's id to whether it is on ([8.1](../08-ui/08-01-what-the-ui-must-do.md)). It also carries one
  derived entry, `activity-history` (#432), true when the Admin keeps the Activity history, a token is set and the
  `activity-feed` flag is on. It is not an Admin flag and is not in the flag list. The console reads it to offer the
  sign-in that stored history needs, and a policy change reaches open consoles as a fresh snapshot.

**`GET /api/fleet/sessions/:id/agents/:agentId/text`**
- Body: `{ prompt: string | null, answer: string | null }`.
- 404 if the server holds neither. Needs a sign-in as the session's owner or an Admin (#1082): 401 with no sign-in, 403 for anyone else, so the text is never sent to them, and with no token configured nobody can sign in (403 `authentication is off`), so the route is refused there too. An Admin who reads another person's agent is recorded before the text is sent (a failure stops the read), the owner is told in the console and in `podium-reporter`, and the Admin log keeps `text_admin_read` (who, whose and when, never the text). The owner's own read, and a session nobody owns, tell no one.

**`GET /api/fleet/sessions/:id/agents/:agentId/activity?every=`**
- Body: `{ entries: (ActivityEntry & { seq })[], background: BackgroundItem[], since, live, enabled, serverTime }`. `background`
  is the loop's background shells and monitors (#897), oldest first, their command and output only while the Admin's
  `background-output` flag is on. `@orchestrator` is the main
  loop. `seq` numbers entries in the order the server took them. An entry may carry the Bash fields of
  [6.2](../06-reporter-protocol/06-02-the-report.md) (`id`, `command`, `output`, `done`, `exitCode`, `failed` and the cut flags, #431); `output`
  only while the Admin's `activity-output` flag is on. `done`, `exitCode` and `failed` are not output and are served
  with the feed whatever that flag says (#598).
- Needs a sign-in as the session's owner or an Admin (#1082), checked before any lease is taken: 401 with no sign-in, 403 for anyone else. An Admin who reads another person's loop is recorded like `/text` (Admin log `live_admin_read`, one line per reading session), and the owner is told in the console and in `podium-reporter`.
- Each call takes or renews a lease on that loop for `every` seconds (5, 10, 20, 30 or 60; anything else is 5)
  plus 15 seconds. While a lease is live, the reply to each report lists the loop in `watch`.
- For a session that is not live it answers `live: false`, `since: null` and no entries, and takes no lease.
- `enabled` is false while the Admin has the activity feed turned off ([8.1](../08-ui/08-01-what-the-ui-must-do.md)). The
  reply then has no entries and `since: null`, `live` as usual, and no lease is taken.
- 404 for an unknown session or agent.
- The entries are in memory only, never in the state or the stream. It needs no `X-Podium-Token`, but it needs the sign-in above.
- Under a keep policy (#432) the reply may also carry `history`: counts about this loop's stored history,
  with no text (`policy`, `total`, `since`, `keptUntil`, `canRead`, `owner`). `canRead` is true when the
  request carries a respond sign-in for the session's owner or an Admin. The reply has no `history` key
  under the default policy or when the loop has nothing stored, so it is exactly as it was.

**`GET /api/fleet/respond/sessions/:id/activity-history?loop=&before=&limit=`** (#432)
- One page of a loop's stored Activity history, oldest first: `{ entries, olderBefore, total, since,
  keptUntil }`. `loop` is `@orchestrator` or an agent id of the session, `before` is the `seq` of the oldest
  entry already shown (omit it for the newest page), and `limit` is 1 to 100 (the console asks for 20).
  `olderBefore` is the `seq` to pass for the next older page, or null.
- It needs a signed-in respond session that is the session's owner or an Admin: 401 without a sign-in, 404 for a
  session the database does not hold, 404 while the policy is *Not stored*, 403 (with `owner`) for anyone else, then
  404 for an unknown loop and 400 for a bad `before` or `limit`. It works for a session that has ended and does not
  need the `respond` flag: sign-in is open to the owner and an Admin whenever a token is
  set, and the keep policy being on is what lets the read through. `Cache-Control: no-store`. The text is never logged.
- An Admin's read of another person's stored Activity is never quiet (#1074). Once the request has passed every check
  above, and before a page is sent, the read is recorded per session and loop (`activity:<session>:<loop>`, one
  record per Admin per reading session), the Admin log gets one `activity_admin_read` line per reading session
  (who, whose, session, loop; never an entry), and the owner is told in the console and in `podium-reporter`
  (see `session-reads` below). A record that cannot be made stops the read with a `5xx` and no page. The owner's own
  read, an Admin's read of their own session and a session owned by `Admin` or nobody record and tell no one.

**`GET /api/fleet/respond/sessions/:id/files/diff?path=&ahead=1`** (#319, #631)
- The console's request for one file's diff. It needs a respond session ([7.7](07-07-hardening.md), *File diff*),
  not just a read: this is the one read that returns source code.
- It is held until the mod answers or 15 seconds pass. `200 { path, status, text, truncated, shownLines,
  totalLines, redactions, base }`, where `status` is `"ok"`, `"binary"`, `"withheld"`, `"too-large"` or `"unavailable"`
  and `text` is a string only for `"ok"`. `504 { error: "no answer" }` when the mod did not answer.
- `401` signed out, `403 { error: "not your session", owner }` for anyone who is not the owner (an Admin included),
  `403 { error: "file diff is off" }` while a switch the server knows of is off, `404` for an unknown or
  not-live session, `400` for a missing path, and `429 { error: "too many diffs are waiting for this session" }`. The switch check (`403 file diff is off`) comes before the sign-in check (`401`).
- `ahead=1` marks a load nobody asked for yet (#631): `403 { error: "loading diffs ahead is off" }` unless the
  reporter sent `fileDiffPreload`, and the admin log records `file_diff_loaded` instead of `file_diff_opened`.
- `Cache-Control: no-store`. The text is never logged and never kept ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)).

**`POST /api/fleet/respond/sessions/:id/files/diff/opened`** (#631)
- Body `{ path }`. The owner opened a diff the console had already loaded, which no request carried, so the
  browser says so and the admin log records `file_diff_opened`. `204`. Owner only, with the same refusals as the
  diff route (`401`, `403`, `404`, `400` for a missing path); `403` unless `fileDiff` and `fileDiffPreload` are both on.

**`GET /api/fleet/history?day=YYYY-MM-DD&page=N&pageSize=N`** (the page that reads it is [8.5](../08-ui/08-05-history.md))
- Ended or dropped sessions that day, newest first, summary rows only (name, project, model, duration, cost,
  blowouts, end reason), one page at a time (#195). The server builds the rows of the requested page only
  (#273).
- `page` is 1 or more (default 1; a page past the end answers the last page). `pageSize` is 25, 50 or 100
  (default 50). Anything else is a 400.
- Body: `{ day, sessions, total, page, pageSize }`, where `total` counts the whole day.
- Each row also carries `clearedFrom` (the session it continues after a `/clear`) and `clearedInto` (the
  session that continued it), each null when there is none (#206, [5.8](../05-mod-api/05-08-session-identity-clear-restarts.md)).
- A row also carries `recording: { keptUntil }` (#353) when a recording of the session is held and the request comes
  from a signed-in viewer who is the session's owner or an Admin (the sign-in of [the browser routes for session
  recording](#browser-routes-for-session-recording-353)); `keptUntil` is when the oldest part still held goes, as
  `keptUntil` is everywhere else. For anyone else, for a session with no recording, and while the Admin's
  `session-recording` flag is off (the replay routes answer `404` then), the field is absent, so History tells nobody
  else that a recording exists and never points at one that cannot be opened.

## Mod routes for responding

Issue #206 ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#responding-from-podium)). All are answered on the reporter port to the client certificate of the session's owner ([7.7](07-07-hardening.md)); no token is a reporter credential (#683).

**`PUT /api/fleet/sessions/:id/diffs/:requestId`**: the mod's answer to a request in `diffs` (#319).
- Body: `{ path, status, text?, truncated, shownLines, totalLines, redactions, base }` as in the browser route's reply.
- `200 { ok: true }`, also for a request already answered or dropped (the text is discarded). `403` while the
  flag is off, `404` for a session that is not live, `400` for a body that fails validation, `413` above
  300,000 bytes.
- The text goes to the waiting browser request and nowhere else.

**`PUT /api/fleet/sessions/:id/asks/:askId`**: the mod announces an open ask.
- Body: one `Ask` ([6.2](../06-reporter-protocol/06-02-the-report.md)) whose `id` is `:askId`.
- `200 { ok: true }`, also for an ask already known. The call is idempotent, and a changed body replaces the
  stored ask while no answer to it is pending.
- `403 { ok: false, error: "responding is off" }` while the server takes no answers for this session (the
  report reply's `respond` is false).
- `404` for a session that is not live.
- `409 { ok: false, error: "closed" }` for an ask already closed.
- `400` for a body that fails validation.
- `429` past 8 open asks for one session.

**`GET /api/fleet/sessions/:id/asks/:askId/answer?wait=`**: the mod's held request for an answer.
- `wait` is 1 to 20 seconds (default 20; `$.http.fetch` gives up after 30).
- `200 { delivery: Delivery }` at once when an answer to the ask is pending (one already handed over but with
  no result yet is handed over again). Otherwise the request is held until one arrives (`200`) or `wait` runs
  out (`204`).
- `404` for an ask the server doesn't hold, such as after a restart (the mod then announces it again).
- `410 { outcome }` for a closed ask.
- `403` while responding is off.
- At most 4 held requests per ask and 200 in all. Past that, the oldest is answered `204`.

**`POST /api/fleet/sessions/:id/asks/:askId/close`**: the mod says an ask closed without an answer from Podium.
- Body: `{ outcome: "terminal" | "closed" | "ended", at, answer?, planApproved? }`:
  - `terminal`: answered in the terminal. `answer` is a short summary of what was chosen there, redacted, ≤
    2,000 chars: a question's answers joined with "; ", `No, keep planning` for a plan sent back from there,
    `allowed` or `denied` for a tool. `planApproved: true` is for a plan approved there, with no mode.
  - `closed`: closed without an answer (Esc or an aborted turn).
  - `ended`: the session ended.
- `200 { ok: true }`, also for an ask already closed or unknown.
- An answer still pending for the ask is dropped, and the modal shows why. An answer from Podium closes its ask
  through its delivery's result instead.

**`POST /api/fleet/sessions/:id/deliveries/:deliveryId/result`**: the mod says what became of a delivery.
- Body: `{ result: "took" | "queued" | "not-taken" | "refused" | "closed", at }`:
  - `took`: the session took it (for an answer this closes the ask as `podium`).
  - `queued`: a message waits for the session to be idle (a later `took` follows).
  - `not-taken`: the session's harness didn't take a plan approval. The ask stays open, and no further answer from Podium
    is accepted for it.
  - `refused`: the mod refused it ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#responding-from-podium)).
  - `closed`: its ask had closed first.
- `200 { ok: true }`.
- `404` for a delivery the server no longer holds, which the mod ignores. The server drops a message once it
  has a final result (`took`, `not-taken`, `refused`, `closed`) and an answer once it is `refused`, so a retry
  of one of those gets `404` too. The mod, which drops a queued result on any response, does not send it again
  (DECISIONS 34).
- A repeat of the result a held delivery already has (`queued` again) gets `200`.

## Browser routes for responding

Every route except `GET /respond/me` needs the browser's respond session ([7.7](07-07-hardening.md)).

**`GET /api/fleet/respond/me`**
- Body: `{ enabled, signedIn, name, id, admin, myUsage }`.
- `enabled`: whether a browser can sign in on this server: true whenever authentication is on (a token is configured), whatever feature is on or off
  (DECISIONS 86, #684, [7.7](07-07-hardening.md)). It was tied to the optional features before. `POST /respond/sign-in` answers `403 { error: "authentication is off" }`
  only when there is no token configured.
- `myUsage`: whether the `my-usage` flag is on (authentication on and the flag on), so the top bar offers My usage (#726).
- `name` is a person's name or `Admin`. `id` is the person's `people.id`, or null for the admin secret and when nobody is signed in (#1284): the console decides which sessions are the viewer's by comparing it with a session's `ownerId`, never by name. `admin` is true for the admin secret or a person in Administrators.
- No credential needed.

**`POST /api/fleet/respond/sign-in`**
- Body: `{ name, token }`: a person's name and their token, or the name `Admin` and the admin secret
  ([7.7](07-07-hardening.md)). Starts this browser's respond session.
- `200 { ok: true, name, admin }`, `name` as Admin > People spells it.
- `401 { ok: false, error: "wrong name or token" }`, which never says which of the two was wrong.
- `400` when either is empty.
- `429 { ok: false, error: "too many wrong tries", retryAfterSec }`.
- `403 { error: "authentication is off" }` when no token is configured.

**`GET /api/fleet/respond/group-notices`** (#1488)
- The notices of changes to a group's channel that the signed-in person is owed and has not acknowledged: a person added to or removed from a group they are in, a person revoked or restored, a group archived or unarchived, and, for the person removed or revoked, the removal itself ([7.7](07-07-hardening.md), DECISIONS 88 rule 9). An Admin is also told of the permanent delete of an archived channel (#1496, below). The Admin who made the change is not told.
- `200 { ok: true, serverTime, total, notices: [{ id, groupId, group, action, personName, byName, byAdmin, at, kind, severity, closeOnly, detail?, link? }] }`, oldest first, the newest 100 at most; `total` is how many are owed.
- `action` is `added`, `removed`, `revoked`, `restored`, `archived`, `unarchived`, `delete_requested`, `delete_approved`, `delete_refused`, `delete_expired` or `deleted`. The five delete actions go to Admins only, never to a member of the channel (see `archived-channels` below); `detail` is present on them and holds counts and the lapse time (`approved`, `of`, `admins`, `expiresAt`), never a name or text, and `link` (`Admin > Archived channels`) is on a `delete_requested` notice, to say where to answer it. `personName` is the person added, removed, revoked or restored (null for an archive and an unarchive). `group` is the group's name when the change was made. `byAdmin` is true when an Admin made the change (the admin secret or a named Admin) and false for a change the server made.
- `kind` is `member` (a current member), `removed` (the person removed or revoked) or `admin` (an Admin who is not a member, told of an archive or unarchive). `severity` is `info` (added, restored), `warning` (someone else removed or revoked, archive, unarchive) or `critical` (you were removed). `closeOnly` is true for `removed`: the person only closes it, with no Acknowledge, and no acknowledgement is counted for them.
- A notice names a group, a person and who did it, never a message. The same notices go to the person's reporter sessions as callouts (`adminNotices` of a report's reply, to the person only and never to the model), for the person removed always, for an archive and an unarchive always, and for the other changes when an Admin made them. The stream's `group-notices` event ([7.6](07-06-sse-stream.md)) tells a console to read again.
- `401 { ok: false, error, code: "sign-in-required" }`; `403 { ok: false, error, code: "admin-secret-has-no-person" }` for the admin secret, which has no person.

**`POST /api/fleet/respond/group-notices/:id/acknowledge`** (#1488)
- Acknowledges one notice by its `id`, or closes it for the person removed. `200 { ok: true }`. The Admin log records `group_notice_acknowledged` with the person and no text.
- `404 { ok: false, error, code: "not-found" }` for a notice that is not owed to the signed-in person or was acknowledged before; `400 { ok: false, error, code: "bad-id" }`; `401` and `403` as above.

**`GET /api/fleet/respond/access-notices`** (#1433)
- The notices of changes to who can read a project, and the join, read and leave alerts, that the signed-in person is owed, newest first ([13.13](../13-the-brain/13-13-the-record.md), DECISIONS 83). The console reads it again each time the stream's `access-notices` event ([7.6](07-06-sse-stream.md)) moves, and hides a notice by its `id` in that browser: there is no acknowledgement.
- `200 { ok: true, serverTime, notices: [{ id, ids, at, action, kind, severity, projectId, project, groupId, group, person, by, byAdmin, affected, kept, keepsName, text, acknowledge }], alerts: [{ id, at, kind, severity, project, projectId, person, by, via, group, gainedAt, reads, memories, head, rest, text, stays, dismissible, until }] }`.
- `action` is `person-added`, `person-removed`, `person-created`, `person-revoked`, `person-restored`, `person-deleted`, `group-assigned`, `group-removed`, `maintainer-appointed` or `maintainer-removed`. `kind` is `person` (the person's own access changed: worded to them, once, and told when they keep access another way), `maintainer`, or `member` or `admin` for a project with no maintainer. `severity` is `info` when access is given or kept, `warning` when it is taken from others, `critical` for the person's own loss. `text` is the notice in words, with no time (the console draws it from `at`), and names the person and who did it as every notice does ("Dana (an Admin)"). The Admin who made the change is not told, and a deleted person has no notice.
- A removal from a group that has a channel is one notice: `kind` `person`, `critical`, with the channel sentence and the access sentence together, `ids` listing every access notice it stands for (a group may give several projects) and `acknowledge` the id of the group notice (see `group-notices` above) to close with it. That group notice is then left out of `GET /group-notices`.
- An alert is `critical`, with `stays` ("Stays for 30 days. It cannot be dismissed.") and `dismissible: false`; `until` is 30 days after `at`, when it leaves this list and its line stays in the project's record. `via` is `self`, `group`, `assign`, `create` or `unarchive`. Told to the project's appointed maintainers, then every other Admin, then, when it has no maintainer, its members; never to the Admin it is about or the one who gave the access. The same words go to the person's reporter sessions as callouts (`adminNotices`, to the person only and never to the model); only information lines fold into a count, past three ([7.7](07-07-hardening.md#chat-1034)).
- The response also carries `projectReads: { live: [...], ended: [...] }`, the Admin reads of a project that the person is told of as a maintainer (with none, as a member or another Admin): an Admin who is not a member of the project read its log or one of its memories' logs, or a session that was shown its memories (#1433, [13.13](../13-the-brain/13-13-the-record.md)). A `live` item is `{ thread, projectId, project, admin, startedAt, until, endedAt, severity: "critical", text }` (`until` is 30 seconds after the Admin's last read) and an `ended` item the same with `severity: "info"` and past tense, kept until the person closes it with `POST /api/fleet/respond/project-reads/seen` (body `{ thread, admin, startedAt }`, `200`, `404` `not-found`, `400` `bad-read`). `text` reads "Dana (an Admin, not a member) is reading podium’s memory log." and names no memory.
- `401` and `403` as for `group-notices`.

**`GET /api/fleet/respond/group-channel-reads`** and **`POST /api/fleet/respond/group-channel-reads/seen`** (#1433)
- An Admin's reads of the group channels the signed-in person is a member of. `200 { ok: true, serverTime, live: [{ groupId, group, admin, since, until, severity: "critical", text }], ended: [{ groupId, group, admin, startedAt, endedAt, severity: "info", text }] }`. A read is live until `until`, 30 seconds after the Admin's last read; then it is an `ended` notice the person has not seen. Opening the channel sees it. The `POST` closes one `ended` notice: body `{ groupId, admin, startedAt }`, `200 { ok: true }`, `404` `not-found` when it is not the person's or was closed, `400` `bad-read`. The channel's row in the Chat list says `adminReading` while it is live.
- `401` and `403` as for `group-notices`.

**`GET /api/fleet/respond/brain/projects/:id/record`** (#1433)
- The record of one project for its maintainers, as [13.11](../13-the-brain/13-11-interfaces.md) says. `200 { ok: true, serverTime, project, total, page, pageSize, rows }`; `403` `not-a-maintainer` for anyone who is not one, `400` for a bad id, `401`. Never a memory's text.

**`POST /api/fleet/respond/sign-out`**
- Ends this browser's respond session. `200 { ok: true }`.

**`GET /api/fleet/respond/credentials?page=&pageSize=`** (#1434)
- The signed-in person's own record of replaced credentials ([13.13](../13-the-brain/13-13-the-record.md)). Read-only, and it holds no credential.
- `{ ok: true, serverTime, notices: [{ id, kind, at, byName, personName, mine, firstUsedAt, firstUsedDetail, projects }], history: { total, page, pageSize, rows: [{ id, kind, at, byName, firstUsedAt, firstUsedDetail }] } }`.
  `notices` are the ones the person is owed: their own, and those of people in the projects they maintain.
- `401` with no sign-in. `403` for the admin secret, which has no credentials of its own.

**`GET /api/fleet/respond/usage/:report`** (#726)
- A signed-in person's own figures, for the My usage page ([8.1](../08-ui/08-01-what-the-ui-must-do.md)). `:report` is `spend`, `sessions`, `failures` or `tools`; any
  other name, and every report that holds a figure about anyone else (`people`, `usage`, `activity`, `workload`, `costs`, `harness`, `sessiontime`), is `404 { ok: false, error: "no such report" }`.
- Whose figures they are is decided on the server from the respond session and nothing else. The query holds `from`, `to`, `by`, `breakdown`, `harness` and `format` (`json` or `csv`);
  any other key (a person, group, owner, id or name) is dropped before a report reads it, and so is a person in a header, a cookie, a path or a body. The same request with and without one answers the same.
  A breakdown that names people (`person`, `group`) is `400`, like any unknown breakdown. An Administrator, or the admin secret, gets their own sessions, never the fleet's.
- `breakdown`: `spend` takes `none`, `model` or `project`; `sessions` `outcome`, `model`, `effort` or `plan`; `failures` `class` or `tool`; `tools` `tool`. `harness` narrows `tools` only.
- The reply is the Admin report's shape with `mine: true`. A response holds no other person's name, id, session id or reporter id, and `failures` has no `people` column.
  `spend` and `failures` read the person's rows in the daily rollups, which keep an owner, so their history is the Admin's. `sessions` and `tools` are not kept per person in the rollups and are built from the
  person's stored sessions (kept as long as the session retention, 30 days by default): `basedOn` is `your stored sessions`, `oldestDay` is the day that retention reaches back to (31 days back by default), and a period that reaches before it is `partial`.
- `404` while the `my-usage` flag is off (the page does not exist, as for an unknown report), `403 { ok: false, error: "sign in to see your usage" }` with no respond session, `400` for a bad period, filter or format.
- Reads only. Each answer is `Cache-Control: no-store`.

**`GET /api/fleet/respond/sessions/:id/asks/:askId`**: the whole ask, for the modal.
- Body: `{ ask: Ask, state: "open" | "pending" | "not-taken" | "closed", delivery: (Delivery & { result: string | null, mine: boolean }) | null, closed: { outcome: "podium" | "terminal" | "closed" | "ended", at, by: string | null, answer: string | null, planApproved: boolean } | null, lastSeenAt }`.
- `delivery` is the answer taken for it, from whoever sent it. `mine` is whether this browser's person sent it.
- Owner or Admin only (`403 { ok: false, error: "not your session", owner }` otherwise). `404` for an ask the
  server doesn't hold.
- A closed ask stays readable until a report shows the session running again after it closed (#829), for at most 10
  minutes, or until the same session's next ask opens.

**`POST /api/fleet/respond/sessions/:id/asks/:askId/answer`**: answers an open ask.
- Body: a `Delivery` ([6.2](../06-reporter-protocol/06-02-the-report.md)) without `id`, `askId`, `by` or `at`, of kind `question`, `reply`,
  `plan-approve`, `plan-feedback`, `allow-once` or `deny`. The owner, or an Admin the owner has allowed (#1251). An Admin
  on a session owned by Admin or by no one needs no allow.
- `202 { ok: true, deliveryId }`: the answer waits for the mod, and the modal shows "Sent, not confirmed yet"
  until its result.
- Only the first answer to an ask is taken. A later one is `409 { ok: false, error: "answered", by, at }`.
- `410 { ok: false, error: "closed", outcome, at }` for a closed ask.
- `422 { ok: false, error: "not accepted", kind }` for a kind outside the session's `accepts`, one that doesn't
  fit the ask's kind, or `allow-once` for a tool whose input was cut off.
- `400` for a body that fails validation (an option index out of range, two options on a single-choice
  question, text over its limit).
- `403` when the browser isn't signed in, isn't the owner or an Admin, or responding is off. An Admin the owner has not
  allowed gets `403 { ok: false, error: "<Owner> has not allowed an Admin to respond. <Owner> can turn it on in My reporters.", owner }`.
  The attempt is written to the Admin log as `respond_refused` (who, whose session, never the text), and the owner is told
  in the console and in their reporter (7.7).
- `404` for an unknown ask.

**`DELETE /api/fleet/respond/deliveries/:deliveryId`**: "Discard my answer".
- Drops an answer or message the mod has not been handed yet. Its sender or an Admin.
- `200 { ok: true }`. `409 { ok: false, error: "handed over" }` once the mod has it. `404` when it's gone. `403` when the delivery is neither the caller's nor an Admin's ("not your answer"), when responding is off, or when the caller is not signed in.

**`POST /api/fleet/respond/sessions/:id/messages`**: sends a new message or a command.
- Body: `{ text }` or `{ command: "clear" | "compact" }`. The owner, or an Admin the owner has allowed (#1251), with
  `message` (or `command`) in the session's `accepts`. An Admin on a session owned by Admin or by no one needs no
  allow. An Admin the owner has not allowed is refused as for an answer above.
- The delivery carries where the message was written, `via` (`console` here, `chat` for the owner's own Chat message,
  `channel` for an `@` in a channel), and for an Admin's message `admin: true` and `owner`, so the reporter frames it
  with its sender ([6.2](../06-reporter-protocol/06-02-the-report.md)).
- `202 { ok: true, deliveryId, queued }`. `queued` is true when the session is running, so the message starts
  its turn once the session is idle.
- A text that starts with `/` is read as a command. `/clear` and `/compact` are taken as those commands.
  - Either with anything after it is
    `400 { ok: false, error: "/<name> takes nothing after it from here. Send /<name> on its own, or use the terminal." }`.
  - Any other is
    `400 { ok: false, error: "/<name> runs only in the terminal. From here you can send /clear and /compact." }`.
- `422` for a kind outside `accepts`. `429` past 20 undelivered messages for one session. `403` and `404` as
  above.
- While an ask is open, the modal sends a message in its place as a `reply` to the ask instead.
- The modal sends `/clear` and `/compact` only on their own. With anything after one it sends nothing and shows
  "/compact takes nothing after it from here. Send /compact on its own, or use the terminal." (with the
  command's own name).

## Mod routes for orchestrator messaging

Issue #347 ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#orchestrator-messaging-from-the-reporter-347), [7.7](07-07-hardening.md#orchestrator-messaging-347)). Each needs
the client certificate of the person who owns the session (on the reporter port; a token is refused), the session live, its last report's `peers` true, and
messaging on (authentication and the Admin's flag). Otherwise: `401` for a wrong credential, `404` for a session that
is not live, `403` with the reason for the rest (`orchestrator messaging is off`, `a reporter on the admin secret cannot
take part`, `not your session`, `messaging is off on this machine: turn on the reporter's peers option there`). Every
refusal is `{ ok: false, error }`, the error in words the mod can show the model as is.

**`GET /api/fleet/sessions/:id/peers`**: what `podium_peers` answers.
- `200 { ok: true, peers, leftOut, people }`. `peers` lists the orchestrators this one can see: `{ address: "name@machine", id, name,
  machine, os, project, status, level: "see" | "ask" | "send", paused }`. `id` is the id the server gave the agent when it first heard of its session (#1284), as text of digits: it is never reused, a new session (a `/clear` makes one) has a new id, and it is always present. No two live agents of one owner hold the same name (the later one holds \"Name 2\"). A reporter older than #1290 may still read a `duplicate` field, which the server no longer sends; it reads as absent, which is what it always was. `leftOut` lists the owner's reporters with no
  orchestrator listed, and why: `messaging off on the machine`, `reporter too old to message`, `no right to see it`, `no
  orchestrator running`. `people` (#1034) are the people who wrote to this orchestrator through Chat and whom it may answer, because
  the owner's link to them is open or paused: `{ address: "person:eve", name, paused }`. A person with no link, or whose link was removed, is not listed. A paused one is listed with `paused: true`, and an answer to them is refused until the link is resumed.

**`POST /api/fleet/sessions/:id/peers/messages`**: `podium_send`.
- Body `{ to: "#id" | "name@machine" | "name@machine#id" | "person:name", text }`, at most 128 KB. `id` is the target's agent id as `podium_peers` lists it (#1284). `#id` alone names one agent; after `name@machine` it must be the id of the agent that holds that name, or the answer is a `404`. An id whose session has ended is a `409`, "The agent Name (id N) is no longer available", and an id of the sender itself a `422`. A plain `name@machine` that matches more than one is a `409` that lists the `name@machine#id` forms to use (#500); an older short session id after the `#` still picks one.
- `202 { ok: true, id, state, paused, approvalWhy, requestId, to: { name, machine }, roundTrips: { used, cap } }`.
  `state` is `sent` (the receiver gets it in its next reply, running or idle), `turn` (a permission prompt is open there, so it is held until that is answered) or
  `approval` (it waits for the owner; `approvalWhy` is `link` or `round-trips`, and `requestId` names the request).
  `paused` says the link is paused, so it waits for a resume too.
- **The server scrubs the text (#1329).** The text is cleaned and scrubbed as a Chat message is: the admin secret, a person's token and the common secret
  shapes become `[redacted]`, before the length is judged and before the text is stored, whichever reporter sent it. A clean text is stored as it was.
  When the server replaced something the `202` also carries `redactions`, the number of `[redacted]` marks the server added to what the sender sent. The
  field is absent when there were none.
- **An answer to a person (#1034).** `to: "person:<name>"` answers a person who wrote to this orchestrator through Chat. The reply is
  `202` with `person: true` and `to: { name, machine: "" }`, `state` `sent`, `paused` false and no `requestId`: the answer is stored at
  once as delivered, because the person has no reporter to hand it to, and no answer comes back unless they write again. It is
  allowed only when this session holds a stored message from that person to it **and** the owner's link to that person is open
  or paused. Any other `person:x`, including a person who never wrote to this session, is the generic `404` `You cannot see an
  orchestrator called person:x. Run podium_peers for the list.`, which never names the owner's other agents. A removed link is a
  `403` with the reason, and a paused link is a `409` with the reason: the answer is refused, not held. The messages per minute on the
  link is a `429`, an empty text or one over the longest message is refused as for any send, and an agent that has ended is a `403`.
  There is no cap on answers beyond the per-minute limit, and a person's messages never count towards or reset the round-trip cap.
  The same address answers the agent's own owner: `person:<owner>` is allowed when this session holds a stored message from that owner
  (one they wrote from Chat to this agent), needs no link, and is stored in the same conversation (`dm/me/<session>`), read by the owner and
  an Admin. The owner's one reader gets one unread and a mention. If the owner deleted the conversation there is no message to answer
  and the generic `404` follows. The owner's own Chat message reaches the agent as a delivery with `chat: true`, and the reporter ends the
  text with `To answer in the Chat thread, use podium_send to "person:<owner>".` (older reporters ignore the field).
- `400` for a body that is not `to` and `text` strings, or an empty text. `404` for a `to` that is not one of the owner's
  live orchestrators this one can see (whoever else it may be). `409` when two orchestrators answer to that address.
  `422` to itself, or over the longest message. `403` with a right to see only. `429` over the messages per minute on
  the link. Nothing is stored for a refused message.

**`POST /api/fleet/sessions/:id/peers/access`**: `podium_request_access`.
- Body `{ to, right: "see" | "send", reason }`. `to` is one of the owner's machines, or `name@machine`.
- By the owner's default: `202 { ok: true, state: "asked", requestId, to }`, `200 { ok: true, state: "allowed", level, to
  }` or `200 { ok: true, state: "declined", to }`. An asked request's answer reaches this orchestrator as a notice.
- **The server scrubs the reason (#1336).** The reason is cleaned and scrubbed as a message's text is (#1329): the admin secret, a person's token and the
  common secret shapes become `[redacted]`, before the length is judged and before the reason is stored, shown in the console or put in a toast, whichever
  reporter sent it. A clean reason is stored as it was.
- `400` for a bad right or a reason over 1,000 characters, `404` for a machine the owner has no reporter on, `409` for
  two.

**`POST /api/fleet/sessions/:id/peers/requests/:requestId`**: `/podium allow|decline|deliver <id>`.
- Body `{ answer: "allow" | "decline" | "deliver" }`. `200 { ok: true, outcome, level?, paused? }`. `level` is there
  only when an allow applied a right: the level the right now has, which can be higher than the request's (neither an
  allowed access request nor an accepted proposal lowers a right, even one that rose after it was made). `paused: true` is there only when a delivered
  message's link is paused, so the message waits for Resume link and `/podium deliver` says so. The request closes in
  Podium too.
- `404` unknown, `403` another owner's or one about the session itself (a session cannot answer a request that concerns it), `410` already answered (the error says how), `422` an answer that does not fit
  (`deliver` is for a message; `allow` for a proposal or an access request).

**`POST /api/fleet/sessions/:id/peers/deliveries/:deliveryId/result`**: what became of a peer delivery.
- Body `{ result: "took" | "queued" | "refused", at }`. `200 { ok: true }`, also for a repeat of the result it already
  has. `404` for a delivery the server does not hold for this session.
- `took` marks a message delivered. `queued` says it waits for the session to be idle (a `took` follows). `refused`
  drops it, and its sender is told. A notice is let go on any result.

**`GET /api/fleet/peers/traffic?range=live|24h|30d`**: Traffic's map and table, open to every reader. Traffic is deprecated (announced in 1.6, removed in 1.9, [DEPRECATIONS](../../DEPRECATIONS.md)); the route keeps working until then, and `#/traffic` opens Chat.
- `{ enabled, conversations, retainDays, serverTime }`, each conversation `{ link, a, b, owner, messages, lastAt,
  state: "active" | "waiting" | "paused", paused, aToB, bToA, roundTrips }` (`a` and `b` are `{ sessionId, name,
  machine, reporterKey }`; `state` is `waiting` while a message waits for approval even on a paused link, and `paused`
  says the link is paused either way). `retainDays` is the Admin's setting for how long a conversation is kept, so
  Traffic can name it, and `serverTime` the clock Traffic counts "ago" by (#417). `live` (the
  default) keeps conversations with a live orchestrator; `24h` and `30d` those with a message in that time. While
  messaging is off, `{ enabled: false, conversations: [] }`. `400` for another range. A conversation with a person at either end (a session id `person:<id>`, #1284) is that person's Chat, not for everyone who can read the console, so it is left out of the list.

## Browser routes for orchestrator messaging

On responding's `/respond` router, so they need its sign-in, `X-Podium-Respond: 1` on a change, and send
`Cache-Control: no-store`. A browser can sign in with responding off, since the sign-in is open whenever authentication is on. Each acts on the
signed-in person's own reporters: the admin secret has none (`403`). `403` too while messaging is off, except the refused-reporters read below.

- `GET /api/fleet/respond/peers/refused` (#684, DECISIONS 86): `{ refused, retainDays, serverTime }`, the signed-in person's own token reporters that the HTTP port refused
  because a reporter has no token path (#683). Each row has the source address, the machine name when a reporter of that person has reported from that address, the
  count, and the first and last time. It does not depend on messaging being on, and the admin secret has none (`403`). A row goes when the person's reporter
  next reports with a certificate from that address or machine, and `retainDays` (30) after its last refusal. It is the person's own record: there is no Admin read
  of it, so it carries no Admin-read notice ([13.8](../13-the-brain/13-08-the-console.md)).
- `GET /api/fleet/respond/peers`: My reporters in one read. `{ enabled, owner, serverTime, serverStartedAt, reporters,
  rights, defaults, limits: { server, effective }, requests }`. `reporters` are the person's mod reporters (`key`,
  `machine`, `os`, `peers`, `version`, `state`, `lastSeenAt` and `compat` as Admin > Reporters works them out,
  `adminRespond` (whether the owner has allowed an Admin to respond to its sessions, #1251) and `live`, its live
  orchestrators). `serverTime` and `serverStartedAt` time the states, as on `GET /api/admin/reporters`.
  `requests` are the open ones, each a `PeerRequest` with `fromKey` and `toKey` (the two reporter keys, so the page
  can tell apart two machines that share a name) and `messageId`, and `fromPerson`, true for a person's message to
  this owner's agent from Chat (`fromKey` is then `person:<id>`, not a reporter; see Chat below). The mod's
  `peerRequests` carry the `PeerRequest` alone.
- `PUT /api/fleet/respond/peers/rights`: `{ from, to, level }`, one direction. `level` is `none`, `see`, `ask` or `send`; `none` takes the right away. `400` for any other level (`level must be none, see, ask or send`) and for a `from` or `to` that is not a reporter key. `200 { ok: true, right }`. `403` when
  either reporter is another person's, on the admin secret, or the two belong to different people.
- `PUT /api/fleet/respond/peers/links`: `{ a, b, paused }`, Pause link or Resume link, both directions.
- `DELETE /api/fleet/respond/peers/links`: `{ a, b }`, Remove link. A message still waiting on it is dropped.
- `PUT /api/fleet/respond/peers/reporters/:key/admin-respond`: `{ allow: boolean }`, the owner gives or takes back an Admin's
  say to send to and answer their sessions on one of their reporters (#1251). Off by default. `200 { ok: true, adminRespond }`.
  `400` for a body that is not a boolean, `404` for a reporter that is not the caller's, `403` for the admin secret (it has
  no reporters). Taking back what was never given is `200`. It is the owner's alone: an Admin cannot call it for someone else. Turning it on for a reporter the server refuses is `403` `reporter-refused` (#1693); turning it off is not refused.
- `PUT /api/fleet/respond/peers/defaults`: any of `{ trust, onRequest: "ask" | "allow" | "decline", newSend: "ask" |
  "send", limits: { roundTrips?, perMinute?, maxChars? } }`. A limit above the Admin's is a `400`; `null` removes one.
- `POST /api/fleet/respond/peers/requests/:requestId`: `{ answer }`, as the mod's route, except that the reply is `{ ok: true, outcome }` and never carries `level` or `paused`: those name the right and the link for `/podium allow` and `/podium deliver` in a session, and the page already shows both.
- `GET /api/fleet/respond/peers/conversations?range=`: the person's conversations, as Traffic's read.
- `GET /api/fleet/respond/peers/conversations/:a/:b`: one conversation's messages with their text, oldest first, for its
  owner or an Admin (the admin secret or an Administrator). Each is `{ id, from, to, owner, text, sentAt, state,
  stateAt, why, approved }`. `403` for anyone else, `404` when there is none. An Admin who is not its owner is recorded
  before the text is answered, and the owner is told in the console and in every live `podium-reporter` session (#1072).
  For its owner the answer also holds `requestReads`: the records of an Admin reading a held message of this
  conversation (below, #1389).

## Routes for Chat (#1034)

Chat is the console's page for conversation: channels, which are **General** (everyone signed in), the **public channels** a person or an Admin opened beside it (#1035, [DECISIONS 69](../../decisions/69-public-channels-are-a-catalogue-inside-the-public-audience.md); everyone signed in reads and posts in them, as in General) and **My group** (a person and
their own agents), and **Direct Messages**: a conversation of two or more members, each a person or an agent, with no agent in it unless a person added one
on purpose (#1278, [DECISIONS 74](../../decisions/74-a-direct-message-is-a-conversation-of-two-or-more-people-and-an-admin-cannot-read-one-without-an-agent-in-it.md)). The conversations between two of a person's agents, or between a person and
one agent, stay in `peer_messages` and are the agent routes below. The browser's routes are on responding's `/respond` router like the messaging routes above,
so they need its sign-in and `X-Podium-Respond: 1` on a change, and send `Cache-Control: no-store`. Every one answers `403`
while orchestrator messaging is off (`orchestrator messaging is off`) and `403` for a browser that is not signed in (`sign in to use Chat`).
A route answers `{ ok: false, error }` for a refusal, with words a person can read. The rules for who may read what are in
[7.7](07-07-hardening.md#chat-1034).

Each route is on one of three sides, kept in separate code so that a missed filter cannot send one audience's text to another:
the channels, the direct messages, and what an agent may do with its reporter's certificate. No channel route returns a
`peer_messages` row, and no direct-message route returns a channel message. A public channel's messages are in the public audience's table
beside General's, keyed by the channel, so no route of a public channel can return a group's or a Direct Message's text (DECISIONS 69).

- **Group channels (#1391, [DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md)).** Each Admin group of two or more has a private channel kept in its own tables and routes, a fifth side beside the three above, and no route of it returns a channel, `peer_messages` or conversation row. It is addressed by its own id, never by its name, since a rename or a reused name must not move it, and its link to the group is null once the group is deleted. A member reads and posts; anyone else, an Admin who is not a member included, gets `404` until the Admin's warned read, which needs a named Admin (the admin secret is refused) and tells every current member ([7.7](07-07-hardening.md#chat-1034)).
- `GET /api/fleet/respond/chat`: what the page opens with, counts and names and never a message's text. `{ enabled: true,
  serverTime, me: { id, name, actor, admin, person }, settings: { maxChars, perMinute, retainDays, graceHours, everyone },
  channels, directs, agents, people, approvals }`. `channels` has General, then every public channel by name, then My group for a person: each `{ id: "general" |
  "group" | <a public channel's name>, kind: "public" | "group", name, description, link, openedBy, thread, unread, mentions, messages, paused, pausedByAdmin, pausedForEveryone, disconnected,
  adminReading, can: { pause, pauseEveryone, disconnect, removeAll, editDescription, removeChannel } }`. `description` is empty for General and My group, `link` is `{ kind: "issue" | "milestone" | "project", ref }` or null, and
  `openedBy` is the name of the person who opened a public channel (null for General, My group and a channel whose opener was deleted). A public channel's `thread` is `public:<name>` (General's is `public`) and a person's unread count for it is kept like General's.
  `can.editDescription` is true for the channel's opener and an Admin, and `can.removeChannel` for an Admin on a public channel beside General. `pausedByAdmin` is the Admin's name while an Admin's pause holds
  the channel, and `adminReading` is the Admins reading it now, each `{ admin, since, until }` (My group only; empty when no one is, and never one
  whose `until` has passed). `directs` are the viewer's conversations that are not hidden (7.5), each with the
  two sides, the unread count, the link between two people when there is one, `pausedBy` (`sender`, `owner` or `admin`), `pausedByAdmin`, `adminReading` and the other states the page shows; a person
  who wrote to another person's agent sees that conversation too, and its owner does. `agents` are the person's own live
  agents with `address` (`name@machine`), `status`, `waitReason` and whether the reporter has `peers` on. `people` are the
  names of everyone who can sign in. `approvals` is how many messages from other people wait for this person as an agent's
  owner. The admin secret has no person: it gets General only and no counts.
  `GET /api/fleet/respond/chat?owner=<name>` is an Admin's way to see one person's Chat: the same shape about that person, with names and
  counts only and no text, and the counts are 0 because they are not the Admin's to see or clear. `403` for anyone who is not an Admin, `404`
  for a name that is no one's, `400` for an empty one. It shows who the person talks to, so it is recorded and the person is told, in the console and in
  their reporter ([7.7](07-07-hardening.md#chat-1034)); the Admin log gets `chat_admin_browse`, once for each Admin and person in 30 minutes.
- `POST /api/fleet/respond/chat/read`: `{ thread, upTo }`. Marks a thread of the viewer's read (both counts go to 0) and answers
  `{ ok: true, unread, mentions }`. `upTo`, a cursor or message id of letters, digits and `.:_-` up to 64 characters, or null, is accepted and ignored: `400` for one that is not that shape, and the server keeps no
  read-up-to cursor (#1296). `403` for a thread that is not the viewer's.
- `POST /api/fleet/respond/chat/channels`: `{ name, description?, link? }`. A signed-in person or an Admin opens a public channel (#1035). The name is folded to lowercase and must match `^[a-z0-9][a-z0-9-]{0,39}$`;
  `general` and `group` are reserved. The description is at most 280 characters, cleaned and redacted like a message. `link` is null or `{ kind, ref }` with `kind` one of `issue`, `milestone` or `project` and `ref` at most 100 characters;
  there is at most one channel for a link, and an issue's `#12` and `12` are one link. At most 50 channels are kept beside General. `201 { ok: true, channel }` with the channel as the overview lists it.
  A refusal is `{ ok: false, error, code }` with words a person can read and `code` one of `name-taken` and `link-taken` (`409`, the error names the channel that has it), `limit-reached` (`409`), `invalid` or `reserved` (`422`), and `400` for a body of the wrong shape.
  An Admin, including the admin secret, may open one; its opener is then the Admin's name. Logged as `channel_opened`.
- `PATCH /api/fleet/respond/chat/channels/:channel`: `{ description }`. The channel's opener or an Admin changes the description (`403` for anyone else, and for General and My group, which are built in). `200 { ok: true, channel }`. Logged as `channel_edited`.
  When an Admin who is not the opener does it, the opener is told, in words and with the Admin's name: the act is kept owed to them (#1328) and every reporter session of theirs shows it, once, until they have seen it in the console (7.7). The Admin log row names the opener and how many sessions were told.
- `DELETE /api/fleet/respond/chat/channels/:channel`: removes a public channel with every message in it, and with its pause and disconnect flags, every person's counts for it and the Admin's records of it. An Admin's only (`403`, and `403` for General and My group). `200 { ok: true, removed }`, the messages removed.
  Logged as `channel_removed`, and the opener is told as for an edit, including an opener with no live reporter session when it happens.
- `GET /api/fleet/respond/chat/channels/:channel/messages?limit=&before=&owner=`: one page of a channel, newest page first,
  each page oldest first. `:channel` is `general`, `group` or the name of a public channel (`404` otherwise). `limit` is 1 to 100 (default 50). `before`
  is the `older` of the page after it. `owner` is for an Admin naming a person's group. `200 { ok: true, channel,
  messages, older, total, adminReads }`. `adminReads` is the channel's record: each `{ admin, startedAt, lastSeenAt, kind }`, oldest first, where
  `kind` is `read`, `cleared`, `paused` or `resumed`. An Admin's read of a person's group is recorded and the person is told before this answers
  (7.7); General and a public channel are never read-recorded (DECISIONS 69), so their `adminReads` hold only an Admin's stops.
  **Threads (#1608).** A reply to a message, the root, is a message that carries `threadOf`, the id of its root; it is shown in the thread and never in this page, and `total` counts the messages of the main chat only. Every message of
  every Chat audience carries `threadOf` (null for a message of the main chat), and a message that is a root carries `replyCount` and `lastReplyAt` (0 and null when it has none), read for the whole page in one grouped read.
  `replyTo`, which quotes a message, is a different thing and a message may carry both. A thread has one level: a reply is not a root.
- `GET /api/fleet/respond/chat/channels/:channel/messages/:id/thread?limit=&before=&owner=` (#1608): the replies of the message `:id`, paged as the messages route is (`limit` 1 to 100, `before` the `older` of the page after it, `400`
  for a cursor that is not one), the newest page first and each page oldest first. `200 { ok: true, channel, root, messages, older, total, adminReads }`: `root` is the message as a page shows it, with its `replyCount`, and `total` is every reply.
  It is exactly as visible as the messages route of the same channel, through the same scope and the same record: a thread of a person's group is read by that person, and by an Admin who names them, recorded and told before it answers (7.7),
  and a thread in General or a public channel is public and tells no one. `404` with the `code` `thread-not-found` when `:id` is not a message of this channel, and `400` `thread-of-reply` when it is itself a reply.
- `POST /api/fleet/respond/chat/channels/group/reading`: `{ owner }`. An Admin's open group says it is still being read, which the page sends every
  15 seconds. `200 { ok: true }`, content-free; `403` for anyone who is not an Admin, `400` for General and a public channel (public, never recorded) and for the Admin's own group.
- `POST /api/fleet/respond/chat/channels/:channel/messages`: `{ text, replyTo?, threadOf?, issue?, project?, milestone? }`. `201 { ok:
  true, message, warnings }`. `threadOf` (#1608) makes the message a reply in the thread of that message, which must be a message of the main chat of the same channel (and of the same group); otherwise `404` with the `code`
  `thread-not-found` (another place's id, an id nothing holds, a message purged), `400` `thread-of-reply` (a reply to a reply) or `400` `invalid-thread` (not an id). A reply has the screening, the limits and the mentions of any message: it makes the place unread for those a main message would, and a mention only
  when it names someone; an `@agent` in it is handed to the agent as in the main chat, with the words "in a thread on <the root's author>'s message" and the root's text, cut to 280 characters. The text is cleaned and secrets are replaced by `[redacted]` before it is stored. A message over
  `maxChars` is a `422`, over `perMinute` an author's posts a `429` with the seconds to wait, and an empty one a `400`; none is cut.
  Each `@` in the text is worked out as in "Addressing" below, and `warnings` names a mention that could not be delivered.
  `owner` may name a group, but only to be refused: an Admin reads and stops a person's group and never writes in it, so a message into a group that is not the sender's own is a `403`.
- `PUT /api/fleet/respond/chat/channels/:channel/pause`: `{ paused, everyone?, owner? }`. **Pause** holds messages for the agents
  and keeps their access; resuming delivers what was held, in order. `everyone` pauses General, or the public channel the route names, for every agent and is an Admin's
  (`403` otherwise). `200 { ok: true, delivered, paused, pausedForEveryone, disconnected }`. A public channel keeps its own pause and disconnect flags, so pausing one touches neither General nor another channel.
- `PUT /api/fleet/respond/chat/channels/:channel/disconnect`: `{ disconnected, owner? }`. **Disconnect** takes the person's
  agents' access to the channel away. In My group it is the person's or an Admin's; in General and in a public channel it is the person's own agents only.
- `DELETE /api/fleet/respond/chat/channels/:channel/messages`: `{ owner? }`. **Remove all messages**: a person's own group
  (or an Admin's), or General or a public channel (an Admin's only, `403` for anyone else). `200 { ok: true, removed }`. The channel stays, empty.
- `PATCH /api/fleet/respond/chat/channels/:channel/messages/:id` and `DELETE` the same path (#1269): the person who wrote a message edits or deletes it, in My group, General or a public channel. The body of `PATCH` is `{ text }`, and `owner` may name a group but only the sender's own works. `200 { ok: true, message }`, the message as a read returns it. An edit sends nothing again and may not add or remove an `@`
  (`422`, "To change who is mentioned, delete this message and send a new one."); it is held to the same `maxChars` (`422`), `perMinute` (`429`) and redaction as a new message, and an empty text is a `400`. A delete leaves a tombstone: the row keeps its place and author, its text is gone and `deletedAt` is set.
  Refused with `403` for a message that is not the caller's (the author is the person's id, never the name) and for the admin secret, which has no messages of its own, and an Admin has no way to change another person's message; `404` for no such message in that channel; and `409` with `reason`
  `locked` (Podium has already sent it to an agent: a mention of an agent that is `waiting`, `working` or `done`), `message-deleted` (already deleted) or `approval` (it waits for another person's approval and no copy of it was kept, as for a message stored before copies were kept). A message that waits for another person's approval with its copy kept is changed together
  with the copy, which closes that approval request on a delete. A mention of a person never locks. Logged as `group_message_edited`, `group_message_deleted`, and the same with `general_` and `channel_` (7.7).
- **Group channels (#1489, DECISIONS 88).** The private channel of an Admin group of two or more people is reached by its id, `gch:<id>` (the id of its group), under `/api/fleet/respond/chat/group-channels` and never by a name, so a name can not reach it. Only a current member uses these routes; a stranger, a revoked person, a person who left, an archived or unknown channel, and an Admin who is not a member all get `404` "There is no such conversation." An Admin's power over a group channel is to stop it, never to read it.
  - `GET /api/fleet/respond/chat/group-channels`: `{ ok: true, channels }`, the channels the viewer is a member of, each `{ id, groupId, name, thread, unread, mentions, paused, pausedByAdmin, pausedForEveryone, disconnected, disconnectedForEveryone, agents, people, can }`. `thread` is the key of its read counts (`gch:<id>`). `people` is the group's current members, `{ name, you }` each, which Chat's members panel lists beside `agents` (#1492).
  - `GET .../group-channels/:id/messages?limit=&before=`: a page, newest page first, its messages merged by time with the membership and archive lines. `limit` and `before` work as for a public channel (`400` for a cursor that is not one).
  - `GET .../group-channels/:id/messages/:messageId/thread?limit=&before=` (#1608): the replies of one message of the channel, `200 { ok, channel, root, messages, older, total, adminReads }` as for a public channel (no membership lines); members only, and anyone else is `404` "There is no such conversation." `POST .../group-channels/:id/messages/:messageId/thread/read` with `{ confirm: true }` is an Admin's read of a thread: the same act as `.../read`, through the same warning, record, Admin log and notice to every member in the console and in `podium-reporter` (and the same refusals), answering the thread with `read`. A message that is no message of this channel is `404` `thread-not-found`.
  - `POST .../group-channels/:id/messages`: `{ text, replyTo?, threadOf? }` (a reply in a thread, as for a public channel), `201 { ok: true, message, warnings }`, cleaned, redacted and limited as in a public channel. Each mention keeps its state with the message, as in a public channel (#1525): the author's own agent is `held` while the channel is paused for them and `not-delivered` while it is disconnected; another member's agent is `approval` until its owner answers, then `waiting` or `dropped`; a delivery moves to `working` when the agent takes it, and to `not-delivered` with the reason when it is refused or discarded at delivery. An agent is called in by a mention of it that moved to `waiting` or `working` in the last hour, read from the store, so a restart keeps it. Unlike a public channel, an agent's reply does not move its mention to `done`: that would set the mention's time again and keep the agent called in past the hour (DECISIONS 69). `PATCH` and `DELETE .../messages/:messageId`: the author edits (`{ text }`) or deletes their own message, as in a public channel; a message that waits for another member's approval changes the copy with that member too, and a delete closes the request (`409` with the `code` `approval` only when the copy cannot be reached).
  - `POST .../group-channels/:id/agents` with `{ sessionId }`: a member joins one of their own running agents (`201`, or `200` when it was in already). `DELETE .../agents/:sessionId` takes it out.
  - `GET .../group-channels` also answers `others`, for an Admin only: the group channels the Admin is not in, each `{ id, groupId, name, members, adminReading }`, with no text and no people. Archived channels are not listed.
  - `POST .../group-channels/:id/read?before=&limit=` with `{ confirm: true }` (#1490): an Admin who is not a member reads the channel. It answers the page as `GET .../messages` does, with `adminReads` and `read: { channel, told, empty, unreachable, sole }` (`sole`: the Admin is the only Admin, so no other Admin could be told, with members or without; `unreachable`: that and no members). The read is recorded and every current member is told before the page is answered, and a read that cannot be recorded is `503` with the `code` `not-recorded`, with nothing read. Without `confirm: true` it is `409` with the `code` `confirm`; the admin secret is `403` with the `code` `needs-named-admin`; a person who is not an Admin and an archived or missing channel are `404`. An Admin who is a member reads as a member, with no record. `POST .../:id/reading` keeps a read live (a ping every 15 seconds while the tab shows). It only refreshes a read this Admin already has live on the channel; with none (the read ran out, or an Admin who was a member was removed while the page was open) it is `409` with the `code` `confirm`, and nothing is recorded or told. The console then returns to the warning. And `GET .../:id/reads` answers the records of reads (who and when, never text) to an Admin.
  - `PUT .../group-channels/:id/pause` with `{ paused, everyone? }` and `PUT .../disconnect` with `{ disconnected, everyone? }`: a member stops or reconnects the channel for their own agents; an Admin may also set `everyone: true`, and then the members are told in the console and in `podium-reporter` and the Admin log is written first (`403` for a member who is not an Admin). A flag that is not `true` or `false` is `400` with the `code` `invalid`. There is no clear. A resume of a pause answers `delivered` too, how many held messages it handed over, in order, to the agents it resumed (everyone's for an Admin's, the member's own for a member's); a held message for an agent that was taken out is `not-delivered`, and one for an agent that ended is `dropped`. An agent that ends has its held messages dropped at once only in the channels its person is a member of then: while its person has left the group, or the channel is archived, its held message stays `held` until a resume of that channel drops it.
- `GET /api/fleet/respond/chat/addresses?channel=&q=`: what a typed `@` can mean in a channel, narrowed by `q` (the start of
  `name@location`). `200 { ok: true, addresses }`.
- `GET /api/fleet/respond/chat/concluded` and `DELETE /api/fleet/respond/chat/concluded/:id` (#1283): the Direct Messages that were concluded because an agent in them ended, for the signed-in person only
  (`{ id, thread, agent, with[], at, undelivered? }`: names, a time and a count, never text), and the person's dismissal of one. The list is memory only, kept 24 hours, at most 20 for a person. Another person's id answers `404`, as an unknown one does.
- `GET /api/fleet/respond/chat/direct-targets?q=`: who the viewer can start a Direct Message with (#1035), for the **New direct message** picker: the live orchestrators of the viewer, then those of other people whose reporter takes part
  in messaging (`peers` on), never a subagent, a fork or an ended session, narrowed by `q` (a part of the name, the owner or the machine). `200 { ok: true, targets }`, each `{ sessionId, name, machine, address, owner, own, status,
  waitReason, canMessage, why, needsApproval, link, thread }`: `why` says in words when `canMessage` is false (responding is off, the reporter takes no messages, or the owner removed the link), `needsApproval` is true for another person's
  agent unless its owner already opened a link, and `link` is `none`, `open`, `paused` or `removed` (null for the viewer's own agent). Names and states only, never any text; the admin secret has no person to write as and gets an empty list.
  The first message goes to `POST /api/fleet/respond/chat/dm/me/<sessionId>/messages` below, which starts the conversation (the viewer's own agent takes it when its turn ends; another person's agent waits for its owner, as an `@` does). It adds no storage.
- **Conversations of people (#1278).** A conversation has two or more members and no agent unless a person added one on purpose. It is its own audience, kept in its own tables ([7.2](07-02-database.md#what-chat-keeps-and-where-1034)), and no route here returns a channel or `peer_messages` row. Every one answers `403` for a browser that is not signed in and for the admin secret, which has no person.
  - `GET /api/fleet/respond/chat/people?q=`: who the viewer can message: every person who can sign in, running or not, narrowed by `q`. `200 { ok: true, people }`, each `{ name, conversation }` with `conversation` the id of the existing conversation with exactly that person and the viewer, or null. Names only.
  - `POST /api/fleet/respond/chat/conversations`: `{ members, text? }`, each member `{ kind: "person", name }` or `{ kind: "agent", sessionId }`. It opens the conversation of exactly those members and the viewer, or answers the one that already exists, and is never refused because a person has no orchestrator running or none at all. An agent must be a live orchestrator of the viewer's own (`409` when it is not running, `403` for another person's, which is not available yet). `201 { ok: true, created, conversation, message?, skipped }` for a new one and `200` for an existing one. `400` for no member, the viewer's own name or more than 50, and `404` for a name that is no one's.
  - `GET /api/fleet/respond/chat/conversations/:id/messages?limit=&before=`: one page, as a channel pages. A member reads it; anyone else, an Admin included, gets `404`, so its existence is not told. While no agent is a member an Admin has no read at all. The `chat` signal of the stream moves for a member only, with counts and never text.
  - `GET /api/fleet/respond/chat/conversations/:id/messages/:messageId/thread?limit=&before=` (#1608): the replies of one message, `200 { ok, conversation, root, messages, older, total, adminReads }`, with the same access, the same record before the answer and the same notice to its people as the page: a member reads it, an Admin only while an agent is in the conversation, and a conversation of people alone is a `404` to an Admin. A page of the conversation holds no reply, and its `total` counts the main conversation only; a message carries `threadOf`, `replyCount` and `lastReplyAt` as a channel message does.
  - `POST /api/fleet/respond/chat/conversations/:id/messages`: `{ text, replyTo?, threadOf? }` (a reply in a thread of this conversation, refused as for a channel with `thread-not-found`, `thread-of-reply` or `invalid-thread` and costing no rate; an agent it is handed to is told the thread it was written in), a member's post, with a channel message's limits, redaction, `201 { ok: true, message, skipped }`. An `@name@location` in `text` addresses a member of this conversation and nobody else (#1282): a message with no `@` is handed to every agent in it; one that names members is handed to those agents only, and a person it names is told by the unread count and a mention, with no agent handed anything. A name that is not a member (an `@name@location` that names no one in it, `@group` or `@everyone`) is refused with `422` and words, and nothing is stored or handed over. An `@` of the writer, a plain `@word` that names no member, and an `@` inside a code span or block are only text. `message.deliveries` lists each member the message went to or named, `{ kind, name, named, state }`, with an agent's `state` `queued`, `delivered` or `dropped` and a person's `null`; it is empty for a message written before this was kept. `PATCH` and `DELETE` of `.../messages/:id` are the author's, as for a channel message (#1269). A person may leave a conversation, and a member added by someone else is shown who added them.
  - `POST /api/fleet/respond/chat/conversations/:id/members`: `{ members }`, a member adds people or their own agents (`200 { ok, conversation }`). `DELETE /api/fleet/respond/chat/conversations/:id/members/me`: the viewer leaves (`{ ok, deleted }`; the last person to leave deletes it). `POST .../reading`: an Admin's open conversation with an agent in it says it is still read, every 15 seconds.
  - `GET /api/fleet/respond/chat` lists the viewer's conversations in `conversations` (not `directs`, which keeps the conversations of agents) with the members, the unread count and the last time, names and counts only. An Admin's `?owner=` browse leaves out every conversation that has no agent in it.
- `GET /api/fleet/respond/chat/dm/:a/:b/messages?limit=&before=`: one page of a conversation between two ids (a session
  id, or `person:<id>` for the person's own conversation with one agent), as the channel route pages. Only the conversation's
  owner, the person who wrote in one across owners, and an Admin may read it (`403` otherwise, `404` when there is none). The answer also holds
  `pausedBy`, `pausedByAdmin` and `adminReads` (the conversation's record, as for a channel), and `requestReads`: for the
  conversation's owner, the records of an Admin reading a held message of it (below, #1389), and empty for anyone else. An Admin's read is recorded and the people in it told before it answers.
- `GET /api/fleet/respond/chat/dm/:a/:b/messages/:id/thread?limit=&before=` (#1608): the replies of one message of the conversation, `200 { ok, thread, root, messages, older, total, adminReads }`, with the access, the record before the answer and the notice of the page (the owner, the person who wrote, and an Admin, whose read is recorded and told). A message to two agents is stored as one row for each, every row with the same `threadOf`, and shows as one message with both agents: `replyCount` and `total` count stored rows, so a reply to two agents is two. A page holds no reply. `404` `thread-not-found` and `400` `thread-of-reply` as for a channel.
- `POST /api/fleet/respond/chat/dm/:a/:b/reading`: an Admin's open conversation says it is still being read, every 15 seconds. `200 { ok: true }`;
  `403` for anyone who is not an Admin and for a conversation that is the Admin's own, `404` when there is none.
- `POST /api/fleet/respond/chat/dm/:a/:b/messages`: `{ text, to?, threadOf? }` (`threadOf`, #1608, makes it a reply in the thread of a message of this conversation, the same on every row it is stored as). The person writes to one agent of a conversation, or
  to both when adding to a conversation between two (`to` names the agent ids; it defaults to every agent of the conversation).
  The text goes to each agent as a message of the console, through responding's delivery and the reporter's consent (the
  Admin's respond flags, and the reporter's respond level at `questions` or higher with `activityFeed` and `peers` on), and is
  stored with the person as its author. `202 { ok: true, message, skipped, errors }`: `skipped` is an agent that has ended and will
  not receive it, `errors` an agent that could not take it. `409` when every agent has ended (nothing is queued), `429` at 20
  waiting for one agent, and `403` for a person who is not the conversation's owner.
- `PUT /api/fleet/respond/chat/dm/:a/:b/link`: `{ op }`, `pause`, `resume`, `remove` or `allow`, on a conversation between
  a person and another person's agent. Either person of it may pause or remove at any time; only the agent's owner may
  `allow`; and only whoever paused a link, or an Admin, may resume it (`403` names who). An Admin may `pause` and `resume` any link, including one
  between two of a person's own reporters, and may not `remove` or `allow` (`403`). An Admin's pause is kept with the Admin's name (`pausedByAdmin`), the
  owner cannot resume it, and pausing again does not take it over. For anyone else, `404` for a link between two of
  one person's own reporters: those are changed on My reporters.
- `DELETE /api/fleet/respond/chat/dm/:a/:b`: **Delete conversation**, its messages and its row. The link and its rights stay.
  Either person of a conversation across owners may.
- `PATCH /api/fleet/respond/chat/dm/:a/:b/messages/:id` and `DELETE` the same path (#1269): the person who wrote a message to an agent edits or deletes it, as for a channel message. The body of `PATCH` is `{ text }`, held to the same limits and redaction as a send, and `200 { ok: true, message }`.
  A message sent to two agents is two rows and is changed as one. It is locked once its state is `queued`, `handed` or `delivered`, or once its owner approved it (`409`, `code` `locked`); a message that is held, waiting for another person's approval, declined, dropped or not delivered can still be changed. A delete leaves a tombstone, and a message that was still held or waiting for approval ends `dropped`
  with its approval request closed. Refused with `403` for a message that is not the caller's, for an Admin ("An Admin can read a conversation but cannot change its messages.") and for the admin secret, `404` for no such message, `409` `message-deleted` for one already deleted, `422` and `429` as for a send. Logged as `chat_message_edited` and `chat_message_deleted` (7.7).
- A message in the thread views of the channel and Direct Message reads above carries `editedAt` (when the text last changed, or null), `deletedAt` (or null; a deleted message has no text and no mentions), `canChange` (true only for the author, by id, while the message is not locked) and `changeWhy`, the words that say why not when it is locked or waiting for approval.
  Each edit or delete moves the stream's content-free `chat` signal ([7.6](07-06-sse-stream.md)) as a new message does.
- **Pins (#1036, [DECISIONS 91](../../decisions/91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)).** Each kind of conversation has the same four pin routes under its own path, read through its own store, so a pin route of one audience never answers about another's message:
  `.../chat/channels/:channel/...` (General, a public channel and My group, with `owner` in a change's body or a read's query for an Admin naming a person's group, as for the messages), `.../chat/group-channels/:id/...`, `.../chat/conversations/:id/...` (with `:messageId`) and `.../chat/dm/:a/:b/...`.
  A message in a thread view also carries `pinned`: `{ byId, byName, at, memory, project, people }`, or null. `memory` is what the pin holds (#1515): `memory` (the pinner's), `shared` (read by the conversation's members), `request` (waiting on a project's maintainers), or null for a pin from before; `project` is the project of a project memory or of the request, by name, else null. `people` is how many people are members of a conversation whose pin is a shared memory, else null.
  - `PUT .../messages/:id/pin`: pins a message. In General, a public channel or a group channel the body names `memory`, a project id or `"me"` for Just me, else `400` `choose-project` (#1515); a message that looks like it holds a secret is `422` `secret-found` and one with no text `409` `empty`. `201 { ok: true, pinned: true, pin }`, or `200` with `pinned: false` when it was already pinned; `pin` is `{ messageId, pinnedBy: { id, name }, pinnedAt }`. Refused `403` `needs-person` (the admin secret) and `not-a-member` (an Admin who is not one of the conversation's people), `404` `not-found` (no such message in this conversation), `409` `deleted`.
  - `DELETE .../messages/:id/pin`: unpins it, for its pinner or an Admin. `200 { ok: true, notice, told }`: the id of the notice it recorded (null when no one is told) and how many reporter sessions were told. Refused `403` `needs-person` and `not-yours`, `404` `not-pinned`, and `409` `not-reading` for an Admin who is not one of the conversation's people and has no live read of it (the Admin opens it first, which tells its people, and the unpin notes that read again).
  - `GET .../pins?page=&size=`: the Pinned list, newest pin first. `page` from 1, `size` 25, 50 or 100 (50 by default); anything else is a `400` `invalid`. `200 { ok: true, items, total, page, size }`, each item `{ messageId, pinnedBy, pinnedAt, message }` with the message as the thread's read shows it, or null when it is gone. A pin on a message that is a root carries its `replyCount` and `lastReplyAt` there, and a thread is pinned by its root: a reply cannot be pinned on its own (`400` with the `code` `reply-not-pinnable`), and the pin's memory is made from the root's text only (#1608).
  - `GET .../pins/strip?limit=`: the newest `limit` pins (1 to 100, 3 by default) and `total`. `200 { ok: true, items, total }`.
  - A read of the pins is a read of the conversation: an Admin who is not one of its people gets them only inside a live read that already tells them, which the read of the pins notes again, and a `409` `not-reading` otherwise (7.7).
  - Every pin and unpin moves the `chat` signal. The Admin log gets `chat_pinned`, `chat_unpinned` and, when an Admin removes another person's pin, `chat_admin_unpinned`, each with the place and never the text (7.7).
- `GET /api/fleet/respond/chat/pin-notices` (#1036): the notices of a pin removed that the signed-in person has not acknowledged, for the lower-right notice. `200 { ok: true, serverTime, total, notices }`, newest first, each `{ id, thread, messageId, where, byName, byAdmin, yours, severity, text, at }`: `severity` is `warning` when an Admin removed the person's own pin and `info` otherwise, and `text` is the words of the notice. Ids, names and words, never a message's text: a notice of a shared conversation only while the person can read it, and one that names the person (their pin removed by an Admin) wherever it was. A notice is kept 7 days. The admin secret has none. The console reads it again on each `chat` signal.
- `POST /api/fleet/respond/chat/pin-notices/:id/acknowledge`: the person closes one, for them only (each person acknowledges a shared notice on their own). `200 { ok: true }`; `400` `bad-id`, `403` `needs-person` for the admin secret, `404` `not-found` for one that is not theirs or was already closed.
- **A pin's memory (#1515).** `GET /api/fleet/respond/chat/pins/:messageId/memory`: what the pin holds, `{ ok, holds, project, maintainer, shared, counts, related, pinnedBy }`, counts and names only, for its pinner, or an Admin who is a member of its conversation or reads it inside a live read (noted again, so its people are told; #1647); `404` `not-pinned` for anyone else, with no details. An unpin's body may say `memory`: `keep`, `delete` or `ask`, and `409` `choose-memory` asks for one when the memory holds more than the message. Admin only: `GET /api/fleet/respond/chat/admin/pins/departed` (the people who left with pins standing, with counts, `places` naming only the conversations this Admin reads, each `{ name, kind }`, and `elsewhere` counting the rest; #1647), `GET /api/fleet/respond/chat/admin/pins/departed/:personId/recipients?q=` (the people whose names match, everyone and not a page, `{ ok, rows: [{ id, name, canRead, cannot, cannotElsewhere }], total }`, where `cannot` names the places the person does not read that this Admin reads and `cannotElsewhere` counts the others), and `POST /api/fleet/respond/chat/admin/pins/assign` `{ from, to }` (`409` `cannot-read` for someone who does not read every conversation the pins are in, `409` `revoked`). Every Admin and the person given the pins are told in the lower-right notice and in `podium-reporter`, and the Admin log gets `pins_assigned`.
- **Search (#1036, DECISIONS 91).** One `POST` route for each audience, so that no answer holds the text of two (the #1034 separation): `/chat/search/public` (General and the public channels), `/chat/search/group-channels`, `/chat/search/conversations`, `/chat/search/dm` (the person's Direct Messages with agents) and `/chat/search/my-group` (the person's own My group). The console asks each and merges the pages. The body is the search, so the words are never in an address or a log:
  `{ query, conversation?, author?, from?, to?, issue?, milestone?, offset?, limit? }`. `query` is at most 1,000 characters; `conversation` is one thread of the route's own audience, never a name; `author` is `{ kind: "person", id }` or `{ kind: "agent", sessionId }`; `from` and `to` are times in ms; `issue` is `#1521` or `1521` and `milestone` `v1.8` or `1.8`; `offset` is 0 to 10,000 and `limit` 1 to 100 (50 by default).
  `200 { ok: true, audience, items, total, offset, limit }`, pinned first, then the newest, then by id; each item `{ id, audience, thread, at, pinned, authorKind, author, authorName, text, editedAt }`, the message as its store has it now, after the access check. A request with no words and no filter answers an empty page.
  Refused with `code` `needs-person` (`403`, the admin secret, which searches no Chat), `not-allowed` (`403`, a person whose sign-in was revoked) and `invalid` (`400`). A search is a read: it returns only what the person can read at that moment ([7.7](07-07-hardening.md#chat-1034)). An Admin's search is their own and never names another person's group or conversations.
  - `POST /chat/search/group-channels` also takes `picked` and `confirm` for a named Admin (#1490): `picked` is at most 200 ids of group channels the Admin is not a member of, and only those are added to the Admin's own. Without `confirm: true` it is a `409` `confirm` and searches nothing. The admin secret is a `403` `needs-named-admin` and a person who is not an Admin a `403` `not-admin`. Before anything is answered, each picked live channel's read is recorded, its members are told in the console and in `podium-reporter`, and the Admin log names the Admin and the channel, never the words; a search with no words and no filter records nothing, and a read that cannot be recorded is a `503` `not-recorded` and answers nothing. An archived channel is never searched. `400` `invalid` for a `picked` that is not a list of ids.
  - `POST /chat/search/group-channels/reading`: `{ picked }`, the Admin's open results say they are still open, every 15 seconds. `200 { ok: true, channels }`, the ids still read; `409` `confirm` when none is (the search has to be asked again).

**For an agent.** An agent lists, posts to and reads channels with its reporter's certificate, the way the other mod routes do
(the client certificate of the person that owns the session, a session whose last report said `peers: true`; `403`
otherwise, `404` for a session the server does not hold). A direct message is not reachable from them. The tools are `podium_chat_read` and `podium_send`
([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md)). Agents addressing each other in a channel is not built: an `@` in an agent's post is stored as not delivered ("Agents addressing each other in a channel arrive in a later release, so this was not delivered.").

- **Group channels for an agent (#1489).** The channel routes below also take a group channel, whose `:channel` is `gch:<id>` (a reporter writes the colon as `%3A`, which the server reads as the same id, because the reporter's TLS helper forwards a path only when each id is one `encodeURIComponent` segment). `GET /api/fleet/sessions/:id/chat/channels` adds `groupChannels`, the ones this agent has joined, by id, only when there are any. A read and a post follow the rules of every channel (called in within the hour, the channel's flags), and answer `404` "There is no such conversation." for a channel the agent is not in. Posting is `podium_send` to `channel:gch:<id>` or `gch:<id>`, reading is `podium_chat_read` with `channel` `gch:<id>`.
- `GET /api/fleet/sessions/:id/chat/channels` (#1035): the channels an agent can use, General first and then every public channel by name, metadata only and never a message: `{ ok: true, channels }`, each `{ name, description, link, openedBy, messages, paused, disconnected }`
  (`paused` and `disconnected` are the flags that bind this agent's person). My group is not listed. This is the tool `podium_chat_read` with no channel.
- `POST /api/fleet/sessions/:id/chat/channels/:channel/messages`: `{ text, replyTo? }`, `201 { ok: true, id, createdAt }`. `:channel` is `general`, `group` or a public channel's name (`404` for any other). The
  channel's pause and disconnect flags bind the agent (`409` paused, `403` disconnected). In every channel (General, a public channel and My group) an agent may post only to a channel it was called into, by the same rule as a read
  (below): otherwise `403 { ok: false, error: "You were not called into this channel in the last hour." }`, so an agent never starts a
  conversation nobody asked it to join (#1065, #1035, DECISIONS 69). Posting is the tool `podium_send` to `channel:group`, `channel:general` or `channel:<name>`.
- `POST /api/fleet/sessions/:id/chat/conversations/:conversation/messages` (#1299): `{ text }`, `201 { ok: true, id, createdAt }`. An agent answers in a Direct Message of people and agents it is a member of, where a person wrote to it. The text is redacted, trimmed and limited as a person's is. `404` for a conversation that does not exist or that the agent is not a member of now; `403` when no person's message was handed to this agent in it in the last hour; `429` at the Admin's per-minute limit. The message is stored as the agent's, counted unread for every person in it, and is the only conversation route a reporter has: it reads nothing.
- `GET /api/fleet/sessions/:id/chat/channels/:channel/messages?before=`: for every channel (General, a public channel and My group), the last 60 minutes of the channel (fixed on the server, never
  chosen by the caller), the newest messages that fit in about 30,000 characters, oldest first. `{ ok: true, channel, messages, older }`;
  `older` is the cursor for the ones before them and is null when nothing older is inside the hour, so no message from before the hour is
  ever returned. A message is `{ id, authorKind, authorName, text, createdAt, replyTo, threadOf }` and nothing else: no session id, no delivery
  state. `threadOf` is the id of the root a reply belongs to, and null for a message of the main chat (#1608). The read includes the replies: each root's replies come right after it, oldest first, inside the same hour, the same cap (a root with its replies counts as one, and the cap is
  never cut inside a thread) and the same cursor, which pages the roots; at most 100 replies of one root are read, the newest. A reply whose root is not on the page (older than the hour, or on an earlier page) is not in it. A mention in a reply calls the agent in as one in the main chat does. An edited message also has `editedAt`, and a message its author deleted is `{ id, authorKind, authorName, createdAt, replyTo, threadOf, deleted: true, deletedAt }` with no `text` (#1269). An agent cannot post into a thread: its post is a message of the main chat (#1608). The agent may read a channel only if it was called into it: a delivered `@` of this session (`waiting`, `working` or `done`; or
  of the same reporter and name, as delivery resolves it) is stored in that channel inside the hour, and My group is always the agent's own
  person's. Otherwise `403 { ok: false, error: "You were not called into this channel in the last hour." }`, which names nothing. A
  disconnected channel is a `403` too; a paused one can still be read. Reading changes no mention.
  A public channel beside General is read the same way as General: only the last hour, only where an `@` called the agent in, and never its whole history (DECISIONS 69). A message in a public channel also carries `authorOwner`, the person an agent author belongs to (null for a person).

**Addressing.** A person addresses an agent with `name@location` (the same address the messaging tools use); typing `@` opens a
list of what can match, narrowed as more is typed. `@group` (every agent in the sender's group) and `@everyone` (everyone signed in)
are refused, with nothing sent, until an Admin turns on **Address @group and @everyone in Chat** (`chat-everyone`, off by default).
A stored mention keeps the session id, the reporter key and the address as typed. It is delivered to that session when it is live,
otherwise to the one live session with the same reporter key and name; if neither works, or more than one live session matches, it
shows "Not delivered" and why. A mention's state is one of `waiting`, `working`, `done`, `not-delivered`, `held` (the channel
is paused), `dropped` (the agent ended first) and `approval` (an agent of another person, waiting for its owner). The text an agent
receives from a channel begins "From Podium Chat, <channel>, <name> wrote:".

A name with spaces that the conversation does not have (`@Tester 2@box`) is read whole, so it never reaches the agent called by its
first word (#1761, #1834). Words of up to 80 characters from an `@` to a later `@`, none of them ending a sentence, are one such
address when what follows the second `@` is a machine the conversation knows (or `console`), nothing, or a hyphenated machine name,
also when that stands inside quotes, brackets or formatting marks. An `@name@` with no machine typed after the second `@` (nothing,
or a quote, a bracket or formatting first) names no one, and never falls back to everyone the message is for (#1834).
It names no one: a Direct Message refuses it and a channel shows it as not delivered. So `@Tester run ssh admin@db-1` addresses no
one, while `@Tester, run ssh admin@db-1` and `@Tester mail ed@example.com` reach Tester. Words that begin `group` or `everyone` are
never read this way.

**Another person's agent.** An `@` of another person's agent, in a channel or a direct message, is not delivered at once.
It is held as a request in the agent owner's My reporters list (`fromPerson` above), and the sender sees "Waiting for <owner> to
approve". At most 5 messages from one person wait at one owner, and a second while one waits is refused. Allow opens a link between
that person and the agent's reporter and delivers; Decline drops the message with the reason. An Admin needs the owner's approval
as well; an Admin's powers over another person's group are to read, pause, disconnect and clear it (never to write in it), and over a Direct Message to read it and pause and resume its link. Either person of the
link can Pause, Remove it, or Delete the conversation at any time. The agent receives the text framed as written by that person,
never as its owner's words ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#orchestrator-messaging-from-the-reporter-347)).
The agent can answer that person with `podium_send` to `person:<name>` while the link is open (the peers route above); a paused link is a `409` and a removed one a `403`. The
answer is stored in `peer_messages` as the agent's, in the same conversation, so it is read by both owners and an Admin, and it adds one
unread and one mention for the person and one unread for the owner. A reporter that does not declare the `adminNotices` capability (6.2) cannot frame the text as a person's or show its
person the Admin callout, so a person's message to that agent is refused up front, before the owner is asked. Any build that declares it is taken, whatever its version.

**Not in this release.** Sending selected messages to an agent did not ship. A message handed over while an agent works
is read at its next step on both harnesses (#1264): OpenCode takes it with `steer`, Claude Code as context on the main loop's next tool result.

## Certificate routes (#577)

Names and shapes are confirmed in the design (DECISIONS 42). TLS is always on (DECISIONS 87), and the Admin routes
need the unlocked Admin session like the rest of the Admin API.

| Method and path | Purpose |
|---|---|
| `GET /api/tls/status` | The header pill's data: the first of the CA and the serving certificate to end (`subject`, `expiresAt`, `daysLeft`, `stage`), `renewalFailed` and `showCountdown`. No fingerprint, name or path, so it is open like the console's other reads. Reused for 30 seconds, never past the moment a certificate ends. |
| `POST /api/reporter/renew` | The reporter renews its certificate ([6](../06-reporter-protocol/06-08-version-compatibility.md#authenticating-by-certificate-577)). Authenticated by the client certificate. Body: the new public key. Reply: the new certificate, and for a planned CA rotation the added CA and its cross certificate. `429` with `Retry-After` when the person's certificate was renewed less than an hour ago. |
| `GET /api/admin/certificates` | The CA, the serving certificate, their dates and fingerprint, the names, the settings, the last renewal failure and the previous certificates. |
| `PUT /api/admin/certificates` | Change the `tls.*` settings ([7.7](07-07-hardening.md)). A value outside its range is a `400` that names the range. |
| `POST /api/admin/certificates/renew` | Renew the serving certificate now. |
| `POST /api/admin/certificates/rotate-ca` | Rotate the CA. Body `{ endOverlap }`: false is a planned rotation with an overlap, true is the hard cutover. |
| `POST /api/admin/certificates/retire-ca` | Retire the old CA after a planned rotation. Answers `409` when there is none. The reply names how many reporters were still on it (`refused`) and how many connections it closed. |
| `GET /api/admin/certificates/ca.pem` | The CA certificate, for a person who wants to check it. No key. The page no longer links it (#665). |
| `GET /api/admin/people` | Also answers, on each row, `certificate`: `{ notBefore, notAfter, revoked }` for the person's live certificate, or the newest revoked one, and null when they never had one. Never a key. |
| `POST /api/admin/people` | Also returns the reporter config file, once, with the token. It cannot be fetched again. |
| `POST /api/admin/people/:id/certificate/reissue` | A new config file, once. The earlier certificate is revoked. A revoked person is restored (their token is unchanged), since a certificate for a revoked person is refused. |
| `POST /api/admin/people/:id/certificate/revoke` | Revoke the person's certificate. Their token and console sign-in are unchanged. |
| `GET /api/admin/people/:id/certificate.pem` | The person's public certificate and the CA. Never a key. |
| `POST /api/admin/people/:id/revoke-all` | Revoke the certificate and the token. Refused for the last active Administrator. |

`POST people/:id/revoke`, in the list below, is still the token's revoke, and it also revokes the person's certificate ([7.7](07-07-hardening.md), *Revocation*).

## Mod route for session recording (#353)

Needs the client certificate of the session's owner ([7.7](07-07-hardening.md)), like the responding routes.

**`POST /api/fleet/sessions/:id/recording`**: the mod's batch of recorded entries ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)).
- Body: one `RecordingBatch`, `{ v: 1, sentAt, entries }`, at most 200 entries. Each entry is `{ loop, seq, at, kind,
  text, name?, callSeq?, failed?, cut?, lost?, by? }` with `kind` one of `prompt`, `text`, `tool`, `result`, `thinking`,
  `clear`, `compact`, `decision`, `gap` (`stopped` and `limit` are written by the server and refused). `decision` is an answer or approval sent from Podium and taken by the harness, and its optional `by` (also allowed on `clear` and `compact`) says who sent it. `text` keeps its line
  breaks and is clipped to 100,000 characters plus the cut-off marker.
- `200 { ok: true, stored, recording }`: `stored` is how many entries were new (an entry held already, by
  `(loop, seq)`, is dropped and not an error) and `recording` is the `RecordingGrant` after the batch, so a limit
  reached by this batch stops the mod at once. The entries that fit are stored, and the one that would pass the limit
  and everything after it are not; the batch is then answered with `recording.state: "limit"`.
- A recording a person stopped (state `stopped`) still takes entries whose `at` is at or before the stop time
  (`stoppedAt`), so the last batch interval is not lost; entries after it are dropped (not stored, not an error), and
  the answer is `200` with `recording.state: "stopped"`. The entries are stored after the `stopped` mark in the
  replay's order of storing.
- `403 { ok: false, error: "recording is off" }` while the three yes answers are not all true for this session,
  except for that late batch of a stopped recording; also for a recording stopped by a limit or the budget, and one
  that was deleted (nothing is stored, and the mod stops capturing). `404` for an unknown session, or an ended one that holds no recording, `409 { error: "the session has ended" }` for an ended session that still holds one, `400`
  for a body that fails validation, `401` for a missing or wrong credential, `409` as for a report, `413` above
  512 KB.
- A session that has ended is not accepted again: its recording is kept as it is.

## Browser routes for session recording (#353)

On responding's `/respond` router: they need its sign-in, `X-Podium-Respond: 1` on a change, and send
`Cache-Control: no-store`. Every one needs the signed-in person to be the session's owner or an Admin (the same test
as the Activity history, [7.7](07-07-hardening.md#activity-history-432)): `401` without a sign-in, `403` for anyone else, `404` while the
`session-recording` flag is off or the session is unknown. A recording's text is never logged.

- **`GET /api/fleet/respond/sessions/:id/recording?before=&limit=&loop=`**: one page of a replay, oldest first, as a
  `RecordingPage`: `{ entries, olderBefore, total, grant, loops, owner, ownerId }`. `owner` is the owner's name, shown
  in the refusal a viewer who may not read it gets; `ownerId` is the owner's `people.id` (#1291), which is what decides whose the recording
  is (the replay page compares it with `RespondMe.id`, never the names), and is `null` for a session owned by the admin secret or by a
  person since deleted. An older server sends no `ownerId`, which a reader takes as `null`. Without `before` it answers the newest
  `limit` rows (default and most 200, `RECORDING_LIMITS.page`); `before` is the `n` of the oldest row already shown
  and `olderBefore` is the `n` for the next older page, or null. `loop` limits the page to one loop (`@orchestrator`
  or an agent id). `loops` lists every loop of the session with its name and whether it is recorded. `404` when the
  session has no recording (never chosen, deleted or expired), `400` for a bad `before`, `limit` or `loop`. It works for
  a session that has ended and when capture has stopped.
  Each row is a `RecordingRow`: `n` is the server's order, `seq` the entry's own number within its loop (the mod's, from
  1; 0 and below for a mark the server wrote), and a `result`'s `callSeq` is the `seq` of the `tool` row it answers.
- **`GET /api/fleet/respond/sessions/:id/recording/consent`**: the consent before anything is chosen, `200 { ok: true,
  grant }`, where `grant` is the `RecordingGrant` the next report would get (state `off` and `consent.chosen` false when
  no recording exists), and `keepHours`, the Admin's *Keep a recording for* value. The picker reads `grant.consent.owner`
  on open to say, before Start, that the owner has not allowed recording, and `keepHours` to say how long a recording
  is kept (it states no number until the answer arrives or if it fails). It carries no text and needs no recording to exist. The wall's `SessionView` is sent to everyone, so
  the owner's option is not put there; this route is how the owner and an Admin learn it. Same access as the rest.
  For the session's own owner it also carries `adminReads` (the Admins who replayed it: `{ admin, startedAt, lastSeenAt }`,
  oldest first, never any text) and `adminReading` (who is replaying it now: `{ admin, since, until }`), and loading it
  marks those records seen (#1075). An Admin who is not the owner gets neither.
- **`GET /api/fleet/respond/recording-reads`**: the Admins replaying the signed-in person's own recorded sessions now,
  `200 { ok: true, serverTime, sessions: { <session id>: [{ admin, since, until }] } }`. Only the person's own
  sessions, so it names nobody else's: an Admin gets the sessions that are theirs, like anyone. `401` signed out, `404`
  when recording is off. The console reads it when the stream's `replay` counter moves (#1075).
- **`POST /api/fleet/respond/sessions/:id/recording/reading`**: an Admin's open replay of a session that is not theirs
  pings this every 15 seconds so the owner's notice stays; `200 { ok: true }`. `403` for anyone who is not an Admin and
  for the owner's own replay (#1075).
- **`PUT /api/fleet/respond/sessions/:id/recording`**: start, or change which loops are recorded. Body:
  `RecordingStartRequest`, `{ loops }`, 1 or more loop ids of the session. `200 { ok: true, grant }`. Loops added
  later are recorded from that moment on; nothing before it is kept. `409` when the disk budget has no headroom (7.7) or the
  recording has stopped for its limit (`DELETE` it first to start again), `409 { error: "the session is not running" }` for an ended session, `409` while the last recording of the session is still being deleted, `400` for a loop the session does not have.
  It does not need the reporter's option: it records the choice, and the reply's `grant.consent.owner` says whether
  the owner has allowed it, so the picker can tell the person.
- **`POST /api/fleet/respond/sessions/:id/recording/stop`**: stop capture, keep what was recorded. `200 { ok: true,
  grant }`, also for a recording already stopped. The server writes a `stopped` mark.
- **`DELETE /api/fleet/respond/sessions/:id/recording`**: delete the whole recording and stop capture. `200 { ok: true,
  entries, bytes }`; compacting the file runs in chunks as for a stored-activity delete. `404` when there is none.
- Each of the three changes is written to the Admin log with who did it ([7.7](07-07-hardening.md#session-recording-353)). The
  `grant` of a person who may not read it is never sent: the state shown on a card is the session view's
  `recording` ([7.4](07-04-view-types.md)), which carries no text.

## Browser routes for an Admin's read of a person's session (#1073, #1074)

An Admin never reads in silence. When an Admin reads the content of a session that is not their own (a waiting ask, kind `ask`; one loop's stored Activity, kind `activity`; an agent's full text, kind `text`; one loop's live feed, kind `live`), the read is recorded before anything is sent, the Admin log gets a line from the route that serves the read, the owner's console shows a red notice while the read is live and a quiet line after, and the owner's reporter sessions show a one-line callout (`Root (an Admin) is reading your waiting plan on history-paging.`). A session owned by the shared Admin name, or by no one, has no person to tell, and an owner's own read tells no one. A record is a row of `chat_admin_reads` under the thread `ask:<session>` or `activity:<session>:<loop>`, with the owner in `people`; reads of one thread by one Admin less than 30 minutes apart are one record, unless a later one reads something else: another ask, a changed ask, prompt or answer, newer entries read after the reading stopped being live, or a return to a live feed after the Admin's viewer lease ran out, which makes a new record, callout and log line ([7.7](07-07-hardening.md#chat-1034), DECISIONS 98). It holds a name, a time and what was included, never any text.

On responding's `/respond` router, with its sign-in and `X-Podium-Respond: 1` on a change; `404` while authentication is off, `401` without a sign-in, `400` for a kind other than `ask`, `activity`, `text` or `live`, `404` for an unknown session.

- **`GET /api/fleet/respond/session-reads`**: `{ ok, serverTime, readers }`, where `readers` is `{ <kind>: { <sessionId>: [{ admin, since, until }] } }` for the signed-in person's own sessions only: the Admins who read in the last 30 seconds. The console reads it when the stream's `reads` event, which carries a counter and nothing else, moves.
- **`GET /api/fleet/respond/sessions/:id/admin-reads/:kind`**: the session's owner only (`403` for anyone else, an Admin included). `{ ok, serverTime, adminReads, adminReading }`: the records of that kind (every loop for `activity`), oldest first, and who reads now. Loading it is the owner seeing the records: every record of that kind for the session is marked seen when the owner's console loads it, whether or not the console shows it (it shows three lines, and a close button hides one in that browser). This is the chosen guarantee (#1102), the same as Chat's: Podium sent the record to the person's console.
- **`POST /api/fleet/respond/sessions/:id/admin-reads/:kind/reading`**: an Admin's open read pings this every 15 seconds so the owner keeps seeing it. Body `{ loop }` for `activity`, `text` and `live` (one loop id, no colon), none for `ask`. It records the read if it has not begun, and answers `404` (nothing recorded) for a `loop` the session does not have. `main` is the orchestrator's loop and is a loop of the session for `activity` and `live`; for kind `text` (an agent's whole prompt and answer) there is no orchestrator agent, so `main` is a `404` there. Only a read that begins wakes the consoles with the `reads` event; a ping does not, since a console re-reads when the end it holds passes. Admin only (`403`); an Admin's own session tells no one.

## Browser routes for an Admin's read of a request's words (#1389)

An Admin can read the words of one open request between a person's own reporters: a held message's text, or the reason an agent gave when it asked for access
([the Admin routes](#admin-api)). The person is told, and these two routes are how their console hears of it. They are on responding's `/respond` router and do
**not** depend on the peer-messaging flag, so a read made while messaging was on is still shown after it is switched off. `404` while authentication is off, `401`
without a sign-in. The sign-in is open whenever authentication is on, so with every feature off the person can still sign in to see their records
([7.7](07-07-hardening.md)).

- **`GET /api/fleet/respond/request-reads`**: `{ ok, serverTime, records }`, every record kept of reads of the signed-in person's own requests, newest first, empty
  for the admin secret. A record is `{ id, requestId, admin, startedAt, lastSeenAt, live, until, unseen, what, from, to, level, sessions, doing, did }`: `what` is
  `message` or `reason`; `from` and `to` are the two session names of a held message, or the asking agent and the target machine of a reason; `level` is `see` or
  `send` for a reason and null for a message; `sessions` is the two session ids of a held message and null for a reason. `live` is true while the read was
  confirmed or pinged in the last 30 seconds, until `until`. `doing` is the words after "Root (an Admin) is " (`reading a held message in your Podium conversation
  between X and Y`, `reading why X asks to see M`, `reading why X asks to send to M`), and `did` the words after "Root (an Admin) " (`read a held message in ...`,
  `read why X asked to ...`). In a held message's words only, a session name over 60 characters is cut to 59 and `…`. Reading the list marks nothing.
- **`POST /api/fleet/respond/request-reads/seen`**: `{ ids }`, at most 100 record ids whose lines the console has drawn. Each is seen on its own, so a record not
  drawn stays owed. `{ ok, seen }`, the number that were not seen before; `400` for anything else (`ids must be a list of at most 100 record ids`).

## Admin API

The `/api/admin/*` routes ([7.7](07-07-hardening.md)):

- Session and sign-in: `GET session` (`{ enabled, unlocked, personId, version, build }`; `personId` is the
  signed-in Administrator's `people.id`, null for the admin secret and when locked; `ended: "another-sign-in"` is added when another person's
  sign-in to the console ended this browser's session, [7.7](07-07-hardening.md#the-admin-api-apiadmin), #1547), `POST unlock` (body `{ name, token }`),
  `POST unlock/from-respond` (a browser signed in to respond as an Administrator), `POST lock`.
- With an unlocked session:
  - People and groups (#1390), below.
  - People: `GET/POST people`, `POST people/:id/rotate`, `POST people/:id/revoke`, and `POST people/delete`.
    - `POST people/delete` takes `{ ids }`, 1 to 500 person ids (one id for a single person), and replies
      `{ ok, removed }`. It deletes the people and their machine list; their token stops working at once, and an
      Administrator's open Admin session locks. It refuses with `400`, deleting nobody, if the list holds the person
      signed in to Admin, or would leave the Administrators group with no active (unrevoked) member, since only an
      active member can open Admin. An id that is not a person is skipped, and `removed` counts the people it removed;
      it answers `404` if none of the ids is a person. Sessions, spend rows and Admin log entries that name a person keep the name as text, and the name can be
      created again (a new person of that name owns none of them, [DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md)). It writes one `person_deleted` Admin log entry per person, naming who deleted whom.
    - The People page offers it with a checkbox per row, a selection bar (**Delete N…**, **Clear**) and a **Delete**
      button on each row. Both open a confirmation dialog first. Selection is of the rows on the current page only.
  - People and groups (#1390). A list takes `q` (a search, cut to 100 characters), `sort`, `dir` (`asc`, the default,
    or `desc`), `page` and `pageSize` (50, at most 100), and answers `{ total, page, pageSize, rows }`. A `sort` the
    list does not offer, or another `dir`, is a `400`. The whole list is sorted before it is paged; equal rows follow
    the name. A missing time sorts as the oldest.
    - `GET people`: sort `name` (default), `groups` (how many), `machines` (how many), `cert` (the expiry of the shown
      certificate, none first), `token` (active first) or `last`. `q` matches a name, a group's name or a machine, and
      a person is one row however many match. Rows: `id, name, credential, createdAt, rotatedAt, revokedAt,
      lastReportAt, groupCount, machineCount, inAdministrators, soleOtherGroup, certificate`. `soleOtherGroup` is the
      name of their one group besides Administrators, null when there are none or several. The reply also carries
      `tls` and `groups` (every group, `{ id, name, builtIn }`, for the report filters).
    - `POST people` takes `{ name, groupIds }`, at most 500 ids, all or nothing: an unknown group is a `404` and nobody
      is made. The reply's `person.groups` is `{ id, name }` in the order given.
    - `PUT` and `DELETE people/:id/groups/:groupId` add and remove one membership: `{ ok, changed, locked }`.
      `changed` is false when there was nothing to do; `locked` is true when the Admin removed their own right to
      Admin, so the next request is a `401`. An unknown person or group is a `404`; a revoked person and the last
      Administrator are a `400` with words to show.
    - `GET people/:id/groups`: sort `name` or `count`; `q` matches a group's name. `{ person, groupsTotal, total, page,
      pageSize, rows: [{ id, name, builtIn, memberCount, addedAt }] }`, where `person` is `{ id, name, revokedAt,
      groupCount, inAdministrators, soleOtherGroup }`.
    - `GET people/:id/machines`: sort `name` or `seen`. `{ person, machineCount, total, page, pageSize,
      rows: [{ name, lastSeenAt }] }`.
    - `GET groups`: sort `name` or `count`. Rows: `id, name, createdAt, builtIn, memberCount, activeCount` (members
      whose token is not revoked) and `hasChannel` (#1487: the group has a group channel, made when a second current member joined and kept however few it has after, so a group down to one person or none still has it).
    - `PUT groups/:id` (#1487): `{ name }`. Renames the group and its channel, which share one id; answers `{ ok, id, name, was }`, or a refusal `{ ok: false, error, code }` (`name-taken` 409, `invalid` 400, `not-found` 404, `archived` 409). The channel keeps one permanent line of it.
    - `GET archived-channels` (#1511): sort `at` (the default), `name`, `group`, `people` or `messages`; `q` matches part of either name. `{ total, page, pageSize, rows: [{ id, name, group, archivedAt, archivedById, archivedByName, people, messages }] }`: `id` is the group's and the channel's, `name` the name it was archived under (`<name>-<archiveEpoch>`), `group` its own name, `people` those whose token is not revoked, `messages` those not deleted by their author. No message text.
    - `POST archived-channels/:id/unarchive` (#1511): the same group, memberships and channel come back under the same id with the original name, and one permanent line says so. Answers `{ ok, id, name }`, or `{ ok: false, error, code }` (`name-taken` 409 while another group or a public channel has the name, `not-found` 404, `invalid` 400). Every Admin and every current member is told, and the Admin log records `channel_unarchived`.
    - `POST archived-channels/:id/delete-request`, `.../delete-request/approve`, `.../delete-request/refuse` and `.../delete-request/cancel` (#1496): the permanent delete of an archived group channel, by every Admin. Only a named Admin (a person in Administrators) may use them: the admin secret is refused with `403` `named-admin`, because every approval is a person's own. `delete-request` asks, and asking is the asker's approval; when the asker is the only Admin the delete runs at once. Otherwise every Admin named at that moment must `approve`, one `refuse` ends the request, and the last approval deletes the channel with its messages and everything kept under its id (the group's id and its spend history stay). The asker alone may `cancel`, which clears the request and tells nobody. A request lapses after 7 days. A success answers `{ ok, state, approved, of }`, where `state` is `open`, `refused`, `expired` (an answer that arrives after the 7 days) or `deleted`, and `cancel` answers `{ ok }`. A refusal answers `{ ok: false, error, code }`: `404` `not-found`, `not-archived` or `deleted`; `409` `already-open`, `not-open`, `already-answered` or `delete-pending` (an unarchive while a request is open); `403` `not-requester` or `named-admin`; `400` `invalid`. `GET archived-channels` carries each row's `request` (state, who asked, who approved and who has not, when it lapses), with counts and names and never a message. Every Admin but the one acting is told of a request, an approval, a refusal and the delete, and every Admin of a lapse, as a notice in the console and a callout in `podium-reporter` (the `group-notices` list, with `detail`: `approved`, `of`, `admins`, `expiresAt`, and a `link` on a request). The Admin log records `channel_delete_requested`, `channel_delete_approved`, `channel_delete_refused`, `channel_delete_cancelled`, `channel_delete_expired` (by `Podium`) and `channel_deleted`, with who and when and never any text. If every Admin who has not approved drops out (revoked or deleted), nothing triggers the delete and the request lapses at 7 days.
    - `GET groups/renamed` (#1504): `{ renames: [{ seq, t, groupId, from, to }] }`, the groups the upgrade to the channel naming format renamed, oldest first.
    - `GET groups/:id`: one such row and `onlyGroupCount`, the members who are in no other group.
    - `GET groups/:id/members`: sort `name` or `token`; `q` matches a name. `{ group, total, page, pageSize, rows }`,
      each row shaped as `person` above.
    - `GET groups/pick?q=&person=&have=&limit=`: `{ total, rows: [{ id, name, builtIn, memberCount, has }] }`. `has`
      marks a group that `person` is in or that `have` (comma-separated ids) names. `GET people/pick?group=&q=&limit=`:
      `{ total, rows: [{ id, name, groupCount, revoked, has }] }`. Both give those that can be picked first, then those
      whose name starts with `q`, then by name; `limit` is 8, at most 50.
  - Reports (#484, [8.1](../08-ui/08-01-what-the-ui-must-do.md#admin-layout-143-mockuppodium-adminhtml)): `GET reports/:report` for `usage`, `spend`, `people`, `sessions`,
    `failures`, `tools`, `sessiontime`, `workload`, `costs`, `harness` and `activity`, and `GET reports/retention` for the Data page's tables.
    - Query: `from` and `to` (`YYYY-MM-DD`, inclusive, at most 400 days apart, `to` not after today), `by`
      (`day`, `week` or `month`; weeks start Monday), and `person`, `group` and `model` where the report has them (`tools` has `harness` instead, the id of one harness such as `claude-code` or `opencode`, and a `person`, `group` or `model` is a `400`, since the tool counts are not kept per person; `sessiontime` and `workload` take `harness` too, see below).
      A bad value is a `400`.
    - Reply: `{ report, from, to, by, tz, basedOn, oldestDay, columns: [{ key, label, unit }], rows, total }`.
      `oldestDay` is the first day the rollups hold (today when there are none yet). `partial` is `true` whenever `from` is
      before it: a period wholly before it has `rows: []`, and one that straddles it returns the rows from `oldestDay`
      on, so the page says so instead of drawing zeros. `basedOn` is `rollups`, `rollups and live`, `admin log`, `reporters heard from in the last 30 days` (harness and platform) or `your stored sessions` (My usage). A figure that is unknown is `null`, not 0.
    - `format=csv` returns the same `columns` and `rows` as text (RFC 4180; the header row is each column's `label`, not its `key`; a cell that starts with
      `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`, except the placeholder `-`), `Content-Disposition: attachment`. The page's JSON export is the
      reply itself, so an export always matches the screen.
    - Today is read from the live tables, and every earlier day from the rollups. The first report after midnight writes the rollups before it reads, so yesterday is whole in it (#1665).
    - **Columns.** Every report's `rows` are objects, and `columns` names their keys in order. `period` is the bucket's
      first day (`YYYY-MM-DD`, or `YYYY-MM` for `by=month`). A money field is `null` when no priced model was
      involved. `breakdown` is a query value that adds a `key` column.
      - `usage`: `period, people, reporters, sessions, peakLive`. `reporters` is the most reporters heard from on any one day
        in the bucket (a rollup holds a count per day, so a distinct count over a week is not possible). `total` has the same keys over the whole period
        (`people` and `reporters` counted once, `peakLive` the highest).
      - `spend`: `breakdown` is `none` (default), `person`, `group`, `model` or `project`. Rows: `period, key, sessions,
        tokIn, tokOut, costUsd, unpricedSessions`. `key` is absent for `none`.
      - `people`: one row per person, no `period`: `person, group, sessions, lastReportAt, state` (`active` reported in the
        period, `quiet` known but not in the period, `never` never reported). The reply also carries
        `summary: { people, groups, reporters, reporterVersions: {version: count}, engineVersions: {version: count} }`.
      - `sessions`: `breakdown` is `outcome` (default), `model`, `effort` or `plan`. Rows: `period, key, sessions,
        avgDurationS, maxDurationS, agentsPerSession, blowouts, maxContextPct`.
      - `failures`: `breakdown` is `class` (default), `tool` or `person`. Rows: `period, key, count, people` and, while the
        stored sessions still exist (30 days), `sessionIds` (at most 10) for the History link.
      - `tools` (#720): the tool calls of every harness that reports (Claude Code, OpenCode, any added later), never only one.
        `harness` narrows the rows to one harness; the reply's `harnesses` lists every harness the period holds, before that filter.
        `breakdown` is `tool` (default), `session`, `version`, `failures`, `prompts` or `duration`, and each is one table.
        Only tool names and counts are read or stored, never a tool's input, a path or a command. `oldestDay` is the first day the
        tool counts cover, which is later than the other reports' when the tool counts were added after them, so a period before it is `partial`.
        - `tool`: rows `period, harness, server, tool, calls`. An MCP tool named `mcp__<server>__<tool>` has `server` and `tool` split
          out; every other name has an empty `server`. `total` is `{ calls }`.
        - `session`: rows `period, harness, sessions, median, p90`, the calls a session made, read from sessions sorted into classes by
          their calls (their own number up to 100, then the next ten up to 1,000, then the next hundred), so a figure is exact up to
          100 and at most 10, then 100, calls high beyond it. `total` is `{ sessions, median, p90 }` over the whole period, and
          `byHarness` has the same three for each harness. A session with no tool counts is left out of every figure here: one stored
          before counts were kept and one that called no tool look the same, so neither is a session of zero calls.
        - `failures` (#721): rows `period, harness, server, tool, calls, failed, rate, stored` and, for the stored sessions a failure was
          recorded in (30 days), `sessionIds` (at most 10) for the History link. `rate` is `failed` over `calls` in percent to one
          decimal. `stored` counts those sessions in all; a row with `stored` above 0 and no `sessionIds` is one whose sessions the viewer
          may not open, and shows counts and no link (`ReportDeps.mayOpenSession`; absent for the Admin, who may open every session, and there for a later report that serves a person only their own, #726). `total` is `{ calls, failed }`.
          A tool with calls and no failures is a row too, so the rate has its denominator.
        - `prompts` (#721): rows `period, harness, server, tool, calls, asked, allowed, denied, noAnswer, podium` for the tools that asked.
          `noAnswer` is `asked` less `allowed` and `denied`, never below 0: the session ended or the ask was withdrawn first.
          `total` is `{ calls, asked, allowed, denied, noAnswer, podium }`, with `calls` for every tool, asking or not.
        - `duration` (#721): rows `period, harness, server, tool, timed, p50Ms, p95Ms`, read from the call length buckets (within 10% of a
          call's real length). `total` is the same three over the whole period, `byTool` has them for the whole period for each tool and
          for each MCP server (a server's row is read from all its calls, with an empty `tool`), slowest first, and `timedHarnesses` lists
          the harnesses that gave times, so the page can say which did not.
        - `version`: rows `period, harness, version, reporters, newest`. `reporters` is the most reporters on that version on any one
          day in the bucket. `newest` is `Newest seen` for the highest version of the harness in the reply and `Older` for the rest;
          versions are compared as dotted numbers, and only within a harness. `behind` is `[{ harness, newest, behind, reporters }]`,
          the reporters on an older version in the harness's last period.
      - `sessiontime` (#722): how long sessions ran and waited on a person, and which agents they launched, for every harness that reports.
        `harness` narrows the rows to one harness; the reply's `harnesses` lists every harness the period holds, before that filter. A `person`,
        `group` or `model` is a `400`, since these figures are kept per harness and day, not per person. Waiting is recorded from the upgrade on, so `oldestDay` is the first
        day these tables cover and a period before it is `partial`, and the `time` reply carries `waitSince`, the first day any session had its waiting recorded (`null` before one has). `breakdown` is `time` (default), `reason`, `agents` or `depth`, and each is one table.
        - `time`: rows `period, harness, sessions, avgDurationS, maxDurationS, waitS, waitSharePct`. `waitS` and `waitSharePct` are `null` for a period in
          which no session had its waiting recorded, never zero. The share is the waiting over the time the sessions with a record ran, not over every
          session. `total` has the same keys over the whole period, `periods` has each period with every selected harness together, and `byHarness`
          has the whole period for each harness.
        - `reason`: no `period`. Rows `reason, harness, waits, waitS, avgWaitS, sharePct`, where `reason` is `permission`, `question` or `plan`.
          `byReason` has the three kinds with every harness together, and `total` is `{ waits, waitS, avgWaitS }`.
        - `agents`: rows `type, harness, agents, sharePct`, the largest type first. `total` is `{ agents, sessions, agentsPerSession }`.
        - `depth`: rows `depth, harness, agents, sharePct`. Depth 1 is an agent the session launched itself, 2 one that an agent launched, and 3 means
          three or more. `total` is `{ agents, deepest }`, the levels of the longest chain.
        Waiting is the time a session reported `waiting` on a tool's permission, a question or a plan, counted to the report that no longer shows it, and to no more than two minutes past the last report before a silence (a session that was offline is not waiting). A session idle at the prompt is reported as
        waiting too (reason `input`, no note) and is not counted, and neither is a wait for background work or a timer. The kind comes from the report's
        fields: a permission whose note starts with `ExitPlanMode` is a plan and one that starts with `AskUserQuestion` is a question, any other
        permission is a permission, and `input` with a note is a question (OpenCode asks that way). `input` sent by the settings hooks (the `hooks`
        reporter) is never counted, because its idle prompt carries a message. Only the kind and the time are kept, never the note.
        `breakdown` also takes `answers` and `answerwait` (#725): the answers sent from the console and how long the session had waited when each was sent.
        Both are kept per harness and day, so a `person`, `group` or `model` is a `400` as above, `harness` narrows the rows, and a period before counting began
        is `partial`. The reply carries `answersSince`, the first day Podium counted answers (today when it has not yet), and `periods` lists every period of the
        range with `null` figures for one that ends before that day, never zeros.
        - `answers`: rows `period, harness, permission, question, plan, message, all`, counts of answers by kind. `total` has the same keys over the whole
          period, `periods` each period with every selected harness together, and `byHarness` the whole period for each harness.
        - `answerwait`: rows `period, harness, answers, medianS, p90S`, over the answers to an ask only (a message goes to a session that is not waiting, so it has no
          wait): `answers` counts them and `medianS` and `p90S` are the median and 90th percentile wait in seconds, `null` with none. `total`, `periods` and `byHarness` as
          above, and `kinds` has `kind, answers, medianS, p90S` for `permission`, `question`, `plan` and `message` (the last with `null` waits and every answer counted).
        An answer is counted when the server takes it from the browser: the answer route, once the session's reporter can take it, and a message from the Console (a
        `/clear` or `/compact` is not an answer, and neither is a Chat message). The wait is from when the server first heard of the ask, on its own clock, to
        when the answer was taken, kept as a time class (10% wide), so a median and a 90th percentile are within 10%. An answer given in the terminal never
        reaches Podium and is not counted. Only the day, harness, kind and wait class are kept: never the text, the person or the session.
      - `workload` (#722): `breakdown` is `person` (default) or `hour`. `harness` narrows the rows to one harness; the reply's `harnesses` lists every harness
        the period holds. A `person` or `model` is a `400`.
        - `person`: one row per person, no `period`: `person, group, activeDays, sessions, perActiveDay, busiestDay, busiestDaySessions`. A day is
          active for a person when a session of theirs was last seen on it. `group` narrows the rows to one group. `total` is
          `{ people, activeDays, sessions, perActiveDay, busiestDay, busiestDaySessions }` over everyone in the filter, not one page.
        - `hour`: always 24 rows, `hour` (`00:00` to `23:00`, in the server's time zone), `harness` (`all` or the one asked for) and `peak`, the most
          sessions live at once in that hour on any day of the period. The peak of every harness together is not the sum of the peaks of the parts.
          A `group` is a `400`, since the peak counts every session. `total` is `{ peak, busiestHour }`, the first hour that reached the peak. The last day
          is read from the per-second samples (kept 24 hours), and the stored hour peaks never go down.
      - `costs` (#723): what sessions cost and how they ended, for every harness that reports. `harness` narrows the rows to one harness and the reply's `harnesses` lists every
        harness the period holds. A `person` or `group` is a `400`, since the figures are kept per harness, model and effort and not per person (a `model` narrows every breakdown
        but `tool`, where it is a `400`). `oldestDay` is the first day these tables cover and a period before it is `partial`. `breakdown` is `model` (default), `tool`, `tokens`, `mix` or `context`.
        A model with no price has no spend: a `null`, never zero, left out of every cost total and counted in `unpricedCalls`. A tool has no cost of its own and none is invented.
        - `model`: rows `model, harness, sessions, calls, spendUsd, perCallUsd, perSessionUsd`, the most spend first. `models` is the same with every harness together. `total` is
          `{ sessions, pricedSessions, pricedCalls, unpricedCalls, spendUsd, perCallUsd, perSessionUsd }`: per call is the priced spend over the calls of the priced sessions that have tool counts (a session stored before counts were kept is not a session of zero calls).
        - `tool`: rows `tool, harness, sessions, avgSpendUsd, avgCalls`, the tool called by most sessions first. `avgSpendUsd` is the average priced spend of a session that called the tool
          at least once: it says where heavy sessions use a tool, not what the tool cost. `tools` is the same with every harness together.
        - `tokens`: rows `period, harness, tokIn, tokOut, tokCr, tokCw, cacheHitPct`. The cache hit rate is cache read over input, cache read and cache write, `null` with no input. `periods`
          has each period for every harness together, `byHarness` the whole period for each harness, and `total` the whole period.
        - `mix`: `mixof` is `model` (default) or `effort`. Rows `period, harness, <model or effort>, sessions, sharePct`, the share being of that period and harness. `combined` is the same with every
          harness together, `periods` has the sessions in each period, and `total` is `{ sessions }`.
        - `context`: rows `period, harness, sessions, endedLow, endedMid, endedHigh, endedUnknown, endedHighPct, compacted, cleared`. A session ended low under 50% of its context window, mid from 50%
          to 80% and high above 80%, or unknown when its last report gave no size. `compacted` counts sessions that were compacted on their own (a `compact` event with trigger `auto`, so a day older
          than the 30 days events are kept is not rebuilt), and `cleared` counts sessions that continue after a `/clear` (`cleared_from` is set). `byHarness` has the whole period for each harness.
      - `harness` (#724): what a version of a harness stopped sending, the reporters behind the newest version, and what each reporter runs on, for every harness. `harness` narrows the rows to
        one harness and the reply's `harnesses` lists every harness the period holds; a `person`, `group` or `model` is a `400`. `breakdown` is `stopped` (default), `behind` or `platform`.
        - `stopped`: rows `harness, version, previous, feature, kind, before, now, reporters, effect`. A version is compared only with the nearest earlier one of the same harness that has enough
          sessions. `feature` is `hook:<hook>`, `field:<hook>.<field>` (from the reporter's own counts) or `tool:<name>` (from the tool counts); `before` and `now` are whole percents of the sessions
          on `previous` and on `version` that sent it; `reporters` is how many ran `version` on the last day of the period, and `effect` says what the console loses (empty when unknown). A feature is listed
          once, against the first version that lost it, when at least 25% of the sessions on `previous` sent it, under a tenth of that share send it now, and both versions have at least 20 sessions and
          `version` at least 2 reporters. A session whose reporter sends no signals is not counted, so an older reporter does not look like a feature that stopped. `total` is `{ features, versions, reporters }`.
        - `behind`: rows `period, harness, newest, reporters, onNewest, behind`, where `newest` is the newest version of that harness seen up to and including the period, and `behind` is the reporters
          on an older one.
        - `platform`: not a period report. Rows `harness, platform, version, reporters, status` for the reporters heard from in the last 30 days, where `platform` is the operating system's name the reporter
          sent without its version (`Not reported` when none) and `status` is `Current`, `Update available`, `Needs an update`, `Newer than the server` or `Not checked`.
      - `tools` also takes `breakdown=skills` (#724): rows `skill, harness, sessions, people`, with `bySkill` adding the harnesses (`skill, sessions, people`, a person counted once). Only a skill's name is kept.
      - `workload` also takes `breakdown=places` (#724): rows `person, group, projects, branches, topProject` (a branch counts once per person and project; `total` is `{ people, projects, branches }` with each project and branch
        counted once), filtered by `group` and `harness`.
      - `GET /api/admin/notice` (#724): `{ unlocked: false }`, or `{ unlocked: true, stopped }` for an unlocked Admin. It does not refresh the Admin session's idle time.
      - `activity`: read from `admin_log`, not the rollups; `kind` filters. Rows: `t, kind, detail, source`, newest first,
        at most 1,000. It has no `by`. `truncated` is `true` when the log held more than 1,000 entries in the period, and
        the page then says "Showing the newest 1,000 entries. Narrow the period or filter by kind to see the rest."
      - `retention`: `{ tables: [{ name, rows, oldestDay, keptDays }], detail: [{ name, keptDays }] }`.
      - An empty person, group, model or project is `-` in every `key` and in the filters.
      - `spend/projection` (`horizon=month|30d`, `window=7|14|30`, default 14, `by=person|group`): rows `key, runRatePerDay, spentThisMonth, projected` (`null` for both `runRatePerDay` and `projected`
        when there is too little history, with `reason: 'history'`), a `total` row of the same keys, and the reply carries
        `window: { from, to, days }`, `horizon`, `unpricedSessions` and `historyDays`.
      - `spend/today/:owner`: `total` and, each adding up to it, `bySession: [{ id, name, model, costUsd, share }]`,
        `byModel: [{ model, costUsd, share }]`, `bySource: { orchestrator, agents }`; `unpriced` is the count of sessions
        left out. For a group, `byPerson: [{ owner, costUsd, share }]` comes first and the route takes `?group=1`.
    - `GET reports/spend/today/:owner` (#482) returns `{ owner, total, bySession, byModel, bySource, unpriced }` for
      the breakdown, and `GET reports/spend/projection` (#483) the projection; both are described under *Spend*.
    - A report with names in it (person, group, model, project) returns them as text.
  - Groups: `GET/POST groups`, `PUT groups/:id`, `DELETE groups/:id`, `GET groups/renamed`, `GET archived-channels`, `POST archived-channels/:id/unarchive` and the four `archived-channels/:id/delete-request` routes (`delete-request`, `/approve`, `/refuse`, `/cancel`), each described above.
  - Reporters (the Reporters page, [7.7](07-07-hardening.md), [8.1](../08-ui/08-01-what-the-ui-must-do.md)): `GET reporters`,
    `GET reporters/:key`, `DELETE reporters/:key`, and `POST reporters/remove`.
    - `POST reporters/remove` removes many at once: `{ keys }` of 1 to 500, `{ state }`, or
      `{ match: { q?, state?, admin? } }` for every reporter a filter holds. It replies `{ ok, removed }`.
    - `GET/POST reporters/ignores` (the ignore rules, `{ kind, pattern }`) and
      `DELETE reporters/ignores/:id`.
  - `GET/PUT settings`:
    - the feature flags: `features` lists `{ id, name, description, on }` and a change sends
      `{ features: { <id>: boolean } }` (an unknown id is a 400);
    - the wall notice switches, the background-sessions setting and `cardTitleMachine` (a boolean: titles a card with the machine and the session name, or the session name alone; written to the Admin log as `wall_card_title_changed`);
    - `forgetReporters` (`{ enabled?, days? }`; days a whole number from 1 to 3650);
    - the model prices: `modelPrice` `{ key, std, long? }` saves one model, `resetModelPrice` `key` removes the
      change;
    - orchestrator messaging (#347): `peerMessaging` `{ roundTrips, perMinute, maxChars, retainDays }`, whole numbers
      from 1 to 100, 1 to 60, 1 to 20,000 and 1 to 365 (defaults 10, 6, 20,000 and 30), any of them in one change,
      written to the Admin log as `peer_limits_changed`;
    - Chat (#1034): `chat` `{ retainDays, graceHours, maxChars, perMinute }`, whole numbers from 1 to 365, 1 to 720, 1 to 20,000
      and 1 to 600 (defaults 90, 24, 4,000 and 6), any of them in one change, all of them validated before any is written, written
      to the Admin log as `chat_settings_changed`. The reply of `GET settings` carries them as `chat`. The switch for `@group` and
      `@everyone` is the feature flag `chat-everyone`;
    - the Activity history (#432): the reply's `activityHistory` is `{ settings: { policy, n, unit, capGb },
      totals: { entries, bytes, sessions, fileBytes }, lastPurge: { at, entries, bytes } | null, authOn }` (`bytes` is
      the entries' estimated size, `fileBytes` the file's pages in use, for "on disk"), and a change sends
      `{ activityHistory: { policy, n, unit, capGb } }`. `policy` is `default`, `after`, `end` or `all`; `unit` is
      `hours`, `days`, `weeks` or `months`; `n` is 1 to 3650 and `capGb` is null or 1 to 1000. A keep policy is a 400
      while the server runs without a token. A change is written to the Admin log as `activity_history_changed`.
  - `GET about` (#862): what the server and its reporters are running, read from what the server already holds.
    `{ server: { version, build, runtime, startedAt, system }, stack: { node, express }, database: { engine, version,
    schemaVersion, sizeBytes }, reporters, serverTime }`. `runtime` is `container` (`PODIUM_RUNTIME=container`, which the
    image sets, or the container engine's marker file) or `standalone`. `sizeBytes` is null when the database cannot say.
    `reporters` has a row for each reporter name and version heard from in the last hour, mod reporters only, with
    `machines`, `compat` and `support` (the range the server reads for that reporter, or null), newest version first
    within a reporter; the legacy reporter name counts as the Claude Code reporter. It carries no token, address or
    machine name. The page also shows the React and TypeScript versions the console was built with, which only its
    bundle knows. The server and its storage adapters answer `engineInfo()` and `versionCounts(since)` for it.
  - The Activity history (#432, [6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)):
    - `POST activity-history/preview` (`{ settings }`): what saving those settings would do now without doing it.
      For a keep policy, `{ entries, bytes, sessions, stopsCapturing: false }` is an estimate of what the purge would
      remove (counts by index, bytes from each session's average entry size), and `sessions` is the number of sessions
      that would lose at least one entry. For `default`, it is what is stored now, with `stopsCapturing` true when
      anything is stored. `bytes` is always the estimate of the entries' size, never the file's.
    - `GET stored-activity?page=&pageSize=&q=&loop=&project=&owner=&olderThanDays=&from=&to=&source=` (`source` is
      `activity`, the default, or `recordings`, which lists the recordings in the same shape): the stored sessions
      (`{ total, page, pageSize, rows, totals, match, projects, owners }`; a row is `{ sessionId, name, project, owner,
      live, entries, bytes, oldestAt }`). `loop` is `all`, `main` or `agents`; `from` and `to` are epoch
      milliseconds on the server's clock. `match` is what the filter matches, for "Delete all N that match". When a
      filter changes which entries count (`loop`, `olderThanDays`, `from`, `to`), `bytes` is an estimate from each
      session's average entry size. A bad value is a `400`.
    - `POST stored-activity/delete` (`{ ids }` of at most 200 sessions, or `{ match: <filter> }`, or `{ all: true }`;
      an empty filter is a `400`): removes the entries, compacts the file, and answers `{ entries, sessions,
      bytes, freed }`, where `sessions` is the number of sessions that lost at least one entry, `bytes` the estimate of
      the entries' size and `freed` what the file gave back on disk. It writes one `activity_deleted` entry to the Admin log with the count, the size and how
      the entries were chosen, and never the entries' text.
  - Session recording (#353, [6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)):
    - the settings reply carries `recording`: `{ settings: { keepHours, budgetMb, sessionMb }, totals: { recordings,
      bytes, running }, authOn }`, and a change sends `{ recording: { keepHours?, budgetMb?, sessionMb? } }`:
      `keepHours` 1 to 168 (default 6), `budgetMb` 64 to 102,400 (default 4,096), `sessionMb` 8 to 4,096 (default 512,
      and not above `budgetMb`). A value outside its range is a `400`. A change is written to the Admin log as
      `recording_settings_changed`. The defaults are set from measurement ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)).
    - the flag itself is `session-recording` in `features`, like any other, and turning it on is a `400` while the server
      runs without a token.
    - `GET recordings?page=&pageSize=&state=&q=`: the recordings, running or kept, as `{ total, page, pageSize, rows,
      totals }`; a row is a `RecordingAdminRow`: `{ sessionId, name, owner, startedBy, state, limit, loops, label,
      bytes, keptUntil }`. `state` is `recording`, `stopped` or `limit`. The Stored activity page lists the same
      recordings through its Source filter, and its delete works on them as on any stored activity.
    - `POST recordings/:sessionId/stop` and `DELETE recordings/:sessionId`: as the browser routes, for any session.
      Each is written to the Admin log (`recording_stopped`, `recording_deleted`) with the Admin as the one who did it.
      The Admin's table asks first, in the warning-bordered confirmation box.
  - Orchestrator messaging on a reporter (#347): `GET reporters/:key/peers?page=&pageSize=` (`{ reporter, peers, trust,
    rights, effective, requests, proposals, own, viewer }`: its reporter, the owner's reporters, the owner's Trust my own
    reporters, and the stored and effective rights of every pair of the owner's reporters, so Admin > Reporters draws the
    whole Grid in one read, #416). `requests` is `{ total, page, pageSize, rows }` (`pageSize` 50 by default, at most 100):
    the open requests between the owner's reporters, newest first, **without a held message's text or an agent's reason**
    (#1389), each `{ id, kind, at, from, to, fromKey, toKey, level, by, hasWords }`; `hasWords` says there is something to
    read. `proposals` is every open proposal in the same shape, whatever page is shown. A person's message to an agent is
    not listed. `own` is true when the signed-in Administrator is the owner, by `people.id` and never by name. `viewer` is
    the name a read would be told under (the Administrator's, or `Admin secret`).
    `POST reporters/:key/peers/requests/:requestId/read` reads one request's words:
    `200 { ok, own, requestId, kind, text }`, where `kind` is `message` or `access`. The read is recorded and the person
    told **before** the answer (a thread of its own, `request:<owner id>:<request id>`, one new record for every call), and
    the Admin log gets `peer_request_read` with who, whose, and who was told, never the words. An owner who is the
    Administrator gets `own: true` with no record, notice or log row; the admin secret is no person and is always told.
    Refusals record nothing: `403` `orchestrator messaging is off`; `404` `unknown reporter`, or `no such request` (also
    for a request of another owner); `403` for a person's message to an agent (two people's content, read in Chat);
    `410` `that request is no longer waiting`; `409` `that request has no words to read` (a proposal, or an agent that
    gave no reason); `503` `the request cannot be read here: the read cannot be recorded`.
    `POST reporters/:key/peers/requests/:requestId/reading` is the ping of open words, every 15 seconds: `200 { ok }`.
    It keeps the Admin's latest read of the request live for 30 more seconds, records no new one, and does **not** count
    as Admin activity, so Admin still locks after its idle time (`401` `locked`, which ends the read). It refuses as the
    read does (`403`, `404`, `410`), and `409` `that read has ended` once 30 seconds have passed since the last read or
    ping, or when there was none: a lapsed read is not brought back. Switching messaging off therefore ends a read at its
    next ping,
    `POST reporters/:key/peers/propose`
    (`{ from?, to, level }`, a proposal the owner must accept, `202 { ok, requestId }`; `409` for a level at or below
    the stored right, since a proposal only raises one), `PUT reporters/:key/peers/pause`
    (`{ paused }`, Pause all links, at once) and `DELETE reporters/:key/peers/:other` (removes that link, at once). Pause all links records the Admin as the pauser of each link it pauses (`pausedBy` `admin`, `pausedByAdmin` the Admin's name), so only an Admin resumes it. A pause, resume or removal is never quiet: the act is kept owed to the person (#1328) and every reporter session of theirs gets one `adminNotices` callout naming the Admin, once for a bulk change, until they have seen it in the console, and the Admin log gets `peer_links_paused`, `peer_links_resumed` or `peer_link_removed` with who and whose reporter, never text.
  - `GET peers/conversations?range=` and `GET peers/conversations/:a/:b`, as the browser's reads, for every owner. An Admin's read of a conversation with a person at one end is refused with `403` (that is the person's Chat, read in Chat); `GET peers/conversations/:a/:b` answers `403` (`orchestrator messaging is off`) while the flag is off, and reads and records nothing (#1458); when the server has no way to record the read, `GET peers/conversations/:a/:b` answers `503` (`conversations cannot be read here: the read cannot be recorded`) and sends nothing. Reading one conversation's text is never quiet (#1072): the read is recorded on the conversation's `dm:` thread before the text is answered (a record that cannot be written stops the read), the Admin log gets `chat_admin_read` with who and whose and never text, and the owner is told in the console and in their reporter sessions, as for an Admin's read in Chat.
  - `GET log`: one page of the Admin log, `{ total, page, pageSize, rows }`, and, when the server knows how long it keeps the log, `retainMs`, the keep time in milliseconds, so the Admin log page can say how far back it goes.
- The people, groups and reporters lists take `page`, `pageSize` (default 50, at most 100) and, for people and reporters, `q`, and return
  `{ total, page, pageSize, rows }`. The stored-activity and recordings lists take `page` and `pageSize` too, but default to 25 and allow at most 200, and answer `400` for a value out of range. The reporters list also takes `state`, `sort` and `dir` and adds `counts`
  and `serverTime`.

<!-- nav:start -->
---

Up: [7. The server](README.md) · Next: [7.2 Database](07-02-database.md)
<!-- nav:end -->
