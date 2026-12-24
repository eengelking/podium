---
title: "Everyday commands"
description: "Look up the podiumctl commands you use day to day and what each one does."
group: "Getting started"
order: 6
---

# Everyday commands

These are the `podiumctl` commands you will use most, for anyone who runs the server.

| Command | What it does |
|---|---|
| `podiumctl status` | Mode, state, health, URL, whether it starts on boot (exit 3 if stopped), and a `database:` line for a database `podiumctl` runs |
| `podiumctl logs -f` | Follow the server log (`logs --db` shows the log of a database `podiumctl` runs) |
| `podiumctl shell --db` | Open `psql` or `mariadb` inside a database `podiumctl` runs, as the user `podium`, with no password to type |
| `podiumctl restart` | Apply a config change |
| `podiumctl stop` | Stop it; your data is kept |
| `podiumctl token` | Print the admin secret (`--rotate` makes a new one and ends every open Admin session after a restart; people's own tokens keep working) |
| `podiumctl config` | Show the saved settings (`config set KEY=VALUE ...` changes one or more, `config unset KEY ...` removes them; quote a value that has spaces) |
| `podiumctl enable` / `disable` | Start on boot or not |
| `podiumctl backup DIR` / `restore DIR` | Copy the data out with the server stopped, or put it back into the same version ([Back up and restore](12-back-up-and-restore.md)) |
| `podiumctl rm` | Remove the server's container, and the container of a database `podiumctl` runs. The data is kept |
| `podiumctl rm --purge --yes` | Also delete the data, the image, the volume of each database `podiumctl` ran here, its network and its password folder ([Remove it](11-remove-it.md)) |

`podiumctl --help` lists the rest.

## A database podiumctl runs

Podium uses SQLite unless you choose otherwise. `podiumctl` can also run PostgreSQL 17 or MariaDB 11.4 for you, in a container
of its own beside the server, in either mode. Podman or Docker must be installed for this, even in standalone mode. It was
tested under rootless Podman; under Docker it runs the same commands but is untested.

```sh
podiumctl start --db postgres     # or --db mariadb
```

- **The choice is saved** as `PODIUMCTL_DB` in `~/.podium/config.env`, like `--mode` and `--port`, so later commands reuse it.
  `podiumctl config set PODIUMCTL_DB=mariadb` then `podiumctl restart` does the same.
- **Run it yourself or let `podiumctl` run it, not both.** With `PODIUM_DB` set as well (a database URL or a SQLite file),
  `start` refuses and says to unset one of the two. To keep a database you run yourself, leave `PODIUM_DB` set and
  `PODIUMCTL_DB` unset ([Using PostgreSQL](../SERVER.md#using-postgresql), [Using MariaDB](../SERVER.md#using-mariadb)).
- **The database starts first**, and the server once the database is ready, up to 60 seconds. `stop` stops the server, then
  the database. The data stays on the volume `podium-postgres-data` (or `podium-mariadb-data`).
- **The password is made for you** on the first start and kept in `~/.podium/db/`, a folder only you can open. `podiumctl`
  never prints it: not in `status`, `config`, `config --show-token` or a log. If you need it, read the file.
- **Changing the kind on an install that has data is refused**, because `podiumctl` does not move data from one kind of
  database to another yet (#1635). Every person, certificate, conversation and memory is in the database. To start the new
  kind anyway, add `--new-database` to `start` or `restart`. The new kind starts without the old data, which stays where it
  was (the SQLite file, or the old volume) and comes back if you set `PODIUMCTL_DB` back. A refused `restart` stops nothing:
  the server keeps running on the old database.

The settings `podiumctl` gives each database, and why, are under "Recommended settings" in
[Using PostgreSQL](../SERVER.md#using-postgresql) and [Using MariaDB](../SERVER.md#using-mariadb). Before you remove or reset the Podman VM, read
[podman machine rm deletes Podium's data](../gotchas/podman-machine-rm-deletes-podiums-data.md).

## A throwaway install for a test

To try `podiumctl` without touching the install you use, set `PODIUMCTL_INSTANCE` to a short name of lower-case letters and
digits. It is read from the environment and never saved. Every object `podiumctl` makes then has that name in it (the
container `podium-t1`, the volume `podium-t1-data`, the image `localhost/podium-t1:latest`, and the database's container and
volume), so nothing of your real install is used. Give it its own `PODIUMCTL_HOME` and two free ports as well, the console's
(`--port`) and the reporters' (`PODIUM_TLS_PORT`):

```sh
PODIUMCTL_INSTANCE=t1 PODIUMCTL_HOME=/tmp/podium-t1 podiumctl config set PODIUM_TLS_PORT=4392
PODIUMCTL_INSTANCE=t1 PODIUMCTL_HOME=/tmp/podium-t1 podiumctl start --port 4391 --db postgres
PODIUMCTL_INSTANCE=t1 PODIUMCTL_HOME=/tmp/podium-t1 podiumctl rm --purge --yes
```

`enable` and `disable` refuse while it is set, because start on boot belongs to your real install.

<!-- nav:start -->
---

Previous: [Admin](05-admin/README.md) · Up: [User guide](README.md) · Next: [Logs](07-logs.md)
<!-- nav:end -->
