---
name: podium-db-test-loop
description: How to test Podium against its databases (SQLite, PostgreSQL, MariaDB) without a full run every time. Load this ANYTIME you do anything with the database - the contract (server/src/storage/contract*.ts), an adapter, a store method, a schema or migration, a query, a route that reads or writes the database, or any server or e2e test that runs on the databases - and before you run `npm run test:db`, `npm run test:all` or `npm run e2e:fast`. Also load it when you need to know which databases a run should use, whether the full all-database run is required before a PR, whether the maintainer may defer it, or what to do when a step fails.
---

# Testing against the databases

This is the one place that decides which databases each run uses, which runs happen locally and which in CI, when the full run is required, and when the maintainer may defer it. `PROJECT.md`, `CONTRIBUTING.md`, the other skills and the agents only point here, or state the one fact of it they need; where one of them seems to say more or differ, this page wins.

A full run takes about 15 minutes and holds the machine's database lock, because it includes `test:db` (measured on 2026-12-16: the server suite on every adapter about 4, the e2e run on SQLite about 8; it was about 30 while the e2e run also covered PostgreSQL and MariaDB). Most of what you change can be proved faster, so the loop spends the cheap runs first and the full run once, at the end. Steps 1 and 2 are for development. Step 3 is the gate, run once before the PR. When step 3 does not apply to a change, its gate is the checks for where it sits (see step 3).

## At a glance

| You changed | Step 1: the changed test (server: every database; e2e: every database only for storage and database routes, else SQLite) | Step 2: the whole suite, one database | Step 3: the gate before the PR |
|---|---|---|---|
| A spec only, no code | the spec | the whole e2e run on SQLite, which is also its gate | not required |
| A server test outside storage, no database behavior | `test:db -- <file>` | `npm run test:db` on every adapter, which is its gate | not required |
| A case in `contract*.ts` (not a helper) | the case | SQLite | required |
| One adapter's code (a query, schema or migration) | the changed test | that adapter | required |
| Shared code (`contractSame.ts`, `types.ts`, a route that reads or writes the database, anything every adapter uses) | the changed test | skipped | required |
| `plugin/`, docs or frontend only | e2e on SQLite only; no `test:db` | e2e on SQLite only; no `test:db` | not required; `PROJECT.md` and `/podium-pr-workflow` name its checks |

## Step 1: the changed test (server on every database, e2e as below)

- Server: `npm run test:db -- -- <file> -t "<case title>"`. It runs every adapter, SQLite included, and takes seconds.
- e2e, when the change touches `server/src/storage/` (the contract, an adapter, a store method, the schema, a migration) or a route that reads or writes the database: only the specs that cover the changed item, on every database: `npm run e2e:fast -- --db "$(node scripts/db-adapters.mjs kinds --e2e)" --shards 1 -- --spec <file>`. About 2 minutes for one spec per database. Add the neighbour specs when unsure. This is never the whole suite on three databases.
- e2e, for any other change: the same command with `--db sqlite`.

When the change has no test of its own (an adapter query, for example), run the tests that cover it. Repeat until it passes. A contract case must pass on every adapter before you go on, and is never skipped or loosened for one: a difference between adapters is exactly what the contract exists to find.

## Step 2: the whole suite, on one database

Pick the database by what changed:

- **Only a case or a spec changed** (not a helper such as `contractSame.ts`, which is shared code): SQLite. The contract is the same for every adapter, and the cases you did not touch did not change.
- **One adapter's code changed:** that adapter, `--db <kind>`.
- **Shared code changed:** skip to step 3.

Commands: `npm run test:db -- --db <kind>` (about 5 to 6 minutes) and, only when step 3 does not apply to the change (a spec), `npm run e2e:fast -- --db <kind>` (about 9 minutes). That e2e run is then the whole e2e run and its gate. When step 3 applies, skip the whole e2e run here: the one inside `test:all` is the whole e2e run.

This run is a canary. A red result on one database means go back to step 1 for the failing test on all of them. A green one says nothing about the other databases.

## Step 3: the gate, the server suite on every database and e2e on SQLite

- **Required for** a change to storage, the contract, an adapter, a route that reads or writes the database, or database behavior. Any other change keeps the checks for where it sits (`/podium-pr-workflow`) and its PR body says what ran: a change under `server/` still runs `npm run test:db` on every adapter, and a spec runs the whole e2e run in "The whole e2e run" below.
- **What:** `npm run test:all`, about 15 minutes, one run: the server suite on every adapter (`test:db`) and the whole e2e run on SQLite, with the other suites. The e2e run on PostgreSQL and MariaDB is not part of it: the nightly runs it on `development`, and the `E2E` workflow runs it on a PR into `main` (DECISIONS 93; "The whole e2e run" below).
- **Where and when:** locally, in the worktree of the branch that carries the change, before the PR is opened. Never on `development` after the merge, because it would only report a failure and could no longer stop it.
- **PR body:** it holds the `TEST ALL RESULT:` line, which must not be LIMITED. A run narrowed with `--db` or `--suite`, or with a suite NOT RUN, is never the gate, because it hides an adapter or a suite. With no `--db`, the line says e2e ran here on SQLite and where it runs on the other databases (the text is in `scripts/test-all.mjs`): that is the gate, not a LIMITED run. On a PR into `development` the `E2E` check runs the suite on SQLite too, and the PR is not ready until it has passed (`/podium-pr-workflow`, after the PR is open).
- **The e2e inside it:** `test:all` runs e2e on SQLite, so it is the whole local e2e run and counts as one of the at most two whole runs. The e2e keeper and `/podium-e2e-update` stop after the focused runs and leave the whole run to it.

### Deferring step 3 for a batch

The maintainer may defer step 3 for a batch of PRs (an issue worked as several PRs) and says so in the session. It is the maintainer's call because it trades a later failure for a shorter wait now. An agent never defers it on its own, and never says "all databases passed" before the run.

- Every PR before the last one says LIMITED, names what ran and on which databases, and says where and when the full run happens. The last PR carries the full `TEST ALL RESULT:` line.
- **A sequential batch:** the full run happens in the worktree of the last PR, once the earlier PRs have merged into its base and the branch has that base merged in, before that PR is opened, and so before any issue of the batch closes.
- **A parallel batch (an integration branch):** the orchestrator runs step 3 once, in the integration branch's worktree, before the batch-final PR. A sub-agent's PR into the integration branch runs steps 1 and 2 and says LIMITED and that step 3 runs on the integration branch before the batch-final PR. The CI `E2E` run does not run on a PR into the integration branch either; it runs on the batch-final PR.

## The whole e2e run

Which databases the whole e2e run uses (DECISIONS 93, which replaces the maintainer's decision on #1620):

- **Locally, SQLite, for every change.** That is the default of `npm run e2e:fast` (no `--db` needed), and the e2e inside `test:all` when step 3 applies. A spec alone, with no code change, is the same. The focused runs of step 1 are the only place the other databases come in locally, and only for the specs of a change to storage or a database route.
- **On a PR into `development`, CI runs the whole suite on SQLite only.** The `E2E` workflow (`.github/workflows/e2e.yml`) runs it when the PR changes an app, mod or e2e file, or `e2e.yml` (the `changes` job's list). Its `E2E summary` check is part of the gate: watch it with the other checks, and treat a failure like a failure of a local run ("When a step fails" below; `docs/e2e/COVERAGE.md`, "Read a CI failure").
- **PostgreSQL and MariaDB, in CI, on the nightly and on a PR into `main`.** The nightly on `development` runs the whole suite on every database (`nightly.yml` calls `e2e.yml`, and its result includes it), so it is the e2e gate for those two. A PR into `main` (a release or a hotfix) runs it too. There is no run on a push to `main`. A fault only PostgreSQL or MariaDB shows in a browser is found the morning after the merge, not on its PR; the server tests on every adapter still run on every PR.
- **Every registered database locally for the whole suite is an option, never a step:** only when the person asks, or to reproduce a nightly failure: `npm run e2e:fast -- --db "$(node scripts/db-adapters.mjs kinds --e2e)"` (the registered kinds, never named from memory), or one database with `--db <kind>`. It takes about 30 minutes. In `test:all`, `--db` with every kind runs e2e on all of them and is not LIMITED.
- **CI variables.** The repository variables `E2E_SHARDS` and `E2E_DATABASES_AT_ONCE` (2 and 2) now size only the multi-database runs (the nightly and a PR into `main`). `E2E_PR_SHARDS` (code default 2) sizes the SQLite run on a PR into `development`. The maintainer changes variables, never an agent. They are described in `docs/e2e/COVERAGE.md`.
- Leave `--shards N` off unless there is a reason: `e2e:fast` follows the machine and the number of databases (at most 3).

## When a step fails

1. Run the failing test alone, on the database it failed on, with nothing changed (the step 1 command with that `--db`).
2. **It passes alone and everything else in the run passed:** a flaky test. Log it under "The whole pass and a flaky test" in `PROJECT.md`. Never add a retry, skip or weaker assertion, because that hides the failure.
3. **It fails alone, or it covers code you changed:** a real failure. Fix it, then go back to step 1.
4. After a fix at step 3, run the fixed test alone and then the gate again. A change has at most two whole e2e runs, because each takes 10 to 20 minutes or more (and holds the lock when it includes a database server), and a third needs the maintainer's permission.
5. **A real failure only the CI `E2E` run shows** (on the PR, or in the nightly on one database) is fixed on the branch, the fixed spec is run alone on that database (the step 1 command with that `--db`), and the push runs CI again. It needs no new local gate, and neither the CI run nor that push counts against the two whole e2e runs.
6. **One failing spec in the nightly** is rerun alone on its database by the workflow. If it passes alone the nightly stays green with a warning and a step-summary line, and the orchestrator files or finds the `flaky-test` issue before other work (`PROJECT.md`, "Check the nightly"). A run like that shows `conclusion: success` in `gh run list`, so a success is not enough: list the run's artifacts with `gh api "repos/{owner}/{repo}/actions/runs/<id>/artifacts" --jq '.artifacts[].name'` (a read, and allowed). An artifact named `e2e-flaky-spec` means a flaky spec passed alone in that run. When the nightly was skipped because the commit was already tested (the `tip` job), the marker, if any, is on the run that made the newest nightly tag, so check that run. It holds the spec, the database and the tail of the failing log, which is what the `flaky-test` issue needs. This is the one place that rule is written; `PROJECT.md` and DECISIONS 93 point here. Two or more failing specs, a failed rerun or a failure outside e2e is a real failure.

## Rules that stay

- Never use `--db` or `PODIUM_TEST_ONLY` to get past a "not set" error for an adapter. `--db` narrows a run on purpose only in step 2, in a re-run of one failing test alone, and in an e2e run the change scopes ("The whole e2e run" above).
- A run that uses a database server takes the machine's database lock, so two heavy runs do not fight over the same containers. That is `npm run test:db`, `npm run test:all` (it includes `test:db`) and an e2e run with `--db` naming PostgreSQL or MariaDB. An e2e run on SQLite alone (`e2e:fast`, `e2e`, `e2e-all.sh` or `e2e-up.sh` with SQLite, a focused `--spec` run included) starts no database container and takes no lock, so several can run at once (DECISIONS 93), with one limit: the e2e image tag is per worktree and each run rebuilds it, so run one SQLite e2e run per worktree at a time (runs from different worktrees are fine). Nobody has measured two SQLite e2e runs side by side on this machine, so on the first runs watch the machine's load and report it. For a run that takes the lock, say how long it will take before you wait on it, and never kill the holder or set `PODIUM_DB_LOCK=off`.
- **Run each one so the console shows its output** (`PROJECT.md`, "A long command's output reaches the console"). A run here that takes the database lock can wait behind another run, so the foreground limit of 10 minutes can run out while it waits (an e2e run on SQLite alone does not wait). A focused run (step 1, seconds to 2 minutes once it has the lock, if it takes one) is a foreground command with the Bash tool's `timeout` at its maximum; if that times out, report it and start the run again in the background. The whole `npm run test:db` (about 5 to 6 minutes), `npm run test:all` and the whole `npm run e2e:fast` run in the background, once, with literal paths in the scratchpad folder written into the command (a shell variable does not survive from one Bash call to the next, and an empty `tee` target fails the run under `pipefail`): `set -o pipefail; npm run test:db -- --out <scratchpad>/out 2>&1 | tee <scratchpad>/<name>.log`, and the same with `npm run test:all` or `npm run e2e:fast` in place of `npm run test:db`. Never `> <log>`: the harness then captures nothing, and the Activity panel shows none of the output. The result line (`DB TEST RESULT:`, `TEST ALL RESULT:`, `E2E RESULT:`) is read from the log, and the agent does not end its turn before the command exits. To stop a run, stop the background task the harness named, never only the `tee`.
- Remove the containers, volumes, images and orphaned layers your runs left (`PROJECT.md`, "Leave no e2e or test leftovers").
