---
title: "13.11 Interfaces"
description: "The names the brain's issues share: routes for reporters, people and Admins, the live event, error codes, store and index interfaces."
group: "Reference"
section: "13.11"
order: 11
---

# 13.11 Interfaces

Two people cutting issues from this section must get the same names, so they are fixed here. Request and response shapes are
defined with the types in `plugin/core/protocol.ts` and the server's view types, which the first issue that adds a route
writes. Every route follows the conventions of [7.1](../07-server/07-01-endpoints.md).

## 13.11 Reporter routes

Under `/api/fleet/sessions/:id/brain`, on the reporter port with the person's client certificate and no token, for a live session
that has a person behind it. Every route is listed in `plugin/core/tls/routes.mjs`. A refusal is
`{ ok: false, error, code }` with `error` in words the model can be shown.

| Route | Tool or use |
|---|---|
| `GET /status` | What the session may do with the brain now: `{ ok: true, mode, access, projectMemoryCount }` with `mode` `sync` or `memory`, `access` `read` or `readwrite` (what its person allowed, #1401) and `projectMemoryCount` the number of memories of the session's project its person may read (`null` with no project or when not a member, never 0; a count and never a memory), or a refusal with the `code` `brain-off` or `no-person` (#1395). Every other route below is refused the same way before it does anything |
| `GET /load` | The session start of `memory` mode (#1430, [13.12](13-12-memory-mode.md)): `{ ok: true, mode, project, items, total, importAsked? }`; `importAsked` (#1411) is set while the person has asked this reporter to list its memory files once, and the reporter then uploads the list with `POST /sync/uploads` (`kind: import`), which ends the ask. Only the uploads route takes a call from a reporter in `memory` mode, only for an `import` list and only while it is asked. `items` are summaries (no body) of the person's own memories of the session's project, their Global ones, and the project's memories when the person is a member, leaving out any hidden by flags, pinned first and then by weight, at most 200; `total` is how many the person may read, so the reporter can say how many it left out of its own 25 KB. `mode` `sync` returns no items. One `session-load` entry in the memory log holds the ids and no text. The reporter cuts the list and frames it as information |
| `POST /shown` | What the reporter served from its offline copy (#1406, [13.12](13-12-memory-mode.md)): `{ notes: [{ id, session, at, projectId, ids }] }`, at most 500 notes, each with the ids of project memories (a memory id and nothing else, never a text). The server records them as shown to that session under that project, for the notes of the caller's own sessions and of a project the caller is a member of now, and leaves the rest out (a memory that is another project's or a person's own, a note older than a day). It answers `{ ok: true, taken, kept }`, where `kept` lists the `id` of each note for a session the server does not hold yet, which the reporter keeps and sends again; a body that is not a list of notes is `invalid`. The reporter sends them when it is back in contact and drops each one that is not in `kept` |
| `POST /search` | `podium_brain_search` (a `POST`, so that no query term is in a URL or a log). Each item carries `writtenBy` (`kind`, `name`) and, beside `supersededBy` (ids), `supersededByNames` in the same order (#1401) |
| `GET /tags` | `podium_brain_tags` |
| `GET /memories/:memoryId` | `podium_brain_get` |
| `GET /memories/:memoryId/resources/:resourceId` | `podium_brain_resource` |
| `POST /memories` and `PUT /memories/:memoryId` | `podium_brain_save`. A personal memory only; `PUT` on a project memory is a maintainer's act of the agent with the permission (the body of `POST /requests` for an update), `not-a-maintainer` for any other (#1404) |
| `DELETE /memories/:memoryId?version=` | `podium_brain_delete`: moves the memory to the trash, from the version named. Deleting one already there answers as the first delete did. A project memory is removed only by a maintainer's agent with the permission (#1404) |
| `POST /memories/:memoryId/checked` | `podium_brain_checked` |
| `POST /memories/:memoryId/vote` | `podium_brain_vote` |
| `POST /memories/:memoryId/flag` | `podium_brain_flag`, with an optional `reason` of text (500 characters at most, `invalid`; a secret is `secret-found` and flags nothing). The reason is checked and not stored (#1401) |
| `DELETE /memories/:memoryId/flag` | A maintainer's agent with the permission clears every flag of a project memory, and the agent of its owner those of a personal one (#1404). `not-a-maintainer` for any other. The flags stay in the memory log |
| `GET /requests?state=&q=&sort=&dir=&page=&pageSize=` and `GET /requests/:requestId` | `podium_brain_requests`: the requests of the session's project and one with its proposed text, the text it was made from, the current text, its `warnings`, `canDecide` and the reason it cannot be approved (#1404). `state` is `pending` (the default), `decided` or `all`; `sort` is `sent`, `memory`, `from`, `kind`, `state`, `decided`, `decidedBy` or `madeFrom`. A maintainer's agent with the permission only (`not-a-maintainer`), a reporter at Read is `read-only`, a directory with no project `no-project`. A request of another project is `not-found` |
| `POST /requests` | `podium_brain_request`: `{ action: add \| update \| remove \| link, memoryId?, version, type?, name?, description?, body?, tags?, resources?, sourceMemory?, targetMemory?, linkKind?, reason? }`. A member's agent sends a request (`201 { ok, applied: false, request, warnings }`), bound to the `version` it names, which must be current (`stale-request`, `409`); a copy of a personal memory is `action: add` with `sourceMemory`. A maintainer's agent with the permission makes the change at once instead (`{ ok, applied: true, memoryId, version, edgeId, changed }`), logged with the agent and the person. The project is the session's own, never an argument |
| `POST /requests/:requestId/decide` | `podium_brain_approve`: `{ outcome: approve \| reject, reason?, version? }`. A rejection needs `reason`, 10 to 200 characters (`invalid` otherwise), an approval has none; `version` is the one the request was made from, and another is `stale-request`. A request that is out of date applies nothing, ends `stale` and answers `409 stale-request` with the request. Never a request from any session of the agent's own person (`own-request`); `not-a-maintainer` without the permission |
| `POST /requests/:requestId/withdraw` | A sender takes back their own open request; another's is `not-found` |
| `GET /load` | The summaries for session start in `memory` mode, and the offline copy |
| `POST /sync/plan` | The first step of a sync ([13.5](13-05-sync-with-local-memory-files.md)), from `podium_brain_sync` and at session start (#1408). `{ harness, folderId, lastChange, includeGlobal, folder: { exists, readable, managedFiles, label?, missing? }, adopted?, entries: [{ memoryId, baseVersion, hash }], files: [{ file, name, hash }], released, upload? }` answers `{ ok, status: ok \| paused, direction: pull \| both, change, pause, notices, entries, upload, settings?, adopt? }`; each entry is one outcome (`nothing`, `write`, `delete`, `push`, `merge`, `conflict`, `drop` or `import-needed`) with its `reason`, and `held` when it waits for the person. The direction is the person's, and `pull` for a reporter at Read; the reporter never states it. Since #1411 the plan also lists the folder for its person: `folder.label` is what the console calls it (never a path), and `folder.missing` the ids of the reporter's other folders of the harness whose paths are gone, which the console offers to re-link. `settings` is what the person chose for the folder (`includeGlobal`, `pinnedOnly` and the project `projectId` that decided the set); where they chose, it wins over the `includeGlobal` the reporter sent, and the reporter keeps it. `adopt` is a folder id whose state this folder takes over because the person re-linked it: the answer then plans nothing (`entries` is empty), the reporter copies that folder's entries, released files and last change, and plans again with `adopted` naming it, which ends the re-link. A reporter or server from before #1411 sends and reads none of these, and a sync goes on as before. The types are in `plugin/core/brainSync.ts`. `brain-off` when the direction is off or the mode is `memory`, `no-project` for a folder with no project and Include Global off |
| `GET /sync/versions/:versionId` | A version of one of the person's own memories, a trashed one included, for a merge's base or the text of a `write`; an `open` of the memory in the memory log. Another person's, a project's and one that is not there are `not-found` |
| `POST /sync/push` | `{ memoryId, version, mergedFrom?, record }`: a compare-and-swap over `version` (`version-mismatch`, `409`, when the memory is at another one); a merge sends the server's current version as `version` and the base the local edit was made from as `mergedFrom`, so the new version has two parents. With `memoryId: null` it makes a new personal memory (`global` for a Global one). `secret-found` when a text holds a secret. `read-only` at Read and `brain-off` in pull |
| `POST /sync/conflicts` | `{ harness, folderId, memoryId, base, record }`: the local side of a file that changed on both sides, kept on a side branch with one open conflict for the mirror; the memory is unchanged. Answers `{ conflictId, made, serverVersion, sideVersion }`, and the reporter reads `sideVersion` for the ids the server gave its new resources, to hash its untouched file as the side is hashed. `read-only` at Read and `brain-off` in pull |
| `POST /sync/uploads` | `{ harness, folderId, kind: import \| pause, files: [{ name, memoryId?, scan?, content? }] }`: the list of a first or a paused sync, which a reporter at Read may send too. A file with no `content` gets its memory's own text, or a stub when it has a `scan` result. `name` is for the person to read; an approval of a file with no `memoryId` is matched to the plan's file by the hash of its `content`. `secret-found` names the file's place and the pattern. The text is the person's own data and is read by no one else |
| `POST /sync/confirm` | `{ harness, folderId, entries: [{ memoryId, version }], dropped, trashed: [{ memoryId, version }], upload? }`: the mirrors' new bases, the mirrors to end, and the memories to move to the trash from the version the file was at (the server does it, logs a `delete`, and counts it). More than 3 in one sync, or more than 10 in a rolling day, is `paused` (`409`) until every one is a file of the `upload` the person approved. A `trashed` list is `read-only` at Read and `brain-off` in pull |
| `GET /review/queue` and `POST /review/proposals` | the review tools |

## 13.11 Console routes for a person

On responding's browser router, `/api/fleet/respond/brain`, with its sign-in and `X-Podium-Respond: 1` on a change, and
`Cache-Control: no-store`. Each acts on the signed-in person's own memories, or on the memories of a project they are a member of, as 13.3 allows.

| Route | Does |
|---|---|
| `GET /memories`, `GET /memories/:id`, `PUT /memories/:id`, `DELETE /memories/:id` | A project memory is changed and removed by its maintainer at once (`stale-request` for an old `version`), `not-a-maintainer` for a member; a project memory that flags hid is `404` to a member and listed for a maintainer with `flaggers` and `hidden` (#1404). List with filters (`project` an id or `global`, `kind`, `type`, `tag`) and a sort (`changed`, `created`, `used`, `weight`), paged; read, edit, trash (#1402). The list gives no body. A memory's page also gives `flags` (how many different people flagged it, a count for every reader), `flagsToHide` and, for a maintainer of its project only, `flaggedBy` (`personId`, `person`, `at`; names and times, never a reason) (#1404). A project the person is not a member of is `403 not-a-member`, for an Admin too, whose read goes through Admin > Memories (#1403); an Admin who is a member reads as a maintainer, which `projectReads.note` logs and tells no one. Another person's memory is `404 not-found` for everyone. The admin secret is `403 admin-read-needs-notice`. `GET /trash` is Recently deleted. A memory an Admin deleted carries `trashReason`, the words the Admin typed, in the list, the trash and the memory's page (#1584) |
| `GET /overview` | The first look of My memories (#1402): each project of the person's with how many of their own memories and how many project memories it holds, the Global count and how many are in Recently deleted. Counts only |
| `POST /memories/search` | The list's search, with its words, filters and cursor in the body (a `POST`, so that no query term is in a URL or a log). It sends the header every `POST` here sends and changes nothing. What it covers is in [13.8](13-08-the-console.md) |
| `POST /memories/:id/restore`, `/checked`, `/pin`, `/move`, `/vote`, `/copy`, `/submit` | The actions of 13.8. Each edit or delete sends the version seen. `/pin` takes `{ pinned }` and `/move` takes `{ project }` (a project the person is a member of, or `null` for Global); both are the person's own memories only (#1402) |
| `GET /projects/:projectId` | A project's page (#1404): `you` (`member`, `maintainer`, `actsAsMaintainer`, `admin`, `canAsk`, `canDecide`), `maintainers` (`count`, `names`), `noMaintainer`, `requests` (`pending`, `mine`), `held` (a count of the memories flags hold back from the members, no name), `limits.flagsToHide` (how many different people flagging hide a project memory, for the dialogs that say so), `ask` (the person's own: `state` `none`, `waiting` with `waitingFor` `a maintainer` or `a decision from the maintainers`, or `ended` with `howEnded`) and, for a maintainer and an Admin, `openAsks`. A person who is not a member and no Admin is `403 not-a-member`; an Admin who is not a member reads names and counts only |
| `GET /projects/:projectId/requests?state=&mine=&q=&sort=&dir=&page=&pageSize=` | The Requests page: a maintainer's list of every request of the project (pending or decided, `mine=1` for their own), a member's of their own, paged 25, 50 or 100, sorted and searched by the memory's name and a person's. A row has `name` (kept after the text is gone), `requester`, `requestedByAgentName` (the agent that sent it for the person), `mine`, `action`, `state`, `stale` (an open request whose memory moved), `baseVersion`, `requestReason` (null for an Admin who is not a member: the sender's own words are in the detail, which tells the sender; for that Admin an add request's `name` is "a new memory" too, in the row, the search and the sort, and the proposed name is in the detail only), `decisionReason`, `decidedBy` (always the person), `decidedByName`, `decidedByAgentName` (the agent that decided for them), `baseVersionNumber` and `currentVersionNumber` (the ordinals of the version it was made from and of the memory's now, as the console says "Version N", the first being 1; null for an add that names no memory) and `warnings` as counts, never the text. An Admin who is not a member gets `409 confirm` naming the maintainers and the project (`project: { id, name }`; the project's log does the same), then, with `confirm=1`, a `readOnly` list: it is recorded before it is answered (`503 not-recorded` when it cannot be), the maintainers are told while it is open and `POST /projects/:id/reading` with `{ what: "requests" }` keeps it live. An Admin who is a member is a maintainer: logged, no one told |
| `GET /requests/:id` | One request: `request`, `proposed` (its text), `base` (the text it was made from, for an update, a remove and a link, whenever the memory has moved since or is gone), `current` (the version and text now), `warnings` (`kind` address or path, a short `value`, `line`, `field`), `canDecide`, `readOnly`, `reasons.approve` (`out-of-date`, `not-a-member`, `not-a-maintainer`, `read-only`, `own-request` or null) and `deciders` (the panel of who can decide it: `[{ personId, person, agent, may, why }]`, each maintainer as the person (`agent` null) and then as each of their reporters' agents (`agent` the machine's name), `why` in words when they may not, and an Admin who reads without being a member last, as reading only; one rule answers it for a decision and for the panel, and it holds names only). The sender and the maintainers read it; the same `confirm` for an Admin who is not a member; any other is `404 not-found`, as one that is gone. An Admin who is not a member who opens one (after `confirm=1`) also tells its sender, who is not the Admin: recorded before the answer (`503 not-recorded` when it cannot be) on the sender's `pmr:` thread, so the sender's console shows the red notice "<Admin> (an Admin) is reading your memories." while it is live (`GET /brain/admin-reads`, `live`, `ended`) and each reporter session shows it as an `adminNotices` callout the model never sees; `POST /projects/:id/reading` with `{ what: "requests", requestId }` keeps it live. The Admin log has one `memory_read` line, "<Admin> opened a request of <person>’s", with no text. An Admin who is a member tells no sender |
| `POST /projects/:projectId/requests` | A member sends a request: the body of the reporter's `POST /requests`; `201 { ok, request, warnings }`. A person who is not a member is `403 not-a-member`, an Admin who is not a member too, with no question asked. The sender and the maintainers are told |
| `POST /projects/:projectId/requests/warnings` | The same body; answers `{ warnings, stale }` and changes nothing, so the form can warn before it sends |
| `POST /requests/:id/decide`, `/withdraw` and `/seen` | A decision as the reporter's `decide`: a maintainer decides, a person decides a request from their own agent, an Admin who is not a member is `403 not-a-maintainer`; `/withdraw` is the sender's, `/seen` records once that the sender opened an outcome and closes its notice |
| `POST /projects/:projectId/memories` | A maintainer adds a project memory at once, or a copy of their own memory (`sourceMemory`), logged; an Admin who is a member too (an Admin log line). `not-a-maintainer` for any other |
| `POST /projects/:projectId/ask`, `DELETE /projects/:projectId/ask` and `GET /projects/:projectId/asks` | A member asks to maintain the project, whether or not it has maintainers, and withdraws the ask (#1404). Every Admin is told, with a link to appoint, and so are the maintainers when there are any; the asker is told once. `already-asked` and `already-maintainer` are `409`. `asks` lists who waits, for the maintainers and the Admins |
| `GET /projects/:projectId/flagged` | A maintainer's list of the project's memories that flags have touched: `name`, `flaggers` (how many different people), `hidden` and `flaggedBy` (`personId`, `person`, `at`; names and times, never a reason). Members see a count on the project's page and nothing of who. Clearing the flags is a `change` line of the memory in the project's log |
| `GET /project-notices` | The lower-right notices of requests, flags and asks the person is owed (#1404): `head`, `rest`, `text`, `kind`, `severity` (`info` or `warning`), `projectId`, `project` and a `link` (`label`, `page`, `projectId`, `requestId` or `memoryId`). Every notice is stored, so a restart loses none, and is owed 30 days. The outcome of a request is acknowledged when its sender opens it (`/seen`); the notices of a request that waits, of an ask and of a flag are taken back when it is decided, the ask ends or the flags are cleared; a confirmation (flags cleared, an ask ended by another's appointment) stays its 30 days. A reporter callout keeps being shown while the notice is owed. Words only (a memory's name, never its text); the X hides a notice in that browser and acknowledges nothing |
| `GET /projects/:id/record` | The record of one project for its maintainers (#1433), newest first and paged (`page`, `pageSize`): its access changes, the touches of its project memories (never a memory's text, a person's own memory or a memory search) and its join, read and leave alerts, and `asks`, the ask history as in the project's log (`askPage`, `askPageSize`). An alert line has its words (`text`) and says whether it is still shown as an alert (`active`: 30 days from `t`); its line stays for good. Maintainers only: anyone else, an Admin who is not a maintainer included, is refused with `not-a-maintainer`, and the admin secret with `admin-read-needs-notice` |
| `GET /access-notices`, `GET /group-channel-reads`, `POST /group-channel-reads/seen`, `POST /project-reads/seen` | The signed-in person's lower-right notices (#1433): the notices of changes to who can read a project and the join, read and leave alerts they are owed, and the Admin reads of the group channels they are in (Critical while live, then Info until closed). Words, names and times, never a memory ([7.1](../07-server/07-01-endpoints.md)) |
| `GET /admin-reads`, `POST /admin-reads/seen` | The signed-in person's notices of what Admins did to their own memories (#1403): the Admins reading now (Critical while live, Info after), and the Admin deletes and purges they are owed (Critical until closed). Words, an Admin, a time and the reason typed, never a memory. `seen` names the notice by its thread, Admin and start (`bad-read` when it does not) |
| `POST /projects/:id/reading` | An Admin's open read of a project's log pings this every 15 seconds so the maintainers keep seeing that it is being read (#1433). It records nothing new: a read that was never made is not kept alive. `200 { ok: true }`; `403` `not-an-admin` for a person who is not an Admin, `403` `admin-read-needs-notice` for the admin secret, `400` for a bad id |
| `GET /memories/:id/log`, `GET /projects/:id/log`, `GET /log` | The memory log of a memory, of a project, and of the signed-in person's own memories, newest first and paged (`page`, `pageSize`) (#1427). A project's log gives how many memories a session was loaded with or a search returned, and not which; that count can include personal memories of the reader, which is accepted because it is a count only. The log answers `asks` as well (#1404): the project's ask history, newest first, paged by `askPage` and `askPageSize`, each `{ person, personId, askedAt, endedAt, outcome, madeWhenNoMaintainer }` with `outcome` `asked`, `appointed`, `other-appointed` or `withdrawn`, names and times only. A named Admin who is not a maintainer of the project reads it as a told read (#1433): the read is recorded before it is answered (`503` `not-recorded` when it cannot be), and the maintainers are told, in the console and in `podium-reporter`; with no maintainer the members and the other Admins are. An Admin who is a member is a maintainer: the read is in the Admin log and tells no one. `POST /projects/:id/reading` keeps an Admin's open read live (every 15 seconds, `403` for a person who is not an Admin). Another person's personal memory is `404 not-found` for everyone, an Admin included, so the answer does not say whether the memory exists |
| `GET /queries?session=&page=&pageSize=` | The person's own stored queries, newest first and paged (25, 50 or 100), of every session or, with `session`, of one: `text`, `t`, `sessionId`, `projectId`, `ms`, `memories` (`id`, `name` of those that came back and are still readable) and `gone` (how many are not). `owner-only`: the store reads by the signed-in person's own id, a `session` that is not theirs is `403 not-owner` (an Admin who is not its owner and any other person) and an unknown one `404 not-found`, each with no text; the admin secret is `403 admin-read-needs-notice`. Nothing is read, so no one is told (#1428) |
| `POST /memories/:id/offers` | Offer a memory to one member |
| `GET /trash` | Recently deleted |
| `GET /memories/:id/versions`, `GET /memories/:id/versions/:versionId` | The history and one version |
| `POST /memories/:id/flag`, `DELETE /memories/:id/flag`, `DELETE /memories/:id/vote`, `POST /memories/:id/seen-merge` | Flag, clear a flag, withdraw a vote, dismiss a merge notice |
| `POST /edges`, `DELETE /edges/:id` | `supersedes` and `related` |
| `GET /offers`, `GET /offers/sent`, `POST /offers/:id/accept`, `/decline`, `/block`, `DELETE /offers/:id`, `DELETE /blocks/:personId` | The inbox, what was sent, withdrawal and unblocking |
| `GET /conflicts`, `POST /conflicts/:id/resolve`, `POST /duplicates/:id/resolve` | Conflicts and possible duplicates |
| `GET /imports`, `POST /imports/:id/approve`, `POST /pauses/:id/approve` | A dry run, a paused sync and their approval |
| `POST /folders/:id/relink` | A folder that moved |
| `GET /projects`, `PUT /projects/:id` | The person's projects, and a rename by a member. Only the name shown changes, and a person who is not a member is refused with 403. The admin secret has no projects of its own and is refused |
| `GET /projects/access/:reporterKey`, `PUT /projects/access/:reporterKey`, `DELETE /projects/access/:reporterKey` | The directory rules of one of the person's own reporters and the folders that still need one, a rule set by `directory` and `name` in the body, and a rule removed by `?directory=` (#1396). A reporter that is not the person's is a 404 |
| `DELETE /review/runs/:id` | End a run |
| `GET /access`, `PUT /access/:reporterKey`, `PUT /access/:reporterKey/agents/:projectId` | The Admin's switch, the person's reporters with the machine's option, the mode they chose, whether the brain is on and what sessions do now (`GET`); `mode` (`sync` or `memory`, which also turns the brain on) or `on` (true or false, which keeps the mode chosen) and `access` (`read` or `readwrite`, `read` until chosen; it turns nothing on and may be sent alone, #1401) in the body (`PUT`), each reporter of `GET` carrying `access` and `canWrite` (the brain works for it and its person chose `readwrite`, which the Maintainer tab depends on); and, for a maintainer of the project only, `allow` in the body to give or take back the permission for that reporter's agents to act as maintainer (#1395). A reporter that is not the person's is a 404, and the admin secret has no reporters of its own. `syncDirection` (`off`, `pull` or `both`, `off` until the person sets it, #1408) is read in each reporter of `GET` and set in the body of `PUT`, alone or with the others; the folders come with the console's side of the sync |
| `GET /sync/imports`, `POST /sync/imports/:id/approve`, `DELETE /sync/imports/:id` | The person's waiting first and paused sync lists (#1411): each file's name, scan result, type, title, description and size and no body, with the machine and the day the list is purged. `approve` takes `{ all: true }` or `{ positions: [...] }`, approves only files with no secret found and answers how many. `DELETE` throws the list away. Another person's list is `not-found`. |
| `GET /sync/folders`, `PUT /sync/folders`, `POST /sync/folders/relink` | The Folders tab of a machine (#1411): every folder the person's reporters planned a sync for, with `label`, `files`, `state` (`moved`, `first`, `paused`, `noproject` or `ok`), the project (`projectName`, and `named` when the person chose it), `includeGlobal`, `pinnedOnly`, `lastSynced`, the size of the index for everything and for the pinned ones, and for a folder that moved the folders of the same machine it may be re-linked to (`relinkTo`); with the person's projects. `PUT` takes `{ reporterKey, harness, folderId, projectId?, includeGlobal?, pinnedOnly? }` (a project the person is not a member of is `not-a-member`, `projectId: null` clears it); `relink` takes `{ reporterKey, harness, folderId, to }` and moves the mirrors, conflicts and waiting lists of the old folder to `to`, which takes its choices (`invalid` when `to` syncs already). |
| `GET /sync/merges`, `POST /sync/merges/seen` | The memories a sync merged by itself whose current version is still the merged one, and the person looking at one (`{ memoryId }`), which ends its notice (#1411). |
| `PUT /sync/import-ask` | `{ reporterKey, ask }`: the person asks a machine in memory mode to list its memory files once, or takes the ask back (#1411, [13.12](13-12-memory-mode.md)). `brain-off` when memory mode is not on for the machine. |
| `GET /sync/conflicts`, `GET /sync/conflicts/:id`, `POST /sync/conflicts/:id/resolve` | The person's open conflicts (#1411). One answers `base` (null once purged), `server`, `local`, the merge `draft` of `plugin/core/brainMerge.ts`, `clean` and the conflicting `fields`. `resolve` takes `{ choice: 'server' }`, `{ choice: 'local' }` or `{ choice: 'merged', content }`, which is checked as any save is (limits and the secret scan, `secret-found`). A settled conflict is `not-found`. |
| `PUT /settings` | Reviewer |
| `POST /review/runs`, `GET /review/proposals`, `POST /review/proposals/:id` | A review |

## 13.11 Admin routes

Under `/api/admin/brain`, behind the Admin unlock, with the same-origin `Origin` and `X-Podium-Admin: 1` on a change. Each write
is recorded with `audit()`, and each read of a person's content is in the Admin read registry.

| Route | Does |
|---|---|
| `GET /settings`, `PUT /settings` | The settings of 13.8 (#1403): the Brain flag (`on`, which is the feature flag of Admin > Settings), the weight amounts and the limits (`GET`, the saved limits over the defaults), and a change of the weight amounts, the limits or both (`PUT`, with `weights` and `limits`, each limit a whole number from 1 to its top). Both answers carry `ranges`, `{ min: 1, max }` for each of the thirteen limits, so a page never repeats the tops. A refused change saves neither. A limit change writes `brain_limits_changed` to the Admin log, as a weight change writes `brain_weights_changed` (#1584) |
| `GET /projects`, `POST /projects`, `PUT /projects/:id`, `DELETE /projects/:id` | Projects: names and counts. A project with memories is not deleted |
| `GET /access-alerts` | The record line of each join, read and leave alert (#1433), of one project (`?project=`) or of all, newest first and paged, with its words and whether it is still shown. Names, counts and times, never a memory |
| `GET /projects/pick`, `GET /projects/changes`, `GET /projects/:id` | A short list to pick a project from, the record of changes of access (groups assigned or removed, maintainers appointed or removed, with who made each) and one project |
| `GET /projects/:id/groups`, `PUT /projects/:id/groups/:groupId`, `DELETE /projects/:id/groups/:groupId` | The groups a project is assigned to, and assigning or taking one off |
| `GET /projects/:id/maintainers`, `GET /projects/:id/maintainers/pick`, `PUT /projects/:id/maintainers/:personId`, `DELETE /projects/:id/maintainers/:personId` | The maintainers, the members who can be appointed, and appointing or ending an appointment. Only a member can be appointed |
| `PUT /projects/:id/names`, `DELETE /projects/:id/names/:name` | Add a repository name (`name` in the body), move one to this project from another (`name` and `move: true`), and remove one. A name that belongs to another project is refused with 409, and so is removing or moving a project's last name |
| `GET /projects/:id/memories`, `GET /memories/:id`, `GET /memories/:id/log`, `DELETE /memories/:id` | Told reads for a non-member or a personal memory (`409 confirm` first, which names who will be told and what they will see, until the request carries `confirm=1`), and a told delete with a `reason`. An Admin who is a member of the project acts as its maintainer: no confirmation, no notice, an Admin log line (#1403) |
| `GET /projects/:id/log` | A project's log; confirmed and told for a non-member (#1403) |
| `POST /projects/:id/reading`, `POST /people/:personId/reading` | An open read pings every 15 seconds. A project's names what is open in `what` (`log`, `memory-log` or `memories`) (#1403) |
| `POST /purge/:id` | Purge an exposed secret at once, with a `reason`, logged and told as that. The page of the purged memory gives the typed `reason` and, apart from it, the store's `code` (`secret`) (#1584) |
| `GET /people` | Counts only |
| `GET /people/:personId/memories` | A told read, confirmed first, sorted by `changed`, `created` or `state` and by `dir` only, with no search or filter |
| `GET /record` | Every read, delete and purge on record: who, whose, when and the words, with the reason an Admin typed and never any text; `show` is `all`, `reads` or `deletes` (#1403) |
| `POST`, `PUT`, `PATCH` on a memory path | Refused with `admin-no-edit`: an Admin never adds, updates or edits |

## 13.11 The live event

`brain`, with `{ rev, scope: 'personal' | 'project' }` and nothing else ([13.8](13-08-the-console.md)).

## 13.11 Codes

The `code` of a refusal, with its status:

| `code` | Status | When |
|---|---|---|
| `brain-off` | 403 | The Admin flag, the machine's option or the console mode is off (#1395); for a route of the sync, also the person's sync direction being off, the mode being `memory`, or an upload sent while the direction is `pull` (#1408). A session whose option this server has not heard since it started is refused too, until its next report |
| `read-only` | 403 | `podium_brain_save`, `podium_brain_delete`, `podium_brain_checked`, `podium_brain_vote`, `podium_brain_flag` or a request tool from a reporter its person set to Read in My reporters (#1401), and giving an agent the maintainer's permission while its reporter is set to Read (#1404). The words say that searching and opening still work and that the person can choose Read and write. A refused call counts against no limit |
| `not-an-admin` | 403 | `POST /projects/:id/reading` by a person who is not an Admin: only an Admin reads a project that is not their own |
| `not-a-maintainer` | 403 | A maintainer's act by someone who is not one, or an agent without permission; a decision of a request by an Admin who is not a member |
| `admin-read-needs-notice` | 403 | The admin secret reading what a person or a project's maintainers are owed a notice of: it names no Admin to tell them of, so a named Admin reads instead |
| `not-recorded` | 503 | An Admin's read of a project that could not be recorded, so it was not made |
| `sign-in-required` | 401 | A person's own memory notices asked for without a sign-in (#1403) |
| `admin-secret-has-no-person` | 403 | The admin secret asking for a person's own memory notices: it has no memories of its own (#1403) |
| `bad-read` | 400 | Closing a memory notice with a body that does not name one (#1403) |
| `own-request` | 403 | An agent deciding a request from its own person |
| `stale-request` | 409 | A request whose version is no longer current: one sent from an old version, a maintainer's change from one, and an approval of a request whose memory moved, which applies nothing |
| `links-by-link-request` | 400 | `links` (not empty) on an add or an update of a project memory, in a request, a maintainer's change in the console or a maintainer's agent. A project memory is linked only by a `link` request, so the list is refused and nothing is changed (#1404) |
| `already-asked`, `already-maintainer` | 409 | An ask to maintain a project by a person who has one open, or who is a maintainer already (#1404) |
| `no-project` | 422 | A save that needs a project, from a directory that has none; a sync plan of a folder with no project when Include Global is off |
| `not-a-member` | 403 | A request or an offer in a project the person is not a member of; an Admin pinning a message in a conversation they are not one of the people of (Chat pins, #1036) |
| `invalid` | 400 | A field or tag breaks its rule, or a flag that must be true or false is not (the group channel pause and disconnect routes, #1489); a Chat search field, a `picked` list, or a pin page, size or strip limit out of its range (#1036) |
| `stale-proposal` | 409 | A proposal against a version that has changed |
| `conflict-open` | 409 | An action that an open conflict blocks |
| `paused` | 409 | A sync waiting for the person's approval: a confirm that would trash more than a sync may without being asked |
| `pinned` | 409 | A trash of a memory that a Chat pin holds: unpin the message first (#1515) |
| `not-yours` | 403 | A change to a personal memory another member pinned and shared in a conversation: only its owner changes it (#1515) |
| `choose-project` | 400 | A pin in General, a public channel or a group channel with no project and no Just me (#1515) |
| `choose-memory` | 409 | An unpin, with no choice, of a memory that holds more than the message: keep or delete (#1515) |
| `cannot-read`, `revoked` | 409 | An Admin's assignment of a departed person's pins to someone who does not read every conversation they are in, or whose access is revoked (#1515) |
| `no-person` | 403 | The session has no person behind it |
| `reporter-too-old`, `server-too-old` | 403 | The reporter is outside the three-version window, below it or above it |
| `not-found` | 404 | No such memory, or one the reader may not read; also no such group or archived channel (Admin groups and channels, #1487, #1511); no such message to pin in that conversation, and no such pin notice of the person's to acknowledge (#1036) |
| `version-mismatch` | 409 | A save, delete or push whose version is not the current one |
| `no-run` | 403 | A review tool with no run for this session |
| `secret-found` | 422 | Any part of a memory matched a secret pattern, named without its text; a Chat pin of a message that looks like it holds one pins nothing (#1515) |
| `over-limit` | 422 | A write over a limit, which is named |
| `rate-limited` | 429 | With `Retry-After` |
| `indexing` | 503 | The index is building, with `Retry-After` |
| `name-taken` | 409 | A project name or a repository name that another project has, with the `owner` project; also a group name another group or a public channel has, on a rename or an unarchive (#1487, #1511) |
| `archived` | 409 | A rename of a group that is archived (deleted), until it is unarchived (Admin renaming a group, #1487) |
| `named-admin` | 403 | The admin secret on a permanent delete of an archived channel, which needs a named Admin (#1496) |
| `not-requester` | 403 | Cancelling a delete request that another Admin asked (#1496) |
| `already-open` | 409 | A delete request for a channel that already has one open (#1496) |
| `not-open` | 409 | An approval or a refusal when no delete request is open (#1496) |
| `already-answered` | 409 | An Admin who already approved the open delete request (#1496) |
| `delete-pending` | 409 | An unarchive while a delete request is open (#1496) |
| `not-archived` | 404 | A delete request for a group channel that is not archived (#1496) |
| `deleted` | 404 | A group channel that was permanently deleted (#1496) |
| `confirm` | 409 | An Admin's read of a group channel they are not in, without the confirmed warning (#1490); an Admin's read of a person's memories, or of a project's memories, log or requests when not a member, without `confirm=1` (#1403, #1404); an Admin's search of group channels they picked, without `confirm: true`, and its 15-second ping once none of its reads is live (#1036) |
| `admin-no-edit` | 403 | An Admin's add, update or edit of a memory (#1403) |
| `trashed` | 409 | A delete of a memory that is already in Recently deleted (#1403) |
| `needs-named-admin` | 403 | The admin secret reading or searching group channels, which names no one a member could be told about (#1490) |
| `not-recorded` | 503 | An Admin's read of a group channel that could not be recorded, so it was not made (#1490); likewise an Admin's search of group channels, which then searches nothing (#1036) |
| `needs-person` | 403 | The admin secret pinning, unpinning, searching Chat or acknowledging a pin notice: it has no person and no conversations of its own (#1036) |
| `not-allowed` | 403 | A Chat search by a person whose token is not active (#1036) |
| `not-admin` | 403 | A Chat search that picks group channels the person is not a member of, by a person who is not an Admin (#1036) |
| `not-yours` | 403 | Unpinning a pin someone else placed, by a person who is not an Admin (#1036) |
| `not-pinned` | 404 | Unpinning a message that is not pinned in that conversation (#1036) |
| `not-reading` | 409 | An Admin who is not one of a conversation's people unpinning, or reading the pins, outside a live read of it (#1036) |
| `pinned` | 409 | Deleting a pinned message: it is unpinned first (#1036) |
| `deleted` | 409 | Pinning a message that was deleted (#1036) |
| `bad-id` | 400 | Acknowledging a pin notice with an id that is not a whole number (#1036) |
| `last-name` | 409 | Removing or moving the only repository name of a project |
| `holds-memories` | 409 | Deleting a project that holds memories, counting Recently deleted |
| `admin-maintainer` | 409 | Ending the appointment of an Admin who is a member, because they are a maintainer already |

## 13.11 Code interfaces

| Name | Where | Is |
|---|---|---|
| `BrainStore` | `server/src/storage/types.ts` | The store of memories and everything of [13.9](13-09-storage-limits-and-retention.md), reached through `Storage`, with a `contract.ts` case for each method |
| `MemoryIndex` | `server/src/brain/` | The search index of [13.4](13-04-search-and-weight.md), with `indexContract.ts` |
| `MemoryFormat` | `plugin/core/` (the interface), `plugin/<harness>/` (each harness's format) | A harness's local file format ([13.5](13-05-sync-with-local-memory-files.md)): the interface and the shared merge are in `plugin/core/`, and each harness supplies its format |

An offer to someone who blocked the sender is accepted by the route and goes nowhere, so the block is not revealed. A sort of the
console's list by weight is answered from the index, which holds the faded weight, so no adapter does time arithmetic in SQL.

Route and type names may change during review. After the first issue that adds one is merged, a change goes through this page.

## Related

- [13.7 The reporter's tools](13-07-the-reporters-tools.md)
- [7.1 Endpoints](../07-server/07-01-endpoints.md)

<!-- nav:start -->
---

Previous: [13.10 Open questions](13-10-open-questions.md) · Up: [13. The brain](README.md) · Next: [13.12 The brain as the harness's memory](13-12-memory-mode.md)
<!-- nav:end -->
