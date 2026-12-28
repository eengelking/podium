---
title: "88. An Admin group has a private channel, and an Admin reads it only by name and with every member told (#1391)"
description: "Each Admin group of two or more gets a members-only channel. An Admin reads it only as a named Admin, after a warning, with its current members told."
group: "Project internals"
number: 88
date: "2026-12-04"
status: "accepted"
order: 88
---

# 88. An Admin group has a private channel, and an Admin reads it only by name and with every member told (#1391)

*Since built: rule 14, the lower-right notice, in #1506.*

*Decided with the maintainer on 2026-12-03 and checked by two second-opinion agents, and written down in #1484 before any code. Amends 61 (what an Admin may do to a group, and the audiences), 74 (an Admin may read a conversation of people alone in one case) and 7.7 of the spec (a membership change no longer tells nobody). Builds on 69 (the call-in and one-hour rule), 77 (binding by id) and 82 (a read is told and logged). Relies on #1434, which closes "an Admin rotates a person's token and reads as them". Two points that were open are settled below, and the two departures from PROJECT.md are approved for now.*

## Context

#1391 first asked for "a My group chat for each group a person is in". That could not be built. My group belongs to one person (`group_messages` is keyed by `people.id`), so no history belongs to an Admin group, and the word "group" already meant two things. The maintainer decided on something else: a private channel for each Admin group, created automatically and kept in step with the group's membership. This entry is the rule every child of #1391 cites.

The new kind of channel meets three rules the code and spec already hold. 61 says each audience has its own table and a missed filter must not send one audience's text to another. 74 says an Admin cannot read a conversation of people alone, because there is nothing for an Admin to stop. PROJECT.md says an Admin never reads a person's content in silence.

## Decision

The fourteen rules, as decided.

1. **A person appears in the console under each group they are in.**
2. **A group's name follows the channel naming format.** Lowercase letters, digits and hyphens, 1 to 40 characters, starting with a letter or digit, folded to lowercase. `general` and `group` are reserved. Groups and public channels share one list of names. At upgrade, existing groups are converted (lowercase, spaces to hyphens, other characters dropped, cut to 40, a numeric suffix on a clash), every Admin is told which were renamed, and each rename is logged. The built-in group becomes `administrators`.
3. **Each Admin group with two or more members gets a group channel.** It is created automatically, named after the group, private and locked. Its members are the people in the group and any agents their owners join. **My group** (one person and all their agents) is unchanged. The glossary defines both terms, and the new tables do not use the `group_*` prefix.
4. **Membership follows the group.** Adding a person to the group adds them to the channel, and removing them removes them. A person who leaves loses all access, and their past messages stay. A person added back sees everything. A revoked person is not a current member: never shown, no access, not counted as told, messages kept. Revoking and restoring a person each write a membership line.
5. **A channel is kept once it exists,** even down to one member or none. It follows the Admin's chat retention. An archived channel is never removed by retention. After an unarchive, retention starts fresh: a message is removed only when it is older than `retainDays` and the channel has been unarchived for at least `retainDays` (or was never archived), so an unarchived channel is never swept at once.
6. **Renaming a group renames its channel.** The old name is released at once, and a rename to a taken name is refused. The built-in Administrators group cannot be renamed, and nothing can be renamed to its name. A group that is archived cannot be renamed: its name is `<name>-<archiveEpoch>` until it is unarchived.
7. **Deleting a group archives its channel,** renaming it `<name>-<archiveEpoch>` (milliseconds), which frees the name. An Admin can unarchive it in Admin > Archived channels (amended 2026-12-04, below), and nothing else restores it. A new group of the same name gets a new, empty channel. An archived channel can be deleted permanently, but only when every Admin approves (amended 2026-12-07, #1496, below).
8. **An Admin may read a group channel only as a named Admin,** and only after a warning that offers a way to cancel. The admin secret may not, for any group channel. Every current member is told in the console and in `podium-reporter` (never the model), and the read is logged with who, whose and when, never the text. If the channel has no members, the other Admins are told too. If there are no other Admins, the log records it and the reading Admin sees a banner saying so, on any read, whether or not the channel has members (2026-12-06). An Admin who is not a member may also search group channels to find what a person or agent did; the search carries the same warning and notice (2026-12-04). An archived channel cannot be read until it is unarchived.
9. **Every membership change is a permanent line in the channel,** shown from `group_changes` (written in the same transaction, never swept). The archive and the unarchive of a channel are permanent lines of the same kind. Members are told by a lower-right notice that stays until dismissed, and by a callout in `podium-reporter` when an Admin made the change. Acknowledgements are stored. The change is also logged outside the chat.
10. **Agents.** A member may `@` their own agents. To `@` another member's agent, its owner must have allowed it; otherwise the message is held and the owner told. An agent joins only when its own person adds it, reads only under the call-in and one-hour rule of 69, and loses access at once when its owner leaves. It regains access automatically when its owner is added back, unless the owner had removed it on purpose while still a member. Access is checked again at delivery.
11. **What an Admin does to a channel with agents in it, and the Administrators channel.** Admins may pause or disconnect a channel that has agents in it, and never clear it. The Administrators group has a channel that always exists and cannot be archived or renamed; its members are the people in the Administrators group (named persons), and they read it without a warning. The admin secret, and any setup Admin with no person, has no read of it: it is for initial setup only, which is rule 8 for this channel too.
12. **Chat retention defaults to 90 days on every server,** including upgraded ones that never set it (a changelog fragment says so), and Chat shows what it is set to.
13. **Data binds to ids, never names** (77). Spend reports gain a group id, so a rename or a reused name never moves history.
14. **One notice in the lower-right corner, with severity colors,** replaces the other notice places. It is its own issue and a standards change that needs the maintainer's approval.

### Its own kind, its own tables

A group channel is not a public channel (the code treats every channel but `group` as public) and not a row in the conversation tables of 74 (they merge with Direct Messages, delete a conversation with no person left, and cap members at 50). It has its own tables, routes and thread key, and is addressed by its own id, linked to the group, with access worked out from current membership each time it is read. Its link to the group is set to null when the group is deleted and never cascades (amended 2026-12-04, below: it shares the group's id and has no link). It is a fifth audience, kept apart from the other four as 61 requires.

### Why an Admin may read it, although 74 says an Admin may not read people alone

74 left an Admin no read of a conversation of people because a conversation of two people cannot run away, so there is nothing for an Admin to stop. A group channel differs in three ways.

- **Admins own the groups.** The channel exists because an Admin made a group and put people in it. It is the group's channel, as a project memory is the project's (82), and not a conversation two people started with each other.
- **The channel outlives its members.** It is kept down to one member or none (rule 5), and it can hold agents. A channel with no one left to read it, or with an agent in it that a person added and forgot, is one only an Admin can look at to stop a failure or answer a request for access.
- **The read is never quiet.** Every current member is told, in the console and in the reporter, before and while the Admin reads, so the read keeps the guardrail PROJECT.md requires. An Admin who is a member of the group reads it as a member and needs no warning.

### Why only a named Admin

A read of a person's content must trace to a person. The admin secret is a credential and not a person, so a read with it names nobody the members could be told about, and the Admin log could record no one. #1434 closes the other way around it: an Admin who rotated a person's token or replaced a reporter certificate could read as that person, and now the person and their maintainers are told when that happens. With both in place, there is no way to read a group channel that does not name an Admin to the people in it.

### Amendments

- **61.** An Admin may clear My group but never a group channel (rule 11). An Admin may read, pause, disconnect and remove all the messages of a person's My group as 61 says, and may only read, pause and disconnect a group channel. The audiences of 61 and 69 gain a fifth.
- **74.** A conversation of people has no Admin read (unchanged). A group channel is not one, and rule 8 is the only Admin read of a conversation of people. It does not give an Admin a read of a Direct Message.
- **Spec 7.7** said a group's name, a membership and a machine's name tell nobody. A membership no longer does: a member is told of every change (rule 9). A group's name and a machine's name still tell nobody, except that a rename is a line in the channel (rule 6).

### Rule 7 amended: an Admin can unarchive (2026-12-04, decided with the maintainer)

This amends the earlier wording of rule 7, "with no way to restore it".

- An archived group channel leaves Chat and every list, for members and Admins alike. An Admin finds it in Admin > Archived channels, a searchable, paged list that shows names, dates and counts and never a message.
- An Admin can unarchive it there, after a confirmation. It keeps its messages and its membership lines, and retention never removes it while it is archived.
- Unarchive is refused while the channel's original name is used by another group or channel. The Admin renames the other one first and tries again. Nothing is renamed for them.
- All Admins and all the people who were in the channel when it was archived are told, in the console with a lower-right notice and in `podium-reporter` (never the model). Those people get access again. The Admin log records the unarchive with who, which channel and when, never any text.
- Reading it afterwards follows rule 8 again: a named Admin, after a warning, with its members told.
- A permanent delete that every Admin approves is described below (amended 2026-12-07).

### Rule 7 amended: a permanent delete, with every Admin's approval (2026-12-07, #1496, decided with the maintainer)

This settles the "permanent delete" that rule 7 and the unarchive amendment left to #1496. It adds to them and changes nothing else.

- **What it acts on.** Only an ARCHIVED group, with or without a channel. It removes the name's association with the group for good. The id stays as a unique entity, so spend history stays under it.
- **What is removed.** The channel's messages, its membership lines, their acknowledgements, the group's memberships, its project assignments and the original name, from everywhere except the Admin-only notices and the Admin log. **What stays.** The group's row, as `(deleted group <id>)`, in no list, and it cannot be unarchived. The Admin log and the Admin notices keep the name they were written with.
- **Who asks.** Any named Admin (a person in Administrators), never the admin secret, because every approval is a person's own. Asking counts as the asker's approval.
- **Who approves.** Every named Admin at the time of the request must approve. One refusal ends the request. With one named Admin their own approval is enough and the delete is at once, and the Admin log notes that no other Admin existed. If every Admin who had not approved drops out (revoked or deleted), nothing completes the delete and the request lapses, which fails safe.
- **Cancel and lapse.** The asker may cancel: the request is cleared, nobody is told, and it is logged. A request lapses after 7 days with nothing deleted, and can be asked again. An ended request (refused or expired) stays on the row until another replaces it. A pending request blocks an unarchive.
- **Asking first.** Only the approval that completes the set asks the Admin to confirm. A refusal acts at once.
- **Who is told.** Every other Admin, in the console and in `podium-reporter` (never the model). A delete is a Critical notice, a request and a refusal Warning, an approval and an expiry Info. The Admin who acts is not told of their own act. The people who were in the channel are NOT told: it is an Admin's act on an archived group, and they have no access to it. The Admin log records the request, each answer, the cancel, the expiry and the delete, with who and when, never any text.
- **Why.** Unarchive covers a delete by mistake, and nothing else removed a group's history. A delete that cannot be undone needs every Admin, so no one Admin can remove what the others may need, and one refusal is enough to stop it. Keeping the id keeps spend reports whole (rule 13).

### A group and its channel share one id, and deleting a group archives both (2026-12-04, #1486)

This amends "addressed by its own id, linked to the group" and "set to null when the group is deleted" in "Its own kind, its own tables", and rule 7.

- A channel has the id of its group, so there is no link to set to null. `gchannels.id` is `groups.id` and has no foreign key. The channel is made when its group reaches two members and is kept at one or none.
- Deleting a group archives the group and its channel together in one transaction, under the one id. The group is renamed `<name>-<archiveEpoch>` and so is out of every list and every reader's reach, and its memberships stay. The channel keeps the original name for an unarchive. A membership that changes while the group is archived writes no line, notice or acknowledgement.
- The archive and unarchive are permanent lines in the channel, read from `group_changes` with the membership lines.
- A group of fewer than two members has no channel and is archived all the same, with nothing to unarchive. Only current members count toward the two: a person whose token is revoked does not. The channel is made when a second current member joins, or when a revoked person is restored (a new token or a reissued certificate) and the group then has two, with the time of that change.
- Deleting a group keeps its project assignments, by id. While it is archived its people do not reach its projects, and unarchiving brings them back. The Admin delete no longer takes the group off its projects, and no removal is recorded for them.

### The Administrators channel

A group of fewer than two members has no channel (rule 3). The exception is Administrators: its channel always exists, even when the group holds one person, and cannot be archived or renamed (rule 11). The admin secret opens Admin without being a member, so the group may hold no people (7.7) and the channel may have none. Its members are the people in the Administrators group, who are told of their own membership and read it as members, with no warning, because there is no one else to tell. The admin secret and a setup Admin with no person are not members and have no read right on it. A member there may read and post, pause and disconnect agents in it, and may not clear it, as in every group channel. The other Admins are told when an Admin is added or removed, as for any group (rule 9).

## Departures from PROJECT.md, approved by the maintainer for now

PROJECT.md says "Whenever an Admin sees a person's non-public content, that person is told." Two readings of it are narrowed here, and the maintainer decided on both on 2026-12-03. A review read PROJECT.md the other way on the first; the maintainer decided against that review.

1. **Only current members are told of an Admin's read.** A person who has left the group is not told of an Admin's read, although their messages are in the channel and shown. A person removed from a group is told of the removal itself, in the lower-right notice and in `podium-reporter` (decided 2026-12-04). The reason: they have no access, no console place to show a notice and no reporter session to call out in, and telling them would give them a standing view of what the group does. PROJECT.md reads as "that person", and a person who left wrote some of that content, so the maintainer approved this for now and may revisit it.
2. **A member's own add is the notice for an Admin who adds themselves.** An Admin who joins a group, reads and leaves is told to the members by the membership lines and notices of rule 9, which name the Admin. There is no second, separate alert, as there is in 82 for a project's memories, because a membership line in a channel the members read is already the notice and no read of anything goes unannounced.

The rest of the rule is kept: a console notice and a reporter callout, never sent to the model, a log line with who, whose and when and never the text, and no setting that turns it off.

## The two points settled with the maintainer

Both were left open while #1484 was worked, and the maintainer has since decided them.

**1. An agent returns with its owner.** An agent that lost access because its owner left regains it automatically when the owner is added back. Its access was removed only because its owner was removed, so the owner regaining access restores it. It still reads only under the call-in and one-hour rule of 69, and an agent its owner removed on purpose while still a member does not come back. The alternative, that the owner joins the agent again, was rejected: it would make a restored membership need a second step for something the owner had already chosen.

**2. An Admin read is refused while orchestrator messaging is off (#1458).** Every Chat route answers `403` while the Admin's flag is off (7.1), and a group channel read follows it. The refusal is written to the Admin log with who, whose and when, and never the text, so an attempt is on record, and no member is told because nothing was read. The answer follows #1458: when people's chat stops depending on the switch, the read has the same rule as the rest of the channel. Allowing the read with the notices, or only when an agent is in the channel, was rejected for now, so that the one switch means what it says.

## Why

- Unarchive is allowed because deleting a group by mistake should not lose its history for good. Refusing a taken name, and telling every Admin and every person in the channel, keeps it from being a quiet way back in.

- A group channel gives the people of a group one private place whose history belongs to the group, which My group never could.
- Its own tables and thread key keep 61's rule that a missed filter cannot show one audience's text to another, and, because a deleted group is archived and never removed (the shared id, amended 2026-12-04), its history is not deleted with it.
- Telling only current members is the notice that can be delivered. A person who has left has no place to be told.
- Naming the Admin, with a warning that can be cancelled, makes a read something an Admin chooses and everyone sees.
- Binding to ids (77) means a rename, or a name given again, never moves history.

## Alternatives

- **A My group chat for each group (the first #1391).** It cannot be built: My group belongs to one person.
- **A public channel for each group.** Rejected: the content would be readable by everyone signed in.
- **A conversation of people for each group (74).** Rejected: its tables cap members at 50, delete a conversation that has no person left, and merge with Direct Messages.
- **No Admin read of a group channel.** Rejected for a channel with no members or an agent that has run away; the Admins own the group and have no other way to look.
- **An Admin read with the admin secret.** Rejected: it names no one to tell.
- **Tell people who left the group too.** Rejected: see the first departure.
- **A second alert when an Admin adds themselves, reads and leaves (82).** Rejected: the membership line already says it.

## Cost

- A fifth audience: its own tables, routes and read path in every adapter, with a contract case, and a test that keeps it apart from the others.
- A person who leaves a group still has messages in a channel they can no longer read, and cannot take them back.
- An Admin who adds themselves is seen by the members, and that is the point, but it is also the one way an Admin reads a group channel with no warning: as a member. The membership line and notice are what the members get.
- A channel with no member is kept and read by no one, until an Admin reads it or retention removes its messages.
- Reading a group channel depends on orchestrator messaging being on, until #1458 changes that.

<!-- nav:start -->
---

Previous: [87. TLS is always on, with no way to turn it off, and the server does not start without it (#683)](87-tls-is-always-on-with-no-way-to-turn-it-off-and-the-server-does-not-start-without-it.md) · Up: [Decisions](README.md) · Next: [89. A person's spend is counted once, in the group they have been in longest (#1518)](89-a-persons-spend-is-counted-once-in-the-group-they-have-been-in-longest.md)
<!-- nav:end -->
