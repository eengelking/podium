---
title: "Memory projects"
description: "See the projects Podium finds by repository name, give each one groups and maintainers, and add or move repository names."
group: "Getting started"
order: 15
---

# Memory projects

**Memory projects** is a page of the **Memories** group in the Admin menu, and [People's memories](#peoples-memories), [Memory record](#memory-record) and [Memory settings](#memory-settings) are the others. A project is what one or more people work on. Each
project has its own memories, and Podium finds a project by the name of its git repository. This page covers who is a member of a
project and who maintains it. How an Admin reads a memory, and how the person is told, is under [People's memories](#peoples-memories).

## How a session finds its project

Podium decides a session's project once, from the session's first report, and the session keeps it for its life, whatever folder it
moves to.

1. If the folder has an `origin` remote, the project is the one that has the repository's name. For `git@github.com:eengelking/podium.git`
   the name is `podium`, compared without regard to case. A fork has the same name, so it is the same project.
2. If the folder has no `origin`, the project is the one its person named for that folder in **My reporters**, under
   [Directories with no git remote](../04-reading-the-console/14-my-reporters.md#directories-with-no-git-remote).
3. If there is neither, the session has no project.

The first time a session reports a repository name no project has, Podium makes the project. A project you add or a name you add applies to
sessions that start after it. Sessions that already started keep what they found. A name is ASCII letters, digits, dots, underscores
and hyphens, up to 100. Two unrelated repositories with the same name are one project, because a name cannot tell them apart.

## The list

**Projects** lists each project with its repository names, its groups and maintainers, and how many memories it keeps and how many requests wait. Search matches a project's
name or any of its repository names, and the list sorts by name, groups, maintainers, memories or requests. Each row has **Manage**, and **Memories**, which opens the project's memories without going through its page. A row says **You are a member** when
you are one. A project with no group says **None, so no members**.

To add a project, type a name under **Add a project** (letters, digits and hyphens, up to 60) and press **Add project**. It is a project of that name and
finds sessions by it. A name that already belongs to a project is refused, and the message says which.

## One project

Open a project to see its sections. At the top, a row of counts shows the memories it keeps, the requests waiting, the flagged memories, the ones in Recently deleted, and its members.

- **Repository names.** The names that find this project. **Move…** sends a name to another project, picked by search, for a fork or a renamed
  repository you want to keep together. A name belongs to one project. A project keeps at least one name, so its last one cannot be removed or moved.
  Add another name first.
- **Assigned groups.** Everyone in an assigned group is a member, and a person is a member of every project assigned to any of their groups. A group you
  delete leaves every project it was assigned to.
- **Maintainers.** Appoint a maintainer from the members. An Administrator who is a member is always one and cannot be removed here. Someone who is no
  longer a member stops being a maintainer. A project can have none. A member can ask to maintain, and every Admin is told with a link to appoint;
  asking changes nobody's role. The project log lists the asks. What maintainers decide is in [Project memory requests](../04-reading-the-console/19-project-memory-requests.md).
- **Rename.** This changes only the name shown. Its repository names, groups and maintainers stay as they are. A member can rename a project from their own console too.
- **Delete project.** A project that holds memories cannot be deleted. Deleting one with none removes its names, group assignments and maintainers.

Every change here is in the [Admin log](13-admin-log.md). A group assigned or taken off and a maintainer appointed or ended are also kept with who made
the change, so the people it affects can be told.

A project's name and its counts are not private, so this page holds no memory and no person's content.

## Who is told when access changes

Every change to who can read a project is told, in the lower-right notice of the console and in the person's `podium-reporter` sessions (a line to the person, never sent to the model): a person put in or taken out of a group, or created in one, a group assigned to or taken off the project, a maintainer appointed or ended, and a person revoked, restored or deleted.

- The person whose access changed is told once, in their own words, and told when they keep access another way.
- The project's maintainers from before and after the change are told. A project with no maintainer tells its members and the other Admins.
- The Admin who made the change is not told. A notice has an X that hides it in that browser only, and there is no setting that turns these notices off.
- An Admin who is not a member of a project and reads its memory log, or the log of one of its memories, is recorded first and the maintainers are told while it is live (Critical) and after it (Info). An Admin who is a member reads as a maintainer: the Admin log records it and nobody is told.
- Deleting a group archives it. Its people stay in it and it gives them no access to its projects while it is archived, which is told to those projects' maintainers.

## People's memories

**People's memories** lists each person with counts of their memories and nothing else. It has one search, for a person, and no cost column.

An Admin never reads a person's memories in silence. **Read memories** first asks, naming who is told and what they will see in the console and in `podium-reporter`. **Cancel** reads nothing and records nothing. After you confirm, the read is recorded and the person is told at once, in the lower-right notice (Critical, with no X, while you read) and in each of their running sessions. A person with no running session is told from the record instead. The list sorts by a date or by state. It has no search, no filter and no edit, and an Admin never edits a memory. A red line shows while you read, with **Stop reading**, and the person is told again every 15 seconds while it is open. When it ends the person's notice becomes an Info notice they can close.

Opening one memory asks again. Its text and resources are drawn as Markdown, and a link to another memory shows that memory's name. A name of the same person or project is part of the read. When a link goes to another person's memory, or another project's, the question also names who else is told: that person, or that project's maintainers, are told you saw the name of one of their memories. You are asked even for your own project's memory when a link crosses like that. You can **delete** it with a reason, which moves it to Recently deleted, or **purge** it for an exposed secret with a reason, which removes every copy (rotate the secret too, because files already on a person's machine stay). Both are told to the people they belong to, naming you and the reason, as a Critical notice that stays until they close it. The reason is kept in the Admin log, the Memory record and the person's notice, and on the memory itself: its owner sees "Reason: ..." on Recently deleted and on the memory's page, a project's members see it too, and so do you. A purged memory's page shows the reason you typed. Restoring the memory clears it.

A project's memories and log are read from its page (**Open memories** and **Project log**). When you are a member, you read as a maintainer: no question, no notice, and a line in the Admin log. When you are not, you are asked first, and its maintainers are told (with none, its members and the other Admins). The list has a **Search** box: it finds a word in a memory's name, description or tags and ranks the best match first. The words you search for are shown to the maintainers (in the notice, and in the project's log) and kept in the Admin log for you, so the question before you read says so; no other Admin reads them. When you are a member, nobody is told, and the log keeps the words as it does for any maintainer. The same holds for a project's requests: an Admin who is not a member reads them after a confirmation and decides none, and opening one request in detail also tells its sender, in the console and in `podium-reporter`.

## Memory settings

**Memory settings** has the **Brain** switch, the same flag as Admin > Settings > Feature flags. Turning it on or off asks first ("Turn the brain on?" or "Turn the brain off?"), and **Cancel** changes nothing. The **weight amounts** save when you leave their box. The **limits** (the lengths, the counts, the trash days and the tombstone days, and **Flags that hide a project memory**, how many different people flag a project memory before it is hidden, 3 by default and 1 to 20) are number boxes that save when you leave them or press Enter. Each says its range, a whole number from 1 to its top. If the server refuses a number, its reason shows under the box and nothing is saved. A new limit applies to the next write: a memory already over a lowered limit is kept, and only a later change that stays over it is refused. Each change is a line in the Admin log.

## Memory record

**Memory record** is the page after People's memories. It lists every Admin read, delete and purge (who, whose, when, who was told and the reason, never any text) and the **join, read and leave** alerts of every project, newest first, a page at a time. **Show** picks all of them, the reads, the deletes and purges, or the join, read and leave alerts. An Admin who gains access to a project, reads it and gives the access up within 24 hours raises an alert. It is Critical, cannot be dismissed, and shows to the project's maintainers and the other Admins for 30 days, as a red line above the table. After that it is a quiet line with an X that hides it in that browser only, and its row in the table stays for good. The page holds names, counts and times, never the text of a memory.

<!-- nav:start -->
---

Previous: [About](14-about.md) · Up: [Admin](README.md)
<!-- nav:end -->
