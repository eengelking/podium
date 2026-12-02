---
title: "Something is wrong"
description: "Match what you see to its likely cause and fix, from a missing session to a refused report."
group: "Getting started"
order: 3
---

# Something is wrong

Find what you see, then follow the fix. [docs/gotchas/](../gotchas/README.md) has more. A row that names the status line is
about Claude Code. OpenCode has no status line: its reporter writes the same message once to the console as a `podium-reporter:`
line, and `/podium` shows it.

| You see | Likely cause and fix |
|---|---|
| `/podium` says offline, `HTTP 401` | The token is missing, wrong or revoked, or it does not belong to the `userName` setting. A reporter config file in `~/.podium/` replaces the token (see [Over TLS](../REPORTER.md#over-tls)). Otherwise ask the Admin for a new token (the token path is deprecated) |
| `/podium` says offline and **My reporters** lists the machine as **Cut off** | The server refuses a token over plain HTTP (**Allow reporters to connect over HTTP** is off). Save a reporter config in `~/.podium/` and start a new session: [Moving from a token to a certificate](../SERVER.md#moving-from-a-token-to-a-certificate) |
| `/podium` says offline, no 401 | The server is not running. Run `podiumctl status`, then `podiumctl start` |
| The wall is empty | No session has the mod loaded yet, its token is wrong, or none has been sent a prompt |
| A new session is not on the wall, or its status line says `podium ● 0 live` | It has not done anything yet. Send a prompt |
| A session I closed is still on the wall | It moved to the background. `claude agents` lists it and `claude stop <id>` ends it. See [Closing a background session](04-reading-the-console/09-closing-a-background-session.md) |
| A card turned stale | The session stopped reporting (closed, crashed or lost the connection). It goes away by itself, or press Remove |
| I changed the config and nothing happened | Run `podiumctl restart` |
| The status line names a certificate, the config file or `node` | That is the reporter's certificate connection, the standard one. See [what each message means](../REPORTER.md#over-tls) |
| The browser cannot open the `https://…:4318` address | That port is for reporters only and needs a reporter certificate. Open the console at `http://<host>:4317`. See [Built-in TLS](../SERVER.md#built-in-tls) |
| `/podium` says `offline, retrying` with `Last error: HTTP 502` | The reporter's connection helper answered, not the server. If the `TLS:` line gives a reason, such as an expired certificate, follow it ([what each message means](../REPORTER.md#over-tls)). If it gives none, the helper could not reach the server: open the reporter config file and check that its `# server:` line is an address this machine reaches, not `localhost` (see [the gotcha](../gotchas/on-windows-podium-says-offline-http-502-when-the-config-names-localhost.md)) |
| On Windows 11, `/podium` says `no node` | Install Node.js 20.17 or later, then quit the Claude desktop app and start it again. If `node` is somewhere else, set `PODIUM_NODE` to the full path of `node.exe` |
| `/podium` says `old node` | The `node` the reporter found is older than 20.17 (the message gives its version). Install a newer Node.js, or set `PODIUM_NODE` to one |
| On Windows 11, `Sign-in:` says a plain token though I saved a reporter config file | The file was not found. Check that it is in `%USERPROFILE%\.podium\`, that its name starts with `reporter-config-` and ends in `.pem` (File Explorer can hide a `.txt` after it), and that the `Home folder:` line names your user folder. If that line says no home folder was found, set `USERPROFILE`, or set `PODIUM_REPORTER_CONFIG` to the file's full path |
| `/podium` says the helper `did not answer in time`, or the `Last error` shows a timeout, on Windows | The reporter hands each request to the helper in a file in `%USERPROFILE%\.podium\run\`. Security software that locks new files there can stall it. Start a new session, and if it repeats, exclude that folder from scanning |
| `/podium` says `The Podium connection helper stopped: cannot listen on ... .sock ... EACCES` on Windows | The mod is older than the Windows fix (#834). Windows cannot use a socket there. [Update the mod](09-updating-the-mod.md) |
| A card shows `reporter 0.1.0 · update`, the top bar says reporters need an update, or the status line ends in `· update mod` | The mod in that session is older than the server supports. It keeps reporting meanwhile. See [Updating the mod](09-updating-the-mod.md) |
| The status line ends in `· update available` | Your mod works, but the server supports a newer one. See [Updating the mod](09-updating-the-mod.md) |
| A card or the status line shows `· upgrade server` | The mod is newer than the server supports. Upgrade the server (see [Updating the mod](09-updating-the-mod.md)) |
| The status line starts with `⚠` (`⚠ podium v1.6.0 ● 6 live`) | The mod's server URL is `http://` to another machine, so its token is not encrypted in transit. Put a TLS proxy in front of Podium (and [tell the server to trust it](../SERVER.md#behind-a-reverse-proxy)) and set the server URL to `https://...` in the podium-reporter settings, or accept the risk on a network you trust. Reporting continues |

**Asking for help or filing a bug.** Include the output of `/podium` and of `podiumctl status`.

1. Type `/podium` inside the Claude Code or OpenCode session that shows the problem. It is not a shell command like `podiumctl`.
2. Paste what it prints, with the output of `podiumctl status`.

The `Connection:` and `Versions:` lines say whether the mod is online, refused or out of step with the server. The `Sign-in:` line says whether it connects with a plain token or a reporter config file. The `Messaging:` line says whether orchestrator messaging is on, and if not, the one reason: the `peers` option is off, the session is not interactive, there is no token with a `userName`, the session has not reported yet, or Podium's flag is off or the reporter uses the admin secret. An `Option problem:` line names a setting that is not `true` or `false`. It does
not print your token, but check what you paste and remove any token or other secret before posting.

<!-- nav:start -->
---

Previous: [Set it up](02-set-it-up.md) · Up: [User guide](README.md) · Next: [Reading the console](04-reading-the-console/README.md)
<!-- nav:end -->
