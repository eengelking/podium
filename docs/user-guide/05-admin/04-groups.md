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
- **Delete** asks in a dialog that says deleting archives the group. Its people stay in it, and while it is archived it gives them no access to its projects (the dialog says how many of them are then in no group). The archive is one entry in the Admin log. A group with a channel has the channel archived with it: it leaves Chat and every list, keeps its messages, and an Admin can unarchive it from **Archived channels** (below). A group with fewer than two people has no channel and is archived and unarchived the same way. A new group of the same name is a new group with an empty channel.
- **administrators** is built in and cannot be renamed or deleted. Put a person in it and they can open Admin with their
  own token. The admin secret also opens Admin. Remove them from it, or revoke their token, and their open Admin session
  locks. The last person in it who can sign in cannot be removed.
- When Podium was upgraded to this naming, each group whose name did not fit was renamed (spaces became hyphens, capitals became lowercase, other characters were dropped, a clash got a number). Admin > Groups lists them, and each rename is in the Admin log.
- A change shows on the wall with each session's next report, within a few seconds.

## Archived channels

**Admin > Archived channels**, under People and access next to Groups, lists the deleted groups and their channels. A group that had fewer than two people had no channel, and is listed too: its Archived cell says "a group with no channel" and its Messages is 0. A row has the name it was archived under (`<name>` and the time it was deleted), the group's own name, when and by whom it was archived, the people in it then (those whose token is not revoked) and how many messages it holds. The page never shows message text. Search by either name, sort from a heading, and page through the list.

- **Unarchive** asks first. The channel comes back to Chat under the group's own name, with its messages, its membership lines and the lines that say when it was archived and unarchived, and its people have access again. It is the same group and channel as before, with the same id.
- The unarchive is refused while another group or a public channel has the name. The dialog says so and nothing changes. Rename the other group in Admin > Groups, or the channel in Chat, and try again. Nothing is renamed for you.
- Every Admin and every person who is in the group when it is unarchived is told, in the lower-right notice in the console and in `podium-reporter` (never sent to the model). The Admin log records who unarchived which channel and when, never any text.
- Reading an unarchived channel works as it does for any group channel: a named Admin, after a warning, with its people told.
- Retention never removes an archived channel. After an unarchive its messages go only once they are older than the days kept and the channel has been unarchived for as long.

### Delete an archived channel permanently

Unarchive is for a delete by mistake. When a group and its channel are really finished with, an Admin can delete them for good, and every Admin has to agree. It works only on an archived group, with or without a channel, and it cannot be undone.

- **What is removed.** The channel's messages, its membership lines and their acknowledgements, the group's memberships and project assignments, and the group's original name, from everywhere except the Admin-only notices and the Admin log. **What stays.** The group's id, with its spend history under it, shown as `(deleted group <id>)`. It is in no list and cannot be unarchived.
- **Ask.** Open the row's **Actions** menu and choose **Request permanent delete**. Your request counts as your approval. Only a named Admin can ask or answer, a person in the Administrators group. The admin secret cannot, and the menu says so.
- **Approve or refuse.** Every Admin who was named when the request was made must approve, from the same menu. **Refuse** ends the request at once and nothing is deleted. The approval that completes the set asks you to confirm first, and then the channel is deleted. A refusal needs no confirmation.
- **Only one Admin.** The menu says **Delete permanently**, your own approval is enough and the delete happens when you confirm. The Admin log notes that no other Admin existed.
- **Cancel.** The Admin who asked can choose **Cancel request**. It clears the request, tells nobody and is logged.
- **Seven days.** A request that is not fully approved within 7 days lapses and deletes nothing. It can be asked again. If every Admin who had not yet approved is revoked or deleted, nothing can finish it and it lapses the same way.
- **On the row.** A request shows as a badge: **Pending**, **Refused** or **Expired**, with who asked, who has approved and who has not, and when it lapses. A refused or expired request stays on the row until a new one replaces it. While one is pending, **Unarchive** is off. A menu item that does not apply is greyed out and its tooltip says why.
- **Who is told.** Every Admin except the one who acted, in the lower-right notice in the console and in `podium-reporter` (never sent to the model). A delete is a red Critical notice, a request or a refusal a Warning, and an approval or a lapse is Info. The people who were in the channel are not told. The Admin log records the request, each answer, a cancel, a lapse and the delete, with who and when, never any text.

<!-- nav:start -->
---

Previous: [People page](03-people-page.md) · Up: [Admin](README.md) · Next: [Reporters](05-reporters.md)
<!-- nav:end -->
