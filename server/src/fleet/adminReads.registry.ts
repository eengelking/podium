// Every call a route makes that returns a person's content, and what happens when an Admin makes it (#1080, PROJECT.md "An Admin Never Reads in Silence").
// `adminReads.test.ts` scans the route files against this list: a route that calls one of these from a file with no entry fails `npm test`, a store method
// that returns text fails until it has an entry or is named in NOT_A_READ (NOT_CONTENT names a field that is not a person's text), and each entry must still be true. Rows R1 to R7 are the audit in #1043.
// This file holds three one-line constructors, the list and the two lists of what is not a read. It imports nothing.

/**
 * What an Admin who makes the call gets:
 * - `told`: the read is recorded before anything is sent and the person is told in the console and in `podium-reporter`. `via` is the call that records it,
 *   found in `viaFile` (the route file when that is omitted), and `case` names the test that signs in as an Admin, reads, and asserts the notice.
 * - `owner-only`: an Admin is refused, so there is nothing to tell. `case` names the test that shows the refusal.
 * - `open`: anyone who can load the console may read it, as how the wall looks. It needs the decision that says so (`decision`) or an open issue (`issue`).
 */
type AdminReadNotice = 'told' | 'owner-only' | 'open';

export interface AdminReadEntry {
  /** The call, as the last segments of the callee with call parentheses dropped: `fleet.peers.messages.conversation` is `messages.conversation`. */
  call: string;
  /** Route files, relative to `server/src`, that make the call. A call in any other route file fails the scan. */
  files: string[];
  notice: AdminReadNotice;
  /** What the call returns, in a few words. */
  what: string;
  /** For `told`: the call that records the read, and the file it sits in when that is not the route file. */
  via?: string;
  viaFile?: string;
  /** For `told` and `owner-only`: a test file (relative to `server/src`) and the title of a case in it. The title is matched as text. */
  case?: { file: string; title: string };
  /** For `open`: the decision, by number, or the open issue that tracks it. */
  decision?: number;
  issue?: number;
  /** Store methods this call reaches, so the scan of the store interfaces knows they are covered. */
  covers?: string[];
}

type Where = { call: string; files: string[]; what: string; covers?: string[] };
type Case = [file: string, title: string];

/** An Admin's read is recorded and the person is told. `via` is the recording call, in `viaFile` when it is not in the route file. */
const told = (w: Where, via: string, c: Case, viaFile?: string): AdminReadEntry => ({ ...w, notice: 'told', via, ...(viaFile ? { viaFile } : {}), case: { file: c[0], title: c[1] } });
/** An Admin is refused, and the case shows it. */
const ownerOnly = (w: Where, c: Case): AdminReadEntry => ({ ...w, notice: 'owner-only', case: { file: c[0], title: c[1] } });
/** Anyone who can load the console may read it, by the decision that says so. */
const open = (w: Where, decision: number, covers?: string[]): AdminReadEntry => ({ ...w, notice: 'open', decision, ...(covers ? { covers } : {}) });

const AGENT_READ: Case = ['fleet/agentReadNotice.test.ts', 'serves an Admin, records one read and one Admin log line however many fetches, and tells the owner without any text'];
const OFFERS: Case = ['fleet/brainOffers.test.ts', "refuses the admin secret with owner-only on every route, and an Admin who is signed in reads only their own Inbox and none of anyone else's"];

export const ADMIN_READS: AdminReadEntry[] = [
  told({ call: 'getAgentTexts', files: ['fleet/routes.ts'], what: "an agent's whole prompt and answer (R5, #1082)" }, 'agentRead', AGENT_READ),
  told({ call: 'activity.watch', files: ['fleet/routes.ts'], what: "an agent's live activity feed (R6, #1082)" }, 'agentRead', AGENT_READ),
  told({ call: 'respond.detail', files: ['fleet/respondRoutes.ts'], what: 'a waiting ask in full: the question, the plan or the tool input (R2, #1073)' }, 'noteSession', [
    'fleet/respond.test.ts',
    'records the read before sending the ask, logs it without the text, and tells the owner in the reporter reply and on the console',
  ]),
  told({ call: 'activityHistory.page', files: ['fleet/respondRoutes.ts'], what: "a page of a session's stored Activity (R3, #1074)" }, 'noteSession', [
    'fleet/activityHistoryReadNotice.test.ts',
    'is one record and one Admin log line however many pages the Admin reads of a loop',
  ]),
  told({ call: 'recordings.page', files: ['fleet/recordingRoutes.ts'], what: "a page of a session's recording, the replay (R4, #1075)" }, 'noteReplay', [
    'fleet/recordingRoutes.test.ts',
    "records the Admin's replay and gives the owner a content-free callout in the session, once however far the Admin pages back",
  ]),
  told({ call: 'messages.conversation', files: ['fleet/peerRoutes.ts', 'admin/adminRouter.ts'], what: "the messages between two of a person's orchestrators (R1, #1072); the maintainers of the projects its sessions were shown memories of are told as well (#1406); a person's Chat is refused here and read in Chat" }, 'noteConversationRead', [
    'fleet/peerRoutes.test.ts',
    'tells the owner when an Admin reads the conversation here, and not when the owner does (#1072)',
  ]),
  told({ call: 'channels.page', files: ['fleet/chatChannelRoutes.ts'], what: "a page of a person's group in Chat (#1034)" }, 'readRecord', [
    'fleet/chatRoutes.test.ts',
    "tells every reporter session of the person when an Admin starts reading their group, once, and no one else's",
  ]),
  // Threads (#1608): the replies of one message are read through the same gate, record and notice as the page of the same place, and each thread route is listed beside it.
  told({ call: 'channels.replies', files: ['fleet/chatChannelRoutes.ts'], covers: ['threadPage'], what: "the replies of one message of a person's group in Chat, the thread (#1608); General and the public channels are public and tell no one" }, 'readRecord', [
    'fleet/chatThreads.test.ts',
    'tells every reporter session of the person when an Admin reads a thread of their group, once, and records it before answering',
  ]),
  told({ call: 'direct.replies', files: ['fleet/chatDmRoutes.ts'], covers: ['threadPage'], what: 'the replies of one message of a Direct Message in Chat, the thread (#1608); the maintainers of the projects its sessions were shown memories of are told as well (#1406)' }, 'reads.noteConversation', [
    'fleet/chatThreads.test.ts',
    'records an Admin reading a thread of a Direct Message, for its people, before answering',
  ], 'fleet/chatDirect.ts'),
  told({ call: 'conv.replies', files: ['fleet/chatConversationRoutes.ts'], covers: ['threadPage'], what: 'the replies of one message of a conversation of people and agents in Chat, the thread (#1608); an Admin reads it only while an agent is in the conversation, and a conversation of people alone is a 404 (DECISIONS 74)' }, 'reads.noteConversation', [
    'fleet/chatThreads.test.ts',
    'records an Admin reading a thread of a conversation with an agent in it, and answers a conversation of people alone as no such conversation',
  ], 'fleet/chatConversations.ts'),
  ownerOnly({ call: 'gc.replies', files: ['fleet/chatGroupChannelRoutes.ts'], covers: ['threadPage'], what: 'the replies of one message of a group channel (DECISIONS 88), read by its current members only, as its page is: an Admin who is not a member, the admin secret and any stranger are answered no such conversation (#1608)' }, [
    'fleet/chatThreads.test.ts',
    "answers an Admin who is not a member, the admin secret and a stranger with no such conversation on a group channel's thread",
  ]),
  told({ call: 'gc.adminReplies', files: ['fleet/chatGroupChannelRoutes.ts'], covers: ['threadPage'], what: 'the replies of one message of a group channel read by an Admin who is not a member, only a named Admin and only after the warning, through the one gate of `gc.adminRead` (#1608, #1490)' }, 'reads.note', [
    'fleet/chatThreads.test.ts',
    "records an Admin's read of a group channel's thread before answering it, after the warning, and tells every member in the console and in every reporter session",
  ], 'fleet/chatGroupChannels.ts'),
  told({ call: 'direct.thread', files: ['fleet/chatDmRoutes.ts'], what: 'a page of a Direct Message in Chat (#1034, #1051); the maintainers of the projects its sessions were shown memories of are told as well (#1406)' }, 'reads.noteConversation', [
    'fleet/chatRoutes.test.ts',
    "records an Admin reading a conversation between a person's two agents, for that person",
  ], 'fleet/chatDirect.ts'),
  told({ call: 'conv.thread', files: ['fleet/chatConversationRoutes.ts'], what: 'a page of a conversation of people and agents in Chat, read by an Admin only while an agent is in it; a conversation of people alone is a 404 (#1278, DECISIONS 74); the maintainers of the projects the sessions of its agents were shown memories of are told as well (#1406)' }, 'reads.noteConversation', [
    'fleet/chatConversationRoutes.test.ts',
    "hands a person's message to their own agent, tells the people in it of an Admin who reads, and refuses another person's agent",
  ], 'fleet/chatConversations.ts'),
  told({ call: 'peers.requestWords', files: ['admin/adminRouter.ts'], what: "the words of one request between a person's own reporters: a held message's text or an agent's reason (#1389)" }, 'requestReads.note', [
    'fleet/requestReadNotice.test.ts',
    'tells the owner in the console and in every reporter session when an Admin reads a held message, with messaging on or off in the session',
  ]),
  told({ call: 'pins.list', files: ['fleet/chatChannelRoutes.ts', 'fleet/chatGroupChannelRoutes.ts', 'fleet/chatConversationRoutes.ts', 'fleet/chatDmRoutes.ts'], what: "a page of the Pinned list of a conversation in Chat, each pin with its message as that conversation's own read shows it (#1036); an Admin who is not one of its people reads it only inside the live read that already told them, and the read is noted again; the admin secret reads no person's group, group channel or conversation" }, 'reads.note', [
    'fleet/chatPins.test.ts',
    'lets an Admin who is not in a conversation read its pins only inside a live read, and notes the read for its people with no text',
  ], 'fleet/chatPins.ts'),
  told({ call: 'memories.info', files: ['fleet/chatPinMemoryRoutes.ts'], what: "what a Chat pin holds, for the unpin dialog (#1515): its pinner, whether it holds a memory or a request, the project by name, whether it is shared, and for the pinner the counts; never any text. It is content (#1647): an Admin who is not the pinner is answered as a member of the pin's conversation, or inside the live read that already told its people, which it notes again, and is refused with no details otherwise" }, 'reads.note', [
    'fleet/chatPins.test.ts',
    'answers what a pin holds to its pinner and an Admin who reads the conversation, gives nothing to an Admin outside it, and notes the read of an Admin inside a live read (#1647)',
  ], 'fleet/chatPins.ts'),
  told({ call: 'pins.strip',files: ['fleet/chatChannelRoutes.ts', 'fleet/chatGroupChannelRoutes.ts', 'fleet/chatConversationRoutes.ts', 'fleet/chatDmRoutes.ts'], what: 'the newest pins of a conversation in Chat with their messages, for the strip at its top (#1036), under the same rules as the Pinned list' }, 'reads.note', [
    'fleet/chatPins.test.ts',
    'lets an Admin who is not in a conversation read its pins only inside a live read, and notes the read for its people with no text',
  ], 'fleet/chatPins.ts'),
  // Chat's search (#1036): one route for each audience. Only an Admin's search of group channels they picked reaches content that is not theirs, and it is told; the others answer a person their own.
  told({ call: 'chatSearch.searchGroupChannels', files: ['fleet/chatGroupChannelRoutes.ts'], what: "search results with their text from the group channels the person is a current member of; an Admin who is not a member adds only the channels they picked, after the warning, each read recorded before anything is answered and its members told; the admin secret is refused (#1036, D14 to D17)" }, 'reads.note', [
    'fleet/chatSearchRoutes.test.ts',
    'records the read of each picked channel before searching, tells its members in the console and in every reporter session, and logs it with no text',
  ], 'fleet/chatGroupChannels.ts'),
  ownerOnly({ call: 'chatSearch.searchDirect', files: ['fleet/chatDmRoutes.ts'], what: "search results with their text from the signed-in person's own Direct Messages; an Admin finds only their own, and the admin secret is refused (#1036)" }, [
    'fleet/chatSearchRoutes.test.ts',
    "answers each person only their own: an Admin finds nothing of another person's Direct Messages, My group or conversations, and the admin secret is refused",
  ]),
  ownerOnly({ call: 'chatSearch.searchMyGroup', files: ['fleet/chatChannelRoutes.ts'], what: "search results with their text from the signed-in person's own My group; an Admin finds only their own, never another person's group, and the admin secret is refused (#1036)" }, [
    'fleet/chatSearchRoutes.test.ts',
    "answers each person only their own: an Admin finds nothing of another person's Direct Messages, My group or conversations, and the admin secret is refused",
  ]),
  ownerOnly({ call: 'chatSearch.searchConversations', files: ['fleet/chatConversationRoutes.ts'], what: "search results with their text from the conversations the signed-in person is in now; an Admin finds only their own, and the admin secret is refused (#1036)" }, [
    'fleet/chatSearchRoutes.test.ts',
    "answers each person only their own: an Admin finds nothing of another person's Direct Messages, My group or conversations, and the admin secret is refused",
  ]),
  open({ call: 'chatSearch.searchPublic', files: ['fleet/chatChannelRoutes.ts'], what: 'search results with their text from General and the public channels, which every signed-in person reads, so an Admin\'s search of them is a person\'s search (#1036); the admin secret is refused' }, 69),
  ownerOnly({ call: 'diffs.ask', files: ['fleet/respondRoutes.ts'], what: "a file's diff, which is source code (DECISIONS 36)" }, [
    'fleet/fileDiffRoutes.test.ts',
    'lets only the owner: not another person, not an Administrator, not the admin secret',
  ]),
  ownerOnly({ call: 'channels.agentRead', files: ['fleet/chatAgentRoutes.ts'], what: "the last hour of a channel (General, My group or a public one), with the replies of each message after it (#1608), read by the person's own agent with its reporter token; the admin secret and any other person are refused" }, [
    'fleet/chatRoutes.test.ts',
    "refuses an ended agent, another person's agent and the admin secret",
  ]),
  ownerOnly({ call: 'gc.page', files: ['fleet/chatGroupChannelRoutes.ts'], what: "a page of a group channel (DECISIONS 88), read by its current members only: an Admin who is not a member, the admin secret and any stranger are answered no such conversation. An Admin reads through `gc.adminRead`" }, [
    'fleet/chatGroupChannels.test.ts',
    'answers an Admin who is not a member, the admin secret and a stranger with no such conversation, on a page and on a send',
  ]),
  told({ call: 'gc.adminRead', files: ['fleet/chatGroupChannelRoutes.ts'], what: 'a page of a group channel read by an Admin who is not a member, only a named Admin and only after the warning; the admin secret is refused, and an archived channel cannot be read (#1490, DECISIONS 88 rule 8)' }, 'reads.note', [
    'fleet/chatGroupChannelsAdminRead.test.ts',
    'records the read before answering it and tells every member in the console and in every reporter session, with no text',
  ], 'fleet/chatGroupChannels.ts'),
  ownerOnly({ call: 'groupChannels.agentRead', files: ['fleet/chatAgentRoutes.ts'], what: "the last hour of a group channel, read by an agent that its own person joined to it and that was called in, while its person is a member (DECISIONS 88 rule 10)" }, [
    'fleet/chatGroupChannels.test.ts',
    "refuses an agent that was not joined, one whose person left, and another person's agent, as no such conversation",
  ]),
  ownerOnly({ call: 'peers.ownerView', files: ['fleet/peerRoutes.ts'], what: "the signed-in person's own messaging requests, with a waiting message's text and an agent's reason (My reporters); the admin secret has none" }, [
    'fleet/peerRoutes.test.ts',
    'need the flag and a person signed in, not the admin secret',
  ]),
  ownerOnly({ call: 'refusedTokenReporters', files: ['fleet/peerRoutes.ts', 'fleet/brainRoutes.ts', 'fleet/refusedReporters.ts'], what: "the signed-in person's own refused token reporters: a source address, a machine name and a count, never a token (#684); the admin secret has none, and no route reads another person's" }, [
    'fleet/refusedRoute.test.ts',
    'refuses no sign-in and the admin secret, which has no reporters of its own, and shows a person only their own',
  ]),
  ownerOnly({ call: 'memoryView', files: ['fleet/brainMemoryRoutes.ts', 'fleet/brainConsoleRoutes.ts', 'fleet/brainSyncConsoleRoutes.ts'], what: "a memory's body or a resource's content, for the agent of its owner or of a member of its project; an Admin who is neither is told it is not found, and the admin secret is refused (#1398)" }, [
    'fleet/brainMemoryRoutes.test.ts',
    "answers an Admin who is neither the owner nor a member as for no memory, and refuses the admin secret",
  ]),
  ownerOnly({ call: 'brainSearch.summaries', files: ['fleet/brainMemoryRoutes.ts', 'fleet/brainConsoleRoutes.ts'], what: "the names and summaries of the memories linked to one that was opened, under the same access rules (#1398)" }, [
    'fleet/brainMemoryRoutes.test.ts',
    "answers an Admin who is neither the owner nor a member as for no memory, and refuses the admin secret",
  ]),
  ownerOnly({ call: 'listReadable', files: ['fleet/brainConsoleRoutes.ts', 'fleet/brainProjectRoutes.ts', 'fleet/brainLoadRoute.ts'], what: "the names, descriptions and tags of the memories the signed-in person may read (their own and those of their projects), with no body (#1402), and the same for a `memory` mode session's load through its reporter's certificate (#1430, one `session-load` entry, ids only); an Admin who is not a member of a project is refused it (`not-a-member`), another person's memory is never listed, and the admin secret is refused" }, [
    'fleet/brainConsoleRoutes.test.ts',
    'refuses a bad filter, a project the person is not a member of, an Admin who is not a member, the admin secret and no sign-in',
  ]),
  ownerOnly({ call: 'memoryVersions', files: ['fleet/brainConsoleRoutes.ts'], what: "the versions of a memory the person may read, for its history (#1402); another person's memory is not found for an Admin too, and a project the Admin is not a member of is refused" }, [
    'fleet/brainConsoleRoutes.test.ts',
    'refuses a bad filter, a project the person is not a member of, an Admin who is not a member, the admin secret and no sign-in',
  ]),
  ownerOnly({ call: 'memoryVersion', files: ['fleet/brainConsoleRoutes.ts', 'fleet/brainSyncConsoleRoutes.ts'], what: "one version's text of a memory the person may read (#1402), under the same rules" }, [
    'fleet/brainConsoleRoutes.test.ts',
    'refuses a bad filter, a project the person is not a member of, an Admin who is not a member, the admin secret and no sign-in',
  ]),
  ownerOnly({ call: 'listQueries', files: ['fleet/brainConsoleRoutes.ts'], covers: ['queryRows'], what: "the person's own stored searches, or with `session` those one session made for its owner, with their text and the names of the memories that came back (the Memory tab, #1428, SPEC 13.13); only the session's owner reads it, an Admin who is not the owner and the admin secret are refused with no text, and nothing is read so no one is told" }, [
    'fleet/brainQueries.test.ts',
    'refuses another person, an Administrator who is not the owner and the admin secret, with no text, and no one who is not signed in',
  ]),
  // The sync of the brain with memory files (#1408, SPEC 13.5): the person's own reporter reads and writes their own files' text. The route is behind the person's certificate and their own live session, so an Admin who is not the person is told the session is not found and the admin secret has no person.
  ownerOnly({ call: 'sync.plan', files: ['fleet/brainSyncRoutes.ts'], covers: ['syncSet'], what: "the names of the memories a folder mirrors and what to do with each, for the person's own reporter (#1408); another person's session is not found for an Admin too, and the admin secret has no person" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  ownerOnly({ call: 'sync.version', files: ['fleet/brainSyncRoutes.ts'], what: "one version's text of the person's own memory, for a merge or a write; an Admin who is not the owner is told the session is not found (#1408)" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  ownerOnly({ call: 'sync.push', files: ['fleet/brainSyncRoutes.ts'], what: "the text of a memory a reporter pushes, answered the version it made and no text (#1408)" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  ownerOnly({ call: 'sync.conflict', files: ['fleet/brainSyncRoutes.ts'], covers: ['openConflict'], what: "the local side of a file that changed on both sides, stored for its owner and answered no text (#1408)" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  ownerOnly({ call: 'sync.uploadList', files: ['fleet/brainSyncRoutes.ts'], covers: ['saveSyncUpload', 'syncUpload', 'syncUploadEdit'], what: "the list of a first or a paused sync with each file's text, the person's own data, answered no text (#1408); a push reads the person's Review change of the file from it (#1678)" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  // The same on the console (#1411): the person's own waiting uploads and open conflicts, by their own id. The admin secret has no person and is refused, and an Admin who is a person gets only their own.
  ownerOnly({ call: 'brainSync.imports', files: ['fleet/brainSyncConsoleRoutes.ts', 'fleet/brainSyncFolderRoutes.ts'], covers: ['syncUploadsOf'], what: "the person's own waiting first or paused sync lists: each file's name, scan result, type, title, description, tags and text for Review (#1678), and for a memory the sync writes who wrote it; a file with a secret has no text; another person's is not found and the admin secret is refused" }, [
    'fleet/brainSyncConsoleRoutes.test.ts',
    'refuses the admin secret and a call with no sign-in, and shows an Admin who is a person only their own',
  ]),
  ownerOnly({ call: 'openConflictsOf', files: ['fleet/brainSyncConsoleRoutes.ts'], what: "the open conflicts of the person's own active memories, ids only; their texts are read through `memoryVersion` and `memoryView` under the same rule (#1411)" }, [
    'fleet/brainSyncConsoleRoutes.test.ts',
    "answers another person's conflict, a settled one, one that is not there and a bad id as not found, and puts no memory in the other person's log",
  ]),
  ownerOnly({ call: 'sync.confirm', files: ['fleet/brainSyncRoutes.ts'], what: "what a reporter did, answered the counts and the ids and no text (#1408)" }, [
    'fleet/brainSyncRoutes.test.ts',
    "answers an Admin and another person as for no session on every route: nobody reads a person's files, versions, uploads or conflicts but their own reporter",
  ]),
  // Admin > Memories (#1403, SPEC 13.3): an Admin reads a person's memories as a told read, and a project's as a maintainer's read (logged, no one told) when a member and a told read when not.
  told({ call: 'adminMemoryList', files: ['admin/adminMemories.ts'], what: "the names, descriptions and tags of one person's memories, with no body, weight or use, or of a project's memories (#1403); the person, or the project's maintainers, are told, and the read is confirmed first" }, 'memoryReads.readPersonal', [
    'admin/adminMemories.test.ts',
    "tells a person, in the console and in their reporter session, when an Admin lists their memories, and records it before answering",
  ]),
  // An Admin's search of a project's memories (#1587, DECISIONS 82): the words searched for are shown to the project's maintainers (console and `podium-reporter`, never the model), kept in the project's memory log and in the Admin log
  // of the Admin who searched, and nowhere else. An Admin who is a member acts as a maintainer: no notice, the same lines. An Admin who is not a member searches only after the confirmation that names who is told.
  told({ call: 'adminMemorySearch', files: ['admin/adminMemories.ts'], what: "the names, descriptions and tags of a project's memories that hold the words an Admin searched for, ranked by the brain's index (#1587); the project's maintainers are told what was searched for, or none when the Admin is a member, and the read is confirmed first", covers: ['searchProjectForAdmin'] }, 'projectReads.note', [
    'admin/adminMemories.test.ts',
    'tells the maintainers what an Admin who is not a member searched a project for, and logs it for a member',
  ]),
  told({ call: 'adminMemoryOpen', files: ['admin/adminMemories.ts'], what: "one memory's body and resources and its versions (who and when, no text), of a person (the person is told) or of a project (its maintainers are told unless the Admin is a member), after a confirmation (#1403)" }, 'memoryReads.readPersonal', [
    'admin/adminMemories.test.ts',
    'tells a person when an Admin opens one of their memories, and the maintainers when an Admin who is not a member opens a project memory',
  ]),
  // The links of an opened memory (#1850): the text is looked at before the yes to find whose memories it names, and nothing of it is sent; a name is sent after the read is recorded, and whose memory it is, when not the opened one's people, is told a name was seen.
  told({ call: 'adminMemoryPeek', files: ['admin/adminMemories.ts'], what: "the name of each memory an opened memory links to (#1850); its owner or its project's maintainers are told a name was seen when they are not the opened memory's own, after the confirmation" }, 'memoryReads.readPersonal', [
    'admin/adminMemories.test.ts',
    "asks a member Admin too about a link to a person's memory, and tells that person only that a name was seen",
  ]),
  // The requests to a project's maintainers (#1404, SPEC 13.3 and 13.13): they hold proposed text, so reading one is reading the project's memories. A member who sent a request reads their own; a maintainer reads every one of the project's
  // (an Admin who is a member among them, logged and told to no one, DECISIONS 82); an Admin who is not a member reads only after a confirmation, recorded before anything is answered, with the maintainers told while it is open.
  told({ call: 'requests.list', files: ['fleet/brainRequestRoutes.ts'], what: "a project's requests with the names of the memories, the senders' reasons and the maintainers' reasons for a rejection (#1404)" }, 'projectReads.note', [
    'fleet/brainRequests.test.ts',
    "tells the maintainers while an Admin who is not a member reads a project's requests, after a confirmation, and records it before answering",
  ], 'fleet/brainRequests.ts'),
  told({ call: 'requests.detail', files: ['fleet/brainRequestRoutes.ts'], what: "one request with its proposed text, the text it was made from and the current text, as a diff (#1404)" }, 'projectReads.note', [
    'fleet/brainRequests.test.ts',
    "tells the maintainers while an Admin who is not a member reads a project's requests, after a confirmation, and records it before answering",
  ], 'fleet/brainRequests.ts'),
  told({ call: 'tellSender', files: ['fleet/brainRequests.ts'], what: "the sender's own words in one request (the reason, the proposed text and a copy of their personal memory), when an Admin who is not a member opens it: the sender is told in the console and in every reporter session, recorded before the answer, no text (#1404); a list holds none of them, and a member Admin acts as a maintainer and tells no sender (DECISIONS 82)" }, 'memoryReads.readPersonal', [
    'fleet/brainRequests.test.ts',
    "tells the sender, in the console and in their reporter session, when an Admin who is not a member opens their request",
  ], 'fleet/brainRequests.ts'),
  told({ call: 'listRequests', files: ['fleet/brainRequests.ts', 'fleet/brainProjectRoutes.ts'], what: "the store's list of a project's requests, with their proposed text while they are open; the project's page asks it only for a count (#1404)" }, 'projectReads.note', [
    'fleet/brainRequests.test.ts',
    "tells the maintainers while an Admin who is not a member reads a project's requests, after a confirmation, and records it before answering",
  ], 'fleet/brainRequests.ts'),
  // The reviewer (#1407, SPEC 13.6): there is no Admin-run review. A person reads the proposals of their own runs, by their own id; a maintainer of a project also reads the proposals about its project memories, as they read its requests
  // (the project's text, never a personal memory's): an Admin who is a member of the project acts as a maintainer, logged and told to no one (DECISIONS 82), and an Admin who is not a member reads none and is refused with no question asked.
  told({ call: 'review.list', files: ['fleet/brainReviewRoutes.ts'], what: "the proposals of the signed-in person's own review runs, or a maintainer's of a project's memories: the reviewer's reason and note and the memory's name, never its text (#1407)", covers: ['listProposals', 'proposalRows'] }, 'projectReads.note', [
    'fleet/brainReview.test.ts',
    "shows a maintainer the proposals about the project's memories and no others, and an Admin who is a member reads them as a maintainer, logged, and one who is not reads none",
  ], 'fleet/brainRequests.ts'),
  told({ call: 'review.detail', files: ['fleet/brainReviewRoutes.ts'], what: "one proposal of the person's own runs, or a maintainer's of a project memory, with the text it proposes and the memory's current text (#1407)", covers: ['getProposal', 'proposalRow'] }, 'projectReads.note', [
    'fleet/brainReview.test.ts',
    "shows a maintainer the proposals about the project's memories and no others, and an Admin who is a member reads them as a maintainer, logged, and one who is not reads none",
  ], 'fleet/brainRequests.ts'),
  told({ call: 'review.decide', files: ['fleet/brainReviewRoutes.ts'], what: "the decision on a proposal, by its starter or a maintainer: the decided proposal, and the change it made (#1407)", covers: ['decideProposal'] }, 'projectReads.note', [
    'fleet/brainReview.test.ts',
    "shows a maintainer the proposals about the project's memories and no others, and an Admin who is a member reads them as a maintainer, logged, and one who is not reads none",
  ], 'fleet/brainRequests.ts'),
  ownerOnly({ call: 'review.queue', files: ['fleet/brainReviewRoutes.ts'], what: "the memories a review run may look at, by name and description: the project's and the starter's own, to the one session the run is bound to (#1407)" }, [
    'fleet/brainReview.test.ts',
    'answer no-run to every session but the one the run is bound to, and until a run is started',
  ]),
  // The memory log names the memory and a request's words (#1427, #1680, SPEC 13.13): never a memory's text. An Admin who is not a member gets none of the names, on these routes and in Admin > Memories.
  told({ call: 'projectLog', files: ['fleet/brainRoutes.ts', 'admin/adminMemories.ts'], what: "a project's memory log: who touched which memory, and for its members the memory's name and a request's sender and rejection reason" }, 'projectReads.note', [
    'fleet/brainLogRoutes.test.ts',
    'is read by an Admin who is a member, as a maintainer, and by an Admin who is not as a told read, which the maintainers are told of (#1433)',
  ]),
  told({ call: 'memoryLog', files: ['fleet/brainRoutes.ts', 'admin/adminMemories.ts'], what: "one memory's log: the owner's own, or a project memory's for its maintainers, with the same names" }, 'projectReads.note', [
    'fleet/brainLogRoutes.test.ts',
    "is read by the maintainers of a project's memory and by no other member",
  ]),
  ownerOnly({ call: 'personLog', files: ['fleet/brainRoutes.ts'], what: "the signed-in person's own log, with the names of their own memories" }, [
    'fleet/brainLogRoutes.test.ts',
    'is refused to the admin secret, which has no memories',
  ]),
  told({ call: 'projects.record', files: ['fleet/brainRoutes.ts'], covers: ['record'], what: "a project's record for its maintainers, with the names of the memories touched and a request's sender and rejection reason" }, 'projectReads.note', [
    'fleet/brainRequests.test.ts',
    'names each memory and says how each request stands in the logs, notes an out-of-date request once when a maintainer opens it, and gives an Admin who is not a member no names (#1680)',
  ]),
  open({ call: 'fleet.view', files: ['fleet/routes.ts'], what: "a session's card: names, states, counts and the event lines the wall shows (R7)" }, 62, ['getAgents', 'getAgentsOf']),
  open({ call: 'fleet.state', files: ['fleet/routes.ts'], what: 'every live card as the wall shows it, its plan and agent descriptions included (the state and the stream)' }, 62, ['liveViews']),
  open({ call: 'fleet.events', files: ['fleet/routes.ts'], what: 'the event lines the wall shows (R7)' }, 62, ['listEvents']),
  open({ call: 'fleet.historyPage', files: ['fleet/routes.ts'], what: "a day's sessions as the history lists them (R7)" }, 62),
  // A memory offered to one member (#1405, SPEC 13.3): an offer is read by its recipient alone and is returned by no tool and no search. The console routes answer the person signed in, by their own id. The admin secret is refused with `owner-only`,
  // and an Admin who is signed in is a person like any other here: there is no route by which an Admin reads another person's offer, so there is nothing to tell. Each call is listed with the one case that shows the refusal.
  ownerOnly({ call: 'offers.inbox', files: ['fleet/brainOfferRoutes.ts'], what: "the offers that wait for the signed-in person: who sent each, the project and the memory's type, name, description and tags, never its text (#1405)", covers: ['received'] }, OFFERS),
  ownerOnly({ call: 'offers.detail', files: ['fleet/brainOfferRoutes.ts'], what: "one offer opened by the person it was offered to: the whole text, which another person wrote (#1405)", covers: ['getOffer'] }, OFFERS),
  ownerOnly({ call: 'offers.sent', files: ['fleet/brainOfferRoutes.ts'], what: "the offers the signed-in person sent, by memory id and recipient, with the name of the sender's own memory, waiting or closed, with no text and no word of how one ended (#1405)", covers: ['sent'] }, OFFERS),
  ownerOnly({ call: 'offers.offer', files: ['fleet/brainOfferRoutes.ts'], what: "the offer the sender just made, which holds a copy of the text and answers only its ids, the recipient and its times (#1405)", covers: ['createOffer'] }, OFFERS),
  ownerOnly({ call: 'offers.accept', files: ['fleet/brainOfferRoutes.ts'], what: "the new personal memory an accepted offer made: its id, project and version, and no text; the offer's own text is handed to the copy and removed (#1405)", covers: ['decide'] }, OFFERS),
];

/**
 * Store methods that return a row with a text field and are not a read: each writes the row and answers with what was just written to the caller who wrote it.
 * A method added here says why. A method that reads belongs in `ADMIN_READS`.
 */
export const NOT_A_READ: Record<string, string> = {
  sendFromPerson: 'a write: answers the message the person just sent',
  sendAcross: 'a write: answers the message just sent',
  post: 'a write: answers the message the person just posted',
  setMention: 'a write: answers the message the person just changed',
  getMessage: 'the server reads one channel message by id to check it before its author changes it, and to name the agent it went to, and to check a message before it is pinned and show it in the Pinned list (#1036), which is `pins.list` and `pins.strip` above; no other route returns the row to anyone but the author through the view it already reads, so no person reads another\'s text through it (#1269)',
  replyCounts: 'how many replies a message has and when the newest was written, for a page of messages a route already returns (#1608): ids, counts and times, never any text, so there is no one to tell; the text of a thread is read by `threadPage`, which each thread route in the list above covers',
  editMessage: 'a write: answers the author the message they just edited (#1269)',
  deleteMessage: 'a write: answers the author the tombstone of the message they just deleted, which holds no text (#1269)',
  open: 'a write: opens the conversation and answers the person the first message they just sent (#1278)',
  send: 'a write: answers the person the message they just sent in a conversation (#1278)',
  markHanded: 'the server marks a conversation message as handed to an agent so it can no longer be changed; no route returns the row to anyone (#1278)',
  setDelivery: 'the server records what an agent did with a conversation message it was handed (taken or not); no route returns the row, and the message page that carries it is the one a member reads, which is already covered (#1282)',
  heldMentions: 'the server reads the held mentions of a channel to deliver or drop them; no route returns the rows, so no person reads another\'s text through it (#1046)',
  heldMentionsAcross: 'the server reads the held mentions of every public channel at once to drop those held for an agent that left; no route returns the rows, so no person reads another\'s text through it (#1309)',
  mentionsAcross: 'the server reads the mentions of one agent in every channel at once to move them when its owner answers; no route returns the rows, so no person reads another\'s text through it (#1213)',
  mentionsSince: 'the server reads the mentions of one agent in a group channel to decide whether it was called in during the last hour; it answers yes or no, and no route returns the rows, so no person reads another\'s text through it (#1525)',
  findCopy: 'the server finds the group channel message whose mention keeps the copy another member\'s owner just answered, to move that mention; no route returns the row, so no person reads another\'s text through it (#1525)',
  agentPost: 'a write: an agent posts into a channel and is answered the message it posted',
  adminNoticesFor: "the notice told to the person: it names the Admin and holds none of the person's text",
  noticesFor: "the notice told to the person: it names the Admin and holds none of the person's text",
  for: "the notice told to the person: it names the Admin and holds none of the person's text",
  callout: "the callout told to the person of a change to a group's channel (#1488): it names the group, the person and who did it, and holds no message",
  callouts: "the callouts told to the person of a change to who can read a project and of a join, read and leave alert (#1433): each names a project, a group, a person and who did it, and holds no memory or message",
  readsOf: "the Admin reads of a project that the person is told of (#1433): the project, the Admin, a session's name and its owner, a count and the times, and holds no memory or message",
  actViews: "the Admin deletes and purges of a person's memories that the person is told of (#1403): the Admin, the time and the reason the Admin typed, and never a memory's name, description, tag or text",
  recordRows: "the Admin's record of what Admins read, deleted and purged (#1403): who, whose, when and the words the people were told, with the reason the Admin typed, and never a memory's name, description, tag or text; behind the Admin unlock",
  owedTo: "the notices told to the person of a change to who can read a project and the alerts (#1433): each names a project, a group, a person and who did it, with counts, and holds no memory or message",
  message: "one stored message by id; answering a request (`peerRoutes.ts`) compares the ids and returns no text, and needs the owner's reporter token; a Direct Message's pin checks a message by it and shows it in the Pinned list (#1036), which is `pins.list` and `pins.strip` above",
  getAgentsByIds: 'ingest reads the stored agents a report names, to merge the report into them; no route returns the rows',
  ingest: 'a write: stores a report and answers with the event lines it just made from it',
  deliver: 'a write: answers the delivery the person just handed to an agent',
  answer: 'a write: answers the delivery or the request to the one who just answered it',
  answerPaused: 'a write: `answer`, with whether the link is paused',
  hold: "the reporter's long poll for the answer to its own session's ask, with its reporter token",
  deliveriesFor: 'what waits to be handed to one session, sent in the reply to that session\'s own reporter',
  replyFor: "the reply to a session's own reporter: its deliveries and its owner's open requests",
  propose: 'a write: an Admin\'s proposal, which holds no reason or text; its route answers the new id only',
  requestAccess: 'a write: answers the agent the request it just made',
  openMessageRequest: 'a write: opens the request for a message being sent and answers it to the sender\'s path',
  openRequests: 'outside the adapters it is called to compare ids (answering from a session) and to count (Chat), and returns no text to anyone; the rows reach people through `ownerView`, a read of its own, and through `adminView`, which leaves the words behind (an Admin reads them with `requestWords`)',
  getRequest: "one request by id: the peers' is read inside the adapters while a request is answered and no route calls it; the brain's is called by the requests service (#1404) only behind `requests.detail`, `requests.list` and a decision, which are listed above",
  requestLog: "the memory log's entries of one request (#1680), read by `requests.detail`, which is listed above, for the version numbers in the request's log; an Admin who is not a member gets no log",
  requestsWithText: "the proposed text of the requests on the page of a list, read by the requests service (#1404) in `requests.list` only, inside `scopeOf`, which records and tells for the read before anything is answered; it leaves one `open` entry for each memory the page is about",
  createMemory: "a write: the agent's save route answers the writer the new memory's id and version, and no text (#1398)",
  saveMemory: "a write: the agent's save route answers the writer the id and version, and no text (#1398)",
  ownTagged: "the person's own memories under one tag, ids and tag words, which the route that renames or deletes a tag changes one by one; it answers counts only, and the admin secret is refused (#1689)",
  changeMemory: 'a write: `saveMemory` made from the current version, whose text builds the save and is answered to no one (#1398)',
  openRequest: 'a write: answers the sender the request they just made (#1404)',
  resolveConflict: "a write: the person settles their own conflict and is answered the memory they just wrote; no route calls it yet, and the issue that adds the console's choice adds its entry (#1408)",
  requestsFor: 'no route calls it yet, and the route issue that does adds a read entry here and removes this line (#1397)',
  pinPlace: "each audience's place for a pin route (#1036): its thread and words, and the reads of its messages by id that only `pins.pin`, `pins.unpin`, `pins.list` and `pins.strip` call; the two that answer a message's text are listed above",
  decideRequest: 'a write: answers the maintainer the request just decided, whose text it clears (#1404)',
  actProject: "a write: a maintainer's own act on a project memory, which answers the maintainer the memory they just wrote and no one else (#1404)",
  markOutcomeSeen: 'a write: answers the sender the request they just marked seen, whose text the store leaves out (#1404)',
  unseenOutcomes: "the requests of one person that ended and whose outcome they have not seen, with no text, for that person's own notices only (#1404)",
  openAsks: 'the people who asked to maintain a project and when, with no text: read by its maintainers and the Admins, who appoint (#1404)',
  askHistory: "every ask to maintain a project, open and ended: who asked, when and how it ended, with no text and no reason; read in the project's log by its maintainers, and by an Admin who is not a member only after the confirmation that tells them (#1404)",
  flaggers: "the people who flag a memory now, their names and times and the reason each gave (#1586); read by the maintainers of the project in their flagged list (the reason cut at 160 characters) and on the memory's page, by the owner of a personal memory on its page, and by no member; an Admin who is a member reads it as a maintainer, recorded in the Admin log before the answer with no one told, through `projectReads.note` in `fleet/brainProjectRoutes.ts`; an Admin who is not a member reads it only through Admin > Memories, after the confirmation that says it includes why the memory was flagged, with the person or the maintainers told in those words (#1404, #1586, DECISIONS 82)",
  flaggersOf: "`flaggers` for a page of memories in one read: read only by a member Admin's list of a project's memories (`adminMemories.ts`), as a maintainer, which `projectReads.note` records in the Admin log (with the words 'including why it was flagged') before the answer, with no one told, and never for an Admin who is not a member (#1586)",
  askOf: "one person's latest ask to maintain a project, with no text, read by that person (#1404)",
  flaggerRowsOf: 'inside the adapters, for the memory store, whose `flaggersOf` reads the flags of a page of memories for a member Admin\'s list (#1586); no route calls the rows directly',
  replaceFlagReason: 'a write: the flag of a person that already exists takes a later explanation (#1586); answers no one',
  flaggerRows: 'inside the adapters, for the memory store, whose `flaggers` is the one read of a flag\'s person, time and reason (#1586); no route calls the rows directly',
  versionRow: 'inside the adapters, for the memory store; no route calls the store yet (#1397)',
  versionRows: 'inside the adapters, for the memory store; no route calls the store yet (#1397)',
  versionResources: 'inside the adapters, for the memory store; no route calls the store yet (#1397)',
  requestList: 'inside the adapters, for the memory store; no route calls the store directly (#1404)',
  unseenOutcomeRows: 'inside the adapters, for the memory store; no route calls the store directly (#1404)',
  requestRow: 'inside the adapters, for the memory store; no route calls the store yet (#1397)',
  requestRows: 'inside the adapters, for the memory store; no route calls the store yet (#1397)',
  indexBatch: 'inside the brain search service, which builds the index from it at start; no route returns the rows, only ids ranked and summaries re-checked through the access rules (#1399)',
  indexedMemory: 'inside the brain search service, which reads one memory again to update the index after a write; no route returns the row (#1399)',
  readableSummaries: "the summaries of the memories a reader may read, under the access rules of SPEC 13.3, for the reader's own search through a person's certificate and live session; the admin secret is refused (#1399)",
  versionsByIds: 'inside the adapters, for the memory store; no route calls the store directly (#1399)',
  resourcesOfVersions: 'inside the adapters, for the memory store; no route calls the store directly (#1399)',
  search: "the reader's own search of the brain through a person's certificate and their live session; a result is a summary under the access rules and carries no body, and the admin secret is refused (#1399)",
  searchBrain: "the reader's own search, `search` with its one memory log entry (#1427); it is the one door the brain search route goes through, and carries summaries with no body, with the admin secret refused",
  voteRow: "inside the adapters, for the store's vote: a person's one vote on a memory (its reason and amount), read to change or withdraw it; no route returns it (#1400)",
  staleVoteRows: 'inside the adapters, for the half-life change that fades the stored votes in batches; no route returns the rows (#1400)',
  voteEventRows: 'inside the adapters, for the weight history, which holds no person; no route returns the rows (#1400)',
  weightHistory: 'the weight history of a memory (vote events and daily counts) holds no voter and no reader, so there is no one to tell; the project list reads it for the weight of each memory, through `brainListView.ts` (#1674), and the console adds a read entry here if it ever carries a person (#1400)',
  voteOf: "a person's own vote on a memory, for that person alone; no route calls it, and a reason is shown to the owner or the maintainers of a project memory by the console issue, which adds its read entry here (#1400)",
  voteCountsOnOwner: 'inside the adapters, for `votesOnOwner`, which answers two numbers (the votes up and down on the person\'s own memories since a time) to that person alone through the Overview of My memories, with no voter, reason or text (#1673)',
  matching: 'inside the in-process index: it returns ids and scores, and the service checks each page through the store before anything is shown (#1399)',
};

/** A content field of one type that holds nothing a person wrote, so the scan does not count it. Keyed `Type.field`. */
export const NOT_CONTENT: Record<string, string> = {
  'ChannelInfo.description': 'what a public channel is for, which every signed-in person reads (DECISIONS 69); empty for General and My group',
  'PublicChannel.description': 'what a public channel is for, which every signed-in person reads (DECISIONS 69)',
  'ReporterDetail.reason': "why a report was refused, in one of the server's own fixed phrases",
  'PersonCertRow.reason': "why a certificate was revoked, `revoked` or `reissued`, set by the server",
  'CertAuth.reason': "the server's own words for why a client certificate was refused",
  'RenewAuth.reason': "the server's own words for why a certificate renewal was refused",
  'RenewFailure.reason': "the error of the server's own certificate renewal",
  'PinNoticeView.text': "the server's own words for a pin removed (#1036): who removed it and where, by name, and never the message",
};
