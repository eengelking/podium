---
title: "A reporter with no name has a row of its own, and another once it has one"
description: "A reporter without a name is keyed by address, so naming it adds a second row; give each reporter the person's config, then remove the old row."
group: "Project internals"
area: "Reporters and machines"
date: "2026-10-15"
status: "open"
order: 10
---

# A reporter with no name has a row of its own, and another once it has one

**You see:** The same machine appears as an `addr:...` row, and again as a named row after you set a name.

**Why:** The reporter sends a machine id only when it has a name: the one in its reporter config file, or the
`userName` option. Since #683 a reporter sends nothing without a config file, which always has a name, so a nameless row
today comes from an older reporter or a hand-made client. A reporter without a name is keyed by
its source address (`addr:...`). When the same machine later reports with a name, it becomes a second row.

**Do:**

1. Update the reporter and give it the person's reporter config. See
   [A name sent to a server with no sign-in shows no person](name-without-a-person-token-shows-no-person.md).
2. Remove the old `addr:` row from Admin when you no longer need it.

<!-- nav:start -->
---

Previous: [One machine shows an extra row ending in # and a name](extra-machine-row-ending-in-hash-and-name.md) · Up: [Gotchas](README.md) · Next: [Rows that read "Not since restart" and never go away](not-since-restart-rows-never-go-away.md)
<!-- nav:end -->
