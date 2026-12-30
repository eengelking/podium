---
title: "Other server parts"
description: "The smaller server parts that have no page of their own, such as model prices."
group: "Project internals"
order: 18
---

# Other server parts

- **Model prices.** `pricing.ts` holds the built-in price per model family (per million tokens, dated by
  `PRICES_AS_OF`). `modelPrices.ts` keeps the Admin's overrides and custom models (at most 100) under the
  `model_prices` settings key. `Fleet` prices every session and agent through `Pricing`, so a change on
  Admin > Model prices reaches every cost figure (DECISIONS 23).
- **Wall notices.** `wallSettings.ts` defines the notices (today, `background-sessions`) and the setting behind
  them. `POST /api/fleet/notices/:id/close` and `PUT /api/fleet/wall/background-sessions` change only how the
  wall looks, so they take no token. `Console.tsx` raises them on every page and `components/NoticeCorner.tsx` draws them in the console's lower-right corner, with the other notices (#1506, #1547, DECISIONS 22). The same corner carries the notices of a group channel (`GroupNotices.tsx`, which `Console.tsx` mounts once, over `groupNoticeRoutes.ts` and `groupNotices.ts`): a membership change, an archive or unarchive, and the request to delete an archived channel permanently. They run at the severities `info`, `warning` and `critical`. A member's has **Acknowledge** and no X, the notice to the person removed has only the X, and each stays until the person dismisses it.
- **Release check.** `updateCheck.ts` asks GitHub for the latest release once a day (`startUpdateCheck`, started in
  `index.ts`) and keeps the answer in memory. `Fleet.wallView()` adds it to `StateBody.wall.update` unless it is not
  newer than the server, the `update-check` flag is off, or the notice was closed for that release
  (`wall_update_dismissed`, set by `POST /api/fleet/update-notice/close`). The notice is built in `Wall.tsx` and is
  not an entry in `NOTICES`, because closing it hides one release, not the notice (SPEC 6.8).
- **Compatibility.** `compat.ts` holds `REPORTER_SUPPORT`, the reporter versions this server reads, one range per
  `reporter.name` (#852), so a reporter outside its own range gets the warning and another on the machine does not;
  a name with no entry is not checked. Only `major.minor` is compared. A mod outside its range gets a version note on its card and a toast in the mod
  (DECISIONS 18). `build.ts` names the server's own build and, for a nightly, its day (`server/build.json`, which `podiumctl build` writes and the image holds) for the footers, Admin > About
  and the report reply; the mod finds its own with `plugin/core/build.ts` and sends them as `reporter.build` and `reporter.nightly` (SPEC 6.8, Builds). `plugin/core/versionLabel.ts` puts a version, a build and a day together into the one label a person is shown (DECISIONS 84).
- **The brain's version window.** `brainWindow.ts` judges a reporter's version against `releaseLines.ts`, the ordered list
  of release lines, which starts at 1.8, the floor (SPEC 13.7, DECISIONS 84). It is a pure function that returns the refusal a
  brain route answers with, or null. The gate of the reporter's brain routes calls it with the version the session last
  reported (`brainRoutes.ts`, #1398). `checkReporter` and `REPORTER_SUPPORT` are separate and still only warn.
  `scripts/versions.test.ts` holds the list's shape and that it ends at the line of `package.json`'s version.
- **The brain's reporter routes (#1398).** `brainRoutes.ts` holds the gate (the person's certificate, their live session,
  the switches, the version window and 60 calls a minute per session) with `status`, `search`, `tags`, `vote`, `flag`,
  `sync/*` (`brainSyncRoutes.ts` over `brainSync.ts`, #1408: `plan`, `versions/:id`, `push`, `conflicts`, `uploads` and `confirm`; `brain/syncPlan.ts` is the plan, a pure function of what the reporter sees and what the store holds, one outcome for each row of SPEC 13.5; the service alone holds the store's `internal` methods for an upload and a conflict's local side, every memory it touches goes through `brainFor`, and the routes have a call rate of their own, `SYNC_RATES`; `brain/syncModel.ts` is the model test of SPEC 13.5, run over every adapter through the contract: a small reference reporter and a seeded random sequence of edits, deletes, conflicts, restores, restarts and a restored database, checked against six invariants),
  and `load` (`brainLoadRoute.ts`, #1430: the summaries a `memory` mode session starts with, read with `listReadable`, one `session-load` log entry),
  and mounts `brainMemoryRoutes.ts` behind it: `GET .../brain/memories/:memoryId`, `GET .../resources/:resourceId`, `POST`,
  `PUT` and `DELETE .../brain/memories` and `POST .../checked` ([SPEC 13.11](../../spec/13-the-brain/13-11-interfaces.md)).
  A `get` counts as a use and sets the memory's last use; a `DELETE` names the version in its query and trashes; `checked`
  records when and by whom a memory was confirmed. Save, delete and checked act on the person's own memories only. A
  person has 20 flags a day, an `unsafe` vote among them. A memory's header is checked
  against the access rules before its text is read, so a refused id answers as a missing one and leaves no `open`. A save
  is checked on the server (limits, control characters, tags, then the secret patterns over the text as it will be
  stored) and writes only the person's own memories. A create first searches for similar ones and holds back until told to
  create anyway. Rate limits are sliding windows in memory (`brain/rateLimit.ts`), and `brainCall.ts` logs one
  `brain.call` event for each tool call, with ids and the outcome and never text.
- **An Admin's memory reads (#1403).** `server/src/admin/adminMemories.ts` mounts the Admin routes of Admin > Memories under `/api/admin/brain` ([SPEC 13.11](../../spec/13-the-brain/13-11-interfaces.md)): settings, people with counts, a person's memories, one memory, a project's memories and log, a delete, a purge and the record. `fleet/memoryReads.ts` (`MemoryReads`) decides who is told and records a read before it is answered, on the thread `pmr:<person id>` (a person's own memories) or a project thread (a project's, when the Admin is not a member), through `AdminReads`; an Admin who is a member is a maintainer and tells no one. A delete or a purge is kept with its words on `mact:<person id>` for each person told. `fleet/memoryReadWords.ts` holds the thread prefixes and the sentences, so the console, the record and the reporter's callout say the same words, and never a memory's name or text. `fleet/memoryNoticeRoutes.ts` is the person's own side: `GET /api/fleet/brain/admin-reads` (what is live, what ended, what is owed) and `POST .../seen`, refused for the admin secret. The console draws it in the lower-right corner from `MemoryReadNotices.tsx`, read again when the stream's `access-notices` counter moves. A POST, PUT or PATCH on a memory is refused with `admin-no-edit`. `GET` and `PUT /brain/settings` carry the weight amounts and the twelve limits (the saved ones over the defaults, with `ranges` taken from `BRAIN_LIMIT_RANGES` so a page never repeats a top); a limits change is checked before anything is saved and written to the Admin log as `brain_limits_changed` (#1584). A delete or a purge passes the typed reason to the store, which keeps it on the memory (`trash_reason`), and the purged memory's page gives it as `reason` and the store's own code as `code`. The people list is counted by one store call, `personMemoryCounts`. An Admin's search of a project's memories (`GET /brain/projects/:id/memories?q=`, #1587) keeps the words in the project's memory log and the Admin log before anything is searched, and tells the project's maintainers the words when the Admin is not a member. Opening a memory also names the memories its text links to (`[[id:…]]`, #1850); when one belongs to someone else the confirmation says so, and that person (thread `pmr:<person id>:name`, "saw the name of one of your memories") or that project's maintainers are told before any name is sent.
- **The stream.** `sse.ts` sends `snapshot` (on every connect), `session`, `activity`, `removed`, `tick` (every
  2 s), `wall`, `chat`, `reads`, `replay`, `brain`, `brain-access`, `credentials`, `group-notices` and `access-notices`, and accepts at most 100 clients.
- **Admin pages.** `AdminView` lists twenty-four pages in five groups: People, Groups, Archived channels and Reporters (People and
  access); Settings, Model prices, Security, Certificates, Data, Stored activity and About (Server); Usage, Spend, People and groups,
  Sessions, Tools, Harness updates, Failures and Admin activity (Reporting); Memory projects, People's memories, Memory record and Memory settings (Memories, #1403); Admin log (Activity). Most have a `*Tab.tsx` file under
  `frontend/src/fleet/admin/`, the Reporting pages share `ReportPages.tsx`, and Data and Stored activity are
  `DataPage.tsx` and `StoredActivityTab.tsx` (#432). Certificates (`CertificatesTab.tsx`, #586) reads
  `GET /api/admin/certificates`; the header's certificate pill (`CertPill.tsx`) reads the open `GET /api/tls/status` every
  five minutes (not while the tab is hidden) and links to `#/admin/certificates`. The route answers from memory
  (`ServingRenewer.statusView()`) and reuses its answer for 30 seconds, never past the moment a certificate ends;
  its stage is `expired` only once the certificate has ended, and the last day reads critical.
- **Mounts.** Ahead of the routers, `failureLimiter` covers all of `/api` (#667). The server mounts `/api/fleet`, `/api/reporter` (renewal), `/api/admin` and `/api/tls` (the pill's status), then `/api/health` and a 404 for any other `/api`
  path, then serves the built frontend with `*` falling back to `index.html`.

<!-- nav:start -->
---

Previous: [Shared contract](17-shared-contract.md) · Up: [Components](README.md) · Next: [Storage](19-storage.md)
<!-- nav:end -->
