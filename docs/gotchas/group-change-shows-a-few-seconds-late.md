---
title: "A group change shows a few seconds late"
description: "Fixed: a group change now sends every open console a fresh snapshot at once."
group: "Project internals"
area: "Running the server"
date: "2026-10-12"
status: "fixed"
fixed_in: "#1491"
order: 23
---

# A group change shows a few seconds late

**You see:** You moved someone to another group in Admin, and the wall has not changed yet.

**Why:** Before #1491, Admin's groups were read only when a session's view was built, so the change showed with each
session's next report. Since #1491 a group change sends every open console a fresh snapshot at once. The Spend page in Admin
updates on the next tick.

**Do:** Upgrade the server if you still see this.

<!-- nav:start -->
---

Previous: [A name sent to a server with no sign-in shows no person](name-without-a-person-token-shows-no-person.md) · Up: [Gotchas](README.md) · Next: [systemctl --user start podium.service does nothing after podiumctl stop (container mode)](systemctl-start-does-nothing-after-podiumctl-stop.md)
<!-- nav:end -->
