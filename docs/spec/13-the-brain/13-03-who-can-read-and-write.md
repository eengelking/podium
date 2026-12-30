---
title: "13.3 Who can read and write"
description: "Projects and membership through groups, personal and project memories, maintainers and requests, and what an Admin may read and delete."
group: "Reference"
section: "13.3"
order: 3
---

# 13.3 Who can read and write

Two rules govern this page.

1. **A memory is personal or belongs to a project,** and a person or an agent is shown only the memories of the project being
   worked on, plus the person's own Global ones.
2. **An Admin never reads a person's content in silence** (PROJECT.md). Project memories are the project's, so their rules are
   their own: below.

## 13.3 Projects

A **project** is anything one or more people work on. It belongs to nobody.

- **A project is found by repository name.** For `git@github.com:eengelking/podium.git` the name is `podium`. A fork has the same
  name and so is the same project. Names are ASCII and compared by a key folded in code. A repository name is ASCII letters, digits, dots, underscores and hyphens, 1 to 100 of them, and not only dots. A project is made the first time a session reports a repository name that no project has.
- **An Admin can give a project several names,** so that several repositories share it and a rename on the host does not strand its memories. A name belongs to one project, and an
  Admin can move it to another. **Two unrelated repositories with the same name are one project;** names cannot tell them apart. A project always keeps at least one name, so the last cannot be removed or moved away.
- **A session keeps the project it started in,** whatever directory it moves to. The server decides it once, at the session's first report, and never again: a name or a rule added later applies to sessions that start after it, and a session that found no project has none for its life.
- **A directory with no git remote has a project only when a person names it** in **My reporters**. An Admin can add a project by a typed name so that a person's rule can pick it, and never maps a person's folder to a project: that would show the Admin a person's paths. A name
  someone types is letters, digits and hyphens, at most 60. A person's rule is for one folder (the session's project root, or its working directory when it has none) on one machine, at most 500 rules on a machine, and a person is offered only a folder their sessions have started in on that machine with no `origin`. A session whose folder has no `origin` and no rule has no project. A rule's name is found as a repository name is, so it joins the project that has that name, or makes one.
- **A member or an Admin can change the name shown.** The name shown is what is renamed: its repository names, its groups and its maintainers do not change. A project that holds memories cannot be deleted.
- **A project's name is not private content.**

The server takes a session's project from what the reporter reports about its directory, **never from a tool's argument**. The
reporter sends the repository name from the `origin` remote as its own field (`originRepo`, [6.2](../06-reporter-protocol/06-02-the-report.md)), or nothing. The server reads it, and a person's rule for the folder, at the session's first report only, and the reporter holds that first report up to about two seconds for the repository's origin. The repository's name wins over a rule. A field that is not a repository name is read as no name.

## 13.3 Members, groups and maintainers

**An Admin decides who is a member of a project, by assigning the project to groups.** A person's projects are everything their
groups are assigned. A person can be in as many groups as needed. A group also has a private chat channel for its members ([DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md), [7.7](../07-server/07-07-hardening.md#chat-1034)); that channel is not the brain, is not read by a project's maintainers as such, and gives or takes nothing in the brain.

A **maintainer** manages a project's memories: adds, updates, removes, links, pins, marks checked, clears flags and decides requests.
A maintainer is a member an Admin appoints, or an Admin who is a member. Leaving the project ends the role and any agent permission. A project can have none, and then says so to its members and to Admins; its requests wait.

**A person who is not a member still has their own memories** of that repository. **A person who stops being a member** no longer
reads the project's memories. What they contributed stays.

## 13.3 Personal and project memories

| Reader | Personal memory | Project memory | Global memory |
|---|---|---|---|
| The owner, in the console | Reads, edits, votes, deletes, restores | (has no owner) | Reads, edits, votes, deletes, restores |
| The owner's agent, in that project | Reads, votes, writes, links, deletes | (has no owner) | Reads, votes, writes, deletes |
| The owner's agent, in another project | Never | Never | Reads, votes, writes, deletes |
| A maintainer | Never another person's | Reads, adds, updates, removes, links, approves | Never another person's |
| A maintainer's permitted agent | Never another person's | As the maintainer, except on a request from its own person | Never another person's |
| A member, or their agent | Never another's, except a copy offered and accepted | Reads, votes, flags, submits requests | Never another's |
| A person who is not a member | Never another's | Never | Never another's |
| An Admin, in the console | Reads and deletes; the person is told | As a maintainer if a member. If not: reads, deletes, purges; the maintainers are told | Reads and deletes; the person is told |
| A member of a conversation with other people, in the console | Reads a memory another member pinned there, while it is pinned and the reader is in it ([13.2](13-02-the-memory.md#132-a-memory-made-from-a-pin)); never an agent, a search by an agent or a synced folder | (not shared this way) | (not shared this way) |

The server decides the reader from the credential and the agent id it gave the session, never from an argument. A call that names
a memory the reader may not read answers `404`, as one that does not exist.

## 13.3 Writing and requests

- **An agent adds, changes and removes its owner's personal memories** with `readwrite`. A removal moves the memory to Recently
  deleted ([13.2](13-02-the-memory.md)), and no tool restores or purges one. In a directory with no project only a Global memory
  can be saved.
- **A change to a project memory by anyone but a maintainer is a request:** add, update, remove or link. A request names the
  version it was made from. A maintainer approves or rejects it with a diff. An approved removal keeps the sender's reason
  with the removed memory ([13.2](13-02-the-memory.md), #1697). **A request whose version is no longer current
  cannot be approved.**
- **Submitting a personal memory sends a copy** into the request. The personal memory stays.
- **A maintainer's agent acts only with permission,** off by default, set per reporter and project in My reporters. It never
  approves a request from any session of its own person. Each act is logged with the agent and the person. The permission is
  refused, and its switch is off, while the reporter is set to Read, because an agent at Read cannot use a maintainer's tools.
- **A person decides a request that came from their own agent,** and a maintainer decides one that came from the console.
  With no maintainer only an Admin who is a member decides; members can still send, and requests wait. An Admin who is not a
  member reads the requests after a confirmation and decides none. The maintainers are told while the Admin reads. Opening
  one request shows its sender's own words (the reason, the proposed text and any copy of the sender's personal memory), so
  the sender is told too, in the console and in a callout in their reporter session, as for any Admin read of a person's
  content; the record line holds the Admin, the person and the time, never the text. A list holds no sender's reason, and shows an
  add request as "a new memory" in place of the name the sender proposed (its search and its sort see that label, not the
  name); it tells no sender. A request to change, remove or link a project memory shows that memory's own name. An Admin who is a member decides as a maintainer and tells no sender (DECISIONS 82).
- **A rejection has a reason of 10 to 200 characters,** which the sender is told; an approval has none. The sender's own reason
  is optional, up to 300. A reason that looks like a secret is refused, as a delete's is.
- **A requester sees the outcome** once, in the console and as a callout in the reporter: approved, rejected with its reason,
  or out of date. A rejected request stays in the memory log.
- **Before a submission or an approval** the console warns when the text holds a network address or a home folder path. The
  server lists what it found, with its kind and line, and blocks nothing.
- **Members vote and flag.** A flag goes to the maintainers, with who flagged and how many of the limit. Three different people
  flagging (the Admin limit `flagsToHide`; the same person twice counts once) hides a project memory from members and their
  agents until a maintainer clears the flags. The maintainers are told of each flag, of the hiding and of the clearing; a
  member sees only a count of what is held. Clearing keeps every flag in the memory log, as one `unflag` line. **A flag can be cleared with a reason** (#1675, DECISIONS 94): its flagger clears their own ("Clear my flag"), and a maintainer, or the owner of a personal memory (Global included), clears every flag ("Clear flags"); each gives a reason of 10 to 500 characters, refused when it looks like a secret. The reason is kept on the clearing's `unflag` line of the memory log ([DECISIONS 95](../../decisions/95-the-reason-a-flag-was-cleared-with-is-kept-in-the-memory-log-and-shown-in-my-log-and-a-memorys-log.md)) and shown in the owner's My log and in the memory's Log; it is in no notice, project log or server log line. The maintainers are told of a flag taken back as they are told of a clearing, with the memory's name and no word of why. A flag made by an unsafe vote is the vote's own: clearing it takes the vote back too, and a maintainer's clearing takes back the unsafe vote of each flagger, so the weight it took is given back ([13.4](13-04-search-and-weight.md)). **A flag keeps the reason it was made with** (#1586, [13.2](13-02-the-memory.md)): the owner of a personal memory reads it on the memory's page, and the maintainers of a project memory read it there and, cut at 160 characters, in the list of flagged memories. An Admin who is a member of the project reads it as a maintainer (logged, no notice). A member, and a person who can only open the memory, sees the count and never who or why. The reason is stored with the flag, so it goes when the flags are cleared, and it is never in the memory log, a notice or any log line.
- **A member can ask to maintain a project,** whether or not it has maintainers. Asking changes nobody's role: only an Admin
  appoints. Every Admin is told, with a link to appoint, and so are the maintainers when there are any, without one. An ask
  made with no maintainer ends when any maintainer is appointed, and one made with maintainers ends when that person is
  appointed or withdraws it; each ends once, and its notices are taken back.

## 13.3 Offering a memory to one person

A person can give one of their personal memories to one other **member of the same project**. It is an **offer**, not a copy.

1. Only a person starts an offer, from the console.
2. **The offer is bound to the version the sender picked** and holds a copy of its text for the offer's life.
3. The recipient sees it in their inbox. No tool returns it and no search finds it.
4. The recipient reads the whole text under a prompt-injection warning, then accepts, declines or ignores it.
5. **Accepting** makes a new personal memory of the recipient's, with `source` set to the original and its version.
6. The sender can withdraw it. It expires after 30 days, and is voided if the recipient is deleted or stops being a member.

A sender holds at most 20 open offers, and a recipient can block a sender. The text of an offer is never visible to an Admin.

## 13.3 An Admin

| Surface | An Admin | Registry entry |
|---|---|---|
| Projects, their names, aliases, groups and maintainers | Lists, names, assigns, appoints | not content |
| A person's personal or Global memories, list or one | Reads and deletes; the person is told | `told` |
| A project memory, its list or its log, as a member | A maintainer's acts; no read notice; logged | not a person's content |
| A project memory, its list or its log, not a member | Reads after a confirmation; maintainers told | `told` |
| Adding or updating a project memory, not a member | Refused | |
| Deleting or purging a person's memory | Allowed, with a reason; the person is told | `told` |
| Deleting or purging a project memory, not a member | Allowed, with a reason; the maintainers are told | `told` |
| Deleting or purging a project memory, as a member | A maintainer's act, logged | not a person's content |
| A person's memory queries | Refused | `owner-only` |
| Offers, conflicts, import lists, mirror state, directory rules, votes and their reasons | Refused | `owner-only` |
| A person's counts | Reads | not content |
| The pins of a person who left, and their assignment to another person | Lists them with counts, searches everyone for who may take them, and gives them away; every Admin and the person given them are told, and an Admin who does not read a conversation the pins are in is not told where; logged | not content |
| What a Chat pin holds (its pinner, memory or request, project, shared), not its pinner | As a member of its conversation; otherwise only inside a live read of it, noted again so its people are told; refused with no details outside one ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md), #1647) | `told` |

- **An Admin has no search or tag filter over another person's memories,** and sorts that list only by a date or by state
  ([DECISIONS 83](../../decisions/83-the-brains-console-as-settled-with-the-mockups.md)).
- **An Admin can search a project's memories** (#1587), through the same index and ranking as the reporter's search ([13.4](13-04-search-and-weight.md)), and sees only
  what the list shows: the names, descriptions and tags, and a memory is shown only for a word in them, never one that only its text holds. The search never returns a
  person's own memory, and the admin secret is refused. An Admin who is not a member searches only after the confirmation that names who is told. **The words searched for are kept
  and shown, for security** ([DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)):
  to the project's maintainers, in the notice (console and `podium-reporter`, never the model) and in the project's memory log; and to the Admin who searched, in the Admin log.
  Another Admin, another member of the project and the record every Admin reads see that a search was made and not what for. An Admin who is a member acts as a maintainer: no
  notice, the same lines. The words are at most 100 characters, with no control character, and are refused when they look like a secret (the check of [13.2](13-02-the-memory.md)), because the maintainers are shown them.
- **An Admin who opens a flagged memory reads why it was flagged, so the read says so** (#1586): the confirmation, the console notice, the `podium-reporter` callout, the line of the Admin log and the one row of the record all carry "including why it was flagged", for the person whose memory it is, or for the project's maintainers when the Admin is not a member. The reason is returned only after that confirmation, and never in a list. An Admin who is a member of the project reads it as a maintainer, with no notice and an Admin log line that says so. A memory that no one flagged keeps today's words. A member of one project is not a member of another: the check is made against the memory's own project.
- **An Admin who opens a memory sees the names of the memories it links to, and their people are told** (#1850). A name from the same person, or the same project, as the opened memory is part of that read and tells no one more. A link into another person's memories, or another project's, is named too, and that person, or that project's maintainers when the Admin is not a member of it, are told that the Admin **saw the name** of a memory of theirs: in the console and in `podium-reporter`, in the Admin log and in the Memory record, never with the name or any text. The one confirmation says so before anything is read, so an Admin who opens a memory of their own project is asked too when a link crosses. A memory that is gone or in Recently deleted is not named and tells no one.
- **An Admin who reads a session** that was shown project memory, when not a member of that project, tells its maintainers
  ([13.13](13-13-the-record.md)). So does the admin secret, which is never a member, and so does a read of a session whose owner was
  deleted or that has no owner. What a session was shown is kept in a record of its own ([13.9](13-09-storage-limits-and-retention.md)),
  which a read is checked against including what was shown a moment ago. A session's content includes the messages it is part of, so
  an Admin's read of the messages between a person's orchestrators, or of a Chat conversation with the session's agents, tells the
  maintainers too.
- **With no maintainer,** notices about a project go to its members and the other Admins.
- **How a person is told.** A red notice in the console names the Admin while the read is live, a permanent record line stays and
  never holds the text, and `podium-reporter` shows the person a callout the model never receives. A person with no live session is
  told the way DECISIONS 69 closed that gap.
- **An Admin's delete trashes the memory** ([13.2](13-02-the-memory.md)) and never deletes a file on a person's machine. The reason the Admin types is kept in the Admin log, the record and the person's notice, and on the trashed memory (`trash_reason`, #1584), so Recently deleted shows it as "Reason: ..." to the person, to a project's members and to an Admin. A restore clears it.
- **An Admin cannot turn a notice off.**
- **A purge for an exposed secret** removes every copy at once and is logged and told in those words
  ([13.9](13-09-storage-limits-and-retention.md)). It does not reach files already on a person's machine, so the secret is also
  rotated.

Each route that returns memory content (body, description, tags, resource content), a version, a request, a query (`owner-only`), an
offer, a conflict, a proposal or an import list has an
entry in `adminReads.registry.ts` (DECISIONS 63). The build checks this by the fields a type declares
([13.9](13-09-storage-limits-and-retention.md#139-before-any-route-exists)).

## Related

- [13.13 The record of who looked](13-13-the-record.md)
- [13.7 The reporter's tools](13-07-the-reporters-tools.md)

<!-- nav:start -->
---

Previous: [13.2 The memory](13-02-the-memory.md) · Up: [13. The brain](README.md) · Next: [13.4 Search and weight](13-04-search-and-weight.md)
<!-- nav:end -->
