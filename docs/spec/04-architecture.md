---
title: "4. Architecture"
description: "How the three parts fit: repo layout, ports, who owns which data, and packaging, running and distribution."
group: "Reference"
section: "4"
order: 4
---

# 4. Architecture

```
 harness session A      ──┐   POST /api/fleet/report (JSON, ~1/s while changing, heartbeat every 5 s)
 harness session B      ──┼──────────────────────────────►  Podium server (Express, 127.0.0.1: reporters 4318 mutual TLS, browsers 4317)
 harness session C      ──┘   (reporter, client certificate)       │  validate → upsert → derive → persist (storage adapter)
                                                                   │
 Browser tab  ◄──────────  GET /api/fleet/stream (SSE)  ◄──────────┘  sweeper: stale / done / dropped
              ───────────► GET /api/fleet/state (first paint + resync)
```

## 4.1 Repo layout

Create exactly this layout. Do not move existing files.

```
docs/spec/                         this file
docs/architecture/                 written during the build (Phase 4 and section 10)
docs/fixtures/report.sample.json     one full valid Report (section 6); shared by mod and server tests
mockup/podium.html                   visual reference, do not edit
plugin/core/                         code every harness shares (#927); a harness folder may import it, it imports no harness
  protocol.ts                        the one copy of the Report types, limits and helpers; the server and UI import it too
  transport.ts                       queue, flush, backoff, offline buffer
  git.ts                             branch, worktree, ahead/behind, dirty
  plan.ts                            Task*/TodoWrite → plan steps
  failures.ts                        classify and excerpt failures
  *.test.ts
plugin/claudecode/                   the Claude Code mod (what is specific to that harness)
  .claude-plugin/plugin.json
  hooks/hooks.json
  hooks/register.ts                  registers the hooks and runs what drives them; pure rules are in state.ts, respond.ts and plugin/core/
  hooks/state.ts                     in-memory session model and pure reducers
  hooks/report.ts                    builds a Report from state
  hooks/models.ts                    model family, context windows, price table
  hooks/respond.ts                   responding from Podium (#206): asks, answers, terminal lines (pure)
  hooks/*.test.ts                    run by `claude plugin test` against the built tree
plugin/opencode/                     the OpenCode reporter (#855)
dist/<harness>/                      the release build, tracked on `main` (`npm run plugin:build:release`); `dist-dev/<harness>/` is a developer's own (git-ignored)
server/src/fleet/
  protocol.ts                        re-exports plugin/core/protocol.ts and adds the view types and validators
  ingest.ts                          Report → rows, events, blowouts, samples
  derive.ts                          SessionView, KPIs, blowout level, series
  sweeper.ts                         stale / linger / drop timers
  sse.ts                             client registry and broadcast
  routes.ts                          Express router mounted at /api/fleet
  respond.ts, respondRoutes.ts       responding from Podium (#206): the in-memory store, the mod's and the browser's routes
  peerTypes.ts, peerRoutes.ts        orchestrator messaging (#347, #412): the contract and the routes
  lockout.ts                         wrong-credential lockout shared by Admin and the sign-in to respond
  *.test.ts
server/src/storage/                  the async interfaces the server calls, and openStorage, which picks the implementation (#313)
  sqlite/                            the default adapter: schema, migrations and queries (db.ts), the stores, the lock, activity.sqlite
  postgres/                          the PostgreSQL adapter (#822): its schemas, steps and stores, over the pg driver
  mariadb/                           the MariaDB adapter (#823): its tables, steps and stores, over the mariadb driver
frontend/src/fleet/
  FleetApp.tsx, useFleet.ts (SSE + reducer), store.ts, format.ts
  components/…                       see section 8.2
  fleet.css, chat.css                layout and component styles, ported from the mockup
  tokens.css                         every color token, the one source (8.3); a color is never written outside it
  *.test.tsx
scripts/podium-sim.ts                simulator (has --help)
scripts/podium-smoke.sh              end-to-end smoke check (has --help)
scripts/podium-golden.mjs            captures a server's answers on every read route and every table's rows, and diffs two captures, to prove a refactor changed no behavior (#313; has --help)
scripts/promise-misuse.mjs            finds a Promise used as a value or left floating (a store call without await) in a tsconfig's files; `// promise-ok: <why>` allows a deliberate case; run over the repo by npm test (#809; has --help)
scripts/podium-respond-demo.mjs      seeds a throwaway server with waiting sessions to answer (#206; has --help)
scripts/podium-peers-demo.mjs        plays two people's reporters against a throwaway server to check messaging (#412; has --help)
scripts/podium-peers-seed.mjs        seeds one person's reporters and requests (and with --talk, conversations), and prints their token, to view My reporters and Traffic (#415, #417; has --help)
scripts/podium-peers-e2e.sh          starts a throwaway server from the checkout, seeds it, and runs real Claude Code sessions in tmux that load the mod with --plugin-dir, to try messaging end to end (#347; up and down, has --help and --dry-run)
scripts/podium-peers-e2e.test.ts     tests its help, argument checks and --dry-run
scripts/podiumctl.test.ts            tests for podiumctl (4.4)
bin/podiumctl                        command-line manager for the server (4.4; has --help)
Containerfile, .containerignore      the server and UI as a container image (4.4)
.dockerignore                        the same rules as .containerignore, for a Docker build (4.4)
```

`server/src/index.ts` mounts the fleet router and starts the sweeper. `frontend/src/main.tsx` only renders `Root.tsx`, which picks the page from the address with `route.ts` (`routeFor`) and renders:

- `FleetApp` for `#/` (the default);
- `FleetApp` for `#/board` (the same console with the kanban board in the middle, [8.1](08-ui/08-01-what-the-ui-must-do.md));
- `FleetApp` for `#/me/reporters` (the same console with My reporters under the top bar, [8.1](08-ui/08-01-what-the-ui-must-do.md));
- `FleetApp` for `#/me/usage` (the same console with My usage under the top bar, [8.1](08-ui/08-01-what-the-ui-must-do.md); #726);
- `FleetApp` for `#/me/memories` and the pages under it (the same console with My memories under the top bar, [13.8](13-the-brain/13-08-the-console.md); #1402);
- `FleetApp` for `#/chat` (the same console with Chat in the middle, [8.1](08-ui/08-01-what-the-ui-must-do.md); it replaced Traffic in 1.6, #1034);
- `FleetApp` for `#/traffic` (replaced by Chat; the address redirects to Chat at once, and the page's code stays until 1.9, [8.1](08-ui/08-01-what-the-ui-must-do.md));
- `HistoryView` for `#/history`;
- `AdminView` for `#/admin`.

## 4.2 Ports and addresses

- Server: `PORT` env, default `4317` (already the repo's default). Binds `127.0.0.1` unless `HOST` is set.
  The container image sets `HOST=0.0.0.0` and `PORT=4317` inside the container (4.4).
- Reporter port: `PODIUM_TLS_PORT`, default `4318`, mutual TLS only ([7.7](07-server/07-07-hardening.md), *Built-in TLS*).
- Vite dev server proxies `/api` to the server (check `frontend/vite.config.ts`; add the proxy if missing).

## 4.3 Data ownership

The mod owns what is true inside a session. The server owns time: staleness, lingering, dropping, series
(tokens per second, peak context, running count) and blowout severity. The UI owns presentation only. The
UI never computes anything it could not recompute from one `SessionView` (section 7.4).

## 4.4 Packaging, running and distribution

Added after the first build. `docs/architecture/` ("Running as a service") records how it was built.

### Image

`Containerfile` builds the server and the UI into one image:

- a build stage that runs `npm ci --ignore-scripts` and both builds;
- a runtime stage with the server's production dependencies, the two `dist` trees, a non-root user and a
  `/data` volume for the SQLite files (`podium.sqlite`, and `activity.sqlite` beside it when the Admin keeps the
  Activity history), the `openssl` package the server calls to make certificates (built-in TLS, [7.7](07-server/07-07-hardening.md)),
  and `EXPOSE 4317 4318`.

Nothing else is needed. There is no second service, unless the person chooses a database that `podiumctl` runs
([A database podiumctl runs](#a-database-podiumctl-runs), below).

### `podiumctl`

`bin/podiumctl` has no dependencies and a `bin` entry in the root `package.json`. It manages the server in one
of two modes: `container` (the default when Podman or Docker is installed) or `standalone` (a Node process on the host).
Container mode uses Podman when it is installed and Docker otherwise; `--engine podman|docker` chooses.

- Commands: `build`, `start`, `stop`, `restart`, `status`, `logs`, `health`, `url`, `token`, `config`,
  `enable`, `disable`, `shell`, `rm`, `run`, `context`, `person add`, `backup` and `restore`, and a `--help`.
- `status` exits 3 when the server is stopped.
- `--mode`, `--engine`, `--port` and `--bind` are saved in `~/.podium/config.env` (mode 0600, home overridable with
  `PODIUMCTL_HOME`).
- Built-in TLS ([7.7](07-server/07-07-hardening.md)) is always on (DECISIONS 87): there is no `--tls` option and no `PODIUM_TLS`
  setting; a `PODIUM_TLS` left in `config.env` is not read, and `podiumctl` says once that it is no longer used. A server that cannot
  make its certificates exits, and `start` and `status` show its log line. Container mode also publishes the reporter port (`PODIUM_TLS_PORT`, default 4318, mutual TLS) on
  the `--bind` address and bind-mounts the host folder `~/.podium/tls` (mode 0700) at `/data/tls`, so the CA survives
  a restart, a rebuild and a removed volume, and a person can find it and back it up. After the container starts,
  `podiumctl` checks that the mount is there and warns when it is not; the server logs `tls.storage_not_persistent`
  when `/data/tls` is not on a named volume or a bind mount. Standalone mode keeps the CA in `data/tls` beside the
  database (mode 0700).
- `rm` never deletes the TLS folder by itself: it says the folder is kept and what deleting it means.
  `rm --purge-tls --yes` deletes it, and every reporter config must then be reissued.

### Network

In container mode the port is published on `127.0.0.1` unless `--bind` says otherwise. Inside the container the
server listens on `0.0.0.0`. That is the only place the `127.0.0.1` default ([7.7](07-server/07-07-hardening.md)) is not what
the server binds.

### Token

- The first `start` generates a random `PODIUM_TOKEN` and saves it in `config.env`. It is the admin secret
  ([7.7](07-server/07-07-hardening.md)): it opens the Admin section. It cannot be used to report: a reporter connects
  with a certificate only.
- `podiumctl token` prints it. `--rotate` replaces it, and after a restart every open Admin session is over.
  People's own tokens, which are in the database, are unaffected.
- An empty value is the deliberate "auth off" setting and is passed through to the server as empty.
- Secrets reach the server through its environment, never a command line. The password of a database `podiumctl`
  runs reaches it through a file ([below](#a-database-podiumctl-runs)).

### Start on boot

`enable` and `disable` write and remove a launchd agent (macOS) or a systemd user unit (Linux).

- In container mode the unit runs `podiumctl start`. In standalone mode it runs `podiumctl run` (foreground,
  restarted only after a non-zero exit, so `stop` is not undone).
- The unit names the `node` that ran `enable`. When that is a Homebrew Cellar path
  (`<prefix>/Cellar/<formula>/<version>/bin/node`), it names `<prefix>/opt/<formula>/bin/node` instead, which a
  `brew upgrade` leaves in place.
- `status` reports a unit that does not name the current script path as stale. Running `enable` again rewrites
  it.

### A database podiumctl runs

Added for #1624 ([DECISIONS 92](../decisions/92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md)).
`podiumctl` can run PostgreSQL or MariaDB for an install, in a container of its own beside the server: "a managed database"
below. A database the person runs themselves is not a managed database.

**What does not change.** With SQLite, or with a `PODIUM_DB` URL that names a database the person runs, `podiumctl` reads no
new setting, makes no network or second container, passes the same `run` arguments and the same server environment as before,
and takes a backup from a `--dump` file as before. A test holds both installs' arguments and environment to what they were. The
server's own check that its database is reachable at start ([7.2](07-server/07-02-database.md#reaching-the-database-at-start-1624)) is a server rule and
applies to every PostgreSQL and MariaDB database, managed or not.

**The setting.**

- `PODIUMCTL_DB` in `config.env` chooses the database: `sqlite`, `postgres` or `mariadb`. Not set means `sqlite`.
  `start --db <kind>` saves it, as `--mode` and `--port` are saved, and `config set PODIUMCTL_DB=<kind>` sets it for the next
  `start` or `restart`. Any other value stops `start` with a message.
- `postgres` or `mariadb` together with a `PODIUM_DB` URL stops `start`, and the message says to unset one of the two: a person
  runs the database or lets `podiumctl` run it, never both. A `PODIUM_DB` that names a SQLite file is refused the same way.
- A managed database needs Podman or Docker, in both modes. In standalone mode with neither installed, `start` refuses and says to
  install one, or to run the database and set `PODIUM_DB`. `podiumctl` never installs a database through a package manager.
- A change of kind on an install whose current database holds data stops `start`, unless the person adds `--new-database`.
  Then `start` says what is left behind and that the old data is kept (the SQLite file, or the old volume) and comes back if the
  setting is changed back. `podiumctl` does not move data between kinds (#1635).

**What it runs.**

- PostgreSQL is `postgres:17.<patch>-alpine` and MariaDB is `mariadb:11.4.<patch>`, each pinned to one patch release, MariaDB's
  being the one the e2e suite runs. A test fails when `podiumctl`'s images name another major and minor version than the tested
  ones in `scripts/db-adapters.mjs`, or when MariaDB's patch differs from the e2e image's.
- The data is on a named volume, never a tmpfs. The database is `podium`, owned by the user `podium`. On PostgreSQL that role is
  not a superuser and cannot create databases; on MariaDB the user has every privilege on `podium` and none elsewhere. The
  image's superuser (`postgres`, or MariaDB's `root`) is kept for administration and Podium never connects as it.
- The container runs with `--security-opt no-new-privileges` and `--cap-drop ALL`, and adds back `DAC_OVERRIDE`, `SETUID` and
  `SETGID` only.
- Settings that speed the database up ship only when their gain was measured against the image's defaults; `max_connections` and
  `--shm-size` may ship for memory and reliability. `fsync`, `synchronous_commit`, `full_page_writes`,
  `innodb_flush_log_at_trx_commit=1` and the doublewrite buffer are never turned off. The settings are one list in `podiumctl`,
  and a test holds the recommended settings in [SERVER.md](../SERVER.md) equal to it.
- **Container mode.** Both containers join the network `podium-net`. The database container publishes no port, and the server
  reaches it by its container name.
- **Standalone mode.** The database container publishes its port on `127.0.0.1` only. At the first start that is the kind's usual
  port (5432 or 3306) when it is free, otherwise a free port. The port is saved as `PODIUMCTL_DB_PORT` and is not chosen again.

**Names.** None of them is a name the live install (`podium`, `podium-data`, `localhost/podium:latest`) or a test script
(`podium-test-*`, `podium-e2e-*`) uses.

| Object | Name |
|---|---|
| Containers | `podium-postgres`, `podium-mariadb` |
| Volumes | `podium-postgres-data`, `podium-mariadb-data` |
| Network (container mode) | `podium-net` |
| Password files | `~/.podium/db/` (under `PODIUMCTL_HOME` when it is set) |
| Label on each of the above | `dev.podium.podiumctl=<kind>` |

- `podiumctl` never removes or replaces a container or volume with one of these names that does not carry its label. A container
  of that name without the label stops `start` with a message, and is left alone.
- `PODIUMCTL_INSTANCE=<name>`, read from the environment and never saved, puts the instance name into the name of every object
  `podiumctl` makes, the server's container, volume and image included (`podium-<name>`, `podium-<name>-postgres`, and so on). A
  name is 1 to 20 lower-case letters and digits and is not `data`, `net`, `postgres`, `mariadb`, `test` or `e2e`. With an instance,
  `enable` and `disable` refuse. A test runs every command under an instance against a stand-in engine and fails if a call names a
  default object.

**The password.**

- The first start of a managed database makes its password, and a separate one for the image's superuser, from 24 random bytes
  written as hex. They are kept in `~/.podium/db/<kind>.password` and `~/.podium/db/<kind>-superuser.password`, each of mode 0640,
  in a folder of mode 0700 (DECISIONS 92). Neither is written to `config.env`. Each container that reads a file (the database,
  the server running as `node`, the backup client under `exec`) gets read access through the file's group, never by a looser
  mode.
- No password is ever on a command line, in a log, or in anything `podiumctl` prints. A test runs every command against a
  stand-in engine and fails if a password, or a URL holding one, appears in an argument or in the output.
- The database container reads its passwords from the files, mounted read-only (`POSTGRES_PASSWORD_FILE`,
  `MARIADB_PASSWORD_FILE`, `MARIADB_ROOT_PASSWORD_FILE`), so they are not in its environment. PostgreSQL's role `podium` is made at
  every start by SQL that `podiumctl` sends to `psql` on its standard input, as `postgres` on the container's own socket. The
  SQL holds the password's SCRAM-SHA-256 verifier, never the password.
- The server gets a `PODIUM_DB` URL with no password in it, and reads the password from its file through the server's
  password-file setting, `PODIUM_DB_PASSWORD_FILE` ([7.2](07-server/07-02-database.md#reaching-the-database-at-start-1624)). In container mode the file is mounted
  read-only into the server's container. The URL is built at each start and never written to `config.env`.
- `config` shows `PODIUMCTL_DB` and where the password file is, never the password, and `config --show-token` does not print it.

**Start order.**

- `start` checks the engine, makes `podium-net` in container mode when it is not there, recreates the database container on the
  same volume, waits up to 60 s for it to be ready (`pg_isready`, or MariaDB's `healthcheck.sh --connect --innodb_initialized`),
  and only then starts the server. A database that is not ready in time stops `start` with the last lines of the database's log,
  and the server is not started.
- Under Podman the server's container names the database container as a requirement (`--requires`), so the engine starts the
  database first even when it starts the server itself. Docker has no such option for one container, and the server's own check
  ([7.2](07-server/07-02-database.md#reaching-the-database-at-start-1624)) covers it.
- The database container has `--restart unless-stopped`, as the server's has. `enable` writes the same unit as now: `podiumctl
  start` and `podiumctl run` start the database first.

**The other commands.**

- `stop` stops the server, then the database (`stop -t 30`, so it shuts down cleanly). The data is kept. `restart` is `stop`
  then `start`.
- `status` adds a `database:` line with the kind, the version, the container's state and health, and the volume (and the port in
  standalone mode), and says when the database runs while the server is stopped.
- `logs --db` shows the database's log, with `-f` and `--tail` as for the server. `shell --db` opens `psql` or `mariadb` inside the
  database's container as `podium`.
- `rm` removes the database's container and keeps its volume. `rm --purge --yes` also deletes the volume, the network and
  `~/.podium/db/`, and says so first.
- `backup` and `restore` dump and load a managed database themselves ([13.9](13-the-brain/13-09-storage-limits-and-retention.md#139-backup-and-restore)).
- **Upgrades.** Each `start` recreates the database container, so a new pinned patch reaches the install at its next start, on
  the same volume. MariaDB runs with `MARIADB_AUTO_UPGRADE=1`. `start` refuses a PostgreSQL volume whose `PG_VERSION` names
  another major than the image's, and names the volume and both versions.

### The mod is not containerized

The mod runs inside each agentic harness process (Claude Code or OpenCode) and posts to the address in its reporter config file. It is installed from
`eengelking-marketplace`:

- `eengelking/skills` lists `podium-reporter` in its `.claude-plugin/marketplace.json` with a `git-subdir`
  source pointing at the built `dist/claudecode` on this repo's `main` branch, which holds only releases. Use a full `https://` URL; the `owner/repo` shorthand
  clones over SSH.
- Users run `/plugin install podium-reporter@eengelking-marketplace`.
- This repo carries no marketplace file.
- The mod's version is set in `plugin.json` and in `VERSION` in `hooks/register.ts`, kept equal by
  `scripts/versions.test.ts`.
- The mod has no `token` option (#683): a reporter connects with a certificate, and the options are set with `/plugin configure`.
- To work on the mod, run `npm run plugin:build` and then `claude --plugin-dir dist-dev/claudecode`.

---

<!-- nav:start -->
---

Previous: [3. Glossary](03-glossary.md) · Up: [Specification](README.md) · Next: [5. The Claude Code mod API: everything the reporter needs](05-mod-api/README.md)
<!-- nav:end -->
