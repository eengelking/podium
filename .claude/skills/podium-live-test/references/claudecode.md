# Claude Code

Variables: `LIVE="$TMPDIR/live"`, `B=http://127.0.0.1:4380`, `SOCK=live`, `T=live:planner`. Needs `node`, `curl`, `git`, `tmux` and `claude` on `PATH`, and a built checkout. A run takes about ten minutes and uses one Haiku session (a few cents); plan mode may use a larger model.

## Start

```sh
export LIVE="$TMPDIR/live" DISABLE_AUTOUPDATER=1
scripts/podium-peers-e2e.sh up --dir "$LIVE" --port 4380 --sessions 1 --tmux live
export SOCK=live; tmux() { command tmux -L "$SOCK" "$@"; }
```

`up` builds the server, UI and plugin (`dist-dev/claudecode`), seeds one person with answering, messaging and the activity feed on, and opens the session with `--plugin-dir`. Add `--no-build` only when nothing changed. `--activity-output`, `--session-recording` and `--file-diff` turn on that Admin flag in the seed and that reporter option in the window (C12 to C14). `fullPrompts` and `explainFailures` have no flag: add them under `pluginConfigs["podium-reporter"].options` in `$LIVE/settings.json`, then restart the session (C11). The restart is `claude --resume <id> --plugin-dir <absolute worktree path>/dist-dev/claudecode --settings $LIVE/settings.json --model haiku --allowedTools mcp__podium-reporter__podium_peers mcp__podium-reporter__podium_send mcp__podium-reporter__podium_request_access mcp__podium-reporter__podium_chat_read` (the runner's allow-list, so none of the four raises a permission prompt) in the same window, which still holds `HOME` and `PODIUM_USER`/`PODIUM_REPORTER_CONFIG`. Use the absolute path: a relative one that does not exist makes Claude Code load the installed plugin and say `token refused`.

**Isolation.** The window's scratch home (`$LIVE/home-claude`) links every entry of the real home except `.podium`, so Claude Code stays signed in and no reporter config can send it to the real server. The side effect: the person's `~/.claude` settings and other plugins' hooks still load. Another side effect, seen on 2026-12-15: the scratch home links the real `.local`, so Claude Code's auto-updater, run by the test session, rewrote the real `~/.local/bin/claude` link to point into the scratch home, which `down` then deleted, and every new `claude` failed to start. The Start block exports `DISABLE_AUTOUPDATER=1` before `up` so the window inherits it, and the Shut down block checks that `ls -L ~/.local/bin/claude` still resolves. A broken link is repaired with `ln -sfn ~/.local/share/claude/versions/<newest> ~/.local/bin/claude`, by the orchestrator or when it says so: a sub-agent that runs the test reports the broken link and repairs nothing in the real home unless its prompt tells it to. Consent and the respond level come from plugin options in the `--settings` JSON, never from `PODIUM_*` (`PODIUM_RESPOND` has no effect here).

**First-run prompt.** A trust prompt may or may not appear (the folder can already be trusted): read `screen` first. If it does, its highlighted choice is "No, exit", so move down first:

```sh
sleep 8; tmux send-keys -t live:planner Down; sleep 1; tmux send-keys -t live:planner C-m
```

**Manual mode.** The session starts in auto mode, where tools run without asking. The cycle is auto, manual, accept-edits, plan, auto: one Shift+Tab (`tmux send-keys -t live:planner BTab`, then `screen 3`) reaches `manual mode on`, and three overshoot into plan mode. The person's linked `~/.claude` default mode can change where it starts. In manual mode a read-only Bash command (`ls`, `echo`) runs with no ask, so use a command that writes. Plan mode switches the model to Sonnet.

## Wiring (C1)

```sh
tmux send-keys -t live:planner -l '/podium'; sleep 1; tmux send-keys -t live:planner C-m
sleep 4; tmux capture-pane -p -t live:planner | grep -E 'fleet console|Home folder|Reports sent'
```

`/podium` runs at once (no completion list). `Podium fleet console` reads `http://127.0.0.1:4380/#/`, `Home folder` is the scratch home, `Reports sent` is above 0 with `failed: 0`; `reporterName` is `podium-reporter-claudecode`. If the console line shows another address, `/exit`, shut down and fix the isolation. Then source the helpers and `live_signin`.

## Scenario notes

| # | Claude Code specifics |
|---|---|
| C2, C3 | Prompt `Use the Bash tool to run exactly: touch allow-me.txt`. Files are in `$LIVE/proj-planner`. A deny with no text shows `Denied from Podium` on the screen. |
| C4 | `Use the AskUserQuestion tool to ask me one question: "Favorite color?" with options Red and Blue. Then tell me which I chose.` |
| C5 | The screen shows `Sent from Podium by <name>` and the submitted prompt is the shared frame (#1251): `Message from <name>, sent from the Podium console.`, a `───` line, the text quoted with `> `, and the end line, then `PONG-FROM-PODIUM`. |
| C24 | Prompt `Use the Bash tool with run_in_background set to true to run exactly: for i in 1 2 3 4 5 6; do echo tick $i TOKEN=sk-live-LIVETEST1234567890; sleep 5; done` then `Wait for it and tell me when it finished.` For a monitor: `Use the Monitor tool on: tail -f ticks.log` after `touch ticks.log`. For a subagent's shell: `Use one subagent to run that same background shell and wait for it.` Add `--background-output` to `up` (the Admin flag and `backgroundOutput` in the settings file). `classic.Stop` and `classic.SubagentStop` carry `scratchpad_dir` (settled on 2.1.326), so the item has `lastOutputAt`, `output` (without the file's trailing `[exited with code N]` line) and the exit code from the file, from the session's first Stop on. Assert them; if a Claude Code update drops the field, the list shows with none of those and the opened row reads `Output was not collected.`: report that as a finding. |
| C6 | Result is `queued`, then `took` when the turn ends. |
| C7 | The status-line meter goes back to about `100%` but it is Claude Code's own. The event is `kind:"compact"` with `data:{tokensBefore,tokensAfter}` and no `trigger` key. `context.tokens` falls only after the next prompt. |
| C8 | Set `"respond":"questions"` in a copy of the settings file and start a second window the way the answering-off window below does. `accepts` is `[question, message]`. |
| C9 | Open a second window with `"respond": "off"` in the settings (below). The card sends `respond:{level:"off",accepts:[],limits}`, so the console says "Responding … is turned off". `limits` can hold `no-permission-hooks` here and at `questions` (seen live; the detection is not gated on the level, #741): it removes no kind these levels allow and the wall does not read it. OpenCode has no such hook and sends `[]` (#1167). |
| C10 | Cost is estimated: no `costSource`, and `null` for a model family the reporter does not know. `usageByModel` is stored. Rate limits are reported. |
| C11 | Full prompts need `fullPrompts` in the settings and a restart (see Start). Subagent kinds are subagent, fork and teammate. A subagent's own permission ask carries `agentId`. |
| C15 | A main-loop tool failure makes no `fail` event, and a subagent whose Bash you denied still ends `done` with `failure: null` (#1021). A `fail` needs a stop-failure or API error or an exhausted context, which was not provoked cheaply: report NOT RUN unless you can. |
| C16 | A title-only call gives `plan.title` X with `source` `podium_plan` and no steps, as on OpenCode (#1012); before any call `plan` is `null`. |
| C17 | Resume with `claude --resume <id>` in a new tmux window in the same folder, with the same `--plugin-dir` and `--settings`. |
| C19 | The messaging tools (`podium_peers`, `podium_send`, `podium_request_access`, `podium_chat_read`) are not withdrawn; once registered they stay and refuse their calls. Assert the refusal: `podium_chat_read` and `podium_send` answer `Not read. Orchestrator messaging is off for this session because Podium's messaging flag is off...`. |
| C25 | Call the tools by name: `Call podium_chat_read with no channel and tell me what it lists.`, `Call podium_send with to "channel:live-test" and the text ...`, `Call podium_chat_read with channel "live-test" and tell me the newest message.` Both of the last two are refused with `You were not called into this channel in the last hour.` until the person's `@` of this agent (`name@machine`, from `podium_peers`) is delivered: the session then gets a message that says where to read around it, and the post and read work. All four tools are on the runner's allow-list, so no permission ask appears: an ask here is a finding. For paging, `Call podium_chat_read with channel "live-test", then keep calling it with the before value from its "Older messages from the last hour" line until that line is gone. Tell me which MSG-nn you saw, oldest and newest.` The tool result is a raw MCP result: check that none is replaced by a saved-file path (Claude Code replaced a 73.3 KB result with one and returned 33,825 characters whole, spike #1033, so its limit lies between those; a page near 28,000 must come back whole). A subagent test: `Use one subagent to call podium_send ...`. For step 10 prefer `Write the integers 1 to 1500, one per line, as text, no tools.` (about 30 seconds; check the turn's span in the session's transcript against the post time) over a prompt that writes them to a file: a file write raises a permission ask and holds the turn. |
| C20 | Answer the permission prompt in the terminal (`1` then Enter). Observed: the ask is unknown within a second (`live_ask` and `live_answer` answer `404 unknown ask`), and `410 closed` with `outcome:"terminal"` was not seen on a live session, only on a session that ended. Report what you see; this is SPEC 7.1's rule that a closed ask is forgotten once a report shows the session running again (#829), and Claude Code runs again as soon as the terminal answer is taken. OpenCode reads `410` while its session is still on that turn, so the two differ in timing and not in rule (#1011). |
| C21 | Restart the server as in the core row. The reporter announces the open ask again within a few seconds. `/podium` cannot be typed while an ask dialog is open, so check the connection after answering. |
| C28 | Start the session with the plugin option `brain` set to `sync` in `pluginConfigs["podium-reporter"].options.brain` of the window's `--settings` file (`PODIUM_*` is ignored here, and `/podium config` writes the real `~/.claude/settings.json`: never use it without a scratch config dir), and once more with it off to see that no `podium_brain_*` tool exists. The scratch home links the real `~/.claude`, so the person's own `brain` option reaches every window: write `"brain":"off"` explicitly in the settings JSON for the off check, or the brain's tools are registered anyway. The tools are `mcp__podium-reporter__podium_brain_*`, registered after the first reply, and the model may have to load them with its tool search before it calls one: say `Use the podium_brain_search tool to look for ...`. A subagent (an `agentId` on the call) is refused. The activity feed of the orchestrator (C12) and the recording (C14) must hold none of the twelve tools' calls: run both on during the scenario. |
| C29 | The membership and Admin-read callouts are transcript lines (`podium-reporter: ...`, written with `ui.log`) and a toast, once each, and are not in the model's context: after the run, search the session's transcript file under `~/.claude/projects/` for the callout text as a model message, which finds nothing. |
| C30 | Same start and same prompts as C28 (`mcp__podium-reporter__podium_brain_request`, `_requests`, `_approve`, loaded by the model's tool search; `Use the podium_brain_request tool to ...`). All three are registered with the option on whether or not the person is a maintainer or allowed their agent to act as one: Claude Code cannot take a tool back, so the server's `not-a-maintainer` words are the check. The request outcomes, `Request sent.` and `Your agent <name> approved a request ...` reach the person as transcript lines (`podium-reporter: ...`) and a toast, and are in no model message (search the transcript file under `~/.claude/projects/` for the words, as in C29). |
| C31 | Same start and same prompts as C28 with `PODIUM_BRAIN=memory` (loaded by the model's tool search). The mod has no file modes, so `plugin/claudecode/hooks/offlineFs.ts` makes the folder 0700 and each file 0600 with `mkdir`, `chmod` and `mv` and writes a temporary file first; where those do not exist (Windows) the folder's own protection is what is left. Nothing else is excluded. |
| C32 | Same start as C28 (`brain` option `sync` in the window's `--settings` file, the person's direction `both`). The tool is `mcp__podium-reporter__podium_brain_sync`, offered in `sync` mode only (not in `memory` mode), with no input, and the model may have to load it with its tool search: `Use the podium_brain_sync tool`. The memory folder is `<scratch config dir>/projects/<project>/memory/`, where `<project>` is the repository root with every character that is not a letter or a digit written as `-` (`memoryFolder.ts` has the rule); the scratch home's `.claude` is a link to the real `~/.claude`, so `projects/` would be the real one: before C32 replace that link, inside the scratch home, with a real folder that links every real entry except `projects` (login keeps working), then check that the folder the session prints is under `$LIVE`. List the names and times (never the contents) of the real `~/.claude/projects/*/memory/` just before you replace that link and again after `down`: they must be identical. From then on the session's transcript is under `$LIVE/home-claude/.claude/projects/`, which is where the "no model message holds the callout" search below looks. Memory files are Markdown with `name`, `description` and `type` frontmatter (`tags: [a, b]` when the memory has tags), a resource is a file in `<name>.resources/` beside it, and `MEMORY.md` is the index. The start sync runs on `startup`, `resume` and `fork`, not after `/compact` or `/clear`: resume the session and check a changed server memory reaches its file without a tool call. Claude Code does not load the files while its auto memory is off (`autoMemoryEnabled`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`): with it off the person gets the line that says so, once. The sync's report and that line are a toast and a transcript line (`podium-reporter: ...`), in no model message (search the transcript file under `~/.claude/projects/` for the words, as in C29). The reporter's state is `~/.podium/brain/sync-claudecode.json` in the scratch home (mode 0600, folder 0700), never in the memory folder. A save the agent makes with `podium_brain_save` is followed by a sync of its own: its file appears in the folder. A subagent (an `agentId` on the call) is refused in the other brain tools' words. |
| C22 | Ctrl+C and Ctrl+D do nothing in a permission dialog: `kill -TERM` the `claude` child of the pane. Observed `status:"done"`, `endReason:"other"`, and the open ask closed as `terminal` (`denied`). A clean `/exit` gives `prompt_input_exit`. |
| C23 | `/podium config` opens a side pane (a bottom pane of about 14 rows, not scrolling, at 50 columns). Wait about a second with an empty composer before the first key: a key typed sooner goes to the composer. `ctrl+x`, then `Tab` as a separate send, moves the keyboard into the pane. A `PODIUM_*` variable is ignored by Claude Code, so a row is marked only when managed settings decide it. A run with `--settings` pins the consent rows ("set by managed settings"). A save writes the real `~/.claude/settings.json` unless `CLAUDE_CONFIG_DIR` is a scratch folder, and a scratch folder loses the login, so do not press a control that saves. |

Answering-off window (also the C8 and C17 pattern): same scratch home and person, a settings copy with `respond` changed:

```sh
sed 's/"respond": "everything"/"respond": "off"/' "$LIVE/settings.json" > "$LIVE/settings-off.json"
tmux new-window -t live -n off -c "$LIVE/proj-planner"
tmux send-keys -t live:off "export HOME='$LIVE/home-claude' PODIUM_USER='$NAME' PODIUM_REPORTER_CONFIG='$LIVE/reporter-config.pem'; claude --plugin-dir '$PWD/dist-dev/claudecode' --settings '$LIVE/settings-off.json' --model haiku -n off" C-m
sleep 14; tmux send-keys -t live:off -l 'Say hello in one word.'; sleep 1; tmux send-keys -t live:off C-m
```

The folder is already trusted, so there is no prompt.

## Exclusions and what to assert instead

None of the core is excluded on Claude Code: it is the harness the core was written from. These are the places it differs, and the run asserts them.

| Capability | Why | Assert |
|---|---|---|
| Plan approve and plan feedback (extra, not in the core table) | Claude Code only. Run them: `Plan a tiny change: create hello.txt containing the word hi...` in plan mode, answer `{"kind":"plan-approve","mode":"default"}` (also `auto`, `acceptEdits`) or plan feedback; the session leaves plan mode, then asks to write the file (a `permission` ask). | `accepts` has `plan-approve` and `plan-feedback` at `questions-and-plans` and `everything`. |
| `/clear` (extra) | Claude Code only. `live_say $SID '{"command":"clear"}'` | The session ends with reason `clear` and the new id has `clearedFrom`; the log says `was dropped (session-ended)`. The new session is not on the server until its next turn, and its name reverts to the window's (a name set with `/podium name` is not kept, and the host's old `context.tokens` figure is held back, not reported under the new id, until the host answers with another one: #1014. A live run only sees the new session's first report, after its first turn, so it reads the fresh figure either way and cannot tell the hold from its absence; the unit test covers it). |
| Typed `reply` in place of a question's answer | Claude Code only | `{"kind":"reply","text":...}` on a question returns 202. |
| A message read in the middle of a turn (C26, #1264) | Claude Code reads it as context on the next tool result, not as a prompt; a smaller model (haiku) may decline to act on instructions inside a tool result and says so (2 of 2 runs), while sonnet replied within seconds (1 of 1) | The delivery is logged, and the `hook_additional_context` attachment is in the transcript before the fifth sleep and carries the lead line and the mid-turn note. Whether the receiver replies depends on the model: record it, and do not count a haiku decline as a failure of delivery. |
| A brain tool taken back when the brain turns off mid-session (#1401) | Claude Code cannot unregister a tool once registered | Turn the Admin flag `brain` off (or the person's switch): the tools are still listed, and each call answers `Not ...` with the server's `brain-off` words and `Do not retry this call.`; no second request leaves the machine (the server log shows one refused call). With the option off at the start no tool is registered. |
| Question with more than 4 options | Not offered by design, on every harness (`tooManyOptions` in `plugin/core/protocol.ts`, #1012) | The ask is absent from `asks[]`. |
| Headless (`claude -p`) | `not-interactive` | `respond.limits` has `not-interactive`, `accepts` is empty, messaging is off. |
| No PermissionRequest hooks (managed setups) | `no-permission-hooks` limit | Not reproducible with `up`; skip and say so. |
| Background item times (#897) | Claude Code reports no start time for a background shell | `startedKnown` is `false` and `startedAt` is when the reporter first saw it; the console says `first seen`. |
| A killed background shell (#897) | Claude Code's file ends with `[exited with code N]` for a signalled shell (143 for SIGTERM on the child, 144 on the wrapper), so the item has an `exitCode`, unlike OpenCode | Kill the shell from outside (`kill <pid>`): assert `state:"exited"` with an `exitCode` of 128 plus the signal, and that the console reads `Failed, exit N`. |

## Shut down

```sh
tmux send-keys -t live:planner -l '/exit'; sleep 1; tmux send-keys -t live:planner C-m; sleep 2
scripts/podium-peers-e2e.sh down --dir "$LIVE" --tmux live
tmux ls; lsof -nP -iTCP:4380 -sTCP:LISTEN; ls -d "$LIVE"      # all three show nothing of yours
ls -L ~/.local/bin/claude                                      # still resolves (the auto-updater must not have moved it)
```

## Troubleshooting

| What you see | Why | Do |
|---|---|---|
| `/podium` shows another address | A reporter config in the real `~/.podium` chose the server | Redo the start with the scratch home |
| "Not logged in", or another plugin's hook asks you to sign in | The scratch home lacks links to your Claude Code files | Link every entry of the home except `.podium` |
| The trust prompt ends the session | Enter picked **No, exit** | Relaunch and press Down first |
| `live_asks` prints nothing | Auto mode, a read-only tool, or the report has not arrived | Shift+Tab to manual mode, use a command that writes, wait |
