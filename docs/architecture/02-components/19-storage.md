---
title: "Storage"
description: "How the server reaches its database: async interfaces, the SQLite, PostgreSQL and MariaDB adapters, the locks, the caches and the rules for calling it."
group: "Project internals"
order: 19
---

# Storage

This page covers how the server reads and writes its data, one part of [the components](README.md). It is for a contributor
who is about to call a store, add one or change what sits under it. Nothing here changes what the console shows. The
tables and their migrations are in [SPEC 7.2](../../spec/07-server/07-02-database.md), and the reason for the shape is in
[DECISIONS 48](../../decisions/48-storage-sits-behind-async-interfaces-with-sqlite-as-the-only-adapter.md). The PostgreSQL adapter
is [DECISIONS 53](../../decisions/53-postgresql-is-the-second-storage-adapter-on-the-pg-driver-with-one-process-per.md), and the MariaDB adapter is the addition to it (#823).

Contents:

- [The layers](#the-layers)
- [Choosing the implementation](#choosing-the-implementation)
- [The lock and the transaction](#the-lock-and-the-transaction)
- [Reads that cannot wait](#reads-that-cannot-wait)
- [Ordering above the storage](#ordering-above-the-storage)
- [Start and stop](#start-and-stop)
- [Rules for calling it](#rules-for-calling-it)
- [Chat's stores](#chats-stores-1034)
- [The PostgreSQL adapter](#the-postgresql-adapter)
- [The MariaDB adapter](#the-mariadb-adapter)
- [Physical layout](#physical-layout)
- [Adding an adapter](#adding-an-adapter)
- [What is not shared between processes](#what-is-not-shared-between-processes)
- [Small timing differences](#small-timing-differences)

## The layers

`server/src/storage/` holds the part the rest of the server depends on.

| File | What it holds |
|---|---|
| `types.ts` | `Storage`, the one object a server is built from, and the async interface of each store it hands out, each written out in full |
| `index.ts` | `openStorage`, the one place that picks the implementation, and the only file here that imports the adapter (on demand, with `import()`) |
| `rows.ts` | The row types, errors, constants and pure helpers the stores share, and the one place app code imports them from |
| `features.ts` | The notice and feature flag tables and their ids (re-exported by `rows.ts`) |
| `settings.ts` | The limits, defaults, ranges and value checks for the Admin's settings (re-exported by `rows.ts`) |
| `urlLabel.ts` | What may be said of a database URL (#1450): `host:port/dbname`, or `<scheme>://<unparseable>` when an `@` after the host or in the database name could be part of a password. `podiumctl`'s `dbLabel` follows the same rule |
| `lock.ts` | `AsyncLock`, the queue each adapter puts in front of a connection |
| `peerText.ts` | The pure helpers both messaging stores share: control-character cleaning, round trips used, the notice cap |
| `peerEdit.ts` | What editing and deleting one's own Direct Message decides (#1269), shared by every adapter: the states that lock a message (`queued`, `handed`, `delivered`, or approved by its owner; `isSentToAgent`) and `decideChange`, which says who may change it and what a delete leaves. The adapters read the rows, call it and write what it says |
| `conversationCounts.ts` | Counts each person's shown conversations (#1046) from one grouped read of `peer_messages` that carries no text, the same code for every adapter, and agrees with `ownerConversations(ownerId).length` |
| `batches.ts` | `chunksOf` and `BATCH` (#1309): a store call that takes a set (people, session ids, owners) sends it in batches of at most 500, so a statement binds a bounded number of values and the number of statements does not grow with the set |
| `statementCount.ts` | The number of statements the adapters have sent (#1309) and of rows they got back (#1729), with `counted(fn)` and `costOf(fn)`: a contract case states what a store call costs as numbers, the same way on every adapter (each adapter's `contractAdapter.ts` patches the call that sends a statement with `countCalls`, so no production file counts), and a call whose cost must not grow with the people, the conversations or the messages is run at two sizes and compared. The rows are the ones that reach Node: `conversationCounts`, `heldMentions` and `mentionsAcross` still scan the messages inside the database, which the count does not show, and no case times them |
| `peerRightsRows.ts` | What every adapter's rights store shares and holds no SQL (#1309): the owner's defaults from the stored row (`toDefaults`), the limits an owner works under (`limitsOf`), who may take part in a link (`eligible`) and `effectiveOf`, the one rule for what a reporter can do to another, worked out from rows the adapter has already read. `effective` is one link run through `effectiveMany`, so one link and a thousand read the rights, the reporters and the owners' trust in one statement for each 500 links |
| `peerSummary.ts` | One conversation's summary from its messages, in two parts (#1309): `headOf` names its two ends and the links whose rights it needs, and `toSummary` puts the rights and the owner's round-trip limit, read once for every conversation of a list, into it; `pairsOf` is `conversationPairs` |
| `groupChannelRows.ts` | The pure part of the group channels (#1486), shared by every adapter: the thread key `gch:<groupId>`, the row conversions, the cursor over a channel's messages and membership lines merged by time, and the lines' actions. It also holds the exact filters behind the mention reads of #1525 (`copyLike` with `firstCopy`, and `mentionedSince`): each adapter narrows the rows with a `LIKE` on `mentions_json` (for `findCopy` with a backslash as its `ESCAPE` character, since `copyLike` writes an id's `_` as `\_`) and these decide, so `getMessage`, `setMention`, `heldMentions`, `mentionsSince` and `findCopy` keep a mention's state, a held message and a call-in in the stored JSON, with no column or table of their own. A channel has its group's id; `groupChannels.ts` in each adapter holds its store, and archiving a group (`deleteGroup`), `unarchiveGroup` and the Admin page's `listArchivedChannels` (#1511, its columns, sorts and filter are here too, `ARCHIVED_COLS` and `ARCHIVED_BY`) are in the people store. `purge` is the retention sweep (#1494), one statement in each adapter's `groupChannels.ts`: it removes the messages created before the cutoff in the channels that are not archived and were never unarchived or were unarchived at the cutoff or earlier (`gchannels.unarchived_at`) |
| `channelDeleteRows.ts`, `contractChannelDelete.ts` | The pure part of the permanent delete of an archived group channel (#1496), shared by every adapter: the seven days, the placeholder name `(deleted group <id>)`, who counts toward an open request, the request and its answers as the store returns them, and the notice's counts. The contract cases for it run on every adapter. |
| `chatRows.ts` | The pure part of Chat's stores (#1034), shared by every adapter: the channel id (`grp_` or `pub_`, the server's scope, 24 hex digits), the author kinds, the mention states, the row-to-message conversion, and `chatSettingsOver`, the Admin's Chat limits and each channel's flags over a key-value view of `settings` that each adapter lends, and the checks of a public channel's name, description and link (#1035: the name's shape and its reserved words, the link's folded key, the limit of 50). Nothing in it touches a database or knows `peer_messages` |
| `brainAccessStore.ts`, `contractBrainAccess.ts` | What a person decides about the brain for each reporter (#1395, [below](#the-brains-switches-1395)): the store's rules once for every adapter (`brainAccessStoreOver`, built from a small `BrainAccessDb` each adapter's `brainAccess.ts` writes), and the contract cases |
| `accessNoticeCore.ts`, `accessNoticeRows.ts`, `accessAlertStore.ts`, `accessAlertRows.ts`, `contractAccessNotices.ts`, `contractAccessAlerts.ts` | The notices of a change to who can read a project and the join, read and leave alert (#1433, [below](#access-notices-and-the-join-read-and-leave-alert-1433)): the rules and the pure part, once for every adapter, over the one plain query for each method that an adapter writes in its own `accessNotices.ts` and `accessAlerts.ts` |
| `credentialHistoryStore.ts`, `contractCredentialHistory.ts` | The record of replaced credentials (#1434, [below](#replaced-credentials-1434)): the store's rules once for every adapter (`credentialHistoryStoreOver`, built from a small `CredentialHistoryDb` each adapter's `credentialHistory.ts` writes), and the contract cases |
| `projectRows.ts`, `projectStore.ts`, `contractProjects.ts` | The projects of the brain (#1396, [below](#projects-of-the-brain-1396)): the row types, the name rules and the project error in `projectRows.ts` (no database), the store's rules once for every adapter in `projectStore.ts` (`projectStoreOver`, built from a small `ProjectDb` of plain queries each adapter writes in its own `projects.ts`), and the contract cases |
| `brainRows.ts`, `brainReferences.ts`, `brainStore.ts`, `contractBrain.ts` | The memory of the brain (#1397, [below](#the-memory-of-the-brain-1397)): the row, limit and error types, the text rules (control characters, hashing) in `brainRows.ts` and the references a text holds in `brainReferences.ts` (no database), the store's rules once for every adapter in `brainStore.ts` (`brainStoreOver`, built from a `BrainDb` of plain queries each adapter writes in its own `brain.ts`), and the cases every adapter runs. |
| `adapters.test.ts` | The one test every adapter passes (#1008): the contract, the upgrade cases, the differential test, and the guards (a method with no case, a table, column or index in one adapter and not another, a registered adapter with no CI job or e2e run). It loops over the kinds registered in `index.ts`, so a new adapter is added in one place |
| `contractAdapter.ts`, `sqlite/contractAdapter.ts`, `postgres/contractAdapter.ts`, `mariadb/contractAdapter.ts` | What the tests need from an adapter: open a fresh storage, open one at the oldest schema, read its table, column and index names, read which of its tables are laid out another way than the database's default (`layouts`), declare those (`physical`, see [Physical layout](#physical-layout)), and the defects another issue owns (`known`). Each adapter folder has one; `index.ts` registers it as the kind's `testing` entry |
| `contract.ts` | The checks a store must pass on every adapter, with the expected values written out: the type of every field of the main rows, how names compare, and the order lists come back in |
| `contractSame.ts`, `contractSettings.ts`, `contractFleet.ts`, `contractPeers.ts`, `contractActivity.ts`, `contractReports.ts` | The rest of the contract (#890): one case for every other store, each running a scenario over every registered adapter and comparing every value it records between each pair of them (results, thrown messages, list order with ties); none is the reference for another. Generated ids and the size of the database file are compared by type only, the one list of differences that are not defects (`contractSame.ts`) |
| `contractDifferential.ts`, `contractMethods.ts`, `contractCalls.ts` | The differential test (#1008): seeded random and edge-case calls (fractions, huge numbers, NUL and control characters, lone surrogates, collation cases, ties, concurrent transactions) through every adapter, diffed for result, error class and list order. The seed is printed and replays with `PODIUM_DIFF_SEED`; a failing program is shrunk to the fewest calls that still disagree, except a difference a `known` list already names, which is reported after the one comparison that found it, because shrinking it opens a database on every adapter for each trial (#1201; `contractDifferential.test.ts` holds both cases). `contractMethods.ts` lists every method of `types.ts` with the compiler and `contractCalls.ts` notes the calls the tests make, so a method with no case fails `adapters.test.ts` |
| `serverGate.ts` | Fails the run when an adapter that needs a test server has none configured (`PODIUM_TEST_ONLY` leaves kinds out on purpose and the run says they were NOT RUN) |
| `reportQueries.ts` | The fleet-wide reporting queries behind Admin > Reporting |

Nothing in those files imports an adapter's folder or its driver (`node:sqlite`, `pg`, `mariadb`), except `index.ts`; no adapter imports another (`neutral.test.ts` checks that too: what they share lives in these files); `neutral.test.ts` fails if one does, and if any file outside the adapter that is not a test reaches for `sqliteHandle` or
`activityHandle`; the shared test builders that need raw SQL (`rollupFixtures.ts`) live in `storage/sqlite/`.
The adapter imports from them, never the other way round, and its `openSqliteStorage` is typed against the interfaces in
`types.ts`, so a signature that drifts is a compile error there.

`server/src/storage/sqlite/` is the default adapter. `index.ts` there (`openSqliteStorage`) builds it, `peers.ts` and
`activity.ts` wrap the messaging and Activity history services. The rest of the folder is the
synchronous SQLite classes the adapter wraps: `db.ts` (schema, migrations, the fleet queries), `people.ts`, `reporters.ts`,
`peerService.ts`, `peerRights.ts`, `peerMessages.ts`, `peerSettings.ts`, `featureFlags.ts`, `wallSettings.ts`,
`modelPrices.ts`, `recordingSettings.ts`, `activityHistorySettings.ts`, `activityDb.ts`, `activityHistory.ts`,
`recordings.ts`, `personCerts.ts` and `tlsSettings.ts`. They still use `node:sqlite` directly. Nothing outside
`storage/` imports them, apart from tests.

`server/src/storage/postgres/` is the second adapter (#822), described [below](#the-postgresql-adapter). Only that folder imports
`pg`, and `neutral.test.ts` fails if a file outside it does. `server/src/storage/mariadb/` is the third (#823), described
[below](#the-mariadb-adapter); only it imports `mariadb`, under the same test.

Every method on a store returns a promise. `Fleet`, the routers and the sweeper take a `Storage` and call it. Tests open
`openSqliteStorage(':memory:')`.

## Choosing the implementation

`openStorage` reads `PODIUM_DB`. A plain path, or `:memory:`, means SQLite. A value written `kind://target` picks a
registered kind, and an unknown kind stops the server at start with a message that lists the known ones. `sqlite`, `postgres` and `mariadb` are
registered (`postgresql://` is an alias for `postgres`). A registration is a loader that `import()`s the adapter when its kind is chosen, so a server never loads the
driver of a kind it does not use, and `openStorage` returns a promise. Adding a database means adding its adapter and one
registration in `index.ts`, and nowhere else in the server changes. That is how `postgres` and `mariadb` were added; the test and CI steps a new kind also needs are under [Adding an adapter](#adding-an-adapter).

SQLite is only the default. `DEFAULT_STORAGE_KIND` names it, and each registration declares its own default target
(`<repo>/data/podium.sqlite` for SQLite; `postgres` and `mariadb` have none, so a `postgres://` or `mariadb://` value always names its database), so the registry and not the server knows what an install with no `PODIUM_DB`
uses. The app depends on the adapter's interface and never on a database: `neutral.test.ts` fails when a non-test file
outside `storage/sqlite/` and `storage/index.ts` names SQLite, `vacuum`, `pragma`, `rowid` or `wal`, and an option only one
database understands (`vacuumPages` is one) lives on that adapter's own options type, not on the shared ones.

Inside the adapter, `portableSql.test.ts` fails when a non-test file in `storage/sqlite/` uses `json_extract`, `json_each`,
`json_object`, `json_group_array` or the `->>` / `->` operators in a SQL string (#808), since other SQL databases spell those
differently. A compact event's trigger is read in code (`countAutoCompactions`), and the Activity history's bulk delete binds its ids in batches of 200.

Reads that run for every live session are batched (#906). `getSessions`, `getAgentsOf`, `getBlowoutsOf`, `countAutoCompactionsOf`,
`samplesSinceOf`, `latestSamplesOf` (#750; a session with no sample has no key), `groupsOfOwners` and the Activity store's `recordings.viewMany` answer for many ids in one statement each, with a key
for every id asked and each list in the order its one-session method gives; `upsertAgents` and `upsertAgentTextsMany` write a report's
agents in one statement each. PostgreSQL and MariaDB do it with an `IN (...)` list or a multi-row `INSERT` cut into pieces under the driver's limit
on bound values. SQLite runs the same `IN (...)` reads, and the order-parity check (`scripts/storage-order-parity.mjs`) holds every adapter to the same `ORDER BY`. A path that would otherwise grow
its statement count with the wall (a report, a snapshot) uses these, and `docs/PERFORMANCE.md` has the counts.

`storageSpec` splits the value into its kind and target, and the server starts through it. A bad kind fails before anything
else reads the path. The target only names the database: it labels it in the log and in the health check.

The server opens what `storageTarget` returns (#1624, SPEC 7.2). It reads `PODIUM_DB` through `storageSpec`, and when
`PODIUM_DB_PASSWORD_FILE` is set it reads the password from that file and puts it into the target through the kind's `password`
entry; a kind without one (SQLite) refuses the setting, and so does a URL that already holds a password. The label never holds
the password, and the target that does goes only to the adapter. Before anything migrates or listens, `databaseAtStart`
(`server/src/dbStart.ts`) calls `reachStorage`, which loads the kind's `reach` entry, the adapter's own `reach.ts`, and runs it
under `waitUntilReachable` in `storage/reach.ts`: one try a second for up to 60 s while the adapter says the failure is worth
waiting for (refused, cut, unresolved, timed out, starting up), and a stop at once for anything else. The policy is written once;
each adapter only connects, runs `SELECT 1` and sorts its driver's errors into the two kinds. A kind with no `reach` (a file) is
not checked: opening the file is the check. The contract's `contractReach.ts` runs the check on every adapter against its test
server, with a stand-in clock, and the start-up test (`server/src/dbStart.test.ts`) runs the real entry point.

Where the server keeps its own files is a different question, answered by `dataDir`. That is `PODIUM_DATA_DIR` when it is
set, and otherwise the folder of the database file, which is what it has always been (`/data` in the container, `data/`
standalone). The TLS folder is `tls/` inside it. A kind whose target is not a file has no such folder, so for one the server
stops at start unless `PODIUM_DATA_DIR` is set (`podiumctl` sets it for `postgres` and `mariadb`). The Activity history file is the SQLite adapter's own business and sits beside
the SQLite file; on PostgreSQL the Activity history is a schema in the same database, and on MariaDB it is tables of its own in the same database.

An id a store takes is at most `ID_MAX` (255) characters (`rows.ts`, #1177): MariaDB holds a session, agent, event or reporter-session id in a `K(255)` key column, and SQLite and PostgreSQL would hold any length, so 255 is the longest the three agree on. None reaches one over the wire, because a report and a hook cut an id to `LIMITS.id` (200) first. The contract has a case at the limit, and the differential test draws ids no longer than it.

## The lock and the transaction

This section is about SQLite; [PostgreSQL](#the-postgresql-adapter) and [MariaDB](#the-mariadb-adapter) do the same differently.

Each SQLite connection has one `AsyncLock` (`storage/lock.ts`): a queue that runs one adapter call at a time. The
main file and `activity.sqlite` are separate connections with separate locks, so a slow Activity history write does not
hold up a report, and nothing spans the two files.

`Storage.tx(fn)` runs a callback in one transaction on the main connection and holds that connection's lock for the whole
callback. It commits when the callback resolves and rolls back when it rejects. A call made inside the callback sees the lock
in its async context (`AsyncLocalStorage`) and runs straight away instead of queuing behind the transaction that is waiting
for it, so a nested `tx` joins the outer one. A nested `tx` has no savepoint of its own. `peerRights.ts` and `personCerts.ts`
use `SAVEPOINT` where they need a step they can undo alone.

## Reads that cannot wait

Some readers are synchronous: a feature flag is checked in the middle of a report, a price while a card is built, the wall's
settings while a snapshot is assembled. `fleet/liveSettings.ts` and `tlsLive.ts` hold write-through caches for those
settings. A `Live*` class loads its setting once, answers reads from memory, and writes through: the write goes to storage
first, memory changes when it has resolved, and then the change callback runs. Writes to one setting run one at a time in the
order they were asked for. This server is the only writer of those rows, which is what makes the cache safe.

`Fleet.init()` loads every cache and reads the sessions that were live. It runs before the server listens, and a test that
builds a second `Fleet` over the same storage to simulate a restart must `await fleet.init()` before it reads a setting.

## Ordering above the storage

Two things the old synchronous code got for free are now explicit.

- **`fleet/serial.ts`.** `Serializer.run(key, fn)` runs sequences for one key (a session id) one after another and lets other
  keys run alongside. `Serializer.exclusive(fn)` runs alone: after everything queued before it and before anything queued
  after. A sweep and a retention run use it, because they span sessions.
- **One broadcast queue.** `Fleet` sends every message to the consoles through one ordered queue, so messages leave in the
  order they were asked for however long each one's reads take. `await fleet.flush()` resolves when the queue, and the queued
  history writes described below, have drained. `fleet/asyncHandler.ts` hands a rejected promise from a handler to the error middleware, so it
  becomes a 500 instead of a request that never answers. Express 4 needed it; Express 5 does it on its own, and the wrapper stays
  for its types.

## Start and stop

`index.ts` opens the storage, awaits `fleet.init()` and only then listens. On a stop, the server closes its listeners,
waits for `fleet.flush()`, then calls `storage.close()`, which drains each lock and closes its file (on PostgreSQL: drains the gates, ends both pools and releases the advisory lock; on MariaDB the same, with the named lock). Messages and writes
already asked for finish before either file closes.

With built-in TLS on, `tlsBoot.ts` keeps the order of two things straight. The HTTPS listener is registered the moment it
starts serving, so a client certificate is trusted from the first connection. The plain-HTTP gate for reporters opens only
after the seed row for "allow reporters over HTTP" is stored, so a fresh install is never refused in between. The sweeper
skips a timer run while the previous one is still going, because a sweep now queues behind storage work.

## Rules for calling it

These are the rules the code now depends on. The type checker does not catch a broken one, so read them before you add a call.

1. **Await every store call.** `x ?? promise`, `!promise`, `if (promise)` and a call whose result is dropped all compile. The
   promise is truthy, so the condition is wrong, or the work runs unobserved. See
   [the gotcha](../../gotchas/a-store-call-without-await-compiles-and-answers-wrongly.md). `scripts/promise-misuse.mjs` finds these
   and `npm test` runs it over the repo; a deliberate case takes `// promise-ok: <why>` on its line or the line before.
2. **Never hold `Storage.tx` across a wait that is not storage.** A network call, OpenSSL, a timer or a stream held inside the
   callback keeps the lock, and every other request waits behind it. Do that work before or after the `tx`.
3. **A read followed by a write needs a `tx` or a `Serializer` turn.** Between two awaits another task can run, so
   "read the row, decide, write it back" over several awaits is no longer atomic by itself.
4. **A synchronous read of a setting comes from its `Live*` cache.** Do not add an async read where a card or a report is built.


## Chat's stores (#1034)

`Storage.chat({ now })` hands out `ChatStoreApi` (`types.ts`): `serverScope()`, `group` and `public` (a `ChannelStoreApi` each: `post`,
`page`, `threadPage`, `replyCounts`, `getMessage`, `heldMentions`, `editMessage`, `deleteMessage`, `setMention`, `clear`, `count`, `purge`; `public` takes the channel's key first, `general` or a name from `channels`, #1035), `channels` (`PublicChannelsApi`: `create`, `list`, `get`, `updateDescription`, `remove`, `count`, the catalogue of the public channels beside General, DECISIONS 69), `readState` (`get`, `list`, `bumpMany`, `markRead`, `forget`, `threads`; `bumpMany` counts one post for any number of people, one person included, in an insert and a read for each 500, so a post to General costs the same for ten people and for a thousand, #1309; a row is `(person_id, thread, unread, mentions)` and `markRead` deletes it, because a thread at zero is the same as a thread with no row and `get` answers zeros for both, #1296) and `settings`
(`ChatSettingsApi`: the Admin's limits and each channel's pause and disconnect flags). The group store's every call takes the group
(`{ ownerId }`, the person's `people.id`), so a member reads only their own. SQLite's is `sqlite/chat.ts`, PostgreSQL's `postgres/chat.ts`, MariaDB's `mariadb/chat.ts`, and the contract
case is `contractChat.ts`. **No method of `ChatStoreApi` reads or returns a `peer_messages` row, and none ever will**; a Direct
Message is the messaging store's (`PeerStoreApi.messages`), which gained `sendFromPerson`, `sendAcross`, `editMessage`, `deleteMessage`, `page` (a cursor read, newest
page first), `deleteConversation`, `ownerConversations`, `conversationOf` (one pair's summary), `conversationPairs` (every conversation's two session ids, from one read of the distinct pairs, #1309), `conversationCounts` (every person's count in one grouped read, counted by `conversationCounts.ts`, shared by every adapter), `hideConversation`, `showConversation` and `purgeHidden`, and
`PeerStoreApi.rights` has `personLink` and `setPersonLink` for a person's link to another person's agent. `ChatStoreApi.adminReads` (`ChatAdminReadsApi`: `touch`, `mark`, `list`, `live`, `threads`, `forget`, `purge`) keeps an Admin's readings and stops, in `sqlite/chat.ts`, `postgres/chat.ts` and `mariadb/chat.ts`. `ChannelStoreApi.heldMentions` returns the messages of a channel that hold a `held` mention, oldest first, from the rows a portable `LIKE` on `mentions_json` marks as candidates, so the stop buttons and a session leaving never page through the channel (#1046). `ChatStoreApi.public` (`PublicStoreApi`) adds `heldMentionsAcross` (`heldMentions` over every channel in one query, what a leaving session needs, #1309) and two reads for the whole public audience: `counts` returns the message count of every channel in one grouped query (a channel with none is absent), and `mentionsAcross` returns the person-written messages of every channel with a mention of one session in one of the given states, oldest first, each with its `channel`, so the Chat overview and approving another person's agent no longer loop over the channels (#1213). A page of a channel or a
conversation orders by `created_at, seq` (`sent_at, seq` for a conversation) in every adapter and starts strictly before its cursor.
`editMessage` and `deleteMessage` (#1269) take the signed-in person's `people.id` and decide in the store, in one step per message, so no adapter can let a name, an Admin or a delivery in between win: the author is `author_id`, a deleted row stays as a tombstone (`text` `''`, `mentions` `[]`, `deleted_at`) and keeps its place, and a locked message is refused (a channel mention that is `waiting`, `working` or `done`; a Direct Message that is `queued`, `handed` or `delivered`, or approved by its owner). A Direct Message sent to two agents is two rows and changes together, and a delete of one that still waited for approval or its receiver ends it `dropped` with its request closed. `contractChat.ts` and `contractPeers.ts` hold the cases and `contractUpgrade.ts` the backfill of `author_id` in each adapter.
The server's code that uses them is in `server/src/fleet/chat*.ts` ([Orchestrator messaging](13-orchestrator-messaging.md#chat-1034)),
and `server/src/fleet/chatSeparation.test.ts` fails if the channel side names the direct side's store or the reverse, or if a Chat route is not listed with the one audience it serves.

A reply in a thread (#1608) keeps the id of its root in `thread_of`, a column of all five message tables (SQLite migration 91,
PostgreSQL and MariaDB step 66). `page` never returns a reply; `threadPage` reads the replies of one root and `replyCounts` counts
them, on each audience's store.

### Chat's pins (#1036)

`ChatStoreApi.pins` (`ChatPinsApi`: `pin`, `unpin`, `get`, `isPinnedMany`, `forThread`, `pageFor`, `noticesOwed`, `ack`, `purgeNotices`) keeps the pins of every audience in one table, `chat_pins`, keyed by the message id (unique across the audiences), with the notices of a pin removed in `chat_pin_notices` and each person's acknowledgement in `chat_pin_notice_acks` ([SPEC 7.2](../../spec/07-server/07-02-database.md#chat-pins-1036), SQLite migration 85, PostgreSQL and MariaDB step 60). The rules live once, in `chatPinStoreOver` (`chatPinStore.ts`), over a `ChatPinDb` that each adapter's `chatPins.ts` writes as one plain query for each method; the store never reads a message, because who may see a pin is the server's to check against the audience's own store. Pins list newest first by `pinned_at`, then by `seq` (`MAX(seq) + 1` on insert), so two pins made in one millisecond list the same on every database. `unpin` removes the pin and writes its notice in one transaction. Each adapter's `chatPins.ts` also exports the two pieces of SQL its message stores use: `NOT_PINNED`, which every age sweep and Remove all messages add to their `DELETE`, so a pinned message is kept until it is unpinned, and the step that drops the pins of the messages a removal deletes (a channel, a conversation, a Direct Message, the hidden Direct Message sweep). A delete of a pinned message is refused by the message store (`pinned`). `contractChatPins.ts` holds the cases, including the ones that sweep, clear and remove around a pin.

A pin makes a memory (#1515, SQLite migration 88, PostgreSQL and MariaDB step 63). A pin holds the memory it made (`memory_id`) or the request it waits on (`request_id`), set by `pin` and `link`; `byRequest`, `heldBy`, `pinners` and `reassign` serve the end of a request and an Admin's assignment of a departed person's pins; `reassign` also clears `shared`, as `assignMemory` clears the memory's `share_thread`. An unpin also writes `chat_unpins`, and the sweeps use `NOT_KEPT` in place of `NOT_PINNED`, which also keeps a message unpinned after the cutoff, so it gets a fresh period. The removal step that drops pins first copies each one that holds a memory or a request into `chat_pin_releases`, which `releases` and `clearReleases` drain. On the brain side, `BrainStore` gains `attachPin`, `unpinMemory`, `releaseChatSource`, `assignMemory` and `relatedCounts`; a memory with `pin_message` set refuses a trash (`pinned`) and is left by `purgePerson`, and a personal memory with `share_thread` set is read by that conversation's members in the console through `BrainReader.sharedThreads`. The audited brain logs `pin`, `unpin`, `pin-release` and `pin-assign`. `contractPinMemories.ts` holds the cases.

## Projects of the brain (#1396)

`Storage.projects` (`ProjectStoreApi`) keeps seven tables ([SPEC 7.2](../../spec/07-server/07-02-database.md), SQLite migration 66, PostgreSQL and MariaDB step 41): `projects`, `project_names`
(one row for each repository name key, so a name belongs to one project), `project_groups` (a group assigned to a project makes its people members; a person is a member of every project assigned to
any of their groups), `project_maintainers`, `session_projects`, `directory_rules` and `project_changes`. The rules live once, in `projectStoreOver` (`projectStore.ts`), over a `ProjectDb` that
each adapter's `projects.ts` writes as one plain query for each method, so a name's key (ASCII lower case, folded in code), the ordering and the paging are the same code on every adapter and no
database's collation decides them.

`startSession` is called by `ingestReport` for a session's first report only, right after the session's row is written. It keeps the project for the session's life: the repository's name from the
report's `originRepo`, else the project named by the person's directory rule for that folder on that machine, else none. A repository name no project has makes one. A group's delete and a
person's delete take their assignments and appointments with them (the foreign keys cascade), and a project's delete is refused while it holds memories. `project_changes` has no foreign key and
holds the names at the time, so a record of who gave or took access outlives the group, the person and the project. `contractProjects.ts` holds the cases.

## The memory of the brain (#1397)

`Storage.brain` (`BrainStore`) keeps the memories of the brain ([SPEC 13.2 and 13.9](../../spec/13-the-brain/), SQLite migration 75, PostgreSQL and MariaDB step 50) in nine tables: `brain_memories` (a memory
without its text: personal with an `owner_id`, or the project's with none; its state, current version, change counter `rev` and the random id of its last change), `brain_versions` with
`brain_version_tags`, `brain_version_refs` and `brain_resources` hanging on each version, `brain_edges`, `brain_requests`, `brain_queries` and `brain_changes`. Versions, resources and edges
use random ids and have no foreign key to `people.id`, so a project memory and every history outlive a person; only `brain_queries` is the person's own and goes with them. The rules live once, in
`brainStoreOver` (`brainStore.ts`), over a `BrainDb` that each adapter's `brain.ts` writes as plain queries.

A memory search is stored in `brain_queries` by `Fleet.searchBrain` when the agent's search route asks for it (#1428): the text, time, session, project, returned ids and duration. `listQueries(ownerId, sessionId | null, page)` reads by the person's own id only, newest first with the id as tie-break, so another person's row cannot be in the answer whatever the route does; its one route, `GET /brain/queries`, is `owner-only` in the Admin read registry.

Each change to a memory is one transaction that bumps the counter, writes a new random change id and a `brain_changes` row. Text is cleaned of control characters before it is hashed or stored, and a
field over its limit is refused naming the limit, but a field a lowered limit leaves over is kept while it is unchanged. A version is kept while it is among the newest 20 or under 30 days old, up to a cap
per memory. The trash holds a memory's text for 30 days, then it becomes a tombstone with no text, removed after 180 days; the exposed-secret purge removes every version, request text and edge at once and
outranks retention. `sweepBrain` applies all of it in bounded batches on the retention timer (`retainStored` in `fleet/sweeper.ts`) and logs counts only; a deleted person's personal memories are purged
by `purgePerson` from the Admin delete and by the sweep for any it misses. A memory made from a person's request keeps who asked in `brain_memories.requested_by` (`person:<id>`, written once when it is made; SQLite migration 98, PostgreSQL and MariaDB step 73), because the first version that also says it is trimmed and a decided request is swept (#1738); Settings > Tags reads it to count the memory as that person's. The upgrade fills it from the first version or the request where either is left. `brain_memories` also holds the checked mark (`checked_at`, `checked_by`, `checked_by_name`; SQLite migration 78, PostgreSQL and MariaDB
step 53), set by `markChecked`, which is no change of the memory (no version, change id or counter) and is cleared in a tombstone; `trashMemory` can be given the version the caller saw, which it checks in its own transaction (#1398). It also holds the pin (`pinned_at`; SQLite migration 81, PostgreSQL and MariaDB step 56), set by `pinMemory` and, like the check, no change of the memory. It holds `trash_reason` too (SQLite migration 83, PostgreSQL and MariaDB step 58): why it was trashed, as an Admin typed it, an agent or a requester gave it (#1697) or a review proposed it, kept until a restore clears it and kept by a tombstone only when an Admin typed it (`trashed_by` ends `:request` for a requester's words), apart from `delete_reason`, the store's own code. The Admin's limits are the `brain_limits` row of `settings`, read by `brainLimits` and checked and saved by `setBrainLimits` (a limit lowered below what exists keeps what exists), and `personMemoryCounts` counts the live and trashed personal memories of up to 1000 people in one call. The console's list is `listReadable` (#1402): one query per adapter (`listRows` and `countListRows` over a `DbList`) that holds the access rules of SPEC 13.3 and the filters (project or Global, personal or project, type, tag, state) and orders pinned memories first and then by the sort (changed, created, last used with a null last, or trashed), so a page is the database's. A sort by weight is the one thing it does not do in SQL: the faded weight is the index's, so `listReadable` is given `weightOf` and orders the ids the query found (at most 5000) in the shared code. The sorts carry no text comparison, so no collation decides an order. The purge of a memory also reaches what other parts of the store hold of it: it deletes the sync and import uploads that hold its text and blanks the review proposals and offers made from it. An offline copy's removal of a purged memory is the reporter's. `contractBrain.ts` holds the cases.

### The memory log (#1427)

`brain_log` (SQLite migration 76, PostgreSQL and MariaDB step 51) holds one row for each touch of a memory: when, the act, the memory, the person, the agent and its session, and the person and project whose log it
shows in (`owner_id` for a personal memory, `project_id` for a project's, so a project's maintainers never see that a person's own memory was touched). It holds no text. A `session-load` or `search` row names no memory and
holds the JSON list of the ids it loaded or returned (a search never holds its query). There is no foreign key and no method that removes a row: `sweepBrain` removes a memory's rows in the step that removes its tombstone, and a `session-load` or `search` once it is as old
as a tombstone is kept (`BrainSweep.log` counts them). `appendLog` writes a batch in one transaction, and `projectLog`, `personLog` and `memoryLog` read newest first. A page reads its count and its rows without a transaction, and an offset page can shift when entries are appended between two reads; the log is append-only and that is accepted.

`brain_shown` (SQLite migration 87, PostgreSQL and MariaDB step 62) is the record of which project memories a session was shown (#1406, SPEC 13.9): one row for each session, project and memory, with the project the memory belonged to when it was shown and when, and no text. `recordShown` writes it (called by `MemoryLog`, which buffers entries beside the memory log and writes them in the same flush, so a lookup flushes first and refuses the read when an entry for the session cannot be written), `projectsShown` counts it by project, and `dropMissingShown` removes the rows of a session the main database no longer holds, once its newest row is a day old, the way stored Activity and recordings go. `sweepBrain` never removes it, so it lasts as long as anything of the session an Admin could read. There is no foreign key, because a row outlives a purged memory and its person. The step also fills it from the memory log (`fillShown` in each adapter, over `brainShownBackfill.ts`), so a session that was shown memories before the upgrade is still told of: an open under the project the log row names, and the ids of a load or a search under the project the memory belongs to when the step runs, which the log did not keep for each id. When entries of a session were dropped unwritten (the database kept refusing them, or too many waited), `MemoryLog` remembers the session as incomplete and the lookup refuses a read of it until it is deleted.

The console's side of the sync of memory files (#1411, SQLite migration 89, PostgreSQL and MariaDB step 64) is three new tables and no rewrite of a row, so no upgrade case is needed. `brain_sync_folders` is each memory folder a reporter planned a sync for, by reporter key, harness and folder id, with what the reporter said of it (its label, how many files it found, whether it is there, the project its session resolved, and the time) and the person's own choices for it (the project they named, Include Global memories, Pinned only, and when they last chose), and `adopt_from`, the folder whose state the reporter takes over after a re-link until it says it did. `noteSyncFolder` writes the reporter's part and leaves the person's choices alone, and marks the machine's other folders that the reporter says are gone; `setSyncFolder` writes the person's; `relinkSyncFolder` moves the mirrors, conflicts and waiting lists of the old folder id to the new one (`BrainSyncDb.moveFolderRows`, three statements) and deletes the old row. The person is a foreign key that cascades, and nothing sweeps a row, so a folder lasts as long as its person. `brain_merge_notices` is one row for each memory whose current version a sync merged by itself, with that version's id: `mergeNoticesOf` returns it only while the memory still has that version, so a newer edit hides it without a delete, and `clearMergeNotice` is the person looking. It goes with its memory, and the sweep does not touch it. `brain_import_asks` is one row for each reporter whose person asked it, in memory mode, to list its memory files once (`askImport`, `importAskOf`, `importAsksOf`, `clearImportAsk`): an upload of an import list, or an empty one, ends it, and a person taking it back deletes it; it has no age limit, because an ask that nobody answers is still the person's. Each adds its primitives to `BrainSyncDb` (insert, update, read, delete and a list by person, with an explicit `ORDER BY`), and `syncSet` takes `pinnedOnly` and `syncIndexSize` counts the lines of an index for a folder's set. `openConflictsOf` and `syncUploadsOf` list a person's own open conflicts (with the memory's name) and waiting uploads. `contractBrainSync.ts` has a case for each of these, which runs on every adapter.

### Weight, votes and flags (#1400)

`brain_memories` carries `weight_use`, `weight_vote` and `weight_at` (SQLite migration 77, PostgreSQL and MariaDB step 52): the two parts of a memory's weight as of the time they were last written. A part is never rewritten to fade it. It is faded when it is read or added to, by `0.5^(elapsed / half-life)` (`server/src/storage/brainWeight.ts`, which holds no query), so a memory nobody touches costs no write. The use part is capped when it is written, and the weight read is `min(use, cap) + vote`. `brain_votes` holds one row for each person and memory (the person is in its unique key, so fifty sessions of one person are one vote) with the reason and the amount it added; a changed or withdrawn vote takes back only what is left of that amount after fading. `brain_vote_events` is the weight history, one row for each cast, change or withdrawal with the amount and the time, and holds no person: who voted is in the memory log (#1427). `brain_use_days` counts the uses of a memory for each UTC day with no person, and `brain_use_marks` is the one row for each person, memory, day and kind that keeps a use from counting twice; `sweepBrain` removes a mark once its day is two days old. The amounts and the half-life are the settings `brain_weight` (`weightSettings`, `setWeightSettings`), changed by an Admin at `PUT /api/admin/settings` and applying from the change on. A new half-life is recorded as a pending fade, so a weight is faded under the old half-life up to the change and under the new one after, and `setWeightSettings` and `sweepBrain` settle the stored weights and votes in bounded batches; a sweep that a limit stopped goes on at the next. A vote of `unsafe` flags the memory in the same step. `tombstone` removes the weight, votes, events, counts and marks of a memory, so every purge (a trash expiry, a person leaving, an exposed secret) does. `onWeight` tells the search index of a change of weight without a reindex of the text. `contractBrainWeight.ts` holds the cases.

The write path is `MemoryLog` (`server/src/brain/memoryLog.ts`): an entry is noted in memory and written in batches of at most 200 a quarter of a second later (a database that fails keeps them and tries again; at most
50,000 are held), so a session start never waits for the queue. `Fleet.flush()` writes the rest at shutdown. A route is given `fleet.brainFor(who)`, an audited store whose methods that return a memory's text or change a
memory note their entry, and `BRAIN_METHODS` names, for every method of `BrainStore`, whether it is `logged`, `metadata`, `internal` or `system`; a method added to the store does not compile until it is named.
Wired today: `Fleet.searchBrain`, the three log routes and the reporter's routes (#1398, #1400) use that door, so a search, a full open, a create, a change, a link, a delete, a check (as a `change`), a vote and a flag are logged. The agent's save keeps what it does not name through `changeMemory`, which reads the current version to build the save and writes the one `change` entry. The console's routes (#1402 and later) write the other acts through `brainFor` too, and the `session-load` entry is written by the session-start load route (`brainLoadRoute.ts`, #1430). `memoryLog.test.ts` calls every `logged` method and expects its entry, and `brainGuard.test.ts` fails a file that takes the raw store (`storage.brain`) instead of going through `brainFor`, or a route that calls `brainSearch.search` instead of `Fleet.searchBrain`, which writes the one `search` entry of a search (the ids it returned, never the query). Searches run on every prompt, so the entry is one small row noted in memory and written with the batch; it is removed at 180 days with a session load.

### What the search index reads (#1399)

The in-process search index (`server/src/brain/`, [SPEC 13.4](../../spec/13-the-brain/13-04-search-and-weight.md)) reads the store only through `BrainStore` methods, the same on every adapter: `indexBatch` (the active and flagged memories with their current text, by order of creation, in bounded pages), `indexedMemory` (one by id), `indexRevs` and `supersedesEdges` (what the 10-minute check compares), `readableSummaries` (the re-check of a candidate page under the access rules of 13.3, summaries only) and `tagCounts` (the tags a reader can see, counted over the memories they may read). `onChange` is the store's notice of a write: after the write committed and before it replies, each listener is told the ids it changed (a new memory, a save that changed the text, a move, a flag, a trash or restore, the exposed-secret purge, a tombstone, an edge made or removed), and a listener that fails is ignored. There is no table or column for the index: it is derived data, rebuilt from these reads. `contractBrainSearch.ts` holds the cases of the methods and `server/src/brain/searchContract.ts` the differential case, which loads the same memories through each adapter and requires the same results.

### What Chat's search index reads (#1036)

Chat's search (`server/src/brain/chatSearch.ts`, [Orchestrator messaging](13-orchestrator-messaging.md#chat-1034), DECISIONS 91) has no store of its own and no table. It reads the messages through the stores Chat already has (`ChatStoreApi`'s channel, group, group channel and conversation stores, `PeerStoreApi.messages` for the Direct Messages, by their own pages and one-message reads), keeps its index current by wrapping those stores (`watchChatStore`, `watchPeerStore`, so every write through `Storage` tells it), and re-checks every hit through the same reads before it answers. Because it is one engine over the stores' own reads, `chatSearchContract.ts`, run from `contract.ts` over every adapter, writes the same fixtures through each and expects the same results, order and totals from every one.

### Sync of the brain (#1408)

What sync of memory files needs the store to keep ([SPEC 13.5 and 13.9](../../spec/13-the-brain/), DECISIONS 80; SQLite migration 86, PostgreSQL and MariaDB step 61). The queries are `BrainSyncDb`
(`brainSyncDb.ts`), which each adapter writes in its own `brainSync.ts` and which `BrainDb` extends, and the rules are in `brainStoreOver` like the rest of the memory's. `brain_reporters` gets
`sync_direction` (`off` by default; the access store reads and sets it with `syncDirectionOf`, `syncDirectionsOf` and `setSyncDirection`, which keep the mode, the switch and the access). `brain_mirrors`
holds one row for each reporter key, harness, folder id and memory with the base version and the time of the last sync; it goes with its memory and expires after the tombstone retention without a sync.
`trimVersions` keeps a version a live mirror names as its base, and the local side of an open conflict, past the version cap and the sweep, and a purge for an exposed secret (`tombstone`) removes every version
whatever names it, and with it the conflict rows and any upload that names the memory or holds a text with the hash of one of its versions. `brain_trash_marks` is the rolling 24 hours of trashes for a reporter,
one row for each reporter and memory, so a repeated or waiting delete counts once. `brain_sync_uploads` and `brain_sync_upload_items` hold a first or a paused sync's files for their person to approve, cleaned of
controls and hashed the way a version is, and the sweep removes an upload 7 days after it was made. `brain_conflicts` holds a conflict, whose local side is a version on a side branch (parent the base, never the
memory's current version); `resolveConflict` makes a version whose parents are the current version and that side, and moves the mirror's base to the side, making the mirror when the server has none (a restored database). A file's resources carry the ids the memory gave them, so `openConflict` takes an id that is the current version's, the base's or the open side's, and a file in an upload keeps its ids and is hashed with an empty id for a resource that has none yet, as a reporter hashes it (`uploadStub`); the same text sent again is the same conflict, whatever ids the server made for its new resources. `contractBrainSync.ts` holds the cases, and `brain/syncModel.ts` is the model test that runs a sync through them all. `syncSet` (the person's own active and flagged personal memories of a project and, when asked, their Global ones, with each current version's name and hash) and `memoryOfVersion` are what the plan of a sync reads, over the memory queries that exist, and add no table (`syncSet` also says which memories are pinned, for a folder set to Pinned only).

## The brain's switches (#1395)

`Storage.brainAccess` (`BrainAccessApi`) keeps three tables ([SPEC 7.2](../../spec/07-server/07-02-database.md), SQLite migration 67, PostgreSQL and MariaDB step 42): `brain_reporters`, the mode a person chose for one of
their reporters (`sync` or `memory`) with whether the brain is on for it (`enabled`; no row is off, and turning it off sets the mode back to `sync` and the folder sync to `off`, keeping the access, so turning it on never brings Memory mode or a folder sync back by itself, DECISIONS 96), and `brain_agent_maintainers`, the permission for a reporter's agents to act as maintainer in one project. The rules live once, in
`brainAccessStoreOver` (`brainAccessStore.ts`), over a `BrainAccessDb` each adapter writes as one plain query for each method. A reporter key is not a foreign key to `reporters`, so a reporter taken off the list keeps
what its person set; a person's delete and a project's delete take their rows with them. Whether a session has the brain is not stored: `BrainSwitches` (`server/src/brain/switches.ts`) holds, in memory, what the last
report of each session said (its reporter, its person and the machine's option) and reads the Admin's flag and the person's mode at every call, so a switch turned off stops the next call. `contractBrainAccess.ts` holds the cases.

The third table, `brain_reporter_status` (#1693; SQLite migration 99, PostgreSQL and MariaDB step 74), keeps what each person's reporter last said of its offline copy, outbox and status line, as one JSON text for each reporter key. `setStatus` writes only when that text or its person differs, and answers whether anything but the copy's time changed, which is what consoles are told of. `clearStatus` drops it when the reporter states its `brain` option `off`, and `statusesOf` answers one person's rows only, because they name memories. The report parser reads `session.brainState` beside the report and never makes it part of it, so the wall, recordings and logs do not carry it (the types are in `plugin/core/protocol.ts`, re-exported by `storage/brainStatus.ts`).

## The reviewer (#1407)

`Storage.brainReview` (`BrainReviewApi`) keeps four tables ([SPEC 13.6](../../spec/13-the-brain/13-06-the-reviewer.md), [13.9](../../spec/13-the-brain/13-09-storage-limits-and-retention.md), SQLite migration 93, PostgreSQL and MariaDB step 68): `brain_reviewers` (a person's Reviewer switch; no row is off), `brain_review_runs` (a run, bound to one session id with no foreign key, because a run outlives its session's row), `brain_review_reads` (what a run was shown, which is the 500-memory limit and the order of the queue by when each memory was last shown to any run) and `brain_review_proposals` (the review log). The rules live once in `brainReviewStoreOver` (`brainReviewStore.ts`) over a `BrainReviewDb` each adapter writes as plain queries (`brainReview.ts` of each adapter); the row types and limits are in `brainReviewRows.ts`, and `contractBrainReview.ts` holds the cases every adapter runs. A proposal changes no memory: applying an approval is the route's, over the memory store. The text a proposal holds is blanked in the same transaction when its memory is purged, and a proposal is kept 90 days. `fleet/brainReview.ts` (`BrainReview`) is the one service for both doors, the console's and the agent's, and has no Admin door; `brainReviewRoutes.ts` mounts them ([SPEC 13.11](../../spec/13-the-brain/13-11-interfaces.md)). The reporter side is `plugin/core/brainReviewer.ts` (the instruction) and the two tools in `plugin/core/brainTools.ts`.

## Several groups per person (#1390)

A membership is a row of `person_groups` and nowhere else ([SPEC 7.2](../../spec/07-server/07-02-database.md#several-groups-per-person-1390)).
A person in several groups has their spend counted once, in the group they have been in longest (DECISIONS 89). A figure
that needs one group per person takes it from `mainGroupName` in the adapter's `mainGroup.ts`. It is a subquery that gives one name, so a query that
uses it has one row per person or
session however many groups there are. Do not join `person_groups` into a query that adds anything up. The one place that lists every
group of a person is `allGroupsOfOwners` (#1491), for the wall's people and group view: it returns them in the order `mainGroupName`
takes its first from, never joined into a total.
`contractGroups.ts` holds that with a person in two groups.

`PeopleStoreApi` adds and removes one membership at a time (`addToGroup`, `removeFromGroup`). The check for the last
Administrator, the change and its row in `group_changes` are one step, and so are a group's delete and a person's delete
with theirs. Who is told of a line of `group_changes` is written with it, in the same step (`recordTold` in each adapter's `groupNotices.ts`,
over `toldFor` in `groupChannelRows.ts`, which every adapter shares, so the rows and their order are the same), into `group_change_told` by group id and person id (#1488, [SPEC 7.2](../../spec/07-server/07-02-database.md#group-channels-1391)).
The permanent delete of an archived group channel (#1496, migration 74 and step 49, [SPEC 7.2](../../spec/07-server/07-02-database.md#group-channels-1391)) is `requestChannelDelete`, `answerChannelDelete`, `cancelChannelDelete`, `expireChannelDeletes` and `getChannelDelete` on `PeopleStoreApi`, and `ArchivedChannelRow.request`. Each adapter has a `channelDelete.ts` beside its `people.ts` that runs inside the caller's transaction (the SQLite savepoint, `PgDb.tx` and the MariaDB transaction, which the gate serializes as it does for the archive, so no row lock is taken). What is decided (the seven days, the placeholder name `(deleted group <id>)`, who counts toward an open request, the notice detail) is in `channelDeleteRows.ts`, which every adapter shares, and `toldFor` tells a delete's events to every named Admin and no member. An Admin's standing is read inside the transaction each time (`people.revoked_at` and the Administrators group), so a request needs no change when an Admin is revoked or leaves; deleting a person removes their answers with the rest of what they kept. The delete's list of tables is proved on every adapter by `contractChannelDelete.ts`, which counts the rows left through `ContractAdapter.countWhere`.

`revoke`, `restore` and `rotate` take the Admin who acted, as `addToGroup` does, because each writes a line in every live group of the person. The Admin's lists sort over the whole list in the database. A value that can be missing is made `-1` before
it is sorted, so no adapter's place for a NULL matters.

## The PostgreSQL adapter

`server/src/storage/postgres/` implements every interface in `types.ts` over the `pg` driver (#822). `openPostgresStorage` is
what the registry loads for a `postgres://` target. It is built the way the SQLite one is, store by store, and calls the same
contract.

| File | What it holds |
|---|---|
| `index.ts` | `openPostgresStorage`: takes the process lock, opens both pools, migrates both schemas, returns the `Storage` |
| `conn.ts` | `PgDb`: a pool, the transaction gate, `tx` and `savepoint`, the `?` and `:name` placeholders turned into `$n`, and `bigint` and `numeric` turned into numbers |
| `schema.ts` | `MAIN_STEPS` and `ACTIVITY_STEPS`, one baseline step each, and `migrate()` |
| `singleProcess.ts` | The advisory lock (its messages label the database with `urlLabel`, in `storage/urlLabel.ts`) |
| `testing.ts` | `TEST_PG` and `createTestDatabase()`, a throwaway database for each test file, which takes the name of a migrated database to copy with `CREATE DATABASE ... TEMPLATE` (#1620) |
| the other files | One for each SQLite store of the same name, with the SQL kept as close to the original as PostgreSQL allows |

- **Two schemas, two pools.** The fleet, people, reporters, settings and messaging tables are in the schema `podium`. The
  Activity history and the session recordings are in `podium_activity`, on a pool of their own (10 and 4 connections), so a
  slow history write does not hold up a report. Each pool sets its `search_path`, so the SQL names its tables bare. Nothing
  references across the two schemas, as nothing references across the two SQLite files.
- **Migrations.** Each schema has a `schema_migrations` table, and a step is applied in a transaction of its own. The baseline
  is one step equal to the end state of SQLite's 25 migrations. A later change adds a step with the next number.
  SQLite has 100 numbered migrations, and the `podium` PostgreSQL and MariaDB schemas have steps 1 to 75. Migrations 35 to 46 are steps 11 to 22 (35 is step 11, 36 is step 12 for the resume window, 37 to 42 are steps 13 to 18 for the daily rollups, 43 is step 19, 44 is step 20 and 45 is step 21 for the public channels and 46 is step 22 for editing and deleting a person's own message: `edited_at`, `deleted_at` and `author_id` on `group_messages`, `public_messages` and `peer_messages`, with each adapter filling `author_id` of the messages already stored by matching the author's name to a current person). Chat (#1034) added four, each mirrored by a PostgreSQL main step in the same PR: migration 31 is
  step 7 (`author` and `hidden_at` on `peer_messages`, the tables `group_messages`, `public_messages` and `chat_read_state`) and
  migration 32 is step 8 (`peer_rights.paused_by`), migration 33 is step 9 (`peer_rights.paused_by_admin` and the table `chat_admin_reads`, an Admin's readings) and migration 34 is step 10 (`chat_admin_reads.kind`, which tells a reading from an Admin's pause, resume, disconnect, reconnect or remove all). Migration 44 is step 20 (`chat_admin_owed`, one row for each person an Admin record is owed to and has not seen, so a person's overview reads their own rows; the store fills it once from the older records' lists, and an owed row ends 90 days after the record's last read). Migration 45 is step 21 (#1035: the column `public_messages.channel`, whose default `general` makes every earlier message General's, and the table `public_channels`, the catalogue of the public channels beside General, with a unique `link_key` so one link has one channel). The columns and indexes are the same in both ([SPEC 7.2](../../spec/07-server/07-02-database.md#what-chat-keeps-and-where-1034)),
  and `adapters.test.ts` fails if one has what the other lacks. An existing `peer_messages` row migrates as an agent's message
  (`author` defaults to `agent`), and `contractUpgrade.ts` has an upgrade case for it in each adapter.
  Each fact lives in one place (#1296): migration 54 (PostgreSQL and MariaDB step 30) drops the columns and indexes nothing read or that held what another column holds
  (`group_messages.owner`, `group_id` and the index `group_messages_channel`, `public_channels.created_by`, `peer_messages.handed`, the index `peer_requests_owner` and `conversations.created_by`), and `updated_at` on the three message tables,
  which is the newest of a message's `created_at`, `edited_at`, `deleted_at` and its mentions' `stateAt`, so `toChannelMessage` and `toConversationMessage` work it out and the wire's `updatedAt` carries that value. Migration 55
  (step 31) makes `chat_read_state` `(person_id, thread, unread, mentions)` with the key `(person_id, thread)`: the name key `person`, its second index, `last_read` and `updated_at` go, and so do the rows at zero and the rows of no person.
  Migrations 56 to 58 (steps 32 to 34) go on: `conversation_deliveries` loses `conversation_id` and its key is `(message_id, member_kind, member_ref)`, so the retention delete finds its rows by the key and a conversation's deliveries are those of its messages; `chat_admin_owed` loses `person_key` and `chat_admin_owed_person`, and its key is `(person_id, thread, admin_key, started_at)`; and `chat_admin_reads.seen`, which held `[]`, goes after the owed table is filled once from the older records' lists, which is a step now and not the first use of the store. `people` of an Admin record stays. Migrations 56, 57 and 59 are also where SQLite lays three tables out without a rowid, see [Physical layout](#physical-layout). Migration 60 (step 35) adds an index that begins with `seq` to the five tables whose insert numbers its row with `MAX(seq) + 1` (`<table>_counter`), so the insert no longer reads a whole index, and `peer_messages_owner` on `(owner_id, sent_at, seq)` for the reads of one person's Direct Messages, in the order they sort in (an index on `owner_id` alone lost to the `seq` index on MariaDB for the lookup of an agent with no message; on PostgreSQL it is as fast once the table has statistics, but every adapter has the same index, see [SPEC 7.2](../../spec/07-server/07-02-database.md)). The `seq` indexes cost about 12, 23 and 51 bytes a row on SQLite, PostgreSQL and MariaDB, and the owner index 21, 41 and 69. On PostgreSQL `CREATE INDEX` blocks writes to its table while it builds (about 0.1 s for each million rows) and MariaDB builds online; the server serves nothing until the migration steps finish, which took 0.3 s on SQLite, 0.6 s on PostgreSQL and 1.1 s on MariaDB for 100,000 messages with 200,000 deliveries. Migration 64 (step 39) adds `reporter_build` and `reporter_nightly` to `reporters` and `reporter_nightly` to `sessions`, so a console can label a development or nightly reporter (DECISIONS 84); a row stored before has none, `contractFleet.ts` holds the case and `contractUpgrade.ts` the upgrade, run on every adapter. Migration 61 (step 36) keys `peer_owner_settings` by `owner_id` and drops `owner_lower` and `peer_owner_settings_owner_id`, which stored the person's id a second and a third time; the table has a row for each person, so for 1,000 rows it took 1.3 ms on SQLite (made again, 94 KB to 53 KB after a `VACUUM`), 2 ms on PostgreSQL and 7 ms on MariaDB (one `ALTER TABLE`, one rebuild).
  What the upgrade costs and frees: a new database gets the full saving, and an existing one stops growing into the dropped columns at once. SQLite's file does not shrink at the migration, and it can grow while `group_messages` is made again (about that table's size plus its indexes, so the disk needs that much free space plus the WAL); the freed pages are then reused, and the file shrinks only after a `VACUUM`, which the app never runs on the main database. On PostgreSQL the `DROP COLUMN`s only change the catalog, and the space comes back on `VACUUM FULL`. On MariaDB each `ALTER TABLE` rebuilds its table, and step 30 does that once for each table.
  `oneHome.test.ts`, `oneHomeB.test.ts` and `oneHomeC.test.ts` in each adapter's folder read the tables before and after on rows an older database holds, and MariaDB's run each step again after it stopped half way.
  A migration that rewrites rows is covered by `contractUpgrade.ts` (#892): each adapter builds a database at the schema before it
  (`sqlite/upgradeTesting.ts`, `postgres/upgradeTesting.ts`), loads the same rows, and the case reads them back through `Storage`. The seeders can also link a seeded reporter to sessions, which is how a case builds a key the stores never write themselves, such as one with its prefix in another case (#943).
- **Text.** Every text column is `COLLATE "C"`, so bytes compare as they do in SQLite, whatever locale the database was made
  with. `podium_lower(x)` folds ASCII only, like SQLite's `lower()`, and the stores use it where the SQLite stores use `lower()`.
- **Values.** `PgDb` converts `bigint` and `numeric` to numbers, and throws if a whole number would lose digits. Flags stay
  0/1 columns, and the stores turn them into booleans where the SQLite stores do.
- **The transaction.** `tx` takes a client from the pool for the whole callback and takes transactions one at a time through a
  gate, and a statement made outside a transaction takes its turn at the same gate, so a call from another task waits while a
  transaction is open and a read then a write inside one is a single step, as the SQLite lock made it (#1007). Calls
  outside a transaction therefore run one at a time, as they do on SQLite. A call made inside the callback, or a nested `tx`,
  joins the open transaction through the async context, which also means a call started inside the callback and left
  running joins it and must finish before it ends. `savepoint` is used for the steps `peerRights` and `personCerts` can undo alone.
- **One process.** At start, a client of its own takes `pg_try_advisory_lock`. If another Podium holds it, the server stops with
  a message naming the database (host, port and name) and exits non-zero. It is released at `close`, or when the connection
  ends.
- **Maintenance.** There is no `VACUUM` or checkpoint. Autovacuum owns the space, so the Activity history's compaction does
  nothing and frees 0 bytes.
- **Order.** A query that could tie ends on `seq` or `id`. SQLite's migration 25 adds the `seq` columns the two `rowid`
  orderings need, so both adapters answer the same. A list that a caller can see states its order in both adapters, and neither leaves it to the table's storage order (#890):
  open peer requests end on `seq`, an insertion number (SQLite migration 26, PostgreSQL step 2) that a generated `id` cannot give, which a request made after the upgrade gets as `MAX(seq) + 1` in both adapters. A request that already existed at the upgrade has no recorded insertion order in PostgreSQL, so both adapters number those by `created_at` and then `id`, and two of them that tie list the same in each (#916; SQLite migration 26 was changed to match, which does not touch a database that already ran it), `clearedInto` on `id` after the start time,
  and the spend queries, the reporter keys, the reporter versions seen, the rollup days and each rollup table's rows end on a key.
- **NaN and NUL (#1007).** Both adapters store a NaN as NULL (SQLite does so itself; PostgreSQL's `bound()` in `conn.ts` converts it) and
  remove a NUL from text where they bind a value (`sqlite/bind.ts` and `bound()`), so the stored data is the same. The report
  validator and the Admin routes already refuse both, so this changes nothing a person can send. One divergence is accepted and
  stays in PostgreSQL's `known` list: a fraction, an infinity or a number of 1e21 or more sent to an integer column or compared
  with one makes PostgreSQL throw where SQLite accepts it. The HTTP edge refuses those numbers; the store has no typed validation.
- **No password in the open.** The label in the log and in `/health` is `host:port/dbname`.
- **Version.** PostgreSQL 17 is the version supported and the one tested: CI (`Test with PostgreSQL`, and Sonar's coverage run) uses
  `postgres:17`, `npm run test:db` the same, and the end-to-end suite `postgres:17-alpine`. Other versions are untested.

The PostgreSQL tests need `PODIUM_TEST_PG` to name a server, and the MariaDB tests `PODIUM_TEST_MARIADB` ([CONTRIBUTING](../../../CONTRIBUTING.md)). A run without one fails and names the adapter, because a run that leaves one out is not a pass; `PODIUM_TEST_ONLY=<kinds>` leaves the others out on purpose and the run prints which were NOT RUN, which is not a pass for a pull request (`npm run test:db` runs every adapter, with a throwaway container for each one that needs a server). A run with a variable and no server fails too (`server/src/storage/serverGate.ts`, `postgres/gate.ts`, `mariadb/gate.ts`). CI runs them in the `test-postgres` job (`Test with PostgreSQL`, on PostgreSQL 17) and in the `test-mariadb` job (`Test with MariaDB 11.4`, on MariaDB 11.4), one version each. The "Protect development and main" ruleset requires `Test with PostgreSQL` and `Test with MariaDB 11.4`; the "Release checks on main" ruleset requires `E2E summary`, which fails when the release PR's end-to-end job, a run on every database in `e2e.yml`'s list, fails or is skipped.

**One failure, all adapters (#1008).** A failure of the contract or the differential test on any adapter fails the whole run and names the adapter. The fix makes the case pass on every adapter. A case is never skipped or loosened for one adapter; a difference that is not a defect is a listed exception in `contractSame.ts`, and a defect another issue owns is in that adapter's `known` list with the issue that fixes it (reported as a warning, a failure with `PODIUM_DIFF_STRICT=1`, and a failure once the case passes, so the entry has to go). A new adapter needs more than its folder and its registration; [Adding an adapter](#adding-an-adapter) lists every step, and the guards that fail when one is missing.

## The MariaDB adapter

`server/src/storage/mariadb/` implements every interface in `types.ts` over the official `mariadb` driver (#823).
`openMariaDbStorage` is what the registry loads for a `mariadb://` target. It is built store by store from the PostgreSQL
adapter, with the SQL changed where MariaDB needs it, and passes the same contract. How to run it is in
[Using MariaDB](../../SERVER.md#using-mariadb).

| File | What it holds |
|---|---|
| `index.ts` | `openMariaDbStorage`: takes the process lock, opens both pools, migrates both sets of tables, returns the `Storage`. A start that fails at any step after the lock, and a close whose first step fails, still close every pool and release the lock |
| `conn.ts` | `MariaDbConn`: a pool, the transaction gate, `tx` and `savepoint`, the `:name` placeholders turned into `?`, the reserved column names (`key`, `loop`, `by`) quoted where they are names (not in `ORDER BY`, `PRIMARY KEY` and the like, and never inside quotes, read as the session's SQL mode reads them), the session settings, `bound()`, `bigint` and `DECIMAL` turned into numbers, `asciiLower`, and `parseTarget` for the URL |
| `schema.ts` | `MAIN_STEPS` and `ACTIVITY_STEPS`, numbered as PostgreSQL's steps, and `migrate()` |
| `singleProcess.ts` | The named lock on a connection of its own, taken again if that connection drops |
| `testing.ts`, `gate.ts`, `globalSetup.ts` | `TEST_MARIADB` and `createTestDatabase()`, a throwaway database for each test file, `readPristine()` and `resetTo()` (#1620), which bring a used database back to a migrated one's state (rows and AUTO_INCREMENT counters) so the contract can reuse it, and the gate that fails the run when `PODIUM_TEST_MARIADB` is set and no server answers |
| `contractAdapter.ts`, `upgradeTesting.ts` | The adapter as the storage tests see it (a closed contract database is reset and handed to the next case, and one that does not come back is dropped), and a database built at the oldest step for the upgrade cases, which is never reused |
| `upserts.test.ts` | Every `ON DUPLICATE KEY UPDATE` and every insert guarded by `NOT EXISTS` in the adapter, checked against its table's keys, and the guard that refuses an `INSERT IGNORE` |
| the other files | One for each store of the same name in the other adapters |

- **One database, two sets of tables, two pools.** The fleet, people, reporters, settings and messaging tables and the
  Activity history and recordings (`entries`, `stored_sessions`, `loops`, `rec_sessions`, `rec_entries`) share one database
  under their plain names, which do not overlap. The two sets are on pools of their own (10 and 4 connections) and each has its own
  record of steps, `schema_migrations` and `activity_schema_migrations`, so a slow history write does not hold up a report, as
  with the two SQLite files and the two PostgreSQL schemas. Nothing references across the two sets.
- **Migrations.** The steps are PostgreSQL's, one for one: main step 1 is the baseline, and each later step has the same number
  and makes the same change, so "PostgreSQL main step N" in [SPEC 7.2](../../spec/07-server/07-02-database.md) is MariaDB main step N too.
  MariaDB commits each DDL statement on its own, so a step is not a transaction. Every statement is written to be run twice
  (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, an insert that skips a row that is there), and `migrate()` records a step after its
  last statement, so a runner stopped part way through runs the whole step again and ends in the same state. A test stops the runner
  between statements (`schema.ts` takes a hook for it) and starts it again. `migrate()` also runs `ALTER DATABASE` to the
  character set and collation below at every start.
- **Text.** Every text column, the database's default and every connection are `utf8mb4` under `utf8mb4_nopad_bin`, so bytes
  compare as they are, a trailing space counts, and `Ed` and `ed` compare as SQLite compares them. A text column that is a key or in
  an index is a `VARCHAR` with a length (ids 255, reporter keys 383, the link 760, the rollup key parts 32 to 255, a model 191),
  because an index key holds at most 3072 bytes; the others are `LONGTEXT`. The connection runs in strict mode, so a longer value
  is an error, never cut. `asciiLower(x)` folds ASCII letters only, with one `REPLACE` per letter, where the SQLite stores use
  `lower()`: MariaDB's `LOWER()` would also fold `É`.
- **SQL mode.** Each connection sets `STRICT_ALL_TABLES`, `ANSI_QUOTES` (so `"x"` is a name, as in the other adapters' SQL),
  `PIPES_AS_CONCAT` and `NO_ENGINE_SUBSTITUTION`, and `READ COMMITTED`, which is what the PostgreSQL adapter runs at.
- **Upserts.** `ON CONFLICT (...) DO UPDATE` is `ON DUPLICATE KEY UPDATE`. `INSERT OR IGNORE` and `ON CONFLICT DO NOTHING` are
  `ON DUPLICATE KEY UPDATE <column> = <column>`, which changes nothing on a duplicate, or, for `insertEvent`, which answers whether
  the row was new, `INSERT ... SELECT ... WHERE NOT EXISTS` on the event's id. MariaDB's `INSERT IGNORE` is not used: it would also
  turn a value too long for its column, a NULL into a NOT NULL column and a missing parent row into warnings, and store a cut value
  or nothing with no error. `ON DUPLICATE KEY` does not name the key it conflicts on, so on a table with two unique keys it could change
  the wrong row. `upserts.test.ts` reads every such statement in the adapter and fails unless exactly one unique key of its table
  can conflict (for a `NOT EXISTS` guard, unless it compares exactly one unique key), fails on any `INSERT IGNORE`, and runs the
  statements beside a neighbor that shares part of the key, and with a value too long for its key column, which must be refused.
- **A write that reads its own table.** MariaDB takes neither a `LIMIT` inside `IN (...)` nor a subquery on the table a `DELETE`
  or `UPDATE` changes. Those statements read through a derived table (`person_machines`' trim, step 2's numbering of
  `peer_requests`) or limit the `DELETE` itself (`DELETE ... ORDER BY ... LIMIT ... RETURNING` for a chunk of recordings).
- **Values.** The driver hands a `BIGINT` back as a `bigint` and a `DECIMAL` (a `SUM`, an `AVG`) as text; `MariaDbConn` turns
  both into numbers and throws if a whole number would lose digits. Flags are 0/1 columns, as in the other adapters.
- **The transaction.** As on PostgreSQL: `tx` takes a connection from the pool for the whole callback, transactions and every
  statement made outside one take turns at one gate (#1007), a nested `tx` joins the open one through the async context, and
  `savepoint` is used where `peerRights` and `personCerts` undo a step alone. MariaDB keeps a savepoint after a rollback to it, so
  it is released too. A transaction that fails is rolled back and its connection goes back to the pool; only an error the driver
  marks fatal (a lost or killed connection) destroys it instead. Unlike PostgreSQL, and as on SQLite, a failed statement undoes only
  itself and the transaction goes on.
- **One process.** At start, a connection of its own, kept outside the pools, takes `GET_LOCK('podium:<hash>', 0)`, where the hash
  is of the database name (a lock name is per server and at most 64 characters). If another Podium holds it, the server stops with a
  message naming `host:port/dbname`. If the connection drops, the lock is taken again on a new one (5 tries, 500 ms apart); when that
  fails or another server has it, every store call rejects and the server stops. The lock is released at `close`.
- **Maintenance.** There is no `OPTIMIZE TABLE`: InnoDB reuses the space of removed rows, and rebuilding a table would lock it.
  The Activity history's compaction does nothing and frees 0 bytes.
- **NaN, NUL and surrogates.** `bound()` in `conn.ts` stores a NaN as NULL and removes a NUL from text, as the other adapters do,
  and turns a lone surrogate into U+FFFD, which is what the other two hand back for it. An infinity is refused there with a plain
  message, since MariaDB has no literal for it.
- **The one known divergence.** A fraction sent to an integer column is rounded by MariaDB half away from zero and stored with no
  error (1.5 as 2, -2.5 as -3), where SQLite stores it as it is and PostgreSQL throws; a number of 1e21 or more is refused. It is
  in MariaDB's `known` list under #823, as the same input is on PostgreSQL's. The report validator and the routes refuse these
  numbers before any store is called, so it is not reachable over HTTP.
- **No password in the open.** The label in the log, in `/health` and in the lock's messages is `host:port/dbname`, and the driver
  is told not to put bound values in an error.
- **Version.** Podium supports MariaDB 11.x and tests one version, 11.4, the long-term release: CI (`Test with MariaDB 11.4`, and
  Sonar's coverage run) uses `mariadb:11.4`, `npm run test:db` the same, and the end-to-end suite `mariadb:11.4.14`. Other
  versions are untested. The SQL needs `RETURNING` and `ADD COLUMN IF NOT EXISTS`, which MariaDB 10.5 also has, but nothing older
  than 11.4 is run. The adapter does not check the server's version at start. MySQL is not supported.

## Physical layout

How a table is laid out on disk is not a table, column, index or key, and no store call can see it, so `adapters.test.ts` cannot find it by comparing names ([DECISIONS 78](../../decisions/78-an-adapter-may-differ-in-physical-layout-when-the-difference-is-declared-and-checked.md), #1296). SQLite stores a table with a composite text key twice, in the row and in the key's index, unless the table is made `WITHOUT ROWID`; MariaDB's InnoDB keeps a row once, in its clustered primary key; PostgreSQL keeps a key beside its row and has no layout that stores it once. So SQLite lays four tables out without a rowid (`conversation_deliveries`, `chat_admin_owed`, `chat_read_state` and the Activity history's `loops`), and the other adapters have no such step.

A layout that differs is declared in its adapter's folder, in `PHYSICAL` of `sqlite/contractAdapter.ts` (`physical` on the adapter), with the table, the option, the reason, the gain as measured and the contract case that holds the data the same on every adapter. Each adapter also reads the layouts of its own tables from its database (`layouts()`), and `adapters.test.ts` fails for a layout that is there and not declared, a declaration that is not there, a declared table another adapter does not have, and a case that is not in the file it names. The list is for layouts, and `PHYSICAL` in `contractSame.ts` is for reported values (`fileBytes`, `freed`), so the two are not mixed. A table kept `WITHOUT ROWID` has no `rowid` and returns a scan in key order, not insertion order, so every list query on it has an `ORDER BY`, which `scripts/storage-order-parity.mjs` holds.

## Adding an adapter

A database is one folder and one registration in the server, as above. The tests and the tooling around them need more, and each
step has a guard that fails when it is missing.

| Step | Where | What fails without it |
|---|---|---|
| The adapter: every interface in `types.ts`, its schema and migrations, `contractAdapter.ts` with its `known` list, its `physical` list and `layouts()`, `testing.ts`, and a `gate.ts` and `globalSetup.ts` for its test server | `server/src/storage/<kind>/` | The compiler, and `adapters.test.ts` for a method with no case or a table, column or index the others do not have |
| The registration, with its `testing` entry and its `label` | `server/src/storage/index.ts` | `adapters.test.ts` and `scripts/db-adapters.test.ts` |
| For a database on the network: its `password` and `reach` entries in the registration, a `reach.ts` that sorts its driver's errors, and `reach()` on its `contractAdapter.ts` | `server/src/storage/index.ts`, the adapter's folder | The build, since `reach()` is required on a contract adapter; `contractReach.ts`, run by `adapters.test.ts`, then checks the wait and the password file on that kind. An adapter whose `reach()` returns null is checked as a file kind, and fails there unless its target is a file |
| Its folder in `ADAPTERS` and its driver's names | `server/src/storage/neutral.test.ts` | The same test: an unlisted folder is read as app code, which may not name a database |
| Its folder in the lists of adapter folders these tests skip or read: the Admin read registry's scan, and the Chat separation check | `server/src/fleet/adminReads.test.ts`, `server/src/storage/separation.test.ts` | `adminReads.test.ts` reads the adapter's store methods as unregistered Admin reads; `separation.test.ts` does not check the new adapter's `chat.ts` |
| Its `globalSetup.ts` | `globalSetup` in `server/vitest.config.ts` | Nothing directly: with the variable set and no server answering, the run then fails test by test instead of once (`postgres/globalSetup.ts` also runs the "not set" check for every registered adapter) |
| Its kind, scheme, test server variable, its test and end-to-end images (one tested version), port, readiness and reset commands | `DB_ADAPTERS` in `scripts/db-adapters.mjs`, which `scripts/db-servers.sh` and `scripts/e2e-up.sh` read | `scripts/db-adapters.test.ts` |
| Where its NULLs sort, and whether it has `NULLS FIRST` and `NULLS LAST` | `DIALECTS` in `scripts/storage-order-parity.mjs` | The script, in `npm test` |
| How to make and drop a throwaway database on its server | `SERVERS` in `scripts/throwaway-db.mjs` | `scripts/throwaway-db.test.ts` |
| A job that runs the server tests through `scripts/ci-in-containers.sh --kinds <kind>` (the script starts the database on the version its entry names and sets the test server variable) | `.github/workflows/ci.yml` | `adapters.test.ts` and `scripts/db-adapters.test.ts` |
| Its kind in the `--kinds` list of the `coverage` job | `.github/workflows/sonar.yml` | `scripts/db-adapters.test.ts` |
| Its service and test server variable in the `test` job, which still uses `services:` on a GitHub-hosted runner | `.github/workflows/nightly.yml` | `scripts/db-adapters.test.ts` |
| Its kind in the `DATABASES` default and in the `case` that checks the list | `.github/workflows/e2e.yml` | `adapters.test.ts` and `scripts/db-adapters.test.ts` for the default; nothing for the `case`, which then refuses the kind at run time |
| Its folder in `sonar.cpd.exclusions`, since it mirrors the SQLite adapter by design | `sonar-project.properties` | Nothing; SonarCloud reports it as duplicated |
| The new CI check names, for the maintainer to add to the "Protect development and main" ruleset | The PR body | Nothing: only the maintainer edits the ruleset |
| A URL form, the version tested and the limits for whoever runs it, and the adapter's section on this page | `docs/SERVER.md`, this page, `docs/atlas/` | `node scripts/atlas-functions.mjs --check` for a file the atlas names |

## What is not shared between processes

Open asks, sign-ins and lockouts stay in one process's memory, as they were. The storage layer does not move them, and two
server processes on one database would not see each other's. Podium is still one process per database. On PostgreSQL the
advisory lock enforces it and on MariaDB the named lock: a second server on the same database refuses to start. There is no data
migration from a SQLite file, and no read replica or high availability.

## Small timing differences

Behavior is meant to be unchanged. A differential run of the old and new builds over the same data
(`scripts/podium-golden.mjs capture` and `diff`) found no difference. These small differences in timing are known.

- A history write for Podium's own entry is queued behind earlier ones. A test that checks the history right after the action
  awaits `fleet.flush()` first.
- The log lines for a respond or recording event are written a few ticks after the action, once the session's name has been
  read.
- A request answered 401 or 403 waits for its `reporters.rejected` write, and so waits behind a transaction that is open.
- After recording is switched off, the stop marks are written a moment later. The setting is already off in memory, so nothing
  more is accepted from that moment.

## Next

- [Other server parts](18-other-server-parts.md) lists the smaller parts that sit on top of these stores.

<!-- nav:start -->
---

Previous: [Other server parts](18-other-server-parts.md) · Up: [Components](README.md)
<!-- nav:end -->

## Access notices and the join, read and leave alert (#1433)

Two stores answer to [SPEC 13.13](../../spec/13-the-brain/13-13-the-record.md): `Storage.accessNotices` (`AccessNoticeApi`) and `Storage.accessAlerts` (`AccessAlertApi`). Their tables are new in SQLite migrations 79 and 80, PostgreSQL and MariaDB steps 54 and 55 ([SPEC 7.2](../../spec/07-server/07-02-database.md)), and each adapter holds its own copy, with the same contract cases (`contractAccessNotices.ts`, `contractAccessAlerts.ts`) passing on all three.

- **`access_notices` and `access_notice_told`.** One `access_notices` row for each change to one project (a person put in or taken out of a group, created in one, revoked, restored or deleted, a project assigned to or taken off a group, a maintainer appointed or ended), and for each project a group gives, one line when the group is archived or unarchived, which only keeps a line in the project's record and tells nobody here (the group's own notice does, [group notices](#several-groups-per-person-1390)). It has no foreign key and holds names as they were, so it is the permanent record. `access_notice_told` names who is told and why (`person`, `maintainer`, or `member` or `admin` when the project has no maintainer). `AccessNoticeCore` (`accessNoticeCore.ts`) writes both inside the transaction of the change itself: the people and project stores are wrapped, so every way in is covered, and a notice is written in the same transaction as its change. It reads who had access before and after the change, which is why `AccessNoticeDb` holds the questions "the projects a person reaches", "the maintainers" and "who keeps access another way" (`accessVia`).
- **`access_windows`, `access_alerts` and `access_alert_told`.** A window is opened when an Admin's act gives a person access to a project (`gained`) and closed when the access is given up (`lost`); closed inside 24 hours with a read of the project's memories in `brain_log` between (`readCounts`), it raises an alert, whose row keeps for good and whose `access_alert_told` rows are who is told. The rules are in `accessAlertStoreOver` (`accessAlertStore.ts`) and which acts open or close a window is the route's to say (`AccessWatch`, `server/src/admin/accessWatch.ts`, compares the projects a person reaches before and after).
- **Time and limits.** Every method takes the time as an argument. A notice or an alert is owed for 30 days (`ACCESS_NOTICE_SHOWN_MS`, `ACCESS_ALERT_SHOWN_MS`) and a window lasts 24 hours (`ACCESS_ALERT_WITHIN_MS`); at most 200 notices are owed to a person at once. Neither is a setting. The hourly retention calls `sweep` on both stores: it removes who was told after 30 days and the windows after 24 hours, and never the notices or alerts themselves. A failing sweep is logged and does not stop the rest of the retention.
- **`BrainStore.projectsShown(sessionId)`.** The projects whose memories a session was shown, with how many distinct memories of each (never a text, never a person's own memory), read from `brain_shown`, the record of #1406 (no scan of the memory log and no limit; what was noted and is not written yet is written first). `ProjectReads` (`server/src/fleet/projectReads.ts`) uses it to tell a project's maintainers of an Admin who is not a member of it reading a session that was shown its memories. `ProjectStoreApi.record` reads a project's record for its maintainers, from `project_changes`, `access_notices`, `access_alerts` and the log's project-memory touches.
- **A group with no channel is archived and unarchived like any other.** A group of fewer than two people has no channel, and deleting it archives the group row only (`groups.archived_at`). `ARCHIVED_FROM` is `groups g LEFT JOIN gchannels c`, so `listArchivedChannels` lists it too (`ArchivedChannelRow.grp` is null, its archiver none and its messages 0), and `unarchiveGroup` restores it without a channel row to bring back. A group deleted for good (`groups.deleted_at`) is not listed.

## Replaced credentials (#1434)

`Storage.credentialHistory` (`CredentialHistoryApi`) keeps two tables ([SPEC 7.2](../../spec/07-server/07-02-database.md), SQLite migration 68, PostgreSQL and MariaDB step 43): `credential_replacements`, one row for each Rotate token, Issue new
token and Reissue config (who did it, as the name it had then and its `people.id`, null for the admin secret; when; the fingerprint of the certificate a reissue ended; and the first console sign-in or reporter connection with the new credential),
and `credential_replacement_told`, the people told of each: the person and the maintainers of the projects they are in. Both go with their person. The key `id` is made by the server (a UUID), so every database has the same one; `seq` is the database's own insertion order (an identity column), and every list is newest first and ends on `seq`, because a generated id is no order for two rows at one time. The store has no method that changes or removes a row but the first-use mark, which only fills a blank, so a session holding the new credential cannot clear the person's record. The rules live once, in
`credentialHistoryStoreOver` (`credentialHistoryStore.ts`). `CredentialReplacements` (`server/src/fleet/credentialReplacements.ts`) is what the routes call: the Admin routes record in the same transaction as the change, so a record that cannot be
written stops the act, and the caches are dropped and the consoles told only after the commit (`replaced()` returns what to call then); a Reissue config for a person who never had a certificate records nothing; the report reply carries a callout of each notice owed (30 days, three lines, the rest counted) to the person's reporter sessions, each a whole sentence with its time in UTC and a `span` that marks where the time is, which a newer reporter tells in its own local time because the server does not know the person's zone (an older reporter ignores `span` and shows the sentence as it is), and with the projects a maintainer is told for worked out at read time from the projects they maintain that the person is in (nothing about them is stored); `certAuth` asks it who replaced a refused certificate. `contractCredentialHistory.ts` holds the cases.
