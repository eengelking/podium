---
title: "7.4 View types"
description: "The types the server sends to the UI, defined once in protocol.ts."
group: "Reference"
section: "7.4"
order: 4
---

# 7.4 View types

Server to UI. Defined once in `protocol.ts`, imported by the UI.

```ts
interface SessionView {
  id: string; name: string; project: string; repoName: string | null; resumeCommand: string | null; forkCommand: string | null;
  reporterVersion: string | null; reporterBuild: string | null; reporterNightly: string | null; compat: 'ok' | 'outdated' | 'newer' | 'unknown';  // the mod's version and where it sits against the server's range (6.8)
  git: { branch: string | null; detached: boolean; isWorktree: boolean; worktreePath: string | null; ahead: number; behind: number; dirty: number } | null;
  model: string | null; modelFamily: 'opus'|'sonnet'|'haiku'|'fable'|'other'; effort: string | null;
  status: 'running' | 'waiting' | 'stale' | 'done'; waitNote: string | null; endReason: string | null;
  startedAt: number; lastSeenAt: number; secondsSinceSeen: number;
  dropAt: number | null; // epoch ms when a stale session leaves the wall by itself; null unless stale (7.5)
  context: { tokens: number | null; window: number | null; percent: number | null };
  costUsd: number | null; tokensTotal: number;
  harness: string;                      // 'claude-code' for a session stored before harnesses were recorded (#851)
  costSource: 'harness' | 'estimate';   // 'harness': costUsd is the harness's own figure, shown labeled as such (6.5)
  capabilities: Capabilities | null;    // what the harness declared it can report (6.2); null when nothing was declared (v1, or a session stored before #940). A key it left out is absent
  modelLabel: string | null; modelProvider: string | null;  // the model's name as the harness shows it, and the company behind it (#940); the chip reads the label, with `model` as its title
  blowouts: { orchestrator: number; agents: number; total: number; level: 0 | 1 | 2; loopsHit: number; loopsTotal: number;
              log: { t: number; agentId: string | null; kind: string; tokensBefore: number | null; tokensAfter: number | null }[] };
  compactions: number;                  // times the harness compacted the session on its own, any loop: its stored `compact` events with data.trigger "auto" (#805). 0 from a reporter older than the one that sends them.
  plan: Plan | null;                    // each step also carries doneSeq?: number, added by the server (#454): 1 for the first step seen to finish, then 2, ...; absent when not done or done when first seen
  loop: LoopReport | null;              // the main loop's steps, tools and skills; null from a reporter older than 0.4.0 and for a settings-hooks session
  files: FilesReport | null;            // the files the session changed; null from a reporter older than 0.6.0 and for a settings-hooks session
  attached: boolean | null;             // whether any client is attached; null from a reporter older than 0.7.0 (counts as attached)
  background: { tasks: { type: string; description: string; status: string }[]; wakeAt: number | null } | null;  // what the session is idle on (#119); not a wait on the person, so it is left out of the waiting count
  hideAt: number | null;                // epoch ms when a session nobody is attached to is set aside from the wall; null while attached or unknown (7.5)
  owner: string | null;                 // who the server decided the session belongs to from the token (7.7): a person's name, 'Admin', or null
  ownerId: number | null;               // the owner's people.id (#1284): what the console compares to decide whose a session is, never the name; null for Admin, no owner, or a person since deleted
  ownerGroup: string | null;            // the group from Admin that person has been in longest (#1390, 7.2): their spend is counted once, in the group they have been in longest; null for Admin, no owner, or no group
  ownerGroups: { id: number; name: string }[];  // every group that person is in and that is not archived (#1491), by id, the one `ownerGroup` names first; the wall lists the person under each. Empty for Admin, no owner, or no group
  machine: { name: string; id: string } | null;  // Report.machine as last sent; null when none was
  reporter: 'mod' | 'hooks';            // 'mod': the reporter (full detail); 'hooks': classic settings hooks only (no usage, cost, plan)
  reporterName: string;                 // the reporter that sent it (`podium-reporter-claudecode`, `podium-reporter-opencode`), which the version warning names (#852)
  cwd: string;
  waitReason: 'permission' | 'input' | null;
  activityOutput: boolean | null;       // the reporter's activityOutput option (#431); null as for activityFeed
  backgroundOutput: boolean | null;     // the reporter's backgroundOutput option (#897); null as for activityFeed (an older reporter sends no background items)
  fileDiff: boolean | null;             // the reporter's fileDiff option (#319); null as for activityFeed
  fileDiffPreload: boolean | null;      // the reporter's fileDiffPreload option (#631); null as for fileDiff
  activityFeed: boolean | null;         // the reporter's activityFeed option (6.4); null for a reporter older than 0.13.0, a settings-hooks session, or no report since the server started (held in memory)
  respond: { level: string; accepts: RespondKind[]; limits: string[] } | null;  // Report.session.respond (#206); null for a reporter older than 0.14.0, a settings-hooks session, or no report since the server started (held in memory)
  adminRespond: boolean;                // whether the owner has allowed an Admin to respond to this session (#1251); false until they do, and for a session with no reporter Podium knows
  asks: {                               // the session's asks, open, or closed and not yet forgotten (7.2: at idle, or 10 minutes), without their content: that is served only to the owner or an Admin (7.1)
    id: string; kind: 'question' | 'plan' | 'permission'; agentId: string | null; openedAt: number;
    count: number;                      // questions in a question ask (the Respond button's number); 1 otherwise
    state: 'open' | 'pending' | 'not-taken' | 'closed';
  }[];
  clearedFrom: string | null;           // the session this one continues after a /clear (5.8)
  recording?: RecordingView | null;     // #353: { state: 'recording' | 'stopped' | 'limit', limit, startedBy, startedAt, stoppedBy, stoppedAt, keptUntil, bytes, loops: { loop, name, recorded }[], ownerAllows }; everything the wall and the page show about a recording and no text; null or absent when nothing is chosen or kept
  agents: AgentView[];                  // AgentReport + modelFamily + costUsdEst + modelLabel and modelProvider (string | null, #945; the row and the panel read the label, with `model` as its title) + promptChars and answerChars (number | null: the length of the agent's prompt and of its answer in characters, from the stored `prompt_chars` and `answer_chars`; null when the reporter did not send them); and `background` on a `running` agent that has stopped on work of its own (#1267), held in memory from the newest report, absent otherwise
  series: { tokensPerSec: number[]; peakContext: number[]; running: number[]; blowoutSecondsAgo: number[] };  // 60 points, oldest first; peakContext in 0..1; missing seconds zero-filled
}
```

`resumeCommand` and `forkCommand` come from a template for the session's harness (#853), built in `derive.ts`, so the page copies a string and never builds a command. A session with no stored harness is Claude Code's. Both quote a `cwd` or id that holds anything but safe shell characters.

| Harness | `resumeCommand` | `forkCommand` |
|---|---|---|
| `claude-code` | `cd <cwd> && claude --resume <resumeId ?? id>` | the same command with ` --fork-session` added: `cd <cwd> && claude --resume <resumeId ?? id> --fork-session` (#352) |
| `opencode` | `opencode <cwd> --session <resumeId ?? id>` | `null`: OpenCode has no fork command Podium can give |
| any other | `null` | `null` |

A command that is `null` is not a string the page copies: the Resume or Fork cell says it is not available (8.1). No new report field is needed. `project` is `projectRoot ?? cwd` with the home directory shortened to `~`.

<!-- nav:start -->
---

Previous: [7.3 Ingest rules and derivation](07-03-ingest-rules-and-derivation.md) · Up: [7. The server](README.md) · Next: [7.5 Lifecycle timers](07-05-lifecycle-timers.md)
<!-- nav:end -->
