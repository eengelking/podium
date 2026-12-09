---
title: "Memory projects"
description: "See the projects Podium finds by repository name, give each one groups and maintainers, and add or move repository names."
group: "Getting started"
order: 15
---

# Memory projects

**Memory projects** is a page of the **Memories** group in the Admin menu, and [Memory record](#memory-record) is the other. A project is what one or more people work on. Each
project will have its own memories, and Podium finds a project by the name of its git repository. This page covers who is a member of a
project and who maintains it. The memories themselves come in a later release.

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

**Projects** lists each project with its repository names, and how many groups, members, maintainers and memories it has. Search matches a project's
name or any of its repository names, and the list sorts by name, groups, members, maintainers or memories. A row says **You are a member** when
you are one. A project with no group says **None, so no members**.

To add a project, type a name under **Add a project** (letters, digits and hyphens, up to 60) and press **Add project**. It is a project of that name and
finds sessions by it. A name that already belongs to a project is refused, and the message says which.

## One project

Open a project to see its sections.

- **Repository names.** The names that find this project. **Move…** sends a name to another project, picked by search, for a fork or a renamed
  repository you want to keep together. A name belongs to one project. A project keeps at least one name, so its last one cannot be removed or moved.
  Add another name first.
- **Assigned groups.** Everyone in an assigned group is a member, and a person is a member of every project assigned to any of their groups. A group you
  delete leaves every project it was assigned to.
- **Maintainers.** Appoint a maintainer from the members. An Administrator who is a member is always one and cannot be removed here. Someone who is no
  longer a member stops being a maintainer. A project can have none.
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

## Memory record

**Memory record** is the page under Memory projects. It lists the **join, read and leave** alerts of every project, newest first, a page at a time. An Admin who gains access to a project, reads it and gives the access up within 24 hours raises an alert. It is Critical, cannot be dismissed, and shows to the project's maintainers and the other Admins for 30 days, as a red line above the table. After that it is a quiet line with an X that hides it in that browser only, and its row in the table stays for good. The page holds names, counts and times, never the text of a memory.

<!-- nav:start -->
---

Previous: [About](14-about.md) · Up: [Admin](README.md)
<!-- nav:end -->
