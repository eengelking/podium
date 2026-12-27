---
title: "13.2 The memory"
description: "The memory record: its fields, types, tags, project, versions and states (including the 30-day trash), edges, and how an id binds it to a person."
group: "Reference"
section: "13.2"
order: 2
---

# 13.2 The memory

## 13.2 Fields

A memory is one record with these fields. The names are the contract between the server, the reporter and the console; the
column names are the adapters' business.

| Field | Rule |
|---|---|
| `id` | A random id (a UUID) the server gives, never changed and never given twice, even after a database is restored. A version and a resource have the same kind of id. A memory is found by id, never by name (DECISIONS 77). |
| `kind` | `personal` or `project` ([13.3](13-03-who-can-read-and-write.md)). |
| `owner` | The `people.id` of the person a personal memory belongs to. A project memory has none. |
| `project` | The id of one project, or none for a **Global** memory, which is personal and of type `user` or `feedback` only. It is not part of a version's content. A personal memory's owner can change it in the console, and the change is recorded in the memory's history. |
| `type` | One of `user`, `feedback`, `project`, `reference`. A harness's format maps its own field to this one ([13.5](13-05-sync-with-local-memory-files.md)). Part of a version's content. |
| `name` | One line, at most 120 characters. Display text, never a key. |
| `description` | The summary: one line, at most 300 characters. It is what a search result shows, so it says when the memory applies. |
| `resources` | At most 10 attached references, each an `id`, a `name` (120, unique within the memory), a one-line `description` (300) and `content` (8,000). Routes and merges use the id, so a rename is a change to one resource and not a delete and an add. They are read one at a time ([13.4](13-04-search-and-weight.md)). Part of a version's content. |
| `checked_at`, `checked_by` | When someone last confirmed the memory is still true, and who. Set by the owner, or the owner's agent after it checked. It is not part of a version's content, and a change to the body does not set it. |
| `pinned` | Set by the owner of a personal memory, or a maintainer. Pinned memories load first, and a folder set to sync "pinned only" holds just the person's. |
| `body` | The text, at most 10,000 characters, stripped of control characters on intake. Never interpreted: it is not HTML, a path or a command, and the console renders it as text nodes through the Markdown component: headings, lists with one level of nesting, tables (each row a card at phone width), block quotes, fenced code, bold, italic, links (http, https and mailto) and `[[links]]`. A single line break stays one, and an image or HTML stays as its text. |
| `tags` | At most 10, each 1 to 40 characters of `a-z`, `0-9` and `-`. Free-form, lowercased on intake. Tags are the memory's categories, a first-class field that a search can require ([13.4](13-04-search-and-weight.md)). `type` and `project` are fields, not tags. |
| `state` | `active`, `flagged`, `trashed` or `deleted` ([13.2 States](#132-states)). |
| `version` | The id of the current version ([13.2 Versions](#132-versions)). |
| `last_used` | When an agent last opened the body. |
| `weight`, `weight_at` | Derived from votes and use ([13.4](13-04-search-and-weight.md)). |
| `written_by` | The id of the agent whose call made the first version, or the person. Names are stored beside it for display only. |
| `approved_by`, `approved_at` | For a project memory, who approved the current version and when. For a copy from an offer, the recipient. |
| `source` | For a copy (an accepted offer, a submission, or a copy of a project memory), the id of the memory it came from and the version. |

Control characters are stripped from every text field before it is hashed or stored.

No part of a memory holds a secret. The `name`, `description`, `tags`, `body`, every resource's name, description and content,
and a delete or flag reason are all scanned. The server and the reporter refuse one that matches a secret pattern and name the
pattern, never the matched text. Both use one function, `secretPatternNames` in `plugin/core/diffRedact.ts`, which the
server imports. It returns the names of the patterns that matched. It reads each piece of the text twice, the second time with
Markdown taken off, and it reads a long line in overlapping pieces so that its time grows with the length of the line. It is
best effort, as redaction is: a secret can take any shape. It also matches some text that holds no secret: prose after a label
or header name that means a secret ("Password: must be at least 12 characters."), and some long ordinary names, such as a long
path with digits in it.

## 13.2 A memory made from a pin

Pinning a message in Chat makes it a memory (#1515). There is never a pin without a memory or a request for one, and a message the
memory cannot be made from (a secret in it, a limit, no text) is not pinned, with the reason. Threads follow #1608.

- **What it holds.** The name is the message's first line cut to 120 characters, the description its first 300, and the body the
  whole text. The type is `reference`, and `user` for a Global one. The memory records the message's id, its conversation and when
  it was pinned as its chat source. A pin's chip names what it holds: a personal or a shared memory, or the project of a project
  memory or of the request it waits on, by name (a project's name is not private content, 13.3), and a shared one how many people
  read it. A memory's page shows its source: where it was pinned, who pinned it and when, and a way to open the conversation. Only
  the memory's owner and a reader of that conversation see where and who; anyone else who reads the memory is told only that it came
  from a pinned message (#1647).
- **Where it lands.** In My group, a Direct Message with one's own agents, or a conversation with no one else's people or agents,
  it is the pinner's personal memory, in the project of the pinner's own session that wrote the message, else Global. In a
  conversation that holds another person, or an agent of another person, it is the pinner's personal memory too, and the
  conversation's current members read it in the console ([13.3](13-03-who-can-read-and-write.md)), never an agent, a search by an
  agent or a synced folder. The share ends with the pin. In General, a public channel or a group channel, the pinner chooses a
  project, whose maintainers get a request to add it, or Just me. A maintainer's own pin is applied at once.
- **While it is pinned.** The message cannot be deleted or swept by retention, and the memory cannot be trashed (`pinned`), or
  purged with its person: a pinned memory of a deleted person waits until an Admin gives the person's pins to another person or
  unpins them. An Admin finds the person among everyone, and gives the pins only to someone who reads every conversation they are
  in. A shared pin given to another person is no longer shared. Every Admin and the person given them are told, in the console
  and in `podium-reporter`, never any text, and an Admin who does not read a conversation the pins are in is not told where. A memory found to
  hold a secret is still purged.
- **Unpin.** Only the pinner or an Admin unpins. The pinner chooses: keep the memory and remove the pin, or delete both (the memory
  goes to Recently deleted for 30 days). A memory that holds nothing besides its first version's text (one version, no resource,
  link or reference) is deleted at once with no question. A pinner who does not maintain the project keeps a project memory, and may
  ask its maintainers to remove it. A pinner's unpin of a pin that waits on a request withdraws the request. An Admin's unpin of
  another person's pin removes only the pin, and the pinner is told in the console and in `podium-reporter`.
- **After.** An unpinned message gets a fresh retention period from the unpin. A pin whose conversation is removed is released:
  the memory stays, marked chat removed, and the pinner is told. A request that is rejected or goes out of date releases its pin, and
  the pinner is told.
- **The record.** Every change is in the memory log ([13.13](13-13-the-record.md)), with who and when and never the text.

## 13.2 Versions

Every change to `name`, `description`, `body`, `resources`, `tags` or `type` makes a new **version**: an id, the id of its parent
version, the author, the time (the server's clock, never a reporter's), the content, and a hash of the content. The author is
an agent, a person, or an approved request or review proposal ([13.6](13-06-the-reviewer.md)). A project memory's versions are made
only by maintainers, their permitted agents and approvals, and record who asked and who approved. An Admin who is not a maintainer
is never an author. A version has one parent, except the first, which has none, and a merge, which has two ([13.5](13-05-sync-with-local-memory-files.md)).
A person's local side of a conflict is stored as a version on a side branch, so that it has an id a mirror can name as its base.

A version also carries its **tags** and **references**. References are file paths, issue and pull request numbers and addresses
derived from the version's text when it is saved (its name, description, body and its resources' names, descriptions and content, not its type or tags); agents do not assert them. A reference is stored in one normal form (a path without a leading `./`, a line suffix or a doubled slash; an issue or pull request as its number; an address with its scheme and host in lower case, no fragment and no trailing slash), each once, at most 50 and none over 500 characters. An address of a GitHub issue or pull request also gives its number. Versions are the basis of sync, of history and of requests: a request
holds a proposed version and the version it was made from. The server keeps the current version, every version a mirror still
names as its base, every version of the last 30 days and the 20 most recent, up to a cap per memory, and may merge rapid saves by
one agent. It purges the rest with their text ([13.9](13-09-storage-limits-and-retention.md)).

## 13.2 States

- `active`: found by search and returned by `get`.
- `flagged`: a reviewer, a downvote with the reason `unsafe`, or a person's report marked it. It is still returned, with
  `flagged: true`. A project memory is hidden from search when 3 different people (an Admin setting) have
  flagged it, until a maintainer clears it, or its flagger takes theirs back (#1675). A flag on a personal memory is seen by its owner only. A flag keeps the reason it was made with (at most 500 characters, none when it was made with none; an `unsafe` vote's flag keeps the word `unsafe`), for the owner of a personal memory and the maintainers of a project memory to read, never a member, and the first reason of a person stands ([13.3](13-03-who-can-read-and-write.md), #1586).
- `trashed`: deleted by the owner or the owner's agent, a maintainer, an Admin, or an approved request or review change, and **kept for 30 days with its text so that the owner, or a maintainer for a project memory, can restore it**. A trashed memory is not
  searchable, is not returned by a tool, and counts as a delete for sync. The owner, or a maintainer for a project memory, sees it in
  **Recently deleted** and can restore it. An Admin who is not a maintainer cannot restore one. An agent that deletes with `podium_brain_delete` says
  why (#1697): one line of 1 to 300 characters with no secret, without which the delete is refused, and so does a maintainer's
  agent whose `remove` applies at once. An approved `remove` request keeps its sender's reason, when they gave one. It is kept with the trashed
  memory and shown beside it, and a restore clears it. A requester's reason is shown to members and maintainers only: no Admin view
  carries it, an Admin who is a member included (an Admin reads those words by opening the request, which tells its sender).
- `deleted`: after the 30 days, when a person is deleted (their personal and Global memories), or at once when an Admin purges an exposed secret, the content and
  every old version are purged and a **tombstone** stays: the id, the owner, the kind, the project, the time, who deleted it and
  the kind of reason (never free text, with one exception: the reason an Admin typed stays, #1584. An agent's, a review's and a
  requester's reason go with the text, #1697). It is kept for the tombstone retention ([13.9](13-09-storage-limits-and-retention.md)) so that a sync
  on another machine deletes its file. A tombstone has no text and cannot be restored. The person can make a new memory.
  Restoring a database to a point before a delete brings the memory back on the server, which is why every mirror then
  reconciles in full and asks the person ([13.5](13-05-sync-with-local-memory-files.md)).

Removing a memory from search, tags, edges and the index happens in the same step as the state change ([13.4](13-04-search-and-weight.md)).

## 13.2 Edges

An edge links two memories: `related` (either direction) or `supersedes` (the first replaces the second). On personal memories the owner and the owner's agents make
them, in the console, with `podium_brain_save` or from a `[[name]]` link in a synced file. On project memories only maintainers
make them, and anyone else submits a request. An edge changes a search result only when
both memories are readable by the reader and are of the same kind and project, so a personal memory can never mark a project one
`superseded` for anyone else. `get` returns the linked memories the reader may read and what superseded this one.

Edges and references are the graph of the first version. There is no traversal beyond one step.

## 13.2 Identity

Everything that names a person or an agent binds by id and never by name (DECISIONS 77).

- A person's memories are bound to `people.id`. When a person is deleted, their personal and Global memories are purged at once
  and leave tombstones. Project memories are unaffected: they have no owner.
- An agent is the id the server gave its session (`agent_ids`). A memory it wrote keeps that id in `written_by` after the
  session has ended.
- A reporter is the key the server already keeps, with its harness ([13.5](13-05-sync-with-local-memory-files.md)).

## Related

- [13.3 Who can read and write](13-03-who-can-read-and-write.md)
- [13.9 Storage, limits and retention](13-09-storage-limits-and-retention.md)

<!-- nav:start -->
---

Previous: [13.1 What the brain is](13-01-what-the-brain-is.md) · Up: [13. The brain](README.md) · Next: [13.3 Who can read and write](13-03-who-can-read-and-write.md)
<!-- nav:end -->
