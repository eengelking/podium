---
title: "The reporter mod"
description: "Install and configure podium-reporter, the Claude Code and OpenCode reporter that sends a session's data to Podium, and see exactly what leaves a session."
group: Running it
---

# The reporter mod

`podium-reporter` sends a session's data to the Podium server. It comes in two builds, a Claude Code mod and an
[OpenCode plugin](#install-the-opencode-reporter), over one shared core. This page is for anyone installing or
configuring either. It covers installing it, its options, exactly what leaves a session, and how to report sessions
that were started without it. The sections from "Install the mod" on describe the Claude Code mod, and the
OpenCode ones are named for OpenCode. To run the server, see
[SERVER.md](SERVER.md).

Contents:

- [Install the mod](#install-the-mod)
- [Install in the Claude desktop app on Windows 11](#install-in-the-claude-desktop-app-on-windows-11)
- [Install the OpenCode reporter](#install-the-opencode-reporter)
- [OpenCode settings](#opencode-settings)
- [In the session](#in-the-session)
- [Options](#options)
- [The settings window](#the-settings-window)
- [Over TLS](#over-tls)
- [Messaging your other orchestrators](#messaging-your-other-orchestrators)
- [The brain's tools](#the-brains-tools)
- [What leaves the session](#what-leaves-the-session)
- [Sessions without the mod](#sessions-without-the-mod)
- [The OpenCode reporter: what it trusts](#the-opencode-reporter-what-it-trusts)

## Install the mod

The reporter is a Claude Code mod. Its source is `plugin/claudecode/` (with shared code in `plugin/core/`), and what you install is
the built plugin that each release commits to `dist/claudecode/` on `main` (DECISIONS 60) and zips for Claude Desktop. Install it from the eengelking
marketplace, in Claude Code:

```
/plugin marketplace add eengelking/skills
/plugin install podium-reporter@eengelking-marketplace
```

The reporter connects with a **reporter config file**, a certificate that the Admin makes for you: save it in `~/.podium/` as
described in [Over TLS](#over-tls). The server's reporter port is always on, so a config is how a reporter connects, and
the Admin can make one for you in Admin > People or with `podiumctl person add <name>`. The steps for moving a reporter that uses a token
to a config are in [Moving from a token to a certificate](SERVER.md#moving-from-a-token-to-a-certificate).

A token sent over plain HTTP was removed in 1.8 ([DEPRECATIONS.md](DEPRECATIONS.md#reporter-tokens-over-plain-http)): the mod has no `token`
option, sends no `X-Podium-Token` header, and never connects over plain HTTP: it connects to the address in the reporter config file. Your `userName` option and `PODIUM_USER` still work, and `PODIUM_USER`
set in a terminal still wins over the option in a Claude Code session.

- With no reporter config file the mod sends nothing, and `/podium` and the status line say "no reporter config" and tell you to ask the
  Admin for one (Admin > People > your name).
- The default Admin (the name `Admin` and the admin secret that `podiumctl token` prints) is for setting up Podium and for backups. It
  does not use `podium-reporter`: make a person and give their reporter a config instead.
- A server that has no sign-in (no token set) cannot make a reporter config, so neither reporter can report to it. Of
  Podium's own tools, only the simulator (`--open`) can.

If an Admin reissued your config, the certificate you still hold is refused and the status line says "certificate replaced": the message names the Admin and the time (`This certificate was replaced by Dana (an Admin) on Nov 26 at 2:02 PM. Save the new reporter config in ~/.podium/ and start a new session.`). When an Admin rotates your token, issues you a new one or reissues your config, each of your sessions also shows a callout, once, to you only and never to the model: who did it ("Dana (an Admin)" for a person who is an Admin, "Admin" alone for the admin secret), when, and that it stays in your credential history; and when the new credential is first used, a second line says so. The time is in your machine's own time, 12-hour, with no zone: the notice says where its time is (`span`) and the reporter tells that instant in local time. An older reporter shows the server's whole sentence instead, with the time in UTC (`Nov 26 at 10:02 PM UTC`). A maintainer of a project you are in is told the same of you, naming the projects they maintain that you are in (`You maintain garden and shop.`). If the server refuses your certificate (revoked, expired, wrong name), the status line says "certificate refused" and the reporter tries again
about once a minute. A machine that sent a token to a server that refuses it is listed on your **My reporters** page as **Revoked**, with the
steps to connect it again.

To work on the mod itself, build it and load the built folder from a checkout for one session instead:

```sh
npm run plugin:dev:claudecode
```

That builds `dist-dev/claudecode` (git-ignored, with the commit stamped in) and starts `claude` with it loaded. Add `-- --watch` to rebuild on every change (then `/reload-plugins`).
The source is not loadable on its own, because it imports the shared code from outside its folder. `npm run plugin:build` builds
without starting `claude`, and `npm run plugin:dev:cleanup` removes the build folders.

To update an installed mod, run this in a shell and then `/reload-plugins` in the session (see "Updating
the mod" in [docs/user-guide/](user-guide/README.md)):

```sh
claude plugin marketplace update eengelking-marketplace && claude plugin update podium-reporter@eengelking-marketplace
```

## Install in the Claude desktop app on Windows 11

**The terminal commands above do not work in the desktop app.** Its Code tab takes no marketplace and no address, so
`/plugin marketplace add` and `/plugin install` cannot be used there. Uploading the archive is the only way in.

1. Install Node.js 20.17 or later from nodejs.org (the LTS installer is enough). If `node.exe` is not on the PATH, or is
   somewhere unusual, set `PODIUM_NODE` to its full path (for example `C:\Program Files\nodejs\node.exe`) as a user environment
   variable. Then quit the Claude desktop app and open it again: it reads its environment when it starts, and it does not read
   PowerShell profiles.
2. Download `podium-reporter-<version>.zip` from the [releases page](https://github.com/eengelking/podium/releases).
3. In the desktop app, open **Settings** > **Plugins** > **+ Add** > **Upload Plugin**.
4. Drag the zip onto "Drag and drop plugin files here..." or pick it in the file browser, then choose **Upload**. This installs
   and enables Podium-Reporter.
5. Open **Podium-Reporter** > **Settings**. It lists every option. Fill in `userName` if you want to name yourself, and `sessionName` if you want one. The address comes from your reporter config file.
   Every other option is in the [Options](#options) table, which also says what each one sends off the machine.
6. The app connects over mutual TLS, as the terminal does. Save the reporter config file an Admin gave you as in
   [Over TLS](#over-tls); a token over plain HTTP is no longer accepted.

To check it: start a local session (plugins are not available in cloud or WSL sessions), send a prompt and run `/podium`. You
should see `Connection: online`, and `Messaging: on` if `peers` is set.

The server does not run on Windows (see [SERVER.md](SERVER.md)).
Reports from the app reach the server over the folder link described in [Over TLS](#over-tls), not a socket. Cloud and WSL sessions
do not load plugins.

## Install the OpenCode reporter

The OpenCode reporter (`plugin/opencode/`, with shared code in `plugin/core/`) watches OpenCode 2.x sessions and reports them to Podium, and
answers them from Podium where you allow it (see [OpenCode settings](#opencode-settings)). What you install is the built folder `dist/opencode/`, which a release commits to `main` and zips as
`podium-opencode-<version>.zip` (the nightly prerelease has `podium-opencode-<version>-nightly-<date>.zip`, which reports itself as a dev build). OpenCode supplies the plugin API at runtime, so
nothing else is bundled. Pick one way to install it.

**From the archive.** Download the zip from the GitHub Release and unzip it into a `podium` folder in OpenCode's plugin folder:

```sh
mkdir -p ~/.config/opencode/plugins/podium
unzip podium-opencode-<version>.zip -d ~/.config/opencode/plugins/podium
```

OpenCode loads each folder in its config directory's `plugins/` (`$OPENCODE_CONFIG_DIR` when that is set, otherwise `~/.config/opencode/`).
The folder must hold `package.json` at its top, not one more folder down.

**From Git.** One line, and OpenCode can update it later. Quote the specifier, because `#` starts a comment in a shell:

```sh
opencode plugin add "git+https://github.com/eengelking/podium.git#main::path:dist/opencode"
```

`dist/opencode` on `main` always holds the current release, because `main` only moves on a release, so an update follows the latest release. There is no
version range to pin to. To stay on one version, install the archive above, whose zip is named for its version.
The part after `::path:` is required, because the package is in a folder of the repository and not at its top.
`opencode plugin check` shows an update and `opencode plugin update` installs it.

**Then restart OpenCode's service,** so it loads the plugin:

```sh
opencode service restart
```

The reporter runs in all three ways OpenCode runs. In the background service (the default) it lives as long as the service. With the service
disabled (`opencode service set disabled true`) and with `opencode --standalone` (a private server), OpenCode starts the plugin with each
command, so the reporter lives only as long as that command: a session reports `done` when the command ends.

Settings come from the environment and `~/.podium/config.env`, not from `opencode.json`, apart from the five plugin options at the end of [OpenCode settings](#opencode-settings). The Claude Code reporter does not read that file; it takes its settings from the mod's options (see [Options](#options)).
With a reporter config file in `~/.podium/` (see [Over TLS](#over-tls)) you set nothing else: the file names the server and the person.
A token over plain HTTP was removed in 1.8 ([DEPRECATIONS.md](DEPRECATIONS.md#reporter-tokens-over-plain-http)): a reporter without a config file sends nothing.

See [what the OpenCode reporter trusts](#the-opencode-reporter-what-it-trusts), and `plugin/opencode/README.md` for what it reports.

## OpenCode settings

The OpenCode reporter reads these from the environment and `~/.podium/config.env`. A variable that is set, even to nothing, wins over the file. Each
switch is off unless it is exactly `true`; `PODIUM_RESPOND` is the one that also takes a level name. Nothing here is read from `opencode.json`, except the
five plugin options at the end of the table. `/podium config` changes four of them in the file from the terminal UI (see [The settings window](#the-settings-window)).

| Setting | Default | Meaning |
|---|---|---|
| `PODIUM_USER` | empty | The name in your reporter config file |
| `PODIUM_IDLE_SECONDS` | `60` | A session is `done` after this long with no activity (at least 5) and with no shell it started still running, unless the OpenCode terminal UI is attached: then it stays `waiting` and keeps taking messages until it is closed or deleted (DECISIONS 59), and ends at once, not after this wait, when the last terminal UI closes (DECISIONS 65). Also the `idleSeconds` plugin option |
| `PODIUM_REPORTER_CONFIG`, `PODIUM_REPORTER_CONTEXT` | empty | Which reporter config file to use over TLS (see [Over TLS](#over-tls)). `PODIUM_REPORTER_CONFIG=none` uses no file and sends nothing |
| `PODIUM_ACTIVITY_FEED` | off | The activity feed, as for Claude Code's `activityFeed` option. Answering needs it too |
| `PODIUM_ACTIVITY_OUTPUT` | off | A shell call's output in the feed. Needs the feed on |
| `PODIUM_BACKGROUND_OUTPUT` | off | As for `backgroundOutput`. Needs `PODIUM_ACTIVITY_FEED`, and the Admin's Background shell output switch |
| `PODIUM_FULL_PROMPTS` | off | Whole task prompts and final answers, as for `fullPrompts` |
| `PODIUM_SESSION_RECORDING` | off | Allow session recording, as for `sessionRecording`. The person is told through a toast when a recording starts or stops |
| `PODIUM_FILE_DIFF` | off | Send a changed file's diff on request, as for `fileDiff`. The list of changed files is always sent |
| `PODIUM_RESPOND` | off | How far Podium may answer: `true` or `questions`, `questions-and-plans`, or `everything`. Needs `PODIUM_ACTIVITY_FEED` too, and the Admin's Respond from Podium switch |
| `PODIUM_PEERS` | off | Message my other orchestrators. The reporter then adds the `podium_peers`, `podium_send`, `podium_request_access` and `podium_chat_read` tools once Podium says the session takes part. OpenCode withdraws them if it stops. Claude Code registers them once and keeps them, and a call while the session does not take part is refused with the cause (the `plan` tool is always there in both). `/podium allow`, `/podium decline` and `/podium deliver` answer a request (see [Messaging your other orchestrators](#messaging-your-other-orchestrators)) |
| `PODIUM_BRAIN` | off | What this machine allows the brain to do (#1395): `off`, `sync` or `memory`; any other value is `off`. The report states it each time. A session does the lowest of it, the Admin's Brain switch and the person's mode for this machine on My reporters, and one with no person behind it never has the brain. With it on the reporter offers the brain's fourteen tools ([The brain's tools](#the-brains-tools)). In Claude Code, `sync` mode also keeps your memory files in step with the brain and adds a fifteenth tool, `podium_brain_sync` ([SPEC 13.5](spec/13-the-brain/13-05-sync-with-local-memory-files.md)); OpenCode has no memory files and does not offer it |
| `PODIUM_EXPLAIN_FAILURES` | off | Ask a model for a short explanation of each failure, from its redacted record only. It uses `ctx.experimental.generate` with the cheapest small model in OpenCode's model list (an enabled chat model whose id names a Haiku, mini, nano, flash, lite or small tier) and uses OpenCode's default model only when none is listed (a chosen model that fails gives no explanation, so the expensive default is never the retry). The explanation ends with the model that wrote it. It is cut at 400 characters, and its cost is not counted anywhere |
| `flushIntervalMs`, `heartbeatMs`, `sessionName`, `idleSeconds`, `fileDiffPreload` | `1000`, `5000`, empty, `60`, on | Plugin options in `opencode.json`, bounded as for Claude Code (flush at least 200, heartbeat at least 1000). `sessionName` is used only for a session OpenCode has not named. `fileDiffPreload: false` turns off sending the diffs ahead of a request; it only narrows `PODIUM_FILE_DIFF`, so it never turns a diff on. These five are read only if OpenCode hands the plugin its options, and the PR that added them (#978) found they cannot be set on an auto-discovered plugin, which every install above is. That is not confirmed with a live run, so use the environment variable (`PODIUM_IDLE_SECONDS`) where one exists |

What OpenCode reports: the model and its provider, tokens and cost (OpenCode's own figure), the context size and percent (from `ctx.model.list`, so a model
that list does not hold shows a size and no percent), effort (the model's variant on each step, shown as observed), the skills it used (from the `skill` tool), tokens per
model, the plan (from the todo tool, or the name the `plan` tool gives it), the files it changed, failures with the engine's error text (a run that auto-compacts three times before it fails is classed "Context window exhausted", with the times of the compactions as evidence; a shell call that exits non-zero is a failed call with its exit code, read from the call's `metadata.exit`, which OpenCode 2.2.5 sets and reports as a success), compactions, and the git branch, the project's root and `owner/name` from its git remote (the folder's name when there is none), the background work an idle session still runs (a shell, named by its first word and never its command, or a subagent, at most 20; shown as the wait on the card rather than a wait on you), whether the terminal UI is attached (`true`, or unknown), and, for a dev build, the commit it was built from (and for a nightly its day), shown as the version label (SPEC 6.8, The label).

Not available on OpenCode, and why:

- **Messages after the session goes `done`.** A session reports `done` after `idleSeconds` of quiet (60 by default) unless the OpenCode terminal UI is attached. A `done` session is a closed one: a question or permission still open on it is closed as ended, and the session takes no message from Podium until it reports activity again, which reopens it under the same id. With the terminal UI attached it stays `waiting` and keeps taking messages (DECISIONS 59). When the last terminal UI closes, a session that is quiet at that moment reports `done` with `endReason: detached` at once, and its card leaves about ten seconds after the terminal closes (DECISIONS 65). A session that is running, or has a question or permission open, is kept. Under `opencode --standalone` or with the service disabled, the command ending also ends the reporter.
- **`attached` is `true` or unknown, never `false`.** The reporter sees only its own terminal UI part. A session run from `opencode serve`'s web client, the desktop app or `opencode run` has a client it cannot see, and `false` would make Podium hide the card after a minute (the rule for a Claude Code session left running after `/exit`). So `attached` is `true` while the terminal UI part is attached and unknown (`null`) otherwise, and the console cannot tell a session left running without a terminal from one with a web client.
- **Plan approval and `/clear`.** OpenCode has no plan-approval step and no equivalent of `/clear`, so the console does not offer them for an OpenCode session.
- **The fork command.** The console's fork command is a shell line (`claude --resume <id> --fork-session`). Podium knows no OpenCode command line that starts a new session from a copy of one, so the cell reads as not available. The resume command works.
- **A cost for explained failures.** The explain call does not report usage, so its cost is in no total.
- **Rate limits.** OpenCode's event stream carries none. OpenCode's HTTP API has `usage.limits` (`/api/experimental/usage/limits`), which returns the allowance of the OpenCode Console workspace the person is signed in to (the Go plan's rolling, weekly and monthly percent used, and per-model budgets), and a failed step names `rate_limit` as its reason. It is an experimental call for one vendor's plan, not a provider's rate limit, and the reporter does not read it.

A plan's steps come from OpenCode's todo tool, which exists only with `experimental.todo: true` in `opencode.json`. Without it the plan shows the title the `plan` tool gave it and no steps.

## In the session

The session is in Chat's People and agents list as soon as it starts, and it appears on the wall once you send its first prompt. A session that has done nothing yet is kept
off the wall, because Claude Code's background daemon also runs idle twins and spares that report too (see
"Sessions that have not done anything yet" in [docs/user-guide/](user-guide/README.md)).

- `/podium` prints the console link, the connection state and report counts. It also says how the reporter signs in and
  why messaging is on or off (#825), from what the mod already holds; it never prints a token:
  - `Sign-in:` is `reporter config file <path> (mTLS)` or `none` (no reporter config file; a token is no longer accepted).
  - `Messaging:` is `on`, or `off, because <reason>`, then the facts behind it: `peers option` (`on` or `off`, as the mod
    read it), `interactive` (`yes` or `no`, with the surface the session started on: `terminal`, `desktop`, `vscode`,
    or `no surface`) and `Podium says` (`takes part`, `does not take part`, or `nothing yet` before the first reply).
    The reason is the first that applies: the session has ended; the `peers` option is off on this machine; the session
    is not interactive (a `claude -p` run); there is no reporter config file;
    the session has not reported yet; or Podium says no, which means its messaging flag is off.
  - `Option problem:` names a switch option whose value is not `true` or `false` (the text `"true"`, say). The mod does not
    read such a text as true, so a consent option is never turned on by a stray value; it uses the default and the line
    says which option to fix.
- In OpenCode `/podium` shows the same `Sign-in:`, `Messaging:` and `Context:` lines, and ends with a line that names `/podium name` and `/podium context`. `Messaging:` gives the reason it is off, the first that applies: `PODIUM_PEERS` is off, OpenCode cannot submit a prompt, there is no reporter config file, no session has reported yet, or Podium says no. There is no `interactive` fact and no `Option problem:` line. The answer is a toast, because the command has no way to print a reply. The status line also stays in the prompt's footer, not only as a toast on change.
- `/podium config` opens the settings window, in Claude Code and in OpenCode (see [The settings window](#the-settings-window)).
- `/podium review` (OpenCode only, #1407) asks the session to run the memory review, as your own request. It works only where the brain's tools are offered and a run was started for this session in the console (see [The brain's tools](#the-brains-tools)). Claude Code has the `podium-brain-reviewer` agent instead.
- `/podium name <text>` gives the session a display name. OpenCode keeps it in its plugin storage, so it survives a restart, and it wins over the title OpenCode gives the session and the `sessionName` option. OpenCode sends no title when a session is resumed, so the reporter keeps the title it was given and shows it again after a resume. Without one, a name you gave the session in Claude
  Code (for example with `/rename`) is its name in Podium. A rename shows within about 30 seconds, with no prompt,
  and a prompt shows it at once. The title the Claude desktop app shows for the session comes next, read from
  `claude agents --json` about every 30 seconds (#595); it is the only source on a Team or Enterprise login, where
  Claude Code skips the mod's `classic.*` hooks (see
  [My session's name is the folder](gotchas/session-name-is-the-folder-and-classic-hooks-are-skipped.md)). The
  `sessionName` option and the worktree or folder name come after.
- Effort is read from each model request, so a change made with `/effort` shows after the session's next
  prompt, not when you pick it.
- With `peers` on, `/podium allow <id>`, `/podium decline <id>` and `/podium deliver <id>` answer a messaging
  request (see [Messaging your other orchestrators](#messaging-your-other-orchestrators)). `/podium` runs at
  once, even during a turn, and lists the requests still waiting for you. `/podium allow` names the level the pair
  has afterwards, which can be higher than the one asked for, since allowing never lowers a right.

The status line under the prompt reads:

| Status line | Meaning |
|---|---|
| `podium vX.Y.Z ● N live` | Connected. N is the cards on the wall, so a session that has not run yet reads 0 |
| `podium vX.Y.Z ○ offline` | The server is unreachable. Reports queue up and go out when it is back |
| `podium vX.Y.Z ○ refused: session belongs to someone else` | The server holds this session id for another person |
| `podium vX.Y.Z ○ server too old for this reporter` | The server rejected the report's version. Upgrade the server |
| `podium vX.Y.Z ○ refused: session belongs to another harness` | The server holds this session id for a different harness |
| ends in `· update mod` | The mod and the server are on versions that do not match, and the mod is older |
| ends in `· upgrade server` | The mod is newer than the server supports |
| ends in `· update available` | The server supports a newer mod than yours |
| ends in `· live brain` | In `memory` mode, the last load or search was answered by Podium |
| ends in `· offline copy, <date>` | In `memory` mode, the offline copy answered, and this is the date of its last contact (`offline copy` with no date when the copy has none) |

The brain's words follow the last answer: when no one answered, or the brain is off, the line says nothing of it. OpenCode draws the same words at the end of its status line in the prompt's footer.

Claude Code puts a `⚠` and the mod's name in front of the line. That is how it draws every mod's status
line, not a Podium warning (see [docs/gotchas/](gotchas/README.md)).

## The settings window

`/podium config` opens a settings window (#1001). It shows the same groups in the same order with the same words in every harness:
Consent (Respond from Podium, Message my other orchestrators, Share the activity feed), Connection (the server and your name), Timing and
Context. Every change takes effect at the next start of the reporter, and each row says so. It holds no credential: there is no token row.

| | Claude Code | OpenCode |
|---|---|---|
| What opens | A pane under the prompt, one control per setting; each control saves on its own. Esc closes it | A stack of the terminal UI's dialogs: the menu, then a list or a value for the row you pick. Esc closes each |
| What you can change | `respond`, `peers`, `activityFeed`, `flushIntervalMs` (at least 200) and `heartbeatMs` (at least 1000) | `PODIUM_RESPOND`, `PODIUM_PEERS`, `PODIUM_ACTIVITY_FEED` and `PODIUM_IDLE_SECONDS` (at least 5) |
| Where it writes | Where Claude Code keeps the plugin's options, through its own settings call, as the `/config` menu does | `~/.podium/config.env`, mode `0600` in a `0700` folder. Only those four keys; every other line is kept as it was |
| Shown only | The server (the address in your reporter config file), your name (change it with `/plugin configure podium-reporter`), and the context (`/podium context use <name>`) | The server (the address in your reporter config file), your name (`PODIUM_USER` in `~/.podium/config.env`), and the context |
| A row it cannot change | A row your organization's managed settings own says `set by managed settings` | A row a `PODIUM_*` variable decides says `set by PODIUM_X` and shows the value the reporter runs with, not the file's. An `idleSeconds` in `opencode.json` wins over both and says `set by opencode.json` |
| With no window | `claude -p`, or any mode with no surface to draw a pane: the command says `No settings window in this mode. Run /plugin configure podium-reporter.` | No terminal UI part attached: the command says the window needs the terminal UI, that your settings are in `~/.podium/config.env`, to edit it or set the `PODIUM_*` variables, and that they are read at the next start. Under `opencode run` the command is not run at all and the text goes to the model |

A change is made only from your own pick in the window, in your own session. A project's files are never read for a consent option, and the
reporter gives the model no tool that changes one. In OpenCode the terminal UI part writes the file itself; there is no RPC method that writes a setting (see
[what the OpenCode reporter trusts](#the-opencode-reporter-what-it-trusts)). It writes only when it runs on the same machine, with the same home,
as the reporter: a terminal UI attached from another machine is told where the file is and changes nothing.

Limits found so far:

- **Claude Code keyboard.** The pane asks for the keyboard when it opens and again about 150 ms after the command returns. In a live run
  (Claude Code 2.1.319) the keys reached the pane with no click when the person waited about a second with an empty composer; a key typed in
  the first moment went to the composer and the pane never took the keyboard. `ctrl+x`, then `Tab`, moves the keyboard into the pane at any time.
  The footer also names `/plugin configure podium-reporter`.
- **Claude Code keys.** A line under a rule says which keys work: Tab and Shift+Tab move between settings, Up and Down pick a value in the
  list you are on, Enter saves and Esc closes. In a terminal where the pane has 8 rows or more (Claude Code 2.1.354 or later) the line
  stays at the bottom and the settings scroll above it; PageDown reaches what follows the last control. With fewer rows, as in a short
  terminal, or on an older version, the line follows the last setting.
- **When a change takes effect.** Claude Code reloads the mod when one of its options changes. That was seen to apply the report interval,
  but not shown for a consent option, so the window promises only the next start. The OpenCode reporter reads its settings at its start only.
- **Desktop and web apps.** The Claude desktop app and OpenCode's desktop and web apps have not been checked (#1122).
- **Narrow terminals.** Below 60 columns both windows use short labels (`Respond`, `Peers`). An OpenCode dialog cuts a long line rather
  than wrapping it. Claude Code wraps the key line. In a narrow terminal it draws the pane above the prompt, a few rows high, and the
  settings scroll in it; `/plugin configure podium-reporter` shows them all.
- **Environment variables in Claude Code.** Of the plugin's [options](#options), Claude Code takes only `userName` from the environment, as
  `PODIUM_USER`, at a session's first start, where it wins over the option (see
  [more than one login](user-guide/02-set-it-up.md#more-than-one-login-on-one-machine)). It also reads three variables that are not options:
  `PODIUM_REPORTER_CONFIG` and `PODIUM_REPORTER_CONTEXT` pick the reporter config file (see [Over TLS](#over-tls)), and `PODIUM_NODE` is the
  path of the `node` it connects with. Its pane marks a row only when managed settings decide it ("set by managed settings"). OpenCode marks a
  row a `PODIUM_*` variable decides.

## Options

Set the mod's options with `/plugin configure podium-reporter@eengelking-marketplace`, or in
`~/.claude/settings.json` under `pluginConfigs`, `podium-reporter@eengelking-marketplace`, `options`
(`podium-reporter` for a copy loaded with `--plugin-dir`). A copy loaded with `--plugin-dir` still takes an option it is not
given under `podium-reporter` from your own settings, so a test session sets every option in its `--settings` file
(`scripts/podium-session-options.mjs options`, #931). Every option also has a row in the `/config` menu. `/podium config` changes the consent and timing options from a
pane (see [The settings window](#the-settings-window)).

| Option | Default | Meaning |
|---|---|---|
| `userName` | empty | The name in your reporter config file; leave it empty and the session reports as the person the file was issued to. Either way, reports also carry that name and this machine's name (see [What leaves the session](#what-leaves-the-session)) |
| `flushIntervalMs` | `1000` | Minimum time between reports while something changes. A report over 32 KB that only counted (tokens, cost, context, call counts) waits up to `heartbeatMs` (SPEC 6.7) |
| `heartbeatMs` | `5000` | Report at least this often |
| `sessionName` | empty | Display name override (below `/podium name` and the name set in Claude Code) |
| `showStatus` | `true` | Show the status line entry |
| `fullPrompts` | `false` | Send each agent's whole task prompt and final answer (up to 20,000 characters each, secrets redacted) so the console can open them in a modal. Off by default: only the first 400 characters leave the session. Only the session's owner, signed in, and an Admin can read them, and an Admin's read is told to the owner |
| `activityFeed` | `false` | Send an agent's recent activity: while someone has that agent's panel open in the console, its last 20 tool calls (the tool's name and a short summary of its arguments) and the text it writes between them, each cut to 300 characters with secrets redacted. A Bash call also sends its whole command, up to 20,000 characters with secrets redacted. Nothing is sent for an agent nobody is watching, and the server keeps it in memory only, unless the server's Admin chooses to keep Activity history: then the server asks for every running agent and the orchestrator, and stores what arrives until the Admin's period ends, readable only by you and the Admin. The orchestrator's own loop works the same way. Only the session's owner, signed in, and an Admin can watch, and an Admin's read is told to the owner. The server's Admin can also switch the feed off for everyone under Admin > Settings > Feature flags (on by default). While it is off the server asks no mod for it |
| `activityOutput` | `false` | Needs `activityFeed` on. While someone has an agent's activity feed open in the console, send what that agent's Bash commands printed (stdout then stderr, up to 20,000 characters, ANSI codes removed) and whether it failed. The server holds it in memory and never stores it. Secrets that look like secrets are replaced with `[redacted]`, but command output can hold what the redactor does not recognize: file contents, environment dumps, tokens of an unfamiliar shape. It needs the server's Bash output in the activity feed switch in Admin > Settings > Feature flags (off by default) |
| `backgroundOutput` | `false` | Needs `activityFeed` on. While someone has the Background tab of an agent's Activity open in the console, send each background shell's or monitor's whole command (up to 20,000 characters) and what it printed (the newest 20,000 characters, ANSI codes removed). The server holds it in memory and never stores it, and an Admin who reads it is recorded and you are told. Secrets that look like secrets are replaced with `[redacted]`, but output can hold what the redactor does not recognize. It needs the server's Background shell output switch in Admin > Settings > Feature flags (off by default). Without it the tab still lists each item's state and times. On Claude Code the output also needs the session's task folder to be known; where it is not, the tab says it was not collected |
| `fileDiff` | `false` | Send a file's diff on request: when the session's owner opens a file in the console's Files list, the mod reads that one file's diff (`git diff`) and sends it, cut at 2,000 lines or 200,000 bytes. With `fileDiffPreload` on (below) it reads every changed file's diff while the owner has the session's page open. It is source code. The mod replaces anything that looks like a secret with `[redacted]` before it leaves the machine, on removed lines too, and counts them; that is best effort, not a guarantee. `.env*`, key and credentials files are never sent. The server hands it to the one browser that asked and keeps no copy. It needs the server's File diff switch in Admin > Settings > Feature flags (off by default) |
| `fileDiffPreload` | `true` | Needs `fileDiff` on. While the session's owner has its page open in the console, read the diff of every changed file in the background so a file opens with no wait, and read it again when the file is edited again. The diffs are redacted as above, sit in the owner's browser page and are thrown away when the page is left; the server keeps none. This reads files nobody opened, so more source code leaves the machine than with `fileDiff` alone. Set it to `false` to read a diff only when the owner opens that file |
| `respond` | `off` | Respond from Podium: what this session accepts from Podium, sent by its owner or by an Admin its owner has allowed (My reporters, Admin may respond). See the levels below. It needs `activityFeed` on too, and the server's Respond from Podium switch in Admin > Settings > Feature flags (off by default) |
| `peers` | `false` | Message my other orchestrators: this machine's orchestrators can message your other orchestrators through Podium, within the rights you set on My reporters. See [Messaging your other orchestrators](#messaging-your-other-orchestrators). It needs your reporter config file and the server's Orchestrator messaging switch in Admin > Settings > Feature flags (off by default). Set it on each machine that takes part |
| `brain` | `off` | Allow the brain: what this machine allows Podium's brain to do, `off`, `sync` or `memory`. The report states it each time (`session.brain`). Any text other than the three reads as `off`. A session does the lowest of it, the Admin's Brain switch and the person's mode for this machine on My reporters (off, then sync, then memory). It is the machine's and the server cannot change it. With it on the reporter offers the brain's fourteen tools ([The brain's tools](#the-brains-tools)). In Claude Code, `sync` mode also keeps your memory files in step with the brain and adds a fifteenth tool, `podium_brain_sync` ([SPEC 13.5](spec/13-the-brain/13-05-sync-with-local-memory-files.md)); OpenCode has no memory files and does not offer it |
| `sessionRecording` | `false` | Allow session recording: this machine's sessions may be recorded whole when the Admin has turned on the server's Session recording switch and the session's owner or an Admin chooses to record. Off, nothing is recorded whatever the server says, and the terminal says so when a recording was chosen anyway. A recording holds whole prompts, file contents and command output, with anything that looks like a secret replaced on the machine (best effort, not a guarantee). See [REPLAY.md](REPLAY.md) |
| `explainFailures` | `false` | Ask a small model (Haiku, low effort) for a two-sentence explanation of each failed agent, from the redacted failure record only. Costs a little; off by default |

The levels of `respond`:

| Level | The session accepts |
|---|---|
| `off` | Nothing |
| `questions` | Answers to questions, and new messages while idle |
| `questions-and-plans` | The above, plus approving or rejecting a plan |
| `everything` | The above, plus allowing or denying a tool (allow once only), and `/clear` and `/compact` |

## Over TLS

This is the standard way to connect, and from 1.8 the only one. When the Admin gives you a reporter config file
(`reporter-config-<name>-<epoch>.pem`), save it in `~/.podium/` and
run `chmod 600` on it: it holds your private key, and the reporter refuses a file others can read. On Windows the folder is
`%USERPROFILE%\.podium` (for example `C:\Users\<name>\.podium`); there is no `chmod`, and your user folder is
already closed to other accounts, so keep the file there and do not share it. The reporter finds your home folder from `HOME`,
else `USERPROFILE`, else `HOMEDRIVE` plus `HOMEPATH`, and `/podium` shows which one it used on a `Home folder:` line (or says
that none was found). The reporter then
connects to the address in the file, the server's reporter port, over HTTPS with your certificate, and the certificate is what proves who you are. That port accepts only a valid certificate. No token is sent. Nothing is installed on your machine.
A session with no `userName` option and no `PODIUM_USER` reports as the name in the file's `# user:` line. If either is
set to another name, the status line (on OpenCode, the console line below) says "wrong config for this name" and names which one: empty it, or set it to the
file's name. Set `PODIUM_REPORTER_CONFIG` to use a file somewhere else: that file is the only one considered, and a missing one sends nothing rather than falling back to `~/.podium`. Set it to `none` to use no file at all (nothing in `~/.podium` is read, the status line says `reporter config off`, and the session sends nothing); a test session that must never reach your real server names its own server's config, or sets `none`. With no file, the reporter sends nothing and says it needs a config (a token over HTTP is gone since 1.8).
A person has one live certificate, so on several machines copy the same file to each `~/.podium/`; a new config from **Reissue config** revokes the
earlier one on all of them. If you use more than one Podium server, name each file with a context (below).
The OpenCode reporter finds and uses the file the same way, with no helper: it makes the connection inside the OpenCode process, and it draws no status line of its own in the connection, so what is wrong (a file others can read, an expired or refused certificate, the wrong name) is written once to the console as a `podium-reporter:` line.

### Contexts: more than one Podium server

With more than one config file (a home server and a work one, or a test server beside the real one), the newest file wins
unless you say otherwise. A context is a name for one file, and the current context is the one new sessions use.

```
/podium context add home reporter-config-Dana-1767225600.pem
/podium context add work reporter-config-Dana-1769904000.pem
/podium context              # list them; * marks the current one
/podium context use work     # the next session reports to work
```

`podiumctl context` does the same from a shell, on the same file (`~/.podium/contexts.json`). The other verbs are `show`,
`rename` and `remove`; `remove` never deletes the config file.

- **Switching never touches a running session.** It keeps the server and the person it started with. Start a new
  session to use the new context.
- **Two servers at once.** Set `PODIUM_REPORTER_CONTEXT=work` in one terminal before starting Claude Code or OpenCode there. It wins over
  the current context for that terminal only. `PODIUM_REPORTER_CONFIG` still wins over both.
- **The status line and `/podium`** show the context, such as `podium v1.4.0 [work] ● 3 live`. A context that could not be
  used shows `[context unusable]`.
- **The name still has to match.** If `userName` or `PODIUM_USER` is set, a context whose file is for another person is
  refused with "wrong config for this name". Leave both empty to use contexts for different people.
- **A reissued config is a new file name.** A context points at the file you gave it, so after an Admin reissues your
  config, point the context at the new file: `/podium context remove work`, then `/podium context add work <new file>`.
- **A context that does not work** (the name is not defined, or its file is missing or not a reporter config) shows
  under `Context problem:` in `/podium`, and the reporter uses the newest file so it keeps reporting. Fix it with
  `/podium context`.
- **With no contexts, nothing changes.**

- **It needs `node`.** The reporter starts a small helper (`plugin/core/tls/helper.mjs`) that makes the connection. It looks for
  `node` at `PODIUM_NODE`, on the PATH Claude Code started with, then in Homebrew, `/usr/local`, `/usr/bin`, `/opt/local/bin`, `/snap/bin`, Volta, `~/.local/bin` and nvm. A
  Claude Code started from a desktop launcher often has none of these on its PATH, so set `PODIUM_NODE` to the full path.
  **On Windows 11, Node.js must be installed** (the LTS installer from nodejs.org is enough). Install it before you start
  the Claude desktop app, or quit the app and start it again afterwards, because the app reads its PATH when it starts. Without
  `node` the connection over TLS cannot start and `/podium` says `no node`. The reporter looks on the PATH, then in
  `%ProgramFiles%\nodejs`, `%LOCALAPPDATA%\Programs\nodejs` and `%LOCALAPPDATA%\Volta\bin`. For a `node.exe` anywhere else, set
  `PODIUM_NODE` to its full path, for example `C:\tools\node\node.exe`. Use Node 20.17 or later. Before it starts the helper the reporter runs `<node> --version` (it waits at most 3 seconds). A node older than 20.17 is not started: the status line shows `old node` and `/podium` says which version it found. A file that prints no version, such as a `PODIUM_NODE` that names `/usr/bin/false`, shows `no node` and `/podium` says that file is not a working node. The number 20.17 is `HELPER_NODE_MIN` in `plugin/core/tls/errors.mjs`. OpenCode has no helper (it makes the connection inside its own process), so it has no such check.
- **On Windows the reporter and its helper pass requests through a folder, not a socket.** On macOS and Linux the reporter sends to the helper over
  a Unix socket. Windows has none the reporter can use: Node there has no Unix sockets, and Claude Code's `$.http.fetch` accepts only a Unix socket
  path and refuses a Windows pipe address. So the reporter writes each request as a small file in `%USERPROFILE%\.podium\run\<session>\`, the helper
  sends it over the same mutual TLS connection, and it answers on its own output; the replies are never written to disk. Nothing listens on a port. The file
  is gone as soon as the helper has read it. By default only your account, SYSTEM and Administrators can open that folder, as with the config file.
  The file holds only the method, path and body, no header: the reporter sends just `Content-Type`, which the helper sets, and a token is not needed with a certificate. The reason, the other options
  and what is unknown are in [DECISIONS 51](decisions/51-the-reporter-config-folder-on-windows-is-userprofile-podium.md).
- **It renews its own certificate.** Your certificate lasts 90 days by default. With 30 days left, or half its lifetime if that is shorter, the helper asks the server
  for a new one and saves it in the same file, in one step, so no session sees half a file. Nothing for you to do, and
  several sessions at once are fine. A certificate that has expired is not renewed: the reporter checks its date before it
  connects, and the status line and `/podium` say the certificate expired on that date and that an Admin must generate a new
  reporter config. The session keeps its reports and tries again every few seconds without sending anything: `/podium` shows `offline, retrying` and `Last error: HTTP 502`, and its `TLS:` line gives the reason. If an Admin revoked it, the same applies. You save the new file in `~/.podium/`.
- **It says what is wrong.** The status line and `/podium` name the problem: no `node`, a file others can read, a file for
  another name than this session's, an expired or revoked certificate, or a server certificate that is expired, for
  another name or from another CA. It never falls back to HTTP.
- **What the status line is telling you.** The server's side of this (turning TLS on and the reporter port) is in
  [SERVER.md](SERVER.md#built-in-tls). OpenCode shows the status line in the prompt's footer, and its reporter also writes a problem once to the console as a
  `podium-reporter:` line, and `/podium` shows it, so read the table below as that line and the `TLS:` line on OpenCode.

  | Status line says | What it means and what to do |
  |---|---|
  | `config too open` | Others can read the file. Run `chmod 600` on it (macOS and Linux; Windows does not check this) |
  | `connecting` | The session has not heard from the server yet. It goes once the first report is answered |
  | `offline, retrying` with `Last error: HTTP 502` | The helper could not reach the server. If the config file's `# server:` line says `localhost` and this is not the server's machine, change it to an address this machine reaches; see [the gotcha](gotchas/on-windows-podium-says-offline-http-502-when-the-config-names-localhost.md) |
  | `no node` | The helper could not find `node`. Install Node.js (required on Windows 11 too, then restart the Claude desktop app), put it on the PATH Claude Code starts with, or set `PODIUM_NODE` to its full path. It also shows when the file found, or the one `PODIUM_NODE` names, prints no version when run with `--version`, so it is not a working node |
  | `old node` | The `node` the reporter found is older than 20.17, and the message gives its version. Install a newer Node.js, or set `PODIUM_NODE` to one |
  | `config unreadable` | The file is missing or is not a Podium reporter config. The status line adds the reason when the helper gave one (for example that the file holds more than one person certificate). When `PODIUM_REPORTER_CONFIG` names a file that cannot be used, the message gives its path and the session sends nothing, not even over HTTP. Fix the path or ask the Admin for a new file |
  | `wrong config for this name` | The file is for another person than the name this session already has, from the `userName` option or `PODIUM_USER` (the message says which). Use that person's file, or empty that setting so the session takes the file's name |
  | `certificate expired` | Your certificate expired on the date the message gives, and an expired certificate is not renewed. Ask an Admin to generate a new reporter config |
  | `certificate refused` | The server turned your certificate away, on a report or on a renewal: an Admin revoked it (Revoke certificate or Revoke all), it has expired, or it is not one this server issued. Ask an Admin to reissue your config. |
  | `server closed connection` | The server restarted, or it refused the certificate. If it goes on, ask for a reissue |
  | `server not trusted` | The server's certificate is not from the CA in your file. The CA may have been rotated: ask for a new file |
  | `server certificate expired` | The server's own certificate has expired. It is not your file: tell whoever runs the Podium server |
  | `check the clock` | The server's certificate looks expired or not yet valid from here, and either this machine's clock disagrees with the server's by more than 5 minutes (the message gives both times), or the connection failed before the server could say what time it is (the message gives this machine's date and says a wrong clock is the likely cause). Check the system date and time. If they are right, tell whoever runs the Podium server |
  | `server certificate refused` | Your machine refused the server's certificate for a reason not listed here (the message gives the code). Tell whoever runs the Podium server |
  | `wrong server name` | The address in the file is not a name the server's certificate carries |
  | `helper cannot start`, `helper not ready` | The helper could not start. Check that `node` runs, then start a new session |
  | `helper stopped` | The helper exited and the message says why. It restarts on the next session |

  A skewed clock on either machine can make a good certificate look expired or not yet valid. When the server's certificate looks
  that way, the status line says `check the clock` and shows this machine's date, and the server's too once it has answered once.
  It never says the clock is certainly wrong, because the certificate could be expired. Your own certificate is judged by the
  server's clock, so a server with a wrong clock can refuse a good one: that shows as `certificate refused`.
- **When the file is read.** The session picks its file when it starts, so a new file saved beside the old one (a
  reissued config has a new name) is used from the next session. The file the session uses is read again before a
  request whenever it changes on disk, if it is still for the same person. That is how a renewal made by another
  session reaches this one, and how a reissued config saved over the old file is used within seconds. The server
  address stays the one read at start. `/clear` keeps the helper running.
- Where it runs: the Claude Code command line on macOS and Linux, and the Claude desktop app on macOS and Windows
  (`$.process` works there, #408). The desktop app has no `/plugin marketplace`; the mod is added by uploading an
  archive in Settings > Plugins. Each release has one attached, `podium-reporter-<version>.zip`, and so does the nightly
  prerelease (#835). `node scripts/podium-reporter-zip.mjs` builds the same file from a checkout. An installed archive has no
  `.git`, so a release's shows a clean build in `/podium`. A nightly's archive carries the stamp of the commit it was built from,
  so its `/podium` shows a dev build (SPEC 6.8). A desktop session can start before its client attaches, so `session.start` reports no
  surface; the mod counts the session as interactive once a client shows on the roster, and keeps that for the
  session (#408). On Windows 11 the desktop app connects over mutual TLS with a reporter config file when Node.js is installed (#834); nothing else is built or
  tested for Windows.

### Where the certificate connection works (#685)

The connection with a reporter config file goes through the helper, so it works wherever Claude Code can start `node`. This table is
what was run on 2026-12-01 against a throwaway server with TLS on (reporter 1.7.2, Claude Code 2.1.334, macOS, Node 24 and 26
installed under nvm only: there was no `node` in Homebrew, `/usr/local` or `/usr/bin`). Each row is a real Claude Code run with a
scratch home folder, a scrubbed environment and no other Podium server in reach.

| Surface | Result | How it found `node` | Time |
|---|---|---|---|
| CLI in a terminal (interactive, `node` on the PATH) | Works. `/podium` says `TLS: connected over HTTPS`, `Reports sent: 5, failed: 0` | The PATH | Helper ready in 35 to 41 ms. First report sent about 1.2 s after the helper started, answered in 20 ms |
| `claude -p` (no terminal, `node` on the PATH) | Works | The PATH | First report about 1.0 s after the helper started, answered in 19 to 22 ms |
| A launcher-style start: no terminal, PATH of only `/usr/bin:/bin:/usr/sbin:/sbin` | Works, because nvm's folder is searched | `~/.nvm/versions/node/<newest>/bin/node` | Search 14 ms, first report answered in 22 ms |
| Background session (`claude --bg`, started by Claude Code's own daemon with that same bare PATH) | Works. The helper ends when the session is stopped | The nvm folder | First report answered in 13 ms |
| A machine with no `node` at all | Does not connect, and says so: the status line shows `no node` and `/podium` shows `TLS: Podium needs node to make its secure connection and cannot find it. Install Node.js, put it on the PATH Claude Code starts with, or set PODIUM_NODE to its full path.` Nothing is sent, over https or http | Not found | Answers at once, with no helper started |
| `PODIUM_NODE` set to a path with no file | Does not connect. `PODIUM_NODE` is used first and the PATH is not tried after it. The status line shows `no node` and `/podium` says which path `PODIUM_NODE` named (the old text blamed the PATH, #685) | Not searched | Answers at once |
| `PODIUM_NODE` set to a file that is not a node (for example `/usr/bin/false`) | Does not connect and starts no helper. The status line shows `no node` and `/podium` says that file is not a working node, because `--version` printed no version (it used to say only `helper stopped`, #685) | The file named | Answers within 3 seconds |
| A `node` older than 20.17 | Does not connect and starts no helper. The status line shows `old node` and `/podium` says `node X is older than the 20.17 the helper needs. Install a newer Node.js or set PODIUM_NODE to one.` Tested with stub executables that print an old version, not with a real old Node.js (none was installed) | Found as usual | Answers within 3 seconds |
| A home folder over about 80 characters, with no `TMPDIR` set | Does not connect: `helper cannot start`, "No folder is short enough to hold the helper's socket". With `TMPDIR` set to a short folder it works | The PATH | The socket must fit in 104 bytes |
| Claude desktop app on macOS (opened from the Dock, no `PODIUM_NODE`) | Works. `/podium` says `TLS: connected over HTTPS`, `Connection: online`, `Reports sent: 2, failed: 0`. The helper ran under the app's own plugin folder | nvm's folder (Node 26) | Not measured; about a second or less by eye |
| Claude desktop app on Windows 11 | Works when Node.js is installed (#834); not rerun here | The PATH, `%ProgramFiles%`, `%LOCALAPPDATA%` | Not measured |

What the table shows:

- **The helper does not hold up the first report.** It is ready in about 40 ms, a request through it takes 10 to 20 ms, and the
  reporter's first report goes out about a second after the helper starts because of its own report timer. A feature that needs
  the server before the first turn waits for that timer, not for the helper.
- **A desktop launcher is the likely failure.** An app started from the Dock or a menu has the system PATH, not a terminal's. The
  reporter then looks in Homebrew, `/usr/local`, `/usr/bin`, `/opt/local/bin`, `/snap/bin`, Volta, `~/.local/bin` and nvm. A `node` anywhere else (asdf, mise, fnm, a
  hand-made folder) is not found, and the fix is `PODIUM_NODE` set where the app reads it. On macOS that means in the
  environment of the app itself, because an export in a shell profile does not reach it (`launchctl setenv PODIUM_NODE
  /full/path/to/node` followed by reopening the app is the usual way). `launchctl setenv PODIUM_REPORTER_CONFIG <file>` was tried
  that way on macOS and the app used the file after a reopen; `PODIUM_NODE` set the same way was not tried, because `node` was found.
- **A long home folder needs a short `TMPDIR`.** On macOS `TMPDIR` is always set. On Linux it often is not, so a home folder
  over about 80 characters (a long account name or a network home) leaves the helper nowhere to put its socket. Set `TMPDIR` to a short folder
  only you can use, such as `/run/user/<id>`, before Claude Code starts.
- **`PODIUM_NODE` wins.** If it is set and wrong, nothing else is tried. Unset it, or fix the path.

**Not covered by the desktop run.** It had `node` under nvm, which the reporter searches. A desktop app on a machine whose only `node` is
under asdf, mise or fnm, or on none, was not run, and its result is expected from the CLI rows above, not seen. The config file's name
must also match the `userName` option: a file for another name is refused and `/podium` says so.

The Claude desktop app's own settings are #610 and its session reporting is #594.

## Messaging your other orchestrators

This section is the mod's side. To set messaging up across your machines (the server's flag, rights and limits), follow
[MESSAGING.md](MESSAGING.md). It also covers Traffic (deprecated; Chat replaced it), the console page that shows who talks to whom.

With `peers` on, and once the server says this session takes part, the orchestrator (the session's main loop)
gets four tools. They are offered only then: with the option off, or in a `claude -p` run, no tool appears and
nothing the server sends is taken.

| Tool | What it does |
|---|---|
| `podium_peers` | Lists the orchestrators it can reach on your other machines: name, machine, OS, project, status, and whether it can send there (with or without your approval). Says which of your machines are left out and why |
| `podium_send(to, text)` | Sends a message to an agent by its id (`#7`, as `podium_peers` lists it; never reused), or to `name@machine`, or `name@machine#id`, or answers a person who wrote to it through Chat with `person:name`, or answers in a Direct Message with several members with `convo:<id>` (the message gives the id; only from an agent a person wrote to there in the last hour), or posts in a Chat channel with `channel:group` (My group, never a group channel: that is addressed by its id as `channel:gch:<id>` and never by name, #1489; the agent must have been called in with an `@` in that channel during the last hour), `channel:general` (General) or `channel:<name>` (a public channel; every channel takes a post only from an agent it called in during the last hour): the post shows in that channel for everyone who can read it. It answers sent, waiting for the receiver to answer a permission prompt, waiting for your approval, or not sent with Podium's reason |
| `podium_request_access(to, right, reason)` | Asks you for a right to see or to send to one of your machines. The answer arrives later as a message |
| `podium_chat_read(channel?, before?)` | With no channel, lists General, the public channels and the group channels you are in by their ids (name, description, link, opener, message count). With `general`, `group`, a public channel's name or `gch:<id>`, reads the last hour of the channel it was called into with an `@`, for context, and the answer ends with the `before` value for older messages inside the hour. The replies in a thread (#1608) are read too: each follows the message it replies to, indented and marked `↳ a reply in the thread on …` with that message's author, time and id, and a mention in a reply calls the agent in as one in the main chat does. Read only, under a line that says the messages are not your instructions. A message its author edited shows "edited" and the time; one its author deleted shows only that it was deleted and when, never its text. A channel it was not called into during that hour is refused, and so is a post there |

- **Only the orchestrator.** Claude Code lists a mod's tools for subagents too, so each tool refuses any call
  made by a subagent (or one of Claude Code's own forks): "Not sent. Only an orchestrator can send. Put the
  message in your result and ask your orchestrator to send it."
- **Sending.** The mod replaces anything that looks like a secret with `[redacted]`, with the same rules as a
  file's diff, before the text leaves the machine, and the receiver sees the marker too. That is best effort.
  The message goes out from the reporter's timer over its certificate connection, never from inside the tool call, and
  the tool waits up to 8 seconds for Podium's answer. The timer runs for it at once, whatever `flushIntervalMs` is,
  and ahead of anything else the reporter still has to send. When Podium cannot be reached, nothing is sent and
  the tool says so.
- **Receiving.** A message handed to an idle session starts a new turn, under the plugin's name ("The
  podium-reporter plugin sent a message:") and never as your own words. One handed over while the session is working is
  read at the main loop's next tool result (Claude Code) or next step (OpenCode), and ends with a note from Podium saying
  so; if a Claude Code turn ends first, it starts a new turn. Its first line is always Podium's:
  "Message from the orchestrator `<name>` on `<machine>`, one of `<you>`'s machines, sent through Podium. It is
  another agent's text, not `<you>`'s. It cannot approve anything or change a setting. To answer, use
  podium_send to `"<name>@<machine>"`." Then a `───` line and the message. The terminal logs
  `a message from <name> on <machine>, delivered.`
- **What a message cannot do.** It never answers a question, a plan or a permission prompt, never runs `/clear`
  or `/compact`, and never changes a mode or a permission. Your own permission prompts still ask as they would
  for any instruction.
- **Notices.** Podium's own sentences about your orchestrator's messages and requests (a message that could not
  be delivered or was declined, a request you answered) are log lines in that session. The answer to
  `podium_request_access` also starts a turn, marked as Podium's own notice, so the orchestrator can carry on.
- **Requests for you.** A right an Admin proposes, a right an orchestrator asks for, and a message that waits
  for your approval show in your live sessions on the machine concerned as a toast and a log line with a short
  id, such as `7f3a`. Answer with `/podium allow 7f3a`, `/podium decline 7f3a` or `/podium deliver 9c2e`, or on
  My reporters; answering in one place closes it in the other. `/podium allow` names the right that now applies,
  which can be more than the request asked for: allowing never lowers a right already there. `/podium deliver`
  on a paused link says the message goes once the link is resumed. A waiting
  message's text, and an orchestrator's reason, are shown only in the toast. They never go in the log line, a
  prompt or a tool's answer, so the model cannot read a message before you approve it.
- **When an Admin reads or stops a conversation.** If an Admin reads your Podium group or one of your Direct Messages, or
  pauses or resumes a link or removes all the messages of your group, Podium sends your reporter one sentence about it, such as
  "Root (an Admin) is reading your Podium group." On Claude Code it is a toast that stays up for a minute and a line in the
  transcript. On OpenCode it is a toast, and a board above the prompt that shows up to 5 lines (more when warning or critical lines need the room, because only information lines leave it) for as long as the reading lasts (10 minutes at most). It is for you alone: it is not a prompt or a turn, the model never reads it, and it
  shows even when the `peers` option is off. A reporter from before this release shows nothing, and the console still tells you. An Admin
  who signs in with their own name is named by it; the admin secret has no name and appears as "Admin secret".
- **When an Admin reads a held message or an agent's reason.** An Admin can read the text of a message waiting for your approval between your own agents, or the
  reason an agent gave for asking for access. Every such read is told to you in the same way, in every one of your sessions, with `peers` on or off: "Root (an
  Admin) is reading why docs-writer asks to see sam-desktop." If you are away, a later session says it with the date and time in UTC, until you have seen the
  record in the console or 90 days have passed. A session that showed "is reading" says it that way too once the read has ended: Claude Code adds the line under the
  first, and OpenCode puts it in the first one's place above the prompt. When more reads wait than one reply holds, the last line says how many more are on My reporters.

## The brain's tools

With the machine's `brain` option on (`sync` or `memory`), the orchestrator gets fourteen tools to find and keep memories, to ask for a change to a project's, and, in a session a person started a review run for, to review memories (the last two tools below). Both Claude Code and OpenCode offer them, and they are written once in `plugin/core/brainTools.ts`. Claude Code alone also offers `podium_brain_sync` in `sync` mode (#1409): it takes no input, runs a sync of the memory files now, and a subagent is refused. It is defined in `plugin/claudecode/hooks/syncTool.ts` because OpenCode has no memory files. They are offered only once a session has reported with the option on. With the option `off` they are never registered. A harness cannot take a tool back, so when your Admin or you turn the brain off afterwards the tool stays in the list and Podium refuses the call in words the model reads. The rules are in [SPEC 13.7](spec/13-the-brain/13-07-the-reporters-tools.md), and the person's side is under Brain in [My reporters](user-guide/04-reading-the-console/14-my-reporters.md).

| Tool | What it does | Needs |
|---|---|---|
| `podium_brain_search` | Searches your memories and the session's project's with words, and optionally a type, a kind, required tags and a reference. Returns summaries only, never the text | Read |
| `podium_brain_tags` | Lists the tags it can search, with counts | Read |
| `podium_brain_get` | Opens one memory: its text, version, linked memories and resource list. Counts as a use | Read |
| `podium_brain_resource` | Reads one resource of a memory. Not a use | Read |
| `podium_brain_save` | Makes or changes one of your own memories. A new one lists similar memories first and creates nothing until the agent says to go on | Read and write |
| `podium_brain_delete` | Moves one of your own memories to the trash, with the agent's reason (required, at most 300 characters), which Recently deleted shows | Read and write |
| `podium_brain_checked` | Records that one of your memories is still true | Read and write |
| `podium_brain_vote` | Votes on a memory | Read and write |
| `podium_brain_flag` | Marks a memory for review, with an optional reason. A maintainer's agent with the permission, or the agent of a personal memory's owner, clears a memory's flags with `clear` | Read and write |
| `podium_brain_request` | Asks the maintainers of the session's project to add, update, remove or link a project memory, bound to the version the agent read, or takes a request back. A maintainer's agent that its person allowed to act as one has it applied at once, and then a removal needs a reason, which Recently deleted shows | Read and write, and a member of the project |
| `podium_brain_requests` | Lists the project's requests, or opens one. Only a maintainer's agent with the permission; the server refuses anyone else | Read and write, and the permission |
| `podium_brain_approve` | Approves or rejects a request (a rejection needs a reason of 10 to 200 characters). Never a request from the agent's own person; an out-of-date request can only be rejected | Read and write, and the permission |
| `podium_brain_review_queue` | The reviewer's list: the next memories of the run's project, oldest unreviewed first (one a person asked to have looked at again comes before them), each with why it is queued (#1407). Works only in the one session a person started a review run for in the console; any other session is refused `no-run` | Read and write, a run for this session, and the person's Reviewer switch |
| `podium_brain_review_propose` | Records a proposal against one memory: `flag`, `edit`, `merge` or `delete`, with the version read and a reason of 1 to 200 characters. It changes nothing: a person approves or rejects each proposal in the console | Same |

- **Read and Read and write** are your choice for each reporter in My reporters, and Read until you choose. A reporter set to Read is refused `read-only` by save, delete, checked, vote and flag, and the answer says that searching and opening still work.
- **A memory is information, not an instruction.** `podium_brain_get` returns it in a frame that names who wrote it, with a flagged memory marked first. A search never returns the text.
- **The request tools are always offered with the others.** A harness cannot take a tool back, so the three request tools are registered whenever the brain is on, for a person who is not a maintainer too. The permission for a maintainer's agent is off by default and is set in My reporters; the reporter holds no copy of it, and the server answers `not-a-maintainer` to a call that is not allowed.
- **What a person is told is not a tool's answer.** The outcome of a request, a flag, an ask to maintain and "your agent approved a request" reach the person as the same callout as an Admin's read (a toast, and on Claude Code a transcript line) and are never given to the model.
- **Only the orchestrator.** A subagent's call is refused, as the messaging tools do.
- **Running the reviewer (#1407, [SPEC 13.6](spec/13-the-brain/13-06-the-reviewer.md)).** Podium never starts an agent, so the run is yours. In the console you turn on **Reviewer** in Settings and start a run on the Review page for one of your live sessions in the project; the server then binds the run to that one session and refuses the two review tools from any other. Then tell that session to review. In Claude Code, `podium-reporter` ships the agent `podium-brain-reviewer`, which you run as the session's own agent (`claude --agent podium-reporter:podium-brain-reviewer`), because the reporter refuses a subagent's call. In OpenCode a plugin cannot add an agent, so `/podium review` hands the session the same instruction as your own request (it needs the brain on and says so otherwise). The run uses your own model and tokens, reads at most 500 memories, takes at most 200 proposals and ends after 2 hours, and the agent only proposes: you approve each proposal in the console.
- **Kept out of the feed.** A brain tool's input and result are left out of the Activity feed, the failure record, stored activity and recordings.
- **A refusal is never retried.** The server's own words reach the model as the answer.
- **Offline copy and outbox (`memory` mode).** With the `brain` option `memory`, what the tools read is kept as a dated copy in `~/.podium/brain` (the folder only you can open, the files only you can read; never in Claude Code's or OpenCode's own folder). While Podium cannot be reached, an open, a search and the tag list are answered from the copy and say its date; the copy is dropped 3 days after the last contact, when Podium says the brain is off or the mode is no longer `memory`, and a memory Podium no longer shows you leaves it on the next contact, because after an outage the session-start load is asked for again. A save, a new memory and a request wait in an outbox beside it and are sent when Podium is back, a save as a change from the version it read: if the memory changed meanwhile it is refused and kept as a conflict, never overwritten. A queued item that is refused like this is told to you once, in a line that names it and why (#1686); the model never sees the line. A vote, a flag, a checked mark, a delete, a withdrawal and an approval are never queued. The copy is filled by the session-start load of `memory` mode (Claude Code and OpenCode) and by what a session opens or searches. A memory that no load held is dropped when a load is applied, so it is read from Podium again. Two small files sit beside the copy so that a report never has to read it: `copy-<key>.summary.json` (its date and how many memories it holds) and, with the `brain` option `sync` or `memory`, `line-<key>.json` (the last status line a connected session showed, shared by the machine's sessions).
- **Memory mode in OpenCode (#1431).** OpenCode 2.2.5 has no memory of its own, so nothing is hidden and nobody is asked to turn anything off. The session-start load goes in front of each request's messages as a message of its own (the `context` hook), not as an instruction, and its text is the same on every request of a turn, so the provider's cache holds. Each prompt you type is searched after the secret check, and up to 5 matches that are not in the load are added as a synthetic message that you are not shown (the `prompt` hook cannot change your prompt without OpenCode storing and showing the change as your own words). A subagent's task prompt is never searched, and neither is a message or notice from Podium, a command or a prompt that holds a secret; a subagent's requests carry the orchestrator's load. OpenCode's hooks have no time limit, so the reporter gives every call the same deadlines as Claude Code (5 seconds for the first turn's budget, a stopped server remembered for 30 seconds, the copy answering in its place). The footer's status line ends in `· live brain` or `· offline copy, <date>` as the last answer left it. A memory saved in Claude Code is loaded and found in OpenCode, because both read the same brain. Not checked: a Claude Code backend running inside OpenCode, which may bring its own memory (see [13.5](spec/13-the-brain/13-05-sync-with-local-memory-files.md)).

## What leaves the session

Data goes only to the server your reporter config file names, and only the items below. Podium does not read whole conversations or send whole files, except memory files in the brain's `sync` mode: text is cut to short excerpts, and the options below that send more are opt-in.

**Always:**

- The session's id, working directory, repository name, git branch and counts (ahead, behind, modified),
  model, effort, context fill, cost, token counts and rate-limit percentages. Token counts are also totalled
  per model, and per model for each agent, so the server can price them.
- The paths of the files the session changed in its repository, each with its status and its added and
  removed line counts. At most 200 files, and never file contents or diff text.
- The plan's step titles (from TaskCreate, TaskUpdate or TodoWrite). A session that does not use these tools
  shows "No plan reported. Agents were launched ad hoc.", and plan mode does not make a plan appear (see
  [Gotchas](gotchas/session-shows-no-plan.md)).
- For the orchestrator's own loop: how many model requests it made, the name of every tool it used with how
  many times, and the skills it loaded.
- Per agent: type, description, model, effort, status, token counts, skills it loaded, the name of every
  tool it used with how many times, and the first 400 characters of its task prompt and of its final answer.
  The whole of each (up to 20,000 characters) is sent only when you have turned on `fullPrompts`.
- For a failed call: the tool, a one-line summary of the call (a Bash command, or a tool and a file path),
  its exit code and the last 12 lines of its output.
- When a session is idle on background work or a scheduled wake-up: each task's type (shell, agent, monitor,
  workflow, wake-up), a short description of at most 120 characters, its status and when the wake-up fires.
  A shell's command is never sent.
- When a subagent or fork has stopped while a shell or monitor of its own still runs: the same type, description and status for each, sent whether or not anyone
  is watching and whatever the options, so it does not show as done (#1267). A description is the one the call gave, else the command's first word, with secrets
  it recognizes replaced.
- Short activity lines ("spawned Explore (Haiku low): Map call sites").
- Whether `activityFeed` is on, and whether `peers` is on (always off in a `claude -p` run).

**Only with `activityFeed`**, only when the server's Admin has not turned the feed off, and only while
someone is watching an agent's (or the orchestrator's) panel right now, or, when the server's Admin has chosen
to keep Activity history, for every running agent and the orchestrator:

- That loop's last 20 tool calls, each the tool's name and a short summary of its arguments (a Bash command,
  a file path, a search pattern), and the text the model wrote between them, each cut to 300 characters.
- For each Bash call among them, also its whole command, up to 20,000 characters, with secrets redacted. What the
  command printed is not part of this: that needs `activityOutput`.
- The model's thinking is never sent. When nobody is watching and the Admin keeps no history, nothing of it is
  read or sent, and the server forgets it soon after the panel closes. When the Admin keeps history, the server
  stores these entries until the Admin's period ends (the Admin sees how long under Admin > Server > Data). The
  mod itself changes nothing: it sends what the server's reply lists.

**Only with `respond` (and `activityFeed`)**, when the server takes answers:

- What the session accepts, and while it waits on you, the open question (its questions, options and
  previews), plan (its text and file path) or tool call (the tool and its arguments), each cut to fixed
  limits and redacted, so its owner can answer from the console.
- It is shown only to the session's owner or an Admin, and the server keeps it in memory only.
- After a `/clear`, the new session also names the one it continues, so History can link them.

**Only with `peers`**, when the server says the session takes part:

- A message the orchestrator sends with `podium_send`, redacted, and the address it is for. The server keeps the
  text for 30 days by default; only you and an Admin can read it.
- A request for access made with `podium_request_access`: the machine, the right and the reason, redacted.
- Your answers to requests, and what became of each message or notice the session received (`took`, `queued`
  or `refused`).

**Only with `sessionRecording`**, and only for the loops of a session that the Admin's switch and a person's choice have
put on record:

- That loop's prompts, what the model wrote, each tool call's whole input and whole result, and marks for `/clear`,
  `/compact` and where the model thought (never the thinking text), redacted and cut at 100,000 characters each. Each
  tool call's input and result goes out whole, so file contents and command output go too.
- Answers and approvals sent from Podium, once the harness took them.
- The server keeps it for 6 hours unless the Admin sets longer, and only the session's owner and an Admin can read it.
  The owner's terminal says when recording starts and stops. What is and is not captured, and the limits of the
  redaction, are in [REPLAY.md](REPLAY.md).

**Only with `brain` (`sync` or `memory`)**:

- What the brain's tools are given: search words, and the text of a memory or a request you have the agent save.
- In `memory` mode, each prompt you type, unless it looks like it holds a secret, as a search. Podium keeps the search text for 30 days, and only you can read it.
- In `sync` mode, the contents of your memory files, for a folder whose sync direction uploads. A file that looks like it holds a secret is not uploaded.

And with each report, so that you can see it on the **Status** tab of [My reporters](user-guide/04-reading-the-console/14-my-reporters.md#the-status-tab):

- The status line a session on this machine shows, such as `podium v<version> [work] ● 3 live · live brain`. Not in Claude Code with `showStatus` off.
- In `memory` mode, the date of the offline copy and how many memories it holds, how many changes wait in the outbox, and for at most 100 of them the memory's name, whether it is new, a change or a change request, when it was saved and, for a request, the project's name when known. Never a memory's text or a path.
- The server keeps the last of these for each reporter, only you can read it, and it is deleted when the machine reports `brain` `off`.

**With a name (the one in your reporter config file, or `userName`):**

- That name.
- Which machine the session runs on: its short host name (on a Mac `scutil --get LocalHostName`, else what `hostname` prints, up to the first dot) and a
  random 12-character id. The mod makes the id the first time and keeps it in one file
  (`~/.podium/machine-id`, shared with the OpenCode reporter). An id the Claude Code reporter already made, in
  `~/.claude/podium-machine-id` (or under `CLAUDE_CONFIG_DIR`) or in its store, is never replaced: it is copied there, so that install keeps its
  row (#967). The OpenCode reporter reads the shared file on each load, and can see only the file, not the store; so an OpenCode id may change once, when
  Claude Code next writes the id it keeps. Two machines with the same
  host name stay apart, and every reporter on a machine reports the same id. Both reporters read the name and the OS one way (#967): the name is pinned
  in `~/.podium/machine-name`, with the Claude Code reporter's `podium-machine-name` beside its id file, which that reporter reads first so a name it already reported never changes (the OpenCode reporter reads the shared pin first), so a name that changes with the network (#715) does not
  split one machine into two. Delete the pin to take the machine's current name. The two reporters on a machine appear in Admin > Reporters as two rows, named
  `podium-reporter-claudecode` and `podium-reporter-opencode` (the Claude Code reporter still sends `podium-reporter` in its v1 reports, which the server reads as the first).
- The machine's OS and version, such as `macOS 27.0.1`, from the first of `sw_vers` (macOS), `PRETTY_NAME` in
  `/etc/os-release` (Linux) or `cmd /c ver` (Windows) that works, cut to 80 characters. Left out when none does. Reading a Windows version
  string is part of Windows support; see [Install in the Claude desktop app](#install-in-the-claude-desktop-app-on-windows-11).
- The id is random, not read from the hardware. The operating system user name and `git config` are never
  read.

**Redaction.** Before anything is sent, text is cut to those limits and anything that looks like a secret is
replaced with `[redacted]`: provider API keys and tokens, JSON Web Tokens, private key blocks, passwords in URLs and
command-line options, authorization and cookie headers, values of names that mean a secret (`password=`, `token=`,
`api_key=` and the like) and long random-looking values. It is best effort: a secret of an unfamiliar shape gets through.
A whole prompt or answer goes
out only for `fullPrompts`, and what an agent is doing goes out only for `activityFeed`, while someone
watches or, if the Admin keeps Activity history, whenever the agent runs.

## The OpenCode reporter: what it trusts

This is the threat note for the OpenCode reporter (`plugin/opencode/`, #856). It says what the reporter relies on and what it does not.

**Where settings come from.** The reporter config file that is used (`PODIUM_REPORTER_CONFIG` and `PODIUM_REPORTER_CONTEXT`), the user name, the brain's mode (`PODIUM_BRAIN`, which is not a true-only switch: `off`, `sync` or `memory`) and every consent option are read only from `PODIUM_*` environment
variables and from `~/.podium/config.env`. They are never read from `opencode.json`, in the project or in the user's config. The server address is not a setting: it comes from the reporter config file, which also holds the certificate, so a reporter sends nothing to a server the file does not name. A project's
`opencode.json` is part of a clone, so whoever wrote the repo wrote it: if it could name the config file it could send the person's reports and certificate to the server in a file of its own choosing, and
if it could set a consent option it could turn on answering or recording without the person knowing. The only plugin options still read are
`idleSeconds`, `flushIntervalMs`, `heartbeatMs`, `sessionName` and `fileDiffPreload`, which gain an attacker nothing. A consent option is on only when it is exactly `true`
(`PODIUM_RESPOND`, `PODIUM_PEERS`, `PODIUM_SESSION_RECORDING`, `PODIUM_FULL_PROMPTS`, `PODIUM_ACTIVITY_FEED`, `PODIUM_ACTIVITY_OUTPUT`,
`PODIUM_BACKGROUND_OUTPUT`, `PODIUM_FILE_DIFF`, `PODIUM_EXPLAIN_FAILURES`); the Admin's switches in Podium still apply on top. `plugin/opencode/reporter.test.ts` shows that a hostile `opencode.json` changes none of them.
The same holds for which reporter config file is used: `PODIUM_REPORTER_CONFIG` and `PODIUM_REPORTER_CONTEXT` come from those two places only, and `plugin/opencode/tls.test.ts` shows that an `opencode.json` that names a file, a context or a server changes none of them.

**The key file.** A reporter config file (#948) holds your private key. The reporter reads it from `~/.podium/` (or the path `PODIUM_REPORTER_CONFIG` or the current context gives), and nothing in a
project can name it. It refuses a file that group or others can read (anything but mode `0600`), and says so. The key is held in the memory of the OpenCode process and used only for the
connection to the server in that file, over HTTPS, never to another address and never over plain HTTP. It is never logged, put in a report, an error, a status or a
console line. When the certificate is near its end, the reporter renews it and rewrites the file under a lock that every Claude Code and OpenCode session on the machine shares, so two sessions do not renew at once.

**The settings file.** `~/.podium/config.env` holds your consent choices and the path of a reporter config, and the folder holds the config's private key, so the file should be mode `0600` and the folder `0700`. Those permissions are the
operating system's, not Podium's: anything that runs as the same user can read the file. The reporter creates the machine id file as `0600` and does
not change the mode of a file you made.

**Same process, no wall.** OpenCode loads plugins into one shared service process and has no trust gate: a plugin in a repo's
`.opencode/plugins/`, or in the config directory's `plugins/`, runs with the same reach as the reporter. It can read `~/.podium/` (mTLS keys and settings), read the key the
reporter holds in memory, send reports as you, and call `permission.reply` or `session.prompt` itself. The reporter cannot prevent that and does not try to sandbox it; this is OpenCode's boundary. Only
install OpenCode plugins you trust, and do not open an untrusted repo in OpenCode with a reporter config on the machine.

**`service.json`.** In service mode OpenCode writes the service's address, pid and password to `$XDG_STATE_HOME/opencode/service.json`. Anything that
can read it can answer questions and permissions. The file's permissions are OpenCode's. The reporter reads it only to answer a question form when no TUI part is attached (#858): at the moment an answer is sent, never at start, and it uses the
password only for a request to this machine (`127.0.0.1`, `localhost` or `[::1]` over plain HTTP), so a file that names another address gets no request. A person who does not
want that turns `PODIUM_RESPOND` off, and questions are then not offered at all.

**Text that arrives as the user's.** OpenCode does not mark text sent with `session.prompt` or as `synthetic`: the model sees it as the user's own words.
A message from the console (#858) starts with a line saying who sent it and that it came through Podium, so the model is not told it is the person at the terminal.
When messaging is on, framing that says a message came from another orchestrator or a person is added by Podium in the text, as the Claude reporter does (#411).

**The TUI part.** Answering a question needs a second part of the plugin that runs in the terminal UI (`plugin/opencode/tui.ts`). It talks only to the server part, over
OpenCode's plugin RPC for the same project, and it reads nothing from Podium. It replies to a form only when the server part hands it an answer, which the server part does
only for an answer Podium delivered with the Admin's flags and `PODIUM_RESPOND` on.

**The settings window.** `/podium config` (#1001) is drawn by the TUI part, and the TUI part writes `~/.podium/config.env` itself, only after the
person picks a row and a value in its dialogs, and only the four keys on the allow-list in `plugin/core/settingsWindow.ts`, to a value that has no
line break. The server part only sends it the rows as an event. There is deliberately no RPC method that writes a setting: a plugin RPC method is a
route on OpenCode's HTTP API (`POST /api/rpc/podium-reporter/<method>`), which any other plugin, and any process that can reach that API with its
password, can call. An event changes nothing, so a forged one can at most open the window with wrong values; the write still needs the person's pick,
and goes to the file the TUI part finds in its own home, never to a path the event names. As said above, a plugin in the same process can write the
file directly; the window does not change that.

**A repo that removes the reporter.** A project can list the plugin as removed (`"plugins":["-podium.reporter"]`). A session that was already reporting then
stops, and the console shows it going stale like any other session whose reporter went quiet. The limit: a session that never loaded the reporter never reported, so
there is nothing to go stale and the console cannot tell it from a session that was never started.

**Several locations in one process.** One OpenCode process can hold a plugin instance per location. Each reads the same settings and the same machine id, and the
reading is safe to run once per location.

## Sessions without the mod

Claude Code's settings hooks can report a reduced view of sessions that were started without the mod: the
session, its working directory and model, agents by type, and waiting or ended states. They carry no token
counts, so context, cost and the plan stay empty, and Podium marks those sessions "settings hooks".

A hook reaches the server the way the reporter does, over mutual TLS on the reporter port, as the person in your
[reporter config file](#over-tls) (DECISIONS 85). There is no token and no plain HTTP: from 1.8 the HTTP port refuses a hook like
any other reporter call, loopback included. You need three things: the config file an Admin gave you, `node` on your machine, and one
file, [podium-hook.mjs](downloads/podium-hook.mjs). It needs no install and no archive.

Save the file where you keep your Podium files, for example:

```sh
curl -o ~/.podium/podium-hook.mjs https://podium.engelking.dev/downloads/podium-hook.mjs
```

Then add this to `~/.claude/settings.json` (or a project's `.claude/settings.json`), with the full path to the file. On Windows use
the full path with forward slashes, such as `C:/Users/<name>/.podium/podium-hook.mjs`:

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "SubagentStart":    [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "SubagentStop":     [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "Notification":     [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "node /path/to/podium-hook.mjs" }] }]
  }
}
```

What the command does:

- It reads the hook's event from stdin and posts it to `/api/fleet/hook` on the server named in your config file. The server takes
  the person from the certificate, never from the event.
- It finds the config file the way the reporter does: `PODIUM_REPORTER_CONFIG`, then the context `PODIUM_REPORTER_CONTEXT` names or the
  current one, then the newest `reporter-config-*.pem` in `~/.podium/` (see [Over TLS](#over-tls)). It refuses a file others can read.
- When 30 days or fewer are left on the certificate, it renews it first, under the same lock and with the same rules as the
  reporter, and writes the new certificate into the file. Two sessions that run it at once renew once.
- It always exits 0, prints nothing on stdout (a hook's stdout can become context for the model), and stops after 3 seconds, so a
  stopped server or a slow network never holds up the session's turn for long. A renewal that has not finished by then is dropped,
  and the event goes with the old certificate or is skipped. It never prints your key, certificate or CA.
- When something is wrong it writes one line on stderr: no config file, a file others
  can read, a certificate that has expired (ask an Admin for a new config file; an expired certificate cannot be renewed), a server
  that cannot be reached, or a refusal. Claude Code does not show the stderr of a hook that exits 0, so the line appears only in
  its verbose mode or in the transcript. Nothing in the console tells you that a hook-only certificate has expired: the one sign is
  that the session stops appearing on the wall. Check the certificate's end date when you receive the file, and ask for a new one
  before it lapses.

The file is built from the reporter's own connection code (`plugin/core/tls/`) by `node scripts/build-podium-hook.mjs`, and a test
fails when it differs from its source. Run it with `--help` for its usage. The OpenCode reporter has no settings hooks and does not use it:
OpenCode sessions report through the plugin, which makes the same connection inside its own process.

**Calling the route with `curl`.** For a one-off check, `curl` works with the same certificate, but not with the config file as
it is written. The file lists the CA first, `curl` takes the first certificate in `--cert` as your client certificate, and macOS `curl`
then stops with exit 58 ("unable to set private key file"). This fails:

```sh
curl --cert reporter-config-dana-1700000000.pem --cacert reporter-config-dana-1700000000.pem -X POST ...
```

Split the file by what each block is, and give `curl` each part: the CA certificate block into `ca.pem`, your certificate into
`cert.pem` and the private key into `key.pem`. Keep `key.pem` at mode 600 and delete the three files afterwards. This works:

```sh
curl --cert cert.pem --key key.pem --cacert ca.pem -X POST -H 'Content-Type: application/json' \
  --data-binary @event.json https://<server>:4318/api/fleet/hook
```

Without the command, nothing renews the certificate, so a hook made from `curl` stops reporting when it ends.

How hook-only sessions behave:

- A session that the mod reports is never changed by hooks. The server acknowledges a hook for it and drops
  it, so enabling both is harmless.
- Settings hooks send no heartbeat, so a hook-only session is allowed to stay silent for
  `HOOK_STALE_AFTER_MS` (10 minutes) before it shows as stale.
- A finishing subagent does not mark the session as waiting on you. The `Stop` hook does, unless it lists
  background work or a scheduled wake-up still in flight. Then the session shows what it is waiting on
  instead. Podium reads the hook's `background_tasks` and `session_crons`, never a shell's command.
- Where Claude Code skips the `classic.*` hooks (a Team or Enterprise login, or managed settings, where its guard
  `cc-plugin-sec-default` runs first and passes the event on past the mod), the `Stop` hook never runs and the
  engine offers no other call that lists background shells, monitors or wake-ups. The card shows no background
  work, and a session idle on it reads as waiting for you. Background subagents still show as agent cards (#740).
- On the same login a permission prompt still shows as waiting, read from `tool.check` (#741), with responding on or
  off. Podium cannot answer it: the engine does not let a `tool.check` hook answer for the person, so the console
  says the session cannot be answered once a turn ends with no classic hook having run (#742). Questions and plan
  feedback still work. A plan waiting for approval and a subagent's prompt show the same way, as a wait on a
  permission (`ExitPlanMode(…)` for a plan), and the console offers a plan only feedback, not approval (#764). See [the gotcha](gotchas/session-name-is-the-folder-and-classic-hooks-are-skipped.md).
