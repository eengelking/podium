<p align="center">
  <img src="docs/images/podium-logo.png" alt="Podium" width="480">
</p>

<p align="center">
  <a href="https://sonarcloud.io/summary/overall?id=eengelking_podium"><img alt="Quality Gate" height="20" src="https://sonarcloud.io/api/project_badges/measure?project=eengelking_podium&amp;metric=alert_status"></a>
  <a href="https://sonarcloud.io/summary/overall?id=eengelking_podium"><img alt="Coverage" height="20" src="https://sonarcloud.io/api/project_badges/measure?project=eengelking_podium&amp;metric=coverage"></a>
  <a href="https://sonarcloud.io/summary/overall?id=eengelking_podium"><img alt="Reliability" height="20" src="https://sonarcloud.io/api/project_badges/measure?project=eengelking_podium&amp;metric=reliability_rating"></a>
  <a href="https://sonarcloud.io/summary/overall?id=eengelking_podium"><img alt="Security" height="20" src="https://sonarcloud.io/api/project_badges/measure?project=eengelking_podium&amp;metric=security_rating"></a>
  <a href="https://sonarcloud.io/summary/overall?id=eengelking_podium"><img alt="Maintainability" height="20" src="https://sonarcloud.io/api/project_badges/measure?project=eengelking_podium&amp;metric=sqale_rating"></a>
  <a href="https://github.com/eengelking/podium/actions/workflows/codeql.yml"><img alt="CodeQL" height="20" src="https://github.com/eengelking/podium/actions/workflows/codeql.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="https://discord.gg/3EMEUMEucY"><img alt="Join the Podium Discord" height="20" src="https://img.shields.io/badge/Discord-Join%20the%20community-5865F2?logo=discord&amp;logoColor=white"></a>
</p>

**A coding agent session is waiting on you...**

Official homepage and documentation: [podium.engelking.dev](https://podium.engelking.dev) · Questions and show-and-tell: [join the Discord](https://discord.gg/3EMEUMEucY)

Run a few sessions at once and it happens fast. One is stopped at a permission prompt. One has filled its
context window. A subagent failed ten minutes ago and nothing told you. The only way to find out is to
click through every terminal, and that takes more effort than the work itself.

Podium is a single pane of glass for your coding agents. It works with Claude Code and OpenCode, and
sessions from both show up side by side. Whether it's just you or your whole team, every session shows up in
one browser tab, so you can see what all of them are doing at a glance. Each session appears within about
two seconds of its first prompt and leaves when it ends, with no refresh.

| Harness | Reporter | Install |
|---|---|---|
| Claude Code | `podium-reporter`, a Claude Code plugin | [Claude Code](#claude-code) |
| OpenCode | `podium-reporter`, an OpenCode plugin | [OpenCode](#opencode) |

Both reporters share one core, so a status, a failure or a consent option reads the same on the wall whichever
harness runs the session. A few things differ because the harnesses do, and
[The reporter mod](docs/REPORTER.md) lists them.

**There are other tools like this.** Podium started as something I built for myself, because I run several
Claude Code sessions at once (OpenCode came later) and was tired of clicking through terminals to find the one that needed me. It
turned out to be useful enough to share. I haven't compared it with every similar tool, so if another one fits
how you work better, use that one. If you try Podium and something is missing, I'd like to hear about it.

![Podium showing a busy wall of simulated sessions: running, stale and failing orchestrators, context blowouts, subagents, cost and context meters, and the activity feed](docs/images/podium-chaos.png)

For every session you see:

- its model, effort and plan, and the git branch or worktree it works in
- the agents it launched (subagents and forks), and what each one costs
- how full each context window is, and how often one blew out
- why anything failed

Podium watches. The one thing it can send is an answer to a session that waits on you (a question, a plan,
a tool's permission prompt, a message, `/clear` or `/compact`), and only once the server's Admin and the
session's owner have both turned that on. It never types into a terminal.

Run it for yourself on one machine, or point a whole team's sessions at one server and the console groups
the wall by person. The reporter, `podium-reporter`, sends the data, with one build for Claude Code and one for OpenCode.

New here? The [user guide](docs/user-guide/README.md) walks through setup and reading the console, and the
[documentation table](#documentation) below lists everything else.

Cost in Podium is an estimate from token counts and a price table. The table starts as Anthropic's list
prices and you can change any price in Admin > Model prices. It is never a bill.

## Quick start

Requires Node 26 and npm.

```sh
npm install
npm run dev          # server on http://127.0.0.1:4317, Vite UI on http://localhost:5173
```

Open http://localhost:5173/#/. With nothing reporting yet, the wall says how to start a session.

To see it with simulated sessions instead of real ones, in a second terminal:

```sh
npm run podium:sim -- --open --sessions 5 --chaos
```

`--open` reports over plain HTTP to a server with no sign-in, which is what `npm run dev` starts. A server with sign-in takes a report only from a client certificate, so
there the simulator needs `--config <reporter config file>` instead (a config issued by that server). `--chaos` adds sessions that go silent, more failures and more context blowouts. `--help` lists the
other options (`--url`, `--sessions`, `--speed`, `--seed`, `--duration`, `--chaos`, `--agents`, `--nested`, `--reporter-version`, `--config`, `--open`, `--person`, `--unnamed`, `--print`, `--ticks`). Stop it
with Ctrl-C; it ends every session it started, and they leave the console a few seconds later. If the
server has sign-in (`podiumctl start` sets it), see the `--config` note above.

To see the people view, give the simulator people with `--open` (a server with no sign-in):
`--open --person "Ed E." --person "Priya N." --unnamed`. Sessions go to the people in
turn, each on a laptop and every third one on a build box; `--unnamed` keeps a share of sessions with no name,
which show under Unassigned. A client certificate is one person, so `--person` cannot be combined with `--config`.

To serve the built UI and the API without a container, `npm run build` and then `npm run start -w server`
(http://127.0.0.1:4317). To run it as a managed service, see [Running the server](docs/SERVER.md).

## Install the reporter

The server shows sessions, and the reporter, `podium-reporter`, is what sends them. Install it on every machine where you run
Claude Code or OpenCode, for each harness you use. The standard way to connect is a **reporter config file**: Podium starts a
second, encrypted port for reporters by default, and the Admin makes each person a config (Admin > People, or `podiumctl person add <name>`)
that you save in `~/.podium/`. The config names the server and you, so there is nothing else to set. A token over plain HTTP
(`http://127.0.0.1:4317`, the console's port) is no longer accepted from a reporter (removed in 1.8); see [Deprecations](docs/DEPRECATIONS.md) and
[Moving from a token to a certificate](docs/SERVER.md#moving-from-a-token-to-a-certificate).

### Claude Code

In Claude Code:

```
/plugin marketplace add eengelking/skills
/plugin install podium-reporter@eengelking-marketplace
/plugin configure podium-reporter@eengelking-marketplace
```

Then run `/reload-plugins`, or start a new session. The status line under the prompt reads `podium v<version>` and shows how
many sessions are live, and the session appears in the console within a couple of seconds.

- **Claude desktop app on Windows 11:** it has no `/plugin marketplace`. Download `podium-reporter-<version>.zip` from the
  [releases page](https://github.com/eengelking/podium/releases) and upload it in Settings > Plugins. The steps, and the
  Node.js it needs, are in [Install in the Claude desktop app](docs/REPORTER.md#install-in-the-claude-desktop-app-on-windows-11).
- **From a checkout of this repository:** the reporter is built before Claude Code can load it. Run `npm run plugin:dev:claudecode`,
  which builds `dist-dev/claudecode` and starts `claude` with it loaded. Add `-- --watch` to rebuild when you change the source in
  `plugin/` (then run `/reload-plugins`), and run `npm run plugin:dev:cleanup` to delete the build folders afterwards.
- **Update or remove it:** see [Updating the mod](docs/user-guide/09-updating-the-mod.md) and
  [Remove it](docs/user-guide/11-remove-it.md).

### OpenCode

The OpenCode reporter watches OpenCode 2.x sessions. One line installs it from Git, and OpenCode can update it later:

```sh
opencode plugin add "git+https://github.com/eengelking/podium.git#main::path:dist/opencode"
opencode service restart
```

Or download `podium-opencode-<version>.zip` from the [releases page](https://github.com/eengelking/podium/releases) and unzip it
into `~/.config/opencode/plugins/podium`. With a reporter config in `~/.podium/` you set nothing else. Without one, the server address, token and name (the
deprecated token path) come from the environment and
`~/.podium/config.env` (the Claude Code reporter does not read that file), and not from `opencode.json`. From a checkout of this
repository, OpenCode has no dev runner yet (`npm run plugin:dev:opencode` exits with an error that says what to run). Build it with
`node scripts/plugin-build.mjs opencode --dev-stamp` and load `dist-dev/opencode` as described in [Contributing](CONTRIBUTING.md).

All the options for both harnesses, what leaves a session, and what each harness cannot do are in [The reporter mod](docs/REPORTER.md).

## Documentation

[podium.engelking.dev](https://podium.engelking.dev) is the official homepage and documentation site for Podium, with a menu, search and a version picker. The files below are the same ones, and they read fine on GitHub too.

| Read | To |
|---|---|
| [Introduction](docs/INTRODUCTION.md) | What Podium is, what it does and does not do, and where to read next |
| [User guide](docs/user-guide/README.md) | Set Podium up, read the console and use Admin |
| [Running the server](docs/SERVER.md) | Run it with `podiumctl`, let a team report to one server, put it [behind a reverse proxy](docs/SERVER.md#behind-a-reverse-proxy), use [built-in TLS](docs/SERVER.md#built-in-tls) (on by default) and [move reporters from a token to a certificate](docs/SERVER.md#moving-from-a-token-to-a-certificate), and change its settings |
| [The reporter mod](docs/REPORTER.md) | Install `podium-reporter` for [Claude Code](docs/REPORTER.md#install-the-mod) (in a terminal, or by uploading the archive in the Claude desktop app on Windows 11) or for [OpenCode](docs/REPORTER.md#install-the-opencode-reporter), set its options and see what leaves a session |
| [Orchestrator messaging](docs/MESSAGING.md) | Let your own orchestrators on different machines message each other through Podium: setup, rights, limits, Chat (which replaced Traffic), troubleshooting and an end-to-end test |
| [Session recording and replay](docs/REPLAY.md) | Record a session whole and play it back: the three yes answers, what is and is not captured, the notice, retention, limits and who can read it |
| [Gotchas](docs/gotchas/README.md) | Sharp edges that are easy to hit, including [why one machine shows several rows on the Reporters page](docs/gotchas/README.md#reporters-and-machines) |
| [UI standards](docs/standards/index.html) | How the UI looks and is built: tokens, themes, every component with its states, patterns, voice and accessibility. Open the page in a browser |
| [Atlas](docs/atlas/ATLAS.md) | A short table of every part of Podium and every reporter hook, and where each runs. Open [the interactive version](docs/atlas/podium-atlas.html) in a browser |
| [Demo](docs/DEMO.md) | A script and a paste-in prompt for showing Podium to other people |
| [Spec](docs/spec/README.md) | The build spec: intended behavior and requirements |
| [Architecture](docs/architecture/README.md) | How it was built, where it departs from the spec and why, what was verified, known issues |
| [Decisions](docs/decisions/README.md) | Why the significant choices were made |
| [Live testing](.claude/skills/podium-live-test/SKILL.md) | Check a change with real sessions of each harness (Claude Code, OpenCode) in tmux against a throwaway server: one core of scenarios, and per-harness exclusions |
| [Performance](docs/PERFORMANCE.md) | What Podium costs to run at four fleet sizes, how to measure it, and what the performance audit found |
| [Deprecations](docs/DEPRECATIONS.md) | Features marked for removal, the release that announced each, the release that removes it, and what to use instead |
| [Changelog](CHANGELOG.md) | What changed in each release |
| [Contributing](CONTRIBUTING.md) | How to propose and land a change, and the tests and checks to run (PRs go to `development`, not `main`) |
| [Security](.github/SECURITY.md) | How to report a vulnerability (privately) |
| [Code of conduct](.github/CODE_OF_CONDUCT.md) | Community expectations |
| [Community](docs/COMMUNITY.md) | Join the Discord, and how the server is set up and kept safe |
| [Third-party notices](docs/THIRD_PARTY_NOTICES.md) | Credits and licenses for the color theme palettes and the docs site's fonts |

## Community

Questions, show-and-tell and release news live in the [Podium Discord server](https://discord.gg/3EMEUMEucY). The
[Code of conduct](.github/CODE_OF_CONDUCT.md) applies there. Bugs and feature requests go in
[GitHub Issues](https://github.com/eengelking/podium/issues), and a security problem never goes in Discord: report it
privately as [described in the security policy](.github/SECURITY.md#reporting-a-vulnerability). How to join and
how the server is run is in [Community](docs/COMMUNITY.md).

Podium is released under the [MIT License](LICENSE).
