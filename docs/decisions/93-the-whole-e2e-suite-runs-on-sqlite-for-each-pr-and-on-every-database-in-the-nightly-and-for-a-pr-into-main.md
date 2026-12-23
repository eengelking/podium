---
title: "93. The whole e2e suite runs on SQLite for each PR and on every database in the nightly and on a PR into main"
description: "A PR into development runs e2e on SQLite only; PostgreSQL and MariaDB get it nightly and on a PR into main, so a database-only fault shows a day later."
group: "Project internals"
number: 93
date: "2026-12-19"
status: "accepted"
order: 93
---

# 93. The whole e2e suite runs on SQLite for each PR and on every database in the nightly and on a PR into main

*Decided with the maintainer on 2026-12-19, after a second opinion. It supersedes the decision of #1620 (the whole e2e suite on all three databases on every PR into `development`) and amends [DECISIONS 49](49-end-to-end-tests-run-cypress-from-an-e2e-folder-against-the-built.md).*

## Context

#1620 put the e2e suite on PostgreSQL and MariaDB on every PR into `development`, so a fault only one database shows was found on the PR that caused it. The cost showed up in the queue. The e2e jobs run on one self-hosted host, one at a time, and a PR waited 45 to 71 minutes for its turn. A three-database run takes about 29 minutes once it has the host. The protections that keep the host from being overloaded (one job at a time, a CPU limit on each container, shard counts set by variables) stay as they are, so the only way to shorten the wait was to run less in each PR.

## Decision

1. A PR into `development`, and the normal local procedure (`npm run test:all`, `npm run e2e:fast`), run the whole e2e suite on SQLite only. The contract and server tests still run on every adapter on every PR.
2. A local change to `server/src/storage/` (the contract, an adapter, a store method, the schema, a migration) or to a route that reads or writes the database runs only the specs that cover the changed item, on all three databases, as step 1 of `/podium-db-test-loop`. Any other change runs on SQLite only. The whole suite on all three databases stays available locally as an optional one-off and is never a normal step.
3. The whole suite on all three databases runs in CI in two places: the nightly on `development` (`nightly.yml` calls `e2e.yml`, and the nightly's own result includes it, so it is the e2e gate for PostgreSQL and MariaDB), and every PR into `main` (a release or a hotfix). There is no run on a push to `main`, because every change reaches `main` through a PR that already ran it.
4. A failing nightly still stops new work, with one change: when exactly one e2e spec fails, it is rerun alone on its database, and if it passes alone the nightly stays green with a warning and a step-summary line. The orchestrator then files or finds the `flaky-test` issue before other work. Because that run reports `success`, the orchestrator finds it by the `e2e-flaky-spec` artifact on the run (how to list it is in `/podium-db-test-loop`, "When a step fails", item 6). Two or more failing specs, a failed rerun, or a failure outside e2e stops work as before. No retries setting is added.
5. The release gate asks for the latest nightly to be green on the tip of `development` and for the release PR's own `E2E` run on all three databases to pass, in place of a local three-database run.
6. The repository variables `E2E_SHARDS` and `E2E_DATABASES_AT_ONCE` size only the multi-database runs. A new variable, `E2E_PR_SHARDS` (code default 2), sizes the SQLite run on a PR into `development`.

7. The machine's local database lock (`scripts/db-lock.sh`, #1284) is taken only by a run that includes a database server. An e2e run on SQLite alone (`e2e:fast`, `e2e`, `e2e-all.sh` or `e2e-up.sh` with SQLite, a focused `--spec` run included) takes no lock, so several can run at once. `npm run test:db`, `npm run test:all` (which includes `test:db`) and any run with `--db` naming PostgreSQL or MariaDB keep it, and the rule never to kill the holder or set `PODIUM_DB_LOCK=off` stays for them. The lock was added in #1284 because heavy jobs at once slowed each other until timing-sensitive tests failed for reasons that had nothing to do with the code, and its own header named e2e runs, with their servers and Chrome, among those jobs, not only the database containers. The maintainer's judgement is that an e2e run on SQLite alone, which starts no database container, does not need it. The risk this leaves is not measured and is accepted for now: a SQLite e2e run's servers and Chromes beside `test:db`, whose timing guards are sensitive to load, and `e2e:fast` sizing its shards from the whole machine, so two runs side by side can oversubscribe memory. One thing is kept apart that the lock used to keep apart: the e2e image tag is per checkout (a checksum of the worktree's path) and each `e2e-all.sh` run builds it, so two SQLite e2e runs from the same worktree at once can race on that image. Run one SQLite e2e run per worktree at a time; runs from different worktrees have different tags and are fine. The first runs watch the machine's load and report it. Whether `test:db` should wait for running SQLite e2e runs is an open question and is not decided here.

## Why

The wait was the cost, and a PR into `development` is not the release gate. The release PR still runs all three databases before anything reaches `main`, and the nightly runs them on `development` every day. The server contract tests, which run on every adapter on every PR, are where a difference between databases is meant to show first, so most database faults are still caught on the PR.

## Alternatives

- Keep #1620 and add a second self-hosted host. Rejected for now: it adds a machine to keep for a wait that most PRs can skip.
- Run all three databases only when a PR touches storage. Rejected: the focused local run of item 2 already covers that case without a second whole run in CI.

## Cost

A browser fault that only PostgreSQL or MariaDB shows is found the morning after the merge, in the nightly, and not on its PR. It then stops new work until it is fixed or shown to be a single flaky spec. The server contract tests still catch database differences on every PR, and the release PR cannot merge without a three-database run.

<!-- nav:start -->
---

Previous: [92. podiumctl can run the database a person chooses, in a container beside Podium, with durability kept on (#1624)](92-podiumctl-can-run-the-database-a-person-chooses-in-a-container-beside-podium-with-durability-kept-on.md) · Up: [Decisions](README.md) · Next: [94. A flag can be cleared with a reason by its flagger or a maintainer, and "Not relevant" is a fourth down vote](94-a-flag-can-be-cleared-with-a-reason-by-its-flagger-or-a-maintainer-and-not-relevant-is-a-fourth-down-vote.md)
<!-- nav:end -->
