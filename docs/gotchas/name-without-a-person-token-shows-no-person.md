---
title: "A name set with the shared secret, or with no token, shows no person"
description: "The people view follows the certificate, not the name; give each person a reporter config file in Admin and put it in ~/.podium/ on their machine."
group: "Project internals"
area: "Running the server"
date: "2026-10-12"
status: "open"
order: 22
---

# A name set with the shared secret, or with no token, shows no person

**You see:** A reporter sends `userName`, and the people view stays off or the session shows under **Admin** or
**Unassigned**.

**Why:** The people view groups sessions by who the server decided sent them, and on a server with sign-in that comes from the
certificate in the reporter's config file, never from a name the reporter sends. A reporter cannot report with a token or the
admin secret any more. A reporter that sends `userName` to a server with no `PODIUM_TOKEN` has no person to be: its sessions
show under Unassigned and the people view stays off. The name and machine still travel in those reports and are stored, so
they are not private either.

**Do:** Turn on sign-in (`PODIUM_TOKEN`), give each person a reporter config file in Admin, and save it in `~/.podium/` on their machine.

<!-- nav:start -->
---

Previous: [Anyone on localhost can read the console](anyone-on-localhost-can-read-the-console.md) · Up: [Gotchas](README.md) · Next: [A group change shows a few seconds late](group-change-shows-a-few-seconds-late.md)
<!-- nav:end -->
