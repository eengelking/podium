---
name: podium-db-test-loop
description: How to test Podium against its databases (SQLite, PostgreSQL, MariaDB) without a full run every time. Load this ANYTIME you do anything with the database - the contract (server/src/storage/contract*.ts), an adapter, a store method, a schema or migration, a query, a route that reads or writes the database, or any server or e2e test that runs on the databases - and before you run `npm run test:db`, `npm run test:all` or `npm run e2e:fast`. It gives the three steps, which database step 2 runs on, and what to do when a step fails.
---

# Testing against the databases

This is the one place that says which databases each run uses, when the full run on every database is required, and when the maintainer may defer it. `PROJECT.md`, `CONTRIBUTING.md` and the other skills point here and do not restate it.

Three steps. Steps 1 and 2 are for development. Step 3 is the gate, run once before the PR. When step 3 does not apply to a change, its gate is the checks for where it sits (the end of step 3).

| Step | What runs | On which databases |
|---|---|---|
| 1. The changed test | Only the test or spec you added, changed or removed | Every database |
| 2. The whole suite | The whole server suite or the whole e2e suite | One database, picked by what changed |
| 3. The gate | `npm run test:all`, locally, once | Every database |

## Step 1: the changed test, on every database

- Server: `npm run test:db -- -- <file> -t "<case title>"`. It runs every adapter, SQLite included, and takes seconds.
- e2e: `npm run e2e:fast -- --db "sqlite postgres mariadb" --shards 1 -- --spec <file>`. About 2 minutes for one spec. Add the neighbour specs when unsure.

Repeat until it passes. A contract case must pass on every adapter before you go on, and is never skipped or loosened for one.

## Step 2: the whole suite, on one database

Pick the database by what changed:

- **Only a case or a spec changed** (not a helper such as `contractSame.ts`, which is shared code): SQLite. The contract is the same for every adapter, and the cases you did not touch did not change.
- **One adapter's code changed** (a query, schema or migration in its folder): that adapter, `--db <kind>`.
- **Shared code changed** (a helper in `contractSame.ts`, `types.ts`, a route, anything every adapter uses): skip to step 3.

Commands: `npm run test:db -- --db <kind>` (about 7 minutes) and `npm run e2e:fast -- --db <kind>` (about 9 minutes).

This run is a canary. A red result on one database means go back to step 1 for the failing test on all of them. A green one says nothing about the other databases.

## Step 3: the gate, on every database

`npm run test:all`, about 30 minutes, for a change to storage, the contract, an adapter, a route or database behavior. One run, locally, in the worktree of the branch that carries the change, before the PR is opened (never on `development` after the merge, which would only report a failure and could no longer stop it). The PR body holds its `TEST ALL RESULT:` line, which must not be LIMITED. A change that touches none of those keeps the checks for where it sits (`/podium-pr-workflow`), and its PR body says what ran: a change under `server/` still runs `npm run test:db` on every adapter, and a spec runs the whole e2e run in "The whole e2e run: which databases" below. When step 3 applies, the e2e inside `test:all` is the whole e2e run, so it counts as one of the at most two whole runs, and the e2e keeper and `/podium-e2e-update` stop after the focused runs and leave the whole run to it. A run narrowed with `--db` or `--suite`, or one with a suite NOT RUN, is never the gate.

**The maintainer may defer step 3 for a batch of PRs** (an issue worked as several PRs, for example), and says so in the session. Then each PR body says LIMITED, names what ran and on which databases, and says where and when the full run happens, and that run still happens, in the worktree of the batch's last PR, once the earlier PRs have merged into its base and the branch has that base merged in, before that PR is opened, and so before the issue closes. An agent never defers it on its own, and never claims "all databases passed" before it has run. In a parallel batch (an integration branch), the orchestrator runs step 3 once, in the integration branch's worktree, before the batch-final PR, and a sub-agent's PR into the integration branch runs steps 1 and 2 and says LIMITED and that step 3 runs on the integration branch before the batch-final PR.

## The whole e2e run: which databases

- A change that touches no storage, contract, adapter, route or database behavior: SQLite, the default of `npm run e2e:fast` (no `--db` needed).
- A spec alone, with no code change, follows the first bullet, even when it asserts behavior that comes from storage.
- One specific database needs testing: `--db <kind>`.
- A change to storage, a route or database behavior, or a request for the whole check: every registered database, so a failure only one database shows is found before the release PR and not at it. When step 3 applies, that is the e2e inside `test:all`.
- The registered kinds are the table in `scripts/db-adapters.mjs` (`node scripts/db-adapters.mjs kinds`); never name one from memory. Leave `--shards N` off unless there is a reason: `e2e:fast` follows the machine and the number of databases (at most 3).

## When a step fails

1. Run the failing test alone, on the database it failed on, with nothing changed (the step 1 command with that `--db`).
2. **It passes alone and everything else in the run passed:** a flaky test. Log it under "The whole pass and a flaky test" in `PROJECT.md`. Never add a retry, skip or weaker assertion.
3. **It fails alone, or it covers code you changed:** a real failure. Fix it, then go back to step 1.
4. After a fix at step 3, run the fixed test alone and then the gate again. A change has at most two whole e2e runs, and a third needs the maintainer's permission.

## Rules that stay

- Never use `--db` or `PODIUM_TEST_ONLY` to get past a "not set" error for an adapter. `--db` narrows a run on purpose only in step 2, in a re-run of one failing test alone, and in an e2e run the change scopes ("The whole e2e run: which databases" below).
- Every run takes the machine's database lock. Say how long it will take before you wait on it, and never kill the holder or set `PODIUM_DB_LOCK=off`.
- Remove the containers, volumes and images your runs left (`PROJECT.md`, "Leave no e2e or test leftovers").
