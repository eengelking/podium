---
title: "Running the server"
description: "Start the Podium server, keep it running, control who can reach it and change the settings that alter how it behaves."
group: Running it
---

# Running the server

This page is for whoever runs the Podium server: how to start it and keep it running, who can reach it, and
the settings that change how it behaves. To set Podium up for the first time, start with the
[user guide](user-guide/02-set-it-up.md). The reporter that sends the data, for Claude Code and OpenCode, is in [REPORTER.md](REPORTER.md).

Contents:

- [Run it with podiumctl](#run-it-with-podiumctl)
  - [Auth token](#auth-token)
  - [Admin and per-person tokens](#admin-and-per-person-tokens)
  - [Several people on one Podium](#several-people-on-one-podium)
  - [Built-in TLS](#built-in-tls)
  - [Moving from a token to a certificate](#moving-from-a-token-to-a-certificate)
  - [Orchestrator messaging](#orchestrator-messaging)
  - [Session recording](#session-recording)
  - [The release check](#the-release-check)
  - [A page on another site](#a-page-on-another-site)
  - [Behind a reverse proxy](#behind-a-reverse-proxy)
    - [Failed requests are limited](#failed-requests-are-limited)
  - [More settings](#more-settings)
  - [Start on boot](#start-on-boot)
- [Server settings](#server-settings)
- [Using PostgreSQL](#using-postgresql)
- [Using MariaDB](#using-mariadb)
- [Backup and restore](#backup-and-restore)
- [What it costs to run](#what-it-costs-to-run)

## Run it with podiumctl

`bin/podiumctl` starts, stops and watches the server without a dev setup. It has no dependencies of its own
and runs Podium in one of two modes:

- **Container.** Podman, the default when it is installed, or Docker (`--engine docker`).
- **Standalone.** A plain Node process on the host.

Install it on your PATH from the repo with `npm link`, or run `bin/podiumctl <command>` (no `node` in
front) or `npm run podiumctl --`.

```sh
git clone https://github.com/eengelking/podium.git && cd podium && npm link
podiumctl start                     # builds the image on first use, then runs it on http://127.0.0.1:4317
podiumctl status                    # mode, state, health, URL, boot setting (exit 3 when stopped)
podiumctl logs -f                   # follow the log
podiumctl restart                   # after changing the config
podiumctl stop
podiumctl enable                    # start on boot / login (launchd on macOS, systemd user unit on Linux)
podiumctl disable
podiumctl start --mode standalone   # no container: needs `podiumctl build --mode standalone` once
podiumctl rm --purge --yes          # remove the container, its data volume and the image
podiumctl backup DIR                # with the server stopped; see "Backup and restore" below
podiumctl restore DIR --yes
```

`--mode`, `--port` and `--bind` are saved, so later commands reuse them. Where the data lives:

- Container mode keeps the database in the Podman volume `podium-data`. On SQLite, if the Admin keeps Activity history it adds a
  second file, `activity.sqlite`, in the same folder.
- Standalone mode keeps it in `~/.podium/data/`, with `activity.sqlite` beside it when Activity history is kept (on SQLite).
- On PostgreSQL or MariaDB there is no second file: the Activity history is in the database you name with `PODIUM_DB`
  (the `podium_activity` schema on PostgreSQL, tables of its own on MariaDB).
- `podiumctl start --db postgres` (or `--db mariadb`) has `podiumctl` run that database for you, in a container of its own
  beside the server, on the volume `podium-postgres-data` (or `podium-mariadb-data`), in either mode. Podman or Docker must
  be installed. The choice is saved as `PODIUMCTL_DB`, and it is refused together with `PODIUM_DB`: run the database yourself
  or let `podiumctl` run it. The database starts first and the server once it is ready. Its passwords are made on the first
  start and kept in `~/.podium/db/`, and each container reads them from a file, so none is on a command line or in a
  container's environment. It runs with the recommended settings below and nothing else. `stop`, `status`, `logs --db`,
  `shell --db`, `rm` and `rm --purge --yes` cover it too (`podiumctl --help`). It was tested under rootless Podman; under
  Docker it is untested.

By default, container mode publishes the port on `127.0.0.1` only. `--bind` sets the address it publishes on.

### Auth token

The first `start` generates a random token and saves it as `PODIUM_TOKEN` in `~/.podium/config.env`
(mode 0600).

- `podiumctl token` shows it at any time. `podiumctl token --rotate` makes a new one.
- This is the **admin secret**. It opens the Admin section (below), for setting Podium up and as a backup way in. The default Admin
  does not use `podium-reporter`: make a person (below) and give their reporter a config
  ([Moving from a token to a certificate](#moving-from-a-token-to-a-certificate)). A reporter cannot send the admin secret: since 1.8 the
  reporter routes take a certificate and nothing else ([DEPRECATIONS.md](DEPRECATIONS.md#reporter-tokens-over-plain-http)).
- To run without auth, `podiumctl config set PODIUM_TOKEN=` (empty on purpose). Admin is switched off then,
  because nothing would protect it.

### Admin and per-person tokens

When several people report to one Podium, open **Admin** (`#/admin`, or the button in the top bar's upper
right once you are signed in to the console as an Administrator) and sign in with the name `Admin` and the
admin secret. No person is made for you: Admin creates each person, with their console token (shown once) and their reporter
config. A token only works with the name it was made for, so a leaked token alone cannot claim someone else's name. A person signs in to
the console with their name and token whenever authentication is on, and that stays; only `podium-reporter` moves from the token to the
certificate.

Tokens are stored hashed, so Podium cannot show one again. They travel in a header, so a token over HTTP needs a trusted network or a TLS
proxy, which is one reason a reporter uses a certificate and not a token.

Admin locks after 10 idle minutes and when someone else signs in to the console in the same browser, and five wrong names or tokens lock it for 15 minutes. Admin's pages (people,
groups, reporters, settings, model prices, certificates, the admin log) are in the "Admin" section of
[docs/user-guide/](user-guide/README.md).

### Several people on one Podium

The server listens on `127.0.0.1` by default, so only your own machine can reach it. To let other people
report to it:

1. Restart it on an address the others can reach: `podiumctl restart --bind 0.0.0.0` (all interfaces), or
   the one interface they use. The container then publishes the port on that address too.
2. Allow the port (4317 by default) in the firewall for the people who need it and no one else.
3. The server refuses a request whose `Host` is a name it does not expect (see
   [A page on another site](#a-page-on-another-site)). With `0.0.0.0` an address typed in the bar
   (`http://192.168.1.5:4317`) works as is. With [built-in TLS](#built-in-tls) on, a wildcard bind adds nothing to the
   serving certificate, so list the address people type here too. To reach it by a name, list the name, then restart:

   ```sh
   podiumctl config set PODIUM_ALLOWED_HOSTS=box.lan
   podiumctl restart
   ```

4. Make each person in Admin > People (or with `podiumctl person add <name> --host <the name or address they reach the server by>`).
   Give them their console token and their reporter config, which names the reporter port. They save the config in `~/.podium/` (see
   [Moving from a token to a certificate](#moving-from-a-token-to-a-certificate) and [REPORTER.md](REPORTER.md#over-tls)). A reporter needs
   that config: a token no longer lets one report, and a reporter that has only a token is refused.
5. Once a session reports with a person's reporter config, the console groups the wall by person (see "People" in
   [docs/user-guide/](user-guide/README.md)).

**What this exposes.** Reading the console needs no token, so anyone who can reach the port sees every session:
names, machines, paths, branches, plan steps, commands from failed calls and the excerpts listed under
[What leaves the session](REPORTER.md#what-leaves-the-session).

- Console tokens and the console itself cross the network in plain HTTP, so use a network you trust or put a TLS proxy in front. Reports
  and answers are encrypted on the reporter port by [built-in TLS](#built-in-tls), which is always on; on a server with sign-in a reporter has no plain-HTTP way in.
- A person's token can delete only that person's sessions (and sessions with no name). The admin secret can
  delete any, and the owner is told.
- The name shown on a session comes from the certificate that sent it. With the server's auth turned off every
  session is Unassigned, because then anyone could claim any name.
- Per-person read permissions are not part of Podium.

### Built-in TLS

Podium can open a second port for reporters, with its own certificate authority (CA), so reports and answers are
encrypted on the network and each reporter proves who it is with a certificate. The console and Admin stay on plain HTTP:
Podium does not serve HTTPS to browsers, and a person who wants it puts a proxy in front. It is **always on** (DECISIONS 87), and the server always opens the reporter port: the
reporter certificate is the only way a reporter connects, and a token over plain HTTP was removed in 1.8
([DEPRECATIONS.md](DEPRECATIONS.md#reporter-tokens-over-plain-http)). The design is in [docs/spec/](spec/07-server/07-07-hardening.md) (*Built-in TLS*) and
DECISIONS 42 and 86. This section is the walk-through, in the order you do it. To move reporters that use a token, follow
[Moving from a token to a certificate](#moving-from-a-token-to-a-certificate).

**1. It is on.**

```sh
podiumctl start                # TLS is always on; run it directly and it is on too
podiumctl status               # the "tls:" line shows the reporter port; "reporters:" counts certificate and token
```

There is no setting that turns TLS off (DECISIONS 87). The server needs `openssl` to make its CA, and the container image has it. If
`openssl` is not installed, or the CA folder cannot be written, or the reporter port is taken, the server does not start: it logs an error
with a stable code and the cause (`tls.openssl_missing` for a missing `openssl`, with how to install it; `tls.failed` with a `code` of
`TLS_CERTIFICATE`, `TLS_PORT` or `TLS_LISTEN` for the rest) and exits with status 1, and the console does not come up on HTTP either.
`podiumctl start` shows that line, and `podiumctl status` shows it as `problem:` while the server is stopped. Fix the cause and start
again. A `PODIUM_TLS` left in an old `config.env` is not read: `podiumctl` says so once, and `podiumctl config unset PODIUM_TLS` removes it.

The first start makes a CA and a serving certificate. HTTP stays on `4317` for the console and Admin; a reporter is refused there
on a server with sign-in. The reporter port is `4318` (change it with `PODIUM_TLS_PORT`): HTTPS that accepts only a valid reporter
certificate, and serves only what a reporter calls. If people reach the server by a name, set `PODIUM_ALLOWED_HOSTS=box.lan` before the first start, since
the serving certificate carries `localhost`, `127.0.0.1` and those names, plus the bind address in standalone mode. In container mode the server binds `0.0.0.0` inside, so `--bind` adds nothing: list every name or address people type. Adding a name later needs **Renew now**
on Admin > Server > Certificates. The CA lives in `~/.podium/tls` (container mode) or `data/tls` beside the database
(standalone). It holds the CA key, so back it up and keep it private. `podiumctl rm` keeps it; `podiumctl rm --purge-tls
--yes` deletes it, and then every reporter config must be reissued.

**2. Nothing to trust in a browser.** The console is plain HTTP on `4317`, so a browser needs no CA and shows no
warning. The reporter never needs one installed either: it reads the CA from its own config file and installs nothing on
your machine. To check which CA a config carries, open Admin > Server > Certificates, copy the CA's SHA-256 fingerprint and
compare it with the one in the config.

**3. Give each person a reporter config.** No person is made for you, and the default Admin (the admin secret) does not report. After
`podiumctl start` or `status` on a server with no people, `podiumctl` says: `No people yet. Create the first person with: podiumctl person add <name>.`
Do that, or use Admin > People:

```sh
podiumctl person add <name> [--out FILE] [--host NAME[:PORT]]
```

It signs in with the admin secret from `config.env`, creates the person, prints `Console token (shown once, keep it safe): <token>`
and writes the reporter config to `~/.podium/reporter-config-<name>-<epoch>.pem` (mode 0600, in a 0700 folder). It never overwrites a file and never
prints the key. `--out FILE` writes the config somewhere else, for another machine (copy it into `~/.podium` there). `--host NAME` sets the address the
config names, which must be one the server accepts (`PODIUM_ALLOWED_HOSTS`); `--host NAME:PORT` is sent as it is, for a console reached on another port (a proxy),
and `NAME` alone uses the console's HTTP port. podiumctl locks the Admin session again when it is done. Give the person the token; the config goes on the machine that runs their reporter.

In Admin > People, **Create user** (or **Reissue config** on an existing
person) shows a `reporter-config-<name>-<epoch>.pem` file once. Podium keeps no copy of the key, so save it then. The
person puts it in `~/.podium/` (`%USERPROFILE%\.podium` on Windows, where there is no `chmod`), runs `chmod 600` on it, and starts Claude Code or OpenCode on a machine that has `node`. A session with no name of its own takes the file's name, so
nothing else needs setting. A name the session already has (the `userName` option or `PODIUM_USER`) must be the file's
name, or the status line (on OpenCode, a console line) says "wrong config for this name" and names where the other name came from. The server address in the file is the one your
browser used when you created the person, plus the reporter port, so create people from the address they will reach. A person with files for more than one server chooses between them with a
context ([REPORTER.md](REPORTER.md#contexts-more-than-one-podium-server)). The
steps and the errors the status line (or OpenCode's console line) can show are in [REPORTER.md](REPORTER.md#over-tls).
A person has one live certificate. For several machines, copy the same file to each; a reissue revokes the earlier certificate on all of them.

**4. Plain HTTP.** There is nothing to decide: on a server with sign-in the HTTP port refuses reporter traffic from everywhere, the server's own loopback address
included, and a reporter without its config sends nothing. (A server with no sign-in, an empty `PODIUM_TOKEN`, has no people to hold a certificate and takes an open report over HTTP as before.) A server in a container never had a way in for a reporter on its host, because that reporter arrives from the container network. The console stays on HTTP, so an Admin can always sign in.

**Revoking.** **Revoke certificate** stops the reporter that uses the certificate, and the reporter has no token to fall back to. The
person can still sign in to the console with their token. **Revoke token** (which revokes the certificate too) or **Revoke all** cuts the person off.

**When a certificate expires.**

- **A person's certificate** renews itself at 30 days left (half its lifetime for a certificate that lasts under 60 days).
  There is no grace after it expires: the reporter cannot connect to the reporter port, and its status line (on OpenCode, a console line) says the
  certificate expired on a date and that an Admin must generate a new one. Admin > People warns before that happens, with
  a *lapses soon* badge. After an expiry or a revoke, choose **Reissue config** for the person and send them the new file.
- **The serving certificate** renews itself when 30 days are left (the setting is on Admin > Server > Certificates), checking at every start and once a day. A failed renewal shows in
  red on the Certificates page and in the header pill. **Renew now** tries again.
- **The CA** lasts 10 years. Rotate it before then with **Rotate CA…**, which keeps old reporters working through an
  overlap. If the CA expired or its key leaked, use **Rotate CA and end the overlap now**, then reissue every config.
- **You cannot sign in because the certificate expired.** That cannot happen: the console is plain HTTP and never
  uses a certificate, so you can always sign in at `http://<host>:4317` with your name and token, or `Admin` and the
  admin secret.

**What TLS stops, and what it does not.** It stops snooping on tokens, reports and answers, a person in the middle, a
host that pretends to be the server, replayed traffic, a stolen database giving up usable reporter credentials, and an
expired or revoked certificate being used. It does not protect the console, which is plain HTTP, so put a proxy in front
of it if people reach it over a network you do not trust. It does not stop a stolen config file (the key is in it, so revoke the
certificate), a stolen console token, anything running as the same user on a reporter's machine, or a stolen `/data/tls`, which holds the CA key and means an emergency rotation and a
reissue for everyone. [.github/SECURITY.md](../.github/SECURITY.md#built-in-tls) has the full list.

**A real name.** A server with a public name can already sit behind a TLS proxy ([Behind a reverse proxy](#behind-a-reverse-proxy)).
Uploading your own certificate to Podium, and ACME, are not supported.

### Moving from a token to a certificate

This is the one place that owns the steps. A reporter that connected with a token over plain HTTP stopped working in 1.8
([DEPRECATIONS.md](DEPRECATIONS.md#reporter-tokens-over-plain-http)); a reporter connects with a reporter config (a certificate) on the
reporter port, and the setting **Allow reporters to connect over HTTP** is gone. A reporter that has no config reports nothing until it has one.

**Where you start.**

- **A fresh install.** TLS is on and there are no people. Go to step 2 and make the first person.
- **An existing install with token reporters.** The people already exist; give each one a config in step 2 with **Reissue config**, not
  **Create user**. Until a machine has its file it reports nothing.

**The steps.**

1. **TLS is on.** It always is. Run `podiumctl status` and look for the `tls:` line with the reporter port. If the server is not running and
   `status` shows a `problem:` line, the server could not make its certificates (`tls.openssl_missing` or `tls.failed`): fix the cause
   (`openssl` missing, the CA folder not writable, the port taken) and start again. In a container the reporter port has to be published (`podiumctl` does it).
2. **Make the person's config.** For a new person, `podiumctl person add <name>` (see "Give each person a reporter config" above), or Admin > People >
   **Create user**. For an existing person, Admin > People > **Reissue config**. The Admin's own default sign-in (the admin secret) is not a person
   and does not report. The person's console token and the config are two different things: the token stays their console sign-in, the config
   is what their reporter uses.
3. **Put it where the reporter finds it.** Save the file in `~/.podium/` on the machine that runs the reporter (`chmod 600`), or point
   `PODIUM_REPORTER_CONFIG` at it. The reporter looks in this order: `PODIUM_REPORTER_CONFIG`, the context `PODIUM_REPORTER_CONTEXT` names, the
   current context in `~/.podium/contexts.json`, then the newest `reporter-config-*.pem` in `~/.podium/`. Start a new session: one already running
   does not pick it up.
4. **Confirm it connects on the reporter port.** In the session, `/podium` shows a `Sign-in:` line that names the config file and `TLS: connected
   over HTTPS`. A person also sees their own machines on **My reporters**, and a machine that tried a token is listed there as **Revoked**, with
   the steps to connect it. The server remembers who was refused (for 30 days after the last refusal, or until that reporter connects with a
   certificate).

**Several machines.** A person has one live certificate. Copy the same config file to each machine's `~/.podium/` (or write it elsewhere with
`podiumctl person add <name> --out FILE`, then copy it). **Reissue config** makes a new certificate and revokes the earlier one on every machine
that has it, so after a reissue each machine needs the new file. Podium does not make one certificate per machine.

**A single machine on loopback.** The server and the reporter on one machine need a config too: there is no loopback exception. With the
server in a container, a reporter on the same host reaches the published port and arrives from the container network, and needs its config
as well. `podiumctl person add` writes the config to `~/.podium/` on that machine, where the reporter finds it with no setting.

**Container and standalone mode.** The steps are the same. `podiumctl` runs both with TLS on (always), keeps the CA in `~/.podium/tls` (container) or
`~/.podium/data/tls` (standalone), and `person add` works in both. It signs in to the running server, so the server must be started first. The
console stays on plain HTTP in both ([DECISIONS 86](decisions/86-tls-is-on-by-default-and-the-admin-makes-each-person-a-certificate.md)).

### Orchestrator messaging

One person's orchestrators can find and message each other through the server, between that person's own
reporters only. It is off until an Admin turns on **Orchestrator messaging** (`peer-messaging`) in Admin >
Settings > Feature flags; each change is written to the Admin log as `feature_changed`. It also needs the
server's auth on, a person's reporter config on each machine, and the reporter's `peers` option
on each machine. The rules are in [docs/spec/](spec/07-server/07-07-hardening.md#orchestrator-messaging-347).

- While the flag is on, Admin > Settings has an **Orchestrator messaging** section with four limits for every link
  on the server: round trips before a person approves (10), messages per minute on a link (6), the longest message
  (20,000 characters) and how many days a conversation is kept (30). A person can make the first three stricter on
  their own links, never looser. Each change is written to the Admin log as `peer_limits_changed`.
- Admin > Reporters > a reporter has a **Messaging** section, where an Admin proposes rights for the owner to accept
  and pauses every link of that reporter at once.
- Turning the flag off keeps the rights and limits and drops every message still waiting.

[MESSAGING.md](MESSAGING.md) walks through the whole setup, with the ranges in [Limits](MESSAGING.md#limits); the
Admin's screens are under "Admin" in [docs/user-guide/](user-guide/05-admin/06-settings.md).

### Session recording

A session can be recorded whole and replayed later. It is off until an Admin turns on **Session recording**
(`session-recording`) in Admin > Settings > Feature flags; the change is written to the Admin log as `feature_changed`.
It needs the server's auth on (the switch is unavailable with no token), a choice by the session's owner or an Admin,
and the reporter's `sessionRecording` option on the machine. The rules are in
[docs/spec/](spec/06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353) and the whole feature is in [REPLAY.md](REPLAY.md).

- While the flag is on, Admin > Settings has a **Session recording** section with three limits: how long a recording is
  kept (6 hours, 1 hour to 7 days), the disk budget for all recordings (4 GB) and the limit for one session (512 MB).
  Each change is written to the Admin log as `recording_settings_changed`. A shorter keep time removes recordings that
  are already older.
- Recordings are stored with the Activity history: in `activity.sqlite`, beside the main database, on SQLite, and in the `podium_activity` schema or tables of their own on PostgreSQL and MariaDB. Reporters send a batch every 5 seconds per
  recorded session, so the server's disk use follows the number of recorded sessions: about 9.5 MB an hour for each
  busy loop in simulated traffic, 38 MB an hour for a busy session of four loops. The disk budget is a safety stop:
  reaching it stops every recording.
- The **Recordings** table on the same page lists every recording with its owner, who started it, state and size, and
  stops, opens or deletes any of them. Stored activity lists them with Source set to Recordings.
- Turning the flag off stops every recording and keeps what is stored until it expires.

### The release check

Once a day the server asks `api.github.com` for the latest Podium release, and the wall shows a notice when it is newer
than the version running ([docs/spec/](spec/06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml)).
It is one HTTPS request with no body and nothing about your install in it. It is on by default. For a server that must
not make outbound calls, turn **Release check** off in Admin > Settings > Feature flags and the server makes no request.
A firewall that blocks the request needs no change: the check fails quietly and shows nothing.

### A page on another site

A web page can point its own name at `127.0.0.1` after it has loaded (DNS rebinding) and then read the
console's open routes as if they were its own. So the server answers `403` to any request whose `Host` is
not one of these:

- `127.0.0.1`, `localhost` or `[::1]`
- the `--bind` address
- a name in `PODIUM_ALLOWED_HOSTS` (comma-separated; the port is not compared)

A server bound to `0.0.0.0` or `::` also takes any IP address, which a page cannot rebind. The refusal is
logged as `http.host_refused` with the host and nothing else. The reasoning is in
[docs/decisions/](decisions/33-refusing-a-host-the-server-does-not-expect.md).

### Behind a reverse proxy

Behind a TLS proxy every request seems to come from the proxy: the Admin log shows its address, five wrong
tries by one person lock everyone out, and the session cookies are not marked `Secure`. Tell the server which
hops to believe:

```bash
podiumctl config set PODIUM_TRUST_PROXY=10.0.0.5   # the proxy's address, a range (172.16.0.0/12) or a hop count (1)
podiumctl restart
```

- It takes a hop count, or addresses and ranges separated by commas, and the names `loopback`, `linklocal` and
  `uniquelocal`. It is off by default. `true` is refused, and a value that does not parse stops the server at start.
- Then `X-Forwarded-For` and `X-Forwarded-Proto` are read only from those hops, so a client cannot choose its
  address or scheme from anywhere else.
- **Warning:** name only a proxy that overwrites `X-Forwarded-For`. A hop that passes a client's header through
  lets that client choose its source, which defeats the lockouts. A very wide range (`0.0.0.0/0`) or a hop count
  larger than your proxy chain has the same effect; the server accepts them, so choose the value with care.
- In container mode the proxy reaches Podium through the published port, so its address inside the container may
  be the network's gateway rather than the proxy's own; check the `source` in Admin's log after turning it on.

#### Failed requests are limited

Alongside the lockouts for wrong secrets, one address may make 300 failed requests a minute (a response of 400 or
more) to `/api`. The next one gets `429` with `Retry-After` until the minute is over, and the first refusal in a
window is logged as `auth.throttled`. Successful requests are never counted, so a busy reporter or an open console
does not trip it. Any response of 400 or more counts, a `404` or `409` included.

- Past the limit, that address's valid requests are refused too until the minute is over.
- The address is the one Express sees, so behind a proxy the limit follows `PODIUM_TRUST_PROXY` above. Without it,
  every client behind the proxy (and every local client on `127.0.0.1`) shares one address, and one scanner can
  use up the limit for all of them.
- To change the limit, set `PODIUM_FAILURE_LIMIT` to a whole number of failed requests a minute
  (`podiumctl config set PODIUM_FAILURE_LIMIT=1200`, then `podiumctl restart`). A value that is not a whole number
  of at least 1 stops the server at start.

### More settings

Other settings (`STALE_AFTER_MS`, `RETAIN_*`, the `PODIUM_LOG_*` logging settings, and so on, see
[Server settings](#server-settings)) are set with `podiumctl config set KEY=VALUE` and applied on
`restart`.

- "Logs" in the [user guide](user-guide/07-logs.md) covers what the server logs, sending it to VictoriaLogs, and
  pointing an agent at it.
- Set `PODIUMCTL_HOME` to keep `podiumctl`'s files somewhere other than `~/.podium`.
- `podiumctl --help` lists everything.

### Start on boot

`podiumctl enable` sets this up. In container mode the boot service runs `podiumctl start`, which also
starts the Podman machine on macOS. In standalone mode it runs the server in the foreground and restarts it
if it crashes.

On Linux, `loginctl enable-linger $USER` makes the user unit start before you log in.

## Server settings

These are environment variables (see `.env.example`). Under `podiumctl` you set them with
`podiumctl config set`, and it chooses `PORT` and `HOST` itself, and `PODIUM_DB` unless you set it to a PostgreSQL or MariaDB URL.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4317` | Server port (the Vite proxy follows it) |
| `HOST` | `127.0.0.1` | Bind address. Change it only to let other machines reach the server (see [Several people on one Podium](#several-people-on-one-podium)) |
| `PODIUM_DB` | `data/podium.sqlite` | The database. A path or `:memory:` is a SQLite file. `postgres://user:password@host:5432/dbname` (or `postgresql://`) is a PostgreSQL 17 database (see [Using PostgreSQL](#using-postgresql)): it must exist, the server makes its own schemas (`podium` and `podium_activity`) in it, one server per database (a second one stops at start), and nothing is copied from a SQLite file. `mariadb://user:password@host:3306/dbname` is a MariaDB 11.x database (tested on 11.4), with the same rules: it must exist, the server makes its own tables in it, one server per database (see [Using MariaDB](#using-mariadb)). An unknown `kind://` stops the server at start, and the log and `/health` show `host:port/dbname`, never the user or the password. A database URL with an `@` in its database name, which three slashes or an unencoded `/` in the password make, stops the server at start without repeating the URL, and so does a database URL with its scheme mistyped or left out (`postgres:/…`, `Postgres://…`, `user:password@host/db`); write `./` before a SQLite file whose name looks like that (`podiumctl` uses `/data/podium.sqlite` in the container and `~/.podium/data/podium.sqlite` standalone). On SQLite a second file, `activity.sqlite`, is created beside it when the Admin keeps Activity history or turns on Session recording; on PostgreSQL that history is the schema `podium_activity` in the same database, and on MariaDB it is tables of its own in the same database |
| `PODIUM_DB_PASSWORD_FILE` | not set | The path of a file that holds the database password, for PostgreSQL or MariaDB, so the password is not in `PODIUM_DB` or in the server's environment. The server reads it once at start and drops one trailing newline; nothing else is trimmed. `PODIUM_DB` then names the user and no password (`postgres://podium@host:5432/podium`). The server does not start when the file cannot be read or is empty, when `PODIUM_DB` holds a password as well (give it one way), or when `PODIUM_DB` is a SQLite file. Without this setting a URL that holds its password works as before. Whichever way the password comes, at start the server waits up to 60 s for a database that cannot be reached yet, and stops at once on a wrong password, an unknown user or database, or a refused TLS connection, logging the database's reason without the password |
| `PODIUM_DATA_DIR` | the folder of `PODIUM_DB` | Folder for what the server keeps beside the database: the TLS CA (`tls/`) and `server-version.json`, the version a [backup](#backup-and-restore) records. Only needed when `PODIUM_DB` is not a file; a database that is not a file (PostgreSQL, MariaDB) stops the server at start without it. `podiumctl` sets it for you: `/data` in the container, else `~/.podium/data` for a database on the network |
| `PODIUM_HOST_HOME` | the server's own home | Home directory to show as `~` in session paths. `podiumctl` sets it to your home in the container, where the server's own home is `/home/node`. Ignored unless it is an absolute path |
| `PODIUM_TOKEN` | empty | The admin secret. When set, the server has sign-in: `POST /api/fleet/report`, `POST /api/fleet/hook` and the other reporter routes take a client certificate on the reporter port and nothing else (a token is refused there), and `DELETE /api/fleet/sessions/:id` requires `X-Podium-Token` (this or a person's token). It also opens Admin |
| `PODIUM_TLS` | not read | Removed in #683 (DECISIONS 87): TLS is always on, and a value here, `off` included, changes nothing. The server creates a CA and opens a second port for reporters (HTTPS, client certificate required) beside the HTTP console. If it cannot (OpenSSL missing, the CA folder not writable, the port taken) it logs the error with its code and exits with status 1, and the console does not come up. Container mode keeps the CA in `~/.podium/tls` on your machine (standalone: `data/tls` beside the database): back that folder up and keep it private, because it holds the CA key. `podiumctl rm` keeps it unless you add `--purge-tls --yes`. Under rootless Podman on Linux the folder belongs to the container's user, so read or delete it with `podman unshare` |
| `PODIUM_TLS_PORT` | `4318` | The reporter port on your machine (`podiumctl` maps it to 4318 inside the container and tells the server the port on your machine, so a reporter config names that one) |
| `PODIUM_TLS_PUBLIC_PORT` | the listening reporter port | The reporter port people reach the server on, which goes into each reporter config. `podiumctl` sets it in container mode to your `PODIUM_TLS_PORT`. Set it yourself only when something else maps the port (a forwarder or a container you run by hand) |
| `PODIUM_ALLOWED_HOSTS` | empty | Extra `Host` names the server accepts, comma-separated (see [A page on another site](#a-page-on-another-site)) |
| `PODIUM_FAILURE_LIMIT` | `300` | Failed requests (a response of 400 or more) one address may make to `/api` in a minute before its requests get `429` (see [Failed requests are limited](#failed-requests-are-limited)). A value that is not a whole number of at least 1 stops the server at start |
| `PODIUM_COMPRESSION` | `on` | `on` gzips `GET /api/fleet/state` for a client that sends `Accept-Encoding: gzip` (the large fleet's 1.39 MB becomes about 171 KB), and the console's own files (the script, the stylesheet and the page; the script goes from about 900 KB to 255 KB), which are gzipped once per process and kept; a client that does not accept gzip, such as a script, gets plain bytes. `off` never compresses either, for a proxy that mishandles the encoding. The event stream is never compressed (SPEC 7.6). A value other than `on` or `off` stops the server at start |
| `PODIUM_TEST_TIMINGS` | off | For the end-to-end suite only. Never set it on a real server. `1` lets the six `PODIUM_TEST_*` times below take effect. One of them set without it stops the server at start, and so does a value here other than `0` or `1` (SPEC 7.7) |
| `PODIUM_TEST_ADMIN_IDLE_MS` | `600000` | Test only. Milliseconds Admin may sit idle before it locks (10 minutes). Needs `PODIUM_TEST_TIMINGS=1`. A value that is not a whole number from 1 to 999999999 stops the server at start |
| `PODIUM_TEST_SIGN_IN_IDLE_MS` | `43200000` | Test only. Milliseconds a sign-in to respond may sit idle before it ends (12 hours). Same rules as above |
| `PODIUM_TEST_LOCK_MS` | `900000` | Test only. Milliseconds five wrong tries lock an address out of Admin's unlock and the sign-in to respond (15 minutes). Same rules as above |
| `PODIUM_TEST_READ_LIVE_MS` | `30000` | Test only. Milliseconds an Admin's read of a person's content stays live after its last ping, so the person's red notice shows (30 seconds). The server sends the page half of it as its ping interval, in place of 15 seconds. Same rules as above |
| `PODIUM_TEST_SIGN_IN_CHECK_MS` | `60000` | Test only. Milliseconds between the page's checks that its sign-in is still there (once a minute). The server sends it to the page on `/api/fleet/respond/me`. Same rules as above |
| `PODIUM_TEST_REPORTING_MS` | `120000` | Test only. Milliseconds a reporter heard from stays Reporting before it is Idle (2 minutes), on the Reporters page and in My reporters. The storage is opened with it, on every database. Same rules as above |
| `PODIUM_TRUST_PROXY` | off | The reverse-proxy hops whose `X-Forwarded-For` and `X-Forwarded-Proto` the server believes (see [Behind a reverse proxy](#behind-a-reverse-proxy)) |
| `TZ` | the server's own zone | Timezone whose midnight starts "today" for "Est. cost today". `podiumctl` gives the container your host's zone; set it with `podiumctl config set TZ=Europe/Berlin` to override |
| `STALE_AFTER_MS` | `15000` | A session not heard from this long shows as stale |
| `HOOK_STALE_AFTER_MS` | `600000` | Same as `STALE_AFTER_MS`, for sessions known only from settings hooks (they send no heartbeat) |
| `DROP_AFTER_MS` | `60000` | A stale session leaves the fleet after this much more |
| `LINGER_MS` | `8000` | An ended session stays on screen this long |
| `DETACHED_HIDE_AFTER_MS` | `60000` | A session nobody is attached to (a background job left running after `/exit`) shows dimmed this long, then is set aside behind a "background sessions hidden" line |
| `RETAIN_SAMPLES_MS` | 24 hours | Per-second chart samples kept |
| `RETAIN_EVENTS_MS` | 30 days | Activity events kept |
| `RETAIN_SESSIONS_MS` | 30 days | Ended sessions kept |
| `RETAIN_ADMIN_LOG_MS` | 90 days | Admin log entries kept; the newest 100 are always kept |
| `RETAIN_ROLLUP_MS` | 395 days | Daily reporting summaries kept (Admin > Reporting). They hold counts, tokens, cost and names, never session content |
| `PODIUM_LOG_LEVEL` | `info` | Lowest log level printed and shipped: `debug`, `info`, `warn` or `error`. `debug` adds one line per HTTP request, and in the text format the session, reporter, sweep and Admin lines. A refused credential prints at `warn` without it, folded to one line a minute per route, source and reason |
| `PODIUM_LOG_FORMAT` | `text` | `text` prints each line's message, as before; `json` prints one JSON object per line, with no folding |
| `PODIUM_LOG_SHIP_URL` | empty | Also push every log line to this endpoint, such as a VictoriaLogs server (`http://HOST:9428`; `/insert/jsonline` is added). Empty means nothing leaves the machine |
| `PODIUM_LOG_SHIP_HEADERS` | empty | Headers for that endpoint, `Name=Value;Name2=Value2` (for example `Authorization=Bearer ...;AccountID=1`). Never printed or logged |
| `PODIUM_LOG_SHIP_BUFFER` | `2000` | Log lines kept while the endpoint is down; past that the oldest are dropped |

Sessions, agents and events are stored in SQLite (Node's built-in `node:sqlite`), or, when `PODIUM_DB` is a
`postgres://` URL, in PostgreSQL (see [Using PostgreSQL](#using-postgresql)), or, when it is a `mariadb://` URL, in
MariaDB (see [Using MariaDB](#using-mariadb)), so a server restart loses
nothing that was reported. Sessions come back as stale and recover when their reporters send again.

The databases Podium supports are SQLite (built in), PostgreSQL 17 and MariaDB 11.x (tested on 11.4). Other versions of
PostgreSQL and MariaDB are untested, and MySQL is not supported.

## Using PostgreSQL

SQLite is the default and needs nothing from you. Set `PODIUM_DB` to a `postgres://` URL to keep the same data in PostgreSQL
instead. Nothing is copied over from a SQLite file. PostgreSQL arrived in 1.5 and has had less use than SQLite, so read the
limits below before you rely on it.

**What the database needs**

- **A database that already exists.** Podium makes its own schemas, `podium` and `podium_activity`, and keeps its tables and
  its function in them, not in `public`. Give it a database of its own, or at least one where those two names are free.
- **A role that may create things in it.** The role in the URL needs `CREATE` on the database, because the server runs
  `CREATE SCHEMA IF NOT EXISTS` for both schemas at every start. A role that creates the schemas owns them, which covers
  `CREATE TABLE`, `CREATE INDEX` and `CREATE FUNCTION` inside them. The first start creates one function, `podium_lower`, in
  the `podium` schema, so a role that cannot create functions there cannot start Podium. The server needs no superuser and
  no extension. If a database administrator makes the schemas first, the role needs `USAGE` and `CREATE` on both; that setup
  has not been tried.
- **Room for 15 connections.** The main schema uses a pool of up to 10, the Activity history a pool of up to 4, and one more
  connection holds the lock described below. Check `max_connections` if the server is shared.
- **PostgreSQL 17.** Podium supports PostgreSQL 17, the one version tested: every test of the PostgreSQL adapter, in CI
  (`Test with PostgreSQL`) and in `npm run test:db`, runs on 17, and the end-to-end suite runs on `postgres:17-alpine`.
  Other versions are untested. The adapter does not check the server's version at start.

**One server per database.** At start Podium takes a PostgreSQL session advisory lock on a connection of its own. A second
server on the same database finds the lock taken and stops with a message. The lock goes with its connection, so it is
released if Podium dies.

**If the database goes away.** When that lock connection drops while Podium is running, Podium tries to take the lock again on a
new connection, 5 times with 500 ms before each try (about 2.5 seconds plus the time each connect takes). If every try fails, or
another server now holds the lock, Podium closes its storage, prints one line naming `host:port/dbname`, and exits with
a failing code, so `podiumctl`'s restart or your service manager has to bring it back. A short outage that ends inside that
window does not stop it. At start Podium waits up to 60 seconds for a database that cannot be reached yet, and stops at once on a wrong password, an unknown user or database, or a refused TLS connection.

**Poolers.** Podium has not been tried through PgBouncer or any other pooler. Two things are suspected to break behind one in
transaction-pooling mode, and neither has been tested. The advisory lock is per session, and a transaction pooler may hand the
lock connection's session to someone else or end it. Each connection also sets its schema with the `options=-c search_path=...`
startup parameter, which a pooler may refuse or ignore. Connect straight to PostgreSQL, or use a pooler in session mode, which
is also untested.

**Transactions.** A call outside a transaction waits while another task's transaction is open, and calls outside a transaction
run one at a time, as on SQLite. The cost is the same as there: one slow transaction holds up the rest of the server.

**Recommended settings.** Two settings are worth changing from the image's defaults, one for memory and one for
reliability. None of the others that were measured made reports or the snapshot faster outside the run-to-run spread, and one
made the server's start slower, so leave them at their defaults. Measured in #1624 on `postgres:17.12-alpine` in rootless
Podman on a Mac, on a named volume, with `scripts/podium-perf-storage.mjs` (600 reports, runs alternating defaults and tuned,
9 runs a side), on an empty database and on one grown to 11 GB (about a week of a fleet of 50 sessions of 20 agents, with more
sessions and agents than a week would have):

| Setting | Default | Recommended | Why | Measured |
|---|---|---|---|---|
| `max_connections` | 100 | 40 | Podium needs 15 (above); the rest leaves room for a backup and a shell. Each allowed connection reserves shared memory | Kept for memory, not speed. No change in start time (20 to 22 s and 21 to 23 s on the grown database) |
| `--shm-size` (the container's `/dev/shm`) | 64 MB | 256 MB | Both Podman and Docker give a container 64 MB, and a parallel query can fail for lack of it | Kept for reliability, not speed |
| `fsync`, `synchronous_commit`, `full_page_writes` | on | Leave them | They keep committed reports after a crash. Turning any off loses data | Not a candidate |
| `shared_buffers` | 128MB | Leave it | Tried at 256MB | No gain: empty, report p50 9.1 and 9.2 ms; grown, start 23 to 26 s and 22 to 31 s |
| `max_wal_size`, `checkpoint_timeout`, `wal_compression` | 1GB, 5min, off | Leave them | Tried at 2GB, 15min, `lz4` | No gain: grown, start 21 to 22 s and 19 to 22 s |
| `jit` | on | Leave it | Tried off | No gain: grown, start 15 to 27 s and 21 to 22 s |
| `random_page_cost` | 4 | Leave it | Tried at 1.1, the usual advice for an SSD | Slower: on the grown database the retention run at start took 44 to 88 s against 24 to 29 s with the default, and every report waits for it |

With all of the tried settings together, on the grown database, report p99 one at a time was 29.7 ms (defaults) and 35.4 ms
(tuned) and the snapshot p50 336 and 218 ms, each inside the other's range. The start-up retention run took 22 to 27 s with
the defaults and 39 to 48 s with them all.

**Backups.** Back up the PostgreSQL database (both schemas) with the server stopped, for example with `pg_dump`. That does not
cover everything: `PODIUM_DATA_DIR` still holds the TLS folder (`tls/`), which has the CA key when built-in TLS is on. Lose it
and every reporter config has to be reissued. [Backup and restore](#backup-and-restore) keeps the two together with the version
they are from.

## Using MariaDB

Set `PODIUM_DB` to a `mariadb://` URL to keep the same data in MariaDB instead of a SQLite file. Nothing is copied over from
a SQLite file or a PostgreSQL database. This adapter is newer than the PostgreSQL one and has had less use than either, so read
the limits below before you rely on it.

**The URL.** `mariadb://user:password@host:3306/dbname`. The password may be left out, the port defaults to 3306 and the host to
`localhost`, and a user, password or database name with special characters is percent-encoded (`%40` for `@`). The only query
parameter is `ssl=true` or `ssl=false` (the default): `ssl=true` asks the driver for a TLS connection, and no certificate option is
passed through. A URL with no database name, or with any other parameter, stops the server at start. The log and `/health` show
`host:port/dbname`, never the user or the password. Only `mariadb://` selects this adapter; there is no `mysql://`.

**What the database needs**

- **A database that already exists.** Make it with `CREATE DATABASE podium CHARACTER SET utf8mb4`. Podium keeps its tables in
  it under their plain names (`sessions`, `people`, `settings` and so on), with no schema or prefix, so give it a database of its
  own. The Activity history and the session recordings are tables in the same database (`entries`, `stored_sessions`, `loops`,
  `rec_sessions`, `rec_entries`), on a pool of their own. Each set has its own record of applied steps, `schema_migrations` and
  `activity_schema_migrations`.
- **A user that may create and change tables in it.** At every start the server runs `ALTER DATABASE` to set the database's
  default character set and collation, `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` for every table, and
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` for a later step. With the rows it reads and writes, that is `SELECT`, `INSERT`,
  `UPDATE`, `DELETE`, `CREATE`, `ALTER` and `INDEX` on the database. The tests ran as `root` (CI) and as a user with
  `ALL PRIVILEGES` on its database only (the end-to-end suite); the narrower list has not been tried. The server needs no
  global privilege. The lock below is a `GET_LOCK`, which needs none.
- **Room for 15 connections.** The main tables use a pool of up to 10, the Activity history a pool of up to 4, and one more
  connection holds the lock described below. Check `max_connections` if the server is shared.
- **MariaDB 11.x, tested on 11.4.** Podium supports MariaDB 11.x, and 11.4, the long-term release, is the one version tested:
  every test of the adapter, in CI (`Test with MariaDB 11.4`) and in `npm run test:db`, runs on 11.4 (11.4.13 when this was
  written), and the end-to-end suite runs on `mariadb:11.4.13`. Other versions, 10.x and other 11.x releases included, are
  untested. The adapter uses `INSERT ... RETURNING` and `ADD COLUMN IF NOT EXISTS`, which MariaDB 10.5 also has, but nothing
  older than 11.4 has been run, and the adapter does not check the server's version at start.

**MySQL is not supported.** The adapter uses the official `mariadb` driver and MariaDB's own SQL: `utf8mb4_nopad_bin`,
`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and `RETURNING`. MySQL has none of these, so a MySQL server is expected
to fail at the first start. It has not been tried, and neither has any other server that speaks the MySQL protocol.

**Text.** Every text column, the database's default and each connection use `utf8mb4` with the collation `utf8mb4_nopad_bin`, so
emoji are kept, text compares byte for byte, and a trailing space counts, as on SQLite. Where Podium ignores case it does so the
same way on every database: a person's or group's name is stored folded by the server, and a fold done in SQL (a search, an
owner match) changes ASCII letters only, as SQLite's `lower()` does, where MariaDB's own `LOWER()` would also fold `É`. Each connection
also runs in strict mode with ANSI quotes and `READ COMMITTED`; those are set by Podium and need nothing from you.

**Lengths.** A text column that is a key or in an index has a length, in characters, because a MariaDB index key holds at most
3072 bytes and `utf8mb4` takes up to 4 per character. A value that is longer is refused with an error, never cut. SQLite and PostgreSQL have no such limit. The lengths are:

| What | Characters |
|---|---|
| A session, agent, event, message, request or group id, and the other ids used as keys | 255 |
| A person's or group's name as stored for comparison, an owner in messaging and Chat, a machine name, a setting's key, an ignore pattern, an Activity loop or reference | 255 |
| A reporter key (in `reporters`, `reporter_sessions` and `peer_rights`, and the Admin's key in `chat_admin_reads`) | 383 |
| A Direct Message link (`peer_messages.link`) | 760 |
| A certificate fingerprint | 191 |
| A public channel's name, a memory's tag | 40 |
| A brain project's name as stored for comparison | 100 |
| The key of what a channel is linked to | 150 |
| In the daily summaries behind Admin > Reporting: a project, branch, tool or skill (255); a model, agent type or feature (191); an owner or a version (128); a harness, kind, class, outcome, effort or plan (64); the day (32) | 32 to 255 |
| A message's state, a blowout's kind, an ignore rule's kind | 64 |

Every other text column is `LONGTEXT`.

**One server per database.** At start Podium takes a named lock, `GET_LOCK('podium:<hash of the database name>', 0)`, on a
connection of its own that is kept outside the pools for the life of the server. A second server on the same database finds the
lock taken and stops with a message. The lock goes with its connection, so it is released if Podium dies. That connection sets
its own idle timeout to a year, so a quiet server is not dropped by the database's `wait_timeout`.

**If the database goes away.** When that lock connection drops while Podium is running, Podium tries to take the lock again on a
new connection, 5 times with 500 ms before each try. If every try fails, or another server now holds the lock, Podium closes its
storage, prints one line naming `host:port/dbname`, and exits with a failing code, so `podiumctl`'s restart or your service
manager has to bring it back. A short outage that ends inside that window does not stop it. At start Podium waits up to 60 seconds for a
database that cannot be reached yet, and stops at once on a wrong password, an unknown user or database, or a refused TLS connection.

**Upgrades.** MariaDB commits each `CREATE` and `ALTER` on its own, so a step of a schema upgrade is not one transaction. Each
statement in a step is written to be run again, and the step is recorded only after its last statement, so a server that stops
part way through a step runs the whole step again at its next start and ends in the same state. The database cannot roll an
upgrade back, so back it up before you upgrade Podium.

**Proxies, clusters and replicas.** None of these has been tested. A proxy that shares one connection between clients
(MaxScale, ProxySQL and the like) would break the lock and the settings each connection makes at its start, so connect straight
to MariaDB. A named lock lives on the one server that took it, so on a Galera cluster a second Podium connected to another node
would not see it. Podium writes on every report, so point it at the primary, never at a replica.

**Transactions.** A call outside a transaction waits while another task's transaction is open, and calls outside a transaction
run one at a time, as on SQLite and PostgreSQL. The cost is the same: one slow transaction holds up the rest of the server.

**Recommended settings.** One server setting is worth changing from the image's default, and it is for memory, not speed. The
others that were measured made no difference you could tell from the run-to-run spread, so leave them at their defaults
(measured in #1624 on `mariadb:11.4.13` in rootless Podman on a Mac, a named volume, `scripts/podium-perf-storage.mjs` with 600
reports and runs alternating defaults and tuned, 9 runs a side):

| Setting | Default | Recommended | Why | Measured |
|---|---|---|---|---|
| `max_connections` | 151 | 40 | Podium needs 15 (above); the rest leaves room for a backup and a shell. Each connection the server allows reserves memory | Kept for memory, not speed. Not timed on its own |
| `innodb_flush_log_at_trx_commit`, `innodb_doublewrite` | 1, ON | Leave them | They keep committed reports after a crash. Turning either off loses data | Not a candidate |
| `skip-name-resolve` | ON in the image | Leave it | The official image already turns it on | A no-op, so not kept |
| `innodb_buffer_pool_size`, `innodb_log_file_size`, `innodb_io_capacity` | 128M, 96M, 200 | Leave them | Tried as 256M, 512M and 1000 | No gain: report p50 9.1 and 9.2 ms, p99 32.1 and 33.1 ms, snapshot p50 14.2 and 14.6 ms, defaults and tuned, every range overlapping. On a database grown to a week of a large fleet the latency could not be timed (see the note on start below) |

**A large database is slow to start.** At every start, and then every hour, Podium runs its retention and rebuilds the daily
summaries, and reports wait while it runs. On a MariaDB database grown to about 15 GB (about a week of a fleet of 50 sessions of
20 agents, with more sessions and agents than a week would have) that run was still going after 14 minutes, both with the
image's defaults and with the larger buffer pool and log file tried above, and the first report of a timing run gave up after 5 minutes. The same data on PostgreSQL took 20
to 30 seconds. Keep that in mind before you choose MariaDB for a large fleet.

**Maintenance.** Podium runs no `OPTIMIZE TABLE`. InnoDB reuses the space of removed rows by itself, so the Activity history's
compaction does nothing and reports 0 bytes freed. The size on Admin > About is MariaDB's own estimate of the tables' data and
indexes.

**Backups.** Back up the MariaDB database (every table in it, the Activity history's included) with the server stopped, for
example with `mariadb-dump`. That does not cover everything: `PODIUM_DATA_DIR` still holds the TLS folder (`tls/`), which has
the CA key when built-in TLS is on. Lose it and every reporter config has to be reissued.
[Backup and restore](#backup-and-restore) keeps the two together with the version they are from.

## Backup and restore

`podiumctl backup DIR` and `podiumctl restore DIR` copy the data with the server stopped, and a restore refuses a backup from
another version or build. The steps for each database are in [Back up and restore](user-guide/12-back-up-and-restore.md).

What there is to back up:

| Database | The database itself | Outside it |
|---|---|---|
| SQLite | `podium.sqlite`, and `activity.sqlite` beside it (Activity history and recordings), each with its `-wal` and `-shm` files when present | The TLS folder |
| PostgreSQL | Both schemas, `podium` and `podium_activity`, dumped with `pg_dump` | The TLS folder |
| MariaDB | Every table, dumped with `mariadb-dump` | The TLS folder |

The TLS folder is `tls/` in the data folder (`~/.podium/tls` on your machine in container mode). `config.env` holds the admin
secret and your settings; a backup leaves it out. `server-version.json`, in the data folder, names the version, build and
database the server last started with. The server writes it and a backup reads it, so do not edit it.

A restore made with a database's own tools, or by copying files by hand, is not checked.

**A database `podiumctl` runs** (`PODIUMCTL_DB=postgres` or `mariadb`) needs no `--dump`. `podiumctl backup DIR` dumps it with
the database's own tool inside its container (`pg_dump` as `postgres` on the container's socket, `mariadb-dump` through the
client option file in `~/.podium/db/`), so no password is on a command line or in the output. If the database is stopped it is
started for the dump and stopped again after. The manifest is format 2: it also records that the database was run by `podiumctl`,
the database server's version and its image. `podiumctl restore DIR --yes` checks the dump is of the same kind (and, for
PostgreSQL, the same major version), keeps a dump of the database that is there now in `~/.podium/pre-restore-<time>/`, then
drops and makes the database again and loads the backup (`pg_restore`, `mariadb`). If the load fails, it puts the kept dump back
and says so with the tool's own error; nothing else is replaced. A backup taken with `--dump` from a database of the same kind
that you ran yourself restores into a managed one the same way, without a version check. A format 1 backup still restores.

Each `start` recreates the database's container on its volume, so a new pinned patch release reaches the install at the next
start (MariaDB upgrades its own tables). `start` refuses a PostgreSQL volume of another major version. Changing `PODIUMCTL_DB` to
another kind on an install whose server ran on the old one is refused unless `start` gets `--new-database`: the new kind starts
without that data, the old data stays where it is (the SQLite file or the old volume) and comes back if the setting is changed
back. Nothing is moved between kinds; that is #1635. `rm --purge --yes` deletes the volume of every kind `podiumctl` ran for the
install, the old one included.

## What it costs to run

The more sessions and agents report, the more Podium needs. Every agent adds data that the server stores and
sends to the browser, and the browser draws it, so the work grows with the amount of data consumed.

- **Server CPU and memory** grow with ingest, the SQLite writes and the state sent to every open client. This
  load is there whether or not a browser is open.
- **The brain's search index** is held in the server's memory. It takes about 0.6 GB at its cap with ordinary text and up to
  3.3 GB in the worst case ([SPEC 13.9](spec/13-the-brain/13-09-storage-limits-and-retention.md#139-the-measured-size-of-the-index)).
- **Browser CPU, memory and GPU** grow with the rows, charts, animations and updates to draw. This load is
  per open tab.

As one example, Chrome on an M5 MacBook Pro used about 24% GPU with ten simulated sessions and a hundred
agents on screen, against about 15% for a plain page (#81). That is one machine and one browser, not a
promise. To measure your own, open a tab and run `scripts/gpu-sample.sh` (macOS; `--help` lists its options).
In the #280 measurements the same ten-session wall read 20.7% live and 12.2% with the data frozen, and a live wall of 200 sessions read 55.2%. An open modal blurs the wall behind it, which more than doubles the load on a live wall (52.9% at ten sessions), so close a modal you are not using. The figures are in [Performance](PERFORMANCE.md#browser-gpu-load-280). `scripts/podium-throwaway-fleet.sh` keeps a throwaway server and the simulator up so a real tab can be measured.

To lower it:

- Keep fewer sessions on screen.
- Leave the tab hidden (animations pause while it is).
- Use wall mode (the Wall mode button, or `w` once Shortcuts is on), which hides the side panes and top bar so the browser stops drawing them.
- Close the console when nobody is looking.

A hidden tab still receives and parses the stream and redraws on its refresh interval (#751), so closing the console saves more than hiding it. [Performance](PERFORMANCE.md) has measured figures for the server and the tab at four fleet sizes, and the ranked list of what would lower them.
