---
title: "Back up and restore"
description: "Back up Podium's data with the server stopped, and restore it into the same version."
group: "Getting started"
order: 12
---

# Back up and restore

How to take a backup of a Podium server and put it back, for whoever runs the server with `podiumctl`. It covers SQLite,
PostgreSQL and MariaDB. For where each of them keeps its data, see [SERVER.md](../SERVER.md).

Contents:

- [Before you start](#before-you-start)
- [What a backup holds](#what-a-backup-holds)
- [Back up SQLite](#back-up-sqlite)
- [Back up a database podiumctl runs](#back-up-a-database-podiumctl-runs)
- [Back up PostgreSQL or MariaDB you run yourself](#back-up-postgresql-or-mariadb-you-run-yourself)
- [Restore](#restore)
- [Restore a database podiumctl runs](#restore-a-database-podiumctl-runs)
- [Restore after an upgrade](#restore-after-an-upgrade)
- [Troubleshooting](#troubleshooting)

## Before you start

- **Stop the server**, and every other server that uses the same database. `podiumctl backup` and `restore` refuse while one
  is running: they look for the process `podiumctl` started, for a `podium` container under Podman and Docker, and for an
  answer on the configured port. A server on another port or another machine is yours to stop.
- Do not start the server while a backup or a restore is running, start on boot or at login included (`podiumctl enable`):
  whether one is running is checked only at the beginning.
- The server must have started once on the data with a version that has these commands. At each start it writes
  `server-version.json` into its data folder, which is how a backup knows the version it is from.
- Run `podiumctl` with the settings the server runs with (`podiumctl config`). A server you start with `npm start` and set
  up in `.env` needs the same `PODIUM_DB` and `PODIUM_DATA_DIR` in `podiumctl config set`, and `--mode standalone`.

## What a backup holds

| Kept in the backup | Where it comes from |
|---|---|
| `podium.sqlite` and `activity.sqlite`, with their `-wal` and `-shm` files when there are any | SQLite only. `activity.sqlite` (Activity history and session recordings) sits beside the database |
| `database.dump` | PostgreSQL and MariaDB only: the dump `podiumctl` takes of a database it runs, or the one you make and give with `--dump` |
| `tls/` | The CA and certificates of built-in TLS. In container mode this is `~/.podium/tls` on your machine; in standalone mode it is `tls` in the data folder |
| `manifest.json` | The version and build, the kind of database and its name without user or password, the time, and a checksum of each file. For a database `podiumctl` runs it is format 2 and also records the database server's version and image |

`~/.podium/config.env` is not in a backup. It holds the admin secret, `PODIUM_DB` with its password and your other
settings; keep a copy of it yourself if you want one. The password files of a database `podiumctl` runs (`~/.podium/db/`)
are not in it either: a restore loads the data into the database that is there, which keeps its own password. Reporter config
files stay on their own machines.

> **Warning:** A backup holds everything people's sessions sent to Podium and the CA key. `podiumctl` makes the
> folder readable by you only. Keep it that way wherever you copy it.

## Back up SQLite

1. Stop the server:

   ```sh
   podiumctl stop
   ```

2. Copy the data into a new or empty folder outside Podium's data. The data folder, the TLS folder and the folder of the
   database file all count: with `PODIUM_DB=~/work/podium.sqlite`, no folder under `~/work` will do.

   ```sh
   podiumctl backup ~/podium-backup-2026-11-30
   ```

3. Start the server again with `podiumctl start`.

You should see how many files were copied and the version they are from.

## Back up a database podiumctl runs

When you started the server with `--db postgres` or `--db mariadb`, `podiumctl` takes the dump itself, so there is no
`--dump` to give. It runs the database's own tool inside the database's container (`pg_dump` or `mariadb-dump`) and writes
the dump straight into the backup folder, with no password on a command line.

1. Stop the server with `podiumctl stop`. That stops the database too; `backup` starts it again for the dump and stops it
   after.
2. Take the backup:

   ```sh
   podiumctl backup ~/podium-backup-2026-11-30
   ```

3. Start the server again with `podiumctl start`.

The backup records the Podium version, when the dump was taken and the database server's version (format 2 of
`manifest.json`). The dump covers the whole database, Activity history included.

## Back up PostgreSQL or MariaDB you run yourself

This is for a database you run and name with `PODIUM_DB`. `podiumctl` never connects to it. You dump it with its own tool,
and `podiumctl` keeps the dump together with the version and the TLS folder. The dump covers the whole database, Activity
history included.

1. Stop the server with `podiumctl stop`.
2. Dump the database while the server is stopped. Use the tool that matches your server's version. Neither command below puts
   a password on the command line.

   ```sh
   # PostgreSQL (asks for the password, or reads ~/.pgpass)
   pg_dump --format=custom --file=podium.dump -h db.lan -U podium podium

   # MariaDB (-p asks for the password)
   mariadb-dump --single-transaction -h db.lan -u podium -p podium > podium.dump
   ```

3. Take the backup, with the dump:

   ```sh
   podiumctl backup ~/podium-backup-2026-11-30 --dump podium.dump
   ```

4. Start the server again.

`podiumctl` cannot tell when a dump was taken, or from which version of Podium or which database. It records the version the
server last ran as, so take the dump after the stop and before the next start or upgrade.

## Restore

A restore needs the same version **and build** as the backup. A release has no build; a development build has a commit id,
shown after the number in the label, as `1.8.0-dev+a1b2c3d4` (`1.8.0-nightly.20261201+a1b2c3d4` for a nightly), in the console and in what podiumctl says. A release backup does not restore into a development build, or the reverse. Two
builds marked `-dirty` with the same id are accepted with a warning, because their uncommitted changes may differ.

1. Install that version. In standalone mode run `podiumctl build --mode standalone` after you check it out, and in container
   mode run `podiumctl build`, so that what is installed is what runs.
2. Stop the server with `podiumctl stop`.
3. Restore:

   ```sh
   podiumctl restore ~/podium-backup-2026-11-30 --yes
   ```

   `--yes` is needed when there is data to replace. Every file is checked against the manifest before anything changes.

4. A PostgreSQL or MariaDB database you run yourself only (for a database `podiumctl` runs, see
   [the next section](#restore-a-database-podiumctl-runs)): `podiumctl` restored the TLS folder and told you where the dump
   is. Load it into an **empty** database, so nothing from the newer data is left over:

   ```sh
   # PostgreSQL, as a role that may drop and create the database
   dropdb -h db.lan -U postgres podium
   createdb -h db.lan -U postgres -O podium podium
   pg_restore --exit-on-error -h db.lan -U podium -d podium ~/podium-backup-2026-11-30/database.dump

   # MariaDB
   mariadb -h db.lan -u podium -p -e "DROP DATABASE podium; CREATE DATABASE podium CHARACTER SET utf8mb4"
   mariadb -h db.lan -u podium -p podium < ~/podium-backup-2026-11-30/database.dump
   ```

5. Start the server with `podiumctl start`.

A restore replaces the whole set. A file that is there and that the backup lacks, such as an old `-wal` file or a TLS folder,
is moved out of the way too. What was there is kept in a `pre-restore-<time>` folder beside the database and inside the TLS
folder (inside the volume in container mode). Delete it once you have checked the restore: it holds the old data and keys.

> **Warning:** A restore made with a database's own tools, or by copying files by hand, is **not checked**. A server that starts
> on an older database upgrades it and cannot tell that it was restored. Use `podiumctl restore`.

## Restore a database podiumctl runs

For a database `podiumctl` runs, `restore` loads the dump itself, so step 4 above has nothing for you to do. The same version
and build rule applies, and the server must be stopped.

```sh
podiumctl stop
podiumctl restore ~/podium-backup-2026-11-30 --yes
podiumctl start
```

What it does, in order:

1. Checks the manifest, the version and build and every checksum, as for any restore, and that `database.dump` is a dump of
   the kind you run. A PostgreSQL dump restores into the **same major version** only (a PostgreSQL 17 dump into PostgreSQL 17).
   Anything else is refused before anything changes.
2. Starts the database if it is stopped, and stops it again at the end.
3. Takes a dump of the database that is there now and keeps it in `~/.podium/pre-restore-<time>/database.dump` (under
   `PODIUMCTL_HOME` when you set it). The folder is readable by you only.
4. Empties the database and loads the backup's dump. If the load fails, it loads the kept dump back and shows the database's
   own error line.

Delete the `pre-restore-<time>` folder once you have checked the restore: it holds the old data.

A backup of a PostgreSQL or MariaDB database you ran yourself, taken with `--dump`, restores into a database `podiumctl` runs
of the same kind, as long as the dump is one `podiumctl` can load: a `pg_dump --format=custom` file, or a `mariadb-dump`
file. That is the way to move to a database `podiumctl` runs:

```sh
podiumctl config unset PODIUM_DB
podiumctl start --db postgres     # an empty database podiumctl runs
podiumctl stop
podiumctl restore ~/podium-backup-2026-11-30 --yes
podiumctl start
```

There is no way yet to move the data from one kind of database to another (SQLite to PostgreSQL, PostgreSQL to MariaDB); that
is #1635.

## Restore after an upgrade

To go back to a backup you took before upgrading, install the old version, restore, start it once to see that the data is
there, then upgrade again.

## Troubleshooting

| Message | What to do |
|---|---|
| `Podium is running ...` or `a server answers at ...` | Stop that server. The last one is a server `podiumctl` did not start |
| `... is inside ..., which holds Podium's data` | Choose a folder outside the data folder, the TLS folder and the database file's folder |
| `there is no usable server-version.json` | Start the server once, stop it, then back up |
| `server-version.json was written for the ... database` | `PODIUM_DB` changed since the last start. Set it back, or start the server once on the new one |
| `this backup was taken from Podium ...` | Install the version and build it names, then restore |
| `... does not match the backup's manifest.json` | The file changed after the backup was taken. Use another copy of the backup |
| `database.dump is not a ... dump podiumctl can load` | The dump is of another kind, or not a `pg_dump --format=custom` or `mariadb-dump` file. Take it again in that format |
| `this backup is of PostgreSQL ...` | The dump is from another PostgreSQL major version. Load it into a server of that version yourself; `podiumctl` restores into the same major only |
| `the earlier files could not be put back` | A restore failed part way. The message names the folder that holds the originals; move them back by hand |

## Where to go next

- [Remove it](11-remove-it.md) takes Podium off the machine.
- [podman machine rm deletes Podium's data](../gotchas/podman-machine-rm-deletes-podiums-data.md): back up before you remove
  or reset the Podman VM.
