---
name: podium-db-test-loop
description: How to test Podium against its databases (SQLite, PostgreSQL, MariaDB) without a full run every time. Load this ANYTIME you do anything with the database - the contract (server/src/storage/contract*.ts), an adapter, a store method, a schema or migration, a query, a route that reads or writes the database, or any server or e2e test that runs on the databases - and before you run `npm run test:db`, `npm run test:all` or `npm run e2e:fast`. Also load it when you need to know which databases a run should use, whether the full all-database run is required before a PR, whether the maintainer may defer it, or what to do when a step fails.
---

# Testing against the databases

This is the one place that decides which databases each run uses, which runs happen locally and which in CI, when the full run is required, and when the maintainer may defer it. `PROJECT.md`, `CONTRIBUTING.md`, the other skills and the agents only point here, or state the one fact of it they need; where one of them seems to say more or differ, this page wins.

A full run takes about 20 minutes and holds the machine's database lock (an estimate from its parts: the server suite on every adapter about 7, the e2e run on SQLite about 9; it was about 30 while the e2e run also covered PostgreSQL and MariaDB). Most of what you change can be proved faster, so the loop spends the cheap runs first and the full run once, at the end. Steps 1 and 2 are for development. Step 3 is the gate, run once before the PR. When step 3 does not apply to a change, its gate is the checks for where it sits (see step 3).

## At a glance

| You changed | Step 1: the changed test, every database | Step 2: the whole suite, one database | Step 3: the gate before the PR |
|---|---|---|---|
| A spec only, no code | the spec | the whole e2e run on SQLite, which is also its gate | not required |
| A server test outside storage, no database behavior | `test:db -- <file>` | `npm run test:db` on every adapter, which is its gate | not required |
| A case in `contract*.ts` (not a helper) | the case | SQLite | required |
| One adapter's code (a query, schema or migration) | the changed test | that adapter | required |
| Shared code (`contractSame.ts`, `types.ts`, a route that reads or writes the database, anything every adapter uses) | the changed test | skipped | required |
| `plugin/`, docs or frontend only | no database run | no database run | not required; `PROJECT.md` and `/podium-pr-workflow` name its checks |

## Step 1: the changed test, on every database

- Server: `npm run test:db -- -- <file> -t "<case title>"`. It runs every adapter, SQLite included, and takes seconds.
- e2e: `npm run e2e:fast -- --db "$(node scripts/db-adapters.mjs kinds e2e)" --shards 1 -- --spec <file>`. About 2 minutes for one spec. Add the neighbour specs when unsure.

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
- **What:** `npm run test:all`, about 20 minutes, one run: the server suite on every adapter (`test:db`) and the whole e2e run on SQLite, with the other suites. The e2e run on PostgreSQL and MariaDB is not part of it: the `E2E` workflow runs it in CI on the PR into `development` (#1620; "The whole e2e run" below).
- **Where and when:** locally, in the worktree of the branch that carries the change, before the PR is opened. Never on `development` after the merge, because it would only report a failure and could no longer stop it.
- **PR body:** it holds the `TEST ALL RESULT:` line, which must not be LIMITED. A run narrowed with `--db` or `--suite`, or with a suite NOT RUN, is never the gate, because it hides an adapter or a suite. With no `--db`, the line ends `(e2e ran here on SQLite; on PostgreSQL and MariaDB it runs in CI on the pull request)`: that is the gate, not a LIMITED run. The PR is not ready until the `E2E` check on it has passed too (`/podium-pr-workflow`, after the PR is open).
- **The e2e inside it:** `test:all` runs e2e on SQLite, so it is the whole local e2e run and counts as one of the at most two whole runs. The e2e keeper and `/podium-e2e-update` stop after the focused runs and leave the whole run to it.

### Deferring step 3 for a batch

The maintainer may defer step 3 for a batch of PRs (an issue worked as several PRs) and says so in the session. It is the maintainer's call because it trades a later failure for a shorter wait now. An agent never defers it on its own, and never says "all databases passed" before the run.

- Every PR before the last one says LIMITED, names what ran and on which databases, and says where and when the full run happens. The last PR carries the full `TEST ALL RESULT:` line.
- **A sequential batch:** the full run happens in the worktree of the last PR, once the earlier PRs have merged into its base and the branch has that base merged in, before that PR is opened, and so before any issue of the batch closes.
- **A parallel batch (an integration branch):** the orchestrator runs step 3 once, in the integration branch's worktree, before the batch-final PR. A sub-agent's PR into the integration branch runs steps 1 and 2 and says LIMITED and that step 3 runs on the integration branch before the batch-final PR. The CI `E2E` run does not run on a PR into the integration branch either; it runs on the batch-final PR.

## The whole e2e run

Which databases the whole e2e run uses (the maintainer's decision on #1620):

- **Locally, SQLite, for every change.** That is the default of `npm run e2e:fast` (no `--db` needed), and the e2e inside `test:all` when step 3 applies. A spec alone, with no code change, is the same.
- **PostgreSQL and MariaDB, in CI.** The `E2E` workflow (`.github/workflows/e2e.yml`) runs the whole suite on every database it lists on each PR into `development` that changes an app, mod, e2e or workflow file (the `changes` job's list, which also counts `scripts/db-adapters.mjs`, the `Containerfile` and the package files), and on every PR into `main`. So a failure only one database shows is found on the PR that caused it. Its `E2E summary` check on the PR is part of the gate: watch it with the other checks, and treat a failure there like a failure of a local run ("When a step fails" below, on the database CI names; `docs/e2e/COVERAGE.md`, "Read a CI failure").
- **Every registered database locally, only when asked or to reproduce a CI failure:** `npm run e2e:fast -- --db "$(node scripts/db-adapters.mjs kinds e2e)"`, or one with `--db <kind>`. In `test:all`, `--db` with every kind runs e2e on all of them and is not LIMITED.
- The registered kinds are the table in `scripts/db-adapters.mjs` (`node scripts/db-adapters.mjs kinds`); never name one from memory. Leave `--shards N` off unless there is a reason: `e2e:fast` follows the machine and the number of databases (at most 3).

## When a step fails

1. Run the failing test alone, on the database it failed on, with nothing changed (the step 1 command with that `--db`).
2. **It passes alone and everything else in the run passed:** a flaky test. Log it under "The whole pass and a flaky test" in `PROJECT.md`. Never add a retry, skip or weaker assertion, because that hides the failure.
3. **It fails alone, or it covers code you changed:** a real failure. Fix it, then go back to step 1.
4. After a fix at step 3, run the fixed test alone and then the gate again. A change has at most two whole e2e runs, because each holds the lock for 10 to 20 minutes or more, and a third needs the maintainer's permission.
5. **A real failure only the CI `E2E` run shows** (steps 1 to 3, on the database CI names) is fixed on the branch, the fixed spec is run alone on that database (the step 1 command with that `--db`), and the push runs CI again. It needs no new local gate, and neither the CI run nor that push counts against the two whole e2e runs.

## Rules that stay

- Never use `--db` or `PODIUM_TEST_ONLY` to get past a "not set" error for an adapter. `--db` narrows a run on purpose only in step 2, in a re-run of one failing test alone, and in an e2e run the change scopes ("The whole e2e run" above).
- Every run takes the machine's database lock, so two heavy runs do not fight over the same containers. Say how long it will take before you wait on it, and never kill the holder or set `PODIUM_DB_LOCK=off`.
- **Run each one so the console shows its output** (`PROJECT.md`, "A long command's output reaches the console"). Every run here takes the database lock and can wait behind another run, so the foreground limit of 10 minutes can run out while it waits. A focused run (step 1, seconds to 2 minutes once it has the lock) is a foreground command with the Bash tool's `timeout` at its maximum; if that times out, report it and start the run again in the background. The whole `npm run test:db` (about 5 to 6 minutes), `npm run test:all` and the whole `npm run e2e:fast` run in the background, once, with literal paths in the scratchpad folder written into the command (a shell variable does not survive from one Bash call to the next, and an empty `tee` target fails the run under `pipefail`): `set -o pipefail; npm run test:db -- --out <scratchpad>/out 2>&1 | tee <scratchpad>/<name>.log`, and the same with `npm run test:all` or `npm run e2e:fast` in place of `npm run test:db`. Never `> <log>`: the harness then captures nothing, and the Activity panel shows none of the output. The result line (`DB TEST RESULT:`, `TEST ALL RESULT:`, `E2E RESULT:`) is read from the log, and the agent does not end its turn before the command exits. To stop a run, stop the background task the harness named, never only the `tee`.
- Remove the containers, volumes, images and orphaned layers your runs left (`PROJECT.md`, "Leave no e2e or test leftovers").
