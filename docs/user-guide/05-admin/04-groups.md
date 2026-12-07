---
title: "Groups"
description: "Create groups for arranging the console and put people in them."
group: "Getting started"
order: 4
---

# Groups

Under **Create group**, make groups such as frontend or devops. A person can be in any number of groups.

- A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit, as a public channel's name does. A capital is made lowercase. A group and a public channel cannot have the same name, and `general` and `group` are reserved. The form shows this under the field and gives the reason when a name is refused.

- A group is a label for arranging the console (Group by Group, see [People](../04-reading-the-console/06-people.md)). Only administrators grants
  anything.
- The **People** button counts a group's people and opens the list of them, where you add and remove people. The
  [People page](03-people-page.md) does the same from the person's side. A heading sorts the table by name or by count.
- The wall lists a person under each of their groups. On the wall, the Spend page and the reports their spend is counted once, in the group they have been in longest.
- **Rename** opens a dialog for the new name, which follows the same format. The group's channel is renamed with it and keeps its history, people and agents, and the old name is free at once. A line in the channel says who renamed it and from what to what, and stays. A name another group or a public channel has, and an archived group, are refused with the reason. Everyone in the group is told who renamed it, and the rename is in the Admin log.
- **Delete** asks in a dialog that says how many people leave the group. They stay in their other groups. A group with a channel has the channel archived with it: it leaves Chat and every list, keeps its messages, and an Admin can unarchive it from **Archived channels** (below). A new group of the same name is a new group with an empty channel.
- **administrators** is built in and cannot be renamed or deleted. Put a person in it and they can open Admin with their
  own token. The admin secret also opens Admin. Remove them from it, or revoke their token, and their open Admin session
  locks. The last person in it who can sign in cannot be removed.
- When Podium was upgraded to this naming, each group whose name did not fit was renamed (spaces became hyphens, capitals became lowercase, other characters were dropped, a clash got a number). Admin > Groups lists them, and each rename is in the Admin log.
- A change shows on the wall with each session's next report, within a few seconds.

## Archived channels

**Admin > Archived channels**, under People and access next to Groups, lists the channels of deleted groups. Only a group that had two people or more has a channel, so a group deleted with fewer has nothing to list. A row has the name it was archived under (`<name>` and the time it was deleted), the group's own name, when and by whom it was archived, the people in it then (those whose token is not revoked) and how many messages it holds. The page never shows message text. Search by either name, sort from a heading, and page through the list.

- **Unarchive** asks first. The channel comes back to Chat under the group's own name, with its messages, its membership lines and the lines that say when it was archived and unarchived, and its people have access again. It is the same group and channel as before, with the same id.
- The unarchive is refused while another group or a public channel has the name. The dialog says so and nothing changes. Rename the other group in Admin > Groups, or the channel in Chat, and try again. Nothing is renamed for you.
- Every Admin and every person who is in the group when it is unarchived is told, in the lower-right notice in the console and in `podium-reporter` (never sent to the model). The Admin log records who unarchived which channel and when, never any text.
- Reading an unarchived channel works as it does for any group channel: a named Admin, after a warning, with its people told.
- Retention never removes an archived channel. After an unarchive its messages go only once they are older than the days kept and the channel has been unarchived for as long.

<!-- nav:start -->
---

Previous: [People page](03-people-page.md) · Up: [Admin](README.md) · Next: [Reporters](05-reporters.md)
<!-- nav:end -->
