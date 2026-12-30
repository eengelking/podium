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

- Start only after the release before this one has merged into `main` and its tag is made. <OLD> was right when this was filed: check what `development` carries when you start.
- Merge this before any other v<X.Y> change.
- Do the steps of `podium-release`, "Starting a release cycle", in order.

## Definition of Done

- The PR is merged into `development` and every versioned file there carries <X.Y.0>.
- The checks in Validation pass, and each deprecation removal `npm test` warns of has an issue in this milestone.
- A `documentation-sync` pass has run against every commit in this issue's branch (stale, invalid, or missing doc coverage) — see the `documentation-sync` skill.

## Out of Scope

- `dist/`, the changelog and the standards, which belong to the release-prep PR.
- Any feature or fix.

## Validation

- The checks in the last step of `podium-release`, "Starting a release cycle".

## Checklist

- [ ] The previous release is merged into `main` and tagged
- [ ] The steps of `podium-release`, "Starting a release cycle", done
- [ ] Checks in Validation pass, with what could not run named in the PR
- [ ] PR merged into `development` before any other v<X.Y> change
- [ ] `documentation-sync` pass completed (Definition of Done)
