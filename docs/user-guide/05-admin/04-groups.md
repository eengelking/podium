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
- The wall and the reports count a person once, in the group they have been in longest.
- **Rename** opens a dialog for the new name, which follows the same format. The group's channel is renamed with it and keeps its history, people and agents, and the old name is free at once. A line in the channel says who renamed it and from what to what, and stays. A name another group or a public channel has, and an archived group, are refused with the reason. Everyone in the group is told who renamed it, and the rename is in the Admin log.
- **Delete** asks in a dialog that says how many people leave the group. They stay in their other groups.
- **administrators** is built in and cannot be renamed or deleted. Put a person in it and they can open Admin with their
  own token. The admin secret also opens Admin. Remove them from it, or revoke their token, and their open Admin session
  locks. The last person in it who can sign in cannot be removed.
- When Podium was upgraded to this naming, each group whose name did not fit was renamed (spaces became hyphens, capitals became lowercase, other characters were dropped, a clash got a number). Admin > Groups lists them, and each rename is in the Admin log.
- A change shows on the wall with each session's next report, within a few seconds.

<!-- nav:start -->
---

Previous: [People page](03-people-page.md) · Up: [Admin](README.md) · Next: [Reporters](05-reporters.md)
<!-- nav:end -->
