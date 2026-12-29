---
title: "People page"
description: "Create a person, copy their token and rotate or revoke it."
group: "Getting started"
order: 3
---

# People page

Under **Create user**, type a name and choose Create user. **Groups (optional)** is a search field: pick any number
of groups, and they show as one row of chips, each with an X, with the rest behind **+N more**. Picking administrators
asks first.

- Podium shows the token once, above the page (it stays there when you switch pages). The token is for the person's
  console sign-in, and a reporter does not use it: **Copy token** copies the token alone. Copy it before you choose "I
  have saved it", because Podium keeps only a hash and cannot show the token again. No person is made for you, and the
  default Admin does not report, so this is where each person and their reporter config start (`podiumctl person add <name>` does the same from a shell). The same box also gives the person's reporter
  config, one file named `reporter-config-<name>-<epoch>.pem`: choose **Download reporter config**, save it in
  `~/.podium/` on the machine where Claude Code or OpenCode runs, and start a new session. A session that is already
  running does not pick it up, and podium-reporter needs Node.js on the machine's PATH. A person who uses more than one
  Podium server names each file with a context (`/podium context add`; see [REPORTER.md](../../REPORTER.md#contexts-more-than-one-podium-server)). Podium keeps only the
  certificate, so the file is shown once. A person has one live certificate: for several machines, copy the same file to each, and
  remember that **Reissue config** stops the earlier file on every machine. The steps for a person who still uses a token are in
  [Moving from a token to a certificate](../../SERVER.md#moving-from-a-token-to-a-certificate).
- The list has a **Reporter certificate** cell and a **Console token** cell, each with its own badge. Hover a badge (or
  tab to it) for the note: the certificate's date and what happens next, or the token's `pdm_` key id. "created" is
  under Last report. The certificate badge
  reads *valid*, *renewal due* (30 days or fewer left; the reporter renews it itself), *lapses soon* (10 days or fewer
  and not renewed, so reissue the config in time), *expired* (the reporter is refused and cannot renew: reissue the
  config), *revoked* or *none*.
- A heading sorts the whole list, not only the page you are on. Choose it again to turn the order around.
- The **Groups** button counts a person's groups and opens the list of them. Search above to add one, or choose
  **Remove**. Each change is saved as you make it and recorded in the Admin log. Adding to or removing from
  administrators asks first, and if you remove yourself Admin locks at once. The last person in administrators who can
  sign in cannot be removed. A revoked person's groups cannot be changed until they have a new token.
- The **Machines seen** button opens the machines that have reported with their reporter config and when each was last seen. Podium
  keeps up to 10, and drops one not seen for 30 days when the person next reports.
- Each row has one **Actions** menu, grouped Console token, Reporter certificate and Person. Arrow keys, Home and End
  move in it and Escape closes it; an action that does not apply is greyed out.
- **Rotate token** gives a person a new token and stops the old one, and shows it once. Their reporter keeps working. Rotate token, **Issue new token** and **Reissue config** each show you a credential you could sign in with, so each says so before you confirm it: the person and the maintainers of their projects are told that you replaced it and were shown it, and the first use of the new credential is marked on their My reporters page.
- **Revoke token** refuses their console sign-in from the next request, and their certificate too, so a
  person who is cut off cannot go on with the other credential. A revoked person's row offers **Issue new token**, which
  brings back the console sign-in only: their reporter stays refused until you choose **Reissue config**.
- **Revoke certificate** stops the reporter that uses the certificate and leaves the console sign-in; their token still works until it is revoked. **Revoke token** or **Revoke all** cuts the person off.
  **Reissue config** makes a new certificate and key, stops the old certificate, and shows the new file once. Each asks
  first, in a row under the person that says what will happen.
- **Download certificate** gives the public certificate and the CA, never a key, so it cannot replace the file.
- **Delete** removes a person, and a dialog asks first. Their reporter is refused at once, they leave their groups, and
  an Administrator's open Admin session locks. Their past sessions, spend and Admin log entries keep their name as text, and the
  name can be used again later. A person who takes the name is a new person ([DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md)): they own none of those sessions, spend
  or messages. To delete several people, tick their rows (the box in the header ticks the page), then
  choose **Delete N…** in the bar above the list. Ticks are for the page you are on. Podium refuses, and deletes no
  one, if the choice includes you or would leave administrators with no active member.
- The search finds a person by name, group or machine.
- A person in the administrators group has their name in orange.

A person signs in to the console with their name and token whenever authentication is on, with no optional feature needed, and that stays when
reporters move to a certificate: only `podium-reporter` loses the token (in 1.8).

A report is accepted only with the person's certificate (a token over plain HTTP is no longer accepted, since 1.8). The server decides who a report is
from by the certificate, so a name that is not the certificate's is refused. A person cannot see or rotate their own token. Only an Admin can, from this page.

<!-- nav:start -->
---

Previous: [Getting around](02-getting-around.md) · Up: [Admin](README.md) · Next: [Groups](04-groups.md)
<!-- nav:end -->
