---
title: "5.4 Engine calls the reporter uses (Verified)"
description: "The engine calls the reporter makes, what each returns, and what the reporter uses it for."
group: "Reference"
section: "5.4"
order: 4
---

# 5.4 Engine calls the reporter uses (Verified)

All calls are async unless noted. Read each one's doc comment in the types file before first use.

| Call | Returns / does | Reporter's use |
|---|---|---|
| `$.session.id()` | session id (transcript file name) | Primary key. Re-read on every flush to detect a `/clear`. |
| `$.session.cwd()`, `$.session.root()` | absolute dirs | Name, project path. `root()` follows `/cd` and worktree moves. |
| `$.session.model()` | main loop model as `/model` shows it | Orchestrator model. |
| `$.session.repo()` | `{ root, remote, internal, name } \| null` | Repository name (`name` may be null; fall back to the remote's `owner/name` parsed from `remote`, else directory name). |
| `$.session.usage(args?)` | `{ startedAt, context: { tokens?, window, percent? }, rateLimits, cost?: { usd } }` | Main-loop context, **real session cost**, start time, rate limits. Plain call is free. `context.window` is the model's maximum, so the flush also passes `breakdown: 'summary'` (estimated on the machine, no request sent) for `context.breakdown.rawMaxTokens`, the window Claude Code compacts at, at most once a heartbeat and after a command (#1561). Never pass `'full'`: it sends token-count requests. |
| `$.session.surfaces()` | the clients attached to the session (`terminal`, `desktop`, `vscode`, `mobile`); empty in a plain `-p` run and for a background job nobody has attached to | `attached` is `surfaces().length > 0`, or true when the session started on the `desktop` surface or a `desktop` client has been on the roster, because the desktop app attaches only the session on screen and keeps the others open in its sidebar; such a session stops being attached when it ends (#594). Read on every flush; a failed read leaves `attached` as it was (null at first). A non-interactive `-p` run therefore reads as nobody attached. |
| `$.session.turns()`, `$.session.version()`, `$.session.messages()` | counts, engine version, transcript | `version()` goes in the report for debugging. **Never call `messages()` for reporting** (privacy, cost). |
| `$.agent.list()` | `AgentInfo[]`: `{ id, teammateId?, description, type, status, parentId?, spawnedBy?, name? }`, `status` ∈ `pending` `running` `waiting` `idle` `completed` `failed` `killed` | Reconcile agent existence and status on every flush. Authority for "which agents exist now". |
| `$.process.run(argv, { cwd, timeoutMs, env, stdin })` | `{ exitCode, stdout, stderr, isStdoutTruncated, isStderrTruncated }`, **no shell**, git runs with repo hooks off, default timeout 30 s | All git queries (section 5.7), and `claude agents --json` for the desktop app's session title (6.6); finding and checking `node` (5.9); and the pause between two tries for an answer while Podium is down (5.3). CLI only. |
| `$.http.fetch(url, { method, headers, body })` | `{ status, ok, headers, text }`, goes through the host, `http` or `https`. Rejects on network failure. | POST reports. Always set `Content-Type: application/json`. |
| `$.clock.now()`, `$.clock.every(ms, fn)`, `$.clock.after(ms, fn)`, `$.clock.sleep(ms, { signal })` | `every`/`after` return a handle with `cancel()` | The flusher and git poller. Start timers from `session.start`; they run until cancelled or the module reloads. Cancel in `session.end` only when the whole process is ending (see 5.8). |
| `$.store.get/set/delete/keys` | JSON key-value, per plugin, survives sessions (4 MiB cap) | The starting commit, whether the session is interactive, session display names, the machine id and the ids of deliveries already acted on. |
| `$.state` + `atom`, `read`, `update` (from `'claude-code'`) | Host-held session values with versions; redraw readers | The reporter keeps its `identity` and `chosenConfig` in it, and its settings window (`/podium config`, #1001, `configPane.tsx`) is a pane. Declared in `types/index.d.ts` and named in `plugin.json`. |
| `$.settings.read()`, `$.env.get(NAME)` | merged settings; env var (name must be a **string literal**) | Optional: the reporter reads `CLAUDE_CONFIG_DIR` and its own `PODIUM_*` variables with `$.env.get`. |
| `$.command.register({ name, description, argumentHint?, immediate? })` | Registers a slash command | `/podium`. Serve with `on('command.run', { command: 'podium' }, …)` returning `{ text }`. Call in `session.start`. |
| `$.tool.register({ name, description, inputSchema, isDeferred? })` | Registers `mcp__podium-reporter__<name>` | Optional `plan` tool so an orchestrator can name its plan (section 6.3). Serve with `on('tool.call', { tool: 'mcp__podium-reporter__plan' }, …)` returning `{ result }`. Also the messaging tools (5.3) and the brain tools ([13.7](../13-the-brain/13-07-the-reporters-tools.md)). |
| `$.process.spawn({ argv, env })` | A long-running child, its output as a stream | The TLS helper (5.9). |
| `$.ui.status(text)`, `$.ui.toast(text)`, `$.ui.log(text, { to: 'debug' })` | Status-line entry, toast, transcript or debug-log line | Status line shows `podium vX.Y.Z ● 4 live` or `podium vX.Y.Z ○ offline`, or another state (connecting, certificate refused, a refused session owner, a server too old, a TLS problem) (the mod's own `VERSION` in every state); the host draws it as `⚠ podium-reporter: <text>`, which the mod does not control. `log` to `debug` only, except the terminal lines for responding (5.3), which go to the transcript. Toasts only for the first successful connect and first failure, a refused certificate or session owner, a version notice, an Admin's action on the person's content (60 s), and an owner's peer request (30 s). |
| `$.prompt.submit({ text })` | Submits a prompt as a turn of its own once the session is idle, under the plugin's name (Verified on 2.1.301, #206) | A message from Podium (5.3, "Responding"). Never awaited in the flush loop, never `asUser`. |
| `$.command.run({ command })` | Runs a slash command as if the person typed it, once the session is idle; rejects inside a hook a turn waits on (Verified on 2.1.301, #206) | `/clear` and `/compact` from Podium, from the flush timer, and no other command. |
| `$.model.complete({ model, prompt, effort?, maxTokens?, timeoutMs? })` | `{ isAnswered, text?, usage, reason? }`, never rejects over provider errors | Optional failure explanation, default **off**. It is called with `effort: 'low'`, `maxTokens: 200` and `timeoutMs: 30000`. |
| `$.fs.exists(path)`, `$.fs.read(path)`, `$.fs.write(path, text)`, `$.fs.stat(path, { resolve? })`, `$.fs.list(path)` | whether a file exists, its text, a write, its size and time, and a folder's entries | The bundled files the reporter ships (`$.plugin.root`), the machine id file, the resume window read from Claude Code's settings, `/podium context ...` files (#606) and the output files Activity shows. A missing file reads as null; a failed call degrades the field, never the report. |
| `$.plugin.root` | the folder the plugin is installed in (a value, not a call) | Where the reporter finds the files it ships. |
| `$.config.set({ key, value })` | `{ deny? }`: sets one option where Claude Code keeps the plugin's configuration | The settings window (`/podium config`, #1001) saves each control on its own through it, only from the person's own pick. A refusal says why and nothing is set. |
| `$.config.list()` | the plugin's options and their values | The settings window draws its rows from it. |
| `$.ui.open(args)`, `$.ui.focus({ requestId, key })`, `$.ui.resolve(e)` | Opens a pane (`isPlaced` says whether a surface drew it), moves the focus in it, and gives the element table of a `ui.render` | The settings window (`/podium config`, #1001). |
| `$.ui.invalidate('prompt.section' \| 'prompt.context')` | Makes the engine ask those hooks again | Memory mode ([13.12](../13-the-brain/13-12-memory-mode.md)). |
| `$.agent.register(spec)`, `$.agent.spawn(args)` | Define or start agent types | **Not used.** Listed so the implementer does not reach for them. |

`$.process`, `$.fs` and the UI nouns may be unavailable in some hosts (`-p`, SDK, desktop). Every call in the
reporter must be wrapped so that a missing capability degrades the report (null field) instead of failing it.

<!-- nav:start -->
---

Previous: [5.3 Events the reporter hooks](05-03-events-the-reporter-hooks.md) · Up: [5. The Claude Code mod API: everything the reporter needs](README.md) · Next: [5.5 Tool inputs the reporter reads (Verified)](05-05-tool-inputs-the-reporter-reads.md)
<!-- nav:end -->
