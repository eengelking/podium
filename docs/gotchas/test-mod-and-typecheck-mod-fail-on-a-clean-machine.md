---
title: "npm run test:mod:claudecode and npm run typecheck:mod:claudecode fail on a clean machine"
description: "Both commands need Claude Code installed and CI cannot run them; install it and run them locally when you change the mod."
group: "Project internals"
area: "Developing"
date: "2026-10-11"
status: "open"
order: 44
---

# `npm run test:mod:claudecode` and `npm run typecheck:mod:claudecode` fail on a clean machine

**You see:** Both commands fail where Claude Code is not installed.

**Why:** Both need Claude Code installed, and CI cannot run them. The type check also reads a `claude-code.d.ts` that the `plugin-authoring` skill writes into the temp folder, so where no session has loaded it the check stops with "No claude-code.d.ts found", and where an older session left one it runs against that older file.

**Do:** Install Claude Code and run them locally when you change the mod. Before `npm run typecheck:mod:claudecode`, load the `plugin-authoring` skill in the session (the Skill tool, `skill: "plugin-authoring"`; it writes no mod), then run the check again. A path to a `claude-code.d.ts` can also be passed: `npm run typecheck:mod:claudecode -- <path>`.
`npm run test:mod:claudecode` builds the plugin with its tests into `.build-test/` and runs `claude plugin test` on that, not on `plugin/claudecode` (see "The reporter will not load from plugin/claudecode").

<!-- nav:start -->
---

Previous: [A mockup of the Expand modal looks nothing like the real one, or its layout breaks](expand-modal-mockup-looks-wrong.md) · Up: [Gotchas](README.md) · Next: [A test run with claude -p cannot launch a fork](claude-p-test-run-cannot-launch-a-fork.md)
<!-- nav:end -->
