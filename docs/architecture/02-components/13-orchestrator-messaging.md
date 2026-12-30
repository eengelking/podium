---
title: "Orchestrator messaging"
description: "How orchestrators send messages to each other through Podium, with rights, settings and routes."
group: "Project internals"
order: 13
---

# Orchestrator messaging

Files: `server/src/fleet/peerTypes.ts` and `peerRoutes.ts`; the stores `peerSettings.ts`, `peerRights.ts`, `peerMessages.ts`, `peers.ts` and `peerService.ts` in each adapter's folder under `server/src/storage/`; `scripts/podium-peers-demo.mjs`; the mod's `plugin/core/peers.ts` and the messaging block in
`plugin/claudecode/hooks/register.ts`; the console's `MyReporters.tsx`, `useMyPeers.ts`, `peers.ts`, `components/PeerRights.tsx` and
`components/PeerLimits.tsx`; Admin's `admin/ReporterMessaging.tsx`; Traffic's `Traffic.tsx`, `trafficData.ts`,
`useTraffic.ts` and `components/TrafficMap.tsx` (deprecated in 1.6, replaced by Chat; see [Chat](#chat-1034)). Issue #412 builds the server half of #347, #414 the mod, #415 My
reporters, #416 the Admin's pages, #417 Traffic and #436 an owner's stricter limits; the rules are in SPEC 5.3, 7.7 and
8.1, and the reasoning in DECISIONS 37. How a person sets it up and uses it is in [MESSAGING.md](../../MESSAGING.md).

**Parts.** `peerTypes.ts` is the contract: the words (reporter, link, conversation), the rows and the two store
interfaces. `PeerRights` keeps the rights between reporters, each owner's defaults and stricter limits, and the
requests the owner answers. `PeerMessages` keeps the live directory of orchestrators (memory), the messages
(`peer_messages`) and Podium's notices to an orchestrator (memory). `PeerMessages` sees the rights only through the
narrow `PeerRightsView`, so each store is tested alone. `PeerSettings` holds the Admin's limits and retention in one
`settings` row. `PeerService` (`peers.ts`) joins them, and the fleet owns one, as it owns `RespondStore`. It builds its
reporter lookup from its own `ReporterStore` on the same database.

**Flow.** The report route records the reporter (`ReporterStore.record` now returns its key), then calls
`fleet.peers.note` with the session, the key and the token's person. The reply spreads `peerReplyFor`, which checks the
switches the server knows of and asks `PeerService.reply` for the deliveries (messages whether it is running or idle, but none while it
has a permission prompt open, #1252, DECISIONS 70) and the open requests about that reporter. A send resolves `to` (`#id`, `name@machine`, or `name@machine#id`) among the live directory, where every agent has a server-given id from `agent_ids` (never reused, one row per session id, #1284) and a name no other live agent of its owner holds (`settleName`), checks the right, the
length, the rate and the round trips, and stores the message as `ready` or `approval`. The next report that may take it hands it
over (`handed`), and the mod's result moves it to `delivered`, `queued` or `dropped`.

**Same owner, in the store.** Every write that joins two reporters goes through `PeerRights.pair`, which refuses two
owners, a reporter on the admin secret or owned by `Admin`, and a browser's person who is not the owner. The message
store resolves `to` only among the sender owner's orchestrators, so a message to another person's orchestrator is a
`404` before any right is read. Neither depends on the routes for this.

**Logs.** The stores take a `trail` callback and log nothing. `wirePeerLogs` in `peerRoutes.ts` turns each trail into an
Admin log row and a `peers.*` server log event, and sets `PeerService.withSource`, so a row names the address of the
request that caused it (`server` for a sweep). The Admin router writes through the same trail, with the Admin as actor,
so a proposal or a pause is logged once.

**Routes.** The mod's routes are on the fleet router. The owner's routes go on responding's browser router through
`RespondDeps.extendBrowser`, so they share its sign-in cookie, cross-site check and no-store header, and
the sign-in is open whenever authentication is on (DECISIONS 86), so a browser can sign in while only messaging needs it. The Admin's routes are in
`adminRouter.ts`, which gets the service as `peers`.

**Where it departs from the design.** The issue left the meaning of a link to the build, and the design says "round
trips on a link". A link is a reporter pair here (pause, remove, rate and retention go by it, as the Traffic mockup's
Remove link names two machines), and round trips are counted per conversation between two orchestrators, as the
Traffic mockup shows them per line. Notices to a sender ride the same reply list as messages (`kind: "notice"`), so the
mod has one list, one result route and one dedupe. SPEC 7.7 records both.

**The mod (#414).** `plugin/core/peers.ts` is pure: the tools' words, the frame a peer message is submitted under, the
request lines and toasts, and short ids. `plugin/core/peerTools.ts` defines the four tools once (name, description, input
schema, what each does with a call and how its outcome reads), and `RequestBook` there keeps the open requests,
so a harness only registers the tools, says who called and whether the session takes part, and makes the one HTTP call
(#1312). The messaging block in `register.ts` is kept apart from responding: peer
deliveries and requests have their own `Transport` fields (`peers`, `peerDeliveries`, `peerRequests`), and a message
only ever becomes a framed `$.prompt.submit`. Results share responding's outbox and `acted` dedupe but post to the
peers result route. A tool call waits on a `PeerCall` queue that `flush` drains (`sendPeerCalls`), so the call is
made by the timer with the report's credential and backoff. `redactText` in `diffRedact.ts` runs the diff redactor
over free text. The OS is parsed in `machine.ts` (`osFromSwVers`, `osFromOsRelease`, `osFromVer`, `cleanOs`).

**My reporters (#415).** The page is a flag on `FleetApp`, like the Board, and takes the middle column's place between
the rail and the Activity panel (#446). `usePanes` takes the page's name and keeps one set of
collapsed flags per page (`podium.collapsed`, `.board`, `.reporters`). `useMyPeers` lives in `FleetViewBody`, so the top bar's count and the page share
one read. A change is optimistic, with a generation counter so an older read cannot undo a newer change. `peersApi`
sits beside `respondApi`, on the same router and header, and `RespondProvider` also asks `/me` while
`peer-messaging` is on. The rights pieces (the access level, system, proposed and paused tags, the Grid | Board
switch, the Grid, the Board, the can-B-answer prompt, quoted text) are in `components/PeerRights.tsx` for the Admin's
Messaging section (#416) to reuse; it passes `shown` and `waitingFor`. Their `pm-*` and `lv-*` CSS is in `admin.css`
under `.adminv`, so the Admin shell gets it too.

**Admin (#416).** `useReporterMessaging` in `admin/ReporterMessaging.tsx` gives the reporter's detail page three pieces
(the Pause all links button for the header, the System and Messaging rows, the Messaging section) and nothing while
the `peer-messaging` flag is off. Its Grid and Board are `PeerRights.tsx` with `showLive: false` (the Admin's read has
no live counts) and `disabledLevels: ["none"]` (the server refuses a proposal of No access); a change goes to
`POST reporters/:from/peers/propose`. The Admin's `GET reporters/:key/peers` covers every pair of the owner's reporters
and returns the owner's `trust`, so the Grid needs one read. `components/PeerLimits.tsx` is the limit rows for Admin >
Settings and My reporters > Defaults: the ranges and error words mirror `peerSettings.ts` (its test imports the server
file and compares), and the caller supplies each key's maximum, the state line, the "Use the Admin's limit" action and
what a typed value means, so the one component draws both.

**Traffic (#417).** The page is a flag on `FleetApp`, like My reporters, with no wall, rail or side panel, and no keys
for them.
`trafficData.ts` (not `traffic.ts`, which a case-insensitive disk would take for `Traffic.tsx`) holds the API, the
words and `layoutMap`: machines in two columns, busiest first then by name so a new message does not reorder them,
cubic curves, and each label at the first point along its curve that clears earlier labels and the nodes.
`components/TrafficMap.tsx` draws it as inline SVG, each line an `<a>`. `useTraffic` reads the open
`GET /api/fleet/peers/traffic` every 10 seconds while the page is visible, and `useConversation` asks for a
conversation's text only when the viewer is its owner or an Admin, so a signed-out browser never requests it.

## Chat (#1034)

Chat is the page that replaced Traffic. It adds two channels, lets the owner write in a Direct Message, and lets one person ask
another person's agent for a message. Files: `server/src/fleet/chat.ts`, `chatCore.ts`, `chatChannels.ts`, `chatDirect.ts`,
`chatMentions.ts`, `chatTypes.ts` and the route files `chatRoutes.ts`, `chatChannelRoutes.ts`, `chatDmRoutes.ts`, `chatConversationRoutes.ts`, `chatGroupChannelRoutes.ts`, `chatPinMemoryRoutes.ts` and
`chatAgentRoutes.ts`; the console's `Chat.tsx`, `chatData.ts`, `useChat.ts`, `chat.css` and `components/Chat*.tsx`. The rules are in SPEC 7.1,
7.5, 7.7 and 8.1, and the reasoning in DECISIONS 61 and, for the public channels, 69. The storage is in [Storage](19-storage.md#chats-stores-1034).

**An agent's `podium_send` is scrubbed at its route (#1329).** `POST /sessions/:id/peers/messages` in `peerRoutes.ts` runs
`cleanPeerText` and `scrubStored` (the admin secret, a person's token and the secret patterns) on the text before it reaches
`peers.messages.send`, so no adapter stores an unscrubbed text and the length is judged on what is stored. It sits above the
store because the rule is the same for every adapter. The 202 carries `redactions` when the server added a `[redacted]`.

**Parts.** `ChatService` (`chat.ts`) is the object the fleet owns (`fleet.chat`). It holds three things and keeps them apart on
purpose. `ChatCore` has what both sides share and touches no message: the Admin's limits, redaction (`scrubStored`), the per-author
rate limit, the read-state counts and the stream signal, the audit callback, and `deliver`, which hands a text to an agent through
responding's message path (`RespondStore.message`) so the Admin's respond flags and the reporter's own consent apply as they do for the
console's message box. Each rule the audiences repeated lives there once (#1310), with the audience's own words as a parameter:
`screen` checks a text before it is scanned (a string with something in it, `tooLong`, `tooFast`) and `cleaned` scans it and checks
something is left; `tooLong` and `tooFast` refuse a text over the length or the rate in the words of `chat` (a channel and a Direct Message) or `convo`
(a conversation); `ChannelChat.change` and `DirectChat.change` are the one edit-and-delete flow of each; `changeRefusal`, `changeState` and `sentWords` are the refusal of a change and the rule for whether a message can
still be changed; `endedNotice` is what an agent hears when the agent it was written with ends. A new audience adds its words to
those tables and uses the same screen and refusal functions, but still writes its own change function, because the order of its checks and its
store steps are its own. The stream signal is a scope and nothing else: `signal(scope)`
sends `chat {rev, scope}`, with no owner, count or approval.
An action sends one `chat` for each scope it changed, not one for each signal (#1296). `ChatCore.batch` runs an action and holds what
`signal` is told in a set of scopes found by an `AsyncLocalStorage` (the same way `storage/lock.ts` finds the connection a call holds), so two
actions that overlap each keep their own; when the action is done, whether it returned or threw, it sends each scope once, in the order each was first signalled, and `rev`
rises by one for each. Every signal comes after the write it follows, so an event never reaches a console before what it announces is stored,
and the console, which only compares `rev` and then reads again, reads everything the action did. `core.also` holds the store writes an action starts and does not wait for: the one write that records a delivery's
fate, the count of a message between people, and the channel side's `hearAcross` update. The batch waits for those writes before it sends, and never for the delivery itself:
a later change of a delivery's fate is another action and sends its own event. A signal
outside any batch, or one that comes after its batch is done, is sent at once, so none is lost (a batch inside one that is still open joins it; inside one that is done it is an action of its own). The batches are `ChatService.handler`, which wraps every Chat route
with the same error handling as `asyncHandler` plus the batch (the seven route files bind it as `chatHandler`, so `asyncHandler` keeps one meaning), `sessionLeft`, `sessionSeen`, `maintain` and `peerTrail`, and the fleet's sweep (`ChatService.batch`, so the sessions one sweep ends are one action).
`routeGate.ts` holds the logged refusal every route file shares (`refuser`) and the gate a reporter's token passes for its person's
session (`agentGate`), and `chatAdminReads.ts` has the one builder of an Admin read's subject (`readSubject`) that the group, the Direct
Message, the conversation, the list, a session's read and a replay all use, so a new path that shows an Admin a person's content
is told to the person by building its subject there. `ChannelChat` is General, the public channels (#1035) and My group: posting, paging, the `@` address book, mentions and their
delivery state, and the stop buttons. `DirectChat` is the Direct Messages: a person writing to one agent or into a conversation
between two, a person writing to another person's agent, the link between them, hide and show, and delete. `channels` never
reads a conversation and `direct` never reads a channel, and `chatSeparation.test.ts` holds the files to it. Where they need each
other, `ChatCore` carries an ask in one direction (`across`) and a hearing in the other (`hearAcross`), and neither carries text it
should not.

**A channel post.** The text is checked (`maxChars`, `perMinute`), cleaned and redacted, and each `@` is parsed (`chatMentions.ts`)
and resolved against the address book of that channel to a session id, a reporter key and the address as typed. `@group` and
`@everyone` fail the whole post when the `chat-everyone` flag is off. For each mention that reaches an agent of the poster, the
channel's flags decide: disconnected is Not delivered, paused is Held (kept in the mention, delivered in order on resume), otherwise
`deliver` hands "From Podium Chat, <channel>, <name> wrote:" and the text to the session, and the mention is Waiting. The
message is stored with its mentions, and `core.watch` follows each delivery's trail so the mention moves to Working, Done, Not
delivered or Dropped. A mention of another person's agent is stored as `approval` and asked of its owner (below). The counts of
every person it concerns are bumped (`readState.bumpMany`, one store call for all of them), and the console is told by a `chat` signal that carries only a revision and a scope (no name, count or id), and each console reads its own counts from the Chat routes.

**Public channels (#1035).** A `ChannelId` is a string: `general`, `group` or a public channel's name (`chatTypes.ts`; `resolve` in `ChannelChat` says whether a name is a channel that exists, and every route passes its `:channel` through it, so a name that is
none answers `404` before it reaches a store). The audience is still the table (DECISIONS 61, 69): a public channel's messages are rows of `public_messages` keyed by the channel, so `ChannelChat` reaches them through the same public handle as General's
with the channel as its key, and nothing of a group or a Direct Message can be reached from a public channel's route. `PublicChannels` (`chatPublic.ts`) opens, describes and removes a channel over the catalogue store (`store.channels`); it holds the rules a store cannot
(who may: a person or an Admin opens, the opener or an Admin describes, an Admin removes) and the words of a refusal for the New channel form (`Fail.code` carries the refusal's code, such as `name-taken`, so the form can mark the field). A channel's pause and disconnect flags
are `channel:<name>:*` scopes in `settings` (`channelGlobalScope`, `channelPersonScope`), General keeps its own keys, and a thread name is `public:<name>` (`channelThread`), so a removed channel's flags, counts and Admin records are found and forgotten by their prefix.
`chat.ts` adds the channels to the overview in order (General, public channels by name, My group), with `description`, `link`, `openedBy` and the `can` flags, and `GET …/direct-targets` is `DirectChat.targets`, which lists what the first message of a new Direct Message goes through (`newWith`), so the picker offers exactly what a send accepts.
An Admin's read of a public channel notes nothing (`readRecord` returns before `note` for `isPublicChannel`), as General's does; an Admin's pause for everyone, remove all, description edit and removal go through `AdminReads.stopped` or `PublicChannels.tellOpener`, which tell the live sessions with the same notices as every other Admin act, and
the log rows are `channel_*` (`wireChatLogs` in `chatRoutes.ts`). An agent's read and post in a public channel follow the rules of General's, with no difference between them (DECISIONS 69): only the last hour, only where a stored, delivered `@` of that agent called it in, whole messages cut to `AGENT_READ_CHARS`, and a cursor that pages inside the hour. The replies of a thread (#1608) are read with it: `withReplies` in `chatThreads.ts` puts each root's replies after it, a root with its replies counts as one for the cut, and a mention in a reply calls the agent in as one in the main chat does (the `calledInto` of a channel looks in the replies of the roots on the pages it reads); `chatFrame` and `threadedText` say, in the text handed to an agent, that a reply was written in a thread and quote its root. Only the channel list, which holds no message text, needs no call-in.

**A Direct Message.** The conversation is `peer_messages`, so its rules are the messaging store's. A person's text is stored as a
message with `author: person`; it is stored `queued` after `deliver` took it, so the peer path does not hand it a second time. A
message to an agent that ended is refused (409) and one in a conversation of two agents with one ended is sent to the other
with the ended one listed in `skipped`. Hiding and showing follow the live set: `Fleet` calls `chat.sessionSeen` on a report and
`chat.sessionLeft` when a session ends, is dropped or deleted, `reconcileOwner` hides a conversation with no live agent and shows
one that has one again, and the hourly `maintain` reconciles everything, then purges (`purgeHidden`, `graceHours`) and applies the
channels' retention (`retainDays`), to the group channels as well (#1494, `GroupChannelsApi.purge`, which leaves out an archived or freshly unarchived one). The `chat_purged` row counts those on their own. The default is 90 days (#1495), computed in `CHAT_DEFAULTS` and stored only when an Admin sets a value, so a server that never set one moved from 30 to 90. `Chat.settings` signals the consoles (`public`) when a change is saved, so the retention note in the sidebar, read from the overview, is live.

**Changing your own message (#1269).** `ChannelChat` and `DirectChat` each have `editMessage` and `deleteMessage`, called by `PATCH` and `DELETE` on a message's id. They check the text as a send does (`maxChars`, `perMinute`, redaction), find the message through the store (`getMessage` for a channel), and leave the decision to the store, so every adapter refuses the same way: the author is `author_id`, the person's id and never the name, then a tombstone, then the lock (`lockedByDelivery` for a channel's mentions, `isSentToAgent` for a Direct Message's states, both in the storage's pure part). A channel edit also refuses a text that adds or removes an `@` (`sameMentions`, 422). A channel mention that waits for another person's approval keeps `copyId`, the id of its Direct Message copy, so `ChannelChat` changes the copy first through `core.changeAcross`, which `DirectChat.changeAcross` answers (the same one-way carry as `across`), puts the copies back if the row then refuses, and a delete closes the copy's request. A message to two agents in a conversation is two `peer_messages` rows and the store changes every row the thread merges, in one step. Each change is one `message_edited` or `message_deleted` event, which `wireChatLogs` writes as `group_`, `general_`, `channel_` or `chat_message_edited` and `_deleted` (ids and place, never text), and the same `chat` signal as a post moves. No Admin path exists: an Admin or the admin secret is refused (403) before the store is asked. The views carry `editedAt`, `deletedAt`, `canChange` and `changeWhy`, and an agent's read (`agentMessageView`) carries `editedAt` or, for a deleted message, `deleted` and `deletedAt` with no text.

**Across owners.** `sendAcross` stores a person's message to another person's agent as `approval` with a request in the owner's
list (`fromKey` is `person:<id>`, the person's `people.id`, #1284; `fromPerson` on the view). A link from a person (`person:<id>`) to a reporter is a row in
`peer_rights` (`personLink`, `setPersonLink`; the SQLite, PostgreSQL and MariaDB stores each), so it holds until removed. Allow
delivers the message and opens the link, so the next one goes without asking; Decline drops it and tells the sender; Pause, Remove
and `paused_by` (who may resume) are the link's. At most 5 messages from a person wait at one owner. The plugin frames the text
by `PeerParty.person` (`plugin/core/peers.ts`), so it is never taken for its owner's words, and the frame gives the agent the address to
answer: `person:<name>` (the server finds the person by id among those who wrote to that session, so the name picks and the id binds).

**An agent answers a person.** `podium_send` with `to` `person:<name>` reaches `replyToPerson` in each adapter's `peerMessages` store (SQLite,
PostgreSQL and MariaDB, one test in `contractPeers.ts`), before the usual resolution of `name@machine`. It needs a stored message from that person to
this very session and a person link (`personLink`) that is open or paused; otherwise it returns the same `404` words as an orchestrator
the sender cannot see (`REPLY_WORDS.unseen` in `peerText.ts`, which every adapter shares), so a refusal says nothing about the owner's
other agents. A removed link is a `403`, a paused one a `409` (refused and not held), and the per-minute limit a `429`, counted over
the agent's answers to that person. The answer is stored at once as an `agent` message, `delivered`, with `to_session` `person:<id>`, and
the `delivered` trail runs, which is how `peer_delivered` reaches the Admin log and how `DirectChat.peerTrail` adds one unread and a mention for the person and one
unread for the owner (one count when the person is the owner) and sends the content-free `chat` signal. When the person is the agent's own owner, `replyToPerson` needs no link, only a stored message from the owner's `person:<id>` to the session; the owner's Chat message is delivered through the console path with `chat: true` on the `Delivery`, and `plugin/core/peers.ts` (`withChatHint`) ends it with the address to answer to, for Claude Code and OpenCode alike. `podium_peers` lists the people it may answer (`people`). The route
answers `202` with `person: true`, and `plugin/core/peers.ts` words it for the agent, so Claude Code and OpenCode share it; each has a test. A
Podium reporter from before this change keeps the old frame and has no such address, and fails safe. The hourly sweep that drops orphan
messages treats a `person:` end as present. The reporter that took part is
the owner's, and an Admin's `@` of another person's agent is asked of the owner as anyone's is.

**An agent answers in a conversation (#1299).** A message written in a Direct Message of people and agents is kept in `conversation_messages` and handed
to the agent with `core.deliver`, so it has no `peer_messages` row for `replyToPerson` to find, and `person:<name>` cannot say which conversation when a person and
the agent share several. The `Delivery` therefore carries `convo`, the conversation's id (`chatConversations.ts` `send`, through `ChatCore.deliver` and `MessageFrom`),
and `withChatHint` ends the message with `convo:<id>` in place of `person:<name>`. `podium_send` to `convo:<id>` (`convoSendTarget` in `plugin/core/peers.ts`,
shared by Claude Code and OpenCode) calls `POST /api/fleet/sessions/:id/chat/conversations/:conversation/messages`, a route on the reporter allowlist
(`plugin/core/tls/routes.mjs`) and in `chatAgentRoutes.ts`, the only conversation route a reporter has: it reads nothing. `ConversationChat.agentSend` refuses
with `404` an agent that is not a current member, with `429` over the per-minute limit, and with `403` when no person's message was handed to that agent in the
last hour (`AGENT_ANSWER_WINDOW_MS`). Otherwise it stores the answer as the agent's with `ConversationsApi.post`, counts it unread for every person in it, and returns only
the id and time. No table or column changed, so no adapter changed.

**The page.** `Chat.tsx` keeps what the page chose; `useChat` reads the overview and the open thread when the page opens and
again whenever the `chat` signal moves `rev` (no interval for data, since a page that also polled would hide a signal that never came; the one timer is an Admin's keep-alive ping, below).
`chatData.ts` holds the API, the words and the pure helpers; the sidebar, thread, composer and menu are in `components/Chat*.tsx`.
`usePanes` takes `chat` as a page of its own (`podium.collapsed.chat`, both panels collapsed at first), and `route.ts` sends
`#/traffic` to `#/chat` (`redirectFor`). Message text is rendered as text nodes only.
A group channel (#1492) has its own list and thread beside these: `useGroupChannels` (in `useChat.ts`) reads `GET …/group-channels` on the same `chat` signal, so a channel the person left or that was archived leaves the sidebar and an open one falls back to General; `components/ChatGroupChannel.tsx` is its thread (the members panel, the messages merged with the membership and archive lines, and the person's own agents joining or leaving) over `ChatThread`'s `Message`, and the list is off while an Admin reads as another person. An Admin's read (#1490) is `GroupChannelChat.adminRead`: it checks the Admin, writes the record through `AdminReads.note` (`subjectOf` has a `gch:` branch that reads who the members are at that moment) and only then answers the page, so a read that cannot be recorded is not made. Every session of each current member is told through the same reporter callouts as any Admin read, and the console's red notice comes from `adminReading` on the list. On the frontend `ChatGroupChannelOther.tsx` holds the page before the read, the warning (`GroupChannelReads.tsx`) and then `ChatGroupChannel` with `asAdmin`, which reads through `POST …/read` and pings while the tab shows. The search a later issue builds (#1036) calls `noteSearch` for its notice.

A group channel read by an Admin who is not a member (#1490) is allowed only to a named Admin: the admin secret has no name to tell the members, so `adminRead` refuses it. The warning comes first, with a Cancel, and nothing is read or recorded until the Admin confirms. The record is `chat_admin_reads` with `gch:<id>` as its thread, and the Admin log row names the members told. A channel with no members tells the other Admins, and a sole Admin is told in a banner that no one else could be told. The members of the Administrators channel, which always exists (#1493), read it without the warning.

**Membership lines and their notices (#1488).** A change to a group's membership (added, removed, revoked, restored, renamed, archived, unarchived) writes its permanent line and the notices it owes in one store transaction. `groupNotices.ts` words each notice and builds the callouts of the reporter sessions of the people told, which go to the person and never to the model. `groupNoticeRoutes.ts` gives the signed-in person their notices and takes an acknowledgement, kept by person id; the admin secret has none. The console reads them again when the stream's `group-notices` counter moves.

**A held mention (#1525).** An `@` in a group channel of another member's agent is stored with its message in the `held` state until the owner allows it; the owner is told, and the agent is called in from the allow. A pause holds a mention the same way and its release calls the agent in. The state lives in the store, so a restart loses nothing, and access is checked again at delivery and at every read and post.

**Threads (#1608).** A reply is posted with `threadOf`, the id of its root, on every audience. It stays out of the main chat, is counted on its root, and is read through `GET .../messages/:id/thread` under the same access, record and Admin notice as the page of its place. A thread has one level, and a reply is pinned only through its root. What the audiences share (naming the root, the refusals, the words an agent is handed) is `chatThreads.ts`, which reads no store. In the console the replies are the Thread tab of the right panel (`components/ChatSidePanel.tsx`).

**Pins (#1036).** `ChatPins` (`chatPins.ts`, `fleet.chat.pins`) is one service for every audience, over `Storage.chat.pins` ([Storage](19-storage.md#chats-stores-1034)), and it never reads a message itself. Each audience hands it a `PinPlace` (`pinPlace` in `chatChannels.ts`, `chatGroupChannels.ts`, `chatConversations.ts` and `chatDirect.ts`): the thread, the stream scope, the place in words for a notice, whether the viewer reads it as one of its people or as an Admin who is not (`reader`), whether its readers are told of a removal (`shared`: a channel, a group channel, a conversation), and the audience's own reads of one message, of the views of several and of the Admin read's subject. So a pin route of one audience finds a message only through that audience's store, and `chatSeparation.test.ts` still holds. An Admin who is not one of a place's people passes `adminGate` only inside a live read of it, which the gate notes again, so the pin routes are never a quiet read. `unpin` records an Admin's removal of someone else's pin first (`AdminReads.stopOwed`, kind `pin_removed`, on the pinner's `act:<id>` thread, so the reporter callout comes from the record as the other stops do), then removes the pin and writes its notice in one store call. The thread reads merge each message's pin mark into its view (`pinned`), and `changeRefusal` refuses a delete of a pinned message with `pinned`. `chat.pinNotices` works out the threads the person can read now and asks the store for the notices owed on them and those that name the person; the hourly `maintain` drops notices older than 7 days (`purgeNotices`). Every pin, unpin and acknowledgement sends the content-free `chat` signal. The Admin log rows are `chat_pinned`, `chat_unpinned` and `chat_admin_unpinned` (`wireChatLogs`). In the console, `components/ChatPins.tsx` holds `usePins` (the strip and the Pinned list, read again on each `chat` signal), the strip, the Pinned view with the compact `PageNav`, the marker and the header tag; `ChatSidePanel.tsx` is the right panel and its tabs (Members, Pinned), sized by `useResizable`'s `chat` panel through `ResizeHandle`; `ChatMenu.tsx` adds Pin and Unpin to the message menu; and `PinNotices.tsx`, mounted once in `Console.tsx`, raises the lower-right notices from `GET …/chat/pin-notices` and acknowledges them.

**Search (#1036).** `ChatSearch` (`server/src/brain/chatSearch.ts`, `fleet.chatSearch`) is Chat's search, built like the brain's (DECISIONS 81, amended by DECISIONS 91): an in-process index behind the `ChatIndex` interface (`chatIndexTypes.ts`), whose one implementation, `chatIndex.ts`, is the only file besides `memoryIndex.ts` that imports MiniSearch (`SearchableMap`, a prefix tree for each part), and `memoryIndex.test.ts` fails any other file that does. The index is cut into one part for each conversation (each public channel, My group, group channel and conversation, and each owner's copy of a Direct Message), holds the words, the author's id, the time, the issues and milestones and nothing about who may read it. `ChatSearch` works out from `Storage`, for every query, which parts the person may read now, searches only those, and checks every hit again through the audience's own store before it answers, so the index can be behind and never shows too much. It reads a part only when a search first needs it, keeps it current from the stores (`watchChatStore`, `watchPeerStore`: a post, an edit, a delete, a clear, a purge, a removal), and checks every part it holds against the store every 10 minutes. The budgets are 8,000 characters a message and 4,000,000 word entries for the whole index; a message past the budget is held with no words, so the filters still find it. A query uses its first 12 words, a message must hold all of them, and a word of 3 characters or more stands for at most 64 longer words it begins. There is one method and one route for each audience (`searchPublic`, `searchGroupChannels`, `searchConversations`, `searchDirect`, `searchMyGroup`), so no answer holds two audiences' text, and the console merges the pages (`frontend/src/fleet/chatSearch.ts`: pinned first, then the newest, then the id; it asks each route for the rows up to the end of the page shown and pages at most 1,000 merged rows). `chatIndexContract.ts` runs over every implementation of `ChatIndex`, and `chatSearchContract.ts` checks the service against `Storage` on every adapter. An Admin's search of group channels they picked goes through `GroupChannelChat.noteSearch`, which records a read of each picked live channel (`groupChannelSubject` with `search`, so the members are told "is searching") before `searchGroupChannels` adds those channels; `POST …/search/group-channels/reading` keeps the reads live. In the console, `components/ChatSearch.tsx` draws the field in the sidebar, the filters, the results pane and the Admin's banner, with `ReadWarning`'s search variant for the warning.

**An Admin reading (#1034).** An Admin never reads a person's content in silence (PROJECT.md). `AdminReads` (`chatAdminReads.ts`) is where it is kept:
`note` runs whenever an Admin reads a My group or a Direct Message that is not theirs (the channel page, the conversation page and the ping routes
all end in it; never for General or a public channel, which are public, DECISIONS 69), and writes one `chat_admin_reads` row for each Admin and reading session (a read less than 30 minutes after the last one is the same
row; `touch` returns whether it started a new one). A read also says what it included (`ReadContent`: ids, hashes and the newest thing's time), and `touch` starts another row inside the session when that is something the row's `covered` does not hold (DECISIONS 98, `coverRead` in `storage/chatRows.ts`). For a live Activity feed the item is the Admin's visit (`liveVisit`, held in memory), so each return after their viewer lease ran out starts a row. A new session writes `chat_admin_read` to the Admin log (`chatRoutes.ts`) and tells each live
reporter session of the people in the thread; a reading that came back after more than 30 seconds raises the content-free `chat` signal for
those people, so their page shows the red banner at once. A reading is live for 30 seconds after the last read (`LIVE_MS`), which `liveFor` reports as
`adminReading` (`since`, `until`) on the overview, so a reading whose time passed is never shown. The Admin's page pings
`POST …/reading` every 15 seconds while the thread is open (`KEEP_ALIVE_MS` in `Chat.tsx`). An Admin's pause, resume, disconnect, reconnect and remove all go through
`stopped`, which writes the same table with a `kind` and tells the sessions; `forget` (Delete conversation) and `maintain` (retention) are the only
things that delete records, and Remove all messages never calls them. `chat.browse` answers `?owner=` with names and counts only, so it notes no
read. The sentence a reporter shows is built by `AdminNotices` (`chatAdminNotices.ts`): held in memory for 5 minutes, at most 64 for a session, and
handed over in the reply to the session's report as `adminNotices` (an Admin's stop on a person's links or a public channel they opened is not held there: `stopOwed` records it on the `act:<id>` thread with its words, and `noticesFor` shows it from the record until the person has seen it, #1328) (`routes.ts`). `plugin/core/adminNotice.ts` remembers which ids it has shown;
`handleAdminNotices` in the Claude Code hooks shows a 60-second toast and a transcript line, and the OpenCode reporter a toast, with no
transcript line. Neither reaches the model or depends on the `peers` option. In the console `components/ChatAdmin.tsx` draws the picker, the
banners, the red tags and the record lines, and the Admin's page hides People and agents while it reads.

**An Admin's stop or delete (#1078).** `AdminActs` (`adminActs.ts`, on `Fleet` as `adminActs`) is what the Admin router and the session delete call after an
Admin stops or deletes a person's recording, stored activity, session, access or reporter. It writes a `chat_admin_reads` row on the `act:<id>` thread (the person's `people.id`, #1284)
(`AdminReads.record`) and pushes the sentence to each live session of the person (`AdminReads.tell`), so the reporter side is unchanged. Chat's
`goneReadsOf` puts those rows on the overview with the conversations that are gone, and `isActRecord` in `chatData.ts` words them without a conversation.
No table or column changed: the kinds are text in every adapter.

**An Admin's read of a request's words (#1389).** `peers.adminView` returns a page of the open requests as `AdminRequestRow`, which has no text field, only
`hasWords`; `storage/peerRequestViews.ts` builds it for every adapter. `peers.requestWords` is the one store method that hands out the words, and the Admin
router (`admin/adminRouter.ts`) calls it only on the read and ping routes. The read calls `fleet.requestReads.note`, which writes a new `chat_admin_reads` row
(`mark` with kind `read`, so reads never merge) on `request:<owner id>:<request id>` with the names in `detail`, wakes the consoles, and returns how many
sessions are told for the Admin log. The ping calls `extend`, which only moves the latest row that is still live. The ping path is matched in the router's
unlock gate so it does not count as activity. `fleet/requestReads.ts` holds the words of every sentence, the record view the console reads
(served by `sessionReadRoutes.ts`, not gated by the messaging flag) and the callouts. `AdminReads.noticesFor` merges the person's owed rows with the recent
ones and puts these callouts after the other notices, one line for each read (`requestNotices`). `fleet/noticeFold.ts` decides what folds: `foldInfo` counts
only `info` lines of one kind of notice, and `capReply` (called by `routes.ts`) orders a reply longer than 8 for an older reporter (#1686). No table or
column changed.

In the console, `admin/ReporterRequests.tsx` is the Admin's list, confirmation and open words; the words are only in its state, so leaving or a lock drops
them, and it ends the read itself after 30 seconds with no accepted ping. `requestReads.tsx` is the person's side: `RequestReadsProvider` (on the fleet pages and
the History and Admin top bar) reads `/respond/request-reads` when the stream's `reads` counter moves and when a live read's `until` passes. My reporters, the
top bar, Chat and Traffic all draw from it, filtering by `sessions` for a conversation, and report only the lines they drew as seen. The `requestReads` field of
the conversation routes holds the same records, and the console does not read it.

The records outlive the feature, and so does the sign-in, because the sign-in no longer depends on a feature (DECISIONS 86): the server offers it whenever
authentication is on. The console's one `RespondProvider` (`Console.tsx`, #1547) passes `askAlways` and asks
`/respond/me` with every flag off, and asks again when the person moves between the fleet pages, History and Admin; the one History nests inside its page does not.

**The agent's side of the channels.** The reporter-token routes are in `chatAgentRoutes.ts` and the
paged read is capped near 30,000 characters (the spike, #1033, found a tool result is cut between about 34,000 and 73,000). The tools are
`podium_chat_read` (no channel lists the channels, `GET /sessions/:id/chat/channels`; a channel reads it) and `podium_send` to `channel:group`, `channel:general` or `channel:<name>` (#1035). Both harnesses build the tool from `plugin/core/peers.ts` (`chatReadTarget`, `channelListAnswer`, `chatReadAnswer`, `channelSendTarget`), so a rule is written once. The server caps a page of messages at about 30,000 characters (`AGENT_READ_CHARS` in `server/src/fleet/chatChannels.ts`), because both harnesses replace a larger tool result with a saved-file path that the model may not be able to open (#1033).
A subagent's call is told apart in each harness's own way (Claude Code by `agentId`, OpenCode by its child session's `sessionID` and `agent`) and refused before any route is called, so only an orchestrator's main loop lists, reads or posts. A channel message is never pushed into a running turn: an agent reads it when it chooses to or at the end of its turn. A message to an agent that is working is read at its next step (DECISIONS 71, #1264): OpenCode submits it with `delivery: 'steer'` (verified in #1033), and Claude Code holds it (`hooks/midTurn.ts`) and returns it as `additionalContext` on the main loop's next `PostToolUse` result, with a lead line (`HELD_LEAD`) saying the plugin adds it. A turn that ends first submits the held text from `turn.complete`, because the host refuses a prompt from a Stop hook. An idle agent still gets a `queue` prompt.
"Send selected messages to an agent" did not ship.

**Testing.** `peerRights.test.ts` and `peerMessages.test.ts` test the stores alone; `peerRoutes.test.ts` plays two of
one owner's reporters and another person's through the real router and the Admin router. `scripts/podium-peers-demo.mjs`
does the same against a running server (`--help`). The mod's `peers.test.ts` and `peersMod.test.ts` hold the frame,
subagent-refusal, separation-from-responding and approval-text tests. The frame and separation checks are functions in
`plugin/claudecode/hooks/peerChecks.ts` (test-only, like `scripted.ts`); the tests run them against the real code and against fakes
broken on purpose, which must fail, so no one has to remove the frame to prove the tests catch it (#437). The pages'
tests are `myReporters.test.tsx`, `peers.test.ts`, `admin/messaging.test.tsx`, `components/PeerLimits.test.tsx`,
`traffic.test.tsx` and `trafficData.test.ts` in the frontend. `scripts/podium-peers-seed.mjs` seeds a throwaway
server for looking at the pages, and with `--talk` adds conversations for Traffic. `scripts/podium-peers-e2e.sh` runs it
with real Claude Code sessions: `up` starts a throwaway server from the checkout, seeds it with `--talk`, and starts
sessions in tmux that load the mod with `--plugin-dir`; `down` stops them. Its test covers only the help, the argument
checks and `--dry-run`, since a real run costs model usage ([MESSAGING.md](../../MESSAGING.md#testing-it-end-to-end)).

<!-- nav:start -->
---

Previous: [File diff](12-file-diff.md) · Up: [Components](README.md) · Next: [Built-in TLS (#577)](14-built-in-tls.md)
<!-- nav:end -->
