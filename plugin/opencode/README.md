# plugin/opencode

The OpenCode reporter (#855). It watches OpenCode 2.x sessions and reports them to Podium, and (#858, #969) answers a permission, a question, a message and `/compact` from
Podium where the person turned that on. It also carries the activity feed, recording, peers messaging and explained failures, each behind its own consent.
What it cannot do, and why, is under "Not offered" below and in [docs/REPORTER.md](../../docs/REPORTER.md#opencode-settings); install steps are in
[docs/REPORTER.md](../../docs/REPORTER.md#install-the-opencode-reporter). Updates follow the latest release; a fixed version comes from the versioned zip. It is written in TypeScript against `@opencode/plugin`, which OpenCode supplies at runtime, and it imports the code
every reporter shares from `../core/` (report types, transport, failures, redaction, plan, git). It never imports `../claudecode/`;
`server/src/plugin.test.ts` fails if it does.

| File | What it does |
|---|---|
| `index.ts` | The plugin entry: `Plugin.define`-shaped glue. Subscribes to `ctx.event`, runs the flush timer, returns the cleanup. Keeps one `Reporter` per location on `globalThis`, because module state is not shared between plugin loads. |
| `state.ts` | Folds one bus event into a `Store`. A root session and the child sessions it launched are one `Root`: one record, one report; a child is an agent. |
| `report.ts` | A `Root` as a v2 report: the `harness` block, the capabilities and `costSource: 'harness'`. |
| `reporter.ts` | The runtime: one `Transport` per root, the flush `tick`, the idle sweep, the branch read and the bounded final flush. `handle` never waits for the network. |
| `answering.ts` | Answering from Podium, driven by the flush tick: starts a wait for each open ask, acts on the messages and commands a reply hands over, and says what the session accepts. The announcing, waiting and reporting back are `../core/respond.ts`. |
| `answer.ts` | Pure: the asks Podium is shown (redacted and cut), the reply OpenCode takes for a permission, the form answer for a question, and the label a message carries. |
| `host.ts` | The calls into OpenCode: `permission.reply`, the session prompt and compact API, and the two ways to answer a question form. |
| `bridge.ts`, `tui.ts`, `statusSlot.ts` | The TUI part. `statusSlot.ts` claims the `prompt.footer.status` slot and keeps the connection's status there (#987). The server part cannot answer a form, so it hands the answer to the TUI part as a plugin RPC event, and the TUI part replies with `session.form.reply`. `tui.ts` is the package's `./tui` export. |
| `options.ts` | Settings from `PODIUM_*` and `~/.podium/config.env` (`../core/settings.ts`), `idleSeconds` from the plugin options, then the defaults. |
| `tls.ts` | The secure connection (#948): finds the reporter config file the way the Claude reporter does (`../core/tls/findConfig.ts`), makes the mTLS client in this process (`../core/tls/client.mjs`), and gives the `Reporter` a `fetch` through it. A file that cannot be used becomes a link that sends nothing and says why, once, as a `podium-reporter:` console line and in `Reporter.statusText()`. |
| `command.ts` | Pure: which word `/podium` was given (`config`, `allow\|decline\|deliver`, `name`, `context`, or none) and the text that answers it. |
| `configWindow.ts` | `/podium config` (#1001): the rows the server part hands the TUI part as the `config` event, the dialogs the TUI part draws them with, and its write to `~/.podium/config.env` through the allow-list in `../core/settingsWindow.ts`. No RPC method writes a setting. |
| `build.ts` | The dev-build stamp (`.claude-plugin/dev-build.json`), read once so a dev build says so in its reports (#987). |
| `notice.ts` | Pure: the console lines said once (`dedupe`), the text of `/podium`, and the toast the TUI part shows when the connection changes. |
| `peers.ts`, `tools.ts` | Orchestrator messaging (`PODIUM_PEERS`, #347): the `podium_peers`, `podium_send`, `podium_request_access` and `podium_chat_read` tools, the `plan` tool, messages that arrive as `session.prompt`, and `/podium allow\|decline\|deliver <id>`. The tools themselves are `../core/peerTools.ts` and the words are `../core/peers.ts`. |
| `window.ts` | Pure: a model's context window from a `ctx.model.list()` answer. |
| `machine.ts` | The machine id (`~/.podium/machine-id`, shared with the Claude reporter) and the settings file read. |

## What it reports

- Model and provider (from `session.step.started`), tokens and cost from `session.usage.updated`. The root's usage already includes its
  children's, so the session cost is the root's figure and a child's cost is its own; nothing is added twice.
- Context is the last step's prompt: input plus cache read plus cache write. The window comes from the model list (`ctx.model.list`, the
  model's `limit.context`), asked for in the background the first time a model is seen, so the percent appears on a later report. A model
  the list does not hold has a context size and no percent.
- Effort is the model's variant on `session.step.started` (`model.variant`), reported as the free string OpenCode gives with
  `effortSource: 'observed'`. A step with no variant reports effort as unknown; the model's default is not on the bus.
- Skills come from the skill tool (`session.tool.success` for the `skill` tool, which names the skill in its result), and from `session.skill.activated` where OpenCode sends it; OpenCode 2.2.5 sends no such event for its skill tool. Tokens per model and prompt-size tier (`usageByModel`) are totalled from each finished step.
- A failure carries the engine's error text, and "Blocked by permission" when a person rejected a permission and that call then failed.
  A call that failed twice or more is listed as evidence.
- The activity feed (`PODIUM_ACTIVITY_FEED`) and a shell call's output (`PODIUM_ACTIVITY_OUTPUT`), full prompts (`PODIUM_FULL_PROMPTS`) and
  session recording (`PODIUM_SESSION_RECORDING`), each only where the person turned it on. The feed and the recording are captured from the bus
  events (`session.tool.called`, `session.tool.success` and `session.tool.failed` carry the input and the result text), not from the tool's
  `execute.after` hook, which would add nothing; `core/feed.ts` and `core/recording.ts` hold the limits, redaction and batching shared with the
  Claude Code reporter. OpenCode 2.2.5 reports a shell call that exits non-zero as `session.tool.success` with the code in `metadata.exit` (checked live, with `shell.exited` carrying the same number), so the reporter treats that as a failed call and sends the code. A recording tells the
  person through a toast (or the console) when it starts, stops or was refused, and keeps an answer sent from Podium once, after the call it answers. The Claude Code reporter says the same things in its terminal; OpenCode has no transcript to write to, so it writes no terminal confirmation line and the toast or console line is all there is. That difference is intended (#1012).
- The files the session changed always; one file's diff on request, only with `PODIUM_FILE_DIFF` (`core/fileDiff.ts`, shared with the Claude Code reporter).
- With `PODIUM_EXPLAIN_FAILURES`, a short explanation of each new failure, asked through `ctx.experimental.generate` of the cheapest small model in `ctx.model.list()` (`explainModel.ts`; OpenCode's default model only when none is listed), from the redacted failure
  record only, cut at 400 characters, ending with the model that wrote it. Its cost is not counted anywhere.
- Tools with input and result, permission asks and questions (the session is `waiting`), compaction, the plan from the todo tool, failures,
  and the git branch. A tool is counted and worded under the Claude Code reporter's name for it (`shell` is `Bash`, `subagent` is `Agent`, and so on; `activity.ts`),
  and a file tool's `path` is read as `file_path`. A compaction counts as a `compact` event and resets the context to the size of the summary it wrote until the next
  step ends; an automatic one is also a blowout. OpenCode's todo tool (`todowrite`) is off unless `experimental.todo` is on in `opencode.json`; without it the plan
  tool's title is all the console shows, as a plan with no steps.
- A session is `done` after it has been quiet for `idleSeconds` (default 60; not while a TUI is attached, #984). A `done` session takes no message from Podium until it reports activity again, at once on `session.deleted` or `session.archived`, and when the
  plugin is cleaned up (one final, time-bounded flush). It reopens under the same id when it sees activity again.

## Answering

Off unless `PODIUM_RESPOND` is `true` (or a level: `questions`, `questions-and-plans` or `everything`) and `PODIUM_ACTIVITY_FEED` is `true`, in the environment or `~/.podium/config.env`, and the Admin's flags are on. The level decides what is accepted: a question and a message from `questions` up, a permission and a command (`/compact`) only at `everything`. Then:

- **Permission:** allow once or reject, with `permission.reply`. Never "always".
- **Question:** answered by field key. Through the TUI part when a TUI is attached (it says so every 30 seconds); otherwise through OpenCode's local
  route with the address and password in `service.json`, read only when an answer is sent and only for an address on this machine; otherwise Podium
  is not offered the question, because it could not be answered.
- **Message and `/compact`:** `session.prompt` and `session.compact` with `delivery: queue`. The idempotency `id` is made from Podium's delivery id and starts with `msg_`, the only kind OpenCode takes, so one delivery sent twice is one message. When OpenCode refuses a call the reporter writes why to the console once, and Podium is told `not-taken`. A message's
  text starts with a line saying it came through Podium, because OpenCode hands the model the text as the user's own.
- **Not offered:** plan approval and `/clear` (OpenCode has no equivalent), and always-allow. The rest of what OpenCode cannot do, and why, is listed under "Not available on OpenCode" in [docs/REPORTER.md](../../docs/REPORTER.md#opencode-settings).

## Settings

Settings are read only from the environment and `~/.podium/config.env`, never from `opencode.json` (a repo can ship that): `PODIUM_SERVER` (default
`http://127.0.0.1:4317`; not used to connect, the config file's address is), `PODIUM_USER` (`PODIUM_TOKEN` is ignored since 1.8, #683), `PODIUM_IDLE_SECONDS` (at least 5; also accepted as the `idleSeconds` plugin option), `PODIUM_BRAIN` (`off`, `sync` or `memory`; anything else is `off`, and the console's switch can only lower it) and the consent
options (`PODIUM_RESPOND`, `PODIUM_ACTIVITY_FEED`, `PODIUM_ACTIVITY_OUTPUT`, `PODIUM_FULL_PROMPTS`, `PODIUM_SESSION_RECORDING`, `PODIUM_FILE_DIFF`, `PODIUM_PEERS` and `PODIUM_EXPLAIN_FAILURES`, each off unless exactly `true`). Five plugin options, named and bounded as in the Claude Code reporter, are the only others read from `opencode.json`: `idleSeconds`, `flushIntervalMs` (default 1000, at least 200),
`heartbeatMs` (default 5000, at least 1000), `sessionName` (empty; it names a session OpenCode has not named, and OpenCode's own title wins) and `fileDiffPreload` (on; `false` stops the diffs sent ahead of a request and never turns one on). PR #978 found that an auto-discovered plugin, which every documented install is, gets no options, so they may not reach the reporter at all; that is not confirmed with a live run. A Podium server with built-in TLS needs a client certificate: save the reporter config file the Admin gives you (`reporter-config-<name>-<epoch>.pem`) in `~/.podium/`
and run `chmod 600` on it, and the reporter connects to the address in it over HTTPS with your certificate (no token is sent). `PODIUM_REPORTER_CONFIG` and `PODIUM_REPORTER_CONTEXT`, from the
same two places, choose another file; with no file nothing is sent and the console says a reporter config is needed (#683). The client starts with the reporter, renews the certificate when it is due, and stops when the plugin is cleaned up. What this trusts and why is in [the threat note](../../docs/REPORTER.md#the-opencode-reporter-what-it-trusts).

## What it tells you

- The transport's notices (certificate refused, session belongs to someone else or to another harness, server too old for report version 2) are written once each to the
  console as `podium-reporter:` lines.
- The TUI part shows `Reporter.statusText()` as a toast when the connection changes (not for a change in the live-session count), and keeps it in the prompt's footer (`prompt.footer.status`) where the host lets it claim the slot (#987).
- `/podium` shows the console address, the home folder, the secure connection, the context that chose the config file, the connection state, the versions, how the reporter signs in (`Sign-in:`), whether messaging is on and why not (`Messaging:`), reports sent, failed and rejected, events queued, the
  last error and the number of sessions. OpenCode's `command.add` has no reply to print, so the answer is a toast in the TUI, and a console line when no TUI part is attached.
  `/podium allow <id>`, `/podium decline <id>` and `/podium deliver <id>` answer a messaging request (the id is in the request's toast), and are on only where the person allowed
  messaging. `/podium name <text>` names the session (kept in the plugin's storage, and it wins over OpenCode's title) and `/podium context ...` lists, adds, renames, removes and picks the Podium server's context, as in Claude Code.
  `/podium review` (#1407, `command.ts` `startReview`) asks this session to run the memory review: OpenCode has no way for a plugin to add an agent, so the reviewer's instruction (`../core/brainReviewer.ts`) is submitted to the session as the person's own request. It needs the brain on, and works only if a run was started for this session in the Podium console (the tools answer `no-run` otherwise).
  `/podium config` opens the settings window in the terminal UI whose session ran it, or says where the settings are when no TUI part is attached (`docs/REPORTER.md`, "The settings window").
- The messaging tools are offered only once Podium says the session takes part, and are withdrawn when it stops (`ctx.tool.reload`). The brain's fourteen `podium_brain_*` tools (three are a project memory's request tools, #1404, offered to everyone and refused by the server unless allowed, and two are the reviewer's, `podium_brain_review_queue` and `podium_brain_review_propose`, #1407, refused `no-run` unless a person started a review run for this session) (`../core/brainTools.ts`, #1401) are offered the same way, once the `PODIUM_BRAIN` option is not `off` and a session has reported, and are withdrawn if it goes off. A session idle on a shell or subagent is reported as waiting on background work, from the `experimental.idle` hook.
- With `PODIUM_BRAIN=memory` the brain is the session's memory (#1431, `memoryMode.ts`; the load, the budget, the search and the words are `../core/brainMemory.ts` and `../core/brainMemorySession.ts`, the same as Claude Code's). OpenCode 2.2.5 has no memory of its own. The `context` hook puts the summaries in front of each request's messages as a message of its own (an instruction entry would be presented as instructions), the same text every time so the provider's cache holds; the `prompt` hook searches the person's own prompt after the secret check and adds up to 5 matches as a synthetic message (`resume: false`), never by changing the prompt, which OpenCode would store and show as the person's words. A child session is told by `parentID` (asked of OpenCode, since `session.created` can arrive after the hook) and is not searched; its requests carry the root's load. Every wait has the reporter's own deadline, because OpenCode puts no time limit on a hook, and the offline copy answers when Podium cannot be reached. The footer's status line ends in `· live brain` or `· offline copy, <date>`. With any other `brain` option no hook is added. A Claude Code backend inside OpenCode was not run: whether it brings its own memory is not known, and the reporter neither detects nor hides it.

## Build and test

- `node scripts/plugin-build.mjs opencode` builds `dist/opencode/` (the tracked release build; add `--dev-stamp` for your own build in `dist-dev/opencode/`): a `package.json` whose `main` is `plugin/opencode/index.ts` (and whose `./tui` export is the TUI part), plus the
  source of this folder and `plugin/core/`.
- `npm run test:mod:opencode` builds with the tests and runs them with vitest on the built folder. `npm run typecheck:mod:opencode`
  checks this folder against `@opencode/plugin` (the version pinned in `scripts/podium-opencode-typecheck.sh`).
- `scripts/opencode-reporter.test.ts` replays the synthetic streams built in `scripts/opencode-streams.ts` (DECISIONS 64) through the reporter and every
  report through the server's validator and ingest.
