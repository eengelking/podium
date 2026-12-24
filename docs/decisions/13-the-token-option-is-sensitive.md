---
title: "13. The token option is sensitive"
description: "The mod's token option is marked sensitive so Claude Code hides it, at the cost of no row in the /config menu."
group: "Project internals"
number: 13
date: "2026-10-11"
status: "superseded"
superseded_by: 87
order: 13
---

# 13. The `token` option is sensitive

*Superseded by [87](87-tls-is-always-on-with-no-way-to-turn-it-off-and-the-server-does-not-start-without-it.md) (#683): a reporter signs in with its certificate, and the mod has no `token` option. The text below records what was true then.*

**Decision.** The mod's `token` option is marked `sensitive`.

**Why.** It is a credential, so Claude Code keeps it out of the plain settings display.

**Cost.** A sensitive option has no row in the `/config` menu. Set it with
`/plugin configure podium-reporter@eengelking-marketplace`. (Found when testing, 2026-10-11.)

<!-- nav:start -->
---

Previous: [12. The mod stays in this repo and is listed from the skills marketplace](12-the-mod-stays-in-this-repo-and-is-listed.md) · Up: [Decisions](README.md) · Next: [14. The project is named Podium, in one repo](14-the-project-is-named-podium-in-one-repo.md)
<!-- nav:end -->
