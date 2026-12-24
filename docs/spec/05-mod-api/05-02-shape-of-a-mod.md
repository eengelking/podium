---
title: "5.2 Shape of a mod (Verified)"
description: "The files a mod is made of: plugin manifest, hooks list and the register module."
group: "Reference"
section: "5.2"
order: 2
---

# 5.2 Shape of a mod (Verified)

A mod is three files plus optional extras:

- `.claude-plugin/plugin.json`: `{ "name": "podium-reporter", "version": "0.1.0", "description": "…" }`. Add `"userConfig"` for options (see 5.9) and `"types"` only if the mod keeps values in `$.state`.
- `hooks/hooks.json`: `{ "modules": ["./register.ts"] }`. Exactly one path, relative to that file.
- `hooks/register.ts`: `export const register: Register = (on, options) => { … }` with `import type { Register } from 'claude-code'`.

Rules the module must obey:

- Runs in its own sandbox: **no DOM, no Node, no `import()`**. Everything outside is reached through `$`.
- Every file the plugin imports must be `.ts`, `.tsx`, `.jsx`, `.js`, `.mjs`, `.cjs`, `.mts` or `.cts` and is an ES module. Import with `import` declarations only. Relative imports carry the `.ts` extension (`./state.ts`), as the reporter's own imports do.
- A hook is `($, e, next)`.
  - `next(e)` runs the plugins beneath and then the engine, resolving to the event's result.
  - Returning without `next` answers for yourself (never do this in the reporter except for the commands and
    tool it registers).
  - `next({ ...e, x })` rewrites.
  - The reporter observes: it calls `next(e)` and returns what it resolves to unchanged. The exceptions are
    answering for Podium ([5.3](05-03-events-the-reporter-hooks.md#responding-from-podium): with `respond` on, the hooks for an open ask may return an
    answer while `next(e)` is still pending), a message handed over mid-turn, which is added to the main loop's next
    tool result (#1264), memory mode ([13.12](../13-the-brain/13-12-memory-mode.md)), which changes the memory section, the context and a
    submitted prompt's context, and the commands and tools the reporter registers.
- A hook that throws or outlasts its budget is skipped. Wrap every reporter hook body in `try/catch`; on error, record it in a bounded in-memory error list and still `return next(e)`. For hooks where `next` may already have run, never call it twice.
- Module variables are lost on hot reload. That is fine for the reporter: rebuild state from `$.agent.list()`, `$.session.*` and `$.session.usage()` on `session.start` and on reload, and accept some lost event history.
- Reload: a reload runs `register` again and fires `session.start` again. `$.store` (across sessions) and `$.state` (the session's) survive.

Run during development:

```
npm run plugin:build                                 # writes dist-dev/claudecode/, the built plugin (stamped, git-ignored)
claude plugin validate dist-dev/claudecode               # manifest + source: lists every event hooked and every $ call made
npm run typecheck:mod:claudecode                                # type-checks plugin/claudecode and plugin/core
npm run test:mod:claudecode                                     # builds with the tests, then `claude plugin test` runs hooks/*.test.ts against the engine
claude --plugin-dir dist-dev/claudecode                  # a session with the mod loaded (rebuild after an edit)
claude --plugin-dir dist-dev/claudecode -p "…"           # headless; always loads fresh
```

<!-- nav:start -->
---

Previous: [5.1 Where the truth is](05-01-where-the-truth-is.md) · Up: [5. The Claude Code mod API: everything the reporter needs](README.md) · Next: [5.3 Events the reporter hooks](05-03-events-the-reporter-hooks.md)
<!-- nav:end -->
