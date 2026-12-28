<!-- Template: the version issue of a milestone, the first issue in it.
     Placeholders to replace: <X.Y> (the milestone, such as 1.9, or 1.8.2 for a patch), <X.Y.0> (the version it sets, such as
     1.9.0 or 1.8.2) and <OLD> (the version being replaced, such as 1.8.1).
     File: gh issue create --title "Start the v<X.Y> cycle: set the version to <X.Y.0>" --body-file <file> --label housekeeping --label v<X.Y> --milestone v<X.Y>
     Filing it is not authorization to start it. -->
**Type:** other
**Reference:** `podium-release`, "Starting a release cycle" and "The version table"; DECISIONS 84; `.claude/PROJECT.md` (Releases)

## Context

The first issue of milestone v<X.Y>. Every versioned file carries one number, set when a cycle starts, so that each development and nightly build says the release it precedes. This issue moves them from <OLD> to <X.Y.0>.

## Requirements

- Start only after the release of <OLD> has merged into `main` and its tag is made.
- Merge this before any other v<X.Y> code.
- Change every row of the version table to <X.Y.0>, run `npm install --package-lock-only`, then grep for <OLD> and look at every hit.
- `releaseLines.ts` and `compat.ts` change only as their rows say: a new minor or major moves them, a patch does not (a patch that drops a line from `RELEASE_LINES` is in the row too).
- Leave `dist/` and `CHANGELOG.md` alone, and add no changelog fragment.
- One PR into `development`, on its own branch.

## Definition of Done

- The PR is merged into `development` and every versioned file there carries <X.Y.0>.
- `npm test` and `npm run build` pass, and each deprecation removal `npm test` warns of has an issue in this milestone.
- A `documentation-sync` pass has run against every commit in this issue's branch (stale, invalid, or missing doc coverage) — see the `documentation-sync` skill.

## Out of Scope

- `dist/`, the changelog and the standards, which belong to the release-prep PR.
- Any feature or fix.

## Validation

- `npm test` (`scripts/versions.test.ts` fails when the versions differ)
- `npm run build`
- `node scripts/atlas-functions.mjs --check`
- A change under `plugin/` runs the reporter checks and the live test (`.claude/PROJECT.md`): the version is part of what a reporter sends.

## Checklist

- [ ] <OLD> released and tagged
- [ ] Every row of the version table says <X.Y.0>, and the lockfile follows
- [ ] Every hit for <OLD> looked at
- [ ] Checks in Validation pass, with what could not run named in the PR
- [ ] PR merged into `development` before any other v<X.Y> code
- [ ] `documentation-sync` pass completed (Definition of Done)
