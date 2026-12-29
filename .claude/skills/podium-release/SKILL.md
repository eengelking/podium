---
name: podium-release
description: What is specific to Podium when cutting a release or a hotfix - starting a release cycle (the version bump), merging a hotfix back, the files that carry the version, the release-candidate gate for this repo, what publishing means here, and the Haiku release check. Load this alongside /eengelking:github-release when the maintainer says to release or prepare a version, when you open a release-prep, release or hotfix branch, start the next milestone after a release, when a milestone's version issue is filed or started, when you need the list of files a version bump touches, and when versions.test.ts or mod-version-check fails. Do not start a release unprompted: releasing is the maintainer's decision.
---

# Releasing Podium

The general sequence is `/eengelking:github-release`, read with its `resources/development-branch.md` (this repo has a `development` branch): the release-candidate gate, `release-prep/<version>` into `development`, the `development` to `main` release PR merged with a regular merge commit, and the tag. Do not restate them here. This skill holds only what that skill cannot know about Podium, or does differently. `PROJECT.md` holds the rules (one version for the whole product, set when a cycle starts; feature PRs never bump it; the maintainer decides on a release).

Where this repo differs from the generic skill:

- **The version is set when a cycle starts, not in release-prep** ("Starting a release cycle" below). Release-prep changes it only when the release turns out to have another number than the cycle's (a patch or a major).
- **A hotfix is always cut from `main`, and `main` is merged back into `development`.** Ignore the generic skill's two hotfix paths and its cherry-pick ("Hotfixes" below).
- **Publish is the docs site, the tracked `dist/` and the reporter archive.** There is no package registry and no container registry; users build the image with `podiumctl build`. The site deploys itself when `main` moves (`.github/workflows/docs-site.yml`), so the generic publish step has nothing to run. The reporter is published by the release PR itself: `dist/claudecode/` and `dist/opencode/` are committed on `main` and `eengelking-marketplace` points at `dist/claudecode` with no `ref` (DECISIONS 60), so merging the release PR is what makes a new version installable. Nothing else publishes it and there is no `plugin-dist` branch. There are two archives: `podium-reporter-<version>.zip` (#835), zipped from the tracked `dist/claudecode/`, and `podium-opencode-<version>.zip` (#857), zipped from `dist/opencode/` with `--harness opencode` (its manifest is `package.json`). `scripts/podium-reporter-zip.mjs` makes them and `.github/workflows/release.yml` attaches them when the `vX.Y.Z` tag is pushed. `release.yml` first runs `scripts/plugin-dist-check.mjs`, fails if the mod's version is not the tag's, and runs `scripts/plugin-dist-compare.mjs`, which fails unless each zip's files and bytes equal its `dist/<harness>/` in the tag's checkout. The nightly prerelease carries its own copy, built with the dev stamp into `dist-dev/` in its throwaway checkout, zipped with `--dev-stamped` (DECISIONS 84; a release never passes it) and never touching the tracked `dist/`, named `podium-reporter-<version>-nightly-<date>.zip` and `podium-opencode-<version>-nightly-<date>.zip`.
- **The marketplace pointer moves with the release.** The entry in `eengelking/skills` changes from `mod/podium-reporter` to `dist/claudecode` (no `ref`, no `sha`). The maintainer updates it at the moment the release PR merges, so a new install fails for seconds at most. After the merge check that `dist/claudecode/.claude-plugin/plugin.json` on `main` has the release's version and that an install from the marketplace works.
- **Tag, then release, then check the asset.** Push the tag and make the GitHub Release right after (`release.yml` waits up to 30 minutes for it). Then check the `Release asset` run is green and `gh release view vX.Y.Z --json assets` lists `podium-reporter-X.Y.Z.zip` and `podium-opencode-X.Y.Z.zip`. If it is missing, re-run the workflow from the Actions tab (`workflow_dispatch`, with the tag).
- **After the release PR merges**, check the `Docs site` run on `main` is green and the new version is in the site's menu (`/podium-docs-site`) before proposing the tag.

## The gate for this repo

The generic gate, made concrete. On the tip of `development`:

- `npm test` and `npm run build` pass (CI runs both).
- `npm run plugin:dist:check` passes on the release-prep result: `dist/` is exactly a clean build of `plugin/` at the release version (CI runs it on the PR into `main` and on the push to `main`, and a failure blocks the merge). Order matters: settle the version, then rebuild `dist/` with `npm run plugin:build:release`, then commit. Any commit that lands on `development` after that makes `dist/` stale, so redo the rebuild in the release-prep PR before opening the release PR. Never run `plugin:build:release` on a feature branch: it rewrites the tracked `dist/`; use `npm run plugin:build`, which builds into `dist-dev/`.
- `npm run standards:parity` passes: the standards must equal the app that is about to become `main` (CI runs it on a PR into `main`). If `changelog.d/` has `standards` fragments (or `[Unreleased]` has `Standards:` lines), load `/podium-standards-update` in the release-prep PR and bring `docs/standards/` in line.
- The whole end-to-end suite passed on every database, in CI, with no failure, no retry setting in a spec, and at most one flaky spec that passed alone while the rest of the run passed (the release PR body names it and its open `flaky-test` issue, per `PROJECT.md`'s "The whole pass and a flaky test"). That is two things. First, the latest nightly is green on `development`'s tip. Run `gh run list --workflow nightly.yml --limit 1 --json status,conclusion,headSha,createdAt,url` and compare `headSha` with `git rev-parse origin/development` (the nightly runs the e2e suite on all three databases, DECISIONS 93). A `success` also needs the flaky check in `/podium-db-test-loop` ("When a step fails", item 6). When the shas differ, the tip moved since that nightly, which it always does after the release-prep PR merges: ask the maintainer to dispatch a nightly on `development`. The nightly is the maintainer's to start, and an agent does not dispatch it. Second, the release PR's own `E2E` run on all three databases passed. That run is fail-fast with no automatic rerun, so a flaky spec leaves it red: run the one failed spec alone locally on that database (`npm run e2e:fast -- --db <kind> --shards 1 -- --spec <file>`) and, if it passes, the maintainer decides whether to re-run the failed job. The release PR body names the spec and its `flaky-test` issue, as the whole-pass rule says. A local `npm run e2e:fast -- --db "sqlite postgres mariadb"` is optional, a one-off to reproduce a failure, and is not asked for here. If it is run, it takes the machine's database lock (`scripts/db-lock.sh`): give a time estimate before waiting, never kill the holder, and never set `PODIUM_DB_LOCK=off`.
- `node scripts/check-deprecations.mjs --release` passes: no row of `docs/DEPRECATIONS.md` "Deprecated now" has a Removed release at or below the version being cut. Without `--release` (as in `npm test` and on `development`) an overdue removal is only a warning, so release-prep has to run it with the flag; CI runs it that way on the PR into `main` and on the push to `main`. A due removal is made in its own PR into `development` before `release-prep/<version>` is opened; it moves the row to "Removed" and adds a `removed` changelog fragment. If release-prep changes the version, run it again.
- All documentation is current, `README.md` first (#1026). Read the README top to bottom against what `[Unreleased]` and the code say now, and fix what is stale before release-prep: what the product is, which harnesses it supports and how to install each one's reporter, the quick start, the "Where to go next" list and its links. Then do the same for `docs/INTRODUCTION.md`, `docs/REPORTER.md`, `docs/SERVER.md`, the user guide, `CONTRIBUTING.md` and every other page a release entry touches. A claim that is true of one harness only (for example "Claude Code only") is stale the moment a second harness ships. `npm test` and the site build catch dead links and stale indexes, not stale statements, so this is a reading, not a command.
- The docs site builds: `node site/scripts/build.mjs` (the release PR's `Docs site` workflow runs it).
- `npm run test:all` passes with no `--suite` or `--db` and nothing NOT RUN (one `TEST ALL RESULT:` line; one flaky test that passes alone, with the rest passing, counts as a pass and is named with its issue in the release PR body, and the whole pass is not run again for it): the server suite on every adapter, the frontend, core, each harness's mod tests and typecheck, and the e2e suite on SQLite (its run on every database is the nightly plus release-PR item above), under one lock. The commands below repeat one suite.
- If the reporter (`plugin/core/` or any `plugin/<harness>/`) changed since the last release, `npm run test:core` and each harness's `test:mod:<harness>` and `typecheck:mod:<harness>` too (today `claudecode`). The harness pairs need that harness's CLI installed and cannot run in CI.

## Starting a release cycle

After a release PR has merged into `main` (and its tag is made), the first change of the next milestone sets the version, in its own branch and PR into `development`, before the milestone's other work merges. After 1.7.2 that is 1.8.0; after a patch release it is the next minor again. A patch release or hotfix does not start a cycle by itself. A patch milestone the maintainer plans (1.8.1, 1.8.2) is the exception: its cycle starts the same way, at its own patch number.

Each milestone tracks this with its first issue, filed from `resources/issue-start-cycle.md` when the milestone is planned.

1. Change every row of the version table below to the new version: the next minor's `X.Y.0`, or a patch milestone's number.
2. `npm install --package-lock-only`.
3. Grep for the old version string and look at every hit.
4. Leave `dist/` and `CHANGELOG.md` alone: `dist/` holds the last release's build until release-prep. Add no changelog fragment.
5. `npm test`, `npm run build`, `node scripts/atlas-functions.mjs --check`, and what `PROJECT.md` and `/podium-db-test-loop` require for the folders the change touches (`plugin/`, `server/` and `frontend/` all hold a version). `npm test` warns of each deprecation removal now due; each needs its removal PR before this cycle's release-prep.

## The version table

Every file that carries the version, in one commit. `scripts/versions.test.ts` fails if the versions differ.

| File | At the start of a cycle (and for a patch or major in release-prep, or in a hotfix) |
|---|---|
| `package.json`, `server/package.json`, `frontend/package.json` | `version`, all three the new number |
| `package-lock.json` | Run `npm install --package-lock-only` so its entries follow the manifests |
| `plugin/claudecode/.claude-plugin/plugin.json` (and the version file of any other harness that has one) | `version`, the same number |
| `plugin/claudecode/hooks/register.ts` | `VERSION`, equal to `plugin.json` |
| `plugin/opencode/package.json` and `plugin/opencode/version.ts` | `version` and `VERSION`, the same number (`scripts/versions.test.ts` fails if they differ from each other or from the root) |
| `docs/atlas/podium-atlas.html` | The version in the rail ("Reads from the repo at vX.Y.Z") and in the footer ("at version X.Y.Z"). The line counts under "How much is tested", the chart and its table, and the "Counted from the repository on" date, change in release-prep, when the release changed much code (`/podium-atlas-update`) |
| `server/src/fleet/releaseLines.ts` | `RELEASE_LINES`, the order the brain's version window counts in (DECISIONS 84), ends at the version's line. A new minor appends it; a major replaces the last entry; a patch release of the previous minor removes it; a patch of the current minor changes nothing; a hotfix changes nothing |
| `server/src/fleet/compat.ts` | On a new **minor or major** only: `max` in both entries of `REPORTER_SUPPORT` (`podium-reporter-claudecode` and `podium-reporter-opencode`) moves to the version's `MAJOR.MINOR.0`, or the server tells every up-to-date reporter it is newer than the server supports (SPEC 6.8; `scripts/versions.test.ts` fails for either) |

Then grep the repo for the old version string and look at every hit before assuming the table is complete. Known hits that are sample data and do not change: `docs/fixtures/report.sample.json`, the fixtures in `server/src/fleet/*.test.ts`, `docs/gotchas/`, `plugin/claudecode/hooks/scripted.ts`, the simulator's `0.1.0-sim`, and the manifest example in `docs/spec/`.

`plugin/core/` ships inside every harness, so a change only in `plugin/core/` (not in a `*.test.ts`) changes the reporter: `mod-version-check.yml` requires a `plugin.json` version different from `main`'s for it. A new harness under `plugin/` adds a row to the table above, a `REPORTER_SUPPORT` entry of its own in `compat.ts` (#852; no entry means no version warning), and a line in `scripts/versions.test.ts`'s harness list if it keeps its version somewhere other than `.claude-plugin/plugin.json` or `package.json`.

## What the release-prep PR changes

All in the same PR, never as a follow-up after the tag.

- **The version, only if it must.** A release with the cycle's number changes none. One with another number, a patch or a major (a cycle started as 1.20.0 released as 2.0.0) changes every row of the version table, then the lockfile and the grep. A patch released from `development` works the same way. Until 1.8.0 is out, no 1.7 patch is cut from `development`: 1.8 is the brain's floor, so a 1.7 fix is a hotfix from `main`.
- **The changelog.** First run `node scripts/changelog-assemble.mjs`: it appends each fragment to its subsection of `[Unreleased]` and deletes the file, so the rest of the release-prep reads the whole section (DECISIONS 67; `--check` validates the fragments without changing anything). Commit the result, then rename `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` and add a fresh empty `[Unreleased]` above it. Update the two links at the bottom (`[Unreleased]` compares `vX.Y.Z...HEAD`; `[X.Y.Z]` points at the release).
- **The atlas** line counts, date and source links (`/podium-atlas-update`), and the standards when there are `standards` entries.
- **Last, `dist/`.** `npm run plugin:build:release` (it empties `dist/` first) and commit: the built reporter that the marketplace installs. `plugin-dist-check` fails the PR into `main` if it is stale, and a commit that lands on `development` afterwards makes it stale again.

## Hotfixes

A hotfix is always cut from `main`, even when `development` matches it, and `main` is then merged back into `development`. Nothing is cherry-picked: `development` carries another version number from the start of a cycle, so a copied version bump would conflict, and a merge keeps one history.

1. Branch `hotfix/<n>-<slug>` from `origin/main` (a worktree). Write the failing test, then fix it.
2. Set the patch number in every row of the version table (`releaseLines.ts` and `compat.ts` do not change), `npm install --package-lock-only`, and add `## [X.Y.Z] - YYYY-MM-DD` to `CHANGELOG.md` with its links. A hotfix writes no fragment and never moves `[Unreleased]`.
3. `npm run plugin:build:release`, then `npm run plugin:dist:check`, and commit `dist/` in the same PR. A hotfix that changes the UI also updates `docs/standards/` (`/podium-standards-update`).
4. `npm test`, `npm run build`, `node scripts/check-deprecations.mjs --release`, and the other checks for what changed. Open the PR into `main` with `Closes #N`; the maintainer merges it, and the tag follows as for a release.
5. **Merge `main` back**, when the maintainer instructs it. Branch `hotfix/<n>-<slug>-merge-back` from `origin/development` and run `git merge --no-ff origin/main` there. Resolve like this:

| In conflict | Take |
|---|---|
| A version, in any row of the version table | `development`'s. Resolve the version lines only and keep the hotfix's other changes in the same file (`register.ts` holds code): never take a whole file with `--ours` |
| `package-lock.json` | `development`'s, then `npm install --package-lock-only` |
| `dist/` | `main`'s, the newest released build (`git rm -r -q dist && git checkout origin/main -- dist`). `development` builds `dist/` only in release-prep, so it should not conflict. If a release-prep PR has merged into `development` and its release has not happened, stop and ask |
| `CHANGELOG.md` | Both. `development`'s `[Unreleased]` stays on top, the hotfix's `[X.Y.Z]` section goes below it as it reads on `main`, then the older ones. The links at the bottom are `main`'s. Nothing from the hotfix is repeated under `[Unreleased]` or in `changelog.d/` |
| `docs/standards/` | `main`'s; release-prep brings the pages in line again |
| Anything else | Resolve it by what both changes mean, and ask when that is not clear |

6. Check that no version moved against `development` (`git diff origin/development -- package.json server/package.json frontend/package.json plugin server/src/fleet/compat.ts server/src/fleet/releaseLines.ts docs/atlas`), except `dist/` and the hotfix's own code, and run `npm test` and `npm run build`.
7. Open the PR into `development` with `Refs #N` (no `Closes`). Its body says it is to be merged with **a merge commit, never squashed**: a squash loses `main`'s commits and the next release PR conflicts. GitHub keeps the last method picked, so say that too. The maintainer merges it. Afterward `git merge-base --is-ancestor origin/main origin/development` exits 0.

## The release check

Run `/eengelking:github-release`'s `resources/release-check.md` (a fresh, non-fork Haiku subagent before the release-prep PR is opened, authority stated in its prompt). It covers the generic checks: the versions agree, the CHANGELOG section and links, the old-version grep, documented numbers, the docs build, tests and the build. Give it the version table above as "every file that carries the version", and add these Podium checks:

- the atlas still matches the code: `docs/atlas/podium-atlas.html` carries the release version, every source file it names exists, every handler registered with `on(` in `plugin/claudecode/hooks/register.ts` has a row in `docs/atlas/ATLAS.md` and every hook row there is still registered, and a number the atlas states (a default timing, a limit, a port, a count of pages or migrations) still equals the code, checked for each part an `[Unreleased]` entry touches;
- the archive matches the version: `npm run plugin:build:release` (not `npm run plugin:build`, whose dev stamp the zip script refuses), then `node scripts/podium-reporter-zip.mjs --out <tmpdir> --expect-version X.Y.Z` succeeds and names `podium-reporter-X.Y.Z.zip`, and the same with `--harness opencode` names `podium-opencode-X.Y.Z.zip` (so the tag to come will match the archives `release.yml` builds);
- `dist/` is the clean build of this release: after any version change, `npm run plugin:build:release` rebuilds it, `npm run plugin:dist:check` passes on the committed result, no built folder holds `.claude-plugin/dev-build.json`, and each harness's manifest `version` equals the root `package.json` `version` (the check fails a mismatch, so catch it here, before the release PR);
- the last entry of `RELEASE_LINES` is this release's line;
- the deprecations are honoured: `node scripts/check-deprecations.mjs --release` passes; for each row in `docs/DEPRECATIONS.md` "Deprecated now", Removed is after the release (a row that equals or precedes it must not exist); for each row in "Removed" the feature is gone from the code, `docs/` and the Admin settings, and the `[Unreleased]` or released changelog section has a `Removed` line for it; and a feature that `[Unreleased]` lists under `Deprecated` has a row on the page whose Announced is this release;
- the documentation is current (#1026): read `README.md` in full and report each statement that no longer matches the code or `[Unreleased]`, in particular anything that names one harness where Podium now supports several, an install step for a harness that has none, and a "Where to go next" link that is missing or dead; then do the same for `docs/INTRODUCTION.md`, `docs/REPORTER.md`, `docs/SERVER.md`, the user guide and `CONTRIBUTING.md`. A stale statement in any of them is a failure, and the README is named in the verdict either way;
- the docs site builds for every version (`node site/scripts/build.mjs`), and no link is broken;
- every registered adapter's unit, contract, differential and e2e runs passed on the release commit (`Test with PostgreSQL` and `Test with MariaDB 11.4` on the release PR itself, since a push to `development` skips them, and `npm test` for each adapter, which the latest nightly also ran, and the `E2E` workflow's run on every database in its list; `E2E summary` fails if one is missing or skipped), with nothing in an adapter's `known` list that the release does not allow
- the end-to-end suite passed on the tip of `development` (the latest nightly is green on that commit, checked as the gate item above says; the release PR's `E2E` run does not exist yet and is checked from the release issue), and `node scripts/e2e-map.mjs` reports the coverage map true;
- `npm run standards:parity` passes, and the standards were brought in line when `[Unreleased]` has `Standards:` lines (`git diff --stat docs/standards` is not empty then).

Fix every failure and run the agent once more; if the second run still fails, stop and ask. Run `npm test` and `npm run build` yourself too.

## Filing the release issue

The last issue of a milestone is filed from `resources/issue-release.md` (replace every `<X.Y>` and `<X.Y.0>`, label `housekeeping` and `vX.Y`, milestone `vX.Y`). The issues before it, the documentation review and the pre-release prep with its run record, are `/podium-pre-release`'s, and the prep runs before this release starts. Filing the release issue is not a decision to release: the maintainer makes that decision, and the issue waits for it.
