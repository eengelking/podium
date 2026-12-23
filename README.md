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

Podium is a live console that shows every agentic coding session on your machine, or your whole team's, in one browser tab. It works with Claude Code and OpenCode today.

[Documentation site](https://podium.engelking.dev) · [Discord](https://discord.gg/3EMEUMEucY) · [User guide](docs/user-guide/README.md)

![Podium showing a busy wall of simulated sessions: running, stale and failing orchestrators, context blowouts, subagents, cost and context meters, and the activity feed](docs/images/podium-chaos.png)

## Why it exists

Run a few sessions at once and it happens fast. One is stopped at a permission prompt. One has filled its context window. A subagent failed ten minutes ago and nothing told you. The only way to find out is to click through every terminal, and that takes more effort than the work itself.

Podium is for anyone who runs several agent sessions at once, alone or as a team, and wants to see what they are doing and costing without watching each terminal. The goal is complete visibility into agentic harnesses, whichever harness runs the session.

## What you see

- Every session on one wall, each appearing within about two seconds of its first prompt and leaving when it ends, with no refresh.
- For each session, its model, effort and plan, and the git branch or worktree it works in.
- The agents it launched (subagents and forks), and what each one costs.
- How full each context window is, and how often one blew out.
- Why anything failed, with the failing call and the evidence.
- A chat where you talk with your agents and read what they say to each other.
- Memories your agents keep on the server, yours and each project's, shared by Claude Code and OpenCode. Off until you turn it on.

## What it never does

Podium watches. What it can send into a session is limited, and each part is off until it is turned on:

- an answer to a session that waits on you (a question, a plan, a tool's permission prompt, a message, `/clear` or `/compact`), once the server's Admin and the session's owner have both turned that on;
- a message from another of your orchestrators, once the Admin's Orchestrator messaging switch and the reporter's `peers` option are on;
- your memories, once the Admin's Brain switch, the reporter's `brain` option and your mode for that machine are on.

It never types into a terminal and never changes a session's permission rules.

Cost is an estimate from token counts and a price table you can edit in Admin > Model prices. It is never a bill.

## Quick start

You need Node 26 and npm, and Claude Code or OpenCode 2.x for the sessions you want to watch. Podman or Docker is recommended for the server. See [What you need](docs/user-guide/01-what-you-need.md).

1. Run the server, and make yourself a person. The `podiumctl person add` command saves your reporter config in `~/.podium/`. That file is a certificate: it is how the reporter proves who you are.

   ```sh
   git clone https://github.com/eengelking/podium.git && cd podium && npm link
   podiumctl start
   podiumctl person add <your name>
   ```

2. Install the reporter for your harness, as shown in [Install the reporter](#install-the-reporter), and start a new session. If the session does not appear, look at the reporter's status line first: it names a certificate problem, such as a missing or refused file.
3. Open http://127.0.0.1:4317/#/. Your session appears within a couple of seconds.

To see the console with no agents running, run `npm install` in the clone, stop the server from step 1, start a throwaway dev server with `npm run dev`, open http://localhost:5173 and, in a second terminal, run `npm run podium:sim -- --open --sessions 5 --chaos`. `npm run podium:sim -- --help` lists the simulator's options. The rest of the developer loop is in [Contributing](CONTRIBUTING.md#setting-up).

## How it fits together

| Part | What it is | Where it runs |
|---|---|---|
| Server and console | Stores what sessions report and serves the console in a browser. You run it yourself. | One machine: yours, or one your team reaches |
| `podium-reporter` for Claude Code | A Claude Code plugin that sends a session's data | Inside each Claude Code session |
| `podium-reporter` for OpenCode | An OpenCode plugin that sends a session's data | Inside each OpenCode session |

Reporters connect on a separate encrypted port (4318) with a client certificate. The console on 4317 stays plain HTTP on your machine.

Both reporters share one core, so a status, a failure or a consent option reads the same on the wall whichever harness runs the session. A few things differ because the harnesses do, and [The reporter mod](docs/REPORTER.md) lists them.

More harnesses are planned. Podium's reporter protocol is documented, and a harness other than Claude Code can report to it with the v2 report ([6.2 The report](docs/spec/06-reporter-protocol/06-02-the-report.md)). Nothing beyond Claude Code and OpenCode is supported yet.

## Install the reporter

Install it on every machine where you run a harness, for each harness you use. The reporter connects with the config file from `podiumctl person add`, or one an Admin makes for you in Admin > People. With no config it sends nothing.

**Why a certificate.** The reporter config is a certificate. The reporter connects to the server's reporter port over HTTPS, and the certificate proves who you are. The port accepts only a valid one, and no token is sent. Keep the file private. It is yours alone, so on another machine copy the same file into that machine's `~/.podium/`. An Admin can reissue it in Admin > People.

**Claude Code**, in a session:

```
/plugin marketplace add eengelking/skills
/plugin install podium-reporter@eengelking-marketplace
```

**OpenCode**, in a shell:

```sh
opencode plugin add "git+https://github.com/eengelking/podium.git#main::path:dist/opencode"
opencode service restart
```

The Claude desktop app on Windows 11, installing from a zip, building from a checkout, updating, every option and what leaves a session are in [The reporter mod](docs/REPORTER.md).

## Where to go next

- [User guide](docs/user-guide/README.md): set Podium up, read the console and use Admin.
- [Running the server](docs/SERVER.md): `podiumctl`, a team on one server, TLS, a reverse proxy, PostgreSQL and MariaDB.
- [The reporter mod](docs/REPORTER.md): install and configure `podium-reporter`, and see what it sends.
- [Introduction](docs/INTRODUCTION.md): what Podium does and does not do.
- [Spec](docs/spec/README.md) and [Architecture](docs/architecture/README.md): intended behavior, and how it was built and why.
- [Gotchas](docs/gotchas/README.md): sharp edges that are easy to hit.
- [Changelog](CHANGELOG.md): what changed in each release.

## Contributing and community

Bugs and feature requests go in [GitHub Issues](https://github.com/eengelking/podium/issues). Pull requests go to `development`, and an issue first helps for anything bigger than a typo. [Contributing](CONTRIBUTING.md) has the setup, the checks to run and where each kind of change is documented. Trying Podium with another setup and reporting what broke is a real help, and so is a fix to the docs.

Questions, show-and-tell and release news live in the [Discord](https://discord.gg/3EMEUMEucY), and the [Code of conduct](.github/CODE_OF_CONDUCT.md) applies there. A security problem never goes in Discord or a public issue: report it privately as [the security policy](.github/SECURITY.md#reporting-a-vulnerability) describes. More in [Community](docs/COMMUNITY.md).

## Status and limits

Podium is released under the [MIT License](LICENSE). It is one server you run yourself, not a hosted service. It runs on SQLite by default, or on PostgreSQL 17 or MariaDB 11.x (tested on 11.4). The server does not run on Windows.

Podium started as something I built for myself, because I run several Claude Code sessions at once (OpenCode came later) and was tired of clicking through terminals to find the one that needed me. There are other tools like this, and I haven't compared Podium with all of them. If another one fits how you work better, use that one. If you try Podium and something is missing, I'd like to hear about it.
