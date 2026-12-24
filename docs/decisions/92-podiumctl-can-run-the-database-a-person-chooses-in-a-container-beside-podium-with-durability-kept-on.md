---
title: "92. podiumctl can run the database a person chooses, in a container beside Podium, with durability kept on (#1624)"
description: "podiumctl may run PostgreSQL 17 or MariaDB 11.4 in its own container, with a password file and durability on, at the cost of a second container to keep."
group: "Project internals"
number: 92
date: "2026-12-15"
status: "accepted"
order: 92
---

# 92. podiumctl can run the database a person chooses, in a container beside Podium, with durability kept on (#1624)

*Decided with the maintainer on 2026-12-15, from the design for #1624 (the board `mockup/podium-align-podiumctl.html`), with its 13 questions answered. What the build measured and proved is under [What was measured](#what-was-measured). It amends [DECISIONS 8](08-podman-one-image-one-volume.md), which says nothing runs beside the server, and keeps [DECISIONS 9](09-podiumctl-has-two-modes-and-no-dependencies.md) and [DECISIONS 10](10-the-token-is-generated-on-first-start-and-secrets.md).*

## Context

Podium has three databases behind one storage layer: SQLite, PostgreSQL 17 and MariaDB 11.x, tested on 11.4 ([DECISIONS 48](48-storage-sits-behind-async-interfaces-with-sqlite-as-the-only-adapter.md) and [53](53-postgresql-is-the-second-storage-adapter-on-the-pg-driver-with-one-process-per.md)). Until now `podiumctl` only ran the server. A person who wanted PostgreSQL or MariaDB ran and tuned that server themselves and gave its URL as `PODIUM_DB`. `podiumctl` passed the URL through, never connected to the database, and took a backup only from a dump the person made with the database's own tool, so it could not tell when or from what version the dump was taken (SPEC 13.9).

The maintainer's view in #1624: a person deploying Podium should be able to choose the database, and `podiumctl` should run it with settings that make the platform as fast as it can be. #1621 had just timed the test containers, and its one large gain, a data folder in memory, is not something a deployed database can use.

## Decision

`podiumctl` can run PostgreSQL or MariaDB for an install, in a container of its own beside the server, and keeps everything it does for SQLite and for a `PODIUM_DB` URL as it is. The maintainer's answers to the design's questions:

1. **The choice.** A saved setting, `PODIUMCTL_DB` (`sqlite`, `postgres` or `mariadb`), set by `start --db <kind>` or `config set`. It is refused together with a `PODIUM_DB` URL: a person either runs the database or lets `podiumctl` run it, never both.
2. **The database's own tools.** `podiumctl` may run the database's own tools inside the container it runs (`pg_dump`, `pg_restore`, `psql`, `mariadb-dump`, `mariadb`) for administration: making the role and the database, dumping, loading, dropping and recreating the database. It never runs a query on a Podium table, and it opens no connection of its own. This is administration, outside the storage-adapter rule, which is about how Podium reads and writes its data.
3. **The images.** PostgreSQL is `postgres:17.<patch>-alpine`, pinned to a patch release, the image family the e2e suite runs. MariaDB is `mariadb:11.4.<patch>`, pinned to the patch the e2e suite runs. A test holds `podiumctl`'s images to the tested versions.
4. **The server reads its database password from a file.** This is built in #1624, not left to a later issue. The URL the server gets holds no password, and the server reads it from a file it is pointed to. The admin secret is not part of this change.
5. **The tuned settings ship only where they measured a gain.** Durability stays on: `fsync`, `synchronous_commit`, `full_page_writes`, `innodb_flush_log_at_trx_commit=1` and the doublewrite buffer are never turned off. Each other setting ships only when its measured gain is outside the run-to-run spread, and #1624's Definition of Done is reworded to match. `max_connections` and the container's `--shm-size` may ship for memory and reliability, and say so.
6. **The measurement** runs on a database of the size a week of the large fleet reaches ([Performance](../PERFORMANCE.md): 50 sessions of 20 agents, at the default retention), as well as on an empty one.
7. **No converter between kinds.** `--new-database` starts an empty database of the new kind, and the old data is kept. A tool that moves data between kinds is #1635, planned for 1.11.
8. **The operator settings** are a section of [SERVER.md](../SERVER.md), under PostgreSQL and MariaDB, not a new page. A test holds them equal to the list in `podiumctl`.
9. **One pull request, no child issues.** The work is split into packages across subagents by the orchestrator, who sets their order.
10. **The standalone port.** In standalone mode the database container publishes its port on `127.0.0.1` only: the kind's usual port (5432 or 3306) when it is free at the first start, otherwise a free one. The port is saved and not chosen again.
11. **Hardening.** The database container drops every capability and adds back three (`DAC_OVERRIDE`, `SETUID`, `SETGID`), with `no-new-privileges`. The measurement work confirms the set on a real container of each kind.
    **Amended 2026-12-15:** the answer first added back five (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETUID`, `SETGID`). The measurement took each of the five away in turn, on a new named volume, for the first start and a restart, on both images, under rootless Podman: both images need only `DAC_OVERRIDE`, `SETUID` and `SETGID`, so the maintainer chose those three.
12. **Start order.** The database starts first. `podiumctl` enforces it, and under Podman the server container also names the database container as a requirement (`--requires`), the engine's equivalent of Compose's `depends_on`. Docker has none for a single container. Separately, the server checks that its database is reachable before it starts, for a database `podiumctl` runs and for one the person runs.
13. **The password files** are mode 0640, inside a folder of mode 0700. The maintainer first answered 0600 inside a 0700 folder, and changed it to 0640 later on 2026-12-15. The server's container runs as the user `node` with every capability dropped, so it may not be able to read a 0600 file the person owns. A file of mode 0640 can be read through its group, and the 0700 folder still keeps other people on the machine out. That works only if the container's user is in the file's group. The first work package proves, under rootless Podman and under Docker, how each reader gets read access: the database images' entrypoints, the server as `node`, and the user the backup client runs as under `exec` (through the file's group or `--group-add`, for example). If no way works, the work stops and the maintainer is asked. The mode is never loosened further, to 0644 or anything else, without the maintainer.
    **Proved 2026-12-15** under rootless Podman, with no change to the mode: the way each reader gets in is under [The password files](#the-password-files).

The rest of the design stands as approved: a network `podium-net` in container mode with no published database port, named volumes for the data (never a tmpfs), a non-superuser role `podium` that owns the database, a superuser password kept apart for administration, `podiumctl`'s own `backup` and `restore` for a managed database (a dump taken and loaded by `podiumctl`, the database's version recorded, a dump of the old data taken before a restore), and new names that share nothing with the live install or the test scripts.

## Why

- **A person gets a database that works without learning to run one.** The choice of database was already there; running, securing and backing it up was the person's job. `podiumctl` already does that job for the server.
- **The data is never put at risk for speed.** #1621 found no safe setting with a large gain, and a deployed database outlives every test. A setting that shows nothing in a measurement adds a line to keep and nothing else, so it does not ship.
- **A backup `podiumctl` takes itself can be checked.** With a managed database, `podiumctl` knows when the dump was taken, from which database and which version, and it can keep the old data before a restore, as it does for SQLite.
- **The password stays off every command line, out of every log and out of the server's environment.** DECISIONS 10 accepted that `podman inspect podium` shows the admin secret. A database password read from a file is not in the container's environment at all, so the cost DECISIONS 10 records does not grow.
- **A server that waits for its database starts in the right order on every engine.** Docker has no `depends_on` for a single container, and after a reboot the engine may start the server before the database is ready. A server that checks its database first starts cleanly, for a managed database and for one the person runs.
- **The tools inside the container keep `podiumctl` free of dependencies** (DECISIONS 9). It carries no database driver; the database image brings the tools that match its own version.

## Alternatives

- **A Podman pod.** It would share one network namespace and start the containers together. Docker has no pods, and `podiumctl` runs the same arguments under both engines (DECISIONS 8), so it is a network.
- **A host package** (Homebrew, apt or dnf) in standalone mode. It needs root or a package manager, differs on every system and would leave a database running that `podiumctl` cannot remove cleanly. A managed database needs Podman or Docker in both modes; without one, the person runs the database and sets `PODIUM_DB`.
- **A bind-mounted folder in `~/.podium` for the data.** The images run as their own user, and a host folder then needs its ownership fixed by hand under rootless Podman and under Docker. A named volume is owned correctly by the engine.
- **Letting the image's superuser be Podium's user.** The PostgreSQL image makes `POSTGRES_USER` a superuser, and a superuser can run programs inside the container (`COPY ... TO PROGRAM`). Podium's role is an ordinary one that owns its database, and the superuser is reached only on the container's own socket.
- **A converter between kinds in this issue.** It would copy every table through the storage layer and needs its own contract and tests. It is #1635, planned for 1.11.
- **Keeping the password in the server's environment** with a follow-up issue for a file, as the draft proposed. The maintainer chose the file now.
- **A child issue for each part.** One PR with work packages keeps the design, the spec and the code in one review.

## Cost

- **A second container to keep**, with its own image to pin and update in each release cycle's dependency update, and a network in container mode.
- **On a Mac under Podman the volume lives in the Podman VM**, so `podman machine rm` deletes the database with it, as it already deletes `podium-data`. The user guide and a gotcha say so.
- **`podiumctl` runs administration statements and dump tools**, which it never did before. SPEC 13.9's "never connects" becomes "opens no connection of its own".
- **A server change in this issue**: the password file and the check at start, in the storage layer, on both PostgreSQL and MariaDB.
- **Moving between kinds still loses the data** until #1635. People and their certificates must be made again and every reporter config reissued, although the CA stays.
- **The tuned settings may turn out to be few or none.** #1624's Done line then says the database was measured against defaults, with the numbers, and not that it is faster.
- **Left out on purpose:** rotating the database password (until a later issue wants it, a person backs up, runs `rm --purge`, starts again and restores), a memory limit on the database's container (none, as the server has none), and reading the admin secret from a file (item 4 covers the database password only).

## What was measured

The build measured the settings and proved the capabilities and the password files on 2026-12-15, on a Mac in rootless Podman 6.1 (a libkrun VM of 6 CPUs and 16 GiB), with `postgres:17.12-alpine` and `mariadb:11.4.13` on named volumes. Two facts of the code limit what any setting can do. Each report waits for one log flush, which no safe setting removes. And both adapters run their transactions one at a time through a gate per pool (#1007), so no more than two commits are ever in flight, and a group-commit setting such as `commit_delay` cannot pay.

### The settings

- **Method.** `scripts/podium-perf-storage.mjs --reports 600 --serial 200 --states 20 --runs 3` against two containers of the same image, one with the image's defaults and one with the candidates, run A, B, A, B, A, B, so each side has 9 runs. It timed report p50, p95 and p99 one at a time and eight at a time, the snapshot p50, and the start-up time: from the server's start until the database had no active statement for 3 s, because on a grown database every report waits behind the retention run that starts with the server. The load average was 4 to 9, as the machine was in use.
- **The spread rule.** A setting is kept when its median lies outside the other side's whole range (the lowest to the highest of its 9 runs). `max_connections` and PostgreSQL's `--shm-size` are kept for memory and reliability, not speed (item 5).
- **The grown database.** An 8-minute soak of the simulator's large fleet (`scripts/podium-sim.ts`, 50 sessions of 20 agents) gave each table's growth rate. The tables were then filled by copying its rows with new ids, to a week at the default retention: 162,669 sessions, 4.1 M agents, about 9 M events and 3.65 M samples, 11 GB on PostgreSQL and about 15.6 GB on MariaDB. Each copy carries the soak's opening burst of 50 new sessions, so sessions, agents and agent texts are about 1.6 times what a steady week holds, and a real week is nearer 6 GB on PostgreSQL. The perf script used it through `--database <url>`, which never drops the database.
- **The result.** Each setting tried, its default, the value tried and its numbers are in [SERVER.md](../SERVER.md#using-postgresql), under "Recommended settings" for PostgreSQL and for MariaDB, and are not repeated here. On the empty database neither bundle moved a figure outside the spread (PostgreSQL report p99 28.6 and 28.0 ms and snapshot p50 13.1 and 14.5 ms, defaults first). On the grown PostgreSQL database only `random_page_cost=1.1` made a difference, and it made the start-up run slower. On the grown MariaDB database report latency could not be timed: the start-up retention run was still going after 849 s with the defaults and 837 s with the bundle (one run a side), and the first report gave up after 5 minutes. That run, and a snapshot p50 of 221 to 416 ms on the grown PostgreSQL database, above the 250 ms yardstick of [Performance](../PERFORMANCE.md), are #1640.

### The capabilities

Each of the five capabilities of the first answer to item 11 was taken away in turn, on a new named volume, for a first start and then a restart, on both images. `CHOWN` and `FOWNER` are not used on a volume the engine owns. Without `SETUID` or `SETGID` the entrypoint cannot switch to `postgres` or `mysql` ("failed switching ... operation not permitted"). Without `DAC_OVERRIDE` PostgreSQL's first start fails (`find: /var/lib/postgresql/data: Permission denied`), and MariaDB's first start works but its restart does not, because the entrypoint's root steps cannot read `/var/lib/mysql/mysql`. With no capability at all neither image starts.

### The password files

Proved with the files 0640 in a 0700 folder on the Podman VM's own disk, with SELinux enforcing. The person's uid and group are `root` and group 0 inside every container.

- **Each file is mounted on its own**, read-only and relabelled: `-v <folder>/<file>:/run/secrets/<file>:ro,z`. Mounting the 0700 folder instead shuts out every user but `root`, and without `:z` SELinux refuses every reader.
- **The database images** read `POSTGRES_PASSWORD_FILE`, `MARIADB_ROOT_PASSWORD_FILE` and `MARIADB_PASSWORD_FILE` as `root` before they drop to their own user, so they need nothing more. A login from another container on the network worked with the right password and failed with a wrong one, and `podman inspect` showed no password in either container's environment.
- **The server** runs as `node` (uid 1000) with every capability dropped, and reads its file through the group with `--group-add 0`. Without it the server stops at start with `PODIUM_DB_PASSWORD_FILE: the file /run/secrets/... cannot be read (EACCES)`. With a wrong password in the file it stops in under 2 s. Group 0 inside the container is the person's own group outside it, so this gives `node` nothing the person had not already given.
- **MariaDB's backup client** under `podman exec` reads its 0640 option file (`--defaults-extra-file=/run/secrets/<file>.cnf`) as exec's default user, `root`. `podman exec --user mysql` cannot read it, so `backup` keeps the default user.
- **A folder shared from the Mac** (under `$HOME`) shows every file as owned by whoever reads it, so every reader can read it whatever the mode, and the same mounts work there.

### What was not tested

- **Docker**, which was not installed on the machine. Under rootful Docker a file keeps the person's own uid and group, so `podiumctl` adds that group with `--group-add` in place of 0 (`managedServerArgs` in `bin/podiumctl`). That, the capabilities and the settings are untested under Docker.
- **Rootless Podman on a Linux host** outside a VM, expected to map users the same way.
- **The self-hosted Linux runner**, whose slow disk (about 5.5 ms per synced write, #1621) is where a flush costs most.
- **The WAL's size** with `max_wal_size` and `wal_compression`, and the query plan that `random_page_cost` changes.

<!-- nav:start -->
---

Previous: [91. Chat pins are kept from retention, and Chat search is a second in-process index, searched one audience at a time](91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md) · Up: [Decisions](README.md) · Next: [93. The whole e2e suite runs on SQLite for each PR and on every database in the nightly and on a PR into main](93-the-whole-e2e-suite-runs-on-sqlite-for-each-pr-and-on-every-database-in-the-nightly-and-for-a-pr-into-main.md)
<!-- nav:end -->
