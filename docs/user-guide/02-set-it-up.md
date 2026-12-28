---
title: "Set it up"
description: "Start the server, install the reporter mod and check that your sessions appear in the console."
group: "Getting started"
order: 2
---

# Set it up

There are two parts: the server (the console) and the reporter (inside each Claude Code or OpenCode session). The steps below use Claude Code; [OpenCode](#using-opencode-instead) is below them.

## 1. Start the server

```sh
git clone https://github.com/eengelking/podium.git && cd podium && npm link
podiumctl start
```

The first start builds the container image, generates an admin secret (the auth token) and saves it to `~/.podium/config.env`. The
console is at http://127.0.0.1:4317/#/. Podium also opens a second, encrypted port for reporters (4318) and makes its own certificate
authority; that is always on and cannot be turned off. It needs `openssl`, which the container image has; if a server you run directly has no
`openssl`, it says so in its log, exits, and `podiumctl start` shows that line.

The default Admin (the name `Admin` and that secret) is for setting up and as a backup way in. It does not use the reporter. No
person is made for you, so make the first one:

```sh
podiumctl person add <your name>
```

It prints your console token once and saves your reporter config in `~/.podium/`, where the reporter finds it. Or do the same in the
console, under Admin > People. More in [Built-in TLS](../SERVER.md#built-in-tls).

Three options for the server:

- **Plain Node process instead of a container.** Run `podiumctl build --mode standalone` once, then
  `podiumctl start --mode standalone`.
- **Start when you log in.** Run `podiumctl enable`.
- **PostgreSQL or MariaDB instead of SQLite.** Choose it on the first start, `podiumctl start --db postgres` (or
  `--db mariadb`), and `podiumctl` runs that database in a container beside the server and makes its password. Choose before
  people start using it: changing the kind later starts on an empty database. See
  [A database podiumctl runs](06-everyday-commands.md#a-database-podiumctl-runs).

## 2. Install the reporter mod

In Claude Code:

```
/plugin marketplace add eengelking/skills
/plugin install podium-reporter@eengelking-marketplace
```

With the reporter config from step 1 in `~/.podium/` on this machine, start a new Claude Code session: there is nothing to enter, because the
file names the server and you. Run `/podium` to check; it shows `TLS: connected over HTTPS`.

If someone else runs the server, ask them for your reporter config (Admin > People > Create user or Reissue config) and save it in `~/.podium/`
(see [Admin](05-admin/README.md) and [Over TLS](../REPORTER.md#over-tls)). To move a reporter that uses a token, follow
[Moving from a token to a certificate](../SERVER.md#moving-from-a-token-to-a-certificate). A token over plain HTTP is no longer accepted from a reporter
(removed in 1.8, [Deprecations](../DEPRECATIONS.md)): with no config file the reporter sends nothing.
 To run one server for several people, see "Several people on one Podium" in
[SERVER.md](../SERVER.md#several-people-on-one-podium). It covers the bind address, the firewall, the names the server accepts
(`PODIUM_ALLOWED_HOSTS`, for reaching it by a name rather than an address) and what everyone who can reach the server
can see. If you put a TLS proxy in front of it, see [Behind a reverse proxy](../SERVER.md#behind-a-reverse-proxy), so that
Admin's log shows each person's address and one person's wrong tries do not lock everyone out.

To report as more than one person from one machine, see [More than one login on one machine](#more-than-one-login-on-one-machine). To report to more than one Podium server (a home one and a work one, say), see [Contexts](../REPORTER.md#contexts-more-than-one-podium-server).

## Using OpenCode instead

Podium also watches OpenCode 2.x sessions, and sessions from both show up side by side. The reporter is the OpenCode plugin
`podium-reporter`. Start the server as in step 1, then install the plugin from Git and restart OpenCode's service:

```sh
opencode plugin add "git+https://github.com/eengelking/podium.git#main::path:dist/opencode"
opencode service restart
```

OpenCode reads its settings from the environment and `~/.podium/config.env` (the file `podiumctl start` writes) and not from
`opencode.json`. The Claude Code reporter does not read that file. OpenCode finds your reporter config in `~/.podium/` the same way, and with it you set nothing else.
Without a config the reporter sends nothing: a token over plain HTTP is no longer accepted.

The archive install, every setting and what the OpenCode reporter cannot do are in
[Install the OpenCode reporter](../REPORTER.md#install-the-opencode-reporter) and [OpenCode settings](../REPORTER.md#opencode-settings).

## Installing in the Claude desktop app on Windows 11

The terminal commands in step 2 do not work in the desktop app, which takes no marketplace. Upload the archive instead.

1. Install Node.js 20.17 or later from nodejs.org (the LTS installer is enough). If `node.exe` is not on the PATH, or is
   somewhere unusual, set `PODIUM_NODE` to its full path (for example `C:\Program Files\nodejs\node.exe`) as a user environment
   variable. Then quit the Claude desktop app and open it again: it reads its environment when it starts, and it does not read
   PowerShell profiles.
2. Download `podium-reporter-<version>.zip` from the [releases page](https://github.com/eengelking/podium/releases).
3. In the desktop app, open **Settings** > **Plugins** > **+ Add** > **Upload Plugin**.
4. Drag the zip onto "Drag and drop plugin files here..." or pick it in the file browser, then choose **Upload**. This installs
   and enables Podium-Reporter.
5. Open **Podium-Reporter** > **Settings**. It lists every option. Fill in `userName` if you want to name yourself, and `sessionName` if you want one. The address comes from your reporter config file.
   A `token` saved there by an earlier version is ignored.
   Every other option is in the [Options](../REPORTER.md#options) table, which also says what each one sends off the machine.
6. The app connects over mutual TLS, as the terminal does. Save the reporter config file an Admin gave you as in
   [Over TLS](../REPORTER.md#over-tls); a token over plain HTTP is no longer accepted.

To check it: start a local session (plugins are not available in cloud or WSL sessions), send a prompt and run `/podium`. You
should see `Connection: online`, and `Messaging: on` if `peers` is set.

What does not work on Windows, and why, is in [The reporter mod](../REPORTER.md#install-in-the-claude-desktop-app-on-windows-11).

## 3. Check that it works

1. In a session, run `/podium`. You should see `Connection: online`.
2. Send the session a prompt.
3. Look at the browser. A session appears within a couple of seconds of doing its first bit of work, not before.

The status line tells you where you are:

| Status line | Meaning |
|---|---|
| `podium vX.Y.Z ● 0 live` | Connected, but no session has done any work yet. See [Sessions that have not done anything yet](04-reading-the-console/08-sessions-that-have-not-done-anything-yet.md) |
| `podium vX.Y.Z ● 1 live` | Connected, and one card is on the wall |
| `podium vX.Y.Z ○ offline` | Not connected. See [Something is wrong](03-something-is-wrong.md) |

A name you give a session in Claude Code, for example with `/rename`, is its title on the card, the rail and the
orchestrator page, within about half a minute, or at once with your next prompt. A session in the Claude desktop app
takes the title the app shows for it. A session in OpenCode takes the title OpenCode gives it.
`/podium name <text>` sets a name too, in Claude Code and in OpenCode, and wins over all of these. The card and the
orchestrator page also show the first eight characters of the session id. Click it to copy the whole id. On the orchestrator page it is the **Session** cell of the facts grid.

## Reporting from Windows 11 with a reporter config file

This is for the Claude desktop app on Windows 11 when an Admin gave you a reporter config file
(`reporter-config-<name>-<epoch>.pem`). The server itself does not run on Windows.

1. Install Node.js 20.17 or later from nodejs.org. Quit the Claude desktop app and start it again, so it sees `node`.
2. Create the folder `%USERPROFILE%\.podium` (for example `C:\Users\<name>\.podium`) and save the file in it. File Explorer can hide the
   extension: check that the name ends in `.pem` and not `.pem.txt`. There is no `chmod 600` on Windows; the folder is in your user profile, which other accounts cannot open.
3. Open the file in a text editor and read the `# server:` line. It must be an address this machine can reach. A file issued for
   `https://localhost:4318` only works on the server's own machine; change `localhost` to the server's address.
4. Install the reporter mod as in step 2 above, start a session and run `/podium`.

You should see a `Home folder:` line naming your user folder, a `Sign-in:` line that names the reporter config file, and `TLS: connected over HTTPS`.
On Windows the reporter passes its requests to the helper through small files in `%USERPROFILE%\.podium\run\`, and nothing listens on a port. Why, and
what to check if it does not connect, is in [Over TLS](../REPORTER.md#over-tls) and [Something is wrong](03-something-is-wrong.md).

## More than one login on one machine

Most people can skip this section.

A reporter reports as the person its reporter config file was issued to, so the way to report as two people from one machine is two
config files. Start each terminal with the file it should use:

```bash
PODIUM_REPORTER_CONFIG=~/.podium/reporter-config-Ed-1700000000.pem claude   # or opencode
```

`PODIUM_USER`, or the `userName` option, can only repeat the file's name: a name that is not the file's is refused. A session keeps the
identity it started with. To change who a session reports as, start a new one. For more than one server, see
[contexts](../REPORTER.md#contexts-more-than-one-podium-server).

<!-- nav:start -->
---

Previous: [What you need](01-what-you-need.md) · Up: [User guide](README.md) · Next: [Something is wrong](03-something-is-wrong.md)
<!-- nav:end -->
