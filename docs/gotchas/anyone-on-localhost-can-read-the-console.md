---
title: "Anyone on localhost can read the console"
description: "Reads are open on localhost by design; keep the default bind unless you want others to see the console."
group: "Project internals"
area: "Running the server"
date: "2026-10-25"
status: "open"
order: 21
---

# Anyone on localhost can read the console

**You see:** The console opens with no sign-in.

**Why:** A reporter needs its client certificate, removing a session over the API needs a token or the admin secret, and
Admin has its own lock. The wall's reads are open on localhost by design (SPEC 7.7); a person's own content, such as an
agent's prompt, answer and live activity, needs a sign-in. With `--bind` or `HOST` set to anything but `127.0.0.1`, other machines can read it
too.

**Do:** Keep the default bind unless you want others to see the console. For several people on one server, see
[SERVER.md](../SERVER.md).

<!-- nav:start -->
---

Previous: [podman inspect podium shows the token](podman-inspect-shows-the-token.md) · Up: [Gotchas](README.md) · Next: [A name sent to a server with no sign-in shows no person](name-without-a-person-token-shows-no-person.md)
<!-- nav:end -->
