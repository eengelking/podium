---
title: "I changed my reporter settings and a running session did not change who it reports as"
description: "A session takes its reporter config once, when it starts; quit Claude Code and start a new session, or set PODIUM_REPORTER_CONFIG."
group: "Project internals"
area: "Reporters and machines"
date: "2026-10-15"
status: "open"
order: 12
---

# I changed my reporter settings and a running session did not change who it reports as

**You see:** You saved a new name or a new reporter config file, and a session that was already running still reports as the old person.

**Why:** A running Claude Code session cannot be handed to another Podium user. A session takes the person its reporter config
file names once, when it starts, and keeps it. Saving new values in `/plugin configure`, `/reload-plugins` and `/clear` do not
change it (#226), and a name that is not the file's is refused. A session that started with no reporter config has nothing held
yet, so adding one later does apply.

The settings hold one login for each Claude config directory, so two logins on one machine need the environment
variable below (#230, blocked on what Claude Code offers a mod).

**Do:** Quit Claude Code and start a new session. Or start the terminal with `PODIUM_REPORTER_CONFIG` naming the other person's file:

```sh
PODIUM_REPORTER_CONFIG=~/.podium/reporter-config-Ed-1700000000.pem claude
```

The server log shows no refusal for a person whose reporter simply sent nothing, so from the server's side that person
looks as if they do not exist. If a reporter shows as signed in on the person's side and nothing appears in Podium,
restart Claude Code first.

<!-- nav:start -->
---

Previous: [Rows that read "Not since restart" and never go away](not-since-restart-rows-never-go-away.md) · Up: [Gotchas](README.md) · Next: [The status line says "refused: session belongs to someone else"](refused-session-belongs-to-someone-else.md)
<!-- nav:end -->
