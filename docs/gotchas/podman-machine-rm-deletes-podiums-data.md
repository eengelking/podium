---
title: "podman machine rm deletes Podium's data"
description: "On a Mac, Podium's volumes live in the Podman VM, so removing or resetting it deletes the data. Back up first."
group: "Project internals"
area: "Running the server"
date: "2026-12-15"
status: "open"
order: 65
---

# `podman machine rm` deletes Podium's data

**You see:** After `podman machine rm` (or `podman machine reset`, or a new Podman VM), `podiumctl start` starts an empty
Podium: no people, no conversations, no history. With a database `podiumctl` runs (`--db postgres` or `--db mariadb`), the
database is empty too.

**Why:** In container mode Podium keeps its data on named volumes: `podium-data` for the server, and `podium-postgres-data` or
`podium-mariadb-data` for a database `podiumctl` runs. On a Mac, Podman runs inside a VM and its volumes live on that VM's disk,
not in your home folder. Removing or resetting the VM deletes every volume in it. The TLS folder (`~/.podium/tls`) and the
database passwords (`~/.podium/db/`) are on your Mac and survive, but the data is gone.

**Do:** Take a backup before you remove or reset the Podman VM, and restore it afterwards:

1. `podiumctl stop`, then `podiumctl backup ~/podium-backup-<date>` ([Back up and restore](../user-guide/12-back-up-and-restore.md)).
2. Remove or reset the VM, then `podman machine init` and `podman machine start`.
3. `podiumctl start` (with the same `--db` as before), `podiumctl stop`, then `podiumctl restore ~/podium-backup-<date> --yes`
   and `podiumctl start`.

<!-- nav:start -->
---

Previous: [The reporter will not load from plugin/claudecode, or a change does not show](plugin-source-folder-cannot-be-loaded-on-its-own.md) · Up: [Gotchas](README.md) · Next: [A test session reports to my real Podium server](test-session-reports-to-the-real-server.md)
<!-- nav:end -->
