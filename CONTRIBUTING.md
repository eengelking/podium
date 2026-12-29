# Contributing

Thanks for considering a contribution to Podium. This doc covers what belongs here, how to set up, how to
propose a change, and how it gets merged.

## What belongs in this repo

Podium shows every Claude Code and OpenCode session on one machine in one browser tab. This repo holds the whole thing:
the reporters (`plugin/claudecode/` and `plugin/opencode/`, with the code every reporter shares in `plugin/core/`), the server (`server/`), the UI (`frontend/`), `podiumctl` and the
container image.

A change fits if it makes Podium better at watching sessions. Some things are out on purpose, and
`docs/spec/` ("Non-goals") lists them:

- **Answers only when asked.** Podium never types into a terminal, stops or starts an agent, or changes a
  session's permission rules. It can answer a session that waits on its person, but only where the Admin and
  the session's owner both turn that on.
- **One server you run.** No hosted service, accounts or cloud sync. Several people can report to it, each
  with their own token.
- **No billing accuracy.** Cost is an estimate and the UI says so.

If your idea needs one of those, open an issue and say why before writing code.

## Setting up

You need Node 26 and npm. The Claude Code reporter's own tests and type check (`test:mod:claudecode`, `typecheck:mod:claudecode`) also need Claude Code installed, and the type check needs the `plugin-authoring` skill loaded first: in Claude Code, run `/plugin-authoring` once (it writes the `claude-code.d.ts` the check reads into the temp folder, and writes no mod), or pass a path to one with `npm run typecheck:mod:claudecode -- <path>`. The OpenCode reporter's (`test:mod:opencode`, `typecheck:mod:opencode`) do not.

```sh
git clone https://github.com/eengelking/podium.git && cd podium
npm install
npm run dev          # server on http://127.0.0.1:4317, Vite UI on http://localhost:5173
npm run podium:sim -- --open --sessions 5 --chaos    # fake sessions, in a second terminal (--open: the dev server has no sign-in; a server with sign-in needs --config <reporter config>)
```

To try the mod in a real session, build it and load the built folder from your checkout. Claude Code runs against `dist-dev/claudecode/`, not
the source in `plugin/`, because a built folder is what gets installed (DECISIONS 56, 59):

```sh
npm run plugin:dev:claudecode
```

That builds `dist-dev/claudecode/` and starts `claude --plugin-dir` on it. `npm run plugin:dev:claudecode -- --watch` also rebuilds into the same
folder whenever a file under `plugin/claudecode/` or `plugin/core/` changes (it ignores tests, `.DS_Store`, `dist/` and `dist-dev/`, and a failed rebuild
keeps the last good one); run `/reload-plugins` in the session after each rebuild. Arguments for `claude` go after a second `--`:
`npm run plugin:dev:claudecode -- --watch -- --model sonnet`. `PODIUM_CLAUDE_BIN` names the `claude` to run if it is not on `PATH`.
`npm run plugin:dev:cleanup` deletes `dist-dev/`, `.build-test/` and `dist-zips/` (or `npm run plugin:dev:cleanup claudecode` only
`dist-dev/claudecode/`). It never touches `dist/`, which is tracked, and removes only folders git ignores, never follows a symlink, and stops no process. OpenCode has no dev runner yet,
so `npm run plugin:dev:opencode` exits with an error; build it with `node scripts/plugin-build.mjs opencode --dev-stamp`
and load `dist-dev/opencode/plugin/opencode/index.ts` as an OpenCode plugin, or copy `dist-dev/opencode/` into `~/.config/opencode/plugins/podium/` ("Install the OpenCode reporter" in `docs/REPORTER.md`). `scripts/plugin-dev.mjs` is the script behind these.

`npm run plugin:build` alone builds without starting anything, and a change in `plugin/` shows only after a rebuild and a `/reload-plugins`.
Its output, `dist-dev/`, is git-ignored. `npm run plugin:build` and `plugin:dev` stamp the commit into the built folder (`.claude-plugin/dev-build.json`), so a mod run from `dist-dev/claudecode/` still reports its label, `<version>-dev+<commit>`. `npm run plugin:build:release` builds every harness with no stamp into the tracked `dist/`, emptying it first. Only the `release-prep/<version>` PR commits that (DECISIONS 60); the check and the zip script refuse a folder that carries a stamp.

## Checks to run

```sh
npm test               # server, UI, simulator and podiumctl tests (vitest)
npm run test:coverage  # the same tests with coverage; writes server/coverage and frontend/coverage (lcov, gitignored); slower, so its test timeout is 20 s
npm run build          # UI and server build, scripts type-check; also fails on an unused import or local (`noUnusedLocals`, tests included)
npm run knip           # fails on an unused file, dependency or export, and names it (CI runs it on every PR)
npm run plugin:build    # build dist-dev/<harness>/ with the dev stamp, for trying the reporter from your checkout; fails if it is not self-contained
npm run plugin:build:release  # the release build: empties dist/ and builds every harness there with no stamp (only release-prep and a hotfix commit it)
npm run plugin:dist:check     # fails unless the tracked dist/ is exactly what a clean build of plugin/ produces (CI runs it on a PR into main)
npm run plugin:dev:claudecode  # build it and start Claude Code with it loaded (`-- --watch` rebuilds on change); `plugin:dev:cleanup` deletes the build folders
npm run test:core                 # the tests in plugin/core/, with no harness CLI and no harness API types installed (CI runs it)
npm run test:mod:claudecode       # build the plugin with its tests into .build-test/, then `claude plugin test` on it (needs Claude Code)
npm run typecheck:mod:claudecode  # the mod against Claude Code's plugin API declarations (needs Claude Code, and `/plugin-authoring` run once first; see "Setting up")
npm run podium:smoke   # end to end: server, simulator, SSE, directly and through Vite
npm run e2e:fast       # the Cypress suite, in containers (Podman or Docker), split into shards at once; the run to use. Installs nothing
npm run e2e:fast -- --db "sqlite postgres mariadb"  # optional one-off, about 30 minutes: the whole suite on several databases at once; not a normal step (the shard count follows the machine and the databases, at most 3; --shards N overrides)
npm run e2e            # the serial reference run: one server, every spec in turn, for a failure that only shows sharded
# scripts/e2e-all.sh is what e2e:fast calls (one run per database and shard); scripts/e2e-up.sh is the engine it starts for each
scripts/podium-soak.sh --help   # load and restart check
scripts/podium-golden.mjs --help # capture one build's answers and rows, and diff two captures (a refactor that must change no behavior, #313)
node scripts/promise-misuse.mjs server/tsconfig.json --tests  # find a Promise used as a value or left floating, such as a store call without await (#809; also in npm test)
scripts/gpu-sample.sh --help    # sample the Mac's GPU load while a tab is open (macOS)
scripts/agent-context-audit.sh --help  # compare each agent's Tokens with its own transcript
scripts/agent-tokens-sample.sh --help  # log a running agent's Tokens over time
scripts/gh-mentions.mjs --help         # unread GitHub mentions, review requests and assignments, and new comments from other people on open issues (read only; a SessionStart hook in .claude/settings.json runs it with your gh login and is silent when gh is missing or logged out)
scripts/epic-status.mjs --help         # where an epic stands: each child done, in progress, ready or blocked, from GitHub and the worktrees, and where the epic's table disagrees with GitHub (read only)
scripts/podium-peers-e2e.sh --help     # orchestrator messaging with real Claude Code or OpenCode sessions in tmux (--harness; costs model usage unless the model is local or free)
scripts/podium-opencode-demo.sh --help  # `start` checks the reporter certificate, builds dist-dev/opencode/, starts Ollama and OpenCode with the plugin; `stop` closes both and checks your OpenCode config is unchanged (macOS, Homebrew)
node scripts/page-shot.mjs --help      # load a page at a set width (400 px) in headless Chrome, save a PNG, optionally run JavaScript in it
node scripts/podium-peers-seed.mjs --help  # seed a throwaway server with a person, reporters and messages to look at
node scripts/stub-model.mjs --help     # a stand-in model that records what a harness sends it, so a real session costs no tokens
```

**Unused code** is checked two ways (#1210). `noUnusedLocals` is on in every `tsconfig.json`, so `npm run build` (and `npm run typecheck:mod:opencode`
and `:claudecode` for the reporters) fails on an unused import or local, test files included; delete the name, and where the call has an effect
the test needs, keep the call and drop only the name. `npm run knip` reads `knip.jsonc`, which lists the entry points (a test file is one, so a symbol
only a test uses counts as used) and reports an unused file, dependency or export with its file and name. Fix a finding by deleting the symbol or dropping
`export` from it. To keep something on purpose, add it to `knip.jsonc` in the section it belongs to, with the reason on the line above; use it only for a name
that is reached some way knip cannot follow (a path in a manifest, a module loaded by a string, a host-supplied package), never to silence a finding.

`page-shot.mjs` is how to see a UI change at a narrow width in the built app. Start a throwaway server on its own port and database
(`PORT=4391 PODIUM_TLS_PORT=4392 PODIUM_DB=/tmp/podium-shot/x.sqlite PODIUM_TOKEN=secret node server/dist/index.js` after `npm run build`), seed it, and run
`node scripts/page-shot.mjs --url 'http://127.0.0.1:4391/#/me/reporters' --width 400`. It needs Chrome or Chromium and Node 22 or later.

**The end-to-end suite** (`e2e/`, decision 49) drives the built console in a real browser. `npm run e2e` builds Podium's image, starts it on a
private container network beside the pinned `cypress/included` container, seeds it with fixed data, runs every spec and removes every container,
network and volume it made; no port opens on your machine and Cypress is never installed (the first run pulls the image, about 2.5 GB). `npm run e2e:fast` is the same suite split into shards that run side by side, and the run to use: the count is chosen from your machine and the number of databases (at most 3, at most the engine's CPUs divided by the databases, at most its memory in GB divided by 2 times the databases; it prints the count and why, and `--shards N` overrides it), and `--db "sqlite postgres mariadb"` runs several databases at once. Keep the serial `npm run e2e` for a failure that only shows sharded or a machine too small to shard. Run
one spec with `npm run e2e:fast -- --db sqlite --shards 1 -- --spec "cypress/e2e/wall/**"`. In CI the `E2E` workflow (`.github/workflows/e2e.yml`) runs on a PR into `development` that changes an app, mod or e2e file, or `e2e.yml`, on every PR into `main` (a release or a hotfix), in the nightly and on a manual "Run workflow". A PR into `development` runs the whole suite on SQLite only, as the local gate does. PostgreSQL and MariaDB get the whole suite in the nightly on `development` and on a PR into `main`, with no run on a push to `main` (DECISIONS 93; `.claude/skills/podium-db-test-loop/SKILL.md`). A multi-database run takes about 30 minutes (`docs/e2e/COVERAGE.md`, "Read a CI failure", says how to read a failing shard). To read a failure, find the spec and test title in the Cypress output, and look at the screenshots in `e2e/results/` (CI's run uploads an `e2e-failure` artifact (a screenshot per failure and the server log with the admin secret scrubbed; kept 7
days). A change to a feature comes with its specs: `docs/e2e/COVERAGE.md` maps every feature to its spec, explains how to add one and the
test-id convention, and the `/podium-e2e-update` skill does the update. `npm test` fails when that map names a file, route or test id that no longer exists.

**The tests of the adapters that need a database server** (PostgreSQL in `server/src/storage/postgres/`, decision 53; MariaDB in `server/src/storage/mariadb/`, #823) run against the server each one's variable names (`PODIUM_TEST_PG`, `PODIUM_TEST_MARIADB`), and so does the storage contract that every adapter passes (`server/src/storage/adapters.test.ts`, #1008). Without a variable `npm test` fails and says which adapter has no server, because a run that leaves one out is not a pass. To run without one on purpose, set `PODIUM_TEST_ONLY` to the kinds to run (for example `sqlite,postgres`): the run then prints which adapters were NOT RUN, and that is not a pass for a pull request. If a variable is set and no server answers, the run fails.

Which databases each run uses, which runs are local and which are CI's, when the full run on every database is required before a PR, and when it may be deferred, is in `.claude/skills/podium-db-test-loop/SKILL.md`. Load it for any work with the database: the contract, an adapter, a store method, the schema, a query, a route that reads or writes it, or a test that runs on the databases.

`npm run test:all` (`scripts/test-all.mjs`, #1295) runs every test suite from one command, one after another, each through the command that already runs it, under the machine's database lock taken once for the run, and ends with one `TEST ALL RESULT:` line (`knip=PASS server=PASS frontend=PASS core=PASS mod:opencode=PASS mod:claudecode=NOT RUN e2e=PASS`) with each suite's counts. It runs the server suite on every database and the e2e suite on SQLite; the e2e run on the others is the nightly's and a PR into `main`'s (above), and the line says so, which is not LIMITED. It takes `--suite`, `--db`, `--shards`, `--out`, `--fail-fast` and, with exactly one suite named, arguments after `--`. A suite that cannot run here (`mod:claudecode` without the Claude Code CLI) is NOT RUN with the reason, and a run that is narrowed or has one is LIMITED and not a pass. A whole pass is slow (`/podium-db-test-loop` says how long), so it is run once: when exactly one test fails and everything else passes, run that test alone in the environment it failed in (`npm run test:db -- --db <kind> -- <file> -t "<name>"`, or `npm run e2e:fast -- --db <kind> --shards 1 -- --spec <file>`) with nothing changed. If it passes alone, the run counts as passed, the PR body names the test, and the flaky test is logged as an issue with the `flaky-test` label (comment on an open one rather than filing a duplicate); if it fails alone, fix it. A failing test that covers code you changed is a regression, not a flake. The harness suites come from `package.json`, and `scripts/test-all.test.ts` fails when a harness's script pair has no suite. The rest of this section is the server suite alone:

`npm run test:db` does it all for you (`scripts/test-db.mjs`, #1294, #891, #823): it starts a throwaway container for every database that has a test server, all at once, with a placeholder password on a free local port, sets each variable, runs the server suite and removes every container after, with its data volume (`rm -f -v`, because the database images declare one and each run would leave it behind), also when a run fails or is stopped. Each database runs on the one version Podium tests, PostgreSQL 17 and MariaDB 11.4 (the supported databases are SQLite, built in, PostgreSQL 17 and MariaDB 11.x, tested on 11.4); `--image KIND=REF` runs another version, which is untested. `--db "KIND [KIND...]"` picks the databases, `--scope adapters` runs only the tests that depend on a database server, `--shards N` runs vitest's `--shard i/N` one after another on the same containers (a full run is short enough without it, so it is off by default), `--out DIR` holds each run's log and JSON report (default a folder under your temp folder), and everything after `--` goes to vitest. It ends with one `DB TEST RESULT:` line, for example `sqlite=PASS postgres=PASS mariadb=PASS`, and each database's files and tests. A run that leaves a database out (`--db`, or `PODIUM_TEST_ONLY` as CI does) says LIMITED and what was NOT RUN, and is not a pass for a pull request. The databases, their images and their variables are one table, `scripts/db-adapters.mjs`, so a new adapter is one entry there. It takes the machine's database lock first (`scripts/db-lock.sh`, one per user in your temp folder): only one database job runs at a time, so a second `npm run test:db`, or an `npm run e2e:fast` that includes PostgreSQL or MariaDB, waits its turn and prints who it waits for. An e2e run on SQLite alone starts no database container and takes no lock, so several can run at once. A lock whose holder is gone is taken over, CI takes none, `PODIUM_DB_LOCK=off` skips it, and `PODIUM_DB_LOCK_TIMEOUT_S=N` gives up with exit 3 after N seconds. Each test file makes its own database on each server and drops it after, so a server can be shared and the tests can run in parallel. To start one by hand instead, use a container with a placeholder password of your own, and never point a variable at a database you care about:

```sh
npm run test:all                                         # every suite (knip, server on every adapter, frontend, core, each harness, e2e), one lock, one TEST ALL RESULT: line
npm run test:all -- --suite "core server" --db sqlite     # a narrowed run: LIMITED, not a pass
npm run test:db                                          # the whole server suite on every adapter
npm run test:db -- src/storage/adapters.test.ts -t contract   # one file and a test name (the path is from server/)
npm run test:db -- --db "sqlite postgres" --scope adapters    # only what needs a server, MariaDB left out (LIMITED)
podman run -d --name podium-test-mariadb -e MARIADB_ROOT_PASSWORD=change-me -e MARIADB_DATABASE=podium_test -p 53306:3306 docker.io/library/mariadb:11.4
export PODIUM_TEST_MARIADB=mariadb://root:change-me@127.0.0.1:53306/podium_test
podman rm -f podium-test-mariadb                         # when you are done
```

CI runs each adapter in a job of its own (`Test with PostgreSQL` on PostgreSQL 17, and `Test with MariaDB 11.4` on MariaDB 11.4). The self-hosted runners cannot reach a service container's published port, so a job runs `scripts/ci-in-containers.sh --kinds <kind> -- <command>`: it starts the database and the command as containers on one private network (the command reaches the database by its name), then removes them. `--help` says how to run it by hand; the image, port and password format come from `scripts/db-adapters.mjs`. `scripts/throwaway-db.mjs` makes and drops a database on a PostgreSQL or MariaDB server for the scripts that start their own server (smoke, soak, perf, the peers e2e): when `PODIUM_DB` names one, they use a database of their own on it instead of a SQLite file (`--help` lists the commands). `E2E_DB=postgres npm run e2e` and `E2E_DB=mariadb npm run e2e` run the Cypress suite against that database in containers.

A PR into `development` that changes documentation only skips the `Test with PostgreSQL`, `Test with MariaDB 11.4`, `Test plugin/core` and `Test the OpenCode reporter` jobs and SonarCloud's `coverage` and `scan` jobs. A job skipped this way reports as skipped, which counts as passing for a required check, so the PR stays mergeable. `test-and-build` and CodeQL always run, and so does everything on a push to `main`, on a schedule and on a PR into `main`; a push to `development` skips the `Test with PostgreSQL` and `Test with MariaDB 11.4` jobs, which the PR and `nightly.yml` cover (PROJECT.md). `scripts/ci-changed.mjs` decides (`--help` says how): a PR is docs only when every changed file is a Markdown file in `docs/`, in `changelog.d/` (so a changelog fragment does not count as code) or at the repository root. A file in `docs/standards/`, `docs/atlas/`, `docs/e2e/`, `docs/images/`, `docs/fixtures/` or `docs/downloads/`, anything that is not Markdown, and an empty change list all run everything.

The `PODIUM_TEST_*` variables (decision 50) shorten the Admin idle lock, the sign-in idle end, the lockout, the live window of an Admin's read, the page's sign-in check and the time a reporter stays Reporting so a spec can reach them. They are for the end-to-end suite only, count only with `PODIUM_TEST_TIMINGS=1`, and are never set on a real server.

`frontend/src/fleet/a11y.axe.test.tsx` runs axe-core over the console's pages and the standards pages inside `npm test`. A new page or a
big new state gets a case there. It cannot judge contrast or target size, which need a real layout; scan those in a browser (inject
`axe.min.js` in a page and run it in each theme and mode) when a change touches color or size. A violation that is known goes in its
`KNOWN` list with the issue that tracks it, and comes out when it is fixed.

CI runs `npm test` and `npm run build` on every PR into `development` or `main`, on the project's self-hosted runners (`runs-on: [self-hosted, Linux, X64]`; a PR from a fork uses GitHub's `ubuntu-latest`); a job waits in the queue when none is free. It cannot run the Claude Code mod's two checks, because the runners
have no Claude Code (it does run OpenCode's pair), so run those yourself when you touch the Claude Code reporter (see "Testing a reporter" below).
The shared code's own tests in `plugin/core/` need no Claude Code: CI runs them in their own job (`npm run test:core`) and under `npm test`.

Two scanners also run on PRs, and after a merge to `development` or `main`: SonarCloud (`.github/workflows/sonar.yml`, quality gate and coverage on new code) and CodeQL
(`.github/workflows/codeql.yml`, the `security-extended` queries; results are under Security > Code scanning). Neither runs on
your machine. Fix what they flag in your PR.

SonarCloud cannot see the Claude Code mod's own tests, because they run only inside Claude Code, so a line added to
`plugin/claudecode/hooks/register.ts` counts as uncovered. Put new mod logic in a plain module beside it that imports
nothing from the engine (see `place.ts`, which takes what it needs from `$` as an argument), test it from `scripts/` with vitest,
and keep `register.ts` to a few lines of glue. `server/vitest.config.ts` measures `plugin/claudecode/hooks/*.ts` for this, and it measures `plugin/core/` too.

### Testing a reporter

Each reporter is a folder under `plugin/`, and the shared code is `plugin/core/`. The checks follow the same convention for every harness (#934):

- `npm run test:core` runs the tests in `plugin/core/` with no harness CLI and no harness API types installed. CI runs it on every PR.
- A harness `<harness>` ships `npm run test:mod:<harness>` and `npm run typecheck:mod:<harness>`. The first builds `.build-test/<harness>/` with `--with-tests` (`node scripts/plugin-build.mjs <harness> --with-tests --out .build-test`) and runs that harness's own test runner on it. The second type-checks `plugin/<harness>/` against that harness's API types, using the `tsconfig.json` in `plugin/<harness>/`.
- A harness whose runner or types need a CLI the CI runners lack says so in `ci.yml`, as Claude Code's do. `claudecode` has the pair and CI does not run it. `opencode` has it too, and CI does run it (`test-opencode`): its tests are vitest's, run on the built `.build-test/opencode/` (`npm run test:mod:opencode`), and `npm run typecheck:mod:opencode` installs the pinned `@opencode/plugin` types once into `.build-test/opencode-types/` (about 160 MB, never a dependency of this repo) and checks `plugin/opencode/` against them.
- `scripts/harness-scripts.test.ts` (part of `npm test`) fails when a folder under `plugin/` other than `core` has no matching pair in `package.json`. No harness is exempt.

Which checks a change runs depends on where it sits. A change to `plugin/core/` runs `test:core` and every harness's pair, because a core change can break any harness. A change to `plugin/<harness>/` runs that harness's pair.

### The nightly

`.github/workflows/nightly.yml` publishes a snapshot of `development` every day at 06:00 UTC (and on demand, from the Actions
tab, with Run workflow, or `gh workflow run nightly.yml --ref development`). GitHub runs a schedule from the workflow file on `main`,
so the schedule is in `.github/workflows/nightly-trigger.yml`, which starts `nightly.yml` on `development`, and a change to
`nightly.yml` is tested the night after it merges, not after the next release (#1708). It checks out `development`, runs `npm test` on a GitHub-hosted runner with a PostgreSQL 17 and a MariaDB 11.4
service container, so every adapter's tests run (#1178), and `npm run build`, and it calls the `E2E` workflow for the whole e2e suite on every database (DECISIONS 93; one failing spec is rerun alone, and if it passes alone the nightly stays green with a warning). Only if all of these pass it creates the tag
`nightly-YYYY-MM-DD` and a GitHub **prerelease** with a source tarball of that commit. Then it deletes every earlier `nightly-*`
release and tag, so one nightly exists at a time. A day with no new commit on `development`, or a red `development`, publishes
and deletes nothing. Its two reporter archives carry the dev stamp, so a nightly reporter names the commit it was built from
and is not mistaken for the release of the same number (DECISIONS 84). A nightly is unreleased and may be broken. It is never marked latest, so `releases/latest` and the in-app
update notice still point at the newest `vX.Y.Z` release.

To try it, download the tarball from the [Releases page](https://github.com/eengelking/podium/releases) (the one marked
Pre-release), unpack it, and run `npm ci --ignore-scripts && npm run build`, or `podiumctl build` for the container. The
`schedule:` trigger only runs from the default branch, so the workflow starts running when it reaches `main` with a release.

When you fix a bug in code, add a test that fails for the right reason first, then fix it.

## Proposing a change

Open an issue first for anything non-trivial (a new feature, a behavior change, a change to the report
format). A small, obvious fix, such as a typo or a broken link, can go straight to a PR.

`docs/spec/` is the source of truth for intended behavior. If your change makes the code differ from it,
the spec wins unless the maintainer agrees to change the spec. Say so in the PR and expect that to be its
own conversation. Other docs should link to the spec section instead of restating it.

### Where things are documented

| Doc | Owns |
|---|---|
| `README.md` | Orientation, quick start and the table of docs |
| `docs/SERVER.md` | Running the server: `podiumctl`, several people on one server, server settings |
| `docs/REPORTER.md` | The reporter mod: install, options, what leaves a session |
| `docs/user-guide/` | Using the console, day-to-day |
| `docs/MESSAGING.md` | Orchestrator messaging from start to finish: how the parts fit, setup, rights, limits, troubleshooting, the end-to-end test |
| `docs/REPLAY.md` | Session recording and replay from start to finish: consent, what is captured, the notice, storage, limits, access, the replay, the measurement |
| `docs/spec/` | Intended behavior and requirements |
| `docs/architecture/` | How it was built, departures from the spec, verification, known issues |
| `docs/decisions/` | Why a significant choice was made |
| `docs/gotchas/` | Sharp edges that are easy to hit |
| `docs/e2e/COVERAGE.md` | The end-to-end suite: the map of every feature to its Cypress spec, how to run it, how to read a CI failure, how to add a spec, the test-id convention |
| `.claude/skills/podium-live-test/` | The live test with real harness sessions (Claude Code, OpenCode): tmux, a throwaway server, keeping the session off your real server, answering from the API, shutting it down. Run it when a change touches the harness contract |
| `docs/PERFORMANCE.md` | What Podium costs to run at four fleet sizes, how to measure it again (`scripts/podium-perf*`), and the ranked findings of the performance audit |
| `docs/PATTERNS.md` | The development patterns the code follows, each with where it applies, why, an example and the check that holds it, and the rule for changing one. Read the sections that cover your change before you write it |
| `docs/COMMUNITY.md` | The Discord server: how to join it, and how the maintainer sets it up and keeps it safe. Also the docs site's domain: its DNS record and renewal |
| `docs/standards/` | How the UI looks and is built: tokens, components, patterns, voice, accessibility. Generated from the app, never edited by hand |
| `docs/atlas/ATLAS.md` | A table of every part of Podium and every reporter hook, and where each runs. `docs/atlas/podium-atlas.html` is its interactive companion |
| `docs/DEPRECATIONS.md` | Features marked for removal: the release that announced each, the release that removes it (within three minor releases) and what to use instead |
| `docs/DEMO.md` | A script for showing Podium to other people |
| `docs/templates/` | The page templates (guide, reference, internals, and the index, entry, section and chapter pages of a split topic). Copy one to start a page; the rules are under "Writing docs" |
| `CHANGELOG.md` | One entry per release |

Update the docs that describe your change in the same PR. For anything a user would notice, add a changelog fragment:
a file `changelog.d/<issue-or-slug>.<type>.md` that holds the text of one entry (`added`, `changed`, `deprecated`, `removed`,
`fixed` or `standards`; see `changelog.d/README.md`). Do not edit `CHANGELOG.md` in a feature or fix PR. Two PRs then never touch the same file,
and the release-prep PR folds the fragments into it (DECISIONS 67).

A change to the UI also follows the standards in `docs/standards/`, and starts with a mockup, made the way
`/podium-mockup` says. The UI is built to the accepted mockup (`.claude/PROJECT.md`, "UI Standards"). A PR into `development` does not edit the standards,
the same way it does not bump the version. If the maintainer approved a change to a token, a component, a variant or a pattern rule,
add a fragment of the type `standards` (`changelog.d/<issue-or-slug>.standards.md`) that names the change and the approval; the release assembles it into a line that starts `Standards:`. A change that changes no
standard needs no line. Either way the release-prep PR brings the standards in line (`npm run standards:sync`, then
`npm run standards:parity` must pass), so parity can fail on `development` until then. A PR into `main` is valid only if parity passes.

### Writing docs

These apply when you write a new doc or change an existing one. People and agents follow the same rules.

**Structure**

- Each fact has one owning doc (the table above). Everywhere else, link to it instead of restating it.
- A file over about 100 lines opens with a contents list. Keep heading depth consistent.
- Keep paragraphs under about 8 lines. Put reference material in tables, procedures in numbered lists and
  commands in code blocks.
- Do not add a new standing doc when an existing one can hold the content.

**The page template**

Every page in `docs/` follows one template, so a reader going from one page to the next sees the same structure.
`docs/templates/` has a starting file for each kind of page. Copy the one that fits and fill it in. The three below are the page kinds:

| Template | Use it for | Group |
|---|---|---|
| `docs/templates/guide.md` | A task a reader does: set up, run, configure | Getting started, Running it |
| `docs/templates/reference.md` | Facts a reader looks up: fields, settings, rules | Reference |
| `docs/templates/internals.md` | How it was built, why, what goes wrong | Project internals |

**When a page splits, and how**

Split a page along its sections when its sections are topics a reader looks up or links to on their own, or when it is a log
that gains an entry with every change. Keep a page whole when it is one task read from start to finish (`SERVER.md`,
`REPORTER.md`, `MESSAGING.md`, `REPLAY.md`). Line count is a hint and not the rule: a page of 400 lines that is one procedure stays
whole, and a short log still splits. A section that is itself a set of subsections, and long, splits again.

- **One folder per split topic** under `docs/`: `docs/spec/`, `docs/decisions/`, `docs/gotchas/`, `docs/architecture/`,
  `docs/user-guide/`. A folder holds a `README.md` and one page per section, entry or subsection. A section that splits
  again is a subfolder with its own `README.md`.
- **`README.md` is the index.** GitHub shows a folder's `README.md` under its file list, so a reader who opens the folder lands
  on the overview. It keeps the topic's opening (what it is, who it is for) and ends with a list of its pages between
  `<!-- entries:start -->` and `<!-- entries:end -->`. Each page ends with a previous / up / next footer between
  `<!-- nav:start -->` and `<!-- nav:end -->`. Both are generated from the pages' frontmatter: run
  `node scripts/build-doc-indexes.mjs` after you add, rename or reorder a page. `npm test` fails when they are out of date.
- **File names** start with a zero-padded number when the order matters (`07-01-endpoints.md`) so the folder lists in
  reading order on GitHub. A gotcha has no number and is ordered by `order`.
- **Frontmatter** is the page's own, plus: `order` (a number, the reading order inside its folder), optionally `sidebar_label` (a
  shorter name for the site's menu when the title is long), and for an entry
  `number`, `date` and `status` (a decision), `area`, `date` and `status` (a gotcha), or `section` (a spec page, the string
  other docs cite, such as `"7.7"`). A README's `entries` says how its list is drawn: `list`, `table` or `by-area`.
- **A new decision or gotcha is one new file** from `docs/templates/decision-entry.md` or `gotcha-entry.md`, then
  `node scripts/build-doc-indexes.mjs`. No other page changes.
- **Citations keep working.** "SPEC 6.8" and "DECISIONS 37" name a page by its `section` or `number`, and never change.
  `node scripts/check-doc-refs.mjs` (also in `npm test`) fails on a citation no page answers to and on a reference to the old
  single-file paths (the five old files are short stubs that point at the folders, for links from outside the repo).
- **Moved text is not reworded.** Only headings, frontmatter, links and the generated parts change.
- **A deprecation goes in `docs/DEPRECATIONS.md`.** A feature marked for deprecation is removed within three minor releases, the announcing
  one counted as the first. Add a row to "Deprecated now" with a `deprecated` changelog fragment. `node scripts/check-deprecations.mjs`
  (also in `npm test`) warns when the version has reached a removal that has not been done, and fails it with `--release`, which
  CI runs on a PR into `main` and a push to `main`.

The templates for these pages are `topic-index.md` (the folder's `README.md`), `decision-entry.md`, `gotcha-entry.md`,
`spec-section.md` and `chapter.md` (a part of a guide or of the architecture). A fact that a page states is stated once.

- **Frontmatter.** The first lines of the file are a block between two `---` lines with three fields, all required:
  `title` (the name in the menu and in search results), `description` (one sentence, under 160 characters, that says what
  the page gives the reader) and `group` (exactly one of `Getting started`, `Running it`, `Reference`,
  `Project internals`). The site menu puts a page in the group it names here. Put a value in double quotes when it has a
  colon or a quote in it. `docs/standards/` is generated and has none. `docs/templates/` is exempt from the check.
- **The opening.** One `#` heading, then a paragraph that says what the page covers and who it is for, in that order. If
  the page leaves a neighbouring topic to another page, say which. A page over about 100 lines follows with a `Contents:`
  list.
- **Headings.** `##` for sections and `###` for subsections. Do not go deeper, and do not skip a level. Write headings as
  sentence case, and as the thing the reader wants ("Run it with podiumctl"), not as a label ("Overview").
- **Steps.** A numbered list, one action per step, with the command in its own code block and the language named. Say
  what the reader should see when a step worked.
- **Commands and examples.** Always in a fenced code block. Show the shortest example that is true, and use the same
  placeholder (`<host>`, `<token>`) wherever it appears.
- **Warnings.** A `> **Warning:**` quote, only for a step that loses data or exposes something. Everything else is
  ordinary prose.
- **Tables.** For facts that come in sets: settings, fields, options. A header row, the same columns in every table of that
  kind, and a default in its own column.
- **Links.** Relative links with the file name (`[Server](SERVER.md#built-in-tls)`), never a full URL to a doc in this
  repo. They work on GitHub and on the site. Link the first mention of another page's topic, not every mention.
- **Terms.** One word for one thing. The app is the **console**, its page of cards is the **wall**, a session of any
  agentic harness (Claude Code, OpenCode) is a **session**, and the main agent in it is the **orchestrator**. Use the words the app shows, then check
  `docs/user-guide/` before you coin another.

To check a page against the template, run `node scripts/check-doc-frontmatter.mjs` (it also runs in `npm test`), then
read the page's opening and headings against the list above. The script checks the frontmatter only; the rest is a
read.

**Shapes**

- `docs/gotchas/`: every entry has **You see**, **Why** and **Do**, in that order.
- `docs/decisions/`: every entry has Context, Decision, Why, Alternatives and Cost, leaving out a part only
  when there is nothing to say for it.
- `docs/spec/`: section numbers are cited from other docs, code comments and issues. Do not renumber or
  rename a numbered heading. Add unnumbered subheadings inside a section instead.

**Before you open the PR**

1. Check that the page has its frontmatter (`node scripts/check-doc-frontmatter.mjs`), that its folder's index is current
   (`node scripts/build-doc-indexes.mjs`) and that the headings other files link to still exist:
   `node scripts/check-doc-links.mjs` reports any broken relative link or `#anchor`.
2. Search for citations of anything you renamed, such as `SPEC 6.8`, in docs, code comments and open issues
   (`node scripts/check-doc-refs.mjs` checks the ones in this repository).
3. If a doc disagrees with `docs/spec/`, do not pick a reading. Say so in the PR and ask.
4. Reread for the voice rules below.

**Preview the docs site**

The docs are also published as a site (`site/`, at podium.engelking.dev). A docs change shows up there when `main` moves, so check
how it builds before you open the PR. `site/` is its own project and is not an npm workspace:

```sh
cd site && npm ci --ignore-scripts          # once
cd .. && node site/scripts/build.mjs --latest-only
python3 -m http.server -d site/out 4400     # open http://127.0.0.1:4400/
```

The build fails on a broken link between pages. A new page inside a split topic's folder is found from its folder and its `order`. A new page or topic elsewhere needs a line in `site/docs-nav.mjs`, or it is not published. The
`/podium-docs-site` skill (`.claude/skills/`) has the rest, including how older versions are built from their git tags.

### The plugin build and the tracked dist/

The reporters live in `plugin/`: shared code in `plugin/core/`, Claude Code's own in `plugin/claudecode/`, and `plugin/opencode/`, the OpenCode
reporter (#855, DECISIONS 56). They are installed from a built folder, not from the source.

- `scripts/plugin-build.mjs` writes `dist/<harness>/` and checks that it is self-contained (`--help` lists the options). A build that names
  no harness empties the output folder first, so nothing from an earlier build stays. `--with-tests` keeps the test files, `--out <dir>` builds
  elsewhere, `--check` only checks a folder already built, and `--dev-stamp` writes the commit into the folder and builds into `dist-dev/`
  unless `--out` says otherwise (`npm run plugin:build`, `npm run plugin:dev` and the nightly add it; a release and `npm run plugin:build:release` never do).
- `scripts/plugin-dev.mjs` is behind `npm run plugin:dev`, `plugin:dev:claudecode`, `plugin:dev:opencode` and `plugin:dev:cleanup` (see "Trying the mod" above; `--help` lists the options). It finds `git` through `scripts/git-bin.mjs`, as the other plugin scripts do, and `cleanup` deletes only the three ignored folders below, and only when git reports them ignored.
- `dist-dev/` (a developer's stamped build), `.build-test/` (where each `npm run test:mod:<harness>` builds) and `dist-zips/` (where the release job puts the archive) are git-ignored build output. `dist/` is not: it is tracked, holds the release build, and a feature PR never changes it.
- `scripts/podium-reporter-zip.mjs` zips `dist/claudecode/` into `podium-reporter-<version>.zip`, and with `--harness opencode` zips `dist/opencode/` into `podium-opencode-<version>.zip` (#857). Each harness's version is read from its own manifest: `.claude-plugin/plugin.json`, or `package.json` for opencode. It refuses a folder with the dev stamp, except with `--dev-stamped`, which only the nightly passes (DECISIONS 84).
- `scripts/plugin-dist-check.mjs` (`npm run plugin:dist:check`) rebuilds in memory and fails unless `dist/` is exactly that build: the same
  files and bytes, nothing extra, no dev stamp, every harness at the product version. `ci.yml` runs it on a PR into `main` and on a push to
  `main`, so only a release (or a hotfix) with its final build can reach `main`. It writes nothing; to fix a failure run
  `npm run plugin:build:release` and commit `dist/` (DECISIONS 60, #983).
- `eengelking-marketplace` installs from `dist/claudecode` on `main`, with no `ref`, so a release reaches an installed copy as a new
  commit there. `release.yml` runs the check, zips the tracked `dist/` and runs `scripts/plugin-dist-compare.mjs` once for each archive,
  which fails the release if a zip differs from `dist/<harness>/` in the tag's checkout.

### The mod version bump

Do not bump the version in a feature or fix PR, including one that changes the mod (anything under
`plugin/claudecode/` or `plugin/core/` other than its tests). Add a changelog fragment and leave the
version files alone.

The version is set when a release cycle starts (DECISIONS 84). After a release merges to `main`, the first change of the next
milestone sets the next minor (a planned patch milestone, its patch number) in `plugin/claudecode/.claude-plugin/plugin.json` (and in the version file of any other harness
that has one), `VERSION` in `plugin/claudecode/hooks/register.ts`, the three `package.json` files, `plugin/opencode/package.json`
and `plugin/opencode/version.ts`, the lockfile (`npm install --package-lock-only`) and the atlas; a test checks that they match.
So a development or nightly build carries the number of the release it precedes, and committed versions are always `X.Y.Z`.

On a new minor or major, the same change also moves `max` in both entries of `REPORTER_SUPPORT` (`podium-reporter-claudecode` and
`podium-reporter-opencode`, in `server/src/fleet/compat.ts`), or the server tells every up-to-date mod it is newer than the server
supports. `RELEASE_LINES` (`server/src/fleet/releaseLines.ts`), which the brain's version window counts in (SPEC 13.7), changes as
the version table in `/podium-release` says. Raise `min` only when the server stops reading older reports correctly. SPEC 6.8 has the rule.

The maintainer decides when `development` is ready to release. A release-prep PR into `development` assembles the changelog
fragments, renames `[Unreleased]` and rebuilds `dist/`. It changes the version only when the release turns out to be a patch or a
major. Installed copies of the mod only update when the number on `main` changes. A `development` to `main` PR carries the
release, and CI (the "Mod version bump check" workflow in `.github/workflows/mod-version-check.yml`) fails it if the mod changed
and the number is the one `main` has. The maintainer tags the release after it merges. `.claude/PROJECT.md`, "Releases", says how
the bump level is chosen, and the `/podium-release` skill (`.claude/skills/podium-release/`) has the full list of files.

### The report format

The server, the UI and every reporter share one set of report types, in `plugin/core/protocol.ts` (DECISIONS 57). There is no
copy to keep in line. Keep that file free of Node imports, because the UI imports it, and put code that needs Node in another file of
`plugin/core/`. `plugin/core/` never imports a harness folder and one harness never imports the other; `server/src/plugin.test.ts` fails when one does.

### Voice

Write docs and PR text like a person wrote them: say the thing plainly, no em-dashes, no marketing filler,
no formulaic constructions. Reread what you wrote once before opening the PR.

## Branching, PRs and merging

> **Open your PR against `development`, not `main`.** GitHub's default branch is `main`, so a fresh clone
> starts on `main` and the "New pull request" button proposes `main` as the base. Both are the wrong
> starting point for a change. `main` holds released code and moves only when the maintainer cuts a release.
> `development` holds unreleased work, and every change lands there first.

Every change lands on a branch, never directly on `development` or `main`, however small. If you work from a
fork, fork the repo, then branch from `development`, not from the `main` your clone starts on:

```sh
git clone https://github.com/<you>/podium.git && cd podium
git fetch origin development
git checkout -b <your-branch-name> origin/development
git config core.hooksPath scripts/hooks   # refuses a commit made on main or development
```

If you have push access, skip the fork and branch from a current `development` in the main repo
(`git checkout development && git pull`, then `git checkout -b <your-branch-name>`).

When the change is ready, open the PR with the base set to `development`:

```sh
gh pr create --base development
```

On github.com, change the "base" dropdown from `main` to `development` before you click "Create pull request".
If you opened it against `main` by mistake, use the "Edit" button next to the PR title to change the base; no
need to close it and start over. A CI check ("PR target check") fails any PR into `main` that is not a release or a hotfix from this repo, so a wrong base shows up as a red check.

Say in the PR body that it is to be squash-merged. This repo keeps one commit per PR on `development`, however
many commits your branch has. The PR template has a checklist. Put `Closes #N` in the body for the issue the PR
resolves; the maintainer closes the issue when the PR merges, because GitHub only closes issues for a PR into `main`.

Two kinds of PR go to `main`, and the maintainer opens both: a release (`development` into `main`, merged with a
regular merge commit and never squashed) and a hotfix. A hotfix is always branched from `main`. Afterward `main` is merged
back into `development` by a PR that is also merged with a merge commit, never squashed (nothing is cherry-picked); a version
that conflicts keeps `development`'s. If you think a fix cannot wait for the next release, say so on the issue instead of opening it
against `main`.

Only the maintainer merges PRs into `development` or `main`, however small the change looks. Open the PR and wait for
review.

## Filing issues

Bug reports and proposals both go through GitHub issues, and the templates ask for what is useful. Check
for an existing issue first. If you are reporting several problems with one cause, one issue is more
useful than one per symptom.

For a bug report, paste the output of `/podium` along with `podiumctl status`. Run `/podium` inside the
Claude Code or OpenCode session that shows the problem (it is a command of the session, not a shell one like `podiumctl`).
It shows the connection state, the `Versions:` line and the report counts, so we can tell whether the mod is
connected, refused (HTTP 401) or out of step with the server. It does not print your token, but check what you
paste and remove any token or other secret before posting.

A larger piece of work is filed as an epic with child issues (`/podium-epic-create`), and an agent works one through `/podium-epic-work`. A child names its epic with a `Part of: #N` line and what it depends on with `Depends on:`.

**Security problems are different.** Please do not open a public issue for a suspected vulnerability.
Follow [SECURITY.md](.github/SECURITY.md) and report it privately.

By taking part you agree to follow the [Code of Conduct](.github/CODE_OF_CONDUCT.md).
