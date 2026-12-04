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

*Decided with the maintainer on 2026-12-03 and checked by two second-opinion agents, and written down in #1484 before any code. Amends 61 (what an Admin may do to a group, and the audiences), 74 (an Admin may read a conversation of people alone in one case) and 7.7 of the spec (a membership change no longer tells nobody). Builds on 69 (the call-in and one-hour rule), 77 (binding by id) and 82 (a read is told and logged). Relies on #1434, which closes "an Admin rotates a person's token and reads as them". Two points are open, below.*

## Context

#1391 first asked for "a My group chat for each group a person is in". That could not be built. My group belongs to one person (`group_messages` is keyed by `people.id`), so no history belongs to an Admin group, and the word "group" already meant two things. The maintainer decided on something else: a private channel for each Admin group, created automatically and kept in step with the group's membership. This entry is the rule every child of #1391 cites.

The new kind of channel meets three rules the code and spec already hold. 61 says each audience has its own table and a missed filter must not send one audience's text to another. 74 says an Admin cannot read a conversation of people alone, because there is nothing for an Admin to stop. PROJECT.md says an Admin never reads a person's content in silence.

## Decision

The fourteen rules, as decided.

1. **A person appears in the console under each group they are in.**
2. **A group's name follows the channel naming format.** Lowercase letters, digits and hyphens, 1 to 40 characters, starting with a letter or digit, folded to lowercase. `general` and `group` are reserved. Groups and public channels share one list of names. At upgrade, existing groups are converted (lowercase, spaces to hyphens, other characters dropped, cut to 40, a numeric suffix on a clash), every Admin is told which were renamed, and each rename is logged. The built-in group becomes `administrators`.
3. **Each Admin group with two or more members gets a group channel.** It is created automatically, named after the group, private and locked. Its members are the people in the group and any agents their owners join. **My group** (one person and all their agents) is unchanged. The glossary defines both terms, and the new tables do not use the `group_*` prefix.
4. **Membership follows the group.** Adding a person to the group adds them to the channel, and removing them removes them. A person who leaves loses all access, and their past messages stay. A person added back sees everything. A revoked person is not a current member: never shown, no access, not counted as told, messages kept. Revoking and restoring a person each write a membership line.
5. **A channel is kept once it exists,** even down to one member or none. It follows the Admin's chat retention. An archived channel is never removed by retention.
6. **Renaming a group renames its channel.** The old name is released at once, and a rename to a taken name is refused. The built-in Administrators group cannot be renamed, and nothing can be renamed to its name.
7. **Deleting a group archives its channel,** renaming it `<name>-<archiveEpoch>` (milliseconds), which frees the name, with no way to restore it. A new group of the same name gets a new, empty channel. A permanent delete that every Admin approves is #1496, in v1.10.
8. **An Admin may read a group channel only as a named Admin,** and only after a warning that offers a way to cancel. The admin secret may not, for any group channel. Every current member is told in the console and in `podium-reporter` (never the model), and the read is logged with who, whose and when, never the text. If the channel has no members, the other Admins are told too. If there are no other Admins, the log records it and the reading Admin sees a banner saying so.
9. **Every membership change is a permanent line in the channel,** shown from `group_changes` (written in the same transaction, never swept). Members are told by a lower-right notice that stays until dismissed, and by a callout in `podium-reporter` when an Admin made the change. Acknowledgements are stored. The change is also logged outside the chat.
10. **Agents.** A member may `@` their own agents. To `@` another member's agent, its owner must have allowed it; otherwise the message is held and the owner told. An agent joins only when its own person adds it, reads only under the call-in and one-hour rule of 69, and loses access at once when its owner leaves. Access is checked again at delivery.
11. **What an Admin does to a channel with agents in it, and the Administrators channel.** Admins may pause or disconnect a channel that has agents in it, and never clear it. The Administrators group has a channel that always exists and cannot be archived or renamed; its members are the Admins and they read it without a warning.
12. **Chat retention defaults to 90 days on every server,** including upgraded ones that never set it (a changelog fragment says so), and Chat shows what it is set to.
13. **Data binds to ids, never names** (77). Spend reports gain a group id, so a rename or a reused name never moves history.
14. **One notice in the lower-right corner, with severity colors,** replaces the other notice places. It is its own issue and a standards change that needs the maintainer's approval.

### Its own kind, its own tables

A group channel is not a public channel (the code treats every channel but `group` as public) and not a row in the conversation tables of 74 (they merge with Direct Messages, delete a conversation with no person left, and cap members at 50). It has its own tables, routes and thread key, and is addressed by its own id, linked to the group, with access worked out from current membership each time it is read. Its link to the group is set to null when the group is deleted and never cascades. It is a fifth audience, kept apart from the other four as 61 requires.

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

### The Administrators channel

A group of fewer than two members has no channel (rule 3). The exception is Administrators: its channel always exists, even when the group holds one person, and cannot be archived or renamed (rule 11). The admin secret opens Admin without being a member, so the group may hold no people (7.7) and the channel may have none. Its members are the Admins, who are told of their own membership and read it as members, with no warning, because there is no one else to tell. An Admin there may read and post, pause and disconnect agents in it, and may not clear it, as in every group channel. The other Admins are told when an Admin is added or removed, as for any group (rule 9).

## Departures from PROJECT.md, for the maintainer to approve

PROJECT.md says "Whenever an Admin sees a person's non-public content, that person is told." Two readings of it are narrowed here, and the maintainer decided on both on 2026-12-03. A review read PROJECT.md the other way on the first; the maintainer decided against that review.

1. **Only current members are told of an Admin's read.** A person who has left the group is not told, although their messages are in the channel and shown. The reason: they have no access, no console place to show a notice and no reporter session to call out in, and telling them would give them a standing view of what the group does. This stays the maintainer's to confirm, because PROJECT.md reads as "that person", and a person who left wrote some of that content.
2. **A member's own add is the notice for an Admin who adds themselves.** An Admin who joins a group, reads and leaves is told to the members by the membership lines and notices of rule 9, which name the Admin. There is no second, separate alert, as there is in 82 for a project's memories, because a membership line in a channel the members read is already the notice and no read of anything goes unannounced.

The rest of the rule is kept: a console notice and a reporter callout, never sent to the model, a log line with who, whose and when and never the text, and no setting that turns it off.

## Open points, awaiting the maintainer

The maintainer was asked to settle two points while #1484 was worked. They are not decided here, and no code or spec states an answer until they are.

**1. Does an agent regain access when its owner is added back?** Rule 10 says an agent loses access at once when its owner leaves, and joins only when its own person adds it. What happens when the owner comes back is open.

- *A: it does not.* The owner adds the agent again. Consent is ended by leaving, a session that joined earlier may be gone or be a different one, and a person coming back may not want an agent reading the history again.
- *B: it does.* A member added back sees everything (rule 4), and the agent was joined by the owner before.
- **Recommendation: A.** It follows rule 10's "only when its own person adds it", and the call-in and one-hour rule of 69 means an agent has no standing read anyway. B would turn a restored membership into an agent's read nobody asked for.

**2. What does an Admin read of a group channel do while orchestrator messaging is off (#1458)?** Every Chat route answers `403` while the Admin's flag is off (7.1), and 74 lists that tie as a cost to remove.

- *A: the read is refused with the rest of Chat,* and its warning, notices and log line never happen.
- *B: the read is allowed,* with every notice and the log, because a channel of people needs no orchestrator to work and the Admin's reason to read may be an agent that already runs.
- *C: the read is allowed only when an agent is in the channel.*
- **Recommendation: A for now,** so the one switch means what it says today, and the answer follows #1458 when people's chat stops depending on the switch. At that point the read has the same rule as the rest of the channel, with every notice sent. B would make the first Admin read of a person's content that does not go through the switch that guards Chat.

## Why

- A group channel gives the people of a group one private place whose history belongs to the group, which My group never could.
- Its own tables and thread key keep 61's rule that a missed filter cannot show one audience's text to another, and its null link keeps a deleted group's history from being deleted with it.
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
- Reading a group channel depends on orchestrator messaging being on, until #1458 and open point 2 are settled.

<!-- nav:start -->
---

Previous: [87. TLS is always on, with no way to turn it off, and the server does not start without it (#683)](87-tls-is-always-on-with-no-way-to-turn-it-off-and-the-server-does-not-start-without-it.md) · Up: [Decisions](README.md)
<!-- nav:end -->
