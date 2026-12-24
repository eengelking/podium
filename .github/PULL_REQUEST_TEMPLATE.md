<!-- Open this PR against `development`, not `main`. Only the maintainer's release and hotfix PRs go to `main`.
     Wrong base? Use the Edit button next to the title to change it. -->

## What this changes and why

<!-- One or two sentences. Link the tracking issue if there is one. -->

## Checklist

- [ ] Targets `development` (or the batch's integration branch, for a parallel-batch sub-agent PR). Only a release or hotfix targets `main`.
- [ ] No version was changed, unless this PR starts a release cycle, is a hotfix, or is a release-prep for a patch or major.
      A version change covers every file the `podium-release` skill lists; CI (the "Mod version bump check" workflow) fails a
      PR into `main` that changes the mod and keeps `main`'s number.
- [ ] If the report format changed, the change is in `plugin/core/protocol.ts`, the one copy the server, the UI and every reporter share
      (`server/src/fleet/protocol.ts` only adds the validator and re-exports it).
- [ ] If this changes intended behavior, `docs/spec/` was updated (or the mismatch is called out here
      and the maintainer has agreed to it). Other docs describing the change are updated in the same PR.
- [ ] `npm test` and `npm run build` pass. If the mod changed, `npm run test:mod:claudecode` and `npm run typecheck:mod:claudecode`
      pass too (the Claude Code pair needs Claude Code installed, and its type check the `plugin-authoring` skill loaded first).
- [ ] If this adds, changes or removes a feature a browser can observe, the e2e specs and `docs/e2e/COVERAGE.md` changed with it and the whole e2e run passed on the databases `/podium-db-test-loop` names (say the counts), or the PR says why nothing a spec asserts changed. A change to the database also carries the `TEST ALL RESULT:` line of that skill's step 3, or says LIMITED and where and when the full run happens.
- [ ] If the UI changed, it matches its accepted mockup, and the body lists the minor drift and anything not built from the mockup (`.claude/PROJECT.md`, "UI Standards").
- [ ] Anything a user would notice has a fragment in `changelog.d/` (`<issue-or-slug>.<type>.md`). `CHANGELOG.md` itself is not edited.
- [ ] If this PR targets `development`, the body says it is to be squash-merged (a merge of `main` back after a hotfix says
      "merge commit, never squash" instead) and carries `Closes #N` for the issue
      it resolves (the issue is closed by hand after the merge, since `development` is not the default branch).
      A `development` to `main` release PR says instead that it is not to be squashed, and carries no `Closes #N`.

## Test plan

<!-- How you verified this, or why verification doesn't apply. For UI changes, say what you looked at. -->
