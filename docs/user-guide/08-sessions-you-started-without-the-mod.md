---
title: "Sessions you started without the mod"
description: "See sessions that started before the mod was installed, using Claude Code's settings hooks."
group: "Getting started"
order: 8
---

# Sessions you started without the mod

You do not have to restart them to see them. Claude Code's settings hooks can report a reduced view: the session, its
directory and model, and its agents, marked "settings hooks". See
[Sessions without the mod](../REPORTER.md#sessions-without-the-mod) in REPORTER.md for the hook command to save and the
snippet to add to `~/.claude/settings.json`.

The hooks use your reporter config file, the one an Admin gives you, so you need it in `~/.podium/` first (see
[Over TLS](../REPORTER.md#over-tls)). They send as you, over the same secure connection the mod uses, and they renew
your certificate before it runs out. If a hook cannot send, it says why on stderr and Claude Code carries on.

<!-- nav:start -->
---

Previous: [Logs](07-logs.md) · Up: [User guide](README.md) · Next: [Updating the mod](09-updating-the-mod.md)
<!-- nav:end -->
