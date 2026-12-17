---
title: "A test session reports to my real Podium server"
description: "With no config named, a reporter takes the newest file in ~/.podium; name the test server's config or set PODIUM_REPORTER_CONFIG=none."
group: "Project internals"
area: "Connecting the mod"
date: "2026-12-17"
status: "open"
order: 66
---

# A test session reports to my real Podium server

**You see:** You started a session against a throwaway server (a `serverUrl` of `http://127.0.0.1:<port>`), and your real server's reporters list shows it, or the throwaway server shows nothing.

**Why:** The reporter connects to the address inside its reporter config file, and `serverUrl` is not used to connect (#683). With no `PODIUM_REPORTER_CONFIG` and no `PODIUM_REPORTER_CONTEXT`, it takes the current context in `~/.podium/contexts.json`, or else the newest `reporter-config-*.pem` there, so a session that runs with your real home folder reports as you to your real server.

**Do:**

1. Name the throwaway server's own config: `PODIUM_REPORTER_CONFIG=/path/to/its/reporter-config.pem`. A named file is the only one considered, and a missing or unusable one sends nothing; it never falls through to `~/.podium`.
2. Or use no config at all: `PODIUM_REPORTER_CONFIG=none`. The session sends nothing, and the status line says `reporter config off`.
3. A scratch `HOME` also works, as `scripts/podium-peers-e2e.sh` does. `scripts/podium-live-recording.sh` names its config.

<!-- nav:start -->
---

Previous: [podman machine rm deletes Podium's data](podman-machine-rm-deletes-podiums-data.md) · Up: [Gotchas](README.md)
<!-- nav:end -->
