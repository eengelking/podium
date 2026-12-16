---
title: "Design: podiumctl deploys the chosen database (#1624)"
description: "The approved design for how podiumctl runs PostgreSQL 17 or MariaDB 11.4 beside Podium, keeps it, backs it up and tunes it."
group: "Project internals"
---

# Design: podiumctl deploys the chosen database (#1624)

**Status: approved by the maintainer on 2026-12-15, with the answers in
[Questions and the maintainer's answers](#questions-and-the-maintainers-answers).** The decision is
[DECISIONS 92](decisions/92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md),
and the behavior is in the spec: [A database podiumctl runs](spec/04-architecture.md#a-database-podiumctl-runs) in 4.4, the
server's password file and its check at start in [7.2](spec/07-server/07-02-database.md#reaching-the-database-at-start-1624),
and the backup rule in SPEC 13.9. Where this page and those disagree, DECISIONS 92 and the spec win. It was built in the PR for
#1624, and the page now says what the code does where the build settled a detail the draft left open.

This page is for the maintainer, and for whoever implements #1624. It covers how a person chooses a database, what
`podiumctl` then starts and how, which settings it applies and why, how every command treats the database, how a person moves
between databases, and the names of the new objects. It ends with the questions the maintainer answered.

Contents:

- [What stays as it is](#what-stays-as-it-is)
- [Choosing the database](#choosing-the-database)
- [What podiumctl starts](#what-podiumctl-starts)
- [The password](#the-password)
- [The settings it applies](#the-settings-it-applies)
- [The commands](#the-commands)
- [Backup and restore](#backup-and-restore)
- [Upgrades](#upgrades)
- [Moving between databases](#moving-between-databases)
- [Names](#names)
- [Testing it without touching the live install](#testing-it-without-touching-the-live-install)
- [Where the text goes](#where-the-text-goes)
- [Work packages](#work-packages)
- [Not in this design](#not-in-this-design)
- [Questions and the maintainer's answers](#questions-and-the-maintainers-answers)

## What stays as it is

Two installs see no change at all, in either mode:

- **SQLite**, the default. No new setting is read, no network or second container is made, and the `run` arguments are the ones
  `podiumctl` passes today. A test holds the container's `run` arguments and the standalone server's environment for a SQLite
  install equal to what they are now.
- **A `PODIUM_DB` URL that names a server the person runs** (`postgres://...`, `mariadb://...`). `podiumctl` passes it
  through as it does now, never starts a database for it, and backup still takes a `--dump` file. The same test covers it.

`podiumctl` keeps its two rules from [DECISIONS 9](decisions/09-podiumctl-has-two-modes-and-no-dependencies.md) and
[DECISIONS 10](decisions/10-the-token-is-generated-on-first-start-and-secrets.md): no dependencies, and no secret on a command
line. It still never opens a database connection of its own. Everything it does to a database it runs, it does with that
database's own tools inside the database's container (`pg_dump`, `pg_restore`, `psql`, `mariadb-dump`, `mariadb`), through
`podman exec` or `docker exec`.

## Choosing the database

One new saved setting, `PODIUMCTL_DB`, with the values `sqlite`, `postgres` and `mariadb`. A person sets it with a flag on
the first start, or with `config set`:

```sh
podiumctl start --db postgres
podiumctl config set PODIUMCTL_DB=mariadb   # then podiumctl restart
```

`--db` is saved like `--mode` and `--port`. With no `PODIUMCTL_DB`, an install is SQLite, as now.

| `PODIUMCTL_DB` | `PODIUM_DB` | What `podiumctl` does |
|---|---|---|
| not set, or `sqlite` | not set, or a SQLite path | What it does today |
| not set | a `postgres://` or `mariadb://` URL | What it does today: passes the URL through and starts no database |
| `postgres` or `mariadb` | not set | Runs that database in a container of its own and builds the URL the server gets ("a managed database" below) |
| `postgres` or `mariadb` | anything | Refuses to start, and says to unset one of the two. A person either runs the database or lets `podiumctl` run it, never both (question 1 names the URL; a SQLite path is refused the same way) |

A managed database needs Podman or Docker, in both modes. In standalone mode with no engine installed, `start --db postgres`
refuses and says to install one, or to run the database yourself and set `PODIUM_DB`. `podiumctl` does not install PostgreSQL
or MariaDB on the host through a package manager.

## What podiumctl starts

### The container

One container per install, running the database the person chose, beside the Podium server.

| | PostgreSQL | MariaDB |
|---|---|---|
| Image | `docker.io/library/postgres:17.<patch>-alpine`, pinned to a patch release | `docker.io/library/mariadb:11.4.13`, pinned, the image the e2e suite runs |
| Container | `podium-postgres` | `podium-mariadb` |
| Data | the named volume `podium-postgres-data` at `/var/lib/postgresql/data` | the named volume `podium-mariadb-data` at `/var/lib/mysql` |
| Database and user | database `podium`, owned by the role `podium`, which is not a superuser | database `podium` in `utf8mb4`, user `podium` with every privilege on that database only |
| Ready when | `pg_isready -h 127.0.0.1 -U postgres` answers (as `postgres`, which always exists; `podium` does not until `podiumctl` makes it) | `healthcheck.sh --connect --innodb_initialized` passes |

The readiness commands are the ones `scripts/db-adapters.mjs` already uses. The data is always on a named volume, never a
tmpfs: the tmpfs from #1621 is for test containers only, and the registry's comment says so.

**The pinned version.** `podiumctl` may be copied on its own and cannot import `scripts/db-adapters.mjs`, so it carries its
own image constants, as it carries its own `versionLabel`. A test in `scripts/podiumctl.test.ts` fails when podiumctl's images
name a different major and minor version than the tested ones in `db-adapters.mjs` (PostgreSQL 17, MariaDB 11.4), and when
MariaDB's patch differs from the e2e image's. A patch bump is a normal PR, made in the release cycle's dependency update, and
it reaches an install at its next `start`, which recreates the container on the same volume.

**Why named volumes and not a folder in `~/.podium`.** The PostgreSQL and MariaDB images run as their own user (uid 999
inside), and a bind-mounted host folder then needs ownership fixed by hand under rootless Podman and under Docker. A named
volume is owned correctly by the engine. The cost: under Podman on a Mac the volume lives inside the Podman VM, so
`podman machine rm` deletes the database with it. That is already true of `podium-data` today. The user guide says so, and a
gotcha page covers it.

**Hardening.** The database container runs with `--security-opt no-new-privileges` and `--cap-drop ALL`, then adds back only
what the image's entrypoint needs to set up its data folder and drop to its own user (`DAC_OVERRIDE`, `SETUID`, `SETGID`). The
draft added back five (`CHOWN` and `FOWNER` as well); the measurement below found three enough, and the maintainer chose the
three (question 11, amended). If an image needs more, which and why goes to the maintainer before it is added.
**Measured (work package 3):** each of the five was taken away in turn, on a new named volume, and the container started for
the first time and then restarted, under rootless Podman. Both images need only `DAC_OVERRIDE`, `SETUID` and `SETGID`; neither
needs anything beyond the five. `CHOWN` and `FOWNER` are not used on a named volume the engine owns. Without `SETUID` or
`SETGID` the entrypoint cannot switch to `postgres` or `mysql` ("failed switching ... operation not permitted"). Without
`DAC_OVERRIDE` PostgreSQL's first start fails (`find: /var/lib/postgresql/data: Permission denied`), and MariaDB's first start
works but its restart does not (the entrypoint's root steps cannot read `/var/lib/mysql/mysql`). With no capability at all
neither starts. The maintainer dropped `CHOWN` and `FOWNER` on 2026-12-15. Docker was not tested (not installed on the machine).

**Restart policy.** `--restart unless-stopped`, as the server has. After a reboot under Docker the engine may start the server
before the database is ready. The server then waits for its database at start ([Start order](#start-order)) instead of exiting,
so the restart policy is a backstop and not the way the order is kept.

### How the server reaches it

- **Container mode.** `podiumctl` makes a network, `podium-net`, and starts both containers on it. The database container
  publishes no port at all; the server reaches it by its name, `podium-postgres:5432` or `podium-mariadb:3306`. A Podman pod
  would also work, but Docker has no pods, and `podiumctl` runs the same arguments under both engines
  ([DECISIONS 8](decisions/08-podman-one-image-one-volume.md)), so it is a network.
- **Standalone mode.** The server is a Node process on the host. The database container publishes its port on `127.0.0.1`
  only, on a port saved as `PODIUMCTL_DB_PORT`: the kind's usual port (5432 or 3306) when it is free at the first start, or a
  free one the system chooses. The port is saved, not chosen again at each start, because the server records the database's
  `host:port/dbname` in `server-version.json`, and a backup refuses when that label differs from the configured one.

In both modes `podiumctl` builds the URL at each start, from the kind and the host and port above, with the user `podium` and
no password, and passes it to the server as `PODIUM_DB` in its environment. The server reads the password from its file
([The password](#the-password)). The URL is never written to `config.env`. Everything `podiumctl` prints names the database
with `dbLabel`, as `host:port/podium`, never with the user or the password.

### Start order

The database starts first (question 12). `start` does, in order: check the engine; make the network (container mode) if it is
not there; start the database container if it is not running; wait for it to be ready, up to 60 s (a first start initializes
the data folder and takes longer than a restart); start the server as today. A database that does not become ready stops
`start` with the last lines of the database's own log, and the server is not started.

- **Under Podman** the server's container is run with `--requires podium-postgres` (or `podium-mariadb`), Podman's equivalent of
  Compose's `depends_on`, so the engine starts the database first even when it starts the server itself, after a reboot
  included.
- **Docker** has no such option for a single container, so the order rests on `podiumctl start` and on the server's own check.
- **The server checks its database before it starts**, for a managed database and for one the person runs. Before it migrates
  and before it opens a port, it connects and tries again while the database cannot be reached yet (refused, a name not yet
  resolved, a timeout, a database still starting), up to a limit (60 s, the same as `podiumctl`'s wait, confirmed in the
  implementation). A wrong password or an unknown database stops it at once. It logs the wait by the database's label only. The
  rule is in [7.2](spec/07-server/07-02-database.md#reaching-the-database-at-start-1624).

## The password

- **Made once.** The first start of a managed database makes the password the way the admin secret is made,
  `randomBytes(24).toString('hex')`. Hex needs no percent-encoding in a URL, so `dbLabel` never has to fall back to `(hidden)`.
- **Kept in a file, not in `config.env`.** `~/.podium/db/<kind>.password`, of mode 0640, in a folder of mode 0700 that only
  the person can open (question 13). The database's superuser (`postgres`, or MariaDB's `root`) gets a password made the same
  way, in `<kind>-superuser.password`, also 0640. The image needs it to set up its data folder. Podium never uses it, and
  neither do `backup` and `restore`, which reach PostgreSQL as `postgres` on the container's own socket and MariaDB as `podium`
  ([Backup and restore](#backup-and-restore)).
  **Why 0640 and not 0600.** The maintainer first answered 0600 and changed it to 0640 on 2026-12-15. The server's container
  runs as the user `node` with every capability dropped, so a 0600 file the person owns may be unreadable to it. A 0640 file
  can be read through its group, and the 0700 folder still keeps other people on the machine out.
  **To prove in the first work package:** 0640 helps only if the container's user is in the file's group. How each reader gets
  read access through a read-only mount (the database images' entrypoints, the server as `node`, and the user the backup
  client runs as under `podman exec` and `docker exec`) is proved on a real container of each kind, under rootless Podman's
  user mapping and under Docker: through the file's group, a `--group-add`, or another way the run finds. If no way works, the
  work stops and the maintainer is asked. The mode is never loosened further (not to 0644) to make it work.
  **Proved (work package 3), under rootless Podman with the files 0640 in a 0700 folder on the Podman VM's own disk** (SELinux
  enforcing; the person's uid and group are `root` and group 0 inside every container):
  - Each file is mounted **on its own**, read-only and relabelled: `-v <folder>/<file>:/run/secrets/<file>:ro,z`. Mounting the
    0700 folder instead shuts out every user but `root`, and leaving off `:z` makes SELinux refuse every reader.
  - **The database images** read `POSTGRES_PASSWORD_FILE`, `MARIADB_ROOT_PASSWORD_FILE` and `MARIADB_PASSWORD_FILE` as `root`
    before they drop to their own user, so they need nothing more. Logins from another container on the network worked with
    the right password and failed with a wrong one, and `podman inspect` showed no password in either container's
    environment.
  - **The server** runs as `node` (uid 1000) with every capability dropped and reads the file through its group with
    `--group-add 0` (`node` is then in group 0, the file's group). Without it the server stops at start with
    `PODIUM_DB_PASSWORD_FILE: the file /run/secrets/... cannot be read (EACCES); Podium will not start`. With the wrong password
    in the file it stops at once, in under 2 s, with "refused the connection, and waiting will not change that". Group 0 inside
    the container is the person's own group outside it, so this gives `node` nothing the person had not already given.
  - **The backup client** under `podman exec` reads the 0640 option file (`--defaults-extra-file=/run/secrets/<file>.cnf`) as
    the exec default user, `root`: `mariadb-dump` produced the schema. `podman exec --user mysql` cannot read it, so `backup`
    keeps the default user.
  - On a folder shared from the Mac (under `$HOME`), the share shows every file as owned by whoever reads it, so every reader
    can read it whatever the mode; the recipe above works there too.
  - **Not tested:** Docker (not installed), and rootless Podman on a Linux host outside the VM (expected to map the same way,
    not run). Under rootful Docker the file keeps the person's own uid and group, so `--group-add` would need that gid, not 0.
- **Given to the database as a file.** The official images read `POSTGRES_PASSWORD_FILE` (the superuser's), `MARIADB_PASSWORD_FILE` and
  `MARIADB_ROOT_PASSWORD_FILE`. The file is mounted read-only at `/run/secrets/`, so the password is not in the container's
  environment and `podman inspect podium-postgres` does not show it.
- **The PostgreSQL role.** The image's `POSTGRES_USER` is a superuser, and a superuser can run programs inside the database
  container (`COPY ... TO PROGRAM`). So the image's superuser stays `postgres`, reached only on the container's own socket.
  At every start, once the database is ready, `podiumctl` sends SQL to `psql` on its standard input (`exec -i`), as `postgres`
  on that socket, that makes the role `podium`, with `CREATEDB` off and no superuser, and the database `podium` it owns. The SQL
  holds the password's SCRAM-SHA-256 verifier, which `podiumctl` computes with `node:crypto`, never the password itself. If the
  statement fails and PostgreSQL logs it, the log holds the verifier and not the password. It is not an init script mounted at
  `/docker-entrypoint-initdb.d/`: the image runs those as `postgres`, who cannot read a 0640 file of the person's group, and only
  on a first start, so the role's password would not follow its file.
- **Given to the server as a file** (question 4, built in #1624). The `PODIUM_DB` URL holds the user and no password, and a new
  server setting names the password file (`PODIUM_DB_PASSWORD_FILE`, the name the implementation kept). In
  container mode the file is mounted read-only into the server's container; in standalone mode the server reads it in
  `~/.podium/db/`. So `podman inspect podium` shows no database password, and the cost DECISIONS 10 records for the admin secret
  does not grow. The admin secret stays in the environment, as it is. A person who runs their own database may use the same
  setting, and a URL that holds its password keeps working.
- **Never on a command line or in a log.** No `podiumctl` command puts the password in an argument, and nothing it prints
  holds it. A test runs every command against a stand-in engine (as the backup tests do now) and fails if the password, or
  the URL with it, appears in any argument or in the output.
- **`config` and `--show-token`.** `config` shows `PODIUMCTL_DB=postgres` and where the password file is, never the password.
  `config --show-token` does not print it either; a person who needs it reads the file.

## The settings it applies

### What #1621 found, and what that means here

#1621 timed the test containers with each candidate. Putting the data folder in memory (a tmpfs) was the one large gain. The
durability settings on a volume gave PostgreSQL about 10% and MariaDB nothing outside the spread, and the bundle of smaller
settings (`full_page_writes`, `autovacuum`, buffer sizes, `innodb_doublewrite`, `innodb-file-per-table=0`, the log file size)
gave nothing on either database. None of that carries over as a speedup for a deployed database:

- The tmpfs is out: a deployed database keeps its data.
- `fsync`, `synchronous_commit`, `full_page_writes`, `innodb_flush_log_at_trx_commit=1` and `innodb_doublewrite` stay on. The
  issue already rules out turning off durability, and `full_page_writes` and the doublewrite buffer guard against a torn page
  after a crash, which is losing data too.
- The test workload is not Podium's. It creates, migrates and drops a database per case, with little data. A deployed server
  runs a steady stream of small transactions (every report is one), reads for the console, and retention deletes, on a
  database that grows for months. The buffer and checkpoint settings that did nothing on a small, short-lived test database
  are the ones that could matter on a large, long-lived one. That is a reason to measure them, not a result.

Two facts from the code limit what any setting can do:

- **Each report waits for one log flush.** With `synchronous_commit` on, a transaction's `COMMIT` waits for its WAL (or redo
  log) to reach the disk. That is the part of a report that the disk sets, and no safe setting takes it away. On a fast SSD it
  is well under a millisecond; on the CI runner's disk #1621 measured about 5.5 ms per synced write.
- **Group commit cannot help.** Both adapters run their transactions one at a time through a gate (`PgDb.tx`, `MariaDbConn`,
  #1007), one gate per pool and two pools, so at most two commits are ever in flight. `commit_delay` and similar settings
  only pay when many commits arrive together, so they are not proposed.

The honest expectation is a small gain at best, perhaps none, on the report path. Where a gain can show is the tail: fewer and
smaller checkpoint flushes as the data grows, and caching once the data outgrows the default 128 MB of buffers.

### The candidates

Each is applied as a server argument to the database container (`-c name=value` for PostgreSQL, `--name=value` for MariaDB),
as `e2e.args` are now. None is a secret. Each stays only if its measured effect is outside the run-to-run spread (see
[How it is measured](#how-it-is-measured)); a setting that does not show a gain is dropped and recorded with its numbers,
as #1621 did, unless it is kept for a reason other than speed, which the table says.

**The "Measured effect" column is now the measured result** (work package 3, 2026-12-15), not the plan; [What the
measurement found](#what-the-measurement-found) has the method as it ran and the numbers. Of the candidates, only
`max_connections` (both) and `--shm-size` (PostgreSQL) ship, and neither for speed.

**PostgreSQL 17**

| Setting | Default | Proposed | Why | Measured effect |
|---|---|---|---|---|
| `fsync`, `synchronous_commit`, `full_page_writes` | on | on, unchanged | Durability (the issue's rule) | Not a candidate |
| `shared_buffers` | 128MB | 256MB | Keeps the hot tables (sessions, agents, samples) in memory once the data outgrows the default | **Dropped.** No gain on the empty or the grown database; grown start 23 to 26 s (defaults) and 22 to 31 s |
| `max_wal_size`, `checkpoint_timeout` | 1GB, 5min | 2GB, 15min | Fewer checkpoints, so fewer full-page images in the WAL on a workload that writes on every report | **Dropped.** No gain; grown start 21 to 22 s and 19 to 22 s (tried with `wal_compression`). WAL bytes were not read |
| `wal_compression` | off | `lz4` | Smaller full-page images in the WAL, for some CPU | **Dropped**, with the line above |
| `jit` | on | off | Podium's statements are short; JIT compiling only costs when the planner's estimate crosses its threshold, which a large `IN (...)` read of the console's snapshot could | **Dropped.** No gain; grown start 15 to 27 s and 21 to 22 s, and the bundle's snapshot p50 inside the spread |
| `random_page_cost` | 4 | 1.1 | Tells the planner the disk is an SSD, so it prefers an index as tables grow | **Dropped, it is slower.** On the grown database the retention run at start took 44 to 88 s against 24 to 29 s with the default, and reports wait behind it. The plan that changes was not looked at |
| `max_connections` | 100 | 40 | Podium needs 15 (pools of 10 and 4, and the lock); the rest leaves room for a backup and a shell. Saves memory, not time | **Kept for memory, not speed.** Grown start 20 to 22 s and 21 to 23 s |
| `--shm-size` (container) | 64MB | 256MB | Both engines give a container 64 MB of `/dev/shm`, and a parallel query can fail for lack of it | **Kept for reliability, not speed.** Timed with `shared_buffers` |

**MariaDB 11.4**

| Setting | Default | Proposed | Why | Measured effect |
|---|---|---|---|---|
| `innodb_flush_log_at_trx_commit`, `innodb_doublewrite` | 1, ON | unchanged | Durability (the issue's rule) | Not a candidate |
| binary log | off | off, unchanged | Podium has no replica. `skip-log-bin` and `sync_binlog` are no-ops (#1621) | Not a candidate |
| `innodb_buffer_pool_size` | 128M | 256M | As `shared_buffers` | **Dropped.** No gain on the empty database (tried with the two lines below). On the grown database report latency could not be timed, and the start-up run was still going after 14 minutes with and without it (one run a side) |
| `innodb_log_file_size` | 96M | 512M | Fewer checkpoint flushes on a write-heavy workload | **Dropped**, as the line above |
| `innodb_io_capacity` | 200 | 1000 | Lets background flushing keep up on an SSD instead of in bursts | **Dropped**, as the line above |
| `skip-name-resolve` | ON in the image | on | No reverse DNS lookup when the server connects; the user is `podium@'%'`, so no grant needs a host name | **Dropped, a measured no-op.** `mariadb:11.4.13` already runs with `skip_name_resolve` ON |
| `max_connections` | 151 | 40 | As PostgreSQL | **Kept for memory, not speed.** Not timed on its own |

Not proposed: anything that turns off a flush or a doublewrite, `commit_delay` (see above), `innodb-file-per-table=0` (no gain
in #1621, and it makes the shared tablespace grow and never shrink), `autovacuum` off (it is what gives PostgreSQL space back,
DECISIONS 53), and collation or `sql_mode` settings (the server sets those on each connection, and they are not about speed).

### How it is measured

The workload that stands for Podium's is `scripts/podium-perf-storage.mjs`, which posts real reports and reads the snapshot
through the server and already has PostgreSQL and MariaDB rows in [Performance](PERFORMANCE.md#storage-latency-sqlite-postgresql-and-mariadb).
For each database:

1. Two containers of the same pinned image on named volumes (never a tmpfs), one with the image's defaults and one with the
   candidate settings, made with throwaway names.
2. `node scripts/podium-perf-storage.mjs --db <url> --reports 600 --serial 200 --states 20 --runs 3`, alternating defaults and
   tuned (A, B, A, B, A, B) so drift on the machine falls on both. Report p50, p95 and p99, reports a second one at a time and
   eight at a time, and the snapshot p50. The load average is recorded with each run.
3. The same on a grown database, because buffers and checkpoints only matter once there is data: seed it first, with
   `scripts/podium-soak.sh` or a longer simulator run, to the size the large fleet of [Performance](PERFORMANCE.md) (50
   sessions of 20 agents) reaches after a week at the default retention (question 6), estimated from a shorter soak, and record
   the database's size.
4. On the Mac and, once, on the self-hosted Linux runner, whose slow disk (5.5 ms per synced write) is where flushes cost most.

A setting is kept when its gain is outside the spread of the three runs on both sides. The table above is then filled in with
the numbers, and the before and after go in #1624. Only the settings that measured a gain ship, with `max_connections` and
`--shm-size` kept for memory and reliability (question 5). #1624's Definition of Done is reworded to "measured against
defaults, with the numbers in the issue", so it can be met honestly when the gain is small or none.

### What the measurement found

Work package 3 ran the plan above on 2026-12-15, on the Mac only, in rootless Podman 6.1 (a libkrun VM of 6 CPUs and 16 GiB),
with `postgres:17.12-alpine` and `mariadb:11.4.13`. Where it departs from the plan:

- **Runs.** Each side ran three times (A, B, A, B, A, B) and each run is three perf runs, so a side has 9 runs. A setting would
  be kept when its median lies outside the other side's whole range (min to max of the 9). The load average was 4 to 9 during
  the runs, because the machine was in use.
- **The grown database.** An 8-minute soak with the simulator's large fleet (`scripts/podium-sim.ts`, 50 sessions of 20 agents) gave the growth rate per
  table. The tables were then filled by copying the soak's rows with new ids, to a week at the default retention (samples kept
  24 hours, events and sessions 30 days): 162,669 sessions, 4.1 M agents, about 9 M events and 3.65 M samples, 11 GB on
  PostgreSQL and about 15.6 GB on MariaDB. The copies carry the soak's opening burst of 50 new sessions each time, so sessions,
  agents and agent texts are about 1.6 times what a steady week would hold. By the soak's growth rate a real week is nearer
  6 GB on PostgreSQL. The perf runs used it through the new `--database <url>` option of `scripts/podium-perf-storage.mjs`,
  which uses a database as it is and never drops it.
- **The Linux runner** (step 4) was not run.
- **Start-up time** was added as a measure, because on the grown database every report waits behind the retention run that
  starts with the server. It is the time from the server's start until the database has had no active statement for 3 s.

**Results.** On the empty database neither bundle moved a single figure outside the spread (PostgreSQL report p50 9.1 and
9.2 ms, p99 28.6 and 28.0 ms, snapshot p50 13.1 and 14.5 ms; MariaDB report p50 9.1 and 9.2 ms, p99 32.1 and 33.1 ms,
snapshot p50 14.2 and 14.6 ms; defaults first). On the grown PostgreSQL database the bundle moved no report or snapshot figure
outside the spread either (report p99 one at a time 29.7 and 35.4 ms, snapshot p50 336 and 218 ms, with ranges of 221 to 416
and 208 to 261), and it made the start-up run slower: 22 to 27 s with the defaults, 39 to 48 s with the bundle. Timed one group
at a time, `random_page_cost=1.1` alone does that (44 to 88 s against 24 to 29 s); no other group differs from the defaults.

**Two findings for the maintainer, outside this issue's settings.**

- **Retention on a large MariaDB database holds the server for many minutes.** On the grown MariaDB database the start-up
  retention run was still going after 849 s with the defaults and 837 s with the bundle (one run a side). It reads `events`
  and `agents` in hundreds of `IN (...)` chunks of 1 to 3 s each, on one connection, and every report waits for it. The first
  report of a perf run gave up after its 5-minute client timeout, so report latency on the grown MariaDB database could not be
  measured at all. The run repeats every hour. PostgreSQL does the same work in 20 to 30 s.
- **The snapshot on the grown PostgreSQL database** took 221 to 416 ms at p50, above the 250 ms yardstick of [Performance](PERFORMANCE.md).

### One list, three places

The settings are one constant in `bin/podiumctl`. The operator settings (see [Where the text goes](#where-the-text-goes)) list
the same values, and a test fails when the two differ, the way the versionLabel test holds two copies to the same answers.

## The commands

What each command does with a managed database. With SQLite or a `PODIUM_DB` URL, every command is unchanged.

| Command | Container mode | Standalone mode |
|---|---|---|
| `start` | Network, then database, wait until ready, then server. Each `start` recreates the database container (`rm -f`, then `run` on the same volume), as it already does for the server, so settings and image changes apply | Database container with its port on `127.0.0.1`, wait, then the server process |
| `stop` | Server first, then the database (`stop -t 30`, so it shuts down cleanly and writes its checkpoint). The data is kept | Server process, then the database container |
| `restart` | `stop` then `start`. A `restart` that changes the kind on an install with data, without `--new-database`, is refused before anything is stopped (see below) | Same |
| `status` | A `database:` line: kind, version, container state and health, and the volume, for example `database: postgres 17 (managed; podium-postgres running, healthy; volume podium-postgres-data)`. A server that is stopped while its database runs says so | Same, with the published port |
| `logs` | `logs --db` shows the database container's log; `-f` and `--tail` work the same. Without `--db`, the server's log as now | Same |
| `health` | Unchanged: whether the server answers | Same |
| `shell` | `shell --db` opens `psql` or `mariadb` inside the database container, as `podium`: PostgreSQL on the container's own socket, MariaDB through its mounted option file, so no password is typed or shown | Same (the database is still a container) |
| `enable` | The unit runs `podiumctl start`, which starts the database first | The unit runs `podiumctl run`, which starts the database container first and leaves it running when the server stops |
| `rm` | Removes the server and the database containers. The volumes are kept | Removes the database container |
| `rm --purge --yes` | Also deletes the database volume, the network and `~/.podium/db/`, and says so before it does | Same |

`podiumctl` never removes a container or volume with a database name that it did not make. It labels everything it makes for
a managed database with `dev.podium.podiumctl=<kind>`, and before any `rm -f` it checks that label. A container of that name
without the label (a person's own `podium-postgres`) stops `start` with a message, and is left alone.

## Backup and restore

This is where a managed database changes what `podiumctl` does today. For SQLite and for a `PODIUM_DB` URL, nothing changes.
For a managed database, `podiumctl` takes and loads the dump itself, so `--dump` is not needed and the "cannot tell when or
from what version" warning goes away.

### Backup

The server must be stopped, as today; the database container must run, because a dump needs it. `backup DIR`:

1. Refuses while the server runs (unchanged), and starts the database container if it is stopped (and stops it again after,
   if it started it).
2. Reads `server-version.json` and checks it names this database, as today.
3. Streams the dump out of the container into `DIR/database.dump`:
   - PostgreSQL: `pg_dump --format=custom --no-owner --no-privileges -U postgres podium`, as the image's superuser `postgres` on
     the container's own socket, which the image trusts, so no password is asked for.
   - MariaDB: `mariadb-dump --single-transaction --routines --triggers podium`, as `podium`, with the user and password given
     through a client option file (`mariadb-client.cnf`) mounted from `~/.podium/db/`, so neither is on the command line.

   The dump goes over the `exec` call's standard output straight into the file, with no log driver involved, as the copy
   through the image does today.
4. Copies the TLS folder and writes `manifest.json` as today, with two new fields: `managed: true` and the database server's
   version (`17.x`, `11.4.13`). The format number goes to 2, and a format 1 backup still restores.

### Restore

`restore DIR [--yes]`:

1. Every check that runs today runs first (manifest, kind, release and build, checksums, nothing changed yet).
2. Checks that the dump is one it can load: a PostgreSQL custom-format dump starts with `PGDMP`, a MariaDB dump with its
   `-- MariaDB dump` header. Anything else is refused before anything changes.
3. Takes a dump of the database that is there now into `~/.podium/pre-restore-<time>/database.dump`, the same way a backup
   would. That is the managed database's version of the `pre-restore-<time>` folder a SQLite restore keeps.
4. Drops and recreates the database `podium`, then loads the dump. PostgreSQL does both as `postgres` on the socket
   (`DROP DATABASE IF EXISTS podium WITH (FORCE)`, `CREATE DATABASE podium OWNER podium`, then
   `pg_restore --exit-on-error --no-owner --no-privileges --role=podium -U postgres -d podium`, so what it makes belongs to
   `podium`). MariaDB does both as `podium` through the same option file, not as `root`: `podium`'s grant on the database
   `podium` lets it drop and make that database, and the grant outlives the database, so nothing more is needed. The load is
   `mariadb podium`.
5. If the load fails, it drops the database again, loads the pre-restore dump back, and says so with the database's own error
   line. If that fails too, it stops and names the folder that holds the old dump.
6. Restores the TLS folder as today, and says the server can start.

A restore into a managed database also accepts a backup taken from a database the person ran themselves, of the same kind,
with `--dump` (`managed` absent in its manifest), as long as the dump is in a format step 2 accepts. That is the way in from a
self-run database (see [Moving between databases](#moving-between-databases)).

**What is new for the rules.** SPEC 13.9 says `podiumctl` never connects to a database. With this design that stays true in
the sense that it opens no connection and runs no driver, but it now runs the database's own tools inside a container it runs.
The PROJECT.md rule "no raw SQL outside an adapter" is about how Podium reads and writes its data; `podiumctl` would run
administration statements (`CREATE ROLE`, `DROP DATABASE`, `CREATE DATABASE`) and dump tools, never a query on a Podium table,
as `scripts/throwaway-db.mjs` and the e2e reset already do. The maintainer confirmed that reading (question 2), and SPEC 13.9
now says `podiumctl` opens no connection of its own.

## Upgrades

- **Upgrading Podium** (`podiumctl build`, then `restart`) does not touch the database container except to recreate it on the
  same image. The server migrates its schema at start, as it does today. The user guide's advice stays: back up first. MariaDB
  cannot roll a schema step back ([SERVER.md](SERVER.md#using-mariadb)).
- **A patch release of the database** (17.x to 17.y, 11.4.13 to 11.4.14) comes with a Podium release that bumps the pinned
  image. The next `start` recreates the container on the new image and the same volume; both databases read their data across
  a patch release. MariaDB runs with `MARIADB_AUTO_UPGRADE=1`, so its image runs `mariadb-upgrade` on the first start of a new
  version and takes its own backup of the system tables first.
- **A major release** (PostgreSQL 18, MariaDB 11.8) is out of scope: the issue keeps the tested versions. When it comes, the
  data folder of a PostgreSQL major cannot be read by the next one, so `start` reads `PG_VERSION` in the volume and refuses an
  image of another major, naming the volume and the version, instead of letting the container fail. The move itself would be
  a backup and a restore into a new volume, in its own issue.

## Moving between databases

- **Keeping a database you run yourself.** Leave `PODIUM_DB` set and `PODIUMCTL_DB` unset. Nothing changes. `podiumctl` never
  starts a database for that install.
- **From a database you run to one `podiumctl` runs, same kind.** `podiumctl backup DIR --dump FILE` as today, then
  `config unset PODIUM_DB`, `start --db <kind>` (an empty managed database), `stop`, `restore DIR --yes`, `start`.
- **From a managed database to one you run, same kind.** `podiumctl backup DIR`, load `DIR/database.dump` into your server with
  its own tool, `config set PODIUM_DB=<url>`, `config unset PODIUMCTL_DB`, `restart`. The managed volume is kept until
  `rm --purge`.
- **Between kinds** (SQLite to PostgreSQL, PostgreSQL to MariaDB and so on). Podium has no tool that moves data from one kind to
  another (DECISIONS 53 records that as a cost), and this design does not add one. Changing `PODIUMCTL_DB` on an install that
  already has data starts on an empty database: every person, certificate, conversation and memory is in the database, so the
  people must be made again and every reporter config reissued, although the CA stays. So `start` refuses a change of kind
  when the old database holds data, unless the person adds `--new-database`, and then it says what is left behind and that the
  old data is kept (the SQLite file, or the old volume) and comes back if the setting is changed back. A tool that moves the
  data through the storage layer is not in #1624 (question 7); it is #1635, planned for 1.11.

  What `--new-database` says depends on whether the new kind has a volume already:

  - **No volume of the new kind.** The new kind starts empty. The message names the old kind's data as left behind: every
    person, certificate, conversation and memory in it, so the people are made again and every reporter config reissued (the
    CA is kept).
  - **A volume of the new kind from an earlier run** (the install ran on PostgreSQL, moved to MariaDB, and now goes back). The
    new kind starts on that volume, with what it held when the server last ran on it: its own people, certificates and
    conversations from then, not none. The message says the new kind starts on its volume with its earlier data, that what was
    written on the old kind since is left behind, and that a person or reporter config made only on the old kind has to be
    made again on this one. It does not say that every person must be made again.

  Either way the old kind's data stays where it is (the SQLite file, or the old volume) and comes back if `PODIUMCTL_DB` is set
  back.

- **A refused `restart`.** `restart` checks the change of kind before it stops anything. When it refuses (a change of kind with
  data, no `--new-database`), the running server is not stopped and keeps serving from the old kind's database. `status` then
  shows the server running and describes the configured kind, because `PODIUMCTL_DB` already names it: for PostgreSQL or
  MariaDB, its `database:` line shows that kind's database as not running (`not created`, or stopped); for SQLite, there is no
  `database:` line for a managed database at all. This is intended: a refusal
  changes nothing that is running. The person either sets `PODIUMCTL_DB` back, which makes `status` match again, or runs
  `restart --new-database`.

## Names

The live install uses the container `podium`, the volume `podium-data` and the image `localhost/podium:latest`. The test and
e2e scripts use names that begin `podium-test-` and `podium-e2e-`. The new names share none of them:

| Object | Name |
|---|---|
| PostgreSQL container | `podium-postgres` |
| PostgreSQL volume | `podium-postgres-data` |
| MariaDB container | `podium-mariadb` |
| MariaDB volume | `podium-mariadb-data` |
| Network (container mode) | `podium-net` |
| Password files | `~/.podium/db/` (under `PODIUMCTL_HOME` when it is set) |
| Label on all of the above | `dev.podium.podiumctl=<kind>` |

`scripts/podman-sweep.mjs` already leaves alone any object without its issue and worktree labels, and these never carry them.
Its `PROTECTED` list grows to hold the five new names as well, so the rule does not rest on labels alone.

## Testing it without touching the live install

Every name above is fixed, like `podium` is, so a real start of a managed database under the default names would act on the
maintainer's machine as the live install would. The real runs the issue asks for need other names. A new environment
variable, `PODIUMCTL_INSTANCE`, which is never saved, gives every object a different name:

| Object | Default | With `PODIUMCTL_INSTANCE=t1` |
|---|---|---|
| Server container | `podium` | `podium-t1` |
| Server volume | `podium-data` | `podium-t1-data` |
| Image | `localhost/podium:latest` | `localhost/podium-t1:latest` |
| Database container and volume | `podium-postgres`, `podium-postgres-data` | `podium-t1-postgres`, `podium-t1-postgres-data` |
| Network | `podium-net` | `podium-t1-net` |

- An instance name is 1 to 20 lower-case letters and digits and cannot be `data`, `net`, `postgres`, `mariadb`, `test` or
  `e2e`, so no instance name makes a live name or a test-script name.
- With an instance, `enable` and `disable` refuse (the boot unit names are fixed), and the objects also carry the #1619
  labels (issue, branch, worktree) from the environment the test scripts already set, so the sweep can clean up after a run.
- The image is part of it on purpose: a throwaway `podiumctl build` must not replace the image the live container runs.
- A test runs every command under an instance against a stand-in engine and fails if any engine call names `podium`,
  `podium-data`, `localhost/podium:latest` or any of the new fixed names.

A real run then uses a temporary `PODIUMCTL_HOME`, a free `--port` and `PODIUM_TLS_PORT`, and an instance name, and removes its
objects at the end.

## Where the text goes

All of it is in one PR for #1624 (question 9). The DECISIONS entry and the spec text are written first on the branch, then the
code. They are in place:

- **[DECISIONS 92](decisions/92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md)**,
  "podiumctl can run the database a person chooses, in a container beside Podium, with durability kept on": the context, the
  maintainer's 13 answers, why, the alternatives (a pod, a host package, a bind-mounted folder, letting the image's superuser
  be Podium's user, a converter between kinds) and the cost. It amends DECISIONS 8 ("nothing else runs beside it"), which is
  not rewritten and gets a one-line pointer, as 48 has for 53.
- **Section 4.4 of the spec** ([4. Architecture](spec/04-architecture.md#a-database-podiumctl-runs)), the subsection "A
  database podiumctl runs", with the testable rules: the setting and its refusals, the names, the password never on a command
  line or in output and read by the server from a file, the start order, and that SQLite and a `PODIUM_DB` URL see no change.
  The line "There is no second service" now names the exception.
- **Section 7.2 of the spec** ([The database](spec/07-server/07-02-database.md#reaching-the-database-at-start-1624)), the
  server's side: "Reaching the database at start", with the password file and the check that the database is reachable before
  the server starts, for every PostgreSQL and MariaDB database. One line each under PostgreSQL and MariaDB points to 4.4.
- **SPEC 13.9**, the backup bullet: for a managed database `podiumctl` takes and loads the dump itself, records the database's
  version and keeps a pre-restore dump, and it opens no connection of its own.

With the code, in the same PR:

- **The operator settings.** [SERVER.md](SERVER.md) already has a section for each database, so the settings go there as
  "Recommended settings" in "Using PostgreSQL" and "Using MariaDB", not on a new page (question 8).
- [Back up and restore](user-guide/12-back-up-and-restore.md), [Set it up](user-guide/02-set-it-up.md) and
  [Everyday commands](user-guide/06-everyday-commands.md), `podiumctl --help`, a gotcha for `podman machine rm`, the atlas
  (a new container and network is a structural change, `/podium-atlas-update`), and the changelog fragments.
- The two working values the spec left open, now set by the implementation and written into 4.4 and 7.2: the name of the
  server's password-file setting (`PODIUM_DB_PASSWORD_FILE`) and the server's wait limit at start (60 s, one try a second).

## Work packages

The work is one PR, with no child issues (question 9). It is split into packages that the orchestrator gives to subagents, in
an order the orchestrator sets. The packages below are the parts of the work and what each is done with, not a fixed order.

1. **Measure the database settings for a deployed database.** Done when the tuned settings have been timed against the image's
   defaults, on named volumes, as [How it is measured](#how-it-is-measured) says, on both databases, with the before and after
   table and run counts in #1624, and the kept list (which may be empty of speed settings) is in SERVER.md's two
   "Recommended settings" sections. The containers are started by hand with throwaway names. It also confirms the capability
   set each image needs (question 11) and how each reader gets read access to a 0640 password file (question 13).
2. **Throwaway names for podiumctl.** Done when `PODIUMCTL_INSTANCE` renames every object `podiumctl` makes, `enable` refuses
   under it, the sweep's `PROTECTED` list holds the new names, and a test shows that no engine call under an instance names a
   live object. It changes nothing for an install without the variable, and it lets the other packages run for real safely.
3. **The server reads its database password from a file and checks its database at start.** Done when the server takes the
   password from the file the setting names, refuses the cases 7.2 lists, waits for a database that cannot be reached yet and
   stops at once on a failure waiting cannot fix, on PostgreSQL and MariaDB, with tests on both adapters and no password in any
   log line or error (test). This is a server change in the storage layer and follows `/podium-db-test-loop`.
4. **podiumctl runs the chosen database.** Done when `start --db postgres` and `--db mariadb` bring up the database and the
   server in both modes on a throwaway install, with the settings from package 1 and the password file from package 3, and
   `stop`, `restart`, `status`, `logs --db`, `shell --db`, `rm` and `rm --purge` behave as [The commands](#the-commands) says;
   under Podman the server's container requires the database's; the password never appears in an argument or in output (test);
   and a SQLite install and a `PODIUM_DB` URL install get the same arguments as before (test).
5. **Backup, restore and upgrade of a managed database.** Done when, on a throwaway install of each kind, a backup taken with
   no `--dump` restores into the same version, a failed load puts the old data back, a backup from a self-run database of the
   same kind restores into a managed one, an image patch bump keeps the data across `start`, and `start` refuses a volume of
   another PostgreSQL major.

The PR also carries the docs listed in [Where the text goes](#where-the-text-goes) and the closing `documentation-sync` pass.

## Not in this design

- Rotating the database password. A later issue if it is wanted; until then, a person who must replace it can back up,
  `rm --purge`, start again and restore.
- A memory limit on the database container. None by default, as the server has none.
- Major-version moves, clusters, replicas, poolers and MySQL, all out of scope by the issue.
- A tool that moves data between kinds: #1635, planned for 1.11.
- Reading the admin secret from a file. Question 4 covers the database password only.

## Questions and the maintainer's answers

The maintainer answered all 13 questions on 2026-12-15, on the design board and in #1624. Questions 1 to 9 are the ones this
page asked, with the recommendation it made; questions 10 to 13 were asked on the board. Each answer is under its question, and
[DECISIONS 92](decisions/92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md)
records them all.

1. **How is the database chosen?** Recommendation: a saved `PODIUMCTL_DB` set by `start --db <kind>` or `config set`, refused
   together with a `PODIUM_DB` URL, as above.
   **Answer:** as recommended.
2. **May podiumctl run the database's own tools?** It would run `pg_dump`, `pg_restore`, `mariadb-dump` and administration
   statements (`CREATE ROLE`, `DROP DATABASE`) inside a container it runs, and never a query on a Podium table. Recommendation:
   yes, read as administration, outside the storage-adapter rule, with SPEC 13.9's "never connects" reworded to "opens no
   connection of its own".
   **Answer:** yes: administration, never a query on a Podium table.
3. **Which image family for PostgreSQL?** Recommendation: `postgres:17.<patch>-alpine`, pinned to a patch, the family the e2e
   suite runs, rather than the Debian `postgres:17` that `npm run test:db` runs.
   **Answer:** as recommended.
4. **Should the server read its database password from a file?** Today the URL with its password is in the server's
   environment, as the admin secret is, so `podman inspect podium` shows it (the DECISIONS 10 cost). Recommendation: not in
   this issue; keep it in the environment, the same as the token, and file a follow-up that adds a password file for both.
   **Answer:** the server reads its database password from a file, in this issue, not a follow-up.
   [The password](#the-password) and package 3 say how.
5. **What if the tuned settings are not measurably faster?** Recommendation: ship only the settings that measured a gain, plus
   the two kept for memory and reliability (`max_connections`, `--shm-size`), and change the Definition of Done to "measured
   against defaults, with the numbers in the issue", rather than keep settings that did nothing.
   **Answer:** ship only what gained, and reword the Done line.
6. **What size of database should the tuning be measured on?** Recommendation: the size the large fleet of
   [Performance](PERFORMANCE.md) (50 sessions of 20 agents) reaches after a week of the default retention, estimated from a
   shorter soak and stated in the issue.
   **Answer:** as recommended, a week of the large fleet.
7. **Should data move between kinds?** Recommendation: not in #1624. Changing kind with data needs `--new-database` and starts
   empty. A converter that copies through the storage layer would be its own issue, if people ask for one.
   **Answer:** no converter in #1624, and `--new-database` starts empty. The converter is #1635, for 1.11.
8. **A new page for the operator settings, or SERVER.md?** Recommendation: a "Recommended settings" section in SERVER.md's
   PostgreSQL and MariaDB sections, since that is where an operator of either database already reads, and CLAUDE.md asks for
   an existing doc over a new one.
   **Answer:** a section of SERVER.md.
9. **Split into child issues?** Recommendation: yes, four, in order, with the first two able to run side by side.
   **Answer:** no child issues. The work is one PR, split across subagents by the orchestrator, who decides the order
   ([Work packages](#work-packages)).
10. **Which port does the database publish in standalone mode?** **Answer:** the kind's usual port when it is free, otherwise a
    free one, and saved.
11. **How is the database container hardened?** **Answer:** drop every capability, add back five, and confirm the set in the
    measurement work. **Amended:** the measurement found three enough, and the maintainer chose `DAC_OVERRIDE`, `SETUID` and
    `SETGID` ([Hardening](#the-container)).
12. **In what order do the database and the server start?** **Answer:** the database first. `podiumctl` enforces it, with a
    `depends_on` equivalent where the engine has one (Podman's `--requires`), and the server checks that its database is
    reachable before it starts, for a database `podiumctl` runs and for one the person runs ([Start order](#start-order)).
13. **What mode are the password files?** **Answer:** 0640, inside a folder of mode 0700 ([The password](#the-password)). The
    first answer was 0600, and the maintainer changed it to 0640 later on 2026-12-15, because the server's container runs as
    `node` with every capability dropped and may not read a 0600 file the person owns.
