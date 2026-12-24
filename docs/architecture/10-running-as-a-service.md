---
title: "Running as a service"
description: "How podiumctl runs the server as a container or a standalone process, and how secrets, boot and the mod fit."
group: "Project internals"
order: 10
---

# Running as a service

`bin/podiumctl` (plain ESM, no dependencies, `bin` entry in the root `package.json`) manages the server in one of
two modes, chosen with `--mode` and saved in `~/.podium/config.env`. The reasoning is in DECISIONS 8 to 11.

## Container mode

- `Containerfile` is a two-stage Node 26 build. The build stage runs `npm ci --ignore-scripts` and both builds. The runtime stage
  has production deps for `server`, the two `dist` trees, user `node`, and the `/data` volume.
- The engine is Podman or Docker (`--engine`, saved as `PODIUMCTL_ENGINE`; default Podman if it is installed, else
  Docker). Every command takes the same arguments on both, so `podiumctl` only swaps the binary. Three differences
  are handled: it checks for the image with `image inspect` (Docker has no `image exists`), it starts a stopped
  Podman machine on macOS and Windows but only reports a stopped Docker daemon, and under Docker it adds
  `--add-host host.docker.internal:host-gateway` so the container can reach the host on Linux as it can on Docker
  Desktop. Docker does not read `.containerignore`, so `.dockerignore` holds the same rules and a test keeps them equal.
- `podiumctl` runs it as `podium` with `--restart unless-stopped`, the port published on the chosen bind address,
  the named volume `podium-data`, and a `--health-cmd` (the `HEALTHCHECK` instruction is dropped by Podman's
  default OCI image format).
- It also passes the host's time zone as `TZ`, so the day for "Est. cost today" is the host's.
- Inside, the server binds `0.0.0.0:4317`. The host-side bind is where access is limited. Built-in TLS is always on, so it
  also binds `0.0.0.0:4318` for reporters (mutual TLS only), published the same way, and the image carries the `openssl` package (#580), which
  the server needs: without it the server exits (DECISIONS 87). `podiumctl`
  publishes `4318` and mounts the host folder `~/.podium/tls` at `/data/tls` (`:U` under Podman, so the `node` user owns
  it), so the CA outlives the container and the volume. After `run` it reads the container's mounts
  and warns when `/data/tls` is missing; the server checks `/proc/self/mountinfo` and logs `tls.storage_not_persistent`
  when `/data/tls` is not on a named volume or bind mount (the anonymous volume the image's `VOLUME /data` makes does not
  count, since removing the container removes it). `rm` keeps the folder unless `--purge-tls --yes`.
- Container mode relies on `podman run` or `docker run` failing when the port is taken.
- A standalone `start` refuses while a `podium` container runs under either engine, not only the saved one.

## Standalone mode

- It starts a detached `node server/dist/index.js` with a pid file and `~/.podium/podium.log`.
- The pid file is only trusted if that pid's command line is `podiumctl` or the server entry, so a reused pid is
  never signalled.
- Under the boot service, `podiumctl run` writes its own pid (not the server child's), so `stop` reaches its
  SIGTERM handler and the service does not restart the server.
- `start` refuses to spawn when something already accepts connections on the bind address and port. It only
  reports success for the process it spawned: if that process exits while `start` waits, it removes the pid file
  and shows the tail of the log.

## Secrets, boot and the mod

- Secrets reach the server through the process environment (`podman run -e NAME` or `docker run -e NAME` with no value), never the
  command line. The token is generated on first start. An empty `PODIUM_TOKEN` is the deliberate "auth off"
  setting.
- `enable` writes a launchd plist (macOS) or systemd user unit (Linux). The unit calls `podiumctl start`
  (container; idempotent) or `podiumctl run` (standalone; foreground, restarted only on a non-zero exit, so
  `stop` is not undone).
- The reporter mod is not containerized. It runs inside each agentic harness process (Claude Code or OpenCode) and posts to the server's URL.
  It is installed from `eengelking-marketplace` (39). It has no `token` option (#683): it connects
  with the reporter config file's certificate, and its other options are set with `/plugin configure`.

## A database on the network

`PODIUM_DB=postgres://user:password@host:5432/dbname` (#822, DECISIONS 53) and `PODIUM_DB=mariadb://user:password@host:3306/dbname`
(#823) work in both modes. The supported databases are SQLite (built in), PostgreSQL 17 and MariaDB 11.x (tested on 11.4); other
versions are untested ([Running the server](../SERVER.md#using-postgresql)). `podiumctl` passes it through,
and in container mode it replaces `/data/podium.sqlite`, so the container needs no database file; `/data` still holds the TLS
CA. `podiumctl` sets `PODIUM_DATA_DIR` to `/data` in the container and, standalone, to the folder of the SQLite file or
`~/.podium/data` for a database on the network. The Containerfile does not set it, so a SQLite container run without
`podiumctl` keeps the CA beside its database file, and one with a PostgreSQL or MariaDB `PODIUM_DB` and no `PODIUM_DATA_DIR` stops at
start with a message that names the variable. `podiumctl config` hides the user and the password, and its status line shows `host:port/dbname`.

`podiumctl` can also run that database itself (`start --db postgres|mariadb`, saved as `PODIUMCTL_DB`, refused beside `PODIUM_DB`;
DECISIONS 92): a container of its own beside the server, in either mode, started first, with its passwords kept in files under
`~/.podium/db/` and read through `PODIUM_DB_PASSWORD_FILE` by the server.

## Backup and restore

SPEC 13.9 (#1392); the steps are in [Back up and restore](../user-guide/12-back-up-and-restore.md).

- **The version record.** `server/src/versionRecord.ts` writes `server-version.json` into the data folder: the version, the
  build, the nightly day (a nightly's, otherwise null) and the database's label (`storageSpec`'s, with no user or password). `index.ts` runs everything that opens a database
  inside it, `openStorage` and the `Fleet`, which opens the Activity history's own file on SQLite. The old record is removed
  first and the new one written after, so an upgrade that fails part way leaves none.
- **The label.** `podiumctl` works the label out from `PODIUM_DB` with `dbLabel` and a backup requires it to match the record.
  `scripts/podiumctl.test.ts` compares it with `storageSpec` over the URL forms. A URL that could show part of a password
  is refused.
- **The copy.** `podiumctl` copies files and never connects to a database it does not run; a dump of one the person runs is
  theirs (#1624). For a PostgreSQL or MariaDB that `podiumctl` runs (`PODIUMCTL_DB`), `backup` runs the database's own dump
  tool inside its container with `exec`, writes a format 2 manifest (database kind, version and image), and `restore` first
  keeps a dump of what is there in `pre-restore-<time>`, loads the backup with the database's own tool and puts the kept dump
  back if the load fails. A PostgreSQL dump restores into the same major version only. No password is ever an argument
  (DECISIONS 92). The manifest lists each file's SHA-256. A restore compares version and build (`releaseCheck`), verifies every file, stages
  copies beside their destinations and swaps the whole set, keeping what was there in `pre-restore-<time>` and undoing the
  moves if one fails.
- **Container mode.** The same file operations (`dataFiles`) run as `node -e` in a throwaway container of the Podium image
  with the volume, and the TLS folder as the server mounts it, so restored files belong to `node`. Contents go over stdin and
  stdout, and the container has no network and **no log driver**, because the engine would otherwise log the database and the
  CA key as it streams.

## The GitHub runner image

`runner/Containerfile` is not the Podium image. It builds the image that runs this project's GitHub Actions runners
(`ghcr.io/actions/actions-runner` plus the Docker CLI, `libatomic1` and `dirmngr`), and `podiumctl`, the e2e scripts and the
release workflows never read it. The root `Containerfile` is the only one they build. Build the runner image with
`podman build -t localhost/gh-runner:latest -f runner/Containerfile runner`. The Docker CLI inside it talks to the
host's rootless Podman socket, which is how `docker build` and a container started from a step work on a runner. A `services:` container starts, but its published port is not reachable as localhost, so the database jobs use `scripts/ci-in-containers.sh`.
`runner/entrypoint.sh` registers a runner once from `GH_REPO` and `RUNNER_TOKEN`, saves the registration in
`$STATE_DIR` and reuses it on later starts. Neither file holds a secret; the token is passed at run time. How the host
starts the instances (the install script and the Quadlet unit) is not in this repo.

## Verified

On macOS with Podman 6.1.2: build, start, token enforcement (401 without, accepted with), non-root user, restart,
stop, standalone start/stop, `run` plus SIGTERM, launchd enable/disable in both modes, purge, and
`claude plugin install podium-reporter@eengelking-marketplace` against the live marketplace with a clean config
directory. The systemd path is covered by a unit test of the generated text only (known issue 12).

On Linux with Docker 29.8.1 and no Podman (2026-10-20): the engine is picked and saved, `build` (and `start` with no
image), start, status, health, token enforcement, non-root user, dropped capabilities, `host.docker.internal`,
`logs`, restart, stop, the standalone guard against a running container, `docker run` failing on a taken port, and
purge. Boot units were not tried with Docker. A systemd user unit cannot wait for the system `docker.service`, so at boot
`podiumctl start` can run before the daemon is up and fail; the container itself still comes back through
`--restart unless-stopped` once the daemon starts.

<!-- nav:start -->
---

Previous: [Phase log](09-phase-log.md) · Up: [Architecture](README.md)
<!-- nav:end -->
