<!-- Template: the body of a release-prep PR. Copy it, replace <X.Y.0>, and fill every row.
     Results: passed (with the command's counts), fixed (with what), not run (with the reason) or failed (with the issue that tracks it).
     A step with no row was not done. A limited run says so (for example "SQLite only, PostgreSQL NOT RUN"). -->
## Release prep for <X.Y.0>

Squash-merge into `development`. The `development` to `main` release PR follows, and the tag waits for the maintainer's approval. This PR closes `#<prep issue>`.

### What changes
- <the version: "unchanged, <X.Y.0> since the cycle started", or each versioned file that moved for a patch or major>
- <the atlas date, line counts and pinned commit>
- `CHANGELOG.md`: `[Unreleased]` is now `[<X.Y.0>] - <date>`, with a fresh empty `[Unreleased]` above it and the links updated. `changelog.d/` holds only its README.
- `dist/claudecode/` and `dist/opencode/` rebuilt with `npm run plugin:build:release`.
- <`docs/standards/` regenerated with `podium-standards-update`, or "no standards fragments">

### Run record

| # | Step | Result | Counts or reason |
|---|---|---|---|
| 1 | Start: every other milestone issue closed, branched from `origin/development` | | |
| 2 | Deprecations (`node scripts/check-deprecations.mjs --release`) | | |
| 3 | Changelog assembled, `[Unreleased]` renamed and dated | | |
| 4 | Version confirmed (set when the cycle started), or changed for a patch or major with the lockfile and old-version grep | | |
| 5 | `podium-standards-check`; `podium-standards-update` if needed; `npm run standards:parity` | | |
| 6 | `podium-patterns-check` | | |
| 7 | `podium-atlas-update`; `node scripts/atlas-functions.mjs --check` and `--check-pin` | | |
| 8 | `podium-docs-site`: `node site/scripts/build.mjs` | | |
| 9 | `podium-live-test` (model and harnesses), or "no harness-contract change" | | |
| 10 | `podium-e2e-update`; latest nightly green on `development`'s tip (`gh run list --workflow nightly.yml --limit 1 --json status,conclusion,headSha,createdAt,url`, `headSha` against `git rev-parse origin/development`; when they differ, ask the maintainer for a nightly); the nightly's artifacts checked for `e2e-flaky-spec` as `/podium-db-test-loop` says ("When a step fails", item 6); `node scripts/e2e-map.mjs` | | |
| 11 | `npm run test:all` (the `TEST ALL RESULT:` line); `npm test`; `npm run build`; `npm run test:db` (each adapter, files and tests); `test:core`; each harness's `test:mod` and `typecheck:mod` | | |
| 12 | `dist/` rebuilt last; `npm run plugin:dist:check` | | |
| 13 | Archives: `scripts/podium-reporter-zip.mjs --expect-version` for each harness | | |
| 14 | Release check (fresh Haiku agent): verdict | | |
| 15 | PR trace check; `sonar analyze` on the changed files (say if `SKIPPED`) | | |

### Evidence checks (run by the main session; paste the output)

| Check | Expected | Output |
|---|---|---|
| `ls changelog.d` | `README.md` only | |
| `grep -rn "<previous release>" --exclude-dir=node_modules --exclude-dir=.git .` | only the known sample-data hits | |
| `npm run plugin:dist:check` | passes | |
| `npm test -w server -- versions` (`scripts/versions.test.ts`, every versioned file agrees) | passes | |
| `git log origin/development..HEAD --oneline` and `git log HEAD..origin/development --oneline` | the prep commits only; nothing on `development` that this branch lacks | |
| `git diff --stat origin/development -- docs/standards` | not empty when `Standards:` lines were assembled | |

### Audit
Fresh Haiku agent, report-only: <verdict, and every row it could not confirm>.

Patterns: <entries the change relies on>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
