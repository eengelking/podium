---
title: "13.13 The record of who looked"
description: "The memory log, stored queries, the notices for reads and access changes, and the notice when a credential is replaced."
group: "Reference"
section: "13.13"
order: 13
---

# 13.13 The record of who looked

## 13.13 The memory log

Every touch of a memory writes one entry: create, change, request, approval, rejection, link, vote, flag, flag cleared (`unflag`, #1675, with the reason it was cleared, [DECISIONS 95](../../decisions/95-the-reason-a-flag-was-cleared-with-is-kept-in-the-memory-log-and-shown-in-my-log-and-a-memorys-log.md)), delete, purge, a Chat
pin (`pin`), its unpin (`unpin`), its release when the chat goes (`pin-release`) and an Admin's assignment of it (`pin-assign`, #1515), and full
open, an offer to one member and its withdrawal (`offer`, `offer-withdraw`, in the sender's log) and its acceptance, decline, expiry and block (`offer-accept`, `offer-decline`, `offer-expire`, `offer-block`, in the recipient's log only, so nothing in the sender's log says how an offer ended, #1405), **one entry per memory search**, and **one entry per session for what was loaded at its start**. An entry has the person, the
agent, the time, the memory and the act, **never the text**. A search is one entry whatever it returned: it names no memory, lists the ids
it returned and never the query or a filter, and is written for a search that found nothing too. The one exception is an Admin's search of a project's memories (#1587): its entry has no person who owns it, so no person's own log shows it, and it holds the words searched for (at most 100 characters, checked for a secret first), which only the project's maintainers and an Admin who is a member of the project read in the project's log. The ids are shown in the log of the
person who searched, who may read every one of them. A project's log shows how many a search returned and not
which, as it does for a session's load. A session load and a search name no one memory, so they last as long as a tombstone is kept.

- **An entry keeps the memory's name as it was at the touch** (#1680), so a memory that was deleted or renamed since is still named; a request to add has the name it proposed. An entry never holds a memory's text, description or tags. The reason a flag was cleared with is on its `unflag` entry, and is shown in the person's own log and in the memory's log, never in a project's log or record, to an Admin who is not a member or in Admin > Memories. A purge for an exposed secret, and the purge of a person's own memories with the person, take the name, the request details and a clearing's reason from every entry of that memory, because every copy goes. A memory removed when its trash window ends keeps its name. An entry that names no memory loses its name and details once it is as old as a tombstone is kept. Entries written before 1.8 took their memory's name at the upgrade, where it still had one.
- **A request's entries** hold its kind, who sent it, the version it was made from, how it stands (sent, approved, rejected, out of date, withdrawn), the version the memory became or had, and a rejection's reason (the maintainer's words). Never the proposed text or the sender's own reason. An approved request to add shows in the new memory's log. A change that made a new version holds its number.
- **A request noticed out of date is on record:** the first time a maintainer opens an open request whose memory has moved, one `out-of-date` entry says who noticed it. The request stays open, to be rejected.
- An Admin who is not a member gets no names, version numbers or request details from any log.
- A project's log also lists its ask history (who asked to maintain it, when and how each ask ended: appointed, another person appointed or withdrawn) and, for its maintainers only, who flagged a memory and when. Names and times, never a reason (the reason is kept with the flag, [13.3](13-03-who-can-read-and-write.md), and is in no log); a member sees a count of what is held.
- Maintainers read a project's log. A person reads the log of their own memories.
- No console action removes an entry. Entries last as long as the memory and its tombstone.
- Writes are batched so that a session start does not hold the database queue.
- An Admin who is not a member reading a project's log, or the log of one of its memories, is a told read: it is recorded first, and the maintainers are told, in the console (Critical while it is live, Info after, which they may close) and in `podium-reporter`; with no maintainer, the members and the other Admins are. An Admin who is a member is a maintainer: the read is logged in the Admin log and tells no one.

The weight history of [13.4](13-04-search-and-weight.md) still holds no person. The memory log does.

## 13.13 Queries

The text of each memory search is stored with its time, session, project and the ids returned, **for the person who made it**.

- It is stored for each search an agent makes through the brain's search, and for each prompt's search in `memory` mode ([13.12](13-12-memory-mode.md)) (not for a later page of the same search, the console's own search in My memories, or the check for a look-alike that a save makes) (#1428). The time, session, project, returned ids and the time it took are stored with the text.
- It is read in the **Memory** tab ([13.8](13-08-the-console.md)). An Admin is refused: the route is `owner-only`.
- It is kept 30 days, whatever the Activity history policy, and deleted with the person.
- No server log holds the text. Logs hold who, session, project, time, returned ids and duration.
- Brain tool inputs and results, and loaded or attached summaries, are left out of the Activity feed, stored activity and recordings.

A prompt is still a prompt: where an Admin can read a person's prompts today, they still can, and the person is told each time.

## 13.13 An Admin's reads, deletes and purges of memories

Built in #1403. An Admin's read of a person's own memories is recorded before it is answered, on the person's `pmr:` thread, and the person is told in the console (Critical while it is live, Info after, which they may close) and in each live reporter session, or from the record when none is live. An Admin's delete or purge of a memory is kept with its words on the `mact:` thread of each person told, and is Critical until that person closes it. A project's memories read by an Admin who is not a member tell the maintainers the same way. So does an Admin's search of them (#1587), and there the notice, the Admin log line of the Admin who searched, and the project's log hold the words searched for: the notice reads "Dana (an Admin, not a member) is searching shop’s memories for “deploy”". The Memory record and the Admin log as another Admin reads it say that a search was made and by whom, and not for what. The Admin log and **Memory record** list each one with who, whose, when and the reason, and never any text.

## 13.13 Access changes

**Every change that gives or takes access to a project is logged and told to its maintainers and to the person whose access
changed:** a person added to or removed from a group, a project assigned to or removed from a group, and a maintainer appointed
or removed, whoever makes it. With no maintainer the members and the other Admins are told in the maintainers' place. A person
who is also a maintainer is told once. A change that alters who the maintainers are is told to those from before it and those
from after it. A person who loses one way into a project and keeps another is told that they left it and still have access
([DECISIONS 83](../../decisions/83-the-brains-console-as-settled-with-the-mockups.md)).

**An Admin who gains access, reads and gives it up within 24 hours raises a second alert,** shown to the maintainers and the other
Admins, which that Admin cannot dismiss:

> Dana (an Admin) added themselves to the platform group, read 4 memories in podium, and left 11 minutes later. This sequence
> avoids the normal read notice.

Nobody dismisses it. It shows for 30 days and then leaves the page, and its permanent record line stays. Neither the 24 hours
nor the 30 days is a setting. Every way in is covered, a newly created person included. A change made outside the 24 hours still raises its own notice.

## 13.13 Sessions shown project memory

The server records which project memories a session was shown, by load, search or open. When an Admin who is not a member reads
that session's conversation, recording or answers, the project's maintainers are told, once for each project the session was shown memories of, with how many (a person's own memory is not counted). The notice says the Admin is "not a member", names the session and its owner, and never holds a memory's text.

## 13.13 Replaced credentials

Rotate token, Issue new token and Reissue config show the new credential to the Admin. Each is **told to the person and to the
maintainers of their projects**. The first console sign-in and the first reporter connection with the new credential are marked.
A refused old certificate says it was replaced, when and by whom. A session holding the new credential cannot clear the person's
record, which stays in their history.

## 13.13 What this does not cover

Someone with access to the database or the server's files can read and remove any of this. The user guide says so.

## Related

- [13.3 Who can read and write](13-03-who-can-read-and-write.md)
- [DECISIONS 82](../../decisions/82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)

<!-- nav:start -->
---

Previous: [13.12 The brain as the harness's memory](13-12-memory-mode.md) · Up: [13. The brain](README.md)
<!-- nav:end -->
