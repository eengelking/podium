---
title: "6.2 The Report"
description: "The shape of a Report: every field, its type and when it is null."
group: "Reference"
section: "6.2"
order: 2
---

# 6.2 The Report

All times are epoch milliseconds. All token counts are integers. Unknown fields are ignored by the server. Missing optional fields are `null`, never omitted, so the shape is stable. `docs/fixtures/report.sample.json` is one full valid example, with every optional field below filled in and a reporter version inside the range the server supports (6.8), and is the shared fixture for both test suites. When a field is added to the Report, add it to the fixture in the same change; `fixtureReport()` in `server/src/fleet/testing.ts` hands tests the fixture without the fields that start behavior of their own (asks, background work, an owner and machine, a live activity feed).

```ts
interface Report {
  v: 1;
  sentAt: number;
  reporter: { name: 'podium-reporter' | 'podium-reporter-claudecode' | 'podium-reporter-opencode'; version: string; engineVersion: string | null; hostSurface: string | null; build?: string | null; nightly?: string | null };  // build: the commit of a dev build of the mod (6.8); nightly: the day (YYYYMMDD) of the nightly it is, sent only with a build; both left out for a release
  session: {
    id: string;
    name: string;                       // display name (6.6)
    status: 'running' | 'waiting' | 'done';
    waitReason: 'permission' | 'input' | null;
    waitNote: string | null;            // e.g. "Bash(npm run e2e -- --retries=0)", ≤ 160 chars
    endReason: string | null;           // set with status 'done'
    resumeId: string | null;
    resumeWindowDays?: number;          // the days the harness lets a person resume a closed session (#1113); absent from an older reporter
    startedAt: number;
    cwd: string;
    projectRoot: string | null;
    repoName: string | null;            // "owner/name" or directory name
    originRepo?: string | null;         // the repository's own name from the `origin` remote, such as "podium"; null with no `origin`, never the folder's name (#1396); absent from an older reporter
    git: { branch: string | null; detached: boolean; isWorktree: boolean; worktreePath: string | null;
           ahead: number; behind: number; dirty: number } | null;
    model: string | null;               // as the engine reports it (alias or id)
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
    context: { tokens: number | null; window: number | null; percent: number | null };
    costUsd: number | null;             // the engine ledger's session cost; the server prices usageByModel instead when it is present (6.5)
    harness?: string;                   // the harness that runs the session; absent means 'claude-code' (#851)
    costSource?: 'harness' | 'estimate'; // 'harness': costUsd is the harness's own figure and is kept as it is (6.5); default 'estimate'
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };  // main loop only, cumulative
    usageByModel?: { model: string; tier: 'std' | 'long'; tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number } }[];  // the whole session, agents included (#117); absent from a reporter older than 0.12.0
    rateLimits: { kind: string; percentUsed: number; resetsAt: string | null }[];
    blowouts: number;                   // main loop count, cumulative for this session id
    plan: Plan | null;
    loop: LoopReport | null;            // the main loop's own steps, tools and skills; null from a reporter older than 0.4.0
    files: FilesReport | null;          // the files the session changed (5.7); null from a reporter older than 0.6.0
    attached: boolean | null;           // whether any client is attached (5.3, 5.4); false for a background session after /exit, and never for a session started on or seen on the desktop surface before it ends (5.4); null from a reporter older than 0.7.0 or when the roster could not be read
    fileDiff?: boolean;                 // whether the reporter's fileDiff option is on (5.9); absent from a reporter older than the release that adds it
    fileDiffPreload?: boolean;          // whether the reporter's fileDiffPreload option is on, with fileDiff (#631, 5.9); absent from a reporter older than the release that adds it
    activityFeed?: boolean;             // whether the reporter's activityFeed option is on (5.9); absent from a reporter older than 0.13.0
    activityOutput?: boolean;           // whether the reporter's activityOutput option is on (#431); absent from a reporter older than the release that adds it
    backgroundOutput?: boolean;         // whether the reporter's backgroundOutput option is on (#897); absent from a reporter older than the release that adds it, which sends no background items
    backgroundItems?: BackgroundItem[]; // the orchestrator's background shells and monitors (#897): only for a loop in the reply's `watch`, with activityFeed on; see below
    activity?: ActivityEntry[];         // the main loop's activity feed, sent only while the reply's `watch` lists `@orchestrator` (6.4)
    background?: {                      // what an idle session waits on (#119), with waitReason null; absent from a reporter older than 0.11.0 and when there is none
      tasks: { type: 'shell' | 'agent' | 'monitor' | 'workflow' | 'wakeup' | 'other'; description: string; status: string }[];  // at most 20; description ≤ 120 chars, never a whole shell command
      wakeAt: number | null;            // epoch ms of the next scheduled wake-up; null when there is none, or when any schedule's time could not be read
    };
    respond?: {                         // whether and how far this session can be answered from Podium (#206, 5.3, 5.9); absent from a reporter older than 0.14.0
      level: 'off' | 'questions' | 'questions-and-plans' | 'everything';   // the `respond` option as set
      accepts: RespondKind[];           // what the session takes now: the level's kinds, empty while `activityFeed` is off or the session is not interactive, less what `limits` removes
      limits: ('no-permission-hooks' | 'not-interactive' | 'no-reply-in-place')[];  // why a kind the level allows is missing: PermissionRequest hooks don't run here (drops plan-approve and permission), a `claude -p` run (drops everything), or the session takes no typed reply in place of a question's answer (drops no kind, #968)
      // OpenCode takes `/compact` only (it has no `/clear`) and always reports `no-reply-in-place`: a question form is not given up for a typed reply (#968)
    };
    asks?: Ask[];                       // the asks open now, at most 8; sent only while the last reply said `respond: true`, else omitted
    clearedFrom?: string | null;        // the session id this one continues after a /clear (5.8); null or absent otherwise
    peers?: boolean;                    // whether the reporter's `peers` option is on (#347, 5.9); absent from an older reporter, whose sessions are never listed as peers and never get a message
    sessionRecording?: boolean;         // whether the reporter's `sessionRecording` option is on (#353, 5.9); absent from an older reporter, which is never recorded
    brain?: "off" | "sync" | "memory"; // the reporter's `brain` option (#1395, 13.1): what this machine allows the brain to do, sent in every report; any other text reads as off, and an older reporter sends none and has the brain off
    brainState?: { line?: string; copy: { at: number; memories: number } | null; waiting: number; outbox: { name: string; kind: 'create' | 'save' | 'request'; at: number; project?: string }[] };  // #1693: what this machine keeps of the brain, sent while `brain` is not off; at most 100 outbox entries, name, project and line ≤ 200 chars. It names memories, so the server keeps it apart from the session and only the reporter's own person reads it
  };
  agents: AgentReport[];                // every agent seen this session, running or finished
  events: ActivityEvent[];              // not yet acknowledged
  userName?: string;                    // the person this reporter is set up as (the `userName` option); omitted when empty. The server checks it against the certificate's person (7.7)
  machine?: { name: string; id: string; os?: string | null };  // os (#347): the machine's OS and version as the mod read it, such as "macOS 27.0.1", free text ≤ 80, never parsed, absent or null when it could not be read. Sent only with userName (0.9.0 and later): the short host name (on macOS `scutil --get LocalHostName`, else `hostname`, up to the first dot, ≤ 64; the first one read is pinned in the shared `~/.podium/machine-name` (the Claude Code reporter also keeps `podium-machine-name` beside its id file in the Claude config directory, and reads that first, so a name it already reported never changes) and reported by every later load, so a name that changes with the network does not show one machine under two names, #715; deleting the file takes the current name) and a random 12-hex id the reporters keep in one file, `~/.podium/machine-id`, made on first use and shared by every load of every reporter on the machine (#856; an id a Claude install already kept in `podium-machine-id` in the Claude config directory (`CLAUDE_CONFIG_DIR`, else `~/.claude`) is copied there, #267; an id already in a load's own store under `machineId` is adopted into the file, and the store is used alone where the file cannot be), so two machines with one host name stay apart
}

interface FilesReport {
  files: { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed';
           added: number | null; removed: number | null;   // null for a binary file
           from: string | null;                             // the old path of a rename
           rev?: string }[];                                // git hash of the file's content on disk (#631); absent for a deleted file or when git could not hash it
  total: number; added: number; removed: number;            // over every changed file, not only the listed ones
  since: 'start' | 'upstream' | 'worktree';                 // what the diff is against: the starting commit, the upstream merge base, or HEAD
}

interface Plan {
  title: string | null;
  source: 'TaskCreate' | 'TodoWrite' | 'podium_plan' | string;   // a harness may send its own: OpenCode sends 'todowrite'
  steps: { id: string; text: string; state: 'pending' | 'active' | 'done' | 'blocked';
           activeText: string | null; ownerAgentId: string | null; ownerLabel: string | null }[];
}

// What one tool did in one loop (#721): counts only, never an argument, a path, a command or an error's text. A field is left out when it is 0.
// Every harness's reporter counts these the same way (plugin/core/toolStats.ts), so a figure reads the same whichever harness ran the session.
interface ToolStat {
  failed?: number;                      // finished calls that ended in an error. A call refused at its permission prompt did not run: it is counted under `denied`, not here. A call a rule refused with no prompt did not run either and is counted in neither
  asked?: number;                       // permission prompts the tool raised. A plan's approval and a question are not permission prompts
  allowed?: number;                     // asks that ended with the call allowed
  denied?: number;                      // asks that ended with the call refused
  podium?: number;                      // (Claude Code matches an ask to the call that ends by loop and tool name, so two calls of one tool running at once in one loop can swap their outcomes.) asks answered from Podium, allowed or denied, so it never exceeds allowed + denied. An ask with neither answer is still open or never answered: the report shows it as "no answer"
  times?: Record<string, number>;       // call lengths: a key is a bucket (0 for 1 ms or less, then one for each 10% longer, up to an hour at 159) and the value is the calls in it
}

// What an agent entry carries about its own work, for the orchestrator's main loop. Same fields, same meaning,
// as the AgentReport fields of the same name; calls made by agents the orchestrator launched are not counted here.
interface LoopReport {
  skills: string[];
  lastTool: string | null;
  toolCalls: number;
  toolCounts: Record<string, number>;   // finished calls per tool name, summing to toolCalls (less when capped, see 7.7)
  toolStats?: Record<string, ToolStat>; // what each tool did beyond being called (#721), the same names as toolCounts
  steps: { done: number; total: null }; // model requests the main loop has made so far
}

// On the report itself (#724), beside `session`, `agents` and `events`:
//   signals?: Record<string, number>;   // what the harness sent this reporter in this session: `hook:<hook>` for each hook that ran and `field:<hook>.<field>` for each field its
//                                       // event carried that the reporter reads, as counts, at most 64 names. Names and counts only, never a value. Absent from a reporter older than
//                                       // 1.6.0, which the version comparison leaves out. The server drops a name that is not of that form, and keeps the latest report's counts.

interface AgentReport {
  id: string;                           // the engine's agentId
  parentId: string | null;              // the agentId of the agent that launched it (a subagent or a fork can launch agents, 5.3); null = launched by the orchestrator
  kind: 'subagent' | 'fork' | 'teammate';
  type: string;                         // 'general-purpose', 'Explore', 'fork', a plugin agent…
  name: string | null;
  description: string;
  model: string | null;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
  effortSource: 'requested' | 'observed' | 'inherited' | 'unknown';
  status: 'queued' | 'running' | 'done' | 'failed' | 'aborted';
  startedAt: number;
  endedAt: number | null;
  context: { tokens: number | null; window: number | null; percent: number | null };
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costUsdEst: number | null;            // null for a model Podium has no price for (a non-Claude model; 6.5)
  usageByModel?: { model: string; tier: 'std' | 'long'; tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number } }[];  // this agent's own loop (#117); absent from a reporter older than 0.12.0
  skills: string[];
  lastTool: string | null;
  toolCalls: number;
  toolCounts: Record<string, number> | null;   // finished calls per tool name, summing to toolCalls; null from a reporter older than 0.2.0
  toolStats?: Record<string, ToolStat>;        // what each tool did beyond being called (#721); absent from a reporter that does not send it
  blowouts: number;                     // this loop's cumulative blowouts
  steps: { done: number; total: number | null } | null;   // model steps taken so far; total only when known, else null
  promptExcerpt: string;                // first 400 chars of the task prompt
  answerExcerpt: string | null;         // first 400 chars of its final answer
  promptText?: string;                  // the whole task prompt, redacted, line breaks kept, ≤ 20,000 chars then "[cut off at 20,000 characters]". Only with the fullPrompts option (0.10.0 and later), and only in the first accepted report that has it
  answerText?: string;                  // the same for the final answer, sent once when the agent finishes (again if a later answer replaces it)
  activity?: ActivityEntry[];           // this agent's activity feed, sent only while the reply's `watch` lists its id (6.4)
  backgroundItems?: BackgroundItem[];   // this agent's or fork's background shells and monitors (#897); see below
  background?: {                        // what an agent or fork that has stopped still waits on (#1267): its own running shells and monitors, `status` staying
    tasks: { type: 'shell' | 'monitor'; description: string; status: string }[];   //   'running'; sent with no option and no viewer. A description is the call's own, else the
    wakeAt: number | null;              //   command's first word, redacted, ≤ 120 chars, never the command; wakeAt is null. Absent otherwise, and from an older reporter
  };
  failure: Failure | null;
}

// One entry of a loop's activity feed (#118), oldest first, at most 20 per loop. A loop's key in `watch` and in the
// activity route is its agent id, or `@orchestrator` (MAIN_LOOP in protocol.ts) for the main loop.
interface ActivityEntry {
  at: number;                           // when the reporter saw it
  kind: 'tool' | 'text' | 'reasoning';  // `reasoning` is reserved; the reporter does not send thinking
  text: string;                         // a tool call: the tool's name, a space, a short summary of its arguments; text: what the model wrote in one step. Redacted, ≤ 300 chars
  // A Bash call's detail (#431). All optional, only on a `tool` entry; an entry from an older mod has none of them and shows as before.
  id?: string;                          // the tool_use_id, so output that arrives after the entry first went out is matched to it
  command?: string;                     // the whole command, redacted, line breaks kept, ≤ 20,000 chars then "[cut off at 20,000 characters]". Rides activityFeed; stored in the Activity history
  commandCut?: boolean;                 // the mod cut the command
  output?: string;                      // stdout then stderr, redacted and cut like the command. Only with the activityOutput option, only for a loop in the reply's `watchOutput`; never stored. "" is a call that printed nothing; absent while the call runs or when no output was captured
  outputCut?: boolean;                  // the mod cut the output
  done?: boolean;                       // the call has finished (#598): sent with activityFeed, with or without `output`; absent while it runs. Not output, so it needs no activityOutput option
  exitCode?: number;                    // the exit status, when the mod can read it. Sent with `done`
  failed?: boolean;                     // the call failed, sent with `done`, with or without `exitCode`
}

// What a session can be answered with from Podium (#206). Which levels allow which: `questions` gives question and
// message; `questions-and-plans` adds plan-approve and plan-feedback; `everything` adds permission and command.
type RespondKind = 'question' | 'plan-approve' | 'plan-feedback' | 'permission' | 'message' | 'command';

// One open ask (#206, 5.3). Everything in it is redacted by the rule in 6.4 before it leaves the machine, and cut to
// the limits below with a visible "[cut off at N characters]" marker. The server keeps it in memory only (7.2).
interface Ask {
  id: string;                           // the tool_use_id of the AskUserQuestion or ExitPlanMode call, or of the call a permission prompt is for
  kind: 'question' | 'plan' | 'permission';
  agentId: string | null;               // the loop that asked; set for a subagent's permission prompt, null for the main loop
  openedAt: number;
  questions?: {                         // kind 'question': 1 to 4, in the order Claude Code shows them
    question: string;                   // ≤ 1,000 chars
    header: string;                     // ≤ 40 chars
    multiSelect: boolean;
    options: { label: string; description: string; preview: string | null }[];  // 1 to 4; label ≤ 200, description ≤ 1,000, preview ≤ 4,000 chars
  }[];
  plan?: { text: string; filePath: string | null };   // kind 'plan': the plan's markdown, ≤ 40,000 chars, and where Claude Code keeps it
  tool?: { name: string; input: Record<string, unknown>; cut: boolean };  // kind 'permission': the tool and its arguments, ≤ 20,000 chars as JSON; `cut` when anything was cut off
}

// One answer or message sent from Podium, as the server hands it to the mod (#206, 7.1). An answer to an ask comes
// through the held request; a message or a command in the reply to a report.
interface Delivery {
  id: string;                           // 'dlv_' and 24 hex characters, made by the server
  askId: string | null;                 // the ask it answers; null for a message or a command
  by: string;                           // who sent it: a person's name, or 'Admin' for the admin secret
  at: number;                           // when the server took it (server time)
  kind: 'question' | 'reply' | 'plan-approve' | 'plan-feedback' | 'allow-once' | 'deny' | 'message' | 'command';
  answers?: ({ options: number[] } | { text: string } | null)[];  // kind 'question': one per question, by position: the chosen options' indexes (one for a single choice), a typed answer (≤ 2,000 chars), or null for skipped. The mod turns it into Claude Code's map from question text to answer, so a redacted question still gets its answer
  mode?: 'auto' | 'acceptEdits' | 'default';   // kind 'plan-approve'
  text?: string;                        // 'reply' (a message in place of an answer), 'plan-feedback', 'deny' (the reason, may be empty) and 'message': ≤ 20,000 chars, line breaks kept
  command?: 'clear' | 'compact';        // kind 'command'
  chat?: true;                          // kind 'message': the owner's own Chat Direct Message to this agent (#1034); the agent may answer in the thread with `podium_send` to `person:<by>`. Older reporters ignore it
  via?: 'chat' | 'channel' | 'console';  // kind 'message': where it was written (#1251). The reporter puts every message in one frame: the sender, the text quoted line by line and an end line. Absent from an older server, then the text is kept as it was
  admin?: true;                         // kind 'message': an Administrator sent it, after the owner allowed it (#1251). The frame says so
  owner?: string;                       // with `admin`: the owner who allowed it
  channel?: string;                     // kind 'message': set on a message from an `@` in a Chat channel (#1034), the channel's name (`General`, `My group` or a public channel's name, #1035)
  convo?: string;                       // kind 'message': written in a Direct Message of people and agents (#1299), that conversation's id; answered with `podium_send` to `convo:<id>`
}

// Orchestrator messaging (#347, 7.7). A message or a notice for this session's orchestrator, in the reply to a report.
// `message` is another orchestrator's text, which the mod frames (5.3); `notice` is Podium's own sentence, `from` null.
interface PeerDelivery {
  id: string;                           // 'dlv_' and 24 hex characters, made by the server
  kind: 'message' | 'notice';
  at: number;                           // when the server took it (server time)
  from: { name: string; machine: string; owner: string; id?: string; person?: boolean } | null;   // the sending orchestrator, its machine and its owner; `id` is the id the server gave it (#1284), never reused (the `#id` form); `person` is true when `name` is a person who wrote through Chat, and then `machine` is empty and `owner` is the person who owns this session
  text: string;                         // ≤ 20,000 chars, line breaks kept; redacted on the sending machine
}

// A request the owner answers, as the owner's sessions on the machine it concerns are told of it.
interface PeerRequest {
  id: string;                           // 'prq_' and 24 hex characters
  kind: 'proposal' | 'access' | 'message';
  at: number;
  from: { machine: string; name: string | null };   // the reporter that would get the right (with the orchestrator's name for an access request), or a message's sender
  to: { machine: string; name: string | null };
  level: 'none' | 'see' | 'ask' | 'send' | null;    // the right proposed or asked for; null for a message. `ask` is "can send, with approval"
  by: string;                           // 'Admin' for a proposal; the orchestrator's name otherwise
  reason: string | null;                // an orchestrator's reason, ≤ 1,000 chars
  text: string | null;                  // a message waiting for approval: its text
}

interface Failure {
  class: 'Tool error' | 'Blocked by permission' | 'Model API error' | 'Refusal'
       | 'Context window exhausted' | 'Aborted' | 'Unknown';
  at: number;
  tool: string | null;                  // e.g. "Bash", "Edit", "model request"
  call: string | null;                  // the failing call, summarized, ≤ 300 chars
  exitCode: number | null;
  outputTail: string[];                 // last ≤ 12 lines of output, each ≤ 240 chars
  evidence: string[];                   // short facts the reporter observed, ≤ 5 lines (e.g. "exceeded the window 3 times", "same file read 4 times")
  explanation: string | null;           // only when explainFailures is on
  retriedAs: string | null;             // agent id that took over the step, when known
}

interface ActivityEvent {
  id: string;                           // unique per event; idempotency key (sessionId:agentId|main:kind:t:n)
  t: number;
  kind: 'start' | 'end' | 'spawn' | 'skill' | 'done' | 'fail' | 'blow' | 'compact' | 'plan' | 'wait' | 'note';
  agentId: string | null;
  text: string;                         // ≤ 240 chars, plain
  data: Record<string, unknown> | null;
}
```

## Report v2: a harness block and capabilities (#850)

A report with `v: 2` is the v1 shape plus two blocks, so a harness other than Claude Code can report. It goes to the same endpoint and gets the same reply. The server reads both versions, and a v1 report means Claude Code. Any other `v` is a 400 at `$.v`.

```ts
interface ReportV2 extends Omit<Report, 'v'> {
  v: 2;
  // both blocks are required in v2; a report without one is a 400 at its path
  harness: { id: string; name: string; version: string; surface: string | null };  // id: 1 to 32 letters, digits, - or _ (the key the server uses)
  capabilities: {                       // each key is a boolean; a key left out is not declared (below)
    effort?: boolean; plan?: boolean; agents?: boolean; cost?: boolean; context?: boolean; git?: boolean; respond?: boolean;
    adminNotices?: boolean;             // shows the person the Admin callout and frames a person's text (#1051); only an explicit true counts, and a v1 report sends it as a top-level `adminNotices`
    commands?: string[];                // the slash commands Podium may send, at most 64, none empty; left out means none
  };
}
```

`adminNotices` is the one capability the server acts on by itself (#1051): the console sends a person's text to another person's agent only when that agent's last report declared it as an explicit `true`. The key left out, or `false`, means the reporter cannot show its person the callout, and the message is refused up front. A v1 report has no capabilities block (and its absent block means every command Claude Code has), so Claude Code declares the key as a top-level boolean `adminNotices: true`; a value that is not a boolean is a 400 at `$.adminNotices`. The server holds it in memory with the session's other respond state, so it is read again from the next report after a restart.

What changes inside the v1 fields when `v` is 2:

- `session.effort` and `agents[].effort` are any non-empty string or `null`; `plan.source` and `agents[].kind` are any non-empty string. v1 keeps its closed lists.
- `session.model` and `agents[].model` stay strings. New and optional on both: `modelProvider` (such as `anthropic`) and `modelLabel` (the name the harness shows).
- The server stores what a report declares (7.2): `capabilities` as sent (a key left out stays not declared), and `modelProvider` and `modelLabel`. A later report of the session replaces `capabilities` and replaces a label or provider it sends, `null` included; a report that carries none of them, v1 or a settings hook, leaves what is stored alone (except for the null model below). A report that names a different `model` and sends no label or provider drops the stored ones, because they described the old model. A report whose `model` is `null` stores no label and no provider, whatever it sends and whatever was stored, because a label with no model has nothing to describe (#952); the model wins. An agent's `modelLabel` and `modelProvider` are stored the same way, per agent, keyed by the agent's id (#945), under the same rule: one helper decides it for a session and for an agent (#952).
- `session.costSource` says whether `costUsd` is the harness's own figure (`harness`) or an estimate (6.5). `session.harness`, if sent, must equal `harness.id`.

**Omitted and null.** The two mean different things, in v2 and wherever a field is optional. A field that is **omitted** is not supported by that reporter. A capability key is the one exception (#940): `true` and `false` are the reporter's answer, and a key left out is **not declared**, so the console draws that field as it would for the harness without a declaration (8.1) and does not read the omission as a no. `null` means it is supported and has no value now (an effort not chosen, a cost not yet known). A reader never turns one into the other. This does not change v1, whose optional fields keep the rule at the top of this page.

**Refusals.**

- A v2 report to a server that only knows v1 gets that server's `400` at `$.v`. The reporter turns it into a notice that the server only reads version 1 and needs an update, instead of showing the bare 400.
- The reporter holds its first report up to about two seconds for the repository's origin (#1396), so `originRepo` is in it when git answers in that time; after that it sends as it is, with `null`, and a later report carries the origin once git answers. The wait is the reporter's own, never a hook's return or the agent's turn.
- A session id is kept by the harness that first reported it. A report that names another harness (the block, or `session.harness`) for that id is `409` at `$.harness.id`. A v1 report that names none leaves the stored harness as it is (#851).

### Background items (#897)

A loop's background shells and monitors, in `session.backgroundItems` (the orchestrator's) and `agents[].backgroundItems` (an agent's or fork's). A loop's list holds
the items the loop started and those of every agent under it, nested ones included (#1242, DECISIONS 68): the orchestrator's holds the whole session's, an agent's
its own and its descendants', and never another orchestrator's, a parent's or a sibling's. A list is a
snapshot: the newest report that carries one replaces the server's held list, and an empty array is a loop with none. A report omits the field for a loop the
reply does not list in `watch`. The server holds the list in memory with the loop's activity lease and never stores it.

```
BackgroundItem {
  id: string;                  // the harness's own id for the task
  kind: "shell" | "monitor";   // monitors exist on Claude Code only
  state: "running" | "exited";
  exitCode?: number;           // only with "exited", and only when the harness knows it; an item that ended without one was signalled, and is never called "killed"
  startedAt: number;           // epoch ms
  startedKnown: boolean;       // true: the harness's own start time (OpenCode); false: when the reporter first saw it (Claude Code reports none)
  lastOutputAt?: number;       // epoch ms, from the output file's modification time
  endedAt?: number;            // epoch ms, when the reporter learned it ended; only with "exited"
  label: string;               // the command's first word, redacted, at most 80 characters
  ownerId?: string;            // the loop that started it, when that is not the loop whose list this is (#1242); absent for the loop's own
  command?: string;            // the whole command, redacted, line breaks kept, cut at 20,000 characters with a marker. Only with the backgroundOutput option and the loop in `watchBackground`
  commandCut?: boolean;
  output?: string;             // the newest 20,000 characters of what it printed, redacted; a cut at the start begins with a marker. Same switches as `command`. "" is an item that printed nothing
  outputCut?: boolean;
}
```

- At most 60 items a loop: every running item and the 20 latest finished ones, oldest first. A report keeps `command` and `output` within 200,000 characters
  (`LIMITS.backgroundDetailChars`), the orchestrator's items first and each loop from its newest item back; an item that does not fit loses its output, then its command.
- The server drops `command`, `commandCut`, `output` and `outputCut` unless the session says `backgroundOutput: true`, and holds them only while the Admin's
  `background-output` flag is on; turning the flag or the option off drops what is held.
- A viewer's Background tab reads the list from the same activity route as the feed, so an Admin's read of it is recorded and the person is told, in the
  console and in `podium-reporter`, as for any read of the person's own activity (#1082).

<!-- nav:start -->
---

Previous: [6.1 Endpoint](06-01-endpoint.md) · Up: [6. The reporter protocol](README.md) · Next: [6.3 Plan building rules](06-03-plan-building-rules.md)
<!-- nav:end -->
