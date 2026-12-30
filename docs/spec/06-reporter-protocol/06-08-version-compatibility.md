---
title: "6.8 Version compatibility"
description: "How the mod and server versions may drift, the supported range, and how each side tells the person."
group: "Reference"
section: "6.8"
order: 8
---

# 6.8 Version compatibility

The mod and the server are installed and updated separately, so their versions can drift in either direction. The server
keeps one range for each reporter, by `reporter.name`, in `REPORTER_SUPPORT` in `server/src/fleet/compat.ts`: the
oldest and newest versions of that reporter it reads correctly. Podium has one product version, but a reporter
starts at its own first release, so a reporter is judged only against its own range and never against another
reporter's. A range changes when the report format or that reporter's behavior needs it, not on every release.
A reporter with no range on the server is `unknown` and gets no warning; a report that carries a reporter name the server does not know is refused (see Reporter names).

**Reporter names (#967).** `podium-reporter` is the product, the plugin and the MCP tools. A reporter's wire name,
`reporter.name`, says which harness it is: `podium-reporter-claudecode` for the Claude Code reporter and
`podium-reporter-opencode` for the OpenCode reporter. The Claude Code reporter keeps sending `podium-reporter` in its v1
reports, so one updated before its server is not refused; the server reads that and `podium-reporter-claudecode` as the
Claude Code reporter. They land on one row with one key, and its `reporterName` is `podium-reporter-claudecode`. A v2
report carries its harness's own name: `podium-reporter-opencode` for the `opencode` harness, and either Claude Code name for
`claude-code`. Any other name is a 400 on `$.reporter.name`, so is the OpenCode name in a v1 report, and so is the legacy name
from an OpenCode build, which would otherwise land on the Claude Code row. The OpenCode reporter
has a range of its own in `REPORTER_SUPPORT`, and `REPORTER_OF_HARNESS` points the `opencode` harness at it, so a session's
warning and the reporter's row agree. The warning names the reporter to update: the Claude Code reporter
(`claude plugin update podium-reporter@eengelking-marketplace`) or the OpenCode reporter (`opencode plugin update`, then
`opencode service restart`).

Only `major.minor` is compared, so a mod-only patch fix never warns. `checkReporter` returns:

| Result | Meaning | What to do |
|---|---|---|
| `ok` | Inside the range. | Nothing. |
| `outdated` | Below `min`. | Update the reporter. Claude Code: `claude plugin update podium-reporter@eengelking-marketplace`, then `/reload-plugins`. OpenCode: `opencode plugin update`, then `opencode service restart`. |
| `newer` | Above `max`. | Upgrade the server. |
| `unknown` | The version is not `X.Y.Z` (the simulator's `0.1.0-sim`, for one). | Nothing. No warning is shown. |

A mismatch is a warning, never an error. The server still accepts and shows every report it can read. (The one
exception is the brain's tools, sync and memory mode, which accept three minor releases and refuse the rest, [13.7](../13-the-brain/13-07-the-reporters-tools.md#137-versions).)

## What the mod and the dashboard show

- The reply to a report carries `serverVersion`, `reporterSupport` and `reporterCompat` for that report's
  version, against the range of the reporter that sent it (`reporterSupport` is `null` when the server has none for
  that name).
  - A mod that reads them shows `· update mod` or `· upgrade server` on its status line, a line in `/podium`,
    and a toast once.
  - A reporter inside the range but a major.minor below `reporterSupport.max` shows `· update available`
    instead (a patch difference is not flagged). This needs no new server field.
  - A mod that predates this ignores the fields. A mod talking to a server that predates this sees no
    `reporterCompat` and shows nothing.
- **Features that stopped (#724).** The top bar also counts the features a newer version of a harness stopped sending, as `N features stopped after a harness update`, a link to
  Admin > Reporting > Harness updates. Only an unlocked Admin sees it: the console asks `GET /api/admin/notice`, which answers `{ unlocked: false }` to anyone else and
  `{ unlocked: true, stopped }` to an Admin, and which never counts as Admin activity (it does not hold off the idle lock). The count is the page's own figure for the last 30 days
  and is kept five minutes. A feature is a hook, an event field or a tool name that at least 25% of the sessions on the previous version of the same harness sent and under a tenth of that
  share send now, with at least 20 sessions and 2 reporters on the new version. A field the harness fills only for some kinds of use is never listed, because its share follows what
  people did and not what the harness sends (#1554): for Claude Code, `agentId` on a turn or a tool call (`agent_id` on a permission request; a compaction's `agentId` is still listed), an agent launch's `name`, `isTeammate`, `parentAgentId`, `model` and `resume`,
  and a prompt's `command` and `isMeta`; for OpenCode, a new session's `agent` and `title`, a permission request's `source` and a failed compaction's `tokens`. The hooks that
  carry them, and every other field, are still listed.
- `SessionView` carries `reporterVersion` (null for a hooks-only session, which has no mod), `reporterName` (the
  reporter that serves the session's harness, which the warning names), `reporterBuild` and `reporterNightly` (see Builds below) and
  `compat` (always `unknown` for hooks). The reporter rows in Admin and My reporters carry `reporterName` too, and
  their `compat` is the reporter's own, and they carry `build` and `nightly` beside `version`, as the Admin's About list of reporters does. `StateBody.server` carries
  `{ version, build, nightly, reporterSupport }`, and the UI shows the server version, and its build for a dev build, in
  the left rail footer.
- **Builds (#400).** A release is a clean checkout of exactly a `vMAJOR.MINOR.PATCH` tag. Every other build is a
  dev build, whatever branch it came from, and is named by the 8-character commit hash, with `-dirty` after it
  when the tree had local edits. A release has no build: the field is `null` and only the version shows. The
  server's build comes from `server/build.json`. A standalone `podiumctl build` writes it. An image build cannot run
  git, so `podiumctl build` passes the commit as a build argument and the image writes the same file; the running container
  has no variable for it. With no commit (a release, or a build made without git) it is `null`. The mod finds its own when it runs from a checkout of this repository, or from a folder that carries the stamp of a
  stamped build (`npm run plugin:build`, and a nightly's reporter archives, [DECISIONS 84](../../decisions/84-a-version-is-set-when-its-release-cycle-starts.md)):
  any other installed copy is a release. It sends `reporter.build` only for
  a dev build; the server keeps only a value that is a commit hash and stores it on the session as
  `reporter_build`, and on the reporter's row (`reporters.reporter_build`, so Admin > Reporters and My reporters can label it). The server's reply to a report carries `serverBuild` (null for a release). An older mod sends
  no build and is a release, and an older server sends no `serverBuild`, so the mod shows the version alone.
- **Nightlies (#1394).** A nightly is a development build that also names the day it was made. The nightly workflow passes that day
  (`YYYYMMDD`, UTC) to `scripts/plugin-build.mjs --dev-stamp --nightly <day>`, which records it as `nightly` in the stamp
  `.claude-plugin/dev-build.json`; a mod that reads a stamp sends it as `reporter.nightly`, next to `reporter.build` and only with it. The server keeps
  it only when it is a real calendar day and the report also carries a build (anything else is dropped, never refused), and stores it as
  `reporter_nightly` on the session and on the reporter's row. A report that carries no build or day clears them on the reporter's row, so a reporter that
  moves to a release stops being labelled a nightly. An older server ignores the field, and an older mod sends none.
  The server learns it is a nightly the same way a mod does: the workflow puts `nightly.json` (`{ "commit", "date" }`) in the source tarball,
  which has no `.git`, and `podiumctl build` reads it when git says nothing and records the commit and the day in `server/build.json`
  (`{ "build": …, "nightly": … }`; the image build takes both as build arguments). The server reads `nightly` only beside a build. It exposes it as
  `nightly` next to `build` in `StateBody.server`, Admin > About and `GET /api/admin/session`, as `serverNightly` in `GET /api/fleet/health`
  and in the reply to a report, and in `server-version.json`. A server that predates it sends none.
- **The label (#1394).** The committed versions and the `version` field on the wire stay a plain `X.Y.Z`. What a person is shown is put together by
  one function, `versionLabel(version, build, nightly)` in `plugin/core/versionLabel.ts`, which the server, the reporters and the console share:
  a release is `1.8.0`; a development build is `1.8.0-dev+a1b2c3d4`, with `.dirty` after the commit for local edits (the build's `-dirty`);
  a nightly is `1.8.0-nightly.20261201+a1b2c3d4`. A version that is not `X.Y.Z` is returned as it came, a build that is not a commit hash is ignored,
  and a day that is not a real `YYYYMMDD` is ignored.
  Where it is shown: the mod's status line reads `podium v1.1.0-dev+a1b2c3d4 ● 2 live` in every connection state, and `/podium` (both harnesses, from one function, `versionsLine`)
  prints `Versions: reporter 1.1.0-dev+a1b2c3d4, server 1.1.0-nightly.20261201+9f8e7d6c`, the server part from the `serverBuild` and `serverNightly` of the reply. The console
  shows it in the rail and Admin footers (`Podium v` and the label, in one row, with no Dev row), in Admin > About (the Version row, which takes the place of the Build row, and the copied details), in the session page's Reporter cell and the notes that name a reporter,
  and in the lists of reporters (Admin > Reporters, My reporters, About > Reporters). The card's chip keeps the number alone, the compatibility ranges and the report pages that count reporters stay plain numbers, and the wall's update notice names the release that is out as a number and shows the running label on hover.
  `podiumctl` says it after a build (`Built localhost/podium:latest with podman (Podium 1.8.0-dev+a1b2c3d4)`), a backup and a refused restore; it keeps its own copy of the function, since it has no dependencies, and `scripts/podiumctl.test.ts` holds the copy to the same answers. A release shows the number alone.
- The dashboard marks each affected card, counts them in the top bar, and says what to do on the session's
  page.

## Responding moves the range to `{ min: "0.2.0", max: "0.14.0" }` (#206)

That was the range at 0.14.0. The ranges now are in `REPORTER_SUPPORT` in `server/src/fleet/compat.ts`, one for each reporter, and each moves its `max` with that reporter's minor release.

Reporter 0.14.0 adds `session.respond`, `session.asks`, `session.clearedFrom`, the ask and delivery routes
([7.1](../07-server/07-01-endpoints.md)) and the `respond` option ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)). So `plugin.json`'s
`version` and `VERSION` in `register.ts` move to 0.14.0.

- `min` stays. An older reporter still reports as before, and its sessions show "Reporter can't answer",
  because their reports carry no `respond`.
  - The modal's note names the version from `reporterVersion`, or reads "an older podium-reporter" without
    one, and asks for an update.
  - For a session reported by the settings hooks, a `claude -p` run, or a computer where the permission hooks
    don't run, the note says that instead and asks for no update, as the mockup's frames show. A session that
    reports `not-interactive` may be a `claude -p` run or a Claude desktop session no window has opened yet, and
    the console cannot tell them apart, so its note names both (#837).
- A 0.13 reporter now shows `· update available` on its status line.
- A server older than this ignores the new fields and sends no `respond`, so a 0.14 reporter never announces
  an ask to it.
- Plan approval was verified on Claude Code 2.1.301. The report already carries Claude Code's version as
  `reporter.engineVersion`, and because the mod checks that each approval took
  ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#responding-from-podium)), a different version degrades to "approve it in the terminal" rather than
  failing quietly.

## Session recording and the range (#353)

Session recording adds `session.sessionRecording`, the reply's `recording`, the recording routes ([7.1](../07-server/07-01-endpoints.md))
and the `sessionRecording` option ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)), all of them ignorable by the other side.

- An older mod sends no `session.sessionRecording`, so the server reads its owner as not allowing it and never
  lists a loop to record. The console says "an older podium-reporter" in the picker's note.
- An older server sends no `recording`, which a newer mod reads as `off`, so it captures nothing.
- Which release carries it is the one of the cycle it merges in. A version is set when the cycle starts
  ([DECISIONS 84](../../decisions/84-a-version-is-set-when-its-release-cycle-starts.md)), which moves `plugin.json`, `VERSION`
  and, on a new minor, `max` in each reporter's entry of `REPORTER_SUPPORT` (`podium-reporter-claudecode`, `podium-reporter-opencode`). A feature PR for #353 changes none of them.

## The brain's option and the range (#1395)

The brain adds `session.brain` (`off`, `sync` or `memory`, [6.2](06-02-the-report.md)), the reporter's `brain` option
([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)) and the brain routes ([13.11](../13-the-brain/13-11-interfaces.md)),
all of them ignorable by the other side.

- An older mod sends no `session.brain`, so the server reads its sessions as having the brain off, and the console says
  the reporter needs an update.
- An older server does not know `session.brain` and ignores it.
- Which release carries it is the one of the cycle it merges in ([DECISIONS 84](../../decisions/84-a-version-is-set-when-its-release-cycle-starts.md)).
  A feature PR for #1395 changes no version.

## The release check (#499, `mockup/podium-update-notice.html`, `mockup/podium-update-check-admin.html`)

Podium has no registry, so people update by pulling the new release and running `podiumctl build`. The server tells
them when one exists. The mod and the server share one version, so an out-of-date server also means an out-of-date
reporter, and the reporter's own check above still covers the mod.

- **Where it runs.** On the server, once per server, never in a browser, so it is one request a day however many tabs
  are open and the page's `connect-src 'self'` ([7.7](../07-server/07-07-hardening.md#response-headers-and-the-container-249)) is unchanged.
- **When.** About 30 seconds after the server starts, then every 24 hours. It does not run on a request.
- **What it asks.** `GET https://api.github.com/repos/eengelking/podium/releases/latest`, with a 10 second
  timeout. GitHub's `latest` is never a draft or a pre-release, and a tag that is not `vMAJOR.MINOR.PATCH` is
  ignored as well. Nothing about the install, the sessions or the people is sent.
- **The comparison.** The tag's `MAJOR.MINOR.PATCH` against the server's own version (`StateBody.server.version`), all
  three numbers. A version that is not `MAJOR.MINOR.PATCH` (a dev build's `unknown`, the simulator's `0.1.0-sim`)
  never shows a notice. A development or nightly build carries the number of the release it precedes, so it shows no notice for
  that release. The release link is built from the tag (`https://github.com/eengelking/podium/releases/tag/vX.Y.Z`); the
  `html_url` in the reply is not used.
- **Who sees it.** Every viewer of the console, among its notices ([8.1](../08-ui/08-01-what-the-ui-must-do.md#wall-notices-114-mockuppodium-wall-noticeshtml)).
- **Dismissing it** hides the release it names, for everyone, until a newer release than that one is published. The
  version is kept in the `settings` table (`wall_update_dismissed`), so it survives reloads and a restart. It only ever
  moves forward: a tab closing an older release does not bring back a newer one already closed.
- **A failed check is silent.** Offline, rate limited, a bad status, a reply it cannot read, no answer: the wall shows
  no notice and no error, the last good answer is kept, and the next daily check tries again. The server writes one
  short `update.check_failed` warning per failed check.
- **The switch.** Admin > Settings > Feature flags > **Release check** (`update-check`). It is **on by default**. Off, the
  server makes no request to GitHub at all and holds no notice, for installs that must not make outbound calls.
  Turning it on checks at once instead of waiting for the next daily run.
- **What reaches the wall.** `StateBody.wall.update` is `{ latest, url }` while there is a newer release that
  nobody has closed the notice for, and `null` otherwise (an older server sends no field, which reads as `null`). A
  change reaches open tabs through the `wall` stream event.

---

## Authenticating by certificate (#577)

Designed in DECISIONS 42; on by default since DECISIONS 86 (#684) and always on since DECISIONS 87 (#683). This is the standard connection, and from 1.8 the only one. With TLS ([7.7](../07-server/07-07-hardening.md), *Built-in TLS*), `POST /api/fleet/report` and every
other route the mod calls can be made over mutual TLS, through the helper ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)), on
the reporter port (4318 by default). That port serves only those routes and the renewal route, and only to a client
with a valid certificate. The console is on the HTTP port.

- **Who is calling.** The server authenticates the person from the certificate in the handshake and not from
  `X-Podium-Token`. The reporter port is `https.createServer` with `requestCert: true` and `rejectUnauthorized: true`
  and the Podium CA(s) as `ca`, so a connection with no certificate, an expired one or one from another CA is dropped
  in the handshake and no route runs. The server then looks the certificate up by its SHA-256 fingerprint and checks it
  is not revoked, which the handshake cannot know. The report's `userName` must still equal that person (DECISIONS 20).
- **The token.** A reporter is identified by its certificate and nothing else (#683): it sends no `X-Podium-Token`, a token in the
  options or in `PODIUM_TOKEN` is ignored, and a reporter without a config file sends nothing. The reporter routes on the HTTP port
  are refused with no loopback exception, and a token or the admin secret is no reporter credential on any route
  ([DEPRECATIONS](../../DEPRECATIONS.md#reporter-tokens-over-plain-http)). The console signs in with a name and a token as before:
  only the reporter lost the token. A server with sign-in off takes reports with no certificate, but it cannot make a
  reporter config, so only the simulator reports to it.
- **The server remembers a refused token reporter.** A reporter request over HTTP that carries a person's token and is refused
  is recorded for that person (the token's key id decides who, and the token is never stored): its source address, the machine name when a reporter of that person has reported from the same address,
  a count and the first and last time. The record goes when the same person's reporter next reports with a certificate from that address or machine,
  and 30 days after the last refusal. Only the person reads it, on My reporters ([13.8](../13-the-brain/13-08-the-console.md), DECISIONS 83 and 86).
- **Renewal.** `POST /api/reporter/renew` is authenticated by the person's current certificate. The body carries
  the reporter's new public key (no Node API builds a CSR), and the response carries a new certificate for it.
  The helper writes the new certificate and the CA(s) in one atomic write, so the file never holds one without
  the other. The reporter renews when 30 days of the certificate are left, or half its lifetime when that is shorter (a certificate
  that lasts under 60 days). A renewal needs a certificate that is
  valid in the handshake, so its answer, a new CA included, only travels over a connection the reporter's side and
  the server both verified.
- **Renewal limit.** A person's certificate is renewed at most once an hour. While the person's newest live
  certificate was issued less than an hour ago, the server answers `429` with a `Retry-After` header (seconds, at
  most 3600) and the code `TOO_SOON`, before it signs anything or stores a row, and a second request that arrives
  while one is being signed counts the same way. The window is fixed and is not a setting. The reporter treats a
  `429` as a wait and not a refusal: it goes on with the old certificate and asks again after `Retry-After`, and
  never sooner than a minute.
- **No grace (#665).** A certificate that has expired is not renewed. It cannot reach the reporter port, so there is
  no renewal to answer and nothing for a forged expired certificate to pass for. An Admin generates a new config
  for the person (Reissue config). The helper compares the certificate's `notAfter` with its clock before it
  connects, sends nothing, and answers every request with `CERT_EXPIRED`, which the mod words as "Your Podium
  certificate expired on 2026-08-30. Ask an Admin to generate a new reporter config." in the status line and in
  `/podium`.
- **A new CA in the response.** The renewal response adds `rotation: { ca, cross }` (the new CA and its cross
  certificate) while a planned overlap is open, and leaves the field out at every other time. Only for a planned CA rotation, as an addition, with a cross certificate that
  verifies under the CA the reporter already holds. After an emergency rotation the server does not offer it
  ([7.7](../07-server/07-07-hardening.md)).

## Compatibility and the certificate reporter (#577)

The reporter that reads a config file and starts the helper is a new minor version of the mod, so it ships with
a release like any other mod change, and `max` in the reporter's entry of `REPORTER_SUPPORT` moves to that release's `MAJOR.MINOR.0`
when its version is set. A mod without it no longer works against a server with sign-in (a reporter needs a certificate, #683); a reporter always needs a config file, against a server with no sign-in too.
The renewal response carries no new `reporterSupport` field.

<!-- nav:start -->
---

Previous: [6.7 Reporting cadence](06-07-reporting-cadence.md) · Up: [6. The reporter protocol](README.md)
<!-- nav:end -->
